import argparse
import csv
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime

from tqdm import tqdm

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MEDIA_DIR = os.path.join(BASE_DIR, "media")
INBOX_DIR = os.path.join(BASE_DIR, "downloads", "inbox")
FFMPEG_PATH = os.path.join(BASE_DIR, "bin", "ffmpeg.exe")
DOWNLOAD_LOG_PATH = os.path.join(BASE_DIR, "server", "logs", "download.log")
REPORT_DIR = os.path.join(BASE_DIR, "server", "logs")

VIDEO_EXTS = {".mp4", ".webm", ".mkv", ".mov", ".avi", ".m4v"}

FATAL_PATTERNS = [
    "moov atom not found",
    "invalid data found when processing input",
    "error opening input",
    "does not contain any stream",
    "could not find codec parameters",
    "end of file",
    "truncated",
]

LOG_LINE_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),\d+\s+-\s+\w+\s+-\s+\[(https?://[^\]]+)\]\s+(.*)$"
)


def parse_download_log(log_path: str) -> list[dict]:
    """download.log から (start_ts, end_ts, url) のダウンロード履歴を抽出する"""
    if not os.path.exists(log_path):
        return []

    in_progress: dict[str, list[float]] = {}
    records: list[dict] = []

    try:
        with open(log_path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                m = LOG_LINE_RE.match(line.strip())
                if not m:
                    continue
                ts_str, url, msg = m.groups()
                try:
                    ts = datetime.strptime(ts_str, "%Y-%m-%d %H:%M:%S").timestamp()
                except ValueError:
                    continue

                if "ダウンロードを開始します" in msg:
                    in_progress.setdefault(url, []).append(ts)
                elif "ダウンロードが完了しました" in msg:
                    start_list = in_progress.get(url)
                    start_ts = start_list.pop(0) if start_list else ts - 5.0
                    records.append({
                        "url": url,
                        "start_ts": start_ts,
                        "end_ts": ts,
                    })
    except Exception:
        return []

    return records


def guess_source_urls(file_path: str, mtime: float, log_records: list[dict]) -> list[str]:
    """ファイル名や更新日時と download.log から元URL候補を推定する"""
    candidates: list[str] = []
    stem = os.path.splitext(os.path.basename(file_path))[0]

    # 1. TikTok ID からの直接復元 (19桁数字かつ 6/7 始まり、または tiktok フォルダ配下)
    if re.fullmatch(r"\d{18,20}", stem) and (
        stem.startswith(("6", "7")) or "tiktok" in file_path.lower()
    ):
        candidates.append(f"https://www.tiktok.com/@_/video/{stem}")

    # 2. download.log のタイムスタンプ突合 (開始-2秒 〜 完了+3秒)
    if log_records:
        matched = []
        for rec in log_records:
            if (rec["start_ts"] - 2.0) <= mtime <= (rec["end_ts"] + 3.0):
                # 完了時刻との距離が近いほど優先
                diff = abs(mtime - rec["end_ts"])
                matched.append((diff, rec["url"]))
        matched.sort(key=lambda x: x[0])
        for _, url in matched:
            if url not in candidates:
                candidates.append(url)

    return candidates


def collect_video_files(target_dir: str) -> list[str]:
    """対象ディレクトリから動画ファイルを収集する (trash フォルダは除外)"""
    files: list[str] = []
    for root, dirs, filenames in os.walk(target_dir):
        # trash ディレクトリはスキップ
        dirs[:] = [d for d in dirs if d.lower() != "trash"]
        for name in filenames:
            ext = os.path.splitext(name)[1].lower()
            if ext in VIDEO_EXTS:
                files.append(os.path.join(root, name))
    files.sort()
    return files


def check_single_video(file_path: str, mode: str, ffmpeg_path: str) -> dict:
    """1本の動画ファイルを検査し、結果を辞書で返す"""
    try:
        st = os.stat(file_path)
        size_bytes = st.st_size
        mtime = st.st_mtime
    except OSError as e:
        return {
            "path": file_path,
            "status": "fatal",
            "reason": f"ファイルアクセス不可: {e}",
            "size_bytes": 0,
            "mtime": 0.0,
            "error_lines": 1,
            "stderr_sample": str(e),
        }

    if size_bytes == 0:
        return {
            "path": file_path,
            "status": "fatal",
            "reason": "0バイトファイル",
            "size_bytes": 0,
            "mtime": mtime,
            "error_lines": 1,
            "stderr_sample": "File size is 0 bytes",
        }

    cmd = [ffmpeg_path, "-v", "error", "-nostdin", "-i", file_path]
    if mode == "quick":
        # 先頭1秒のみデコードしてコンテナ・コーデック・先頭フレームの健全性を確認
        cmd.extend(["-t", "1", "-f", "null", "-"])
    else:
        # 全フレームをデコードして途中破損まで検出
        cmd.extend(["-f", "null", "-"])

    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120 if mode == "quick" else 600,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except subprocess.TimeoutExpired:
        return {
            "path": file_path,
            "status": "fatal",
            "reason": "デコードタイムアウト",
            "size_bytes": size_bytes,
            "mtime": mtime,
            "error_lines": 1,
            "stderr_sample": "ffmpeg decode timeout",
        }
    except Exception as e:
        return {
            "path": file_path,
            "status": "fatal",
            "reason": f"ffmpeg実行エラー: {e}",
            "size_bytes": size_bytes,
            "mtime": mtime,
            "error_lines": 1,
            "stderr_sample": str(e),
        }

    stderr_text = (proc.stderr or "").strip()
    stderr_lines = [line.strip() for line in stderr_text.splitlines() if line.strip()]
    stderr_lower = stderr_text.lower()

    if proc.returncode != 0:
        sample = " | ".join(stderr_lines[:3]) if stderr_lines else f"exit code {proc.returncode}"
        return {
            "path": file_path,
            "status": "fatal",
            "reason": f"デコード失敗 (exit={proc.returncode})",
            "size_bytes": size_bytes,
            "mtime": mtime,
            "error_lines": len(stderr_lines) or 1,
            "stderr_sample": sample[:400],
        }

    if stderr_lines:
        is_fatal = any(pat in stderr_lower for pat in FATAL_PATTERNS)
        sample = " | ".join(stderr_lines[:3])
        return {
            "path": file_path,
            "status": "fatal" if is_fatal else "warning",
            "reason": "コンテナ/ストリーム破損" if is_fatal else f"デコードエラー ({len(stderr_lines)}行)",
            "size_bytes": size_bytes,
            "mtime": mtime,
            "error_lines": len(stderr_lines),
            "stderr_sample": sample[:400],
        }

    return {
        "path": file_path,
        "status": "ok",
        "reason": "",
        "size_bytes": size_bytes,
        "mtime": mtime,
        "error_lines": 0,
        "stderr_sample": "",
    }


def main():
    parser = argparse.ArgumentParser(description="破損動画ファイル検出ツール")
    parser.add_argument(
        "target_path",
        nargs="?",
        default=MEDIA_DIR,
        help="スキャン対象のディレクトリパス（省略時は media 全体）",
    )
    parser.add_argument(
        "--mode",
        choices=["quick", "full"],
        default="quick",
        help="検査モード: quick=高速(ヘッダー+先頭1秒), full=精密(全フレームデコード)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="並列スレッド数 (デフォルト: 6)",
    )
    parser.add_argument(
        "--include-inbox",
        action="store_true",
        help="media 全体指定時に downloads/inbox も合わせてスキャンする",
    )
    args = parser.parse_args()

    if not os.path.exists(FFMPEG_PATH):
        print(f"エラー: ffmpeg.exe が見つかりません: {FFMPEG_PATH}")
        sys.exit(1)

    target_dir = os.path.abspath(args.target_path)
    if not os.path.exists(target_dir):
        print(f"エラー: 指定されたパスが存在しません: {target_dir}")
        sys.exit(1)

    video_files = collect_video_files(target_dir)
    if args.include_inbox and os.path.exists(INBOX_DIR):
        if os.path.normcase(target_dir) != os.path.normcase(os.path.abspath(INBOX_DIR)):
            video_files.extend(collect_video_files(INBOX_DIR))

    print("==================================================")
    print(f" スキャン対象 : {target_dir}")
    if args.include_inbox:
        print(f" 追加対象     : {INBOX_DIR}")
    print(f" 検査モード   : {args.mode} ({'高速: ヘッダー+先頭1秒' if args.mode == 'quick' else '精密: 全フレームデコード'})")
    print(f" 対象動画数   : {len(video_files)} 件")
    print(f" 並列数       : {args.workers}")
    print("==================================================")

    if not video_files:
        print("対象の動画ファイルが見つかりませんでした。")
        return

    log_records = parse_download_log(DOWNLOAD_LOG_PATH)
    print(f"download.log 読み込み完了: {len(log_records)} 件のダウンロード履歴")

    t0 = time.time()
    fatal_list: list[dict] = []
    warning_list: list[dict] = []
    ok_count = 0

    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = {
            executor.submit(check_single_video, path, args.mode, FFMPEG_PATH): path
            for path in video_files
        }
        with tqdm(total=len(video_files), unit="file", desc="Checking") as pbar:
            for future in as_completed(futures):
                res = future.result()
                if res["status"] == "ok":
                    ok_count += 1
                else:
                    res["rel_path"] = os.path.relpath(res["path"], BASE_DIR).replace("\\", "/")
                    res["mtime_str"] = (
                        datetime.fromtimestamp(res["mtime"]).strftime("%Y-%m-%d %H:%M:%S")
                        if res["mtime"]
                        else ""
                    )
                    res["url_candidates"] = guess_source_urls(
                        res["path"], res["mtime"], log_records
                    )
                    if res["status"] == "fatal":
                        fatal_list.append(res)
                    else:
                        warning_list.append(res)
                pbar.update(1)

    elapsed = time.time() - t0
    fatal_list.sort(key=lambda x: x["rel_path"])
    warning_list.sort(key=lambda x: x["rel_path"])

    all_issues = fatal_list + warning_list
    with_url_count = sum(1 for item in all_issues if item["url_candidates"])

    print("\n==================================================")
    print(" スキャン結果サマリ")
    print("==================================================")
    print(f" 検査総数             : {len(video_files)} 件")
    print(f" 正常 (OK)            : {ok_count} 件")
    print(f" 重度破損 (FATAL)     : {len(fatal_list)} 件  ※再生不能・ファイル破損")
    print(f" 軽微/途中エラー(WARN): {len(warning_list)} 件  ※途中乱れ・警告あり")
    print(f" 元URL候補あり        : {with_url_count} / {len(all_issues)} 件")
    print(f" 所要時間             : {elapsed:.1f} 秒")
    print("==================================================")

    if fatal_list:
        print("\n[重度破損 (FATAL) 一覧 (最大20件表示)]")
        for item in fatal_list[:20]:
            url_info = item["url_candidates"][0] if item["url_candidates"] else "(URL候補なし)"
            print(f"  - {item['rel_path']} | {item['reason']} | URL: {url_info}")
        if len(fatal_list) > 20:
            print(f"  ... 他 {len(fatal_list) - 20} 件 (詳細はレポートファイルを参照)")

    if warning_list:
        print("\n[軽微/途中エラー (WARN) 一覧 (最大20件表示)]")
        for item in warning_list[:20]:
            url_info = item["url_candidates"][0] if item["url_candidates"] else "(URL候補なし)"
            print(f"  - {item['rel_path']} | {item['reason']} | URL: {url_info}")
        if len(warning_list) > 20:
            print(f"  ... 他 {len(warning_list) - 20} 件 (詳細はレポートファイルを参照)")

    # レポート保存
    os.makedirs(REPORT_DIR, exist_ok=True)
    json_path = os.path.join(REPORT_DIR, "corrupted_report.json")
    csv_path = os.path.join(REPORT_DIR, "corrupted_report.csv")

    report_payload = {
        "scanned_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "target_dir": target_dir,
        "include_inbox": args.include_inbox,
        "mode": args.mode,
        "elapsed_seconds": round(elapsed, 2),
        "summary": {
            "total": len(video_files),
            "ok": ok_count,
            "fatal": len(fatal_list),
            "warning": len(warning_list),
            "with_url_candidates": with_url_count,
        },
        "fatal": fatal_list,
        "warning": warning_list,
    }

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(report_payload, f, ensure_ascii=False, indent=2)

    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow([
            "status",
            "rel_path",
            "size_bytes",
            "mtime",
            "reason",
            "error_lines",
            "url_candidates",
            "stderr_sample",
        ])
        for item in all_issues:
            writer.writerow([
                item["status"],
                item["rel_path"],
                item["size_bytes"],
                item["mtime_str"],
                item["reason"],
                item["error_lines"],
                " ; ".join(item["url_candidates"]),
                item["stderr_sample"],
            ])

    print(f"\nレポートを保存しました:")
    print(f"  JSON: {json_path}")
    print(f"  CSV : {csv_path}")


if __name__ == "__main__":
    main()

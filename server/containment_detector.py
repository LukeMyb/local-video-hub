import os
import sqlite3
import subprocess
import sys
import threading
import cv2
import numpy as np
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from tqdm import tqdm

try:
    from server.duplicate_detector import (
        BASE_DIR,
        MEDIA_DIR,
        DUPLICATES_DB_PATH,
        FAVORITES_DB_PATH,
        normalize_rel_path,
        collect_video_files,
        collect_video_files_with_meta,
        _format_sqlite_utc_timestamp,
        read_nfo_tags,
        get_ignored_pair_set,
    )
except ImportError:
    from duplicate_detector import (
        BASE_DIR,
        MEDIA_DIR,
        DUPLICATES_DB_PATH,
        FAVORITES_DB_PATH,
        normalize_rel_path,
        collect_video_files,
        collect_video_files_with_meta,
        _format_sqlite_utc_timestamp,
        read_nfo_tags,
        get_ignored_pair_set,
    )

FFMPEG_PATH = os.path.join(BASE_DIR, "bin", "ffmpeg.exe")
DEFAULT_INTERVAL_SEC = 0.5
BLANK_STD_THRESHOLD = 4.0
MAX_BUCKET_POSTINGS = 300  # 頻出ノイズチャンク（黒帯・フェード等）の枝刈り上限
MAX_QUERY_FRAMES = 40      # 投票フェーズで子動画からクエリする最大フレーム数


def init_containment_db(db_path: str = DUPLICATES_DB_PATH):
    """内包型重複検出用のタイムラインハッシュテーブルと検出結果キャッシュテーブルを初期化する"""
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    with sqlite3.connect(db_path) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS video_timeline_hashes (
                rel_path TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                library TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                mtime REAL NOT NULL,
                duration REAL NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                interval_sec REAL NOT NULL,
                frame_count INTEGER NOT NULL,
                hashes_blob BLOB NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS containment_pairs (
                pair_id TEXT PRIMARY KEY,
                parent_rel_path TEXT NOT NULL,
                child_rel_path TEXT NOT NULL,
                parent_library TEXT NOT NULL,
                child_library TEXT NOT NULL,
                coverage REAL NOT NULL,
                similarity REAL NOT NULL,
                matched_frames INTEGER NOT NULL,
                valid_child_frames INTEGER NOT NULL,
                match_start_sec REAL NOT NULL,
                match_end_sec REAL NOT NULL,
                child_match_start_sec REAL NOT NULL DEFAULT 0.0,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        # 既存DB向けマイグレーション: child_match_start_sec カラムが無ければ追加
        cursor = conn.execute("PRAGMA table_info(containment_pairs)")
        columns = {row[1] for row in cursor.fetchall()}
        if "child_match_start_sec" not in columns:
            conn.execute(
                "ALTER TABLE containment_pairs ADD COLUMN child_match_start_sec REAL NOT NULL DEFAULT 0.0"
            )
        conn.commit()


def get_cached_timeline_count(db_path: str = DUPLICATES_DB_PATH) -> int:
    """タイムラインハッシュがキャッシュ済みの動画件数を返す"""
    init_containment_db(db_path)
    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM video_timeline_hashes")
        row = cursor.fetchone()
        return row[0] if row else 0


def get_containment_cache_stats(
    video_entries: list[dict] | None = None,
    target_dir: str = MEDIA_DIR,
    db_path: str = DUPLICATES_DB_PATH,
    interval_sec: float = DEFAULT_INTERVAL_SEC,
) -> dict:
    """
    内包型重複検出(video_timeline_hashes)のキャッシュ化状況をスキャンなしで集計する。
    全体およびライブラリ別のキャッシュ済み・未キャッシュ・更新要・DB孤立件数とペアキャッシュ情報を返す。
    """
    init_containment_db(db_path)
    if video_entries is None:
        video_entries = collect_video_files_with_meta(target_dir)

    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT rel_path, file_size, mtime, interval_sec FROM video_timeline_hashes"
        )
        cached_map = {
            row[0]: (row[1], row[2], row[3]) for row in cursor.fetchall()
        }
        cursor.execute("SELECT MAX(updated_at) FROM video_timeline_hashes")
        last_updated_row = cursor.fetchone()
        last_updated_at = _format_sqlite_utc_timestamp(
            last_updated_row[0] if last_updated_row else None
        )
        cursor.execute("SELECT COUNT(*), MAX(updated_at) FROM containment_pairs")
        pairs_row = cursor.fetchone()
        pairs_count = pairs_row[0] if pairs_row else 0
        pairs_updated_at = _format_sqlite_utc_timestamp(
            pairs_row[1] if pairs_row else None
        )

    current_rel_paths = set()
    lib_stats: dict[str, dict] = {}
    cached_count = 0
    outdated_count = 0
    uncached_count = 0

    for entry in video_entries:
        rel_path = entry["rel_path"]
        lib = entry["library"]
        current_rel_paths.add(rel_path)

        if lib not in lib_stats:
            lib_stats[lib] = {
                "library": lib,
                "total_files": 0,
                "cached_count": 0,
                "outdated_count": 0,
                "uncached_count": 0,
            }
        ls = lib_stats[lib]
        ls["total_files"] += 1

        if rel_path in cached_map:
            c_size, c_mtime, c_interval = cached_map[rel_path]
            if (
                c_size == entry["file_size"]
                and abs(c_mtime - entry["mtime"]) < 1e-3
                and abs(c_interval - interval_sec) < 1e-6
            ):
                cached_count += 1
                ls["cached_count"] += 1
            else:
                outdated_count += 1
                ls["outdated_count"] += 1
        else:
            uncached_count += 1
            ls["uncached_count"] += 1

    total_files = len(video_entries)
    pending_count = uncached_count + outdated_count
    stale_db_count = len(set(cached_map.keys()) - current_rel_paths)
    coverage_percent = round((cached_count / total_files) * 100.0, 1) if total_files > 0 else 0.0

    by_library = []
    for lib_name in sorted(lib_stats.keys(), key=lambda s: s.lower()):
        ls = lib_stats[lib_name]
        t = ls["total_files"]
        c = ls["cached_count"]
        ls["pending_count"] = ls["uncached_count"] + ls["outdated_count"]
        ls["coverage_percent"] = round((c / t) * 100.0, 1) if t > 0 else 0.0
        by_library.append(ls)

    return {
        "total_files": total_files,
        "cached_count": cached_count,
        "uncached_count": uncached_count,
        "outdated_count": outdated_count,
        "pending_count": pending_count,
        "stale_db_count": stale_db_count,
        "coverage_percent": coverage_percent,
        "last_updated_at": last_updated_at,
        "pairs_count": pairs_count,
        "pairs_updated_at": pairs_updated_at,
        "by_library": by_library,
    }


def remove_cached_timeline_hash(rel_path: str, db_path: str = DUPLICATES_DB_PATH):
    """ゴミ箱へ移動した動画のタイムラインキャッシュおよび検出済み内包ペアを削除する"""
    init_containment_db(db_path)
    norm_rel = rel_path.replace("\\", "/")
    with sqlite3.connect(db_path) as conn:
        conn.execute("DELETE FROM video_timeline_hashes WHERE rel_path = ?", (norm_rel,))
        conn.execute(
            "DELETE FROM containment_pairs WHERE parent_rel_path = ? OR child_rel_path = ?",
            (norm_rel, norm_rel),
        )
        conn.commit()


def _get_video_header_meta(video_path: str) -> tuple[float, int, int] | None:
    """OpenCVでヘッダ情報のみ（フレームデコードなし）を高速に取得する"""
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return None
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        if width <= 0 or height <= 0:
            return None
        duration = (total_frames / fps) if (fps > 0 and total_frames > 0) else 0.0
        return round(duration, 3), width, height
    finally:
        cap.release()


class _ActiveProcessRegistry:
    """実行中の FFmpeg サブプロセスを追跡し、停止要求時に一括終了するためのレジストリ"""

    def __init__(self):
        self._lock = threading.Lock()
        self._procs: set[subprocess.Popen] = set()
        self._stopping = False

    def register(self, proc: subprocess.Popen) -> bool:
        """プロセスを登録する。既に停止中の場合は登録せず False を返す。"""
        with self._lock:
            if self._stopping:
                return False
            self._procs.add(proc)
            return True

    def unregister(self, proc: subprocess.Popen):
        with self._lock:
            self._procs.discard(proc)

    def terminate_all(self, force_kill: bool = False):
        with self._lock:
            self._stopping = True
            targets = list(self._procs)
        for proc in targets:
            try:
                if proc.poll() is None:
                    if force_kill:
                        proc.kill()
                    else:
                        proc.terminate()
            except OSError:
                pass


def _terminate_process_safely(proc: subprocess.Popen):
    try:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)
    except OSError:
        pass


def extract_timeline_hashes(
    video_path: str,
    interval_sec: float = DEFAULT_INTERVAL_SEC,
    stop_event: threading.Event | None = None,
    process_registry: _ActiveProcessRegistry | None = None,
) -> dict | None:
    """
    FFmpegパイプを使って定間隔(デフォルト0.5秒ごと)のフレームを9x8グレースケールで一括抽出し、
    64bit dHash配列(uint64 BLOB)を生成する。
    単色フレームは予約値 0 として格納する。
    """
    if stop_event is not None and stop_event.is_set():
        return None

    try:
        stat = os.stat(video_path)
    except OSError:
        return None

    meta = _get_video_header_meta(video_path)
    if meta is None:
        return None
    duration, width, height = meta

    if stop_event is not None and stop_event.is_set():
        return None

    ffmpeg_exe = FFMPEG_PATH if os.path.exists(FFMPEG_PATH) else "ffmpeg"
    fps_expr = f"fps={1.0 / interval_sec:.6g}"
    cmd = [
        ffmpeg_exe,
        "-v", "error",
        "-i", video_path,
        "-an",
        "-sn",
        "-dn",
        "-vf", f"{fps_expr},scale=9:8:flags=area,format=gray",
        "-f", "rawvideo",
        "-pix_fmt", "gray",
        "pipe:1",
    ]

    creationflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    proc: subprocess.Popen | None = None
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )
        if process_registry is not None:
            if not process_registry.register(proc):
                _terminate_process_safely(proc)
                return None
        if stop_event is not None and stop_event.is_set():
            _terminate_process_safely(proc)
            return None

        raw, _ = proc.communicate(timeout=120)
    except subprocess.TimeoutExpired:
        if proc is not None:
            try:
                proc.kill()
                proc.communicate()
            except Exception:
                pass
        return None
    except Exception:
        if proc is not None:
            _terminate_process_safely(proc)
        return None
    finally:
        if proc is not None and process_registry is not None:
            process_registry.unregister(proc)

    # 停止要求によって中断された出力は不完全なため破棄する
    if stop_event is not None and stop_event.is_set():
        return None
    frame_bytes = 9 * 8  # 72 bytes per frame
    n_frames = len(raw) // frame_bytes
    if n_frames <= 0:
        return None

    usable_len = n_frames * frame_bytes
    frames = np.frombuffer(raw[:usable_len], dtype=np.uint8).reshape(n_frames, 8, 9)

    # 単色フレーム判定（標準偏差が低いフレームは 0 にする）
    stds = frames.std(axis=(1, 2))
    is_blank = stds < BLANK_STD_THRESHOLD

    # 横方向勾配 (8x8 = 64bit)
    diff = (frames[:, :, 1:] > frames[:, :, :-1]).reshape(n_frames, 64)
    packed = np.packbits(diff, axis=1)  # shape: (n_frames, 8), uint8
    hashes = np.ascontiguousarray(packed).view(np.uint64).reshape(n_frames).copy()

    # 通常フレームで偶然 0 になった場合は 1 にずらし、単色フレームを確実に 0 にする
    hashes[(~is_blank) & (hashes == 0)] = np.uint64(1)
    hashes[is_blank] = np.uint64(0)

    if duration <= 0:
        duration = round(n_frames * interval_sec, 3)

    rel_path = normalize_rel_path(video_path)
    parts = rel_path.split("/")
    library = parts[0] if len(parts) > 1 else ""
    filename = parts[-1]

    return {
        "rel_path": rel_path,
        "filename": filename,
        "library": library,
        "file_size": stat.st_size,
        "mtime": stat.st_mtime,
        "duration": duration,
        "width": width,
        "height": height,
        "interval_sec": interval_sec,
        "frame_count": n_frames,
        "hashes_blob": hashes.tobytes(),
    }


def _save_timeline_batch(db_path: str, rows: list[tuple]):
    with sqlite3.connect(db_path) as conn:
        conn.executemany("""
            INSERT OR REPLACE INTO video_timeline_hashes (
                rel_path, filename, library, file_size, mtime,
                duration, width, height, interval_sec, frame_count,
                hashes_blob, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        """, rows)
        conn.commit()


def scan_and_cache_timelines(
    target_dir: str = MEDIA_DIR,
    db_path: str = DUPLICATES_DB_PATH,
    interval_sec: float = DEFAULT_INTERVAL_SEC,
    force: bool = False,
    max_workers: int = 4,
    show_progress: bool = True,
    progress_callback=None,
    stop_event: threading.Event | None = None,
) -> dict:
    """
    mediaディレクトリ内の動画を走査し、未キャッシュ・更新済みの動画のタイムラインハッシュを保存する。
    stop_event がセットされた場合は実行中の FFmpeg プロセスを即座に終了し、完了済み分のみ保存する。
    """
    init_containment_db(db_path)
    video_files = collect_video_files(target_dir)

    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT rel_path, file_size, mtime, interval_sec FROM video_timeline_hashes"
        )
        cached_map = {
            row[0]: (row[1], row[2], row[3]) for row in cursor.fetchall()
        }

    current_rel_paths = set()
    to_process = []
    skipped_count = 0

    for vpath in video_files:
        if stop_event is not None and stop_event.is_set():
            break
        rel_path = normalize_rel_path(vpath)
        current_rel_paths.add(rel_path)
        try:
            stat = os.stat(vpath)
        except OSError:
            continue

        if not force and rel_path in cached_map:
            c_size, c_mtime, c_interval = cached_map[rel_path]
            if (
                c_size == stat.st_size
                and abs(c_mtime - stat.st_mtime) < 1e-3
                and abs(c_interval - interval_sec) < 1e-6
            ):
                skipped_count += 1
                continue

        to_process.append(vpath)

    # MEDIA_DIR全体のスキャン時かつ停止されていない場合のみ、存在しなくなったファイルのキャッシュを削除
    removed_count = 0
    if (
        not (stop_event is not None and stop_event.is_set())
        and os.path.normcase(os.path.abspath(target_dir)) == os.path.normcase(os.path.abspath(MEDIA_DIR))
    ):
        stale_paths = set(cached_map.keys()) - current_rel_paths
        if stale_paths:
            with sqlite3.connect(db_path) as conn:
                conn.executemany(
                    "DELETE FROM video_timeline_hashes WHERE rel_path = ?",
                    [(p,) for p in stale_paths],
                )
                conn.commit()
            removed_count = len(stale_paths)

    processed_count = 0
    saved_in_run = 0
    error_count = 0
    batch_rows = []
    total_to_process = len(to_process)
    total_files = len(video_files)

    def _emit_progress(done_count: int):
        if progress_callback:
            progress_callback({
                "current": done_count,
                "total": total_to_process,
                "total_files": total_files,
                "skipped_cached": skipped_count,
                "saved_count": saved_in_run,
            })

    _emit_progress(0)

    if to_process and not (stop_event is not None and stop_event.is_set()):
        pbar = tqdm(
            total=total_to_process,
            desc="タイムライン抽出中",
            unit="video",
            disable=not show_progress,
            dynamic_ncols=True,
        )
        done_so_far = 0
        process_registry = _ActiveProcessRegistry()
        executor = ThreadPoolExecutor(max_workers=max_workers)
        try:
            next_idx = 0
            pending = set()
            terminate_sent_count = 0

            while next_idx < total_to_process and len(pending) < max_workers:
                if stop_event is not None and stop_event.is_set():
                    break
                pending.add(
                    executor.submit(
                        extract_timeline_hashes,
                        to_process[next_idx],
                        interval_sec,
                        stop_event,
                        process_registry,
                    )
                )
                next_idx += 1

            while pending:
                done_futures, pending = wait(
                    pending,
                    timeout=0.2,
                    return_when=FIRST_COMPLETED,
                )
                is_stopping = stop_event is not None and stop_event.is_set()

                if is_stopping:
                    # 実行中の FFmpeg を即座に終了させ、応答しない場合は kill に切り替える
                    process_registry.terminate_all(force_kill=(terminate_sent_count >= 5))
                    terminate_sent_count += 1
                    for fut in list(pending):
                        if fut.cancel():
                            pending.discard(fut)

                for future in done_futures:
                    try:
                        sig = future.result()
                        if sig is not None:
                            batch_rows.append((
                                sig["rel_path"],
                                sig["filename"],
                                sig["library"],
                                sig["file_size"],
                                sig["mtime"],
                                sig["duration"],
                                sig["width"],
                                sig["height"],
                                sig["interval_sec"],
                                sig["frame_count"],
                                sig["hashes_blob"],
                            ))
                            processed_count += 1
                            done_so_far += 1
                            pbar.update(1)
                        elif not is_stopping:
                            error_count += 1
                            done_so_far += 1
                            pbar.update(1)
                    except Exception:
                        if not is_stopping:
                            error_count += 1
                            done_so_far += 1
                            pbar.update(1)

                    if len(batch_rows) >= 20:
                        _save_timeline_batch(db_path, batch_rows)
                        saved_in_run += len(batch_rows)
                        batch_rows.clear()

                if done_futures:
                    _emit_progress(done_so_far)

                if is_stopping:
                    continue

                while next_idx < total_to_process and len(pending) < max_workers:
                    if stop_event is not None and stop_event.is_set():
                        break
                    pending.add(
                        executor.submit(
                            extract_timeline_hashes,
                            to_process[next_idx],
                            interval_sec,
                            stop_event,
                            process_registry,
                        )
                    )
                    next_idx += 1
        finally:
            if stop_event is not None and stop_event.is_set():
                process_registry.terminate_all(force_kill=True)
            executor.shutdown(wait=True, cancel_futures=True)
            pbar.close()
            if batch_rows:
                _save_timeline_batch(db_path, batch_rows)
                saved_in_run += len(batch_rows)
                batch_rows.clear()
                _emit_progress(done_so_far)

    return {
        "total_files": len(video_files),
        "processed": processed_count,
        "skipped_cached": skipped_count,
        "removed_stale": removed_count,
        "errors": error_count,
        "stopped": bool(stop_event is not None and stop_event.is_set()),
    }


def _verify_containment_alignment(
    parent_hashes: list[int],
    child_hashes: list[int],
    best_offset: int,
    max_frame_dist: int = 10,
) -> tuple[float, float, int, int, int, int]:
    """
    候補オフセット周辺(±1フレームの位相ズレ許容)で子動画の各有効フレームを親動画と精密照合する。
    戻り値: (coverage, avg_similarity, matched_frames, valid_child_frames, first_matched_idx, last_matched_idx)
    """
    p_len = len(parent_hashes)
    valid_child_frames = 0
    matched_frames = 0
    total_matched_dist = 0
    matched_indices: list[int] = []

    for t_c, h_c in enumerate(child_hashes):
        if h_c == 0:
            continue
        valid_child_frames += 1

        center = best_offset + t_c
        best_dist = 65
        for cand_p in (center - 1, center, center + 1):
            if 0 <= cand_p < p_len:
                h_p = parent_hashes[cand_p]
                if h_p == 0:
                    continue
                d = (h_c ^ h_p).bit_count()
                if d < best_dist:
                    best_dist = d
                    if d == 0:
                        break

        if best_dist <= max_frame_dist:
            matched_frames += 1
            total_matched_dist += best_dist
            matched_indices.append(t_c)

    if valid_child_frames == 0:
        return 0.0, 0.0, 0, 0, 0, 0

    first_matched_idx = 0
    last_matched_idx = max(0, len(child_hashes) - 1)
    if matched_indices:
        # 孤立した1フレームの偶然一致を避け、近傍4フレーム以内に3点以上一致する安定開始・終了位置を探す
        first_matched_idx = matched_indices[0]
        if len(matched_indices) >= 3:
            for i in range(len(matched_indices) - 2):
                if matched_indices[i + 2] - matched_indices[i] <= 4:
                    first_matched_idx = matched_indices[i]
                    break

        last_matched_idx = matched_indices[-1]
        if len(matched_indices) >= 3:
            for i in range(len(matched_indices) - 1, 1, -1):
                if matched_indices[i] - matched_indices[i - 2] <= 4:
                    last_matched_idx = matched_indices[i]
                    break

    coverage = matched_frames / valid_child_frames
    avg_similarity = (
        1.0 - (total_matched_dist / (64.0 * matched_frames))
        if matched_frames > 0
        else 0.0
    )
    return (
        coverage,
        avg_similarity,
        matched_frames,
        valid_child_frames,
        first_matched_idx,
        last_matched_idx,
    )


def _compute_hv_dhash_and_hsv_hist(frame: np.ndarray) -> tuple[int, int, np.ndarray]:
    """1フレームから横64bit dHash、縦64bit dHash、正規化HSV色ヒストグラムを計算する"""
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    resized_h = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff_h = (resized_h[:, 1:] > resized_h[:, :-1]).flatten()
    bits_h = int("".join("1" if b else "0" for b in diff_h), 2)

    resized_v = cv2.resize(gray, (8, 9), interpolation=cv2.INTER_AREA)
    diff_v = (resized_v[1:, :] > resized_v[:-1, :]).flatten()
    bits_v = int("".join("1" if b else "0" for b in diff_v), 2)

    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [16, 16], [0, 180, 0, 256])
    cv2.normalize(hist, hist)
    return bits_h, bits_v, hist


def _verify_containment_visual(
    parent_path: str,
    child_path: str,
    start_sec: float,
    child_duration: float,
    child_start_sec: float = 0.0,
    match_end_sec: float | None = None,
    max_v_dist: int = 16,
    min_hist_corr: float = 0.35,
    stop_event: threading.Event | None = None,
) -> bool:
    """
    候補ペアに対して一致区間内の実フレーム3点(20%, 50%, 80%)を抽出し、
    縦方向64bit dHashとHSV色ヒストグラム相関で誤検出を除外する精密検証を行う。
    """
    if stop_event is not None and stop_event.is_set():
        return False

    cap_p = cv2.VideoCapture(parent_path)
    cap_c = cv2.VideoCapture(child_path)
    if not cap_p.isOpened() or not cap_c.isOpened():
        cap_p.release()
        cap_c.release()
        return True

    v_dists = []
    h_dists = []
    corrs = []

    match_span = (
        max(1.0, match_end_sec - start_sec)
        if match_end_sec is not None and match_end_sec > start_sec
        else max(1.0, child_duration - child_start_sec)
    )

    try:
        for ratio in (0.20, 0.50, 0.80):
            if stop_event is not None and stop_event.is_set():
                return False
            tc = min(max(0.0, child_duration - 0.1), max(0.0, child_start_sec + match_span * ratio))
            tp = max(0.0, start_sec + (tc - child_start_sec))

            cap_c.set(cv2.CAP_PROP_POS_MSEC, tc * 1000.0)
            rc, fc = cap_c.read()
            if not rc or fc is None:
                continue

            hc, vc, hist_c = _compute_hv_dhash_and_hsv_hist(fc)

            best_vd = 64
            best_hd = 64
            best_corr = -1.0

            # まず位相ズレ 0.0秒 を確認し、十分一致していれば追加シークを省略して高速化する
            for delta in (0.0, -0.5, 0.5):
                cand_tp = max(0.0, tp + delta)
                cap_p.set(cv2.CAP_PROP_POS_MSEC, cand_tp * 1000.0)
                rp, fp = cap_p.read()
                if not rp or fp is None:
                    continue

                hp, vp, hist_p = _compute_hv_dhash_and_hsv_hist(fp)
                hd = (hc ^ hp).bit_count()
                vd = (vc ^ vp).bit_count()
                corr = float(cv2.compareHist(hist_c, hist_p, cv2.HISTCMP_CORREL))

                if vd < best_vd:
                    best_vd = vd
                if hd < best_hd:
                    best_hd = hd
                if corr > best_corr:
                    best_corr = corr

                if delta == 0.0 and best_vd <= 12 and best_corr >= 0.50:
                    break

            if best_corr > -1.0:
                v_dists.append(best_vd)
                h_dists.append(best_hd)
                corrs.append(best_corr)
    except Exception:
        return True
    finally:
        cap_p.release()
        cap_c.release()

    if not v_dists:
        return True

    med_vd = float(np.median(v_dists))
    med_hd = float(np.median(h_dists))
    med_corr = float(np.median(corrs))

    if med_vd > max_v_dist:
        return False
    # 縦横dHashが非常に強く一致している場合(色調変換・モノクロ化等)は色相関の基準を緩和する
    if med_vd <= 10 and med_hd <= 10:
        return med_corr >= 0.20
    return med_corr >= min_hist_corr


def find_containment_pairs(
    db_path: str = DUPLICATES_DB_PATH,
    favorites_db_path: str = FAVORITES_DB_PATH,
    target_library: str | None = None,
    same_library_only: bool = True,
    verify_visual: bool = True,
    min_child_duration: float = 3.0,
    min_duration_diff: float = 2.0,
    min_coverage: float = 0.75,
    min_similarity: float = 0.88,
    max_vote_dist: int = 8,
    max_verify_dist: int = 10,
    stop_event: threading.Event | None = None,
) -> list[dict]:
    """
    キャッシュされたタイムラインハッシュから「親動画(長尺)が子動画(切り抜き)を内包するペア」を検出する。
    """
    if stop_event is not None and stop_event.is_set():
        return []

    init_containment_db(db_path)

    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM video_timeline_hashes ORDER BY duration ASC, rel_path ASC"
        )
        rows = [dict(r) for r in cursor.fetchall()]

    favorite_filenames: set[str] = set()
    if favorites_db_path and os.path.exists(favorites_db_path):
        try:
            with sqlite3.connect(favorites_db_path) as fav_conn:
                fav_cursor = fav_conn.cursor()
                fav_cursor.execute("SELECT filename FROM favorites")
                favorite_filenames = {r[0] for r in fav_cursor.fetchall()}
        except sqlite3.OperationalError:
            favorite_filenames = set()

    # 実ファイルが存在し、有効フレームを持つ動画のみロード
    items = []
    for r in rows:
        full_path = os.path.join(MEDIA_DIR, r["rel_path"].replace("/", os.sep))
        if not os.path.exists(full_path):
            continue
        arr = np.frombuffer(r["hashes_blob"], dtype=np.uint64)
        hashes_list = [int(x) for x in arr]
        valid_indices = [idx for idx, h in enumerate(hashes_list) if h != 0]
        if len(valid_indices) < 3:
            continue

        r["full_path"] = full_path
        r["hashes"] = hashes_list
        r["valid_indices"] = valid_indices
        r["aspect"] = (r["width"] / r["height"]) if r["height"] > 0 else 1.0
        items.append(r)

    n = len(items)
    if n < 2:
        return []

    # 1. Multi-Index Hashing (64bit -> 16bit x 4バンド) による転置インデックス構築
    band_indexes: list[dict[int, list[tuple[int, int]]]] = [
        defaultdict(list) for _ in range(4)
    ]
    for v_idx, item in enumerate(items):
        hashes = item["hashes"]
        for t in item["valid_indices"]:
            h = hashes[t]
            band_indexes[0][h & 0xFFFF].append((v_idx, t))
            band_indexes[1][(h >> 16) & 0xFFFF].append((v_idx, t))
            band_indexes[2][(h >> 32) & 0xFFFF].append((v_idx, t))
            band_indexes[3][(h >> 48) & 0xFFFF].append((v_idx, t))

    pairs = []

    # 2. 各動画(child)について、より長い動画(parent)に対するオフセット投票を行う
    for c_idx, child in enumerate(items):
        if stop_event is not None and stop_event.is_set():
            return []
        if child["duration"] < min_child_duration:
            continue

        c_hashes = child["hashes"]
        c_valid = child["valid_indices"]
        c_valid_count = len(c_valid)
        c_dur = child["duration"]
        c_aspect = child["aspect"]
        c_interval = child["interval_sec"]

        # 投票計算: parent_idx -> { offset -> vote_count }
        # 長尺の子動画でも高速に投票できるよう、最大 MAX_QUERY_FRAMES 点に等間隔サンプリングしてクエリする
        if c_valid_count > MAX_QUERY_FRAMES:
            step = c_valid_count / MAX_QUERY_FRAMES
            query_indices = [c_valid[int(i * step)] for i in range(MAX_QUERY_FRAMES)]
        else:
            query_indices = c_valid

        votes: dict[int, dict[int, int]] = defaultdict(lambda: defaultdict(int))

        for t_c in query_indices:
            h_c = c_hashes[t_c]
            chunks = (
                h_c & 0xFFFF,
                (h_c >> 16) & 0xFFFF,
                (h_c >> 32) & 0xFFFF,
                (h_c >> 48) & 0xFFFF,
            )
            seen_for_frame: set[tuple[int, int]] = set()

            for b in range(4):
                postings = band_indexes[b].get(chunks[b])
                if not postings or len(postings) > MAX_BUCKET_POSTINGS:
                    continue

                for p_idx, t_p in postings:
                    if p_idx <= c_idx:
                        # items は duration 昇順のため、p_idx > c_idx のみ親候補になり得る
                        continue
                    key = (p_idx, t_p)
                    if key in seen_for_frame:
                        continue
                    seen_for_frame.add(key)

                    parent = items[p_idx]
                    if same_library_only and parent["library"] != child["library"]:
                        continue
                    if (parent["duration"] - c_dur) < min_duration_diff:
                        continue
                    if abs(parent["aspect"] - c_aspect) > 0.12:
                        continue

                    # ライブラリ絞り込みが指定されている場合、対象外ならスキップ
                    if target_library:
                        if same_library_only:
                            if child["library"] != target_library:
                                continue
                        elif (
                            child["library"] != target_library
                            and parent["library"] != target_library
                        ):
                            continue

                    h_p = parent["hashes"][t_p]
                    if (h_c ^ h_p).bit_count() <= max_vote_dist:
                        offset = t_p - t_c
                        if -2 <= offset <= (len(parent["hashes"]) - len(c_hashes) + 2):
                            votes[p_idx][offset] += 1

        # 3. 投票が集中した親候補に対して精密検証を実施
        min_votes_required = max(3, int(len(query_indices) * 0.20))

        for p_idx, offset_counts in votes.items():
            # ±1フレームの揺らぎを合算したベストオフセットを探索
            best_offset = None
            best_window_votes = 0
            for off in offset_counts:
                w_votes = (
                    offset_counts.get(off - 1, 0)
                    + offset_counts[off]
                    + offset_counts.get(off + 1, 0)
                )
                if w_votes > best_window_votes:
                    best_window_votes = w_votes
                    best_offset = off

            if best_offset is None or best_window_votes < min_votes_required:
                continue

            parent = items[p_idx]
            (
                coverage,
                avg_sim,
                matched_frames,
                valid_frames,
                first_matched_idx,
                last_matched_idx,
            ) = _verify_containment_alignment(
                parent["hashes"],
                c_hashes,
                best_offset,
                max_frame_dist=max_verify_dist,
            )

            if (
                matched_frames >= 3
                and coverage >= min_coverage
                and avg_sim >= min_similarity
            ):
                # 先頭1秒以内(<=2フレーム)から一致している通常の切り抜きは 0.0秒 開始として扱う
                eff_first_idx = 0 if first_matched_idx <= 2 else first_matched_idx
                # 親側開始位置が負にならないよう補正して親子の同期オフセットを維持する
                if best_offset + eff_first_idx < 0:
                    eff_first_idx = max(eff_first_idx, -best_offset)

                offset_sec = best_offset * c_interval
                child_start_sec = round(eff_first_idx * c_interval, 1)
                start_sec = round(max(0.0, offset_sec + child_start_sec), 1)

                if len(c_hashes) - 1 - last_matched_idx <= 2:
                    child_end_sec = c_dur
                else:
                    child_end_sec = min(c_dur, (last_matched_idx + 1) * c_interval)
                end_sec = round(
                    min(parent["duration"], max(start_sec, offset_sec + child_end_sec)),
                    1,
                )

                parent_tags = read_nfo_tags(parent["full_path"])
                child_tags = read_nfo_tags(child["full_path"])
                c_unique_ratio = (
                    len({c_hashes[idx] for idx in c_valid}) / c_valid_count
                    if c_valid_count > 0
                    else 0.0
                )

                pair_id = f"{parent['rel_path']}>>{child['rel_path']}"
                pairs.append({
                    "pair_id": pair_id,
                    "coverage": round(coverage * 100.0, 1),
                    "similarity": round(avg_sim * 100.0, 1),
                    "matched_frames": matched_frames,
                    "valid_child_frames": valid_frames,
                    "match_start_sec": start_sec,
                    "match_end_sec": end_sec,
                    "child_match_start_sec": child_start_sec,
                    "_needs_visual_verify": (
                        (avg_sim * 100.0) < 94.0
                        or valid_frames < 15
                        or c_unique_ratio < 0.50
                    ),
                    "parent": {
                        "rel_path": parent["rel_path"],
                        "full_path": parent["full_path"],
                        "filename": parent["filename"],
                        "library": parent["library"],
                        "file_size": parent["file_size"],
                        "mtime": parent["mtime"],
                        "duration": parent["duration"],
                        "width": parent["width"],
                        "height": parent["height"],
                        "is_favorite": parent["filename"] in favorite_filenames,
                        "tags": parent_tags,
                        "tag_count": len(parent_tags),
                    },
                    "child": {
                        "rel_path": child["rel_path"],
                        "full_path": child["full_path"],
                        "filename": child["filename"],
                        "library": child["library"],
                        "file_size": child["file_size"],
                        "mtime": child["mtime"],
                        "duration": child["duration"],
                        "width": child["width"],
                        "height": child["height"],
                        "is_favorite": child["filename"] in favorite_filenames,
                        "tags": child_tags,
                        "tag_count": len(child_tags),
                    },
                })

    # 4. 誤検出リスクのある候補(一致度94%未満 / 短尺 / 動きの少ない動画)を実フレーム検証で絞り込む
    if verify_visual and pairs:
        verified_pairs = []
        to_verify = []
        for p in pairs:
            needs_check = p.pop("_needs_visual_verify", True)
            if needs_check:
                to_verify.append(p)
            else:
                verified_pairs.append(p)

        if to_verify and not (stop_event is not None and stop_event.is_set()):
            executor = ThreadPoolExecutor(max_workers=4)
            try:
                next_idx = 0
                future_to_pair = {}
                pending = set()

                while next_idx < len(to_verify) and len(pending) < 4:
                    if stop_event is not None and stop_event.is_set():
                        break
                    p = to_verify[next_idx]
                    fut = executor.submit(
                        _verify_containment_visual,
                        p["parent"]["full_path"],
                        p["child"]["full_path"],
                        p["match_start_sec"],
                        p["child"]["duration"],
                        p["child_match_start_sec"],
                        p["match_end_sec"],
                        16,
                        0.35,
                        stop_event,
                    )
                    future_to_pair[fut] = p
                    pending.add(fut)
                    next_idx += 1

                while pending:
                    done_futures, pending = wait(
                        pending,
                        timeout=0.2,
                        return_when=FIRST_COMPLETED,
                    )
                    is_stopping = stop_event is not None and stop_event.is_set()

                    for future in done_futures:
                        pair = future_to_pair.pop(future, None)
                        if pair is None or is_stopping:
                            continue
                        try:
                            if future.result():
                                verified_pairs.append(pair)
                        except Exception:
                            verified_pairs.append(pair)

                    if is_stopping:
                        for fut in list(pending):
                            if fut.cancel():
                                pending.discard(fut)
                                future_to_pair.pop(fut, None)
                        continue

                    while next_idx < len(to_verify) and len(pending) < 4:
                        if stop_event is not None and stop_event.is_set():
                            break
                        p = to_verify[next_idx]
                        fut = executor.submit(
                            _verify_containment_visual,
                            p["parent"]["full_path"],
                            p["child"]["full_path"],
                            p["match_start_sec"],
                            p["child"]["duration"],
                            p["child_match_start_sec"],
                            p["match_end_sec"],
                            16,
                            0.35,
                            stop_event,
                        )
                        future_to_pair[fut] = p
                        pending.add(fut)
                        next_idx += 1
            finally:
                executor.shutdown(wait=True, cancel_futures=True)

        if stop_event is not None and stop_event.is_set():
            return []
        pairs = verified_pairs
    else:
        for p in pairs:
            p.pop("_needs_visual_verify", None)

    # カバー率 → 一致度 → 子動画のファイルサイズが大きい順にソート
    pairs.sort(
        key=lambda p: (p["coverage"], p["similarity"], p["child"]["file_size"]),
        reverse=True,
    )
    return pairs


def rebuild_containment_pairs_cache(
    db_path: str = DUPLICATES_DB_PATH,
    favorites_db_path: str = FAVORITES_DB_PATH,
    same_library_only: bool = True,
    verify_visual: bool = True,
    min_child_duration: float = 3.0,
    min_duration_diff: float = 2.0,
    min_coverage: float = 0.75,
    min_similarity: float = 0.88,
    stop_event: threading.Event | None = None,
) -> int | None:
    """
    全キャッシュ動画から内包ペアを計算し、containment_pairs テーブルへ保存する。
    保存したペア件数を返す。途中で停止された場合は既存テーブルを変更せず None を返す。
    """
    init_containment_db(db_path)
    pairs = find_containment_pairs(
        db_path=db_path,
        favorites_db_path=favorites_db_path,
        target_library=None,
        same_library_only=same_library_only,
        verify_visual=verify_visual,
        min_child_duration=min_child_duration,
        min_duration_diff=min_duration_diff,
        min_coverage=min_coverage,
        min_similarity=min_similarity,
        stop_event=stop_event,
    )

    if stop_event is not None and stop_event.is_set():
        return None

    rows = [
        (
            p["pair_id"],
            p["parent"]["rel_path"],
            p["child"]["rel_path"],
            p["parent"]["library"],
            p["child"]["library"],
            p["coverage"],
            p["similarity"],
            p["matched_frames"],
            p["valid_child_frames"],
            p["match_start_sec"],
            p["match_end_sec"],
            p.get("child_match_start_sec", 0.0),
        )
        for p in pairs
    ]

    with sqlite3.connect(db_path) as conn:
        conn.execute("DELETE FROM containment_pairs")
        if rows:
            conn.executemany("""
                INSERT OR REPLACE INTO containment_pairs (
                    pair_id, parent_rel_path, child_rel_path,
                    parent_library, child_library,
                    coverage, similarity, matched_frames, valid_child_frames,
                    match_start_sec, match_end_sec, child_match_start_sec, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            """, rows)
        conn.commit()

    return len(rows)


def get_cached_containment_pairs(
    db_path: str = DUPLICATES_DB_PATH,
    favorites_db_path: str = FAVORITES_DB_PATH,
    target_library: str | None = None,
    same_library_only: bool = True,
) -> list[dict]:
    """
    containment_pairs テーブルにキャッシュされた検出結果を高速に読み出して返す（再計算なし）。
    """
    init_containment_db(db_path)

    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        base_sql = """
            SELECT
                cp.*,
                p.filename AS p_filename, p.library AS p_library, p.file_size AS p_file_size,
                p.mtime AS p_mtime, p.duration AS p_duration, p.width AS p_width, p.height AS p_height,
                c.filename AS c_filename, c.library AS c_library, c.file_size AS c_file_size,
                c.mtime AS c_mtime, c.duration AS c_duration, c.width AS c_width, c.height AS c_height
            FROM containment_pairs cp
            JOIN video_timeline_hashes p ON cp.parent_rel_path = p.rel_path
            JOIN video_timeline_hashes c ON cp.child_rel_path = c.rel_path
        """
        if target_library and same_library_only:
            cursor.execute(
                base_sql + " WHERE cp.parent_library = ? AND cp.child_library = ? "
                "ORDER BY cp.coverage DESC, cp.similarity DESC, c.file_size DESC",
                (target_library, target_library),
            )
        elif target_library:
            cursor.execute(
                base_sql + " WHERE cp.parent_library = ? OR cp.child_library = ? "
                "ORDER BY cp.coverage DESC, cp.similarity DESC, c.file_size DESC",
                (target_library, target_library),
            )
        elif same_library_only:
            cursor.execute(
                base_sql + " WHERE cp.parent_library = cp.child_library "
                "ORDER BY cp.coverage DESC, cp.similarity DESC, c.file_size DESC"
            )
        else:
            cursor.execute(
                base_sql + " ORDER BY cp.coverage DESC, cp.similarity DESC, c.file_size DESC"
            )
        rows = [dict(r) for r in cursor.fetchall()]

    if not rows:
        return []

    ignored_pairs = get_ignored_pair_set("containment", db_path)

    favorite_filenames: set[str] = set()
    if favorites_db_path and os.path.exists(favorites_db_path):
        try:
            with sqlite3.connect(favorites_db_path) as fav_conn:
                fav_cursor = fav_conn.cursor()
                fav_cursor.execute("SELECT filename FROM favorites")
                favorite_filenames = {r[0] for r in fav_cursor.fetchall()}
        except sqlite3.OperationalError:
            favorite_filenames = set()

    pairs = []
    for r in rows:
        if ignored_pairs and (r["parent_rel_path"], r["child_rel_path"]) in ignored_pairs:
            continue
        p_full = os.path.join(MEDIA_DIR, r["parent_rel_path"].replace("/", os.sep))
        c_full = os.path.join(MEDIA_DIR, r["child_rel_path"].replace("/", os.sep))
        if not os.path.exists(p_full) or not os.path.exists(c_full):
            continue

        p_tags = read_nfo_tags(p_full)
        c_tags = read_nfo_tags(c_full)

        pairs.append({
            "pair_id": r["pair_id"],
            "coverage": r["coverage"],
            "similarity": r["similarity"],
            "matched_frames": r["matched_frames"],
            "valid_child_frames": r["valid_child_frames"],
            "match_start_sec": r["match_start_sec"],
            "match_end_sec": r["match_end_sec"],
            "child_match_start_sec": r.get("child_match_start_sec", 0.0) or 0.0,
            "parent": {
                "rel_path": r["parent_rel_path"],
                "full_path": p_full,
                "filename": r["p_filename"],
                "library": r["p_library"],
                "file_size": r["p_file_size"],
                "mtime": r["p_mtime"],
                "duration": r["p_duration"],
                "width": r["p_width"],
                "height": r["p_height"],
                "is_favorite": r["p_filename"] in favorite_filenames,
                "tags": p_tags,
                "tag_count": len(p_tags),
            },
            "child": {
                "rel_path": r["child_rel_path"],
                "full_path": c_full,
                "filename": r["c_filename"],
                "library": r["c_library"],
                "file_size": r["c_file_size"],
                "mtime": r["c_mtime"],
                "duration": r["c_duration"],
                "width": r["c_width"],
                "height": r["c_height"],
                "is_favorite": r["c_filename"] in favorite_filenames,
                "tags": c_tags,
                "tag_count": len(c_tags),
            },
        })

    return pairs

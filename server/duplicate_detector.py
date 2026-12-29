import os
import sqlite3
import threading
import cv2
import numpy as np
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from pathlib import Path
from tqdm import tqdm

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MEDIA_DIR = os.path.join(BASE_DIR, "media")
TRASH_DIR = os.path.join(MEDIA_DIR, "trash")
DATA_DIR = os.path.join(BASE_DIR, "data")
DUPLICATES_DB_PATH = os.path.join(DATA_DIR, "duplicates.db")
FAVORITES_DB_PATH = os.path.join(DATA_DIR, "favorites.db")
DB_PATH = DUPLICATES_DB_PATH

SAMPLE_RATIOS = (0.10, 0.30, 0.50, 0.70, 0.90)
BLANK_STD_THRESHOLD = 4.0  # これ未満の標準偏差は単色（黒画面・白画面）フレームとみなす


def normalize_rel_path(video_path: str) -> str:
    """mediaディレクトリからの相対パスをスラッシュ区切りで正規化する"""
    rel = os.path.relpath(os.path.abspath(video_path), os.path.abspath(MEDIA_DIR))
    return rel.replace("\\", "/")


def init_duplicates_db(db_path: str = DB_PATH):
    """重複検出用のキャッシュテーブルおよび無視ペアテーブルを初期化する"""
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    with sqlite3.connect(db_path) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS video_hashes (
                rel_path TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                library TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                mtime REAL NOT NULL,
                duration REAL NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                fps REAL NOT NULL,
                frame_hashes TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ignored_duplicate_pairs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mode TEXT NOT NULL,
                path_a TEXT NOT NULL,
                path_b TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(mode, path_a, path_b)
            )
        """)
        conn.commit()


def _normalize_ignored_rel_path(rel_path: str) -> str:
    return rel_path.replace("\\", "/").strip().strip("/")


def _canonicalize_ignored_pair(mode: str, rel_path_a: str, rel_path_b: str) -> tuple[str, str]:
    if mode not in ("exact", "containment"):
        raise ValueError(f"不正なモードです: {mode}")
    a = _normalize_ignored_rel_path(rel_path_a)
    b = _normalize_ignored_rel_path(rel_path_b)
    if not a or not b or a == b:
        raise ValueError("比較対象のパスが不正です")
    if mode == "exact":
        return (a, b) if a < b else (b, a)
    return (a, b)


def add_ignored_duplicate_pairs(
    mode: str,
    pairs: list[tuple[str, str]],
    db_path: str = DB_PATH,
) -> list[dict]:
    """
    指定したペアを無視リストへ登録する。
    登録済み・新規登録分を含む各ペアのレコード情報（id, mode, path_a, path_b）を返す。
    """
    init_duplicates_db(db_path)
    normalized_pairs = []
    seen = set()
    for pa, pb in pairs:
        canon = _canonicalize_ignored_pair(mode, pa, pb)
        if canon not in seen:
            seen.add(canon)
            normalized_pairs.append(canon)

    if not normalized_pairs:
        return []

    records = []
    with sqlite3.connect(db_path) as conn:
        conn.executemany(
            """
            INSERT OR IGNORE INTO ignored_duplicate_pairs (mode, path_a, path_b)
            VALUES (?, ?, ?)
            """,
            [(mode, pa, pb) for pa, pb in normalized_pairs],
        )
        conn.commit()
        cursor = conn.cursor()
        for pa, pb in normalized_pairs:
            cursor.execute(
                """
                SELECT id, mode, path_a, path_b, created_at
                FROM ignored_duplicate_pairs
                WHERE mode = ? AND path_a = ? AND path_b = ?
                """,
                (mode, pa, pb),
            )
            row = cursor.fetchone()
            if row:
                records.append({
                    "id": row[0],
                    "mode": row[1],
                    "path_a": row[2],
                    "path_b": row[3],
                    "created_at": _format_sqlite_utc_timestamp(row[4]),
                })
    return records


def remove_ignored_duplicate_pair(
    pair_id: int | None = None,
    mode: str | None = None,
    path_a: str | None = None,
    path_b: str | None = None,
    db_path: str = DB_PATH,
) -> bool:
    """無視リストから指定ペアを削除（無視解除）する。削除できた場合 True を返す。"""
    init_duplicates_db(db_path)
    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        if pair_id is not None:
            cursor.execute("DELETE FROM ignored_duplicate_pairs WHERE id = ?", (pair_id,))
        elif mode and path_a and path_b:
            canon_a, canon_b = _canonicalize_ignored_pair(mode, path_a, path_b)
            cursor.execute(
                "DELETE FROM ignored_duplicate_pairs WHERE mode = ? AND path_a = ? AND path_b = ?",
                (mode, canon_a, canon_b),
            )
        else:
            raise ValueError("削除対象の id または (mode, path_a, path_b) を指定してください")
        deleted = cursor.rowcount > 0
        conn.commit()
    return deleted


def get_ignored_pair_set(mode: str, db_path: str = DB_PATH) -> set[tuple[str, str]]:
    """指定モードで無視登録されている (path_a, path_b) のセットを返す"""
    init_duplicates_db(db_path)
    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT path_a, path_b FROM ignored_duplicate_pairs WHERE mode = ?",
            (mode,),
        )
        return {(row[0], row[1]) for row in cursor.fetchall()}


def list_ignored_duplicate_pairs(
    mode: str | None = None,
    target_library: str | None = None,
    db_path: str = DB_PATH,
) -> list[dict]:
    """無視登録済みのペア一覧を新しい順で返す"""
    init_duplicates_db(db_path)
    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        if mode in ("exact", "containment"):
            cursor.execute(
                """
                SELECT id, mode, path_a, path_b, created_at
                FROM ignored_duplicate_pairs
                WHERE mode = ?
                ORDER BY created_at DESC, id DESC
                """,
                (mode,),
            )
        else:
            cursor.execute(
                """
                SELECT id, mode, path_a, path_b, created_at
                FROM ignored_duplicate_pairs
                ORDER BY created_at DESC, id DESC
                """
            )
        rows = cursor.fetchall()

    items = []
    for row_id, row_mode, path_a, path_b, created_at in rows:
        parts_a = path_a.split("/")
        parts_b = path_b.split("/")
        lib_a = parts_a[0] if len(parts_a) > 1 else ""
        lib_b = parts_b[0] if len(parts_b) > 1 else ""
        if target_library and lib_a != target_library and lib_b != target_library:
            continue
        full_a = os.path.join(MEDIA_DIR, path_a.replace("/", os.sep))
        full_b = os.path.join(MEDIA_DIR, path_b.replace("/", os.sep))
        items.append({
            "id": row_id,
            "mode": row_mode,
            "path_a": path_a,
            "path_b": path_b,
            "filename_a": parts_a[-1],
            "filename_b": parts_b[-1],
            "library_a": lib_a,
            "library_b": lib_b,
            "exists_a": os.path.exists(full_a),
            "exists_b": os.path.exists(full_b),
            "created_at": _format_sqlite_utc_timestamp(created_at),
        })
    return items


def compute_frame_dhash_128(frame: np.ndarray) -> str:
    """
    1フレームから128bit（横方向64bit + 縦方向64bit）のdHash（32文字の16進数）を計算する。
    真っ黒・真っ白などの単色フレームの場合は 'BLANK:<mean>' を返す。
    """
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    std_val = float(np.std(gray))
    if std_val < BLANK_STD_THRESHOLD:
        mean_bucket = int(round(float(np.mean(gray)) / 16.0))
        return f"BLANK:{mean_bucket}"

    # 横方向の勾配 (9x8 -> 8x8 = 64bit)
    resized_h = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff_h = (resized_h[:, 1:] > resized_h[:, :-1]).flatten()

    # 縦方向の勾配 (8x9 -> 8x8 = 64bit)
    resized_v = cv2.resize(gray, (8, 9), interpolation=cv2.INTER_AREA)
    diff_v = (resized_v[1:, :] > resized_v[:-1, :]).flatten()

    bits_h = int("".join("1" if b else "0" for b in diff_h), 2)
    bits_v = int("".join("1" if b else "0" for b in diff_v), 2)
    return f"{bits_h:016x}{bits_v:016x}"


def extract_video_signature(
    video_path: str,
    stop_event: threading.Event | None = None,
) -> dict | None:
    """
    動画ファイルからメタデータ（再生時間・解像度・FPS）と5フレームの知覚ハッシュを抽出する。
    """
    if stop_event is not None and stop_event.is_set():
        return None

    try:
        stat = os.stat(video_path)
    except OSError:
        return None

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return None

    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)

        if total_frames <= 0 or width <= 0 or height <= 0:
            return None

        duration = (total_frames / fps) if fps > 0 else 0.0

        hashes = []
        for ratio in SAMPLE_RATIOS:
            if stop_event is not None and stop_event.is_set():
                return None
            target_idx = max(0, min(total_frames - 1, int(total_frames * ratio)))
            cap.set(cv2.CAP_PROP_POS_FRAMES, target_idx)
            ret, frame = cap.read()
            if not ret or frame is None:
                # シーク失敗時は先頭フレームでフォールバック試行
                cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                ret, frame = cap.read()
                if not ret or frame is None:
                    return None
            hashes.append(compute_frame_dhash_128(frame))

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
            "duration": round(duration, 3),
            "width": width,
            "height": height,
            "fps": round(fps, 3),
            "frame_hashes": ";".join(hashes),
        }
    finally:
        cap.release()


def collect_video_files(target_dir: str = MEDIA_DIR) -> list[str]:
    """指定ディレクトリ配下のMP4ファイルを収集する（trashフォルダは除外）"""
    norm_trash = os.path.normcase(os.path.normpath(TRASH_DIR))
    video_files = []

    for root, dirs, files in os.walk(target_dir):
        norm_root = os.path.normcase(os.path.normpath(root))
        if norm_root == norm_trash or norm_root.startswith(norm_trash + os.sep):
            dirs[:] = []
            continue

        # サブディレクトリ走査から trash を除外
        dirs[:] = [
            d for d in dirs
            if os.path.normcase(os.path.join(norm_root, d)) != norm_trash
        ]

        for f in files:
            if f.lower().endswith(".mp4"):
                video_files.append(os.path.join(root, f))

    video_files.sort()
    return video_files


def collect_video_files_with_meta(target_dir: str = MEDIA_DIR) -> list[dict]:
    """指定ディレクトリ配下のMP4ファイルとサイズ・更新時刻メタデータを収集する（trashフォルダは除外）"""
    video_files = collect_video_files(target_dir)
    entries = []
    for vpath in video_files:
        try:
            stat = os.stat(vpath)
        except OSError:
            continue
        rel_path = normalize_rel_path(vpath)
        parts = rel_path.split("/")
        library = parts[0] if len(parts) > 1 else ""
        entries.append({
            "rel_path": rel_path,
            "library": library,
            "file_size": stat.st_size,
            "mtime": stat.st_mtime,
        })
    return entries


def _format_sqlite_utc_timestamp(ts: str | None) -> str | None:
    """SQLiteのCURRENT_TIMESTAMP(UTC)文字列をISO8601 UTC形式へ正規化する"""
    if not ts:
        return None
    s = str(ts).strip()
    if not s:
        return None
    if "T" not in s and " " in s:
        s = s.replace(" ", "T", 1)
    if not s.endswith("Z") and "+" not in s:
        s += "Z"
    return s


def get_cached_video_count(db_path: str = DB_PATH) -> int:
    """キャッシュ済みの動画件数を返す"""
    init_duplicates_db(db_path)
    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM video_hashes")
        row = cursor.fetchone()
        return row[0] if row else 0


def get_exact_cache_stats(
    video_entries: list[dict] | None = None,
    target_dir: str = MEDIA_DIR,
    db_path: str = DB_PATH,
) -> dict:
    """
    同一動画検出(video_hashes)のキャッシュ化状況をスキャンなしで集計する。
    全体およびライブラリ別のキャッシュ済み・未キャッシュ・更新要・DB孤立件数を返す。
    """
    init_duplicates_db(db_path)
    if video_entries is None:
        video_entries = collect_video_files_with_meta(target_dir)

    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT rel_path, file_size, mtime FROM video_hashes")
        cached_map = {row[0]: (row[1], row[2]) for row in cursor.fetchall()}
        cursor.execute("SELECT MAX(updated_at) FROM video_hashes")
        last_updated_row = cursor.fetchone()
        last_updated_at = _format_sqlite_utc_timestamp(
            last_updated_row[0] if last_updated_row else None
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
            c_size, c_mtime = cached_map[rel_path]
            if c_size == entry["file_size"] and abs(c_mtime - entry["mtime"]) < 1e-3:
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
        "by_library": by_library,
    }


def scan_and_cache_videos(
    target_dir: str = MEDIA_DIR,
    db_path: str = DB_PATH,
    force: bool = False,
    max_workers: int = 4,
    show_progress: bool = True,
    progress_callback=None,
    stop_event: threading.Event | None = None,
) -> dict:
    """
    mediaディレクトリ内の動画を走査し、新規・更新された動画のハッシュをSQLiteにキャッシュする。
    削除された動画のキャッシュは自動的にクリーンアップする。
    stop_event がセットされた場合は未着手タスクを打ち切り、処理済み分を保存して安全終了する。
    """
    init_duplicates_db(db_path)
    video_files = collect_video_files(target_dir)

    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT rel_path, file_size, mtime FROM video_hashes")
        cached_map = {
            row[0]: (row[1], row[2]) for row in cursor.fetchall()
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
            c_size, c_mtime = cached_map[rel_path]
            # ファイルサイズと更新時刻(秒精度)が一致していればキャッシュを利用
            if c_size == stat.st_size and abs(c_mtime - stat.st_mtime) < 1e-3:
                skipped_count += 1
                continue

        to_process.append(vpath)

    # スキャン範囲がMEDIA_DIR全体かつ停止されていない場合のみ、存在しなくなったファイルのキャッシュを削除
    removed_count = 0
    if (
        not (stop_event is not None and stop_event.is_set())
        and os.path.normcase(os.path.abspath(target_dir)) == os.path.normcase(os.path.abspath(MEDIA_DIR))
    ):
        stale_paths = set(cached_map.keys()) - current_rel_paths
        if stale_paths:
            with sqlite3.connect(db_path) as conn:
                conn.executemany(
                    "DELETE FROM video_hashes WHERE rel_path = ?",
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
            desc="ハッシュ計算中",
            unit="video",
            disable=not show_progress,
            dynamic_ncols=True,
        )
        done_so_far = 0
        executor = ThreadPoolExecutor(max_workers=max_workers)
        try:
            next_idx = 0
            pending = set()

            # 停止時に未着手タスクを即座に打ち切れるよう、並列数分だけ段階的に投入する
            while next_idx < total_to_process and len(pending) < max_workers:
                if stop_event is not None and stop_event.is_set():
                    break
                pending.add(
                    executor.submit(extract_video_signature, to_process[next_idx], stop_event)
                )
                next_idx += 1

            while pending:
                done_futures, pending = wait(
                    pending,
                    timeout=0.2,
                    return_when=FIRST_COMPLETED,
                )
                is_stopping = stop_event is not None and stop_event.is_set()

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
                                sig["fps"],
                                sig["frame_hashes"],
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
                        _save_hash_batch(db_path, batch_rows)
                        saved_in_run += len(batch_rows)
                        batch_rows.clear()

                if done_futures:
                    _emit_progress(done_so_far)

                if is_stopping:
                    for fut in list(pending):
                        if fut.cancel():
                            pending.discard(fut)
                    continue

                while next_idx < total_to_process and len(pending) < max_workers:
                    if stop_event is not None and stop_event.is_set():
                        break
                    pending.add(
                        executor.submit(extract_video_signature, to_process[next_idx], stop_event)
                    )
                    next_idx += 1
        finally:
            executor.shutdown(wait=True, cancel_futures=True)
            pbar.close()
            if batch_rows:
                _save_hash_batch(db_path, batch_rows)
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


def _save_hash_batch(db_path: str, rows: list[tuple]):
    with sqlite3.connect(db_path) as conn:
        conn.executemany("""
            INSERT OR REPLACE INTO video_hashes (
                rel_path, filename, library, file_size, mtime,
                duration, width, height, fps, frame_hashes, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        """, rows)
        conn.commit()


def _parse_hashes(frame_hashes_str: str) -> list[int | str]:
    """16進数ハッシュ文字列をint（またはBLANK文字列）のリストに変換して高速比較可能にする"""
    result = []
    for h in frame_hashes_str.split(";"):
        if h.startswith("BLANK:"):
            result.append(h)
        else:
            result.append(int(h, 16))
    return result


def compare_signatures(
    parsed_a: list[int | str],
    parsed_b: list[int | str],
    max_single_frame_dist: int = 18,
) -> float | None:
    """
    2つの動画の5フレームハッシュを比較し、類似度 (0.0〜1.0) を返す。
    別動画と判定した場合は None を返す。
    """
    if len(parsed_a) != len(parsed_b) or not parsed_a:
        return None

    total_distance = 0
    valid_frames = 0
    blank_matches = 0

    for ha, hb in zip(parsed_a, parsed_b):
        is_blank_a = isinstance(ha, str)
        is_blank_b = isinstance(hb, str)

        if is_blank_a and is_blank_b:
            if ha == hb:
                blank_matches += 1
                continue
            else:
                return None
        elif is_blank_a or is_blank_b:
            # 片方だけが単色フレームの場合は不一致
            return None
        else:
            dist = (ha ^ hb).bit_count()
            if dist > max_single_frame_dist:
                return None
            total_distance += dist
            valid_frames += 1

    # 非単色フレームが1枚もない（全フレーム真っ黒など）の場合は誤検出防止のため除外
    if valid_frames == 0:
        return None

    similarity = 1.0 - (total_distance / (128.0 * valid_frames))
    return similarity


def read_nfo_tags(video_full_path: str) -> list[str]:
    """動画に対応する .nfo ファイルからタグ一覧を読み取る"""
    nfo_path = os.path.splitext(video_full_path)[0] + ".nfo"
    if not os.path.exists(nfo_path):
        return []
    try:
        tree = ET.parse(nfo_path)
        root = tree.getroot()
        tags = []
        for elem in root.findall("tag"):
            if elem.text and elem.text.strip():
                tags.append(elem.text.strip())
        return tags
    except Exception:
        return []


def merge_nfo_tags(tags_to_add: list[str], target_video_full_path: str) -> int:
    """
    指定したタグ一覧を target_video_full_path に対応する .nfo ファイルにマージ（追記）する。
    新規追加されたタグの個数を返す。
    """
    if not tags_to_add:
        return 0

    target_nfo_path = os.path.splitext(target_video_full_path)[0] + ".nfo"
    if os.path.exists(target_nfo_path):
        try:
            tree = ET.parse(target_nfo_path)
            root = tree.getroot()
        except ET.ParseError:
            root = ET.Element("movie")
            tree = ET.ElementTree(root)
    else:
        root = ET.Element("movie")
        tree = ET.ElementTree(root)

    existing_tags = set()
    for tag_elem in root.findall("tag"):
        if tag_elem.text and tag_elem.text.strip():
            existing_tags.add(tag_elem.text.strip())

    added_count = 0
    for tag in tags_to_add:
        clean_tag = tag.strip()
        if clean_tag and clean_tag not in existing_tags:
            tag_elem = ET.SubElement(root, "tag")
            tag_elem.text = clean_tag
            existing_tags.add(clean_tag)
            added_count += 1

    if added_count > 0:
        if hasattr(ET, "indent"):
            ET.indent(tree, space="  ", level=0)
        tree.write(target_nfo_path, encoding="utf-8", xml_declaration=True)

    return added_count


def remove_cached_video_hash(rel_path: str, db_path: str = DB_PATH):
    """ゴミ箱へ移動した動画のキャッシュレコードを video_hashes から削除する"""
    norm_rel = rel_path.replace("\\", "/")
    with sqlite3.connect(db_path) as conn:
        conn.execute("DELETE FROM video_hashes WHERE rel_path = ?", (norm_rel,))
        conn.commit()


def find_duplicate_groups(
    db_path: str = DUPLICATES_DB_PATH,
    similarity_threshold: float = 0.92,
    max_duration_diff: float = 0.6,
    target_library: str | None = None,
    favorites_db_path: str = FAVORITES_DB_PATH,
) -> list[dict]:
    """
    キャッシュされたハッシュから重複動画グループを検出して返す。
    """
    init_duplicates_db(db_path)

    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute("SELECT * FROM video_hashes ORDER BY duration ASC, rel_path ASC")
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

    # 実ファイルが存在するもののみ対象にする
    valid_items = []
    for r in rows:
        full_path = os.path.join(MEDIA_DIR, r["rel_path"].replace("/", os.sep))
        if not os.path.exists(full_path):
            continue
        r["full_path"] = full_path
        r["parsed_hashes"] = _parse_hashes(r["frame_hashes"])
        r["aspect"] = (r["width"] / r["height"]) if r["height"] > 0 else 1.0
        valid_items.append(r)

    n = len(valid_items)
    if n < 2:
        return []

    # Union-Find で重複グループを構築
    parent = list(range(n))
    pair_similarities = {}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x: int, y: int):
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[ry] = rx

    ignored_pairs = get_ignored_pair_set("exact", db_path)

    # duration でソート済みなので、再生時間が近い範囲だけをスライディングウィンドウ比較
    for i in range(n):
        item_a = valid_items[i]
        dur_a = item_a["duration"]
        rel_a = item_a["rel_path"]

        for j in range(i + 1, n):
            item_b = valid_items[j]
            dur_b = item_b["duration"]

            # 再生時間の差が閾値を超えたら以降の j はすべて範囲外なので break
            allowed_diff = max(max_duration_diff, min(dur_a, dur_b) * 0.02)
            if (dur_b - dur_a) > allowed_diff:
                break

            # 無視リストに登録済みのペアはスキップ
            if ignored_pairs:
                rel_b = item_b["rel_path"]
                pair_key = (rel_a, rel_b) if rel_a < rel_b else (rel_b, rel_a)
                if pair_key in ignored_pairs:
                    continue

            # アスペクト比が大きく異なる場合はスキップ
            if abs(item_a["aspect"] - item_b["aspect"]) > 0.08:
                continue

            # フレームハッシュ比較
            sim = compare_signatures(item_a["parsed_hashes"], item_b["parsed_hashes"])
            if sim is not None and sim >= similarity_threshold:
                union(i, j)
                pair_similarities[(min(i, j), max(i, j))] = sim

    # グループごとに集約
    groups_map: dict[int, list[int]] = {}
    for idx in range(n):
        root = find(idx)
        groups_map.setdefault(root, []).append(idx)

    duplicate_groups = []
    for indices in groups_map.values():
        if len(indices) < 2:
            continue

        # target_library が指定されている場合、グループ内にそのライブラリの動画が1つでも含まれるもののみ抽出
        if target_library:
            if not any(valid_items[idx]["library"] == target_library for idx in indices):
                continue

        # グループ内の最小・平均類似度を算出
        sims = []
        for a_idx in range(len(indices)):
            for b_idx in range(a_idx + 1, len(indices)):
                u, v = min(indices[a_idx], indices[b_idx]), max(indices[a_idx], indices[b_idx])
                if (u, v) in pair_similarities:
                    sims.append(pair_similarities[(u, v)])
        group_similarity = round(min(sims) * 100, 1) if sims else 100.0

        videos_info = []
        for idx in indices:
            item = valid_items[idx]
            tags = read_nfo_tags(item["full_path"])
            is_fav = item["filename"] in favorite_filenames
            videos_info.append({
                "rel_path": item["rel_path"],
                "full_path": item["full_path"],
                "filename": item["filename"],
                "library": item["library"],
                "file_size": item["file_size"],
                "mtime": item["mtime"],
                "duration": item["duration"],
                "width": item["width"],
                "height": item["height"],
                "fps": item["fps"],
                "is_favorite": is_fav,
                "tags": tags,
                "tag_count": len(tags),
            })

        # 解像度(画素数)が高い順 → ファイルサイズが大きい順 → お気に入り優先 → タグ数順でソート
        videos_info.sort(
            key=lambda v: (
                v["width"] * v["height"],
                v["file_size"],
                v["is_favorite"],
                v["tag_count"],
            ),
            reverse=True,
        )

        group_id = "||".join(sorted(v["rel_path"] for v in videos_info))
        duplicate_groups.append({
            "group_id": group_id,
            "similarity": group_similarity,
            "duration": videos_info[0]["duration"],
            "video_count": len(videos_info),
            "videos": videos_info,
        })

    # 一致度が高い順、次にファイルサイズ合計が大きい順にソート
    duplicate_groups.sort(
        key=lambda g: (g["similarity"], sum(v["file_size"] for v in g["videos"])),
        reverse=True,
    )
    return duplicate_groups

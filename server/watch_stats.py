import math
import os
import sqlite3
from datetime import datetime, timezone

MAX_SINGLE_RECORD_SECONDS = 86400.0


def normalize_filename(filename: str) -> str:
    """パス文字列からファイル名のみを取り出して正規化する"""
    if not filename:
        return ""
    return os.path.basename(filename.replace("\\", "/")).strip()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def init_watch_stats_db(db_path: str) -> None:
    """視聴回数・視聴時間記録用のSQLiteテーブルを初期化する"""
    parent_dir = os.path.dirname(db_path)
    if parent_dir:
        os.makedirs(parent_dir, exist_ok=True)

    with sqlite3.connect(db_path) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS video_watch_stats (
                filename TEXT PRIMARY KEY,
                play_count INTEGER NOT NULL DEFAULT 0,
                total_watch_seconds REAL NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


def record_watch_progress(
    db_path: str,
    filename: str,
    watch_seconds: float = 0.0,
    increment_play_count: bool = False,
) -> dict:
    """指定動画の視聴回数・累計視聴時間・最終視聴日時を更新して最新値を返す"""
    norm_name = normalize_filename(filename)
    if not norm_name:
        raise ValueError("ファイル名が不正です")

    if not isinstance(watch_seconds, (int, float)) or not math.isfinite(watch_seconds):
        raise ValueError("視聴時間が不正です")
    if watch_seconds < 0 or watch_seconds > MAX_SINGLE_RECORD_SECONDS:
        raise ValueError("視聴時間の値が範囲外です")

    delta_seconds = round(float(watch_seconds), 3)
    delta_plays = 1 if increment_play_count else 0

    if delta_plays == 0 and delta_seconds <= 0:
        return get_watch_stat(db_path, norm_name)

    now_iso = _utc_now_iso()

    with sqlite3.connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO video_watch_stats (
                filename,
                play_count,
                total_watch_seconds,
                last_watched_at,
                updated_at
            )
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(filename) DO UPDATE SET
                play_count = video_watch_stats.play_count + excluded.play_count,
                total_watch_seconds = ROUND(video_watch_stats.total_watch_seconds + excluded.total_watch_seconds, 3),
                last_watched_at = excluded.last_watched_at,
                updated_at = excluded.updated_at
            """,
            (norm_name, delta_plays, delta_seconds, now_iso, now_iso),
        )
        conn.commit()

        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT filename, play_count, total_watch_seconds, last_watched_at, updated_at
            FROM video_watch_stats
            WHERE filename = ?
            """,
            (norm_name,),
        )
        row = cursor.fetchone()

    return {
        "filename": row[0],
        "play_count": row[1],
        "total_watch_seconds": round(float(row[2]), 3),
        "last_watched_at": row[3],
        "updated_at": row[4],
    }


def get_watch_stat(db_path: str, filename: str) -> dict:
    """単一動画の視聴統計を取得する"""
    norm_name = normalize_filename(filename)
    if not norm_name:
        raise ValueError("ファイル名が不正です")

    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT filename, play_count, total_watch_seconds, last_watched_at, updated_at
            FROM video_watch_stats
            WHERE filename = ?
            """,
            (norm_name,),
        )
        row = cursor.fetchone()

    if not row:
        return {
            "filename": norm_name,
            "play_count": 0,
            "total_watch_seconds": 0.0,
            "last_watched_at": None,
            "updated_at": None,
        }

    return {
        "filename": row[0],
        "play_count": row[1],
        "total_watch_seconds": round(float(row[2]), 3),
        "last_watched_at": row[3],
        "updated_at": row[4],
    }


def get_all_watch_stats(db_path: str) -> dict[str, dict]:
    """全動画の視聴統計を filename -> stat の辞書で取得する"""
    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT filename, play_count, total_watch_seconds, last_watched_at, updated_at
            FROM video_watch_stats
            """
        )
        rows = cursor.fetchall()

    return {
        row[0]: {
            "play_count": row[1],
            "total_watch_seconds": round(float(row[2]), 3),
            "last_watched_at": row[3],
            "updated_at": row[4],
        }
        for row in rows
    }


def merge_watch_stats(db_path: str, source_filename: str, target_filenames: list[str]) -> bool:
    """
    重複動画の削除時に、削除元(source_filename)の視聴回数・視聴時間・最終視聴日時を
    残す動画(target_filenames)へ合算して引き継ぐ。
    """
    src_name = normalize_filename(source_filename)
    if not src_name or not target_filenames:
        return False

    targets = []
    seen = set()
    for t in target_filenames:
        norm_t = normalize_filename(t)
        if norm_t and norm_t != src_name and norm_t not in seen:
            seen.add(norm_t)
            targets.append(norm_t)

    if not targets:
        return False

    with sqlite3.connect(db_path) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT play_count, total_watch_seconds, last_watched_at
            FROM video_watch_stats
            WHERE filename = ?
            """,
            (src_name,),
        )
        src_row = cursor.fetchone()
        if not src_row:
            return False

        src_plays, src_seconds, src_last = src_row
        if (src_plays or 0) <= 0 and (src_seconds or 0.0) <= 0.0:
            return False

        now_iso = _utc_now_iso()
        merged_any = False

        for target_name in targets:
            cursor.execute(
                """
                INSERT INTO video_watch_stats (
                    filename,
                    play_count,
                    total_watch_seconds,
                    last_watched_at,
                    updated_at
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(filename) DO UPDATE SET
                    play_count = video_watch_stats.play_count + excluded.play_count,
                    total_watch_seconds = ROUND(video_watch_stats.total_watch_seconds + excluded.total_watch_seconds, 3),
                    last_watched_at = CASE
                        WHEN video_watch_stats.last_watched_at IS NULL THEN excluded.last_watched_at
                        WHEN excluded.last_watched_at IS NULL THEN video_watch_stats.last_watched_at
                        WHEN excluded.last_watched_at > video_watch_stats.last_watched_at THEN excluded.last_watched_at
                        ELSE video_watch_stats.last_watched_at
                    END,
                    updated_at = excluded.updated_at
                """,
                (target_name, int(src_plays or 0), round(float(src_seconds or 0.0), 3), src_last, now_iso),
            )
            merged_any = True

        conn.commit()
        return merged_any

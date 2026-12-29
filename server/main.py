import os
import logging
from fastapi import FastAPI, BackgroundTasks, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import yt_dlp
from dotenv import load_dotenv

load_dotenv()

app = FastAPI(title="Local Video Hub API")

# CORS設定（フロントエンドからのアクセスを許可）
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # 開発用。必要に応じてフロントエンドのURLに絞る
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# プロジェクト直下のパスを取得
BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

# ログディレクトリの作成とロガーの設定
LOGS_DIR = os.path.join(os.path.dirname(__file__), "logs")
os.makedirs(LOGS_DIR, exist_ok=True)

logger = logging.getLogger("download_logger")
logger.setLevel(logging.INFO)

# ログのフォーマット定義（タイムスタンプ付き）
formatter = logging.Formatter('%(asctime)s - %(levelname)s - %(message)s')

# ファイルへの出力ハンドラ
file_handler = logging.FileHandler(os.path.join(LOGS_DIR, "download.log"), encoding="utf-8")
file_handler.setFormatter(formatter)
logger.addHandler(file_handler)

# コンソールへの出力ハンドラ
console_handler = logging.StreamHandler()
console_handler.setFormatter(formatter)
logger.addHandler(console_handler)

# ダウンロード先のフォルダ
INBOX_DIR = os.path.join(BASE_DIR, "downloads", "inbox")
os.makedirs(INBOX_DIR, exist_ok=True)

# クッキーとffmpegのパス
COOKIE_FILE = os.path.join(BASE_DIR, "config", "x.com_cookies.txt")
TIKTOK_COOKIE_FILE = os.path.join(BASE_DIR, "config", "tiktok.com_cookies.txt")
BIN_DIR = os.path.join(BASE_DIR, "bin")

# 環境変数からAPIキーを取得
SECRET_API_KEY = os.getenv("API_KEY")

class VideoRequest(BaseModel):
    url: str
    api_key: str

def download_with_ytdlp(url: str):
    logger.info(f"[{url}] ダウンロードを開始します...")
    
    # URLに応じて使用するクッキーファイルを切り替え
    is_tiktok = "tiktok.com" in url
    current_cookie_file = TIKTOK_COOKIE_FILE if is_tiktok else COOKIE_FILE
    
    # オプションを設定
    ydl_opts = {
        # 出力ファイル名: IDのみ
        'outtmpl': os.path.join(INBOX_DIR, '%(id)s.%(ext)s'),
        
        # フォーマット指定とmp4マージ
        'format': 'bv+ba/b',
        'merge_output_format': 'mp4',
        
        # FFmpegでの音声AACエンコード
        'postprocessor_args': ['-c:a', 'aac'],
        
        # クッキーファイルの指定
        'cookiefile': current_cookie_file,
        'ffmpeg_location': BIN_DIR,

        'noplaylist': True,
        'ignoreerrors': False,
        'quiet': False,
    }
    
    # クッキーファイルが存在しない場合の警告
    if not os.path.exists(current_cookie_file):
        logger.warning(f"[{url}] クッキーファイルが見つかりません: {current_cookie_file}")
    
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([url])
        logger.info(f"[{url}] ダウンロードが完了しました！")
    except Exception as e:
        logger.error(f"[{url}] エラーが発生しました: {e}")
        try:
            from datetime import datetime
            failed_file = os.path.join(LOGS_DIR, "failed.txt")
            with open(failed_file, "a", encoding="utf-8") as f:
                f.write(f"{datetime.now().strftime('%Y-%m-%d %H:%M:%S')} {url}\n")
        except Exception as file_e:
            logger.error(f"[{url}] failed.txt への書き込みに失敗しました: {file_e}")

import time

def check_x_cookie(cookie_file):
    """X (Twitter) のクッキーファイルの有効性を簡易チェックする"""
    if not os.path.exists(cookie_file):
        return False, "クッキーファイルが存在しません"
        
    auth_token_found = False
    try:
        with open(cookie_file, 'r', encoding='utf-8') as f:
            for line in f:
                if line.startswith('#') or not line.strip():
                    continue
                parts = line.strip().split('\t')
                if len(parts) >= 7:
                    domain, _, _, _, expiry, name, value = parts
                    if ('x.com' in domain or 'twitter.com' in domain) and name == 'auth_token':
                        auth_token_found = True
                        if int(expiry) > 0 and int(expiry) < time.time():
                            return False, "クッキーの有効期限が切れています。再取得してください"
                        return True, "有効です"
    except Exception as e:
        return False, f"クッキーファイルの読み込みに失敗しました: {e}"
        
    if not auth_token_found:
        return False, "認証クッキー(auth_token)が見つかりません。未ログイン状態で取得した可能性があります"
    return True, "有効です"


def check_tiktok_cookie(cookie_file):
    """TikTok のクッキーファイルの有効性を簡易チェックする"""
    if not os.path.exists(cookie_file):
        return False, "TikTokのクッキーファイルが存在しません"
        
    sessionid_found = False
    try:
        with open(cookie_file, 'r', encoding='utf-8') as f:
            for line in f:
                if line.startswith('#') or not line.strip():
                    continue
                parts = line.strip().split('\t')
                if len(parts) >= 7:
                    domain, _, _, _, expiry, name, value = parts
                    if 'tiktok.com' in domain and name == 'sessionid':
                        sessionid_found = True
                        if int(expiry) > 0 and int(expiry) < time.time():
                            return False, "TikTokクッキーの有効期限が切れています。再取得してください"
                        return True, "有効です"
    except Exception as e:
        return False, f"クッキーファイルの読み込みに失敗しました: {e}"
        
    if not sessionid_found:
        return False, "認証クッキー(sessionid)が見つかりません。未ログイン状態で取得した可能性があります"
    return True, "有効です"

@app.post("/download")
async def download_video(request: VideoRequest, background_tasks: BackgroundTasks):
    # APIキーの検証 (未設定、または不一致の場合は401エラー)
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        # APIキーエラーも追跡できるようにログを残す
        logger.warning(f"不正なAPIキーでのアクセスを拒否しました: URL={request.url}")
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    logger.info(f"URLを受け取りました: {request.url}")
    
    # URLによるクッキーの有効性を事前チェック
    if "x.com" in request.url or "twitter.com" in request.url:
        is_valid, error_msg = check_x_cookie(COOKIE_FILE)
        if not is_valid:
            logger.error(f"[{request.url}] 拒否されました: {error_msg}")
            raise HTTPException(status_code=400, detail=error_msg)
    elif "tiktok.com" in request.url:
        is_valid, error_msg = check_tiktok_cookie(TIKTOK_COOKIE_FILE)
        if not is_valid:
            logger.error(f"[{request.url}] 拒否されました: {error_msg}")
            raise HTTPException(status_code=400, detail=error_msg)

    
    # ダウンロード処理をバックグラウンドタスクとして登録
    background_tasks.add_task(download_with_ytdlp, request.url)
    
    # クライアントには即座に返事をする
    return {
        "status": "success", 
        "message": "ダウンロードをバックグラウンドで開始しました", 
        "url": request.url,
        "save_dir": INBOX_DIR
    }

MEDIA_DIR = os.path.join(BASE_DIR, "media")
TRASH_DIR = os.path.join(MEDIA_DIR, "trash")

class TrashRestoreRequest(BaseModel):
    video_path: str
    api_key: str

import errno
import gc
import shutil
from pathlib import Path

def _is_within_dir(path: str, base_dir: str) -> bool:
    """path が base_dir 配下にあるかを大文字小文字を無視して安全に判定する"""
    norm_path = os.path.normcase(os.path.abspath(path))
    norm_base = os.path.normcase(os.path.abspath(base_dir))
    prefix = norm_base if norm_base.endswith(os.sep) else norm_base + os.sep
    return norm_path.startswith(prefix)

def _safe_move_file(
    src_file: str,
    dst_file: str,
    max_retries: int = 12,
    delay_sec: float = 0.25,
    overwrite: bool = True,
):
    """
    Windowsで動画ストリームのファイルハンドル解放が遅れた場合(WinError 32)に備え、
    リトライ付きでファイル移動を行う。
    shutil.move() は os.rename() が WinError 32 で失敗した際にもコピーへフォールバックし、
    元ファイル削除失敗時に複製を残してしまうため使用しない。
    """
    move_fn = os.replace if overwrite else os.rename
    last_err = None
    for attempt in range(max_retries):
        try:
            move_fn(src_file, dst_file)
            return
        except FileExistsError:
            raise HTTPException(
                status_code=400,
                detail=f"移動先に同名のファイルが既に存在します: {os.path.basename(dst_file)}",
            )
        except PermissionError as e:
            last_err = e
            gc.collect()
            time.sleep(delay_sec)
        except OSError as e:
            # 別ドライブ／別ファイルシステム間 (EXDEV / WinError 17) の場合のみコピー＋削除
            if e.errno == errno.EXDEV or getattr(e, "winerror", None) == 17:
                if not overwrite and os.path.exists(dst_file):
                    raise HTTPException(
                        status_code=400,
                        detail=f"移動先に同名のファイルが既に存在します: {os.path.basename(dst_file)}",
                    )
                try:
                    shutil.copy2(src_file, dst_file)
                    os.unlink(src_file)
                    return
                except (PermissionError, OSError) as copy_err:
                    # 元ファイル削除に失敗した場合は複製が残らないようコピー先を削除
                    if os.path.exists(dst_file):
                        try:
                            os.remove(dst_file)
                        except OSError:
                            pass
                    last_err = copy_err
                    if isinstance(copy_err, PermissionError) or getattr(copy_err, "winerror", None) == 32:
                        gc.collect()
                        time.sleep(delay_sec)
                        continue
                    break
            last_err = e
            if getattr(e, "winerror", None) == 32:
                gc.collect()
                time.sleep(delay_sec)
            else:
                break

    logger.error(f"ファイル移動に失敗しました (ロック中): {src_file} -> {dst_file} ({last_err})")
    raise HTTPException(
        status_code=409,
        detail=f"ファイルが使用中のため移動できませんでした。少し待ってから再度お試しください ({os.path.basename(src_file)})",
    )

def _move_related_files(
    video_path: str,
    target_dir: str,
    log_prefix: str,
    overwrite: bool = True,
):
    """
    動画本体と関連ファイル一式を移動する。
    ロックされやすい動画本体を先に移動し、途中で失敗した場合は移動済みファイルをロールバックする。
    """
    related_files = get_related_files(video_path)
    norm_video = os.path.normcase(os.path.abspath(video_path))
    related_files.sort(
        key=lambda f: (0 if os.path.normcase(os.path.abspath(str(f))) == norm_video else 1, f.name)
    )

    moved_pairs: list[tuple[str, str]] = []
    try:
        for f in related_files:
            src_file = str(f)
            dst_file = os.path.join(target_dir, f.name)
            _safe_move_file(src_file, dst_file, overwrite=overwrite)
            moved_pairs.append((src_file, dst_file))
            logger.info(f"{log_prefix}: {src_file} -> {dst_file}")
    except Exception:
        for src_file, dst_file in reversed(moved_pairs):
            try:
                if os.path.exists(dst_file) and not os.path.exists(src_file):
                    os.rename(dst_file, src_file)
                    logger.info(f"Rolled back move: {dst_file} -> {src_file}")
            except OSError as rb_err:
                logger.error(f"ロールバックに失敗しました: {dst_file} -> {src_file} ({rb_err})")
        raise

def get_related_files(video_path: str):
    """Find related files like .nfo, .jpg, .srt that share the same base name."""
    video_path_obj = Path(video_path)
    if not video_path_obj.exists():
        return []
    
    parent_dir = video_path_obj.parent
    base_name = video_path_obj.stem
    
    related_files = []
    for f in parent_dir.iterdir():
        if f.is_file():
            # base_name と一致するファイル群 (拡張子違い、または -xxx のサフィックス)
            if f.name.startswith(base_name + ".") or f.name.startswith(base_name + "-"):
                related_files.append(f)
    
    return related_files

@app.post("/api/videos/trash")
async def trash_video(request: TrashRestoreRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    video_path = os.path.normpath(request.video_path)
    
    # 存在確認
    if not os.path.exists(video_path):
        raise HTTPException(status_code=404, detail="ファイルが見つかりません")
        
    # パスがmediaディレクトリまたはdownloads/inbox以下か確認
    in_media = _is_within_dir(video_path, MEDIA_DIR)
    in_inbox = _is_within_dir(video_path, INBOX_DIR)
    if not in_media and not in_inbox:
        raise HTTPException(status_code=400, detail="対象ファイルがメディアディレクトリ外です")
        
    # 既にtrash以下にいるか確認
    if _is_within_dir(video_path, TRASH_DIR):
        raise HTTPException(status_code=400, detail="既にゴミ箱に移動されています")

    # 移動先の相対パスを取得
    if in_media:
        rel_path = os.path.relpath(video_path, MEDIA_DIR)
    else:
        rel_path = os.path.join("inbox", os.path.relpath(video_path, INBOX_DIR))
    
    # 移動先パス
    target_path = os.path.join(TRASH_DIR, rel_path)
    target_dir = os.path.dirname(target_path)
    
    # ゴミ箱内にディレクトリを作成
    os.makedirs(target_dir, exist_ok=True)
    
    # 関連ファイルを探して移動
    _move_related_files(video_path, target_dir, "Moved to trash", overwrite=True)
        
    return {"status": "success", "message": "ファイルをゴミ箱に移動しました", "target": target_path}

@app.post("/api/videos/restore")
async def restore_video(request: TrashRestoreRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    video_path = os.path.normpath(request.video_path)
    
    # 存在確認
    if not os.path.exists(video_path):
        raise HTTPException(status_code=404, detail="ファイルが見つかりません")
        
    # パスがtrashディレクトリ以下か確認
    if not _is_within_dir(video_path, TRASH_DIR):
        raise HTTPException(status_code=400, detail="対象ファイルはゴミ箱にありません")

    # trashディレクトリからの相対パスを取得
    rel_path = os.path.relpath(video_path, TRASH_DIR)
    rel_parts = Path(rel_path).parts
    
    # 移動先パス (inbox由来の場合はdownloads/inboxへ、それ以外は元のmedia以下へ)
    if (
        len(rel_parts) >= 2
        and rel_parts[0].lower() == "inbox"
        and not os.path.isdir(os.path.join(MEDIA_DIR, "inbox"))
    ):
        target_path = os.path.join(INBOX_DIR, *rel_parts[1:])
    else:
        target_path = os.path.join(MEDIA_DIR, rel_path)
    target_dir = os.path.dirname(target_path)
    
    # 元のディレクトリを作成
    os.makedirs(target_dir, exist_ok=True)
    
    # 関連ファイルを探して移動
    _move_related_files(video_path, target_dir, "Restored from trash", overwrite=True)
        
    return {"status": "success", "message": "ファイルを元の場所に復元しました", "target": target_path}

class MoveVideoRequest(BaseModel):
    video_path: str
    target_library: str
    api_key: str

@app.post("/api/videos/move")
async def move_video(request: MoveVideoRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    video_path = os.path.normpath(request.video_path)

    # 存在確認
    if not os.path.exists(video_path):
        raise HTTPException(status_code=404, detail="ファイルが見つかりません")

    # パスがmediaディレクトリまたはdownloads/inbox以下か確認
    if not _is_within_dir(video_path, MEDIA_DIR) and not _is_within_dir(video_path, INBOX_DIR):
        raise HTTPException(status_code=400, detail="対象ファイルがメディアディレクトリ外です")

    # trash以下でないか確認
    if _is_within_dir(video_path, TRASH_DIR):
        raise HTTPException(status_code=400, detail="ゴミ箱内のファイルは移動できません")

    # 移動先ライブラリ名の検証（パストラバーサル防止）
    target_library = request.target_library.strip()
    if (
        not target_library
        or "/" in target_library
        or "\\" in target_library
        or target_library in (".", "..")
        or target_library.lower() == "trash"
    ):
        raise HTTPException(status_code=400, detail="移動先ライブラリ名が不正です")

    target_dir = os.path.normpath(os.path.join(MEDIA_DIR, target_library))
    if not os.path.isdir(target_dir) and target_library.lower() == "inbox" and os.path.isdir(INBOX_DIR):
        target_dir = os.path.normpath(INBOX_DIR)
    if not os.path.isdir(target_dir):
        raise HTTPException(status_code=404, detail="移動先のライブラリフォルダが存在しません")

    if os.path.normcase(os.path.abspath(os.path.dirname(video_path))) == os.path.normcase(os.path.abspath(target_dir)):
        raise HTTPException(status_code=400, detail="既に同じライブラリ内に存在します")

    # 関連ファイルを探して同名ファイルの衝突を事前確認
    related_files = get_related_files(video_path)
    for f in related_files:
        dst_file = os.path.join(target_dir, f.name)
        if os.path.exists(dst_file):
            raise HTTPException(status_code=400, detail=f"移動先に同名のファイルが既に存在します: {f.name}")

    # 関連ファイル一式を移動
    _move_related_files(video_path, target_dir, f"Moved to library ({target_library})", overwrite=False)

    target_path = os.path.join(target_dir, os.path.basename(video_path))
    return {
        "status": "success",
        "message": f"ファイルを「{target_library}」に移動しました",
        "target": target_path,
    }

import sqlite3

DATA_DIR = os.path.join(BASE_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)
DB_PATH = os.path.join(DATA_DIR, "favorites.db")
DUPLICATES_DB_PATH = os.path.join(DATA_DIR, "duplicates.db")
WATCH_STATS_DB_PATH = os.path.join(DATA_DIR, "watch_stats.db")

def init_favorites_db():
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS favorites (
                filename TEXT PRIMARY KEY,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.commit()

init_favorites_db()

class FavoriteToggleRequest(BaseModel):
    filename: str
    api_key: str

@app.get("/api/favorites")
async def get_favorites():
    with sqlite3.connect(DB_PATH) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT filename FROM favorites")
        rows = cursor.fetchall()
    return {"favorites": [row[0] for row in rows]}

@app.post("/api/favorites/toggle")
async def toggle_favorite(request: FavoriteToggleRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    filename = os.path.basename(request.filename.replace("\\", "/")).strip()
    if not filename:
        raise HTTPException(status_code=400, detail="ファイル名が不正です")

    with sqlite3.connect(DB_PATH) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT 1 FROM favorites WHERE filename = ?", (filename,))
        exists = cursor.fetchone() is not None

        if exists:
            cursor.execute("DELETE FROM favorites WHERE filename = ?", (filename,))
            is_favorite = False
        else:
            cursor.execute("INSERT INTO favorites (filename) VALUES (?)", (filename,))
            is_favorite = True
        conn.commit()

    return {"status": "success", "filename": filename, "is_favorite": is_favorite}


# --- 視聴回数・視聴時間記録 API ---
try:
    from server.watch_stats import (
        init_watch_stats_db,
        record_watch_progress,
        get_watch_stat,
        get_all_watch_stats,
        merge_watch_stats,
    )
except ImportError:
    from watch_stats import (
        init_watch_stats_db,
        record_watch_progress,
        get_watch_stat,
        get_all_watch_stats,
        merge_watch_stats,
    )

init_watch_stats_db(WATCH_STATS_DB_PATH)


class WatchRecordRequest(BaseModel):
    filename: str
    watch_seconds: float = 0.0
    increment_play_count: bool = False
    api_key: str


@app.get("/api/watch-stats")
async def api_get_all_watch_stats():
    stats = get_all_watch_stats(WATCH_STATS_DB_PATH)
    return {"status": "success", "stats": stats}


@app.get("/api/watch-stats/{filename}")
async def api_get_watch_stat(filename: str):
    try:
        stat = get_watch_stat(WATCH_STATS_DB_PATH, filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"status": "success", "stat": stat}


@app.post("/api/watch-stats/record")
async def api_record_watch_progress(request: WatchRecordRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    try:
        stat = record_watch_progress(
            db_path=WATCH_STATS_DB_PATH,
            filename=request.filename,
            watch_seconds=request.watch_seconds,
            increment_play_count=request.increment_play_count,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    return {"status": "success", "stat": stat}


# --- 重複動画検出 API (Step 2) ---
try:
    from server.duplicate_detector import (
        init_duplicates_db,
        scan_and_cache_videos,
        find_duplicate_groups,
        get_cached_video_count,
        collect_video_files_with_meta,
        get_exact_cache_stats,
        read_nfo_tags,
        merge_nfo_tags,
        remove_cached_video_hash,
        normalize_rel_path,
        add_ignored_duplicate_pairs,
        remove_ignored_duplicate_pair,
        list_ignored_duplicate_pairs,
    )
    from server.containment_detector import (
        init_containment_db,
        scan_and_cache_timelines,
        find_containment_pairs,
        get_cached_timeline_count,
        get_containment_cache_stats,
        remove_cached_timeline_hash,
        rebuild_containment_pairs_cache,
        get_cached_containment_pairs,
    )
except ImportError:
    from duplicate_detector import (
        init_duplicates_db,
        scan_and_cache_videos,
        find_duplicate_groups,
        get_cached_video_count,
        collect_video_files_with_meta,
        get_exact_cache_stats,
        read_nfo_tags,
        merge_nfo_tags,
        remove_cached_video_hash,
        normalize_rel_path,
        add_ignored_duplicate_pairs,
        remove_ignored_duplicate_pair,
        list_ignored_duplicate_pairs,
    )
    from containment_detector import (
        init_containment_db,
        scan_and_cache_timelines,
        find_containment_pairs,
        get_cached_timeline_count,
        get_containment_cache_stats,
        remove_cached_timeline_hash,
        rebuild_containment_pairs_cache,
        get_cached_containment_pairs,
    )

init_duplicates_db(DUPLICATES_DB_PATH)
init_containment_db(DUPLICATES_DB_PATH)

import threading

def _make_initial_scan_state() -> dict:
    return {
        "is_scanning": False,
        "is_stopping": False,
        "was_stopped": False,
        "phase": None,
        "current": 0,
        "total": 0,
        "total_files": 0,
        "skipped_cached": 0,
        "saved_count": 0,
        "started_at": None,
        "speed_per_sec": None,
        "eta_seconds": None,
        "estimated_finish_at": None,
        "target_library": None,
        "last_result": None,
        "error": None,
    }


def _reset_scan_state(state: dict, target_library: str | None, phase: str | None = None):
    state["is_scanning"] = True
    state["is_stopping"] = False
    state["was_stopped"] = False
    state["phase"] = phase
    state["current"] = 0
    state["total"] = 0
    state["total_files"] = 0
    state["skipped_cached"] = 0
    state["saved_count"] = 0
    state["started_at"] = time.time()
    state["speed_per_sec"] = None
    state["eta_seconds"] = None
    state["estimated_finish_at"] = None
    state["target_library"] = target_library
    state["error"] = None


def _update_scan_progress(state: dict, info: dict):
    current = info.get("current", 0)
    total = info.get("total", 0)
    state["current"] = current
    state["total"] = total
    state["total_files"] = info.get("total_files", 0)
    state["skipped_cached"] = info.get("skipped_cached", 0)
    state["saved_count"] = info.get("saved_count", 0)

    started_at = state.get("started_at")
    now = time.time()
    if started_at and current >= 2 and total > 0:
        elapsed = now - started_at
        if elapsed >= 1.0:
            speed = current / elapsed
            remaining = max(0, total - current)
            eta = remaining / speed if speed > 0 else None
            state["speed_per_sec"] = round(speed, 2)
            state["eta_seconds"] = round(eta, 1) if eta is not None else None
            state["estimated_finish_at"] = round(now + eta, 1) if eta is not None else None


duplicate_scan_state = _make_initial_scan_state()
duplicate_scan_stop_event = threading.Event()


class DuplicateScanRequest(BaseModel):
    api_key: str
    library: str | None = None
    force: bool = False
    run_async: bool = True


class DuplicateScanStopRequest(BaseModel):
    api_key: str


def _run_duplicate_scan_task(target_dir: str, target_library: str | None, force: bool):
    def _on_progress(info: dict):
        _update_scan_progress(duplicate_scan_state, info)

    try:
        result = scan_and_cache_videos(
            target_dir=target_dir,
            db_path=DUPLICATES_DB_PATH,
            force=force,
            max_workers=4,
            show_progress=False,
            progress_callback=_on_progress,
            stop_event=duplicate_scan_stop_event,
        )
        duplicate_scan_state["last_result"] = result
    except Exception as e:
        logger.error(f"重複スキャン中にエラーが発生しました: {e}")
        duplicate_scan_state["error"] = str(e)
    finally:
        was_stopped = duplicate_scan_stop_event.is_set()
        duplicate_scan_state["was_stopped"] = was_stopped
        duplicate_scan_state["is_stopping"] = False
        duplicate_scan_state["is_scanning"] = False
        duplicate_scan_state["phase"] = None
        if was_stopped:
            logger.info("同一動画の重複スキャンを途中停止しました（処理済み分はキャッシュ保存済み）")


from fastapi.responses import FileResponse


@app.get("/api/videos/stream")
async def stream_local_video(rel_path: str):
    norm_media = os.path.normpath(MEDIA_DIR)
    full_path = os.path.normpath(os.path.join(MEDIA_DIR, rel_path))
    if not os.path.normcase(full_path).startswith(os.path.normcase(norm_media + os.sep)):
        raise HTTPException(status_code=400, detail="対象ファイルがメディアディレクトリ外です")
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="動画ファイルが見つかりません")
    return FileResponse(full_path, media_type="video/mp4")


@app.get("/api/duplicates/scan-status")
def get_duplicate_scan_status():
    return {
        "status": "success",
        "exact_scan_status": duplicate_scan_state,
        "containment_scan_status": containment_scan_state,
    }


@app.get("/api/duplicates/cache-status")
def get_duplicate_cache_status():
    video_entries = collect_video_files_with_meta(MEDIA_DIR)
    exact_stats = get_exact_cache_stats(
        video_entries=video_entries,
        db_path=DUPLICATES_DB_PATH,
    )
    containment_stats = get_containment_cache_stats(
        video_entries=video_entries,
        db_path=DUPLICATES_DB_PATH,
    )
    return {
        "status": "success",
        "total_files": len(video_entries),
        "exact": exact_stats,
        "containment": containment_stats,
    }


@app.get("/api/duplicates")
def get_duplicates(library: str | None = None, threshold: float = 0.92):
    target_lib = library.strip() if library and library.strip() else None
    groups = find_duplicate_groups(
        db_path=DUPLICATES_DB_PATH,
        similarity_threshold=threshold,
        target_library=target_lib,
        favorites_db_path=DB_PATH,
    )
    cached_count = get_cached_video_count(DUPLICATES_DB_PATH)
    return {
        "status": "success",
        "total_groups": len(groups),
        "cached_count": cached_count,
        "scan_status": duplicate_scan_state,
        "groups": groups,
    }


@app.post("/api/duplicates/scan")
async def scan_duplicates(request: DuplicateScanRequest, background_tasks: BackgroundTasks):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    if duplicate_scan_state["is_scanning"]:
        return {
            "status": "already_running",
            "message": "現在スキャンを実行中です",
            "scan_status": duplicate_scan_state,
        }

    target_dir = MEDIA_DIR
    target_library = None

    if request.library and request.library.strip():
        lib_name = request.library.strip()
        if (
            "/" in lib_name
            or "\\" in lib_name
            or lib_name in (".", "..")
            or lib_name.lower() == "trash"
        ):
            raise HTTPException(status_code=400, detail="ライブラリ名が不正です")

        candidate_dir = os.path.normpath(os.path.join(MEDIA_DIR, lib_name))
        if not os.path.isdir(candidate_dir):
            raise HTTPException(status_code=404, detail="指定されたライブラリが存在しません")
        target_dir = candidate_dir
        target_library = lib_name

    duplicate_scan_stop_event.clear()
    _reset_scan_state(duplicate_scan_state, target_library, phase="extracting")

    if request.run_async:
        background_tasks.add_task(_run_duplicate_scan_task, target_dir, target_library, request.force)
        return {
            "status": "started",
            "message": "重複動画のスキャンをバックグラウンドで開始しました",
            "scan_status": duplicate_scan_state,
        }
    else:
        _run_duplicate_scan_task(target_dir, target_library, request.force)
        return {
            "status": "stopped" if duplicate_scan_state["was_stopped"] else "completed",
            "message": "重複動画のスキャンを停止しました"
            if duplicate_scan_state["was_stopped"]
            else "重複動画のスキャンが完了しました",
            "scan_status": duplicate_scan_state,
        }


@app.post("/api/duplicates/scan/stop")
async def stop_duplicate_scan(request: DuplicateScanStopRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    if not duplicate_scan_state["is_scanning"]:
        return {
            "status": "not_running",
            "message": "現在スキャンは実行されていません",
            "scan_status": duplicate_scan_state,
        }

    duplicate_scan_state["is_stopping"] = True
    duplicate_scan_stop_event.set()
    logger.info("同一動画の重複スキャン停止リクエストを受け付けました")
    return {
        "status": "stopping",
        "message": "重複動画のスキャン停止を要求しました",
        "scan_status": duplicate_scan_state,
    }


class DuplicateResolveRequest(BaseModel):
    trash_rel_path: str
    keep_rel_paths: list[str]
    merge_metadata: bool = True
    api_key: str


def _resolve_safe_media_path(rel_or_full_path: str) -> str:
    """MEDIA_DIR配下（trash除く）の安全なフルパスに変換・検証する"""
    norm_media = os.path.normpath(MEDIA_DIR)
    norm_trash = os.path.normpath(TRASH_DIR)

    candidate = os.path.normpath(
        rel_or_full_path
        if os.path.isabs(rel_or_full_path)
        else os.path.join(MEDIA_DIR, rel_or_full_path)
    )
    if not os.path.normcase(candidate).startswith(os.path.normcase(norm_media + os.sep)):
        raise HTTPException(status_code=400, detail="対象ファイルがメディアディレクトリ外です")
    if os.path.normcase(candidate).startswith(os.path.normcase(norm_trash + os.sep)):
        raise HTTPException(status_code=400, detail="既にゴミ箱内のファイルです")
    if not os.path.exists(candidate):
        raise HTTPException(status_code=404, detail=f"ファイルが見つかりません: {os.path.basename(candidate)}")
    return candidate


@app.post("/api/duplicates/resolve")
async def resolve_duplicate(request: DuplicateResolveRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    if not request.keep_rel_paths:
        raise HTTPException(status_code=400, detail="残す動画が指定されていません")

    trash_full_path = _resolve_safe_media_path(request.trash_rel_path)
    keep_full_paths = []
    for kp in request.keep_rel_paths:
        k_full = _resolve_safe_media_path(kp)
        if os.path.normcase(k_full) == os.path.normcase(trash_full_path):
            raise HTTPException(status_code=400, detail="削除する動画と残す動画に同じファイルは指定できません")
        keep_full_paths.append(k_full)

    trash_filename = os.path.basename(trash_full_path)
    trash_rel = normalize_rel_path(trash_full_path)

    inherited_favorite = False
    inherited_watch_stats = False
    merged_tags_total = 0

    try:
        if request.merge_metadata:
            # 1. お気に入り状態の引き継ぎ
            with sqlite3.connect(DB_PATH) as conn:
                cursor = conn.cursor()
                cursor.execute("SELECT 1 FROM favorites WHERE filename = ?", (trash_filename,))
                was_trash_fav = cursor.fetchone() is not None

                if was_trash_fav:
                    for k_full in keep_full_paths:
                        k_filename = os.path.basename(k_full)
                        cursor.execute(
                            "INSERT OR IGNORE INTO favorites (filename) VALUES (?)",
                            (k_filename,),
                        )
                        if cursor.rowcount > 0:
                            inherited_favorite = True
                    conn.commit()

            # 2. 視聴回数・視聴時間の引き継ぎ
            keep_filenames = [os.path.basename(k_full) for k_full in keep_full_paths]
            inherited_watch_stats = merge_watch_stats(
                WATCH_STATS_DB_PATH,
                trash_filename,
                keep_filenames,
            )

            # 3. NFOタグの引き継ぎ
            trash_tags = read_nfo_tags(trash_full_path)
            if trash_tags:
                for k_full in keep_full_paths:
                    added = merge_nfo_tags(trash_tags, k_full)
                    merged_tags_total += added

        # 3. 削除対象の動画と関連ファイルを media/trash/ へ移動
        rel_from_media = os.path.relpath(trash_full_path, MEDIA_DIR)
        target_trash_path = os.path.join(TRASH_DIR, rel_from_media)
        target_trash_dir = os.path.dirname(target_trash_path)
        os.makedirs(target_trash_dir, exist_ok=True)

        related_files = get_related_files(trash_full_path)
        for f in related_files:
            src_file = str(f)
            dst_file = os.path.join(target_trash_dir, f.name)
            _safe_move_file(src_file, dst_file)
            logger.info(f"[DuplicateResolve] Moved to trash: {src_file} -> {dst_file}")

        # 4. キャッシュDBから削除した動画のハッシュレコードを除去
        remove_cached_video_hash(trash_rel, DUPLICATES_DB_PATH)
        remove_cached_timeline_hash(trash_rel, DUPLICATES_DB_PATH)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[DuplicateResolve] 予期せぬエラー: {e}")
        raise HTTPException(status_code=500, detail=f"削除処理中にエラーが発生しました: {e}")

    return {
        "status": "success",
        "message": "メタデータを引き継いでゴミ箱へ移動しました",
        "trashed_rel_path": trash_rel,
        "target_trash_path": target_trash_path,
        "inherited_favorite": inherited_favorite,
        "inherited_watch_stats": inherited_watch_stats,
        "merged_tags_count": merged_tags_total,
    }


class DuplicateBatchGroupItem(BaseModel):
    keep_rel_path: str
    trash_rel_paths: list[str]


class DuplicateResolveBatchRequest(BaseModel):
    items: list[DuplicateBatchGroupItem]
    merge_metadata: bool = True
    api_key: str


@app.post("/api/duplicates/resolve-batch")
async def resolve_duplicates_batch(request: DuplicateResolveBatchRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    if not request.items:
        raise HTTPException(status_code=400, detail="一括削除の対象が指定されていません")

    resolved_groups = 0
    trashed_rel_paths = []
    inherited_favorites_count = 0
    inherited_watch_stats_count = 0
    merged_tags_total = 0
    failed_items = []

    for group_item in request.items:
        try:
            keep_full = _resolve_safe_media_path(group_item.keep_rel_path)
            keep_filename = os.path.basename(keep_full)
        except Exception as e:
            failed_items.append({
                "rel_path": group_item.keep_rel_path,
                "reason": getattr(e, "detail", str(e)),
            })
            continue

        group_trashed_any = False
        for t_rel in group_item.trash_rel_paths:
            try:
                trash_full = _resolve_safe_media_path(t_rel)
                if os.path.normcase(trash_full) == os.path.normcase(keep_full):
                    continue

                trash_filename = os.path.basename(trash_full)
                norm_trash_rel = normalize_rel_path(trash_full)

                if request.merge_metadata:
                    # 1. お気に入り状態の引き継ぎ
                    with sqlite3.connect(DB_PATH) as conn:
                        cursor = conn.cursor()
                        cursor.execute(
                            "SELECT 1 FROM favorites WHERE filename = ?",
                            (trash_filename,),
                        )
                        if cursor.fetchone() is not None:
                            cursor.execute(
                                "INSERT OR IGNORE INTO favorites (filename) VALUES (?)",
                                (keep_filename,),
                            )
                            if cursor.rowcount > 0:
                                inherited_favorites_count += 1
                            conn.commit()

                    # 2. 視聴回数・視聴時間の引き継ぎ
                    if merge_watch_stats(WATCH_STATS_DB_PATH, trash_filename, [keep_filename]):
                        inherited_watch_stats_count += 1

                    # 3. NFOタグの引き継ぎ
                    trash_tags = read_nfo_tags(trash_full)
                    if trash_tags:
                        merged_tags_total += merge_nfo_tags(trash_tags, keep_full)

                # 3. ゴミ箱へ移動
                rel_from_media = os.path.relpath(trash_full, MEDIA_DIR)
                target_trash_path = os.path.join(TRASH_DIR, rel_from_media)
                target_trash_dir = os.path.dirname(target_trash_path)
                os.makedirs(target_trash_dir, exist_ok=True)

                related_files = get_related_files(trash_full)
                for f in related_files:
                    src_file = str(f)
                    dst_file = os.path.join(target_trash_dir, f.name)
                    _safe_move_file(src_file, dst_file)
                    logger.info(f"[DuplicateResolveBatch] Moved to trash: {src_file} -> {dst_file}")

                # 4. キャッシュから除去
                remove_cached_video_hash(norm_trash_rel, DUPLICATES_DB_PATH)
                remove_cached_timeline_hash(norm_trash_rel, DUPLICATES_DB_PATH)
                trashed_rel_paths.append(norm_trash_rel)
                group_trashed_any = True
            except Exception as e:
                logger.error(f"[DuplicateResolveBatch] {t_rel} の削除に失敗: {e}")
                failed_items.append({
                    "rel_path": t_rel,
                    "reason": getattr(e, "detail", str(e)),
                })

        if group_trashed_any:
            resolved_groups += 1

    return {
        "status": "success",
        "message": f"{resolved_groups}グループ（計{len(trashed_rel_paths)}本）をゴミ箱へ移動しました",
        "resolved_groups": resolved_groups,
        "trashed_count": len(trashed_rel_paths),
        "trashed_rel_paths": trashed_rel_paths,
        "inherited_favorites_count": inherited_favorites_count,
        "inherited_watch_stats_count": inherited_watch_stats_count,
        "merged_tags_count": merged_tags_total,
        "failed": failed_items,
    }


# --- 内包型（切り抜き）重複動画検出 API ---
containment_scan_state = _make_initial_scan_state()
containment_scan_stop_event = threading.Event()


def _run_containment_scan_task(target_dir: str, target_library: str | None, force: bool):
    def _on_progress(info: dict):
        _update_scan_progress(containment_scan_state, info)

    result = None
    try:
        result = scan_and_cache_timelines(
            target_dir=target_dir,
            db_path=DUPLICATES_DB_PATH,
            force=force,
            max_workers=4,
            show_progress=False,
            progress_callback=_on_progress,
            stop_event=containment_scan_stop_event,
        )
        if result is not None:
            containment_scan_state["last_result"] = result
    except Exception as e:
        logger.error(f"内包重複スキャン中にエラーが発生しました: {e}")
        containment_scan_state["error"] = str(e)
    finally:
        # ユーザー停止時は照合フェーズをスキップして即座に終了する（抽出済みキャッシュは保存済み）
        if (
            not containment_scan_stop_event.is_set()
            and (result is not None or containment_scan_state["current"] > 0)
        ):
            try:
                containment_scan_state["phase"] = "matching"
                matched_pairs = rebuild_containment_pairs_cache(
                    db_path=DUPLICATES_DB_PATH,
                    favorites_db_path=DB_PATH,
                    stop_event=containment_scan_stop_event,
                )
                if result is not None and matched_pairs is not None:
                    result["matched_pairs"] = matched_pairs
                    containment_scan_state["last_result"] = result
            except Exception as match_e:
                logger.error(f"内包ペアキャッシュ更新中にエラーが発生しました: {match_e}")
                if not containment_scan_state["error"]:
                    containment_scan_state["error"] = str(match_e)
        was_stopped = containment_scan_stop_event.is_set()
        containment_scan_state["was_stopped"] = was_stopped
        containment_scan_state["is_stopping"] = False
        containment_scan_state["is_scanning"] = False
        containment_scan_state["phase"] = None
        if was_stopped:
            logger.info("内包型重複スキャンを途中停止しました（処理済み分はキャッシュ保存済み）")


@app.get("/api/duplicates/containment")
def get_containment_duplicates(library: str | None = None):
    target_lib = library.strip() if library and library.strip() else None
    pairs = get_cached_containment_pairs(
        db_path=DUPLICATES_DB_PATH,
        favorites_db_path=DB_PATH,
        target_library=target_lib,
    )
    cached_count = get_cached_timeline_count(DUPLICATES_DB_PATH)
    return {
        "status": "success",
        "total_pairs": len(pairs),
        "cached_count": cached_count,
        "scan_status": containment_scan_state,
        "pairs": pairs,
    }


@app.post("/api/duplicates/containment/scan")
async def scan_containment_duplicates(request: DuplicateScanRequest, background_tasks: BackgroundTasks):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    if containment_scan_state["is_scanning"]:
        return {
            "status": "already_running",
            "message": "現在内包スキャンを実行中です",
            "scan_status": containment_scan_state,
        }

    target_dir = MEDIA_DIR
    target_library = None

    if request.library and request.library.strip():
        lib_name = request.library.strip()
        if (
            "/" in lib_name
            or "\\" in lib_name
            or lib_name in (".", "..")
            or lib_name.lower() == "trash"
        ):
            raise HTTPException(status_code=400, detail="ライブラリ名が不正です")

        candidate_dir = os.path.normpath(os.path.join(MEDIA_DIR, lib_name))
        if not os.path.isdir(candidate_dir):
            raise HTTPException(status_code=404, detail="指定されたライブラリが存在しません")
        target_dir = candidate_dir
        target_library = lib_name

    containment_scan_stop_event.clear()
    _reset_scan_state(containment_scan_state, target_library, phase="extracting")

    if request.run_async:
        background_tasks.add_task(_run_containment_scan_task, target_dir, target_library, request.force)
        return {
            "status": "started",
            "message": "内包型重複動画のスキャンをバックグラウンドで開始しました",
            "scan_status": containment_scan_state,
        }
    else:
        _run_containment_scan_task(target_dir, target_library, request.force)
        return {
            "status": "stopped" if containment_scan_state["was_stopped"] else "completed",
            "message": "内包型重複動画のスキャンを停止しました"
            if containment_scan_state["was_stopped"]
            else "内包型重複動画のスキャンが完了しました",
            "scan_status": containment_scan_state,
        }


@app.post("/api/duplicates/containment/scan/stop")
async def stop_containment_scan(request: DuplicateScanStopRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    if not containment_scan_state["is_scanning"]:
        return {
            "status": "not_running",
            "message": "現在内包スキャンは実行されていません",
            "scan_status": containment_scan_state,
        }

    containment_scan_state["is_stopping"] = True
    containment_scan_stop_event.set()
    logger.info("内包型重複スキャン停止リクエストを受け付けました")
    return {
        "status": "stopping",
        "message": "内包型重複スキャンの停止を要求しました",
        "scan_status": containment_scan_state,
    }


# --- 重複ペア無視（誤検出除外）API ---
class DuplicateIgnoreRequest(BaseModel):
    mode: str  # "exact" | "containment"
    rel_paths: list[str]
    api_key: str


class DuplicateUnignoreRequest(BaseModel):
    id: int | None = None
    ids: list[int] | None = None
    mode: str | None = None
    path_a: str | None = None
    path_b: str | None = None
    api_key: str


@app.get("/api/duplicates/ignored")
def get_ignored_duplicates(mode: str | None = None, library: str | None = None):
    target_mode = mode.strip() if mode and mode.strip() else None
    if target_mode is not None and target_mode not in ("exact", "containment"):
        raise HTTPException(status_code=400, detail="mode は exact または containment を指定してください")
    target_lib = library.strip() if library and library.strip() else None
    items = list_ignored_duplicate_pairs(
        mode=target_mode,
        target_library=target_lib,
        db_path=DUPLICATES_DB_PATH,
    )
    return {
        "status": "success",
        "total": len(items),
        "items": items,
    }


@app.post("/api/duplicates/ignore")
async def ignore_duplicate_pair(request: DuplicateIgnoreRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    mode = (request.mode or "").strip()
    if mode not in ("exact", "containment"):
        raise HTTPException(status_code=400, detail="mode は exact または containment を指定してください")

    cleaned_paths = []
    seen = set()
    for p in request.rel_paths:
        norm = p.replace("\\", "/").strip().strip("/")
        if norm and norm not in seen:
            seen.add(norm)
            cleaned_paths.append(norm)

    if mode == "containment":
        if len(cleaned_paths) != 2:
            raise HTTPException(
                status_code=400,
                detail="内包ペアの無視には [親動画パス, 子動画パス] の2件を指定してください",
            )
        pairs = [(cleaned_paths[0], cleaned_paths[1])]
    else:
        if len(cleaned_paths) < 2:
            raise HTTPException(
                status_code=400,
                detail="同一動画の無視には2件以上の動画パスを指定してください",
            )
        pairs = [
            (cleaned_paths[i], cleaned_paths[j])
            for i in range(len(cleaned_paths))
            for j in range(i + 1, len(cleaned_paths))
        ]

    try:
        records = add_ignored_duplicate_pairs(
            mode=mode,
            pairs=pairs,
            db_path=DUPLICATES_DB_PATH,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    logger.info(f"[DuplicateIgnore] mode={mode} ignored {len(records)} pair(s): {cleaned_paths}")
    return {
        "status": "success",
        "message": "重複ペアを無視リストに追加しました",
        "mode": mode,
        "added_count": len(records),
        "records": records,
    }


@app.post("/api/duplicates/unignore")
async def unignore_duplicate_pair(request: DuplicateUnignoreRequest):
    if not SECRET_API_KEY or request.api_key != SECRET_API_KEY:
        raise HTTPException(status_code=401, detail="APIキーが間違っています")

    removed_count = 0
    try:
        if request.ids:
            for item_id in request.ids:
                if remove_ignored_duplicate_pair(pair_id=item_id, db_path=DUPLICATES_DB_PATH):
                    removed_count += 1
        elif request.id is not None:
            if remove_ignored_duplicate_pair(pair_id=request.id, db_path=DUPLICATES_DB_PATH):
                removed_count += 1
        elif request.mode and request.path_a and request.path_b:
            if remove_ignored_duplicate_pair(
                mode=request.mode,
                path_a=request.path_a,
                path_b=request.path_b,
                db_path=DUPLICATES_DB_PATH,
            ):
                removed_count += 1
        else:
            raise HTTPException(
                status_code=400,
                detail="解除対象の id / ids または (mode, path_a, path_b) を指定してください",
            )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    return {
        "status": "success",
        "message": "重複ペアの無視を解除しました" if removed_count > 0 else "対象が見つかりませんでした",
        "removed_count": removed_count,
    }


# --- システムステータス API (クッキー有効期限 & ゴミ箱統計) ---
from datetime import datetime

VIDEO_EXTENSIONS = {".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts", ".flv", ".wmv"}


def inspect_cookie_status(cookie_file: str, target_domains: tuple[str, ...], cookie_name: str):
    """クッキーファイルの有効性・有効期限日時・残り日数を詳細に取得する"""
    if not os.path.exists(cookie_file):
        return {
            "is_valid": False,
            "status": "missing",
            "message": "クッキーファイルが未配置です",
            "expires_at": None,
            "days_remaining": None,
        }

    try:
        with open(cookie_file, "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("#") or not line.strip():
                    continue
                parts = line.strip().split("\t")
                if len(parts) >= 7:
                    domain, _, _, _, expiry, name, _ = parts
                    if any(d in domain for d in target_domains) and name == cookie_name:
                        try:
                            exp_ts = int(expiry)
                        except ValueError:
                            exp_ts = 0

                        if exp_ts > 0:
                            expires_at = datetime.fromtimestamp(exp_ts).strftime("%Y-%m-%d %H:%M")
                            diff_sec = exp_ts - time.time()
                            days_remaining = int(diff_sec // 86400)
                            if diff_sec < 0:
                                return {
                                    "is_valid": False,
                                    "status": "expired",
                                    "message": "有効期限切れ",
                                    "expires_at": expires_at,
                                    "days_remaining": days_remaining,
                                }
                            return {
                                "is_valid": True,
                                "status": "valid",
                                "message": "有効",
                                "expires_at": expires_at,
                                "days_remaining": days_remaining,
                            }
                        return {
                            "is_valid": True,
                            "status": "valid",
                            "message": "有効 (セッション)",
                            "expires_at": None,
                            "days_remaining": None,
                        }
    except Exception as e:
        return {
            "is_valid": False,
            "status": "error",
            "message": f"読み込みエラー: {e}",
            "expires_at": None,
            "days_remaining": None,
        }

    return {
        "is_valid": False,
        "status": "invalid",
        "message": f"認証クッキー({cookie_name})が見つかりません",
        "expires_at": None,
        "days_remaining": None,
    }


def get_trash_stats(trash_dir: str):
    """media/trash 配下の動画ファイル数・総ファイル数・合計容量を集計する"""
    video_count = 0
    total_file_count = 0
    total_bytes = 0

    if os.path.isdir(trash_dir):
        for root, _, files in os.walk(trash_dir):
            for fname in files:
                fpath = os.path.join(root, fname)
                try:
                    if os.path.isfile(fpath):
                        total_file_count += 1
                        total_bytes += os.path.getsize(fpath)
                        ext = os.path.splitext(fname)[1].lower()
                        if ext in VIDEO_EXTENSIONS:
                            video_count += 1
                except OSError:
                    pass

    return {
        "video_count": video_count,
        "total_file_count": total_file_count,
        "total_bytes": total_bytes,
    }


@app.get("/api/system/status")
async def get_system_status():
    x_cookie = inspect_cookie_status(COOKIE_FILE, ("x.com", "twitter.com"), "auth_token")
    tiktok_cookie = inspect_cookie_status(TIKTOK_COOKIE_FILE, ("tiktok.com",), "sessionid")
    trash_stats = get_trash_stats(TRASH_DIR)

    return {
        "status": "success",
        "cookies": {
            "x": x_cookie,
            "tiktok": tiktok_cookie,
        },
        "trash": trash_stats,
    }


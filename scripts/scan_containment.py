import os
import sys
import argparse
import time

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from server.duplicate_detector import MEDIA_DIR
from server.containment_detector import (
    scan_and_cache_timelines,
    rebuild_containment_pairs_cache,
    get_cached_containment_pairs,
    DEFAULT_INTERVAL_SEC,
)


def format_size(size_bytes: int) -> str:
    return f"{size_bytes / (1024 * 1024):.2f} MB"


def format_mmss(seconds: float) -> str:
    total = int(round(seconds))
    m, s = divmod(total, 60)
    return f"{m}:{s:02d}"


def main():
    parser = argparse.ArgumentParser(description="内包型（切り抜き）重複動画スキャン＆検出ツール (Step 1)")
    parser.add_argument(
        "target_path",
        nargs="?",
        default=MEDIA_DIR,
        help="スキャン対象のディレクトリパス（省略時は media 全体）",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="キャッシュを無視して全動画のタイムラインハッシュを再計算する",
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=DEFAULT_INTERVAL_SEC,
        help="サンプリング間隔(秒) (デフォルト: 0.5)",
    )
    parser.add_argument(
        "--coverage",
        type=float,
        default=0.75,
        help="内包判定の最小カバー率 (0.0〜1.0, デフォルト: 0.75)",
    )
    parser.add_argument(
        "--similarity",
        type=float,
        default=0.88,
        help="一致フレームの平均類似度閾値 (0.0〜1.0, デフォルト: 0.88)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=4,
        help="並列ワーカー数 (デフォルト: 4)",
    )
    args = parser.parse_args()

    target_dir = os.path.abspath(args.target_path)
    if not os.path.exists(target_dir):
        print(f"エラー: 指定されたパスが存在しません: {target_dir}")
        sys.exit(1)

    target_library = None
    if os.path.normcase(target_dir) != os.path.normcase(os.path.abspath(MEDIA_DIR)):
        rel = os.path.relpath(target_dir, MEDIA_DIR).replace("\\", "/")
        if "/" not in rel and rel != ".":
            target_library = rel

    print("==================================================")
    print(f" スキャン対象  : {target_dir}")
    print(f" 抽出間隔      : {args.interval} 秒ごと")
    print(f" カバー率閾値  : {args.coverage * 100:.1f}% / 類似度閾値: {args.similarity * 100:.1f}%")
    print("==================================================")

    t0 = time.time()
    stats = scan_and_cache_timelines(
        target_dir=target_dir,
        interval_sec=args.interval,
        force=args.force,
        max_workers=args.workers,
        show_progress=True,
    )
    elapsed_scan = time.time() - t0

    print("\n--- タイムライン抽出（キャッシュ更新）結果 ---")
    print(f"対象ファイル総数    : {stats['total_files']} 件")
    print(f"新規ハッシュ抽出    : {stats['processed']} 件")
    print(f"キャッシュ利用済    : {stats['skipped_cached']} 件")
    if stats["removed_stale"] > 0:
        print(f"削除済キャッシュ整理: {stats['removed_stale']} 件")
    if stats["errors"] > 0:
        print(f"読み込みエラー      : {stats['errors']} 件")
    print(f"抽出所要時間        : {elapsed_scan:.2f} 秒")

    t1 = time.time()
    rebuild_containment_pairs_cache(
        min_coverage=args.coverage,
        min_similarity=args.similarity,
    )
    pairs = get_cached_containment_pairs(
        target_library=target_library,
    )
    elapsed_cmp = time.time() - t1

    print("\n==================================================")
    print(f" 内包ペア検出結果: {len(pairs)} ペア見つかりました (比較時間: {elapsed_cmp:.2f} 秒)")
    print("==================================================")

    for idx, p in enumerate(pairs, start=1):
        parent = p["parent"]
        child = p["child"]
        p_fav = "❤️" if parent["is_favorite"] else "  "
        c_fav = "❤️" if child["is_favorite"] else "  "
        child_start = p.get("child_match_start_sec", 0.0) or 0.0
        child_start_str = f" / 子開始: {format_mmss(child_start)}〜" if child_start > 0 else ""
        print(
            f"\n[内包ペア #{idx}] カバー率: {p['coverage']:.1f}% | 一致度: {p['similarity']:.1f}% "
            f"| 一致区間: {format_mmss(p['match_start_sec'])}〜{format_mmss(p['match_end_sec'])}{child_start_str} "
            f"({p['matched_frames']}/{p['valid_child_frames']}フレーム)"
        )
        print(
            f"  [親・フル  ]{p_fav} [{parent['library']}] {parent['filename']} "
            f"| {format_mmss(parent['duration'])} | {parent['width']}x{parent['height']} "
            f"| {format_size(parent['file_size'])} | タグ:{parent['tag_count']}個"
        )
        print(
            f"  [子・切抜  ]{c_fav} [{child['library']}] {child['filename']} "
            f"| {format_mmss(child['duration'])} | {child['width']}x{child['height']} "
            f"| {format_size(child['file_size'])} | タグ:{child['tag_count']}個"
        )


if __name__ == "__main__":
    main()

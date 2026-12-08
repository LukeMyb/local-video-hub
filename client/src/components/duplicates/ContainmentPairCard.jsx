import { useState, useRef, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Heart,
  Tag,
  Folder,
  Maximize2,
  Trash2,
  Clock,
} from 'lucide-react';
import { getBackendVideoStreamUrl } from '../../api/backend';
import { getImageUrl, getVideoStreamUrl } from '../../api/jellyfin';
import { formatTime } from '../../utils/formatters';

function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return '-';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(2)} MB`;
}

export function ContainmentPairCard({
  pair,
  pairIndex,
  jellyfinMap,
  resolvingRelPath,
  savedVolume,
  savedIsMuted,
  onOpenTags,
  onOpenFullPlayer,
  onResolvePairVideo,
}) {
  const [activePlayers, setActivePlayers] = useState({});
  const [isPairPlaying, setIsPairPlaying] = useState(false);
  const videoRefs = useRef({});
  const parentSeekedOnceRef = useRef(false);

  const parentVideo = pair.parent;
  const childVideo = pair.child;
  const matchStartSec = Number(pair.match_start_sec || 0);

  const applySavedVolume = useCallback(
    (el) => {
      if (!el) return;
      const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
      const effectiveVol = isMobile
        ? 1
        : savedIsMuted
          ? 0
          : Math.min(Math.max(Number(savedVolume) || 0, 0), 100) / 100;
      el.volume = effectiveVol;
      el.muted = isMobile ? false : !!savedIsMuted;
    },
    [savedVolume, savedIsMuted]
  );

  const seekAndPlayBothFromMatch = () => {
    const pPath = parentVideo.rel_path;
    const cPath = childVideo.rel_path;
    const bothMounted = !!activePlayers[pPath] && !!activePlayers[cPath];

    if (!bothMounted) {
      parentSeekedOnceRef.current = false;
      setActivePlayers({ [pPath]: true, [cPath]: true });
      setIsPairPlaying(true);
      setTimeout(() => {
        const pEl = videoRefs.current[pPath];
        const cEl = videoRefs.current[cPath];
        if (pEl) {
          if (pEl.readyState >= 1) {
            pEl.currentTime = matchStartSec;
            parentSeekedOnceRef.current = true;
          }
          pEl.play().catch(() => {});
        }
        if (cEl) {
          if (cEl.readyState >= 1) {
            cEl.currentTime = 0;
          }
          cEl.play().catch(() => {});
        }
      }, 100);
      return;
    }

    if (isPairPlaying) {
      const pEl = videoRefs.current[pPath];
      const cEl = videoRefs.current[cPath];
      if (pEl) pEl.pause();
      if (cEl) cEl.pause();
      setIsPairPlaying(false);
    } else {
      const pEl = videoRefs.current[pPath];
      const cEl = videoRefs.current[cPath];
      if (pEl) pEl.play().catch(() => {});
      if (cEl) cEl.play().catch(() => {});
      setIsPairPlaying(true);
    }
  };

  const handleRestartFromMatch = () => {
    const pEl = videoRefs.current[parentVideo.rel_path];
    const cEl = videoRefs.current[childVideo.rel_path];
    if (pEl) {
      pEl.currentTime = matchStartSec;
      pEl.play().catch(() => {});
    }
    if (cEl) {
      cEl.currentTime = 0;
      cEl.play().catch(() => {});
    }
    setIsPairPlaying(true);
  };

  const handleEnableSinglePlayer = (relPath, isParent) => {
    if (isParent) {
      parentSeekedOnceRef.current = false;
    }
    setActivePlayers((prev) => ({ ...prev, [relPath]: true }));
  };

  const releasePairPlayers = useCallback(() => {
    Object.values(videoRefs.current).forEach((el) => {
      if (el) {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          // ignore
        }
      }
    });
    videoRefs.current = {};
    parentSeekedOnceRef.current = false;
    setActivePlayers({});
    setIsPairPlaying(false);
  }, []);

  const parentPixels = (parentVideo.width || 0) * (parentVideo.height || 0);
  const childPixels = (childVideo.width || 0) * (childVideo.height || 0);
  const maxPixels = Math.max(parentPixels, childPixels);
  const minPixels = Math.min(parentPixels, childPixels);

  const cards = [
    { role: 'parent', label: 'フル版', video: parentVideo, other: childVideo },
    { role: 'child', label: '切り抜き', video: childVideo, other: parentVideo },
  ];

  const bothMounted =
    !!activePlayers[parentVideo.rel_path] && !!activePlayers[childVideo.rel_path];

  return (
    <div className="bg-zinc-900/90 border border-zinc-800 rounded-xl overflow-hidden shadow-lg">
      {/* ペアヘッダー */}
      <div className="px-3 py-2.5 md:px-4 md:py-3 bg-zinc-800/60 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs md:text-sm font-bold text-zinc-100">
            内包ペア #{pairIndex + 1}
          </span>
          <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30">
            カバー率 {pair.coverage.toFixed(1)}%
          </span>
          <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30">
            一致度 {pair.similarity.toFixed(1)}%
          </span>
          <span className="text-xs text-zinc-300 inline-flex items-center gap-1">
            <Clock size={12} className="text-zinc-400" />
            <span>
              一致区間 {formatTime(pair.match_start_sec)} 〜 {formatTime(pair.match_end_sec)}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {bothMounted && (
            <button
              type="button"
              onClick={handleRestartFromMatch}
              className="px-2 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-md transition-colors flex items-center gap-1"
              title={`フル版を ${formatTime(matchStartSec)}、切り抜きを 0:00 に戻して同時再生`}
            >
              <RotateCcw size={12} />
              <span className="hidden sm:inline">頭出し</span>
            </button>
          )}
          <button
            type="button"
            onClick={seekAndPlayBothFromMatch}
            className="px-2.5 py-1 text-xs font-medium bg-zinc-700 hover:bg-zinc-600 text-zinc-100 rounded-md transition-colors flex items-center gap-1.5"
            title={`フル版の ${formatTime(matchStartSec)} と切り抜きの先頭を合わせて同時再生`}
          >
            {isPairPlaying ? <Pause size={13} /> : <Play size={13} />}
            <span>{isPairPlaying ? '一括停止' : '一致箇所から同時再生'}</span>
          </button>
        </div>
      </div>

      {/* 左右2列比較（左：フル版、右：切り抜き） */}
      <div className="p-2.5 md:p-4 grid grid-cols-2 gap-2.5 md:gap-4">
        {cards.map(({ role, label, video, other }) => {
          const isParent = role === 'parent';
          const jfItem =
            jellyfinMap.byRelPath.get(video.rel_path.toLowerCase()) ||
            jellyfinMap.byFileName.get(video.filename.toLowerCase());
          const thumbUrl = jfItem ? getImageUrl(jfItem) : null;
          const streamUrl = jfItem
            ? getVideoStreamUrl(jfItem.Id)
            : getBackendVideoStreamUrl(video.rel_path);

          const pixels = (video.width || 0) * (video.height || 0);
          const isHigherRes = pixels > 0 && pixels === maxPixels && maxPixels > minPixels;
          const isPlayerActive = !!activePlayers[video.rel_path];

          return (
            <div
              key={`${role}-${video.rel_path}`}
              className="flex flex-col bg-[#202023] border border-zinc-800 rounded-lg overflow-hidden"
            >
              {/* プレビュー / インライン動画再生枠 */}
              <div className="relative w-full aspect-2/3 max-h-64 md:max-h-80 bg-black flex items-center justify-center overflow-hidden">
                {/* 役割バッジ（左上） */}
                <span
                  className={`absolute top-1.5 left-1.5 px-2 py-0.5 text-[10px] font-bold rounded z-10 pointer-events-none ${
                    isParent
                      ? 'bg-blue-600/85 text-white'
                      : 'bg-amber-600/85 text-white'
                  }`}
                >
                  {label} · {formatTime(video.duration)}
                </span>

                {isPlayerActive ? (
                  <video
                    ref={(el) => {
                      if (el) {
                        videoRefs.current[video.rel_path] = el;
                        applySavedVolume(el);
                      }
                    }}
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      applySavedVolume(el);
                      if (isParent && !parentSeekedOnceRef.current && matchStartSec > 0) {
                        el.currentTime = matchStartSec;
                        parentSeekedOnceRef.current = true;
                      }
                    }}
                    src={streamUrl}
                    poster={thumbUrl || undefined}
                    controls
                    playsInline
                    autoPlay
                    className="w-full h-full object-contain bg-black"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => handleEnableSinglePlayer(video.rel_path, isParent)}
                    className="relative w-full h-full group cursor-pointer flex items-center justify-center"
                    title={
                      isParent
                        ? `タップして一致開始位置 (${formatTime(matchStartSec)}) から再生`
                        : 'タップしてこの場で再生'
                    }
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={video.filename}
                        loading="lazy"
                        className="w-full h-full object-contain bg-black group-hover:opacity-80 transition-opacity"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-zinc-900 text-zinc-500 text-xs">
                        プレビュー
                      </div>
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/40 transition-colors">
                      <div className="w-10 h-10 md:w-12 md:h-12 rounded-full bg-black/70 border border-white/20 flex items-center justify-center text-white shadow-lg">
                        <Play size={20} className="fill-white ml-0.5" />
                      </div>
                    </div>
                  </button>
                )}

                {/* フルプレイヤーで開くボタン（右上） */}
                {jfItem && (
                  <button
                    type="button"
                    onClick={() => onOpenFullPlayer(jfItem.Id)}
                    className="absolute top-1.5 right-1.5 p-1.5 rounded-md bg-black/70 hover:bg-black text-zinc-200 hover:text-white border border-white/10 transition-colors z-10"
                    title="フル画面プレイヤーで開く"
                  >
                    <Maximize2 size={14} />
                  </button>
                )}
              </div>

              {/* メタデータ比較欄 */}
              <div className="p-2.5 md:p-3 flex flex-col gap-1.5 text-xs flex-1">
                <div className="flex items-center gap-1.5 text-zinc-300 font-medium truncate">
                  <Folder size={13} className="text-blue-400 shrink-0" />
                  <span className="truncate" title={video.library}>
                    {video.library}
                  </span>
                </div>

                <div
                  className="text-zinc-400 font-mono text-[11px] truncate"
                  title={video.filename}
                >
                  {video.filename}
                </div>

                {/* 再生時間 */}
                <div className="flex items-center justify-between gap-1 pt-1 border-t border-zinc-800/80">
                  <span className="text-zinc-500">長さ</span>
                  <span className={`font-mono ${isParent ? 'text-blue-300 font-semibold' : 'text-amber-300'}`}>
                    {formatTime(video.duration)}
                  </span>
                </div>

                {/* 解像度 */}
                <div className="flex items-center justify-between gap-1">
                  <span className="text-zinc-500">解像度</span>
                  <div className="flex items-center gap-1">
                    {isHigherRes && (
                      <span className="px-1.5 py-0.5 text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded">
                        高画質
                      </span>
                    )}
                    <span
                      className={`font-mono ${
                        isHigherRes ? 'text-emerald-300 font-bold' : 'text-zinc-200'
                      }`}
                    >
                      {video.width}×{video.height}
                    </span>
                  </div>
                </div>

                {/* ファイルサイズ */}
                <div className="flex items-center justify-between gap-1">
                  <span className="text-zinc-500">サイズ</span>
                  <span className="font-mono text-zinc-200">
                    {formatFileSize(video.file_size)}
                  </span>
                </div>

                {/* お気に入り & タグ数 */}
                <div className="flex items-center justify-between gap-1 pt-1 border-t border-zinc-800/80 mt-auto">
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium ${
                      video.is_favorite
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                        : 'text-zinc-500'
                    }`}
                  >
                    <Heart
                      size={12}
                      className={video.is_favorite ? 'fill-rose-400 text-rose-400' : ''}
                    />
                    <span>{video.is_favorite ? 'お気に入り' : 'なし'}</span>
                  </span>

                  <button
                    type="button"
                    onClick={() => onOpenTags(video.filename, video.tags)}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] transition-colors ${
                      video.tag_count > 0
                        ? 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700'
                        : 'text-zinc-500 hover:text-zinc-400'
                    }`}
                    title="タグ一覧を表示"
                  >
                    <Tag size={11} />
                    <span>{video.tag_count}タグ</span>
                  </button>
                </div>

                {/* 引き継ぎ削除ボタン */}
                <button
                  type="button"
                  disabled={!!resolvingRelPath}
                  onClick={() => onResolvePairVideo(video, other, releasePairPlayers)}
                  className={`mt-1.5 w-full py-2 px-2 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    resolvingRelPath === video.rel_path
                      ? 'bg-red-900/40 text-red-300 cursor-wait border border-red-800/50'
                      : resolvingRelPath
                        ? 'bg-zinc-800 text-zinc-500 cursor-not-allowed'
                        : 'bg-red-950/60 hover:bg-red-900/80 text-red-200 hover:text-white border border-red-800/60'
                  }`}
                  title="お気に入りとタグを残す側の動画へ引き継いでからゴミ箱へ移動します"
                >
                  <Trash2 size={13} className="shrink-0" />
                  <span className="truncate">
                    {resolvingRelPath === video.rel_path
                      ? '移動中...'
                      : 'こちらを削除(引継)'}
                  </span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

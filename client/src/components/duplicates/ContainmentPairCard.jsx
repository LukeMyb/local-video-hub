import { useState, useMemo, useCallback, useEffect } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Heart,
  Tag,
  Folder,
  Trash2,
  Clock,
  EyeOff,
} from 'lucide-react';
import { getBackendVideoStreamUrl } from '../../api/backend';
import { getImageUrl, getVideoStreamUrl } from '../../api/jellyfin';
import { formatTime } from '../../utils/formatters';
import { resumeAudioContext } from '../../utils/audioAnalyser';
import {
  useDuplicateVideoSync,
  computeSyncedTargetTime,
} from '../../hooks/useDuplicateVideoSync';
import { DuplicateVideoMedia } from './DuplicateVideoMedia';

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
  togglingFavoriteFilename = null,
  onToggleFavorite,
  isIgnoring = false,
  onIgnorePair,
  onClaimPlayback,
  onReleasePlayback,
}) {
  const [activePlayers, setActivePlayers] = useState({});
  const [isPairPlaying, setIsPairPlaying] = useState(false);
  const [soundActiveMap, setSoundActiveMap] = useState({});

  const parentVideo = pair.parent;
  const childVideo = pair.child;
  const matchStartSec = Number.isFinite(Number(pair.match_start_sec))
    ? Number(pair.match_start_sec)
    : 0;
  const childMatchStartSec = Number.isFinite(Number(pair.child_match_start_sec))
    ? Number(pair.child_match_start_sec)
    : 0;

  const syncEntries = useMemo(
    () => [
      {
        relPath: parentVideo.rel_path,
        anchorSec: matchStartSec,
        duration: parentVideo.duration,
      },
      {
        relPath: childVideo.rel_path,
        anchorSec: childMatchStartSec,
        duration: childVideo.duration,
      },
    ],
    [
      parentVideo.rel_path,
      parentVideo.duration,
      childVideo.rel_path,
      childVideo.duration,
      matchStartSec,
      childMatchStartSec,
    ]
  );

  const {
    videoRefs,
    registerVideoElement,
    startSynchronizedPlayback,
    cancelSyncBarrier,
    clearPendingSync,
    releaseAllVideos,
    handleVideoLoadedMetadata,
    handleVideoSeeking,
    handleVideoSeeked,
    handleVideoTimeUpdate,
    handleVideoPlay,
    handleVideoEnded,
  } = useDuplicateVideoSync({
    entries: syncEntries,
    isSimultaneousPlaying: isPairPlaying,
  });

  const handleSoundActiveChange = useCallback((relPath, isSoundActive) => {
    setSoundActiveMap((prev) =>
      prev[relPath] === isSoundActive ? prev : { ...prev, [relPath]: isSoundActive }
    );
  }, []);

  const cardId = pair.pair_id;

  const pauseCardPlayback = useCallback(() => {
    cancelSyncBarrier();
    Object.values(videoRefs.current).forEach((el) => {
      if (el) {
        el.autoplay = false;
        if (!el.paused) {
          el.pause();
        }
      }
    });
    setIsPairPlaying(false);
  }, [cancelSyncBarrier, videoRefs]);

  useEffect(() => {
    return () => {
      onReleasePlayback?.(cardId);
    };
  }, [cardId, onReleasePlayback]);

  const handleCardVideoPlay = useCallback(
    (relPath) => {
      onClaimPlayback?.(cardId, pauseCardPlayback);
      handleVideoPlay(relPath);
    },
    [cardId, onClaimPlayback, pauseCardPlayback, handleVideoPlay]
  );

  const seekAndPlayBothFromMatch = () => {
    resumeAudioContext();
    const pPath = parentVideo.rel_path;
    const cPath = childVideo.rel_path;
    const bothMounted = !!activePlayers[pPath] && !!activePlayers[cPath];

    if (!bothMounted) {
      onClaimPlayback?.(cardId, pauseCardPlayback);
      clearPendingSync();
      setActivePlayers({ [pPath]: true, [cPath]: true });
      setIsPairPlaying(true);
      startSynchronizedPlayback([
        { relPath: pPath, targetTime: matchStartSec, shouldPlay: true },
        { relPath: cPath, targetTime: childMatchStartSec, shouldPlay: true },
      ]);
      return;
    }

    if (isPairPlaying) {
      cancelSyncBarrier();
      const pEl = videoRefs.current[pPath];
      const cEl = videoRefs.current[cPath];
      if (pEl) pEl.pause();
      if (cEl) cEl.pause();
      setIsPairPlaying(false);
      onReleasePlayback?.(cardId);
    } else {
      onClaimPlayback?.(cardId, pauseCardPlayback);
      const pEl = videoRefs.current[pPath];
      const cEl = videoRefs.current[cPath];
      setIsPairPlaying(true);
      if (pEl && cEl) {
        const pTime = Number.isFinite(pEl.currentTime) ? pEl.currentTime : matchStartSec;
        const rawChildTime = computeSyncedTargetTime(pTime, matchStartSec, childMatchStartSec);
        const cDur =
          Number.isFinite(cEl.duration) && cEl.duration > 0
            ? cEl.duration
            : Number(childVideo.duration) || null;
        const isChildInRange =
          rawChildTime >= -0.25 && (cDur === null || rawChildTime < cDur - 0.05);

        if (isChildInRange) {
          startSynchronizedPlayback([
            { relPath: pPath, targetTime: pTime, shouldPlay: true },
            { relPath: cPath, targetTime: Math.max(0, rawChildTime), shouldPlay: true },
          ]);
          return;
        }
        // 子動画が一致区間外にある場合は親動画のみ再生を再開する
        pEl.play().catch(() => {});
        return;
      }
      if (pEl) pEl.play().catch(() => {});
      if (cEl) cEl.play().catch(() => {});
    }
  };

  const handleRestartFromMatch = () => {
    resumeAudioContext();
    onClaimPlayback?.(cardId, pauseCardPlayback);
    clearPendingSync();
    setIsPairPlaying(true);
    startSynchronizedPlayback([
      { relPath: parentVideo.rel_path, targetTime: matchStartSec, shouldPlay: true },
      { relPath: childVideo.rel_path, targetTime: childMatchStartSec, shouldPlay: true },
    ]);
  };

  const handleEnableSinglePlayer = (relPath) => {
    resumeAudioContext();
    onClaimPlayback?.(cardId, pauseCardPlayback);
    setActivePlayers((prev) => ({ ...prev, [relPath]: true }));
  };

  const releasePairPlayers = useCallback(() => {
    onReleasePlayback?.(cardId);
    releaseAllVideos();
    setSoundActiveMap({});
    setActivePlayers({});
    setIsPairPlaying(false);
  }, [cardId, onReleasePlayback, releaseAllVideos]);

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
  const anyPlayerActive =
    !!activePlayers[parentVideo.rel_path] || !!activePlayers[childVideo.rel_path];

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
              {childMatchStartSec >= 1 && `（切り抜き ${formatTime(childMatchStartSec)}〜）`}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onIgnorePair && (
            <button
              type="button"
              disabled={isIgnoring || !!resolvingRelPath}
              onClick={() => onIgnorePair(pair, releasePairPlayers)}
              className="px-2 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-zinc-100 border border-zinc-700 rounded-md transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
              title="このペアは重複ではないとして今後表示しないようにします（いつでも解除できます）"
            >
              <EyeOff size={12} />
              <span>{isIgnoring ? '...' : '無視'}</span>
            </button>
          )}
          {bothMounted && (
            <button
              type="button"
              onClick={handleRestartFromMatch}
              className="px-2 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-md transition-colors flex items-center gap-1"
              title={`フル版を ${formatTime(matchStartSec)}、切り抜きを ${formatTime(childMatchStartSec)} に戻して同時再生`}
            >
              <RotateCcw size={12} />
              <span className="hidden sm:inline">頭出し</span>
            </button>
          )}
          <button
            type="button"
            onClick={seekAndPlayBothFromMatch}
            className="px-2.5 py-1 text-xs font-medium bg-zinc-700 hover:bg-zinc-600 text-zinc-100 rounded-md transition-colors flex items-center gap-1.5"
            title={
              childMatchStartSec >= 1
                ? `フル版の ${formatTime(matchStartSec)} と切り抜きの ${formatTime(childMatchStartSec)} を合わせて同時再生`
                : `フル版の ${formatTime(matchStartSec)} と切り抜きの先頭を合わせて同時再生`
            }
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
          const primaryStreamUrl = jfItem ? getVideoStreamUrl(jfItem.Id) : null;
          const fallbackStreamUrl = getBackendVideoStreamUrl(video.rel_path);

          const pixels = (video.width || 0) * (video.height || 0);
          const isHigherRes = pixels > 0 && pixels === maxPixels && maxPixels > minPixels;
          const isPlayerActive = !!activePlayers[video.rel_path];
          const isSoundActive = !!soundActiveMap[video.rel_path];

          return (
            <div
              key={`${role}-${video.rel_path}`}
              className={`flex flex-col bg-[#202023] border rounded-lg overflow-hidden transition-[border-color,box-shadow] duration-200 ${
                isSoundActive
                  ? 'border-emerald-500/60 shadow-[0_0_12px_rgba(16,185,129,0.16)]'
                  : 'border-zinc-800'
              }`}
            >
              {/* プレビュー / インライン動画再生枠 + リアルタイム音声ボリューム波形バー */}
              <DuplicateVideoMedia
                relPath={video.rel_path}
                filename={video.filename}
                thumbUrl={thumbUrl}
                primaryStreamUrl={primaryStreamUrl}
                fallbackStreamUrl={fallbackStreamUrl}
                isPlayerActive={isPlayerActive}
                anyPlayerActive={anyPlayerActive}
                savedVolume={savedVolume}
                savedIsMuted={savedIsMuted}
                initialSeekSec={isParent ? matchStartSec : childMatchStartSec}
                autoPlay={!isPairPlaying}
                playButtonTitle={
                  isParent
                    ? `タップして一致開始位置 (${formatTime(matchStartSec)}) から再生`
                    : childMatchStartSec >= 1
                      ? `タップして一致開始位置 (${formatTime(childMatchStartSec)}) から再生`
                      : 'タップしてこの場で再生'
                }
                topLeftBadge={
                  <span
                    className={`absolute top-1.5 left-1.5 px-2 py-0.5 text-[10px] font-bold rounded z-10 pointer-events-none ${
                      isParent
                        ? 'bg-blue-600/85 text-white'
                        : 'bg-amber-600/85 text-white'
                    }`}
                  >
                    {label} · {formatTime(video.duration)}
                  </span>
                }
                onEnableSinglePlayer={() => handleEnableSinglePlayer(video.rel_path)}
                onOpenFullPlayer={jfItem ? () => onOpenFullPlayer(jfItem.Id) : null}
                onRegisterVideo={registerVideoElement}
                onSoundActiveChange={(active) => handleSoundActiveChange(video.rel_path, active)}
                onVideoLoadedMetadata={handleVideoLoadedMetadata}
                onVideoSeeking={handleVideoSeeking}
                onVideoSeeked={handleVideoSeeked}
                onVideoTimeUpdate={handleVideoTimeUpdate}
                onVideoPlay={handleCardVideoPlay}
                onVideoEnded={handleVideoEnded}
              />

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
                  <button
                    type="button"
                    disabled={togglingFavoriteFilename === video.filename}
                    onClick={() => onToggleFavorite?.(video.filename)}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors disabled:opacity-50 ${
                      video.is_favorite
                        ? 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30'
                        : 'bg-zinc-800/70 hover:bg-zinc-700 text-zinc-400 hover:text-rose-300 border border-zinc-700/80'
                    }`}
                    title={video.is_favorite ? 'お気に入りを解除' : 'お気に入りに追加'}
                  >
                    <Heart
                      size={12}
                      className={video.is_favorite ? 'fill-rose-400 text-rose-400' : ''}
                    />
                    <span>お気に入り</span>
                  </button>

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

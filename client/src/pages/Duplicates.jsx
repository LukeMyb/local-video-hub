import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUp,
  RefreshCw,
  Play,
  Pause,
  Heart,
  Tag,
  Folder,
  Sparkles,
  Trash2,
  Copy,
  Scissors,
  Database,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Clock,
  Square,
  X,
  EyeOff,
  RotateCcw,
} from 'lucide-react';
import {
  getDuplicates,
  scanDuplicates,
  stopDuplicateScan,
  getContainmentDuplicates,
  scanContainmentDuplicates,
  stopContainmentScan,
  getDuplicateScanStatus,
  getDuplicateCacheStatus,
  getIgnoredDuplicates,
  ignoreDuplicatePair,
  unignoreDuplicatePair,
  getBackendVideoStreamUrl,
  resolveDuplicate,
  resolveDuplicatesBatch,
  toggleFavorite,
} from '../api/backend';
import {
  getVideos,
  getLibraries,
  getImageUrl,
  getVideoStreamUrl,
  refreshLibrary,
} from '../api/jellyfin';
import { InfoModal } from '../components/player/InfoModal';
import { ContainmentPairCard } from '../components/duplicates/ContainmentPairCard';
import { DuplicateVideoMedia } from '../components/duplicates/DuplicateVideoMedia';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { useDuplicateVideoSync } from '../hooks/useDuplicateVideoSync';
import { formatTime } from '../utils/formatters';
import { resumeAudioContext } from '../utils/audioAnalyser';

function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return '-';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(2)} MB`;
}

function formatEtaDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return null;
  const sec = Math.max(0, Math.round(seconds));
  if (sec < 60) return `約${sec}秒`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `約${h}時間${m}分`;
  return m >= 10 ? `約${m}分` : `約${m}分${s}秒`;
}

function formatFinishClock(unixSec) {
  if (!unixSec) return null;
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatLastUpdated(isoString) {
  if (!isoString) return null;
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}/${mm}/${dd} ${hh}:${mi}`;
}

function DuplicateGroupCard({
  group,
  groupIndex,
  jellyfinMap,
  resolvingRelPath,
  savedVolume,
  savedIsMuted,
  onOpenTags,
  onOpenFullPlayer,
  onResolveVideo,
  togglingFavoriteFilename,
  onToggleFavorite,
  isIgnoring = false,
  onIgnoreGroup,
  onClaimPlayback,
  onReleasePlayback,
}) {
  const [activePlayers, setActivePlayers] = useState({});
  const [isGroupPlaying, setIsGroupPlaying] = useState(false);
  const [soundActiveMap, setSoundActiveMap] = useState({});

  const syncEntries = useMemo(
    () =>
      group.videos.map((v) => ({
        relPath: v.rel_path,
        anchorSec: 0,
        duration: v.duration,
      })),
    [group.videos]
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
    isSimultaneousPlaying: isGroupPlaying,
  });

  const handleSoundActiveChange = useCallback((relPath, isSoundActive) => {
    setSoundActiveMap((prev) =>
      prev[relPath] === isSoundActive ? prev : { ...prev, [relPath]: isSoundActive }
    );
  }, []);

  const cardId = group.group_id;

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
    setIsGroupPlaying(false);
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

  // グループ内での最大解像度・最大ファイルサイズを計算（優れている方をハイライトするため）
  const { maxPixels, minPixels, maxSize, minSize } = useMemo(() => {
    const pixelsList = group.videos.map((v) => (v.width || 0) * (v.height || 0));
    const sizeList = group.videos.map((v) => v.file_size || 0);
    return {
      maxPixels: Math.max(...pixelsList),
      minPixels: Math.min(...pixelsList),
      maxSize: Math.max(...sizeList),
      minSize: Math.min(...sizeList),
    };
  }, [group.videos]);

  const handleToggleSimultaneousPlay = () => {
    resumeAudioContext();
    clearPendingSync();
    const allRelPaths = group.videos.map((v) => v.rel_path);
    const allMounted = allRelPaths.every((p) => activePlayers[p]);

    if (!allMounted) {
      // 全動画のインラインプレイヤーを起動し、準備完了を揃えてから同時再生
      onClaimPlayback?.(cardId, pauseCardPlayback);
      const next = {};
      allRelPaths.forEach((p) => {
        next[p] = true;
      });
      setActivePlayers(next);
      setIsGroupPlaying(true);
      startSynchronizedPlayback(
        allRelPaths.map((relPath) => ({
          relPath,
          targetTime: 0,
          shouldPlay: true,
        }))
      );
      return;
    }

    // 既にマウント済みの場合は一括再生 / 一括一時停止を切り替え
    if (isGroupPlaying) {
      cancelSyncBarrier();
      allRelPaths.forEach((p) => {
        const el = videoRefs.current[p];
        if (el) el.pause();
      });
      setIsGroupPlaying(false);
      onReleasePlayback?.(cardId);
    } else {
      onClaimPlayback?.(cardId, pauseCardPlayback);
      const firstEl = videoRefs.current[allRelPaths[0]];
      const baseTime =
        firstEl && Number.isFinite(firstEl.currentTime) ? firstEl.currentTime : 0;
      setIsGroupPlaying(true);
      startSynchronizedPlayback(
        allRelPaths.map((relPath) => ({
          relPath,
          targetTime: baseTime,
          shouldPlay: true,
        }))
      );
    }
  };

  const handleEnableSinglePlayer = (relPath) => {
    resumeAudioContext();
    onClaimPlayback?.(cardId, pauseCardPlayback);
    setActivePlayers((prev) => ({ ...prev, [relPath]: true }));
  };

  const releaseGroupPlayers = useCallback(() => {
    onReleasePlayback?.(cardId);
    releaseAllVideos();
    setSoundActiveMap({});
    setActivePlayers({});
    setIsGroupPlaying(false);
  }, [cardId, onReleasePlayback, releaseAllVideos]);

  const anyPlayerActive = group.videos.some((v) => !!activePlayers[v.rel_path]);

  return (
    <div className="bg-zinc-900/90 border border-zinc-800 rounded-xl overflow-hidden shadow-lg">
      {/* グループヘッダー */}
      <div className="px-3 py-2.5 md:px-4 md:py-3 bg-zinc-800/60 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs md:text-sm font-bold text-zinc-100">
            グループ #{groupIndex + 1}
          </span>
          <span
            className={`px-2 py-0.5 text-xs font-semibold rounded-full ${
              group.similarity >= 99.5
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
            }`}
          >
            一致度 {group.similarity.toFixed(1)}%
          </span>
          <span className="text-xs text-zinc-400">
            再生時間 {formatTime(group.duration)}
          </span>
          {group.video_count > 2 && (
            <span className="px-2 py-0.5 text-xs bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full">
              {group.video_count}本重複
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {onIgnoreGroup && (
            <button
              type="button"
              disabled={isIgnoring || !!resolvingRelPath}
              onClick={() => onIgnoreGroup(group, releaseGroupPlayers)}
              className="px-2 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-zinc-100 border border-zinc-700 rounded-md transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
              title="このグループは重複ではないとして今後表示しないようにします（いつでも解除できます）"
            >
              <EyeOff size={12} />
              <span>{isIgnoring ? '...' : '無視'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleSimultaneousPlay}
            className="px-2.5 py-1 text-xs font-medium bg-zinc-700 hover:bg-zinc-600 text-zinc-100 rounded-md transition-colors flex items-center gap-1.5"
          >
            {isGroupPlaying ? <Pause size={13} /> : <Play size={13} />}
            <span>{isGroupPlaying ? '一括停止' : '同時再生'}</span>
          </button>
        </div>
      </div>

      {/* スマホでもPCでも横並び2列（grid-cols-2）で見比べられるカードグリッド */}
      <div className="p-2.5 md:p-4 grid grid-cols-2 gap-2.5 md:gap-4">
        {group.videos.map((video) => {
          const jfItem =
            jellyfinMap.byRelPath.get(video.rel_path.toLowerCase()) ||
            jellyfinMap.byFileName.get(video.filename.toLowerCase());
          const thumbUrl = jfItem ? getImageUrl(jfItem) : null;
          const primaryStreamUrl = jfItem ? getVideoStreamUrl(jfItem.Id) : null;
          const fallbackStreamUrl = getBackendVideoStreamUrl(video.rel_path);

          const pixels = (video.width || 0) * (video.height || 0);
          const isHigherRes = pixels > 0 && pixels === maxPixels && maxPixels > minPixels;
          const isLargerSize =
            video.file_size > 0 &&
            video.file_size === maxSize &&
            maxSize - minSize > 100 * 1024; // 100KB以上の差がある場合のみハイライト
          const isPlayerActive = !!activePlayers[video.rel_path];
          const isSoundActive = !!soundActiveMap[video.rel_path];

          return (
            <div
              key={video.rel_path}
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
                autoPlay={!isGroupPlaying}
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
                {/* ライブラリ名 */}
                <div className="flex items-center gap-1.5 text-zinc-300 font-medium truncate">
                  <Folder size={13} className="text-blue-400 shrink-0" />
                  <span className="truncate" title={video.library}>
                    {video.library}
                  </span>
                </div>

                {/* ファイル名 */}
                <div
                  className="text-zinc-400 font-mono text-[11px] truncate"
                  title={video.filename}
                >
                  {video.filename}
                </div>

                {/* 解像度 */}
                <div className="flex items-center justify-between gap-1 pt-1 border-t border-zinc-800/80">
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
                  <span
                    className={`font-mono ${
                      isLargerSize ? 'text-emerald-300 font-semibold' : 'text-zinc-200'
                    }`}
                  >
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

                {/* 引き継ぎ削除ボタン (Step 4) */}
                <button
                  type="button"
                  disabled={!!resolvingRelPath}
                  onClick={() => onResolveVideo(group, video, releaseGroupPlayers)}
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

export default function Duplicates() {
  const navigate = useNavigate();
  const [savedActiveTab, setActiveTab] = useLocalStorage(
    'jellyfin_duplicatesActiveTab',
    'exact'
  ); // 'exact' | 'containment'
  const activeTab = savedActiveTab === 'containment' ? 'containment' : 'exact';
  const [groups, setGroups] = useState([]);
  const [cachedCount, setCachedCount] = useState(0);
  const [scanStatus, setScanStatus] = useState(null);
  const [containmentPairs, setContainmentPairs] = useState([]);
  const [containmentCachedCount, setContainmentCachedCount] = useState(0);
  const [containmentScanStatus, setContainmentScanStatus] = useState(null);
  const [cacheStatus, setCacheStatus] = useState(null);
  const [isCacheStatusLoading, setIsCacheStatusLoading] = useState(false);
  const [isCacheBreakdownOpen, setIsCacheBreakdownOpen] = useState(false);
  const [libraries, setLibraries] = useState([]);
  const [selectedLibrary, setSelectedLibrary] = useState('');
  const [exactLoading, setExactLoading] = useState(true);
  const [containmentLoading, setContainmentLoading] = useState(true);
  const [error, setError] = useState(null);
  const [stopNotice, setStopNotice] = useState(null);
  const [ignoreNotice, setIgnoreNotice] = useState(null);
  const [ignoredItems, setIgnoredItems] = useState([]);
  const [isIgnoredPanelOpen, setIsIgnoredPanelOpen] = useState(false);
  const [ignoringId, setIgnoringId] = useState(null);
  const [unignoringId, setUnignoringId] = useState(null);
  const [togglingFavoriteFilename, setTogglingFavoriteFilename] = useState(null);
  const [isRequestingStop, setIsRequestingStop] = useState(false);
  const [resolvingRelPath, setResolvingRelPath] = useState(null);
  const [isBulkResolving, setIsBulkResolving] = useState(false);
  const [homeLibraryId] = useLocalStorage('jellyfin_libraryId', null);
  const [isLibraryReady, setIsLibraryReady] = useState(() => !homeLibraryId);
  const [savedVolume] = useLocalStorage('jellyfin_volume', 100);
  const [savedIsMuted] = useLocalStorage('jellyfin_isMuted', false);
  const scrollToTopBtnRef = useRef(null);
  // 画面全体で1つのグループ/ペアのみ再生するよう排他制御するコーディネーター
  const activePlaybackRef = useRef({ id: null, pause: null });

  const claimCardPlayback = useCallback((cardId, pauseFn) => {
    const current = activePlaybackRef.current;
    if (current.id && current.id !== cardId && current.pause) {
      current.pause();
    }
    activePlaybackRef.current = { id: cardId, pause: pauseFn };
  }, []);

  const releaseCardPlayback = useCallback((cardId) => {
    if (activePlaybackRef.current.id === cardId) {
      activePlaybackRef.current = { id: null, pause: null };
    }
  }, []);

  // スクロール検知（上に戻るボタンの制御：300pxより下かつ上スクロール時のみ表示）
  useEffect(() => {
    let lastScrollY = window.scrollY;
    let isScrollingUp = false;
    let ticking = false;

    const updateScrollTopBtn = (show) => {
      if (!scrollToTopBtnRef.current) return;
      if (show) {
        scrollToTopBtnRef.current.style.opacity = '1';
        scrollToTopBtnRef.current.style.pointerEvents = 'auto';
        scrollToTopBtnRef.current.style.transform = 'translateY(0)';
      } else {
        scrollToTopBtnRef.current.style.opacity = '0';
        scrollToTopBtnRef.current.style.pointerEvents = 'none';
        scrollToTopBtnRef.current.style.transform = 'translateY(10px)';
      }
    };

    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          const currentScrollY = window.scrollY;

          if (currentScrollY < lastScrollY) {
            isScrollingUp = true;
          } else if (currentScrollY > lastScrollY) {
            isScrollingUp = false;
          }

          updateScrollTopBtn(currentScrollY > 300 && isScrollingUp);

          lastScrollY = currentScrollY;
          ticking = false;
        });
        ticking = true;
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // Jellyfinアイテムの照合マップ (サムネイル & ストリームURL取得用)
  const [jellyfinItems, setJellyfinItems] = useState([]);

  // タグ確認モーダル用
  const [tagModalInfo, setTagModalInfo] = useState({
    isOpen: false,
    filename: '',
    tags: [],
  });

  const jellyfinMap = useMemo(() => {
    const byRelPath = new Map();
    const byFileName = new Map();

    for (const item of jellyfinItems) {
      if (!item.Path) continue;
      const parts = item.Path.split(/[\\/]/);
      const fileName = parts[parts.length - 1];
      if (fileName) {
        byFileName.set(fileName.toLowerCase(), item);
      }
      const mediaIdx = parts.findIndex((p) => p.toLowerCase() === 'media');
      if (mediaIdx !== -1 && mediaIdx + 1 < parts.length) {
        const rel = parts.slice(mediaIdx + 1).join('/').toLowerCase();
        byRelPath.set(rel, item);
      }
    }

    return { byRelPath, byFileName };
  }, [jellyfinItems]);

  const fetchExactData = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setExactLoading(true);
      try {
        const exactData = await getDuplicates({
          library: selectedLibrary || null,
        });
        setGroups(exactData.groups || []);
        setCachedCount(exactData.cached_count || 0);
        setScanStatus(exactData.scan_status || null);
        setError(null);
      } catch (err) {
        console.error(err);
        setError(err.message || '重複データの取得に失敗しました');
      } finally {
        if (showSpinner) setExactLoading(false);
      }
    },
    [selectedLibrary]
  );

  const fetchContainmentData = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setContainmentLoading(true);
      try {
        const containmentData = await getContainmentDuplicates({
          library: selectedLibrary || null,
        });
        setContainmentPairs(containmentData.pairs || []);
        setContainmentCachedCount(containmentData.cached_count || 0);
        setContainmentScanStatus(containmentData.scan_status || null);
      } catch (err) {
        console.error(err);
        setError(err.message || '内包重複データの取得に失敗しました');
      } finally {
        if (showSpinner) setContainmentLoading(false);
      }
    },
    [selectedLibrary]
  );

  const fetchCacheStatus = useCallback(async () => {
    setIsCacheStatusLoading(true);
    try {
      const data = await getDuplicateCacheStatus();
      setCacheStatus(data);
    } catch (err) {
      console.error('Failed to fetch duplicate cache status:', err);
    } finally {
      setIsCacheStatusLoading(false);
    }
  }, []);

  const fetchIgnoredData = useCallback(async () => {
    try {
      const data = await getIgnoredDuplicates({
        library: selectedLibrary || null,
      });
      setIgnoredItems(data.items || []);
    } catch (err) {
      console.error('Failed to fetch ignored duplicates:', err);
    }
  }, [selectedLibrary]);

  const fetchDuplicateData = useCallback(
    async (showSpinner = false) => {
      await Promise.all([
        fetchExactData(showSpinner),
        fetchContainmentData(showSpinner),
        fetchCacheStatus(),
        fetchIgnoredData(),
      ]);
    },
    [fetchExactData, fetchContainmentData, fetchCacheStatus, fetchIgnoredData]
  );

  // 初回マウント時にライブラリ一覧・Jellyfin全動画リスト・キャッシュ状況を取得
  useEffect(() => {
    let cancelled = false;

    getDuplicateCacheStatus()
      .then((data) => {
        if (!cancelled) {
          setCacheStatus(data);
        }
      })
      .catch((err) => console.error('Failed to fetch duplicate cache status:', err));

    getLibraries()
      .then((data) => {
        if (cancelled) return;
        const libs = (data.Items || []).filter(
          (lib) => (lib.Name || '').toLowerCase() !== 'trash'
        );
        setLibraries(libs);
        if (homeLibraryId) {
          const matched = libs.find((lib) => lib.Id === homeLibraryId);
          if (matched?.Name) {
            setSelectedLibrary(matched.Name);
          }
        }
      })
      .catch((err) => console.error('Failed to fetch libraries:', err))
      .finally(() => {
        if (!cancelled) setIsLibraryReady(true);
      });

    getVideos()
      .then((data) => {
        if (!cancelled) setJellyfinItems(data.Items || []);
      })
      .catch((err) => console.error('Failed to fetch videos for thumbnail map:', err));

    return () => {
      cancelled = true;
    };
  }, [homeLibraryId]);

  // 選択ライブラリ変更時に「同一動画」と「切り抜き・内包」を独立して並列取得（遅い方に引きずられない）
  useEffect(() => {
    if (!isLibraryReady) return;
    let cancelled = false;
    const libParam = selectedLibrary || null;

    getDuplicates({ library: libParam })
      .then((exactData) => {
        if (cancelled) return;
        setGroups(exactData.groups || []);
        setCachedCount(exactData.cached_count || 0);
        setScanStatus(exactData.scan_status || null);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
        setError(err.message || '重複データの取得に失敗しました');
      })
      .finally(() => {
        if (!cancelled) setExactLoading(false);
      });

    getContainmentDuplicates({ library: libParam })
      .then((containmentData) => {
        if (cancelled) return;
        setContainmentPairs(containmentData.pairs || []);
        setContainmentCachedCount(containmentData.cached_count || 0);
        setContainmentScanStatus(containmentData.scan_status || null);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
      })
      .finally(() => {
        if (!cancelled) setContainmentLoading(false);
      });

    getIgnoredDuplicates({ library: libParam })
      .then((ignoredData) => {
        if (cancelled) return;
        setIgnoredItems(ignoredData.items || []);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Failed to fetch ignored duplicates:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedLibrary, isLibraryReady]);

  // バックグラウンドスキャン実行中は軽量な scan-status エンドポイントのみ1.5秒おきにポーリングし、完了時に一覧を再取得
  const isExactScanning = !!scanStatus?.is_scanning;
  const isContainmentScanning = !!containmentScanStatus?.is_scanning;
  const isAnyScanning = isExactScanning || isContainmentScanning;
  useEffect(() => {
    if (!isAnyScanning) return;
    const timer = setInterval(async () => {
      try {
        const res = await getDuplicateScanStatus();
        const nextExact = res.exact_scan_status || null;
        const nextContainment = res.containment_scan_status || null;
        setScanStatus(nextExact);
        setContainmentScanStatus(nextContainment);

        if (isExactScanning && !nextExact?.is_scanning) {
          fetchExactData(false);
          fetchCacheStatus();
          if (nextExact?.was_stopped) {
            const saved = nextExact?.last_result?.processed ?? nextExact?.saved_count ?? 0;
            setStopNotice(
              `同一動画のスキャンを停止しました（今回保存済: ${saved.toLocaleString()}本 / 次回スキャン時に続きから再開できます）`
            );
          }
        }
        if (isContainmentScanning && !nextContainment?.is_scanning) {
          fetchContainmentData(false);
          fetchCacheStatus();
          if (nextContainment?.was_stopped) {
            const saved = nextContainment?.last_result?.processed ?? nextContainment?.saved_count ?? 0;
            setStopNotice(
              `切り抜き・内包スキャンを停止しました（今回保存済: ${saved.toLocaleString()}本 / 次回スキャン時に続きから再開できます）`
            );
          }
        }
      } catch (err) {
        console.error('Failed to poll scan status:', err);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [
    isAnyScanning,
    isExactScanning,
    isContainmentScanning,
    fetchExactData,
    fetchContainmentData,
    fetchCacheStatus,
  ]);

  const handleStartScan = async () => {
    try {
      setError(null);
      setStopNotice(null);
      if (activeTab === 'containment') {
        const res = await scanContainmentDuplicates({
          library: selectedLibrary || null,
          force: false,
          runAsync: true,
        });
        setContainmentScanStatus(res.scan_status);
      } else {
        const res = await scanDuplicates({
          library: selectedLibrary || null,
          force: false,
          runAsync: true,
        });
        setScanStatus(res.scan_status);
      }
    } catch (err) {
      alert(`スキャン開始エラー: ${err.message}`);
    }
  };

  const handleStopScan = async () => {
    const currentStatus = activeTab === 'containment' ? containmentScanStatus : scanStatus;
    if (!currentStatus?.is_scanning || currentStatus?.is_stopping || isRequestingStop) return;

    setIsRequestingStop(true);
    try {
      setError(null);
      if (activeTab === 'containment') {
        const res = await stopContainmentScan();
        if (res.scan_status) {
          setContainmentScanStatus(res.scan_status);
        }
      } else {
        const res = await stopDuplicateScan();
        if (res.scan_status) {
          setScanStatus(res.scan_status);
        }
      }
    } catch (err) {
      alert(`スキャン停止エラー: ${err.message}`);
    } finally {
      setIsRequestingStop(false);
    }
  };

  const executeSingleResolve = async (targetVideo, keepRelPaths, releasePlayers) => {
    if (!keepRelPaths || keepRelPaths.length === 0) return;

    const inheritNotes = [];
    if (targetVideo.is_favorite) {
      inheritNotes.push('・お気に入り登録状態 (❤️)');
    }
    if (targetVideo.tag_count > 0) {
      inheritNotes.push(`・NFOタグ (${targetVideo.tag_count}個)`);
    }

    const inheritMessage =
      inheritNotes.length > 0
        ? `\n\n以下のデータが残す動画へ自動で引き継がれます：\n${inheritNotes.join('\n')}`
        : '';

    const confirmed = window.confirm(
      `[${targetVideo.library}] ${targetVideo.filename}\nをゴミ箱へ移動しますか？${inheritMessage}`
    );
    if (!confirmed) return;

    setResolvingRelPath(targetVideo.rel_path);
    try {
      // Windowsでのファイルロック(WinError 32)を防ぐため、削除リクエスト前に<video>のストリーム接続を明示的に破棄する
      if (releasePlayers) {
        releasePlayers();
        await new Promise((resolve) => setTimeout(resolve, 150));
      }

      await resolveDuplicate({
        trashRelPath: targetVideo.rel_path,
        keepRelPaths,
        mergeMetadata: true,
      });

      // ホーム画面のキャッシュでも非表示になるようにセッションストレージを更新
      const jfItem =
        jellyfinMap.byRelPath.get(targetVideo.rel_path.toLowerCase()) ||
        jellyfinMap.byFileName.get(targetVideo.filename.toLowerCase());
      if (jfItem?.Id) {
        const hidden = JSON.parse(sessionStorage.getItem('jellyfin_hidden_ids') || '{}');
        hidden[jfItem.Id] = Date.now();
        sessionStorage.setItem('jellyfin_hidden_ids', JSON.stringify(hidden));
      }
      sessionStorage.setItem('jellyfin_delay_fetch', 'true');

      // Jellyfinにライブラリスキャンを非同期で要求
      refreshLibrary().catch((e) => console.error(e));

      // 最新の一覧を再取得
      await fetchDuplicateData(false);
    } catch (err) {
      console.error(err);
      alert(`削除（引き継ぎ）エラー: ${err.message}`);
    } finally {
      setResolvingRelPath(null);
    }
  };

  const handleResolveVideo = async (group, targetVideo, releaseGroupPlayers) => {
    const keepRelPaths = group.videos
      .filter((v) => v.rel_path !== targetVideo.rel_path)
      .map((v) => v.rel_path);
    await executeSingleResolve(targetVideo, keepRelPaths, releaseGroupPlayers);
  };

  const handleResolveContainmentVideo = async (targetVideo, keepVideo, releasePairPlayers) => {
    if (!keepVideo?.rel_path) return;
    await executeSingleResolve(targetVideo, [keepVideo.rel_path], releasePairPlayers);
  };

  const handleToggleFavorite = useCallback(
    async (filename) => {
      if (!filename || togglingFavoriteFilename) return;
      setTogglingFavoriteFilename(filename);
      try {
        const isFav = await toggleFavorite(filename);
        setGroups((prev) =>
          prev.map((g) => ({
            ...g,
            videos: g.videos.map((v) =>
              v.filename === filename ? { ...v, is_favorite: isFav } : v
            ),
          }))
        );
        setContainmentPairs((prev) =>
          prev.map((p) => ({
            ...p,
            parent:
              p.parent.filename === filename ? { ...p.parent, is_favorite: isFav } : p.parent,
            child:
              p.child.filename === filename ? { ...p.child, is_favorite: isFav } : p.child,
          }))
        );
      } catch (err) {
        console.error(err);
        alert(`お気に入りの更新エラー: ${err.message}`);
      } finally {
        setTogglingFavoriteFilename(null);
      }
    },
    [togglingFavoriteFilename]
  );

  const handleIgnoreExactGroup = async (group, releaseGroupPlayers) => {
    if (!group?.videos || group.videos.length < 2 || ignoringId) return;
    setIgnoringId(group.group_id);
    try {
      releaseGroupPlayers?.();
      const res = await ignoreDuplicatePair({
        mode: 'exact',
        relPaths: group.videos.map((v) => v.rel_path),
      });
      const recordIds = (res.records || []).map((r) => r.id).filter(Boolean);
      const label = group.videos.map((v) => v.filename).slice(0, 2).join(' / ');
      setIgnoreNotice({
        message: `同一動画の重複を無視しました（${label}${group.videos.length > 2 ? ` 他${group.videos.length - 2}本` : ''}）`,
        recordIds,
        mode: 'exact',
      });
      await Promise.all([fetchExactData(false), fetchIgnoredData()]);
    } catch (err) {
      console.error(err);
      alert(`無視登録エラー: ${err.message}`);
    } finally {
      setIgnoringId(null);
    }
  };

  const handleIgnoreContainmentPair = async (pair, releasePairPlayers) => {
    if (!pair?.parent?.rel_path || !pair?.child?.rel_path || ignoringId) return;
    setIgnoringId(pair.pair_id);
    try {
      releasePairPlayers?.();
      const res = await ignoreDuplicatePair({
        mode: 'containment',
        relPaths: [pair.parent.rel_path, pair.child.rel_path],
      });
      const recordIds = (res.records || []).map((r) => r.id).filter(Boolean);
      setIgnoreNotice({
        message: `内包ペアを無視しました（${pair.parent.filename} ↔ ${pair.child.filename}）`,
        recordIds,
        mode: 'containment',
      });
      await Promise.all([fetchContainmentData(false), fetchIgnoredData()]);
    } catch (err) {
      console.error(err);
      alert(`無視登録エラー: ${err.message}`);
    } finally {
      setIgnoringId(null);
    }
  };

  const handleUndoIgnore = async () => {
    if (!ignoreNotice?.recordIds?.length || unignoringId) return;
    setUnignoringId('undo');
    try {
      await unignoreDuplicatePair({ ids: ignoreNotice.recordIds });
      const targetMode = ignoreNotice.mode;
      setIgnoreNotice(null);
      await Promise.all([
        targetMode === 'containment' ? fetchContainmentData(false) : fetchExactData(false),
        fetchIgnoredData(),
      ]);
    } catch (err) {
      console.error(err);
      alert(`無視解除エラー: ${err.message}`);
    } finally {
      setUnignoringId(null);
    }
  };

  const handleUnignoreItem = async (item) => {
    if (!item?.id || unignoringId) return;
    setUnignoringId(item.id);
    try {
      await unignoreDuplicatePair({ id: item.id });
      if (ignoreNotice?.recordIds?.includes(item.id)) {
        setIgnoreNotice(null);
      }
      await Promise.all([
        item.mode === 'containment' ? fetchContainmentData(false) : fetchExactData(false),
        fetchIgnoredData(),
      ]);
    } catch (err) {
      console.error(err);
      alert(`無視解除エラー: ${err.message}`);
    } finally {
      setUnignoringId(null);
    }
  };

  const activeIgnoredItems = useMemo(
    () => ignoredItems.filter((item) => item.mode === activeTab),
    [ignoredItems, activeTab]
  );

  const activeScanStatus = activeTab === 'containment' ? containmentScanStatus : scanStatus;
  const isScanning = !!activeScanStatus?.is_scanning;
  const isStopping = !!activeScanStatus?.is_stopping || isRequestingStop;
  const scanProgressPercent =
    isScanning && activeScanStatus?.total > 0
      ? Math.round((activeScanStatus.current / activeScanStatus.total) * 100)
      : 0;

  const activeModeCache = activeTab === 'containment' ? cacheStatus?.containment : cacheStatus?.exact;
  const otherModeCache = activeTab === 'containment' ? cacheStatus?.exact : cacheStatus?.containment;

  const scopedCacheStats = useMemo(() => {
    if (!activeModeCache) return null;
    if (!selectedLibrary) {
      return activeModeCache;
    }
    const matched = (activeModeCache.by_library || []).find(
      (item) => item.library.toLowerCase() === selectedLibrary.toLowerCase()
    );
    if (matched) {
      return {
        ...matched,
        stale_db_count: 0,
        last_updated_at: activeModeCache.last_updated_at,
      };
    }
    return {
      library: selectedLibrary,
      total_files: 0,
      cached_count: 0,
      uncached_count: 0,
      outdated_count: 0,
      pending_count: 0,
      stale_db_count: 0,
      coverage_percent: 0,
      last_updated_at: activeModeCache.last_updated_at,
    };
  }, [activeModeCache, selectedLibrary]);

  const handleSelectLibrary = useCallback((libName) => {
    setExactLoading(true);
    setContainmentLoading(true);
    setSelectedLibrary(libName);
  }, []);

  const exactMatchGroups = useMemo(
    () => groups.filter((g) => g.similarity >= 100.0 && g.videos.length >= 2),
    [groups]
  );

  const { exactTrashCount, exactTrashBytes } = useMemo(() => {
    let count = 0;
    let bytes = 0;
    for (const g of exactMatchGroups) {
      for (let i = 1; i < g.videos.length; i++) {
        count += 1;
        bytes += g.videos[i].file_size || 0;
      }
    }
    return { exactTrashCount: count, exactTrashBytes: bytes };
  }, [exactMatchGroups]);

  const handleBulkResolveExactMatches = async () => {
    if (exactMatchGroups.length === 0 || isBulkResolving) return;

    const confirmed = window.confirm(
      `一致度 100.0% の重複グループ ${exactMatchGroups.length} 組（削除対象: 計 ${exactTrashCount} 本 / ${formatFileSize(exactTrashBytes)}）を一括でゴミ箱へ移動しますか？\n\n※各グループで最も高画質・大容量の1本（左端のカード）を残し、お気に入りとタグを引き継いで残りをゴミ箱へ移動します。`
    );
    if (!confirmed) return;

    setIsBulkResolving(true);
    try {
      // 再生中・一時停止中のすべての<video>のストリーム接続を解放してWindowsのファイルロックを防ぐ
      document.querySelectorAll('video').forEach((el) => {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          // ignore
        }
      });
      await new Promise((resolve) => setTimeout(resolve, 150));

      const items = exactMatchGroups.map((g) => ({
        keep_rel_path: g.videos[0].rel_path,
        trash_rel_paths: g.videos.slice(1).map((v) => v.rel_path),
      }));

      const res = await resolveDuplicatesBatch({
        items,
        mergeMetadata: true,
      });

      // ホーム画面のキャッシュでも非表示になるようにセッションストレージを更新
      const hidden = JSON.parse(sessionStorage.getItem('jellyfin_hidden_ids') || '{}');
      const now = Date.now();
      for (const trashedRel of res.trashed_rel_paths || []) {
        const fileName = trashedRel.split('/').pop() || '';
        const jfItem =
          jellyfinMap.byRelPath.get(trashedRel.toLowerCase()) ||
          jellyfinMap.byFileName.get(fileName.toLowerCase());
        if (jfItem?.Id) {
          hidden[jfItem.Id] = now;
        }
      }
      sessionStorage.setItem('jellyfin_hidden_ids', JSON.stringify(hidden));
      sessionStorage.setItem('jellyfin_delay_fetch', 'true');

      refreshLibrary().catch((e) => console.error(e));
      await fetchDuplicateData(false);

      if (res.failed && res.failed.length > 0) {
        alert(
          `${res.trashed_count}本をゴミ箱へ移動しました（${res.failed.length}本は移動できませんでした）。`
        );
      }
    } catch (err) {
      console.error(err);
      alert(`一括削除エラー: ${err.message}`);
    } finally {
      setIsBulkResolving(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200 flex flex-col pb-16">
      {/* 上部固定ヘッダー */}
      <div className="sticky top-0 z-30 bg-zinc-900/95 backdrop-blur-md border-b border-zinc-800 px-3 py-3 portrait:pt-14 md:portrait:pt-3 md:px-6">
        <div className="max-w-6xl mx-auto flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => navigate('/')}
                className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-800 rounded-md transition-colors shrink-0"
                title="ホームへ戻る"
              >
                <ArrowLeft size={22} />
              </button>
              <div className="min-w-0">
                <h1 className="text-base md:text-lg font-bold text-zinc-100 truncate">
                  重複動画の確認
                </h1>
                <p className="text-xs text-zinc-400">
                  {activeTab === 'containment' ? (
                    <>
                      検出:{' '}
                      <span className="text-zinc-100 font-semibold">
                        {containmentPairs.length}
                      </span>{' '}
                      ペア
                    </>
                  ) : (
                    <>
                      検出: <span className="text-zinc-100 font-semibold">{groups.length}</span>{' '}
                      グループ
                    </>
                  )}
                  <span className="mx-1.5 text-zinc-600">|</span>
                  {scopedCacheStats ? (
                    <>
                      キャッシュ:{' '}
                      <span className="text-zinc-200 font-mono">
                        {scopedCacheStats.cached_count.toLocaleString()} /{' '}
                        {scopedCacheStats.total_files.toLocaleString()}
                      </span>{' '}
                      本{' '}
                      <span
                        className={`font-mono font-semibold ${
                          scopedCacheStats.total_files > 0 && scopedCacheStats.pending_count === 0
                            ? 'text-emerald-400'
                            : 'text-amber-300'
                        }`}
                      >
                        ({scopedCacheStats.coverage_percent.toFixed(1)}%)
                      </span>
                    </>
                  ) : (
                    <>
                      キャッシュ済:{' '}
                      <span className="text-zinc-300">
                        {(activeTab === 'containment'
                          ? containmentCachedCount
                          : cachedCount
                        ).toLocaleString()}
                      </span>{' '}
                      本
                    </>
                  )}
                </p>
              </div>
            </div>

            {/* ライブラリ絞り込み & スキャンボタン */}
            <div className="flex items-center gap-2 shrink-0">
              <select
                value={selectedLibrary}
                onChange={(e) => handleSelectLibrary(e.target.value)}
                className="py-1.5 px-2.5 bg-zinc-800 border border-zinc-700 rounded-md text-xs md:text-sm text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-600 max-w-36 md:max-w-52 truncate"
              >
                <option value="">すべてのライブラリ</option>
                {libraries.map((lib) => (
                  <option key={lib.Id} value={lib.Name}>
                    {lib.Name}
                  </option>
                ))}
              </select>

              {isScanning ? (
                <button
                  type="button"
                  onClick={handleStopScan}
                  disabled={isStopping}
                  className={`px-3 py-1.5 rounded-md text-xs md:text-sm font-medium flex items-center gap-1.5 transition-colors ${
                    isStopping
                      ? 'bg-red-900/50 text-red-200 border border-red-800/60 cursor-wait'
                      : 'bg-red-600 hover:bg-red-500 text-white'
                  }`}
                  title="実行中のスキャンを停止します（処理済みのキャッシュは保存されます）"
                >
                  {isStopping ? (
                    <RefreshCw size={14} className="animate-spin" />
                  ) : (
                    <Square size={13} className="fill-current" />
                  )}
                  <span>{isStopping ? '停止中...' : '停止'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStartScan}
                  className="px-3 py-1.5 rounded-md text-xs md:text-sm font-medium flex items-center gap-1.5 transition-colors bg-blue-600 hover:bg-blue-500 text-white"
                  title={
                    activeTab === 'containment'
                      ? scopedCacheStats?.pending_count > 0
                        ? `未キャッシュ・更新要の${scopedCacheStats.pending_count.toLocaleString()}本のタイムラインハッシュを抽出します`
                        : '新規・未キャッシュ動画の0.5秒間隔タイムラインハッシュを抽出します'
                      : scopedCacheStats?.pending_count > 0
                        ? `未キャッシュ・更新要の${scopedCacheStats.pending_count.toLocaleString()}本のハッシュを計算します`
                        : '新規・未キャッシュの動画のハッシュを計算します'
                  }
                >
                  <RefreshCw size={15} />
                  <span>スキャン</span>
                  {scopedCacheStats && scopedCacheStats.pending_count > 0 && (
                    <span className="px-1.5 py-0.2 text-[10px] font-mono font-semibold rounded-full bg-amber-400/20 text-amber-200 border border-amber-300/30">
                      +{scopedCacheStats.pending_count.toLocaleString()}
                    </span>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* モード切り替えタブ（同一動画 / 切り抜き・内包） */}
          <div className="flex items-center gap-1.5 bg-zinc-950/70 p-1 rounded-lg border border-zinc-800/80 w-full sm:w-fit">
            <button
              type="button"
              onClick={() => setActiveTab('exact')}
              className={`flex-1 sm:flex-none px-3 py-1.5 rounded-md text-xs md:text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                activeTab === 'exact'
                  ? 'bg-zinc-800 text-white shadow'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Copy size={14} />
              <span>同一動画</span>
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-zinc-700/80 text-zinc-200 font-mono">
                {groups.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('containment')}
              className={`flex-1 sm:flex-none px-3 py-1.5 rounded-md text-xs md:text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                activeTab === 'containment'
                  ? 'bg-zinc-800 text-white shadow'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Scissors size={14} />
              <span>切り抜き・内包</span>
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-zinc-700/80 text-zinc-200 font-mono">
                {containmentPairs.length}
              </span>
            </button>
          </div>

          {/* スキャン進捗バー（全体像・キャッシュ状況・推定残り時間/完了時刻） */}
          {isScanning && (() => {
            const totalFiles = activeScanStatus.total_files || 0;
            const skippedCached = activeScanStatus.skipped_cached || 0;
            const currentNew = activeScanStatus.current || 0;
            const totalNew = activeScanStatus.total || 0;
            const savedCount = activeScanStatus.saved_count || 0;
            const totalCachedNow = skippedCached + currentNew;
            const totalSavedNow = skippedCached + savedCount;
            const isMatching = activeScanStatus.phase === 'matching';

            const overallPercent =
              totalFiles > 0
                ? Math.min(100, Math.round((totalCachedNow / totalFiles) * 1000) / 10)
                : scanProgressPercent;
            const existingBarWidth =
              totalFiles > 0 ? Math.min(100, (skippedCached / totalFiles) * 100) : 0;
            const newBarWidth =
              totalFiles > 0
                ? Math.min(100 - existingBarWidth, (currentNew / totalFiles) * 100)
                : scanProgressPercent;

            const etaText = formatEtaDuration(activeScanStatus.eta_seconds);
            const finishClock = formatFinishClock(activeScanStatus.estimated_finish_at);
            const speed = activeScanStatus.speed_per_sec;

            return (
              <div className="bg-zinc-800/80 border border-zinc-700 rounded-lg p-3 flex flex-col gap-2">
                {/* 1行目: ステータス + 推定残り時間/終了予定時刻 */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-200 font-medium">
                    {activeTab === 'containment' ? '[切り抜き・内包] ' : '[同一動画] '}
                    {isStopping
                      ? 'スキャンを停止中...（処理済みキャッシュを保存しています）'
                      : isMatching
                        ? '内包ペアを照合・キャッシュ更新中...'
                        : activeScanStatus.target_library
                          ? `「${activeScanStatus.target_library}」をスキャン中...`
                          : '全ライブラリをスキャン中...'}
                  </span>
                  <span className="font-mono text-zinc-200">
                    {isStopping ? (
                      <span className="text-red-300">停止処理中...</span>
                    ) : isMatching ? (
                      '照合中...'
                    ) : etaText ? (
                      <>
                        残り <span className="text-blue-300 font-semibold">{etaText}</span>
                        {finishClock && (
                          <span className="text-zinc-400"> ({finishClock}頃完了)</span>
                        )}
                      </>
                    ) : (
                      <span className="text-zinc-400">推定時間を計算中...</span>
                    )}
                  </span>
                </div>

                {/* 2行目: 2色スタックプログレスバー（緑=既存キャッシュ / 青=今回処理済み） */}
                <div className="w-full h-2 bg-zinc-700 rounded-full overflow-hidden flex">
                  {isMatching ? (
                    <div className="h-full w-full bg-purple-500 animate-pulse" />
                  ) : (
                    <>
                      {existingBarWidth > 0 && (
                        <div
                          className="h-full bg-emerald-500/80 transition-all duration-300"
                          style={{ width: `${existingBarWidth}%` }}
                          title={`既存キャッシュ: ${skippedCached}本`}
                        />
                      )}
                      {newBarWidth > 0 && (
                        <div
                          className="h-full bg-blue-500 transition-all duration-300"
                          style={{ width: `${newBarWidth}%` }}
                          title={`今回処理済: ${currentNew}本`}
                        />
                      )}
                    </>
                  )}
                </div>

                {/* 3行目: 全体進捗・キャッシュ内訳・DB保存済み件数・処理速度 */}
                {!isMatching && (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                    <div className="flex items-center gap-2 flex-wrap">
                      {totalFiles > 0 ? (
                        <span className="text-zinc-200 font-semibold font-mono">
                          全体 {overallPercent.toFixed(1)}% ({totalCachedNow.toLocaleString()} /{' '}
                          {totalFiles.toLocaleString()}本)
                        </span>
                      ) : (
                        <span className="text-zinc-200 font-mono">
                          {currentNew} / {totalNew} 件
                        </span>
                      )}
                      {totalFiles > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-emerald-500/80 inline-block" />
                          既存 {skippedCached.toLocaleString()}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2 h-2 rounded-full bg-blue-500 inline-block" />
                        今回 {currentNew.toLocaleString()} / {totalNew.toLocaleString()}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 font-mono">
                      <span>DB保存済: {totalSavedNow.toLocaleString()}本</span>
                      {speed !== null && speed !== undefined && (
                        <span>· {speed.toFixed(1)}本/秒</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* 一致度100%の一括削除バー（同一動画タブのみ表示） */}
          {activeTab === 'exact' && !exactLoading && exactMatchGroups.length > 0 && (
            <div className="bg-emerald-950/30 border border-emerald-800/50 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-zinc-300">
                一致度100%:{' '}
                <span className="font-bold text-emerald-300">{exactMatchGroups.length}組</span>
                <span className="text-zinc-400">
                  （削除対象 {exactTrashCount}本 / {formatFileSize(exactTrashBytes)}）
                </span>
              </div>
              <button
                type="button"
                onClick={handleBulkResolveExactMatches}
                disabled={isBulkResolving || !!resolvingRelPath}
                className="px-3 py-1.5 rounded-md text-xs font-medium bg-red-700 hover:bg-red-600 text-white transition-colors flex items-center gap-1.5 shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                title="一致度100%の各グループで1本（高画質・大容量優先）を残し、お気に入りとタグを引き継いで残りを一括でゴミ箱へ移動します"
              >
                <Trash2 size={13} className="shrink-0" />
                <span>
                  {isBulkResolving
                    ? '一括削除中...'
                    : `100%一致を一括削除 (${exactMatchGroups.length}組)`}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* メインリスト領域 */}
      <div className="max-w-6xl w-full mx-auto p-3 md:p-6 flex-1 flex flex-col gap-4">
        {/* キャッシュ化状況サマリーパネル（スキャンを回さなくてもキャッシュ率とライブラリ別内訳を確認可能） */}
        {scopedCacheStats && activeModeCache && (() => {
          const total = scopedCacheStats.total_files || 0;
          const cached = scopedCacheStats.cached_count || 0;
          const uncached = scopedCacheStats.uncached_count || 0;
          const outdated = scopedCacheStats.outdated_count || 0;
          const pending = scopedCacheStats.pending_count || 0;
          const staleDb = scopedCacheStats.stale_db_count || 0;
          const coverage = scopedCacheStats.coverage_percent || 0;

          const cachedBarWidth = total > 0 ? Math.min(100, (cached / total) * 100) : 0;
          const outdatedBarWidth =
            total > 0 ? Math.min(100 - cachedBarWidth, (outdated / total) * 100) : 0;
          const lastUpdatedText = formatLastUpdated(activeModeCache.last_updated_at);
          const libraryBreakdown = activeModeCache.by_library || [];

          return (
            <div className="bg-zinc-900/80 border border-zinc-800 rounded-xl p-3 flex flex-col gap-2">
              {/* 1行目: スコープ・状態バッジ + キャッシュ率・内訳トグル・再集計ボタン */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <Database size={14} className="text-zinc-400 shrink-0" />
                  <span className="font-medium text-zinc-200">
                    {selectedLibrary
                      ? `「${selectedLibrary}」のキャッシュ状況`
                      : '全ライブラリのキャッシュ状況'}
                  </span>
                  {total === 0 ? (
                    <span className="px-2 py-0.5 text-[11px] rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700">
                      対象動画なし
                    </span>
                  ) : pending === 0 ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      <CheckCircle2 size={11} />
                      <span>すべてキャッシュ済</span>
                    </span>
                  ) : (
                    <span
                      className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30"
                      title={
                        outdated > 0
                          ? `未キャッシュ: ${uncached.toLocaleString()}本 / 更新要: ${outdated.toLocaleString()}本`
                          : `未キャッシュ: ${uncached.toLocaleString()}本`
                      }
                    >
                      未スキャン {pending.toLocaleString()}本
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-mono text-zinc-100 font-semibold">
                    {coverage.toFixed(1)}%
                    <span className="text-zinc-400 font-normal ml-1">
                      ({cached.toLocaleString()} / {total.toLocaleString()}本)
                    </span>
                  </span>

                  {libraryBreakdown.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setIsCacheBreakdownOpen((prev) => !prev)}
                      className="px-2 py-1 text-[11px] text-zinc-300 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-md transition-colors inline-flex items-center gap-1"
                    >
                      <span>ライブラリ別 ({libraryBreakdown.length})</span>
                      {isCacheBreakdownOpen ? (
                        <ChevronUp size={12} />
                      ) : (
                        <ChevronDown size={12} />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={fetchCacheStatus}
                    disabled={isCacheStatusLoading}
                    className="p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded-md transition-colors disabled:opacity-50"
                    title="キャッシュ状況を再集計"
                  >
                    <RefreshCw
                      size={13}
                      className={isCacheStatusLoading ? 'animate-spin' : ''}
                    />
                  </button>
                </div>
              </div>

              {/* 2行目: キャッシュ進捗バー */}
              <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden flex">
                {cachedBarWidth > 0 && (
                  <div
                    className="h-full bg-emerald-500/80 transition-all duration-300"
                    style={{ width: `${cachedBarWidth}%` }}
                    title={`キャッシュ済: ${cached.toLocaleString()}本`}
                  />
                )}
                {outdatedBarWidth > 0 && (
                  <div
                    className="h-full bg-amber-500/80 transition-all duration-300"
                    style={{ width: `${outdatedBarWidth}%` }}
                    title={`更新要: ${outdated.toLocaleString()}本`}
                  />
                )}
              </div>

              {/* 3行目: 内訳凡例 & 最終更新時刻 & 他モード状況 */}
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-emerald-500/80 inline-block" />
                    済 {cached.toLocaleString()}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-zinc-600 inline-block" />
                    未 {uncached.toLocaleString()}
                  </span>
                  {outdated > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-300/90">
                      <span className="w-2 h-2 rounded-full bg-amber-500/80 inline-block" />
                      更新要 {outdated.toLocaleString()}
                    </span>
                  )}
                  {!selectedLibrary && staleDb > 0 && (
                    <span
                      className="text-zinc-500"
                      title="削除・移動済みファイルの古いキャッシュレコード。次回全体スキャン時に自動で削除されます"
                    >
                      (古いレコード {staleDb.toLocaleString()}件)
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  {otherModeCache && (
                    <button
                      type="button"
                      onClick={() =>
                        setActiveTab(activeTab === 'containment' ? 'exact' : 'containment')
                      }
                      className="text-zinc-400 hover:text-zinc-200 transition-colors"
                      title="クリックしてタブを切り替え"
                    >
                      {activeTab === 'containment' ? '同一動画' : '切り抜き・内包'}:{' '}
                      <span className="font-mono text-zinc-300">
                        {otherModeCache.coverage_percent.toFixed(1)}%
                      </span>
                    </button>
                  )}
                  {lastUpdatedText && (
                    <span className="inline-flex items-center gap-1 text-zinc-500 font-mono">
                      <Clock size={11} />
                      <span>最終更新 {lastUpdatedText}</span>
                    </span>
                  )}
                </div>
              </div>

              {/* 展開時: ライブラリ別キャッシュ内訳 */}
              {isCacheBreakdownOpen && libraryBreakdown.length > 0 && (
                <div className="border-t border-zinc-800 pt-2.5 mt-0.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>ライブラリをクリックすると絞り込めます</span>
                    {selectedLibrary && (
                      <button
                        type="button"
                        onClick={() => handleSelectLibrary('')}
                        className="text-blue-400 hover:text-blue-300 transition-colors"
                      >
                        すべてのライブラリを表示
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {libraryBreakdown.map((lib) => {
                      const isSelected =
                        selectedLibrary &&
                        selectedLibrary.toLowerCase() === lib.library.toLowerCase();
                      const libCachedWidth =
                        lib.total_files > 0
                          ? Math.min(100, (lib.cached_count / lib.total_files) * 100)
                          : 0;
                      const libOutdatedWidth =
                        lib.total_files > 0
                          ? Math.min(
                              100 - libCachedWidth,
                              (lib.outdated_count / lib.total_files) * 100
                            )
                          : 0;

                      return (
                        <button
                          key={lib.library || '__root__'}
                          type="button"
                          onClick={() => {
                            if (lib.library) {
                              handleSelectLibrary(isSelected ? '' : lib.library);
                            }
                          }}
                          disabled={!lib.library}
                          className={`text-left p-2 rounded-lg border transition-colors flex flex-col gap-1.5 ${
                            isSelected
                              ? 'bg-blue-950/30 border-blue-500/60'
                              : 'bg-zinc-950/60 border-zinc-800 hover:border-zinc-700 hover:bg-zinc-800/40'
                          } ${!lib.library ? 'cursor-default opacity-80' : 'cursor-pointer'}`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-zinc-200 truncate flex items-center gap-1.5">
                              <Folder size={12} className="text-blue-400 shrink-0" />
                              <span className="truncate">
                                {lib.library || '(ルート直下)'}
                              </span>
                            </span>
                            <span
                              className={`font-mono text-[11px] font-semibold shrink-0 ${
                                lib.pending_count === 0 ? 'text-emerald-400' : 'text-amber-300'
                              }`}
                            >
                              {lib.coverage_percent.toFixed(1)}%
                            </span>
                          </div>
                          <div className="w-full h-1 bg-zinc-800 rounded-full overflow-hidden flex">
                            {libCachedWidth > 0 && (
                              <div
                                className="h-full bg-emerald-500/80"
                                style={{ width: `${libCachedWidth}%` }}
                              />
                            )}
                            {libOutdatedWidth > 0 && (
                              <div
                                className="h-full bg-amber-500/80"
                                style={{ width: `${libOutdatedWidth}%` }}
                              />
                            )}
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-zinc-400 font-mono">
                            <span>
                              {lib.cached_count.toLocaleString()} /{' '}
                              {lib.total_files.toLocaleString()}本
                            </span>
                            {lib.pending_count > 0 ? (
                              <span className="text-amber-300/90">
                                未 {lib.pending_count.toLocaleString()}本
                              </span>
                            ) : (
                              <span className="text-emerald-400/80">完了</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {ignoreNotice && (
          <div className="p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-xs md:text-sm text-zinc-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <EyeOff size={15} className="text-zinc-400 shrink-0" />
              <span className="truncate">{ignoreNotice.message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {ignoreNotice.recordIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleUndoIgnore}
                  disabled={unignoringId === 'undo'}
                  className="px-2.5 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-600 rounded-md transition-colors inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <RotateCcw size={12} />
                  <span>{unignoringId === 'undo' ? '復元中...' : '元に戻す'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setIgnoreNotice(null)}
                className="p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded transition-colors"
                title="閉じる"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        )}

        {activeIgnoredItems.length > 0 && (
          <div className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-zinc-300">
                <EyeOff size={14} className="text-zinc-400 shrink-0" />
                <span className="font-medium">
                  無視済みの{activeTab === 'containment' ? '内包ペア' : '同一動画ペア'}
                </span>
                <span className="px-1.5 py-0.5 text-[11px] font-mono rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">
                  {activeIgnoredItems.length}件
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsIgnoredPanelOpen((prev) => !prev)}
                className="px-2 py-1 text-[11px] text-zinc-300 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-md transition-colors inline-flex items-center gap-1"
              >
                <span>{isIgnoredPanelOpen ? '閉じる' : '一覧を表示'}</span>
                {isIgnoredPanelOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>
            </div>

            {isIgnoredPanelOpen && (
              <div className="border-t border-zinc-800 pt-2 flex flex-col gap-1.5 max-h-64 overflow-y-auto">
                {activeIgnoredItems.map((item) => (
                  <div
                    key={item.id}
                    className="px-2.5 py-2 rounded-lg bg-zinc-950/70 border border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="truncate text-zinc-200 font-mono text-[11px]" title={item.path_a}>
                        {item.mode === 'containment' && (
                          <span className="mr-1 px-1 py-0.5 text-[10px] font-sans rounded bg-blue-600/30 text-blue-200">
                            フル
                          </span>
                        )}
                        {item.library_a && (
                          <span className="text-zinc-500 font-sans mr-1">[{item.library_a}]</span>
                        )}
                        {item.filename_a}
                      </span>
                      <span className="text-zinc-600 hidden sm:inline shrink-0">↔</span>
                      <span className="truncate text-zinc-300 font-mono text-[11px]" title={item.path_b}>
                        {item.mode === 'containment' && (
                          <span className="mr-1 px-1 py-0.5 text-[10px] font-sans rounded bg-amber-600/30 text-amber-200">
                            切抜
                          </span>
                        )}
                        {item.library_b && (
                          <span className="text-zinc-500 font-sans mr-1">[{item.library_b}]</span>
                        )}
                        {item.filename_b}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleUnignoreItem(item)}
                      disabled={unignoringId === item.id}
                      className="px-2 py-1 text-[11px] font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-md transition-colors inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                      title="無視を解除して再び重複候補へ戻します"
                    >
                      <RotateCcw size={11} />
                      <span>{unignoringId === item.id ? '解除中...' : '無視を解除'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {stopNotice && (
          <div className="p-3 bg-red-950/40 border border-red-800/60 rounded-lg text-xs md:text-sm text-red-200 flex items-center justify-between gap-3">
            <span>{stopNotice}</span>
            <button
              type="button"
              onClick={() => setStopNotice(null)}
              className="p-1 text-red-300/80 hover:text-red-100 hover:bg-red-900/40 rounded transition-colors shrink-0"
              title="閉じる"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {error && (
          <div className="p-4 bg-red-950/50 border border-red-800/80 rounded-lg text-sm text-red-200">
            {error}
          </div>
        )}

        {(activeTab === 'containment' ? containmentLoading : exactLoading) ? (
          <div className="py-16 text-center text-zinc-500 text-sm">
            重複動画データを読み込み中...
          </div>
        ) : activeTab === 'containment' ? (
          containmentPairs.length === 0 ? (
            <div className="py-16 px-4 text-center bg-zinc-900/50 border border-zinc-800/80 rounded-xl flex flex-col items-center gap-3">
              <Sparkles size={32} className="text-zinc-500" />
              <div className="text-sm md:text-base font-medium text-zinc-300">
                切り抜き・内包の重複ペアは見つかりませんでした
              </div>
              <p className="text-xs text-zinc-500 max-w-md">
                {scopedCacheStats && scopedCacheStats.pending_count > 0
                  ? `未スキャンの動画が ${scopedCacheStats.pending_count.toLocaleString()} 本あります。右上の「スキャン」ボタンを押すと0.5秒間隔のハッシュ抽出と内包検出が行われます。`
                  : scopedCacheStats && scopedCacheStats.total_files > 0
                    ? `対象動画（${scopedCacheStats.total_files.toLocaleString()} 本）はすべてタイムラインキャッシュ済みです。`
                    : 'まだタイムラインスキャンしていないライブラリがある場合は、右上の「スキャン」ボタンを押すと0.5秒間隔のハッシュ抽出と内包検出が行われます。'}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {containmentPairs.map((pair, index) => (
                <ContainmentPairCard
                  key={pair.pair_id}
                  pair={pair}
                  pairIndex={index}
                  jellyfinMap={jellyfinMap}
                  resolvingRelPath={resolvingRelPath}
                  savedVolume={savedVolume}
                  savedIsMuted={savedIsMuted}
                  onOpenTags={(filename, tags) =>
                    setTagModalInfo({
                      isOpen: true,
                      filename,
                      tags: (tags || []).map((t) => t.replace(/ /g, '_')),
                    })
                  }
                  onOpenFullPlayer={(itemId) => navigate(`/player/${itemId}`)}
                  onResolvePairVideo={handleResolveContainmentVideo}
                  togglingFavoriteFilename={togglingFavoriteFilename}
                  onToggleFavorite={handleToggleFavorite}
                  isIgnoring={ignoringId === pair.pair_id}
                  onIgnorePair={handleIgnoreContainmentPair}
                  onClaimPlayback={claimCardPlayback}
                  onReleasePlayback={releaseCardPlayback}
                />
              ))}
            </div>
          )
        ) : groups.length === 0 ? (
          <div className="py-16 px-4 text-center bg-zinc-900/50 border border-zinc-800/80 rounded-xl flex flex-col items-center gap-3">
            <Sparkles size={32} className="text-zinc-500" />
            <div className="text-sm md:text-base font-medium text-zinc-300">
              重複している動画は見つかりませんでした
            </div>
            <p className="text-xs text-zinc-500 max-w-md">
              {scopedCacheStats && scopedCacheStats.pending_count > 0
                ? `未スキャンの動画が ${scopedCacheStats.pending_count.toLocaleString()} 本あります。右上の「スキャン」ボタンを押すとハッシュ計算と重複検出が行われます。`
                : scopedCacheStats && scopedCacheStats.total_files > 0
                  ? `対象動画（${scopedCacheStats.total_files.toLocaleString()} 本）はすべてキャッシュ済みです。`
                  : 'まだスキャンしていないライブラリがある場合は、右上の「スキャン」ボタンを押すとハッシュ計算と重複検出が行われます。'}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {groups.map((group, index) => (
              <DuplicateGroupCard
                key={group.group_id}
                group={group}
                groupIndex={index}
                jellyfinMap={jellyfinMap}
                resolvingRelPath={resolvingRelPath}
                savedVolume={savedVolume}
                savedIsMuted={savedIsMuted}
                onOpenTags={(filename, tags) =>
                  setTagModalInfo({
                    isOpen: true,
                    filename,
                    tags: (tags || []).map((t) => t.replace(/ /g, '_')),
                  })
                }
                onOpenFullPlayer={(itemId) => navigate(`/player/${itemId}`)}
                onResolveVideo={handleResolveVideo}
                togglingFavoriteFilename={togglingFavoriteFilename}
                onToggleFavorite={handleToggleFavorite}
                isIgnoring={ignoringId === group.group_id}
                onIgnoreGroup={handleIgnoreExactGroup}
                onClaimPlayback={claimCardPlayback}
                onReleasePlayback={releaseCardPlayback}
              />
            ))}
          </div>
        )}
      </div>

      {/* 一番上に戻るボタン */}
      <button
        ref={scrollToTopBtnRef}
        type="button"
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        className="fixed bottom-6 right-6 p-3 bg-zinc-800/50 text-white rounded-full shadow-lg backdrop-blur-md transition-all duration-300 hover:bg-zinc-700/80 z-40 opacity-0 pointer-events-none translate-y-2 border border-zinc-700/50"
        title="一番上に戻る"
      >
        <ArrowUp size={24} />
      </button>

      {/* タグ一覧確認モーダル（プレイヤー画面と共通のInfoModalを再利用） */}
      <InfoModal
        isOpen={tagModalInfo.isOpen}
        onClose={() => setTagModalInfo((prev) => ({ ...prev, isOpen: false }))}
        videoFileName={tagModalInfo.filename}
        tags={tagModalInfo.tags}
      />
    </div>
  );
}

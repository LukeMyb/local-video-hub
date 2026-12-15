import { useRef, useEffect } from 'react';
import { 
  Play, Pause, SkipBack, SkipForward, Rewind, FastForward,
  Maximize, Minimize, Repeat, Heart, Volume2, Volume1, VolumeX
} from 'lucide-react';
import { formatTime } from '../../utils/formatters';
import { getLevelBounds } from '../../hooks/useFineSeek';

// iOS Safari での長押し介入・互換マウスイベント合成を防ぐため、
// non-passive の touchstart / touchmove でデフォルト動作を抑止し Pointer Events に統一する
function SeekBarTrack({ levelIndex, onBarStart, children }) {
  const trackRef = useRef(null);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;

    const preventNativeTouch = (e) => {
      if (e.touches.length === 1 && e.cancelable) {
        e.preventDefault();
      }
    };

    el.addEventListener('touchstart', preventNativeTouch, { passive: false });
    el.addEventListener('touchmove', preventNativeTouch, { passive: false });

    return () => {
      el.removeEventListener('touchstart', preventNativeTouch);
      el.removeEventListener('touchmove', preventNativeTouch);
    };
  }, []);

  return (
    <div
      ref={trackRef}
      className="relative flex-1 flex items-center py-2.5 cursor-pointer touch-none select-none"
      style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
      onPointerDown={(e) => onBarStart && onBarStart(levelIndex, e)}
    >
      {children}
    </div>
  );
}

export function Controls({
  showControls,
  isPlaying,
  currentTime,
  duration,
  isFavorite,
  volume = 100,
  isMuted = false,
  isLoop,
  isMobile,
  isFullscreen,
  prevVideo,
  nextVideo,
  onPlayPause,
  onSeek,
  onSkipBackward,
  onSkipForward,
  skipSeconds = 10,
  onPrev,
  onNext,
  onToggleFavorite,
  onVolumeChange,
  onToggleMute,
  onToggleLoop,
  onToggleFullscreen,
  onMouseEnter,
  onMouseLeave,
  fineSeek,
}) {
  const {
    fineLevels = [],
    originTime = null,
    handleBarStart,
    handleBarChange,
  } = fineSeek || {};

  const isDraggingVolumeRef = useRef(false);
  const volumeBarRef = useRef(null);
  const onVolumeChangeRef = useRef(onVolumeChange);

  useEffect(() => {
    onVolumeChangeRef.current = onVolumeChange;
  }, [onVolumeChange]);

  const updateVolumeFromClientX = (clientX) => {
    const barEl = volumeBarRef.current;
    if (!barEl || !onVolumeChangeRef.current) return;
    const rect = barEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    onVolumeChangeRef.current(Math.round(ratio * 100));
  };

  useEffect(() => {
    const handleMouseMove = (e) => {
      if (!isDraggingVolumeRef.current) return;
      updateVolumeFromClientX(e.clientX);
    };
    const handleMouseUp = () => {
      isDraggingVolumeRef.current = false;
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const displayVolume = isMuted ? 0 : volume;
  const VolumeIcon =
    displayVolume === 0 ? VolumeX : displayVolume <= 50 ? Volume1 : Volume2;

  const safeDuration = duration || 100;
  const originMainPercent =
    originTime !== null && duration > 0
      ? Math.min(Math.max((originTime / safeDuration) * 100, 0), 100)
      : 0;

  // 新しく開いた（より細かい）詳細シークバーほど上に表示されるよう逆順で描画
  const levelsTopToBottom = fineLevels
    .map((level, index) => ({ ...level, index }))
    .reverse();

  return (
    <div 
      data-controls
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`absolute bottom-0 left-0 right-0 bg-linear-to-t from-black/80 to-transparent px-8 portrait:px-4 py-6 transition-opacity duration-300 z-10 ${
        showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      {/* 長押し時に再帰的にスタック表示される詳細シークバー群 */}
      {levelsTopToBottom.map(({ halfWindow, centerTime, index }) => {
        const { min, max, range } = getLevelBounds(centerTime, halfWindow, safeDuration);
        const originInFineRange =
          originTime !== null && originTime >= min && originTime <= max;
        const originFinePercent = originInFineRange
          ? Math.min(Math.max(((originTime - min) / range) * 100, 0), 100)
          : 0;

        return (
          <div
            key={index}
            className="mb-2.5 px-3 py-2 rounded-xl bg-zinc-900/95 border border-zinc-700/80 shadow-lg backdrop-blur-sm select-none flex items-center gap-3"
            onContextMenu={(e) => e.preventDefault()}
          >
            <span className="text-zinc-400 text-xs font-mono w-11 text-right shrink-0">
              {formatTime(min)}
            </span>

            <SeekBarTrack levelIndex={index} onBarStart={handleBarStart}>
              <input
                type="range"
                min={min}
                max={max}
                step={0.1}
                value={Math.min(Math.max(currentTime, min), max)}
                onChange={handleBarChange}
                className="w-full h-2 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-400 pointer-events-none"
              />

              {/* 詳細バー上の元の位置マーカー */}
              {originInFineRange && (
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 pointer-events-none z-10 flex flex-col items-center"
                  style={{ left: `${originFinePercent}%` }}
                >
                  <div className="w-0 h-0 border-l-4 border-r-4 border-t-4 border-l-transparent border-r-transparent border-t-amber-400 mb-0.5" />
                  <div className="w-0.5 h-4 bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
                </div>
              )}
            </SeekBarTrack>

            <span className="text-zinc-400 text-xs font-mono w-11 shrink-0">
              {formatTime(max)}
            </span>
          </div>
        );
      })}

      {/* シークバーエリア */}
      <div
        className="flex items-center gap-4 mb-4 select-none"
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="text-white text-sm font-mono">{formatTime(currentTime)}</span>
        <SeekBarTrack levelIndex={-1} onBarStart={handleBarStart}>
          <input
            type="range"
            min={0}
            max={safeDuration}
            step="any"
            value={currentTime}
            onChange={handleBarChange || onSeek}
            className="w-full h-1.5 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-500 hover:h-2 transition-all pointer-events-none"
          />

          {/* メインバー上の元の位置マーカー */}
          {originTime !== null && duration > 0 && (
            <div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 pointer-events-none z-10 flex flex-col items-center"
              style={{ left: `${originMainPercent}%` }}
            >
              <div className="w-0 h-0 border-l-4 border-r-4 border-t-4 border-l-transparent border-r-transparent border-t-amber-400 mb-0.5" />
              <div className="w-0.5 h-3.5 bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
            </div>
          )}
        </SeekBarTrack>
        <span className="text-white text-sm font-mono">{formatTime(duration)}</span>
      </div>

      {/* ボタンエリア */}
      <div className="flex items-center justify-between mt-2">
        {/* 左側の再生コントロール群 */}
        <div className="flex items-center gap-6 sm:gap-8">
          {/* 指定秒数戻る */}
          <button
            onClick={onSkipBackward}
            className="text-zinc-300 hover:text-white flex items-center justify-center transition-colors"
            title={`${skipSeconds}秒戻る`}
          >
            <Rewind size={28} className="fill-current" strokeWidth={0} />
          </button>

          {/* 再生/一時停止 */}
          <button
            onClick={onPlayPause}
            className="text-white hover:text-blue-400 flex items-center justify-center transition-colors"
            title={isPlaying ? "一時停止" : "再生"}
          >
            {isPlaying ? (
              <Pause size={28} className="fill-current" strokeWidth={0} />
            ) : (
              <Play size={28} className="fill-current ml-1" strokeWidth={0} />
            )}
          </button>

          {/* 指定秒数進む */}
          <button
            onClick={onSkipForward}
            className="text-zinc-300 hover:text-white flex items-center justify-center transition-colors"
            title={`${skipSeconds}秒進む`}
          >
            <FastForward size={28} className="fill-current" strokeWidth={0} />
          </button>

          {/* 前の動画 */}
          <button
            onClick={onPrev}
            disabled={!prevVideo}
            className={`${prevVideo ? 'text-zinc-300 hover:text-white' : 'text-zinc-600 cursor-not-allowed'} flex items-center justify-center transition-colors`}
            title="前の動画"
          >
            <SkipBack size={24} className="fill-current" />
          </button>

          {/* 次の動画 */}
          <button
            onClick={onNext}
            disabled={!nextVideo}
            className={`${nextVideo ? 'text-zinc-300 hover:text-white' : 'text-zinc-600 cursor-not-allowed'} flex items-center justify-center transition-colors`}
            title="次の動画"
          >
            <SkipForward size={24} className="fill-current" />
          </button>
        </div>

        {/* 右側のコントロール群 */}
        <div className="flex items-center gap-4 justify-end">
          {/* PC専用: 音量ミキサー（お気に入りボタンのすぐ左） */}
          {!isMobile && (
            <div
              className="flex items-center gap-2 mr-1 select-none"
              onWheel={(e) => {
                e.stopPropagation();
                if (onVolumeChange) {
                  const delta = e.deltaY < 0 ? 5 : -5;
                  onVolumeChange(displayVolume + delta);
                }
              }}
            >
              <button
                type="button"
                onClick={onToggleMute}
                className="text-zinc-300 hover:text-white flex items-center justify-center transition-colors"
                title={displayVolume === 0 ? "ミュート解除" : "ミュート"}
              >
                <VolumeIcon size={24} />
              </button>
              <div
                ref={volumeBarRef}
                className="relative w-24 flex items-center py-2 cursor-pointer"
                onMouseDown={(e) => {
                  isDraggingVolumeRef.current = true;
                  updateVolumeFromClientX(e.clientX);
                }}
              >
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={displayVolume}
                  onChange={(e) => onVolumeChange && onVolumeChange(e.target.value)}
                  className="w-full h-1.5 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-500 pointer-events-none"
                />
              </div>
              <span className="text-zinc-300 text-xs font-mono w-7 text-right">
                {displayVolume}
              </span>
            </div>
          )}

          {/* お気に入りボタン */}
          <button
            onClick={onToggleFavorite}
            className={`transition-colors flex items-center justify-center mr-2 sm:mr-4 ${isFavorite ? 'text-rose-500' : 'text-zinc-300 hover:text-white'}`}
            title={isFavorite ? "お気に入り解除" : "お気に入り登録"}
          >
            <Heart size={28} className={isFavorite ? 'fill-current' : ''} />
          </button>

          <button
            onClick={onToggleLoop}
            className={`transition-colors ${isLoop ? 'text-blue-400' : 'text-zinc-300 hover:text-white'}`}
            title={isLoop ? "リピート中" : "自動再生 (次の動画へ)"}
          >
            <Repeat size={28} />
          </button>
          
          {!isMobile && (
            <button
              onClick={onToggleFullscreen}
              className="text-zinc-300 hover:text-white transition-colors"
              title={isFullscreen ? "フルスクリーン解除" : "フルスクリーン"}
            >
              {isFullscreen ? <Minimize size={28} /> : <Maximize size={28} />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import { useState, useRef, useEffect, useCallback } from 'react';
import { Play, Maximize2 } from 'lucide-react';
import { AudioWaveformBar } from './AudioWaveformBar';

function ActiveVideoElement({
  relPath,
  primaryStreamUrl,
  fallbackStreamUrl,
  poster,
  savedVolume,
  savedIsMuted,
  initialSeekSec = 0,
  autoPlay = true,
  onRegisterVideo,
  onMediaStateChange,
  onVideoLoadedMetadata,
  onVideoSeeking,
  onVideoSeeked,
  onVideoTimeUpdate,
  onVideoPlay,
  onVideoEnded,
}) {
  const [streamMode, setStreamMode] = useState(() =>
    primaryStreamUrl ? 'primary-cors' : 'backend-cors'
  );
  const savedAudioRef = useRef({ savedVolume, savedIsMuted });
  const metadataSeekedRef = useRef(new WeakSet());
  const metadataVolumeAppliedRef = useRef(new WeakSet());

  useEffect(() => {
    savedAudioRef.current = { savedVolume, savedIsMuted };
  }, [savedVolume, savedIsMuted]);

  const applyInitialVolume = useCallback((el) => {
    if (!el) return;
    const { savedVolume: vol, savedIsMuted: muted } = savedAudioRef.current;
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const effectiveVol = isMobile
      ? 1
      : muted
        ? 0
        : Math.min(Math.max(Number(vol) || 0, 0), 100) / 100;
    el.volume = effectiveVol;
    el.muted = isMobile ? false : !!muted;
  }, []);

  const isNoCors = streamMode === 'no-cors';

  const handleVideoRef = useCallback(
    (el) => {
      if (el) {
        applyInitialVolume(el);
      }
      onRegisterVideo(relPath, el);
      onMediaStateChange(el ? { el, corsAllowed: !isNoCors } : { el: null, corsAllowed: true });
    },
    [relPath, isNoCors, applyInitialVolume, onRegisterVideo, onMediaStateChange]
  );

  const src =
    streamMode === 'primary-cors'
      ? primaryStreamUrl
      : streamMode === 'backend-cors'
        ? fallbackStreamUrl
        : primaryStreamUrl || fallbackStreamUrl;

  const crossOrigin = streamMode === 'no-cors' ? undefined : 'anonymous';

  const handleError = () => {
    setStreamMode((prev) => {
      if (prev === 'primary-cors') return 'backend-cors';
      if (prev === 'backend-cors') return 'no-cors';
      return prev;
    });
  };

  return (
    <video
      key={streamMode}
      ref={handleVideoRef}
      onLoadedMetadata={(e) => {
        const el = e.currentTarget;
        if (!metadataVolumeAppliedRef.current.has(el)) {
          metadataVolumeAppliedRef.current.add(el);
          applyInitialVolume(el);
        }
        if (!metadataSeekedRef.current.has(el)) {
          metadataSeekedRef.current.add(el);
          const handled = onVideoLoadedMetadata?.(relPath, el, initialSeekSec);
          if (!handled && initialSeekSec > 0) {
            el.currentTime = initialSeekSec;
          }
        }
      }}
      onSeeking={(e) => onVideoSeeking?.(relPath, e.currentTarget)}
      onSeeked={(e) => onVideoSeeked?.(relPath, e.currentTarget)}
      onTimeUpdate={(e) => onVideoTimeUpdate?.(relPath, e.currentTarget)}
      onPlay={(e) => onVideoPlay?.(relPath, e.currentTarget)}
      onEnded={(e) => onVideoEnded?.(relPath, e.currentTarget)}
      onError={handleError}
      crossOrigin={crossOrigin}
      src={src}
      poster={poster || undefined}
      controls
      playsInline
      autoPlay={autoPlay}
      className="w-full h-full object-contain bg-black"
    />
  );
}

export function DuplicateVideoMedia({
  relPath,
  filename,
  thumbUrl,
  primaryStreamUrl,
  fallbackStreamUrl,
  isPlayerActive,
  anyPlayerActive,
  savedVolume,
  savedIsMuted,
  initialSeekSec = 0,
  autoPlay = true,
  playButtonTitle = 'タップしてこの場で再生',
  topLeftBadge = null,
  onEnableSinglePlayer,
  onOpenFullPlayer,
  onRegisterVideo,
  onSoundActiveChange,
  onVideoLoadedMetadata,
  onVideoSeeking,
  onVideoSeeked,
  onVideoTimeUpdate,
  onVideoPlay,
  onVideoEnded,
}) {
  const [mediaState, setMediaState] = useState({ el: null, corsAllowed: true });

  const fallbackVolume = Math.min(Math.max(Number(savedVolume) || 100, 0), 100) / 100;

  return (
    <>
      <div className="relative w-full aspect-2/3 max-h-64 md:max-h-80 bg-black flex items-center justify-center overflow-hidden">
        {topLeftBadge}

        {isPlayerActive ? (
          <ActiveVideoElement
            relPath={relPath}
            primaryStreamUrl={primaryStreamUrl}
            fallbackStreamUrl={fallbackStreamUrl}
            poster={thumbUrl}
            savedVolume={savedVolume}
            savedIsMuted={savedIsMuted}
            initialSeekSec={initialSeekSec}
            autoPlay={autoPlay}
            onRegisterVideo={onRegisterVideo}
            onMediaStateChange={setMediaState}
            onVideoLoadedMetadata={onVideoLoadedMetadata}
            onVideoSeeking={onVideoSeeking}
            onVideoSeeked={onVideoSeeked}
            onVideoTimeUpdate={onVideoTimeUpdate}
            onVideoPlay={onVideoPlay}
            onVideoEnded={onVideoEnded}
          />
        ) : (
          <button
            type="button"
            onClick={onEnableSinglePlayer}
            className="relative w-full h-full group cursor-pointer flex items-center justify-center"
            title={playButtonTitle}
          >
            {thumbUrl ? (
              <img
                src={thumbUrl}
                alt={filename}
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

        {onOpenFullPlayer && (
          <button
            type="button"
            onClick={onOpenFullPlayer}
            className="absolute top-1.5 right-1.5 p-1.5 rounded-md bg-black/70 hover:bg-black text-zinc-200 hover:text-white border border-white/10 transition-colors z-10"
            title="フル画面プレイヤーで開く"
          >
            <Maximize2 size={14} />
          </button>
        )}
      </div>

      <AudioWaveformBar
        videoEl={isPlayerActive ? mediaState.el : null}
        isActive={isPlayerActive}
        showIdlePlaceholder={anyPlayerActive}
        disableAnalysis={isPlayerActive && !mediaState.corsAllowed}
        fallbackVolume={fallbackVolume}
        onSoundActiveChange={onSoundActiveChange}
      />
    </>
  );
}

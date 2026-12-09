import { useEffect, useRef, useState, useCallback } from 'react';
import { Volume2, Volume1, VolumeX } from 'lucide-react';
import { getOrCreateAnalyser, resumeAudioContext } from '../../utils/audioAnalyser';

const SAMPLE_INTERVAL_MS = 38;
const SILENCE_HOLD_MS = 350;
const SOUND_DETECT_THRESHOLD = 0.003;
const NOISE_FLOOR = 0.0015;
const MAX_HISTORY_SAMPLES = 160;

function drawRoundedBar(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();
}

export function AudioWaveformBar({
  videoEl,
  isActive,
  showIdlePlaceholder = false,
  disableAnalysis = false,
  fallbackVolume = 1,
  onSoundActiveChange,
}) {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const videoElRef = useRef(null);
  const onSoundActiveChangeRef = useRef(onSoundActiveChange);
  const [status, setStatus] = useState('paused'); // 'paused' | 'muted' | 'silent' | 'active'

  useEffect(() => {
    videoElRef.current = videoEl;
  }, [videoEl]);

  useEffect(() => {
    onSoundActiveChangeRef.current = onSoundActiveChange;
  }, [onSoundActiveChange]);

  useEffect(() => {
    if (!isActive || !videoEl || disableAnalysis) {
      onSoundActiveChangeRef.current?.(false);
      return undefined;
    }

    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return undefined;

    const analyser = getOrCreateAnalyser(videoEl);
    const useFloatData = Boolean(analyser && typeof analyser.getFloatTimeDomainData === 'function');
    const floatArray = useFloatData ? new Float32Array(analyser.fftSize) : null;
    const byteArray = analyser && !useFloatData ? new Uint8Array(analyser.fftSize) : null;

    const history = new Array(MAX_HISTORY_SAMPLES).fill(0);
    let pendingPeak = 0;
    let lastPushAt = 0;
    let lastSoundAt = 0;
    let currentStatus = null;
    let lastReportedActive = false;
    let rafId = null;
    let isDisposed = false;
    let canvasCssWidth = container.clientWidth || 120;
    let canvasCssHeight = container.clientHeight || 40;

    const reportStatus = (nextStatus) => {
      if (nextStatus !== currentStatus) {
        currentStatus = nextStatus;
        setStatus(nextStatus);
      }
      const nextActive = nextStatus === 'active';
      if (nextActive !== lastReportedActive) {
        lastReportedActive = nextActive;
        onSoundActiveChangeRef.current?.(nextActive);
      }
    };

    const syncCanvasSize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(40, Math.floor(rect.width));
      const height = Math.max(20, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvasCssWidth = width;
      canvasCssHeight = height;

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }
    };

    const drawWaveform = (liveLevel, mode) => {
      const ctx2d = canvas.getContext('2d');
      if (!ctx2d) return;

      const dpr = canvas.width / Math.max(1, canvasCssWidth);
      ctx2d.save();
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, canvasCssWidth, canvasCssHeight);

      const midY = canvasCssHeight / 2;

      // 中央ベースライン（無音・ミュート時にフラットな線として視認できるように）
      ctx2d.beginPath();
      ctx2d.moveTo(0, midY);
      ctx2d.lineTo(canvasCssWidth, midY);
      ctx2d.lineWidth = 1;
      if (mode === 'active') {
        ctx2d.strokeStyle = 'rgba(16, 185, 129, 0.30)';
      } else if (mode === 'muted') {
        ctx2d.strokeStyle = 'rgba(245, 158, 11, 0.24)';
      } else {
        ctx2d.strokeStyle = 'rgba(161, 161, 170, 0.22)';
      }
      ctx2d.stroke();

      const barWidth = 3;
      const barGap = 1.5;
      const step = barWidth + barGap;
      const barCount = Math.max(10, Math.min(MAX_HISTORY_SAMPLES, Math.floor((canvasCssWidth + barGap) / step)));
      const totalDrawWidth = barCount * step - barGap;
      const startX = Math.max(0, canvasCssWidth - totalDrawWidth);
      const maxHalfH = Math.max(2, midY - 1);

      const offset = history.length - barCount;
      for (let i = 0; i < barCount; i++) {
        const isNewest = i === barCount - 1;
        const val = isNewest ? Math.max(history[offset + i], liveLevel) : history[offset + i];
        if (val <= 0.005) continue;

        const halfH = Math.max(2, val * maxHalfH);
        const alpha = 0.4 + 0.6 * (i / Math.max(1, barCount - 1));

        if (val > 0.9) {
          ctx2d.fillStyle = `rgba(251, 113, 133, ${alpha.toFixed(3)})`;
        } else if (val > 0.72) {
          ctx2d.fillStyle = `rgba(251, 191, 36, ${alpha.toFixed(3)})`;
        } else {
          ctx2d.fillStyle = `rgba(52, 211, 153, ${alpha.toFixed(3)})`;
        }

        const x = startX + i * step;
        drawRoundedBar(ctx2d, x, midY - halfH, barWidth, halfH * 2, 1.5);
      }

      ctx2d.restore();
    };

    const readAudioLevel = () => {
      if (!analyser) return { raw: 0, visual: 0 };

      let sumSq = 0;
      let peak = 0;
      let sampleCount;

      if (floatArray) {
        analyser.getFloatTimeDomainData(floatArray);
        sampleCount = floatArray.length;
        for (let i = 0; i < sampleCount; i++) {
          const v = floatArray[i];
          const abs = Math.abs(v);
          sumSq += v * v;
          if (abs > peak) peak = abs;
        }
      } else if (byteArray) {
        analyser.getByteTimeDomainData(byteArray);
        sampleCount = byteArray.length;
        for (let i = 0; i < sampleCount; i++) {
          const v = (byteArray[i] - 128) / 128;
          const abs = Math.abs(v);
          sumSq += v * v;
          if (abs > peak) peak = abs;
        }
      } else {
        return { raw: 0, visual: 0 };
      }

      const rms = Math.sqrt(sumSq / sampleCount);
      const raw = rms * 0.55 + peak * 0.45;

      // プレイヤー音量を下げて再生している場合でも波形が大きく視認できるよう補正
      const volComp = Math.pow(Math.max(videoEl.volume || 0, 0.05), 0.85);
      const compensated = raw / volComp;

      if (compensated < NOISE_FLOOR) {
        return { raw: 0, visual: 0 };
      }

      const visual = Math.min(1, Math.pow(compensated * 4.5, 0.55));
      return { raw: compensated, visual };
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now) => {
      if (isDisposed) return;

      const isPaused = videoEl.paused || videoEl.ended;
      const isMuted = videoEl.muted || videoEl.volume === 0;

      if (isPaused) {
        let hasResidual = false;
        for (let i = 0; i < history.length; i++) {
          if (history[i] > 0.01) {
            history[i] *= 0.82;
            hasResidual = true;
          } else {
            history[i] = 0;
          }
        }
        pendingPeak = 0;
        const pausedMode = isMuted ? 'muted' : 'paused';
        reportStatus(pausedMode);
        drawWaveform(0, pausedMode);

        if (hasResidual) {
          rafId = requestAnimationFrame(tick);
        } else {
          rafId = null;
        }
        return;
      }

      let liveVisual = 0;
      let nextMode;

      if (isMuted) {
        pendingPeak = 0;
        nextMode = 'muted';
      } else {
        const { raw, visual } = readAudioLevel();
        liveVisual = visual;
        if (visual > pendingPeak) {
          pendingPeak = visual;
        }
        if (raw >= SOUND_DETECT_THRESHOLD) {
          lastSoundAt = now;
        }
        nextMode = lastSoundAt > 0 && now - lastSoundAt <= SILENCE_HOLD_MS ? 'active' : 'silent';
      }

      if (lastPushAt === 0) {
        lastPushAt = now;
      } else if (now - lastPushAt >= SAMPLE_INTERVAL_MS) {
        const steps = Math.min(4, Math.floor((now - lastPushAt) / SAMPLE_INTERVAL_MS));
        for (let s = 0; s < steps; s++) {
          history.shift();
          history.push(s === 0 ? pendingPeak : 0);
        }
        pendingPeak = 0;
        lastPushAt = now;
      }

      reportStatus(nextMode);
      drawWaveform(liveVisual, nextMode);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (isDisposed) return;
      if (rafId === null) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const handlePlay = () => {
      resumeAudioContext();
      lastPushAt = 0;
      startLoop();
    };

    const handlePauseOrEnd = () => {
      startLoop();
    };

    const handleVolumeChange = () => {
      if (!videoEl.muted && videoEl.volume > 0 && !videoEl.paused) {
        resumeAudioContext();
      }
      startLoop();
    };

    syncCanvasSize();
    const resizeObserver = new ResizeObserver(() => {
      syncCanvasSize();
      drawWaveform(0, currentStatus);
    });
    resizeObserver.observe(container);

    videoEl.addEventListener('play', handlePlay);
    videoEl.addEventListener('playing', handlePlay);
    videoEl.addEventListener('pause', handlePauseOrEnd);
    videoEl.addEventListener('ended', handlePauseOrEnd);
    videoEl.addEventListener('volumechange', handleVolumeChange);
    videoEl.addEventListener('loadeddata', handleVolumeChange);

    // 初期描画＆再生中ならそのまま計測開始
    startLoop();

    return () => {
      isDisposed = true;
      stopLoop();
      resizeObserver.disconnect();
      videoEl.removeEventListener('play', handlePlay);
      videoEl.removeEventListener('playing', handlePlay);
      videoEl.removeEventListener('pause', handlePauseOrEnd);
      videoEl.removeEventListener('ended', handlePauseOrEnd);
      videoEl.removeEventListener('volumechange', handleVolumeChange);
      videoEl.removeEventListener('loadeddata', handleVolumeChange);
      if (lastReportedActive) {
        lastReportedActive = false;
        onSoundActiveChangeRef.current?.(false);
      }
    };
  }, [isActive, videoEl, disableAnalysis]);

  const handleToggleMute = useCallback(() => {
    const el = videoElRef.current;
    if (!el) return;
    resumeAudioContext();
    if (el.muted || el.volume === 0) {
      el.muted = false;
      if (el.volume === 0) {
        el.volume = fallbackVolume > 0 ? Math.min(1, fallbackVolume) : 1;
      }
    } else {
      el.muted = true;
    }
  }, [fallbackVolume]);

  if (!isActive && !showIdlePlaceholder) {
    return null;
  }

  const displayStatus =
    !isActive || !videoEl ? 'idle' : disableAnalysis ? 'unavailable' : status;
  const isSoundActive = displayStatus === 'active';
  const isMuted = displayStatus === 'muted';

  const statusMeta = {
    active: {
      label: '出力中',
      containerClass: 'bg-emerald-950/35 border-emerald-500/40',
      iconClass: 'text-emerald-400 hover:text-emerald-300',
      badgeClass: 'text-emerald-300',
    },
    muted: {
      label: 'ミュート',
      containerClass: 'bg-zinc-950/90 border-zinc-800',
      iconClass: 'text-amber-400 hover:text-amber-300',
      badgeClass: 'text-amber-400/90',
    },
    silent: {
      label: '無音',
      containerClass: 'bg-zinc-950/90 border-zinc-800',
      iconClass: 'text-zinc-500 hover:text-zinc-300',
      badgeClass: 'text-zinc-500',
    },
    paused: {
      label: '停止中',
      containerClass: 'bg-zinc-950/90 border-zinc-800',
      iconClass: 'text-zinc-500 hover:text-zinc-300',
      badgeClass: 'text-zinc-500',
    },
    unavailable: {
      label: '波形不可',
      containerClass: 'bg-zinc-950/80 border-zinc-800',
      iconClass: 'text-zinc-500 hover:text-zinc-300',
      badgeClass: 'text-zinc-500',
    },
    idle: {
      label: '待機中',
      containerClass: 'bg-zinc-950/70 border-zinc-800/80',
      iconClass: 'text-zinc-600',
      badgeClass: 'text-zinc-600',
    },
  }[displayStatus];

  return (
    <div
      className={`h-12 px-2 border-y flex items-center gap-1.5 transition-colors duration-200 ${statusMeta.containerClass}`}
    >
      {isActive && videoEl ? (
        <button
          type="button"
          onClick={handleToggleMute}
          className={`p-1 rounded hover:bg-zinc-800/80 transition-colors shrink-0 ${statusMeta.iconClass}`}
          title={isMuted ? 'ミュートを解除' : 'この動画をミュート'}
          aria-label={isMuted ? 'ミュートを解除' : 'この動画をミュート'}
        >
          {isMuted ? (
            <VolumeX size={15} />
          ) : isSoundActive ? (
            <Volume2 size={15} />
          ) : (
            <Volume1 size={15} />
          )}
        </button>
      ) : (
        <span className={`p-1 shrink-0 ${statusMeta.iconClass}`}>
          <Volume1 size={15} />
        </span>
      )}

      <div ref={containerRef} className="flex-1 min-w-0 h-10 flex items-center">
        {isActive && videoEl && !disableAnalysis ? (
          <canvas ref={canvasRef} className="w-full h-full block" />
        ) : (
          <div className="w-full h-px bg-zinc-800" />
        )}
      </div>

      <span
        className={`shrink-0 inline-flex items-center gap-1 text-[10px] font-medium tabular-nums select-none ${statusMeta.badgeClass}`}
      >
        {isSoundActive && (
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
        )}
        <span>{statusMeta.label}</span>
      </span>
    </div>
  );
}

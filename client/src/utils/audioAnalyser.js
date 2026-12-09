let sharedAudioContext = null;
const elementNodeMap = new WeakMap();

export function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

export function resumeAudioContext() {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

/**
 * 指定された <video> 要素に AnalyserNode を接続して返す。
 * 同一要素に対して二重に createMediaElementSource しないよう WeakMap で再利用する。
 * 音声出力は必ず destination へ直結し、並行して analyser へ分岐する。
 */
export function getOrCreateAnalyser(videoEl) {
  if (!videoEl) return null;
  const ctx = getAudioContext();
  if (!ctx) return null;

  const existing = elementNodeMap.get(videoEl);
  if (existing && existing.ctx === ctx) {
    return existing.analyser;
  }

  try {
    const source = ctx.createMediaElementSource(videoEl);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.4;

    source.connect(ctx.destination);
    source.connect(analyser);

    elementNodeMap.set(videoEl, { ctx, source, analyser });
    return analyser;
  } catch (err) {
    console.warn('Failed to attach Web Audio analyser to video element:', err);
    return null;
  }
}

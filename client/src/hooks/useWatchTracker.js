import { useEffect, useRef } from 'react';
import { recordWatchProgress } from '../api/backend';

// 実再生時間がこの秒数以上に達したら1再生としてカウントする（10秒以下の動画も10秒再生が必要）
export const WATCH_COUNT_THRESHOLD_SECONDS = 10;
// カウント達成後、この再生秒数ごとにバックエンドへ差分を定期送信する
const FLUSH_INTERVAL_SECONDS = 15;
// 一時停止・離脱時に端数を送信する最小秒数
const MIN_FLUSH_SECONDS = 0.5;
// 再生時間の定期計測間隔(ms)
const TICK_INTERVAL_MS = 1000;
// スリープ復帰等で単一デルタが異常に大きくなるのを防ぐ上限(秒)
const MAX_TICK_ELAPSED_SECONDS = 2.5;

const isVideoActivelyPlaying = (el) => {
  if (!el) return false;
  if (el.paused || el.ended) return false;
  if (el.readyState < 2) return false;
  if (document.visibilityState === 'hidden' && !document.pictureInPictureElement) {
    return false;
  }
  return true;
};

const flushSession = (session, sessionRef, { force = false, keepalive = false } = {}) => {
  if (!session || !session.filename) return;
  // しきい値(10秒)未満の再生は回数・時間ともに記録しない
  if (session.watchedSeconds < WATCH_COUNT_THRESHOLD_SECONDS) return;

  const shouldIncrement = !session.counted;
  if (!shouldIncrement) {
    const minSeconds = force ? MIN_FLUSH_SECONDS : FLUSH_INTERVAL_SECONDS;
    if (session.pendingSeconds < minSeconds) return;
  }

  const secondsToSend = Math.round(session.pendingSeconds * 1000) / 1000;
  if (!shouldIncrement && secondsToSend <= 0) return;

  session.counted = true;
  session.pendingSeconds = 0;

  recordWatchProgress({
    filename: session.filename,
    watchSeconds: secondsToSend,
    incrementPlayCount: shouldIncrement,
    keepalive,
  }).catch((err) => {
    console.error('Failed to record watch progress:', err);
    // 同一セッション継続中の通常送信が失敗した場合のみ次回再送できるよう戻す
    if (!keepalive && sessionRef.current === session) {
      session.pendingSeconds += secondsToSend;
      if (shouldIncrement) {
        session.counted = false;
      }
    }
  });
};

export function useWatchTracker({ videoRef, videoId, videoFileName }) {
  const sessionRef = useRef(null);

  useEffect(() => {
    if (!videoId) return;

    const session = {
      videoId,
      filename: '',
      watchedSeconds: 0,
      pendingSeconds: 0,
      counted: false,
      playStartMs: null,
    };
    sessionRef.current = session;

    const accrue = () => {
      if (session.playStartMs === null) return;
      const now = performance.now();
      const rawElapsed = (now - session.playStartMs) / 1000;
      session.playStartMs = now;
      if (rawElapsed <= 0) return;

      const elapsed = Math.min(rawElapsed, MAX_TICK_ELAPSED_SECONDS);
      session.watchedSeconds += elapsed;
      session.pendingSeconds += elapsed;
    };

    const startClockIfPlaying = () => {
      if (session.playStartMs === null && isVideoActivelyPlaying(videoRef.current)) {
        session.playStartMs = performance.now();
      }
    };

    const stopClock = () => {
      accrue();
      session.playStartMs = null;
    };

    const handlePlaying = () => {
      startClockIfPlaying();
    };

    const handlePauseOrEnd = () => {
      stopClock();
      flushSession(session, sessionRef, { force: true, keepalive: false });
    };

    const handleBufferingOrSeekStart = () => {
      stopClock();
    };

    const handleSeeked = () => {
      // ネイティブloopでの先頭折り返しやシーク完了後に再生継続中なら計測を再開
      startClockIfPlaying();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && !document.pictureInPictureElement) {
        stopClock();
        flushSession(session, sessionRef, { force: true, keepalive: true });
      } else {
        startClockIfPlaying();
      }
    };

    const handlePageHide = () => {
      stopClock();
      flushSession(session, sessionRef, { force: true, keepalive: true });
    };

    const videoEl = videoRef.current;
    if (videoEl) {
      videoEl.addEventListener('playing', handlePlaying);
      videoEl.addEventListener('pause', handlePauseOrEnd);
      videoEl.addEventListener('ended', handlePauseOrEnd);
      videoEl.addEventListener('waiting', handleBufferingOrSeekStart);
      videoEl.addEventListener('stalled', handleBufferingOrSeekStart);
      videoEl.addEventListener('seeking', handleBufferingOrSeekStart);
      videoEl.addEventListener('seeked', handleSeeked);
      videoEl.addEventListener('emptied', handlePauseOrEnd);
      videoEl.addEventListener('error', handleBufferingOrSeekStart);

      // すでに自動再生が始まっている場合に対応
      startClockIfPlaying();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    const timerId = window.setInterval(() => {
      if (isVideoActivelyPlaying(videoRef.current)) {
        if (session.playStartMs === null) {
          session.playStartMs = performance.now();
          return;
        }
        accrue();
        flushSession(session, sessionRef, { force: false, keepalive: false });
      } else if (session.playStartMs !== null) {
        stopClock();
      }
    }, TICK_INTERVAL_MS);

    return () => {
      window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);

      if (videoEl) {
        videoEl.removeEventListener('playing', handlePlaying);
        videoEl.removeEventListener('pause', handlePauseOrEnd);
        videoEl.removeEventListener('ended', handlePauseOrEnd);
        videoEl.removeEventListener('waiting', handleBufferingOrSeekStart);
        videoEl.removeEventListener('stalled', handleBufferingOrSeekStart);
        videoEl.removeEventListener('seeking', handleBufferingOrSeekStart);
        videoEl.removeEventListener('seeked', handleSeeked);
        videoEl.removeEventListener('emptied', handlePauseOrEnd);
        videoEl.removeEventListener('error', handleBufferingOrSeekStart);
      }

      stopClock();
      flushSession(session, sessionRef, { force: true, keepalive: true });
      if (sessionRef.current === session) {
        sessionRef.current = null;
      }
    };
  }, [videoId, videoRef]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || session.videoId !== videoId || !videoFileName) return;

    session.filename = videoFileName;
    flushSession(session, sessionRef, { force: false, keepalive: false });
  }, [videoId, videoFileName]);
}

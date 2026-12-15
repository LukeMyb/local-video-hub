import { useState, useRef, useCallback, useEffect } from 'react';

// 1時間(3600秒) -> ±5分(300秒, 全幅600秒)、10分(600秒) -> ±1分(60秒, 全幅120秒) となる指数
const FINE_SCALE_EXPONENT = Math.log(5) / Math.log(6);
const MIN_HALF_WINDOW = 5; // 最小レンジ ±5秒（全幅10秒）
const MAX_FINE_LEVELS = 2; // 詳細シークバーは最大2個まで

export const getNextHalfWindow = (parentSpan) => {
  if (!parentSpan || parentSpan <= MIN_HALF_WINDOW * 2) {
    return MIN_HALF_WINDOW;
  }
  const rawHalf = 60 * Math.pow(parentSpan / 600, FINE_SCALE_EXPONENT);
  return Math.max(
    MIN_HALF_WINDOW,
    Math.min(Math.round(rawHalf), Math.floor(parentSpan * 0.25))
  );
};

export const getLevelBounds = (centerTime, halfWindow, duration) => {
  const safeDuration = duration || 100;
  const span = Math.min(halfWindow * 2, safeDuration);
  let min = Math.max(0, centerTime - halfWindow);
  let max = min + span;
  if (max > safeDuration) {
    max = safeDuration;
    min = Math.max(0, max - span);
  }
  return { min, max, range: Math.max(max - min, 0.1) };
};

export function useFineSeek({
  duration,
  currentTime,
  seekTo,
  isFineSeekActiveRef,
  onKeepControlsOpen,
  onRestartControlsTimeout,
}) {
  // 各階層の [{ halfWindow, centerTime }, ...] （最大2段: index 0 が1段目、index 1 が2段目）
  const [fineLevels, setFineLevels] = useState([]);
  const [originTime, setOriginTime] = useState(null);

  const longPressTimerRef = useRef(null);

  const latestTimeRef = useRef(currentTime);
  const durationRef = useRef(duration);
  const fineLevelsRef = useRef([]);
  const originTimeRef = useRef(null);
  const lastPlaybackTimeRef = useRef(currentTime);

  const isPressingBarRef = useRef(false);
  const activePointerIdRef = useRef(null);
  const activeBarElementRef = useRef(null);
  const activeLevelIndexRef = useRef(-1);
  const isHoldingSpawnedFineRef = useRef(false);
  const spawnedHalfWindowRef = useRef(30);
  const isSeekingRef = useRef(false);
  const hasDraggedRef = useRef(false);

  const pressStartXRef = useRef(0);
  const lastClientXRef = useRef(0);
  const holdAnchorXRef = useRef(0);
  const holdAnchorTimeRef = useRef(0);

  useEffect(() => {
    if (!isSeekingRef.current && !isPressingBarRef.current) {
      latestTimeRef.current = currentTime;
      lastPlaybackTimeRef.current = currentTime;
    }
  }, [currentTime]);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const updateFineLevels = useCallback((nextLevels) => {
    fineLevelsRef.current = nextLevels;
    setFineLevels(nextLevels);
  }, []);

  const updateOriginTime = useCallback((time) => {
    originTimeRef.current = time;
    setOriginTime(time);
  }, []);

  const getBarBounds = useCallback((levelIndex) => {
    const dur = durationRef.current || 0;
    if (levelIndex >= 0 && fineLevelsRef.current[levelIndex]) {
      const lvl = fineLevelsRef.current[levelIndex];
      return getLevelBounds(lvl.centerTime, lvl.halfWindow, dur);
    }
    return { min: 0, max: dur, range: Math.max(dur, 0.1) };
  }, []);

  const getTimeFromClientX = useCallback(
    (barEl, levelIndex, clientX) => {
      const dur = durationRef.current || 0;
      if (!barEl || dur <= 0) return null;
      const rect = barEl.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const { min, max } = getBarBounds(levelIndex);
      const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
      return min + ratio * (max - min);
    },
    [getBarBounds]
  );

  const startLongPressTimer = useCallback(
    (levelIndex) => {
      clearLongPressTimer();
      // 詳細シークバーは最大2個まで（levelIndex: -1 -> 1個目, 0 -> 2個目）
      if (levelIndex + 1 >= MAX_FINE_LEVELS) return;

      longPressTimerRef.current = setTimeout(() => {
        // ドラッグ操作中は詳細シークバーを出さない
        if (hasDraggedRef.current || !isPressingBarRef.current) return;

        const dur = durationRef.current || 0;
        const currentLevels = fineLevelsRef.current;
        const parentSpan =
          levelIndex === -1
            ? dur
            : (currentLevels[levelIndex]?.halfWindow || 0) * 2;

        if (parentSpan <= MIN_HALF_WINDOW * 2) return;

        const nextHalfWindow = getNextHalfWindow(parentSpan);
        if (nextHalfWindow >= parentSpan * 0.5) return;

        const center = latestTimeRef.current;
        isHoldingSpawnedFineRef.current = true;
        spawnedHalfWindowRef.current = nextHalfWindow;
        holdAnchorXRef.current = lastClientXRef.current;
        holdAnchorTimeRef.current = center;

        const keptLevels = currentLevels
          .slice(0, levelIndex + 1)
          .map((lvl) => ({ ...lvl, centerTime: center }));
        const nextLevels = [
          ...keptLevels,
          { halfWindow: nextHalfWindow, centerTime: center },
        ];
        updateFineLevels(nextLevels);

        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          navigator.vibrate(15);
        }
      }, 400);
    },
    [clearLongPressTimer, updateFineLevels]
  );

  const closeFineSeek = useCallback(() => {
    clearLongPressTimer();
    activePointerIdRef.current = null;
    isPressingBarRef.current = false;
    activeBarElementRef.current = null;
    activeLevelIndexRef.current = -1;
    isHoldingSpawnedFineRef.current = false;
    isSeekingRef.current = false;
    hasDraggedRef.current = false;
    isFineSeekActiveRef.current = false;
    updateOriginTime(null);
    updateFineLevels([]);
  }, [clearLongPressTimer, isFineSeekActiveRef, updateFineLevels, updateOriginTime]);

  const resetFineSeek = useCallback(() => {
    closeFineSeek();
  }, [closeFineSeek]);

  const updateLastPlaybackTime = useCallback((time) => {
    if (!isSeekingRef.current && !isPressingBarRef.current) {
      lastPlaybackTimeRef.current = time;
    }
  }, []);

  // levelIndex: -1 = メインシークバー, 0 = 1段目の詳細シークバー, 1 = 2段目の詳細シークバー
  const handleBarStart = useCallback(
    (levelIndex, e) => {
      // マウス操作は左クリックのみ受け付ける
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // 既に別ポインタ（2本目の指など）で操作中の場合は無視する
      if (
        isPressingBarRef.current &&
        activePointerIdRef.current !== null &&
        e.pointerId !== undefined &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      if (e.cancelable) e.preventDefault();

      const clientX = e.clientX;
      if (typeof clientX !== 'number') return;
      const barEl = e.currentTarget;

      activePointerIdRef.current = e.pointerId ?? null;
      isPressingBarRef.current = true;
      activeBarElementRef.current = barEl;
      activeLevelIndexRef.current = levelIndex;
      isSeekingRef.current = true;
      isHoldingSpawnedFineRef.current = false;
      hasDraggedRef.current = false;
      isFineSeekActiveRef.current = true;
      pressStartXRef.current = clientX;
      lastClientXRef.current = clientX;

      if (onKeepControlsOpen) onKeepControlsOpen();

      // シークバーに触れた瞬間の再生位置を一度だけ記録して表示
      updateOriginTime(lastPlaybackTimeRef.current);

      const dur = durationRef.current;
      if (barEl && dur > 0) {
        const rect = barEl.getBoundingClientRect();
        const { min, max } = getBarBounds(levelIndex);
        const ratio = (latestTimeRef.current - min) / Math.max(max - min, 0.1);
        const thumbX = rect.left + ratio * rect.width;
        const isNearThumb = Math.abs(clientX - thumbX) <= 14;

        // 円（ツマミ）以外の場所を押した場合も、即座にその位置へシークしてそこからドラッグ可能にする
        if (!isNearThumb) {
          const targetTime = getTimeFromClientX(barEl, levelIndex, clientX);
          if (targetTime !== null) {
            latestTimeRef.current = targetTime;
            seekTo(targetTime);
          }
        }
      }

      // 押さえたまま指を動かさずにホールドした場合は詳細シークバーを表示
      if (levelIndex + 1 < MAX_FINE_LEVELS) {
        startLongPressTimer(levelIndex);
      } else {
        clearLongPressTimer();
      }
    },
    [
      clearLongPressTimer,
      getBarBounds,
      getTimeFromClientX,
      isFineSeekActiveRef,
      onKeepControlsOpen,
      seekTo,
      startLongPressTimer,
      updateOriginTime,
    ]
  );

  useEffect(() => {
    const handleMove = (e) => {
      if (!isPressingBarRef.current) return;
      if (
        activePointerIdRef.current !== null &&
        e.pointerId !== undefined &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      const clientX = e.clientX;
      if (typeof clientX !== 'number') return;
      lastClientXRef.current = clientX;

      if (isHoldingSpawnedFineRef.current) {
        const barEl = activeBarElementRef.current;
        const dur = durationRef.current;
        if (!barEl || !dur) return;
        const rect = barEl.getBoundingClientRect();
        if (rect.width <= 0) return;

        const deltaX = clientX - holdAnchorXRef.current;
        const halfWindow = spawnedHalfWindowRef.current;
        const fineSpan = halfWindow * 2;
        const newTime = Math.min(
          Math.max(0, holdAnchorTimeRef.current + (deltaX / rect.width) * fineSpan),
          dur
        );

        latestTimeRef.current = newTime;
        seekTo(newTime);

        const topIdx = fineLevelsRef.current.length - 1;
        if (
          topIdx >= 0 &&
          Math.abs(newTime - fineLevelsRef.current[topIdx].centerTime) > halfWindow * 0.85
        ) {
          const updated = fineLevelsRef.current.map((lvl, idx) =>
            idx === topIdx ? { ...lvl, centerTime: newTime } : lvl
          );
          updateFineLevels(updated);
        }
      } else {
        if (!hasDraggedRef.current) {
          if (Math.abs(clientX - pressStartXRef.current) <= 6) {
            return;
          }
          hasDraggedRef.current = true;
          clearLongPressTimer();
        }

        // 円以外の位置からドラッグを開始した場合でも指の位置に追従してシークする
        const barEl = activeBarElementRef.current;
        const levelIndex = activeLevelIndexRef.current;
        const newTime = getTimeFromClientX(barEl, levelIndex, clientX);
        if (newTime !== null) {
          latestTimeRef.current = newTime;
          seekTo(newTime);
        }
      }
    };

    const handleEnd = (e) => {
      if (!isPressingBarRef.current) return;
      if (
        e &&
        activePointerIdRef.current !== null &&
        e.pointerId !== undefined &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      clearLongPressTimer();
      activePointerIdRef.current = null;
      isPressingBarRef.current = false;
      activeBarElementRef.current = null;
      activeLevelIndexRef.current = -1;
      hasDraggedRef.current = false;
      isSeekingRef.current = false;
      isFineSeekActiveRef.current = false;
      isHoldingSpawnedFineRef.current = false;

      const releasedTime = latestTimeRef.current;
      lastPlaybackTimeRef.current = releasedTime;
      // 指を離したら元の位置マーカーを非表示にし、すべての詳細シークバーの中心を現在の再生位置に更新
      updateOriginTime(null);

      if (fineLevelsRef.current.length > 0) {
        const recentered = fineLevelsRef.current.map((lvl) => ({
          ...lvl,
          centerTime: releasedTime,
        }));
        updateFineLevels(recentered);
      }

      if (onRestartControlsTimeout) onRestartControlsTimeout();
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);

    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
    };
  }, [
    clearLongPressTimer,
    getTimeFromClientX,
    isFineSeekActiveRef,
    onRestartControlsTimeout,
    seekTo,
    updateFineLevels,
    updateOriginTime,
  ]);

  const handleBarChange = useCallback(
    (e) => {
      // ポインタ／タッチ操作中は handleBarStart / handleMove 側で座標から直接シークを制御する
      if (isPressingBarRef.current || isHoldingSpawnedFineRef.current) {
        return;
      }
      clearLongPressTimer();
      const time = Number(e.target.value);
      latestTimeRef.current = time;
      seekTo(time);
    },
    [clearLongPressTimer, seekTo]
  );

  return {
    fineLevels,
    originTime,
    handleBarStart,
    handleBarChange,
    closeFineSeek,
    resetFineSeek,
    updateLastPlaybackTime,
  };
}

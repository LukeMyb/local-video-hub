import { useEffect, useLayoutEffect, useRef, useCallback } from 'react';

const TRANSITION_MS = 260;
const TRANSITION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const DRAG_LOCK_DISTANCE = 8;
const SWIPE_DISTANCE_RATIO = 0.18;
const SWIPE_VELOCITY_THRESHOLD = 0.45; // px/ms
const SWIPE_MIN_VELOCITY_DISTANCE = 30;
const RUBBER_BAND_FACTOR = 0.25;
const RUBBER_BAND_MAX_RATIO = 0.22;
const WHEEL_THRESHOLD = 40;
const WHEEL_RESET_MS = 150;
const WHEEL_COOLDOWN_MS = 550;

const INTERACTIVE_SELECTOR = '[data-controls], button, input, select, textarea, a';

export function useVerticalVideoScroll({
  enabled,
  containerRef,
  videoId,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  disabled = false,
  isGestureRef,
  onScrollStart,
}) {
  const trackRef = useRef(null);
  const isAnimatingRef = useRef(false);
  const transitionTimerRef = useRef(null);
  const fallbackTimerRef = useRef(null);
  const wheelCooldownUntilRef = useRef(0);
  const wheelAccumRef = useRef(0);
  const wheelLastTimeRef = useRef(0);

  // 最新値をイベントリスナーから参照するためのRef群
  const disabledRef = useRef(disabled);
  const hasPrevRef = useRef(hasPrev);
  const hasNextRef = useRef(hasNext);
  const onPrevRef = useRef(onPrev);
  const onNextRef = useRef(onNext);
  const onScrollStartRef = useRef(onScrollStart);

  useEffect(() => {
    disabledRef.current = disabled;
    hasPrevRef.current = hasPrev;
    hasNextRef.current = hasNext;
    onPrevRef.current = onPrev;
    onNextRef.current = onNext;
    onScrollStartRef.current = onScrollStart;
  }, [disabled, hasPrev, hasNext, onPrev, onNext, onScrollStart]);

  const clearTimers = useCallback(() => {
    if (transitionTimerRef.current) {
      clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  const resetTrackImmediate = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    track.style.transition = 'none';
    track.style.transform = 'translate3d(0, 0, 0)';
  }, []);

  const snapBack = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    isAnimatingRef.current = true;
    track.style.transition = `transform ${TRANSITION_MS}ms ${TRANSITION_EASING}`;
    track.style.transform = 'translate3d(0, 0, 0)';
    clearTimers();
    transitionTimerRef.current = setTimeout(() => {
      transitionTimerRef.current = null;
      isAnimatingRef.current = false;
      resetTrackImmediate();
    }, TRANSITION_MS);
  }, [clearTimers, resetTrackImmediate]);

  const animateAndNavigate = useCallback(
    (direction) => {
      const container = containerRef.current;
      const track = trackRef.current;
      if (!container || !track || isAnimatingRef.current) return;

      const canNavigate = direction === 'next' ? hasNextRef.current : hasPrevRef.current;
      if (!canNavigate) {
        snapBack();
        return;
      }

      const height = container.clientHeight || window.innerHeight;
      const targetY = direction === 'next' ? -height : height;

      isAnimatingRef.current = true;
      if (onScrollStartRef.current) onScrollStartRef.current();

      track.style.transition = `transform ${TRANSITION_MS}ms ${TRANSITION_EASING}`;
      track.style.transform = `translate3d(0, ${targetY}px, 0)`;

      clearTimers();
      transitionTimerRef.current = setTimeout(() => {
        transitionTimerRef.current = null;
        if (direction === 'next') {
          onNextRef.current?.();
        } else {
          onPrevRef.current?.();
        }
        // 万が一遷移が起きなかった場合の安全リセット
        fallbackTimerRef.current = setTimeout(() => {
          fallbackTimerRef.current = null;
          isAnimatingRef.current = false;
          resetTrackImmediate();
        }, 150);
      }, TRANSITION_MS);
    },
    [containerRef, clearTimers, resetTrackImmediate, snapBack]
  );

  // 動画IDが切り替わったらペイント前にトラック位置を0へ戻し、チラつきを防ぐ
  useLayoutEffect(() => {
    clearTimers();
    isAnimatingRef.current = false;
    resetTrackImmediate();
  }, [videoId, enabled, clearTimers, resetTrackImmediate]);

  // ズーム開始・モーダル表示などで無効化された場合は進行中のオフセットを戻す
  useEffect(() => {
    if (disabled && !isAnimatingRef.current) {
      resetTrackImmediate();
    }
  }, [disabled, resetTrackImmediate]);

  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  // タッチ（上下スワイプ）・マウスホイール・キーボード（上下キー）のイベント登録
  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    if (!container) return;

    let isTracking = false;
    let directionLock = null; // 'vertical' | 'horizontal' | null
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let lastTime = 0;
    let currentDy = 0;
    let velocityY = 0;

    const resetTouchState = () => {
      isTracking = false;
      directionLock = null;
      currentDy = 0;
      velocityY = 0;
    };

    const handleTouchStart = (e) => {
      if (disabledRef.current || isAnimatingRef.current) return;
      if (e.touches.length !== 1) {
        if (directionLock === 'vertical') {
          resetTrackImmediate();
        }
        resetTouchState();
        return;
      }
      if (e.target.closest(INTERACTIVE_SELECTOR)) return;

      const touch = e.touches[0];
      isTracking = true;
      directionLock = null;
      startX = touch.clientX;
      startY = touch.clientY;
      lastY = touch.clientY;
      lastTime = performance.now();
      currentDy = 0;
      velocityY = 0;
    };

    const handleTouchMove = (e) => {
      if (!isTracking) return;

      if (disabledRef.current || e.touches.length !== 1) {
        if (directionLock === 'vertical') {
          resetTrackImmediate();
        }
        resetTouchState();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (directionLock === null) {
        if (Math.hypot(dx, dy) < DRAG_LOCK_DISTANCE) return;
        if (Math.abs(dy) > Math.abs(dx) * 1.15) {
          directionLock = 'vertical';
          if (isGestureRef) isGestureRef.current = true;
          if (onScrollStartRef.current) onScrollStartRef.current();
        } else {
          directionLock = 'horizontal';
          return;
        }
      }

      if (directionLock !== 'vertical') return;
      if (e.cancelable) e.preventDefault();

      const now = performance.now();
      const dt = now - lastTime;
      if (dt > 0) {
        const instantV = (touch.clientY - lastY) / dt;
        velocityY = velocityY * 0.3 + instantV * 0.7;
      }
      lastY = touch.clientY;
      lastTime = now;
      currentDy = dy;

      const height = container.clientHeight || window.innerHeight;
      let offsetY;
      if (dy < 0 && !hasNextRef.current) {
        offsetY = Math.max(dy * RUBBER_BAND_FACTOR, -height * RUBBER_BAND_MAX_RATIO);
      } else if (dy > 0 && !hasPrevRef.current) {
        offsetY = Math.min(dy * RUBBER_BAND_FACTOR, height * RUBBER_BAND_MAX_RATIO);
      } else {
        offsetY = Math.max(-height, Math.min(height, dy));
      }

      const track = trackRef.current;
      if (track) {
        track.style.transition = 'none';
        track.style.transform = `translate3d(0, ${offsetY}px, 0)`;
      }
    };

    const handleTouchEnd = (e) => {
      if (!isTracking) return;
      const wasVertical = directionLock === 'vertical';
      const dy = currentDy;
      const now = performance.now();
      const effectiveVelocity = now - lastTime > 100 ? 0 : velocityY;
      resetTouchState();

      if (!wasVertical) return;

      if (e.type === 'touchcancel' || disabledRef.current) {
        snapBack();
        return;
      }

      const height = container.clientHeight || window.innerHeight;
      const distanceThreshold = height * SWIPE_DISTANCE_RATIO;

      const shouldGoNext =
        dy < 0 &&
        hasNextRef.current &&
        (-dy >= distanceThreshold ||
          (effectiveVelocity <= -SWIPE_VELOCITY_THRESHOLD &&
            -dy >= SWIPE_MIN_VELOCITY_DISTANCE));

      const shouldGoPrev =
        dy > 0 &&
        hasPrevRef.current &&
        (dy >= distanceThreshold ||
          (effectiveVelocity >= SWIPE_VELOCITY_THRESHOLD &&
            dy >= SWIPE_MIN_VELOCITY_DISTANCE));

      if (shouldGoNext) {
        animateAndNavigate('next');
      } else if (shouldGoPrev) {
        animateAndNavigate('prev');
      } else {
        snapBack();
      }
    };

    const handleWheel = (e) => {
      if (disabledRef.current) return;
      if (e.ctrlKey || e.metaKey) return;
      if (e.target.closest(INTERACTIVE_SELECTOR)) return;
      if (e.cancelable) e.preventDefault();

      const now = Date.now();
      if (isAnimatingRef.current || now < wheelCooldownUntilRef.current) return;

      const height = container.clientHeight || window.innerHeight;
      let deltaY = e.deltaY;
      if (e.deltaMode === 1) deltaY *= 32;
      else if (e.deltaMode === 2) deltaY *= height;

      if (deltaY === 0) return;

      if (
        now - wheelLastTimeRef.current > WHEEL_RESET_MS ||
        (wheelAccumRef.current !== 0 && Math.sign(deltaY) !== Math.sign(wheelAccumRef.current))
      ) {
        wheelAccumRef.current = 0;
      }
      wheelLastTimeRef.current = now;
      wheelAccumRef.current += deltaY;

      if (Math.abs(wheelAccumRef.current) < WHEEL_THRESHOLD) return;

      const direction = wheelAccumRef.current > 0 ? 'next' : 'prev';
      wheelAccumRef.current = 0;

      const canNavigate = direction === 'next' ? hasNextRef.current : hasPrevRef.current;
      if (!canNavigate) return;

      wheelCooldownUntilRef.current = now + WHEEL_COOLDOWN_MS;
      animateAndNavigate(direction);
    };

    const handleKeyDown = (e) => {
      if (disabledRef.current || isAnimatingRef.current) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

      const activeTag = document.activeElement?.tagName;
      if (
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        document.activeElement?.isContentEditable
      ) {
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (hasNextRef.current) animateAndNavigate('next');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (hasPrevRef.current) animateAndNavigate('prev');
      }
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    container.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchEnd);
      container.removeEventListener('wheel', handleWheel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled, containerRef, isGestureRef, animateAndNavigate, snapBack, resetTrackImmediate]);

  return {
    trackRef,
  };
}

import { useRef, useEffect, useCallback } from 'react';

const PROGRAMMATIC_SEEK_TTL_MS = 1500;
const PROGRAMMATIC_SEEK_TOLERANCE_SEC = 0.5;
const SEEKING_THROTTLE_MS = 80;
const SEEKING_DIFF_THRESHOLD_SEC = 0.05;
const SEEKED_DIFF_THRESHOLD_SEC = 0.15;
const BEFORE_RANGE_PAUSE_THRESHOLD_SEC = -0.25;
const END_EPSILON_SEC = 0.05;

/**
 * ソース動画の再生位置から、他動画の対応する再生位置を計算する。
 * - 同一動画グループ: 両者の anchorSec は 0 のため sourceTime がそのまま返る
 * - 内包型ペア: parent(anchor=match_start_sec) / child(anchor=child_match_start_sec) の
 *   相対オフセットを維持した重複疑惑位置を返す
 */
export function computeSyncedTargetTime(sourceTime, sourceAnchorSec = 0, targetAnchorSec = 0) {
  return sourceTime - sourceAnchorSec + targetAnchorSec;
}

function getEffectiveDuration(el, entry) {
  if (el && Number.isFinite(el.duration) && el.duration > 0) {
    return el.duration;
  }
  const metaDuration = Number(entry?.duration);
  if (Number.isFinite(metaDuration) && metaDuration > 0) {
    return metaDuration;
  }
  return null;
}

function clampTimeToDuration(timeSec, duration) {
  const nonNegative = Math.max(0, timeSec);
  if (duration !== null) {
    return Math.min(duration, nonNegative);
  }
  return nonNegative;
}

/**
 * 重複確認カード（同一動画グループ / 内包ペア）内の複数 <video> の
 * 同時再生中シーク同期を管理するカスタムフック。
 */
export function useDuplicateVideoSync({ entries, isSimultaneousPlaying }) {
  const videoRefs = useRef({});
  const entriesRef = useRef(entries);
  const isSimultaneousPlayingRef = useRef(isSimultaneousPlaying);

  // プログラムからの currentTime 設定によって発生する seeking/seeked のループを防ぐ
  const programmaticSeeksRef = useRef(new Map());
  // 連続ドラッグ時の seeking 同期を軽く間引くためのタイムスタンプ
  const lastSeekingSyncAtRef = useRef(new Map());
  // まだメタデータ未読込 (readyState < 1) の動画に対する保留シーク
  const pendingMetadataSeeksRef = useRef(new Map());
  // 内包型で一致区間より手前へシークされたため 0 秒位置で待機中の動画
  const waitingForRangeRef = useRef(new Map());
  // 範囲外または末尾到達により自動停止・終了状態となった動画（範囲内復帰時に再開するため）
  const outOfRangePausedRef = useRef(new Set());

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    isSimultaneousPlayingRef.current = isSimultaneousPlaying;
  }, [isSimultaneousPlaying]);

  const registerVideoElement = useCallback((relPath, el) => {
    if (el) {
      videoRefs.current[relPath] = el;
    } else {
      delete videoRefs.current[relPath];
      programmaticSeeksRef.current.delete(relPath);
      lastSeekingSyncAtRef.current.delete(relPath);
      pendingMetadataSeeksRef.current.delete(relPath);
      waitingForRangeRef.current.delete(relPath);
      outOfRangePausedRef.current.delete(relPath);
    }
  }, []);

  const clearPendingSync = useCallback(() => {
    pendingMetadataSeeksRef.current.clear();
    waitingForRangeRef.current.clear();
    outOfRangePausedRef.current.clear();
  }, []);

  const resetSyncState = useCallback(() => {
    programmaticSeeksRef.current.clear();
    lastSeekingSyncAtRef.current.clear();
    pendingMetadataSeeksRef.current.clear();
    waitingForRangeRef.current.clear();
    outOfRangePausedRef.current.clear();
  }, []);

  const releaseAllVideos = useCallback(() => {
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
    resetSyncState();
  }, [resetSyncState]);

  const markProgrammaticSeek = useCallback((relPath, targetTime) => {
    if (!relPath || !Number.isFinite(targetTime)) return;
    programmaticSeeksRef.current.set(relPath, {
      targetTime,
      expiresAt: performance.now() + PROGRAMMATIC_SEEK_TTL_MS,
      sawSeeking: false,
    });
  }, []);

  const isProgrammaticSeekEvent = useCallback((relPath, currentTime, eventType) => {
    const pending = programmaticSeeksRef.current.get(relPath);
    if (!pending) return false;

    const now = performance.now();
    const isClose = Math.abs(currentTime - pending.targetTime) <= PROGRAMMATIC_SEEK_TOLERANCE_SEC;

    if (eventType === 'seeking') {
      if (now <= pending.expiresAt && isClose) {
        pending.sawSeeking = true;
        return true;
      }
      programmaticSeeksRef.current.delete(relPath);
      return false;
    }

    // eventType === 'seeked'
    if (isClose && (pending.sawSeeking || now <= pending.expiresAt)) {
      programmaticSeeksRef.current.delete(relPath);
      return true;
    }

    programmaticSeeksRef.current.delete(relPath);
    return false;
  }, []);

  const applyProgrammaticSeek = useCallback(
    (relPath, el, targetTime, { diffThreshold = SEEKING_DIFF_THRESHOLD_SEC } = {}) => {
      if (!el || !Number.isFinite(targetTime)) return;
      if (Math.abs(el.currentTime - targetTime) < diffThreshold) return;
      markProgrammaticSeek(relPath, targetTime);
      el.currentTime = targetTime;
    },
    [markProgrammaticSeek]
  );

  // 頭出しや一致箇所からの再生開始など、外部からの明示的なプログラムシーク用
  const seekVideoElement = useCallback(
    (relPath, targetTime, { queueIfNotReady = false } = {}) => {
      const el = videoRefs.current[relPath];
      if (!el || !Number.isFinite(targetTime)) return;

      const entry = entriesRef.current.find((item) => item.relPath === relPath);
      const duration = getEffectiveDuration(el, entry);
      const clamped = clampTimeToDuration(targetTime, duration);

      waitingForRangeRef.current.delete(relPath);
      outOfRangePausedRef.current.delete(relPath);

      if (el.readyState < 1) {
        if (queueIfNotReady) {
          pendingMetadataSeeksRef.current.set(relPath, {
            targetTime: clamped,
            shouldPlay: false,
            shouldPause: false,
          });
        }
        return;
      }

      applyProgrammaticSeek(relPath, el, clamped, { diffThreshold: SEEKING_DIFF_THRESHOLD_SEC });
    },
    [applyProgrammaticSeek]
  );

  const isSyncActive = useCallback((sourceRelPath, sourceEl) => {
    if (isSimultaneousPlayingRef.current) {
      return true;
    }
    const sourcePlaying = Boolean(sourceEl && !sourceEl.paused && !sourceEl.ended);
    if (!sourcePlaying) {
      return false;
    }
    return Object.entries(videoRefs.current).some(
      ([path, el]) => path !== sourceRelPath && el && !el.paused && !el.ended
    );
  }, []);

  const syncTargetsFromSource = useCallback(
    (sourceRelPath, sourceEl, eventType) => {
      if (!sourceEl || !Number.isFinite(sourceEl.currentTime)) return;

      const sourceTime = sourceEl.currentTime;

      // 自分自身へのプログラムシークで発生したイベントは無視してループを防ぐ
      if (isProgrammaticSeekEvent(sourceRelPath, sourceTime, eventType)) {
        return;
      }

      // ユーザーが直接この動画をシークしたので待機状態は解除
      waitingForRangeRef.current.delete(sourceRelPath);

      if (!isSyncActive(sourceRelPath, sourceEl)) {
        outOfRangePausedRef.current.delete(sourceRelPath);
        return;
      }

      const currentEntries = entriesRef.current;
      const sourceEntry = currentEntries.find((item) => item.relPath === sourceRelPath);
      if (!sourceEntry) return;

      // 内包型で範囲外自動停止/末尾到達していた動画をユーザーが範囲内へ戻した場合、他動画が再生中なら再開
      const wasAutoPaused = outOfRangePausedRef.current.delete(sourceRelPath);
      const sourceDuration = getEffectiveDuration(sourceEl, sourceEntry);
      const isSourceAtEnd =
        sourceDuration !== null && sourceTime >= sourceDuration - END_EPSILON_SEC;
      if (wasAutoPaused && sourceEl.paused && !isSourceAtEnd) {
        const anyOtherPlaying = Object.entries(videoRefs.current).some(
          ([path, el]) => path !== sourceRelPath && el && !el.paused && !el.ended
        );
        if (anyOtherPlaying) {
          sourceEl.play().catch(() => {});
        }
      }

      // 連続ドラッグ時の seeking は軽く間引き、seeked は必ず最終位置へ揃える
      const now = performance.now();
      if (eventType === 'seeking') {
        const lastAt = lastSeekingSyncAtRef.current.get(sourceRelPath);
        if (lastAt !== undefined && now - lastAt < SEEKING_THROTTLE_MS) {
          return;
        }
        lastSeekingSyncAtRef.current.set(sourceRelPath, now);
      } else {
        lastSeekingSyncAtRef.current.delete(sourceRelPath);
      }

      const diffThreshold =
        eventType === 'seeked' ? SEEKED_DIFF_THRESHOLD_SEC : SEEKING_DIFF_THRESHOLD_SEC;
      const shouldPlayTarget = !sourceEl.paused && !sourceEl.ended;

      for (const targetEntry of currentEntries) {
        if (targetEntry.relPath === sourceRelPath) continue;
        const targetEl = videoRefs.current[targetEntry.relPath];
        if (!targetEl) continue;

        const rawTargetTime = computeSyncedTargetTime(
          sourceTime,
          sourceEntry.anchorSec || 0,
          targetEntry.anchorSec || 0
        );
        const targetDuration = getEffectiveDuration(targetEl, targetEntry);
        const clampedTarget = clampTimeToDuration(rawTargetTime, targetDuration);
        const isBeforeRange = rawTargetTime < BEFORE_RANGE_PAUSE_THRESHOLD_SEC;
        const isPastEnd =
          targetDuration !== null && rawTargetTime >= targetDuration - END_EPSILON_SEC;

        if (isBeforeRange) {
          waitingForRangeRef.current.set(targetEntry.relPath, { sourceRelPath });
          outOfRangePausedRef.current.add(targetEntry.relPath);
        } else if (isPastEnd) {
          waitingForRangeRef.current.delete(targetEntry.relPath);
          outOfRangePausedRef.current.add(targetEntry.relPath);
        } else {
          waitingForRangeRef.current.delete(targetEntry.relPath);
          outOfRangePausedRef.current.delete(targetEntry.relPath);
        }

        if (targetEl.readyState < 1) {
          pendingMetadataSeeksRef.current.set(targetEntry.relPath, {
            targetTime: clampedTarget,
            shouldPlay: shouldPlayTarget && !isBeforeRange && !isPastEnd,
            shouldPause: isBeforeRange || isPastEnd,
          });
          continue;
        }

        pendingMetadataSeeksRef.current.delete(targetEntry.relPath);
        applyProgrammaticSeek(targetEntry.relPath, targetEl, clampedTarget, { diffThreshold });

        if (isBeforeRange || isPastEnd) {
          if (!targetEl.paused) {
            targetEl.pause();
          }
        } else if (shouldPlayTarget && targetEl.paused) {
          targetEl.play().catch(() => {});
        }
      }
    },
    [applyProgrammaticSeek, isProgrammaticSeekEvent, isSyncActive]
  );

  const handleVideoLoadedMetadata = useCallback(
    (relPath, el, initialSeekSec = 0) => {
      if (!el) return false;
      const entry = entriesRef.current.find((item) => item.relPath === relPath);
      const duration = getEffectiveDuration(el, entry);

      const pending = pendingMetadataSeeksRef.current.get(relPath);
      if (pending) {
        pendingMetadataSeeksRef.current.delete(relPath);
        const clamped = clampTimeToDuration(pending.targetTime, duration);
        applyProgrammaticSeek(relPath, el, clamped, { diffThreshold: SEEKING_DIFF_THRESHOLD_SEC });
        if (pending.shouldPause && !el.paused) {
          el.pause();
        } else if (pending.shouldPlay && el.paused) {
          el.play().catch(() => {});
        }
        return true;
      }

      if (initialSeekSec > 0) {
        const clamped = clampTimeToDuration(initialSeekSec, duration);
        applyProgrammaticSeek(relPath, el, clamped, { diffThreshold: SEEKING_DIFF_THRESHOLD_SEC });
        return true;
      }

      return false;
    },
    [applyProgrammaticSeek]
  );

  const handleVideoSeeking = useCallback(
    (relPath, el) => {
      syncTargetsFromSource(relPath, el, 'seeking');
    },
    [syncTargetsFromSource]
  );

  const handleVideoSeeked = useCallback(
    (relPath, el) => {
      syncTargetsFromSource(relPath, el, 'seeked');
    },
    [syncTargetsFromSource]
  );

  // 内包型で一致区間より手前へシークして待機していた動画が、一致区間に入った瞬間に自動で同時再生へ合流する
  const handleVideoTimeUpdate = useCallback(
    (sourceRelPath, sourceEl) => {
      if (waitingForRangeRef.current.size === 0) return;
      if (!sourceEl || sourceEl.paused || sourceEl.ended) return;

      const currentEntries = entriesRef.current;
      const sourceEntry = currentEntries.find((item) => item.relPath === sourceRelPath);
      if (!sourceEntry) return;

      for (const [targetRelPath, waitInfo] of waitingForRangeRef.current.entries()) {
        if (waitInfo.sourceRelPath !== sourceRelPath) continue;
        const targetEntry = currentEntries.find((item) => item.relPath === targetRelPath);
        const targetEl = videoRefs.current[targetRelPath];
        if (!targetEntry || !targetEl) {
          waitingForRangeRef.current.delete(targetRelPath);
          continue;
        }

        const rawTargetTime = computeSyncedTargetTime(
          sourceEl.currentTime,
          sourceEntry.anchorSec || 0,
          targetEntry.anchorSec || 0
        );
        if (rawTargetTime < 0) continue;

        waitingForRangeRef.current.delete(targetRelPath);
        outOfRangePausedRef.current.delete(targetRelPath);

        const targetDuration = getEffectiveDuration(targetEl, targetEntry);
        if (targetDuration !== null && rawTargetTime >= targetDuration - END_EPSILON_SEC) {
          continue;
        }

        const clamped = clampTimeToDuration(rawTargetTime, targetDuration);
        if (targetEl.readyState >= 1) {
          applyProgrammaticSeek(targetRelPath, targetEl, clamped, { diffThreshold: 0.08 });
          if (targetEl.paused) {
            targetEl.play().catch(() => {});
          }
        } else {
          pendingMetadataSeeksRef.current.set(targetRelPath, {
            targetTime: clamped,
            shouldPlay: true,
            shouldPause: false,
          });
        }
      }
    },
    [applyProgrammaticSeek]
  );

  const handleVideoPlay = useCallback((relPath) => {
    waitingForRangeRef.current.delete(relPath);
    outOfRangePausedRef.current.delete(relPath);
  }, []);

  const handleVideoEnded = useCallback((relPath) => {
    if (isSimultaneousPlayingRef.current) {
      outOfRangePausedRef.current.add(relPath);
    }
  }, []);

  return {
    videoRefs,
    registerVideoElement,
    seekVideoElement,
    clearPendingSync,
    releaseAllVideos,
    handleVideoLoadedMetadata,
    handleVideoSeeking,
    handleVideoSeeked,
    handleVideoTimeUpdate,
    handleVideoPlay,
    handleVideoEnded,
  };
}

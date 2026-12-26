/**
 * Pure helpers for suppressing accidental map taps / point drops after
 * multi-touch pinch-zoom or 2-finger rotate gestures on mobile devices.
 */

export const MULTI_TOUCH_SUPPRESS_MS = 380;

export interface MultiTouchGestureState {
  hadMultiTouch: boolean;
  activePointerCount: number;
  lastMultiTouchEndMs: number;
}

/**
 * Returns true if a pointer-up / click should be ignored because it belongs to
 * an active/finishing multi-touch gesture (e.g. lifting the 2nd finger after pinch zoom)
 * or occurred immediately after one.
 */
export function shouldSuppressTapAfterMultiTouch(
  state: MultiTouchGestureState,
  nowMs: number,
  suppressWindowMs = MULTI_TOUCH_SUPPRESS_MS
): boolean {
  if (state.hadMultiTouch) return true;
  if (state.activePointerCount > 0) return true;
  if (state.lastMultiTouchEndMs > 0 && nowMs - state.lastMultiTouchEndMs < suppressWindowMs) {
    return true;
  }
  return false;
}

/**
 * Computes the next multi-touch tracking state when a pointer is released or cancelled.
 * `hadMultiTouch` stays true until ALL fingers have lifted (`nextPointerCount === 0`),
 * then clears while recording `lastMultiTouchEndMs = nowMs` so trailing clicks/taps
 * fired immediately afterward are also suppressed.
 */
export function advanceMultiTouchOnPointerEnd(
  prev: { hadMultiTouch: boolean; lastMultiTouchEndMs: number },
  nextPointerCount: number,
  nowMs: number
): {
  suppressTap: boolean;
  hadMultiTouch: boolean;
  lastMultiTouchEndMs: number;
} {
  if (prev.hadMultiTouch) {
    if (nextPointerCount === 0) {
      return {
        suppressTap: true,
        hadMultiTouch: false,
        lastMultiTouchEndMs: nowMs,
      };
    }
    return {
      suppressTap: true,
      hadMultiTouch: true,
      lastMultiTouchEndMs: prev.lastMultiTouchEndMs,
    };
  }

  const suppressTap =
    nextPointerCount === 0 &&
    prev.lastMultiTouchEndMs > 0 &&
    nowMs - prev.lastMultiTouchEndMs < MULTI_TOUCH_SUPPRESS_MS;

  return {
    suppressTap,
    hadMultiTouch: false,
    lastMultiTouchEndMs: prev.lastMultiTouchEndMs,
  };
}

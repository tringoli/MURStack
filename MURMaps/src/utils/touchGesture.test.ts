import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceMultiTouchOnPointerEnd,
  MULTI_TOUCH_SUPPRESS_MS,
  shouldSuppressTapAfterMultiTouch,
} from './touchGesture.ts';

test('single-finger tap is not suppressed', () => {
  const res = advanceMultiTouchOnPointerEnd(
    { hadMultiTouch: false, lastMultiTouchEndMs: 0 },
    0,
    1000
  );
  assert.equal(res.suppressTap, false);
  assert.equal(res.hadMultiTouch, false);
  assert.equal(res.lastMultiTouchEndMs, 0);
});

test('lifting first and second fingers of a pinch gesture suppresses BOTH releases', () => {
  // Finger 1 lifts (1 finger remains on screen)
  const lift1 = advanceMultiTouchOnPointerEnd(
    { hadMultiTouch: true, lastMultiTouchEndMs: 0 },
    1,
    1000
  );
  assert.equal(lift1.suppressTap, true);
  assert.equal(lift1.hadMultiTouch, true);

  // Finger 2 lifts 120ms later (0 fingers remain) — MUST STILL suppress!
  const lift2 = advanceMultiTouchOnPointerEnd(
    { hadMultiTouch: lift1.hadMultiTouch, lastMultiTouchEndMs: lift1.lastMultiTouchEndMs },
    0,
    1120
  );
  assert.equal(lift2.suppressTap, true);
  assert.equal(lift2.hadMultiTouch, false);
  assert.equal(lift2.lastMultiTouchEndMs, 1120);

  // Synthetic trailing click 80ms later — suppressed!
  const trailing = advanceMultiTouchOnPointerEnd(
    { hadMultiTouch: lift2.hadMultiTouch, lastMultiTouchEndMs: lift2.lastMultiTouchEndMs },
    0,
    1200
  );
  assert.equal(trailing.suppressTap, true);

  // Clean deliberate tap after suppress window expires — allowed!
  const cleanTap = advanceMultiTouchOnPointerEnd(
    { hadMultiTouch: lift2.hadMultiTouch, lastMultiTouchEndMs: lift2.lastMultiTouchEndMs },
    0,
    1120 + MULTI_TOUCH_SUPPRESS_MS + 20
  );
  assert.equal(cleanTap.suppressTap, false);
});

test('shouldSuppressTapAfterMultiTouch respects active pointer count and cooldown window', () => {
  assert.equal(
    shouldSuppressTapAfterMultiTouch(
      { hadMultiTouch: false, activePointerCount: 1, lastMultiTouchEndMs: 0 },
      500
    ),
    true
  );
  assert.equal(
    shouldSuppressTapAfterMultiTouch(
      { hadMultiTouch: false, activePointerCount: 0, lastMultiTouchEndMs: 1000 },
      1200
    ),
    true
  );
  assert.equal(
    shouldSuppressTapAfterMultiTouch(
      { hadMultiTouch: false, activePointerCount: 0, lastMultiTouchEndMs: 1000 },
      1500
    ),
    false
  );
});

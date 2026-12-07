// Musical time, as both the rig and the rehearsal preview count it: every
// step and phase derived from one continuous beat position, so nothing
// accumulates and nothing can drift.

import test from 'node:test';
import assert from 'node:assert';
import { anchorStep, stepAt, hitPhase, fadePhase, motionAdvance } from '../../src/shared/beat-clock.ts';

const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// A scene is placed on a downbeat and fires a frame after it: it must start on
// step 0 of that beat, not wait a whole step for the next one.
test('a pattern anchored a little late still starts on step 0 of its beat', () => {
  const anchor = anchorStep(8.02, 2);
  assert.strictEqual(anchor, 16);
  assert.strictEqual(stepAt(8.02, anchor, 2), 0);
  assert.strictEqual(stepAt(8.49, anchor, 2), 0);
  assert.strictEqual(stepAt(8.5, anchor, 2), 1, 'the next eighth');
  // Fired a hair early: nothing negative, it simply waits for the grid.
  assert.strictEqual(stepAt(7.99, anchorStep(7.99, 1), 1), 0);
});

test('float noise does not cost a step', () => {
  assert.strictEqual(stepAt(1 / 3 * 3, 0, 1), 1);
  assert.strictEqual(stepAt(0.1 * 3, 0, 10), 3);
});

test('the hit decays across each step and the fade breathes over eight beats', () => {
  assert.ok(close(hitPhase(4.25, 1), 0.25));
  assert.ok(close(hitPhase(4.25, 2), 0.5));
  assert.strictEqual(hitPhase(4, 1), 0, 'a fresh hit at the top of the step');
  assert.strictEqual(fadePhase(8, 8, 1), 0, 'starts from its trough at the anchor');
  assert.ok(close(fadePhase(12, 8, 1), 0.5));
  assert.ok(close(fadePhase(6, 8, 1), 0.75), 'before the anchor wraps rather than going negative');
});

test('motion is counted in beats: eight per crossing when still, two when driving', () => {
  assert.ok(close(motionAdvance(8, 0), 1));
  assert.ok(close(motionAdvance(2, 1), 1));
  assert.strictEqual(motionAdvance(-1, 0.5), 0, 'time never runs the sweep backwards');
});

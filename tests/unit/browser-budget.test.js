import test from 'node:test';
import assert from 'node:assert/strict';
import { frameBudget } from '../e2e/browser-budget.js';

const report = (draws, timings) => ({ counts: draws === null ? {} : { 'scene.draws': draws }, timings, capabilities: { longtask: true } });
const submit = (count, max) => ({ 'scene.renderSubmit': { count, max } });

test('a window whose draws were all timed within the budget passes', () => {
  assert.deepEqual(frameBudget(report(10, submit(10, 12))), { ok: true, failures: [] });
});

test('draws without a render submission time fail: a missing measurement is not a fast one', () => {
  assert.deepEqual(frameBudget(report(10, {})), { ok: false, failures: ['render submission was timed for 0 of 10 draws'] });
  assert.deepEqual(frameBudget(report(10, submit(4, 12))), { ok: false, failures: ['render submission was timed for 4 of 10 draws'] });
  assert.deepEqual(frameBudget(report(10, submit(10, undefined))), { ok: false, failures: ['render submission has no longest time'] });
});

test('no draws, no long-task observer and a slow submission fail', () => {
  assert.deepEqual(frameBudget(report(null, {})), { ok: false, failures: ['no actual scene draws observed'] });
  assert.deepEqual(frameBudget({ ...report(10, submit(10, 1)), capabilities: { longtask: false } }), { ok: false, failures: ['long-task observation unavailable'] });
  assert.deepEqual(frameBudget(report(10, submit(10, 200))), { ok: false, failures: ['render submission exceeds budget'] });
  assert.deepEqual(frameBudget(report(2, { ...submit(2, 1), 'longtask.duration': { count: 2, mean: 170 } })),
    { ok: false, failures: ['long-task time per frame 170 ms reaches 170 ms'] });
});

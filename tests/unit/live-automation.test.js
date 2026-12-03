import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveAutomation, automationValue } from '../../src/server/live-automation.ts';

const close = (actual, expected, eps = 1e-9) => assert.ok(Math.abs(actual - expected) < eps, `${actual} ≉ ${expected}`);

test('the automation timer draws each shape from the value it started at', () => {
  const a = (mode, extra = {}) => ({ mode, period: 8, min: 0, max: 100, growing: true, ...extra });
  // The shapes, from the current value 25, rising.
  const triangle = [0, 4, 8, 12].map((e) => automationValue(a('triangle'), 25, e));
  assert.deepEqual(triangle.map((v) => Math.round(v * 1e9) / 1e9), [25, 75, 75, 25]);
  const sine = [0, 2, 4, 6, 8].map((e) => automationValue(a('sine'), 25, e));
  [25, 93.30127018922194, 75, 6.698729810778069, 25].forEach((v, i) => close(sine[i], v));
  const saw = [0, 4, 8].map((e) => automationValue(a('sawtooth'), 25, e));
  [25, 75, 25].forEach((v, i) => close(saw[i], v));
  // Falling: the triangle goes down first, the saw down and round.
  close(automationValue(a('triangle', { growing: false }), 25, 2), 0);
  close(automationValue(a('triangle', { growing: false }), 25, 4), 25);
  close(automationValue(a('sawtooth', { growing: false }), 25, 2), 0, 1e-9);
  close(automationValue(a('sawtooth', { growing: false }), 25, 3), 87.5);
  close(automationValue(a('sine', { growing: false }), 25, 4), 75);
  // Target: from the value there to the target over one period, then held.
  const target = { mode: 'target', period: 4, min: 0, max: 255, growing: true, target: 85 };
  assert.deepEqual([0, 2, 4, 9].map((e) => automationValue(target, 25, e)), [25, 55, 85, 85]);
  // A value outside the range starts from its edge; equal bounds hold one finite value.
  close(automationValue(a('triangle'), 300, 0), 100);
  assert.equal(automationValue(a('sine', { min: 40, max: 40 }), 25, 3), 40);
  assert.equal(automationValue(a('none'), 25, 3), null);
});

const running = (over = {}) => ({ bpm: 120, masterDimmer: 100, running: true, masterBlackout: false, armed: false, ...over });

test('an automation is taken with whole periods of 1 to 512 and values inside what it moves, and refused otherwise', () => {
  const live = new LiveAutomation(() => running(), () => {});
  const sine = { mode: 'sine', period: 8, min: 0, max: 100, growing: true };
  const refused = (axis, settings) => {
    assert.throws(() => live.start(axis, settings), { status: 400 }, JSON.stringify(settings));
    assert.equal(live.status()[axis], null, 'a refused automation starts nothing');
  };
  for (const period of [1, 512]) {
    live.start('brightness', { ...sine, period });
    assert.equal(live.status().brightness.period, period);
    live.stop();
  }
  for (const period of [0, 513, 2.5]) refused('brightness', { ...sine, period });
  refused('brightness', { ...sine, max: 300 });
  refused('brightness', { ...sine, min: 200, max: 100 });
  refused('brightness', { ...sine, mode: 'target' });
  refused('brightness', { ...sine, colour: 'red' });
  refused('tempo', { ...sine, min: 0 });
  refused('tempo', { ...sine, min: 100, max: 140, mode: 'target', target: 10 });
  live.start('tempo', { ...sine, min: 100, max: 140 });
  assert.deepEqual(live.status().tempo, { ...sine, min: 100, max: 140 });
  live.start('brightness', { ...sine, mode: 'target', target: 85 });
  assert.equal(live.status().brightness.target, 85);
  // Mode none, or nothing, ends the axis.
  live.start('tempo', { ...sine, min: 100, max: 140, mode: 'none' });
  live.start('brightness', null);
  assert.deepEqual(live.status(), { tempo: null, brightness: null });
  assert.throws(() => live.start('colour', sine), { status: 400 });
});

test('live automation follows seconds and musical beats independently, finishes targets and cancels manual axes', () => {
  const state = running({ masterDimmer: 0 });
  let now = 0;
  const live = new LiveAutomation(() => state, (patch) => Object.assign(state, patch), () => now);
  const target = { mode: 'target', period: 4, min: 20, max: 180, growing: true, target: 180 };
  live.start('tempo', target);
  live.start('brightness', { ...target, min: 0, max: 255, target: 255 });
  live.frame({ beatPos: 0, bpm: 120, epoch: 1, source: 'tap' });
  now = 2000; live.frame({ beatPos: 1, bpm: 120, epoch: 1, source: 'tap' });
  assert.equal(state.bpm, 150);
  assert.equal(state.masterDimmer, 64);
  live.frame({ beatPos: 50, bpm: 150, epoch: 2, source: 'live' });
  assert.equal(state.masterDimmer, 64, 'clock discontinuities cannot complete a fade');
  live.handEdit({ bpm: true, masterDimmer: false });
  assert.equal(live.status().tempo, null);
  now = 4000; live.frame({ beatPos: 53, bpm: 150, epoch: 2, source: 'live' });
  assert.equal(state.masterDimmer, 255);
  assert.equal(live.status().brightness, null);
  assert.equal(state.bpm, 150);
});

test('a clock that steps back a hair and on again is not counted twice, and a tempo change keeps the phase', () => {
  const state = running({ masterDimmer: 25 });
  const live = new LiveAutomation(() => state, (patch) => Object.assign(state, patch), () => 0);
  live.start('brightness', { mode: 'sine', period: 8, min: 0, max: 100, growing: true });
  const at = (beatPos, bpm = 120) => { live.frame({ beatPos, bpm, epoch: 1, source: 'tap' }); return state.masterDimmer; };
  at(100);
  assert.deepEqual([102, 104, 106, 108].map((beat) => at(beat)), [93, 75, 7, 25]);
  at(107.8);
  assert.equal(at(108), 25);
  assert.equal(at(110, 90), 93);
});

test('live automation does not survive a disarm or a stop, and does not start or revive under Blackout', () => {
  const state = running({ armed: true });
  const live = new LiveAutomation(() => state, (patch) => Object.assign(state, patch));
  const cycle = { mode: 'sine', period: 4, min: 0, max: 255, growing: true };
  const reading = { beatPos: 0, bpm: 120, epoch: 0, source: 'tap' };
  live.start('brightness', cycle); state.armed = false; live.frame(reading);
  assert.equal(live.status().brightness, null);
  live.start('brightness', cycle); state.masterBlackout = true; live.frame(reading);
  assert.equal(live.status().brightness, null);
  assert.throws(() => live.start('brightness', cycle), { status: 409 });
  state.masterBlackout = false; live.start('brightness', cycle);
  state.running = false; live.frame(reading);
  assert.equal(live.status().brightness, null);
  assert.throws(() => live.start('brightness', cycle), { status: 409 });
  assert.equal(state.masterDimmer, 100);
});

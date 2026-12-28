import test from 'node:test';
import assert from 'node:assert/strict';
import '../helpers/api.js';
import '../../src/shared/effects/index.ts';
import { buildRoom } from '../../src/shared/room.ts';
import { validateSpec } from '../../src/shared/effects/registry.ts';
import { EffectStepper } from '../../src/shared/effects/stepper.ts';
import { renderEffect } from '../../src/shared/effects/render.ts';
import { HD_MASTER_DEFAULTS } from '../../src/shared/effects/types.ts';
import { maximumFlashHz, hardwareOf } from '../../src/shared/hardware.ts';
import { createTicker, FRAME_MS } from '../../src/server/frame-clock.ts';
import { FrameBarrier, AcknowledgementTimeout } from '../../src/server/frame-barrier.ts';

const room = buildRoom(4, i => i / 3, () => 0.5, () => 0.5, null, [false, false, false, true]);
function strobe(startedAtMs, flashesPerSecond, selection, hueStrobe) {
  const stepper = new EffectStepper(), seed = [1, 2, 3, 4];
  const spec = validateSpec({ kind: 'strobe', palette: ['#FF0000'],
    params: { clock: 'wall', flashesPerSecond, selection, density: 0.25, continueBetween: false } });
  const voice = { id: 'flash', spec, seed, anchorBeat: 0, startedAtMs, targets: null };
  return nowMs => {
    const out = [];
    renderEffect(voice, { nowMs, dtMs: FRAME_MS, beatPos: nowMs / 500, bpm: 120, anchorBeat: 0,
      lookPalette: [], paletteOverride: null, audio: null, audioMode: 'tempo', master: HD_MASTER_DEFAULTS,
      seed, acknowledged: true, hueStrobe }, room, stepper, out);
    return Array.from({ length: room.n }, (_, i) => (out[i]?.level ?? 0) > 0.3);
  };
}

test('launching between frames does not spend the first lamp on a past pulse', () => {
  for (const rate of [2, 5, 10, 20]) {
    const first = start => {
      const sample = strobe(start, rate, 'step', 'pulse');
      for (let k = 0; k < 10; k++) {
        const lamp = sample(k === 0 ? start : k * FRAME_MS).indexOf(true);
        if (lamp >= 0) return lamp;
      }
      assert.fail('no first lamp at ' + start);
    };
    const onTime = first(0);
    for (let offset = 1; offset < FRAME_MS; offset++) assert.equal(first(offset), onTime);
  }
});

test('the configured 20 Hz flash rate keeps dark frames between rises on the mixed rig', () => {
  const settings = { technologies: { hue: { maxFlashHz: 20 } }, products: {} };
  const outputs = ['dmx', 'ddp', 'openrgb', 'hue'];
  for (const protocol of outputs) {
    const fixture = { output: { protocol } };
    assert.equal(maximumFlashHz(hardwareOf(fixture, null)), protocol === 'hue' ? 5 : 20);
    assert.equal(maximumFlashHz(hardwareOf(fixture, null, settings)), 20);
  }
  const sample = strobe(0, 20, 'all', 'flash');
  const frames = Array.from({ length: 44 }, (_, i) => sample(i * FRAME_MS));
  for (const [i, name] of outputs.entries()) {
    const rises = frames.filter((frame, j) => frame[i] && !frames[j - 1]?.[i]);
    assert.equal(rises.length, 20, name);
  }
});

test('an early timer waits, and a stall skips obsolete frames without shifting the clock', t => {
  let now = 0;
  const ticks = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ticker = createTicker({ now: () => now, onTick: due => ticks.push(due), periodMs: 20 });
  ticker.start();
  try {
    t.mock.timers.tick(1);
    now = 17;
    t.mock.timers.tick(20);
    assert.deepEqual(ticks, [0]);
    now = 20;
    t.mock.timers.tick(3);
    now = 147;
    t.mock.timers.tick(20);
    assert.deepEqual(ticks, [0, 20, 140]);
    assert.equal(ticker.stats.summary().skippedFramesTotal, 5);
  } finally { ticker.stop(); }
});

test('only the current frame can clear a timed-out control request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const barrier = new FrameBarrier();
  const waiting = barrier.wait();
  t.mock.timers.tick(2000);
  const timeout = await waiting.catch(error => error);
  assert.ok(timeout instanceof AcknowledgementTimeout);
  const next = barrier.wait();
  assert.equal(barrier.acknowledge(1), false);
  assert.equal(barrier.applied, 0);
  assert.ok(barrier.acknowledge(2));
  await Promise.all([timeout.applied, next]);
});

test('a steady worker frame stays intact for preview readers during the next render', { timeout: 20000 }, async t => {
  const { startEngine, stopEngine, waitForEngineReady, awaitFrameApplied, engineStatus } = await import('../../src/server/engine.ts');
  const { BUILTIN_PROFILE_ID } = await import('../../src/server/profiles.ts');
  const { state, getDmxSnapshot } = await import('../../src/server/state.ts');
  const { applyPatch } = await import('../../src/server/patch.ts');
  const { control } = await import('../../src/server/control.ts');
  state.artnet.enabled = false;
  state.fixtures = Array.from({ length: 40 }, (_, i) => ({
    id: i + 1, profileId: BUILTIN_PROFILE_ID, label: 'PAR', universe: 0, address: 1 + i * 12, maxBrightness: 255,
  }));
  control.playing = true;
  applyPatch({ running: true, pattern: 'solid', colorA: 0, masterDimmer: 255 });
  startEngine({ thread: 'worker' });
  t.after(stopEngine);
  await waitForEngineReady();
  await awaitFrameApplied();
  const expected = getDmxSnapshot()[0];
  assert.ok(expected.length >= 480 && expected.some(Boolean));
  for (let i = 0; i < 8; i++) {
    const next = awaitFrameApplied();
    for (let j = 0; j < 20; j++) assert.deepEqual(getDmxSnapshot()[0], expected);
    await next;
  }
  assert.equal(engineStatus().thread, 'worker');
});

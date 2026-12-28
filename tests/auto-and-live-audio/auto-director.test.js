import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from '../helpers/api.js';
import { runtimeRig } from '../helpers/runtime-rig.js';
import LiveDirector from '../../src/show/live-director.ts';
import { SPATIAL_AUTO_PATTERNS, MEASURED_LOOKS, automaticPattern, pickPattern } from '../../src/show/look.ts';
import { LookCoverage, measureLookCoverage } from '../../src/server/look-coverage.ts';
import { COLOR_PRESETS, PATTERNS } from '../../src/server/presets.ts';
import { V2_PRESETS } from '../../src/shared/effects/v2/presets.ts';
import { requiresAcknowledgement } from '../../src/shared/effects/registry.ts';
import { presetById } from '../../src/shared/effects/catalogue.ts';
import { effectRoom, voiceLayout } from '../../src/shared/effects/layer.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { buildUnitSpace } from '../../src/shared/space.ts';
import { roomSceneSchema } from '../../src/shared/room-scene.ts';
import { createRenderer } from '../../src/server/renderer.ts';
import { safety } from '../../src/server/safety.ts';
import LiveInput, { LOCK_HOLD_MS } from '../../src/live-input.ts';
import { configureControls } from '../../src/server/control-runtime.ts';
import { startEngine, stopEngine } from '../../src/server/engine.ts';

const ALL_PATTERNS = [...PATTERNS, ...SPATIAL_AUTO_PATTERNS];
const ALL_SPATIAL_IDS = new Set(SPATIAL_AUTO_PATTERNS.map((p) => p.id));
const COLOUR_KEYS = ['colorA', 'colorB', 'colorC', 'colorD'];
const SATURATED_NO_AMBER = new Set([0, 2, 3, 4, 5, 6, 7, 8]);

function makeReading(overrides = {}) {
  const { bands, ...rest } = overrides;
  return {
    t: 1,
    captured: 1,
    beat: 1,
    bpm: 128,
    phase: 0,
    locked: true,
    energy: 0.75,
    onset: 0.4,
    flux: 0.3,
    rms: 0.4,
    tension: 0.3,
    generation: 1,
    bands: { sub: 0.7, bass: 0.7, lowmid: 0.4, mid: 0.4, presence: 0.4, high: 0.4, air: 0.4, ...bands },
    ...rest,
  };
}

function makeFakeClock(start = 1000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, due: now + ms, ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    pending() {
      return [...timers.values()];
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers) {
          if (entry.due <= target && (!earliest || entry.due < earliest.entry.due)) {
            earliest = { id, entry };
          }
        }
        if (!earliest) break;
        now = earliest.entry.due;
        timers.delete(earliest.id);
        earliest.entry.fn();
      }
      now = target;
    },
    setNow(t) {
      now = t;
    },
  };
}

function compactMixedRig(cols, rows) {
  const count = cols * rows;
  const profiles = new Map([
    ['panel', {
      id: 'panel', name: 'panel', channelCount: count * 3, channelMap: {},
      cells: Array.from({ length: count }, (_, i) => ({
        channelMap: { red: i * 3, green: i * 3 + 1, blue: i * 3 + 2 },
      })),
      grid: { columns: cols, rows },
    }],
    ['lamp', { id: 'lamp', name: 'lamp', channelCount: 3, channelMap: { red: 0, green: 1, blue: 2 } }],
  ]);
  const fixtures = [{
    id: 1, profileId: 'panel', universe: 0, address: 1, maxBrightness: 255, override: null, group: null, hue: false,
    output: { protocol: 'ddp' }, position: { x: 95, y: 5, height: 95 },
    geometry: {
      length: 10, angle: 0,
      points: Array.from({ length: count }, (_, i) => ({
        x: (i % cols - (cols - 1) / 2) * 0.2,
        y: 0,
        height: ((rows - 1) / 2 - Math.floor(i / cols)) * 0.2,
      })),
    },
  }];
  for (let i = 0; i < 9; i++) {
    const theta = (i / 9) * Math.PI * 2;
    fixtures.push({
      id: i + 2, profileId: 'lamp', universe: 10 + i, address: 1, maxBrightness: 255, override: null, group: null,
      hue: true, output: { protocol: 'hue' },
      position: { x: 40 + 20 * Math.cos(theta), y: 55 + 20 * Math.sin(theta), height: 10 },
    });
  }
  const room = roomSceneSchema.parse({
    version: 1, name: 'Compact mixed room', bounds: { width: 6, depth: 5, height: 3 }, bindings: [],
    anchors: [
      { id: 'speakerLeft', position: { x: -2, y: 0.5, z: -2 } },
      { id: 'speakerRight', position: { x: 2, y: 0.5, z: -2 } },
    ],
    listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
  });
  const rig = buildRig(fixtures, (f) => profiles.get(f.profileId));
  return { rig, space: buildUnitSpace(rig, room) };
}

function makeFrameStore() {
  const buffers = new Map();
  return {
    buffers,
    sync(universes) { for (const u of universes) if (!buffers.has(u)) buffers.set(u, new Uint8Array(512)); },
    clearAll() { for (const buf of buffers.values()) buf.fill(0); },
    getBuffer(u) {
      if (!buffers.has(u)) buffers.set(u, new Uint8Array(512));
      return buffers.get(u);
    },
  };
}

function totalLitBytes(store) {
  let sum = 0;
  for (const buf of store.buffers.values()) {
    for (let i = 0; i < buf.length; i++) sum += buf[i];
  }
  return sum;
}

describe('auto-and-live-audio', () => {
  it('rule: every Auto-eligible spatial look is reachable by the selector', () => {
    const expected = new Set(
      V2_PRESETS
        .filter((p) => !p.id.endsWith('.2d') && p.spec.kind !== 'v2.neural' && !requiresAcknowledgement(p.spec))
        .map((p) => p.id),
    );
    assert.deepEqual(new Set(SPATIAL_AUTO_PATTERNS.map((p) => p.id)), expected);
    assert.deepEqual(MEASURED_LOOKS, expected);

    const available = new Set([...ALL_PATTERNS.map((p) => p.id), ...V2_PRESETS.map((p) => p.id)]);
    const moods = [
      { character: { kick: 0.1, bassline: 0.1, vocal: 0.1, hats: 0.1, texture: 0.1, energy: 0.15, pulse: 0.2 }, drive: 0.2 },
      { character: { kick: 0.1, bassline: 0.1, vocal: 0.9, hats: 0.2, texture: 0.2, energy: 0.7, pulse: 0.6 }, drive: 0.7 },
      { character: { kick: 0.1, bassline: 0.1, vocal: 0.9, hats: 0.2, texture: 0.2, energy: 0.35, pulse: 0.25 }, drive: 0.3 },
      { character: { kick: 0.9, bassline: 0.9, vocal: 0.1, hats: 0.3, texture: 0.2, energy: 0.85, pulse: 0.8 }, drive: 0.85 },
      { character: { kick: 0.8, bassline: 0.8, vocal: 0.1, hats: 0.3, texture: 0.2, energy: 0.6, pulse: 0.65 }, drive: 0.6 },
      { character: { kick: 0.1, bassline: 0.1, vocal: 0.1, hats: 0.8, texture: 0.9, energy: 0.55, pulse: 0.35 }, drive: 0.5 },
      { character: { kick: 0.3, bassline: 0.3, vocal: 0.2, hats: 0.2, texture: 0.2, energy: 0.5, pulse: 0.4 }, drive: 0.5 },
    ];
    const reached = new Set();
    for (const { character, drive } of moods) {
      for (const dance of [0.2, 0.45, 0.8]) {
        for (const pixels of [false, true]) {
          for (let seed = 0; seed < 32; seed++) {
            const picked = pickPattern({ character, available, seed, drive, dance, pixels, usable: expected, reactive: true });
            reached.add(picked);
            assert.ok(automaticPattern(picked, expected), `ineligible look returned: ${picked}`);
          }
        }
      }
    }

    const unreachable = [...expected].filter((id) => !reached.has(id));
    assert.deepEqual(unreachable, [], `unreachable Auto-eligible looks: ${unreachable.join(', ')}`);
    assert.equal(reached.has('v2.neural'), false);
    assert.equal(reached.has('v2.neuralDistance'), false);
    assert.equal(reached.has('v2.scatterStrobe'), false);
    assert.equal(reached.has('v2.frequencyBurst'), false);
  });

  it('LookCoverage weights fixtures equally and excludes sparse looks', async () => {
    const small = compactMixedRig(2, 2);
    const big = compactMixedRig(8, 8);
    const noPause = () => Promise.resolve();
    const resSmall = await measureLookCoverage(effectRoom(voiceLayout(small.rig), small.space), () => false, noPause);
    const resBig = await measureLookCoverage(effectRoom(voiceLayout(big.rig), big.space), () => false, noPause);

    // Growing the corner panel from 4 to 64 cells must not outweigh the 9 floor lamps.
    assert.ok(resBig.litShare.get('v2.fire') > 0.8, `expected floor lamps to dominate v2.fire, got ${resBig.litShare.get('v2.fire')}`);
    assert.ok(Math.abs(resBig.litShare.get('v2.fire') - resSmall.litShare.get('v2.fire')) < 0.05);
    assert.ok(Math.abs(resBig.litShare.get('v2.nearFar') - resSmall.litShare.get('v2.nearFar')) < 0.05);

    assert.equal(resBig.eligible.has('v2.lightOrbs'), false, 'sparse look (<10% avg lit) must be excluded');
    assert.ok(resBig.litShare.get('v2.lightOrbs') < 0.1);
    assert.equal(resBig.eligible.has('v2.fireworks'), false, 'look with >4-beat dark gap must be excluded');
    assert.ok(resBig.darkBeats.get('v2.fireworks') > 4);
    for (const fullRig of ['v2.wash', 'v2.bigRoomWave', 'v2.fire', 'v2.nearFar']) {
      assert.equal(resBig.eligible.has(fullRig), true, `full-rig look ${fullRig} must stay eligible`);
    }

    for (const [id, share] of resBig.litShare) {
      const dark = resBig.darkBeats.get(id);
      assert.equal(resBig.eligible.has(id), share >= 0.1 && dark <= 4, `eligibility mismatch for ${id}`);
    }

    let notifications = 0;
    const coverage = new LookCoverage(() => { notifications++; });
    assert.equal(coverage.forRig(big.rig, big.space).size, 0);
    coverage.want(true);
    await coverage.ready;
    assert.equal(notifications, 1);
    assert.deepEqual(coverage.allowed, resBig.eligible);
  });

  it('Auto toggles isolate Effects, Colours, and Accents independently', () => {
    const runWith = (changes) => {
      const clock = makeFakeClock();
      const patches = [];
      const director = new LiveDirector({
        applyPatch: (p) => patches.push(p),
        patterns: ALL_PATTERNS,
        changes: () => changes,
        pixels: () => true,
        usablePatterns: () => ALL_SPATIAL_IDS,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      });
      director.start();
      for (let i = 0; i < 8; i++) {
        clock.advance(200);
        director.onReading(makeReading({ t: i * 0.2, captured: i * 0.2, energy: 0.85 }));
      }
      for (let b = 0; b < 16; b++) {
        clock.advance(1875);
        director.onEvent({ t: b * 1.875, type: 'BAR', confidence: 0.8, intensity: 0.5, duration: 0 });
      }
      director.onEvent({ t: 31, type: 'TRANSITION', confidence: 0.6, intensity: 0.8, duration: 0, data: { to: 'high' } });
      clock.advance(500);
      director.onEvent({ t: 31.5, type: 'BUILDUP', confidence: 0.6, intensity: 0.7, duration: 2 });
      clock.advance(500);
      director.onEvent({ t: 32, type: 'DROP', confidence: 0.7, intensity: 0.9, duration: 0 });
      clock.advance(5000);
      director.onEvent({ t: 37, type: 'TRANSITION', confidence: 0.6, intensity: 0.4, duration: 0, data: { to: 'low' } });
      clock.advance(5000);
      director.onEvent({ t: 42, type: 'ENERGY_SPIKE', confidence: 0.6, intensity: 0.9, duration: 0 });
      clock.advance(500);
      return patches;
    };

    const hasKey = (patches, key) => patches.some((p) => Object.hasOwn(p, key));
    const hasColour = (patches) => COLOUR_KEYS.some((k) => hasKey(patches, k));

    const noEffects = runWith({ effects: false, colours: true, accents: true });
    assert.equal(hasKey(noEffects, 'pattern'), false);
    assert.equal(hasColour(noEffects), true);
    assert.equal(hasKey(noEffects, 'beatDivision'), true);
    assert.equal(hasKey(noEffects, 'energyOverride'), true);

    const noColours = runWith({ effects: true, colours: false, accents: true });
    assert.equal(hasKey(noColours, 'pattern'), true);
    assert.ok(noColours.some((p) => p.pattern === 'v2.risingWall'));
    assert.equal(hasColour(noColours), false);
    assert.equal(hasKey(noColours, 'beatDivision'), true);
    assert.equal(hasKey(noColours, 'energyOverride'), true);

    const noAccents = runWith({ effects: true, colours: true, accents: false });
    assert.equal(hasKey(noAccents, 'pattern'), true);
    assert.equal(hasColour(noAccents), true);
    assert.equal(hasKey(noAccents, 'beatDivision'), false);
    assert.equal(hasKey(noAccents, 'energyOverride'), false);

    const allOff = runWith({ effects: false, colours: false, accents: false });
    assert.deepEqual(allOff, []);
  });

  it('Auto colour rotation excludes Amber and pale presets', () => {
    const clock = makeFakeClock();
    const seen = new Set();
    const director = new LiveDirector({
      applyPatch: (p) => {
        for (const key of COLOUR_KEYS) {
          if (p[key] !== undefined) seen.add(p[key]);
        }
      },
      patterns: ALL_PATTERNS,
      usablePatterns: () => ALL_SPATIAL_IDS,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    director.start();
    for (let i = 0; i < 40; i++) {
      clock.advance(2000);
      director.onEvent({ t: i * 2, type: 'TRANSITION', confidence: 0.6, intensity: 0.6, duration: 0, data: { to: i % 2 ? 'high' : 'low' } });
    }

    assert.equal(seen.has(1), false, 'Amber (index 1) must never be selected');
    for (const idx of seen) {
      const preset = COLOR_PRESETS[idx];
      assert.ok(preset, `invalid colour index ${idx}`);
      assert.equal(preset.w, 0, `pale/white preset ${preset.name} must never be selected`);
      assert.equal(preset.a, 0, `amber preset ${preset.name} must never be selected`);
      assert.equal(preset.uv, 0, `UV preset ${preset.name} must never be selected`);
      assert.ok(SATURATED_NO_AMBER.has(idx), `unexpected colour index ${idx} (${preset.name})`);
    }
    assert.deepEqual(seen, SATURATED_NO_AMBER, 'rotation must cycle all 8 non-Amber saturated colours');
  });

  it('LiveDirector falls back to presence when air is null at 22.05 kHz', () => {
    const collectPatterns = (presenceLevel) => {
      const clock = makeFakeClock();
      const chosen = [];
      const director = new LiveDirector({
        applyPatch: (p) => { if (p.pattern) chosen.push(p.pattern); },
        patterns: ALL_PATTERNS,
        pixels: () => true,
        usablePatterns: () => ALL_SPATIAL_IDS,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      });
      director.start();
      // Establish band peaks first so later band ratios stay calibrated.
      director.onReading(makeReading({
        t: 0, captured: 0, bpm: 100, locked: false, energy: 1,
        bands: { sub: 1, bass: 1, lowmid: 1, mid: 1, presence: 1, high: 1, air: null },
      }));
      for (let i = 1; i <= 30; i++) {
        clock.advance(100);
        director.onReading(makeReading({
          t: i * 0.1, captured: i * 0.1, bpm: 100, locked: false, energy: 0.5,
          bands: { sub: 0.05, bass: 0.05, lowmid: 0.05, mid: 0.05, presence: presenceLevel, high: 0, air: null },
        }));
      }
      chosen.length = 0;
      for (let i = 0; i < 24; i++) {
        clock.advance(2000);
        director.onEvent({ t: 5 + i * 2, type: 'TRANSITION', confidence: 0.5, intensity: 0.5, duration: 0, data: { to: 'low' } });
      }
      return new Set(chosen);
    };

    const withPresence = collectPatterns(0.95);
    const withoutPresence = collectPatterns(0);

    // Top-heavy shimmer looks are reached through presence when air is null.
    assert.ok(
      withPresence.has('v2.scatterGrow') || withPresence.has('v2.noise') || withPresence.has('v2.fire'),
      `expected top-heavy shimmer looks via presence fallback, got: ${[...withPresence].join(', ')}`,
    );
    assert.equal(withPresence.has('v2.bigRoomWave'), false);
    assert.equal(withPresence.has('v2.volumeGateWash'), false);
    assert.ok(
      withoutPresence.has('v2.bigRoomWave') || withoutPresence.has('v2.volumeGateWash'),
      `expected fallback to travelling looks with zero top-end, got: ${[...withoutPresence].join(', ')}`,
    );
  });

  it('energy spikes avoid blackouts and drops play varied full-duration accents without safety ack', () => {
    safety.reset();
    assert.equal(safety.acknowledged(), true, 'drops must not require prior safety acknowledgement');

    const clock = makeFakeClock();
    const patches = [];
    const director = new LiveDirector({
      applyPatch: (p) => patches.push({ at: clock.now(), ...p }),
      patterns: ALL_PATTERNS,
      pixels: () => true,
      usablePatterns: () => ALL_SPATIAL_IDS,
      flashes: () => safety.acknowledged(),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    director.start();
    for (let i = 0; i < 12; i++) {
      clock.advance(200);
      director.onReading(makeReading({ t: i * 0.2, captured: i * 0.2, bpm: 128, energy: 0.9, locked: true }));
    }

    // Repeated spikes never black out the rig.
    patches.length = 0;
    for (let i = 0; i < 4; i++) {
      clock.advance(5000);
      director.onEvent({ t: 10 + i * 5, type: 'ENERGY_SPIKE', confidence: 0.6, intensity: 0.9, duration: 0 });
    }
    const spikePatches = patches.filter((p) => Object.hasOwn(p, 'energyOverride') && p.energyOverride !== null);
    assert.equal(spikePatches.length, 4);
    for (const p of spikePatches) {
      assert.equal(p.energyOverride, 'glow');
      assert.notEqual(p.energyOverride, 'kill');
      assert.notEqual(p.masterBlackout, true);
    }

    // Consecutive drops vary their look, hold for a full bar (~1875 ms at 128 BPM), and ignore a +70 ms spike.
    clock.advance(5000);
    const dropLooks = [];
    let firstDropBurst = null;
    for (let i = 0; i < 3; i++) {
      const startAt = clock.now();
      patches.length = 0;
      director.onEvent({ t: 40 + i * 6, type: 'DROP', confidence: 0.7, intensity: 0.95, duration: 0 });
      const lookPatch = patches.find((p) => p.pattern);
      const burstPatch = patches.find((p) => p.energyOverride && p.energyOverride !== null);
      assert.ok(lookPatch, `drop ${i + 1} must set a look`);
      assert.ok(burstPatch, `drop ${i + 1} must trigger a burst accent`);
      assert.equal(burstPatch.energyOverride, 'color-strobe');
      dropLooks.push(lookPatch.pattern);

      if (i === 0) {
        firstDropBurst = { lookPatch, burstPatch };
        const [timer] = clock.pending();
        assert.ok(timer, 'drop burst must schedule a full-window timer');
        assert.equal(timer.ms, 1875, 'drop burst at 128 BPM must last one full bar (1875 ms)');
        clock.advance(70);
        director.onEvent({ t: 40.07, type: 'ENERGY_SPIKE', confidence: 0.6, intensity: 0.95, duration: 0 });
        assert.equal(clock.pending().length, 1, 'spike 70 ms after drop must not cancel or shorten the drop burst');
        assert.equal(clock.pending()[0].due - startAt, 1875);
      }

      clock.advance(1800);
      assert.equal(patches.some((p) => p.energyOverride === null), false, 'drop burst must still be active before bar ends');
      clock.advance(100);
      assert.equal(patches.some((p) => p.energyOverride === null), true, 'drop burst must clear once bar completes');
      clock.advance(4500);
    }
    assert.equal(new Set(dropLooks).size, 3, `consecutive drops must vary looks, got ${dropLooks.join(', ')}`);

    // Render spike and drop frames on the synthetic rig with no prior safety.acknowledge() call.
    const { profileOf, space, base } = runtimeRig();
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);
    const store = makeFrameStore();
    const reading = { beatPos: 0.05, bpm: 128, epoch: 1, moving: true };

    renderer.frame({
      ...base,
      pattern: 'v2.wash',
      effect: presetById('v2.wash')?.spec ?? null,
      energy: 'glow',
      safety: { acknowledged: safety.acknowledged(), hdFlashIntervalMs: 350 },
    }, reading, 100, store);
    assert.ok(totalLitBytes(store) > 0, 'rig must stay actively lit during an energy spike glow');

    renderer.frame({
      ...base,
      pattern: firstDropBurst.lookPatch.pattern,
      effect: presetById(firstDropBurst.lookPatch.pattern)?.spec ?? null,
      colorA: firstDropBurst.lookPatch.colorA,
      colorB: firstDropBurst.lookPatch.colorB,
      colorC: firstDropBurst.lookPatch.colorC,
      colorD: firstDropBurst.lookPatch.colorD,
      energy: firstDropBurst.burstPatch.energyOverride,
      safety: { acknowledged: safety.acknowledged(), hdFlashIntervalMs: 350 },
    }, reading, 140, store);
    assert.ok(totalLitBytes(store) > 0, 'drop accent must render active light without safety acknowledgement');
  });

  it('drops before or during a pause clear cleanly on silence', () => {
    const clock = makeFakeClock();
    let activeEnergy = null;
    const patches = [];
    const director = new LiveDirector({
      applyPatch: (p) => {
        patches.push(p);
        if (Object.hasOwn(p, 'energyOverride')) activeEnergy = p.energyOverride;
      },
      patterns: ALL_PATTERNS,
      usablePatterns: () => ALL_SPATIAL_IDS,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    director.start();
    for (let i = 0; i < 8; i++) {
      clock.advance(200);
      director.onReading(makeReading({ t: i * 0.2, captured: i * 0.2, bpm: 128, energy: 0.9 }));
    }

    director.onEvent({ t: 2, type: 'DROP', confidence: 0.7, intensity: 0.9, duration: 0 });
    assert.equal(activeEnergy, 'color-strobe');
    assert.equal(clock.pending().length, 1);

    clock.advance(50);
    director.onEvent({ t: 2.05, type: 'SILENCE', confidence: 0.9, intensity: 0, duration: 0.4 });
    assert.equal(director.status().silent, true);
    assert.equal(activeEnergy, 'kill');
    assert.equal(clock.pending().length, 0, 'silence must cancel the pending drop burst timer');

    // Advancing past the original burst window must keep the rig dark, never clearing kill.
    clock.advance(5000);
    assert.equal(activeEnergy, 'kill');

    // A late drop arriving during silence must also be ignored.
    const countBeforeLateDrop = patches.length;
    director.onEvent({ t: 7.05, type: 'DROP', confidence: 0.6, intensity: 0.8, duration: 0 });
    assert.equal(patches.length, countBeforeLateDrop);
    assert.equal(activeEnergy, 'kill');

    director.onEvent({ t: 8, type: 'SOUND', confidence: 0.9, intensity: 0.6, duration: 0 });
    assert.equal(director.status().silent, false);
    assert.equal(activeEnergy, null);
  });

  it('losing tempo lock decays back to flowing looks', () => {
    const clock = makeFakeClock();
    const chosen = [];
    const director = new LiveDirector({
      applyPatch: (p) => { if (p.pattern) chosen.push(p.pattern); },
      patterns: ALL_PATTERNS,
      pixels: () => true,
      usablePatterns: () => ALL_SPATIAL_IDS,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const liveInput = new LiveInput({ now: clock.now, spawner: () => { throw new Error('unused'); } });
    director.start();

    for (let i = 0; i < 30; i++) {
      clock.advance(100);
      const t = i * 0.1;
      const reading = makeReading({ t, captured: t, bpm: 128, locked: true, energy: 0.75 });
      liveInput.handleLine(JSON.stringify({ type: 'state', ...reading }));
      director.onReading(reading);
    }
    assert.ok(liveInput.getBeatReading() !== null, 'beat reading must be available while locked');

    chosen.length = 0;
    for (let i = 0; i < 12; i++) {
      clock.advance(100);
      director.onReading(makeReading({ t: 3 + i * 0.1, captured: 3 + i * 0.1, bpm: 128, locked: true, energy: 0.75 }));
      director.onEvent({ t: 3 + i * 0.1, type: 'TRANSITION', confidence: 0.6, intensity: 0.7, duration: 0, data: { to: 'low' } });
    }
    const lockedLooks = new Set(chosen);
    const flowyOnly = new Set(['v2.wash', 'v2.breathe', 'v2.grooveWave', 'v2.doubleWave', 'v2.bigRoomWave', 'v2.noise', 'v2.fire', 'v2.scatterGrow']);
    const rhythmicLooks = new Set([
      'v2.chase', 'v2.surround', 'v2.beacon', 'v2.pathRunner', 'v2.swagger',
      'v2.surroundAnswer', 'v2.nearFar', 'v2.zones', 'v2.rotation', 'v2.swirl', 'v2.vortex',
      'v2.impact', 'v2.speakerShockwave', 'v2.risingWall', 'v2.fallingWall',
    ]);
    assert.ok([...lockedLooks].some((id) => rhythmicLooks.has(id)), `expected rhythmic looks while locked, got ${[...lockedLooks].join(', ')}`);
    assert.equal([...lockedLooks].some((id) => flowyOnly.has(id)), false, 'locked beat must not pick flowy-only looks');

    // Feed beatless readings past LOCK_HOLD_MS so tempo lock expires.
    const steps = Math.ceil((LOCK_HOLD_MS + 1000) / 100);
    for (let i = 0; i < steps; i++) {
      clock.advance(100);
      const t = 5 + i * 0.1;
      const reading = makeReading({
        t, captured: t, bpm: 0, locked: false, energy: 0.5,
        bands: { sub: 0.3, bass: 0.3, lowmid: 0.3, mid: 0.3, presence: 0.3, high: 0.3, air: null },
      });
      liveInput.handleLine(JSON.stringify({ type: 'state', ...reading }));
      director.onReading(reading);
    }
    assert.equal(liveInput.getBeatReading(), null, 'beat reading must clear after LOCK_HOLD_MS without lock');

    chosen.length = 0;
    for (let i = 0; i < 16; i++) {
      clock.advance(100);
      director.onReading(makeReading({
        t: 11 + i * 0.1, captured: 11 + i * 0.1, bpm: 0, locked: false, energy: 0.5,
        bands: { sub: 0.3, bass: 0.3, lowmid: 0.3, mid: 0.3, presence: 0.3, high: 0.3, air: null },
      }));
      director.onEvent({ t: 11 + i * 0.1, type: 'TRANSITION', confidence: 0.5, intensity: 0.5, duration: 0, data: { to: 'low' } });
    }
    const unlockedLooks = new Set(chosen);
    assert.equal(
      [...unlockedLooks].some((id) => rhythmicLooks.has(id)),
      false,
      `beatless audio must clear rhythmic looks, got ${[...unlockedLooks].join(', ')}`,
    );
    assert.ok(
      [...unlockedLooks].some((id) => flowyOnly.has(id)),
      `beatless audio must decay back to flowing looks, got ${[...unlockedLooks].join(', ')}`,
    );
  });

  it('manual look pick holds for 30 seconds then transitions on the next bar', () => {
    const clock = makeFakeClock(1000);
    const patches = [];
    const director = new LiveDirector({
      applyPatch: (p) => patches.push({ at: clock.now(), ...p }),
      patterns: ALL_PATTERNS,
      usablePatterns: () => ALL_SPATIAL_IDS,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    director.start();
    director.onReading(makeReading({ t: 1, captured: 1, bpm: 120, locked: true, energy: 0.8 }));

    clock.setNow(2000);
    patches.length = 0;
    director.hold();
    assert.equal(director.status().holding, true);

    // Throughout 30 s, bars, transitions, buildups, and drops must not overwrite the manual look.
    for (let elapsed = 2000; elapsed <= 28000; elapsed += 2000) {
      clock.setNow(2000 + elapsed);
      director.onEvent({ t: elapsed / 1000, type: 'BAR', confidence: 0.8, intensity: 0.5, duration: 0 });
    }
    clock.setNow(31000);
    director.onEvent({ t: 31, type: 'TRANSITION', confidence: 0.7, intensity: 0.8, duration: 0, data: { to: 'high' } });
    director.onEvent({ t: 31.2, type: 'BUILDUP', confidence: 0.6, intensity: 0.7, duration: 2 });
    director.onEvent({ t: 31.5, type: 'DROP', confidence: 0.7, intensity: 0.9, duration: 0 });
    clock.setNow(31999);
    director.onEvent({ t: 31.999, type: 'BAR', confidence: 0.8, intensity: 0.5, duration: 0 });

    const lookPatchesDuringHold = patches.filter((p) => p.pattern || COLOUR_KEYS.some((k) => p[k] !== undefined));
    assert.deepEqual(lookPatchesDuringHold, [], 'manual look must hold unchanged for the full 30 seconds');
    assert.equal(patches.some((p) => p.energyOverride === 'color-strobe'), true, 'accents keep playing during hold');
    assert.equal(director.status().holding, true);

    // Passing 30 s alone waits for the next bar boundary before handing back.
    clock.setNow(32500);
    director.onReading(makeReading({ t: 32.5, captured: 32.5, bpm: 120, locked: true, energy: 0.8 }));
    assert.equal(director.status().holding, true);
    assert.equal(patches.some((p) => p.pattern), false);

    director.onEvent({ t: 32.5, type: 'BAR', confidence: 0.8, intensity: 0.5, duration: 0 });
    const handback = patches.find((p) => p.pattern);
    assert.ok(handback, 'first bar after 30 s must hand back to automatic look selection');
    assert.equal(handback.at, 32500);
    assert.equal(handback.fadeMs, 1000);
    assert.equal(director.status().holding, false);
  });

  it('Auto refuses start or switch via POST /api/control without listening live audio input', async (t) => {
    const liveInput = new LiveInput({ spawner: () => { throw new Error('unused'); } });
    const api = await startApi(t, { liveInput });
    startEngine({ thread: 'main' });
    configureControls({ integrations: api.integrations, applier: api.applier }, () => {});
    t.after(async () => {
      liveInput.stop();
      await stopEngine();
    });

    const initial = await api.call('GET', '/api/control');
    assert.equal(initial.status, 200);
    const { session, revision } = initial.body.control;

    const refusedStart = await api.call('POST', '/api/control', {
      version: 1, session, revision, action: 'start', programme: 'auto',
    });
    assert.equal(refusedStart.status, 409);

    const startedManual = await api.call('POST', '/api/control', {
      version: 1, session, revision, action: 'start', programme: 'look',
    });
    assert.equal(startedManual.status, 200);
    assert.equal(startedManual.body.control.playing, true);
    assert.equal(startedManual.body.control.programme, 'look');

    const playingRev = startedManual.body.control.revision;
    const refusedSelect = await api.call('POST', '/api/control', {
      version: 1, session, revision: playingRev, action: 'select', programme: 'auto',
    });
    assert.equal(refusedSelect.status, 409);

    const refusedSwitchStart = await api.call('POST', '/api/control', {
      version: 1, session, revision: playingRev, action: 'start', programme: 'auto',
    });
    assert.equal(refusedSwitchStart.status, 409);

    const stillManual = await api.call('GET', '/api/control');
    assert.equal(stillManual.body.control.playing, true);
    assert.equal(stillManual.body.control.programme, 'look');

    // Once live audio input is listening, switching to Auto succeeds.
    liveInput.handleLine(JSON.stringify({ type: 'state', ...makeReading({ t: 1, captured: 1 }) }));
    assert.equal(liveInput.status().listening, true);

    const switched = await api.call('POST', '/api/control', {
      version: 1, session, revision: playingRev, action: 'select', programme: 'auto',
    });
    assert.equal(switched.status, 200);
    assert.equal(switched.body.control.programme, 'auto');
    assert.equal(switched.body.control.playing, true);

    const manual = await api.call('POST', '/api/control', {
      version: 1, session, revision: switched.body.control.revision, action: 'select', programme: 'look',
    });
    assert.equal(manual.status, 200);
    assert.equal(manual.body.control.programme, 'look');
    assert.equal(manual.body.control.playing, true);

    const stopped = await api.call('POST', '/api/control', { action: 'stop' });
    assert.equal(stopped.status, 200);
  });
});

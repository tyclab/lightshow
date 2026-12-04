// Pin par render bytes with deterministic clocks/randomness. Update hashes only for explained behavior changes.

import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';

import { state, voices } from '../../src/server/state.ts';
import * as universes from '../../src/server/universes.ts';
import { renderFrame, resizeFixtureBuffers } from '../../src/server/engine.ts';
import { conductor } from '../../src/server/conductor.ts';
import { applyPatch, applyOverride, setFixtureMaxBrightness } from '../../src/server/patch.ts';
import { COLOR_PRESETS } from '../../src/server/presets.ts';
import { createPreviewSampler } from '../../src/shared/preview.ts';
import { acknowledgeFlashes } from '../helpers/acknowledged.js';

// Intentional hash changes, each checked against the prior rendering:
// 1. Write both bytes of the PAR's 16-bit dimmer instead of leaving its fine byte zero.
// 2. Stack-up uses N steps for N lamps; the director gained mirrored layouts,
//    phrase changes and drum-driven hits. Reverting stack-up restored the old hashes.
// 3. Hash director fractions to ten significant digits: V8's Math.pow rounding
//    changed between Node 22 and 24, while the planned show stayed the same.
// 4. Hue admission gained 5 Hz/40 ms limits and software strobes. All 2,908
//    frames differed only at Hue offsets 48–58 versus 2b3c8a4; the separate PAR
//    digest pins its unchanged bytes. Ordinary falling transitions retain colour.
// 5. Final emitted-light admission changes only Hue offsets 48–56 across 2,908
//    frames (159 with different emitted RGB), respecting mixed-emitter and
//    white-to-nonwhite transitions. Every PAR byte and its digest remain unchanged.
// 7. Across all 30 planned variants, the only 60 changes remove running:true from opening intents and patches.
//    The renderer and preview digests are unchanged; planned content no longer starts the programme.
// 6. Aligned software strobes change 41/2,908 frames only at Hue offsets 48–57; every PAR byte stays unchanged.
// 8. The engine takes no drum pulse since the planned track show went, so the `hit` scene runs without one. The
//    previous engine, given no pulse for that scene, renders these same two digests.
// 9. No white unless picked: Amber's blend into Blue went pale (its amber die over the green the OkLCh path passes)
//    and now goes round as the lamp shows the light (color.ts colourMixer). With that rule switched off the three
//    digests are the previous ones.
const GOLDEN = {
  engine: 'b05000f018ece71657609aba4b32572df9d9aa308e9a6ed72f7f96cc54de394a',
  pars: '83555aaac870000329addc42cb117d776cc638537000e54d71c98241167cf5df',
  preview: 'f9fbd2775a3b613a2ec298d80b9b0fecc9e3d54e30ae99a4019981dc22d4cdf9',
};

/** A seeded stand-in for Math.random, so twinkle rolls the same dice every run. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withPinnedWorld(fn) {
  const realRandom = Math.random;
  const realNow = performance.now;
  Math.random = seeded(1234);
  let now = 1e9;
  performance.now = () => now;
  try {
    return fn({ advance: (ms) => { now += ms; } });
  } finally {
    Math.random = realRandom;
    performance.now = realNow;
  }
}

const par = (id, address, extra = {}) => ({
  id, label: `PAR ${id + 1}`, address, universe: 0, profileId: 'cameo-root-par-6-12ch',
  maxBrightness: 255, override: null, ...extra,
});

/** Four pars, a Hue colour lamp and a Hue white-ambiance lamp. */
function rig({ placed }) {
  const fixtures = [
    par(0, 1), par(1, 13), par(2, 25), par(3, 37),
    { ...par(4, 49), profileId: 'generic-hue-lamp-7ch' },
    { ...par(5, 56), profileId: 'generic-hue-white-ambiance-3ch' },
  ];
  if (placed) {
    const spots = [[80, 20], [10, 60], [50, 30], [50, 80], [30, 10], [65, 55]];
    const groups = ['front', 'back', 'front', 'back', 'room', 'front'];
    fixtures.forEach((f, i) => { f.position = { x: spots[i][0], y: spots[i][1] }; f.group = groups[i]; });
  }
  return fixtures;
}

const DYNAMICS = { level: 0.7, bass: 0.8, vocal: 0.3, air: 0.5, width: 0.6, motion: 0.5, decay: 0.2 };

// The patterns there were when these hashes were taken. Fixed rather than read
// from PATTERNS, so adding an effect later does not look like changing one.
const PAR_PATTERNS = [
  'solid', 'fade', 'hit', 'strobe', 'color-cycle', 'rainbow', 'chase', 'chase-rev', 'ping-pong', 'runner',
  'pairs', 'wave', 'stack-up', 'split', 'sections', 'twinkle', 'sparkle', 'random-flash', 'ensemble', 'ribbon',
];

function engineHash() {
  const hash = crypto.createHash('sha256');
  const pars = crypto.createHash('sha256');
  state.artnet.enabled = false;
  let beat = 0;
  conductor.setLiveSource(() => ({ beatPos: beat, bpm: 120 }));
  try {
    withPinnedWorld(({ advance }) => {
      const frames = (n) => {
        for (let f = 0; f < n; f++) {
          advance(25);
          beat += 0.125;
          renderFrame();
          for (const u of universes.list()) hash.update(universes.getBuffer(u));
          pars.update(universes.getBuffer(0).subarray(0, 48));
        }
      };
      const scene = (patch, n = 48) => {
        beat = 0;
        applyPatch(patch);
        if (patch.energyOverride === 'color-strobe') voices.start({ id: 'energy:color-strobe', key: 'energy:latch',
          mode: 'latched', source: 'energy', tier: 'voice', targets: 'shared', holdsGrid: true,
          spec: { kind: 'energy.colorStrobe', params: {} } });
        frames(n);
      };
      const base = {
        colorA: 1, colorB: 5, colorC: 3, colorD: 8, beatDivision: 2, running: true, split: null,
        masterDimmer: 255, masterBlackout: false, energyOverride: null, showDynamics: null, strobeSpeed: 0,
      };

      for (const placed of [false, true]) {
        state.fixtures = rig({ placed });
        resizeFixtureBuffers();
        for (const id of PAR_PATTERNS) scene({ ...base, pattern: id });
      }

      // The placed rig, through everything that sits around the pattern.
      state.fixtures = rig({ placed: true });
      resizeFixtureBuffers();
      scene({ ...base, pattern: 'chase', split: 0 });
      scene({ ...base, pattern: 'sections', split: 1 });
      for (const pattern of ['ensemble', 'ribbon', 'wave', 'chase', 'twinkle']) {
        scene({ ...base, pattern, showDynamics: DYNAMICS });
      }
      scene({ ...base, pattern: 'strobe', strobeSpeed: 200, strobeFunction: 'standard' });
      for (const burst of ['blinder', 'glow', 'color-strobe', 'uv-wash', 'kill']) {
        scene({ ...base, pattern: 'chase', energyOverride: burst }, 12);
      }
      applyOverride(1, { enabled: true, r: 200, g: 10, b: 30, w: 0, a: 40, uv: 0, dim: 180, strobe: 0, blackout: false });
      applyOverride(2, { enabled: false, r: 0, g: 0, b: 0, w: 0, a: 0, uv: 0, dim: 0, strobe: 0, blackout: true });
      setFixtureMaxBrightness(3, 100);
      scene({ ...base, pattern: 'runner', masterDimmer: 128 });
      applyOverride(1, null);
      applyOverride(2, null);
      setFixtureMaxBrightness(3, 255);
      scene({ ...base, pattern: 'wave' }, 16);
      applyPatch({ colorA: 5, fadeMs: 400 });
      frames(24);
      scene({ ...base, pattern: 'solid', showDynamics: { ...DYNAMICS, level: 0 } }, 8);

      // Laid mirrored about the centre of the stage, on the unplaced rig and
      // the placed one.
      for (const placed of [false, true]) {
        state.fixtures = rig({ placed });
        resizeFixtureBuffers();
        for (const pattern of ['chase', 'stack-up', 'pairs', 'ping-pong', 'wave', 'comet']) {
          scene({ ...base, pattern, pixelMap: 'mirror' }, 32);
        }
      }
      applyPatch({ pixelMap: 'stage' });
      // `hit` on the clock alone: nothing sends the engine a drum reading.
      scene({ ...base, pattern: 'hit' }, 64);
    });
  } finally {
    conductor.setLiveSource(null);
  }
  return { engine: hash.digest('hex'), pars: pars.digest('hex') };
}

function previewHash() {
  const hash = crypto.createHash('sha256');
  const beats = Array.from({ length: 400 }, (_, i) => 0.35 + i * (60 / 123.7));
  const at = (b) => Math.round((0.35 + b * (60 / 123.7)) * 1000);
  const timeline = [];
  let b = 0;
  const colours = { colorA: 1, colorB: 5, colorC: 3, colorD: 8 };
  for (const id of PAR_PATTERNS) {
    timeline.push({ timeMs: at(b), action: 'patch', data: { pattern: id, ...colours, beatDivision: 2, split: null, showDynamics: DYNAMICS } });
    b += 6;
  }
  // And without a show's dynamics — all but the two expressive patterns, whose
  // preview without them is a known mismatch with the rig that the pixel work
  // fixes on purpose.
  for (const id of PAR_PATTERNS.filter((p) => p !== 'ensemble' && p !== 'ribbon')) {
    timeline.push({ timeMs: at(b), action: 'patch', data: { pattern: id, ...colours, beatDivision: 1, showDynamics: null } });
    b += 4;
  }
  timeline.push({ timeMs: at(b), action: 'patch', data: { pattern: 'chase', split: 0, showDynamics: DYNAMICS } });
  b += 4;
  timeline.push({ timeMs: at(b), action: 'patch', data: { colorA: 6, fadeMs: 1500, split: null } });
  b += 4;
  timeline.push({ timeMs: at(b), action: 'energy', data: { id: 'blinder', durationMs: 400 } });
  b += 2;
  timeline.push({ timeMs: at(b), action: 'patch', data: { pattern: 'sections', beatDivision: 1, showDynamics: { level: 0.4, air: 0.9 } } });
  b += 6;

  withPinnedWorld(() => {
    for (const placed of [false, true]) {
      const fixtures = rig({ placed });
      fixtures[3].maxBrightness = 120;
      const sample = createPreviewSampler(timeline, { beats });
      for (let t = 0; t < at(b); t += 50) {
        for (const c of sample(t, fixtures, COLOR_PRESETS)) {
          hash.update(`${c.r},${c.g},${c.b},${c.w},${c.a},${c.uv};`);
        }
      }
    }
  });
  return hash.digest('hex');
}

/**
 * The plan's fractions to ten significant digits. What the director decides is
 * the same to far more than that, but not to the last bit on every Node: V8's
 * Math.pow moved by one unit in the last place between Node 22 and 24, and a
 * hash of every bit was pinning the JavaScript engine rather than the show.
 */

test('sampled renderer buffers match the committed golden hashes', () => {
  // The colour strobe burst is among them: the operator has acknowledged it.
  const restore = acknowledgeFlashes();
  try {
    assert.deepStrictEqual(engineHash(), { engine: GOLDEN.engine, pars: GOLDEN.pars });
  } finally {
    restore();
  }
});

test('sampled preview output matches its committed golden hash', () => {
  assert.strictEqual(previewHash(), GOLDEN.preview);
});

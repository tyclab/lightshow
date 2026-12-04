import { parseHex } from '../../src/shared/palette-model.ts';
// The rehearsal preview plays the party effects as the rig does: a base
// effect in place of the look's pattern and voices over it, stepped through
// the renderer's own layer on the engine's 44 Hz frame grid. Each parity test
// drives the real renderer through the same frames and compares bytes.

import test from 'node:test';
import assert from 'node:assert';
import { z } from 'zod';

import { createRenderer } from '../../src/server/renderer.ts';
import * as universes from '../../src/server/universes.ts';
import { getProfile, profilesRevision, BUILTIN_PROFILE_ID, HUE_COLOR_PROFILE_ID } from '../../src/server/profiles.ts';
import { COLOR_PRESETS } from '../../src/server/presets.ts';
import { FRAME_MS } from '../../src/server/frame-clock.ts';
import { presetById } from '../../src/shared/effects/catalogue.ts';
import { registerKind, validateSpec } from '../../src/shared/effects/registry.ts';
import { seedFrom } from '../../src/shared/effects/hash.ts';
import { createPreviewSampler } from '../../src/shared/preview.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { isHueProfile } from '../../src/shared/hue-lamp.ts';
import { hueSectionColour } from '../../src/shared/hue-colour.ts';
import { anchorStep, beatPositionAt, localBpm, makeGrid } from '../../src/shared/beat-clock.ts';
import { HOLD_STROBE } from '../../src/shared/look-math.ts';

const fixture = (id, address, profileId = BUILTIN_PROFILE_ID, extra = {}) => ({
  id, address, universe: 0, profileId, maxBrightness: 255, override: null,
  position: null, group: null, geometry: null, hue: false, ...extra,
});

// Ids that are not slot numbers, and a Hue lamp among the pars.
const PARS = [fixture(10, 1), fixture(11, 13), fixture(12, 25), fixture(13, 37)];
const LAMP = fixture(14, 60, HUE_COLOR_PROFILE_ID, { hue: true, output: { protocol: 'hue', channels: [1] } });
const RIG = [...PARS, LAMP];

const preset = (id) => { const row = presetById(id); assert.ok(row && !row.legacy, id); return row.spec; };
const FADE = preset('ldj.FadeCycle');
const BLINDER = preset('energy.blinder');
// The catalogue as the browser resolves a pattern id, and a few looks of the tests' own.
// A kind that counts its frames: its red is how many renders its state has
// seen, its green the launch time it was handed (whole ms, mod 256).
// probeRenders counts every render of it, kept or thrown away.
let probeInits = 0;
let probeRenders = 0;
registerKind({
  kind: 'test.previewProbe', app: 'own', schema: z.object({}).strict(), defaults: { params: {} }, stateful: true,
  init: () => { probeInits++; return { renders: 0 }; },
  render(_params, state, room, frame, out) {
    probeRenders++;
    state.renders++;
    const g = Math.round(frame.startedAtMs ?? 0) % 256;
    for (let i = 0; i < room.n; i++) out[i] = { colour: { r: state.renders % 256, g, b: 0, w: 0, a: 0, uv: 0 }, level: 1, strength: 1 };
  },
});
const OWN = {
  probe: validateSpec({ kind: 'test.previewProbe', params: {} }),
  'wave-once': validateSpec({ kind: 'ldj.BigRoomWave', params: { once: true }, palette: [{ random: true }, { random: true }] }),
  twinkle8: validateSpec({ kind: 'hd.twinkle', palette: ['#FFFFFF'], brightness: 1,
    params: { probability: 1, attack: 0, hold: 0.0625, release: 0, loopLength: 0.125 } }),
};
const resolveEffect = (id) => OWN[id] ?? (presetById(id) && !presetById(id).legacy ? presetById(id).spec : null);

const LOOK = { colorA: 0, colorB: 5, colorC: 3, colorD: 8, bpm: 120, beatDivision: 1 };
// 120 BPM from the top as an analysed track, so both sides read one beat position.
const BEATS = Array.from({ length: 81 }, (_, i) => i * 0.5);
const GRID = { beats: BEATS };
const beatGrid = makeGrid(BEATS);
const beat = (ms) => beatPositionAt(beatGrid, ms);
const ACK = { hdFlashIntervalMs: 350, acknowledged: true };

/** The engine's frames from `from` to `to`, on the grid from 0. */
const frames = (from, to) => {
  const out = [];
  for (let k = Math.ceil(from / FRAME_MS - 1e-9); k * FRAME_MS <= to + 1e-6; k++) out.push(k * FRAME_MS);
  return out;
};

const voice = (id, spec, extra = {}) => ({
  id, spec, targets: null, tier: 'voice', launchSeq: 1, startedAtMs: 0, untilMs: null, anchorBeat: 0, seed: seedFrom(id), ...extra,
});

// ── Both sides, frame by frame ──────────────────────────────────────────────

const EMITTER_KEYS = { red: 'r', green: 'g', blue: 'b', white: 'w', coolWhite: 'w', amber: 'a', warmWhite: 'a', uv: 'uv' };

/** What the rig drives each light's emitters at: one entry per par, one per cell of a bar. */
function rigLights(store, fixtures, hueRgb) {
  const lights = [];
  for (const f of fixtures) {
    const profile = getProfile(f);
    const maps = profile.cells?.length >= 2 ? profile.cells.map((c) => c.channelMap) : [profile.channelMap];
    const dmx = store.getBuffer(f.universe);
    for (const ch of maps) {
      if (hueRgb && isHueProfile(profile)) {
        lights.push({ ...hueSectionColour(ch, (offset) => offset === undefined ? 0 : dmx[f.address - 1 + offset], profile.hue), w: 0, a: 0, uv: 0 });
        continue;
      }
      const light = {};
      for (const [name, key] of Object.entries(EMITTER_KEYS)) if (ch[name] !== undefined) light[key] = dmx[f.address - 1 + ch[name]];
      lights.push(light);
    }
  }
  return lights;
}

const BASE_INPUT = {
  running: true, pattern: 'solid', ...LOOK, split: null, pixelMap: 'stage', strobeSpeed: 0, strobeFunction: 'standard',
  masterDimmer: 255, masterBlackout: false, energy: null, showDynamics: null, patternAnchor: null, fade: null, syncTest: null,
  universes: [0],
};

/** The renderer at each of `times`; `at(t)` gives that frame's input fields and, optionally, its reading (GRID's otherwise). */
function rigRun(fixtures, times, at, hueRgb = false) {
  const store = universes.createUniverseStore(universes.allocateShared());
  const renderer = createRenderer({ profileOf: getProfile, profilesRevision, now: times[0] });
  return times.map((t) => {
    const { reading, ...patch } = at(t);
    const { bpm: _bpm, ...look } = patch;
    renderer.frame({ ...BASE_INPUT, fixtures, ...look }, reading ?? { beatPos: beat(t), bpm: localBpm(beatGrid, t), epoch: 0 }, t, store, 0);
    return rigLights(store, fixtures, hueRgb);
  });
}

const previewRun = (sample, fixtures, times) => {
  const rig = buildRig(fixtures, getProfile);
  return times.map((t) => sample(t, fixtures, COLOR_PRESETS, rig));
};

/** Every light, every frame, on the emitters the rig has. */
function assertSame(rigFrames, previewFrames, times, label = '') {
  assert.strictEqual(previewFrames.length, rigFrames.length);
  rigFrames.forEach((lights, i) => {
    assert.strictEqual(previewFrames[i].length, lights.length, `${label} lights at ${times[i]}`);
    lights.forEach((light, u) => {
      const seen = Object.fromEntries(Object.keys(light).map((k) => [k, previewFrames[i][u][k]]));
      assert.deepStrictEqual(seen, light, `${label} light ${u} at ${times[i].toFixed(3)} ms`);
    });
  });
}

const key = (c) => `${c.r},${c.g},${c.b},${c.w},${c.a},${c.uv}`;

test("backward samples replay from their keyframe", () => {
  const events = [
    { timeMs: 0, action: 'patch', data: { pattern: 'ldj.FadeCycle', ...LOOK } },
    { timeMs: 140, action: 'voice', data: { id: 'pad:1', effect: preset('ldj.CrossFade'), targets: [PARS[2].id, LAMP.id], tier: 'voice', launchSeq: 1 } },
    { timeMs: 620, action: 'patch', data: { pattern: 'ldj.StrobeCycle' } },
  ];
  const rig = buildRig(RIG, getProfile);
  const sample = createPreviewSampler(events, GRID, { resolveEffect });
  const late = sample(1000, RIG, COLOR_PRESETS, rig);
  const back = sample(300, RIG, COLOR_PRESETS, rig);
  const fresh = createPreviewSampler(events, GRID, { resolveEffect });
  assert.deepStrictEqual(back, fresh(300, RIG, COLOR_PRESETS, rig));
  // And forward again, past the second scene, as a sampler that never went back.
  assert.deepStrictEqual(sample(1000, RIG, COLOR_PRESETS, rig), late);
  assert.deepStrictEqual(sample(800, RIG, COLOR_PRESETS, rig), createPreviewSampler(events, GRID, { resolveEffect })(800, RIG, COLOR_PRESETS, rig));
  // 300 ms is between two frames: the rig's frames up to 295.5 ms, then one at 300.
  const times = [...frames(0, 300), 300];
  const rigFrames = rigRun(RIG, times, (t) => ({ pattern: 'ldj.FadeCycle', effect: FADE,
    voices: t >= 140 ? [voice('pad:1', preset('ldj.CrossFade'), { targets: [PARS[2].id, LAMP.id], startedAtMs: 140, anchorBeat: beat(140) })] : [] }));
  assertSame(rigFrames.slice(-1), [back], [300]);
});

// ── Going back ──────────────────────────────────────────────────────────────

// Free clock at the timeline's 120 BPM: these timelines run longer than GRID.
const LONG = [
  { timeMs: 0, action: 'patch', data: { pattern: 'ldj.FadeCycle', ...LOOK } },
  { timeMs: 0, action: 'voice', data: { id: 'count', effect: OWN.probe, targets: [PARS[3].id], tier: 'voice', launchSeq: 1 } },
  { timeMs: 3000, action: 'voice', data: { id: 'pad:t', effect: OWN.twinkle8, targets: [PARS[0].id, LAMP.id], tier: 'voice', launchSeq: 2, durationMs: 9000 } },
  { timeMs: 6100, action: 'patch', data: { colorA: 3, fadeMs: 2000 } },
  { timeMs: 40000, action: 'patch', data: { pattern: 'ldj.StrobeCycle' } },
];

test("recent backward seeks replay at most one second", () => {
  const r = buildRig(RIG, getProfile);
  const options = { resolveEffect, safety: ACK };
  const sample = createPreviewSampler(LONG, null, options);
  const fresh = (t) => createPreviewSampler(LONG, null, options)(t, RIG, COLOR_PRESETS, r);
  sample(16000, RIG, COLOR_PRESETS, r);
  // A second back at a time, on the grid and between frames, across the fade and the twinkle's flash limit.
  for (let t = 15500; t >= 500; t -= 1000 + 1 / 3) {
    const before = probeRenders;
    const out = sample(t, RIG, COLOR_PRESETS, r);
    // The probe voice renders once a frame: a second's frames, and one for a moment between two.
    assert.ok(probeRenders - before <= 46, `${probeRenders - before} renders to go back to ${t}`);
    assert.deepStrictEqual(out, fresh(t), `at ${t}`);
  }
  // A whole second's frame is kept with its lights: shown from its copy, nothing rendered.
  const before = probeRenders;
  const second = sample(10000, RIG, COLOR_PRESETS, r);
  assert.strictEqual(probeRenders - before, 0);
  assert.deepStrictEqual(second, fresh(10000));
});

test("preview retains the sixteen most recently used checkpoints", () => {
  const r = buildRig(RIG, getProfile);
  const options = { resolveEffect, safety: ACK };
  const renders = (sample, t) => { const before = probeRenders; sample(t, RIG, COLOR_PRESETS, r); return probeRenders - before; };
  // A walk to 70 s keeps the seconds from 55 s on, and going back to 55.5 s uses the copy at 55 s.
  // The walk to 3 s keeps 0–3 s: the four copies used longest ago, 56–59 s, give way.
  const bounded = createPreviewSampler(LONG, null, options);
  bounded(70000, RIG, COLOR_PRESETS, r);
  assert.ok(renders(bounded, 55500) <= 23, 'from the copy at 55 s');
  bounded(3000, RIG, COLOR_PRESETS, r);
  assert.ok(renders(bounded, 60500) <= 23, 'from the copy at 60 s');
  assert.ok(renders(bounded, 55600) <= 28, 'the copy at 55 s was used lately: kept');
  assert.ok(renders(bounded, 59500) > 100, 'the copies at 56–59 s are gone: from the one at 55 s');
  // Far enough apart that copies keep giving way to newer ones.
  const sample = createPreviewSampler(LONG, null, options);
  const fresh = (t) => createPreviewSampler(LONG, null, options)(t, RIG, COLOR_PRESETS, r);
  for (const t of [70000, 3000, 65000, 20000.5, 50000, 33333, 69000, 1000, 45454.5, 39990, 40010, 12]) {
    assert.deepStrictEqual(sample(t, RIG, COLOR_PRESETS, r), fresh(t), `at ${t}`);
  }
});

test("pre-frame rounding renders safely on a copy", () => {
  // The scene lands 1.5 ns after the fifth frame; the moment asked for is 0.6 ns after it.
  const at = 5 * FRAME_MS;
  const events = [{ timeMs: at + 1.5e-6, action: 'patch', data: { pattern: 'ldj.FadeCycle', ...LOOK } }];
  const sample = createPreviewSampler(events, GRID, { resolveEffect });
  const out = sample(at + 0.6e-6, PARS, COLOR_PRESETS);
  assert.strictEqual(out.length, PARS.length);
  assert.deepStrictEqual(sample(6 * FRAME_MS, PARS, COLOR_PRESETS), createPreviewSampler(events, GRID, { resolveEffect })(6 * FRAME_MS, PARS, COLOR_PRESETS));
});

test("in-frame samples leave the frame cursor unchanged", () => {
  const events = [
    { timeMs: 0, action: 'patch', data: { pattern: 'solid', ...LOOK } },
    { timeMs: 0, action: 'voice', data: { id: 'count', effect: OWN.probe, targets: [PARS[0].id], tier: 'voice', launchSeq: 1 } },
  ];
  const sample = createPreviewSampler(events, null, { resolveEffect });
  sample(300 * FRAME_MS + 9, PARS, COLOR_PRESETS);
  const before = probeRenders;
  const out = sample(300 * FRAME_MS, PARS, COLOR_PRESETS);
  assert.strictEqual(probeRenders - before, 0, 'frame 300 was the walk\'s last');
  assert.strictEqual(out[0].r, 301 % 256);
});

// ── The canonical grid ──────────────────────────────────────────────────────

test("repeated frame samples preserve future output", () => {
  // A wave played once keeps a queued colour change for its next render: a
  // second render of the same moment would take it.
  const events = [{ timeMs: 0, action: 'patch', data: { pattern: 'wave-once', ...LOOK } }];
  const fixtures = PARS;
  const times = frames(0, 400);
  const rig = rigRun(fixtures, times, () => ({ pattern: 'wave-once', effect: OWN['wave-once'] }));
  const twice = createPreviewSampler(events, GRID, { resolveEffect });
  const r = buildRig(fixtures, getProfile);
  const seen = [];
  for (const t of times) {
    const first = twice(t, fixtures, COLOR_PRESETS, r);
    assert.deepStrictEqual(twice(t, fixtures, COLOR_PRESETS, r), first, `again at ${t}`);
    seen.push(first);
  }
  assertSame(rig, seen, times);
  assert.ok(new Set(seen.map((o) => o.map(key).join('|'))).size > 2, 'the wave plays');
});

test("off-grid samples leave subsequent frames unchanged", () => {
  const events = [
    { timeMs: 0, action: 'patch', data: { pattern: 'ldj.FadeCycle', ...LOOK } },
    { timeMs: 90, action: 'voice', data: { id: 'pad:x', effect: preset('ldj.CrossFade'), targets: [PARS[0].id, LAMP.id], tier: 'voice', launchSeq: 1 } },
    { timeMs: 333, action: 'patch', data: { pattern: 'wave-once', fadeMs: 250 } },
    { timeMs: 700, action: 'patch', data: { pattern: 'ldj.CrossFade' } },
  ];
  const r = buildRig(RIG, getProfile);
  const onGrid = createPreviewSampler(events, GRID, { resolveEffect });
  const between = createPreviewSampler(events, GRID, { resolveEffect });
  const grid = frames(0, 1200);
  const a = grid.map((t) => onGrid(t, RIG, COLOR_PRESETS, r));
  const b = [];
  for (const t of grid) {
    // Two moments inside each frame, one of them asked for twice.
    const mid = between(t + 7, RIG, COLOR_PRESETS, r);
    assert.deepStrictEqual(between(t + 7, RIG, COLOR_PRESETS, r), mid);
    between(t + 15.5, RIG, COLOR_PRESETS, r);
    b.push(between(t, RIG, COLOR_PRESETS, r));
  }
  assert.deepStrictEqual(b, a);
  assert.deepStrictEqual(createPreviewSampler(events, GRID, { resolveEffect })(1200, RIG, COLOR_PRESETS, r), a.at(-1));
  // A moment between two frames is the rig's frames before it, then one at that moment.
  const times = [...frames(0, 350), 350];
  const late = createPreviewSampler(events, GRID, { resolveEffect })(350, RIG, COLOR_PRESETS, r);
  const rig = rigRun(RIG, times, (t) => ({
    pattern: t >= 333 ? 'wave-once' : 'ldj.FadeCycle', effect: t >= 333 ? OWN['wave-once'] : FADE,
    patternAnchor: t >= 333 ? { step: anchorStep(beat(333)), epoch: 0 } : { step: 0, epoch: 0 },
    fade: t >= 333 ? { seq: 1, ms: 250, at: 333 } : null,
    voices: t >= 90 ? [voice('pad:x', preset('ldj.CrossFade'), { targets: [PARS[0].id, LAMP.id], startedAtMs: 90, anchorBeat: beat(90) })] : [],
  }));
  assertSame(rig.slice(-1), [late], [350]);
});

test("only grid frames mutate preview history", () => {
  // Under a blue look, whose red is 0.
  const events = [
    { timeMs: 0, action: 'patch', data: { pattern: 'solid', ...LOOK, colorA: 5 } },
    { timeMs: 30, action: 'voice', data: { id: 'count', effect: OWN.probe, targets: 'shared', tier: 'voice', launchSeq: 1 } },
  ];
  const sample = createPreviewSampler(events, GRID, { resolveEffect });
  // The voice's first render is the frame at 45.5 ms, its k-th the frame k + 1 after.
  const renders = (t) => sample(t, PARS, COLOR_PRESETS)[0].r;
  assert.strictEqual(renders(2 * FRAME_MS), 1);
  assert.strictEqual(renders(2 * FRAME_MS), 1, 'the same frame again');
  assert.strictEqual(renders(10 * FRAME_MS), 9);
  assert.strictEqual(renders(10 * FRAME_MS + 5), 10, 'a moment after it: one more render, on a copy');
  assert.strictEqual(renders(10 * FRAME_MS + 5), 10);
  assert.strictEqual(renders(11 * FRAME_MS), 10, 'and the next frame is still the tenth');
  assert.strictEqual(renders(40), 1, 'back before the frame at 45.5 ms: one render, at 40');
  assert.strictEqual(renders(20), 0, 'before the voice began: none');
  assert.strictEqual(renders(5 * FRAME_MS), 4);
  assert.strictEqual(renders(30 * FRAME_MS), 29);
});

// ── Safety, Hue lamps and the party flash limit ─────────────────────────────

test("preview rapid effects respect safety admission", () => {
  const times = frames(0, 600);
  const strobe = preset('ldj.TrueStrobe');
  const white = preset('energy.whiteStrobe');
  const run = (options, safety, extra = {}) => {
    const events = [
      { timeMs: 0, action: 'patch', data: { pattern: 'ldj.TrueStrobe', ...LOOK } },
      { timeMs: 0, action: 'voice', data: { id: 'energy:white-strobe', effect: white, targets: [PARS[1].id], tier: 'voice', launchSeq: 1 } },
      ...(extra.events ?? []),
    ];
    const preview = previewRun(createPreviewSampler(events, GRID, { resolveEffect, ...options }), RIG, times);
    const rig = rigRun(RIG, times, () => ({ pattern: 'ldj.TrueStrobe', effect: strobe, ...(safety ? { safety } : {}),
      voices: [voice('energy:white-strobe', white, { targets: [PARS[1].id] })] }));
    assertSame(rig, preview, times, JSON.stringify(options));
    return preview;
  };
  const gated = run({}, null);
  // A caller-chosen energy:* id is an explicit voice: no old admission.
  assert.ok(gated.every((o) => o.every((c) => c.r === 0 && c.g === 0 && c.b === 0)), 'base and voice dark');
  const open = run({ safety: ACK }, ACK);
  assert.ok(open.some((o) => o[0].r + o[0].g + o[0].b > 0) && open.some((o) => o[1].w === 255), 'acknowledged: both play');

  // The old energy lane on an effect timeline.
  const lane = (options, safety) => {
    const events = [
      { timeMs: 0, action: 'patch', data: { pattern: 'ldj.FadeCycle', ...LOOK } },
      { timeMs: 0, action: 'energy', data: { id: 'white-strobe', durationMs: 5000 } },
    ];
    const preview = previewRun(createPreviewSampler(events, GRID, { resolveEffect, ...options }), RIG, times);
    const rig = rigRun(RIG, times, () => ({ pattern: 'ldj.FadeCycle', effect: FADE, energy: 'white-strobe', ...(safety ? { safety } : {}) }));
    assertSame(rig, preview, times, `lane ${JSON.stringify(options)}`);
    return preview;
  };
  assert.ok(lane({}, null).some((o) => o[0].w === 255), 'no safety given: the burst plays as it always did');
  assert.ok(lane({ safety: { acknowledged: false } }, { hdFlashIntervalMs: 350, acknowledged: false }).every((o) => o[0].w !== 255), 'safety given: gated');
  assert.ok(lane({ safety: ACK }, ACK).some((o) => o[0].w === 255));
});

test("legacy preview bursts retain safety and Hue mode", () => {
  const times = [0, 60, 100, 170, 200, 250, 320, 480, 760, 1010];
  const profileOnly = fixture(15, 70, HUE_COLOR_PROFILE_ID);
  const fixtures = [PARS[0], LAMP, profileOnly];
  const at = (energy, options, input) => {
    const events = [
      { timeMs: 0, action: 'patch', data: { pattern: 'solid', ...LOOK } },
      { timeMs: 0, action: 'energy', data: { id: energy, durationMs: 5000 } },
    ];
    const preview = previewRun(createPreviewSampler(events, GRID, options), fixtures, times);
    // The rig is asked one moment at a time, as hold-strobe.test.js does.
    const rig = times.map((t) => rigRun(fixtures, [t], () => ({ energy, ...input }))[0]);
    assertSame(rig, preview, times, `${energy} ${JSON.stringify(options)}`);
    return preview;
  };
  at(HOLD_STROBE, {}, {});
  at(HOLD_STROBE, { hueStrobe: 'flash' }, { hueStrobe: 'flash' });
  const gated = at(HOLD_STROBE, { safety: { acknowledged: false } }, { safety: { hdFlashIntervalMs: 350, acknowledged: false } });
  assert.ok(gated.every((o) => o[0].r === 255 && o[0].g === 0), 'gated: the running look (solid red)');
  at(HOLD_STROBE, { safety: ACK, hueStrobe: 'flash' }, { safety: ACK, hueStrobe: 'flash' });
  for (const energy of ['white-strobe', 'color-strobe', 'blinder', 'glow', 'kill', 'uv-wash']) {
    at(energy, { safety: { acknowledged: false } }, { safety: { hdFlashIntervalMs: 350, acknowledged: false } });
    at(energy, {}, {});
  }
  // The flash looks of the pattern layer follow the setting too, once acknowledged; before it both hold them dark.
  for (const [hueStrobe, safety] of [['flash', ACK], ['pulse', ACK], ['flash', { hdFlashIntervalMs: 350, acknowledged: false }]]) {
    const ring = previewRun(createPreviewSampler([{ timeMs: 0, action: 'patch', data: { pattern: 'ring-strobe', ...LOOK } }], GRID, { hueStrobe, safety }), fixtures, times);
    const rig = times.map((t) => rigRun(fixtures, [t], () => ({ pattern: 'ring-strobe', hueStrobe, safety, patternAnchor: { step: 0, epoch: 0 } }))[0]);
    assertSame(rig, ring, times, `ring-strobe ${hueStrobe} ${safety.acknowledged}`);
  }
});

test("preview flash guards match rig output", () => {
  const trimmed = [{ ...PARS[0], maxBrightness: 100 }, PARS[1], PARS[2], LAMP];
  const times = frames(0, 1500);
  for (const hueStrobe of ['flash', 'pulse']) {
    for (const [pattern, spec] of [['twinkle8', OWN.twinkle8], ['ldj.ScatterStrobe', preset('ldj.ScatterStrobe')], ['ldj.MatrixPulse', preset('ldj.MatrixPulse')]]) {
      const events = [{ timeMs: 0, action: 'patch', data: { pattern, ...LOOK } }];
      const preview = previewRun(createPreviewSampler(events, GRID, { resolveEffect, hueStrobe, safety: ACK }), trimmed, times);
      const rig = rigRun(trimmed, times, () => ({ pattern, effect: spec, hueStrobe, safety: ACK }));
      assertSame(rig, preview, times, `${pattern} ${hueStrobe}`);
    }
  }
  // The limit bites: eight rises a second asked for, at most three admitted on the full-trim par.
  const twinkle = previewRun(createPreviewSampler([{ timeMs: 0, action: 'patch', data: { pattern: 'twinkle8', ...LOOK } }], GRID, { resolveEffect }), trimmed, times);
  const bright = twinkle.map((o) => o[1].r > 140);
  const rises = bright.filter((on, i) => on && !bright[i - 1]).length;
  assert.ok(rises >= 3 && rises <= 5, `${rises} rises in 1.5 s`);
});

// ── What the sampler is handed ──────────────────────────────────────────────

test("preview history resets only when timeline inputs change", () => {
  const events = [
    { timeMs: 0, action: 'patch', data: { pattern: 'fade-look', ...LOOK } },
    { timeMs: 0, action: 'voice', data: { id: 'count', effect: OWN.probe, targets: [PARS[3].id], tier: 'voice', launchSeq: 1 } },
  ];
  // The fade cycle in the look's own colours, so the colour table shows.
  const specs = { 'fade-look': validateSpec({ kind: 'ldj.FadeCycle', params: { cadence: 1 }, palette: null }) };
  const resolver = (id) => specs[id] ?? resolveEffect(id);
  const sample = createPreviewSampler(events, GRID, { resolveEffect: resolver });
  const fresh = (fixtures, presets = COLOR_PRESETS) =>
    createPreviewSampler(events, GRID, { resolveEffect: resolver })(900, fixtures, presets, buildRig(fixtures, getProfile));
  for (const t of frames(0, 500)) sample(t, RIG, COLOR_PRESETS, buildRig(RIG, getProfile));
  // Rebuilt, equal: the history carries on, nothing starts again.
  let inits = probeInits;
  const copies = RIG.map((f) => ({ ...f }));
  const out = sample(900, copies, COLOR_PRESETS.map((c) => ({ ...c })), buildRig(copies, getProfile));
  assert.strictEqual(probeInits, inits, 'no state started again');
  assert.strictEqual(out[3].r, 41, 'forty frames and the moment at 900');
  assert.deepStrictEqual(out, fresh(RIG));
  // The output is the caller's: changing it changes nothing here.
  out[0].r = 7; out.length = 1;
  inits = probeInits;
  assert.deepStrictEqual(sample(900, RIG, COLOR_PRESETS, buildRig(RIG, getProfile)), fresh(RIG));
  assert.strictEqual(probeInits, inits + 1, 'only the fresh sampler started one');
  // Changed: a fixture's id, a trim, a place, a Hue flag, the colour table, an effect's settings.
  const changes = [
    RIG.map((f, i) => (i === 0 ? { ...f, id: 77 } : f)),
    RIG.map((f, i) => (i === 2 ? { ...f, maxBrightness: 90 } : f)),
    RIG.map((f, i) => (i === 0 ? { ...f, position: { x: 80, y: 20 } } : f)),
    RIG.map((f, i) => (i === 3 ? { ...f, hue: true } : f)),
  ];
  const before = sample(900, RIG, COLOR_PRESETS, buildRig(RIG, getProfile));
  for (const fixtures of changes) {
    const changed = sample(900, fixtures, COLOR_PRESETS, buildRig(fixtures, getProfile));
    assert.deepStrictEqual(changed, fresh(fixtures));
  }
  const recoloured = COLOR_PRESETS.map((c) => ({ ...c, g: 255 - (c.g ?? 0) }));
  const withColours = sample(900, RIG, recoloured, buildRig(RIG, getProfile));
  assert.deepStrictEqual(withColours, fresh(RIG, recoloured));
  assert.notDeepStrictEqual(withColours, before, 'the colours showed');
  specs['fade-look'] = validateSpec({ kind: 'ldj.FadeCycle', params: { cadence: 2 }, palette: null });
  const edited = sample(900, RIG, COLOR_PRESETS, buildRig(RIG, getProfile));
  assert.deepStrictEqual(edited, fresh(RIG));
  assert.notDeepStrictEqual(edited, before, 'the edit showed');
  // Back to the first: the history from before every change.
  specs['fade-look'] = validateSpec({ kind: 'ldj.FadeCycle', params: { cadence: 1 }, palette: null });
  assert.deepStrictEqual(sample(900, RIG, COLOR_PRESETS, buildRig(RIG, getProfile)), before);
});

test("unresolved preview effects use legacy patterns", () => {
  const events = [{ timeMs: 0, action: 'patch', data: { pattern: 'no-such-look', ...LOOK } }];
  const out = createPreviewSampler(events, GRID, { resolveEffect })(100, PARS, COLOR_PRESETS);
  assert.deepStrictEqual(out.map((c) => [c.r, c.g, c.b]), PARS.map(() => [255, 0, 0]));
  // A timeline with voices still plays its legacy look under them.
  const times = frames(0, 400);
  const mixed = createPreviewSampler([
    { timeMs: 0, action: 'patch', data: { pattern: 'chase', ...LOOK } },
    { timeMs: 0, action: 'voice', data: { id: 'p', effect: BLINDER, targets: [PARS[0].id], tier: 'voice', launchSeq: 1 } },
  ], GRID, { resolveEffect });
  const rig = rigRun(PARS, times, () => ({ pattern: 'chase', voices: [voice('p', BLINDER, { targets: [PARS[0].id] })] }));
  assertSame(rig, previewRun(mixed, PARS, times), times);
});

const AUTHORED = { colours: ['#102030405060', '#60708090A0B0'], gradients: [
  { name: 'main', space: 'rgb', wrap: false, stops: [{ at: 0, slot: 0 }, { at: 1, slot: 1 }] },
] };
for (const mode of ['base', 'override']) {
  for (const pattern of ['solid', 'gradient', 'hd.auroraDrift']) {
    test(`authored ${mode} palette matches preview for ${pattern}`, () => {
      const times = frames(0, 1000);
      const original = resolveEffect(pattern);
      const effect = original ? { ...original, palette: null } : null;
      const selected = mode === 'base' ? { basePalette: AUTHORED } : { overridePalette: AUTHORED, paletteOverride: AUTHORED.colours.map(parseHex) };
      const look = { pattern, ...LOOK, split: 2, ...(mode === 'base' ? { basePalette: AUTHORED } : {}) };
      const rendered = rigRun(PARS, times, () => ({ ...look, ...selected, effect }));
      const sample = createPreviewSampler([{ timeMs: 0, action: 'patch', data: look }], GRID,
        { ...selected, paletteOverride: mode === 'override' ? AUTHORED.colours : null, resolveEffect: () => effect });
      const preview = previewRun(sample, PARS, times);
      assertSame(rendered, preview, times);
      assert.ok(preview.some((lights) => lights.some((c) => c.a > 0 && c.uv > 0)), 'amber and UV survive rendering');
    });
  }
}

for (const policy of ['max', 'hold', 'exclude']) {
  test(`hardware ${policy} playback matches preview and backward seeks`, () => {
    const fixtures = RIG.map((f, i) => ({ ...f, hardware: { maxFlashHz: i === 0 ? 20 : 1, minTransitionMs: 40 }, admission: policy }));
    const hardware = { technologies: {}, products: {} };
    const profiles = Object.fromEntries(fixtures.map((f) => [f.profileId, getProfile(f)]));
    const times = frames(0, 2500);
    const effect = OWN.twinkle8;
    const rendered = rigRun(fixtures, times, () => ({ pattern: 'twinkle8', effect, hardware }), true);
    const sample = createPreviewSampler([{ timeMs: 0, action: 'patch', data: { pattern: 'twinkle8', ...LOOK } }], GRID,
      { resolveEffect, hardware, profiles });
    assertSame(rendered, previewRun(sample, fixtures, times), times);
    const backwards = [...times].reverse();
    assertSame([...rendered].reverse(), previewRun(sample, fixtures, backwards), backwards);
  });
}

test('classic patterns obey individual limits in renderer and preview', () => {
  const fixtures = RIG.map((f, i) => ({ ...f, hardware: { maxFlashHz: i === 0 ? 20 : 1, minTransitionMs: 50 } }));
  const hardware = { technologies: {}, products: {} }, times = frames(0, 2500);
  const profiles = Object.fromEntries(fixtures.map((f) => [f.profileId, getProfile(f)]));
  const look = { ...LOOK, pattern: 'hit', beatDivision: 4 };
  const rendered = rigRun(fixtures, times, () => ({ ...look, hardware }), true);
  const sample = createPreviewSampler([{ timeMs: 0, action: 'patch', data: look }], GRID, { hardware, profiles });
  assertSame(rendered, previewRun(sample, fixtures, times), times);
});

test('legacy strobe on a rate-limited Hue matches preview', () => {
  const fixtures = [{ ...LAMP, hardware: { maxFlashHz: 2, minTransitionMs: 40 } }];
  const hardware = { technologies: {}, products: {} }, times = frames(0, 2000);
  const profiles = { [LAMP.profileId]: getProfile(LAMP) };
  const look = { ...LOOK, pattern: 'strobe', strobeSpeed: 255 };
  const rendered = rigRun(fixtures, times, () => ({ ...look, hardware }), true);
  const sample = createPreviewSampler([{ timeMs: 0, action: 'patch', data: look }], GRID, { hardware, profiles });
  assertSame(rendered, previewRun(sample, fixtures, times), times);
  assert.ok(rendered.some((frame) => frame[0].r === 0));
  assert.ok(rendered.some((frame) => frame[0].r > 0));
});

test('drawn programs keep preview/output parity under device limits and overlay replacement', () => {
  const times = frames(0, 3000), hardware = { technologies: {}, products: {} };
  const fixtures = [...PARS.slice(0, 2), LAMP].map((f) => ({ ...f, hardware: { maxFlashHz: 1, minTransitionMs: 0 } }));
  const profiles = Object.fromEntries(fixtures.map((f) => [f.profileId, getProfile(f)]));
  for (const fn of ['ramp-up', 'random', 'break']) {
    const look = { pattern: 'strobe', strobeFunction: fn, strobeSpeed: 255, ...LOOK };
    const outputs = rigRun(fixtures, times, () => ({ ...look, hardware }));
    const sample = createPreviewSampler([{ timeMs: 0, action: 'patch', data: look }], GRID, { hardware, profiles, safety: ACK });
    assertSame(outputs, previewRun(sample, fixtures, times), times, fn);
  }
  const program = validateSpec({ kind: 'strobe', params: { function: 'ramp-up', speed: 255, continueBetween: false } });
  const overlay = voice('beam-program', program, { tier: 'strobe', targets: [fixtures[0].id] });
  const outputs = rigRun(fixtures, times, () => ({ pattern: 'strobe', strobeFunction: 'break', strobeSpeed: 255,
    hardware, safety: ACK, voices: [overlay] }));
  const sample = createPreviewSampler([
    { timeMs: 0, action: 'patch', data: { pattern: 'strobe', strobeFunction: 'break', strobeSpeed: 255, ...LOOK } },
    { timeMs: 0, action: 'voice', data: { id: overlay.id, effect: program, tier: 'strobe', targets: overlay.targets, launchSeq: 1 } },
  ], GRID, { hardware, profiles, safety: ACK });
  assertSame(outputs, previewRun(sample, fixtures, times), times, 'program overlay');
});

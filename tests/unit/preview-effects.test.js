import { parseHex } from '../../src/shared/palette-model.ts';
// The rehearsal preview plays the party effects as the rig does: a base
// effect in place of the look's pattern, stepped through the renderer's own
// layer on the engine's 44 Hz frame grid. Each parity test drives the real
// renderer through the same frames and compares bytes.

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
import { createPreviewSampler } from '../../src/shared/preview.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { isHueProfile } from '../../src/shared/hue-lamp.ts';
import { hueSectionColour } from '../../src/shared/hue-colour.ts';

const fixture = (id, address, profileId = BUILTIN_PROFILE_ID, extra = {}) => ({
  id, address, universe: 0, profileId, maxBrightness: 255, override: null,
  position: null, group: null, geometry: null, hue: false, ...extra,
});

// Ids that are not slot numbers, and a Hue lamp among the pars.
const PARS = [fixture(10, 1), fixture(11, 13), fixture(12, 25), fixture(13, 37)];
const LAMP = fixture(14, 60, HUE_COLOR_PROFILE_ID, { hue: true, output: { protocol: 'hue', channels: [1] } });
const RIG = [...PARS, LAMP];

const preset = (id) => { const row = presetById(id); assert.ok(row && !row.legacy, id); return row.spec; };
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
// The look's own tempo, as the preview counts it, so both sides read one beat position.
const beat = (ms) => (ms / 60000) * LOOK.bpm;
const ACK = { hdFlashIntervalMs: 350, acknowledged: true };

/** The engine's frames from `from` to `to`, on the grid from 0. */
const frames = (from, to) => {
  const out = [];
  for (let k = Math.ceil(from / FRAME_MS - 1e-9); k * FRAME_MS <= to + 1e-6; k++) out.push(k * FRAME_MS);
  return out;
};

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

/** The renderer at each of `times`; `at(t)` gives that frame's input fields and, optionally, its reading (the look's tempo otherwise). */
function rigRun(fixtures, times, at, hueRgb = false) {
  const store = universes.createUniverseStore(universes.allocateShared());
  const renderer = createRenderer({ profileOf: getProfile, profilesRevision, now: times[0] });
  return times.map((t) => {
    const { reading, ...patch } = at(t);
    const { bpm: _bpm, ...look } = patch;
    renderer.frame({ ...BASE_INPUT, fixtures, ...look }, reading ?? { beatPos: beat(t), bpm: LOOK.bpm, epoch: 0 }, t, store, 0);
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

// ── Going back ──────────────────────────────────────────────────────────────

// A look that counts its frames.
const COUNTED = { pattern: 'probe', ...LOOK };

test("recent backward seeks replay at most one second", () => {
  const r = buildRig(RIG, getProfile);
  const options = { resolveEffect, safety: ACK };
  const sample = createPreviewSampler(COUNTED, options);
  const fresh = (t) => createPreviewSampler(COUNTED, options)(t, RIG, COLOR_PRESETS, r);
  sample(16000, RIG, COLOR_PRESETS, r);
  // A second back at a time, on the grid and between frames.
  for (let t = 15500; t >= 500; t -= 1000 + 1 / 3) {
    const before = probeRenders;
    const out = sample(t, RIG, COLOR_PRESETS, r);
    // The probe renders once a frame: a second's frames, and one for a moment between two.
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
  const bounded = createPreviewSampler(COUNTED, options);
  bounded(70000, RIG, COLOR_PRESETS, r);
  assert.ok(renders(bounded, 55500) <= 23, 'from the copy at 55 s');
  bounded(3000, RIG, COLOR_PRESETS, r);
  assert.ok(renders(bounded, 60500) <= 23, 'from the copy at 60 s');
  assert.ok(renders(bounded, 55600) <= 28, 'the copy at 55 s was used lately: kept');
  assert.ok(renders(bounded, 59500) > 100, 'the copies at 56–59 s are gone: from the one at 55 s');
  // Far enough apart that copies keep giving way to newer ones.
  const sample = createPreviewSampler(COUNTED, options);
  const fresh = (t) => createPreviewSampler(COUNTED, options)(t, RIG, COLOR_PRESETS, r);
  for (const t of [70000, 3000, 65000, 20000.5, 50000, 33333, 69000, 1000, 45454.5, 39990, 40010, 12]) {
    assert.deepStrictEqual(sample(t, RIG, COLOR_PRESETS, r), fresh(t), `at ${t}`);
  }
});

test("in-frame samples leave the frame cursor unchanged", () => {
  const sample = createPreviewSampler(COUNTED, { resolveEffect });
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
  const fixtures = PARS;
  const times = frames(0, 400);
  const rig = rigRun(fixtures, times, () => ({ pattern: 'wave-once', effect: OWN['wave-once'] }));
  const twice = createPreviewSampler({ pattern: 'wave-once', ...LOOK }, { resolveEffect });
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
  // The wave played once keeps a queued colour change for its next render, so a render too many shows.
  const look = { pattern: 'wave-once', ...LOOK };
  const r = buildRig(RIG, getProfile);
  const onGrid = createPreviewSampler(look, { resolveEffect });
  const between = createPreviewSampler(look, { resolveEffect });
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
  assert.deepStrictEqual(createPreviewSampler(look, { resolveEffect })(1200, RIG, COLOR_PRESETS, r), a.at(-1));
  // A moment between two frames is the rig's frames before it, then one at that moment.
  const times = [...frames(0, 350), 350];
  const late = createPreviewSampler(look, { resolveEffect })(350, RIG, COLOR_PRESETS, r);
  const rig = rigRun(RIG, times, () => ({ pattern: 'wave-once', effect: OWN['wave-once'] }));
  assertSame(rig.slice(-1), [late], [350]);
});

test("only grid frames mutate preview history", () => {
  const sample = createPreviewSampler(COUNTED, { resolveEffect });
  // The look's first render is the frame at 0 ms, its k-th the frame k - 1 after.
  const renders = (t) => sample(t, PARS, COLOR_PRESETS)[0].r;
  assert.strictEqual(renders(2 * FRAME_MS), 3);
  assert.strictEqual(renders(2 * FRAME_MS), 3, 'the same frame again');
  assert.strictEqual(renders(10 * FRAME_MS), 11);
  assert.strictEqual(renders(10 * FRAME_MS + 5), 12, 'a moment after it: one more render, on a copy');
  assert.strictEqual(renders(10 * FRAME_MS + 5), 12);
  assert.strictEqual(renders(11 * FRAME_MS), 12, 'and the next frame is still the twelfth');
  assert.strictEqual(renders(40), 3, 'back before the frame at 45.5 ms: two frames and one render, at 40');
  assert.strictEqual(renders(20), 2, 'the frame at 0 ms and one render, at 20');
  assert.strictEqual(renders(5 * FRAME_MS), 6);
  assert.strictEqual(renders(30 * FRAME_MS), 31);
});

// ── Safety, Hue lamps and the party flash limit ─────────────────────────────

test("preview rapid effects respect safety admission", () => {
  const times = frames(0, 600);
  const strobe = preset('ldj.TrueStrobe');
  const run = (options, safety) => {
    const preview = previewRun(createPreviewSampler({ pattern: 'ldj.TrueStrobe', ...LOOK }, { resolveEffect, ...options }), RIG, times);
    const rig = rigRun(RIG, times, () => ({ pattern: 'ldj.TrueStrobe', effect: strobe, ...(safety ? { safety } : {}) }));
    assertSame(rig, preview, times, JSON.stringify(options));
    return preview;
  };
  const gated = run({}, null);
  assert.ok(gated.every((o) => o.every((c) => c.r === 0 && c.g === 0 && c.b === 0)), 'dark until acknowledged');
  const open = run({ safety: ACK }, ACK);
  assert.ok(open.some((o) => o[0].r + o[0].g + o[0].b > 0), 'acknowledged: it plays');
});

test("pattern-layer flash looks follow the Hue strobe setting once acknowledged", () => {
  const times = frames(0, 1010);
  const profileOnly = fixture(15, 70, HUE_COLOR_PROFILE_ID);
  const fixtures = [PARS[0], LAMP, profileOnly];
  // Before the acknowledgement both hold them dark.
  for (const [hueStrobe, safety] of [['flash', ACK], ['pulse', ACK], ['flash', { hdFlashIntervalMs: 350, acknowledged: false }]]) {
    const ring = previewRun(createPreviewSampler({ pattern: 'ring-strobe', ...LOOK }, { hueStrobe, safety }), fixtures, times);
    const rig = rigRun(fixtures, times, () => ({ pattern: 'ring-strobe', hueStrobe, safety, patternAnchor: { step: 0, epoch: 0 } }));
    assertSame(rig, ring, times, `ring-strobe ${hueStrobe} ${safety.acknowledged}`);
  }
});

test("preview flash guards match rig output", () => {
  const trimmed = [{ ...PARS[0], maxBrightness: 100 }, PARS[1], PARS[2], LAMP];
  const times = frames(0, 1500);
  for (const hueStrobe of ['flash', 'pulse']) {
    for (const [pattern, spec] of [['twinkle8', OWN.twinkle8], ['ldj.ScatterStrobe', preset('ldj.ScatterStrobe')], ['ldj.MatrixPulse', preset('ldj.MatrixPulse')]]) {
      const preview = previewRun(createPreviewSampler({ pattern, ...LOOK }, { resolveEffect, hueStrobe, safety: ACK }), trimmed, times);
      const rig = rigRun(trimmed, times, () => ({ pattern, effect: spec, hueStrobe, safety: ACK }));
      assertSame(rig, preview, times, `${pattern} ${hueStrobe}`);
    }
  }
  // The limit bites: eight rises a second asked for, at most three admitted on the full-trim par.
  const twinkle = previewRun(createPreviewSampler({ pattern: 'twinkle8', ...LOOK }, { resolveEffect }), trimmed, times);
  const bright = twinkle.map((o) => o[1].r > 140);
  const rises = bright.filter((on, i) => on && !bright[i - 1]).length;
  assert.ok(rises >= 3 && rises <= 5, `${rises} rises in 1.5 s`);
});

// ── What the sampler is handed ──────────────────────────────────────────────

test("preview history resets only when its inputs change", () => {
  // The fade cycle in the look's own colours, so the colour table shows.
  const specs = { 'fade-look': validateSpec({ kind: 'ldj.FadeCycle', params: { cadence: 1 }, palette: null }) };
  const resolver = (id) => specs[id] ?? resolveEffect(id);
  const look = { pattern: 'fade-look', ...LOOK };
  const sample = createPreviewSampler(look, { resolveEffect: resolver });
  const fresh = (fixtures, presets = COLOR_PRESETS) =>
    createPreviewSampler(look, { resolveEffect: resolver })(900, fixtures, presets, buildRig(fixtures, getProfile));
  // The same samples of a look that counts its frames.
  const counted = createPreviewSampler(COUNTED, { resolveEffect });
  for (const t of frames(0, 500)) {
    sample(t, RIG, COLOR_PRESETS, buildRig(RIG, getProfile));
    counted(t, RIG, COLOR_PRESETS, buildRig(RIG, getProfile));
  }
  // Rebuilt, equal: the history carries on, nothing starts again.
  let inits = probeInits;
  const copies = RIG.map((f) => ({ ...f }));
  const presets = COLOR_PRESETS.map((c) => ({ ...c }));
  const out = sample(900, copies, presets, buildRig(copies, getProfile));
  assert.strictEqual(counted(900, copies, presets, buildRig(copies, getProfile))[3].r, 41, 'forty frames and the moment at 900');
  assert.strictEqual(probeInits, inits, 'no state started again');
  assert.deepStrictEqual(out, fresh(RIG));
  // The output is the caller's: changing it changes nothing here.
  out[0].r = 7; out.length = 1;
  assert.deepStrictEqual(sample(900, RIG, COLOR_PRESETS, buildRig(RIG, getProfile)), fresh(RIG));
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
    inits = probeInits;
    counted(900, fixtures, COLOR_PRESETS, buildRig(fixtures, getProfile));
    assert.strictEqual(probeInits, inits + 1, 'the changed rig starts the look again');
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
  const out = createPreviewSampler({ pattern: 'no-such-look', ...LOOK }, { resolveEffect })(100, PARS, COLOR_PRESETS);
  assert.deepStrictEqual(out.map((c) => [c.r, c.g, c.b]), PARS.map(() => [255, 0, 0]));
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
      const sample = createPreviewSampler(look,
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
    const sample = createPreviewSampler({ pattern: 'twinkle8', ...LOOK }, { resolveEffect, hardware, profiles });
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
  const sample = createPreviewSampler(look, { hardware, profiles });
  assertSame(rendered, previewRun(sample, fixtures, times), times);
});

test('legacy strobe on a rate-limited Hue matches preview', () => {
  const fixtures = [{ ...LAMP, hardware: { maxFlashHz: 2, minTransitionMs: 40 } }];
  const hardware = { technologies: {}, products: {} }, times = frames(0, 2000);
  const profiles = { [LAMP.profileId]: getProfile(LAMP) };
  const look = { ...LOOK, pattern: 'strobe', strobeSpeed: 255 };
  const rendered = rigRun(fixtures, times, () => ({ ...look, hardware }), true);
  const sample = createPreviewSampler(look, { hardware, profiles });
  assertSame(rendered, previewRun(sample, fixtures, times), times);
  assert.ok(rendered.some((frame) => frame[0].r === 0));
  assert.ok(rendered.some((frame) => frame[0].r > 0));
});

test('drawn programs keep preview/output parity under device limits', () => {
  const times = frames(0, 3000), hardware = { technologies: {}, products: {} };
  const fixtures = [...PARS.slice(0, 2), LAMP].map((f) => ({ ...f, hardware: { maxFlashHz: 1, minTransitionMs: 0 } }));
  const profiles = Object.fromEntries(fixtures.map((f) => [f.profileId, getProfile(f)]));
  for (const fn of ['ramp-up', 'random', 'break']) {
    const look = { pattern: 'strobe', strobeFunction: fn, strobeSpeed: 255, ...LOOK };
    const outputs = rigRun(fixtures, times, () => ({ ...look, hardware }));
    const sample = createPreviewSampler(look, { hardware, profiles, safety: ACK });
    assertSame(outputs, previewRun(sample, fixtures, times), times, fn);
  }
});

// Import api helper first so server stores bind to an isolated temp dir.
import { startApi } from '../helpers/api.js';

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

import { ALL_PALETTES, OFFERED_PALETTES } from '../../src/server/palette-catalogue.ts';
import { PaletteStore } from '../../src/server/palette-store.ts';
import { applyPatch } from '../../src/server/patch.ts';
import { COLOR_PRESETS, PATTERNS, PRESET_ROWS } from '../../src/server/presets.ts';
import { createRenderer } from '../../src/server/renderer.ts';
import { state } from '../../src/server/state.ts';
import { createUniverseStore } from '../../src/server/universes.ts';
import { colourMixer, isPale, mixColours, PALE_SATURATION } from '../../src/shared/color.ts';
import { stopAt, wheelPick, wheelPlace } from '../../src/shared/colour-wheel.ts';
import { CATALOGUE, FAMILIES, presetById } from '../../src/shared/effects/index.ts';
import { withEffectColours } from '../../src/shared/effect-colours.ts';
import { parseHex, resolveGradient, toHex } from '../../src/shared/palette-model.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { roomSceneSchema } from '../../src/shared/room-scene.ts';
import { buildUnitSpace } from '../../src/shared/space.ts';
import LiveDirector from '../../src/show/live-director.ts';

function buildFixtureRig() {
  const rgbwauv = { id: 'rgbwauv', name: 'rgbwauv', channelCount: 7, channelMap: { dimmer: 0, red: 1, green: 2, blue: 3, white: 4, amber: 5, uv: 6 } };
  const rgb = { id: 'rgb', name: 'rgb', channelCount: 4, channelMap: { dimmer: 0, red: 1, green: 2, blue: 3 } };
  const profiles = new Map([['rgbwauv', rgbwauv], ['rgb', rgb]]);
  const fixtures = [
    { id: 1, profileId: 'rgbwauv', universe: 0, address: 1, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 25, y: 50, height: 50 } },
    { id: 2, profileId: 'rgb', universe: 0, address: 10, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 75, y: 50, height: 50 } },
  ];
  const profileOf = (fix) => profiles.get(fix.profileId);
  const rig = buildRig(fixtures, profileOf);
  const room = roomSceneSchema.parse({
    version: 1, name: 'Test room', bounds: { width: 6, depth: 5, height: 3 }, bindings: [],
    anchors: [{ id: 'speakerLeft', position: { x: -2, y: 0.5, z: -2 } }, { id: 'speakerRight', position: { x: 2, y: 0.5, z: -2 } }],
    listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
  });
  const base = {
    running: true, pattern: 'solid', colorA: 0, colorB: 5, colorC: 2, colorD: 4, beatDivision: 1, split: null, pixelMap: 'stage',
    strobeSpeed: 0, strobeFunction: 'standard', masterDimmer: 255, masterBlackout: false, energy: null, showDynamics: null,
    patternAnchor: { step: 0, epoch: 1 }, fade: null, syncTest: null, fixtures, universes: [0],
    safety: { acknowledged: true, hdFlashIntervalMs: 0 }, hueStrobe: 'flash', audioMode: 'tempo',
  };
  return { fixtures, profileOf, space: buildUnitSpace(rig, room), base };
}

function readPar(store, address = 1) {
  const d = store.getBuffer(0);
  const b = address - 1;
  return { dim: d[b], r: d[b + 1], g: d[b + 2], b: d[b + 3], w: d[b + 4], a: d[b + 5], uv: d[b + 6] };
}

function readRgb(store, address = 10) {
  const d = store.getBuffer(0);
  const b = address - 1;
  return { dim: d[b], r: d[b + 1], g: d[b + 2], b: d[b + 3] };
}

function hsvSaturation(c) {
  const hi = Math.max(c.r, c.g, c.b);
  const lo = Math.min(c.r, c.g, c.b);
  return hi > 0 ? (hi - lo) / hi : 0;
}

let client;

async function loadClientModules() {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const entries = [
    path.join(root, 'public-src', 'state.js'),
    path.join(root, 'public-src', 'colour-target.js'),
    path.join(root, 'public-src', 'components', 'Effects.jsx'),
  ];
  const stdin = entries.map((entry, i) => `export * as m${i} from ${JSON.stringify(entry)};`).join('\n');
  const result = await esbuild.build({
    stdin: { contents: stdin, resolveDir: root, loader: 'js' },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    plugins: [{
      name: 'stub-ui-deps',
      setup(build) {
        build.onResolve({ filter: /^socket\.io-client$/ }, () => ({ path: 'sio', namespace: 'stub' }));
        build.onLoad({ filter: /^sio$/, namespace: 'stub' }, () => ({
          contents: 'export function io() { const h = new Map(); return { connected: true, active: false, auth: {}, emitted: [], on(e, f) { (h.get(e) || h.set(e, []).get(e)).push(f); }, emit(e, p, ack) { this.emitted.push([e, p]); if (typeof ack === "function") ack(); }, connect() {}, close() {} }; }',
          loader: 'js',
        }));
        build.onResolve({ filter: /(Inspector|Strobe|NowPlaying|Photosensitivity|StageView)\.jsx$/ }, (args) => ({ path: args.path, namespace: 'noop' }));
        build.onLoad({ filter: /.*/, namespace: 'noop' }, () => ({
          contents: 'export const Inspector = () => null, effectHasSettings = () => false, familyOf = () => null, Strobe = () => null, NowPlaying = () => null, PictureLayers = () => null, Photosensitivity = () => null, acknowledgeThen = async (f) => f(), StageView = () => null;',
          loader: 'js',
        }));
      },
    }],
  });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  return { stateMod: mod.m0, colourTarget: mod.m1, effectsUi: mod.m2 };
}

describe('colours-and-looks core colour behaviour', () => {
  before(async () => {
    client = await loadClientModules();
  });

  it('explicit white modes still emit white', () => {
    const { profileOf, space, base } = buildFixtureRig();
    const store = createUniverseStore();

    for (const presetIdx of [9, 10]) {
      const renderer = createRenderer({ profileOf, now: 0 });
      renderer.setSpace(space);
      renderer.frame({ ...base, pattern: 'solid', colorA: presetIdx }, { beatPos: 0, bpm: 120, epoch: 1 }, 100, store, 0);
      const rgbw = readPar(store, 1);
      const rgbOnly = readRgb(store, 10);
      assert.equal(rgbw.dim, 255, `${COLOR_PRESETS[presetIdx].name} dimmer must be full`);
      assert.equal(rgbw.w, 255, `${COLOR_PRESETS[presetIdx].name} must drive white die`);
      assert.equal(isPale(rgbOnly), true, `${COLOR_PRESETS[presetIdx].name} must fold white onto RGB fixtures`);
    }

    const whiteOff = ALL_PALETTES.find((p) => p.id === 'whiteOff');
    assert.ok(whiteOff, 'whiteOff palette must exist');
    const whitePalRenderer = createRenderer({ profileOf, now: 0 });
    whitePalRenderer.setSpace(space);
    whitePalRenderer.frame(
      { ...base, pattern: 'v2.wash', effect: presetById('v2.wash').spec, paletteOverride: whiteOff.colours.map(parseHex) },
      { beatPos: 0, bpm: 120, epoch: 1 }, 100, store, 0,
    );
    const palOut = readPar(store, 1);
    assert.deepEqual([palOut.r, palOut.g, palOut.b], [255, 255, 255], 'whiteOff palette must emit pure RGB white');

    const whiteStrobe = presetById('energy.whiteStrobe');
    const strobeRenderer = createRenderer({ profileOf, now: 0 });
    strobeRenderer.setSpace(space);
    strobeRenderer.frame(
      { ...base, pattern: whiteStrobe.id, effect: whiteStrobe.spec },
      { beatPos: 0, bpm: 120, epoch: 1 }, 0, store, 0,
    );
    const strobeOut = readPar(store, 1);
    assert.deepEqual([strobeOut.r, strobeOut.g, strobeOut.b, strobeOut.w], [255, 255, 255, 255], 'white strobe must emit full RGBW white');

    const blinder = presetById('energy.blinder');
    const blinderRenderer = createRenderer({ profileOf, now: 0 });
    blinderRenderer.setSpace(space);
    blinderRenderer.frame(
      { ...base, pattern: blinder.id, effect: blinder.spec },
      { beatPos: 0, bpm: 120, epoch: 1 }, 100, store, 0,
    );
    const blinderOut = readPar(store, 1);
    assert.deepEqual([blinderOut.r, blinderOut.g, blinderOut.b, blinderOut.w], [255, 255, 255, 255], 'blinder must emit full RGBW white');
  });

  it('show palette persists across effect switches and Auto look changes', async (t) => {
    const api = await startApi(t);
    const palettesRes = await api.call('GET', '/api/palettes');
    assert.equal(palettesRes.status, 200);
    assert.deepEqual(palettesRes.body.builtin.map((p) => p.id), OFFERED_PALETTES.map((p) => p.id));

    await api.call('POST', '/api/safety/acknowledge');
    const setOverride = await api.call('PUT', '/api/palette-override', { paletteId: 'tycStation' });
    assert.equal(setOverride.status, 200);
    assert.deepEqual(setOverride.body.paletteOverride, ['#0000FF', '#FF0000']);

    const { profileOf, space, base } = buildFixtureRig();
    const store = createUniverseStore();
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);

    const renderCurrentState = (beat, nowMs) => {
      const preset = presetById(state.pattern);
      const effect = preset && !preset.legacy ? withEffectColours(state.pattern, preset.spec, state.effectColours) : null;
      renderer.frame({
        ...base,
        pattern: state.pattern,
        effect,
        colorA: state.colorA,
        colorB: state.colorB,
        colorC: state.colorC,
        colorD: state.colorD,
        basePalette: state.basePalette,
        overridePalette: state.overridePalette,
        paletteOverride: state.paletteOverride,
        energy: state.energyOverride,
        audioMode: 'reactive',
        audio: {
          t: nowMs / 1000, rms: 0.7, power: 0.7, dominantHz: 440,
          party: { full: 0.85, bass: 0.9, mid: 0.7, high: 0.8 },
          disco: { hit: [true, true, true], gate: [0.9, 0.8, 0.8], level: [0.9, 0.8, 0.8], peakHit: true, neural: { mainFrequency: 500, amplitude: 0.8 } },
          spl: { db: -6, level: 0.85, beat: 'loud', section: 'loud', eventT: nowMs / 1000 },
        },
      }, { beatPos: beat, bpm: 120, epoch: 1 }, nowMs, store, 0);
      return [readPar(store, 1), readRgb(store, 10)];
    };

    let clock = 0;
    for (const patternId of ['solid', 'v2.wash', 'v2.bigRoomWave', 'party.ice', 'chase']) {
      const res = await api.call('POST', `/api/pattern/${encodeURIComponent(patternId)}`);
      assert.equal(res.status, 200);
      assert.deepEqual(state.paletteOverride.map(toHex), ['#0000FF', '#FF0000'], `override lost after switching to ${patternId}`);
      let lit = 0;
      for (let s = 0; s < 6; s++) {
        clock += 500;
        const [par, rgb] = renderCurrentState(clock / 500, clock);
        for (const out of [par, rgb]) {
          if (out.r + out.g + out.b > 0) {
            lit++;
            assert.equal(out.g, 0, `${patternId} leaked green (${out.g}) outside TycStation blue/red override`);
          }
        }
      }
      assert.ok(lit > 0, `expected lit frames for ${patternId}`);
    }

    let nowMs = 10_000;
    const director = new LiveDirector({
      applyPatch: (patch) => applyPatch(patch, { origin: 'automation' }),
      patterns: [...PATTERNS, ...PRESET_ROWS],
      pixels: () => true,
      now: () => nowMs,
      setTimer: () => 1,
      clearTimer: () => {},
    });
    t.after(() => director.stop());

    const seenPatterns = new Set();
    const seenColorSlots = new Set();
    director.start();
    seenPatterns.add(state.pattern);
    seenColorSlots.add(`${state.colorA},${state.colorB},${state.colorC},${state.colorD}`);

    const events = [
      { type: 'TRANSITION', data: { to: 'high' } },
      { type: 'TRANSITION', data: { to: 'low' } },
      ...Array.from({ length: 16 }, () => ({ type: 'BAR' })),
      { type: 'DROP' },
    ];
    let autoLit = 0;
    for (const ev of events) {
      nowMs += 500;
      director.onReading({ bpm: 128, locked: true, energy: 0.75, generation: 1, bands: { sub: 0.7, bass: 0.8, mid: 0.5, high: 0.6, presence: 0.5 } });
      director.onEvent(ev);
      seenPatterns.add(state.pattern);
      seenColorSlots.add(`${state.colorA},${state.colorB},${state.colorC},${state.colorD}`);
      assert.deepEqual(state.paletteOverride.map(toHex), ['#0000FF', '#FF0000'], `Auto event ${ev.type} cleared Show palette override`);
      const [par, rgb] = renderCurrentState(nowMs / 500, nowMs);
      for (const out of [par, rgb]) {
        if (out.r + out.g + out.b > 0) autoLit++;
        assert.equal(out.g, 0, `Auto look ${state.pattern} leaked green (${out.g}) while TycStation override active`);
      }
    }
    assert.ok(autoLit > 0, 'Auto looks must emit lit frames under Show palette override');
    assert.ok(seenPatterns.size >= 2, 'Auto director must switch looks across events');
    assert.ok(seenColorSlots.size >= 3, 'Auto director must rotate underlying colour slots');

    director.stop();
    await api.call('POST', '/api/pattern/solid');
    const changed = await api.call('PUT', '/api/palette-override', { colours: ['#00FF00'] });
    assert.equal(changed.status, 200);
    clock += 500;
    const [greenPar] = renderCurrentState(clock / 500, clock);
    assert.deepEqual([greenPar.r, greenPar.g, greenPar.b], [0, 255, 0], 'changing Show override updates rendered frames');

    const cleared = await api.call('DELETE', '/api/palette-override');
    assert.equal(cleared.status, 200);
    assert.equal(state.paletteOverride, null);
    await api.call('POST', '/api/set', { pattern: 'solid', colorA: 0, basePalette: null });
    clock += 500;
    const [redPar] = renderCurrentState(clock / 500, clock);
    assert.deepEqual([redPar.r, redPar.g, redPar.b], [255, 0, 0], 'clearing override restores look colours');
  });

  it('dragging a colour on the wheel drops hidden white, amber, and UV channels', async (t) => {
    const api = await startApi(t);
    const { profileOf, space, base } = buildFixtureRig();
    const store = createUniverseStore();
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);

    const hiddenDieSources = [
      toHex(COLOR_PRESETS[9]),
      toHex(COLOR_PRESETS[1]),
      toHex(COLOR_PRESETS[13]),
      '#402010FF80C0',
    ];

    for (const sourceHex of hiddenDieSources) {
      const beforeRes = await api.call('POST', '/api/set', { pattern: 'solid', basePalette: { colours: [sourceHex] } });
      assert.equal(beforeRes.status, 200);
      renderer.frame({ ...base, pattern: 'solid', basePalette: state.basePalette }, { beatPos: 0, bpm: 120, epoch: 1 }, 100, store, 0);
      const beforeOut = readPar(store, 1);
      assert.ok(beforeOut.w > 0 || beforeOut.a > 0 || beforeOut.uv > 0, `source ${sourceHex} must initially carry hidden dies`);

      const rimPoint = wheelPlace(240, 1);
      const picked = wheelPick(rimPoint.x, rimPoint.y);
      const draggedHex = stopAt(sourceHex, picked.hue, picked.saturation);
      const parsedDragged = parseHex(draggedHex);
      assert.deepEqual([parsedDragged.w, parsedDragged.a, parsedDragged.uv], [0, 0, 0], `stopAt(${sourceHex}) must drop W/A/UV`);

      const afterRes = await api.call('POST', '/api/set', { pattern: 'solid', basePalette: { colours: [draggedHex] } });
      assert.equal(afterRes.status, 200);
      renderer.frame({ ...base, pattern: 'solid', basePalette: state.basePalette }, { beatPos: 1, bpm: 120, epoch: 1 }, 600, store, 0);
      const afterOut = readPar(store, 1);
      assert.equal(afterOut.w, 0, `dragged wheel colour from ${sourceHex} leaked white channel`);
      assert.equal(afterOut.a, 0, `dragged wheel colour from ${sourceHex} leaked amber channel`);
      assert.equal(afterOut.uv, 0, `dragged wheel colour from ${sourceHex} leaked UV channel`);
      assert.ok(afterOut.b > 200 && afterOut.r === 0 && afterOut.g === 0, `expected pure saturated blue, got ${JSON.stringify(afterOut)}`);
      assert.equal(isPale(afterOut), false);
    }
  });

  it('colour interpolation follows saturated hues without pale midpoints', () => {
    const opposingPairs = [
      ['#FF0000', '#00FFFF'],
      ['#0000FF', '#FFFF00'],
      ['#00FF00', '#FF00FF'],
      ['#00E1FF', '#FF0096'],
    ];

    for (const [hexA, hexB] of opposingPairs) {
      const a = parseHex(hexA);
      const b = parseHex(hexB);
      const lch = colourMixer(a, b);
      const rgbGrad = resolveGradient({ gradients: [{ name: 'g', space: 'rgb', wrap: false, stops: [{ at: 0, slot: 0 }, { at: 1, slot: 1 }] }], gradient: 'g' }, [a, b]);
      const lchGrad = resolveGradient({ gradients: [{ name: 'g', space: 'oklch', wrap: false, stops: [{ at: 0, slot: 0 }, { at: 1, slot: 1 }] }], gradient: 'g' }, [a, b]);

      assert.deepEqual(mixColours(a, b, 0), a);
      assert.deepEqual(mixColours(a, b, 1), b);
      assert.deepEqual(lch(0), a);
      assert.deepEqual(lch(1), b);

      let minMixSat = 1;
      let minLchSat = 1;
      for (let i = 0; i <= 64; i++) {
        const t = i / 64;
        const mixed = mixColours(a, b, t);
        const lchCol = lch(t);
        const gRgb = rgbGrad.sample(t);
        const gLch = lchGrad.sample(t);
        for (const col of [mixed, lchCol, gRgb, gLch]) {
          assert.equal(isPale(col), false, `${hexA} <-> ${hexB} turned pale at t=${t}: ${JSON.stringify(col)}`);
        }
        minMixSat = Math.min(minMixSat, hsvSaturation(mixed));
        minLchSat = Math.min(minLchSat, hsvSaturation(lchCol));
      }
      assert.ok(minMixSat >= 0.99, `mixColours ${hexA}<->${hexB} saturation dropped to ${minMixSat}`);
      assert.ok(minLchSat > PALE_SATURATION + 0.1, `colourMixer ${hexA}<->${hexB} saturation dropped to ${minLchSat}`);
    }
  });

  it('colour edits target active look consistently and palette CRUD updates the library', async (t) => {
    const api = await startApi(t);
    const { stateMod, colourTarget } = client;
    const { store, librarySig, patchLibrary } = stateMod;
    const { useColourTarget, mainPalettePatch } = colourTarget;

    const effectsRes = await api.call('GET', '/api/effects');
    assert.equal(effectsRes.status, 200);
    librarySig.value = {
      status: 'ready',
      families: effectsRes.body.families,
      builtin: effectsRes.body.builtin,
      user: effectsRes.body.user,
      palettes: effectsRes.body.palettes,
    };

    store.applySnapshot({
      seq: 1,
      state: {
        pattern: 'solid',
        effectColours: null,
        basePalette: null,
        overridePalette: null,
        paletteOverride: null,
        colorPresets: COLOR_PRESETS,
        colorA: 0, colorB: 5, colorC: 2, colorD: 4,
      },
    });
    const classicTarget = useColourTarget('main');
    assert.equal(classicTarget.spec, null);
    const classicEdit = classicTarget.patch({ colours: ['#00FF00', '#0000FF'] });
    assert.deepEqual(classicEdit, { basePalette: { colours: ['#00FF00', '#0000FF'] } });
    assert.deepEqual(mainPalettePatch(classicTarget, OFFERED_PALETTES[0], 4), { palette: 'solarPunch', paletteSize: 4 });
    const classicSet = await api.call('POST', '/api/set', { pattern: 'solid', ...classicEdit });
    assert.equal(classicSet.status, 200);
    assert.deepEqual(state.basePalette.colours, ['#00FF00', '#0000FF']);

    store.applySnapshot({
      seq: 2,
      state: {
        pattern: 'v2.grooveWave',
        effectColours: null,
        basePalette: null,
        overridePalette: null,
        paletteOverride: null,
        colorPresets: COLOR_PRESETS,
        colorA: 0, colorB: 5, colorC: 2, colorD: 4,
      },
    });
    const modernTarget = useColourTarget('main');
    assert.ok(modernTarget.spec, 'v2.grooveWave must resolve its EffectSpec');
    const tyc = OFFERED_PALETTES.find((p) => p.id === 'tycStation');
    const modernPatch = mainPalettePatch(modernTarget, tyc, 4);
    assert.deepEqual(modernPatch, { effectColours: { pattern: 'v2.grooveWave', palette: { colours: ['#0000FF', '#FF0000'] } } });
    const modernSet = await api.call('POST', '/api/set', { pattern: 'v2.grooveWave', ...modernPatch });
    assert.equal(modernSet.status, 200);
    assert.deepEqual(state.effectColours.palette.colours, ['#0000FF', '#FF0000']);

    const overrideTarget = useColourTarget('override');
    const overridePatch = overrideTarget.patch({ colours: ['#FF00FF'] });
    assert.deepEqual(overridePatch, { overridePalette: { colours: ['#FF00FF'] } });
    const overrideSet = await api.call('POST', '/api/set', overridePatch);
    assert.equal(overrideSet.status, 200);
    assert.deepEqual(state.paletteOverride.map(toHex), ['#FF00FF']);

    const createRes = await api.call('POST', '/api/palettes', { name: 'Laser Reef', colours: ['#00FFAA', '#FF0088'] });
    assert.equal(createRes.status, 201);
    const created = createRes.body.palette;
    patchLibrary((lib) => ({ ...lib, palettes: { ...lib.palettes, user: [...lib.palettes.user, created] } }));
    assert.ok(librarySig.value.palettes.user.some((p) => p.id === created.id && p.name === 'Laser Reef'));

    const applyCreated = await api.call('PUT', '/api/palette-override', { paletteId: created.id });
    assert.equal(applyCreated.status, 200);
    assert.deepEqual(applyCreated.body.paletteOverride, ['#00FFAA', '#FF0088']);

    const updateRes = await api.call('PUT', `/api/palettes/${encodeURIComponent(created.id)}`, { name: 'Deep Coral', colours: ['#FF2200', '#0033FF'] });
    assert.equal(updateRes.status, 200);
    const updated = updateRes.body.palette;
    patchLibrary((lib) => ({
      ...lib,
      palettes: { ...lib.palettes, user: lib.palettes.user.map((p) => (p.id === created.id ? updated : p)) },
    }));

    const freshList = await api.call('GET', '/api/palettes');
    assert.equal(freshList.body.user.some((p) => p.name === 'Laser Reef'), false, 'stale palette name must not remain on server');
    assert.deepEqual(freshList.body.user.find((p) => p.id === created.id)?.colours, ['#FF2200', '#0033FF']);
    assert.equal(librarySig.value.palettes.user.some((p) => p.name === 'Laser Reef'), false, 'stale palette name must not remain in client library');
    assert.equal(librarySig.value.palettes.user.find((p) => p.id === created.id)?.name, 'Deep Coral');

    // An active override keeps its materialized colours until re-selected.
    assert.deepEqual(state.paletteOverride.map(toHex), ['#00FFAA', '#FF0088']);
    const reselect = await api.call('PUT', '/api/palette-override', { paletteId: created.id });
    assert.equal(reselect.status, 200);
    assert.deepEqual(reselect.body.paletteOverride, ['#FF2200', '#0033FF']);

    const blockedDelete = await api.call('DELETE', `/api/palettes/${encodeURIComponent(created.id)}`);
    assert.equal(blockedDelete.status, 409);
    await api.call('DELETE', '/api/palette-override');
    const deleted = await api.call('DELETE', `/api/palettes/${encodeURIComponent(created.id)}`);
    assert.equal(deleted.status, 200);
    patchLibrary((lib) => ({ ...lib, palettes: { ...lib.palettes, user: lib.palettes.user.filter((p) => p.id !== created.id) } }));
    assert.equal(librarySig.value.palettes.user.some((p) => p.id === created.id), false);

    const storeDir = mkdtempSync(path.join(tmpdir(), 'lightshow-palette-store-'));
    t.after(() => rmSync(storeDir, { recursive: true, force: true }));
    const file = path.join(storeDir, 'palettes.json');
    const storeA = new PaletteStore(file).load();
    const saved = storeA.create({ name: 'Neon Dusk', colours: ['#FF00AA', '#00CCFF'] });
    storeA.update(saved.id, { name: 'Neon Dawn', colours: ['#00FF44', '#2200FF'] });
    const reloaded = new PaletteStore(file).load();
    assert.deepEqual(reloaded.list().map(({ id, name, colours }) => ({ id, name, colours })), [
      { id: saved.id, name: 'Neon Dawn', colours: ['#00FF44', '#2200FF'] },
    ]);
  });

  it('hidden ported effects are grouped by family and selectable on stage', async (t) => {
    const api = await startApi(t);
    await api.call('POST', '/api/safety/acknowledge');
    const { stateMod, effectsUi } = client;
    const { hiddenByFamily, tapRow } = effectsUi;

    const allRows = [...PATTERNS, ...PRESET_ROWS];
    const expectedHidden = allRows.filter((row) => !!row.retired && !row.variantOf);
    const groups = hiddenByFamily(allRows, FAMILIES);

    assert.ok(groups.length >= 6, 'expected multiple ported families');
    const groupIds = new Set(groups.map((g) => g.id));
    for (const requiredFamily of ['ldj.channel', 'ldj.matrix', 'ldj.studio', 'hd.simpleAdsr', 'hd.disco']) {
      assert.ok(groupIds.has(requiredFamily), `expected hidden family group ${requiredFamily}`);
    }

    const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
    const groupedIds = [];
    for (const group of groups) {
      assert.ok(group.rows.length > 0, `family group ${group.id} must not be empty`);
      for (let i = 0; i < group.rows.length; i++) {
        const row = group.rows[i];
        assert.equal(row.retired, true, `${row.id} in hidden group must be retired`);
        assert.equal(row.variantOf, undefined, `variant ${row.id} must not appear in hidden ported groups`);
        assert.equal(row.family, group.id);
        if (i > 0) {
          assert.ok(collator.compare(group.rows[i - 1].name, row.name) <= 0, `rows in ${group.id} must be sorted A-Z`);
        }
        groupedIds.push(row.id);
      }
    }
    assert.equal(new Set(groupedIds).size, expectedHidden.length, 'every hidden ported effect appears once across family groups');

    const picked = groups.find((g) => g.id === 'hd.simpleAdsr').rows[0];
    stateMod.socket.emitted.length = 0;
    tapRow(picked, true);
    assert.deepEqual(stateMod.socket.emitted.at(-1), ['set', { pattern: picked.id }]);

    const selectRes = await api.call('POST', `/api/pattern/${encodeURIComponent(picked.id)}`);
    assert.equal(selectRes.status, 200);
    assert.equal(selectRes.body.pattern, picked.id);

    const live = await api.call('GET', '/api/state/live');
    assert.equal(live.status, 200);
    assert.equal(live.body.pattern, picked.id);

    const { profileOf, space, base } = buildFixtureRig();
    const store = createUniverseStore();
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);
    const preset = CATALOGUE.find((row) => row.id === picked.id);
    assert.ok(preset && !preset.legacy);
    let maxLit = 0;
    for (let s = 0; s < 10; s++) {
      renderer.frame({ ...base, pattern: preset.id, effect: preset.spec }, { beatPos: s * 0.1, bpm: 120, epoch: 1 }, s * 50, store, 0);
      const par = readPar(store, 1);
      maxLit = Math.max(maxLit, par.r, par.g, par.b);
    }
    assert.ok(maxLit > 50, `selected hidden ported effect ${picked.id} must emit live stage output`);
  });
});

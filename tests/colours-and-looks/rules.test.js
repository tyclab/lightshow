import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import esbuild from 'esbuild';

import { CATALOGUE, FAMILIES, presetIndex } from '../../src/shared/effects/index.ts';
import { WHITE_ENERGY } from '../../src/shared/effects/energy.ts';
import { ALL_PALETTES, OFFERED_PALETTES } from '../../src/server/palette-catalogue.ts';
import { PALETTES } from '../../src/server/palettes.ts';
import { COLOR_PRESETS, PATTERNS, PRESET_ROWS } from '../../src/server/presets.ts';
import { createRenderer } from '../../src/server/renderer.ts';
import { createUniverseStore } from '../../src/server/universes.ts';
import { isPale } from '../../src/shared/color.ts';
import { parseHex } from '../../src/shared/palette-model.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { roomSceneSchema } from '../../src/shared/room-scene.ts';
import { buildUnitSpace } from '../../src/shared/space.ts';
import { runtimeRig } from '../helpers/runtime-rig.js';

const EXPLICIT_WHITE_PALETTES = new Set(['whiteOff', 'hdStrobe']);

const isExplicitWhiteEffect = (row) => (
  (row.spec?.kind === 'strobe' && row.spec.params?.colourMode === 'white')
  || WHITE_ENERGY.has(row.id)
  || (row.aliases || []).some((alias) => WHITE_ENERGY.has(alias))
);

function buildAuditRig() {
  const par = { id: 'rgbwauv', name: 'rgbwauv', channelCount: 7, channelMap: { dimmer: 0, red: 1, green: 2, blue: 3, white: 4, amber: 5, uv: 6 } };
  const strip = { id: 'strip', name: 'strip', channelCount: 18, channelMap: {}, cells: Array.from({ length: 6 }, (_, i) => ({ channelMap: { red: i * 3, green: i * 3 + 1, blue: i * 3 + 2 } })) };
  const panel = { id: 'panel', name: 'panel', channelCount: 48, channelMap: {}, grid: { columns: 4, rows: 4 }, cells: Array.from({ length: 16 }, (_, i) => ({ channelMap: { red: i * 3, green: i * 3 + 1, blue: i * 3 + 2 } })) };
  const profiles = new Map([['rgbwauv', par], ['strip', strip], ['panel', panel]]);
  const fixtures = [
    { id: 1, profileId: 'rgbwauv', universe: 0, address: 1, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 15, y: 25, height: 30 } },
    { id: 2, profileId: 'rgbwauv', universe: 0, address: 10, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 85, y: 25, height: 30 } },
    { id: 3, profileId: 'rgbwauv', universe: 0, address: 20, maxBrightness: 255, override: null, group: null, hue: true, output: { protocol: 'hue' }, position: { x: 50, y: 80, height: 70 } },
    { id: 4, profileId: 'strip', universe: 0, address: 30, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 20, y: 50, height: 60 }, geometry: { length: 50, angle: 90 } },
    { id: 5, profileId: 'panel', universe: 0, address: 60, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 50, y: 15, height: 50 }, geometry: { length: 30, angle: 0 } },
  ];
  const profileOf = (fix) => profiles.get(fix.profileId);
  const rig = buildRig(fixtures, profileOf);
  const room = roomSceneSchema.parse({
    version: 1, name: 'Audit room', bounds: { width: 6, depth: 5, height: 3 }, bindings: [],
    anchors: [{ id: 'speakerLeft', position: { x: -2, y: 0.5, z: -2 } }, { id: 'speakerRight', position: { x: 2, y: 0.5, z: -2 } }],
    listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
  });
  const base = {
    running: true, pattern: 'solid', colorA: 0, colorB: 5, colorC: 2, colorD: 4, beatDivision: 1, split: null, pixelMap: 'stage',
    strobeSpeed: 0, strobeFunction: 'standard', masterDimmer: 255, masterBlackout: false, energy: null, showDynamics: null,
    patternAnchor: { step: 0, epoch: 1 }, fade: null, syncTest: null, fixtures, universes: [0],
    safety: { acknowledged: true, hdFlashIntervalMs: 0 }, hueStrobe: 'flash', audioMode: 'reactive',
  };
  return { fixtures, profileOf, space: buildUnitSpace(rig, room), base };
}

function activeAudio(step) {
  return {
    t: step * 0.25, rms: 0.7, power: 0.7, dominantHz: 440 + step * 80,
    party: { full: 0.85, bass: 0.9, mid: 0.7, high: 0.8 },
    disco: { hit: [true, step % 2 === 0, true], gate: [0.9, 0.7, 0.8], level: [0.9, 0.7, 0.8], peakHit: step % 2 === 0, neural: { mainFrequency: 500 + step * 200, amplitude: 0.85 } },
    spl: { db: -6, level: 0.85, beat: step % 2 === 0 ? 'loud' : 'soft', section: 'loud', eventT: step * 0.25 },
  };
}

function scanFrame(store, fixtures, profileOf, label, violations) {
  let lit = 0;
  for (const fix of fixtures) {
    const buf = store.getBuffer(fix.universe);
    const fine = fix.hue ? store.findFine(fix.universe) : null;
    const src = fine || buf;
    const profile = profileOf(fix);
    const cells = profile.cells ? profile.cells.map((c) => c.channelMap) : [profile.channelMap];
    const base = fix.address - 1;
    for (const ch of cells) {
      if (ch.dimmer !== undefined && src[base + ch.dimmer] <= 0) continue;
      const col = {
        r: ch.red !== undefined ? src[base + ch.red] : 0,
        g: ch.green !== undefined ? src[base + ch.green] : 0,
        b: ch.blue !== undefined ? src[base + ch.blue] : 0,
        w: ch.white !== undefined ? src[base + ch.white] : 0,
        a: ch.amber !== undefined ? src[base + ch.amber] : 0,
        uv: ch.uv !== undefined ? src[base + ch.uv] : 0,
      };
      const top = Math.max(col.r, col.g, col.b, col.w, col.a, col.uv);
      if (top <= 0) continue;
      lit++;
      // Hue fine buffers keep exact floats; 8-bit DMX bytes quantize 1-LSB noise below 8.
      if ((fine ? top > 1e-6 : top >= 8) && isPale(col)) {
        violations.push({ label, fixtureId: fix.id, col });
      }
    }
  }
  return lit;
}

async function loadShowEffectsHelpers() {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const result = await esbuild.build({
    entryPoints: [path.join(root, 'public-src', 'components', 'Effects.jsx')],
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
          contents: 'export function io() { return { connected: false, active: false, auth: {}, on() {}, emit() {}, connect() {}, close() {} }; }',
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
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

describe('colours-and-looks rules', () => {
  it('no non-white built-in look, palette, or effect emits pale light', () => {
    for (const pal of ALL_PALETTES) {
      if (EXPLICIT_WHITE_PALETTES.has(pal.id)) continue;
      for (const entry of pal.colours) {
        if (typeof entry !== 'string') continue;
        assert.equal(isPale(parseHex(entry)), false, `palette ${pal.id} contains pale stop ${entry}`);
      }
    }
    for (const pal of OFFERED_PALETTES) {
      for (const entry of pal.colours) {
        assert.equal(typeof entry, 'string', `offered palette ${pal.id} must use fixed colours`);
        assert.equal(isPale(parseHex(entry)), false, `offered palette ${pal.id} contains pale stop ${entry}`);
      }
    }
    for (const look of PALETTES) {
      for (const size of [2, 3, 4]) {
        for (const index of look.colors[size]) {
          assert.equal(isPale(COLOR_PRESETS[index]), false, `look ${look.id} (${size}) uses pale preset ${COLOR_PRESETS[index]?.name}`);
        }
      }
    }

    const { fixtures, profileOf, space, base } = buildAuditRig();
    const store = createUniverseStore();
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);
    const violations = [];
    let litSamples = 0;
    let tick = 0;

    for (const row of CATALOGUE) {
      if (row.legacy || isExplicitWhiteEffect(row)) continue;
      for (let s = 0; s < 6; s++) {
        tick += 250;
        renderer.frame({ ...base, pattern: row.id, effect: row.spec, audio: activeAudio(s) }, { beatPos: tick / 500, bpm: 120, epoch: 1 }, tick, store, 0);
        litSamples += scanFrame(store, fixtures, profileOf, `catalogue:${row.id}@${s}`, violations);
      }
    }

    for (const pat of PATTERNS) {
      for (const look of PALETTES) {
        const [colorA, colorB, colorC, colorD] = look.colors[4];
        for (let s = 0; s < 3; s++) {
          tick += 250;
          renderer.frame({ ...base, pattern: pat.id, effect: null, colorA, colorB, colorC, colorD, audio: activeAudio(s) }, { beatPos: tick / 500, bpm: 120, epoch: 1 }, tick, store, 0);
          litSamples += scanFrame(store, fixtures, profileOf, `pattern:${pat.id}/${look.id}@${s}`, violations);
        }
      }
    }

    for (const pal of OFFERED_PALETTES) {
      const override = pal.colours.map((hex) => parseHex(hex));
      for (const id of ['v2.grooveWave', 'v2.bigRoomWave', 'gradient']) {
        const row = CATALOGUE.find((entry) => entry.id === id);
        for (let s = 0; s < 4; s++) {
          tick += 250;
          renderer.frame({ ...base, pattern: id, effect: row?.spec ?? null, paletteOverride: override, audio: activeAudio(s) }, { beatPos: tick / 500, bpm: 120, epoch: 1 }, tick, store, 0);
          litSamples += scanFrame(store, fixtures, profileOf, `offered:${pal.id}/${id}@${s}`, violations);
        }
      }
    }

    const full = runtimeRig();
    const fullStore = createUniverseStore();
    const fullRenderer = createRenderer({ profileOf: full.profileOf, now: 0 });
    fullRenderer.setSpace(full.space);
    for (const id of ['v2.grooveWave', 'v2.fire', 'gradient']) {
      const row = CATALOGUE.find((entry) => entry.id === id);
      fullRenderer.frame({ ...full.base, pattern: id, effect: row?.spec ?? null, paletteOverride: OFFERED_PALETTES.find((p) => p.id === 'tycStation').colours.map(parseHex), audio: activeAudio(1) }, { beatPos: 1.5, bpm: 120, epoch: 1 }, 750, fullStore, 0);
      litSamples += scanFrame(fullStore, full.fixtures, full.profileOf, `runtimeRig:${id}`, violations);
    }

    assert.ok(litSamples > 1000, `expected broad lit coverage across catalogue, got ${litSamples}`);
    assert.deepEqual(violations.slice(0, 5), [], `found ${violations.length} pale outputs across built-in catalogue`);
  });

  it('offered built-in palette list matches curated set and pure TycStation colours', () => {
    const expected = [
      { id: 'solarPunch', name: 'Solar Punch' },
      { id: 'volcanic', name: 'Volcanic' },
      { id: 'aurora', name: 'Aurora' },
      { id: 'strobeLab', name: 'Strobe Lab' },
      { id: 'iceFire', name: 'Ice & Fire' },
      { id: 'midnight', name: 'Midnight' },
      { id: 'tycStation', name: 'TycStation' },
    ];
    assert.deepEqual(OFFERED_PALETTES.map(({ id, name }) => ({ id, name })), expected);

    const tyc = OFFERED_PALETTES.find((p) => p.id === 'tycStation');
    assert.ok(tyc, 'TycStation palette must be offered');
    assert.equal(tyc.colours.length, 2);
    const parsed = tyc.colours.map((hex) => parseHex(hex));
    assert.deepEqual(parsed, [
      { r: 0, g: 0, b: 255, w: 0, a: 0, uv: 0 },
      { r: 255, g: 0, b: 0, w: 0, a: 0, uv: 0 },
    ]);
    for (const col of parsed) {
      assert.equal(col.r > 0 && col.b > 0, false, 'TycStation must contain no violet stop');
      assert.equal(isPale(col), false, 'TycStation must contain no pale tint');
    }

    const allIds = new Set(ALL_PALETTES.map((p) => p.id));
    const offeredIds = new Set(OFFERED_PALETTES.map((p) => p.id));
    assert.ok(allIds.has('redCyan') && !offeredIds.has('redCyan'), 'internal legacy palettes stay resolvable but not offered');
    assert.ok(allIds.has('whiteOff') && !offeredIds.has('whiteOff'), 'whiteOff stays resolvable internally but not offered');
  });

  it('show effects catalogue has no duplicates and no utility effects', async () => {
    const index = presetIndex(CATALOGUE);
    assert.ok(index.size >= CATALOGUE.length);

    const seenCatalogue = new Set();
    for (const row of CATALOGUE) {
      assert.equal(seenCatalogue.has(row.id), false, `duplicate CATALOGUE id ${row.id}`);
      seenCatalogue.add(row.id);
    }

    const patternCatalog = [...PATTERNS, ...PRESET_ROWS];
    const seenCatalog = new Set();
    for (const row of patternCatalog) {
      assert.equal(seenCatalog.has(row.id), false, `duplicate PATTERN_CATALOG id ${row.id}`);
      seenCatalog.add(row.id);
    }

    const { catalogueRows, quickDeck, byName, utilityEffect } = await loadShowEffectsHelpers();
    const active = catalogueRows(patternCatalog, 'chase', []);
    const showRows = active.filter((row) => !utilityEffect(row));
    const deck = quickDeck(showRows, []);
    const leading = new Set(deck.map((row) => row.id));
    const showList = [...deck, ...byName(showRows).filter((row) => !leading.has(row.id))];

    assert.ok(showList.length > 0, 'Show effects list must not be empty');
    assert.equal(new Set(showList.map((row) => row.id)).size, showList.length, 'every Show effect must appear at most once');

    const utilityRows = active.filter((row) => row.family === 'own.energy');
    assert.ok(utilityRows.some((row) => row.id === 'energy.uvWash'), 'UV Wash must exist as an own.energy utility row');
    for (const row of showList) {
      assert.notEqual(row.family, 'own.energy', `utility effect ${row.id} leaked onto Show`);
      assert.notEqual(row.id, 'energy.uvWash', 'UV Wash must not appear on Show');
      assert.notEqual(row.id, 'uv-wash', 'uv-wash alias must not appear on Show');
      assert.notEqual(row.retired, true, `retired effect ${row.id} leaked onto Show`);
    }
    assert.ok(FAMILIES.some((f) => f.id === 'own.energy'), 'own.energy family remains registered for pads and API');
  });
});

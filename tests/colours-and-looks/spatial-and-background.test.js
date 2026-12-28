import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createRenderer } from '../../src/server/renderer.ts';
import { createUniverseStore } from '../../src/server/universes.ts';
import { presetById } from '../../src/shared/effects/index.ts';
import { validateSpec } from '../../src/shared/effects/registry.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { roomSceneSchema } from '../../src/shared/room-scene.ts';
import { buildUnitSpace } from '../../src/shared/space.ts';

function rgbParProfile() {
  return { id: 'rgb', name: 'rgb', channelCount: 4, channelMap: { dimmer: 0, red: 1, green: 2, blue: 3 } };
}

function rgbwauvParProfile() {
  return { id: 'rgbwauv', name: 'rgbwauv', channelCount: 7, channelMap: { dimmer: 0, red: 1, green: 2, blue: 3, white: 4, amber: 5, uv: 6 } };
}

function baseInput(fixtures, extra = {}) {
  return {
    running: true, pattern: 'v2.sweep', colorA: 0, colorB: 5, colorC: 2, colorD: 4, beatDivision: 1, split: null, pixelMap: 'stage',
    strobeSpeed: 0, strobeFunction: 'standard', masterDimmer: 255, masterBlackout: false, energy: null, showDynamics: null,
    patternAnchor: { step: 0, epoch: 1 }, fade: null, syncTest: null, fixtures, universes: [0],
    safety: { acknowledged: true, hdFlashIntervalMs: 0 }, hueStrobe: 'flash', audioMode: 'tempo',
    ...extra,
  };
}

function readRgb(store, address) {
  const d = store.getBuffer(0);
  const b = address - 1;
  return { dim: d[b], r: d[b + 1], g: d[b + 2], b: d[b + 3] };
}

describe('colours-and-looks spatial and background behaviour', () => {
  it('looping effects animate continuously past their first pass', () => {
    const par = rgbParProfile();
    const coords = [
      { x: -2.5, y: 0.3, z: 0 },
      { x: -0.8, y: 1.0, z: 0 },
      { x: 0.8, y: 1.9, z: 0 },
      { x: 2.5, y: 2.7, z: 0 },
    ];
    const fixtures = coords.map((_, i) => ({
      id: i + 1, profileId: 'rgb', universe: 0, address: i * 4 + 1, maxBrightness: 255, override: null, group: null, hue: false,
      position: { x: 15 + i * 23, y: 50, height: 10 + i * 28 },
    }));
    const profileOf = () => par;
    const rig = buildRig(fixtures, profileOf);
    const room = roomSceneSchema.parse({
      version: 1, name: 'Loop room', bounds: { width: 6, depth: 4, height: 3 },
      bindings: coords.map((pos, i) => ({ id: `b${i}`, fixtureId: i + 1, unit: 0, position: pos, confidence: 'measured' })),
      anchors: [], listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
    });
    const space = buildUnitSpace(rig, room);
    const store = createUniverseStore();

    const cases = [
      { id: 'v2.fallingWall', cycleBeats: 4 },
      { id: 'v2.risingWall', cycleBeats: 16 },
      { id: 'v2.grooveWave', cycleBeats: 8 },
      { id: 'v2.swagger', cycleBeats: 8 },
      { id: 'v2.ascent', cycleBeats: 4 },
      { id: 'v2.breathe', cycleBeats: 8 },
    ];

    for (const { id, cycleBeats } of cases) {
      const spec = presetById(id).spec;
      const renderer = createRenderer({ profileOf, now: 0 });
      renderer.setSpace(space);
      const samplesPerCycle = 8;

      for (let cycle = 0; cycle < 3; cycle++) {
        const snapshots = new Set();
        const frames = [];
        for (let k = 0; k < samplesPerCycle; k++) {
          const frac = (k + 0.5) / samplesPerCycle;
          const beat = (cycle + frac) * cycleBeats;
          renderer.frame(baseInput(fixtures, { pattern: id, effect: spec }), { beatPos: beat, bpm: 120, epoch: 1 }, beat * 500, store, 0);
          const vec = fixtures.map((f) => {
            const c = readRgb(store, f.address);
            return `${c.r},${c.g},${c.b}`;
          });
          snapshots.add(vec.join('|'));
          frames.push(fixtures.map((f) => {
            const c = readRgb(store, f.address);
            return Math.max(c.r, c.g, c.b);
          }));
        }
        assert.ok(snapshots.size >= 4, `${id} froze during cycle ${cycle + 1} (only ${snapshots.size} distinct frames)`);

        if (id === 'v2.risingWall') {
          const earlyTop = frames[0][3];
          const lateTop = frames[samplesPerCycle - 1][3];
          assert.ok(lateTop > earlyTop + 100, `v2.risingWall cycle ${cycle + 1} did not rise to ceiling (${earlyTop} -> ${lateTop})`);
        }
        if (id === 'v2.fallingWall') {
          const earlyTop = frames[0][3];
          const lateTop = frames[samplesPerCycle - 1][3];
          assert.ok(earlyTop > lateTop + 100, `v2.fallingWall cycle ${cycle + 1} did not fall from ceiling (${earlyTop} -> ${lateTop})`);
        }
      }
    }
  });

  it('spatial bounds follow placed units (playBox) and keep panel cells coherent', () => {
    const par = rgbParProfile();
    const panel = {
      id: 'panel', name: 'panel', channelCount: 48, channelMap: {}, grid: { columns: 4, rows: 4 },
      cells: Array.from({ length: 16 }, (_, i) => ({ channelMap: { red: i * 3, green: i * 3 + 1, blue: i * 3 + 2 } })),
    };
    const profiles = new Map([['rgb', par], ['panel', panel]]);
    const fixtures = [
      { id: 1, profileId: 'rgb', universe: 0, address: 1, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 10, y: 10, height: 50 } },
      { id: 2, profileId: 'rgb', universe: 0, address: 5, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 90, y: 90, height: 50 } },
      { id: 3, profileId: 'panel', universe: 0, address: 20, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 5, y: 5, height: 50 }, geometry: { length: 20, angle: 0 } },
    ];
    const profileOf = (f) => profiles.get(f.profileId);
    const rig = buildRig(fixtures, profileOf);

    // Multi-room floor plan (16 m × 12 m); all fixtures placed in one corner room x ∈ [3, 6], z ∈ [1, 4].
    const panelBindings = [0, 3, 12, 15].map((cell) => {
      const col = cell % 4;
      const row = Math.floor(cell / 4);
      return {
        id: `p${cell}`, fixtureId: 3, unit: cell, confidence: 'measured',
        position: { x: 4.0 + col * 0.2, y: 1.8 - row * 0.2, z: 2.5 },
      };
    });
    const placedRoom = roomSceneSchema.parse({
      version: 1, name: 'Multi-room flat', bounds: { width: 16, depth: 12, height: 3 },
      bindings: [
        { id: 'left', fixtureId: 1, unit: 0, position: { x: 3.0, y: 1.5, z: 1.0 }, confidence: 'measured' },
        { id: 'right', fixtureId: 2, unit: 0, position: { x: 6.0, y: 1.5, z: 4.0 }, confidence: 'measured' },
        ...panelBindings,
      ],
      anchors: [], listeners: [{ id: 'centre', position: { x: 4.5, y: 1.2, z: 2.5 }, facingDeg: 0 }],
    });
    const unboundRoom = roomSceneSchema.parse({
      version: 1, name: 'Unbound flat', bounds: { width: 16, depth: 12, height: 3 },
      bindings: [], anchors: [], listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
    });

    const placedSpace = buildUnitSpace(rig, placedRoom);
    const unboundSpace = buildUnitSpace(rig, unboundRoom);

    assert.deepEqual(placedSpace.box, { x: 4.5, z: 2.5, width: 3, depth: 3 });
    assert.deepEqual(unboundSpace.box, { x: 0, z: 0, width: 16, depth: 12 });

    const { start: panelStart, count: panelCount } = rig.ranges[2];
    for (let u = panelStart; u < panelStart + panelCount; u++) {
      assert.ok(placedSpace.x[u] >= 3.99 && placedSpace.x[u] <= 4.61, `panel cell ${u - panelStart} x=${placedSpace.x[u]} jumped off panel`);
      assert.ok(placedSpace.y[u] >= 1.19 && placedSpace.y[u] <= 1.81, `panel cell ${u - panelStart} y=${placedSpace.y[u]} jumped off panel`);
      assert.ok(Math.abs(placedSpace.z[u] - 2.5) < 1e-4, `panel cell ${u - panelStart} z=${placedSpace.z[u]} jumped off panel`);
    }

    const sweep = validateSpec({
      kind: 'v2.sweep', palette: ['#00FF00'],
      params: { azimuthDeg: 90, profile: 'line', width: 0.4, speed: 1, motion: 'loop', space: 'room', background: 0 },
    });
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(placedSpace);
    const store = createUniverseStore();

    let firstLeftBeat = null;
    let firstPanelBeat = null;
    let firstRightBeat = null;
    for (let step = 0; step <= 40; step++) {
      const beat = step * 0.1;
      renderer.frame(baseInput(fixtures, { pattern: 'v2.sweep', effect: sweep }), { beatPos: beat, bpm: 120, epoch: 1 }, beat * 500, store, 0);
      const left = readRgb(store, 1).g;
      const right = readRgb(store, 5).g;
      const dmx = store.getBuffer(0);
      let panelMax = 0;
      for (let c = 0; c < 16; c++) panelMax = Math.max(panelMax, dmx[19 + c * 3 + 1]);
      if (firstLeftBeat === null && left > 200) firstLeftBeat = beat;
      if (firstPanelBeat === null && panelMax > 200) firstPanelBeat = beat;
      if (firstRightBeat === null && right > 200) firstRightBeat = beat;
    }

    assert.ok(firstLeftBeat !== null && firstLeftBeat <= 0.5, `sweep did not start at placed playBox left edge (beat=${firstLeftBeat})`);
    assert.ok(firstPanelBeat !== null && firstPanelBeat > firstLeftBeat && firstPanelBeat < firstRightBeat, `panel did not light between left and right units (${firstLeftBeat}, ${firstPanelBeat}, ${firstRightBeat})`);
    assert.ok(firstRightBeat !== null && firstRightBeat <= 3.5, `sweep took too long, traversing empty rooms (beat=${firstRightBeat})`);
  });

  it('dark spatial cells emit black and motion paths stay smooth', () => {
    const par = rgbwauvParProfile();
    const xs = [-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5];
    const fixtures = xs.map((_, i) => ({
      id: i + 1, profileId: 'rgbwauv', universe: 0, address: i * 7 + 1, maxBrightness: 255, override: null, group: null, hue: true,
      position: { x: 10 + i * 11, y: 50, height: 50 },
    }));
    const profileOf = () => par;
    const rig = buildRig(fixtures, profileOf);
    const room = roomSceneSchema.parse({
      version: 1, name: 'Linear array', bounds: { width: 8, depth: 4, height: 3 },
      bindings: xs.map((x, i) => ({ id: `l${i}`, fixtureId: i + 1, unit: 0, position: { x, y: 1.5, z: 0 }, confidence: 'measured' })),
      anchors: [], listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
    });
    const space = buildUnitSpace(rig, room);
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);
    const store = createUniverseStore();

    // Prime unit buffers with a bright Red legacy look to ensure zero bleed into dark spatial cells.
    renderer.frame(baseInput(fixtures, { pattern: 'solid', effect: null, colorA: 0 }), { beatPos: 0, bpm: 120, epoch: 1 }, 0, store, 0);
    assert.equal(store.getBuffer(0)[1], 255);

    const sweep = validateSpec({
      kind: 'v2.sweep', palette: ['#0000FF'],
      params: { azimuthDeg: 90, profile: 'crest', width: 0.6, speed: 1, motion: 'bounce', space: 'room', background: 0 },
    });
    const bgOff = { version: 1, mode: 'off', level: 1, colour: { r: 255, g: 0, b: 0, w: 0, a: 0, uv: 0 } };

    const blueTraces = Array.from({ length: fixtures.length }, () => []);
    const beatSteps = [];
    let checkedDarkOutside = 0;

    for (let k = 0; k <= 140; k++) {
      const beat = k * 0.05;
      beatSteps.push(beat);
      renderer.frame(
        baseInput(fixtures, { pattern: 'v2.sweep', effect: sweep, colorA: 0, background: bgOff }),
        { beatPos: beat, bpm: 120, epoch: 1 }, 100 + beat * 500, store, 0,
      );
      const buf = store.getBuffer(0);
      const crest = -3.5 + beat;
      for (let i = 0; i < fixtures.length; i++) {
        const b = fixtures[i].address - 1;
        const [r, g, bl, w, a, uv] = [buf[b + 1], buf[b + 2], buf[b + 3], buf[b + 4], buf[b + 5], buf[b + 6]];
        assert.equal(r, 0, `legacy red leaked into spatial sweep on fixture ${i + 1}`);
        assert.deepEqual([g, w, a, uv], [0, 0, 0, 0]);
        if (Math.abs(xs[i] - crest) > 0.85) {
          assert.equal(bl, 0, `fixture ${i + 1} outside beam at beat ${beat} emitted non-black (${bl})`);
          checkedDarkOutside++;
        }
        blueTraces[i].push(bl);
      }
    }
    assert.ok(checkedDarkOutside > 500);

    // Inspect central fixture (x = -0.5, index 3) for smooth continuous rise/fall without discrete snapping.
    const trace = blueTraces[3];
    const peakVal = Math.max(...trace);
    const peakIdx = trace.indexOf(peakVal);
    assert.ok(peakVal >= 245, `central fixture must reach peak brightness, got ${peakVal}`);

    const intermediates = new Set(trace.filter((v) => v > 15 && v < 240));
    assert.ok(intermediates.size >= 8, `expected smooth continuous transition, got only ${intermediates.size} intermediate levels`);

    for (let k = 1; k <= peakIdx; k++) {
      assert.ok(trace[k] >= trace[k - 1], `non-monotonic rise at step ${k}: ${trace[k - 1]} -> ${trace[k]}`);
      assert.ok(trace[k] - trace[k - 1] <= 45, `abrupt snap during rise at step ${k}: ${trace[k - 1]} -> ${trace[k]}`);
    }
    for (let k = peakIdx + 1; k < trace.length; k++) {
      assert.ok(trace[k] <= trace[k - 1], `non-monotonic fall at step ${k}: ${trace[k - 1]} -> ${trace[k]}`);
      assert.ok(trace[k - 1] - trace[k] <= 45, `abrupt snap during fall at step ${k}: ${trace[k - 1]} -> ${trace[k]}`);
    }

    const peakBeats = blueTraces.map((tr) => beatSteps[tr.indexOf(Math.max(...tr))]);
    for (let i = 1; i < peakBeats.length; i++) {
      assert.ok(peakBeats[i] > peakBeats[i - 1], `peak time must advance smoothly along array: ${JSON.stringify(peakBeats)}`);
    }
  });

  it('effect brightness dims its cover of Fixed background proportionally', () => {
    const par = rgbParProfile();
    const fixtures = [{ id: 1, profileId: 'rgb', universe: 0, address: 1, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 50, y: 50, height: 50 } }];
    const profileOf = () => par;
    const fixedBlue = { version: 1, mode: 'fixed', level: 1, colour: { r: 0, g: 0, b: 255, w: 0, a: 0, uv: 0 } };
    const store = createUniverseStore();

    const samples = [];
    for (let i = 0; i <= 20; i++) {
      const brightness = i / 20;
      const renderer = createRenderer({ profileOf, now: 0 });
      const spec = validateSpec({ kind: 'v2.wash', brightness, palette: ['#FF0000'], params: { colour: 'solid' } });
      renderer.frame(baseInput(fixtures, { pattern: 'v2.wash', effect: spec, background: fixedBlue }), { beatPos: 1, bpm: 120, epoch: 1 }, 500, store, 0);
      samples.push(readRgb(store, 1));
    }

    assert.deepEqual(samples[0], { dim: 255, r: 0, g: 0, b: 255 }, 'brightness 0 must show 100% Fixed background');
    assert.deepEqual(samples[20], { dim: 255, r: 255, g: 0, b: 0 }, 'brightness 1 must show 100% effect colour');
    for (let i = 0; i < samples.length; i++) {
      assert.equal(samples[i].dim, 255, `drop-to-black notch at step ${i}: ${JSON.stringify(samples[i])}`);
      assert.equal(samples[i].g, 0);
      if (i > 0) {
        assert.ok(samples[i].r >= samples[i - 1].r, `red decreased at step ${i}`);
        assert.ok(samples[i].b <= samples[i - 1].b, `blue increased at step ${i}`);
        assert.ok(samples[i].r - samples[i - 1].r <= 16, `abrupt red jump at step ${i}`);
        assert.ok(samples[i - 1].b - samples[i].b <= 16, `abrupt blue jump at step ${i}`);
      }
    }

    // Swell effects at half brightness must blend continuously through their peak without dropping Fixed background.
    for (const spec of [
      validateSpec({ kind: 'v2.wash', brightness: 0.5, palette: ['#FF0000'], params: { shape: 'breathe', cycleBeats: 8, colour: 'solid' } }),
      validateSpec({ kind: 'hd.breathingFade', brightness: 0.5, palette: ['#FF0000'], params: { attack: 1.5, hold: 0.5, release: 1.5 } }),
    ]) {
      const swellRenderer = createRenderer({ profileOf, now: 0 });
      const swellSamples = [];
      for (let step = 0; step <= 20; step++) {
        const beat = step * 0.2;
        swellRenderer.frame(baseInput(fixtures, { pattern: spec.kind, effect: spec, background: fixedBlue }), { beatPos: beat, bpm: 120, epoch: 1 }, beat * 500, store, 0);
        swellSamples.push(readRgb(store, 1));
      }
      const maxRed = Math.max(...swellSamples.map((s) => s.r));
      const minBlue = Math.min(...swellSamples.map((s) => s.b));
      assert.ok(maxRed >= 120 && maxRed <= 135, `${spec.kind} at 0.5 brightness should peak near 50% red, got ${maxRed}`);
      assert.ok(minBlue >= 120, `${spec.kind} dropped Fixed blue background below 50% at swell peak (minBlue=${minBlue})`);
      for (const s of swellSamples) {
        assert.equal(s.dim, 255, `${spec.kind} caused dimmer notch over Fixed background: ${JSON.stringify(s)}`);
      }
    }
  });

  it('background modes compose beneath effects, pads, and live pictures', () => {
    const par = rgbParProfile();
    const fixtures = [
      { id: 1, profileId: 'rgb', universe: 0, address: 1, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 10, y: 50, height: 50 } },
      { id: 2, profileId: 'rgb', universe: 0, address: 5, maxBrightness: 255, override: null, group: null, hue: false, position: { x: 90, y: 50, height: 50 } },
    ];
    const profileOf = () => par;
    const rig = buildRig(fixtures, profileOf);
    const room = roomSceneSchema.parse({
      version: 1, name: 'Background room', bounds: { width: 6, depth: 4, height: 3 },
      bindings: [
        { id: 'b1', fixtureId: 1, unit: 0, position: { x: -2.5, y: 1.5, z: 0 }, confidence: 'measured' },
        { id: 'b2', fixtureId: 2, unit: 0, position: { x: 2.5, y: 1.5, z: 0 }, confidence: 'measured' },
      ],
      anchors: [], listeners: [{ id: 'centre', position: { x: 0, y: 1.2, z: 0 }, facingDeg: 0 }],
    });
    const space = buildUnitSpace(rig, room);

    const sparseSweep = validateSpec({
      kind: 'v2.sweep', palette: ['#FF0000'],
      params: { azimuthDeg: 90, profile: 'line', width: 0.4, speed: 0, motion: 'bounce', space: 'room', background: 0 },
    });
    const bedSweep = validateSpec({
      kind: 'v2.sweep', palette: ['#FF0000'],
      params: { azimuthDeg: 90, profile: 'line', width: 0.4, speed: 0, motion: 'bounce', space: 'room', background: 0.4, backgroundColour: '#0000FF' },
    });
    const padVoice = {
      id: 'pad:0', spec: sparseSweep, targets: null, tier: 'voice', launchSeq: 1, startedAtMs: 0, untilMs: null, anchorBeat: 0, seed: [1, 2, 3, 4],
    };

    const bgColour = { r: 0, g: 255, b: 0, w: 0, a: 0, uv: 0 };
    const modeOff = { version: 1, mode: 'off', level: 1, colour: bgColour };
    const modeFixed = { version: 1, mode: 'fixed', level: 1, colour: bgColour };
    const modeFollowFull = { version: 1, mode: 'follow', level: 1, colour: bgColour, followFill: 'full' };
    const modeFollowAuthored = { version: 1, mode: 'follow', level: 1, colour: bgColour };

    const renderCase = (extra, background) => {
      const renderer = createRenderer({ profileOf, now: 0 });
      renderer.setSpace(space);
      const store = createUniverseStore();
      renderer.frame(
        baseInput(fixtures, { pattern: 'v2.sweep', effect: sparseSweep, background, ...extra }),
        { beatPos: 0, bpm: 120, epoch: 1 }, 100, store, 0,
      );
      const f1 = readRgb(store, 1);
      const f2 = readRgb(store, 5);
      return { f1: [f1.r, f1.g, f1.b], f2: [f2.r, f2.g, f2.b] };
    };

    const metPicture = { pictureOwns: 'room', picture: { leaseId: 'viz-1', expiresAt: 5000, data: new Uint8Array([255, 0, 0, 0, 0, 0]) } };
    const unmetPicture = { pictureOwns: 'room', picture: null };
    const activePad = { effect: bedSweep, voices: [padVoice] };

    // Off leaves every dark region black.
    assert.deepEqual(renderCase({ effect: sparseSweep }, modeOff), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase({ effect: bedSweep }, modeOff), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase(activePad, modeOff), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase(metPicture, modeOff), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase(unmetPicture, modeOff), { f1: [0, 0, 0], f2: [0, 0, 0] });

    // Fixed fills dark regions under effects, pads, and met live pictures, while unmet pictures stay black.
    assert.deepEqual(renderCase({ effect: sparseSweep }, modeFixed), { f1: [255, 0, 0], f2: [0, 255, 0] });
    assert.deepEqual(renderCase({ effect: bedSweep }, modeFixed), { f1: [255, 0, 0], f2: [0, 255, 0] });
    assert.deepEqual(renderCase(activePad, modeFixed), { f1: [255, 0, 0], f2: [0, 255, 0] });
    assert.deepEqual(renderCase(metPicture, modeFixed), { f1: [255, 0, 0], f2: [0, 255, 0] });
    assert.deepEqual(renderCase(unmetPicture, modeFixed), { f1: [0, 0, 0], f2: [0, 0, 0] });

    // Follow fills only the main effect's authored bed/gaps; dark pad and picture regions remain black.
    assert.deepEqual(renderCase({ effect: bedSweep }, modeFollowAuthored), { f1: [255, 0, 0], f2: [0, 0, 102] });
    assert.deepEqual(renderCase({ effect: sparseSweep }, modeFollowAuthored), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase({ effect: sparseSweep }, modeFollowFull), { f1: [255, 0, 0], f2: [255, 0, 0] });
    assert.deepEqual(renderCase({ effect: bedSweep }, modeFollowFull), { f1: [255, 0, 0], f2: [0, 0, 102] });
    assert.deepEqual(renderCase(activePad, modeFollowFull), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase(metPicture, modeFollowFull), { f1: [255, 0, 0], f2: [0, 0, 0] });
    assert.deepEqual(renderCase(unmetPicture, modeFollowFull), { f1: [0, 0, 0], f2: [0, 0, 0] });
  });
});

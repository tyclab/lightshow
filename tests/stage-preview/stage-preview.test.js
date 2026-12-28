import { startApi, dir as testConfigDir } from '../helpers/api.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { io as ioClient } from 'socket.io-client';

import { buildRig } from '../../src/shared/rig.ts';
import { drawnRoom, lightPlaces } from '../../src/shared/rig-rooms.ts';
import { hueSectionColour } from '../../src/shared/hue-colour.ts';
import { decodeDmxFrame } from '../../src/shared/dmx-frame.ts';
import { createIdlePause } from '../../public-src/idle-pause.js';
import { lightRGB, lightCss } from '../../public-src/unit-light.js';
import { stageMode } from '../../public-src/utils.js';
import {
  blockersOf,
  blockerHit,
  surfaceHit,
  roomRig,
  meanLightRGB,
  landingRGB,
} from '../../public-src/stage3d/world.js';
import { state, getDmxUniverses, reconcileFreeClock } from '../../src/server/state.ts';
import { conductor } from '../../src/server/conductor.ts';
import { startEngine, stopEngine, renderFrame } from '../../src/server/engine.ts';
import { FRAME_MS } from '../../src/server/frame-clock.ts';
import { RoomSceneStore } from '../../src/server/room-scene-store.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_SRC = path.join(ROOT, 'public-src');

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(js|jsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function extractGlslShaders(file, source) {
  const shaders = [];
  const re = /(?:\/\*\s*glsl\s*\*\/\s*)?`([^`]*?)`/gs;
  for (const match of source.matchAll(re)) {
    const body = match[1];
    const isTagged = /\/\*\s*glsl\s*\*\//.test(match[0]);
    const looksGlsl = /#version\s+\d+/.test(body)
      || (/\bvoid\s+main\s*\(\s*\)/.test(body) && /\b(gl_Position|gl_FragColor|outColour|texelFetch)\b/.test(body));
    if (isTagged || looksGlsl) {
      const line = source.slice(0, match.index).split('\n').length;
      shaders.push({ file: path.relative(ROOT, file), line, body });
    }
  }
  return shaders;
}

function stripGlslComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

// Walks loop headers (for/while/do) including braceless single-statement bodies and flags return/continue/discard.
function findForbiddenLoopExits(glsl) {
  const clean = stripGlslComments(glsl).replace(/\$\{[^}]*\}/g, '0');
  const violations = [];
  const loopRe = /\b(for|while|do)\b/g;
  const forbiddenRe = /\b(return|continue|discard)\b/g;

  const skipParens = (str, openIdx) => {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      if (str[i] === '(') depth++;
      else if (str[i] === ')' && --depth === 0) return i + 1;
    }
    return str.length;
  };
  const extractBody = (str, start) => {
    let i = start;
    while (i < str.length && /\s/.test(str[i])) i++;
    if (str[i] === '{') {
      let depth = 0;
      for (let j = i; j < str.length; j++) {
        if (str[j] === '{') depth++;
        else if (str[j] === '}' && --depth === 0) return str.slice(i + 1, j);
      }
      return str.slice(i + 1);
    }
    const semi = str.indexOf(';', i);
    return semi === -1 ? str.slice(i) : str.slice(i, semi + 1);
  };

  for (const match of clean.matchAll(loopRe)) {
    const kw = match[1];
    let bodyStart = match.index + kw.length;
    if (kw === 'for' || kw === 'while') {
      const paren = clean.indexOf('(', bodyStart);
      if (paren === -1) continue;
      bodyStart = skipParens(clean, paren);
    }
    const body = extractBody(clean, bodyStart);
    for (const bad of body.matchAll(forbiddenRe)) violations.push(`${kw}-loop contains ${bad[1]}`);
  }
  return violations;
}

let stageModulePromise = null;
function loadStageViewModule() {
  if (!stageModulePromise) {
    stageModulePromise = (async () => {
      const stubPlugin = {
        name: 'stub-stage-deps',
        setup(build) {
          build.onResolve({ filter: /^socket\.io-client$/ }, () => ({ path: 'socket.io-client', namespace: 'stub' }));
          build.onResolve({ filter: /stage3d\/scene\.js$/ }, () => ({ path: 'scene.js', namespace: 'stub-scene' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `export function io() { return { connected: false, active: false, on() {}, off() {}, emit() {}, connect() {}, close() {} }; }`,
            loader: 'js',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-scene' }, () => ({
            contents: `export function createStageScene() { throw new Error('no webgl in node'); }`,
            loader: 'js',
          }));
        },
      };
      const entry = `
        export { h } from 'preact';
        export { render as renderToString } from 'preact-render-to-string';
        export { store, connectedSig } from './public-src/state.js';
        export { StageView } from './public-src/components/StageView.jsx';
      `;
      const result = await esbuild.build({
        stdin: { contents: entry, resolveDir: ROOT, loader: 'jsx' },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        jsxImportSource: 'preact',
        loader: { '.js': 'jsx' },
        plugins: [stubPlugin],
      });
      return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    })();
  }
  return stageModulePromise;
}

function makeGridProfile(id, columns, rows) {
  const cells = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const base = (y * columns + x) * 3;
      cells.push({ channelMap: { red: base, green: base + 1, blue: base + 2 }, at: { x, y } });
    }
  }
  return { id, channelCount: cells.length * 3, channelMap: {}, cells, grid: { columns, rows } };
}

function makeLargeMultiRoomModel() {
  const vertices = [];
  const triangles = [];
  const triCount = 46_000;
  for (let i = 0; i < triCount; i++) {
    const row = Math.floor(i / 250);
    const col = i % 250;
    const x0 = -0.45 + (col / 250) * 0.85;
    const z0 = -0.45 + (row / 200) * 0.85;
    const y0 = -0.4 + ((i % 7) * 0.1);
    const base = vertices.length;
    vertices.push([Number(x0.toFixed(5)), Number(y0.toFixed(5)), Number(z0.toFixed(5))]);
    vertices.push([Number((x0 + 0.0025).toFixed(5)), Number(y0.toFixed(5)), Number(z0.toFixed(5))]);
    vertices.push([Number(x0.toFixed(5)), Number((y0 + 0.0025).toFixed(5)), Number((z0 + 0.0025).toFixed(5))]);
    triangles.push([base, base + 1, base + 2]);
  }
  const objects = [
    {
      id: 'mesh-sculpture',
      label: 'Detailed Arch Mesh',
      kind: 'mesh',
      role: 'furniture',
      position: { x: -2, y: 1, z: 0 },
      size: { x: 1.5, y: 1.5, z: 1.5 },
      color: '#667788',
      mesh: { vertices, triangles },
    },
  ];
  for (let i = 0; i < 1550; i++) {
    objects.push({
      id: `prop-${i}`,
      kind: 'box',
      role: 'furniture',
      position: { x: -4 + (i % 40) * 0.2, y: 0.2, z: -2.5 + Math.floor(i / 40) * 0.12 },
      size: { x: 0.1, y: 0.2, z: 0.1 },
      color: '#556677',
    });
  }
  return {
    version: 1,
    name: 'Multi-Room Export',
    bounds: { width: 12, depth: 8, height: 3 },
    rooms: [
      { id: 'main', label: 'Main Room', polygon: [[-6, -4], [0, -4], [0, 4], [-6, 4]], color: '#3b4048' },
      { id: 'annex', label: 'Annex', polygon: [[0, -4], [6, -4], [6, 4], [0, 4]], color: '#45484f' },
    ],
    objects,
    bindings: [
      { id: 'b-main', fixtureId: 1, unit: 0, position: { x: -3, y: 2.2, z: 0 }, confidence: 'measured' },
    ],
  };
}

describe('stage-preview rules', () => {
  it('all GLSL shaders contain zero D3D11-unsafe return, continue, or discard inside loop bodies', () => {
    const files = walkFiles(PUBLIC_SRC);
    const shaders = files.flatMap((file) => extractGlslShaders(file, fs.readFileSync(file, 'utf8')));
    assert.ok(shaders.length >= 10, `Expected at least 10 GLSL shaders under public-src/, found ${shaders.length}`);
    const failures = [];
    for (const shader of shaders) {
      const bad = findForbiddenLoopExits(shader.body);
      for (const issue of bad) failures.push(`${shader.file}:${shader.line} — ${issue}`);
    }
    assert.deepEqual(failures, [], `D3D11-unsafe loop exits found in shaders: ${failures.join('; ')}`);
  });
});

describe('stage-preview code proofs', () => {
  it('drawnRoom and lightPlaces select only rooms containing patched fixtures', () => {
    const profile = { id: 'par-rgb', channelCount: 3, channelMap: { red: 0, green: 1, blue: 2 } };
    const fixtures = [{ id: 1, profileId: 'par-rgb', position: { x: 25, y: 50 } }];
    const rig = buildRig(fixtures, () => profile);
    const model = {
      version: 1,
      name: 'Three-room plan',
      bounds: { width: 12, depth: 6, height: 3 },
      rooms: [
        { id: 'living', label: 'Living', polygon: [[-6, -3], [-2, -3], [-2, 3], [-6, 3]] },
        { id: 'hall', label: 'Hall', polygon: [[-2, -3], [2, -3], [2, 3], [-2, 3]] },
        { id: 'kitchen', label: 'Kitchen', polygon: [[2, -3], [6, -3], [6, 3], [2, 3]] },
      ],
      objects: [
        { id: 'sofa', kind: 'box', role: 'furniture', position: { x: -4, y: 0.4, z: 0 }, size: { x: 1.5, y: 0.8, z: 0.9 } },
        { id: 'divider', kind: 'box', role: 'wall', position: { x: -2, y: 1.5, z: 0 }, size: { x: 0.1, y: 3, z: 6 } },
        { id: 'hall-table', kind: 'box', role: 'furniture', position: { x: 0, y: 0.4, z: 0 }, size: { x: 0.8, y: 0.8, z: 0.8 } },
        { id: 'stove', kind: 'box', role: 'furniture', position: { x: 4, y: 0.4, z: 0 }, size: { x: 0.8, y: 0.8, z: 0.8 } },
      ],
      bindings: [
        { id: 'living-lamp', fixtureId: 1, unit: 0, position: { x: -4, y: 2.2, z: 0 }, confidence: 'measured' },
        { id: 'unpatched-kitchen', fixtureId: 99, unit: 0, position: { x: 4, y: 2.2, z: 0 }, confidence: 'measured' },
      ],
      listeners: [
        { id: 'listener-living', position: { x: -4, y: 1.2, z: 1 }, facingDeg: 0 },
        { id: 'listener-kitchen', position: { x: 4, y: 1.2, z: 1 }, facingDeg: 0 },
      ],
    };

    const places = lightPlaces(rig, model);
    assert.equal(places.length, 1, 'Only patched fixture bindings contribute light places');
    const drawn = drawnRoom(model, places);
    assert.deepEqual(drawn.rooms.map((r) => r.id), ['living']);
    const objIds = drawn.objects.map((o) => o.id);
    assert.ok(objIds.includes('sofa'), 'Living furniture is kept');
    assert.ok(objIds.includes('divider'), 'Wall bounding Living is kept');
    assert.ok(!objIds.includes('hall-table'), 'Unpatched Hall furniture is excluded');
    assert.ok(!objIds.includes('stove'), 'Unpatched Kitchen furniture is excluded');
    assert.deepEqual(drawn.listeners.map((l) => l.id), ['listener-living']);
    assert.equal(drawn.box.open.x[0], false);
    assert.equal(drawn.box.open.x[1], true, 'Cut internal edge toward Hall is open');
  });

  it('stageMode never claims Live output when stopped or disarmed and stopped renderer stays quiescent dark', () => {
    const stoppedDisarmed = stageMode({ connected: true, armed: false, blackout: false, playing: false });
    assert.equal(stoppedDisarmed.tag, 'Preview (disarmed)');
    assert.doesNotMatch(stoppedDisarmed.tag, /Live output/i);
    assert.match(stoppedDisarmed.note, /Stopped/i);

    const playingDisarmed = stageMode({ connected: true, armed: false, blackout: false, playing: true });
    assert.equal(playingDisarmed.tag, 'Preview (disarmed)');
    assert.equal(playingDisarmed.note, undefined);

    const armedBlackout = stageMode({ connected: true, armed: true, blackout: true, playing: true });
    assert.equal(armedBlackout.tag, 'Blackout');
    assert.match(armedBlackout.note, /Blackout/i);

    const armedLive = stageMode({ connected: true, armed: true, blackout: false, playing: true });
    assert.equal(armedLive.tag, 'Live output');

    const prevRunning = state.running;
    const prevBlackout = state.masterBlackout;
    const prevPattern = state.pattern;
    const prevBg = state.background;
    try {
      state.running = false;
      reconcileFreeClock(true);
      state.masterBlackout = false;
      state.pattern = 'rainbow';
      state.background = { version: 1, mode: 'off', level: 0, colour: { r: 0, g: 0, b: 0, w: 0, a: 0, uv: 0 } };
      for (let i = 0; i < 6; i++) {
        renderFrame();
        const universes = getDmxUniverses();
        assert.ok(universes.length > 0, 'Expected at least one active universe');
        for (const [, buf] of universes) {
          const lit = buf.some((v) => v !== 0);
          assert.equal(lit, false, `Stopped engine emitted non-zero DMX preview data on tick ${i}`);
        }
      }
    } finally {
      state.running = prevRunning;
      reconcileFreeClock(true);
      state.masterBlackout = prevBlackout;
      state.pattern = prevPattern;
      state.background = prevBg;
    }
  });

  it('createIdlePause auto-pauses on idle, resumes on interaction, and StageView renders no manual Pause button', async () => {
    let clockMs = 1_000;
    let nextId = 1;
    const timers = new Map();
    const listeners = new Map();
    let activitySent = 0;
    const ctrl = createIdlePause({
      now: () => clockMs,
      setTimer: (fn, ms) => {
        const id = nextId++;
        timers.set(id, { fn, due: clockMs + ms });
        return id;
      },
      clearTimer: (id) => timers.delete(id),
      send: () => { activitySent++; return true; },
      target: { addEventListener: (type, fn) => listeners.set(type, fn) },
    });

    const flushDue = () => {
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.due <= clockMs) {
          timers.delete(id);
          entry.fn();
        }
      }
    };

    assert.equal(ctrl.paused.value, null);
    ctrl.update({ minutes: 5, armed: true });
    clockMs += 10 * 60_000;
    flushDue();
    assert.equal(ctrl.paused.value, null, 'Armed page never idle-pauses');

    ctrl.update({ minutes: 5, armed: false });
    clockMs += 4 * 60_000;
    flushDue();
    assert.equal(ctrl.paused.value, null);

    listeners.get('pointerdown')();
    assert.equal(activitySent, 1);
    clockMs += 4 * 60_000;
    flushDue();
    assert.equal(ctrl.paused.value, null, 'Recent user input defers idle pause');

    clockMs += 60_000;
    flushDue();
    assert.equal(ctrl.paused.value, 5, 'Idle timeout pauses preview automatically');

    ctrl.resume();
    assert.equal(ctrl.paused.value, null, 'Interaction resume clears paused state');

    clockMs += 5 * 60_000;
    flushDue();
    assert.equal(ctrl.paused.value, 5);
    ctrl.update({ minutes: 5, armed: true });
    assert.equal(ctrl.paused.value, null, 'Arming clears paused state');

    const { h, renderToString, store, connectedSig, StageView } = await loadStageViewModule();
    connectedSig.value = true;
    store.applySnapshot({
      protocol: 2,
      versions: {},
      state: {
        armed: false,
        masterBlackout: false,
        fixtures: [],
        profiles: {},
        control: { version: 1, playing: false, armed: false, frozen: false },
      },
    });
    const html = renderToString(h(StageView, { compact: true })) + renderToString(h(StageView, { compact: false }));
    const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => `${attrs} ${inner}`);
    assert.equal(buttons.some((b) => /\bpause\b/i.test(b)), false, 'StageView must never render a manual Pause preview button');
  });

  it('physical light math holds for dense clocks, high-LED spheres, floor pools, linear Hue, occlusion, and clipping', () => {
    const bulbProfile = { id: 'bulb', channelCount: 3, channelMap: { red: 0, green: 1, blue: 2 } };
    const spotProfile = { id: 'spot', channelCount: 3, channelMap: { red: 0, green: 1, blue: 2 } };
    const clockProfile = makeGridProfile('dense-clock', 8, 8);
    const sphereProfile = makeGridProfile('led-sphere', 8, 8);
    const profiles = { bulb: bulbProfile, spot: spotProfile, 'dense-clock': clockProfile, 'led-sphere': sphereProfile };

    const fixtures = [
      { id: 1, profileId: 'bulb', group: 'room', position: { x: 20, y: 50 } },
      { id: 2, profileId: 'dense-clock', output: { protocol: 'ddp', host: '127.0.0.1' }, position: { x: 50, y: 50 } },
      { id: 3, profileId: 'led-sphere', output: { protocol: 'ddp', host: '127.0.0.1' }, emission: { kind: 'strip', lumen: 300 }, position: { x: 80, y: 50 } },
      { id: 4, profileId: 'spot', emission: { kind: 'beam', beamAngle: 30, lumen: 800 }, position: { x: 30, y: 30 } },
    ];
    const rig = buildRig(fixtures, (f) => profiles[f.profileId]);

    const clockBindings = Array.from({ length: 64 }, (_, i) => ({
      id: `clk-${i}`,
      fixtureId: 2,
      unit: i,
      position: { x: (i % 8) * 0.004, y: 1.5, z: Math.floor(i / 8) * 0.004 },
      confidence: 'measured',
    }));
    const sphereBindings = Array.from({ length: 64 }, (_, i) => ({
      id: `sph-${i}`,
      fixtureId: 3,
      unit: i,
      position: { x: 2 + (i % 8) * 0.03, y: 1.5, z: Math.floor(i / 8) * 0.03 },
      confidence: 'measured',
    }));
    const model = {
      version: 1,
      name: 'Light Math Room',
      bounds: { width: 8, depth: 6, height: 3 },
      rooms: [{ id: 'main', label: 'Main', polygon: [[-4, -3], [4, -3], [4, 3], [-4, 3]] }],
      objects: [
        { id: 'occluder', kind: 'box', role: 'wall', position: { x: 0, y: 1.5, z: -1 }, size: { x: 4, y: 3, z: 0.1 } },
      ],
      bindings: [
        { id: 'bulb-1', fixtureId: 1, unit: 0, position: { x: -2, y: 1.5, z: 0 }, confidence: 'measured' },
        { id: 'spot-1', fixtureId: 4, unit: 0, position: { x: 0, y: 1.5, z: 1 }, lightTarget: { x: 0, y: 1.5, z: -2 }, confidence: 'measured' },
        ...clockBindings,
        ...sphereBindings,
      ],
    };

    const placed = roomRig(fixtures, rig, model, profiles);
    const bulbPool = placed.pools.find((p) => p.fixture === 1);
    const clockPool = placed.pools.find((p) => p.fixture === 2);
    const spherePool = placed.pools.find((p) => p.fixture === 3);
    assert.ok(bulbPool && bulbPool.pool.floor && bulbPool.pool.normal.y === 1 && bulbPool.pool.level > 0,
      'Non-directional bulb must generate a finite floor pool underneath it');
    assert.ok(clockPool && Number.isFinite(clockPool.pool.level) && clockPool.pool.level < bulbPool.pool.level * 0.1,
      `Dense 4mm clock pool (${clockPool?.pool.level}) must be heavily attenuated vs 806 lm bulb (${bulbPool.pool.level})`);
    assert.ok(spherePool && Number.isFinite(spherePool.pool.level) && spherePool.pool.level < bulbPool.pool.level,
      `300 lm 64-LED sphere pool (${spherePool?.pool.level}) must reflect physical lumen rather than multiplying bulb counts`);

    const spot = placed.lamps.find((l) => l.fixture === 4);
    assert.ok(spot && spot.kind === 'par');
    assert.ok(spot.aim.z < -0.99, 'Aimed beam points along surveyed lightTarget vector');
    const blockers = blockersOf(model.objects);
    const hit = surfaceHit({ x: 0, y: 1.5, z: 1 }, { x: 0, y: 0, z: -1 }, model.bounds, blockers);
    assert.equal(hit.id, 'occluder', 'Opaque wall blocks beam before crossing to the far room wall');
    assert.ok(Math.abs(hit.length - 1.95) < 0.01, `Beam stops at occluder front face (expected ~1.95m, got ${hit.length})`);
    assert.ok(blockerHit({ x: 0, y: 1.5, z: 1 }, { x: 0, y: 0, z: -1 }, blockers[0]).length < 2);

    const linFull = new Float32Array(3);
    const linHalf = new Float32Array(3);
    lightRGB({ r: 255, g: 0, b: 0 }, linFull);
    lightRGB({ r: 128, g: 0, b: 0 }, linHalf);
    assert.ok(Math.abs(linFull[0] - 1) < 1e-6 && Math.abs(linHalf[0] - 128 / 255) < 1e-6,
      'Hue and lamp outputs scale linearly (byte / 255)');
    const hueMix = hueSectionColour({ red: 0, green: 1, blue: 2, warmWhite: 3 }, (o) => [255, 100, 0, 100][o] ?? 0, null);
    assert.ok(hueMix.r <= 255 && hueMix.r >= hueMix.g && hueMix.g >= hueMix.b);

    const overbright = new Float32Array(3);
    lightRGB({ r: 255, g: 128, b: 0, w: 200 }, overbright);
    assert.ok(Math.abs(overbright[0] - 1) < 1e-6 && overbright[1] > overbright[2] && overbright[2] > 0,
      'Overbright emitter mix scales proportionally without clipping distortion');

    const sceneSrc = fs.readFileSync(path.join(PUBLIC_SRC, 'stage3d', 'scene.js'), 'utf8');
    assert.match(sceneSrc, /color \/ max\(\s*1\.0,\s*max\(\s*color\.r,\s*max\(\s*color\.g,\s*color\.b\s*\)\s*\)\s*\)/,
      '3D output tone mapping must preserve hue via max(1.0, max(r, g, b))');
    const toneMap = ([r, g, b]) => {
      const d = Math.max(1, Math.max(r, Math.max(g, b)));
      return [r / d, g / d, b / d];
    };
    const [tr, tg, tb] = toneMap([4.0, 2.0, 0.0]);
    assert.deepEqual([tr, tg, tb], [1.0, 0.5, 0.0]);
    assert.deepEqual(toneMap([0, 0, 0]), [0, 0, 0]);

    const zero = new Float32Array(3);
    assert.equal(lightRGB(null, zero), 0);
    assert.deepEqual([...zero], [0, 0, 0]);
    assert.equal(lightCss({ r: 0, g: 0, b: 0 }), 'rgb(0,0,0)');
    meanLightRGB([{ unit: 0, weight: 1 }], [{ r: 0, g: 0, b: 0 }], zero);
    assert.ok(zero.every((v) => Number.isFinite(v) && v === 0));
    landingRGB({ unit: 0 }, [{ r: 0, g: 0, b: 0 }], zero, new Float32Array(3));
    assert.ok(zero.every((v) => Number.isFinite(v) && v === 0));
  });

  it('preview stream paces smoothly with the 44 Hz engine without systematic periodic drops', async (t) => {
    const api = await startApi(t, { sockets: true });
    const prev = { running: state.running, pattern: state.pattern, bpm: state.bpm, masterBlackout: state.masterBlackout, masterDimmer: state.masterDimmer };
    state.running = true;
    state.masterBlackout = false;
    state.masterDimmer = 255;
    state.pattern = 'ribbon';
    state.bpm = 180;
    conductor.setBpm(180);
    reconcileFreeClock(true);

    startEngine({ thread: 'main' });
    const client = ioClient(api.url, { transports: ['websocket'], auth: { protocol: 2 } });
    t.after(async () => {
      client.close();
      await stopEngine();
      Object.assign(state, prev);
      conductor.setBpm(prev.bpm);
      reconcileFreeClock(true);
    });

    await new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });

    const stamps = [];
    client.on('dmx-frame', (buf) => {
      if (decodeDmxFrame(buf)) stamps.push(performance.now());
    });
    client.emit('subscribe', ['dmx']);

    await new Promise((resolve) => setTimeout(resolve, 750));
    assert.ok(stamps.length >= 20, `Expected steady ~44 Hz preview cadence (>=20 frames in 750ms), got ${stamps.length}`);
    const gaps = [];
    for (let i = 1; i < stamps.length; i++) gaps.push(stamps[i] - stamps[i - 1]);
    gaps.sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    const longGaps = gaps.filter((g) => g >= FRAME_MS * 1.9).length;
    assert.ok(median >= FRAME_MS * 0.5 && median <= FRAME_MS * 1.6,
      `Expected median preview interval near ${FRAME_MS.toFixed(1)}ms, got ${median.toFixed(1)}ms`);
    assert.ok(longGaps / gaps.length < 0.2,
      `Expected no systematic periodic frame drops, got ${longGaps}/${gaps.length} gaps >= 1.9x frame period`);
  });

  it('Room API accepts >65k-vertex >1,500-object >4 MiB import, enforces 428/412/304 preconditions, and serves stage helper schemas', async (t) => {
    const api = await startApi(t);
    const getInitial = await fetch(`${api.url}/api/stage/room`);
    assert.equal(getInitial.status, 200);
    const initialTag = getInitial.headers.get('etag');
    assert.ok(initialTag, 'GET /api/stage/room must return an ETag');

    const notMod = await fetch(`${api.url}/api/stage/room`, { headers: { 'If-None-Match': initialTag } });
    assert.equal(notMod.status, 304);

    const model = makeLargeMultiRoomModel();
    const rawJson = JSON.stringify(model);
    assert.ok(model.objects[0].mesh.vertices.length > 65_000, 'Test payload exceeds 65,000 vertices');
    assert.ok(model.objects.length > 1_500, 'Test payload exceeds 1,500 objects');
    assert.ok(Buffer.byteLength(rawJson) > 4 * 1024 * 1024, `Test payload must exceed 4 MiB, got ${Buffer.byteLength(rawJson)}`);

    const missingMatch = await fetch(`${api.url}/api/stage/room`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...model, objects: [] }),
    });
    assert.equal(missingMatch.status, 428);

    const missingDelMatch = await fetch(`${api.url}/api/stage/room`, { method: 'DELETE' });
    assert.equal(missingDelMatch.status, 428);

    const stalePut = await fetch(`${api.url}/api/stage/room`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"stale-revision"' },
      body: JSON.stringify({ ...model, objects: [] }),
    });
    assert.equal(stalePut.status, 412);

    const putLarge = await fetch(`${api.url}/api/stage/room`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': initialTag },
      body: rawJson,
    });
    assert.equal(putLarge.status, 200, 'Large multi-room architectural import must succeed');
    const putBody = await putLarge.json();
    assert.equal(putBody.ok, true);
    const newTag = putLarge.headers.get('etag');
    assert.ok(newTag && newTag !== initialTag);

    const cachedAfterPut = await fetch(`${api.url}/api/stage/room`, { headers: { 'If-None-Match': newTag } });
    assert.equal(cachedAfterPut.status, 304);

    const staleAfterPut = await fetch(`${api.url}/api/stage/room`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': initialTag },
      body: JSON.stringify({ ...model, objects: [] }),
    });
    assert.equal(staleAfterPut.status, 412);

    const reloaded = new RoomSceneStore(path.join(testConfigDir, 'stage-room.json')).load().peek();
    assert.equal(reloaded.room?.objects.length, model.objects.length);
    assert.equal(reloaded.room?.objects[0].mesh.vertices.length, model.objects[0].mesh.vertices.length);

    const reportRes = await fetch(`${api.url}/api/stage/room/report`);
    assert.equal(reportRes.status, 200);
    const report = await reportRes.json();
    assert.equal(report.ok, true);
    assert.equal(typeof report.revision, 'string');
    assert.equal(typeof report.units, 'number');
    assert.ok(Array.isArray(report.unbound) && Array.isArray(report.shared) && Array.isArray(report.far));

    const supplyRes = await fetch(`${api.url}/api/stage/supply?fresh=1`);
    assert.equal(supplyRes.status, 200);
    const supply = await supplyRes.json();
    assert.equal(supply.ok, true);
    assert.equal(typeof supply.reads, 'boolean');
    assert.ok(Array.isArray(supply.models) && Array.isArray(supply.gaps));

    const staleDelete = await fetch(`${api.url}/api/stage/room`, {
      method: 'DELETE',
      headers: { 'If-Match': initialTag },
    });
    assert.equal(staleDelete.status, 412);

    const okDelete = await fetch(`${api.url}/api/stage/room`, {
      method: 'DELETE',
      headers: { 'If-Match': newTag },
    });
    assert.equal(okDelete.status, 200);
  });
});

import { startApi, dir as testConfigDir } from '../helpers/api.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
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
import { renderFrame } from '../../src/server/engine.ts';
import { FRAME_MS } from '../../src/server/frame-clock.ts';
import { RoomSceneStore } from '../../src/server/room-scene-store.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_SRC = path.join(ROOT, 'public-src');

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
    const files = fs.globSync('**/*.{js,jsx,mjs}', { cwd: PUBLIC_SRC }).map(file => path.join(PUBLIC_SRC, file));
    const shaders = files.flatMap((file) => extractGlslShaders(file, fs.readFileSync(file, 'utf8')));
    assert.ok(shaders.length, 'No shader sources found');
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

  it('Stage labels follow output ownership and Stop with Background off emits darkness', () => {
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
    assert.equal(stageMode({ connected: true, armed: true, playing: false }).tag, 'Live output');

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

  it('Idle preview pauses only while disarmed and resumes on interaction', () => {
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
      position: {
        x: 2 + 0.1 * Math.sin(Math.PI * (i % 8) / 4) * Math.cos(Math.PI * (i / 64 - 0.5)),
        y: 1.5 + 0.1 * Math.sin(Math.PI * (i / 64 - 0.5)),
        z: 0.1 * Math.cos(Math.PI * (i % 8) / 4) * Math.cos(Math.PI * (i / 64 - 0.5)),
      },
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

    const zero = new Float32Array(3);
    assert.equal(lightRGB(null, zero), 0);
    assert.deepEqual([...zero], [0, 0, 0]);
    assert.equal(lightCss({ r: 0, g: 0, b: 0 }), 'rgb(0,0,0)');
    meanLightRGB([{ unit: 0, weight: 1 }], [{ r: 0, g: 0, b: 0 }], zero);
    assert.ok(zero.every((v) => Number.isFinite(v) && v === 0));
    landingRGB({ unit: 0 }, [{ r: 0, g: 0, b: 0 }], zero, new Float32Array(3));
    assert.ok(zero.every((v) => Number.isFinite(v) && v === 0));
  });

  it('a Stage subscription publishes the newest DMX on every engine interval', async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const api = await startApi(t, { sockets: true });
    const saved = { running: state.running, pattern: state.pattern, masterDimmer: state.masterDimmer };
    const client = ioClient(api.url, { transports: ['websocket'], auth: { protocol: 2 } });
    t.after(() => { client.close(); Object.assign(state, saved); });
    await once(client, 'connect', { signal: AbortSignal.timeout(5000) });
    client.emit('subscribe', ['dmx']);
    await client.timeout(5000).emitWithAck('sync', { live: true });
    state.running = true;
    state.pattern = 'solid';
    for (let frame = 1; frame <= 88; frame++) {
      state.masterDimmer = frame * 2;
      renderFrame();
      const [[universe, bytes]] = getDmxUniverses();
      t.mock.timers.tick(Math.ceil(FRAME_MS));
      const packet = api.integrations.publisher.lastDmxFrame();
      assert.deepEqual([...decodeDmxFrame(packet)[universe]], [...bytes], 'DMX sample ' + frame);
    }
  });

  it('Room API accepts >65k-vertex >1,500-object >4 MiB import, enforces 428/412/304 preconditions, and serves stage helper schemas', async (t) => {
    const { call } = await startApi(t);
    const url = '/api/stage/room';
    const initial = await call('GET', url);
    assert.equal(initial.status, 200);
    const tag = initial.headers.etag;
    assert.ok(tag);
    const model = makeLargeMultiRoomModel();
    assert.ok(model.objects[0].mesh.vertices.length > 65_000);
    assert.ok(model.objects.length > 1_500);
    assert.ok(Buffer.byteLength(JSON.stringify(model)) > 4 * 1024 * 1024);

    const small = { ...model, objects: [] };
    const saved = await call('PUT', url, model, { 'If-Match': tag });
    assert.equal(saved.status, 200);
    const current = saved.headers.etag;
    assert.ok(current && current !== tag);
    assert.equal((await call('GET', url, undefined, { 'If-None-Match': current })).status, 304);
    for (const method of ['PUT', 'DELETE']) {
      const body = method === 'PUT' ? small : undefined;
      assert.equal((await call(method, url, body)).status, 428);
      assert.equal((await call(method, url, body, { 'If-Match': tag })).status, 412);
    }

    const { room, revision } = new RoomSceneStore(path.join(testConfigDir, 'stage-room.json')).load().peek();
    assert.equal(room.objects.length, model.objects.length);
    assert.equal(room.objects[0].mesh.vertices.length, model.objects[0].mesh.vertices.length);
    const { body: report } = await call('GET', url + '/report');
    assert.equal(report.revision, revision);
    assert.ok(report.units > 0 && Array.isArray(report.unbound) && Array.isArray(report.shared) && Array.isArray(report.far));
    const { body: supply } = await call('GET', '/api/stage/supply?fresh=1');
    assert.equal(supply.reads, false);
    assert.ok(Array.isArray(supply.models) && Array.isArray(supply.gaps));
    assert.equal((await call('DELETE', url, undefined, { 'If-Match': current })).status, 200);
  });
});

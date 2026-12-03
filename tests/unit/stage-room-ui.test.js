import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';
import { PerspectiveCamera, Vector3 } from 'three';
import { buildRig } from '../../src/shared/rig.ts';
import { placeRig, roomRig, roomViews, hasBeams, meanLightRGB, TRUSS_H, STAGE_FOV, ROOM_BULB, eyeView } from '../../public-src/stage3d/world.js';
import { buildUnitSpace } from '../../src/shared/space.ts';

const profiles = { lamp: { channelMap: { red: 0 } }, bar: { cells: [{ channelMap: { red: 0 } }, { channelMap: { red: 1 } }] } };
const fixtures = [{ id: 10, label: 'Lamp', profileId: 'lamp' }, { id: 20, label: 'Bar', profileId: 'bar' }];
const rig = buildRig(fixtures, (fixture) => profiles[fixture.profileId]);
const binding = (id, fixtureId, unit = 0) => ({ id, fixtureId, unit, position: { x: 1, y: 1.2, z: -1 }, confidence: 'estimated' });
const model = { version: 1, name: 'Test room', bounds: { width: 6, depth: 4, height: 2.8 }, rooms: [], objects: [], bindings: [] };

test('generic fixtures honor explicit floor-to-ceiling heights', () => {
  const fixture = { ...fixtures[0], position: { x: 50, y: 50, height: 25 }, group: 'front' };
  const placed = placeRig([fixture], profiles, buildRig([fixture], () => profiles.lamp));
  assert.equal(placed.lamps[0].position.y, TRUSS_H / 4);
});

test('room bindings resolve local unit indices after other fixtures', () => {
  const placed = roomRig(fixtures, rig, { ...model, bindings: [binding('cell', 20, 1)] });
  assert.equal(placed.cells[0].unit, 2);
});

test('shared channels can illuminate several physical positions', () => {
  const placed = roomRig(fixtures, rig, { ...model, bindings: [binding('a', 10), binding('b', 10)] });
  assert.deepEqual(placed.lamps.map((lamp) => lamp.unit), [0, 0]);
});

test('surveyed strip paths retain corners and source units instead of bulb markers', () => {
  const path = [{ x: -1, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 1, y: 1, z: 1 }];
  const placed = roomRig(fixtures, rig, { ...model, bindings: [{ ...binding('strip', 10), path }] });
  assert.equal(placed.lamps.length, 0);
  assert.deepEqual(placed.cells.map((cell) => [cell.unit, cell.length, cell.position]),
    [[0, 2, { x: 0, y: 1, z: 0 }], [0, 1, { x: 1, y: 1, z: 0.5 }]]);
  const mixed = roomRig(fixtures, rig, { ...model, bindings: [{ ...average([
    { fixtureId: 10, unit: 0, weight: 1 }, { fixtureId: 20, unit: 1, weight: 3 },
  ]), path }] });
  assert.deepEqual(mixed.cells[1].sources, [{ unit: 0, weight: 1 }, { unit: 2, weight: 3 }]);
});

test('a placed fixture no binding names is drawn where the effects sample it, an unplaced one is not', () => {
  const cube = { id: 30, label: 'Cube', profileId: 'pixels', position: { x: 80, y: 60, height: 30 },
    geometry: { length: 5, angle: 0, points: [{ x: -1, y: 0, height: -2 }, { x: 0, y: 0, height: -2 }, { x: 1, y: 0, height: 2 }] } };
  const loose = { id: 40, label: 'Loose', profileId: 'lamp' };
  const local = { ...profiles, pixels: { cells: [0, 1, 2].map((red) => ({ channelMap: { red } })) } };
  const patch = [...fixtures, cube, loose];
  const plotRig = buildRig(patch, (fixture) => local[fixture.profileId]);
  const room = { ...model, bindings: [binding('lamp', 10)] };
  const placed = roomRig(patch, plotRig, room, local);
  const space = buildUnitSpace(plotRig, room);
  const drawn = placed.cells.filter((cell) => cell.fixture === 30);
  assert.deepEqual(drawn.map((cell) => cell.unit), [3, 4, 5]);
  for (const cell of drawn) {
    assert.equal(cell.plot, true);
    for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(cell.position[axis] - space[axis][cell.unit]) < 1e-6, `${axis} of unit ${cell.unit}`);
  }
  assert.deepEqual(placed.plotted.map((fixture) => fixture.id), [30]);
  assert.deepEqual(placed.missing.map((fixture) => fixture.id), [20, 30, 40], 'still listed for a room position');
  assert.equal(placed.lamps.filter((lamp) => lamp.fixture === 40).length, 0, 'a fixture with no position anywhere is not invented');
  const pitch = Math.hypot(space.x[4] - space.x[3], space.y[4] - space.y[3], space.z[4] - space.z[3]);
  assert.ok(Math.abs(drawn[0].size - 0.4 * pitch) < 1e-6, 'a pixel is drawn 0.4 of its pitch across');
  const [body] = placed.bodies;
  assert.equal(body.fixture, 30);
  for (const axis of ['x', 'y', 'z']) {
    const at = drawn.map((cell) => cell.position[axis]), lo = Math.min(...at), hi = Math.max(...at);
    assert.ok(Math.abs(body.position[axis] - (lo + hi) / 2) < 1e-9 && Math.abs(body.size[axis] - (hi - lo + drawn[0].size)) < 1e-9,
      `its body spans its pixels and one pixel more (${axis})`);
  }
  assert.equal(roomRig(fixtures, rig, room, local).bodies.length, 0, 'a bound or unplaced fixture gets no body');
});

test('a room draws bulbs at their physical size and the generic venue at its own', () => {
  const room = roomRig(fixtures, rig, { ...model, bindings: [binding('lamp', 10)] });
  assert.equal(room.lamps[0].body, ROOM_BULB);
  const venue = placeRig([{ ...fixtures[0], position: { x: 50, y: 50 }, group: 'room' }], profiles, buildRig([fixtures[0]], () => profiles.lamp));
  assert.equal(venue.lamps[0].body, undefined);
});

test('a fixture drawn partly as room objects sizes its pixels by the pitch of all of them', () => {
  const bar = { id: 1, label: 'Bar', profileId: 'bar' }, profile = { id: 'bar', channelMap: {}, cells: Array.from({ length: 8 }, () => ({})) };
  // Units 0 to 3 are pixels 10 cm apart; room objects draw units 4 to 7, 1 cm apart.
  const bindings = profile.cells.map((_, unit) => ({ id: `b${unit}`, fixtureId: 1, unit, position: { x: unit < 4 ? unit * 0.1 : 1 + unit * 0.01, y: 1, z: 0 } }));
  const objects = [4, 5, 6, 7].map((unit) => ({ id: `o${unit}`, kind: 'box', role: 'furniture', position: bindings[unit].position, size: { x: 0.01, y: 0.01, z: 0.01 }, lightBindingId: `b${unit}` }));
  const placed = roomRig([bar], buildRig([bar], () => profile), { bounds: { width: 6, depth: 6, height: 2.6 }, objects, bindings }, { bar: profile });
  assert.equal(placed.cells.length, 4);
  for (const cell of placed.cells) assert.ok(Math.abs(cell.size - 0.004) < 1e-9, `0.4 of the 1 cm pitch, not of the 10 cm one: ${cell.size}`);
});

test('eye level stands behind the first listener inside the room, or at its front edge', () => {
  const bounds = { width: 4, depth: 5, height: 2.6 };
  const behind = eyeView(bounds, { position: { x: 1, y: 1.1, z: 0.5 }, facingDeg: 90 });
  assert.deepEqual(behind.position.map((v) => Math.round(v * 100) / 100), [-0.5, 1.6, 0.5]);
  assert.deepEqual(behind.target.map((v) => Math.round(v * 100) / 100), [1.8, 1, 0.5], 'looking where it faces, inside the walls');
  assert.deepEqual(eyeView(bounds).position, [0, 1.6, 2.3]);
  assert.deepEqual(roomViews(bounds, 1, { position: { x: 1, y: 1.1, z: 0.5 }, facingDeg: 90 }).eye, behind);
});

const average = (sources) => ({ id: 'physical', aggregation: 'weightedMean', sources,
  position: { x: 0, y: 1, z: 0 }, confidence: 'estimated' });

test('several source units render one physical marker', () => {
  const placed = roomRig(fixtures, rig, { ...model, bindings: [average([
    { fixtureId: 10, unit: 0, weight: 1 }, { fixtureId: 20, unit: 1, weight: 3 },
  ])] });
  assert.deepEqual([placed.lamps.length, placed.cells.length, placed.lamps[0].sources.map((source) => source.unit)], [1, 0, [0, 2]]);
});

test('physical averages use normalized linear RGB source weights', () => {
  const out = new Float32Array(3);
  meanLightRGB([{ unit: 0, weight: 1e300 }, { unit: 1, weight: 3e300 }], [{ r: 255 }, { b: 255 }], out);
  assert.deepEqual([...out], [0.25, 0, 0.75]);
});

test('missing source weights remain black in an incomplete physical average', () => {
  const placed = roomRig(fixtures, rig, { ...model, bindings: [average([
    { fixtureId: 10, unit: 0, weight: 1 }, { fixtureId: 999, unit: 0, weight: 3 },
  ])] });
  const out = new Float32Array(3);
  meanLightRGB(placed.lamps[0].sources, [{ w: 255 }], out);
  assert.deepEqual([...out], [0.25, 0.25, 0.25]);
  assert.equal(placed.incomplete[0].missingSources, 1);
});

test('an output frame missing a known source retains its black weight', () => {
  const out = new Float32Array(3);
  meanLightRGB([{ unit: 0, weight: 1 }, { unit: 2, weight: 3 }], [{ r: 255 }], out);
  assert.deepEqual([...out], [0.25, 0, 0]);
});

test('shared channel coverage identifies all affected physical markers', () => {
  const first = average([{ fixtureId: 10, unit: 0, weight: 1 }]);
  const second = { ...first, id: 'other' };
  const placed = roomRig(fixtures, rig, { ...model, bindings: [first, second] });
  assert.deepEqual(placed.shared, [{ fixtureId: 10, unit: 0, bindings: ['physical', 'other'] }]);
});

test('room placements never fabricate trusses', () => {
  assert.deepEqual(roomRig(fixtures, rig, { ...model, bindings: [binding('a', 10)] }).trusses, []);
});

test('unknown fixtures and unavailable cells remain unresolved', () => {
  const missing = [binding('missing', 999), binding('cell', 20, 4)];
  assert.deepEqual(roomRig(fixtures, rig, { ...model, bindings: missing }).unresolved, missing);
});

test('partly mapped bars remain distinct from fixtures without positions', () => {
  const placed = roomRig(fixtures, rig, { ...model, bindings: [binding('cell', 20, 1)] });
  assert.deepEqual([placed.partial.map((fixture) => fixture.id), placed.missing.map((fixture) => fixture.id)], [[20], [10]]);
});

test('room camera distance grows with the imported floor', () => {
  const small = roomViews({ width: 4, depth: 3, height: 2.5 });
  const large = roomViews({ width: 16, depth: 12, height: 2.5 });
  assert.ok(large.above.position[1] > small.above.position[1] * 2);
});

test('room cameras fit every corner in portrait and landscape viewports', () => {
  const bounds = { width: 8, depth: 10, height: 3 };
  for (const aspect of [0.5, 1, 3]) for (const name of ['audience', 'above', 'side']) {
    const view = roomViews(bounds, aspect)[name];
    const camera = new PerspectiveCamera(STAGE_FOV, aspect, 0.1, 1000);
    camera.position.set(...view.position);
    camera.lookAt(...view.target);
    camera.updateMatrixWorld();
    for (const x of [-4, 4]) for (const y of [0, 3]) for (const z of [-5, 5]) {
      const projected = new Vector3(x, y, z).project(camera);
      assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1);
    }
  }
});

const root = path.join(import.meta.dirname, '../..');
const built = await esbuild.build({
  stdin: { contents: "export { replaceStageRoom, withRoomBinding, StageRoomPanel } from './public-src/components/StageRoomPanel.jsx'; export { render } from 'preact-render-to-string'; export { h } from 'preact';", resolveDir: root },
  bundle: true, format: 'esm', platform: 'node', write: false, jsx: 'automatic', jsxImportSource: 'preact',
  alias: { 'socket.io-client': path.join(root, 'tests/helpers/fake-socket-io.js') }, logLevel: 'silent',
});
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-room-ui-'));
const file = path.join(directory, 'ui.mjs');
fs.writeFileSync(file, built.outputFiles[0].text);
const ui = await import(file);
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

test('room replacement uses the loaded revision without patch writes', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ room: model, revision: 'next' }) };
  });
  await ui.replaceStageRoom(model, 'current');
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method, options.headers['If-Match']]), [['api/stage/room', 'PUT', 'current']]);
});

test('clearing a room also requires the loaded revision', async (t) => {
  let call;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    call = options;
    return { ok: true, json: async () => ({ room: null, revision: 'empty' }) };
  });
  await ui.replaceStageRoom(null, 'current');
  assert.deepEqual([call.method, call.headers['If-Match'], call.body], ['DELETE', 'current', undefined]);
});

test('editing a binding preserves other bindings and room geometry', () => {
  const original = { ...model, bindings: [binding('a', 10), binding('b', 20)] };
  const changed = binding('a', 10); changed.position.x = 2;
  const next = ui.withRoomBinding(original, changed, 'a');
  assert.deepEqual(next.bindings, [original.bindings[1], changed]);
  assert.equal(next.objects, original.objects);
  assert.equal(original.bindings[0].position.x, 1);
});

test('unplaced fixtures expose a placement action', () => {
  const markup = ui.render(ui.h(ui.StageRoomPanel, { snapshot: { room: model, revision: 'current' }, fixtures, rig,
    coverage: roomRig(fixtures, rig, model), onChange() {} }));
  assert.equal((markup.match(/>Place<\/button>/g) || []).length, 2);
});

test('the room panel says where the rig stands when the stage leaves rooms out, and nothing when it draws them all', () => {
  const area = (id, label, x) => ({ id, label, polygon: [[x, -2], [x + 1.8, -2], [x + 1.8, 2], [x, 2]] });
  const home = { ...model, rooms: [area('a', 'Main room', -3), area('b', 'Next room', -1), area('c', 'Far room', 1)] };
  const panel = (drawn) => ui.render(ui.h(ui.StageRoomPanel, { snapshot: { room: home, revision: 'current' }, drawn, fixtures, rig,
    coverage: roomRig(fixtures, rig, drawn), onChange() {} }));
  assert.match(panel({ ...home, rooms: [home.rooms[0]] }), /The stage draws where the rig stands: Main room\. 2 rooms without a light are not drawn\./);
  assert.match(panel({ ...home, rooms: home.rooms.slice(0, 2) }), /The stage draws where the rig stands: Main room, Next room\. 1 room without a light is not drawn\./);
  assert.doesNotMatch(panel(home), /The stage draws/);
});

test('haze has a beam to show in only where a lamp is drawn as a par', () => {
  const par = { ...fixtures[0], position: { x: 50, y: 50, height: 100 }, group: 'front' };
  assert.equal(hasBeams(placeRig([par], profiles, buildRig([par], () => profiles.lamp))), true);
  // A room places lamps as bulbs, so there is no beam for the haze to thicken.
  assert.equal(hasBeams(roomRig(fixtures, rig, { ...model, bindings: [binding('a', 10)] })), false);
});

test('room bindings preserve explicit beam geometry and clip beams at room boundaries', () => {
  const beamFixtures = fixtures.map((fixture) => ({ ...fixture, emission: { kind: 'beam', pan: 90, tilt: 0, beamAngle: 30 } }));
  const placed = roomRig(beamFixtures, rig, { ...model, bindings: [binding('spot', 10)] });
  const beam = placed.lamps[0];
  assert.equal(beam.kind, 'par');
  assert.equal(hasBeams(placed), true);
  assert.equal(beam.end.x, model.bounds.width / 2);
  assert.equal(beam.end.y, beam.position.y);
  assert.equal(beam.length, 2);
});

test('mesh emitters consume only their binding marker while retaining weighted coverage', () => {
  const physical = average([{ fixtureId: 10, unit: 0, weight: 1 }, { fixtureId: 20, unit: 1, weight: 3 }]);
  const objects = [{ id: 'shell', lightBindingId: physical.id }, { id: 'second-shell', lightBindingId: physical.id }];
  const placed = roomRig(fixtures, rig, { ...model, objects, bindings: [physical, binding('other', 10)] });
  assert.equal(placed.lamps.length, 1);
  assert.equal(placed.cells.length, 0);
  assert.deepEqual(placed.objectLights, objects.map(object => ({ objectId: object.id, sources: [{ unit: 0, weight: 1 }, { unit: 2, weight: 3 }] })));
  assert.deepEqual(placed.shared, [{ fixtureId: 10, unit: 0, bindings: ['physical', 'other'] }]);
  assert.equal(placed.missing.length, 0);
  assert.deepEqual(placed.partial.map(fixture => fixture.id), [20]);
});

test('mesh emitter missing sources retain black weight and unresolved diagnostics', () => {
  const physical = average([{ fixtureId: 10, unit: 0, weight: 1 }, { fixtureId: 999, unit: 0, weight: 3 }]);
  const candidate = { ...model, objects: [{ id: 'shell', lightBindingId: physical.id }], bindings: [physical] };
  const placed = roomRig(fixtures, rig, candidate);
  const out = new Float32Array(3);
  meanLightRGB(placed.objectLights[0].sources, [{ r: 255 }], out);
  assert.deepEqual([...out], [0.25, 0, 0]);
  assert.equal(placed.incomplete[0].missingSources, 1);
  const missing = roomRig([], { ranges: [] }, candidate);
  assert.deepEqual(missing.objectLights, []);
  assert.deepEqual(missing.unresolved, [physical]);
});


test('editing or removing a binding preserves valid furniture references without moving geometry', () => {
  const original = { ...model, bindings: [binding('a', 10)], objects: [{ id: 'shell', lightBindingId: 'a', lightTint: '#c4dbea', lightAfterglow: '#2a6040', position: { x: 1, y: 1, z: 1 } }] };
  const renamed = ui.withRoomBinding(original, binding('renamed', 10), 'a');
  assert.equal(renamed.objects[0].lightBindingId, 'renamed');
  assert.equal(renamed.objects[0].lightTint, '#c4dbea');
  assert.equal(renamed.objects[0].lightAfterglow, '#2a6040');
  const removed = ui.withRoomBinding(original, null, 'a');
  assert.deepEqual(removed.objects, [{ id: 'shell', position: original.objects[0].position }]);
  assert.equal(original.objects[0].lightBindingId, 'a');
});

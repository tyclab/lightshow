// The room the stage draws (src/shared/rig-rooms.ts): of a model that may hold a whole home, the rooms the rig
// stands in, what belongs to them, and the box the cameras fit. The stored model stays whole.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { buildRig } from '../../src/shared/rig.ts';
import { roomSceneSchema } from '../../src/shared/room-scene.ts';
import { buildUnitSpace } from '../../src/shared/space.ts';
import { drawnRoom, lightPlaces } from '../../src/shared/rig-rooms.ts';
import { roomRig, roomViews, eyeView, STAGE_FOV } from '../../public-src/stage3d/world.js';

const profiles = { lamp: { channelMap: { red: 0 } }, bar: { cells: [{ channelMap: { red: 0 } }, { channelMap: { red: 1 } }] } };
const patch = [{ id: 10, label: 'Lamp', profileId: 'lamp' }, { id: 20, label: 'Bar', profileId: 'bar' }, { id: 30, label: 'Spot', profileId: 'lamp' }];
const rigOf = (fixtures) => buildRig(fixtures, (fixture) => profiles[fixture.profileId]);
const rig = rigOf(patch);

const box = (id, role, x, z, width, depth, more = {}) => ({ id, kind: 'box', role, position: { x, y: 1.25, z }, size: { x: width, y: 2.5, z: depth }, ...more });
// Three rooms, their outlines the inner faces of their walls: west, and east with a store south of it. The walls
// stand between the outlines and outside them.
const HOME = {
  version: 1, name: 'Three rooms', bounds: { width: 10, depth: 6, height: 2.5 },
  rooms: [
    { id: 'west', label: 'West', polygon: [[-4.8, -2.8], [-0.1, -2.8], [-0.1, 2.8], [-4.8, 2.8]] },
    { id: 'east', label: 'East', polygon: [[0.1, -2.8], [4.8, -2.8], [4.8, 0.9], [0.1, 0.9]] },
    { id: 'store', label: 'Store', polygon: [[0.1, 1.1], [4.8, 1.1], [4.8, 2.8], [0.1, 2.8]] },
  ],
  objects: [
    box('wall-middle', 'wall', 0, 0, 0.2, 5.6),
    box('wall-store', 'wall', 2.45, 1, 4.7, 0.2),
    box('wall-west', 'wall', -4.9, 0, 0.2, 5.6),
    box('wall-east', 'wall', 4.9, -0.95, 0.2, 3.7),
    box('facade', 'wall', -5.05, 0, 0.1, 5.6),
    box('sofa', 'furniture', -2.5, 1, 2, 0.9),
    box('shelf', 'furniture', 0.3, -1, 0.4, 1),
    // A door leaf standing open in the middle wall, between west and the store.
    box('door', 'furniture', 0, 2, 0.24, 0.8, { rotation: { x: 0, y: 0.5, z: 0 } }),
    box('crate', 'furniture', 2.5, 2, 0.6, 0.6),
    box('tv', 'screen', 2.5, -2.7, 1.2, 0.05),
  ],
  listeners: [{ id: 'desk', position: { x: 2.5, y: 1.1, z: -1 }, facingDeg: 0 }, { id: 'couch', position: { x: -2.5, y: 1.1, z: 1 }, facingDeg: 90 }],
  anchors: [{ id: 'speaker', position: { x: 4, y: 1, z: -2 } }],
};
const at = (id, fixtureId, x, z, unit = 0) => ({ id, fixtureId, unit, position: { x, y: 2, z }, confidence: 'estimated' });
// A model as the server stores it.
const home = (bindings, more = {}) => roomSceneSchema.parse({ ...HOME, ...more, bindings });
const drawnFor = (room, fixtures = rig) => drawnRoom(room, lightPlaces(fixtures, room));
const ids = (list) => list.map((item) => item.id);
const freeze = (value) => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };

test('lights in one room: that room, what stands in it or bounds it, and its listener; the stored model stays whole', () => {
  const room = freeze(home([at('a', 10, -2, 0), at('b', 20, -3, 1), at('c', 20, -1, -1, 1)]));
  const stored = JSON.stringify(room);
  const drawn = drawnFor(room);
  assert.deepEqual(ids(drawn.rooms), ['west']);
  assert.deepEqual(ids(drawn.objects), ['wall-middle', 'wall-west', 'facade', 'sofa', 'door'],
    'its own walls, the wall it shares, the layer outside its wall, its furniture and the door to the next room');
  assert.deepEqual(ids(drawn.listeners), ['couch'], 'a listener in another room is no standing place');
  assert.equal(drawn.bindings, room.bindings, 'every light is still drawn');
  assert.deepEqual([drawn.bounds, drawn.anchors, drawn.name], [room.bounds, room.anchors, room.name]);
  assert.equal(JSON.stringify(room), stored, 'nothing of the stored model changed');
  assert.deepEqual(roomSceneSchema.parse(JSON.parse(stored)), room, 'and it is still the model the server holds');
});

test('lights in two rooms: both, the wall between them and each one\'s own; the third room and what is only its own are left out', () => {
  const drawn = drawnFor(home([at('a', 10, -2, 0), at('b', 20, 2.5, 2)]));
  assert.deepEqual(ids(drawn.rooms), ['west', 'store']);
  assert.deepEqual(ids(drawn.objects), ['wall-middle', 'wall-store', 'wall-west', 'facade', 'sofa', 'door', 'crate']);
  assert.deepEqual(ids(drawn.listeners), ['couch']);
});

test('a wall shared with a room the rig does not stand in stays; a door between two other rooms goes', () => {
  const drawn = drawnFor(home([at('a', 10, 2.5, -1)]));
  assert.deepEqual(ids(drawn.rooms), ['east']);
  assert.deepEqual(ids(drawn.objects), ['wall-middle', 'wall-store', 'wall-east', 'shelf', 'tv'],
    'the walls it shares with west and with the store, its own wall, its furniture and its screen');
  assert.deepEqual(ids(drawn.listeners), ['desk']);
});

test('a model without rooms, and one whose rooms hold no light, are drawn as they are stored: the same object', () => {
  const open = home([at('a', 10, -2, 0)], { rooms: [] });
  assert.equal(drawnFor(open), open, 'no rooms');
  for (const [why, bindings, fixtures] of [
    ['no light is placed', [], patch],
    ['the only light hangs in the line of a wall, in no room', [at('a', 10, 0, 0)], patch],
    ['the binding names a fixture that is not patched', [at('a', 999, -2, 0)], patch],
    ['the binding names a cell its fixture does not have', [at('a', 20, -2, 0, 7)], patch],
    ['the fixture has no place anywhere', [], [{ ...patch[0], position: null }]],
  ]) {
    const room = home(bindings);
    assert.equal(drawnFor(room, rigOf(fixtures)), room, why);
  }
});

test('the places that count are where the stage draws a light: a binding of a patched light, and a fixture on the Rig plot that no binding names', () => {
  // The spot is bound nowhere and stands on the plot: the stage draws it where the effects sample it.
  const fixtures = [patch[0], patch[1], { ...patch[2], position: { x: 75, y: 25 } }];
  const plotted = rigOf(fixtures), room = home([at('a', 10, -2, 0)]);
  const places = lightPlaces(plotted, room), space = buildUnitSpace(plotted, room), spot = plotted.ranges[2].start;
  assert.equal(places.length, 2);
  for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(places[1][0][axis] - space[axis][spot]) < 1e-6, `where the engine has it (${axis})`);
  assert.deepEqual(ids(drawnRoom(room, places).rooms), ['west', 'east']);
  // A bound fixture counts where its binding puts it, whatever its plot position says.
  const bound = rigOf([{ ...patch[0], position: { x: 75, y: 25 } }, patch[1], patch[2]]);
  assert.deepEqual(ids(drawnFor(room, bound).rooms), ['west']);
  // The drawn lights agree: every lamp the stage places stands at one of the places.
  const lamps = roomRig(fixtures, plotted, room, profiles).lamps;
  assert.deepEqual(lamps.map((lamp) => lamp.position), places.map(([place]) => place));
});

test('a strip counts in every room it runs through, one it only crosses too', () => {
  // From west straight through the store to a point in the store's far wall: no corner of the path lies in the store.
  const strip = { ...at('strip', 10, -1, 2), path: [{ x: -1, y: 2, z: 2 }, { x: 4.9, y: 2, z: 2 }] };
  assert.deepEqual(ids(drawnFor(home([strip])).rooms), ['west', 'store']);
});

test('the same rooms give the same object, so a scene built from it stands; other rooms give another', () => {
  const room = home([at('a', 10, -2, 0), at('b', 20, -3, 1)]);
  const first = drawnFor(room);
  // The patch changed, the rooms the rig stands in did not.
  const moved = drawnFor(room, rigOf([{ ...patch[0], position: { x: 10, y: 10 } }, patch[1]]));
  assert.equal(moved, first);
  const other = drawnRoom(room, [[{ x: 2.5, z: -1 }]]);
  assert.notEqual(other, first);
  assert.deepEqual(ids(other.rooms), ['east']);
});

test('the box the stage draws lies around the rig\'s rooms; light leaves it where it was cut from the model, not where the model itself ends', () => {
  const { box: cut } = drawnFor(home([at('a', 10, -2, 0)]));
  for (const [key, value] of Object.entries({ x: -2.45, z: 0, width: 4.7, depth: 5.6, height: 2.5 })) assert.ok(Math.abs(cut[key] - value) < 1e-9, `${key}: ${cut[key]}`);
  assert.deepEqual(cut.open, { x: [true, true], z: [true, true] }, 'the rooms\' outlines lie inside the model\'s bounds: every side is cut');
  // Two rooms that fill their model: the left one's box ends at the bounds on three sides.
  const pair = home([at('a', 10, -2, 0)], { bounds: { width: 8, depth: 4, height: 2.5 }, objects: [], listeners: [], anchors: [],
    rooms: [{ id: 'left', label: 'Left', polygon: [[-4, -2], [-0.1, -2], [-0.1, 2], [-4, 2]] }, { id: 'right', label: 'Right', polygon: [[0.1, -2], [4, -2], [4, 2], [0.1, 2]] }] });
  assert.deepEqual(drawnFor(pair).box.open, { x: [false, true], z: [false, false] });
});

test('the cameras fit the rig\'s rooms, not the model\'s bounds, and eye level stands in them', () => {
  const room = home([at('a', 10, -2, 0)]), drawn = drawnFor(room), [west] = drawn.rooms;
  const far = (view) => Math.hypot(...view.position.map((value, axis) => value - view.target[axis]));
  for (const aspect of [0.5, 1, 3]) for (const name of ['audience', 'above', 'side']) {
    const view = roomViews(drawn.box, aspect, drawn.listeners[0])[name];
    assert.deepEqual(view.target, [drawn.box.x, 1.25, drawn.box.z], 'looking at the middle of the rooms');
    const camera = new PerspectiveCamera(STAGE_FOV, aspect, 0.1, 1000);
    camera.position.set(...view.position);
    camera.lookAt(...view.target);
    camera.updateMatrixWorld();
    for (const [x, z] of west.polygon) for (const y of [0, 2.5]) {
      const projected = new Vector3(x, y, z).project(camera);
      assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1, `${name} at ${aspect}: the corner ${x}, ${y}, ${z} is in view`);
    }
    assert.ok(far(view) < far(roomViews(room.bounds, aspect)[name]), `${name} at ${aspect}: nearer than the whole model needs`);
  }
  // Behind the listener in the rig's room, looking where it faces; with none there, at the rooms' front edge.
  const eye = roomViews(drawn.box, 1, drawn.listeners[0]).eye;
  assert.deepEqual(eye.position.map((v) => Math.round(v * 100) / 100), [-4, 1.6, 1]);
  assert.deepEqual(eye.target.map((v) => Math.round(v * 100) / 100), [-1, 1, 1]);
  assert.deepEqual(eyeView(drawn.box).position.map((v) => Math.round(v * 100) / 100), [-2.45, 1.6, 2.6]);
  assert.deepEqual(eyeView(drawn.box).target.map((v) => Math.round(v * 100) / 100), [-2.45, 1, -1.4]);
});

test('what stands in a room that is not drawn stops no light and takes none', () => {
  // One open floor in two outlines, a cupboard in the east one; the lamp in the west one is aimed at it.
  const cupboard = box('cupboard', 'furniture', 1, 0, 0.6, 2);
  const open = home([{ ...at('spot', 10, -2, 0), lightTarget: { x: 0.7, y: 1, z: 0 } }], { listeners: [], anchors: [], objects: [cupboard],
    rooms: [{ id: 'west', label: 'West', polygon: [[-4.8, -2.8], [0, -2.8], [0, 2.8], [-4.8, 2.8]] }, { id: 'east', label: 'East', polygon: [[0, -2.8], [4.8, -2.8], [4.8, 2.8], [0, 2.8]] }] });
  const beams = [{ ...patch[0], emission: { kind: 'beam', beamAngle: 30 } }], beamRig = rigOf(beams);
  const whole = roomRig(beams, beamRig, open, profiles).lamps[0];
  assert.deepEqual([whole.pool.normal, Math.round(whole.end.x * 100) / 100], [{ x: -1, y: 0, z: 0 }, 0.7], 'drawn whole, the beam ends on the cupboard\'s face');
  const drawn = drawnFor(open, beamRig);
  assert.deepEqual([ids(drawn.rooms), ids(drawn.objects)], [['west'], []]);
  const lamp = roomRig(beams, beamRig, drawn, profiles).lamps[0];
  assert.deepEqual(lamp.pool.normal, { x: 0, y: 1, z: 0 }, 'the beam goes on to the floor');
  assert.ok(lamp.end.x > 1.3, `past where the cupboard stood: ${lamp.end.x}`);
  assert.deepEqual([lamp.pool.clip.surface.centre.x, lamp.pool.clip.surface.half[0]], [-2.4, 2.4], 'its pool shows on the drawn floor only');
  assert.deepEqual([lamp.clip.lo.x, lamp.clip.hi.x], [-4.8, 0], 'and its haze inside the drawn box');
});

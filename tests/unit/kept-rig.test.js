// The rig and placement the 3D stage keeps between mounts (public-src/stage3d/kept-rig.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import { keptRig } from '../../public-src/stage3d/kept-rig.js';
import { resolveBindings } from '../../src/shared/space.ts';

const BAR = { id: 'kept-bar', name: 'Bar', channelCount: 24, channelMap: {},
  cells: Array.from({ length: 8 }, (_, c) => ({ channelMap: { red: c * 3, green: c * 3 + 1, blue: c * 3 + 2 } })) };
const PAR = { id: 'kept-par', name: 'Par', channelCount: 3, channelMap: { red: 0, green: 1, blue: 2 } };
const profiles = { [BAR.id]: BAR, [PAR.id]: PAR };
const par = { id: 1, label: 'Par', universe: 0, address: 1, profileId: PAR.id, position: { x: 50, y: 80 } };
const bar = (id) => ({ id, label: `Bar ${id}`, universe: 1, address: 1, profileId: BAR.id, position: null });
const room = {
  version: 1, name: 'Kept', bounds: { width: 4, depth: 4, height: 2.5 }, rooms: [], objects: [],
  bindings: [{ id: 'strip', fixtureId: 11, unit: 0, position: { x: 0, y: 1, z: 0 }, confidence: 'estimated' }],
};

test('unchanged patch and room: the same rig and placement, so the scene rebuilds nothing', () => {
  const fixtures = [par, bar(10)];
  const first = keptRig(fixtures, profiles, room);
  const again = keptRig(fixtures, profiles, room);
  assert.equal(again.rig, first.rig);
  assert.equal(again.placed, first.placed);
});

test('a patch changed while the view was away is built again', () => {
  const first = keptRig([par, bar(10)], profiles, room);
  const moved = keptRig([{ ...par, position: { x: 20, y: 80 } }, bar(10)], profiles, room);
  assert.notEqual(moved.rig, first.rig);
  assert.notEqual(moved.placed, first.placed);
  const overridden = [{ ...par, position: { x: 20, y: 80 }, override: { enabled: true } }, bar(10)];
  const lit = keptRig(overridden, profiles, room);
  assert.equal(lit.rig, moved.rig, 'the layout does not depend on an override');
  assert.notEqual(lit.placed, moved.placed);
});

test('the room comes back as the stage draws it: the rooms the rig stands in, the same object while they are the same', () => {
  const home = { ...room,
    rooms: [{ id: 'left', label: 'Left', polygon: [[-2, -2], [-0.1, -2], [-0.1, 2], [-2, 2]] }, { id: 'right', label: 'Right', polygon: [[0.1, -2], [2, -2], [2, 2], [0.1, 2]] }],
    objects: [{ id: 'chair', kind: 'box', role: 'furniture', position: { x: 1, y: 0.5, z: 0 }, size: { x: 0.5, y: 1, z: 0.5 } }],
    bindings: [{ id: 'strip', fixtureId: 11, unit: 0, position: { x: -1, y: 1, z: 0 }, confidence: 'estimated' }] };
  // The bar is bound in the left room; the par stands on the plot between the two, in neither.
  const first = keptRig([par, bar(11)], profiles, home);
  assert.deepEqual([first.drawn.rooms.map((area) => area.id), first.drawn.objects], [['left'], []]);
  assert.equal(first.placed.pools[0].pool.clip.room, home.rooms[0].polygon, 'the placement is built in the room as drawn');
  // The par moves within the left room: another rig, the same rooms, so the scene keeps the room it built.
  const within = keptRig([{ ...par, position: { x: 40, y: 80 } }, bar(11)], profiles, home);
  assert.notEqual(within.rig, first.rig);
  assert.equal(within.drawn, first.drawn);
  // Into the right room: now the rig stands in both.
  const across = keptRig([{ ...par, position: { x: 80, y: 50 } }, bar(11)], profiles, home);
  assert.deepEqual([across.drawn.rooms.map((area) => area.id), across.drawn.objects.map((object) => object.id)], [['left', 'right'], ['chair']]);
  assert.equal(keptRig([par, bar(10)], profiles, room).drawn, room, 'a model without rooms is drawn as it is stored');
  assert.equal(keptRig([par, bar(10)], profiles, null).drawn, null, 'the generic venue has no room');
});

test('a bar replaced by another of the same profile resolves the room against the new one', () => {
  keptRig([par, bar(10)], profiles, room);
  const { rig } = keptRig([par, bar(11)], profiles, room);
  assert.deepEqual(rig.fixtures.map((f) => f.id), [1, 11]);
  const { resolved } = resolveBindings(rig.fixtures, rig, room.bindings);
  assert.equal(resolved[0].missingSources, 0, 'the binding to the new bar is found');
});

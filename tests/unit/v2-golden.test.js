// The demo baseline pins every Spatial preset; the paths file pins what that baseline cannot reach.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CELL_SCATTER, DARK, V2_COMPLETE_BEATS, V2_COMPLETE_OPTIONS, frameDiff, renderGolden, renderPaths, roomlessHashes, roomlessSpace } from '../../scripts/golden-frames.js';
import { V2_PRESETS } from '../../src/shared/effects/v2/presets.ts';

const paths = JSON.parse(fs.readFileSync(new URL('../fixtures/golden/v2-spatial.json', import.meta.url), 'utf8'));
const golden = JSON.parse(fs.readFileSync(new URL('../fixtures/golden/v2-complete.json', import.meta.url), 'utf8'));
const roomless = JSON.parse(fs.readFileSync(new URL('../fixtures/golden/v2-roomless.json', import.meta.url), 'utf8'));
const rendered = renderPaths(golden);

test('every preset that reacts to input renders its recorded frames with none', () => {
  assert.deepEqual(Object.keys(rendered.silent).sort(), Object.keys(paths.silent).sort(), 'the reactive presets are the recorded ones');
  const rows = (frames) => (frames === DARK ? [] : frames);
  for (const [id, frames] of Object.entries(paths.silent)) assert.deepEqual(frameDiff(rows(rendered.silent[id]), rows(frames)), { maxChannel: 0, units: 0 }, id);
});

test('explicit cell selection renders its recorded frames', () => {
  assert.deepEqual(Object.keys(paths.cells).sort(), Object.keys(CELL_SCATTER).sort());
  for (const [key, frames] of Object.entries(paths.cells)) assert.deepEqual(frameDiff(rendered.cells[key], frames), { maxChannel: 0, units: 0 }, key);
});

test('every Spatial preset renders its recorded frames', () => {
  const ids = V2_PRESETS.map((p) => p.id);
  assert.deepEqual(Object.keys(golden).sort(), [...ids].sort(), 'the recorded presets are the Spatial presets');
  const frames = renderGolden(ids, 'synthetic', V2_COMPLETE_BEATS, V2_COMPLETE_OPTIONS);
  const moved = ids.map((id) => [id, frameDiff(frames[id], golden[id])]).filter(([, d]) => d.maxChannel > 0 || d.units > 0);
  assert.deepEqual(moved, []);
});

// Recorded before the looks followed the placed fixtures: a rig without a room plays in the whole generic venue, byte for byte as it did.
test('without a room every Spatial preset renders its recorded frames', () => {
  const space = roomlessSpace();
  assert.deepEqual(space.box, { x: 0, z: 0, width: space.bounds.width, depth: space.bounds.depth });
  assert.deepEqual(Object.keys(roomless).sort(), V2_PRESETS.map((p) => p.id).sort());
  const hashes = roomlessHashes();
  assert.deepEqual(Object.keys(hashes).filter((id) => hashes[id] !== roomless[id]), []);
});

test('demo input drives Neural, which missing input leaves dark', () => {
  const ids = ['v2.neural', 'v2.neuralDistance'];
  const silent = renderGolden(ids, 'synthetic', V2_COMPLETE_BEATS);
  for (const id of ids) {
    assert.ok(golden[id].some((row) => row.some((v) => v > 0)), id);
    assert.ok(frameDiff(golden[id], silent[id]).maxChannel > 0, `${id} follows the supplied source`);
  }
});

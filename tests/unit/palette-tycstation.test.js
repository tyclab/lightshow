import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PaletteStore } from '../../src/server/palette-store.ts';
import { ALL_PALETTES, OFFERED_PALETTES } from '../../src/server/palette-catalogue.ts';
import { applyPatch } from '../../src/server/patch.ts';
import { state } from '../../src/server/state.ts';
import { captureLook, recallLook } from '../../src/server/cues.ts';
import { renderInput, stopEngine } from '../../src/server/engine.ts';
import { parseHex } from '../../src/shared/palette-model.ts';

// Blue and red: the mark's two colours. Its violet is what the two make where they mix, not a colour of its own
// (the operator, 2026-12-01). Each is a pure colour, one LED alone: the page's blue at full saturation still held
// a share of green, and lamps with white LEDs filled it up with white (the operator, 2026-12-02, with that blue on
// the lamps: "so your blue is to bright"; on their own blue: "thats better. only use pure colours").
const LIGHT = ['#0000FF', '#FF0000'];
test.after(() => stopEngine());

test('TycStation is an offered built-in palette in the light of the mark colours', () => {
  const entry = ALL_PALETTES.find((p) => p.id === 'tycStation');
  assert.deepEqual({ name: entry.name, app: entry.app, colours: entry.colours }, { name: 'TycStation', app: 'own', colours: LIGHT });
  assert.ok(OFFERED_PALETTES.includes(entry));
  assert.equal(ALL_PALETTES.at(-1), entry, 'appended, so every older palette keeps its place in the list');
});

test('the offered palettes are the looks and the mark; the tables the effects came with are no choice, and still resolve', () => {
  assert.deepEqual([...new Set(OFFERED_PALETTES.map((p) => p.app))], ['look', 'own']);
  // The operator's pick of 2026-12-07, from every palette drawn as Show draws it: six looks and the mark.
  assert.deepEqual(OFFERED_PALETTES.map((p) => p.id), ['solarPunch', 'volcanic', 'aurora', 'strobeLab', 'iceFire', 'midnight', 'tycStation']);
  for (const id of ['redCyan', 'screwdriver', 'strawberryDaiquiri', 'randomRandom', 'rainbow', 'hdDefault', 'hdStrobe']) {
    assert.ok(!OFFERED_PALETTES.some((p) => p.id === id), `${id} is not offered`);
    assert.ok(ALL_PALETTES.some((p) => p.id === id), `${id} still resolves by its id`);
  }
});

test('TycStation colours every effect as the global override and sets slots A-D as the main palette', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-tycstation-'));
  const before = captureLook();
  t.after(() => { recallLook(before); fs.rmSync(dir, { recursive: true, force: true }); });
  const library = new PaletteStore(path.join(dir, 'palettes.json')).load();
  applyPatch({ overridePalette: library.materializeBody('tycStation') }, { paletteOverrideId: 'tycStation' });
  assert.deepEqual(renderInput().paletteOverride, LIGHT.map(parseHex));
  assert.equal(state.paletteOverrideId, 'tycStation');
  applyPatch({ paletteOverride: null, palette: 'tycStation' });
  assert.equal(state.palette, 'tycStation');
  assert.deepEqual(renderInput().basePalette.colours, LIGHT);
});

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
// (the operator, 2026-12-01). A screen colour is tinted for a dark page and reads pale as light, so the palette
// holds each at full saturation at its own hue, as the light that stands for: an LED's byte is duty.
const LIGHT = ['#0029FF', '#FF0100'];
// A screen colour's hue at full saturation: its lowest channel taken out, the rest stretched to full.
const saturated = (c) => { const low = Math.min(c.r, c.g, c.b), top = Math.max(c.r, c.g, c.b); return { r: (c.r - low) * 255 / (top - low), g: (c.g - low) * 255 / (top - low), b: (c.b - low) * 255 / (top - low) }; };
// IEC 61966-2-1, written out here so the test does not borrow the code's table.
const decoded = (byte) => { const v = byte / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
test.after(() => stopEngine());

test('TycStation is an offered built-in palette in the light of the mark colours', () => {
  const entry = ALL_PALETTES.find((p) => p.id === 'tycStation');
  assert.deepEqual({ name: entry.name, app: entry.app, colours: entry.colours }, { name: 'TycStation', app: 'own', colours: LIGHT });
  assert.ok(OFFERED_PALETTES.includes(entry));
  assert.equal(ALL_PALETTES.at(-1), entry, 'appended, so every older palette keeps its place in the list');
});

test('TycStation is the blue and the red of the page at full saturation, as light, and no violet', () => {
  const css = fs.readFileSync(new URL('../../public/style.css', import.meta.url), 'utf8');
  const page = ['blue', 'red'].map((name) => parseHex(css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))[1]));
  page.forEach((screen, i) => {
    const light = parseHex(LIGHT[i]), full = saturated(screen);
    for (const die of ['r', 'g', 'b']) assert.equal(light[die], Math.round(255 * decoded(Math.round(full[die]))), `slot ${i} ${die}`);
    assert.equal(Math.min(light.r, light.g, light.b), 0, `slot ${i} carries no white`);
  });
});

test('the offered palettes are the looks and the mark; the tables the effects came with are no choice, and still resolve', () => {
  assert.deepEqual([...new Set(OFFERED_PALETTES.map((p) => p.app))], ['look', 'own']);
  assert.equal(OFFERED_PALETTES.length, 27);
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

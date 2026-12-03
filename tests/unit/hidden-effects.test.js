// The ported effects no picker offers (the catalogue's `retired` rows) are listed under Setup → Effect settings, by
// family, to be judged on the lamps (the operator, 2026-12-02: "Show for judging"). The rows and the library here are
// the ones the server sends.

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';
import { PATTERNS, PRESET_ROWS } from '../../src/server/presets.ts';
import { CATALOGUE, FAMILIES } from '../../src/shared/effects/index.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

async function load() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { render as html } from 'preact-render-to-string';
        export { h } from 'preact';
        export { store, librarySig } from './public-src/state.js';
        export { ShowEffects } from './public-src/components/ShowEffects.jsx';
        export { Effects, catalogueOf, hiddenByFamily } from './public-src/components/Effects.jsx';
        export { Inspector, effectHasSettings } from './public-src/components/Inspector.jsx';
      `,
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.js': 'jsx' },
    alias: { 'socket.io-client': path.join(ROOT, 'tests', 'helpers', 'fake-socket-io.js') },
    logLevel: 'silent',
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-effects-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

const ROWS = structuredClone([...PATTERNS, ...PRESET_ROWS]);
const LIBRARY = { status: 'ready', families: structuredClone(FAMILIES), builtin: structuredClone(CATALOGUE), user: [], palettes: { builtin: [], user: [] } };
// The families that hold hidden rows, in the catalogue's order, with how many each holds.
const FAMILY_COUNTS = [['Channel', 32], ['Iteration', 53], ['Matrix', 4], ['Studio', 19], ['Audio-reactive', 7], ['Bitmap', 22], ['Scene Maker', 8],
  ['Simple ADSR', 7], ['Disco', 11]];
const HIDDEN = 163;

function given(state = {}) {
  ui.librarySig.value = LIBRARY;
  ui.store.applySnapshot({ versions: {}, state: {
    pattern: 'chase', patterns: ROWS, families: LIBRARY.families, running: true, voices: [], effects: [],
    safety: { photosensitivityAcknowledged: true }, control: { playing: true, frozen: false }, picture: { source: 'effects', input: null },
    fixtures: [], profiles: {}, ...state,
  } });
}

test('the hidden effects are the retired rows that are no variant of a listed effect, grouped by their family, A to Z', () => {
  const groups = ui.hiddenByFamily(ROWS, LIBRARY.families);
  assert.deepStrictEqual(groups.map((group) => [group.name, group.rows.length]), FAMILY_COUNTS);
  const hidden = groups.flatMap((group) => group.rows);
  assert.strictEqual(hidden.length, HIDDEN);
  assert.strictEqual(new Set(hidden.map((row) => row.id)).size, HIDDEN, 'each once');
  assert.deepStrictEqual(hidden.map((row) => row.id).sort(), ROWS.filter((row) => row.retired && !row.variantOf).map((row) => row.id).sort());
  for (const group of groups) {
    const names = group.rows.map((row) => row.name);
    assert.deepStrictEqual(names, [...names].sort(new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare), `${group.name}: A to Z`);
    for (const row of group.rows) assert.strictEqual(LIBRARY.families.find((family) => family.id === row.family).name, group.name, row.id);
  }
  // Ported presets, each with a spec the editor opens; the hidden 2D twins and variants of the listed effects are not among them.
  for (const row of hidden) {
    assert.notStrictEqual(row.app, 'own', row.id);
    assert.ok(CATALOGUE.find((preset) => preset.id === row.id).spec, row.id);
    assert.strictEqual(ui.effectHasSettings(row.id, LIBRARY, ROWS), true, row.id);
  }
  const variants = ROWS.filter((row) => row.variantOf);
  assert.strictEqual(variants.length, 43);
  assert.ok(variants.every((row) => row.retired && row.app === 'own' && !hidden.includes(row)), 'no variant is listed for judging');
  assert.strictEqual(ROWS.filter((row) => row.retired).length, HIDDEN + variants.length, 'every retired row is one or the other');
  // A row of a family the page does not know is not dropped.
  const stray = ui.hiddenByFamily([{ id: 'x.one', name: 'One', retired: true, family: 'x.unknown' }], LIBRARY.families);
  assert.deepStrictEqual(stray.map((group) => [group.name, group.rows.map((row) => row.id)]), [['x.unknown', ['x.one']]]);
});

/** The rows of one block of Effect settings' card, by the block's class: each with its id and whether it carries a pencil and a star. */
function rowsIn(html, block) {
  const markup = new RegExp(`<(?:div|section) class="${block}"[^>]*>(.*?)(?=<section class="effects-hidden"|<label class="panel-pattern"|<div class="pixel-map"|$)`, 's').exec(html)?.[1] ?? '';
  return [...markup.matchAll(/<div class="effect-row">(.*?)(?=<div class="effect-row">|$)/gs)].map(([, row]) => ({
    id: /data-id="([^"]+)"/.exec(row)[1], pressed: /aria-pressed="true" title=/.test(row), edit: /aria-label="Edit [^"]+"/.test(row), star: /aria-label="Favourite [^"]+"/.test(row) }));
}

test('Effect settings lists them in a section of their own, each with its pencil and no star, and keeps them out of All effects', () => {
  given({ pattern: 'ldj.Drip' });
  const html = ui.html(ui.h(ui.Effects, {}));
  assert.strictEqual(html.split('class="effects-hidden"').length - 1, 1, 'one section');
  assert.match(html, /<section class="effects-hidden" aria-label="Hidden effects">/);
  assert.match(html, /<p class="effects-hidden-note">Not offered on Show\. Listed here to be judged on the lamps\.<\/p>/);
  assert.match(html, /class="effects-list-title">Hidden effects <span class="effects-list-count">163<\/span>/);
  const groups = [...html.matchAll(/<div class="effects-family" role="group" aria-label="([^"]+)">.*?<span class="effects-list-count">(\d+)<\/span>/gs)].map((m) => [m[1], Number(m[2])]);
  assert.deepStrictEqual(groups, FAMILY_COUNTS);
  const hidden = rowsIn(html, 'effects-hidden');
  assert.strictEqual(hidden.length, HIDDEN);
  assert.ok(hidden.every((row) => row.edit), 'every hidden effect has settings, so every row its pencil');
  assert.ok(hidden.every((row) => !row.star), 'no star: a starred hidden effect would lead no list');
  assert.deepStrictEqual(hidden.filter((row) => row.pressed).map((row) => row.id), ['ldj.Drip'], 'the one that plays is marked');
  const listed = rowsIn(html, 'effects-catalogue');
  assert.strictEqual(listed.length, 110, 'All effects: the hundred Show lists and the ten utility effects');
  const ids = new Set(hidden.map((row) => row.id));
  assert.deepStrictEqual(listed.filter((row) => ids.has(row.id)), []);
  assert.ok(listed.every((row) => row.star), 'the listed effects keep their star');
  // The chip names what plays and carries no pencil of its own: the playing effect's row has it.
  const chip = /<div class="effects-now"[^>]*>(.*?)<\/div>/s.exec(html)[1];
  assert.match(chip, /Main effect: Drip/);
  assert.doesNotMatch(chip, /effect-edit/);
});

test('retired keeps its meaning on Show: no hidden effect is a tile, and one that plays is still named', () => {
  given({ pattern: 'ldj.Drip' });
  const show = ui.html(ui.h(ui.ShowEffects));
  const tiles = [...show.matchAll(/class="contained-row" data-effect="([^"]+)"/g)].map((m) => m[1]);
  assert.strictEqual(tiles.length, 100);
  const hidden = new Set(ui.hiddenByFamily(ROWS, LIBRARY.families).flatMap((group) => group.rows.map((row) => row.id)));
  assert.deepStrictEqual(tiles.filter((id) => hidden.has(id)), []);
  assert.match(show, /<span class="contained-current-name">Drip<\/span>/);
});

test('the editor opens every hidden effect with settings to change and to save', () => {
  given();
  for (const group of ui.hiddenByFamily(ROWS, LIBRARY.families)) {
    for (const row of group.rows) {
      const editor = ui.html(ui.h(ui.Inspector, { id: row.id }));
      assert.match(editor, /Save as…/, row.id);
      assert.match(editor, /Foreground brightness/, row.id);
      assert.doesNotMatch(editor, /has no editable settings|No such effect/, row.id);
    }
  }
});

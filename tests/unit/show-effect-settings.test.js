// An effect's settings open from its tile on Show (the operator, 2026-12-02: "Settings on Show"). Which effect has
// settings is what the editor reads; the rows and the library here are the ones the server sends.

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
        export { Effects, catalogueOf, utilityEffect } from './public-src/components/Effects.jsx';
        export { Inspector, effectHasSettings } from './public-src/components/Inspector.jsx';
        export { PictureLayers } from './public-src/components/NowPlaying.jsx';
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
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'show-effect-settings-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

// The live state's rows (src/server/state.ts) and the library GET /api/effects answers with, one preset saved.
const ROWS = structuredClone([...PATTERNS, ...PRESET_ROWS]);
const SAVED = { id: 'user.0123456789abcdef', name: 'Slow wash', spec: structuredClone(CATALOGUE.find((p) => p.id === 'v2.wash').spec),
  createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' };
const LIBRARY = { status: 'ready', families: structuredClone(FAMILIES), builtin: structuredClone(CATALOGUE), user: [SAVED],
  palettes: { builtin: [], user: [] } };
const LOADING = { status: 'idle', families: [], builtin: [], user: [], palettes: { builtin: [], user: [] } };

function given(state = {}, library = LIBRARY) {
  ui.librarySig.value = library;
  ui.store.applySnapshot({ versions: {}, state: {
    pattern: 'chase', patterns: ROWS, families: LIBRARY.families, running: true, voices: [],
    effects: [{ id: SAVED.id, name: SAVED.name, kind: SAVED.spec.kind, rapidFlash: false, scope: null, updatedAt: SAVED.updatedAt, tags: ['beat', 'room'] }],
    safety: { photosensitivityAcknowledged: true }, control: { playing: true, frozen: false }, picture: { source: 'effects', input: null },
    fixtures: [], profiles: {}, ...state,
  } });
}

const has = (id, library = LIBRARY) => ui.effectHasSettings(id, library, ROWS);
/** The rows Show lists, from the functions Show lists them with. */
const listed = () => ui.catalogueOf({ pattern: 'chase', patterns: ROWS, effects: ui.store.field('effects').value }, LIBRARY, LIBRARY.families, [])
  .rows.filter((row) => !ui.utilityEffect(row));

test('an effect has settings when the editor finds a spec for it: every preset, no classic pattern', () => {
  assert.strictEqual(has('v2.aurora'), true, 'a spatial effect');
  assert.strictEqual(has('party.fire'), true, 'a party look');
  assert.strictEqual(has(SAVED.id), true, 'a preset saved on the server');
  assert.strictEqual(has('ldj.visualizer.splotch'), true, 'an audio-reactive look');
  assert.strictEqual(has('energy.uvWash'), true, 'a utility effect');
  assert.strictEqual(has('chase'), false, 'a classic pattern, drawn by its own code');
  assert.strictEqual(has('strobe'), false, 'the classic strobe, whose Function and Speed are the Strobe card\'s');
  assert.strictEqual(has('position-chase'), false, 'a classic party look of the catalogue: a row without a spec');
  assert.strictEqual(has('no.such.effect'), false, 'an id nothing knows');
  assert.strictEqual(has('v2.aurora', LOADING), false, 'no spec is known before the library has answered');
  assert.strictEqual(has(SAVED.id, LOADING), false);
});

test('the function says what the editor answers, for every effect Show lists', () => {
  given();
  const rows = listed();
  assert.strictEqual(rows.length, 101, 'the hundred of the catalogue and the saved preset');
  const tally = {};
  for (const row of rows) {
    const editor = ui.html(ui.h(ui.Inspector, { id: row.id }));
    const answersNone = editor.includes('has no editable settings');
    assert.strictEqual(editor.includes('Save as…'), !answersNone, `${row.id}: settings or the sentence, never both`);
    assert.strictEqual(has(row.id), !answersNone, row.id);
    const kind = row.user ? 'saved' : row.legacy ? 'classic' : row.family;
    tally[kind] = tally[kind] || { settings: 0, none: 0 };
    tally[kind][has(row.id) ? 'settings' : 'none'] += 1;
  }
  assert.deepStrictEqual(tally, { saved: { settings: 1, none: 0 }, classic: { settings: 0, none: 59 },
    'own.party': { settings: 2, none: 0 }, spatial: { settings: 39, none: 0 } });
});

/** Show's tiles as rendered: each list item with its effect, whether it carries an edit button and the tab stops in it. */
function tiles(html) {
  const list = /<ul class="contained-list"[^>]*>(.*?)<\/ul>/s.exec(html)[1];
  return [...list.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map(([, item]) => {
    const buttons = [...item.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
    const tile = buttons.find((button) => button.includes('data-effect='));
    const edit = buttons.find((button) => /aria-label="Edit [^"]+"/.test(button));
    return { id: /data-effect="([^"]+)"/.exec(tile)[1], buttons: buttons.length, edit: edit ? /aria-label="(Edit [^"]+)"/.exec(edit)[1] : null,
      stops: buttons.map((button) => /tabindex="(-?\d)"/i.exec(button)?.[1]) };
  });
}

test('on Show a tile carries the edit action exactly when its effect has settings', () => {
  given({ pattern: 'v2.aurora' });
  const drawn = tiles(ui.html(ui.h(ui.ShowEffects)));
  assert.strictEqual(drawn.length, 101);
  for (const tile of drawn) {
    assert.strictEqual(tile.edit !== null, has(tile.id), tile.id);
    assert.strictEqual(tile.buttons, has(tile.id) ? 2 : 1, `${tile.id}: the tile, and its pencil where it has settings`);
  }
  const edit = (id) => drawn.find((tile) => tile.id === id).edit;
  assert.strictEqual(edit('v2.aurora'), 'Edit Aurora');
  assert.strictEqual(edit(SAVED.id), 'Edit Slow wash');
  assert.strictEqual(edit('chase'), null);
  // Tiles of one name are told apart as on the tile: by their second line.
  assert.deepStrictEqual([edit('v2.fire'), edit('party.fire'), edit('fire')], ['Edit Fire, Spatial', 'Edit Fire, Party Looks', null]);
  // One tab stop in the list, and the pencil of that tile after it: Tab reaches it, the arrow keys keep to the tiles.
  assert.deepStrictEqual(drawn.find((tile) => tile.id === 'v2.aurora').stops, ['0', '0'], 'the selected effect\'s tile and its pencil');
  assert.strictEqual(drawn.filter((tile) => tile.stops.includes('0')).length, 1, 'no other tile is a tab stop');
});

test('before the library has answered no tile offers settings, and every tile is there', () => {
  given({}, LOADING);
  const drawn = tiles(ui.html(ui.h(ui.ShowEffects)));
  assert.strictEqual(drawn.length, 101);
  assert.deepStrictEqual(drawn.filter((tile) => tile.edit), []);
});

/** One row of Effect settings' list: its markup from the row's start to the next row. */
const settingsRow = (html, id) => new RegExp(`<div class="effect-row">(?:(?!<div class="effect-row">).)*data-id="${id.replace(/\./g, '\\.')}".*?(?=<div class="effect-row">|</div></div><)`, 's').exec(html)?.[0];

test('Effect settings offers the pencil on a row with settings only, and keeps its place on a row without', () => {
  given({ pattern: 'v2.aurora' });
  const html = ui.html(ui.h(ui.Effects, {}));
  for (const id of ['v2.aurora', 'energy.uvWash', SAVED.id]) {
    assert.match(settingsRow(html, id), /<button type="button" class="effect-edit" aria-label="Edit [^"]+"/, id);
  }
  for (const id of ['chase', 'strobe', 'position-chase']) {
    const row = settingsRow(html, id);
    assert.doesNotMatch(row, /aria-label="Edit /, `${id}: no pencil that opens an empty sheet`);
    assert.match(row, /<span class="effect-edit absent" aria-hidden="true"><\/span>/, `${id}: the pencil's box, so the star keeps its column`);
    assert.match(row, /aria-label="Favourite [^"]+"/, `${id}: still starred here`);
  }
  // The chip of the playing effect: its pencil while that effect has settings.
  const chip = (markup) => /<div class="effects-now"[^>]*>(.*?)<\/div>/s.exec(markup)[1];
  assert.match(chip(html), /aria-label="Edit Aurora"/);
  given({ pattern: 'chase' });
  const classic = chip(ui.html(ui.h(ui.Effects, {})));
  assert.doesNotMatch(classic, /aria-label="Edit /);
  assert.match(classic, /<span class="effect-edit absent" aria-hidden="true"><\/span>/, 'the chip keeps the pencil\'s box: nothing moves as the effect changes');
});

test('Effect settings has one list: no deck of pads over it and no second list of voices', () => {
  given({ pattern: 'party.fire', voices: [{ id: 'v1', label: 'Fire', mode: 'latched', targets: 'shared', spec: SAVED.spec }] });
  const html = ui.html(ui.h(ui.Effects, {}));
  assert.doesNotMatch(html, /effects-deck|effect-pad-tap|Star an effect to pin it here/, 'the favourites, saved presets and party looks lead Show\'s list');
  assert.strictEqual(html.split('data-id="party.fire"').length - 1, 1, 'a party look is offered once');
  assert.strictEqual(html.split('aria-label="Favourite Fire"').length - 1, 3, 'one star for each row named Fire: the classic, the Spatial and the party look');
  assert.doesNotMatch(html, /playing-voices|Stop Fire/, 'voices are stopped on Show');
});

test('the picture layers name the Background as text: its card is on Show, not beside them', () => {
  given();
  const layers = ui.html(ui.h(ui.PictureLayers));
  assert.match(layers, /<span class="picture-layer" data-layer="background"[^>]*><span class="picture-layer-name">Background:<\/span>/);
  assert.doesNotMatch(layers, /<button|Edit background lighting/);
});

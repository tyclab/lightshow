// The automation editor of the live tempo and brightness automation, and its typed number fields.

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.join(import.meta.dirname, '..', '..');

async function load() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { render as html } from 'preact-render-to-string';
        export { h } from 'preact';
        export { AutomationEditor, automationStart } from './public-src/components/AutomationEditor.jsx';
        export { createTextDraft, parseNumber } from './public-src/components/NumberField.jsx';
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
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'automation-editor-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

const count = (html, needle) => html.split(needle).length - 1;

test('automation defaults respect server ranges', () => {
  const tempo = ui.automationStart('tempo', 'sine');
  const brightness = ui.automationStart('brightness', 'target');
  for (const [a, lo, hi] of [[tempo, 20, 300], [brightness, 0, 255]]) {
    assert.ok(a.min >= lo && a.max <= hi && a.min <= a.max, JSON.stringify(a));
    assert.ok(Number.isInteger(a.period) && a.period >= 1 && a.period <= 512);
  }
  assert.ok(Number.isFinite(brightness.target), 'target mode carries a target');
  assert.strictEqual(tempo.target, undefined);
});

test('the target is shown only in target mode, and the direction only for a cycle', () => {
  const editor = (value) => ui.html(ui.h(ui.AutomationEditor, { name: 'Live tempo', kind: 'tempo', unit: 'seconds', value, onChange() {} }));
  const target = editor({ mode: 'target', period: 4, min: 120, max: 130, growing: true, target: 128 });
  assert.strictEqual(count(target, '<span>target</span>'), 1);
  assert.doesNotMatch(target, /Direction/);
  const sine = editor({ mode: 'sine', period: 8, min: 100, max: 140, growing: true });
  assert.strictEqual(count(sine, '<span>target</span>'), 0);
  assert.match(sine, /aria-label="Live tempo automation direction"/);
  assert.match(sine, /<span>period in seconds<\/span><input type="number" step="1" min="1" value="8"/);
});

test('focused field edits survive live updates until commit', () => {
  const d = ui.createTextDraft();
  const committed = [];
  assert.strictEqual(d.shown(8), '8');
  d.focus(8);
  d.input('1');
  assert.strictEqual(d.shown(8), '1');
  d.input('12.');
  assert.strictEqual(d.shown(9.5), '12.', 'a beat tick does not rewrite the text being typed');
  d.commit(ui.parseNumber, (v) => committed.push(v));
  assert.deepStrictEqual(committed, [12]);
  assert.strictEqual(d.shown(12), '12');
  d.commit(ui.parseNumber, (v) => committed.push(v));
  assert.deepStrictEqual(committed, [12], 'a blur after Enter commits nothing new');
  d.focus(12);
  d.input('');
  d.commit(ui.parseNumber, (v) => committed.push(v));
  assert.deepStrictEqual(committed, [12], 'an empty field is not 0: the stored value comes back');
});

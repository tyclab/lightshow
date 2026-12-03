// The Matrix board, rendered in Node as tests/unit/components.test.js renders the other views: bundled by
// esbuild with a socket that never connects, drawn by preact-render-to-string from a state snapshot.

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
        export { store } from './public-src/state.js';
        export { Matrix, MATRIX_MODES, createMatrixHolds, matrixCellKeys, matrixModeKey } from './public-src/components/Matrix.jsx';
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
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-components-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

function given(state) {
  ui.store.applySnapshot({ versions: {}, state: { bpm: 128, running: true, fixtures: [{ id: 1, label: 'Left' }, { id: 2, label: 'Right' }], ...state } });
}

test('before the board state arrives no mode is shown as chosen', () => {
  given({});
  const html = ui.html(ui.h(ui.Matrix, {}));
  assert.doesNotMatch(html, /aria-checked="true"/);
});

test('refused matrix presses stop renewing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const posted = [];
  const refused = [];
  const holds = ui.createMatrixHolds((verb, body, action) => {
    posted.push([verb, body, action]);
    return action === 'press' ? Promise.resolve({ ok: false, error: 'acknowledgement required' }) : true;
  }, (pointerId) => refused.push(pointerId));
  holds.press(7, '#ff0000');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(refused, [7]);
  t.mock.timers.tick(900);
  assert.strictEqual(posted.length, 1, 'no renewal, and no release for a cell the server never held');
  holds.releaseAll();
  assert.strictEqual(posted.length, 1);
});

test('a press the server takes keeps renewing under its token', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const posted = [];
  const refused = [];
  const holds = ui.createMatrixHolds((verb, body, action) => {
    posted.push([verb, body, action]);
    return action === 'press' ? Promise.resolve({ ok: true, mode: 'cycle', colours: ['#FF0000'], voice: 'v1' }) : true;
  }, (pointerId) => refused.push(pointerId));
  holds.press(1, '#ff0000');
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(300);
  assert.deepStrictEqual(refused, []);
  assert.deepStrictEqual(posted.map(([v, b, a]) => [v, a, b.token]), [['press', 'press', posted[0][1].token], ['press', 'renew', posted[0][1].token]]);
  holds.releaseAll();
});

test('only the selected Matrix mode is in the tab order', () => {
  given({ matrix: { mode: 'flashes', colours: [] } });
  const html = ui.html(ui.h(ui.Matrix, {}));
  const radios = html.match(/<button[^>]*role="radio"[^>]*>/g);
  assert.equal(radios.filter((radio) => /tabindex="0"/i.test(radio)).length, 1);
  assert.match(radios.find((radio) => /aria-checked="true"/.test(radio)), /tabindex="0"/i);
});

test('Matrix arrow keys wrap and select the newly focused mode', () => {
  const selected = [], focused = [];
  const buttons = ui.MATRIX_MODES.map(({ id }) => ({ value: id, focus: () => focused.push(id) }));
  for (const [key, from, to] of [['ArrowRight', 4, 0], ['ArrowLeft', 0, 4], ['ArrowDown', 0, 1], ['ArrowUp', 1, 0]]) {
    const event = { key, target: buttons[from], currentTarget: { querySelectorAll: () => buttons }, preventDefault() { this.prevented = true; } };
    ui.matrixModeKey(event, (value) => selected.push(value));
    assert.equal(event.prevented, true);
    assert.equal(focused.at(-1), buttons[to].value);
    assert.equal(selected.at(-1), buttons[to].value);
  }
});

test('Matrix represses use fresh tokens after releasing a cell', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const posted = [];
  const holds = ui.createMatrixHolds((verb, body) => { posted.push([verb, body]); return true; });
  holds.press(1, '#ff0000');
  holds.release(1);
  holds.press(1, '#ff0000');
  assert.notEqual(posted[0][1].token, posted[2][1].token);
  holds.releaseAll();
});

test('each matrix finger owns an independent hold token', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const posted = [];
  const holds = ui.createMatrixHolds((verb, body) => { posted.push([verb, body]); return true; });
  holds.press(1, '#ff0000');
  holds.press(2, '#0000ff');
  assert.strictEqual(posted.length, 2);
  assert.notStrictEqual(posted[0][1].token, posted[1][1].token);
  t.mock.timers.tick(300);
  assert.deepStrictEqual(posted.slice(2).map(([v, b]) => [v, b.colour]), [['press', '#ff0000'], ['press', '#0000ff']], 'a renewal presses again');
  holds.release(1);
  assert.deepStrictEqual(posted.at(-1), ['release', { colour: '#ff0000', token: posted[0][1].token }]);
  holds.releaseAll();
  assert.deepStrictEqual(posted.at(-1)[0], 'release');
  assert.strictEqual(posted.at(-1)[1].colour, '#0000ff');
});

test('matrix requests preserve press-release order', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const posted = [];
  let answer;
  const holds = ui.createMatrixHolds((verb, body, action) => {
    posted.push(action);
    return action === 'press' ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve({ ok: true });
  });
  holds.press(1, '#ff0000');
  t.mock.timers.tick(300);
  holds.release(1);
  assert.deepStrictEqual(posted, ['press'], 'nothing overtakes the press in flight');
  answer({ ok: true });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(900);
  assert.deepStrictEqual(posted, ['press', 'release']);
});

test('keyboard matrix holds ignore repeated keydown events', () => {
  const calls = [];
  const keys = ui.matrixCellKeys('#ff0000', (id, colour) => calls.push(['hold', id, colour]), (id) => calls.push(['release', id]));
  const ev = (key, repeat = false) => ({ key, repeat, prevented: false, preventDefault() { this.prevented = true; } });
  const down = ev(' ');
  keys.onKeyDown(down);
  keys.onKeyDown(ev(' ', true));
  keys.onKeyUp(ev(' '));
  keys.onKeyDown(ev('Enter'));
  keys.onKeyUp(ev('Enter'));
  keys.onKeyDown(ev('a'));
  keys.onKeyUp(ev('a'));
  assert.ok(down.prevented, 'Space does not scroll the page');
  const id = calls[0][1];
  assert.deepStrictEqual(calls, [['hold', id, '#ff0000'], ['release', id], ['hold', id, '#ff0000'], ['release', id]]);
});

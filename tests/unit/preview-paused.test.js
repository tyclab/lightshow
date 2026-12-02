// The preview pauses by itself only, after outputs.idleStopMin without input (idle-pause.js). The operator, 2026-12-02,
// on Pause preview beside the header's Play and Stop ("doubled controlls?"): "yes remove button manual". Paused, each
// drawing carries its notice over itself; the notice is one button, so a click or a tap on the drawing resumes, or
// Enter on the notice, and resuming sends nothing but the feeds' subscriptions.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.join(import.meta.dirname, '..', '..');

globalThis.document = { visibilityState: 'visible', addEventListener() {} };
// The connect handler loads the library; nothing here needs its answer.
globalThis.fetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true }) });

async function load() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { render as html } from 'preact-render-to-string';
        export { h, options } from 'preact';
        export { socket, store, idlePause, wantDmx, wantPicture } from './public-src/state.js';
        export * as notice from './public-src/components/PreviewPaused.jsx';
        export { StageView } from './public-src/components/StageView.jsx';
        export { StagePreview } from './public-src/components/StagePreview.jsx';
        export { PlanEditor } from './public-src/components/setup/PlanEditor.jsx';
        export { DmxMonitor } from './public-src/components/DmxMonitor.jsx';
      `,
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
    jsx: 'automatic', jsxImportSource: 'preact', loader: { '.js': 'jsx' },
    alias: { 'socket.io-client': path.join(ROOT, 'tests', 'helpers', 'fake-socket-io.js') },
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-paused-'));
  fs.writeFileSync(path.join(dir, 'bundle.mjs'), result.outputFiles[0].text);
  const ui = await import(path.join(dir, 'bundle.mjs'));
  fs.rmSync(dir, { recursive: true, force: true });
  return ui;
}

const ui = await load();
ui.socket.connected = true;
ui.socket.fire('connect');

const MIN = 60_000;
const NOTE = 'Preview paused after 60 minutes without input. Click or tap to resume.';
const STOPPED_NOTE = 'Stopped: the stage shows the show as it stands. Play, in the header, starts it.';
const PAR = { id: 'par', name: 'Par', channelCount: 4, channelMap: { dimmer: 0, red: 1, green: 2, blue: 3 } };
const FIXTURES = [1, 2].map((id) => ({ id, label: `Lamp ${id}`, address: id * 4 - 3, universe: 0, profileId: 'par' }));
const live = (patch = {}) => ui.store.applySnapshot({ versions: {}, state: {
  armed: false, masterBlackout: false, idleStopMin: 60, profiles: { par: PAR }, fixtures: FIXTURES, control: { playing: true }, ...patch,
} });

// Every drawing a paused page stops: its component, and the box its notice lies over.
const DRAWINGS = [
  ['the 3D room', () => ui.h(ui.StageView, { compact: true }), 'stage3d-wrap'],
  ['the 2D plot', () => ui.h(ui.StagePreview, {}), 'stage-surface'],
  ['the Rig plan', () => ui.h(ui.PlanEditor, {}), 'plan-surface'],
  ['the DMX monitor', () => ui.h(ui.DmxMonitor, {}), 'card'],
];

/** The test's clock. An arm at its end leaves no timer of this clock behind for the next test's. */
function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  t.after(() => live({ armed: true }));
}

/** The page as it stands after 60 minutes disarmed without input, on the test's clock. */
function idle(t, patch) {
  // An arm before the disarm: the period counts from here, whatever was before.
  live({ armed: true });
  live(patch);
  t.mock.timers.tick(60 * MIN);
  assert.notEqual(ui.idlePause.paused.value, null, 'paused at the limit');
}

/** The markup of `vnode`, and every node it rendered with its props, handlers included. */
function render(vnode) {
  const nodes = [];
  const before = ui.options.vnode;
  ui.options.vnode = (node) => { nodes.push(node); before?.(node); };
  try { return { html: ui.html(vnode), nodes }; } finally { ui.options.vnode = before; }
}

const classed = (nodes, name) => nodes.filter((node) => typeof node.type === 'string' && String(node.props.class || '').split(' ').includes(name));
const childrenOf = (node) => [node.props.children].flat(Infinity).filter(Boolean);
const said = (html) => html.split('Preview paused after').length - 1;

test('the notice module offers no button to pause or resume by hand', () => {
  assert.deepEqual(Object.keys(ui.notice).sort(), ['PreviewPaused', 'StageTag']);
});

test('previewing, no drawing shows a pause control or a notice', (t) => {
  clock(t);
  for (const control of [{ playing: true }, { playing: false }]) {
    live({ control });
    for (const [name, drawing] of DRAWINGS) {
      assert.doesNotMatch(render(drawing()).html, /Pause preview|Resume preview|preview-toggle|preview-paused/, `${name}, ${JSON.stringify(control)}`);
    }
  }
});

test('paused, every drawing carries its notice over itself: one button that says what resumes', (t) => {
  clock(t);
  idle(t);
  for (const [name, drawing, box] of DRAWINGS) {
    const { html, nodes } = render(drawing());
    assert.equal(classed(nodes, 'preview-paused').length, 1, `${name}: one notice`);
    assert.match(html, new RegExp(`<div class="preview-paused" role="status"><button type="button"><span>${NOTE.replaceAll('.', '\\.')}</span></button></div>`), name);
    assert.ok(classed(nodes, box).some((host) => childrenOf(host).some((child) => child.type === ui.notice.PreviewPaused)), `${name}: in its ${box}`);
    assert.doesNotMatch(html, /Pause preview|Resume preview|preview-toggle/, name);
    assert.equal(said(html), 1, `${name}: said once`);
  }
});

test('a click on the notice resumes: the feeds come back and nothing else reaches the server', (t) => {
  clock(t);
  const releases = [ui.wantDmx(), ui.wantPicture()];
  for (const [name, drawing] of DRAWINGS) {
    idle(t);
    ui.socket.sent.length = 0;
    const [notice] = classed(render(drawing()).nodes, 'preview-paused');
    const [button] = notice ? childrenOf(notice) : [];
    assert.equal(button?.type, 'button', `${name}: the notice is the control`);
    button.props.onClick();
    assert.equal(ui.idlePause.paused.value, null, `${name}: resumed`);
    assert.deepEqual(ui.socket.sent, [['subscribe', ['dmx']], ['subscribe', ['picture']]], `${name}: the feeds, and nothing that starts or changes the show`);
    assert.doesNotMatch(render(drawing()).html, /preview-paused/, `${name}: the notice is gone`);
  }
  for (const release of releases) release();
});

test('a press on the notice stays on the notice: the drawing under it starts no drag or selection', (t) => {
  clock(t);
  idle(t);
  for (const [name, drawing] of DRAWINGS) {
    const [notice] = classed(render(drawing()).nodes, 'preview-paused');
    let stopped = 0;
    notice.props.onPointerDown({ stopPropagation: () => { stopped++; } });
    assert.equal(stopped, 1, name);
  }
});

test('armed, the page is not paused and no drawing shows the notice', (t) => {
  clock(t);
  idle(t);
  live({ armed: true });
  assert.equal(ui.idlePause.paused.value, null);
  for (const [name, drawing] of DRAWINGS) assert.doesNotMatch(render(drawing()).html, /preview-paused/, name);
});

// The line under the 2D plot (Stopped, Blackout) keeps its box through a pause, unseen, so nothing under the plot moves
// when the pause begins or ends; the pause's own words are over the plot, once.
test('paused, the line under the plot keeps its box and the notice alone is read', (t) => {
  clock(t);
  const line = () => {
    const { html, nodes } = render(ui.h(ui.StagePreview, {}));
    return { said: said(html), lines: classed(nodes, 'stage-dark').map((node) => [node.props.class.split(' ').includes('kept'), node.props.children]) };
  };
  live({ control: { playing: false } });
  assert.deepEqual(line(), { said: 0, lines: [[false, STOPPED_NOTE]] }, 'stopped: the line under the plot');
  idle(t, { control: { playing: false } });
  assert.deepEqual(line(), { said: 1, lines: [[true, STOPPED_NOTE]] }, 'paused: its box kept, unseen');
  ui.idlePause.resume();
  assert.deepEqual(line(), { said: 0, lines: [[false, STOPPED_NOTE]] }, 'resumed: as before');
  idle(t, { control: { playing: true } });
  assert.deepEqual(line(), { said: 1, lines: [] }, 'playing: no line before the pause, none in it');
});

// A Hue bridge's state where the operator looks: on the header's status chip without a tap, in the status details
// behind it, and on the bridge's card in Rig → Outputs. The page derives nothing: each entry is what the server
// computes (src/server/hue-state.ts), so the entries here are made by that function, not written by hand.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

import { HUE_BRIDGE_STATES, hueBridgeState } from '../../src/server/hue-state.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

async function load() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { render as html } from 'preact-render-to-string';
        export { h } from 'preact';
        export { store } from './public-src/state.js';
        export { Header, StatusDetails } from './public-src/components/Header.jsx';
        export { HueBridge } from './public-src/components/setup/Outputs.jsx';
        export { HUE_STATE_WORDS, hueSummary } from './public-src/hue-state.js';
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
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hue-warning-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

const TV = { areaId: 'tv-area', area: 'TV Couch', streamer: 'sync-box-app-id' };
const USABLE = { enabled: true, configured: true, armed: false, watch: { read: 'ok', own: false }, occupant: null, unverified: false,
  stream: { status: 'idle', fault: null, error: null }, refuted: false, unresolved: [] };
const failed = (fault, error) => ({ armed: true, stream: { status: 'failed', fault, error } });
/** The facts that put a bridge in each state, as the server holds them. */
const FACTS = {
  off: { enabled: false },
  'not-set-up': { configured: false },
  checking: { watch: { read: 'pending' } },
  ready: {},
  connecting: { armed: true, stream: { status: 'connecting', fault: null, error: null } },
  streaming: { armed: true, stream: { status: 'streaming', fault: null, error: null } },
  unreachable: { watch: { read: 'failed', fault: 'unreachable', error: 'connect EHOSTUNREACH 10.0.0.2:443' } },
  'key-refused': { watch: { read: 'failed', fault: 'key-refused', error: 'bridge returned HTTP 403' } },
  'bridge-error': { watch: { read: 'failed', fault: 'bridge-error', error: 'unavailable' } },
  'area-missing': { watch: { read: 'area-missing' } },
  held: { occupant: TV },
  'identity-unknown': { armed: true, unverified: true },
  'duplicate-host': failed('duplicate-host', 'this physical bridge is already managed by another configured bridge'),
  'handshake-failed': failed('handshake-failed', 'The DTLS handshake timed out'),
  'stream-lost': failed('stream-lost', 'the bridge closed the stream'),
  'release-failed': { ...failed('release-failed', 'could not release the session: unavailable'), watch: { read: 'ok', own: true } },
  'lamps-unresolved': { unresolved: ['Sofa light', 'Tube'] },
};
const NOT_IN_USE = ['off', 'not-set-up'];
const FINE = ['checking', 'ready', 'connecting', 'streaming'];
const WARNED = HUE_BRIDGE_STATES.filter((state) => !NOT_IN_USE.includes(state) && !FINE.includes(state));

/** A bridge's entry in the live state, in `state`. */
function live(state, { id = 'b1', label = 'Lounge' } = {}) {
  const facts = { ...USABLE, label, ...FACTS[state] };
  const said = hueBridgeState(facts);
  assert.equal(said.state, state, 'the facts give the state');
  return { id, label, status: facts.stream.status, occupiedBy: facts.occupant, problem: null, ...said };
}

function given(hue, extra = {}) {
  ui.store.applySnapshot({ versions: {}, state: { bpm: 120, running: false, ...extra, hue } });
}

const chip = () => /<div class="header-status[^"]*"><button[^>]*class="status-chip[^"]*"[^>]*>.*?<\/button>/s.exec(ui.html(ui.h(ui.Header, {})))[0];
const hueLine = (html) => /<span class="status-chip-hue[^"]*"[^>]*>(.*?)<\/span>/s.exec(html);
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&amp;/g, '&');

test('the page has words for every state the server can compute', () => {
  assert.deepEqual(HUE_BRIDGE_STATES.filter((state) => !ui.HUE_STATE_WORDS[state]), []);
  assert.deepEqual(Object.keys(ui.HUE_STATE_WORDS).filter((state) => !HUE_BRIDGE_STATES.includes(state)), [], 'and for none it cannot');
  assert.deepEqual(Object.keys(FACTS).sort(), [...HUE_BRIDGE_STATES].sort(), 'and each is drawn below');
});

// ── The status chip: without a tap, on every view ───────────────────────────

test('with no bridge on and set up the chip has no Hue line', () => {
  given([]);
  assert.equal(hueLine(chip()), null);
  assert.match(chip(), /^<div class="header-status"><button[^>]*class="status-chip"/, 'the chip is as it is with no Hue bridge');
});

for (const state of WARNED) {
  test(`the chip names a bridge that is ${state} with its reason, without a tap`, () => {
    const entry = live(state);
    given([entry, live('ready', { id: 'b2', label: 'Party' })]);
    const html = chip();
    const [line, said] = hueLine(html);
    assert.equal(text(said), `Hue ${ui.HUE_STATE_WORDS[state]}: Lounge`, 'the state first, then the bridge: a narrow chip cuts the name, never the reason');
    assert.match(line, /class="status-chip-hue warn"/);
    assert.match(html, /^<div class="header-status has-hue"><button[^>]*class="status-chip alert"/);
    assert.ok(text(/title="([^"]*)"/.exec(html)[1]).includes(entry.reason), 'the whole sentence is the chip\'s tooltip');
    assert.match(text(html), /^120\.0BPMOffline/, 'BPM and the connection stay (no server in this render)');
    assert.doesNotMatch(text(said), /Party|ready/, 'the bridge that is fine is not named');
  });
}

for (const [states, said] of [
  [['checking', 'ready'], 'Hue checking'],
  [['ready', 'ready'], 'Hue ready'],
  [['ready'], 'Hue ready'],
  [['connecting', 'streaming'], 'Hue joining'],
  [['streaming', 'streaming'], 'Hue joined'],
  [['streaming', 'ready'], 'Hue joined 1 of 2'],
]) {
  test(`bridges that are ${states.join(' and ')} read "${said}" on the chip, and nothing warns`, () => {
    given(states.map((state, k) => live(state, { id: `b${k}`, label: `Bridge ${k}` })));
    const html = chip();
    assert.equal(text(hueLine(html)[1]), said);
    assert.match(hueLine(html)[0], /class="status-chip-hue"/);
    assert.match(html, /^<div class="header-status has-hue"><button[^>]*class="status-chip"/);
  });
}

test('ready is said only when every bridge is: one that is not takes the line', () => {
  given([live('ready'), live('held', { id: 'b2', label: 'Kitchen' })]);
  assert.equal(text(hueLine(chip())[1]), 'Hue held: Kitchen');
});

test('several bridges the show cannot reach are all named, those in one state together', () => {
  given([live('held'), live('held', { id: 'b2', label: 'Party' }), live('unreachable', { id: 'b3', label: 'Den' })]);
  assert.equal(text(hueLine(chip())[1]), 'Hue held: Lounge, Party · unreachable: Den');
});

test('the chip\'s Hue line is always one element, so its box does not depend on what it reads', () => {
  for (const state of [...FINE, ...WARNED]) {
    given([live(state)]);
    const html = chip();
    assert.equal(html.match(/class="status-chip-hue/g).length, 1, state);
    assert.match(html, /<span class="status-chip-main">.*<span class="status-chip-conn">Offline<\/span><\/span><span class="status-chip-hue/s, `${state}: BPM and the connection keep their row`);
  }
});

// ── The status details: the chip's own panel ─────────────────────────────────

for (const state of WARNED) {
  test(`the status details say why a bridge is ${state} and what to do, and lead to its card`, () => {
    const entry = live(state);
    given([entry]);
    const html = ui.html(ui.h(ui.StatusDetails, {}));
    const pill = /<a class="stat-pill alert" href="\.\/#rig\/outputs" data-hue="warn"[^>]*>.*?<\/a>/s.exec(html);
    assert.ok(pill, 'the Hue pill warns and is the way to Rig → Outputs');
    assert.equal(text(pill[0]), `Hue${ui.HUE_STATE_WORDS[state]}`);
    const note = /<p class="status-details-hue"[^>]*>(.*?)<\/p>/s.exec(html);
    assert.equal(text(note[1]), `${entry.reason} ${entry.fix}`, 'as text, not only as a tooltip');
  });
}

test('the status details\' Hue pill reads the all-clear word and warns of nothing while every bridge is fine', () => {
  given([live('ready')]);
  const html = ui.html(ui.h(ui.StatusDetails, {}));
  assert.match(html, /<div class="stat-pill" data-hue="fine"[^>]*><span class="label">Hue<\/span><span>ready<\/span><\/div>/);
  assert.doesNotMatch(html, /status-details-hue/);
  given([]);
  assert.match(ui.html(ui.h(ui.StatusDetails, {})), /<div class="stat-pill" data-hue="none"[^>]*><span class="label">Hue<\/span><span>—<\/span><\/div>/);
});

// ── The bridge's card in Rig → Outputs ───────────────────────────────────────

const CARD = { id: 'b1', label: 'Lounge', host: '10.0.0.2', enabled: true, paired: true, area: 'area-id',
  // What /api/hue/status said when the page loaded: the card must show none of it for a bridge in the live state.
  stream: 'failed', lastError: 'a failure from when the page loaded', occupiedBy: { area: 'An area from page load', streamer: null },
  state: 'held', reason: 'A reason from when the page loaded.', fix: 'A fix from when the page loaded.' };
const card = (bridge, entry) => ui.html(ui.h(ui.HueBridge, { bridge, live: entry, patched: [], onChanged() {}, onPair() {}, notify() {} }));

for (const state of [...FINE, ...WARNED]) {
  test(`the bridge's card shows a bridge that is ${state} as the live state has it`, () => {
    const entry = live(state);
    const html = card(CARD, entry);
    assert.match(html, new RegExp(`<span class="setting-help[^"]*" data-hue-state="${state}">paired · ${ui.HUE_STATE_WORDS[state]}</span>`));
    const note = /<p class="setting-help setting-note warn hue-reason" role="status">(.*?)<\/p>/s.exec(html);
    if (entry.reason) assert.equal(text(note[1]), `${entry.reason} ${entry.fix}`);
    else assert.equal(note, null, 'nothing to warn of');
    assert.doesNotMatch(html, /from when the page loaded|An area from page load/, 'nothing from the page load');
  });
}

// Both follow from the settings alone, and the bridge list is read again whenever this page changes them.
test('a bridge that is off or not set up is not in the live state: its card shows the state its settings give it', () => {
  const off = card({ ...CARD, enabled: false, state: 'off', reason: null, fix: null }, undefined);
  assert.match(off, /data-hue-state="off">paired · off<\/span>/);
  assert.doesNotMatch(off, /hue-reason|from when the page loaded/);
  assert.match(card({ ...CARD, paired: false, area: '', state: 'not-set-up', reason: null, fix: null }, undefined),
    /data-hue-state="not-set-up">not paired · not set up<\/span>/);
});

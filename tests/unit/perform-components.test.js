// The Perform parts, rendered in Node as components.test.js does: the
// photosensitivity dialog, the pads' holds and safety asks, the palette
// override strip, stop all voices, the transport, the audio meters, and the
// audio feed's subscription in state.js.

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
        export { store, librarySig, socket, wantAudio, audioFeedSig, connectedSig } from './public-src/state.js';
        export { Photosensitivity, acknowledgeThen, guardRapid, isAcknowledged } from './public-src/components/Photosensitivity.jsx';
        export { PhotosensitivityConfirm } from './public-src/components/Effects.jsx';
        export { StrobePad } from './public-src/components/StrobePad.jsx';
        export { Pads } from './public-src/components/Pads.jsx';
        export { GlobalControls, playButton } from './public-src/components/GlobalControls.jsx';
        export { createPadPresses, rapidPad, padKey } from './public-src/voice-pad.js';
        export { createVoiceHolds } from './public-src/hold-control.js';
        export { stopAllVoices, FreezePad, toggleFreeze } from './public-src/components/Perform.jsx';
        export { PaletteStrip, overrideBody, activeOverride } from './public-src/components/PaletteStrip.jsx';
        export { AudioMeters, meterRows, splClass, latencyText } from './public-src/components/AudioMeters.jsx';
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
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'perform-components-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

function given(state) {
  ui.store.applySnapshot({ versions: {}, state: { bpm: 120, pads: { layout: [], lit: [] }, voices: [], strobe: { active: false, settings: {} }, ...state } });
}

/** fetch answered with `body`; the calls made, as [path, init]. */
function fakeFetch(body = { ok: true }) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (p, init) => { calls.push([p, init]); return { ok: body.ok !== false, json: async () => body }; };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

// As Armed is: the state over the action, on the button itself.
test('an active Blackout names itself on its button; the action stays Restore', () => {
  const button = (control) => {
    given({ control: { version: 1, programme: 'look', ...control }, masterDimmer: 255 });
    const [tag, inner] = /<button[^>]*global-blackout[^>]*>(.*?)<\/button>/s.exec(ui.html(ui.h(ui.GlobalControls)));
    return { tag, text: inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
  };
  const on = button({ blackout: true });
  assert.equal(on.text, '● Blackout Restore');
  assert.match(on.tag, /aria-label="Blackout, Restore"/, 'the name a screen reader and the tests press: the state it shows, then the action');
  assert.match(on.tag, /aria-pressed="true"/);
  const off = button({ blackout: false });
  assert.equal(off.text, 'Blackout');
  assert.doesNotMatch(off.tag, /blackout-active/);
});

test('the Effects view asks through the same dialog', () => {
  assert.strictEqual(ui.PhotosensitivityConfirm, ui.Photosensitivity);
});

test('a rapid action runs at once when acknowledged and asks once otherwise', () => {
  const ran = [];
  const asked = [];
  assert.strictEqual(ui.guardRapid(true, 'Strobe', () => ran.push(1), (q) => asked.push(q)), true);
  assert.deepStrictEqual(ran, [1]);
  assert.strictEqual(ui.guardRapid(false, 'Strobe', () => ran.push(2), (q) => asked.push(q)), false);
  assert.deepStrictEqual(ran, [1]);
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0].name, 'Strobe');
  assert.strictEqual(ui.isAcknowledged({ photosensitivityAcknowledged: true }), true);
  assert.strictEqual(ui.isAcknowledged(null), false);
});

test('confirming posts the acknowledgement and runs only once the server took it', async () => {
  let f = fakeFetch({ ok: true, photosensitivityAcknowledged: true });
  const ran = [];
  try {
    assert.strictEqual(await ui.acknowledgeThen(() => ran.push('go')), true);
    assert.strictEqual(f.calls[0][0], 'api/safety/acknowledge');
    assert.strictEqual(f.calls[0][1].method, 'POST');
    assert.deepStrictEqual(ran, ['go']);
  } finally { f.restore(); }
  f = fakeFetch({ ok: false, error: 'disk full' });
  try {
    assert.strictEqual(await ui.acknowledgeThen(() => ran.push('again')), false);
    assert.deepStrictEqual(ran, ['go']);
  } finally { f.restore(); }
});

test('before the acknowledgement the strobe pad asks first; after it, it holds', () => {
  given({ safety: { photosensitivityAcknowledged: false } });
  let html = ui.html(ui.h(ui.StrobePad));
  assert.match(html, /class="strobe-hold[^"]*"[^>]*data-safety="ask"/);
  assert.match(html, />confirm first</);
  given({ safety: { photosensitivityAcknowledged: true } });
  html = ui.html(ui.h(ui.StrobePad));
  assert.doesNotMatch(html, /data-safety="ask"/);
  assert.match(html, />hold</);
});

test('a strobe pad in the bank asks first too, and a look pad never does', () => {
  const layout = [
    { bank: 0, slot: 0, label: 'Strobe', accent: '#FFFFFF', content: { kind: 'strobe', id: 'strobe' }, launch: 'hold', quantise: 0, targets: 'shared' },
    { bank: 0, slot: 1, label: 'Glow', accent: '#FF8800', content: { kind: 'preset', id: 'energy.glow' }, launch: 'hold', quantise: 0, targets: 'shared' },
  ];
  given({ safety: { photosensitivityAcknowledged: false }, pads: { layout, lit: [] } });
  let html = ui.html(ui.h(ui.Pads, { initialBank: 0 }));
  assert.match(html, /data-slot="0"[^>]*data-safety="ask"/);
  assert.doesNotMatch(html, /data-slot="1"[^>]*data-safety="ask"/);
  given({ safety: { photosensitivityAcknowledged: true }, pads: { layout, lit: [] } });
  html = ui.html(ui.h(ui.Pads, { initialBank: 0 }));
  assert.doesNotMatch(html, /data-safety="ask"/);
});

/** The holds' messages, a window to dispatch on, and the presses under test. */
function presses() {
  const sent = [];
  const holds = ui.createVoiceHolds((p) => { sent.push(p); return true; });
  const win = new globalThis.EventTarget();
  const lit = [];
  const p = ui.createPadPresses(holds, win, (keys) => lit.push([...keys]));
  const up = (type, fields) => win.dispatchEvent(Object.assign(new globalThis.Event(type), fields));
  const released = () => sent.filter((m) => m.action === 'release').map((m) => `${m.pad.bank}-${m.pad.slot}`);
  return { holds, win, p, up, sent, lit, released };
}
const target = (bank, slot) => ({ pad: { bank, slot } });

test('held pads release on pointer-up after a bank switch', () => {
  const t = presses();
  t.p.press(ui.padKey(0, 0), target(0, 0), { pointer: 1 });
  // The second finger taps bank B: A1 is no longer rendered at all.
  t.p.press(ui.padKey(1, 0), target(1, 0), { pointer: 2 });
  t.up('pointerup', { pointerId: 2 });
  assert.deepStrictEqual(t.released(), ['1-0']);
  t.up('pointerup', { pointerId: 1 });
  assert.deepStrictEqual(t.released(), ['1-0', '0-0']);
  assert.deepStrictEqual(t.lit.at(-1), []);
  t.p.dispose();
});

test('a held pad lets go on pointercancel and on its key\'s up anywhere', () => {
  const t = presses();
  t.p.press(ui.padKey(0, 1), target(0, 1), { pointer: 5 });
  t.p.press(ui.padKey(0, 2), target(0, 2), { key: 'Enter' });
  t.up('keyup', { key: ' ' });
  t.up('pointerup', { pointerId: 9 });
  assert.deepStrictEqual(t.released(), []);
  t.up('pointercancel', { pointerId: 5 });
  t.up('keyup', { key: 'Enter' });
  assert.deepStrictEqual(t.released(), ['0-1', '0-2']);
  t.p.dispose();
});

test('held pads release when their rendered slot disappears', () => {
  for (const shown of [new Set(), new Set([ui.padKey(1, 0)])]) {
    const t = presses();
    t.p.press(ui.padKey(0, 3), target(0, 3), { pointer: 1 });
    t.p.keep(new Set([ui.padKey(0, 3), ...shown]));
    assert.deepStrictEqual(t.released(), []);
    // Edit pads (nothing rendered as a hold), bank B shown, or the pad turned into a tap pad.
    t.p.keep(shown);
    assert.deepStrictEqual(t.released(), ['0-3']);
    assert.deepStrictEqual(t.lit.at(-1), []);
    t.up('pointerup', { pointerId: 1 });
    assert.deepStrictEqual(t.released(), ['0-3']);
    t.p.dispose();
  }
});

test('unmounting lets go, and a later up anywhere sends nothing more', () => {
  const t = presses();
  t.p.press(ui.padKey(0, 4), target(0, 4), { pointer: 1 });
  t.p.dispose();
  assert.deepStrictEqual(t.released(), ['0-4']);
  t.up('pointerup', { pointerId: 1 });
  assert.strictEqual(t.sent.length, 2);
});

test('a disconnect clears the held pads and nothing presses again by itself', () => {
  const t = presses();
  t.p.press(ui.padKey(0, 5), target(0, 5), { pointer: 1 });
  assert.deepStrictEqual(t.lit.at(-1), ['p0-5']);
  t.holds.releaseAll();
  assert.deepStrictEqual(t.lit.at(-1), []);
  assert.strictEqual(t.p.mine(ui.padKey(0, 5), 'pointer', 1), false);
  assert.strictEqual(t.sent.filter((m) => m.action === 'press').length, 1);
  t.p.dispose();
});

test('refused pad presses leave earlier holds active', () => {
  const t = presses();
  t.p.press(ui.padKey(0, 2), target(0, 2), { pointer: 1 });
  t.p.press(ui.padKey(0, 0), target(0, 0), { pointer: 2 });
  t.holds.refuse();
  assert.deepStrictEqual(t.holds.held(), ['p0-2']);
  assert.deepStrictEqual(t.lit.at(-1), ['p0-2']);
  t.p.dispose();
});

test('pad refusals only clear their matching press', () => {
  const t = presses();
  t.p.press(ui.padKey(0, 0), target(0, 0), { pointer: 1 });
  const first = t.sent.findLast((m) => m.action === 'press').token;
  t.p.press(ui.padKey(0, 2), target(0, 2), { pointer: 2 });
  // The refusal of the first press arrives after the second is down.
  t.holds.refuse(first);
  assert.deepStrictEqual(t.holds.held(), ['p0-2'], 'the newer press stays');
  // Pressed again, then the old refusal arrives a second time: the new press of that pad is not it.
  t.p.press(ui.padKey(0, 0), target(0, 0), { pointer: 3 });
  t.holds.refuse(first);
  assert.deepStrictEqual(t.holds.held().sort(), ['p0-0', 'p0-2']);
  t.p.dispose();
});

const CATALOGUE_ROWS = [
  { id: 'energy.whiteStrobe', rapidFlash: true }, { id: 'energy.glow', rapidFlash: false }, { id: 'upFlash', rapidFlash: true }, { id: 'upCalm' },
];
const pad = (slot, label, content, launch = 'hold') => ({ bank: 0, slot, label, accent: '#FFFFFF', content, launch, quantise: 0, targets: 'shared' });

test('pad acknowledgement follows rapid metadata', () => {
  const mine = [{ id: 'u1', rapidFlash: true }, { id: 'u2', rapidFlash: false }];
  const rapid = (content) => ui.rapidPad({ content }, CATALOGUE_ROWS, mine);
  assert.strictEqual(rapid({ kind: 'strobe', id: 'strobe' }), true);
  assert.strictEqual(rapid({ kind: 'preset', id: 'energy.whiteStrobe' }), true);
  assert.strictEqual(rapid({ kind: 'preset', id: 'energy.glow' }), false);
  assert.strictEqual(rapid({ kind: 'preset', id: 'u1' }), true);
  assert.strictEqual(rapid({ kind: 'preset', id: 'u2' }), false);
  assert.strictEqual(rapid({ kind: 'pattern', id: 'upFlash' }), true);
  assert.strictEqual(rapid({ kind: 'pattern', id: 'upCalm' }), false);
  assert.strictEqual(rapid({ kind: 'pattern', id: 'unknown' }), false);
  assert.strictEqual(ui.rapidPad({ content: null }, CATALOGUE_ROWS, mine), false);
});

test('rapid pad controls gate presses until acknowledgement', () => {
  const layout = [
    pad(0, 'White', { kind: 'preset', id: 'energy.whiteStrobe' }),
    pad(1, 'Glow', { kind: 'preset', id: 'energy.glow' }),
    pad(2, 'Flash', { kind: 'pattern', id: 'upFlash' }, 'once'),
    pad(3, 'Strobe', { kind: 'strobe', id: 'strobe' }),
  ];
  given({ safety: { photosensitivityAcknowledged: false }, pads: { layout, lit: [] }, patterns: CATALOGUE_ROWS, effects: [] });
  const deck = ui.html(ui.h(ui.Pads, { initialBank: 0 }));
  const asking = [...deck.matchAll(/<button[^>]*data-safety="ask"[^>]*>/g)].length;
  assert.strictEqual(asking, 3, deck);
  assert.doesNotMatch(deck, /title="Glow[^"]*"[^>]*data-safety="ask"/);
  given({ safety: { photosensitivityAcknowledged: true }, pads: { layout, lit: [] }, patterns: CATALOGUE_ROWS, effects: [] });
  assert.doesNotMatch(ui.html(ui.h(ui.Pads, { initialBank: 0 })), /data-safety="ask"/);
});

const BUILTIN = [{ id: 'ldjFire', app: 'ldj', colours: ['#FF0000', '#FF8800'] }, { id: 'hdDefault', app: 'hd', colours: ['#00FF00', { random: true }] }];
const USER = [{ id: 'mine', name: 'Mine', colours: ['#123456'] }];

test('palette override strip orders and selects palettes', () => {
  ui.librarySig.value = { status: 'ok', families: [], builtin: [], user: [], palettes: { builtin: BUILTIN, user: USER } };
  given({ paletteOverride: null, userPalettes: USER });
  let html = ui.html(ui.h(ui.PaletteStrip));
  const names = [...html.matchAll(/class="override-name">([^<]+)</g)].map((m) => m[1]);
  assert.deepStrictEqual(names, ['Off', 'Ldj Fire', 'Party default', 'Mine']);
  assert.match(html, /aria-pressed="true"[^>]*data-override="off"/);
  given({ paletteOverride: ['#123456'], userPalettes: USER });
  html = ui.html(ui.h(ui.PaletteStrip));
  assert.match(html, /aria-pressed="true"[^>]*data-override="mine"/);
  assert.match(html, /aria-pressed="false"[^>]*data-override="off"/);
});

test('the override names a palette by id, and is matched back by its colours', () => {
  assert.deepStrictEqual(ui.overrideBody(USER[0]), { paletteId: 'mine' });
  assert.strictEqual(ui.activeOverride(['#ff0000', '#ff8800'], [...BUILTIN, ...USER]), 'ldjFire');
  assert.strictEqual(ui.activeOverride(null, BUILTIN), 'off');
  assert.strictEqual(ui.activeOverride(['#ABCDEF'], BUILTIN), null);
});

// Operator 2026-11-16: "Put it back". Freeze on Perform is the global control's freeze, and while frozen it is Resume.
test('Perform\'s Freeze pad posts freeze, and while frozen reads Resume and posts resume', async () => {
  const pad = (control, connected = true) => {
    ui.connectedSig.value = connected;
    given({ control: { version: 1, session: 's1', revision: 4, programme: 'look', ...control } });
    const [tag, inner] = /<button[^>]*pad-freeze[^>]*>(.*?)<\/button>/s.exec(ui.html(ui.h(ui.FreezePad)));
    return { tag, text: inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
  };
  const off = pad({ frozen: false });
  assert.equal(off.text, 'Freeze hold the picture');
  assert.match(off.tag, /aria-pressed="false"/);
  assert.doesNotMatch(off.tag, /disabled/);
  const on = pad({ frozen: true });
  assert.equal(on.text, 'Resume release the hold');
  assert.match(on.tag, /aria-pressed="true"/);
  assert.match(pad({ frozen: false }, false).tag, /disabled/, 'offline: nothing to press');

  const f = fakeFetch({ ok: true, control: { version: 1, session: 's1', revision: 5 } });
  try {
    for (const [frozen, action] of [[false, 'freeze'], [true, 'resume']]) {
      pad({ frozen });
      f.calls.length = 0;
      await ui.toggleFreeze();
      assert.deepStrictEqual(f.calls.map(([p, init]) => [p, init.method, JSON.parse(init.body).action]), [['api/control', 'POST', action]]);
    }
  } finally {
    f.restore();
    ui.connectedSig.value = false;
  }
});

test('stop all voices sends DELETE /api/voices', async () => {
  const f = fakeFetch({ ok: true, stopped: 2 });
  try {
    await ui.stopAllVoices();
    assert.deepStrictEqual(f.calls.map(([p, init]) => [p, init.method]), [['api/voices', 'DELETE']]);
  } finally { f.restore(); }
});

test('an unknown palette id falls back to matching fixed colours', () => {
  assert.equal(ui.activeOverride(['#FF0000', '#FF8800'], BUILTIN, 'gone'), 'ldjFire');
  assert.equal(ui.activeOverride(['#123456'], BUILTIN, 'gone'), null);
});

test('clearing the override ignores its old palette id', () => {
  assert.equal(ui.activeOverride(null, BUILTIN, 'hdDefault'), 'off');
});

test('override inference distinguishes authored gradients from matching flat slots', () => {
  const body = { colours: ['#FF0000', '#FF8800'], gradients: [{ name: 'uv', space: 'step', wrap: false,
    stops: [{ at: 0, colour: '#0000000000FF' }, { at: 1, colour: '#0000000000FF' }] }] };
  assert.equal(ui.activeOverride(body.colours, BUILTIN, null, body), null);
  given({ paletteOverride: body.colours, overridePalette: body, builtinPalettes: BUILTIN });
  const html = ui.html(ui.h(ui.PaletteStrip));
  assert.doesNotMatch(html, /aria-pressed="true"[^>]*data-override="ldjFire"/);
});

test('named override matching includes every gradient body field', () => {
  const ramp = (name, space) => ({ name, space, wrap: false, stops: [{ at: 0, slot: 0 }, { at: 1, slot: 1 }] });
  const body = { colours: ['#FF0000', '#FF8800'], gradients: [ramp('one', 'rgb'), ramp('two', 'step')],
    sets: [{ name: 'pair', roles: ['one', 'two'] }], gradient: 'one', gradientSet: 'pair', gradientRole: 0 };
  const saved = [{ id: 'saved', ...body }];
  assert.equal(ui.activeOverride(body.colours, saved, 'saved', body), 'saved');
  for (const changed of [
    { gradients: [ramp('one', 'oklch'), ramp('two', 'step')] },
    { sets: [{ name: 'pair', roles: ['two', 'one'] }] },
    { gradient: 'two' }, { gradientSet: null }, { gradientRole: 1 },
  ]) assert.equal(ui.activeOverride(body.colours, saved, 'saved', { ...body, ...changed }), null);
});

for (const [name, palette, override, hint] of [
  ['own palette', ['#FF0000'], null, false],
  ['look palette', null, null, false],
  ['override', null, ['#00FF00'], true],
]) {
  test(`main palette warns only when masked: ${name}`, () => {
    ui.librarySig.value = { builtin: [{ id: 'effect', spec: { palette } }], user: [] };
    given({ pattern: 'effect', paletteOverride: override, builtinPalettes: [{ id: 'look', colours: ['#FF0000'] }] });
    const html = ui.html(ui.h(ui.PaletteStrip, { initialTarget: 'base' }));
    assert.equal(/role="status"/.test(html), hint);
    assert.match(html, /class="override-pad/);
  });
}

// One Play/Stop in the header (2026-11-14): Play's name says what it starts.
test('the header\'s Play names the selected picture or the Auto show, and it is Stop while something plays or pads are on', () => {
  const button = (control) => { const { stops, label } = ui.playButton(control); return [stops, label]; };
  assert.deepStrictEqual(button({ programme: 'look', playing: false }), [false, 'Play selected picture']);
  assert.deepStrictEqual(button({ programme: 'auto', playing: false }), [false, 'Play Auto show']);
  assert.deepStrictEqual(button({ programme: 'look', playing: true }), [true, 'Stop selected picture']);
  assert.deepStrictEqual(button({ programme: 'auto', playing: true }), [true, 'Stop Auto show']);
  assert.deepStrictEqual(button({ programme: 'look', playing: false, layers: true }), [true, 'Stop and clear pads']);
  assert.deepStrictEqual(button(undefined), [false, 'Play selected picture'], 'before the control arrives');
  for (const control of [{ programme: 'look' }, { programme: 'auto', playing: true }, { programme: 'look', layers: true }]) {
    assert.doesNotMatch(ui.playButton(control).title, /sequence|timeline/i);
  }
});

const FEED = {
  t: 1, party: { full: 0.8, bass: 0.5, mid: 0.25, high: 0 },
  disco: { gate: [1, 0, 1], level: [0.9, 0.1, 0.6], hit: [true, false, false] },
  spl: { db: -12, level: 0.7, beat: 'loud', section: 'soft' },
};

test("meter rows express normalized audio levels as percentages", () => {
  assert.deepStrictEqual(ui.meterRows(FEED.party).map((r) => [r.key, r.pct]), [['full', 80], ['bass', 50], ['mid', 25], ['high', 0]]);
});

test("missing audio levels render zeroed meters", () => {
  assert.deepStrictEqual(ui.meterRows(null).map((r) => r.pct), [0, 0, 0, 0]);
});

test("SPL classes follow beat or section loudness", () => {
  assert.strictEqual(ui.splClass(FEED.spl), 'loud');
  assert.strictEqual(ui.splClass({ beat: null, section: 'quiet' }), 'quiet');
  assert.strictEqual(ui.splClass(null), null);
});

test("latency text preserves sign and handles missing readings", () => {
  assert.strictEqual(ui.latencyText(40), '+40 ms');
  assert.strictEqual(ui.latencyText(-25), '−25 ms');
  assert.strictEqual(ui.latencyText(undefined), '–');
});

test("audio panel renders meter levels", () => {
  given({ audio: { mode: 'reactive', listening: true, levels: FEED.party, spl: FEED.spl, detectors: { spl: {}, disco: { owner: null, bands: [], globals: {} } } } });
  ui.audioFeedSig.value = FEED;
  const html = ui.html(ui.h(ui.AudioMeters, { latencyMs: 40 }));
  assert.strictEqual((html.match(/role="meter"/g) || []).length, 4);
  assert.match(html, /aria-label="bass"[^>]*aria-valuenow="50"/);
});

test("audio panel renders detector gate states", () => {
  given({ audio: { mode: 'reactive', listening: true, levels: FEED.party, spl: FEED.spl, detectors: { spl: {}, disco: { owner: null, bands: [], globals: {} } } } });
  ui.audioFeedSig.value = FEED;
  const html = ui.html(ui.h(ui.AudioMeters, { latencyMs: 40 }));
  assert.strictEqual((html.match(/class="gate open"/g) || []).length, 1);
  assert.strictEqual((html.match(/class="gate"/g) || []).length, 2);
});

test('audio feed subscriptions share one connection', () => {
  ui.socket.connected = true;
  ui.socket.sent.length = 0;
  const a = ui.wantAudio();
  const b = ui.wantAudio();
  assert.deepStrictEqual(ui.socket.sent, [['subscribe', ['audio']]]);
  a();
  assert.strictEqual(ui.socket.sent.length, 1);
  b();
  assert.deepStrictEqual(ui.socket.sent, [['subscribe', ['audio']], ['unsubscribe', ['audio']]]);
  ui.socket.connected = false;
});

// The Sequence and Matrix views, rendered in Node as tests/unit/components.test.js
// renders the others: bundled by esbuild with a socket that never connects,
// drawn by preact-render-to-string from a state snapshot and the view's
// initial data. The beat ruler's drawing is checked against a recording context.

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

import { validateSequence } from '../../src/server/sequencer.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

async function load() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { render as html } from 'preact-render-to-string';
        export { remapPattern } from './public-src/components/SequencePatterns.jsx';
        export { h } from 'preact';
        export { store, librarySig, connectedSig } from './public-src/state.js';
        export { playButton } from './public-src/components/GlobalControls.jsx';
        export { Sequence, laneStack, moveClip, resizeClip, putSequence, automationStart, newClip, commandAs, createTextDraft, parseNumber, clipKeySelects, loopRegion, barBeatText, blankSequence, clipPresetRows, createSequenceSync } from './public-src/components/Sequence.jsx';
        export { Matrix, MATRIX_MODES, createMatrixHolds, matrixCellKeys, matrixModeKey } from './public-src/components/Matrix.jsx';
        export { drawRuler, drawClips } from './public-src/timeline-renderer.js';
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
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sequence-components-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

function given(state) {
  ui.store.applySnapshot({ versions: {}, state: {
    bpm: 128, running: true, fixtures: [{ id: 1, label: 'Left' }, { id: 2, label: 'Right' }],
    sequence: null, ...state,
  } });
}

const SEQ = {
  id: 'friday', name: 'Friday', mode: 'arrangement', bpm: null, timeSignature: { beats: 4, unit: 4 },
  musicMode: null, loop: null, snap: 1,
  lanes: [
    { id: 'a', kind: 'shared', name: 'Base', mute: false, solo: false },
    { id: 't1', kind: 'track', fixtureId: 1, name: 'Left', mute: false, solo: false },
    { id: 'b', kind: 'shared', name: 'Accents', mute: false, solo: false },
  ],
  clips: [
    { id: 'c1', laneId: 'a', startBeat: 0, lengthBeats: 16, loopBeats: 4, presetId: 'ldj.scatter-strobe', targets: 'lane', mute: false },
    { id: 'c2', laneId: 'b', startBeat: 8, lengthBeats: 4, loopBeats: 4, presetId: 'hd.neon-domino', targets: [1, 2], mute: true },
  ],
  commands: [{ id: 'k1', atBeat: 16, type: 'tempo', value: 132 }],
  automation: { tempo: null, brightness: { mode: 'sine', period: 8, min: 0.2, max: 1, growing: true } },
  options: { autoplay: true, shuffle: false, randomPaletteOnLoop: false, initialPalette: null },
};
const STATUS = {
  loaded: { id: 'friday', name: 'Friday' }, revision: 3, mode: 'arrangement', playing: true, paused: false,
  stopped: null, beat: 9.5, bar: 3, loop: null, lanes: [{ id: 'a', clip: 'c1' }, { id: 'b', clip: null }], error: null,
};
const SHELF = [{ id: 'friday', name: 'Friday' }, { id: 'warmup', name: 'Warm-up' }];
const count = (html, needle) => html.split(needle).length - 1;

function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (target, key) => (key in target ? target[key] : (...args) => calls.push([key, ...args])),
    set: (target, key, value) => { target[key] = value; calls.push([`set:${String(key)}`, value]); return true; },
  });
  return { ctx, calls };
}

test('drawRuler draws a tick per beat and numbers each bar from 1', () => {
  const { ctx, calls } = recorder();
  ui.drawRuler(ctx, { fromBeat: 0, toBeat: 8, beatsPerBar: 4, width: 800, height: 20 });
  const labels = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.deepStrictEqual(labels, ['1', '2', '3']);
  assert.strictEqual(calls.filter((c) => c[0] === 'moveTo').length, 9, 'beats 0..8, ends included');
});

test('drawClips draws each clip in its lane\'s row at its beat, muted ones dimmed', () => {
  const { ctx, calls } = recorder();
  ui.drawClips(ctx, SEQ.clips, { laneIds: ['a', 'b'], fromBeat: 0, toBeat: 16, width: 800, rowHeight: 30, top: 20 });
  const rects = calls.filter((c) => c[0] === 'fillRect');
  assert.strictEqual(rects.length, 2);
  assert.deepStrictEqual(rects[0].slice(1, 5), [0, 22, 800, 26]);
  assert.deepStrictEqual(rects[1].slice(1, 5), [400, 52, 200, 26]);
  assert.ok(calls.some((c) => c[0] === 'set:globalAlpha' && c[1] < 1), 'a muted clip is drawn faint');
});

test('the lane stack puts shared lanes in priority order, then a track per fixture', () => {
  assert.deepStrictEqual(ui.laneStack(SEQ.lanes).map((l) => l.id), ['a', 'b', 't1']);
});

test('clip edits snap to the grid within valid bounds', () => {
  const clip = SEQ.clips[1];
  assert.strictEqual(ui.moveClip(clip, 2.4, 1).startBeat, 10);
  assert.strictEqual(ui.moveClip(clip, -20, 1).startBeat, 0);
  assert.strictEqual(ui.moveClip(clip, 0.3, 0.5).startBeat, 8.5);
  assert.strictEqual(ui.resizeClip(clip, -10, 1).lengthBeats, 1);
  assert.strictEqual(ui.resizeClip(clip, 3.2, 1).lengthBeats, 7);
});

test('an empty Sequence view offers creation and saved sequences', () => {
  given({ sequences: SHELF });
  const html = ui.html(ui.h(ui.Sequence, {}));
  assert.strictEqual(count(html, 'aria-label="Load '), 2);
  assert.match(html, /aria-label="Load Warm-up"/);
  assert.match(html, />New sequence</, 'a fresh install has somewhere to start');
});

/** The view's sequence shelf as drawn: each button by its name, whether it can be pressed and whether it is seen; the status line. */
function shelfOf(html) {
  const [, inner] = /<section class="sequence-shelf" aria-label="Sequence shelf">(.*?)<\/section>/s.exec(html) || [];
  assert.ok(inner !== undefined, 'the Sequence view carries the sequence shelf');
  const buttons = [...inner.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(([, tag, text]) => ({
    name: text.replace(/<[^>]+>/g, '').trim(), enabled: !/\sdisabled/.test(tag), seen: !/class="[^"]*\bkept\b/.test(tag),
  }));
  return { inner, buttons, status: /<span role="status">(.*?)<\/span>/s.exec(inner)?.[1] };
}

const CONTROL = { version: 1, session: 's1', revision: 4, programme: 'look', playing: false, paused: false, pending: false };
const LOADED = { ...STATUS, playing: false, stopped: 'hold' };

test('the Sequence view selects the loaded sequence as the programme, and nothing while none is loaded', (t) => {
  ui.connectedSig.value = true;
  t.after(() => { ui.connectedSig.value = false; });
  const shelf = (control, sequence) => {
    given({ sequences: SHELF, sequence, control: { ...CONTROL, ...control } });
    return shelfOf(ui.html(ui.h(ui.Sequence, sequence ? { initial: { sequence: SEQ } } : {})));
  };
  const select = (name, enabled) => ({ name, enabled, seen: true });
  const leave = (offered) => ({ name: 'Use selected picture', enabled: offered, seen: offered });

  let s = shelf({}, null);
  assert.deepStrictEqual(s.buttons, [select('Select sequence', false), leave(false)], 'none loaded: nothing to select');
  assert.strictEqual(s.status, 'Load a sequence to select it.');
  s = shelf({}, LOADED);
  assert.deepStrictEqual(s.buttons, [select('Select sequence', true), leave(false)], 'the loaded sequence can be selected');
  assert.strictEqual(s.status, 'Select here, then use the header’s Play button.');
  assert.match(shelf({ playing: true }, LOADED).status, /^Select to switch the running playback/);
  s = shelf({ programme: 'sequence' }, LOADED);
  assert.deepStrictEqual(s.buttons, [select('Sequence selected ✓', true), leave(true)], 'selected: the selected picture is one press away');
  assert.match(s.status, /^Ready in the header/);
  assert.match(shelf({ programme: 'sequence', playing: true }, { ...LOADED, playing: true }).status, /^Playing in the header/);
  s = shelf({ programme: 'sequence' }, null);
  assert.deepStrictEqual(s.buttons, [select('Select sequence', false), leave(true)], 'unloaded while it is the programme: the way back stays');
  assert.match(s.status, /^No sequence is loaded/);

  assert.deepStrictEqual(shelf({ programme: 'sequence', pending: true }, LOADED).buttons.map((b) => b.enabled), [false, false], 'busy while a control action applies');
  ui.connectedSig.value = false;
  assert.deepStrictEqual(shelf({ programme: 'sequence' }, LOADED).buttons.map((b) => b.enabled), [false, false], 'offline: nothing to press');
});

// One control for one thing: the view's own controls load a sequence, so its shelf has no picker and no second name for it.
test('the sequence shelf adds no second way to load a sequence', (t) => {
  ui.connectedSig.value = true;
  t.after(() => { ui.connectedSig.value = false; });
  given({ sequences: SHELF, sequence: LOADED, control: { ...CONTROL, programme: 'sequence' } });
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: SEQ } }));
  const { inner } = shelfOf(html);
  assert.doesNotMatch(inner, /<select|<a |<h2/, 'no picker, no link to the view it is in, no second heading');
  assert.strictEqual(count(html, 'aria-label="Loaded sequence"'), 1, 'the transport\'s picker is the one that loads');
  assert.strictEqual(count(html, 'aria-label="Sequence shelf"'), 1);
});

test('a paused timeline\'s Stop says where it resumes: the Sequence view', () => {
  const paused = ui.playButton({ ...CONTROL, programme: 'sequence', playing: true, paused: true }, { loaded: { id: 'friday', name: 'Friday' } });
  assert.deepStrictEqual([paused.stops, paused.label], [true, 'Stop sequence Friday']);
  assert.match(paused.title, /Resume timeline is in the Sequence view\./);
  assert.doesNotMatch(paused.title, /Perform/);
});

test('new sequences use valid defaults and a distinct name', () => {
  const blank = ui.blankSequence(SHELF);
  assert.deepStrictEqual(validateSequence(blank), blank, 'whole and valid as it is');
  assert.strictEqual(blank.name, 'New sequence');
  assert.deepStrictEqual(blank.lanes.map((l) => l.kind), ['shared']);
  assert.deepStrictEqual([blank.clips, blank.commands, blank.bpm, blank.timeSignature, blank.mode], [[], [], null, { beats: 4, unit: 4 }, 'arrangement']);
  assert.ok(!SHELF.some((q) => q.id === blank.id));
  const taken = [...SHELF, { id: 'n1', name: 'New sequence' }, { id: 'n2', name: 'New sequence 2' }];
  assert.strictEqual(ui.blankSequence(taken).name, 'New sequence 3');
  assert.notStrictEqual(ui.blankSequence([]).id, ui.blankSequence([]).id);
});

test('pattern remapping swaps occupied slots without dropping either lane', () => {
  const pattern = { lanes: [{ kind: 'track', slot: 0, clips: [{ id: 'a' }] }, { kind: 'track', slot: 1, clips: [{ id: 'b' }] },
    { kind: 'shared', slot: 1, clips: [] }] };
  const mapped = ui.remapPattern(pattern, 0, 1);
  assert.deepStrictEqual(mapped.lanes.map((lane) => lane.slot), [1, 0, 1]);
  assert.deepStrictEqual(mapped.lanes.map((lane) => lane.clips), pattern.lanes.map((lane) => lane.clips));
  assert.deepStrictEqual(pattern.lanes.map((lane) => lane.slot), [0, 1, 1]);
});

test('the view unloads the sequence: back to the look without leaving it', async () => {
  given({ sequence: { ...STATUS, playing: false, stopped: 'hold' }, sequences: SHELF });
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: SEQ } }));
  assert.match(html, /<button type="button" class="seq-mini"[^>]*>Unload</);
  const calls = [];
  const shown = [];
  const request = async (url, init) => { calls.push([url, init && init.method]); return { ok: true, status: { ...STATUS, loaded: null, revision: 4 } }; };
  const sync = ui.createSequenceSync(request, (v) => shown.push(v));
  await sync.unload();
  assert.deepStrictEqual(calls, [['api/sequence', 'DELETE']]);
  assert.deepStrictEqual(shown, [null]);
  sync.reload(4);
  assert.strictEqual(calls.length, 1, 'its own revision is not fetched again');
});

test('undo waits for a pending field save and replays at the revision that save produced', async () => {
  const calls = [];
  let saved;
  const request = (url, init) => {
    calls.push([url, init && init.method, init && init.body && JSON.parse(init.body).revision]);
    if (url === 'api/sequence' && init?.method === 'PUT') return new Promise((resolve) => { saved = resolve; });
    return Promise.resolve({ ok: true, sequence: SEQ, status: { ...STATUS, revision: 8 } });
  };
  const sync = ui.createSequenceSync(request, () => {});
  const save = sync.commit({ ...SEQ, name: 'Renamed' });
  const undo = sync.replay('undo', 6);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepStrictEqual(calls.map(([url, method]) => [url, method]), [['api/sequence', 'PUT']], 'undo waits for the save');
  saved({ ok: true, sequence: SEQ, status: { ...STATUS, revision: 7 } });
  await save;
  await undo;
  assert.deepStrictEqual(calls[1], ['api/sequence/undo', 'POST', 7]);
});

test('clips outside Edit do not advertise an inactive button', () => {
  given({ sequence: STATUS });
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: SEQ } }));
  const blocks = [...html.matchAll(/<div class="seq-block[^>]*>/g)].map((m) => m[0]);
  assert.strictEqual(blocks.length, 2);
  for (const block of blocks) {
    assert.match(block, /role="group"/);
    assert.doesNotMatch(block, /tabindex=/i);
  }
});

test('clip presets come from playable library rows', (t) => {
  t.after(() => { ui.librarySig.value = { ...ui.librarySig.value, builtin: [], user: [] }; });
  ui.librarySig.value = {
    ...ui.librarySig.value,
    builtin: [
      { id: 'hd.neonDomino', name: 'Neon Domino', spec: { kind: 'hd.neonDomino' } },
      { id: 'chase', name: 'Chase', legacy: true },
      { id: 'strobe', name: 'Strobe', spec: { kind: 'strobe' } },
      { id: 'hd.disco.rock', name: 'Rock', spec: { kind: 'hd.disco', params: { style: 'spectrum', allowStrobe: true } } },
      { id: 'hd.auroraDrift', name: 'Aurora Drift', spec: { kind: 'hd.auroraDrift' } },
    ],
    user: [{ id: 'mine-1', name: 'My wash', spec: { kind: 'energy.glow' } }],
  };
  assert.deepStrictEqual(ui.clipPresetRows(ui.librarySig.value).map((r) => r.id), ['mine-1', 'hd.neonDomino', 'hd.auroraDrift']);
  given({ sequence: STATUS });
  const seq = { ...SEQ, clips: [{ ...SEQ.clips[0], presetId: 'hd.auroraDrift' }, SEQ.clips[1]] };
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: seq, editing: true, selected: 'c1' } }));
  assert.doesNotMatch(html, /type="text"[^>]*aria-label="Preset"|aria-label="Preset"[^>]*type="text"/, 'no id typed by hand');
  assert.match(html, /<option value="hd.auroraDrift" selected[^>]*>Aurora Drift</);
  assert.match(html, /<option value="mine-1"[^>]*>My wash</);
  assert.doesNotMatch(html, /value="chase"|value="strobe"|value="hd.disco.rock"/);
  // A preset the library has not got (yet) stays, under its id.
  assert.match(html, /<option value="hd.neon-domino" selected[^>]*>hd.neon-domino</);
});

test('record controls expose take configuration and disposition', () => {
  given({ sequence: STATUS });
  let html = ui.html(ui.h(ui.Sequence, { initial: { sequence: SEQ } }));
  assert.match(html, /aria-label="Count-in beats"/);
  assert.match(html, /aria-label="Record mode"/);
  assert.match(html, />Overdub<.*>Replace</s);
  assert.match(html, /aria-label="Quantise"/);
  assert.match(html, /aria-label="Record"/);
  assert.doesNotMatch(html, />Keep take</);
  given({ sequence: { ...STATUS, recording: { mode: 'overdub', fromBeat: 12, quantise: 1, hits: 0 } } });
  html = ui.html(ui.h(ui.Sequence, { initial: { sequence: SEQ } }));
  assert.match(html, />Keep take<.*>Discard</s);
});

test('record controls follow server take status', () => {
  given({ sequence: STATUS });
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: SEQ, recording: true } }));
  assert.doesNotMatch(html, />Keep take</, 'a refused stop leaves the take running, a lapsed one ends it: the server says which');
  assert.match(html, /aria-label="Record"/);
});

test('a sequence edit the server refuses is replaced by the sequence the server has', async () => {
  const calls = [];
  const shown = [];
  const request = async (url, init) => {
    calls.push([url, init && init.method]);
    if (init && init.method === 'PUT') return { ok: false, error: 'clips.0.lengthBeats: too small' };
    return { ok: true, sequence: SEQ, status: STATUS };
  };
  const edited = { ...SEQ, name: 'Refused' };
  await ui.putSequence(request, edited, (s) => shown.push(s));
  assert.deepStrictEqual(calls, [['api/sequence', 'PUT'], ['api/sequence', undefined]]);
  assert.deepStrictEqual(shown, [edited, SEQ]);
});

test('a sequence edit the server takes stays as sent', async () => {
  const shown = [];
  const request = async () => ({ ok: true, sequence: SEQ, status: STATUS });
  await ui.putSequence(request, SEQ, (s) => shown.push(s));
  assert.deepStrictEqual(shown, [SEQ]);
});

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

test('automation targets are shown only for target mode', () => {
  given({ sequence: STATUS });
  const seq = { ...SEQ, automation: { tempo: { mode: 'target', period: 4, min: 120, max: 130, growing: true, target: 128 }, brightness: SEQ.automation.brightness } };
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: seq, editing: true } }));
  assert.doesNotMatch(html, /step="0.5"[^>]*min="0.5"/);
  assert.strictEqual(count(html, '<span>target</span>'), 1, 'the tempo in target mode, not the brightness in sine');
});

test('new clips inherit an eligible preset', () => {
  const at = { laneId: 'a', startBeat: 4, beatsPerBar: 4 };
  assert.strictEqual(ui.newClip(SEQ, { ...at, selected: 'c2', library: [{ id: 'x.lib' }] }).presetId, 'hd.neon-domino');
  assert.strictEqual(ui.newClip(SEQ, { ...at, library: [{ id: 'x.lib' }] }).presetId, 'hd.neon-domino');
  assert.strictEqual(ui.newClip({ ...SEQ, clips: [] }, { ...at, library: [{ id: 'x.lib' }] }).presetId, 'x.lib');
  assert.strictEqual(ui.newClip({ ...SEQ, clips: [] }, { ...at, library: [] }), null, 'no preset to play, no clip');
});

// The server refuses a clip holding a legacy row or a strobe (400), and play
// answers 409 while a clip is a rapid flash before the acknowledgement.
const CLIP_LIBRARY = [
  { id: 'hd.old-chase', legacy: true },
  { id: 'hd.strobe', spec: { kind: 'strobe' } },
  { id: 'hd.disco.rock', spec: { kind: 'hd.disco', params: { style: 'spectrum', allowStrobe: true } } },
  { id: 'ldj.visualizer.firework', spec: { kind: 'ldj.visualizer' } },
  { id: 'hd.glow', spec: { kind: 'glow' } },
];
const CLIP_ROWS = [{ id: 'hd.strobe', rapidFlash: true }, { id: 'ldj.visualizer.firework', rapidFlash: true }, { id: 'hd.glow', rapidFlash: false }];

test('new clips skip unsupported or unacknowledged presets', () => {
  const at = { laneId: 'a', startBeat: 4, beatsPerBar: 4 };
  const empty = { ...SEQ, clips: [] };
  assert.strictEqual(ui.newClip(empty, { ...at, library: CLIP_LIBRARY, rows: CLIP_ROWS }).presetId, 'hd.glow');
  assert.strictEqual(ui.newClip(empty, { ...at, library: CLIP_LIBRARY, rows: CLIP_ROWS, acknowledged: true }).presetId, 'ldj.visualizer.firework');
  assert.strictEqual(ui.newClip(empty, { ...at, library: CLIP_LIBRARY.slice(0, 4), rows: CLIP_ROWS }), null, 'nothing that plays, no clip');
});

test('a command changed to another type takes a value of that type', () => {
  const k = { id: 'k1', atBeat: 16, type: 'tempo', value: 132 };
  assert.strictEqual(ui.commandAs(k, 'brightness').value, 255);
  assert.strictEqual(ui.commandAs(k, 'goto').value, 0);
  assert.strictEqual(ui.commandAs(k, 'palette', ['party']).value, 'party');
  assert.strictEqual(ui.commandAs({ ...k, type: 'brightness', value: 255 }, 'tempo').value, 128);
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

test('keyboard: Enter or Space selects a clip block in edit mode only', () => {
  const picked = [];
  const ev = (key) => ({ key, preventDefault() {} });
  ui.clipKeySelects(ev('Enter'), true, () => picked.push('enter'));
  ui.clipKeySelects(ev(' '), true, () => picked.push('space'));
  ui.clipKeySelects(ev('x'), true, () => picked.push('x'));
  ui.clipKeySelects(ev('Enter'), false, () => picked.push('not editing'));
  assert.deepStrictEqual(picked, ['enter', 'space']);
});

test('loop-region input validates bars and beats', () => {
  const seq = { ...SEQ, clips: [{ id: 'c', laneId: 'a', startBeat: 0, lengthBeats: 16 }] };
  assert.deepStrictEqual(ui.loopRegion(seq, { on: true, start: '2.1', end: '4.1' }), { loop: { on: true, startBeat: 4, endBeat: 12 } });
  assert.deepStrictEqual(ui.loopRegion(seq, { on: false, start: '1', end: '5' }), { loop: { on: false, startBeat: 0, endBeat: 16 } });
  assert.match(ui.loopRegion(seq, { on: true, start: '3.1', end: '2.1' }).error, /after/);
  assert.match(ui.loopRegion(seq, { on: true, start: '1.1', end: '6.1' }).error, /inside/);
  assert.match(ui.loopRegion(seq, { on: true, start: '1.5', end: '2.1' }).error, /bars\.beats/);
  assert.match(ui.loopRegion(seq, { on: true, start: 'x', end: '2.1' }).error, /bars\.beats/);
  const waltz = { ...seq, timeSignature: { beats: 3, unit: 4 } };
  assert.deepStrictEqual(ui.loopRegion(waltz, { on: true, start: '2.1', end: '3.1' }), { loop: { on: true, startBeat: 3, endBeat: 6 } });
  assert.strictEqual(ui.barBeatText(6, 3), '3.1');
});

test('the editor shows the loop region control with the sequence\'s loop', () => {
  const seq = { ...SEQ, loop: { on: true, startBeat: 4, endBeat: 12 } };
  const html = ui.html(ui.h(ui.Sequence, { initial: { sequence: seq, editing: true } }));
  assert.match(html, /role="group" aria-label="Loop region"/);
  assert.match(html, /aria-label="Loop start, bars\.beats"[^>]*value="2\.1"|value="2\.1"[^>]*aria-label="Loop start, bars\.beats"/);
  assert.match(html, /aria-label="Loop end, bars\.beats"[^>]*value="4\.1"|value="4\.1"[^>]*aria-label="Loop end, bars\.beats"/);
});

test('loop positions in six-eight count eighth notes within each bar', () => {
  const seq = { ...SEQ, timeSignature: { beats: 6, unit: 8 } };
  assert.deepStrictEqual(ui.loopRegion(seq, { on: true, start: '1.4', end: '2.4' }),
    { loop: { on: true, startBeat: 1.5, endBeat: 4.5 } });
  assert.strictEqual(ui.barBeatText(4.5, 3, 0.5), '2.4');
});

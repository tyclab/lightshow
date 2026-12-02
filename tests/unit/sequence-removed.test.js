// 2026-12-02, "Delete Sequence": the Sequence view and its sequencer are gone, with what only they used (the
// pattern shelf and its pads, the show-owned pad and audio setup, the named pad layouts kept in the same file).
// What was stored before still loads: files nothing reads are left as they are, and a pad deck that names a
// pattern keeps every other pad.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { Server } from 'socket.io';

import { installControlRuntime, sendControl } from './control-runtime-helpers.js';
import { attachRoutes } from '../../src/server/routes.ts';
import { setupIntegrations } from '../../src/server/integrations.ts';
import { createApplier } from '../../src/server/apply.ts';
import { EffectLibrary } from '../../src/server/effect-library.ts';
import { PaletteStore } from '../../src/server/palette-store.ts';
import { DEFAULT_PADS, PadStore } from '../../src/server/pads.ts';
import { CueStore } from '../../src/server/cues.ts';
import { startEngine, stopEngine } from '../../src/server/engine.ts';
import { applyPatch } from '../../src/server/patch.ts';
import { voices, getClientState, getLiveState } from '../../src/server/state.ts';
import { control } from '../../src/server/control.ts';
import { settings } from '../../src/server/settings.ts';
import * as output from '../../src/server/output.ts';
import { showStore } from '../../src/server/show-store.ts';

showStore.scheduleSave = () => {};

test.after(() => stopEngine());

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const GLOW = { kind: 'energy.glow', params: {} };
// The files as the build before wrote them: a saved sequence, a shelf pattern, a named pad layout, an unsaved
// sequence awaiting recovery, and a deck with a pattern pad, a pad that dropped a pattern in, and a layout's name.
const SEQUENCE = {
  id: 'party-set', name: 'Party set', mode: 'arrangement', bpm: null, timeSignature: { beats: 4, unit: 4 }, musicMode: null,
  loop: null, snap: 1, lanes: [{ id: 'a', kind: 'shared', name: 'a', mute: false, solo: false }],
  clips: [{ id: 'A', laneId: 'a', startBeat: 0, lengthBeats: 64, loopBeats: 64, effect: GLOW, targets: 'lane', mute: false }],
  commands: [], automation: { tempo: null, brightness: null },
  options: { autoplay: true, shuffle: false, randomPaletteOnLoop: false, initialPalette: null },
};
const SEQUENCES_FILE = `${JSON.stringify({
  version: 1, sequences: [SEQUENCE],
  patterns: [{ id: 'riff', name: 'Riff', lengthBeats: 4, lanes: [{ kind: 'shared', slot: 0, clips: [] }] }],
  padLayouts: [{ id: 'club', name: 'Club', fixtureLabels: [], pads: DEFAULT_PADS.map(({ targets, ...pad }) => ({ ...pad, targetSlots: targets })) }],
}, null, 2)}\n`;
const WORKSPACE_FILE = `${JSON.stringify({ version: 1, sequence: SEQUENCE, baseline: null, savedSequenceId: null, beat: 8, take: null, takeCompatible: false }, null, 2)}\n`;
const OLD_PADS = DEFAULT_PADS.map((pad) => (
  pad.bank === 0 && pad.slot === 0 ? { ...pad, label: 'Riff', content: { kind: 'pattern', id: 'riff' }, launch: 'loop' }
    : pad.bank === 1 && pad.slot === 7 ? { ...pad, label: 'Drop riff', content: { kind: 'sequencePattern', id: 'riff' }, launch: 'once' }
      : pad));
const PADS_FILE = `${JSON.stringify({ pads: OLD_PADS, activeLayoutId: 'club' }, null, 2)}\n`;

function place(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sequence-removed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

/** The pads as they loaded: the two that named a pattern are empty, each of the other fourteen is as it was stored. */
function assertOldDeck(layout) {
  assert.equal(layout.length, 16);
  for (const [i, pad] of layout.entries()) {
    const stored = OLD_PADS[i];
    if (stored.content.kind === 'pattern' || stored.content.kind === 'sequencePattern') {
      assert.deepEqual([pad.bank, pad.slot, pad.content, pad.label], [stored.bank, stored.slot, null, 'Empty'], `pad ${pad.bank}:${pad.slot} named a pattern`);
    } else assert.deepEqual(pad, stored, `pad ${pad.bank}:${pad.slot}`);
  }
}

test('a pad deck that names a pattern, a pattern drop and a pad layout loads: those two pads are empty, said once, and the rest is kept', (t) => {
  const dir = place(t, { 'pads.json': PADS_FILE });
  const warned = [];
  t.mock.method(console, 'warn', (line) => warned.push(String(line)));
  assertOldDeck(new PadStore(path.join(dir, 'pads.json')).load().layout());
  assert.deepEqual(fs.readdirSync(dir), ['pads.json'], 'nothing moved aside');
  assert.deepEqual(warned.map((line) => /pad (\d:\d) \((.*)\), which played the pattern riff/.exec(line)?.slice(1)), [['0:0', 'Riff'], ['1:7', 'Drop riff']],
    warned.join('\n'));
  // The file says what loads: the deck without the patterns and without the layout's id.
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'pads.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved), ['pads']);
  assertOldDeck(saved.pads);
  warned.length = 0;
  assertOldDeck(new PadStore(path.join(dir, 'pads.json')).load().layout());
  assert.deepEqual(warned, [], 'said once, not at every start');
});

test('a pad deck that only names a pad layout loads with every pad, and nothing is said or written', (t) => {
  const body = `${JSON.stringify({ pads: DEFAULT_PADS, activeLayoutId: 'club' })}\n`;
  const dir = place(t, { 'pads.json': body });
  const warned = [];
  t.mock.method(console, 'warn', (line) => warned.push(String(line)));
  assert.deepEqual(new PadStore(path.join(dir, 'pads.json')).load().layout(), DEFAULT_PADS.map((pad) => ({ ...pad })));
  assert.deepEqual([warned, fs.readdirSync(dir), fs.readFileSync(path.join(dir, 'pads.json'), 'utf8')], [[], ['pads.json'], body]);
});

test('a pad can no longer be given a pattern, and every other content is taken as before', (t) => {
  const dir = place(t, {});
  const store = new PadStore(path.join(dir, 'pads.json')).load();
  const { bank: _bank, slot: _slot, ...fields } = DEFAULT_PADS[0];
  for (const kind of ['pattern', 'sequencePattern']) {
    assert.throws(() => store.set(0, 0, { ...fields, content: { kind, id: 'riff' } }), /content\.kind/, kind);
  }
  assert.deepEqual(store.layout(), DEFAULT_PADS.map((pad) => ({ ...pad })), 'a refused pad changes nothing');
  assert.equal(store.set(0, 0, { ...fields, content: { kind: 'preset', id: 'v2.aurora' } }).content.id, 'v2.aurora');
  assert.equal(store.set(0, 0, { ...fields, content: null }).content, null);
});

/** The production routes, control runtime and integrations over the stores of `dir`, as the server builds them from its config directory. */
async function serve(t, dir) {
  applyPatch({ running: false, masterBlackout: false, pattern: 'chase' });
  const before = process.env.LIGHTSHOW_CONFIG_DIR;
  process.env.LIGHTSHOW_CONFIG_DIR = dir;
  const midi = { enabled: false, sendFeedback() {}, listPorts: () => [], onLearn() {}, close() {}, connect() { return true; }, setControlFeedback() {} };
  const values = settings._values;
  const ownSave = Object.hasOwn(settings, 'save') ? settings.save : null;
  settings._values = { ...values, safety: { ...values.safety, photosensitivityAcknowledged: false }, outputs: { ...values.outputs, armed: false },
    picture: { ...values.picture, source: 'effects' } };
  settings.save = () => {};
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const io = new Server(server);
  // No store is handed over: each is opened from the config directory, as src/main.ts does.
  const integrations = setupIntegrations({ io, midi,
    effectLibrary: new EffectLibrary(path.join(dir, 'effects.json')).load(), paletteStore: new PaletteStore(path.join(dir, 'palettes.json')).load() });
  const applier = createApplier({ midi, applyPatch, broadcast: () => integrations.broadcast() });
  installControlRuntime(t, { integrations, applier });
  startEngine({ thread: 'main' });
  attachRoutes(app, { integrations, applier, cues: new CueStore(path.join(dir, 'cues.json')).load() });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    if (before === undefined) delete process.env.LIGHTSHOW_CONFIG_DIR;
    else process.env.LIGHTSHOW_CONFIG_DIR = before;
    voices.stopAll();
    applyPatch({ running: false, energyOverride: null, masterBlackout: false });
    control.frozen = false;
    output.setArmed(false);
    settings._values = values;
    if (ownSave) settings.save = ownSave;
    else delete settings.save;
    integrations.stopTimers();
    io.close();
    await new Promise((r) => server.close(r));
  });
  return (method, route, body) => fetch(`${url}${route}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) }));
}

const GONE_ROUTES = [
  ['GET', '/api/sequence'], ['PUT', '/api/sequence'], ['DELETE', '/api/sequence'], ['GET', '/api/sequence/status'],
  ['GET', '/api/sequence/workspace'], ['POST', '/api/sequence/workspace/start-fresh'], ['POST', '/api/sequence/undo'], ['POST', '/api/sequence/redo'],
  ['POST', '/api/sequence/play'], ['POST', '/api/sequence/stop'], ['POST', '/api/sequence/pause'], ['POST', '/api/sequence/next'],
  ['POST', '/api/sequence/prev'], ['POST', '/api/sequence/shuffle'], ['POST', '/api/sequence/loop'], ['POST', '/api/sequence/resync/bar'],
  ['POST', '/api/sequence/seek/4'], ['POST', '/api/sequence/jump/A'], ['POST', '/api/sequence/command/c/run'],
  ['POST', '/api/sequence/record'], ['POST', '/api/sequence/record/stop'], ['POST', '/api/sequence/record/review'],
  ['GET', '/api/sequence/patterns'], ['POST', '/api/sequence/patterns'], ['GET', '/api/sequence/patterns/riff'], ['PUT', '/api/sequence/patterns/riff'],
  ['DELETE', '/api/sequence/patterns/riff'], ['POST', '/api/sequence/insert-pattern'], ['POST', '/api/sequence/capture-pattern'],
  ['GET', '/api/sequence/generator'], ['POST', '/api/sequence/generator'], ['POST', '/api/sequence/setup'],
  ['GET', '/api/sequences'], ['POST', '/api/sequences'], ['GET', '/api/sequences/party-set'], ['PUT', '/api/sequences/party-set'],
  ['DELETE', '/api/sequences/party-set'],
  ['GET', '/api/show-setup'], ['GET', '/api/pad-layouts'], ['POST', '/api/pad-layouts'], ['GET', '/api/pad-layouts/club'], ['PUT', '/api/pad-layouts/club'],
  ['DELETE', '/api/pad-layouts/club'], ['POST', '/api/pad-layouts/club/preview'], ['POST', '/api/pad-layouts/club/apply'],
];
const GONE_STATE = ['sequence', 'sequences', 'sequencePatterns', 'padLayouts'];

test('with the files of before in the config directory: they are read by nothing, the routes answer 404 and the state names no sequence', async (t) => {
  // A sequences.json nothing can parse: a build that read it would move it aside.
  const files = { 'sequences.json': 'not JSON {', 'sequence-workspace.json': WORKSPACE_FILE, 'pads.json': PADS_FILE };
  const dir = place(t, files);
  const call = await serve(t, dir);
  for (const [method, route] of GONE_ROUTES) {
    assert.equal((await call(method, route, method === 'GET' ? undefined : {})).status, 404, `${method} ${route}`);
  }
  for (const [name, sent] of [['live', getLiveState()], ['client', getClientState()]]) {
    assert.deepEqual(GONE_STATE.filter((key) => key in sent), [], `the ${name} state`);
  }
  const state = (await call('GET', '/api/state')).body;
  assert.deepEqual(Object.keys(state.pads).sort(), ['layout', 'lit']);
  assertOldDeck(state.pads.layout);
  const audio = (await call('GET', '/api/audio')).body;
  assert.ok(!('scope' in audio), 'the audio response belongs to no show');
  assert.equal((await call('PUT', '/api/pads/0/0', { ...OLD_PADS[0], bank: undefined, slot: undefined })).status, 400, 'a pattern pad is refused');
  assert.equal((await call('POST', '/api/pads/0/0/toggle')).status, 204, 'the pad that named a pattern is empty and plays nothing');
  assert.equal(voices.size, 0);
  assert.equal((await call('POST', '/api/pads/0/2/toggle')).status, 200);
  assert.equal(voices.size, 1, 'the pads beside it play as before');
  assert.equal((await call('DELETE', '/api/voices')).status, 200);
  for (const [name, body] of Object.entries(files)) {
    if (name !== 'pads.json') assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), body, `${name} is as it was`);
  }
  assert.deepEqual(fs.readdirSync(dir).filter((name) => /sequence|invalid/.test(name)).sort(), ['sequence-workspace.json', 'sequences.json'],
    'nothing moved aside, nothing written beside them');
});

test('the programme "sequence" is refused as any unknown programme and changes nothing; Play, Stop and the Auto show switch are as before', async (t) => {
  const call = await serve(t, place(t, {}));
  for (const action of ['select', 'start']) {
    const refused = await sendControl(call, action, 'sequence');
    assert.deepEqual([refused.status, refused.body.error], [400, 'Unknown programme'], action);
    assert.deepEqual([control.programme, control.playing], ['look', false], `${action} changed nothing`);
  }
  const started = await sendControl(call, 'start');
  assert.deepEqual([started.status, started.body.control.programme, started.body.control.playing], [200, 'look', true]);
  assert.ok(!('paused' in started.body.control), 'only a sequence could pause: the control says no such thing');
  assert.equal(getLiveState().running, true);
  const refused = await sendControl(call, 'select', 'sequence');
  assert.equal(refused.status, 400);
  assert.deepEqual([control.programme, control.playing, getLiveState().running], ['look', true, true], 'a refused switch leaves the look playing');
  // Auto needs the live input, which this server has none of: chosen while stopped, refused where it would start.
  assert.equal((await sendControl(call, 'select', 'auto')).status, 409);
  const stopped = await sendControl(call, 'stop');
  assert.deepEqual([stopped.status, stopped.body.control.playing, getLiveState().running], [200, false, false]);
  const chosen = await sendControl(call, 'select', 'auto');
  assert.deepEqual([chosen.status, chosen.body.control.programme, chosen.body.control.playing], [200, 'auto', false]);
  assert.equal((await sendControl(call, 'select', 'look')).body.control.programme, 'look');
});

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

test('the server starts over a config directory of before, plays its pads and leaves the sequence files untouched', { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const files = { 'sequences.json': SEQUENCES_FILE, 'sequence-workspace.json': WORKSPACE_FILE };
  const dir = place(t, { ...files, 'pads.json': PADS_FILE,
    'settings.json': JSON.stringify({ server: { host: '127.0.0.1', port, token: '' }, artnet: { enabled: false }, sacn: { enabled: false } }) });
  const child = spawn(process.execPath, ['server.js', '--no-supervisor'], { cwd: ROOT, stdio: 'ignore', env: {
    ...process.env, LIGHTSHOW_CONFIG_DIR: dir, LIGHTSHOW_LOG_DIR: path.join(dir, 'logs'), LIGHTSHOW_SUPERVISOR: '0', LIGHTSHOW_WLED_READS: '0',
  } });
  // The server still writes its logs while it stops: its directory goes only once it has exited (place() removes it after this).
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(async () => { child.kill('SIGTERM'); await exited; });
  const get = (route) => fetch(`http://127.0.0.1:${port}${route}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })).catch(() => null);
  let state = null;
  for (let i = 0; i < 200 && !state; i++) {
    state = await get('/api/state');
    if (!state) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(state?.status, 200, 'the server answered');
  assertOldDeck(state.body.pads.layout);
  assert.deepEqual(GONE_STATE.filter((key) => key in state.body), []);
  assert.equal(state.body.control.programme, 'look', 'every start is on the selected picture');
  assert.equal((await get('/api/sequence/workspace')).status, 404);
  assert.equal((await get('/api/health')).status, 200);
  for (const [name, body] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), body, `${name} is as it was`);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => /sequence|invalid/.test(name)).sort(), ['sequence-workspace.json', 'sequences.json']);
});

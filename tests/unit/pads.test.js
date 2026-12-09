// Pads (src/server/pads.ts): two banks of eight, each a preset or the
// strobe, launched held, once or as a loop, on a grid of its own and on the
// rig or some fixtures. The layout in config/pads.json, the routes, and the
// socket's voice hold with a pad.

import test from 'node:test';
import { installControlRuntime, sendControl } from './control-runtime-helpers.js';
import { armOutputs } from '../helpers/armed.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';

import { Pads, PadStore, PAD_COUNT } from '../../src/server/pads.ts';
import { VoiceManager, HOLD_TIMEOUT_MS, builtinPresets, launchOf } from '../../src/server/voices.ts';
import { presetById } from '../../src/shared/effects/index.ts';
import { requiresAcknowledgement } from '../../src/shared/effects/registry.ts';
import { attachRoutes } from '../../src/server/routes.ts';
import { setupIntegrations } from '../../src/server/integrations.ts';
import { attachSockets } from '../../src/server/sockets.ts';
import { createApplier } from '../../src/server/apply.ts';
import { EffectLibrary } from '../../src/server/effect-library.ts';
import { PaletteStore } from '../../src/server/palette-store.ts';
import { stopEngine } from '../../src/server/engine.ts';
import { applyPatch } from '../../src/server/patch.ts';
import { state, voices } from '../../src/server/state.ts';
import { captureLook } from '../../src/server/cues.ts';
import { conductor } from '../../src/server/conductor.ts';
import { domainOf } from '../../src/server/protocol.ts';
import { settings } from '../../src/server/settings.ts';
import * as output from '../../src/server/output.ts';
import { showStore } from '../../src/server/show-store.ts';

showStore.scheduleSave = () => {};   // never the real show file

test.after(() => stopEngine());

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const onDisk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Poll until `found()` answers, or fail saying what never came. */
async function until(found, what, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const hit = found();
    if (hit) return hit;
    if (Date.now() > deadline) assert.fail(`no ${what}`);
    await wait(10);
  }
}

const preset = (id) => ({ kind: 'preset', id });
/** A pad as PUT takes it: held, on a quarter-beat grid, on the whole rig, unless `extra` says otherwise. */
const pad = (content, extra = {}) => ({ label: 'Pad', accent: '#A855F7', content, launch: 'hold', quantise: 0.25, targets: 'shared', ...extra });
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} ≠ ${b}`);
const refusedWith = (status) => (err) => err.status === status;
/** The layout a store starts with: one that has read no file. */
const defaults = () => new PadStore(path.join(os.tmpdir(), 'pads-none', 'pads.json')).layout();

function place(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pads-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'pads.json') };
}

/**
 * Pads over a manager on a clock of the test's own (`now` in ms, the beat
 * moving at `bpm` with it, setTimeout mocked to match), a layout in a
 * throwaway file and a rig of fixtures 0..3.
 */
function rig(t, { now = 1000, beat = 0, bpm = 120, running = false, acknowledged = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = { now, beat, bpm, running, acknowledged, fixtures: [0, 1, 2, 3] };
  const manager = new VoiceManager({
    now: () => c.now, beatPos: () => c.beat, bpm: () => c.bpm,
    acknowledged: () => c.acknowledged, anyRunning: () => c.running, onChange: () => {},
  });
  const { file, dir } = place(t);
  const store = new PadStore(file).load();
  const pads = new Pads({ voices: manager, store, lookup: () => builtinPresets, fixtureIds: () => c.fixtures });
  const advance = (ms) => {
    c.now += ms;
    c.beat += (ms / 60000) * c.bpm;
    t.mock.timers.tick(ms);
  };
  const put = (bank, slot, entry) => store.set(bank, slot, entry);
  return { c, voices: manager, store, pads, advance, put, file, dir };
}

// ── The layout ──────────────────────────────────────────────────────────────

test('the default layout has 16 entries', (t) => {
  const { store, file } = rig(t);
  const layout = store.layout();
  assert.equal(PAD_COUNT, 16);
  assert.equal(layout.length, 16);
  assert.deepEqual(layout.map((p) => [p.bank, p.slot]), Array.from({ length: 16 }, (_, i) => [Math.floor(i / 8), i % 8]));
  // Bank 0 retains the six held energy effects and strobe before the spatial showpieces.
  assert.deepEqual(layout.slice(0, 6).map((p) => p.content),
    ['energy.whiteStrobe', 'energy.colorStrobe', 'energy.blinder', 'energy.uvWash', 'energy.kill', 'energy.glow'].map(preset));
  assert.deepEqual([layout[6].content, layout[6].launch], [{ kind: 'strobe', id: 'strobe' }, 'hold']);
  const nine = layout.slice(7).map((p) => presetById(p.content.id));
  assert.ok(nine.every((row) => row && !row.legacy && row.app === 'own' && row.spec.params.space === 'room'));
  assert.equal(nine[0].id, 'v2.speakerShockwave');
  assert.ok(nine.some((row) => row.id === 'v2.fireworks'));
  for (const p of layout) {
    assert.match(p.accent, /^#[0-9A-F]{6}$/);
    assert.equal(p.targets, 'shared', 'on the whole rig');
    if (p.content.kind === 'preset') assert.equal(p.label, presetById(p.content.id).name);
  }
  // The energy pads and the strobe start on the press, as the energy effects
  // always have; the looks on the party quarter beat.
  assert.deepEqual(layout.map((p) => p.quantise), [0, 0, 0, 0, 0, 0, 0, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25]);
  // A fresh install plays every pad but the two energy strobes before the
  // photosensitivity acknowledgement (the strobe pad is the strobe's own).
  const waiting = layout.filter((p) => p.content.kind === 'preset' && requiresAcknowledgement(builtinPresets(p.content.id).spec));
  assert.deepEqual(waiting.map((p) => p.content.id), ['energy.whiteStrobe', 'energy.colorStrobe']);

  // Nothing is written until something changes; a copy handed out is the caller's own.
  assert.equal(fs.existsSync(file), false);
  layout[0].label = 'Mine';
  layout[0].targets = [1];
  assert.equal(store.get(0, 0).label, 'White Strobe');
  assert.equal(store.get(0, 0).targets, 'shared');
  store.set(1, 7, pad(null, { label: '' }));
  assert.equal(store.get(1, 7).content, null);
  store.reset();
  assert.deepEqual(store.layout(), defaults(), 'reset is the defaults again');
  assert.deepEqual(onDisk(file), { pads: store.layout() });
});

test('pad layouts survive a restart', (t) => {
  const { store, file } = rig(t);
  store.set(1, 2, pad(preset('ldj.Swirl'), { launch: 'loop', targets: [] }));
  const saved = store.layout();
  assert.deepEqual(new PadStore(file).load().layout(), saved);
});

test('invalid pad layouts are quarantined whole', (t) => {
  const { store, file, dir } = rig(t);
  store.set(1, 2, pad(preset('ldj.Swirl'), { launch: 'loop', targets: [] }));
  const saved = store.layout();
  t.mock.method(console, 'warn', () => {});
  const rename = fs.renameSync;
  const quarantine = t.mock.method(fs, 'renameSync', (source, target) => rename(source, target));
  for (const bad of [saved.slice(1), [...saved.slice(0, 15), saved[0]], saved.map((p, i) => (i === 3 ? { ...p, quantise: -1 } : p))]) {
    fs.writeFileSync(file, JSON.stringify({ pads: bad }));
    const loaded = new PadStore(file).load();
    assert.deepEqual(loaded.layout(), defaults());
    assert.equal(fs.existsSync(file), false);
  }
  assert.equal(quarantine.mock.callCount(), 3);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('pads.json.invalid-')));
});

test('loaded pad layouts retain unknown preset references', (t) => {
  const { store, file } = rig(t);
  store.set(1, 2, pad(preset('ldj.Swirl'), { launch: 'loop', targets: [] }));
  const saved = store.layout();
  fs.writeFileSync(file, JSON.stringify({ pads: saved.map((p, i) => (i === 9 ? { ...p, content: preset('user.0123456789abcdef') } : p)) }));
  const kept = new PadStore(file).load();
  assert.deepEqual(kept.get(1, 1).content, preset('user.0123456789abcdef'));
});

// A pads.json from a build whose default pads all sat on the quarter beat.
test('pads.json saved with every default pad on the quarter beat loads as it was saved', (t) => {
  const { file } = rig(t);
  const before = defaults().map((p) => ({ ...p, quantise: 0.25 }));
  fs.writeFileSync(file, JSON.stringify({ pads: before }));
  assert.deepEqual(new PadStore(file).load().layout(), before);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith('pads.json')), ['pads.json'], 'not moved aside');
  assert.deepEqual(onDisk(file), { pads: before }, 'read, not written');
});

// ── Launching ───────────────────────────────────────────────────────────────

test("hold pads apply their launch settings", (t) => {
  const { c, voices: m, pads, put, advance } = rig(t, { beat: 10.1, running: true });
  put(0, 2, pad(preset('ldj.FadeCycle'), { label: 'Fade', targets: [2, 1, 2] }));
  const v = pads.press(0, 2, 'tablet', 't1');
  assert.deepEqual([v.mode, v.source, v.tier, v.label, v.owner, v.key], ['hold', 'pad', 'voice', 'Fade', 'tablet', 'pad:0:2']);
  assert.deepEqual(v.targets, [2, 1], 'its fixtures, once each');
  // 10.1 snaps up to 10.25: 0.15 beats at 120 BPM is 75 ms.
  near(v.startedAtMs, 1075, 'the grid line');
  assert.equal(v.anchorBeat, 10.25);
  assert.equal(pads.lit()[2], v.id);
  assert.deepEqual(m.frames(c.now), [], 'waiting for its grid line');
  advance(76);
  assert.deepEqual(m.frames(c.now).map((f) => f.id), [v.id], 'and playing once past it');

  // Pressed again with its lease running: renewed, the same launch.
  advance(500);
  const again = pads.press(0, 2, 'tablet', 't1');
  assert.deepEqual([again.id, again.launchSeq, again.startedAtMs], [v.id, v.launchSeq, v.startedAtMs]);
  // Another owner's, another token's or another pad's release is not this hold's.
  pads.release(0, 2, 'phone', 't1');
  pads.release(0, 2, 'tablet', 'other');
  pads.release(0, 3, 'tablet', 't1');
  assert.ok(m.get(v.id));
  pads.release(0, 2, 'tablet', 't1');
  assert.equal(m.get(v.id), null);
  assert.equal(pads.lit()[2], null);

  // A fixture removed since the pad was set is left out, never another's.
  c.fixtures = [0, 2, 3];
  assert.deepEqual(pads.press(0, 2, 'tablet', 'gone').targets, [2]);
  pads.release(0, 2, 'tablet', 'gone');
  c.fixtures = [0, 1, 2, 3];

  // A grid of 0 is now, whatever plays.
  put(0, 5, pad(preset('energy.blinder'), { quantise: 0 }));
  assert.equal(pads.press(0, 5, 'tablet', 'b').startedAtMs, c.now);

  // A release lets go of a hold only: a once and a loop play on.
  put(0, 3, pad(preset('ldj.FadeCycle'), { launch: 'once' }));
  put(0, 4, pad(preset('ldj.Swirl'), { launch: 'loop' }));
  const played = pads.press(0, 3, 'tablet', 't2');
  const looped = pads.press(0, 4, 'tablet', 't3');
  pads.release(0, 3, 'tablet', 't2');
  pads.release(0, 4, 'tablet', 't3');
  assert.ok(m.get(played.id) && m.get(looped.id));
  assert.equal(played.owner, null, 'a once is no lease: its page going does not end it');

  // A pad edited while held: the release still ends what the press launched.
  const held = pads.press(0, 2, 'tablet', 't4');
  put(0, 2, pad(preset('hd.auroraDrift'), { launch: 'once' }));
  pads.release(0, 2, 'tablet', 't4');
  assert.equal(m.get(held.id), null);

  // Left unrenewed, a hold dies with its lease, and the pad goes dark.
  put(0, 2, pad(preset('ldj.FadeCycle'), { quantise: 0 }));
  const dropped = pads.press(0, 2, 'tablet', 't5');
  advance(HOLD_TIMEOUT_MS);
  assert.equal(m.get(dropped.id), null);
  assert.equal(pads.lit()[2], null);
});

test("default energy pads start immediately while patterns run", (t) => {
  const { c, pads } = rig(t, { beat: 32.01, running: true, acknowledged: true });
  for (const slot of [0, 1, 2, 3, 4, 5]) {
    const v = pads.press(0, slot, 'tablet', `e${slot}`);
    assert.deepEqual([v.startedAtMs, v.anchorBeat], [c.now, 32.01], pads.entry(0, slot).label);
  }
});

test("default look pads wait for their quarter beat", (t) => {
  const { c, pads } = rig(t, { beat: 32.01, running: true, acknowledged: true });
  const look = pads.press(0, 7, 'tablet', 'look');
  near(look.startedAtMs, c.now + 120, 'Bass Bloom on the grid line');
  assert.equal(look.anchorBeat, 32.25);
});

test('once ends after the preset\'s scoped loop length', async (t) => {
  const { voices: m, pads, put, advance } = rig(t, { bpm: 120 });
  put(1, 0, pad(preset('hd.auroraDrift'), { launch: 'once' }));
  const { spec } = builtinPresets('hd.auroraDrift');
  assert.equal(spec.kind, 'v2.sweep', 'the old preset id resolves to its modern 2D sweep');
  const v = pads.press(1, 0, 'tablet', 't');
  assert.equal(v.mode, 'once');
  assert.equal(v.untilMs - v.startedAtMs, 2000, 'the modern sweep plays a four-beat phrase at 120 BPM');
  advance(1999);
  assert.equal(pads.lit()[8], v.id);
  advance(1);
  assert.equal(m.get(v.id), null);
  assert.equal(pads.lit()[8], null);

  // Its own length given: that many milliseconds. Launched again: the pad plays one voice.
  const short = pads.once(1, 0, 300);
  assert.equal(short.untilMs - short.startedAtMs, 300);
  const after = pads.once(1, 0);
  assert.equal(m.get(short.id), null);
  assert.equal(after.untilMs - after.startedAtMs, 2000);
  assert.throws(() => pads.once(1, 0, -5), refusedWith(400));
  // An entertainment row plays its 32 beats, a hold pad played once included; a Studio row's kind would say a bar.
  put(1, 1, pad(preset('ldj.StudioN1')));
  const studio = pads.once(1, 1);
  assert.deepEqual([studio.mode, studio.untilMs - studio.startedAtMs], ['once', 16000]);

  // Over REST: `?ms=` gives its length, or the preset's when left out.
  t.mock.timers.reset();
  const s = await serve(t);
  await s.call('PUT', '/api/pads/1/0', pad(preset('hd.auroraDrift'), { launch: 'once', quantise: 0 }));
  let res = await s.call('POST', '/api/pads/1/0/once?ms=150');
  let launched = voices.get(res.body.id);
  near(launched.untilMs - launched.startedAtMs, 150, 'its own length');
  res = await s.call('POST', '/api/pads/1/0/once');
  launched = voices.get(res.body.id);
  assert.ok(Math.abs(launched.untilMs - launched.startedAtMs - 4 * 60000 / conductor.status().bpm) < 1);
  for (const ms of ['-1', '0', 'soon', '']) {
    res = await s.call('POST', `/api/pads/1/0/once?ms=${ms}`);
    assert.equal(res.status, 400, ms);
    assert.equal(typeof res.body.error, 'string');
  }
});

test('toggle on a loop pad starts, toggle again stops', (t) => {
  const { c, voices: m, pads, put, advance } = rig(t);
  put(1, 2, pad(preset('ldj.Swirl'), { launch: 'loop' }));
  const v = pads.toggle(1, 2);
  assert.deepEqual([v.mode, v.untilMs, v.source, v.key], ['latched', null, 'pad', 'pad:1:2']);
  advance(10 * 60_000);
  assert.ok(m.get(v.id), 'a loop plays until it is stopped, as the party loops do');
  assert.equal(pads.toggle(1, 2), null);
  assert.equal(m.get(v.id), null);
  assert.equal(pads.lit()[10], null);

  // Pressing a loop pad toggles it too, whoever presses it.
  const pressed = pads.press(1, 2, 'tablet', 'a');
  assert.equal(pressed.owner, null);
  assert.equal(pads.press(1, 2, 'phone', 'b'), null);
  assert.equal(m.size, 0);

  // A loop stopped from elsewhere leaves nothing behind: the next toggle starts it.
  const w = pads.toggle(1, 2);
  m.stop(w.id);
  const x = pads.toggle(1, 2);
  assert.ok(x && x.id !== w.id);
  m.stopAll();
  assert.ok(pads.toggle(1, 2), 'a stop of everything too');
  pads.toggle(1, 2);

  // Toggle on a hold pad latches it. Stopping needs no acknowledgement; starting one that waits for it does.
  put(1, 3, pad(preset('energy.whiteStrobe')));
  c.acknowledged = true;
  const strobe = pads.toggle(1, 3);
  assert.equal(strobe.mode, 'latched');
  c.acknowledged = false;
  assert.equal(pads.toggle(1, 3), null);
  assert.equal(m.get(strobe.id), null);
  assert.throws(() => pads.toggle(1, 3), refusedWith(409));
  assert.equal(pads.lit()[11], null);

  // Pads.stopAll stops the pads' voices, and nothing else.
  pads.toggle(1, 2);
  pads.press(0, 2, 'tablet', 'h');
  const other = m.start({ spec: { kind: 'energy.glow' }, targets: 'shared', mode: 'latched', tier: 'voice', source: 'api' });
  assert.equal(pads.stopAll(), 2);
  assert.deepEqual(m.list().map((s) => s.id), [other.id]);
  assert.deepEqual(pads.lit(), Array(16).fill(null));
});

// ── The strobe pad ──────────────────────────────────────────────────────────

test("strobe pads reject launch without their hook", async (t) => {
  const { voices: m, pads, store } = rig(t, { acknowledged: true });
  assert.deepEqual(store.get(0, 6).content, { kind: 'strobe', id: 'strobe' });
  let stub;
  try { launchOf({ preset: 'strobe' }, builtinPresets); } catch (err) { stub = err; }
  assert.equal(stub.status, 400);
  const same = (err) => err.status === stub.status;
  assert.throws(() => pads.press(0, 6, 'tablet', 't'), same);
  assert.throws(() => pads.holdStrobe('tablet', 't'), same);
  assert.equal(m.size, 0);
  assert.throws(() => pads.once(0, 6), refusedWith(409));
  assert.throws(() => pads.toggle(0, 6), refusedWith(409));
});

test("strobe pads delegate their hold lifecycle to the hook", async (t) => {
  const { voices: m, pads } = rig(t, { acknowledged: true });
  const calls = [];
  pads.strobe = {
    hold(owner, token) {
      calls.push(['hold', owner, token]);
      return m.start({ spec: { kind: 'strobe' }, targets: 'shared', mode: 'hold', tier: 'strobe', source: 'strobe', owner, token });
    },
    release(owner, token) {
      calls.push(['release', owner, token]);
      m.release(owner, token);
    },
  };
  const v = pads.press(0, 6, 'tablet', 't');
  assert.equal(v.tier, 'strobe');
  assert.equal(pads.lit()[6], v.id);
  pads.release(0, 6, 'phone', 't');
  pads.release(0, 6, 'tablet', 't');
  assert.deepEqual(calls, [['hold', 'tablet', 't'], ['release', 'tablet', 't']]);
  assert.equal(m.size, 0);
  assert.equal(pads.lit()[6], null);
  pads.holdStrobe('tablet', 'u');
  pads.releaseHold('tablet', 'u');
  assert.deepEqual(calls.slice(2), [['hold', 'tablet', 'u'], ['release', 'tablet', 'u']]);
  assert.throws(() => pads.once(0, 6), refusedWith(409));
});

test("socket strobe holds delegate to the live hook", async (t) => {
  const s = await serve(t);
  armOutputs(t);
  const { socket, heard } = await s.page();
  socket.emit('voice-hold', { action: 'press', token: 's1', effect: { preset: 'strobe' } });
  socket.emit('voice-hold', { action: 'press', token: 's2', pad: { bank: 0, slot: 6 } });
  await until(() => heard.errors.length === 2, 'both refused');
  assert.ok(heard.errors.every((e) => typeof e.message === 'string' && e.message.length > 0));
  const live = [];
  s.integrations.pads.strobe = {
    hold(owner, token) {
      live.push(['hold', owner, token]);
      return voices.start({ spec: { kind: 'energy.glow' }, targets: 'shared', mode: 'hold', tier: 'strobe', source: 'strobe', owner, token });
    },
    release(owner, token) {
      live.push(['release', owner, token]);
      voices.release(owner, token);
    },
  };
  socket.emit('voice-hold', { action: 'press', token: 's1', effect: { preset: 'strobe' } });
  socket.emit('voice-hold', { action: 'release', token: 's1' });
  socket.emit('voice-hold', { action: 'press', token: 's2', pad: { bank: 0, slot: 6 } });
  socket.emit('voice-hold', { action: 'release', token: 's2', pad: { bank: 0, slot: 6 } });
  await until(() => live.length === 4, 'the hook, both ways, both forms');
  assert.deepEqual(live, [['hold', socket.id, 's1'], ['release', socket.id, 's1'], ['hold', socket.id, 's2'], ['release', socket.id, 's2']]);
  assert.deepEqual(voices.list(), []);
});

/** A strobe hook that hands its launch to the manager, and the launches it was given. */
function strobeHook(m) {
  const launches = [];
  const hook = {
    hold(owner, token, launch) {
      launches.push(launch);
      return m.start({ spec: { kind: 'strobe' }, targets: 'shared', mode: 'hold', tier: 'strobe', source: 'strobe', owner, token, ...launch });
    },
    release(owner, token) { m.release(owner, token); },
  };
  return { hook, launches };
}

test('the strobe hook gets the strobe pad\'s patched fixtures and its grid', (t) => {
  const { c, voices: m, pads, put } = rig(t, { acknowledged: true });
  const { hook, launches } = strobeHook(m);
  pads.strobe = hook;
  put(0, 6, { label: 'Strobe', accent: '#E2E8F0', content: { kind: 'strobe', id: 'strobe' }, launch: 'hold', quantise: 0.5, targets: [1, 3] });
  // Fixture 3 unpatched since the pad was saved.
  c.fixtures = [0, 1, 2];
  pads.press(0, 6, 'tablet', 't');
  assert.deepEqual(launches, [{ targets: [1], quantise: 0.5 }]);
});

test('the strobe hook gets voice-hold\'s fixtures, at once', (t) => {
  const { voices: m, pads } = rig(t, { acknowledged: true });
  const { hook, launches } = strobeHook(m);
  pads.strobe = hook;
  pads.holdStrobe('tablet', 'u', [2, 0]);
  pads.holdStrobe('tablet', 'v');
  assert.deepEqual(launches, [{ targets: [2, 0], quantise: 0 }, { targets: 'shared', quantise: 0 }]);
});

test('voice-hold\'s strobe on an unpatched fixture is refused before the hook', (t) => {
  const { voices: m, pads } = rig(t, { acknowledged: true });
  const { hook, launches } = strobeHook(m);
  pads.strobe = hook;
  assert.throws(() => pads.holdStrobe('tablet', 'w', [7]), (err) => err.status === 400);
  assert.deepEqual([launches, m.size], [[], 0]);
});

test('the default strobe pad starts on the press while the patterns run', (t) => {
  // 5 ms after beat 32 at 120 BPM: a quarter-beat grid would wait 120 ms.
  const { c, voices: m, pads } = rig(t, { beat: 32.01, running: true, acknowledged: true });
  pads.strobe = strobeHook(m).hook;
  const v = pads.press(0, 6, 'tablet', 't');
  assert.deepEqual([v.startedAtMs, v.anchorBeat], [c.now, 32.01]);
});

// ── From outside ────────────────────────────────────────────────────────────

/**
 * The routes and the sockets on stand-in sources, a layout and a library of
 * their own in a throwaway directory, the real applier, and settings in
 * memory, unacknowledged: nothing written to the operator's config/.
 */
async function serve(t) {
  applyPatch({ running: false, masterBlackout: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pads-routes-'));
  const padFile = path.join(dir, 'pads.json');
  const effectLibrary = new EffectLibrary(path.join(dir, 'effects.json')).load();
  const paletteStore = new PaletteStore(path.join(dir, 'palettes.json')).load();
  const padStore = new PadStore(padFile).load();
  const midi = { enabled: false, sendFeedback() {}, listPorts: () => [], onLearn() {}, close() {}, connect() { return true; }, setControlFeedback() {} };
  const values = settings._values;
  const ownSave = Object.hasOwn(settings, 'save') ? settings.save : null;
  settings._values = { ...values, safety: { ...values.safety, photosensitivityAcknowledged: false }, outputs: { ...values.outputs, armed: false } };
  settings.save = () => {};
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const io = new Server(server);
  const integrations = setupIntegrations({
    io, midi, effectLibrary, paletteStore, padStore,
  });
  const applier = createApplier({
    midi, applyPatch, broadcast: () => integrations.broadcast(),
  });
  installControlRuntime(t, { integrations, applier });
  attachRoutes(app, { integrations, applier });
  attachSockets(io, { midi, integrations });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const look = { pattern: state.pattern, running: state.running };
  t.after(async () => {
    voices.stopAll();
    applyPatch({ ...look, energyOverride: null, masterBlackout: false });
    output.setArmed(false);
    settings._values = values;
    if (ownSave) settings.save = ownSave;
    else delete settings.save;
    integrations.stopTimers();
    io.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // A 204 has no body: null.
  const call = (method, route, body) => fetch(`${url}${route}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => {
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  });
  /** A page on protocol 2, with what it hears. */
  const page = async () => {
    const socket = connect(url, { auth: { protocol: 2 }, transports: ['websocket'], reconnection: false });
    t.after(() => socket.close());
    const heard = { patches: [], errors: [] };
    socket.on('patch', (p) => heard.patches.push(p));
    socket.on('error-msg', (e) => heard.errors.push(e));
    heard.snapshot = await new Promise((resolve) => socket.once('snapshot', resolve));
    return { socket, heard };
  };
  return { call, page, integrations, padFile };
}

const FADE = preset('ldj.FadeCycle');
const ids = () => voices.list().map((v) => v.id);
/** The last `pads` the page was told, or undefined. */
const toldPads = (heard) => heard.patches.filter((p) => p.d === 'pads' && p.set.pads).at(-1)?.set.pads;

test('PUT a pad entry persists and validates (an unknown preset or a pattern → 400)', async (t) => {
  const s = await serve(t);
  const [a, b] = state.fixtures.map((f) => f.id);
  const entry = pad(preset('hd.auroraDrift'), { label: 'Drift', accent: '#06b6d4', launch: 'loop', quantise: 0.5, targets: [b, a, b] });
  let res = await s.call('PUT', '/api/pads/1/3', entry);
  assert.equal(res.status, 200);
  const saved = { bank: 1, slot: 3, ...entry, accent: '#06B6D4', targets: [b, a] };
  assert.deepEqual(res.body.pad, saved);
  assert.deepEqual(onDisk(s.padFile).pads[11], saved);
  assert.deepEqual(new PadStore(s.padFile).load().get(1, 3), saved, 'a restart reads it back');
  assert.deepEqual((await s.call('GET', '/api/pads')).body.layout[11], saved);
  // An alias names its preset; the bank and slot may come along when they are the URL's.
  res = await s.call('PUT', '/api/pads/1/3', { ...entry, bank: 1, slot: 3, content: preset('blinder') });
  assert.equal(res.status, 200);

  const refused = async (route, body) => {
    const r = await s.call('PUT', route, body);
    assert.equal(r.status, 400, `${route} ${JSON.stringify(body)}`);
    assert.equal(typeof r.body.error, 'string');
  };
  await refused('/api/pads/1/3', { ...entry, content: preset('no.such') });
  await refused('/api/pads/1/3', { ...entry, content: preset('strobe') });
  // A legacy pattern is no preset, and a pad plays no pattern.
  await refused('/api/pads/1/3', { ...entry, content: preset('chase') });
  await refused('/api/pads/1/3', { ...entry, content: preset('confetti') });
  await refused('/api/pads/1/3', { ...entry, content: { kind: 'pattern', id: 'chase' } });
  await refused('/api/pads/1/3', { ...entry, content: { kind: 'sequencePattern', id: 'chase' } });
  await refused('/api/pads/1/3', { ...entry, quantise: -0.25 });
  await refused('/api/pads/1/3', { ...entry, targets: [999] });
  await refused('/api/pads/1/3', { ...entry, targets: 'all' });
  await refused('/api/pads/1/3', { ...entry, accent: 'pink' });
  await refused('/api/pads/1/3', { ...entry, launch: 'latched' });
  await refused('/api/pads/1/3', { ...entry, content: { kind: 'strobe', id: 'strobe' } });
  await refused('/api/pads/1/3', { ...entry, content: { kind: 'clip', id: 'x' } });
  await refused('/api/pads/1/3', { ...entry, label: undefined });
  await refused('/api/pads/1/3', { ...entry, colour: '#FFFFFF' });
  await refused('/api/pads/1/3', { ...entry, bank: 0 });
  await refused('/api/pads/2/0', entry);
  await refused('/api/pads/0/8', entry);
  await refused('/api/pads/0/x', entry);
  assert.deepEqual(new PadStore(s.padFile).load().get(1, 3).content, preset('blinder'), 'none of them saved');

  // The whole layout at once: sixteen, each place once, all or nothing.
  const layout = (await s.call('GET', '/api/pads')).body.layout;
  const next = layout.map((p) => ({ ...p, quantise: 0 }));
  res = await s.call('PUT', '/api/pads', { pads: next });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.layout, next);
  await refused('/api/pads', { pads: next.map((p, i) => (i === 15 ? { ...p, content: preset('no.such') } : { ...p, quantise: 1 })) });
  await refused('/api/pads', { pads: next.slice(1) });
  await refused('/api/pads', { pads: [...next.slice(0, 15), next[0]] });
  await refused('/api/pads', next);
  assert.deepEqual((await s.call('GET', '/api/pads')).body.layout, next, 'the layout as it was');
  assert.deepEqual(onDisk(s.padFile).pads, next);

  // A saved preset deleted since stays on its pad: refused at launch, and the layout around it still saves.
  const mine = (await s.call('POST', '/api/effects', { name: 'Mine', spec: { kind: 'ldj.FadeCycle' } })).body.preset;
  await s.call('PUT', '/api/pads/0/7', pad(preset(mine.id), { quantise: 0 }));
  await s.call('DELETE', `/api/effects/${mine.id}`);
  const kept = (await s.call('GET', '/api/pads')).body.layout;
  assert.deepEqual(kept[7].content, preset(mine.id));
  res = await s.call('POST', '/api/pads/0/7/toggle');
  assert.deepEqual([res.status, res.body.ok], [400, false]);
  assert.equal((await s.call('PUT', '/api/pads', { pads: kept.map((p) => ({ ...p, label: 'Kept' })) })).status, 200);
});

test('an empty pad does nothing (204)', async (t) => {
  const s = await serve(t);
  const { socket, heard } = await s.page();
  await s.call('PUT', '/api/pads/0/7', pad(null, { label: '' }));
  const before = voices.list();
  for (const action of ['toggle', 'once', 'once?ms=200']) {
    const res = await s.call('POST', `/api/pads/0/7/${action}`);
    assert.deepEqual([res.status, res.body], [204, null], action);
  }
  socket.emit('voice-hold', { action: 'press', token: 'e', pad: { bank: 0, slot: 7 } });
  socket.emit('voice-hold', { action: 'release', token: 'e', pad: { bank: 0, slot: 7 } });
  await wait(100);
  assert.deepEqual(voices.list(), before);
  assert.deepEqual(heard.errors, []);
  assert.equal(s.integrations.pads.press(0, 7, 'tablet', 't'), null);
  assert.equal(s.integrations.pads.toggle(0, 7), null);
});

test('voice-hold with pad goes through Pads.press and release through the socket', async (t) => {
  const s = await serve(t);
  const { socket, heard } = await s.page();
  assert.equal(domainOf('pads'), 'pads');
  assert.equal(heard.snapshot.versions.pads, 0);
  assert.equal(heard.snapshot.state.pads.layout.length, 16);
  const target = state.fixtures[1].id;
  // An edit is published as it is saved, not on the next once-a-second sweep.
  const published = t.mock.method(s.integrations.publisher, 'publishState');
  await s.call('PUT', '/api/pads/0/2', pad(FADE, { label: 'Fade', quantise: 0, targets: [target] }));
  assert.ok(published.mock.calls.some((call) => call.arguments[0].pads.layout[2].label === 'Fade'), 'published with the save');
  await until(() => toldPads(heard)?.layout[2].label === 'Fade', 'the page told of the edit');

  socket.emit('voice-hold', { action: 'press', token: 'p1', pad: { bank: 0, slot: 2 } });
  await until(() => ids().length === 1, 'the pad held');
  const [held] = voices.list();
  assert.deepEqual([held.source, held.mode, held.label, held.targets], ['pad', 'hold', 'Fade', [target]]);
  assert.equal(voices.get(held.id).owner, socket.id, 'the socket owns it, nothing the message says');
  await until(() => toldPads(heard)?.lit[2] === held.id, 'the page hearing the pad lit');
  for (let i = 0; i < 5; i++) {
    await wait(300);
    socket.emit('voice-hold', { action: 'renew', token: 'p1' });
  }
  assert.deepEqual(ids(), [held.id], `renewed past ${HOLD_TIMEOUT_MS} ms`);
  socket.emit('voice-hold', { action: 'release', token: 'p1', pad: { bank: 0, slot: 2 } });
  await until(() => !ids().length, 'the release');
  await until(() => toldPads(heard)?.lit[2] === null, 'the page hearing it dark');

  // A release naming no pad: the token names the hold.
  socket.emit('voice-hold', { action: 'press', token: 'p2', pad: { bank: 0, slot: 2 } });
  await until(() => ids().length === 1, 'the second hold');
  socket.emit('voice-hold', { action: 'release', token: 'p2' });
  await until(() => !ids().length, 'its release');
  // A pad that is none is told.
  socket.emit('voice-hold', { action: 'press', token: 'p3', pad: { bank: 2, slot: 0 } });
  socket.emit('voice-hold', { action: 'press', token: 'p4', pad: 3 });
  await until(() => heard.errors.length === 2, 'two refusals');
  assert.ok(heard.errors.every((e) => e.source === 'voice-hold' && typeof e.message === 'string'));
  // The page going takes its pad hold with it, before its lease could end.
  socket.emit('voice-hold', { action: 'press', token: 'p5', pad: { bank: 0, slot: 2 } });
  await until(() => ids().length === 1, 'a last hold');
  socket.close();
  await until(() => !ids().length, 'the hold gone with its page', HOLD_TIMEOUT_MS / 2);
});

test("energy pad voices mirror into live energy state", async (t) => {
  const s = await serve(t);
  settings._values.safety.photosensitivityAcknowledged = true;
  const live = async () => (await s.call('GET', '/api/state')).body.energyOverride;
  const { socket } = await s.page();

  // The default Blinder (A3) held from the deck, as Perform and the command bar hold it.
  socket.emit('voice-hold', { action: 'press', token: 'b', pad: { bank: 0, slot: 2 } });
  await until(() => state.heldEnergy === 'blinder', 'the held pad');
  assert.equal(await live(), 'blinder');
  assert.equal(state.energyOverride, null, 'nothing latched');
  assert.equal(captureLook().energyOverride, null, 'a cue saves the latch alone');
  socket.emit('voice-hold', { action: 'release', token: 'b', pad: { bank: 0, slot: 2 } });
  await until(() => state.heldEnergy === null, 'let go');
  assert.equal(await live(), null);

  // The UV Wash (A4) as a loop: on until tapped again.
  await s.call('PUT', '/api/pads/0/3', { ...s.integrations.pads.entry(0, 3), launch: 'loop' });
  await s.call('POST', '/api/pads/0/3/toggle');
  assert.equal(await live(), 'uv-wash');
  // A latch launched after it plays over it, and shows; a pad launched after the latch plays over that.
  await s.call('POST', '/api/energy/kill');
  assert.deepEqual([state.heldEnergy, state.energyOverride, await live()], [null, 'kill', 'kill']);
  await s.call('POST', '/api/pads/0/3/toggle');
  await s.call('POST', '/api/pads/0/3/toggle');
  assert.deepEqual([state.heldEnergy, state.energyOverride, await live()], ['uv-wash', 'kill', 'uv-wash']);
  assert.equal(captureLook().energyOverride, 'kill');
  await s.call('POST', '/api/energy/off');
  assert.equal(await live(), 'uv-wash');
  await s.call('POST', '/api/pads/0/3/toggle');
  assert.equal(await live(), null);

  // A voice of an energy kind from the API, and a pad playing the palette strobe, show as well.
  const { id } = (await s.call('POST', '/api/voices', { preset: 'energy.kill', mode: 'latched' })).body;
  assert.equal(await live(), 'kill');
  await s.call('DELETE', `/api/voices/${id}`);
  assert.equal(await live(), null);
  await s.call('PUT', '/api/pads/1/0', pad(preset('palette-strobe'), { quantise: 0 }));
  await s.call('POST', '/api/pads/1/0/toggle');
  assert.equal(await live(), 'palette-strobe');
  await s.call('POST', '/api/pads/1/0/toggle');
  assert.equal(await live(), null);

  // The manual strobe (the strobe pad, A7) is no energy effect: the live state's strobe says it plays.
  socket.emit('voice-hold', { action: 'press', token: 's', pad: { bank: 0, slot: 6 } });
  await until(() => ids().length === 1, 'the strobe pad held');
  assert.equal((await s.call('GET', '/api/state')).body.strobe.mode, 'hold');
  assert.equal(await live(), null);
  socket.emit('voice-hold', { action: 'release', token: 's', pad: { bank: 0, slot: 6 } });
  await until(() => !ids().length, 'the strobe pad let go');
});

test('disarm stops a pad voice and the pads key shows it unlit', async (t) => {
  const s = await serve(t);
  const { heard } = await s.page();
  await s.call('PUT', '/api/pads/1/2', pad(FADE, { launch: 'loop', quantise: 0 }));
  let res = await s.call('POST', '/api/pads/1/2/toggle');
  const { id } = res.body;
  assert.ok(id);
  assert.equal((await s.call('GET', '/api/state')).body.pads.lit[10], id);
  assert.deepEqual((await s.call('GET', '/api/pads')).body.lit[10], id);
  await until(() => toldPads(heard)?.lit[10] === id, 'the page hearing the pad lit');

  // Disarmed already, as a rehearsal is: an explicit disarm still stops it.
  assert.equal((await sendControl(s.call, 'disarm')).body.control.armed, false);
  assert.deepEqual(ids(), []);
  assert.equal((await s.call('GET', '/api/state')).body.pads.lit[10], null);
  await until(() => toldPads(heard)?.lit[10] === null, 'the page hearing it dark');

  // Nothing is left to restore: the next toggle starts it afresh, the one after stops it.
  res = await s.call('POST', '/api/pads/1/2/toggle');
  assert.ok(res.body.id && res.body.id !== id);
  res = await s.call('POST', '/api/pads/1/2/toggle');
  assert.deepEqual(res.body, { ok: true, id: null });
  assert.deepEqual(ids(), []);
});

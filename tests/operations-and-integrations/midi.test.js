import { dir, startApi } from '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import MidiClock from '../../src/midi-clock.ts';

// Replace only the native port boundary before loading the real controller.
const require = createRequire(import.meta.url);
const sent = [];
const surface = {
  getInputs: () => ['RtMidi Input Client:0', 'Keys'],
  getOutputs: () => ['RtMidi Output Client:1', 'Motor'],
  Input: class extends EventEmitter { close() { this.removeAllListeners(); } },
  Output: class { send(type, msg) { if (type === 'cc') sent.push(msg); } close() {} },
};
require.cache[require.resolve('easymidi')] = { exports: surface, loaded: true };
const { default: Midi, sequencer } = await import('../../src/midi.ts');
const { MidiMapStore } = await import('../../src/server/midi-map.ts');

test('an absent sequencer stays silent and an unselected surface never opens', t => {
  const midi = new Midi({}, () => {}, () => {});
  t.mock.method(sequencer, 'present', () => false);
  const probe = t.mock.method(surface, 'getInputs');
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  assert.deepEqual(midi.listPorts(), { inputs: [], outputs: [] });
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(stderr.mock.callCount(), 0);
  sequencer.present.mock.mockImplementation(() => true);
  assert.deepEqual(midi.refreshPorts(), { inputs: ['Keys'], outputs: ['Motor'] });
  assert.equal(midi.connect('', 'Motor'), false);
  assert.equal(midi.input, null);
});

test('mapped controls drive the show, motor feedback waits for release and the clock sends 24 pulses per beat', t => {
  t.mock.method(sequencer, 'present', () => true);
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 10000 });
  const state = { masterDimmer: 0, bpm: 120, running: false };
  const events = [];
  const midi = new Midi(state, patch => Object.assign(state, patch), () => events.push('tap'));
  midi.control = action => events.push(action);
  midi.busk = { palettes: () => ['red', 'blue'], strobeBurst: ms => events.push(ms) };
  midi.setPaletteOverride = id => { state.paletteOverrideId = id; };
  midi.pads = {
    press: () => { events.push('press'); return { mode: 'hold', spec: { kind: 'strobe' } }; },
    strobeMaxMs: () => 800,
    renew: () => true,
    release: () => events.push('release'),
  };
  midi.setMap({
    notes: { 0: { action: 'tap' }, 2: { action: 'togglePlay' }, 3: { action: 'strobeBurst', value: 250 },
      4: { action: 'padPress', bank: 0, slot: 1 }, 7: { action: 'energyHold', value: 'blinder' } },
    cc: { 9: { action: 'setMasterDimmer' }, 10: { action: 'browsePalette', type: 'relative' } },
  });
  assert.ok(midi.connect('Keys', 'Motor'));
  t.after(() => midi.close());
  const press = (note, velocity = 127) => midi.input.emit('noteon', { note, velocity, channel: 0 });
  const turn = (controller, value) => midi.input.emit('cc', { controller, value, channel: 0 });
  press(0);
  press(2);
  press(3);
  press(7);
  assert.equal(state.energyOverride, 'blinder');
  press(7, 0);
  assert.equal(state.energyOverride, null);
  turn(10, 1);
  assert.equal(state.paletteOverrideId, 'red');
  turn(10, 1);
  assert.equal(state.paletteOverrideId, 'blue');
  turn(31, 127);
  turn(9, 64);
  assert.equal(state.masterDimmer, 129);
  sent.length = 0;
  state.masterDimmer = 255;
  t.mock.timers.tick(400);
  midi.sendFeedback();
  assert.ok(!sent.some(m => m.controller === 9));
  turn(31, 0);
  assert.equal(sent.find(m => m.controller === 9)?.value, 127);
  sent.length = 0;
  turn(9, 50);
  t.mock.timers.tick(399);
  midi.sendFeedback();
  assert.ok(!sent.some(m => m.controller === 9));
  t.mock.timers.tick(1);
  midi.sendFeedback();
  assert.equal(sent.find(m => m.controller === 9)?.value, 50);

  press(4);
  t.mock.timers.tick(400);
  assert.equal(events.at(-1), 'press');
  t.mock.timers.tick(400);
  assert.equal(events.at(-1), 'release');
  press(4);
  t.mock.method(surface, 'getInputs', () => []);
  t.mock.timers.tick(400);
  assert.deepEqual(events, ['tap', 'start', 250, 'press', 'release', 'press', 'release']);

  let beat = 0;
  const wire = [];
  const clock = new MidiClock({ beatPos: () => beat, open: () => ({ send: kind => wire.push(kind), close() {} }) });
  clock.setPort('Sync');
  clock.tick();
  beat = 1;
  clock.tick();
  clock.tick();
  clock.stop();
  assert.deepEqual(wire, ['start', ...Array(24).fill('clock'), 'stop']);
});

test('Learn broadcasts captures and cancellation, keeps valid mappings and identifies both encoder types', { timeout: 10000 }, async t => {
  t.mock.method(sequencer, 'present', () => true);
  const file = join(dir, 'saved-map.json');
  writeFileSync(file, JSON.stringify({ notes: { 1: { action: 'tap' } }, cc: { 4: { action: 'setAutoSync' } } }));
  const map = new MidiMapStore(file).load().get();
  assert.deepEqual(map, { notes: { 1: { action: 'tap' } }, cc: {} });
  const midi = new Midi({}, () => {}, () => {});
  midi.setMap(map);
  assert.ok(midi.connect('Keys'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const expired = midi.startLearn({ action: 'tap' });
  t.mock.timers.tick(30000);
  assert.equal(midi.learning, false);
  assert.equal(await expired, null);
  t.mock.timers.reset();
  const { call, url } = await startApi(t, { midi, sockets: true });
  const page = io(url, { auth: { protocol: 2 }, transports: ['websocket'], reconnection: false });
  t.after(() => page.close());
  await once(page, 'connect');
  for (const [values, type] of [[[36], 'absolute'], [[1, 1], 'relative'], [[], null]]) {
    const armed = once(page, 'midi-learn');
    const pending = call('POST', '/api/midi/learn', { action: 'adjustBpm' });
    assert.equal((await armed)[0].status, 'armed');
    if (!type) {
      assert.equal((await call('POST', '/api/midi/learn/cancel')).body.cancelled, true);
      assert.equal((await pending).body.learned, null);
    } else {
      const changed = once(page, 'midi-map');
      for (const value of values) midi.input.emit('cc', { controller: 19, value, channel: 1 });
      assert.equal((await pending).body.learned.binding.type, type);
      assert.equal((await changed)[0].map.cc[19].type, type);
    }
  }
});

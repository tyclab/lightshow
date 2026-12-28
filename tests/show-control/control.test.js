import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { io } from 'socket.io-client';
import { startApi } from '../helpers/api.js';

test('show controls on an isolated rig', { timeout: 20000 }, async t => {
  const api = await startApi(t, { sockets: true });
  const { call, integrations, applier } = api;
  const { control } = await import('../../src/server/control.ts');
  const { configureControls } = await import('../../src/server/control-runtime.ts');
  const { state, voices } = await import('../../src/server/state.ts');
  const { settings } = await import('../../src/server/settings.ts');
  const { BUILTIN_PROFILE_ID } = await import('../../src/server/profiles.ts');
  const { startEngine, stopEngine, resizeFixtureBuffers } = await import('../../src/server/engine.ts');
  const { getBuffer } = await import('../../src/server/universes.ts');
  const { createIdleStop } = await import('../../src/server/idle-stop.ts');
  const { createIdleDisarm, idlePlaying } = await import('../../src/server/idle-disarm.ts');
  const { pixelInputs } = await import('../../src/server/pixel-input-live.ts');

  state.artnet.enabled = false;
  state.fixtures = [{ id: 1, profileId: BUILTIN_PROFILE_ID, label: 'PAR', universe: 0, address: 1, maxBrightness: 255 }];
  resizeFixtureBuffers();
  settings.update({ outputs: { armed: true } });
  applier.applyAll();
  configureControls(api, () => {});
  const read = async () => (await call('GET', '/api/control')).body.control;
  const post = (path, body) => call('POST', '/api/' + path, body);
  const act = async (action, programme, status = 200, current = read()) => {
    const { version, revision, session } = await current;
    const r = await post('control', { version, revision, session, action, programme });
    assert.equal(r.status, status, action + ': ' + JSON.stringify(r.body));
    return r.body.control;
  };
  const frame = () => [...getBuffer(0).subarray(0, 12)];
  const boot = await read();
  assert.equal(boot.armed || boot.blackout || boot.playing, false);
  assert.equal(settings.get('outputs.armed'), false);
  await assert.rejects(control.execute({ ...boot, action: 'arm' }), { status: 503 });
  startEngine();
  t.after(stopEngine);

  await t.test('stale requests cannot enable outputs or restore, protective actions still work', async () => {
    const armed = await act('arm');
    assert.ok(armed.armed && !armed.playing && armed.revision === armed.appliedRevision);
    const latch = (await post('strobe/on')).body.active;
    assert.equal(latch.mode, 'latched');
    settings.update({ safety: { strobeMaxLatchSec: 5 } });
    const shortened = (await call('GET', '/api/strobe')).body.active;
    assert.equal(shortened.until - latch.startedAt, 5000);
    assert.equal((await post('strobe/off')).status, 200);
    assert.equal((await post('safety/acknowledge')).status, 200);
    for (const action of ['blackout', 'stop', 'disarm']) await act(action, undefined, 200, boot);
    for (const action of ['start', 'arm', 'restore']) await act(action, undefined, 409, boot);
    assert.equal((await read()).armed, false);
    assert.equal((await read()).blackout, true);
    assert.equal((await read()).playing, false);
    for (const route of ['play', 'auto/start', 'outputs/arm', 'blackout/off']) {
      assert.equal((await post(route)).status, 409);
    }
  });

  await t.test('Blackout persists through ordinary HTTP and socket edits until explicit Restore', async t => {
    const socket = io(api.url, { auth: { protocol: 2 }, transports: ['websocket'], reconnection: false });
    t.after(() => socket.close());
    await once(socket, 'snapshot');
    await post('set', { pattern: 'solid', masterDimmer: 255 });
    await act('start', 'look');
    assert.ok(frame().every(x => x === 0));
    for (const patch of [{ running: false }, { running: true }, { masterBlackout: false }]) {
      assert.equal((await post('set', patch)).status, 409);
      let refusal;
      socket.once('error-msg', message => { refusal = message; });
      socket.emit('set', patch);
      await socket.timeout(3000).emitWithAck('sync', { live: true });
      assert.equal(refusal?.source, 'set');
      const now = await read();
      assert.ok(now.blackout && now.playing);
    }
    await act('restore');
    await t.waitFor(() => assert.equal(frame()[3], 255));
  });

  await t.test('disarming never stops playback', async () => {
    for (const action of ['arm', 'disarm', 'arm', 'disarm']) {
      const current = await act(action);
      assert.ok(current.playing && !current.frozen);
      assert.equal(current.armed, action === 'arm');
    }
  });

  await t.test('Freeze holds a picture, blocks pads, and is never recalled by a cue', async t => {
    await act('freeze');
    const before = frame();
    assert.ok(before.some(Boolean));
    const saved = await post('cues', { name: 'Snapshot' });
    assert.equal(saved.status, 200);
    assert.equal((await post('pads/1/0/toggle')).status, 409);
    assert.equal((await post('set', { colorA: 5 })).status, 200);
    await act('select', 'look');
    assert.deepEqual(frame(), before);
    control.rendererLost();
    await act('select', 'look');
    assert.ok(frame().every(x => x === 0));
    await act('resume');
    // Resume can precede the next permitted rise after the held picture went dark.
    await t.waitFor(() => assert.deepEqual(frame().slice(3, 6), [0, 85, 255]));
    assert.equal((await post('cues/by-name/Snapshot/recall')).status, 200);
    const recalled = await read();
    assert.ok(recalled.playing && !recalled.frozen);
    assert.equal(state.colorA, 0);
  });

  await t.test('momentary, latched and stopped pads, tempo changes and handback', async () => {
    const pads = integrations.pads;
    pads.press(0, 2, 'deck', 'press');
    assert.equal(voices.size, 1);
    pads.release(0, 2, 'deck', 'press');
    assert.equal(voices.size, 0);
    assert.equal((await post('pads/1/0/toggle')).status, 200);
    assert.equal(voices.size, 1);
    await call('DELETE', '/api/voices');
    assert.equal(voices.size, 0);
    assert.equal((await post('tap')).status, 200);
    await post('set', { bpm: 132, beatDivision: 2 });
    assert.deepEqual([state.bpm, state.beatDivision], [132, 2]);
    assert.equal((await post('tempo/auto')).body.tempoMode, 'auto');
  });

  await t.test('idle stop and idle disarm apply to different states', async () => {
    let time = 0;
    const now = () => time;
    const stop = createIdleStop({ now, control, minutes: () => settings.get('outputs.idleStopMin'), stopped() {} });
    let count = 0;
    const idle = createIdleDisarm({ now, armed: () => control.snapshot().armed, playing: idlePlaying({ state, voices, pixelInputs }),
      minutes: () => settings.get('outputs.idleDisarmMin'), disarm: () => count++ });
    await act('arm');
    idle.tick();
    await stop.tick();
    time += 3600000;
    idle.tick();
    await stop.tick();
    assert.ok(state.running && !count);
    await act('disarm');
    await stop.tick();
    time += 3599999;
    await stop.tick();
    assert.equal(state.running, true);
    time++;
    await stop.tick();
    assert.ok(!state.running && !(await read()).playing);
    await act('arm');
    idle.tick();
    time += 900000;
    idle.tick();
    assert.equal(count, 1);
    await act('disarm');
  });

  await t.test('a denied or superseded reservation cannot arm, release matches the request', async t => {
    const received = [], waiting = Promise.withResolvers(), resume = Promise.withResolvers();
    let decision = 'refused';
    const ha = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      received.push({ url: req.url, ...body });
      if (decision === 'wait') { waiting.resolve(); await resume.promise; }
      res.end(JSON.stringify({ service_response: { result: decision } }));
    });
    ha.listen(0, '127.0.0.1');
    await once(ha, 'listening');
    t.after(() => { resume.resolve(); ha.close(); ha.closeAllConnections(); });
    settings.update({ homeAssistant: { url: 'http://127.0.0.1:' + ha.address().port, token: 'test',
      reservations: [{ source: 'room', address: 'lights' }] } });
    await act('arm', undefined, 409);
    assert.equal((await read()).armed, false);
    const { reservations } = await import('../../src/server/arm-reservation.ts');
    await reservations.ended();
    decision = 'wait';
    const pending = act('arm', undefined, 409);
    await waiting.promise;
    await act('disarm');
    decision = 'reserved';
    resume.resolve();
    await pending;
    assert.equal((await read()).armed, false);
    assert.equal((await act('arm')).armed, true);
    await act('disarm');
    await reservations.ended();
    const [ask, running, released] = received.slice(-3);
    assert.match(ask.url, /\/reserve\?return_response$/);
    assert.match(released.url, /\/released\?return_response$/);
    assert.equal(ask.session, boot.session);
    assert.ok(ask.arm && ask.arm === running.arm && ask.arm === released.arm);
    assert.deepEqual([running.armed, released.armed], [true, false]);
  });
});

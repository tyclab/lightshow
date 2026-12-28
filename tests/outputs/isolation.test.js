import { startApi } from '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { createServer } from 'node:net';

test('Failing or unreachable output devices isolate cleanly from healthy outputs and API calls', { timeout: 20000 }, async t => {
  const api = await startApi(t);
  const { configureControls } = await import('../../src/server/control-runtime.ts');
  const { startEngine, stopEngine } = await import('../../src/server/engine.ts');
  const { state, placeAddresslessFixtures } = await import('../../src/server/state.ts');
  const { registerProfile } = await import('../../src/server/profiles.ts');
  const host = '127.0.0.1', good = dgram.createSocket('udp4'), stalled = createServer();
  good.bind(0, host);
  stalled.listen(0, host);
  await Promise.all([once(good, 'listening'), once(stalled, 'listening')]);
  stalled.on('connection', socket => t.after(() => socket.destroy()));
  const connected = once(stalled, 'connection');
  const lookup = t.mock.method(dns, 'lookup', (name, _opts, done) => {
    assert.equal(name, 'offline.invalid');
    done(Error('no address'));
  });
  const frames = [];
  good.on('message', data => frames.push(data.subarray(10)));
  const outputs = [{ protocol: 'ddp', host, port: good.address().port },
    { protocol: 'ddp', host: 'offline.invalid' },
    { protocol: 'openrgb', host, port: stalled.address().port, device: 0, leds: 1 }];
  registerProfile({ id: 'rgb', name: 'RGB', channelCount: 3, channelMap: { red: 0, green: 1, blue: 2 } });
  state.fixtures = outputs.map((output, i) => ({ ...state.fixtures[i], profileId: 'rgb', output }));
  placeAddresslessFixtures();
  state.pattern = 'solid';
  configureControls(api, () => {});
  t.after(async () => { await stopEngine(); good.close(); stalled.close(); });
  startEngine();
  const act = async action => {
    const { control } = (await api.call('GET', '/api/control')).body;
    const { version, session, revision } = control;
    const result = await api.call('POST', '/api/control', { action, version, session, revision });
    assert.equal(result.status, 200, result.body.error ?? action);
    return result.body.control;
  };
  assert.equal((await act('arm')).playing, false);
  const [pc] = await connected;
  assert.ok(lookup.mock.callCount() > 0);
  assert.ok((await act('start')).playing);
  while (frames.filter(f => f.some(Boolean)).length < 2) await once(good, 'message');
  pc.destroy();
  await once(good, 'message');
  assert.ok(frames.at(-1).some(Boolean));
  assert.equal((await act('disarm')).armed, false);
});

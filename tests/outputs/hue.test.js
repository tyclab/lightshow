import { startApi } from '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { setImmediate as tick } from 'node:timers/promises';
import { dtls } from 'node-dtls-client';
import { HueSession, getSession, configureBridges } from '../../src/server/hue.ts';
import { createHueWire } from '../../src/server/hue-wire.ts';
import { hueChannelColours } from '../../src/shared/hue-frame.ts';

const bridge = { id: 'one', label: 'Bar', host: '127.0.0.1', enabled: true, username: 'test',
  clientKey: 'aa', applicationId: 'desk', entertainmentId: '00000000-0000-0000-0000-000000000001' };

// Only the CLIP and DTLS transports are fake. Keep the actual area discovery and session ownership logic.
function clip(t) {
  const area = { id: bridge.entertainmentId, status: 'inactive', channels: [7, 9].map((channel_id, index) =>
    ({ channel_id, members: [{ service: { rid: 'strip' }, index }] })) };
  const resources = {
    entertainment_configuration: [area],
    entertainment: [{ id: 'strip', owner: { rid: 'd' }, segments: { segments: [{ length: 5 }, { length: 8 }] } }],
    device: [{ id: 'd', metadata: { name: 'Strip' } }],
    light: [{ id: 'light', owner: { rid: 'd' }, color: { gamut_type: 'C' },
      content_configuration: { order: { order: 'reversed', status: 'set' } } }],
  };
  const peer = { area, packets: [], actions: [], status: 200 };
  t.mock.method(https, 'request', ({ path }, callback) => {
    const req = new EventEmitter();
    let action;
    req.write = bytes => { action = JSON.parse(bytes).action; };
    req.end = async () => {
      if (!peer.status) return req.emit('error', Error('offline'));
      if (action) {
        peer.actions.push(action);
        if (action === 'stop') await peer.release;
        area.status = action === 'start' ? 'active' : 'inactive';
        area.active_streamer = action === 'start' ? { rid: 'desk' } : null;
      }
      const res = Object.assign(new EventEmitter(), { statusCode: peer.status });
      callback(res);
      res.emit('data', Buffer.from(peer.status === 403 ? '<html>Forbidden</html>' :
        JSON.stringify({ data: resources[path.split('/').at(-1)] ?? [] })));
      res.emit('end');
    };
    return req;
  });
  t.mock.method(dtls, 'createSocket', () => {
    const stream = new EventEmitter();
    stream.close = () => stream.emit('close');
    stream.send = packet => peer.packets.push(packet);
    Promise.resolve().then(() => stream.emit('connected'));
    return stream;
  });
  return peer;
}

test('Hue streams 16-bit colour from fresh bridge channels and serializes reconfiguration', async t => {
  const peer = clip(t);
  const { call } = await startApi(t);
  const { transmitConfig } = await import('../../src/server/output.ts');
  configureBridges([bridge]);
  const { body } = await call('GET', '/api/hue/one/lamps');
  assert.deepEqual(body.channels[1].members, [{ serviceId: 'strip', deviceId: 'd', name: 'Strip',
    segmentIndex: 1, segmentCount: 2, segmentLength: 8, contentOrder: 'reversed' }]);
  const add = () => call('POST', '/api/hue/one/add', { channels: [7] });
  assert.equal((await add()).status, 200);
  assert.equal((await add()).status, 409);
  assert.equal((await call('POST', '/api/hue/one/disconnect', {})).status, 409);
  const session = getSession(bridge.id);
  await session.read();
  peer.area.channels[0].channel_id = 4;
  session.noteArmed(true);
  assert.equal(transmitConfig().hue.lamps.length, 0, 'old mapping is withheld on arm');
  await session.read();
  const [route] = transmitConfig().hue.lamps;
  assert.deepEqual(route.channels, [4, 9]);
  const level = Array(512).fill(0);
  level[route.address - 1 + route.cells[0].channelMap.red] = 127.5;
  level[route.address - 1 + route.cells[1].channelMap.blue] = 255;
  const colours = hueChannelColours([route], () => level.map(Math.round), () => level).get(bridge.id);
  const wire = createHueWire();
  wire.wires.hue(bridge, colours);
  await tick();
  assert.ok(wire.wires.hue(bridge, colours));
  assert.deepEqual([...peer.packets[0].subarray(52)], [4, 128, 0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 255, 255]);

  const gate = Promise.withResolvers();
  peer.release = gate.promise;
  wire.wires.hueClose(bridge, true);
  assert.ok(peer.packets[1].subarray(53, 59).every(value => value === 0));
  assert.ok(peer.packets[1].subarray(60).every(value => value === 0));
  const renamed = { ...bridge, id: 'two' };
  wire.wires.hue(renamed, colours);
  await tick();
  assert.deepEqual(peer.actions, ['start', 'stop']);
  gate.resolve();
  await tick();
  assert.deepEqual(peer.actions, ['start', 'stop', 'start']);
  await wire.closeAll();
});

test('Bridge faults and conflicts report clear reasons armed or disarmed', async t => {
  const peer = clip(t);
  const session = new HueSession(bridge);
  for (const armed of [false, true]) {
    session.noteArmed(armed);
    for (const [status, expected] of [[0, 'unreachable'], [403, 'key-refused'], [200, 'held']]) {
      peer.status = status;
      peer.area.status = 'active';
      peer.area.active_streamer = { rid: 'other' };
      await session.read();
      const { state, reason, fix } = session.liveStatus();
      assert.equal(state, expected);
      assert.match(reason, /Bar/);
      assert.ok(fix);
    }
    const wire = createHueWire();
    wire.wires.hue(bridge, [{ id: 7, r: 1, g: 2, b: 3 }]);
    await tick();
    assert.equal(wire.statuses()[0].fault, 'held');
    await wire.closeAll();
    assert.deepEqual(peer.actions, [], 'never interrupt another owner');
  }
  assert.equal(new HueSession({ ...bridge, username: '' }).liveStatus().state, 'not-set-up');
});

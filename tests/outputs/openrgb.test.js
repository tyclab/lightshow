import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { OpenRgbConnection, buildPacket } from '../../src/server/openrgb.ts';

const u16 = n => Buffer.from([n & 255, n >> 8]);
const u32 = n => Buffer.concat([u16(n), u16(n >> 16)]);
const string = s => Buffer.concat([u16(s.length + 1), Buffer.from(s + '\0')]);

// Protocol 3, two identical keyboards in reverse USB order, one LED each.
function keyboard(location, active) {
  const mode = (name, direct) => Buffer.concat([string(name), u32(direct), u32(direct << 5),
    Buffer.alloc(36), u32(direct), u16(0)]);
  const body = Buffer.concat([u32(5), string('Keys'), ...Array(4).fill(string('')), string(location),
    u16(2), u32(active), mode('Rainbow', 0), mode('Direct', 1), u16(0),
    u16(1), string('Esc'), u32(0), u16(1), u32(0)]);
  return Buffer.concat([u32(body.length + 4), body]);
}

async function peer(t) {
  const log = [], keys = [keyboard('right', 0), keyboard('left', 1)];
  let now = 0;
  const server = createServer(socket => {
    remote.socket = socket;
    t.after(() => socket.destroy());
    let bytes = Buffer.alloc(0);
    socket.on('data', chunk => {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 16) {
        const length = 16 + bytes.readUInt32LE(12);
        if (bytes.length < length) return;
        const device = bytes.readUInt32LE(4), id = bytes.readUInt32LE(8), body = bytes.subarray(16, length);
        bytes = bytes.subarray(length);
        const reply = data => socket.write(buildPacket(device, id, data));
        log.push([id, device]);
        if (id === 40) reply(u32(3));
        if (id === 0) reply(u32(keys.length));
        if (id === 1) remote.describe(device, reply);
        if (id === 1101) log.at(-1).push(body.readUInt32LE(4));
        if (id === 1050) log.at(-1).push(...body.subarray(6, 9));
      }
    });
  });
  const remote = { log, keys, describe: (index, reply) => reply(keys[index]), retry: () => { now += 60_000; } };
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new OpenRgbConnection({ host: '127.0.0.1', port: server.address().port, reconnect: false, clock: () => now });
  t.after(() => { client.end(); server.close(); });
  await client.open();
  return { client, remote };
}

const left = { device: 0, name: 'Keys', location: 'left' };
const right = { device: 1, name: 'Keys', location: 'right' };

test('OpenRGB forces Direct mode on show start and keeps stable device identity', { timeout: 5000 }, async t => {
  const { client, remote } = await peer(t);
  const refs = [left, right];
  for (const ref of refs) client.send(ref, new Uint8Array(3), 1);
  await Promise.all(refs.map(ref => client.prepare(ref)));
  assert.equal(remote.log.filter(([id]) => id === 0).length, 1);
  assert.deepEqual(remote.log.filter(([id]) => id === 1), [[1, 0], [1, 1]]);
  for (let arm = 0; arm < 2; arm++) {
    if (arm) {
      client.rearm();
      await Promise.all(refs.map(ref => client.prepare(ref)));
    }
    client.send(left, Uint8Array.of(9, 0, 0), 1);
    client.send(right, Uint8Array.of(0, 0, 7), 1);
    await client.controllerData(0); // Drain the writes before reading what the peer saw.
    for (const index of [0, 1]) {
      const rows = remote.log.filter(([id, device]) => id >= 1000 && device === index);
      assert.deepEqual(rows.slice(arm * 2), [[1101, index, 1], index ? [1050, 1, 9, 0, 0] : [1050, 0, 0, 0, 7]]);
    }
  }
});

test('OpenRGB tolerates out-of-order replies, dropped replies, and rescans cleanly', { timeout: 5000 }, async t => {
  const { client, remote } = await peer(t);
  let held;
  remote.describe = (i, send) => {
    if (!i) held = send;
    else { send(remote.keys[1]); held(remote.keys[0]); }
  };
  const pair = await Promise.all([client.controllerData(0), client.controllerData(1)]);
  assert.deepEqual(pair.map(data => data.location), ['right', 'left']);

  remote.describe = (i, send) => send(remote.keys[i]);
  await client.prepare(left);
  const missing = { name: 'Sleeping', device: 2 };
  await assert.rejects(client.prepare(missing), { status: 404 });
  remote.retry();
  const pending = Promise.withResolvers();
  remote.describe = (i, send) => i ? send(remote.keys[i]) : pending.resolve(() => send(remote.keys[i]));
  const scan = client.prepare(missing);
  const release = await pending.promise;
  assert.ok(client.send(left, Uint8Array.of(7, 0, 0), 1));
  release();
  await assert.rejects(scan, { status: 404 });
  assert.ok(remote.log.some(([id, index, red]) => id === 1050 && index === 1 && red === 7));

  remote.describe = () => {};
  const closed = once(remote.socket, 'close');
  await assert.rejects(client.controllerData(0, 50), { code: 'ETIMEDOUT' });
  await assert.rejects(client.controllerData(1, 50), /not connected/);
  await closed;
});

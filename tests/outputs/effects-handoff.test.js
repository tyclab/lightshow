import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { OpenRgbConnection, armOpenRgb, buildPacket, closeOpenRgb, sendOpenRgb } from '../../src/server/openrgb.ts';

const u16 = n => Buffer.from([n & 255, n >> 8]);
const u32 = n => Buffer.concat([u16(n), u16(n >> 16)]);
const string = text => Buffer.concat([u16(Buffer.byteLength(text) + 1), Buffer.from(text + '\0')]);
const sized = (...fields) => Buffer.concat([u32(4 + fields.reduce((n, field) => n + field.length, 0)), ...fields]);
const plugin = (name, index) => Buffer.concat([string(name), string(''), string('1.1'), u32(index), u32(2)]);
const other = plugin('OpenRGB Visual Map Plugin', 0);
const plugins = sized(u16(2), other, plugin('OpenRGB Effects Plugin', 1));
const effects = on => Buffer.concat([u32(0), sized(u16(3), string('Wave'), string('Desk'), Buffer.of(0),
  string('Layers'), string('Keys'), Buffer.of(Number(on)), string('Wave'), string('Layer'), Buffer.of(Number(on)))]);
const keyboard = sized(u32(5), ...['Keyboard', '', '', '', '', 'USB'].map(string), u16(1), u32(0),
  string('Direct'), u32(0), u32(32), Buffer.alloc(36), u32(1), u16(0), u16(0), u16(1), string('Key'), u32(0), u16(1), u32(0));

async function peer(t) {
  const log = [], clientSockets = new Set();
  const remote = { log, plugins, index: 1, status: () => effects(true) };
  const server = createServer(socket => {
    remote.socket = socket;
    clientSockets.add(socket);
    socket.on('close', () => clientSockets.delete(socket));
    let bytes = Buffer.alloc(0);
    socket.on('data', chunk => {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 16) {
        const length = 16 + bytes.readUInt32LE(12);
        if (bytes.length < length) return;
        const id = bytes.readUInt32LE(8), index = bytes.readUInt32LE(4), payload = bytes.subarray(16, length);
        bytes = bytes.subarray(length);
        log.push(id);
        const reply = data => socket.write(buildPacket(0, id, data));
        if (id === 40) reply(u32(3));
        if (id === 200) reply(remote.plugins);
        if (id === 201) {
          assert.equal(index, remote.index);
          assert.deepEqual(payload, u32(0), 'only the list operation is allowed');
          const response = remote.status();
          if (response) reply(response);
        }
        if (id === 0) reply(u32(1));
        if (id === 1) reply(keyboard);
        if (id === 1050) remote.rgb = [...payload.subarray(6, 9)];
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const target = { host: '127.0.0.1', port: server.address().port, device: 0, leds: 1, waitForEffects: true };
  t.after(() => {
    closeOpenRgb(target);
    for (const socket of clientSockets) socket.destroy();
    server.close();
  });
  return { target, remote };
}

test('only the managed host waits for all effects to yield and then sends fresh colours', async t => {
  const { target, remote } = await peer(t);
  const send = red => sendOpenRgb(target, Buffer.from([red, 0, 0]));
  assert.equal(send(99), false);
  await t.waitFor(() => assert.ok(remote.log.includes(201)), { timeout: 2000 });
  for (let i = 0; i < 50; i++) assert.equal(send(99), false);
  const otherHost = await peer(t);
  await t.waitFor(() => assert.ok(sendOpenRgb({ ...otherHost.target, waitForEffects: false }, Buffer.alloc(3))), { timeout: 2000 });
  assert.ok(!otherHost.remote.log.includes(200));
  assert.ok(!remote.log.includes(1101) && !remote.log.includes(1050));
  remote.status = () => effects(false);
  await t.waitFor(() => assert.ok(send(42)), { timeout: 3000 });
  await t.waitFor(() => assert.deepEqual(remote.rgb, [42, 0, 0]));
  assert.deepEqual(remote.log.filter(id => id >= 1000), [1101, 1050]);
  assert.equal(remote.log.filter(id => id === 200).length, 1);
  assert.ok(remote.log.filter(id => id === 201).length >= 2);
});

test('default connections skip plugins and a missing Effects plugin allows Direct', async t => {
  for (const waitForEffects of [false, true]) {
    const { target, remote } = await peer(t);
    remote.plugins = sized(u16(1), other);
    const client = new OpenRgbConnection(waitForEffects ? target : { host: target.host, port: target.port });
    t.after(() => client.end());
    await client.prepare(target);
    await t.waitFor(() => assert.ok(remote.log.includes(1101)));
    assert.equal(remote.log.includes(200), waitForEffects);
    assert.ok(!remote.log.includes(201));
  }
});

test('only a current observation that effects resumed settles a retiring output without writing black', async t => {
  const { target, remote } = await peer(t);
  const black = Buffer.alloc(3);
  const retire = () => sendOpenRgb({ ...target, retiring: true }, black);
  remote.status = () => effects(false);
  await t.waitFor(() => assert.ok(sendOpenRgb(target, Buffer.from([1, 2, 3]))), { timeout: 2000 });
  await t.waitFor(() => assert.deepEqual(remote.rgb, [1, 2, 3]));
  remote.status = () => effects(true);
  remote.socket.destroy();
  await t.waitFor(() => assert.equal(sendOpenRgb(target, black), false));
  remote.log.length = 0;
  await t.waitFor(() => assert.ok(retire()), { timeout: 3000 });
  assert.ok(remote.log.includes(201));
  assert.equal(sendOpenRgb(target, black), false);
  remote.status = () => null;
  armOpenRgb();
  assert.equal(retire(), false);
  assert.ok(!remote.log.includes(1101) && !remote.log.includes(1050));
});

test('timeout, malformed reply and disarm during handoff never transfer control', async t => {
  const { target, remote } = await peer(t);
  const client = new OpenRgbConnection({ ...target, requestTimeoutMs: 200, reconnect: false });
  t.after(() => client.end());
  remote.status = () => null;
  await assert.rejects(client.open(), { code: 'ETIMEDOUT' });
  remote.status = () => effects(false).subarray(0, -1);
  await assert.rejects(client.open());
  remote.status = () => effects(true);
  remote.log.length = 0;
  const waiting = assert.rejects(client.prepare(target));
  await t.waitFor(() => assert.ok(remote.log.includes(201)));
  client.end();
  await waiting;
  assert.ok(!remote.log.includes(1101) && !remote.log.includes(1050));
});

test('rearming discards a pending Direct write and a reconnect checks ownership again', async t => {
  const { target, remote } = await peer(t);
  const client = new OpenRgbConnection(target);
  t.after(() => client.end());
  remote.status = () => effects(false);
  await client.open();
  const old = client.prepare(target);
  remote.status = () => effects(true);
  client.rearm();
  await assert.rejects(old, /superseded/);
  await t.waitFor(() => assert.ok(remote.log.filter(id => id === 201).length >= 2));
  assert.equal(client.send(target, Buffer.alloc(3), 1), false);
  assert.ok(!remote.log.includes(1101));
  remote.status = () => effects(false);
  await client.prepare(target);
  await t.waitFor(() => assert.ok(remote.log.includes(1101)));

  remote.socket.destroy();
  await t.waitFor(() => assert.equal(client.ready, false));
  remote.log.length = 0;
  remote.index = 0;
  remote.plugins = sized(u16(1), plugin('OpenRGB Effects Plugin', 0));
  remote.status = () => effects(true);
  const pending = client.open();
  await t.waitFor(() => assert.ok(remote.log.includes(201)));
  assert.ok(!remote.log.includes(1101));
  remote.status = () => effects(false);
  await pending;
  await t.waitFor(() => assert.ok(remote.log.includes(1101)));
});

import { dir, startApi } from '../helpers/api.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { connectRoom } from '../../tools/browser-visuals/room.js';
import { connectCurtain } from '../../tools/browser-visuals/curtain.js';
import { requester } from '../../tools/browser-visuals/request.js';

const { state } = await import('../../src/server/state.ts');
const { setArmed } = await import('../../src/server/output.ts');
const { SettingsStore, settings, DEFAULTS } = await import('../../src/server/settings.ts');
const { getProfile, registerProfile } = await import('../../src/server/profiles.ts');
const { ddpDeviceProfile } = await import('../../src/server/ddp-device.ts');
const { sharedRoomScene } = await import('../../src/server/room-scene-store.ts');
const { renderInput } = await import('../../src/server/engine.ts');
const { createRenderer } = await import('../../src/server/renderer.ts');
const { createUniverseStore } = await import('../../src/server/universes.ts');
const { conductor } = await import('../../src/server/conductor.ts');

function panel(id, columns, rows) {
  const host = '127.0.0.' + id, label = 'Panel ' + id;
  const profile = ddpDeviceProfile({ host, label, columns, rows });
  registerProfile(profile);
  return { id, label, universe: id, address: 1, profileId: profile.id, maxBrightness: 255, output: { protocol: 'ddp', host },
    position: { x: 50, y: 50 }, geometry: { length: 60, angle: 0 } };
}

// Render into memory. No engine sender, network output or physical rig.
function draw() {
  const store = createUniverseStore();
  createRenderer({ profileOf: getProfile }).frame(renderInput(), conductor.now(), performance.now(), store);
  return state.fixtures.map(f => [...store.getBuffer(f.universe).subarray(0, getProfile(f).channelCount)]);
}

function placeSphere(sign = 1) {
  const sphere = [[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]];
  const bent = [[-1, 1, 0], [1, 1, 0], [0, 0, 0], [1, -1, 1], [-1, -1, -1], [0, 0, 1]];
  sharedRoomScene().replace({ version: 1, name: 'Test', bounds: { width: 4, depth: 4, height: 4 },
    bindings: [sphere, bent].flatMap((points, i) => points.map(([x, y, z], unit) => ({
      id: 'light-' + i + '-' + unit, confidence: 'measured', fixtureId: i + 1, unit, position: { x: x * sign, y: y + 2, z },
    }))),
  });
}

test('picture sources and their senders', { timeout: 20000 }, async t => {
  const { url, call, integrations } = await startApi(t, { sockets: true });
  const source = name => call('POST', '/api/picture/source', { source: name });
  const picture = async () => (await call('GET', '/api/picture')).body;
  const inputs = async () => (await call('GET', '/api/pixel-input')).body.inputs;
  const connect = async () => {
    const socket = io(url, { auth: { protocol: 2 }, transports: ['websocket'], reconnection: false });
    t.after(() => socket.close());
    await once(socket, 'snapshot', { signal: AbortSignal.timeout(3000) });
    return socket;
  };
  const panels = [panel(1, 2, 2), panel(2, 3, 2), panel(3, 2, 2)];
  t.beforeEach(() => {
    Object.assign(state, { fixtures: panels, running: true, pattern: 'solid', colorA: 1 });
    settings.update({ picture: { ...DEFAULTS.picture, source: 'visualizer' } });
    setArmed(true);
  });
  t.afterEach(() => setArmed(false));

  await t.test('retired picture source is refused on edit and migrated on load', async () => {
    assert.equal((await source('inspired')).status, 400);
    const file = join(dir, 'legacy.json');
    writeFileSync(file, JSON.stringify({ formatVersion: 1, values: { picture: { source: 'inspired' } } }));
    assert.equal(new SettingsStore(file).load().get('picture.source'), 'effects');
  });

  await t.test('a missing picture darkens the room for Visualizer and only the largest panel for Squid', async () => {
    setArmed(false);
    state.fixtures = [];
    const refused = await source('squid');
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'squid_no_panel');
    state.fixtures = panels;
    assert.equal((await source('squid')).status, 200);
    const [side, largest] = draw();
    assert.ok(side.some(Boolean));
    assert.ok(!largest.some(Boolean));
    assert.equal((await picture()).unmet[0].code, 'loading');
    assert.equal((await source('visualizer')).status, 200);
    assert.ok(!draw().flat().some(Boolean));
    assert.deepEqual((await picture()).unmet.map(item => item.code), ['disarmed', 'no-sender']);
  });

  const socket = await connect(), request = requester(socket, 2000);
  const target = { fixtureId: 2, width: 3, height: 2 };
  await t.test('a room and a panel require an arm and matching grid', async st => {
    setArmed(false);
    const { signature } = await request('picture:units');
    assert.equal((await request('picture:claim', { signature })).code, 'DISARMED');
    assert.equal((await request('pixel-input:claim', target)).code, 'DISARMED');
    setArmed(true);
    assert.equal((await request('pixel-input:claim', { ...target, width: 1 })).code, 'INVALID');
    const profile = getProfile(state.fixtures[1]);
    st.after(() => registerProfile(profile));
    registerProfile({ ...profile, zoned: true });
    assert.equal((await request('pixel-input:claim', target)).code, 'INVALID');
  });

  await t.test('the panel overrides the room feed, both reject other senders and share the grade', async () => {
    const { signature, units } = await request('picture:units');
    const room = await request('picture:claim', { signature });
    const panel = await request('pixel-input:claim', target);
    const stranger = await connect();
    assert.equal((await requester(stranger)('picture:claim', { signature })).code, 'BUSY');
    assert.equal((await requester(stranger)('pixel-input:claim', target)).code, 'BUSY');
    stranger.close();
    const send = data => request('picture:frame', { leaseId: room.leaseId, data });
    const grid = data => request('pixel-input:frame', { fixtureId: 2, leaseId: panel.leaseId, data });
    assert.equal((await send(Buffer.alloc(units * 3 - 1))).code, 'INVALID');
    assert.equal((await grid(Buffer.alloc(19))).code, 'INVALID');
    const data = Buffer.alloc(units * 3, Buffer.from([255, 0, 0]));
    const cells = Buffer.alloc(18, Buffer.from([0, 0, 255]));
    for (const frame of [data, cells]) frame.set([255, 255, 255], 3);
    assert.ok((await send(data)).ok);
    assert.ok((await grid(cells)).ok);
    const status = JSON.stringify([(await picture()).input, await inputs()]);
    assert.doesNotMatch(status, /leaseId|data/);
    const [red, blue] = draw();
    assert.deepEqual(red.slice(0, 3), [255, 0, 0]);
    assert.deepEqual(blue.slice(0, 3), [0, 0, 255]);
    assert.deepEqual(red.slice(3, 6), [255, 255, 255]);
    assert.deepEqual(blue.slice(3, 6), [255, 255, 255]);
    await call('POST', '/api/picture/grade', { enabled: true, whiteLimit: 1, ceiling: 0.4 });
    const [roomOut, panelOut] = draw();
    assert.deepEqual(roomOut.slice(0, 3), [102, 0, 0]);
    assert.deepEqual(panelOut.slice(0, 3), [0, 0, 102]);
    for (const colours of [roomOut, panelOut]) assert.deepEqual(colours.slice(3, 6), [0, 0, 0]);
    await call('POST', '/api/picture/grade', { saturation: 0 });
    for (const colours of draw()) {
      assert.ok(colours[0] > 0);
      assert.equal(new Set(colours.slice(0, 3)).size, 1);
    }
    setArmed(false);
    assert.equal((await picture()).input, null);
    assert.deepEqual(await inputs(), []);
  });

  await t.test('default screen black point is applied before conversion to linear light', async () => {
    const { signature, units } = await request('picture:units');
    const { leaseId } = await request('picture:claim', { signature });
    const data = Buffer.alloc(units * 3);
    data.set([30, 0, 0, 80, 0, 0, 128, 0, 0, 255, 0, 0]);
    assert.ok((await request('picture:frame', { leaseId, data })).ok);
    assert.deepEqual(draw()[0].filter((_, i) => i % 3 === 0), [0, 10, 40, 255]);
    assert.ok((await request('picture:release', { leaseId })).ok);
  });
  await t.test('both helpers release on source change, and room edits refresh sphere samples without a long retry', async st => {
    placeSphere();
    const { state: full } = await request('sync', { live: true });
    assert.ok(full.fixtures && full.profiles);
    const { state: lite } = await request('sync', { live: true, rigRevision: full.rigRevision });
    assert.ok(!lite.fixtures && !lite.profiles && !lite.patterns);
    const tokenFile = join(dir, 'input.key'), nodecgConfig = join(dir, 'client.json');
    writeFileSync(tokenFile, 'local');
    writeFileSync(nodecgConfig, JSON.stringify({ lightshow: { url, tokenFile } }));
    const config = { nodecgConfig, ...target, roomWidth: 16, roomHeight: 16, fps: 44 };
    const pixels = Array.from({ length: 256 }, (_, i) => [48 + (i % 16) * 12, 48 + Math.floor(i / 16) * 12, 0]);
    const room = await connectRoom(config, async () => ({ width: 16, height: 16, data: Buffer.from(pixels.flat()) }), () => ({ ok: true }), () => {});
    st.after(() => room.stop());
    const advance = async feed => {
      const start = feed.pump.frames;
      await st.waitFor(async () => { await feed.pump.step(); assert.ok(feed.pump.frames > start); }, { timeout: 4000 });
    };
    await advance(room);
    const [sphere, bent, flat] = draw();
    for (const cells of [sphere, bent, flat]) {
      const colours = new Set();
      for (let i = 0; i < cells.length; i += 3) colours.add(cells.slice(i, i + 3).join());
      assert.equal(colours.size, cells.length / 3);
      assert.ok(!colours.has('0,0,0'));
    }
    assert.ok(sphere[0] > sphere[3] && sphere[1] > sphere[7]);
    assert.ok(bent[0] < bent[3] && bent[1] < bent[10]);
    placeSphere(-1);
    await advance(room);
    const [moved, wall] = draw();
    assert.ok(moved[0] < moved[3]);
    assert.deepEqual(wall, bent);

    const panel = await connectCurtain(config, async () => ({ width: 3, height: 2, data: Buffer.alloc(18, 255) }), () => ({ ok: true }), () => {});
    st.after(() => panel.stop());
    await advance(panel);
    assert.ok(draw()[1].every(c => c === 255));
    await source('effects');
    assert.equal(renderInput().picture, null);
    await st.waitFor(async () => {
      await Promise.all([room.pump.step(), panel.pump.step()]);
      assert.equal((await picture()).input, null);
      assert.deepEqual(await inputs(), []);
    });
  });

  await t.test('leases cap frame rate and expire two seconds after the last accepted frame', async st => {
    let now = performance.now();
    st.mock.method(performance, 'now', () => now);
    const { signature, units } = await request('picture:units');
    for (const [prefix, args, data] of [['picture', { signature }, Buffer.alloc(units * 3)], ['pixel-input', target, Buffer.alloc(18)]]) {
      const { leaseId, maxFps } = await request(prefix + ':claim', args);
      assert.equal(maxFps, 60);
      const send = () => request(prefix + ':frame', { leaseId, data, ...(args.fixtureId && { fixtureId: args.fixtureId }) });
      assert.ok((await send()).ok);
      assert.equal((await send()).code, 'RATE_LIMIT');
      now += 1999;
      assert.ok((await send()).ok);
      now += 2000;
      assert.equal((await send()).code, 'NO_LEASE');
    }
  });

  await t.test('a flood across both feeds disconnects the sender', async st => {
    st.mock.method(performance, 'now', () => 10000);
    const client = await connect();
    const gone = once(client, 'disconnect', { signal: AbortSignal.timeout(3000) });
    let refused;
    for (let i = 0; i < 160; i++) {
      client.emit(i % 2 ? 'picture:claim' : 'pixel-input:claim', {}, answer => { refused = answer.code; });
    }
    assert.equal((await gone)[0], 'io server disconnect');
    assert.equal(refused, 'RATE_LIMIT');
  });

  await t.test('a subscriber receives PCM and relinquishes audio and both leases on disconnect', async () => {
    const { signature } = await request('picture:units');
    assert.ok((await request('picture:claim', { signature })).ok);
    assert.ok((await request('pixel-input:claim', target)).ok);
    const data = Buffer.from([0, 0, 0, 128, 255, 127]);
    socket.emit('subscribe', 'samples');
    await request('picture:units');
    const sample = once(socket, 'samples', { signal: AbortSignal.timeout(3000) });
    integrations.samples.push({ stream: 7, end: 3, rate: 22050, data, at: 20 });
    const [packet, ack] = await sample;
    assert.deepEqual(packet, { g: 7, end: 3, rate: 22050, data, at: 20 });
    ack();
    socket.close();
    await t.waitFor(async () => {
      assert.equal(integrations.samples.subscribers, 0);
      assert.equal((await picture()).input, null);
      assert.deepEqual(await inputs(), []);
    });
  });
});

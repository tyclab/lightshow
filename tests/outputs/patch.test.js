import { startApi } from '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';

test('Fixture and profile edits', async t => {
  const { readInfo, readSegments } = await import('../../src/server/wled.ts');
  const { state } = await import('../../src/server/state.ts');
  const { snapshotShow, applyShow } = await import('../../src/server/show-store.ts');
  const original = snapshotShow();
  const { checkPatch } = await import('../../src/server/preflight.ts');
  const { createWledWatch, wledBoards } = await import('../../src/server/wled-watch.ts');
  let matrix = { w: 4, h: 2 };
  const host = '127.0.0.1';
  const wled = {
    info: async address => readInfo({ name: 'Board', leds: { count: 8, matrix } }, address),
    segments: async (_, info) => readSegments({ seg: [{ start: 0, stop: 5 }, { start: 4, stop: 8 }] }, info),
  };
  const device = { index: 0, name: 'Monitor', leds: 8 };
  const { call } = await startApi(t, { wled, openrgb: { discover: async () => [device] } });
  async function post(path, body, expected = 200) {
    const reply = await call('POST', '/api/' + path, body);
    assert.equal(reply.status, expected, reply.body.error ?? path);
    return reply.body;
  }

  await t.test('Patching enforces device conflicts and 64-universe bounds while allowing >4,096 rig cells', async () => {
    const [first, ...others] = state.fixtures;
    for (const f of others) assert.equal((await call('DELETE', '/api/fixtures/' + f.id)).status, 200);
    assert.equal((await call('DELETE', '/api/fixtures/' + first.id)).status, 400);
    await post('fixtures', { address: first.address, universe: first.universe });
    assert.equal(checkPatch().status, 'fail');
    assert.match(checkPatch().detail, /overlap/);

    const profile = { id: 'pixels', name: 'Pixels', cells: 170, order: 'RGB', firstChannel: 1 };
    await post('profiles/bar', profile);
    const add = { profileId: profile.id, address: 1 };
    for (const universe of [1, 26, 51]) await post('fixtures', { ...add, universe });
    assert.equal((await call('DELETE', '/api/profiles/pixels')).status, 400);
    // Each of the three bars would span 25 separate universes at 4096 pixels.
    assert.match((await post('profiles/bar', { ...profile, cells: 4096 }, 400)).error, /64 universes/);
    await post('profiles/bar', { ...profile, id: 'long', cells: 171 });
    assert.match((await post('fixtures', { profileId: 'long', count: 31, universe: 100 }, 400)).error, /64 universes/);
    await post('profiles/bar', { ...profile, cells: 4097 }, 400);
    const large = await post('fixtures', { ...add, count: 25, universe: 100 });
    assert.equal(large.fixtures.length, 25); // 4250 cells beyond the original patch

    assert.match((await post('wled/add', { host, segments: true }, 400)).error, /both drive LEDs/);
    const screen = (await post('openrgb/add', { host })).fixtures[0];
    await post('openrgb/add', { host, devices: [0] }, 409);
    Object.assign(device, { name: 'Mouse', leds: 2 });
    const mouse = (await post('openrgb/add', { host })).fixtures[0];
    assert.notEqual(screen.profileId, mouse.profileId);
    const { profiles } = (await call('GET', '/api/state')).body;
    assert.equal(profiles[screen.profileId].cells.length, 8);
    assert.equal(profiles[mouse.profileId].cells.length, 2);
  });

  await t.test('WLED refresh guards grid-dimension changes and skips generic DDP watches', async () => {
    applyShow(original);
    await post('ddp/add', { host: '127.0.0.2', columns: 4, rows: 2 });
    const { fixture } = await post('wled/add', { host });
    matrix = { w: 2, h: 4 };
    const refresh = { fixtureId: fixture.id };
    const change = await post('wled/refresh', refresh);
    assert.equal(change.applied, false);
    assert.deepEqual(change.cells, { before: 8, after: 8 });
    assert.deepEqual(change.grid, { before: { columns: 4, rows: 2 }, after: { columns: 2, rows: 4 } });
    await post('wled/refresh', { ...refresh, confirm: { cells: 8, grid: change.grid.before } }, 409);
    assert.ok((await post('wled/refresh', { ...refresh, confirm: { cells: 8, grid: change.grid.after } })).applied);
    const polls = [];
    const watch = createWledWatch({ boards: () => wledBoards(state.fixtures), armed: () => true,
      fetchImpl: async url => {
        polls.push(url);
        return Response.json({ state: { lor: 1 }, info: { live: true } });
      } });
    await watch.tick();
    assert.deepEqual(polls, ['http://' + host + '/json/si']);
    assert.equal(watch.status()[0].status, 'override');
  });
});

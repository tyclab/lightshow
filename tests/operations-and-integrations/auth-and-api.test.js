import { startApi } from '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { configError, sourceMapsForLoopback } from '../../src/server/auth.ts';

test('HTTP and Socket.IO authenticate direct and proxy clients independently of Host and Origin checks', async t => {
  const token = randomUUID();
  const { call, url } = await startApi(t, { token });
  const auth = { 'X-Lightshow-Token': token };
  const proxy = { ...auth, Origin: 'https://show.example', 'X-Forwarded-Host': 'show.example, gateway.example' };
  const get = async (headers, suffix = '') => (await call('GET', '/api/state/live' + suffix, undefined, headers)).status;
  assert.equal(await get(proxy), 200);
  assert.equal(await get({}, '?token=' + token), 200);
  assert.equal(await get({}), 401);
  assert.equal(await get({ 'X-Lightshow-Token': randomUUID() }), 401);
  assert.equal(await get({ ...proxy, Host: 'untrusted.example' }), 403);
  assert.equal(await get({ ...proxy, Origin: 'https://gateway.example' }), 403);

  async function connect(options) {
    const socket = io(url, { ...options, transports: ['websocket'], reconnection: false, forceNew: true });
    try {
      return await new Promise(resolve => {
        socket.once('connect', () => resolve('connected'));
        socket.once('connect_error', err => resolve(err.data?.code ?? err.description?.message ?? err.message));
      });
    } finally { socket.close(); }
  }
  assert.equal(await connect({ extraHeaders: proxy }), 'connected');
  assert.equal(await connect({ auth: { token } }), 'connected');
  assert.equal(await connect({ query: { token } }), 'connected');
  assert.equal(await connect({}), 'unauthorized');
  assert.equal(await connect({ auth: { token: randomUUID() } }), 'unauthorized');
  assert.match(await connect({ extraHeaders: { ...auth, Origin: 'https://elsewhere.example' } }), /40[03]/);
});

test('public listeners require a token, source maps stay local, and live input accepts only interpreters', async () => {
  const { settings } = await import('../../src/server/settings.ts');
  const server = { host: '0.0.0.0', token: '' };
  assert.ok(configError(server));
  assert.throws(() => settings.update({ server }), /token/i);
  assert.throws(() => settings.update({ live: { pythonPath: '/opt/bin/other' } }));
  settings.update({ live: { pythonPath: '/opt/bin/python3' } });
  function status(remoteAddress) {
    let code;
    sourceMapsForLoopback({ path: '/app.js.map', socket: { remoteAddress } },
      { status(n) { code = n; return this; }, end() {} }, () => { code = 200; });
    return code;
  }
  assert.equal(status('127.0.0.1'), 200);
  assert.equal(status('192.0.2.1'), 404);
});

test('automation can build a deck and poll the resulting live state without the rig payload', async t => {
  const { call } = await startApi(t);
  async function api(path, method = 'GET', data) {
    const { status, body } = await call(method, '/api/' + path, data);
    assert.equal(status, 200, method + ' ' + path);
    return body;
  }
  const { builtin, user, palettes } = await api('effects');
  const party = [...builtin, ...user].filter(p => p.party);
  const looks = [...palettes.builtin, ...palettes.user].map(p => p.id);
  assert.ok(party.length && looks.length);
  assert.equal(new Set(looks).size, looks.length);
  for (const id of [...party.map(p => p.id), ...looks]) assert.match(id, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  const { layout } = (await api('state')).pads;
  assert.deepEqual(layout.map(p => [p.bank, p.slot]).sort(),
    Array.from({ length: 16 }, (_, i) => [Math.floor(i / 8), i % 8]));
  const buttons = layout.filter(p => p.label === 'Blinder');
  assert.equal(buttons.length, 1);
  const [pad] = buttons;
  assert.notEqual(pad.launch, 'loop');
  assert.notEqual(pad.content.kind, 'strobe');

  await api('pattern/' + party[0].id, 'POST');
  await api('master/133', 'POST');
  await api('palette-override', 'PUT', { paletteId: looks[0] });
  const live = await api('state/live');
  assert.equal(live.masterDimmer, 133);
  assert.equal(live.pattern, party[0].id);
  assert.ok(live.paletteOverride.length);
  assert.equal(live.armed, false);
  assert.equal(live.safety.photosensitivityAcknowledged, true);
  assert.ok(live.clock.source && live.clock.bpm > 0);
  assert.ok(live.picture.source && 'unmet' in live.picture);
  for (const key of ['bpm', 'palette', 'masterBlackout', 'running', 'energyOverride', 'tempoMode', 'voices', 'hue', 'wled']) {
    assert.ok(key in live, key);
  }
  for (const key of ['fixtures', 'profiles', 'patterns', 'builtinPalettes', 'dmxSnapshot']) assert.ok(!(key in live), key);
  await api('palette-override', 'DELETE');
  assert.equal((await api('state/live')).paletteOverride, null);
  assert.ok((await api(`pads/${pad.bank}/${pad.slot}/once?ms=500`, 'POST')).id);
  assert.equal((await api('strobe/burst/500', 'POST')).mode, 'once');
  assert.equal((await api('strobe/off', 'POST')).active, null);
});

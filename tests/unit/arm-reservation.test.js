// Every arm waits for Home Assistant's reservation of the lamps (operator, 2026-12-17: "Wait for HA").
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createReservations, reservations } from '../../src/server/arm-reservation.ts';
import { installControlRuntime, sendControl } from './control-runtime-helpers.js';
import { createApplier } from '../../src/server/apply.ts';
import { isArmed } from '../../src/server/armed.ts';
import { control } from '../../src/server/control.ts';
import { buffer } from '../../src/server/log.ts';
import * as output from '../../src/server/output.ts';
import { attachRoutes } from '../../src/server/routes.ts';
import { schema, settings } from '../../src/server/settings.ts';
import { showStore } from '../../src/server/show-store.ts';
import { state } from '../../src/server/state.ts';

showStore.scheduleSave = () => {};

const TOKEN = 'ha-secret-token';
const HA = 'http://ha.test:8123';
const RESERVATIONS = [{ source: 'stream_a', address: 'set_a', darken: 'set_b', keep: true }, { source: 'stream_b', address: 'set_c' }];
const configured = (extra = {}) => ({ url: `${HA}/`, token: TOKEN, reservations: RESERVATIONS, ...extra });

const reserved = (body) => ({ result: 'reserved', id: `r-${body.source}` });
const answered = (body) => ({ result: body.armed ? 'armed' : 'released' });

/** Home Assistant's light engine as its REST API answers; `answer` may return a Response, or throw as fetch does. */
function fakeHa(answer = (service, body) => (service === 'reserve' ? reserved(body) : answered(body))) {
  const calls = [];
  const fetch = async (url, init) => {
    const at = new URL(url);
    const body = JSON.parse(init.body);
    const service = at.pathname.split('/').pop();
    calls.push({ service, path: at.pathname, query: at.search, auth: init.headers.Authorization, body });
    const out = await answer(service, body, init);
    if (out instanceof Response) return out;
    return Response.json({ changed_states: [], service_response: out });
  };
  return { calls, fetch, of: (service) => calls.filter((c) => c.service === service) };
}

let ids = 0;
const make = (config, fetch, extra = {}) => createReservations({
  config: () => config, session: () => 'session-1', fetch, newId: () => `arm-${++ids}`, ...extra,
});
const refusedFor = (pattern) => (err) => err.status === 409 && pattern.test(err.message) && /The outputs stay disarmed\.$/.test(err.message)
  && !err.message.includes(TOKEN);
const unreachable = () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) }); };

test('without Home Assistant\'s address an arm asks nothing', async () => {
  const ha = fakeHa();
  const r = make({ url: '', token: TOKEN, reservations: RESERVATIONS }, ha.fetch);
  assert.equal(await r.reserve(), null);
  await r.ended();
  assert.deepEqual(ha.calls, []);
});

test('an arm reserves each configured reservation, then says the stream runs and, at the disarm, that it stopped', async () => {
  const ha = fakeHa();
  const r = make(configured(), ha.fetch);
  const arm = await r.reserve();
  assert.equal(arm.session, 'session-1');
  assert.deepEqual(ha.calls.map((c) => [c.service, c.path, c.query, c.auth]), [
    ['reserve', '/api/services/tyc_lightdesk/reserve', '?return_response', `Bearer ${TOKEN}`],
    ['reserve', '/api/services/tyc_lightdesk/reserve', '?return_response', `Bearer ${TOKEN}`],
  ]);
  assert.deepEqual(ha.calls.map((c) => c.body), [
    { source: 'stream_a', address: 'set_a', darken: 'set_b', keep: true, session: 'session-1', arm: arm.id },
    { source: 'stream_b', address: 'set_c', session: 'session-1', arm: arm.id },
  ], 'what a reservation leaves out is not sent');

  await r.running(arm);
  await r.ended();
  await r.ended();
  assert.deepEqual(ha.of('released').map((c) => [c.body.source, c.body.session, c.body.arm, c.body.armed]), [
    ['stream_a', 'session-1', arm.id, true], ['stream_b', 'session-1', arm.id, true],
    ['stream_a', 'session-1', arm.id, false], ['stream_b', 'session-1', arm.id, false],
  ], 'one answer each; a second disarm has nothing to say');

  const next = await r.reserve();
  assert.notEqual(next.id, arm.id, 'each arm has its own id, in the same session');
});

test('Home Assistant down or silent: no arm, and the reason', async () => {
  const down = make(configured(), fakeHa(unreachable).fetch);
  await assert.rejects(down.reserve(), refusedFor(/^Not armed: Home Assistant did not answer the reservation of stream_a: unreachable \(ECONNREFUSED\)/));

  const silent = fakeHa((_service, _body, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  }));
  await assert.rejects(make(configured(), silent.fetch, { timeoutMs: 20 }).reserve(),
    refusedFor(/did not answer the reservation of stream_a: no answer within 0\.02 s/));
});

test('a refusal: no arm, in Home Assistant\'s words, and the lamps it already reserved come back', async () => {
  const ha = fakeHa((service, body) => {
    if (service === 'released') return answered(body);
    if (body.source === 'stream_a') return reserved(body);
    return Response.json({ message: 'Reservation refused: \'stream_b\' is no source' }, { status: 400 });
  });
  const r = make(configured(), ha.fetch);
  await assert.rejects(r.reserve(), refusedFor(/refused the reservation of stream_b: Reservation refused: 'stream_b' is no source \(HTTP 400\)/));
  await r.ended();
  assert.deepEqual(ha.calls.map((c) => [c.service, c.body.source, c.body.armed]), [
    ['reserve', 'stream_a', undefined], ['reserve', 'stream_b', undefined],
    ['released', 'stream_a', false], ['released', 'stream_b', false],
  ]);
});

test('an answer that is not "reserved", or a token Home Assistant does not take, is no reservation', async () => {
  await assert.rejects(make(configured(), fakeHa((s, b) => (s === 'reserve' ? { result: 'nothing' } : answered(b))).fetch).reserve(),
    refusedFor(/did not reserve the lamps of stream_a: it answered \{"result":"nothing"\}/));
  await assert.rejects(make(configured(), fakeHa(() => new Response('401: Unauthorized', { status: 401 })).fetch).reserve(),
    refusedFor(/refused the reservation of stream_a: 401: Unauthorized \(HTTP 401\)/));
});

test('an address without its token or without a reservation is said, and nothing is asked', async () => {
  const ha = fakeHa();
  await assert.rejects(make(configured({ token: '' }), ha.fetch).reserve(), refusedFor(/without its access token \(homeAssistant\.token\)/));
  await assert.rejects(make(configured({ reservations: [] }), ha.fetch).reserve(), refusedFor(/without a reservation to ask/));
  assert.deepEqual(ha.calls, []);
});

test('a Disarm while Home Assistant reserves: its late answer arms nothing, and the lamps come back', async () => {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const ha = fakeHa(async (service, body) => {
    if (service === 'reserve') { await gate; return reserved(body); }
    return answered(body);
  });
  const r = make(configured(), ha.fetch);
  const waiting = r.reserve();
  const disarmed = r.ended();
  open();
  await disarmed;
  await assert.rejects(waiting, refusedFor(/a Disarm or a newer Arm came while Home Assistant reserved the lamps/));
  await r.ended();
  assert.deepEqual(ha.calls.map((c) => [c.service, c.body.source, c.body.armed]), [
    ['reserve', 'stream_a', undefined], ['reserve', 'stream_b', undefined],
    ['released', 'stream_a', false], ['released', 'stream_b', false],
  ], 'the answer goes after the late reservation, never before it');
});

test('a newer Arm while one waits: the older one is dropped, the newer one arms', async () => {
  const ha = fakeHa();
  const r = make(configured(), ha.fetch);
  const older = r.reserve();
  const newer = r.reserve();
  await assert.rejects(older, refusedFor(/a Disarm or a newer Arm came/));
  const arm = await newer;
  await r.ended();
  const first = ha.calls[0].body.arm;
  assert.notEqual(first, arm.id);
  assert.deepEqual(ha.of('released').filter((c) => c.body.arm === first).map((c) => c.body.armed), [false, false]);
});

test('an answer that does not reach Home Assistant is logged without the token and holds up no disarm', async () => {
  const mark = buffer.last;
  const ha = fakeHa((service, body) => (service === 'reserve' ? reserved(body) : unreachable()));
  const r = make(configured(), ha.fetch);
  const arm = await r.reserve();
  await r.running(arm);
  await r.ended();
  const lines = buffer.since(mark).filter((e) => e.component === 'reservations');
  assert.equal(lines.filter((e) => /did not reach Home Assistant: unreachable \(ECONNREFUSED\)/.test(e.msg)).length, 4, JSON.stringify(lines));
  assert.doesNotMatch(JSON.stringify(lines), new RegExp(TOKEN));
});

test('the settings take Home Assistant\'s address, token and reservations; the defaults ask nothing', () => {
  const group = schema.shape.homeAssistant;
  assert.equal(group.safeParse(configured()).success, true);
  for (const bad of [{ url: 'ha.test' }, { reservations: [{ source: 'x' }] }, { reservations: [{ source: 'x', address: 'y', extra: 1 }] },
    { reservations: [{ source: '', address: 'y' }] }]) {
    assert.equal(group.safeParse(configured(bad)).success, false, JSON.stringify(bad));
  }
  assert.equal(settings.get('homeAssistant.url'), '', 'another home without Home Assistant arms as before');
});

// ── Through the controls: the page, a remote and Home Assistant's own arm ─────

const subsystems = () => ({ midi: { close() {}, connect() { return true; }, setControlFeedback() {} }, applyPatch() {}, broadcast() {} });

/** The production controls and routes, Home Assistant's REST API faked behind `fetch`. */
async function controls(t, homeAssistant, answer) {
  const saved = { values: settings.all(), artnet: { ...state.artnet }, hue: output.getHueConfig() };
  settings.save = () => {};
  settings.useDefaults();
  settings._values.homeAssistant = homeAssistant;
  const ha = fakeHa(answer);
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => (String(url).startsWith(HA) ? ha.fetch(url, init) : realFetch(url, init)));
  const app = express();
  app.use(express.json());
  const deps = { applier: createApplier(subsystems()), integrations: { broadcast() {} } };
  installControlRuntime(t, deps);
  attachRoutes(app, deps);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    output.setArmed(false);
    await reservations.ended();
    settings._values = saved.values;
    delete settings.save;
    Object.assign(state.artnet, saved.artnet);
    output.configureHue(saved.hue);
  });
  const call = (method, path, body) => realFetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json() }));
  return { ha, call };
}

async function until(check, what) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(check(), what);
}

test('an Arm at the page waits for the reservation in this server\'s session, and every disarm answers', async (t) => {
  const { ha, call } = await controls(t, configured());
  const armed = await sendControl(call, 'arm');
  assert.equal(armed.status, 200, JSON.stringify(armed.body));
  assert.equal(armed.body.control.armed, true);
  assert.deepEqual(ha.of('reserve').map((c) => [c.body.source, c.body.session]), [['stream_a', control.session], ['stream_b', control.session]]);
  await until(() => ha.of('released').length === 2, 'Home Assistant hears that the stream runs');
  assert.deepEqual(ha.of('released').map((c) => c.body.armed), [true, true]);

  assert.equal((await call('POST', '/api/outputs/disarm')).body.armed, false);
  await until(() => ha.of('released').length === 4, 'and that it stopped');
  assert.deepEqual(ha.of('released').slice(2).map((c) => [c.body.arm, c.body.armed]), RESERVATIONS.map(() => [ha.calls[0].body.arm, false]));

  assert.equal((await sendControl(call, 'arm')).body.control.armed, true);
  assert.equal((await sendControl(call, 'arm')).body.control.armed, true);
  assert.equal(ha.of('reserve').length, 4, 'an Arm while armed changes nothing and asks nothing');
  assert.equal((await sendControl(call, 'disarm')).body.control.armed, false, 'the idle disarm and MIDI take this path too');
  await until(() => ha.of('released').length === 8, 'a disarm by the controls answers as well');
});

test('an Arm at the page while Home Assistant does not answer: the outputs stay disarmed, and the page says why', async (t) => {
  const { ha, call } = await controls(t, configured(), unreachable);
  const refused = await sendControl(call, 'arm');
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /^Not armed: Home Assistant did not answer the reservation of stream_a: unreachable \(ECONNREFUSED\)/);
  assert.equal(isArmed(), false);
  assert.equal(settings.get('outputs.armed'), false);
  const held = (await call('GET', '/api/control')).body.control;
  assert.equal(held.fault, refused.body.error, 'the fault the page shows until the next action');
  assert.equal(held.armed, false);
  assert.ok(ha.calls.length > 0);
});

test('a Disarm while an Arm waits for Home Assistant: the late reservation leaves the outputs off', async (t) => {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const { ha, call } = await controls(t, configured(), async (service, body) => {
    if (service === 'reserve') { await gate; return reserved(body); }
    return answered(body);
  });
  const arming = sendControl(call, 'arm');
  await until(() => ha.calls.length === 1, 'the Arm waits for Home Assistant');
  assert.equal((await call('POST', '/api/outputs/disarm')).body.armed, false);
  open();
  const late = await arming;
  assert.equal(late.status, 409);
  assert.match(late.body.error, /a Disarm or a newer Arm came while Home Assistant reserved the lamps/);
  assert.equal(isArmed(), false);
  await until(() => ha.of('released').length === 2, 'the late reservation is answered as stopped');
  assert.deepEqual(ha.of('released').map((c) => c.body.armed), [false, false]);
});

test('without Home Assistant the page arms as before', async (t) => {
  const { ha, call } = await controls(t, { url: '', token: '', reservations: [] });
  assert.equal((await sendControl(call, 'arm')).body.control.armed, true);
  assert.equal((await sendControl(call, 'disarm')).body.control.armed, false);
  assert.deepEqual(ha.calls, []);
});

// One truth per Hue bridge: whether the lightshow can use it and why not, armed or not (src/server/hue-state.ts,
// held per bridge by src/server/hue.ts). Each state is reached here as the server reaches it: the area watch reads
// a fake bridge's CLIP side, and a real streamer on a real wire reports to the main thread's session.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as hue from '../../src/server/hue.ts';
import * as output from '../../src/server/output.ts';   // hands each read area to the patch, as the server does
import { HUE_BRIDGE_STATES } from '../../src/server/hue-state.ts';
import { createHueWire } from '../../src/server/hue-wire.ts';
import { state, getLiveState } from '../../src/server/state.ts';
import { HUE_COLOR_PROFILE_ID } from '../../src/server/profiles.ts';
import { armOutputs, disarmOutputs } from '../helpers/armed.js';
import { AREA, PAIRED, RED, KEY_REFUSED, fakeBridge, fakeDtls, quiet, settle, until, actions } from '../helpers/hue-fakes.js';

// ── The bridge ───────────────────────────────────────────────────────────────
// Its area list as CLIP v2 gives it (the shapes of hue-area-watch.test.js and helpers/hue-fakes.js): the picked
// area, active under this application's id while `streaming`, and a TV area a Sync Box streams while `tv`.
// A start or stop moves `streaming`; `answer` and `put` replace what it says.

const MUSIC = { id: AREA, metadata: { name: 'Lounge area' }, status: 'inactive',
  channels: [0, 1].map((id) => ({ channel_id: id, members: [{ service: { rid: `lamp-${id}`, rtype: 'entertainment' }, index: 0 }] })) };
const TV = { id: 'tv-area', metadata: { name: 'TV Couch' }, status: 'active', active_streamer: { rid: 'sync-box-app-id', rtype: 'auth_v1' } };
const UNAVAILABLE = { status: 503, body: { errors: [{ description: 'unavailable' }] } };
const START = 1_800_000_000_000;

function party(t, { dtls = [10] } = {}) {
  const bridge = { streaming: false, tv: false, identity: PAIRED.applicationId, answer: null, put: null };
  const areas = () => ({ data: [
    bridge.streaming ? { ...MUSIC, status: 'active', active_streamer: { rid: PAIRED.applicationId, rtype: 'auth_v1' } } : MUSIC,
    bridge.tv ? TV : { id: TV.id, metadata: TV.metadata, status: 'inactive' },
  ] });
  bridge.calls = fakeBridge(t, {
    area: (call) => {
      if (bridge.answer) return bridge.answer(call);
      if (call.path === '/auth/v1') return { status: 200, body: {}, headers: bridge.identity ? { 'hue-application-id': bridge.identity } : {} };
      return { status: 200, body: call.path.endsWith('/entertainment_configuration') ? areas() : { data: [] } };
    },
    put: (call) => {
      if (bridge.put) return bridge.put(call);
      bridge.streaming = call.body.action === 'start';
      return { status: 200, body: { data: [{ rid: AREA }], errors: [] } };
    },
  });
  bridge.sockets = fakeDtls(t, dtls);
  return bridge;
}

const seen = new Set();
/** A bridge's entry as every reader gets it; its state counts as covered. */
function entry(id = PAIRED.id) {
  const status = hue.getStatusAll().find((s) => s.id === id);
  seen.add(status.state);
  return status;
}

function fine(status, expected) {
  assert.deepEqual([status.state, status.reason, status.fix], [expected, null, null]);
}

function warns(status, expected, cause, label = PAIRED.label) {
  assert.equal(status.state, expected);
  assert.match(status.reason, /^The show cannot reach /, 'what it means for the lamps');
  assert.ok(status.reason.includes(`Hue bridge "${label}"`), `names the bridge: ${status.reason}`);
  assert.match(status.reason, cause);
  assert.ok(status.fix, 'and what to do about it');
}

/** Disarmed: the bridge as the area watch read it once. */
async function watched(t, setup = () => {}, bridges = [PAIRED]) {
  const lines = quiet(t);
  t.after(() => hue._reset());
  const bridge = party(t);
  bridge.lines = lines;
  setup(bridge);
  hue.configureBridges(bridges);
  await hue.checkAreas();
  return bridge;
}

/** Armed, with a sender as the engine runs it: `frame` hands every bridge the main thread issues one lit channel. */
async function armed(t, { dtls = [10], bridges = [PAIRED], setup = () => {} } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  quiet(t);
  const bridge = party(t, { dtls });
  setup(bridge);
  hue.configureBridges(bridges);
  bridge.wire = createHueWire({ onStatus: hue.applyStreamStatus });
  bridge.frame = () => { for (const config of hue.streamConfigs({ resolve: true })) bridge.wire.wires.hue(config, RED); };
  armOutputs(t);
  t.after(async () => {
    await bridge.wire.closeAll().catch(() => {});
    disarmOutputs();
    hue._reset();
  });
  await settle();
  return bridge;
}

// ── Not in use ───────────────────────────────────────────────────────────────

test('a bridge that is off or not set up is that, never read, and not in the live state', async (t) => {
  const bridge = await watched(t, undefined, [{ ...PAIRED, enabled: false }, { ...PAIRED, id: 'b2', entertainmentId: '' }]);
  fine(entry('b1'), 'off');
  fine(entry('b2'), 'not-set-up');
  assert.deepEqual(bridge.calls, []);
  assert.deepEqual(getLiveState().hue, []);
});

// ── Disarmed: what the area watch reads ──────────────────────────────────────

test('a bridge not read yet is checking, not ready', (t) => {
  quiet(t);
  t.after(() => hue._reset());
  party(t);
  hue.configureBridges([PAIRED]);
  fine(entry(), 'checking');
});

// The watch asks every bridge every 10 s. One paired or switched on between two rounds is not left "checking" until the next.
test('a bridge added while the watch runs is read at once', async (t) => {
  quiet(t);
  t.after(() => hue._reset());
  const bridge = party(t);
  hue.startAreaWatch(60_000);
  await settle();
  assert.deepEqual(bridge.calls, [], 'no bridge yet: nothing to ask');
  hue.configureBridges([PAIRED]);
  await settle();
  fine(entry(), 'ready');
});

test('disarmed, ready is a bridge that answers with the key, still has its area and streams for no other app', async (t) => {
  const bridge = await watched(t);
  fine(entry(), 'ready');
  assert.equal(entry().status, 'idle', 'nothing was started');
  assert.deepEqual(actions(bridge.calls), [], 'read, never written');
  assert.ok(bridge.calls.every((c) => (c.method || 'GET') === 'GET'));
});

test('disarmed, a bridge another app streams to is held: the area and the app are named', async (t) => {
  await watched(t, (bridge) => { bridge.tv = true; });
  const held = entry();
  warns(held, 'held', /another app streams area "TV Couch" on it \(a Sync Box, the Hue app or another controller; app sync-box\)\.$/);
  assert.match(held.fix, /never takes a bridge from another app and joins by itself/);
  assert.deepEqual(held.occupiedBy, { areaId: 'tv-area', area: 'TV Couch', streamer: 'sync-box-app-id' }, 'the holder stays as it was');
  assert.equal(held.status, 'idle', 'disarmed: no stream was tried');
});

test('disarmed, a bridge that does not answer is unreachable', async (t) => {
  await watched(t, (bridge) => { bridge.answer = () => ({ error: new Error(`connect EHOSTUNREACH ${PAIRED.host}:443`) }); });
  warns(entry(), 'unreachable', /the bridge does not answer \(connect EHOSTUNREACH 10\.0\.0\.2:443\)\.$/);
  assert.match(entry().fix, /power.*network.*address/);
  assert.equal(entry().occupiedBy, null, 'an unreadable bridge is not a held one');
});

// Disarmed, nothing else would record it: the log says once when a bridge stops answering and once when it is back.
test('disarmed, a bridge that stops answering and answers again is logged once each way', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const bridge = await watched(t);
  const said = () => bridge.lines.filter((line) => /does not answer|answers again/.test(line));
  assert.deepEqual(said(), []);
  bridge.answer = () => ({ error: new Error(`connect EHOSTUNREACH ${PAIRED.host}:443`) });
  for (const wait of [0, 20_000, 40_000]) {
    t.mock.timers.tick(wait);
    await hue.checkAreas();
  }
  assert.deepEqual(said(), ['[hue] The show cannot reach the lamps of Hue bridge "Lounge": the bridge does not answer (connect EHOSTUNREACH 10.0.0.2:443).']);
  bridge.answer = null;
  t.mock.timers.tick(60_000);
  await hue.checkAreas();
  fine(entry(), 'ready');
  assert.deepEqual(said().slice(1), ['[hue] Lounge: the bridge answers again']);
});

test('disarmed, a bridge that takes the request and never answers is unreachable too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  quiet(t);
  t.after(() => hue._reset());
  const bridge = party(t);
  bridge.answer = () => ({ defer: () => {} });
  hue.configureBridges([PAIRED]);
  const read = hue.checkAreas();
  await settle();
  t.mock.timers.tick(5000);
  await read;
  warns(entry(), 'unreachable', /does not answer \(no complete answer from 10\.0\.0\.2 within 5000ms\)/);
});

// A refused key is told from a silent bridge by its HTTP status, whatever the body is: the bridge's own page, or
// a CLIP error should a bridge send one.
for (const [body, reply] of [
  ['the bridge\'s page', KEY_REFUSED],
  ['a CLIP error', { status: 403, body: { errors: [{ description: 'unauthorized' }] } }],
]) {
  test(`disarmed, a bridge that refuses the key (403 with ${body}) is key-refused, with pairing again as the fix`, async (t) => {
    await watched(t, (bridge) => { bridge.answer = () => reply; });
    warns(entry(), 'key-refused', /the bridge refuses the lightshow's key\.$/);
    assert.match(entry().fix, /Pair the bridge again in Rig → Outputs → Philips Hue/);
  });
}

test('disarmed, a bridge that answers with an error of its own is bridge-error, in its words', async (t) => {
  await watched(t, (bridge) => { bridge.answer = () => UNAVAILABLE; });
  warns(entry(), 'bridge-error', /the bridge answered with an error \(unavailable\)\.$/);
});

test('disarmed, a bridge that lost the picked area is area-missing', async (t) => {
  await watched(t, (bridge) => { bridge.answer = (call) => ({ status: 200, body: call.path.endsWith('/entertainment_configuration') ? { data: [{ ...MUSIC, id: 'another-area' }] } : { data: [] } }); });
  warns(entry(), 'area-missing', /the bridge no longer has the entertainment area picked for it\.$/);
  assert.match(entry().fix, /Pick the area again/);
  assert.equal(entry().status, 'idle', 'disarmed: no stream failed');
});

test('a lamp whose members the area no longer has on one channel is named, the others are not', async (t) => {
  const fixtures = state.fixtures;
  t.after(() => { state.fixtures = fixtures; });
  const lamp = (id, label, serviceId) => ({ id, label, address: 1, universe: 60000 + id, profileId: HUE_COLOR_PROFILE_ID, maxBrightness: 255, override: null,
    output: { protocol: 'hue', bridge: PAIRED.id, channels: [id - 90], members: [[{ serviceId, segmentIndex: 0 }]] } });
  state.fixtures = [lamp(90, 'Sofa light', 'lamp-0'), lamp(91, 'Tube', 'lamp-regrouped')];
  await watched(t);
  const regrouped = entry();
  assert.equal(regrouped.state, 'lamps-unresolved');
  assert.equal(regrouped.reason, 'The show cannot reach "Tube" on Hue bridge "Lounge": the area was regrouped in the Hue app.');
  assert.match(regrouped.fix, /Remove those lamps and add them again/);
  // Patched again for what the area has now, it resolves when the patch is next followed (every frame's outputs).
  state.fixtures = [lamp(90, 'Sofa light', 'lamp-0'), lamp(91, 'Tube', 'lamp-1')];
  output.transmitConfig();
  fine(entry(), 'ready');
});

// ── Armed: what the stream reports ───────────────────────────────────────────

test('armed, a bridge is connecting until the handshake completes, then streaming', async (t) => {
  const bridge = await armed(t, { dtls: [50] });
  fine(entry(), 'ready');
  bridge.frame();
  await settle();
  fine(entry(), 'connecting');
  await until(t, () => entry().status === 'streaming', 1000);
  fine(entry(), 'streaming');
});

test('armed, a bridge that starts the session and answers no handshake is handshake-failed', async (t) => {
  const bridge = await armed(t, { dtls: [] });
  bridge.frame();
  await until(t, () => entry().status === 'failed', 10_000);
  warns(entry(), 'handshake-failed', /the bridge did not complete the stream handshake \(.*timed out.*\)\.$/);
  assert.match(entry().fix, /tries again by itself.*UDP port 2100/);
});

test('armed, a stream the bridge closes is stream-lost', async (t) => {
  const bridge = await armed(t);
  bridge.frame();
  await until(t, () => entry().status === 'streaming', 1000);
  bridge.sockets[0].emit('close');
  await settle();
  warns(entry(), 'stream-lost', /the stream to the bridge was lost \(the bridge closed the stream\)\.$/);
});

test('armed, a bridge that refuses the start is bridge-error, in its words', async (t) => {
  const bridge = await armed(t, { setup: (b) => {
    b.put = (call) => (call.body.action === 'start' ? { status: 503, body: { errors: [{ description: 'bridge busy' }] } } : { status: 200, body: { data: [] } });
  } });
  bridge.frame();
  await until(t, () => entry().status === 'failed', 1000);
  warns(entry(), 'bridge-error', /the bridge answered with an error \(bridge busy\)\.$/);
});

test('armed, a bridge that does not say which application the key is for is identity-unknown', async (t) => {
  const bridge = await armed(t, { bridges: [{ ...PAIRED, applicationId: '' }], setup: (b) => { b.identity = null; } });
  bridge.frame();
  await settle();
  warns(entry(), 'identity-unknown', /the lightshow's application identity on the bridge could not be verified\.$/);
  assert.deepEqual(actions(bridge.calls), [], 'nothing is started without it');
});

test('armed, a second entry for a bridge that already streams is duplicate-host', async (t) => {
  const bridge = await armed(t, { bridges: [PAIRED, { ...PAIRED, id: 'b2', label: 'Twin' }] });
  bridge.frame();
  await until(t, () => entry('b1').status === 'streaming' && entry('b2').status === 'failed', 1000);
  fine(entry('b1'), 'streaming');
  warns(entry('b2'), 'duplicate-host', /another entry with the same address already streams to this bridge\.$/, 'Twin');
  assert.deepEqual(actions(bridge.calls), ['start'], 'one session');
});

test('a session the bridge would not stop is said, armed or not, until the bridge shows it gone', async (t) => {
  const bridge = await armed(t);
  bridge.frame();
  await until(t, () => entry().status === 'streaming', 1000);
  bridge.put = () => UNAVAILABLE;
  assert.equal(await bridge.wire.closeAll(), false);
  await settle();
  warns(entry(), 'release-failed', /the lightshow's last session on the bridge could not be released \(.*unavailable\)\.$/);
  disarmOutputs();
  assert.equal(entry().state, 'release-failed', 'disarmed as well');
  // The bridge still shows this application's session: the release is still owed.
  await hue.checkAreas();
  assert.equal(entry().state, 'release-failed');
  // The bridge ended the session by itself: nothing is owed, and nothing was written to find that out.
  bridge.streaming = false;
  await hue.checkAreas();
  fine(entry(), 'ready');
  assert.deepEqual(actions(bridge.calls), ['start', 'stop']);
});

// ── Held while armed, and the join once the other app lets go ───────────────

test('armed, a held bridge is joined when the watch next reads it free, without waiting for the retry timer', async (t) => {
  const bridge = await armed(t, { setup: (b) => { b.tv = true; } });
  // Refused three times: the stream's next try is 8 s away, and that wait doubles up to 60 s.
  for (const wait of [0, 2000, 4000]) {
    t.mock.timers.tick(wait);
    bridge.frame();
    await settle();
  }
  const held = entry();
  warns(held, 'held', /another app streams area "TV Couch" on it/);
  assert.equal(held.status, 'failed', 'the stream was refused');
  assert.deepEqual(actions(bridge.calls), [], 'the other app\'s stream is never started over or stopped');
  const asked = bridge.calls.length;
  bridge.frame();
  await settle();
  assert.equal(bridge.calls.length, asked, 'inside the wait a frame asks the bridge nothing');

  bridge.tv = false;         // the other app lets go
  await hue.checkAreas();    // the watch's next read
  fine(entry(), 'connecting');
  assert.equal(entry().occupiedBy, null);
  bridge.frame();            // the next frame: no time has passed
  await until(t, () => entry().status === 'streaming', 100);
  fine(entry(), 'streaming');
  assert.deepEqual(actions(bridge.calls), ['start']);
});

test('disarmed, the watch seeing a bridge free starts nothing', async (t) => {
  const bridge = await watched(t, (b) => { b.tv = true; });
  bridge.tv = false;
  await hue.checkAreas();
  fine(entry(), 'ready');
  assert.deepEqual(actions(bridge.calls), []);
});

// ── What the page and Home Assistant read ────────────────────────────────────

test('the live state carries each on, set-up bridge with its state, reason and fix beside the fields it had', async (t) => {
  await watched(t, (bridge) => { bridge.tv = true; }, [PAIRED, { ...PAIRED, id: 'b2', label: 'Off', enabled: false }]);
  const live = getLiveState().hue;
  assert.deepEqual(live.map((b) => b.id), ['b1']);
  assert.deepEqual(Object.keys(live[0]), ['id', 'label', 'status', 'occupiedBy', 'problem', 'state', 'reason', 'fix']);
  assert.deepEqual([live[0].status, live[0].state, live[0].occupiedBy.area], ['idle', 'held', 'TV Couch']);
  assert.match(live[0].problem, /^Hue bridge "Lounge": area "TV Couch" is streaming from another app/, 'the sentence it had while held');
  const status = entry();
  assert.deepEqual([live[0].reason, live[0].fix], [status.reason, status.fix], 'one sentence for every reader');
  assert.equal(JSON.stringify(getLiveState().hue), JSON.stringify(live), 'nothing in it moves while the state lasts');
});

test('every state a bridge can be in is reached above', () => {
  assert.deepEqual(HUE_BRIDGE_STATES.filter((id) => !seen.has(id)), []);
});

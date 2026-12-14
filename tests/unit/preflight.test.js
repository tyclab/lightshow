import test from 'node:test';
import assert from 'node:assert';

import { state, placeAddresslessFixtures } from '../../src/server/state.ts';
import * as output from '../../src/server/output.ts';
import {
  checkPatch, checkHardware, checkSacn, checkHue, checkAccess, checkMidi, checkArtnet, checkLiveInput, STATUSES,
} from '../../src/server/preflight.ts';
import { buildArtPoll, parseArtPollReply } from '../../src/server/artnet.ts';
import { settings } from '../../src/server/settings.ts';

// ── Art-Net discovery packets ───────────────────────────────────────────────

test('ArtPoll is a well-formed 14-byte packet', () => {
  const p = buildArtPoll();

  assert.strictEqual(p.length, 14);
  assert.strictEqual(p.subarray(0, 8).toString('ascii'), 'Art-Net\0');
  assert.strictEqual(p.readUInt16LE(8), 0x2000, 'OpPoll');
  assert.strictEqual(p.readUInt16BE(10), 14, 'protocol version');
  // Bit 1 of TalkToMe means "keep sending me updates", which would leave nodes
  // chattering at us long after the check finished.
  assert.strictEqual(p[12] & 0x02, 0, 'we do not ask for unsolicited replies');
});

/** An ArtPollReply, as a node would send it: `outputs` are its output ports' SwOut nibbles. */
function fakeReply({
  ip = [192, 168, 1, 50], net = 0, sub = 0, outputs = [3], shortName = 'DMX-1', longName = 'Node One', bindIndex = 1,
} = {}) {
  const buf = Buffer.alloc(239);
  buf.write('Art-Net\0', 0, 'ascii');
  buf.writeUInt16LE(0x2100, 8);
  ip.forEach((octet, i) => { buf[10 + i] = octet; });
  buf.writeUInt16LE(6454, 14);
  buf[18] = net;
  buf[19] = sub;
  buf.write(shortName, 26, 18, 'latin1');
  buf.write(longName, 44, 64, 'latin1');
  buf.writeUInt16BE(outputs.length, 172);
  outputs.forEach((swOut, i) => {
    buf[174 + i] = 0x80;                 // this port outputs DMX from the network
    buf[190 + i] = swOut;
  });
  [0x00, 0x11, 0x22, 0x33, 0x44, 0x55].forEach((b, i) => { buf[201 + i] = b; });
  buf[211] = bindIndex;
  return buf;
}

test('an ArtPollReply yields the node identity worth showing an operator', () => {
  const reply = parseArtPollReply(fakeReply());

  assert.strictEqual(reply.address, '192.168.1.50');
  assert.strictEqual(reply.port, 6454);
  assert.strictEqual(reply.shortName, 'DMX-1');
  assert.strictEqual(reply.longName, 'Node One');
  assert.strictEqual(reply.universe, 3);
  assert.deepStrictEqual(reply.outputs, [3]);
  assert.strictEqual(reply.mac, '00:11:22:33:44:55');
  assert.strictEqual(reply.bindIndex, 1);
});

// A port's universe is its port-address: 7 bits of net, 4 of subnet, and 4
// of universe that each port sets for itself. The old reading ran the net and
// subnet bytes together and ignored the port, so a node on subnet 1 was listed
// on universe 1 when it was listening to 16.
test('each output port\'s universe combines the net, the subnet and its own nibble', () => {
  assert.deepStrictEqual(parseArtPollReply(fakeReply({ net: 1, sub: 2, outputs: [0] })).outputs, [256 + 32]);
  assert.deepStrictEqual(parseArtPollReply(fakeReply({ sub: 1, outputs: [0, 1, 2, 3] })).outputs, [16, 17, 18, 19]);
});

test('ports that do not output DMX are not listed', () => {
  const buf = fakeReply({ outputs: [0, 1] });
  buf[175] = 0x40;                       // port 2 is an input
  assert.deepStrictEqual(parseArtPollReply(buf).outputs, [0]);
});

test('anything that is not an ArtPollReply is rejected rather than misread', () => {
  assert.strictEqual(parseArtPollReply(Buffer.alloc(239)), null, 'no Art-Net header');
  assert.strictEqual(parseArtPollReply(buildArtPoll()), null, 'a poll is not a reply');
  assert.strictEqual(parseArtPollReply(Buffer.alloc(10)), null, 'too short');
  assert.strictEqual(parseArtPollReply(null), null);
});

// ── Patch check ─────────────────────────────────────────────────────────────

function withFixtures(fixtures, fn) {
  const original = state.fixtures;
  state.fixtures = fixtures;
  try { return fn(); } finally { state.fixtures = original; }
}

const fixture = (over) => ({
  id: 0, label: 'PAR', address: 1, universe: 0, profileId: 'cameo-root-par-6-12ch', override: null, ...over,
});

test('a clean patch passes', () => {
  const result = withFixtures([
    fixture({ id: 0, address: 1 }),
    fixture({ id: 1, address: 13 }),
  ], checkPatch);

  assert.strictEqual(result.status, STATUSES.OK);
});

test('overlapping addresses on one universe are a failure', () => {
  const result = withFixtures([
    fixture({ id: 0, label: 'A', address: 1 }),
    fixture({ id: 1, label: 'B', address: 5 }),
  ], checkPatch);

  assert.strictEqual(result.status, STATUSES.FAIL);
  assert.ok(result.detail);
});

// The same address on two universes is two different wires, and flagging it
// would make multi-universe rigs unusable.
test('the same address on different universes is not a conflict', () => {
  const result = withFixtures([
    fixture({ id: 0, label: 'A', address: 1, universe: 0 }),
    fixture({ id: 1, label: 'B', address: 1, universe: 1 }),
  ], checkPatch);

  assert.strictEqual(result.status, STATUSES.OK);
});

test('an empty patch is nothing to check, not a passed patch', () => {
  const patch = withFixtures([], checkPatch);
  assert.deepStrictEqual([patch.id, patch.status], ['patch', STATUSES.INFO]);
  assert.match(patch.detail, /^Nothing to check: no fixture is patched\./);
  const hardware = withFixtures([], checkHardware);
  assert.deepStrictEqual([hardware.id, hardware.status], ['hardware-capability', STATUSES.INFO]);
  assert.match(hardware.detail, /^Nothing to check: no fixture is patched\./);
  const one = withFixtures([fixture({ id: 0, address: 1 })], checkHardware);
  assert.ok([STATUSES.OK, STATUSES.WARN].includes(one.status));
  assert.match(one.detail, /^[01] fixtures have limits without measurements/);
});

test('a fixture running past the end of its universe is a failure', () => {
  const result = withFixtures([fixture({ label: 'Tail', address: 510 })], checkPatch);

  assert.strictEqual(result.status, STATUSES.FAIL);
  assert.ok(result.detail);
});

// ── Art-Net check ───────────────────────────────────────────────────────────

async function withRig(fixtures, fn) {
  const original = state.fixtures;
  const enabled = state.artnet.enabled;
  state.fixtures = fixtures;
  state.artnet.enabled = true;
  try { return await fn(); } finally { state.fixtures = original; state.artnet.enabled = enabled; }
}

// Stand-ins that fail the test if the check reaches for the network.
const unreachable = {
  probe: async () => { throw new Error('the check probed'); },
  discover: async () => { throw new Error('the check polled'); },
  discovery: { active: false, pollNow() { throw new Error('the check polled'); }, status: () => ({ nodes: [], error: null }) },
};

test('Art-Net has nothing to check when every fixture goes to its own device', async () => {
  const result = await withRig([
    fixture({ id: 0, label: 'Lamp', output: { protocol: 'hue', bridge: 'b', lamp: '1' } }),
    fixture({ id: 1, label: 'Strip', address: 1, universe: 1, output: { protocol: 'ddp', host: '10.0.0.2' } }),
    fixture({ id: 2, label: 'Keyboard', address: 1, universe: 2, output: { protocol: 'openrgb', host: '10.0.0.3', device: 0, name: 'K', leds: 4 } }),
  ], () => checkArtnet(unreachable));

  assert.strictEqual(result.status, STATUSES.INFO);
  assert.match(result.detail, /every fixture goes to its own device \(1 on Hue, 1 on DDP, 1 on OpenRGB\)/);
  // The default universe still leaves, empty; the detail says so rather than hiding it.
  assert.match(result.detail, new RegExp(`Only universe ${state.artnet.universe}, with no fixture on it, goes to `));
});

test('Art-Net and patch checks stay clean when every fixture is placed on internal universes', async () => {
  const { artnet, patch } = await withRig([
    fixture({ id: 0, label: 'Lamp', output: { protocol: 'hue', bridge: 'b', lamp: '1' } }),
    fixture({ id: 1, label: 'Strip', address: 1, output: { protocol: 'ddp', host: '10.0.0.2' } }),
    fixture({ id: 2, label: 'Keyboard', address: 1, output: { protocol: 'openrgb', host: '10.0.0.3', device: 0, name: 'K', leds: 4 } }),
  ], async () => {
    placeAddresslessFixtures();
    return { artnet: await checkArtnet(unreachable), patch: checkPatch() };
  });

  assert.strictEqual(artnet.status, STATUSES.INFO);
  assert.match(artnet.detail, /No universe goes to /);
  assert.strictEqual(patch.status, STATUSES.OK);
  assert.strictEqual(patch.detail, '1 Hue lamp, 1 WLED and 1 OpenRGB device with no DMX address, no overlaps.');
});

test('a fixture on a plain universe keeps the Art-Net poll, and silence is a warning', async () => {
  const quiet = { ...unreachable, probe: async () => ({ ok: true }), discover: async () => ({ nodes: [], error: null }) };
  const result = await withRig([fixture({ id: 0, label: 'PAR', address: 1, universe: 0 })], () => checkArtnet(quiet));

  assert.strictEqual(result.status, STATUSES.WARN);
  assert.match(result.detail, /no node answered a poll/);
});

test('a node answering the poll passes the Art-Net check', async () => {
  const answered = {
    ...unreachable,
    probe: async () => ({ ok: true }),
    discover: async () => ({ nodes: [{ shortName: 'DMX-1', from: '192.168.1.50', universe: 0 }], error: null }),
  };
  const result = await withRig([fixture({ id: 0, label: 'PAR', address: 1, universe: 0 })], () => checkArtnet(answered));

  assert.strictEqual(result.status, STATUSES.OK);
  assert.match(result.detail, /DMX-1 at 192\.168\.1\.50/);
});

// ── Live input check ────────────────────────────────────────────────────────

function withLive(t, live) {
  const group = settings.group.bind(settings);
  t.mock.method(settings, 'group', (name) => (name === 'live'
    ? { enabled: true, source: 'loopback', device: '', latencyMs: 0, ...live }
    : group(name)));
}

const pulse = async () => ({
  backend: 'soundcard', outputs: ['Null Output'], outputIds: ['auto_null'], inputs: [], inputIds: [],
  defaultOutput: 'Null Output', defaultInput: null,
});

test('the live device is accepted the way the capture opens it: by the backend id as well as by name', async (t) => {
  withLive(t, { device: 'auto_null' });
  const result = await checkLiveInput({ list: pulse });

  assert.strictEqual(result.status, STATUSES.OK);
  assert.strictEqual(result.detail, 'Set to hear what Null Output (auto_null) plays, which the capture library (soundcard) lists.');
});

test('with no device picked, the live input is set to the default the capture library names', async (t) => {
  withLive(t, { device: '' });
  const result = await checkLiveInput({ list: pulse });

  assert.strictEqual(result.status, STATUSES.OK);
  assert.strictEqual(result.detail, 'Set to hear what the default output, Null Output, plays, which the capture library (soundcard) names.');
});

test('with no device picked and no default named, there is nothing for the live input to listen to', async (t) => {
  withLive(t, { source: 'input', device: '' });
  const none = async () => ({ backend: 'sounddevice', outputs: [], outputIds: [], inputs: [], inputIds: [], defaultOutput: null, defaultInput: null });
  const result = await checkLiveInput({ list: none });

  assert.strictEqual(result.status, STATUSES.WARN);
  assert.strictEqual(result.detail, 'No input is picked and the capture library (sounddevice) names no default input; it lists none.');
  assert.ok(result.fix);
  const listed = await checkLiveInput({ list: async () => ({ ...await none(), inputs: ['Mic'], inputIds: ['mic'] }) });
  assert.strictEqual(listed.status, STATUSES.WARN);
  assert.match(listed.detail, /names no default input among Mic\.$/);
});

test('a live device the capture cannot open is a warning', async (t) => {
  withLive(t, { device: 'Speakers' });
  const result = await checkLiveInput({ list: pulse });

  assert.strictEqual(result.status, STATUSES.WARN);
  assert.match(result.detail, /"Speakers" is not among the outputs \(Null Output\)/);
});

// ── sACN check ──────────────────────────────────────────────────────────────

function withSacn(config, fn) {
  const before = output.getSacnConfig();
  const universe = state.artnet.universe;
  const fixtureUniverses = state.fixtures.map((fixture) => fixture.universe);
  state.artnet.universe = 0;
  state.fixtures.forEach((fixture) => { fixture.universe = 0; });
  output.configureSacn(config);
  try { return fn(); } finally {
    output.configureSacn(before);
    state.artnet.universe = universe;
    state.fixtures.forEach((fixture, index) => { fixture.universe = fixtureUniverses[index]; });
  }
}

test('sACN turned off is reported, not treated as a problem', () => {
  const result = withSacn({ enabled: false }, checkSacn);
  assert.strictEqual(result.status, STATUSES.INFO);
});

test('an enabled sACN output spells out where each universe goes', () => {
  const result = withSacn({ enabled: true, universeOffset: 1, host: '', priority: 100, sourceName: 'Rig' }, checkSacn);

  assert.strictEqual(result.status, STATUSES.OK);
  assert.ok(result.detail);
});

// An offset that pushes a universe out of the legal E1.31 range means those
// frames are silently dropped, which is exactly the failure preflight exists
// to catch before the show rather than during it.
test('a universe that maps outside the sACN range is a failure', () => {
  const result = withSacn({ enabled: true, universeOffset: 0, host: '', priority: 100, sourceName: 'Rig' }, checkSacn);

  assert.strictEqual(result.status, STATUSES.FAIL);
  assert.ok(result.detail);
});

// ── Other checks ────────────────────────────────────────────────────────────

test('a loopback bind with no token is reported as safe rather than open', () => {
  const result = checkAccess();
  assert.ok([STATUSES.INFO, STATUSES.OK].includes(result.status));
});

test('no MIDI controller configured is information, not a warning', (t) => {
  const originalGet = settings.get.bind(settings);
  t.mock.method(settings, 'get', (key) => key === 'midi.input' ? '' : originalGet(key));
  const result = checkMidi({ enabled: false, listPorts: () => ({ inputs: [], outputs: [] }) });
  assert.strictEqual(result.status, STATUSES.INFO);
});

test('a connected controller passes', () => {
  const result = checkMidi({ enabled: true, listPorts: () => ({ inputs: ['X-TOUCH'], outputs: [] }) });
  assert.strictEqual(result.status, STATUSES.OK);
});

// ── Philips Hue ─────────────────────────────────────────────────────────────
// The checks that matter here are the ones that fail silently at show time: a
// lamp patched on a channel the area no longer has, two lamps on one channel,
// or lamps in the patch with the output off. None reaches the bridge as an
// error — the lamp just never lights.

import { HUE_COLOR_PROFILE_ID } from '../../src/server/profiles.ts';

const lamp = (id, channel, bridge = 'b1') => ({
  id, label: `Lamp ${id}`, address: 1, universe: 60000, profileId: HUE_COLOR_PROFILE_ID, maxBrightness: 255, override: null,
  output: { protocol: 'hue', bridge, channels: [channel] },
});
const OFF = { id: 'b1', label: 'Lounge', enabled: false, host: '', username: '', clientKey: '', applicationId: '', entertainmentId: '' };
const PAIRED = {
  ...OFF, enabled: true, host: '10.0.0.9', username: 'key', clientKey: 'aabb', entertainmentId: '0123abcd-1234-5678-9abc-def012345678',
};

/** Run the Hue check with these bridges and these lamps in the patch, then put both back. */
async function withHue(bridges, fn, lamps = []) {
  const before = output.getHueConfig();
  const fixtures = state.fixtures;
  try {
    output.configureHue({ bridges });
    state.fixtures = [...fixtures.filter((f) => !f.output), ...lamps];
    return await fn();
  } finally {
    state.fixtures = fixtures;
    output.configureHue({ bridges: before.bridges, latencyMs: before.latencyMs });
  }
}

test('no bridge paired is information, not a warning', async () => {
  const [check, ...rest] = await withHue([], () => checkHue());
  assert.strictEqual(check.status, STATUSES.INFO);
  assert.strictEqual(rest.length, 0);
});

test('Hue lamps in the patch with no bridge paired are a warning', async () => {
  const [check] = await withHue([], () => checkHue(), [lamp(90, 0)]);
  assert.strictEqual(check.status, STATUSES.WARN);
  assert.ok(check.detail);
});

test('disabled Hue bridges warn only when their lamps are patched', async () => {
  const [off] = await withHue([OFF], () => checkHue());
  assert.strictEqual(off.status, STATUSES.INFO);
  const [check] = await withHue([OFF], () => checkHue(), [lamp(90, 0)]);
  assert.strictEqual(check.status, STATUSES.WARN);
  assert.ok(check.detail);
});

test('a bridge that is on with no pairing names what is missing, and which bridge', async () => {
  const [check] = await withHue([{ ...OFF, enabled: true, host: '10.0.0.9' }], () => checkHue());
  assert.strictEqual(check.status, STATUSES.FAIL);
  assert.strictEqual(check.id, 'hue:b1');
  assert.match(check.label, /Lounge/);
  assert.ok(check.detail);
  assert.ok(check.fix, 'a failure says what to do about it');
});

test('a paired bridge with no lamp in the patch warns rather than passing', async () => {
  const [check] = await withHue([PAIRED], () => checkHue());
  assert.strictEqual(check.status, STATUSES.WARN);
  assert.ok(check.detail);
});

// Only one of them can be shown, and nothing else would say so.
test('Hue preflight detects duplicate channels before connecting', async () => {
  const [check] = await withHue([{ ...PAIRED, host: 'bridge.invalid' }], () => checkHue(), [lamp(90, 3), lamp(91, 3)]);
  assert.strictEqual(check.status, STATUSES.WARN);
  assert.ok(check.detail);
});

// An unreachable bridge must be reported as such rather than throwing out of
// the whole preflight run — and as a warning that names it: the rest of the
// rig, and any other bridge, still runs.
test('unreachable Hue bridges produce warnings', async () => {
  const [check] = await withHue([{
    ...PAIRED,
    // .invalid is reserved by RFC 2606 and is guaranteed never to resolve, so
    // this fails on DNS immediately. An unroutable IP would test the same path
    // but spend the full REST timeout doing it, on every run of the suite.
    host: 'bridge.invalid',
  }], () => checkHue(), [lamp(90, 0)]);
  assert.strictEqual(check.status, STATUSES.WARN);
  assert.ok(check.detail);
});

test('each Hue bridge and orphaned lamp receives a preflight result', async () => {
  const bridges = [{ ...PAIRED, host: 'bridge.invalid' }, { ...OFF, id: 'b2', label: 'Party' }];
  const checks = await withHue(bridges, () => checkHue(), [lamp(90, 0), lamp(91, 0, 'b2'), lamp(92, 0, 'gone')]);
  assert.deepStrictEqual(checks.map((c) => [c.id, c.status]), [['hue:b1', STATUSES.WARN], ['hue:b2', STATUSES.WARN], ['hue', STATUSES.WARN]]);
  assert.ok(checks[0].detail);
  assert.ok(checks[1].detail);
  assert.ok(checks[2].detail);
});

// What keeps the show from a bridge's lamps is one truth (hue-state.ts): the check reads the bridge afresh and
// says it in the words the header and the bridge's card use, each cause with the fix that fits it.

import * as hueBridges from '../../src/server/hue.ts';
import { KEY_REFUSED, fakeBridge, settle } from '../helpers/hue-fakes.js';

const IDENTIFIED = { ...PAIRED, applicationId: 'app-id' };
const LOUNGE = { id: PAIRED.entertainmentId, metadata: { name: 'Lounge area' }, status: 'inactive', channels: [{ channel_id: 0, members: [{ service: { rid: 'bulb' }, index: 0 }] }] };
const TV = { id: 'tv', metadata: { name: 'TV Couch' }, status: 'active', active_streamer: { rid: 'sync-box' }, channels: [] };
const areas = (...list) => (call) => ({ status: 200, body: call.path.endsWith('/entertainment_configuration') ? { data: list } : { data: [] } });
const stream = (fault, error) => () => hueBridges.applyStreamStatus([{ id: 'b1', status: 'failed', fault, error, occupiedBy: null, at: 0 }]);

// [state, the bridge's answers, what else is so, the check's status, the cause it names, the fix that fits]
const HUE_STATES = [
  ['unreachable', () => ({ error: new Error('connect EHOSTUNREACH 10.0.0.9:443') }), null, 'WARN', /the bridge does not answer \(connect EHOSTUNREACH/, /has power and is on this network/],
  ['key-refused', () => KEY_REFUSED, null, 'FAIL', /the bridge refuses the lightshow's key/, /Pair the bridge again/],
  ['bridge-error', () => ({ status: 503, body: { errors: [{ description: 'unavailable' }] } }), null, 'WARN', /answered with an error \(unavailable\)/, /asks the bridge again by itself/],
  ['area-missing', areas({ ...LOUNGE, id: 'another-area' }), null, 'FAIL', /no longer has the entertainment area picked for it/, /Pick the area again/],
  ['held', areas(LOUNGE, TV), null, 'WARN', /another app streams area "TV Couch" on it/, /Stop that sync \(a Sync Box's light sync.*joins by itself once it is free/],
  ['identity-unknown', areas(LOUNGE), async () => { hueBridges.streamConfigs({ resolve: true }); await settle(); }, 'FAIL', /application identity on the bridge could not be verified/, /Pair the bridge again/],
  ['duplicate-host', areas(LOUNGE), stream('duplicate-host', 'this physical bridge is already managed by another configured bridge'), 'FAIL', /another entry with the same address already streams/, /Forget one of them/],
  ['handshake-failed', areas(LOUNGE), stream('handshake-failed', 'The DTLS handshake timed out'), 'WARN', /did not complete the stream handshake \(The DTLS handshake timed out\)/, /tries again by itself.*UDP port 2100/],
  ['stream-lost', areas(LOUNGE), stream('stream-lost', 'the bridge closed the stream'), 'WARN', /the stream to the bridge was lost \(the bridge closed the stream\)/, /joins again by itself/],
  ['release-failed', areas({ ...LOUNGE, status: 'active', active_streamer: { rid: 'app-id' } }), stream('release-failed', 'could not release the session: unavailable'), 'WARN',
    /last session on the bridge could not be released/, /releases the session before its next stream/],
];

for (const [state, area, also, status, cause, fix] of HUE_STATES) {
  test(`a Hue bridge that is ${state} is named with that cause and the fix that fits it`, async (t) => {
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'log', () => {});
    t.after(() => hueBridges.streamConfigs());
    fakeBridge(t, { area: (call) => (call.path === '/auth/v1' ? { status: 200, body: {}, headers: {} } : area(call)) });
    const bridge = state === 'identity-unknown' ? PAIRED : IDENTIFIED;
    const [check, said] = await withHue([bridge], async () => {
      if (also) await also();
      const checks = await checkHue();
      return [checks[0], output.getHueStatus()[0]];
    }, [lamp(90, 0)]);
    assert.strictEqual(said.state, state, 'the bridge\'s one state');
    assert.strictEqual(check.status, STATUSES[status]);
    assert.strictEqual(check.detail, said.reason, 'in the words every reader gets');
    assert.strictEqual(check.fix, said.fix);
    assert.match(check.detail, /^The show cannot reach the lamps of Hue bridge "Lounge": /);
    assert.match(check.detail, cause);
    assert.match(check.fix, fix);
    // Each used to be "Cannot reach … check the bridge is powered" or "close the Hue app's sync", whatever the cause.
    if (state !== 'unreachable') assert.doesNotMatch(check.fix, /powered|has power/);
    if (state !== 'held') assert.doesNotMatch(check.fix, /Hue app's sync|Stop that sync/);
  });
}

// Before doors a Sync Box often still holds the bridge; a lamp that must be patched again is the row's news then.
test('a held Hue bridge does not hide a lamp its area no longer has', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  fakeBridge(t, { area: areas(LOUNGE, TV) });
  const [check, said] = await withHue([IDENTIFIED], async () => {
    const checks = await checkHue();
    return [checks[0], output.getHueStatus()[0]];
  }, [lamp(90, 0), lamp(91, 7)]);
  assert.strictEqual(said.state, 'held');
  assert.strictEqual(check.status, STATUSES.WARN);
  assert.match(check.detail, /"Lamp 91" is on channel #7, which "Lounge area" does not have/);
  assert.match(check.fix, /Remove those lamps and add them again/);
});

test('a Hue bridge that is ready, or streaming, passes with its lamps named', async (t) => {
  t.mock.method(console, 'log', () => {});
  fakeBridge(t, { area: areas(LOUNGE) });
  for (const [streamed, state] of [[null, 'ready'], [{ id: 'b1', status: 'streaming', fault: null, error: null, occupiedBy: null, at: 0 }, 'streaming']]) {
    const [check, said] = await withHue([IDENTIFIED], async () => {
      if (streamed) hueBridges.applyStreamStatus([streamed]);
      const checks = await checkHue();
      return [checks[0], output.getHueStatus()[0]];
    }, [lamp(90, 0)]);
    assert.strictEqual(said.state, state);
    assert.strictEqual(check.status, STATUSES.OK);
    assert.match(check.detail, /^"Lounge area" on "Lounge" at 10\.0\.0\.9: Lamp 90\.$/);
  }
});

// The watch backs off to a read a minute while a bridge does not answer; the check asks at once.
test('the Hue check reads the bridge afresh, also inside the area watch\'s back-off', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  let answers = false;
  fakeBridge(t, { area: (call) => (answers ? areas(LOUNGE)(call) : { error: new Error('connect EHOSTUNREACH 10.0.0.9:443') }) });
  const statuses = await withHue([IDENTIFIED], async () => {
    await hueBridges.checkAreas();
    const first = (await checkHue())[0].status;
    answers = true;
    await hueBridges.checkAreas();
    const backedOff = output.getHueStatus()[0].state;
    return [first, backedOff, (await checkHue())[0].status, output.getHueStatus()[0].state];
  }, [lamp(90, 0)]);
  assert.deepStrictEqual(statuses, [STATUSES.WARN, 'unreachable', STATUSES.OK, 'ready']);
});

// ── Engine ──────────────────────────────────────────────────────────────────

import { checkEngine } from '../../src/server/preflight.ts';
import { FrameStats } from '../../src/server/frame-clock.ts';

const timing = { frames: 2640, rate: 44, renderMs: { p50: 0.2, p95: 0.8, max: 3 }, lateMs: { p50: 0, p95: 0.4, max: 2 } };

test('an engine on its own thread, on time, passes', () => {
  const r = checkEngine({ thread: 'worker', fellBack: null, lateFrames: 0, skippedFramesLastMinute: 0, skippedFramesTotal: 0, ...timing });
  assert.strictEqual(r.status, 'ok');
  assert.ok(r.detail);
});

test('frames dropped in the last minute, or many late ones, are a warning with the fix for where it runs', () => {
  const onMain = checkEngine({ thread: 'main', fellBack: null, lateFrames: 3, skippedFramesLastMinute: 9, skippedFramesTotal: 9, ...timing });
  assert.strictEqual(onMain.status, 'warn');
  assert.ok(onMain.detail);
  assert.ok(onMain.fix);
  const onWorker = checkEngine({ thread: 'worker', fellBack: null, lateFrames: 40, skippedFramesLastMinute: 0, skippedFramesTotal: 0, ...timing });
  assert.strictEqual(onWorker.status, 'warn', 'forty of 2,640 is more than one in a hundred');
  assert.ok(onWorker.fix);
});

test('a stall at start-up stops warning once it is a minute old', () => {
  let now = 0;
  const stats = new FrameStats(1000 / 44, 60, () => now);
  stats.record(0, 0.2);
  stats.skip(120, now);
  const engine = () => ({ thread: 'worker', fellBack: null, rate: 44, ...stats.summary() });
  now = 5_000;
  assert.strictEqual(checkEngine(engine()).status, 'warn', 'just dropped');
  now = 2 * 60_000;
  const later = checkEngine(engine());
  assert.strictEqual(later.status, 'ok', later.detail);
  assert.doesNotMatch(later.detail, /120/);
});

test('the odd frame a little late is noted, not warned about', () => {
  const r = checkEngine({ thread: 'worker', fellBack: null, lateFrames: 1, skippedFramesLastMinute: 0, skippedFramesTotal: 0, ...timing });
  assert.strictEqual(r.status, 'ok');
  assert.ok(r.detail);
});

test('an engine that fell back to the main thread says why', () => {
  const r = checkEngine({ thread: 'main', fellBack: 'the engine thread could not start (exit 1)', lateFrames: 0, skippedFramesLastMinute: 0, skippedFramesTotal: 0, ...timing });
  assert.strictEqual(r.status, 'warn');
  assert.ok(r.detail);
});

test('an engine with a thread and no frame timed yet is not reported as rendering', () => {
  for (const frames of [0, undefined]) {
    const r = checkEngine({ thread: 'worker', fellBack: null, rate: 44, lateFrames: 0, skippedFramesLastMinute: 0, frames });
    assert.strictEqual(r.status, 'warn');
    assert.strictEqual(r.detail, 'Started on its own thread, but no frame has been timed yet.');
    assert.ok(r.fix);
  }
  const fellBack = checkEngine({ thread: 'main', fellBack: 'the engine thread could not start (exit 1)', frames: 0 });
  assert.strictEqual(fellBack.status, 'warn');
  assert.strictEqual(fellBack.detail, 'Started on the main thread, because the engine thread could not start (exit 1), but no frame has been timed yet.');
});

test('an engine that is not running fails', () => {
  assert.strictEqual(checkEngine({ thread: null }).status, 'fail');
});

test('run on its own, before the server, there is no engine to report on', () => {
  const r = checkEngine({ thread: null }, { standalone: true });
  assert.strictEqual(r.status, 'info');
  assert.ok(r.detail);
});

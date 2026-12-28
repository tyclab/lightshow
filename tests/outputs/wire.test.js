import '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { runtimeRig } from '../helpers/runtime-rig.js';
import { createRenderer } from '../../src/server/renderer.ts';
import { createUniverseStore } from '../../src/server/universes.ts';
import { createTransmitter, DEFAULT_WIRES, transmitStore } from '../../src/server/transmit.ts';
import { transmitConfig } from '../../src/server/output.ts';
import { state, placeAddresslessFixtures } from '../../src/server/state.ts';
import { getProfile, registerProfile, listProfiles } from '../../src/server/profiles.ts';
import { COLOR_PRESETS } from '../../src/server/presets.ts';
import { createPreviewSampler } from '../../src/shared/preview.ts';

function mixedRig() {
  const { base, profileOf } = runtimeRig();
  const [, keyboard, strip, other, lamp] = base.fixtures;
  for (const fixture of [strip, keyboard, lamp]) registerProfile(profileOf(fixture));
  const host = '127.0.0.1';
  const segments = [strip, other, { ...other, id: 8 }].map((s, i) =>
    ({ ...s, output: { protocol: 'ddp', host, at: i * 225 } }));
  const fixtures = [
    { ...lamp, id: 9, output: null, hue: false, universe: 6 },
    { ...lamp, output: { protocol: 'hue', bridge: 'desk', channels: [7] } },
    { ...keyboard, output: { protocol: 'openrgb', host, device: 1, leds: 120 } },
    ...segments,
  ];
  state.fixtures = fixtures;
  placeAddresslessFixtures();
  const config = transmitConfig();
  config.artnet = { host, port: 6454, enabled: true, sync: true };
  config.sacn = { host, enabled: true, universeOffset: 1, priority: 100, sourceName: 'Stage' };
  config.hue.bridges = [{ id: 'desk' }];
  const input = { ...base, pattern: 'gradient', fixtures, universes: config.universes };
  return { config, input };
}

test('DDP coalesces contiguous runs, Art-Net omits unused U0, retired routes darken without relight, and preview matches wire output', t => {
  const { input, config } = mixedRig();
  const art = [], sacn = [], ddp = [], pc = [], lights = [];
  let releases = 0, closed = 0, now = 0;
  t.mock.method(dgram, 'createSocket', () => ({
    on() {}, bind(ready) { ready?.(); }, unref() {}, setBroadcast() {}, setMulticastTTL() {},
    send(packet, offsetOrPort, _length, port) {
      const out = { 6454: art, 5568: sacn, 4048: ddp }[port ?? offsetOrPort];
      out.push(packet);
    },
  }));
  const wires = { ...DEFAULT_WIRES, sacnDiscovery() {},
    openrgb(_device, rgb) { pc.push(Buffer.from(rgb)); return true; }, openrgbClose() { closed++; },
    hue(_bridge, [colour]) { lights.push(colour); return true; }, hueClose() { releases++; return true; } };
  const sender = createTransmitter({ wires, now: () => now });
  const renderer = createRenderer({ profileOf: getProfile, now });
  const store = createUniverseStore();
  const render = playing => renderer.frame({ ...input, running: playing, programmePlaying: playing },
    { beatPos: now / 500, bpm: 120, source: 'tap', epoch: 0 }, now, store, 0);
  const transmit = () => transmitStore(sender, store, config, !config.armed);
  render(false);
  transmit();
  assert.equal(pc.length, 0);
  config.armed = true;
  for (let i = 0; i < 3; i++) { render(false); transmit(); now += 25; }
  assert.ok(pc.length > 0);
  assert.ok(pc.every(rgb => !rgb.some(Boolean)), 'Arm on a cold, stopped programme leaves keyboards dark');
  art.length = sacn.length = ddp.length = pc.length = lights.length = 0;

  const rig = render(true);
  assert.ok(transmit());
  const sample = createPreviewSampler(input, { profiles: listProfiles(), hardware: input.hardware });
  const preview = sample(now, input.fixtures, COLOR_PRESETS, rig);
  const rgb = ({ r, g, b }) => [r, g, b].map(Math.round);
  assert.deepEqual(art.map(p => p.readUInt16LE(8)), [0x5000, 0x5200]);
  assert.equal(art[0].readUInt16LE(14), 6);
  assert.deepEqual([...art[0].subarray(18, 21)], rgb(preview[0]));
  assert.equal(sacn[0].readUInt16BE(113), 7);
  assert.deepEqual(sacn[0].subarray(126), art[0].subarray(18));
  assert.deepEqual(rgb(lights[0]), rgb(preview[1]));
  assert.deepEqual(pc[0], Buffer.from(preview.slice(2, 122).flatMap(rgb)));
  assert.deepEqual(ddp.map(p => [p.readUInt32BE(4), p.readUInt16BE(8), p[0] & 1]), [[0, 1440, 0], [1440, 585, 1]]);
  const pixels = Buffer.concat(ddp.map(p => p.subarray(10)));
  assert.ok(pixels.some(Boolean) && pc[0].some(Boolean));
  assert.deepEqual(pixels, Buffer.from(preview.slice(122).flatMap(rgb)));

  // Queue a lit frame, disarm, then arm with the programme stopped and no saved bed.
  config.delayMs = 100;
  assert.equal(transmit(), false);
  config.armed = false;
  assert.ok(transmit());
  assert.deepEqual(art.slice(2).map(p => p.readUInt16LE(8)), [0x5000, 0x5200]);
  assert.deepEqual(sacn.slice(1).map(p => p[112]), [0, 64, 64, 64]);
  assert.equal(ddp.length, 5);
  assert.equal(pc.length, 2);
  assert.deepEqual([closed, releases], [1, 1]);
  config.armed = true;
  input.background = { mode: 'off' };
  for (let i = 0; i < 2; i++) { now += 150; render(false); transmit(); }
  assert.ok(art.length > 4 && ddp.length > 5, 'the rearmed outputs resumed');
  assert.ok(art.slice(2).every(p => !p.subarray(18).some(Boolean)));
  assert.ok(ddp.slice(2).every(p => !p.subarray(10).some(Boolean)));
  assert.ok(sacn.slice(1).every(p => !p.subarray(126).some(Boolean)));
  assert.ok(pc.slice(1).every(p => !p.some(Boolean)));
});

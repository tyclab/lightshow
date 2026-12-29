import '../helpers/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDdpPackets, parseDdpPacket } from '../../src/server/ddp.ts';
import { ddpRoutes } from '../../src/server/ddp-routes.ts';
import { createTransmitter } from '../../src/server/transmit.ts';
import { readInfo, wledProfile, wledSpan } from '../../src/server/wled.ts';
import { createWledOrders, readOrder } from '../../src/server/wled-order.ts';
import { readBoardPower, supplyModels } from '../../src/server/wled-power.ts';
import { fadeVideo, ledSum } from '../../src/shared/wled-power.ts';

// tycwled's curtain/ledmap.json: 68 × 42 cells, 1,560 of them on an LED.
const ledmap = JSON.parse(readFileSync(new URL('../fixtures/ledmaps/curtain.json', import.meta.url), 'utf8'));
const CELLS = 2856, LEDS = 1560, host = 'curtain.test';
const info = readInfo({ name: 'Curtain', leds: { count: CELLS, matrix: { w: 68, h: 42 } } }, host);
const cellOf = Array.from({ length: LEDS }, (_, led) => ledmap.map.indexOf(led));

/** The curtain's HTTP pages. */
function lamp(rlm) {
  const pages = {
    '/json/cfg': { if: { live: { rlm, offset: 0 } }, hw: { led: { maxpwr: 0, ins: [0, 520, 1040].map(start => ({ start, len: 520, type: 22, ledma: 30, maxpwr: 2500 })) } } },
    '/json/info': { arch: 'esp32', leds: { count: CELLS, matrix: { w: 68, h: 42 } } }, '/json/state': { bri: 255, ledmap: 0 }, '/ledmap.json': ledmap,
  };
  const asked = [];
  const fetchImpl = async url => { const { pathname } = new URL(url); asked.push(pathname); return Response.json(pages[pathname]); };
  return { pages, asked, fetchImpl };
}

/** The curtain as the show patches it, a full grid, or as "Read again" would, one cell for each LED. */
function patched(map) {
  const profile = wledProfile(info, host, null, {}, map);
  const fixture = { id: 53, label: 'Curtain', profileId: profile.id, address: 1, universe: 100, output: { protocol: 'ddp', host, ...wledSpan(info, null, {}, map) } };
  return { fixture, profile, units: map ? LEDS : CELLS };
}

/** Send one frame of the fixture's own bytes and one dark one at disarm. */
function sent({ fixture, profile }, bytes, order) {
  const routes = ddpRoutes([fixture], () => profile, () => fixture.universe, () => order);
  const out = [];
  const sender = createTransmitter({ wires: { ddp: (target, data) => { out.push(buildDdpPackets(data, target)); return true; } } });
  const config = { ddp: routes, artnet: { enabled: false }, delayMs: 0, armed: true };
  let at = 0;
  for (const part of routes[0].parts) {
    const frame = Buffer.alloc(512);
    frame.set(bytes.subarray(at, at += part.bytes), part.from);
    sender.send(part.universe, frame, config);
  }
  assert.ok(sender.endFrame(config));
  sender.endFrame({ ...config, armed: false });
  return out;
}

/** What each LED shows: WLED 16.1.0 keeps the realtime pixels as sent and maps them in show() while rlm is on. */
function shown(packets, rlm) {
  const pixels = Buffer.alloc(CELLS * 3), leds = Array(LEDS).fill('unlit');
  for (const { offset, data } of packets.map(parseDdpPacket)) pixels.set(data, offset);
  for (let i = 0; i < CELLS; i++) {
    const led = rlm ? ledmap.map[i] : i;
    if (led >= 0 && led < LEDS) leds[led] = pixels.toString('hex', i * 3, i * 3 + 3);
  }
  return leds;
}

test('The curtain shows the same light in canvas order and in LED order, in 6 and in 4 datagrams', async () => {
  const canvas = Uint8Array.from({ length: CELLS * 3 }, () => 1 + Math.floor(Math.random() * 255));
  const wanted = cellOf.map(cell => Buffer.from(canvas.subarray(cell * 3, cell * 3 + 3)).toString('hex'));
  const inCells = Uint8Array.from(ledmap.map.flatMap((led, cell) => (led < 0 ? [] : [...canvas.subarray(cell * 3, cell * 3 + 3)])));
  const [on, off] = [await readOrder(host, lamp(true)), await readOrder(host, lamp(false))];
  assert.equal(on, null);

  const grid = patched(null);
  const [frame, dark] = sent(grid, canvas, on);
  assert.deepEqual(frame, buildDdpPackets(canvas, { sequence: 1 }), 'the canvas goes out as it is');
  assert.deepEqual([frame.length, dark.length], [6, 6]);
  assert.deepEqual(shown(frame, true), wanted);

  for (const [patch, bytes] of [[grid, canvas], [patched(ledmap), inCells]]) {
    const [wired, wiredDark] = sent(patch, bytes, off);
    assert.deepEqual([wired.length, wiredDark.length], [4, 4]);
    assert.deepEqual(shown(wired, false), wanted);
    assert.deepEqual(new Set(shown(wiredDark, false)), new Set(['000000']));
    assert.deepEqual(shown(sent(patch, bytes, on)[0], true), wanted);
  }
});

test('Segments in LED order send only their own LEDs, and another DDP device keeps its order', () => {
  const order = [3, -1, 2, 0, 1, -1], rgb = { id: 'rgb', channelCount: 6, cells: [0, 3].map(red => ({ channelMap: { red, green: red + 1, blue: red + 2 } })) };
  const fixtures = [0, 2, 4].map((at, id) => ({ id, address: 1 + id * 6, universe: 1, output: { protocol: 'ddp', host, at } }));
  const routes = ddpRoutes(fixtures, () => rgb, () => 1, () => order);
  assert.deepEqual(routes.map(({ wired }) => [[...wired.from], wired.runs]),
    [[[0], [{ at: 3, count: 1 }]], [[1, 0], [{ at: 0, count: 1 }, { at: 2, count: 1 }]], [[0], [{ at: 1, count: 1 }]]]);
  fixtures[0].output.device = 'generic';
  assert.equal(ddpRoutes(fixtures, () => rgb, () => 1, () => order)[0].wired, undefined);
});

test('The order follows the lamp at the next arm, and a silent lamp keeps the last one and is asked again', async () => {
  let board = lamp(true), hosts = [host.toUpperCase()], changes = 0;
  const said = [], log = { info: (_, line) => said.push(line), warn: (_, line) => said.push(line) };
  const orders = createWledOrders({ hosts: () => hosts, read: name => readOrder(name, board), changed: () => changes++, log });
  await orders.tick();
  assert.equal(orders.orderOf(host), null);
  assert.deepEqual(board.asked, ['/json/cfg'], 'a lamp that maps the canvas itself answers one request');

  board = lamp(false);
  await orders.tick();
  assert.deepEqual(board.asked, [], 'nothing is asked between two arms');
  await orders.follow();
  const order = orders.orderOf(host);
  assert.deepEqual(order, ledmap.map);
  await orders.follow();
  assert.equal(orders.orderOf(host), order, 'an unchanged order stays the same object');
  assert.deepEqual([changes, said.length], [1, 1]);

  const answering = board;
  board = { fetchImpl: async () => { throw new Error('gone'); } };
  await orders.follow();
  await orders.tick();
  assert.equal(orders.orderOf(host), order);
  assert.match(said[1], /could not be read .*the LED order read before/);
  assert.equal(said.length, 2);
  board = answering;
  board.pages['/json/cfg'].if.live.rlm = true;
  await orders.tick();
  assert.equal(orders.orderOf(host), null);

  hosts = [];
  await orders.follow();
  hosts = [host];
  board = lamp(false);
  await orders.tick();
  assert.deepEqual(orders.orderOf(host), ledmap.map, 'a lamp back in the patch is read');
});

test('The Stage supply model counts the same LEDs on each output in both orders', async () => {
  const { fixture, profile } = patched(null);
  const model = (rlm, order) => {
    const { pages } = lamp(rlm);
    const board = readBoardPower({ cfg: pages['/json/cfg'], state: pages['/json/state'], info: pages['/json/info'], ledmap: ledmap.map });
    return supplyModels({ fixtures: [fixture], profileOf: () => profile, universeOf: () => 100, orderOf: () => order }, { dmx: () => [] }, new Map([[host, board]])).models[0];
  };
  const byCell = ({ cells }) => cells.map(({ cell, bus, leds }) => [cell, bus, leds]).sort((a, b) => a[0] - b[0]);
  const canvas = byCell(model(true, null));
  assert.deepEqual([0, 1, 2].map(bus => canvas.filter(cell => cell[1] === bus).length), [520, 520, 520]);
  assert.deepEqual(byCell(model(false, await readOrder(host, lamp(false)))), canvas);
});

test('The Stage supply model dims each LED as WLED 16.1.0 does before it sums the current', () => {
  // [r, g, b, w], a brightness, and what color_fade(c, brightness, true), cut from WLED 16.1.0's wled00/colors.cpp and
  // compiled, returned for them. Beside a red of 200 a channel gains 1 from (200 >> 1) + 1 = 101 on, white too.
  const fades = [
    [[255, 255, 255, 0], 128, [128, 128, 128, 0]],
    [[200, 101, 100, 0], 128, [101, 51, 50, 0]],
    [[200, 0, 0, 101], 128, [101, 0, 0, 51]],
    [[200, 0, 0, 100], 128, [101, 0, 0, 50]],
    [[100, 0, 0, 255], 128, [51, 0, 0, 128]],
    [[0, 0, 0, 9], 128, [0, 0, 0, 5]],
    [[2, 1, 0, 1], 200, [2, 0, 0, 0]],
    [[255, 128, 127, 255], 1, [1, 1, 0, 1]],
    [[255, 128, 127, 255], 254, [254, 128, 126, 254]],
    [[255, 128, 127, 255], 0, [0, 0, 0, 0]],
    [[255, 128, 127, 255], 255, [255, 128, 127, 255]],
  ];
  const bus = { length: 1, ledma: 55, limit: 0, white: false, aw: 0 };
  for (const [from, brightness, to] of fades) {
    const bytes = [...from];
    fadeVideo(bytes, brightness);
    assert.deepEqual(bytes, to, `[${from}] at ${brightness}`);
    assert.equal(ledSum(bus, [...from], brightness), to[0] + to[1] + to[2] + to[3]);
  }
});

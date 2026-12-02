// The Sequence view's shelf makes the loaded sequence the programme and the header's one Play/Stop plays it; the shelf
// loads nothing and moves nothing; a paused timeline resumes in the view; leaving a stopped sequence lets its picture go.
// Puts back the saved sequences, the loaded sequence and the look.

import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { autoSwitch, control, open, playButton, reset, set, state, until } from './helpers.js';
import { decodeDmxFrame } from '../../src/shared/dmx-frame.ts';

const GREEN = { kind: 'ldj.MatrixSolid', params: { cadence: 1, beats: 32 }, palette: ['#00FF00'] };
const sequence = (id, name, effect = GREEN) => ({
  id, name, mode: 'arrangement', snap: 1,
  lanes: [{ id: 'base', kind: 'shared', name: 'Base', mute: false, solo: false }],
  clips: [{ id: `${id}-clip`, laneId: 'base', startBeat: 0, lengthBeats: 4096, effect, targets: 'lane', mute: false }], commands: [],
});
const SHELF = [sequence('shelf-a', 'Shelf A'), sequence('shelf-b', 'Shelf B')];

const shelf = (page) => page.getByRole('region', { name: 'Sequence shelf' });
const select = (page, name = 'Select sequence') => shelf(page).getByRole('button', { name, exact: true });
const usePicture = (page) => shelf(page).getByRole('button', { name: 'Use selected picture', exact: true });
/** A saved sequence loaded as the operator does it: the view's own controls load, the shelf does not. */
const loadSaved = (page, name) => page.getByRole('group', { name: 'Saved sequences' }).getByRole('button', { name: `Load ${name}`, exact: true }).click();

/** The server's rendered DMX, as a page's stage receives it: the frame last sent is the frame now. */
async function dmxFeed(baseURL) {
  const socket = io(baseURL, { auth: { protocol: 2 }, transports: ['websocket'] });
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  let last = null;
  socket.on('dmx-frame', (message) => { last = decodeDmxFrame(message); });
  socket.emit('subscribe', ['dmx']);
  return {
    /** The frame once the picture has held still for `ms`. */
    async settled(ms = 600) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      expect(last, 'a DMX frame arrived').toBeTruthy();
      return Object.fromEntries(Object.entries(last).map(([u, bytes]) => [u, Uint8Array.from(bytes)]));
    },
    close: () => socket.close(),
  };
}
/** The largest difference of any channel between two frames. */
const difference = (a, b) => Math.max(0, ...Object.keys({ ...a, ...b }).flatMap((u) => {
  const x = a[u] ?? new Uint8Array(512), y = b[u] ?? new Uint8Array(512);
  return Array.from({ length: Math.max(x.length, y.length) }, (_, i) => Math.abs((x[i] ?? 0) - (y[i] ?? 0)));
}));

test.beforeEach(async ({ request }) => {
  await reset(request);
  await control(request, 'stop');
  await request.delete('/api/sequence');
  for (const q of SHELF) await request.delete(`/api/sequences/${q.id}`);
  for (const q of SHELF) expect((await request.post('/api/sequences', { data: q })).ok()).toBe(true);
});

test.afterEach(async ({ request }) => {
  await control(request, 'stop');
  await control(request, 'select', 'look');
  expect((await request.delete('/api/sequence')).ok()).toBe(true);
  for (const q of SHELF) await request.delete(`/api/sequences/${q.id}`);
  await reset(request);
});

test('a sequence is selected in the Sequence view and played from the header', async ({ page, request }) => {
  const puts = [];
  page.on('request', (r) => { if (r.method() === 'PUT' && new URL(r.url()).pathname === '/api/sequence') puts.push(r.postDataJSON()); });
  await open(page, 'sequence');
  await expect(usePicture(page)).toHaveCount(0);
  await loadSaved(page, 'Shelf B');
  await expect(page.getByLabel('Loaded sequence')).toHaveValue('shelf-b');
  await select(page).click();
  let s = await until(request, (x) => x.control.programme === 'sequence' && x.sequence.loaded?.id === 'shelf-b' && !x.control.pending);
  expect(s.control.playing, 'selecting starts nothing').toBe(false);
  expect(puts, 'the view loaded it; selecting loads nothing').toEqual([{ id: 'shelf-b' }]);
  await expect(select(page, 'Sequence selected ✓')).toBeVisible();

  await playButton(page, 'Play', 'sequence', 'Shelf B').click();
  await until(request, (x) => x.control.playing && x.sequence.playing);
  await expect(playButton(page, 'Stop', 'sequence', 'Shelf B')).toBeVisible();
  const running = await until(request, (x) => x.sequence.beat > 1, { timeout: 8000 });
  // A reselect never restarts the sequence.
  await select(page, 'Sequence selected ✓').click();
  await expect.poll(async () => (await state(request)).sequence.beat, { timeout: 4000 }).toBeGreaterThan(running.sequence.beat);

  // Use selected picture: the look plays in the sequence's place.
  await usePicture(page).click();
  s = await until(request, (x) => x.control.programme === 'look' && !x.control.pending);
  expect([s.control.playing, s.sequence.playing]).toEqual([true, false]);

  // Sequence, then Auto on, then Auto off ends on the selected picture, never back on the sequence.
  await playButton(page, 'Stop').click();
  await until(request, (x) => !x.control.playing && !x.control.pending);
  await select(page).click();
  await until(request, (x) => x.control.programme === 'sequence' && !x.control.pending);
  await autoSwitch(page).click();
  await until(request, (x) => x.control.programme === 'auto' && !x.control.pending);
  await autoSwitch(page).click();
  s = await until(request, (x) => x.control.programme === 'look' && !x.control.pending);
  expect(s.control.playing).toBe(false);
  await expect(select(page)).toBeVisible();
  await expect(playButton(page, 'Play')).toBeVisible();

  // A loaded sequence that is not saved is selected as it is.
  expect((await request.put('/api/sequence', { data: sequence('unsaved-e2e', 'Not saved yet') })).ok()).toBe(true);
  await expect(page.locator('.seq-now')).toContainText('Not saved yet');
  await select(page).click();
  await until(request, (x) => x.control.programme === 'sequence' && !x.control.pending);
  expect(puts, 'no selection loaded anything').toHaveLength(1);
  await expect(playButton(page, 'Play', 'sequence', 'Not saved yet')).toBeVisible();
});

test('Select is offered for the loaded sequence and for nothing while none is loaded', async ({ page, request }) => {
  const sent = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === 'PUT' && path === '/api/sequence') sent.push('load');
    if (r.method() === 'POST' && path === '/api/control') sent.push(`${r.postDataJSON().action} ${r.postDataJSON().programme}`);
  });
  await open(page, 'sequence');
  await expect(page.locator('.seq-now')).toContainText('No sequence loaded');
  await expect(select(page), 'nothing to select').toBeDisabled();
  await expect(shelf(page).getByRole('status')).toHaveText('Load a sequence to select it.');
  await expect(shelf(page).getByRole('combobox'), 'the view loads; its shelf has no picker').toHaveCount(0);

  expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
  await expect(page.getByLabel('Loaded sequence')).toHaveValue('shelf-a');
  await expect(shelf(page).getByRole('combobox')).toHaveCount(0);
  await select(page).click();
  const s = await until(request, (x) => x.control.programme === 'sequence' && !x.control.pending);
  expect(s.sequence.loaded?.id).toBe('shelf-a');
  expect(sent, 'one control action, and no load').toEqual(['select sequence']);

  // Unloaded while it is the programme: nothing to select, and the selected picture stays one press away.
  await page.getByRole('button', { name: 'Unload', exact: true }).click();
  await expect(page.locator('.seq-now')).toContainText('No sequence loaded');
  await expect(select(page)).toBeDisabled();
  await usePicture(page).click();
  await until(request, (x) => x.control.programme === 'look' && !x.control.pending);
  await expect(usePicture(page)).toHaveCount(0);
});

/** Where the shelf stands on the page with the group after it, and each of its parts within it. */
const places = (page) => page.locator('.sequence-shelf').evaluate((el) => {
  const box = (node) => node.getBoundingClientRect();
  const own = box(el);
  return {
    page: [own.x, own.y, own.width, own.height, box(el.nextElementSibling).y],
    parts: [...el.children].flatMap((node) => { const b = box(node); return [b.x - own.x, b.y - own.y, b.width, b.height]; }),
  };
});
const moved = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

// Nothing shifts when a value changes: both buttons and the line under them keep their boxes whatever the programme is.
for (const width of [360, 768, 1280]) {
  test(`${width} wide, selecting a sequence and leaving it moves nothing in the Sequence view`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
    await open(page, 'sequence');
    await expect(select(page)).toBeEnabled();
    const stopped = await places(page);
    expect(stopped.parts, 'two buttons and the line, each with a box').toHaveLength(12);
    expect(Math.min(stopped.parts[2], stopped.parts[6], stopped.parts[10]), 'none collapsed').toBeGreaterThan(1);

    const steps = [
      ['selected', async () => { await select(page).click(); await expect(usePicture(page)).toBeVisible(); }],
      ['left for the selected picture', async () => { await usePicture(page).click(); await expect(usePicture(page)).toHaveCount(0); }],
      ['the selected picture playing', async () => {
        await playButton(page, 'Play').click();
        await expect(shelf(page).getByRole('status')).toHaveText(/^Select to switch/);
      }],
    ];
    for (const [what, step] of steps) {
      await step();
      const now = await places(page);
      expect(moved(now.parts, stopped.parts), `${what}: within the shelf`).toBeLessThanOrEqual(0.5);
      expect(moved(now.page, stopped.page), `${what}: the shelf and what follows it`).toBeLessThanOrEqual(0.5);
    }
    // Playing, the view's own top line changes above the shelf: the shelf is measured within itself.
    await select(page).click();
    await expect(shelf(page).getByRole('status')).toHaveText(/^Playing in the header/);
    expect(moved((await places(page)).parts, stopped.parts), 'the sequence playing').toBeLessThanOrEqual(0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true);
  });
}

// A filled button under the pointer: the plain button's hover wash would leave its dark label on a dark ground.
test('Select sequence stays readable under the pointer', async ({ page, request }) => {
  expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
  await open(page, 'sequence');
  /** The label's contrast against the button's fill; 0 while the fill lets the ground through. */
  const contrast = () => select(page).evaluate((el) => {
    const channels = (colour) => colour.match(/[\d.]+/g).map(Number);
    const luminance = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const style = getComputedStyle(el);
    const fill = channels(style.backgroundColor);
    if ((fill[3] ?? 1) < 1) return 0;
    const [a, b] = [luminance(channels(style.color)), luminance(fill)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  });
  expect(await contrast(), 'at rest').toBeGreaterThanOrEqual(4.5);
  await select(page).hover();
  expect(await contrast(), 'under the pointer').toBeGreaterThanOrEqual(4.5);
});

// The view's saved sequences stay in reach while a sequence plays: the server refuses the load and the view keeps what plays.
test('a load refused while the sequence plays changes nothing', async ({ page, request }) => {
  expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
  await control(request, 'start', 'sequence');
  await open(page, 'sequence');
  for (const paused of [false, true]) {
    if (paused) {
      expect((await request.post('/api/sequence/pause')).ok()).toBe(true);
      await until(request, (x) => x.sequence.paused);
    }
    await loadSaved(page, 'Shelf B');
    await expect(page.locator('.toast:not(.leaving)', { hasText: 'Stop the sequence programme before replacing it' }).first()).toBeVisible();
    const s = await state(request);
    expect([s.control.programme, s.control.playing, s.sequence.loaded?.id, s.sequence.paused], paused ? 'paused' : 'playing')
      .toEqual(['sequence', true, 'shelf-a', paused]);
    await expect(page.locator('.seq-now')).toContainText('Shelf A');
    await expect(select(page, 'Sequence selected ✓')).toBeVisible();
  }
});

// Show v3, G4: the sequencer's pause is one-way, so the transport's Pause becomes Pause/Resume and Resume is the control's Start.
test('a paused sequence resumes from the Sequence view and its position moves on', async ({ page, request, baseURL }) => {
  const feed = await dmxFeed(baseURL);
  try {
    expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
    await control(request, 'start', 'sequence');
    await open(page, 'sequence');
    const transport = page.getByRole('region', { name: 'Transport' });
    await until(request, (x) => x.sequence.beat > 0.5, { timeout: 8000 });
    await transport.getByRole('button', { name: 'Pause timeline', exact: true }).click();
    await until(request, (x) => x.sequence.paused);
    await expect(playButton(page, 'Stop', 'sequence', 'Shelf A'), 'Stop stays in reach while paused, and says where Resume is')
      .toHaveAttribute('title', /Resume timeline is in the Sequence view\./);
    // A pause is answered at once and holds the position at the next frame.
    let held = null;
    await expect.poll(async () => { const beat = (await state(request)).sequence.beat; const still = beat === held; held = beat; return still; }).toBe(true);
    await page.waitForTimeout(500);
    expect((await state(request)).sequence.beat, 'paused, the position holds').toBe(held);
    await transport.getByRole('button', { name: 'Resume timeline', exact: true }).click();
    await until(request, (x) => x.sequence.playing && !x.sequence.paused && x.control.playing);
    await expect.poll(async () => (await state(request)).sequence.beat, { timeout: 5000 }).toBeGreaterThan(held);
    await expect(transport.getByRole('button', { name: 'Pause timeline', exact: true })).toBeVisible();
  } finally {
    feed.close();
  }
});

// Show v3, G5: "Use selected picture" chooses the look while the sequence stands stopped; Play shows the look.
test('after a stopped sequence, Play of the selected picture renders nothing of the sequence', async ({ page, request, baseURL }) => {
  const feed = await dmxFeed(baseURL);
  try {
    await set(request, { pattern: 'solid', colorA: 0, masterDimmer: 255 });
    await control(request, 'start', 'look');
    const look = await feed.settled();
    await control(request, 'stop');
    expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
    await open(page, 'sequence');
    await select(page).click();
    await until(request, (x) => x.control.programme === 'sequence' && !x.control.pending);
    await playButton(page, 'Play', 'sequence', 'Shelf A').click();
    await until(request, (x) => x.sequence.playing);
    const green = await feed.settled();
    expect(difference(green, look), 'the sequence draws something else than the look').toBeGreaterThanOrEqual(100);
    await playButton(page, 'Stop', 'sequence', 'Shelf A').click();
    await until(request, (x) => !x.control.playing && !x.control.pending);
    await usePicture(page).click();
    const left = await until(request, (x) => x.control.programme === 'look' && !x.control.pending);
    expect([left.control.playing, left.sequence.loaded?.id]).toEqual([false, 'shelf-a']);
    await playButton(page, 'Play').click();
    await until(request, (x) => x.control.playing && !x.control.pending);
    expect(difference(await feed.settled(), look), 'the look, and nothing of the sequence').toBeLessThanOrEqual(2);
  } finally {
    feed.close();
  }
});

// Until Perform goes, it no longer carries a shelf: the control is in one place.
test('Perform carries no sequence shelf', async ({ page, request }) => {
  expect((await request.put('/api/sequence', { data: { id: 'shelf-a' } })).ok()).toBe(true);
  await control(request, 'select', 'sequence');
  await open(page, 'perform');
  await expect(page.getByRole('region', { name: 'Transport' }), 'its transport stays for the timeline').toBeVisible();
  await expect(shelf(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Select sequence|Sequence selected|Use selected picture/ })).toHaveCount(0);
});

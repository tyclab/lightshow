// A disarmed page nobody touches lets its feeds go after outputs.idleStopMin and says so over every
// drawing it stopped; a click on the drawing brings them back and starts nothing. The page's clock is
// faked, the server's is not: the server's own idle stop (an hour of its time) never runs here.

import { test, expect } from '@playwright/test';
import { open, reset } from './helpers.js';

test.beforeEach(async ({ request }) => { await reset(request); });
test.afterEach(async ({ request }) => {
  await request.put('/api/settings', { data: { outputs: { idleStopMin: 60 } } });
});

const awake = async (request) => (await (await request.get('/api/health')).json()).engine.awake;
const playing = async (request) => (await (await request.get('/api/control')).json()).control.playing;
const notice = (page) => page.getByRole('status').filter({ hasText: /^Preview paused after/ });

/** What the page's socket sends and hears, as text frames. */
function frames(page) {
  const seen = { sent: [], heard: [] };
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => { if (typeof f.payload === 'string') seen.sent.push(f.payload); });
    ws.on('framereceived', (f) => { if (typeof f.payload === 'string') seen.heard.push(f.payload); });
  });
  return seen;
}

test('an idle disarmed page releases its feeds and a click on the stage brings them back', async ({ page, request }) => {
  const socket = frames(page);
  await page.clock.install();
  await open(page, 'show');
  await expect.poll(() => awake(request)).toContain('dmx');
  expect(await playing(request)).toBe(true);
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/control') posts.push(r.url()); });

  await page.clock.fastForward('01:00:00');
  expect(socket.sent.some((f) => f.includes('"activity"')), 'no input yet: no activity').toBe(false);
  await expect(notice(page)).toHaveText('Preview paused after 60 minutes without input. Click or tap to resume.');
  await expect.poll(() => awake(request)).not.toContain('dmx');
  await expect(page.locator('#panel-show .stage3d-tools .panel-tag')).toHaveText('Preview paused');
  expect(await playing(request), 'the page pauses only itself').toBe(true);

  // Every view that draws a stage says it, with the page still paused.
  // G7: Stage is Rig's Room; Music's Auto show draws no stage, nor does Effect settings outside its editor.
  for (const view of ['stage', 'rig/plan']) {
    await page.evaluate((v) => { window.location.hash = `#${v}`; }, view);
    await expect(notice(page), view).toBeVisible();
    await expect(notice(page), view).toHaveCount(1);
  }
  // G7: the DMX monitor is under Settings, Check, a place without a stage.
  await page.evaluate(() => { window.location.hash = '#settings/check'; });
  await expect(page.locator('#panel-settings .card-title', { hasText: 'DMX Monitor' })).toBeVisible();
  await expect(notice(page), 'the monitor says it on a view without a stage').toHaveCount(1);
  await page.evaluate(() => { window.location.hash = '#show'; });
  expect(await awake(request)).not.toContain('dmx');

  // The notice covers the stage and is its control: the click on the stage is the click that resumes.
  await page.locator('#panel-show .stage3d-wrap').click();
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(() => awake(request)).toContain('dmx');
  await expect(page.locator('#panel-show .stage3d-tools .panel-tag')).not.toHaveText('Preview paused');
  const activity = () => socket.sent.filter((f) => f.includes('"activity"')).length;
  expect(activity(), 'the press tells the server once').toBe(1);
  // The jump also runs out socket.io's ping wait: a press while it reconnects is not sent, the first after is.
  await page.clock.fastForward('01:00');
  await expect.poll(async () => { await page.keyboard.press('Shift'); return activity(); },
    'a minute later, the next input tells it again').toBe(2);
  await page.keyboard.press('Shift');
  expect(activity()).toBe(2);
  expect(await playing(request), 'the click starts nothing and stops nothing').toBe(true);
  expect(posts, 'the click sends no control action').toEqual([]);
});

test('a changed limit, 0 included, reaches a page that never opened Settings', async ({ page, request }) => {
  const socket = frames(page);
  await page.clock.install();
  await open(page, 'show');
  const has = (value) => () => socket.heard.some((f) => f.includes(`"idleStopMin":${value}`));

  expect((await request.put('/api/settings', { data: { outputs: { idleStopMin: 1 } } })).ok()).toBe(true);
  await expect.poll(has(1)).toBe(true);
  await page.clock.fastForward('01:00');
  await expect(notice(page)).toContainText('Preview paused after 1 minute without input.');
  await page.locator('#panel-show .stage3d-wrap').click();
  await expect(notice(page)).toHaveCount(0);

  expect((await request.put('/api/settings', { data: { outputs: { idleStopMin: 0 } } })).ok()).toBe(true);
  await expect.poll(has(0)).toBe(true);
  await page.clock.fastForward('24:00:00');
  await page.clock.fastForward('00:01');
  await expect(page.locator('.offline-veil')).toHaveCount(0);
  await expect(notice(page), '0: never paused').toHaveCount(0);
  await expect.poll(() => awake(request)).toContain('dmx');
});

// PR 9 (the operator, 2026-11-15: "fix all bugs"; a notice that moves controls when it appears): the Rig view's notice
// lies over the plan, and the plan's tools and the plan keep their places. A click on the plan resumes and does nothing else.
test('on the Rig view the idle note lies over the plan and moves neither its tools nor the plan', async ({ page }) => {
  await page.clock.install();
  await open(page, 'rig');
  const tools = page.getByRole('toolbar', { name: 'Plan tools' }), plan = page.locator('.plan-surface');
  await expect(plan).toBeVisible();
  const rect = (l) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const was = { tools: await rect(tools), plan: await rect(plan) };
  await page.clock.fastForward('01:00:00');
  await expect(notice(page)).toHaveCount(1);
  const now = { tools: await rect(tools), plan: await rect(plan), note: await rect(notice(page).locator('span')) };
  for (const part of ['tools', 'plan']) for (const key of ['x', 'y', 'w', 'h']) {
    expect(Math.abs(now[part][key] - was[part][key]), `${part} ${key}`).toBeLessThanOrEqual(0.5);
  }
  expect(now.note.y, 'over the plan').toBeGreaterThanOrEqual(now.plan.y);
  expect(now.note.y + now.note.h).toBeLessThanOrEqual(now.plan.y + now.plan.h + 0.5);
  await plan.click();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.locator('.plan-surface .stage-fixture.selected'), 'the press selected nothing on the plan').toHaveCount(0);
});

// A view without a stage: the notice lies over the DMX monitor (Settings, Check), which showed the feed the page let go.
test('on Settings, Check the idle note lies over the DMX monitor and takes no room in it; a click on the monitor resumes', async ({ page, request }) => {
  await page.clock.install();
  await open(page, 'settings/check');
  const monitor = page.locator('#panel-settings .card').filter({ has: page.locator('.card-title', { hasText: 'DMX Monitor' }) });
  await expect(monitor).toBeVisible();
  await expect.poll(() => awake(request)).toContain('dmx');
  // The card's size and each of its parts against its own corner: the log beside it grows as the server writes.
  const read = () => monitor.evaluate((card) => {
    const origin = card.getBoundingClientRect();
    const parts = [...card.children].filter((part) => !part.classList.contains('preview-paused'));
    return [[0, 0, origin.width, origin.height], ...parts.map((part) => { const r = part.getBoundingClientRect(); return [r.x - origin.x, r.y - origin.y, r.width, r.height]; })];
  });
  const close = async (was, when) => {
    const now = await read();
    expect(now.length, when).toBe(was.length);
    now.forEach((part, i) => part.forEach((value, k) => expect(Math.abs(value - was[i][k]), `${when}: part ${i}, ${'xywh'[k]}`).toBeLessThanOrEqual(0.5)));
  };
  const before = await read();
  await page.clock.fastForward('01:00:00');
  await expect(notice(page)).toHaveCount(1);
  await expect.poll(() => awake(request)).not.toContain('dmx');
  await close(before, 'paused');
  const [card, words] = await Promise.all([monitor, notice(page).locator('span')].map((l) => l.boundingBox()));
  expect(words.y, 'over the monitor').toBeGreaterThanOrEqual(card.y);
  expect(words.y + words.height).toBeLessThanOrEqual(card.y + card.height + 0.5);
  await monitor.click();
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(() => awake(request)).toContain('dmx');
  await close(before, 'resumed');
});

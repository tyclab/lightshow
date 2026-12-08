// An effect's settings on Show (the operator, 2026-12-02: "Settings on Show"). A tile whose effect has settings opens the
// editor's sheet by its pencil, from the keyboard and by a long press; a tile whose effect has none offers neither; and
// no tile moves, with the pencils or without, under the sheet or after it.

import { test, expect } from '@playwright/test';
import { open, reset, set, state, until } from './helpers.js';

const NAME = 'E2E Show settings';
const LISTED = 100, WITH_SETTINGS = 41;

const card = (page) => page.locator('.contained-effects');
const tile = (page, id) => card(page).locator(`.contained-row[data-effect="${id}"]`);
const cell = (page, id) => card(page).locator('.contained-list > li', { has: page.locator(`.contained-row[data-effect="${id}"]`) });
const pencil = (page, id) => cell(page, id).getByRole('button', { name: /^Edit / });
const pencils = (page) => card(page).getByRole('button', { name: /^Edit / });
const sheet = (page) => page.getByRole('dialog', { name: 'Edit effect' });
const library = async (request) => (await request.get('/api/effects')).json();

async function removeOwn(request) {
  for (const preset of (await library(request)).user) {
    if (preset.name === NAME) await request.delete(`/api/effects/${encodeURIComponent(preset.id)}`);
  }
}

/** Press on the middle of a tile and keep the button down. */
async function pressAndHold(page, id) {
  await tile(page, id).scrollIntoViewIfNeeded();
  const box = await tile(page, id).boundingBox();
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
  await page.mouse.down();
}

test.beforeEach(async ({ request }) => { await reset(request); await removeOwn(request); });
test.afterEach(async ({ request }) => { await reset(request); await removeOwn(request); });

test('a tile\'s pencil opens the editor: a changed value is a draft until Save, then the server and a second page have it, and Escape gives the focus back', async ({ page, context, request }) => {
  const chase = (await library(request)).builtin.find((preset) => preset.id === 'v2.chase');
  const made = await request.post('/api/effects', { data: { name: NAME, spec: chase.spec } });
  expect(made.ok()).toBe(true);
  const { preset } = await made.json();
  await set(request, { pattern: preset.id });
  await open(page, 'show');
  const second = await context.newPage();
  await open(second, 'show');

  await expect(sheet(page)).toHaveCount(0);
  await expect(pencil(page, preset.id)).toHaveAccessibleName(`Edit ${NAME}`);
  await pencil(page, preset.id).click();
  await expect(sheet(page).locator('.effect-inspector-head strong')).toHaveText(NAME);
  await expect(sheet(page).locator('.effect-inspector-head')).toContainText('On stage');

  // The change is a draft in this browser: the server keeps the saved value, also for the effect that plays.
  await sheet(page).getByLabel('Step', { exact: true }).fill('0.25');
  await expect(sheet(page).locator('.insp-dirty')).toHaveText('Changed');
  const kept = (await library(request)).user.find((p) => p.id === preset.id);
  expect(kept.spec.params.stepBeats).toBe(chase.spec.params.stepBeats);
  expect(kept.updatedAt).toBe(preset.updatedAt);
  expect((await state(request)).effects.find((e) => e.id === preset.id).updatedAt).toBe(preset.updatedAt);

  // Save stores it: the server's state names the change, its library holds the value, and the show goes on with the preset.
  await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
  const after = await until(request, (s) => s.effects.find((e) => e.id === preset.id)?.updatedAt !== preset.updatedAt);
  expect(after.pattern).toBe(preset.id);
  expect((await library(request)).user.find((p) => p.id === preset.id).spec.params.stepBeats).toBe(0.25);
  await expect(sheet(page).locator('.insp-dirty')).toHaveCount(0);

  // A second person at the page finds the saved value in the editor.
  await pencil(second, preset.id).click();
  await expect(sheet(second).getByLabel('Step', { exact: true })).toHaveValue('0.25');
  await second.close();

  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(pencil(page, preset.id)).toBeFocused();
});

test('the keyboard opens a tile\'s settings: Tab from the tile to its pencil, Enter or Space, and Escape gives the focus back to it', async ({ page, request }) => {
  await open(page, 'show');
  const search = card(page).getByRole('searchbox', { name: 'Search effects' });
  await search.fill('v2.aurora');
  await search.press('ArrowDown');
  await expect(tile(page, 'v2.aurora')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(pencil(page, 'v2.aurora')).toBeFocused();
  await expect(pencil(page, 'v2.aurora')).toHaveAccessibleName('Edit Aurora');
  await page.keyboard.press('Enter');
  await expect(sheet(page).locator('.effect-inspector-head strong')).toHaveText('Aurora');
  expect(await page.evaluate(() => !!document.activeElement.closest('.effect-sheet')), 'the focus is in the sheet').toBe(true);
  expect((await state(request)).pattern, 'opening the settings chooses nothing').toBe('chase');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(pencil(page, 'v2.aurora')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pencil(page, 'v2.aurora')).toBeFocused();

  // The tile still chooses, and from a pencil the arrow keys go on from tile to tile.
  await page.keyboard.press('Shift+Tab');
  await expect(tile(page, 'v2.aurora')).toBeFocused();
  await page.keyboard.press('Enter');
  await until(request, (s) => s.pattern === 'v2.aurora');
  await expect(sheet(page)).toHaveCount(0);
  await card(page).getByRole('button', { name: 'Clear', exact: true }).click();
  await search.press('Enter');
  await expect(tile(page, 'v2.aurora')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(pencil(page, 'v2.aurora')).toBeFocused();
  const ids = await card(page).locator('.contained-row').evaluateAll((tiles) => tiles.map((button) => button.dataset.effect));
  await page.keyboard.press('ArrowRight');
  await expect(tile(page, ids[ids.indexOf('v2.aurora') + 1])).toBeFocused();
});

test('a digit pressed in the open sheet is no shortcut of the page under it: the view and the draft stay', async ({ page }) => {
  await open(page, 'show');
  await pencil(page, 'v2.chase').click();
  const step = sheet(page).getByLabel('Step', { exact: true });
  await step.fill('0.25');
  // From a button of the sheet: a key in a field is the field's own on any view.
  await sheet(page).getByRole('button', { name: 'Close' }).focus();
  await page.keyboard.press('7');
  await expect(page.locator('#panel-show')).toBeVisible();
  await expect(page).toHaveURL(/#show$/);
  await expect(sheet(page)).toBeVisible();
  await expect(step).toHaveValue('0.25');
});

test('a tile whose effect has no settings has no edit action, and a long press on it is a tap', async ({ page, request }) => {
  await open(page, 'show');
  await expect(pencils(page)).toHaveCount(WITH_SETTINGS);
  const editable = new Set((await library(request)).builtin.filter((preset) => preset.spec).map((preset) => preset.id));
  const tiles = await card(page).locator('.contained-list > li').evaluateAll((items) => items.map((item) => ({
    id: item.querySelector('.contained-row').dataset.effect, buttons: item.querySelectorAll('button').length })));
  expect(tiles).toHaveLength(LISTED);
  for (const { id, buttons } of tiles) expect(buttons, id).toBe(editable.has(id) ? 2 : 1);
  expect(tiles.filter(({ buttons }) => buttons === 1)).toHaveLength(LISTED - WITH_SETTINGS);

  await expect(cell(page, 'wave').getByRole('button')).toHaveCount(1);
  await pressAndHold(page, 'wave');
  await page.waitForTimeout(800);
  await expect(sheet(page)).toHaveCount(0);
  expect((await state(request)).pattern).toBe('chase');
  await page.mouse.up();
  await until(request, (s) => s.pattern === 'wave');
  await expect(sheet(page)).toHaveCount(0);
});

test('a long press on a tile with settings opens them and chooses nothing; the keyboard chooses the tile afterwards', async ({ page, request }) => {
  await open(page, 'show');
  await expect(pencil(page, 'v2.aurora')).toBeVisible();
  await pressAndHold(page, 'v2.aurora');
  await expect(sheet(page).locator('.effect-inspector-head strong')).toHaveText('Aurora');
  await page.mouse.up();
  await expect(sheet(page)).toBeVisible();
  expect((await state(request)).pattern).toBe('chase');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(tile(page, 'v2.aurora')).toBeFocused();
  await page.keyboard.press('Enter');
  await until(request, (s) => s.pattern === 'v2.aurora');
});

test('no tile moves: the same boxes before the pencils arrive, with them, under the open sheet and after it, and one box for both kinds', async ({ page }) => {
  // The tiles come with the state, the pencils with the library: hold the library back to measure the tiles without them.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/effects', async (route) => { await held; await route.continue(); });
  await open(page, 'show');
  const cells = card(page).locator('.contained-list > li');
  await expect(cells).toHaveCount(LISTED);
  // Tiles against their list and the cards against the page, so a scrolled list or page is no movement.
  const boxes = () => page.evaluate(() => {
    const round = (n) => Math.round(n * 100) / 100;
    const within = (el, frame) => {
      const a = el.getBoundingClientRect(), b = frame.getBoundingClientRect();
      return [round(a.x - b.x), round(a.y - b.y), round(a.width), round(a.height)];
    };
    const list = document.querySelector('.contained-list'), main = document.getElementById('main');
    return {
      cards: ['.contained-effects', '.contained-scroll', '.show-room', '.show-palettes', '.background-controls'].map((selector) => within(document.querySelector(selector), main)),
      tiles: [...list.children].map((item) => {
        const button = item.querySelector('.contained-row');
        return { id: button.dataset.effect, cell: within(item, list), tile: within(button, list), icon: within(button.querySelector('.effect-icon'), item),
          text: within(button.querySelector('.contained-row-text'), item), marked: !!button.querySelector('.contained-row-mark, .contained-rapid') };
      }),
    };
  });
  await expect(pencils(page)).toHaveCount(0);
  const bare = await boxes();
  release();
  await expect(pencils(page)).toHaveCount(WITH_SETTINGS);
  const drawn = await boxes();
  expect(drawn, 'the pencils arrive and nothing moves').toEqual(bare);

  // One box for both kinds: the tile fills its cell, the columns are one width, a row of the grid one height, and the
  // symbol and the name stand at the same place in a tile with a pencil and in one without.
  const edits = await cells.evaluateAll((items) => items.map((item) => {
    const edit = item.querySelector('button[aria-label^="Edit "]');
    if (!edit) return null;
    const a = edit.getBoundingClientRect(), b = item.getBoundingClientRect();
    return { left: a.left - b.left, right: b.right - a.right, top: a.top - b.top, bottom: b.bottom - a.bottom, width: a.width };
  }));
  expect(edits.filter(Boolean)).toHaveLength(WITH_SETTINGS);
  const plain = drawn.tiles.filter((tile) => !tile.marked);
  const edited = (tile) => !!edits[drawn.tiles.indexOf(tile)];
  expect([plain.some(edited), plain.some((tile) => !edited(tile))], 'both kinds are measured').toEqual([true, true]);
  // A column's width is a fraction of the list's, laid out to a 64th of a pixel: equal within a tenth.
  const same = (value, other, what) => expect(Math.abs(value - other), `${what}: ${value} and ${other}`).toBeLessThan(0.1);
  const first = drawn.tiles[0];
  for (const [i, { id, cell: [, y, width, height], tile: button, icon, text }] of drawn.tiles.entries()) {
    expect(button, `${id}: the tile fills its cell`).toEqual(drawn.tiles[i].cell);
    same(width, first.cell[2], `${id}: one width`);
    same(height, drawn.tiles.find((other) => other.cell[1] === y).cell[3], `${id}: one height in its row`);
    for (const part of [0, 2, 3]) same(icon[part], first.icon[part], `${id}: the symbol`);
    same(text[0], first.text[0], `${id}: the name starts`);
    if (!drawn.tiles[i].marked) same(text[2], plain[0].text[2], `${id}: the name's room`);
    const edit = edits[i];
    if (!edit) continue;
    // The pencil lies over the room the tile keeps at its end, as tall as the tile, and clear of the name.
    expect(Math.abs(edit.right), id).toBeLessThan(0.5);
    expect(Math.abs(edit.top) + Math.abs(edit.bottom), id).toBeLessThan(0.5);
    expect(edit.left, `${id}: the name ends before the pencil`).toBeGreaterThanOrEqual(text[0] + text[2] - 0.5);
  }

  await pencil(page, 'v2.aurora').click();
  await expect(sheet(page)).toBeVisible();
  expect(await boxes(), 'under the open sheet').toEqual(drawn);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  expect(await boxes(), 'after the sheet').toEqual(drawn);
});

// The deleted preset's tile leaves with the server's state, before the sheet closes or after it: either way the focus
// goes to the tile of what plays, never back to the tile that leaves and with it to the page.
for (const order of ['the tile leaves before the sheet closes', 'the sheet closes before the tile leaves']) {
  test(`a preset deleted from its own sheet leaves the focus on a tile of the list: ${order}`, async ({ page, request }) => {
    const chase = (await library(request)).builtin.find((preset) => preset.id === 'v2.chase');
    const { preset } = await (await request.post('/api/effects', { data: { name: NAME, spec: chase.spec } })).json();
    await set(request, { pattern: 'v2.aurora' });
    let hold = false;
    const kept = [];
    if (order.startsWith('the tile')) {
      await page.route('**/api/effects/*', async (route) => {
        if (route.request().method() !== 'DELETE') { await route.fallback(); return; }
        const response = await route.fetch();
        await expect(tile(page, preset.id)).toHaveCount(0);
        await route.fulfill({ response });
      });
    } else {
      await page.routeWebSocket(/socket\.io/, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((message) => server.send(message));
        server.onMessage((message) => { if (hold) kept.push(() => socket.send(message)); else socket.send(message); });
      });
    }
    await open(page, 'show');
    await pencil(page, preset.id).click();
    await expect(sheet(page).locator('.effect-inspector-head strong')).toHaveText(NAME);
    hold = true;
    await sheet(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    if (!order.startsWith('the tile')) await expect(tile(page, preset.id), 'the state that takes the tile is still on its way').toHaveCount(1);
    hold = false;
    for (const send of kept) send();
    await expect(tile(page, preset.id)).toHaveCount(0);
    await expect(tile(page, 'v2.aurora')).toBeFocused();
  });
}

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });

  test('a tile\'s pencil is a target of 44 px that a tap opens, and the tile keeps one box with it or without', async ({ page }) => {
    await open(page, 'show');
    await expect(pencils(page)).toHaveCount(WITH_SETTINGS);
    const sizes = await pencils(page).evaluateAll((buttons) => buttons.map((button) => { const r = button.getBoundingClientRect(); return Math.min(r.width, r.height); }));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
    const [withPencil, without] = await Promise.all([cell(page, 'v2.aurora'), cell(page, 'wave')].map((item) => item.boundingBox()));
    expect(withPencil.width).toBe(without.width);
    await pencil(page, 'v2.aurora').tap();
    await expect(sheet(page).locator('.effect-inspector-head strong')).toHaveText('Aurora');
  });
});

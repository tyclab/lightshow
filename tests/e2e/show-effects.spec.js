import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { control, open, reset, set, state, until } from './helpers.js';

const box = (page) => page.locator('.contained-effects');
const row = (page, id) => box(page).locator(`.contained-row[data-effect="${id}"]`);
// The catalogue's utility family (own.energy): Show leaves it to pads, cues and the API.
const UTILITY = ['energy.whiteStrobe', 'energy.colorStrobe', 'energy.blinder', 'energy.uvWash', 'energy.kill', 'energy.glow', 'palette-strobe',
  'overlay.all', 'overlay.step', 'overlay.scatter', 'overlay.zone'];
const LISTED = 100;

test.beforeEach(async ({ request }) => { await reset(request); });
test.afterEach(async ({ request }) => { await reset(request); });

test('Show filters the complete effects list and keeps the live selection visible above it', async ({ page, request }) => {
  await open(page, 'show');
  const effects = box(page), search = effects.getByRole('searchbox', { name: 'Search effects' });
  await expect(row(page, 'chase')).toBeVisible();
  const total = await effects.locator('.contained-row').count();
  expect(total).toBe(LISTED);
  await expect(effects.locator('.contained-count')).toHaveText(`${total} effects`);
  await expect(effects.locator('.contained-current-name')).toHaveText('Chase →');
  expect(await effects.locator('.contained-scroll').evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  await search.fill('groove wave');
  await expect(effects.locator('.contained-row')).toHaveCount(1);
  await expect(effects.locator('.contained-count')).toHaveText(`1 of ${total} effects`);
  await expect(effects.locator('.contained-current-context')).toHaveText('Outside these results');
  await row(page, 'v2.grooveWave').click();
  await until(request, (s) => s.pattern === 'v2.grooveWave');
  await expect(row(page, 'v2.grooveWave')).toHaveAttribute('aria-current', 'true');
  await expect(effects.locator('.contained-current-name')).toHaveText('Groove Wave');
  await expect(search).toHaveValue('groove wave');

  await search.fill('no effect has this name');
  await expect(effects.locator('.contained-empty')).toBeVisible();
  await expect(effects.locator('.contained-current-name')).toHaveText('Groove Wave');
  await set(request, { pattern: 'v2.aurora' });
  await expect(effects.locator('.contained-current-name')).toHaveText('Aurora');
  await effects.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(search).toBeFocused();
  await expect(effects.locator('.contained-row')).toHaveCount(total);
  await expect(row(page, 'v2.aurora')).toHaveAttribute('aria-current', 'true');
});

// Show v3 fixes, PR 9 (operator 2026-11-15, "fix all bugs"): the header's picker listed the quick deck first; Show's list
// does now, so a starred look is one tap away again. Starring stays in Effect settings.
// One list since 2026-11-17 (the operator, asked about the empty spot the deck's last row left: "One list"): the deck
// leads the same list, each effect is in it once, and no row but the last ends early.
test('a look starred in Effect settings leads Show\'s one list, every effect is in it once with no gap, and a search lists its matches', async ({ page }) => {
  await open(page, 'effects');
  const star = page.locator('#panel-effects').getByRole('button', { name: 'Favourite Aurora', exact: true });
  await star.first().click();
  await expect(star.first()).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/#show');
  const effects = box(page), list = effects.getByRole('list', { name: 'Effects', exact: true });
  // A tile's own button: beside it stands its pencil where the effect has settings (show-settings.spec.js).
  const tileButtons = list.locator('.contained-row');
  await expect(effects.getByRole('list')).toHaveCount(1);
  await expect(tileButtons.first()).toHaveAttribute('data-effect', 'v2.aurora');
  await expect(tileButtons).toHaveCount(LISTED);
  const ids = await tileButtons.evaluateAll((buttons) => buttons.map((button) => button.dataset.effect));
  expect(new Set(ids).size, 'each effect once').toBe(LISTED);
  // Every row but the last is full: no tile starts a new row while the one before it has room.
  const tiles = await list.locator('li').evaluateAll((items) => items.map((item) => { const r = item.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }));
  const columns = await list.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  const perRow = new Map();
  for (const [, top] of tiles) perRow.set(top, (perRow.get(top) || 0) + 1);
  const counts = [...perRow.values()];
  expect(counts.slice(0, -1).every((count) => count === columns), `rows of ${columns}: ${counts.join(' ')}`).toBe(true);
  await tileButtons.first().click();
  await until(page.request, (s) => s.pattern === 'v2.aurora');
  await effects.getByRole('searchbox', { name: 'Search effects' }).fill('aurora');
  await expect(tileButtons).toHaveCount(1);
  await effects.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(tileButtons.first()).toHaveAttribute('data-effect', 'v2.aurora');
  await expect(tileButtons).toHaveCount(LISTED);
});

test('keyboard browsing reaches both ends and selecting keeps the global controls unchanged', async ({ page, request }) => {
  const taps = [];
  page.on('websocket', (socket) => socket.on('framesent', (event) => {
    if (String(event.payload).startsWith('42["tap"')) taps.push(event.payload);
  }));
  await control(request, 'stop');
  await control(request, 'freeze');
  await control(request, 'blackout');
  const before = await state(request);
  await open(page, 'show');
  const effects = box(page), search = effects.getByRole('searchbox', { name: 'Search effects' });
  const rows = effects.locator('.contained-row');
  await search.press('Enter');
  await expect(row(page, 'chase')).toBeFocused();
  await page.keyboard.press('End');
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(rows.first()).toBeFocused();
  // Tiles in columns (the operator, 2026-11-14: "1-5 next to each other"): left and right step, up and down go by a row.
  const columns = await effects.getByRole('list', { name: 'Effects', exact: true }).evaluate((list) => getComputedStyle(list).gridTemplateColumns.split(' ').length);
  expect(columns).toBeGreaterThan(1);
  await page.keyboard.press('ArrowRight');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1 + columns)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  await search.fill('v2.aurora');
  await search.press('ArrowDown');
  await expect(row(page, 'v2.aurora')).toBeFocused();
  await page.keyboard.press('Space');
  const after = await until(request, (s) => s.pattern === 'v2.aurora');
  for (const key of ['armed', 'running', 'masterBlackout', 'masterDimmer']) expect(after[key]).toEqual(before[key]);
  expect(after.control.frozen).toBe(true);
  await page.keyboard.press('Escape');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(effects.locator('.contained-row[tabindex="0"]')).toHaveCount(1);
  await row(page, 'v2.aurora').click();
  await set(request, { pattern: 'chase' });
  await expect(effects.locator('.contained-current-name')).toHaveText('Chase →');
  await page.keyboard.press('Space');
  await until(request, (s) => s.pattern === 'v2.aurora');
  expect(taps).toEqual([]);
});

test('rapid effects require a successful acknowledgement and cancelling restores the row focus', async ({ page, request }) => {
  // The isolated test server has no physical outputs; disarmed previews intentionally need no acknowledgement.
  await control(request, 'arm');
  expect((await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: false } } })).ok()).toBe(true);
  expect((await state(request)).safety.photosensitivityAcknowledged).toBe(false);
  await open(page, 'show');
  await box(page).getByRole('searchbox', { name: 'Search effects' }).fill('v2.scatterStrobe');
  const rapid = row(page, 'v2.scatterStrobe');
  await rapid.click();
  const dialog = page.getByRole('alertdialog', { name: 'Rapid flashing' });
  await expect(dialog).toBeVisible();
  expect((await state(request)).pattern).toBe('chase');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rapid).toBeFocused();
  expect((await state(request)).safety.photosensitivityAcknowledged).toBe(false);

  await page.route('**/api/safety/acknowledge', (route) => route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } }), { times: 1 });
  await rapid.click();
  const [failed] = await Promise.all([
    page.waitForResponse('**/api/safety/acknowledge'),
    dialog.getByRole('button', { name: 'I understand — play it' }).click(),
  ]);
  expect(failed.status()).toBe(503);
  await expect(dialog).toHaveCount(0);
  expect((await state(request)).pattern).toBe('chase');
  expect((await state(request)).safety.photosensitivityAcknowledged).toBe(false);

  await rapid.click();
  await dialog.getByRole('button', { name: 'I understand — play it' }).click();
  const after = await until(request, (s) => s.pattern === 'v2.scatterStrobe');
  expect(after.armed).toBe(true);
  expect(after.safety.photosensitivityAcknowledged).toBe(true);
  await expect(rapid).toHaveAttribute('aria-current', 'true');
});

test('saved presets appear live in Show and are selectable without reloading', async ({ page, request }) => {
  await open(page, 'show');
  const effects = box(page);
  await expect(row(page, 'chase')).toBeVisible();
  const total = await effects.locator('.contained-row').count();
  const response = await request.post('/api/effects', { data: { name: 'Show saved wash', spec: {
    kind: 'v2.wash', params: {}, palette: ['#FF9900', '#0044FF'], brightness: 1,
  } } });
  expect(response.ok()).toBe(true);
  const { preset } = await response.json();
  try {
    await expect(effects.locator('.contained-count')).toHaveText(`${total + 1} effects`);
    await effects.getByRole('searchbox', { name: 'Search effects' }).fill('Show saved wash');
    await expect(effects.locator('.contained-row')).toHaveCount(1);
    await row(page, preset.id).click();
    await until(request, (s) => s.pattern === preset.id);
    await expect(effects.locator('.contained-current-name')).toHaveText('Show saved wash');
  } finally {
    await reset(request);
    await request.delete(`/api/effects/${encodeURIComponent(preset.id)}`);
  }
  await expect(effects.locator('.contained-empty')).toBeVisible();
  await effects.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(effects.locator('.contained-count')).toHaveText(`${total} effects`);
});

/** A picture sender on the isolated server's socket, as tests/e2e/top-bar.spec.js feeds one. */
async function pictureFeed(baseURL) {
  const socket = io(baseURL, { auth: { protocol: 2 }, transports: ['websocket'] });
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  const ask = (event, payload) => (payload === undefined ? socket.timeout(5000).emitWithAck(event) : socket.timeout(5000).emitWithAck(event, payload));
  const units = await ask('picture:units');
  let lease = null, timer = null;
  const feed = {
    async start() {
      lease = await ask('picture:claim', { signature: units.signature });
      expect(lease.ok, JSON.stringify(lease)).toBe(true);
      const send = () => ask('picture:frame', { leaseId: lease.leaseId, data: new Uint8Array(units.units * 3).fill(200) });
      await send();
      timer = setInterval(() => send().catch(() => {}), 250);
    },
    /** No more frames: the lease runs out after its two seconds. */
    pause() { clearInterval(timer); timer = null; },
    async release() { feed.pause(); await ask('picture:release', { leaseId: lease.leaseId }); },
    close() { feed.pause(); socket.close(); },
  };
  return feed;
}

// G5 (2026-11-15): "i dont like the defauilt that the scene just playing until conditions for the visulaisizter or shquid are
// matched". Under Visualizer the card is one sentence, met or not, with nothing to choose; without a picture an amber line says why.
test('the Effects box follows the picture source, the picture, Stop and Freeze, and says why the picture is missing', async ({ page, request, baseURL }) => {
  const { settings } = await (await request.get('/api/settings')).json();
  const feed = await pictureFeed(baseURL);
  const effects = box(page), sentence = page.locator('.contained-picture p[role="status"]').first(), line = effects.locator('.unmet-line');
  const label = effects.locator('.contained-current-label'), hint = effects.locator('.contained-hint');
  const segment = page.getByRole('group', { name: 'Picture source' }).locator('[data-source="visualizer"]');
  const picture = 'the Visualizer picture paints the room; effects are chosen here while the picture source is Effects.';
  const painting = `T${picture.slice(1)}`;
  const noSender = /^Visualizer: no picture sender since \d\d:\d\d:\d\d$/;
  try {
    // A picture lease needs armed outputs: this server has none.
    expect((await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: true } } })).ok()).toBe(true);
    await control(request, 'arm');
    await request.post('/api/picture/source', { data: { source: 'visualizer' } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, 'show');
    await expect(sentence).toHaveText(painting);
    await expect(line).toHaveText(noSender);
    await expect(segment).toHaveClass(/\bunmet\b/);
    await expect(segment).toHaveAttribute('title', noSender);
    await expect(effects.locator('.contained-row, input, [role="switch"], .contained-current')).toHaveCount(0);

    await feed.start();
    await expect(line, 'the picture arrives: no line').toHaveCount(0);
    await expect(segment).not.toHaveClass(/\bunmet\b/);
    await expect(segment).toHaveAttribute('title', /^Visualizer picture on \d+ lamp cells$/);
    await expect(sentence).toHaveText(painting);
    await expect(effects.locator('.contained-row, input, button, [role="switch"], .contained-current')).toHaveCount(0);
    // The short picture cards sit below the full-width room, with the colours switch over Background.
    const card = await effects.boundingBox(), background = await page.locator('.background-controls').boundingBox();
    const colours = await page.locator('.bands-picture').boundingBox(), stage = await page.locator('.show-room').boundingBox();
    expect(card.height).toBeLessThan(150);
    expect(colours.height).toBeLessThan(150);
    expect(card.y).toBeGreaterThanOrEqual(stage.y + stage.height);
    expect(card.y - stage.y - stage.height).toBeLessThan(20);
    expect(colours.x).toBeGreaterThanOrEqual(card.x + card.width);
    expect(colours.y).toBeGreaterThanOrEqual(stage.y + stage.height);
    expect(background.y - colours.y - colours.height).toBeGreaterThan(0);
    expect(background.y - colours.y - colours.height).toBeLessThan(20);

    await feed.release();
    await expect(line, 'released: no sender').toHaveText(noSender);
    await expect(sentence, 'and no promise of the main effect').toHaveText(painting);
    await expect(label).toHaveCount(0);

    await feed.start();
    await expect(line).toHaveCount(0);
    feed.pause();
    await expect(line, 'the lease expired').toHaveText(noSender, { timeout: 8000 });
    await expect(sentence).toHaveText(painting);

    await feed.start();
    await expect(line).toHaveCount(0);
    await request.post('/api/picture/source', { data: { source: 'effects' } });
    await expect(label).toHaveText('Current effect');
    await expect(effects.getByRole('searchbox', { name: 'Search effects' })).toBeVisible();
    await expect(sentence).toHaveCount(0);
    await expect(line).toHaveCount(0);

    await request.post('/api/picture/source', { data: { source: 'visualizer' } });
    await expect(sentence).toHaveText(painting);
    await expect(line).toHaveCount(0);
    await control(request, 'stop');
    await expect(sentence).toHaveText(`The show is stopped. When the show plays, ${picture}`);
    await control(request, 'start', 'look');
    await expect(sentence).toHaveText(painting);

    // Freeze while the picture arrives, then let it expire: Freeze still holds the picture, the line says it is gone.
    await control(request, 'freeze');
    await expect(sentence).toHaveText(`The picture is frozen. After Resume, ${picture}`);
    feed.pause();
    await expect(line).toHaveText(noSender, { timeout: 8000 });
    await expect(sentence).toHaveText(`The picture is frozen. After Resume, ${picture}`);
    await expect(hint).toHaveCount(0);
    const before = await state(request);
    await set(request, { pattern: 'v2.aurora' });
    const after = await until(request, (s) => s.pattern === 'v2.aurora');
    for (const key of ['armed', 'running', 'masterBlackout', 'masterDimmer']) expect(after[key]).toEqual(before[key]);
    expect(after.control.frozen).toBe(true);
    expect(after.control.blackout).toBe(before.control.blackout);
    expect(after.picture.source).toBe('visualizer');

    // Frozen before the picture arrives.
    await feed.start();
    await expect(line).toHaveCount(0);
    await expect(sentence).toHaveText(`The picture is frozen. After Resume, ${picture}`);
    await control(request, 'resume');
    await expect(sentence).toHaveText(painting);
  } finally {
    feed.close();
    await control(request, 'disarm');
    await request.post('/api/picture/source', { data: { source: 'effects' } });
    await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: !!settings.safety.photosensitivityAcknowledged } } });
  }
});

// Stopped, the stage moves only once Play starts the show (the operator, 2026-11-17), so the hint says when the pick plays.
test('a pick while stopped is named as selected, with when it plays', async ({ page, request }) => {
  await control(request, 'stop');
  await open(page, 'show');
  const effects = box(page);
  await expect(effects.locator('.contained-current-label')).toHaveText('Selected effect');
  await expect(effects.locator('.contained-hint')).toHaveText('The show is stopped. The selected effect plays when the show plays.');
  await row(page, 'v2.aurora').click();
  const after = await until(request, (s) => s.pattern === 'v2.aurora');
  expect(after.running).toBe(false);
  await expect(effects.locator('.contained-current-name')).toHaveText('Aurora');
  await expect(effects.locator('.contained-current-label')).toHaveText('Selected effect');
  await control(request, 'start', 'look');
  await expect(effects.locator('.contained-current-label')).toHaveText('Current effect');
  await expect(effects.locator('.contained-hint')).toHaveCount(0);
});

// G3: the header's picker is gone (it omitted them too); Show's list is where effects are chosen.
test('Show omits the utility effects and still names one that is selected', async ({ page, request }) => {
  await open(page, 'show');
  const effects = box(page);
  await expect(row(page, 'chase')).toBeVisible();
  for (const id of UTILITY) await expect(row(page, id), id).toHaveCount(0);
  await expect(effects.locator('.contained-row')).toHaveCount(LISTED);
  await expect(effects.locator('.contained-count')).toHaveText(`${LISTED} effects`);

  // A look whose effect is one of them still plays from the API, and Show names it.
  await set(request, { pattern: 'energy.uvWash' });
  await expect(effects.locator('.contained-current-name')).toHaveText('UV Wash');
  expect((await state(request)).pattern).toBe('energy.uvWash');

  // The Effect settings view keeps them.
  await page.evaluate(() => { window.location.hash = '#effects'; });
  await expect(page.locator('.effects-catalogue .pattern-btn .name').filter({ hasText: /^UV Wash/ })).toHaveCount(1);
});

test('tiles that share a name differ in their visible text, and a unique name keeps one line', async ({ page }) => {
  await open(page, 'show');
  await expect(row(page, 'chase')).toBeVisible();
  const tiles = await box(page).locator('.contained-row').evaluateAll((buttons) => buttons.map((button) => {
    const second = button.querySelector('.contained-row-family');
    return { id: button.dataset.effect, name: button.querySelector('.contained-row-title').textContent,
      second: second && second.checkVisibility() ? second.textContent : null };
  }));
  const byName = Map.groupBy(tiles, (tile) => tile.name);
  const shared = [...byName.values()].filter((group) => group.length > 1).flat();
  expect(shared.map((tile) => tile.id).sort(), 'the names Show lists more than once').toEqual(['breathe', 'fire', 'fireworks', 'impact',
    'party.fire', 'rain', 'swirl', 'v2.breathe', 'v2.fire', 'v2.fireworks', 'v2.impact', 'v2.rain', 'v2.swirl']);
  for (const group of byName.values()) {
    if (group.length === 1) { expect(group[0].second, `${group[0].id} has one line`).toBeNull(); continue; }
    const texts = group.map((tile) => `${tile.name} ${tile.second}`);
    expect(group.every((tile) => tile.second), `${group[0].name}: a second line on each`).toBe(true);
    expect(new Set(texts).size, `${group[0].name}: ${texts.join(' / ')}`).toBe(group.length);
  }
  const second = (id) => tiles.find((tile) => tile.id === id).second;
  expect([second('breathe'), second('v2.breathe'), second('party.fire')]).toEqual(['Classic', 'Spatial', 'Party Looks']);
});

test('the Effects card puts its count in the title row and the selected effect beside the search', async ({ page, request }) => {
  await control(request, 'stop');
  const effects = box(page);
  for (const [width, height, oneRow] of [[1440, 900, true], [390, 844, false]]) {
    await page.setViewportSize({ width, height });
    await open(page, 'show');
    const search = effects.getByRole('searchbox', { name: 'Search effects' });
    await expect(search).toHaveAttribute('placeholder', 'Name, description or tag');
    await expect(effects.getByText('Search effects', { exact: true }), 'no visible label: the field names itself').toHaveCount(0);
    const [title, count, current, field, card] = await Promise.all([effects.getByRole('heading', { name: 'Effects' }), effects.locator('.contained-count'),
      effects.locator('.contained-current'), search, effects].map((l) => l.boundingBox()));
    expect(count.y, `${width}: the count in the title row`).toBeLessThan(title.y + title.height);
    expect(count.y + count.height).toBeGreaterThan(title.y);
    expect(count.x).toBeGreaterThan(title.x + title.width);
    if (oneRow) {
      expect(field.x, `${width}: the search beside the selected effect`).toBeGreaterThanOrEqual(current.x + current.width);
      expect(field.y).toBeLessThan(current.y + current.height);
    } else {
      expect(field.y, `${width}: wrapped under the selected effect`).toBeGreaterThanOrEqual(current.y + current.height);
    }
    for (const part of [count, current, field]) expect(part.x + part.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
  }
});

// Show v3 fixes, G3: effects are chosen in Show's list; E goes there from any view, except while typing, under a modal
// or while the card offers nothing to choose (under Visualizer, the picture arriving or not: G5).
test('E shows Show with its effects search ready, and does nothing while typing, under a modal or with the Visualizer picture', async ({ page, request, baseURL }) => {
  const search = () => box(page).getByRole('searchbox', { name: 'Search effects' });
  await open(page, 'perform');
  await page.locator('body').press('e');
  await expect(page.locator('#panel-show')).toBeVisible();
  await expect(page).toHaveURL(/#show$/);
  await expect(search()).toBeFocused();
  await page.keyboard.type('swirl');
  await expect(search()).toHaveValue('swirl');

  // Typing in a field: the e is the field's.
  await page.goto('/#effects');
  const field = page.locator('#panel-effects').getByRole('searchbox', { name: 'Search effects' });
  await field.focus();
  await page.keyboard.press('e');
  await expect(field).toHaveValue('e');
  await expect(page).toHaveURL(/#effects\/catalogue$/);

  // Under a modal dialog (the Arm acknowledgement).
  await page.locator('.app-header').getByRole('button', { name: 'Arm', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Rapid flashing' });
  await expect(dialog).toBeVisible();
  await dialog.press('e');
  await expect(page).toHaveURL(/#effects\/catalogue$/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  // Under Visualizer Show's card is one sentence with nothing to choose, the picture arriving or not (G5).
  const { settings } = await (await request.get('/api/settings')).json();
  const feed = await pictureFeed(baseURL);
  try {
    expect((await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: true } } })).ok()).toBe(true);
    await control(request, 'arm');
    await request.post('/api/picture/source', { data: { source: 'visualizer' } });
    await feed.start();
    await page.goto('/#perform');
    await page.locator('#panel-perform').waitFor();
    // The page knows the picture arrives once the segment says so.
    const segment = page.getByRole('group', { name: 'Picture source' }).locator('[data-source="visualizer"]');
    await expect(segment).toHaveAttribute('title', /^Visualizer picture on \d+ lamp cells$/);
    await page.locator('body').press('e');
    await expect(page.locator('#panel-perform')).toBeVisible();
    await expect(page).toHaveURL(/#perform(\/\w+)?$/);
    await feed.release();
    await expect(segment).toHaveAttribute('title', /^Visualizer: no picture sender since \d\d:\d\d:\d\d$/);
    await page.locator('body').press('e');
    await expect(page).toHaveURL(/#perform(\/\w+)?$/, { timeout: 1000 });
    await request.post('/api/picture/source', { data: { source: 'effects' } });
    await expect(segment).not.toHaveAttribute('aria-pressed', 'true');
    await page.locator('body').press('e');
    await expect(search(), 'Effects offers the list, so E goes to it').toBeFocused();
  } finally {
    feed.close();
    await control(request, 'disarm');
    await request.post('/api/picture/source', { data: { source: 'effects' } });
    await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: !!settings.safety.photosensitivityAcknowledged } } });
  }
});

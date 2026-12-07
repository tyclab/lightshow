import { test, expect } from '@playwright/test';
import { open, reset, set } from './helpers.js';

// The room has the full width; effects and palettes follow it, side by side where they fit. There the stage
// gives way to the effects (the operator, 2026-12-05, "Limit height"): it takes the height the window leaves above four
// rows of the list, between 15rem and the height it has by itself, a third of its width or two fifths of the window.
const SHOW_SIZES = [[320, 844], [390, 844], [768, 1024], [1100, 900], [1280, 720], [1440, 900], [1701, 1370], [1920, 1080],
  [2560, 1440]];

/** Twice the page's text: what a reader who needs larger text sets. */
const largeText = (page) => page.addStyleTag({ content: 'html, body { font-size: 28px !important; }' });

/** Waits until the sticky bars' published heights match the bars, as the view's height reads them. */
const barsSettled = (page) => expect.poll(() => page.evaluate(() => [['header', '.app-header'], ['views', '.mode-nav']]
  .every(([bar, selector]) => Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${bar}-height`))
    - document.querySelector(selector).getBoundingClientRect().height) < 0.5))).toBe(true);

/** Card edges, the controls outside their card (a scroll box stands in for what it holds), the floors and the page's own sizes. */
const showLayout = (page) => page.evaluate(() => {
  const rect = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right } : null; };
  const cards = ['.show-room', '.contained-effects', '.show-palettes', '.show-fold', '.background-controls'];
  const outside = [];
  for (const selector of cards) {
    const card = document.querySelector(selector);
    if (!card) { outside.push(`${selector} missing`); continue; }
    const c = card.getBoundingClientRect();
    if (c.left < -0.5 || c.right > document.documentElement.clientWidth + 0.5) outside.push(`${selector} beyond the page`);
    for (const control of card.querySelectorAll('button, input, select, a[href], [role="switch"], .colour-wheel-disc, canvas')) {
      let box = control;
      for (let p = control.parentElement; p && p !== card; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) box = p;
      const b = box.getBoundingClientRect();
      if ((b.width || b.height) && (b.left < c.left - 0.5 || b.right > c.right + 0.5 || b.top < c.top - 0.5 || b.bottom > c.bottom + 0.5)) {
        outside.push(`${selector} ${box.tagName} ${box.className}`);
      }
    }
  }
  const view = document.querySelector('.show-view'), list = document.querySelector('.contained-scroll'), grid = document.querySelector('.contained-list');
  const tiles = [...grid.children], tile = tiles[0].getBoundingClientRect();
  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  const rowGap = parseFloat(getComputedStyle(grid).rowGap) || 0;
  return {
    body: rect('.show-body'), room: rect('.show-room'), effects: rect('.contained-effects'), palettes: rect('.show-palettes'), fold: rect('.show-fold'),
    background: rect('.background-controls'), wrap: rect('.show-room .stage3d-wrap'), outside, columns,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    fourRows: 4 * tile.height + 3 * rowGap, list: list.clientHeight,
    paletteList: rect('.show-palettes .band-palette-list'),
    palettesHidden: (() => { const l = document.querySelector('.show-palettes .band-palette-list'); return l.scrollHeight - l.clientHeight; })(),
    paletteCap: (() => { const l = document.querySelector('.show-palettes .band-palette-list'), t = l.querySelector('.band-palette');
      return 7 * parseFloat(getComputedStyle(t).minHeight) + 6 * (parseFloat(getComputedStyle(l).rowGap) || 0); })(),
    listTop: list.getBoundingClientRect().top + window.scrollY, window: window.innerHeight, tall: Math.max(rect('.show-room .stage3d-wrap').w / 3, 0.4 * window.innerHeight),
    twoColumns: view.clientWidth >= 68.75 * parseFloat(getComputedStyle(view).fontSize),
    scrollHeight: document.documentElement.scrollHeight, scrollWidth: document.documentElement.scrollWidth,
  };
});

/** The floors of the stage and the list, and the order of the cards in one column or in two. */
function expectArrangement(m, label = '') {
  const { room, effects, palettes, fold, background } = m;
  expect(m.outside, label).toEqual([]);
  expect(m.wrap.h, `${label} the preview keeps 15rem`).toBeGreaterThanOrEqual(15 * m.rem - 0.5);
  if (m.twoColumns) {
    expect(m.wrap.h, `${label} the preview is no taller than by itself`).toBeLessThanOrEqual(m.tall + 0.5);
    // Above its floor the stage has given way far enough, and by no more than the page's bottom margin and a row. From the
    // page's own top: a click may have scrolled it.
    const rowsEnd = m.listTop + m.fourRows;
    if (m.wrap.h > 15 * m.rem + 0.5) expect(rowsEnd, `${label} four rows of effects on the first screen`).toBeLessThanOrEqual(m.window + 0.5);
    if (m.wrap.h < m.tall - 0.5 && m.wrap.h > 15 * m.rem + 0.5) expect(m.window - rowsEnd, `${label} the stage takes what the rows leave`).toBeLessThan(5 * m.rem);
  } else expect(m.wrap.h, `${label} the preview is never flatter than 3:1`).toBeGreaterThanOrEqual(m.wrap.w / 3 - 0.5);
  expect(m.list, `${label} the effects list keeps four rows of tiles`).toBeGreaterThanOrEqual(m.fourRows - 0.5);
  expect(Math.abs(room.w - m.body.w), `${label} the room uses the full width`).toBeLessThan(1);
  if (m.twoColumns) expect(m.palettesHidden, `${label} every palette shows beside the effects`).toBeLessThanOrEqual(1);
  else expect(m.paletteList.h, `${label} at most seven rows of palettes in one column of cards`).toBeLessThanOrEqual(m.paletteCap + 1);
  if (m.twoColumns) {
    expect(Math.abs(effects.x - room.x), `${label} the effects under the stage`).toBeLessThan(1);
    expect(effects.y, label).toBeGreaterThanOrEqual(room.bottom);
    expect(palettes.x, `${label} Palettes right of the effects`).toBeGreaterThanOrEqual(effects.right);
    expect(palettes.y, `${label} Palettes below the stage`).toBeGreaterThanOrEqual(room.bottom);
    expect(Math.abs(palettes.y - effects.y), `${label} effects and palettes start together`).toBeLessThan(1);
    expect(fold.y, label).toBeGreaterThanOrEqual(palettes.bottom);
    expect(background.y, label).toBeGreaterThanOrEqual(fold.bottom);
    expect(Math.abs(background.bottom - effects.bottom), `${label} both columns end on one line`).toBeLessThan(1);
  } else {
    const order = [room, effects, palettes, fold, background];
    for (let i = 1; i < order.length; i++) expect(order[i].y, `${label} card ${i} under card ${i - 1}`).toBeGreaterThanOrEqual(order[i - 1].bottom);
  }
}

async function openShow(page, request, width, height, { text = 1 } = {}) {
  await set(request, { pattern: 'v2.swirl', effectColours: null });
  await page.setViewportSize({ width, height });
  await open(page, 'show');
  if (text === 2) await largeText(page);
  await expect(page.locator('.show-room .stage3d-canvas')).toBeVisible();
  await barsSettled(page);
}

test.beforeEach(async ({ request }) => { await reset(request); });

test('Show gives the room the full width above effects and palettes', async ({ page, request }) => {
  for (const [width, height, twoColumns] of [[1440, 900, true], [390, 844, false]]) {
    await openShow(page, request, width, height);
    const m = await showLayout(page);
    expect(m.twoColumns).toBe(twoColumns);
    expectArrangement(m, `${width}×${height}`);
    await expect(page.getByRole('region', { name: 'Palettes', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ })).toBeVisible();
  }
});

for (const [width, height] of SHOW_SIZES) {
  test(`Show scales with the window and keeps every control in its card at ${width}×${height}`, async ({ page, request }) => {
    await openShow(page, request, width, height);
    const m = await showLayout(page);
    expectArrangement(m);
    expect(m.scrollWidth).toBeLessThanOrEqual(width);
    expect(m.twoColumns).toBe(width - 24 >= 68.75 * m.rem);
    // Both lower columns grow with the controls, without taking room from the stage.
    await page.getByRole('region', { name: 'Background lighting' }).getByRole('button', { name: 'Fixed colour', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Background colour sliders' })).toBeVisible();
    await page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ }).click();
    await expect(page.locator('.show-fold .colour-wheel-disc')).toBeVisible();
    expectArrangement(await showLayout(page), 'with Fixed colour and the fold open');
    await page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ }).click();
    await page.getByRole('region', { name: 'Background lighting' }).getByRole('button', { name: 'Follow effect', exact: true }).click();
  });
}

// The operator, 2026-11-14: "the colour wheel should move or resize the panel not go over it". The open editor adds
// its own height to the page: Background moves down by it, the palettes and the stage keep their height.
for (const [width, height] of [[1701, 1370], [2560, 1440], [1440, 900], [390, 844]]) {
  test(`an open Edit colours lengthens the page and leaves the palettes their height at ${width}×${height}`, async ({ page, request }) => {
    await openShow(page, request, width, height);
    // The open editor takes the scrollbar's room (style.css); taken here from the start, both states have one width.
    await page.addStyleTag({ content: 'html { scrollbar-gutter: stable; }' });
    await barsSettled(page);
    const toggle = page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ });
    const folded = await showLayout(page);
    await toggle.click();
    await expect(page.locator('.show-fold .colour-wheel-disc')).toBeVisible();
    const editor = (await page.locator('.show-fold-body').boundingBox()).height;
    expect(editor).toBeGreaterThan(10 * folded.rem);
    const opened = await showLayout(page);
    expect(Math.abs(opened.scrollHeight - folded.scrollHeight - editor), 'the page grows by the editor').toBeLessThan(1.5);
    expectArrangement(opened, 'open');
    expect(Math.abs(opened.palettes.h - folded.palettes.h), 'the palettes keep their height').toBeLessThan(1);
    expect(Math.abs(opened.wrap.h - folded.wrap.h), 'the stage keeps its height').toBeLessThan(1);
    expect(Math.abs(opened.fold.h - folded.fold.h - editor), 'the fold grows by its editor').toBeLessThan(1);
    // From the fold's own top: the click may have scrolled the page.
    expect(Math.abs((opened.background.y - opened.fold.y) - (folded.background.y - folded.fold.y) - editor), 'Background moves down by the editor')
      .toBeLessThan(1);
    await toggle.click();
    await expect.poll(async () => (await showLayout(page)).scrollHeight).toBe(folded.scrollHeight);
    expect(Math.abs((await showLayout(page)).palettes.h - folded.palettes.h), 'folded again').toBeLessThan(1);
  });
}

test('the effects grid has one to five columns by width', async ({ page, request }) => {
  for (const [width, columns] of [[390, 1], [560, 2], [768, 3], [1440, 4], [1920, 5]]) {
    await openShow(page, request, width, 900);
    expect((await showLayout(page)).columns, `${width} wide`).toBe(columns);
  }
  await openShow(page, request, 2560, 1440);
  expect((await showLayout(page)).columns, 'never more than five').toBe(5);
  await openShow(page, request, 1440, 900, { text: 2 });
  expect((await showLayout(page)).columns, 'larger text, fewer columns').toBeLessThan(5);
});

test('Show does not scroll sideways at 320 and 390 wide, at 100 % and 200 % text', async ({ page, request }) => {
  for (const text of [1, 2]) {
    for (const width of [320, 390]) {
      await openShow(page, request, width, 844, { text });
      const m = await showLayout(page);
      expect(m.scrollWidth, `${width} wide, ${text * 100} % text`).toBeLessThanOrEqual(width);
      expect(m.outside, `${width} wide, ${text * 100} % text`).toEqual([]);
    }
  }
});

// The operator, 2026-12-07, on the two-row box of 2026-12-04: "why so many colour schemas got removed? didnt ask for it".
test('the palette list shows every palette beside the effects and scrolls past seven rows in one column, in the page text', async ({ page, request }) => {
  // The larger text stays on the page once set, so its cases come last.
  for (const [width, text, twoColumns, scrolls] of [[390, 1, false, true], [1280, 1, true, false], [1440, 1, true, false], [1920, 1, true, false],
    [390, 2, false, true], [1440, 2, false, false]]) {
    await openShow(page, request, width, 900, { text });
    const m = await page.evaluate(() => {
      const list = document.querySelector('.show-palettes .band-palette-list'), box = list.getBoundingClientRect();
      const tiles = [...list.querySelectorAll('.band-palette')];
      return { body: parseFloat(getComputedStyle(document.body).fontSize), font: parseFloat(getComputedStyle(tiles[0]).fontSize),
        palettes: tiles.length, shown: tiles.filter((t) => { const r = t.getBoundingClientRect(); return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5; }).length,
        cut: tiles.filter((t) => t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1).map((t) => t.textContent.trim()),
        columns: new Set(tiles.map((t) => Math.round(t.getBoundingClientRect().left))).size };
    });
    const label = `${width} wide, ${text * 100} % text`, layout = await showLayout(page);
    expect(layout.twoColumns, label).toBe(twoColumns);
    expect(m.font, label).toBe(m.body);
    expect(m.cut, `${label}: every name whole`).toEqual([]);
    expect(m.palettes, `${label}: more palettes than two rows of two hold`).toBeGreaterThan(4);
    if (twoColumns) {
      expect(m.shown, `${label}: every palette shows`).toBe(m.palettes);
      expect(m.columns, `${label}: tiles side by side as their names allow`).toBeGreaterThan(2);
    } else {
      expect(layout.palettesHidden > 1, `${label}: the list scrolls only past seven rows`).toBe(scrolls);
      expect(layout.paletteList.h, `${label}: seven rows at most`).toBeLessThanOrEqual(layout.paletteCap + 1);
    }
  }
});

// What the stage's height is computed from (style.css --show-room-rest, --show-effects-head) against the page itself.
test('the first screen the stage is sized by is the page\'s: the room card around the stage and the effects card above its list', async ({ page, request }) => {
  for (const [width, height, stage] of [[1440, 900, 'limited'], [1920, 1080, 'limited'], [2560, 1440, 'limited'], [1701, 1370, 'by itself']]) {
    await openShow(page, request, width, height);
    const m = await showLayout(page);
    const css = await page.evaluate(() => {
      const view = document.querySelector('.show-view'), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const length = (name) => parseFloat(getComputedStyle(view).getPropertyValue(name)) * rem;
      return { rest: length('--show-room-rest'), head: length('--show-effects-head'), effectsTop: document.querySelector('.contained-effects').getBoundingClientRect().top + window.scrollY };
    });
    const label = `${width}×${height}`;
    expect(Math.abs(m.room.h - m.wrap.h - css.rest), `${label} the room card around the stage`).toBeLessThan(2);
    expect(Math.abs(m.listTop - css.effectsTop - css.head), `${label} the effects card above its list`).toBeLessThan(2);
    expect(m.wrap.h < m.tall - 0.5 ? 'limited' : 'by itself', label).toBe(stage);
    expect(m.listTop + m.fourRows, `${label} four rows of effects on the first screen`).toBeLessThanOrEqual(height + 0.5);
  }
});

test('at 1280 by 720 the stage and the effects list keep their floors', async ({ page, request }) => {
  await openShow(page, request, 1280, 720);
  const m = await showLayout(page);
  expect(m.twoColumns).toBe(true);
  expect(Math.abs(m.wrap.h - 15 * m.rem), 'the stage at its floor: this window leaves it no more').toBeLessThan(0.5);
  expect(m.list, 'four rows of tiles').toBeGreaterThanOrEqual(m.fourRows - 0.5);
  expect(m.scrollHeight, 'the page scrolls rather than squeezing them').toBeGreaterThan(720);
});

// PR 9 (the operator, 2026-11-15: "fix all bugs"): the note shows over the stage, as the Blackout note does, so the
// stage keeps its place. It is the stage's control while paused: a click on the stage resumes (2026-12-02).
test('the Preview paused note shows over the stage on Show, in two columns and in one, and moves nothing', async ({ page, request }) => {
  await page.clock.install();
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await openShow(page, request, width, height);
    const wrap = page.locator('.show-room .stage3d-wrap'), tools = page.locator('.show-room .stage3d-tools');
    const [wasWrap, wasTools] = await Promise.all([wrap.boundingBox(), tools.boundingBox()]);
    await page.clock.fastForward('01:00:00');
    const notice = page.locator('.show-room .stage3d-wrap .preview-paused span', { hasText: 'Preview paused after 60 minutes without input. Click or tap to resume.' });
    await expect(notice).toBeVisible();
    await expect(page.locator('.show-room .preview-paused'), 'said once, over the stage').toHaveCount(1);
    const [box, room, stage, bar] = await Promise.all([notice, page.locator('.show-room'), wrap, tools].map((l) => l.boundingBox()));
    for (const key of ['x', 'y', 'width', 'height']) {
      expect(Math.abs(stage[key] - wasWrap[key]), `${width}: the stage ${key}`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(bar[key] - wasTools[key]), `${width}: the toolbar ${key}`).toBeLessThanOrEqual(0.5);
    }
    expect(box.y, `${width}: over the stage`).toBeGreaterThanOrEqual(stage.y);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height + 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(room.x + room.width + 0.5);
    await wrap.click();
    await expect(notice).toHaveCount(0);
  }
});

test('portrait pads precede strobe, meters and colour libraries', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await open(page, 'perform');
  const pads = await page.locator('.perform-pads').boundingBox();
  for (const selector of ['.strobe-pad', '.perform-side', '.palette-strip']) {
    expect((await page.locator(selector).boundingBox()).y).toBeGreaterThan(pads.y);
  }
});

test('landscape blackout and tap fit on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'perform');
  const utility = await page.locator('.perform-utility').boundingBox();
  expect(utility.y + utility.height).toBeLessThanOrEqual(768);
});

test('short landscape keeps blackout and tap in reach', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await open(page, 'perform');
  const utility = await page.locator('.perform-utility').boundingBox();
  expect(utility.y).toBeGreaterThanOrEqual(0);
  expect(utility.y + utility.height).toBeLessThanOrEqual(400);
});

test('catalogue tools leave the first row\'s star reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'effects');
  const star = page.locator('.effects-catalogue .effect-star').first();
  await star.click({ trial: true });
});

test('view navigation stays above the scrolled catalogue', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'effects');
  await page.evaluate(() => { document.body.scrollTop = 600; });
  await expect.poll(async () => (await page.locator('.mode-nav').boundingBox()).y).toBeGreaterThanOrEqual(0);
  const nav = await page.locator('.mode-nav').boundingBox();
  expect((await page.locator('.effects-tools').boundingBox()).y).toBeGreaterThanOrEqual(nav.y + nav.height - 1);
});

test('phone controls leave the Matrix colours on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await open(page, 'matrix');
  const cell = await page.locator('.matrix-cell').first().boundingBox();
  expect(cell.y + cell.height).toBeLessThan(800);
  await expect(page.locator('.command-bar')).toHaveCount(0);
});

test('phone global controls stay within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await open(page, 'perform');
  const transport = await page.getByRole('group', { name: 'Global show controls' }).boundingBox();
  expect(transport.x + transport.width).toBeLessThanOrEqual(400);
});


test('catalogue controls scroll clear of sticky tools', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await open(page, 'effects');
  // The sticky offsets follow the bars at the next rendering step (a ResizeObserver); measure once they have.
  await expect.poll(() => page.evaluate(() => [['header', '.app-header'], ['views', '.mode-nav'], ['effects', '.effects-tools']]
    .every(([bar, selector]) => Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${bar}-height`))
      - document.querySelector(selector).getBoundingClientRect().height) < 0.5))).toBe(true);
  const row = page.locator('.effects-catalogue .pattern-btn').nth(3);
  await row.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  const tools = await page.locator('.effects-tools').boundingBox();
  const target = await row.boundingBox();
  expect(target.y).toBeGreaterThanOrEqual(tools.y + tools.height);
  // Nothing sticky covers it: the tap would land on the row.
  await row.click({ trial: true });
  await page.locator('.effects-catalogue .effect-edit').nth(3).click();
  await expect(page.getByRole('dialog', { name: 'Edit effect' })).toBeVisible();
});

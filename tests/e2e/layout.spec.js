import { test, expect } from '@playwright/test';
import { control, open, reset, set } from './helpers.js';

// The first screen is the window under the header and the view strip, inside the page's padding; the strobe notice and
// the room share it, and the room's stage, 3D or 2D, takes what its toolbar leaves (the operator, 2026-12-07: "double
// the size of 3d view", "why do we have fixed pixel here?"). The effects follow, then the cue row and the colour cards,
// beside the effects where they fit (2026-12-08: "effects before colour", "saved cue move to side over pallets"); the
// palettes stand in one row ("single row and reduce number"), and the page scrolls.
// The sizes are windows a browser has, not screens (the operator, 2026-12-08: "resolution matters"): 1536×639 and
// 1536×703 are a 1920×1080 screen at 125 %, 1280×578 a 1280×720 one, 1920×947 and 2560×1297 those screens at 100 %.
const SHOW_SIZES = [[320, 844], [390, 844], [768, 1024], [1100, 900], [1280, 578], [1440, 900], [1536, 639], [1536, 703],
  [1701, 1370], [1920, 947], [2560, 1297]];

/** Twice the page's text: what a reader who needs larger text sets. */
const largeText = (page) => page.addStyleTag({ content: 'html, body { font-size: 28px !important; }' });
/** A 20 px root font: every rem on the page grows with it. */
const rootFont = (page) => page.addStyleTag({ content: 'html { font-size: 20px !important; }' });

/** Waits until the sticky bars' published heights match the bars, as the room's height reads them. */
const barsSettled = (page) => expect.poll(() => page.evaluate(() => [['header', '.app-header'], ['views', '.mode-nav']]
  .every(([bar, selector]) => Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${bar}-height`))
    - document.querySelector(selector).getBoundingClientRect().height) < 0.5))).toBe(true);

/** Card edges, the controls outside their card (a scroll box stands in for what it holds), the cards over one another,
 *  the first screen against the window, what covers a control on it, the palettes' row and the page's own sizes. Page
 *  coordinates: a click may have scrolled the page. */
const showLayout = (page) => page.evaluate(() => {
  const rect = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right } : null; };
  const cards = ['.show-room', '.contained-effects', '.show-cues', '.show-palettes', '.show-fold', '.background-controls'];
  const outside = [], overlaps = [];
  for (const selector of cards) {
    const card = document.querySelector(selector);
    if (!card) { outside.push(`${selector} missing`); continue; }
    const c = card.getBoundingClientRect();
    if (c.left < -0.5 || c.right > document.documentElement.clientWidth + 0.5) outside.push(`${selector} beyond the page`);
    for (const control of card.querySelectorAll('button, input, select, a[href], [role="switch"], .colour-wheel-disc, canvas')) {
      let box = control;
      for (let p = control.parentElement; p && p !== card; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY + getComputedStyle(p).overflowX)) box = p;
      const b = box.getBoundingClientRect();
      if ((b.width || b.height) && (b.left < c.left - 0.5 || b.right > c.right + 0.5 || b.top < c.top - 0.5 || b.bottom > c.bottom + 0.5)) {
        outside.push(`${selector} ${box.tagName} ${box.className}`);
      }
    }
  }
  const boxes = cards.map((s) => [s, document.querySelector(s)?.getBoundingClientRect()]).filter(([, r]) => r);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [[s, a], [t, b]] = [boxes[i], boxes[j]];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) overlaps.push(`${s} over ${t}`);
    }
  }
  const view = document.querySelector('.show-view'), list = document.querySelector('.contained-scroll'), grid = document.querySelector('.contained-list');
  const tiles = [...grid.children], tile = tiles[0].getBoundingClientRect();
  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  const rowGap = parseFloat(getComputedStyle(grid).rowGap) || 0;
  const room = document.querySelector('.show-room'), roomBox = room.getBoundingClientRect();
  const first = document.querySelector('.show-first'), firstBox = first.getBoundingClientRect(), main = getComputedStyle(document.querySelector('main'));
  // The stage is the 3D drawing or the 2D plot, whichever shows.
  const stage = [...room.querySelectorAll('.stage3d-wrap, .stage-surface')].find((e) => e.getClientRects().length);
  // Free room at the end of each box from the stage out to the first screen: the stage alone grows, so there is none.
  let slack = 0;
  for (let box = stage.parentElement; first.contains(box); box = box.parentElement) {
    const css = getComputedStyle(box), flow = [...box.children].filter((c) => c.getClientRects().length && getComputedStyle(c).position !== 'absolute');
    const end = Math.max(...flow.map((c) => c.getBoundingClientRect().bottom + parseFloat(getComputedStyle(c).marginBottom)));
    slack = Math.max(slack, box.getBoundingClientRect().bottom - parseFloat(css.paddingBottom) - parseFloat(css.borderBottomWidth) - end);
  }
  const palettes = [...document.querySelectorAll('.show-palettes .band-palette')];
  // On the first screen, a control whose middle something else takes: the floating shortcuts button, another card.
  const covered = window.scrollY ? [] : [...first.querySelectorAll('button, select, input')].filter((c) => {
    const b = c.getBoundingClientRect();
    if (!b.width || b.top < 0 || b.bottom > window.innerHeight) return false;
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return hit && hit !== c && !c.contains(hit) && !hit.contains(c);
  }).map((c) => (c.textContent || c.getAttribute('aria-label') || c.tagName).trim());
  // At rest, a control any part of which the floating shortcuts button lies on.
  const tab = document.querySelector('.shortcuts-tab')?.getBoundingClientRect();
  const underTab = window.scrollY || !tab ? [] : [...document.querySelectorAll('.show-view button, .show-view select, .show-view input')].filter((c) => {
    const b = c.getBoundingClientRect();
    return b.width && Math.min(b.right, tab.right) - Math.max(b.left, tab.left) > 0.5 && Math.min(b.bottom, tab.bottom) - Math.max(b.top, tab.top) > 0.5;
  }).map((c) => (c.textContent || c.getAttribute('aria-label') || c.tagName).trim());
  return {
    underTab, body: rect('.show-body'), room: rect('.show-room'), effects: rect('.contained-effects'), cues: rect('.show-cues'), palettes: rect('.show-palettes'), fold: rect('.show-fold'),
    background: rect('.background-controls'), wrap: rect('.show-room .stage3d-wrap'), outside, overlaps, columns, covered, slack,
    stage: stage.getBoundingClientRect().height, stageFloor: parseFloat(getComputedStyle(stage).minHeight),
    notice: document.querySelector('.show-first .perform-gate')?.getBoundingClientRect().height ?? 0,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    fourRows: 4 * tile.height + 3 * rowGap, list: list.clientHeight,
    roomBottom: roomBox.bottom + window.scrollY, firstTop: firstBox.top + window.scrollY, firstBottom: firstBox.bottom + window.scrollY,
    // The first screen: from the sticky view strip's lower edge and the page's top padding to the window's lower edge less
    // the page's bottom padding.
    screenTop: document.querySelector('.mode-nav').getBoundingClientRect().bottom + parseFloat(main.paddingTop),
    screenBottom: window.innerHeight - parseFloat(main.paddingBottom),
    paletteLines: new Set(palettes.map((t) => Math.round(t.getBoundingClientRect().top))).size,
    twoColumns: view.clientWidth >= 68.75 * parseFloat(getComputedStyle(view).fontSize),
    scrollHeight: document.documentElement.scrollHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
  };
});

/** The room on the first screen, the palettes in one row, no card over another, and the cards in the page's order in one column or two. */
function expectArrangement(m, label = '') {
  const { room, effects, cues, palettes, fold, background } = m;
  expect(m.outside, label).toEqual([]);
  expect(m.overlaps, `${label} no card over another`).toEqual([]);
  expect(m.scrollWidth, `${label} no sideways scroll`).toBeLessThanOrEqual(m.clientWidth);
  expect(Math.abs(m.firstTop - m.screenTop), `${label} the first screen starts under the bars`).toBeLessThan(1);
  expect(Math.abs(m.roomBottom - m.firstBottom), `${label} the room ends the first screen`).toBeLessThan(1);
  expect(m.slack, `${label} the stage takes what the notice, the toolbar and the rows leave, with no room left over`).toBeLessThan(1);
  expect(m.stage, `${label} the stage keeps its floor`).toBeGreaterThanOrEqual(m.stageFloor - 0.5);
  if (m.stage > m.stageFloor + 0.5) expect(Math.abs(m.firstBottom - m.screenBottom), `${label} the room ends at the window's lower edge, inside the page's padding`).toBeLessThan(1);
  else expect(m.firstBottom, `${label} a window too short for the stage's floor: the room reaches past it`).toBeGreaterThanOrEqual(m.screenBottom - 1);
  expect(m.covered, `${label} nothing covers a control on the first screen`).toEqual([]);
  expect(m.underTab, `${label} at rest the shortcuts button lies on no control`).toEqual([]);
  expect(Math.abs(room.w - m.body.w), `${label} the room uses the full width`).toBeLessThan(1);
  expect(m.paletteLines, `${label} the palettes stand in one row`).toBe(1);
  expect(m.list, `${label} the effects list keeps four rows of tiles`).toBeGreaterThanOrEqual(m.fourRows - 0.5);
  if (m.twoColumns) {
    expect(Math.abs(effects.x - room.x), `${label} the effects under the room, at the left`).toBeLessThan(1);
    expect(effects.y, label).toBeGreaterThanOrEqual(room.bottom);
    expect(cues.x, `${label} the cue row right of the effects`).toBeGreaterThanOrEqual(effects.right);
    expect(Math.abs(cues.y - effects.y), `${label} effects and the cue row start together`).toBeLessThan(1);
    expect(Math.abs(palettes.x - cues.x), `${label} the palettes under the cue row`).toBeLessThan(1);
    expect(palettes.y, label).toBeGreaterThanOrEqual(cues.bottom);
    expect(fold.y, `${label} the colour editor under the palettes`).toBeGreaterThanOrEqual(palettes.bottom);
    expect(background.y, label).toBeGreaterThanOrEqual(fold.bottom);
    expect(effects.bottom, `${label} the effects reach as far down as the cards beside them`).toBeGreaterThanOrEqual(background.bottom - 0.5);
  } else {
    const order = [room, effects, cues, palettes, fold, background];
    for (let i = 1; i < order.length; i++) expect(order[i].y, `${label} card ${i} under card ${i - 1}`).toBeGreaterThanOrEqual(order[i - 1].bottom);
  }
}

async function openShow(page, request, width, height, { text = 1, root = false } = {}) {
  await set(request, { pattern: 'v2.swirl', effectColours: null });
  await page.setViewportSize({ width, height });
  await open(page, 'show');
  if (text === 2) await largeText(page);
  if (root) await rootFont(page);
  await expect(page.locator('.show-room .stage3d-canvas')).toBeVisible();
  await barsSettled(page);
}

test.beforeEach(async ({ request }) => { await reset(request); });

test('Show gives the room the first screen across the view, then the effects, then the colours', async ({ page, request }) => {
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
    // The lower cards grow with their controls, without taking room from the stage.
    await page.getByRole('region', { name: 'Background lighting' }).getByRole('button', { name: 'Fixed colour', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Background colour sliders' })).toBeVisible();
    await page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ }).click();
    await expect(page.locator('.show-fold .colour-wheel-disc')).toBeVisible();
    const open = await showLayout(page);
    expectArrangement(open, 'with Fixed colour and the fold open');
    expect(Math.abs(open.wrap.h - m.wrap.h), 'the stage keeps its height').toBeLessThan(1);
    await page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ }).click();
    await page.getByRole('region', { name: 'Background lighting' }).getByRole('button', { name: 'Follow effect', exact: true }).click();
  });
}

// The operator, 2026-12-07: "why is the windows of 3d model so small", "double the size of 3d view". The room takes the
// window under the header at any text size and however wide the window is; only a window too short for the stage's
// floor scrolls the room's foot away.
test('the room fills the first screen under the header at the page font and a 20 px root font', async ({ page, request }) => {
  for (const [width, height, root] of [[1536, 639, false], [1920, 947, false], [3440, 1297, false], [390, 700, false],
    [1536, 703, true], [1920, 947, true], [1536, 400, false]]) {
    await openShow(page, request, width, height, { root });
    const m = await showLayout(page);
    const label = `${width}×${height}${root ? ', 20 px root font' : ''}`;
    if (root) expect(m.rem, label).toBe(20);
    expectArrangement(m, label);
    const short = height < 500;
    expect(m.stage > m.stageFloor + 0.5, `${label}: the stage ${short ? 'is at its floor' : 'is taller than its floor'}`).toBe(!short);
    expect(m.scrollHeight, `${label}: what follows the room is below the first screen`).toBeGreaterThan(height);
  }
});

// Armed by a remote that acknowledged nothing, the strobe notice stands over the room; the 2D plot stands in for the 3D
// room when it is chosen or the browser loses its graphics. Either shares the first screen with what the room holds.
test('the strobe notice and the 2D plot keep the room on the first screen', async ({ page, request }) => {
  for (const [width, height] of [[1536, 639], [1920, 947], [390, 844]]) {
    await openShow(page, request, width, height);
    const plain = await showLayout(page);
    try {
      await control(request, 'arm');
      await expect(page.locator('.show-first .perform-gate-button')).toBeVisible();
      const noticed = await showLayout(page);
      expect(noticed.notice, `${width}×${height}: the notice shows`).toBeGreaterThan(0);
      expectArrangement(noticed, `${width}×${height} with the strobe notice`);
      expect(noticed.stage, `${width}×${height}: the stage gives the notice its room`).toBeLessThan(plain.stage);
    } finally {
      await control(request, 'disarm');
    }
    await expect(page.locator('.show-first .perform-gate-button')).toHaveCount(0);
    await page.locator('.show-room').getByRole('button', { name: '2D plot', exact: true }).click();
    await expect(page.locator('.show-room .stage-surface')).toBeVisible();
    expectArrangement(await showLayout(page), `${width}×${height} as a 2D plot`);
    await page.locator('.show-room').getByRole('button', { name: '3D room', exact: true }).click();
  }
});

// The operator, 2026-11-14: "the colour wheel should move or resize the panel not go over it". The open editor adds
// its own height to the page: Background moves down by it, the palettes and the stage keep their height. The page
// always scrolls on Show, so its width stays.
for (const [width, height] of [[1701, 1370], [2560, 1440], [1440, 900], [390, 844]]) {
  test(`an open Edit colours lengthens the page and leaves the palettes their height at ${width}×${height}`, async ({ page, request }) => {
    await openShow(page, request, width, height);
    const toggle = page.getByRole('region', { name: 'Colour editing', exact: true }).getByRole('button', { name: /^Edit colours/ });
    const folded = await showLayout(page);
    await toggle.click();
    await expect(page.locator('.show-fold .colour-wheel-disc')).toBeVisible();
    const editor = (await page.locator('.show-fold-body').boundingBox()).height;
    expect(editor).toBeGreaterThan(10 * folded.rem);
    const opened = await showLayout(page);
    // Beside a taller effects card the editor first fills the room under Background.
    const beside = folded.twoColumns ? Math.max(0, folded.effects.bottom - folded.background.bottom) : 0;
    expect(Math.abs(opened.scrollHeight - folded.scrollHeight - Math.max(0, editor - beside)), 'the page grows by the editor').toBeLessThan(1.5);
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

// The operator, 2026-12-07: "i already decided this? single row and reduce number". The tiles share the row while
// they fit; past that each keeps its own width and the row scrolls sideways, never onto a second line.
test('the palettes stand in one row: as many as fit, the rest a sideways scroll away, at the page font, a 20 px root font and 200 % text', async ({ page, request }) => {
  // The larger text stays on the page once set, so its cases come last.
  for (const [width, text, root] of [[390, 1, false], [1280, 1, false], [1920, 1, false], [390, 1, true], [1280, 1, true],
    [390, 2, false], [1440, 2, false]]) {
    await openShow(page, request, width, 900, { text, root });
    const label = `${width} wide, ${root ? '20 px root font' : `${text * 100} % text`}`;
    const m = await page.evaluate(() => {
      const list = document.querySelector('.show-palettes .band-palette-list'), box = list.getBoundingClientRect(), css = getComputedStyle(list);
      const left = box.left + parseFloat(css.paddingLeft), right = box.right - parseFloat(css.paddingRight), gap = parseFloat(css.columnGap);
      const tiles = [...list.querySelectorAll('.band-palette')];
      const basis = parseFloat(getComputedStyle(tiles[0]).flexBasis);
      const shown = tiles.filter((t) => { const r = t.getBoundingClientRect(); return r.left >= left - 0.5 && r.right <= right + 0.5; }).length;
      const at = { scrolls: list.scrollWidth > list.clientWidth + 1, overflow: css.overflowX, widths: tiles.map((t) => t.getBoundingClientRect().width),
        lastRight: tiles.at(-1).getBoundingClientRect().right, left, right, gap, basis, shown };
      list.scrollLeft = list.scrollWidth;
      const end = tiles.at(-1).getBoundingClientRect();
      list.scrollLeft = 0;
      return { ...at, palettes: tiles.length, lines: new Set(tiles.map((t) => Math.round(t.getBoundingClientRect().top))).size,
        // Within a pixel: beside the effects the row's width is a fraction of a pixel, its scroll position a whole one.
        lastReached: end.right <= right + 1 && end.left >= left - 1,
        body: parseFloat(getComputedStyle(document.body).fontSize), font: parseFloat(getComputedStyle(tiles[0]).fontSize),
        cut: tiles.filter((t) => t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1).map((t) => t.textContent.trim()),
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    expect(m.lines, `${label}: one row`).toBe(1);
    expect(m.overflow, `${label}: a scrollbar only when the tiles do not fit`).toBe('auto');
    expect(m.font, label).toBe(m.body);
    expect(m.cut, `${label}: every name whole`).toEqual([]);
    expect(m.page, `${label}: the page does not scroll sideways`).toBeLessThanOrEqual(0);
    expect(m.lastReached, `${label}: the last palette is a scroll away`).toBe(true);
    const fit = Math.floor((m.right - m.left + m.gap) / (m.basis + m.gap));
    if (m.scrolls) {
      expect(m.palettes, `${label}: it scrolls only when the tiles do not fit`).toBeGreaterThan(fit);
      for (const w of m.widths) expect(Math.abs(w - m.basis), `${label}: a tile keeps its own width`).toBeLessThan(1);
      expect(m.shown, `${label}: as many as fit`).toBe(fit);
    } else {
      expect(m.shown, `${label}: every palette shows`).toBe(m.palettes);
      expect(Math.abs(m.lastRight - m.right), `${label}: the tiles share the row`).toBeLessThan(1);
    }
  }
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

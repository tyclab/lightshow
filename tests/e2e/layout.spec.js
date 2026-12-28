import { test, expect } from '@playwright/test';
import { controlAction, rectsOverlap, resetServerState, waitForShowReady } from './helpers.js';

test.beforeEach(async ({ request }) => {
  await resetServerState(request);
});

test('header controls stay sticky, unique, unhidden, and free of a header Freeze button on scroll', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);

  await page.evaluate(() => window.scrollTo(0, 900));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const manifest = page.locator('link[rel="manifest"]');
  await expect(manifest).toHaveAttribute('crossorigin', 'use-credentials');
  const path = await manifest.getAttribute('href');
  expect(new URL(path, 'https://example.test/ingress/show/').pathname).toBe('/ingress/show/manifest.webmanifest');
  await expect(await page.request.get(path)).toBeOK();

  const header = page.locator('header.app-header');
  await expect(header).toBeVisible();
  const headerGeom = await header.evaluate((el) => ({
    position: getComputedStyle(el).position,
    top: el.getBoundingClientRect().top,
    height: el.getBoundingClientRect().height,
  }));
  expect(headerGeom.position).toBe('sticky');
  expect(Math.abs(headerGeom.top)).toBeLessThanOrEqual(1);
  expect(headerGeom.height).toBeGreaterThan(36);

  await expect(header.getByRole('group', { name: 'Picture source' })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Effects' })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Visualizer' })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Squid' })).toBeVisible();
  await expect(header.getByRole('switch', { name: 'Auto show' })).toBeVisible();
  await expect(header.getByRole('button', { name: /^Play\b/i })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Blackout' })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Arm' })).toBeVisible();
  await expect(header.getByRole('slider', { name: 'Master dimmer' })).toBeVisible();
  await expect(header.locator('.status-chip')).toBeVisible();

  await expect(header.getByRole('button', { name: /freeze/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Play|Stop)\b/i })).toHaveCount(1);
});

test('live BPM, effect/palette names, arm/disarm, and freeze/resume transitions cause zero layout jitter', async ({ page, request }) => {
  await page.goto('/#show');
  await waitForShowReady(page);

  const measure = () => page.evaluate(() => {
    const pickBox = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return {
      source: pickBox('.picture-source'),
      auto: pickBox('.global-auto'),
      play: pickBox('.global-play-main'),
      blackout: pickBox('.global-blackout'),
      arm: pickBox('.global-arm'),
      master: pickBox('.global-master'),
      status: pickBox('.status-chip'),
      room: pickBox('.show-room'),
    };
  });

  const baseline = await measure();
  for (const [key, box] of Object.entries(baseline)) {
    expect(box, `Expected ${key} element to exist`).not.toBeNull();
  }

  const assertStable = async (label) => {
    const next = await measure();
    for (const key of Object.keys(baseline)) {
      const a = baseline[key], b = next[key];
      expect(Math.abs(a.x - b.x), `${label}: ${key}.x shifted`).toBeLessThanOrEqual(1);
      expect(Math.abs(a.y - b.y), `${label}: ${key}.y shifted`).toBeLessThanOrEqual(1);
      expect(Math.abs(a.w - b.w), `${label}: ${key}.w shifted`).toBeLessThanOrEqual(1);
      expect(Math.abs(a.h - b.h), `${label}: ${key}.h shifted`).toBeLessThanOrEqual(1);
    }
  };

  await request.post('/api/set', { data: { bpm: 128.5, pattern: 'energy.colorStrobe' } });
  await expect(page.locator('.status-chip-bpm')).toHaveText('128.5');
  await assertStable('decimal BPM + long effect');

  await request.post('/api/set', { data: { bpm: 92, pattern: 'solid' } });
  await expect(page.locator('.status-chip-bpm')).toHaveText('92.0');
  await assertStable('whole BPM + short effect');

  await request.put('/api/palette-override', { data: { colours: ['#ff0044', '#00ccff', '#88ff00', '#aa00ff'] } });
  await expect(page.locator('.show-palette-name')).toContainText(/Custom colours/i);
  await assertStable('custom palette override');

  await request.post('/api/picture/source', { data: { source: 'visualizer' } });
  await expect(page.locator('.picture-segment.active.unmet')).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search effects' })).toHaveCount(0);
  await expect(page.getByText('Visualizer: outputs disarmed').first()).toBeVisible();
  await assertStable('visualizer unmet alert');

  await request.post('/api/picture/source', { data: { source: 'effects' } });
  await expect(page.locator('.picture-segment[data-source="effects"]')).toHaveAttribute('aria-pressed', 'true');
  await assertStable('back to effects');

  const arm = page.getByRole('button', { name: 'Arm', exact: true });
  await expect(arm).toHaveAttribute('aria-pressed', 'false');
  await arm.click();
  const disarm = page.getByRole('button', { name: 'Armed, Disarm' });
  await expect(disarm).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('header').getByText(/^(● )?Armed$/i)).toHaveCount(1);
  await assertStable('armed');

  await disarm.click();
  await expect(arm).toHaveAttribute('aria-pressed', 'false');
  await assertStable('disarmed');

  await controlAction(request, 'start', { programme: 'look' });
  await expect(page.locator('.global-play-text')).toHaveText('Stop');
  await expect(page.locator('.contained-current-label')).toHaveText('Current effect');
  await assertStable('playing');

  await controlAction(request, 'freeze');
  await expect(page.locator('.global-resume')).toBeVisible();
  await expect(page.locator('.contained-hint')).toContainText('frozen');
  await assertStable('frozen (Resume visible)');

  await controlAction(request, 'resume');
  await expect(page.locator('.global-resume')).toHaveCount(0);
  await assertStable('resumed');

  await controlAction(request, 'blackout');
  await expect(page.locator('.global-blackout')).toHaveClass(/blackout-active/);
  await assertStable('blackout');

  await controlAction(request, 'restore');
  await controlAction(request, 'stop');
  await expect(page.getByRole('button', { name: 'Play selected picture' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Blackout' })).toHaveAttribute('aria-pressed', 'false');
  await assertStable('restored + stopped');
});

test('first-screen room fits scaled laptop, desktop, tablet, and phone viewports cleanly with visible scrollbars', async ({ page }) => {
  const viewports = [
    { name: 'laptop-125pct', width: 1536, height: 639 },
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'tablet', width: 820, height: 1024 },
    { name: 'phone', width: 390, height: 844 },
  ];

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/#show');
    await waitForShowReady(page);
    await page.waitForSelector('.stage3d-canvas', { state: 'visible' });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

    const btn3d = page.getByRole('button', { name: '3D room' });
    const btn2d = page.getByRole('button', { name: '2D plot' });
    await expect(btn3d, `${vp.name}: defaults to 3D`).toHaveAttribute('aria-pressed', 'true');

    const metrics3d = await page.evaluate(() => {
      const doc = document.documentElement;
      const stage = document.querySelector('.stage3d-wrap').getBoundingClientRect();
      const first = document.querySelector('.show-first').getBoundingClientRect();
      const nav = document.querySelector('.mode-nav').getBoundingClientRect();
      const shortcuts = document.querySelector('.shortcuts-tab').getBoundingClientRect();
      return {
        overflowX: doc.scrollWidth - doc.clientWidth,
        scrollbarW: window.innerWidth - doc.clientWidth,
        stage,
        first,
        navBottom: nav.bottom,
        shortcuts,
      };
    });

    expect(metrics3d.scrollbarW, vp.name).toBeGreaterThan(0);
    expect(metrics3d.overflowX, `${vp.name}: no horizontal page overflow`).toBeLessThanOrEqual(1);
    expect(metrics3d.stage.height, `${vp.name}: 3D stage has usable height`).toBeGreaterThanOrEqual(200);
    expect(metrics3d.stage.top, `${vp.name}: 3D stage starts below nav`).toBeGreaterThanOrEqual(metrics3d.navBottom - 1);
    expect(metrics3d.first.bottom, `${vp.name}: first-screen room fits viewport cleanly`).toBeLessThanOrEqual(vp.height + 6);

    await btn2d.click();
    await expect(btn2d).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.stage-surface')).toBeVisible();

    const metrics2d = await page.evaluate(() => {
      const surface = document.querySelector('.stage-surface').getBoundingClientRect();
      const room = document.querySelector('.show-room').getBoundingClientRect();
      return { surface, room };
    });
    expect(metrics2d.surface.height, `${vp.name}: 2D plot fills room without empty hole`).toBeGreaterThanOrEqual(200);
    expect(metrics2d.surface.width, `${vp.name}: 2D plot fills room width`).toBeGreaterThan(metrics2d.room.width * 0.75);

    await btn3d.click();
    await expect(btn3d).toHaveAttribute('aria-pressed', 'true');

    // Scroll to bottom and verify Save cue never overlaps the floating shortcuts button and Palettes has no phantom vertical scrollbar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const lower = await page.evaluate(() => {
      const saveBtn = [...document.querySelectorAll('.show-cues button')].find((b) => /Save cue/i.test(b.textContent || ''));
      const shortcuts = document.querySelector('.shortcuts-tab');
      const palList = document.querySelector('.show-palettes .band-palette-list');
      return {
        saveRect: saveBtn?.getBoundingClientRect() || null,
        shortcutsRect: shortcuts?.getBoundingClientRect() || null,
        palOverflowY: palList ? getComputedStyle(palList).overflowY : null,
      };
    });
    expect(lower.saveRect).not.toBeNull();
    expect(rectsOverlap(lower.saveRect, lower.shortcutsRect), `${vp.name}: Save cue must not overlap shortcuts button`).toBe(false);
    expect(lower.palOverflowY, `${vp.name}: Palettes strip has no vertical scrollbar`).toBe('hidden');
  }
});

test('below-the-fold Show puts Effects first, opens inline tile settings, and unfolding Edit colours preserves Palettes height', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);

  await page.locator('.contained-effects').scrollIntoViewIfNeeded();
  const search = page.getByRole('searchbox', { name: 'Search effects' });
  await search.fill('comet');
  await expect(page.locator('.contained-row[data-effect="comet"]')).toBeVisible();
  await search.fill('nonexistent-effect-name');
  await expect(page.getByText('No matching effects.')).toBeVisible();
  await search.clear();

  const layout = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect() || null;
    const tiles = [...document.querySelectorAll('.show-palettes .band-palette')].map((el) => el.getBoundingClientRect());
    const palSearchCount = document.querySelectorAll('.show-palettes input[type="search"], .show-palettes .band-search').length;
    return {
      effects: box('.contained-effects'),
      cues: box('.show-cues'),
      palettes: box('.show-palettes'),
      fold: box('.show-fold'),
      background: box('.background-controls'),
      tiles,
      palSearchCount,
    };
  });

  expect(layout.effects.left).toBeLessThan(layout.cues.left);
  expect(layout.cues.bottom).toBeLessThanOrEqual(layout.palettes.top + 2);
  expect(layout.palettes.bottom).toBeLessThanOrEqual(layout.fold.top + 2);
  expect(layout.fold.bottom).toBeLessThanOrEqual(layout.background.top + 2);
  expect(layout.palSearchCount).toBe(0);
  expect(layout.tiles.length).toBeGreaterThan(1);
  for (const tile of layout.tiles) {
    expect(Math.abs(tile.top - layout.tiles[0].top), 'Palettes must sit in a single row').toBeLessThanOrEqual(2);
  }

  // Unfold Edit colours and verify Background moves down while Palettes keeps its height.
  const toggle = page.locator('.show-fold-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  const afterFold = await page.evaluate(() => ({
    palettes: document.querySelector('.show-palettes').getBoundingClientRect(),
    background: document.querySelector('.background-controls').getBoundingClientRect(),
  }));
  expect(afterFold.background.top).toBeGreaterThan(layout.background.top + 80);
  expect(Math.abs(afterFold.palettes.height - layout.palettes.height)).toBeLessThanOrEqual(2);

  // Open an effect's inline settings directly from a configurable tile and dismiss with Escape.
  const editBtn = page.locator('.contained-edit').first();
  await expect(editBtn).toBeVisible();
  await editBtn.click();
  const sheet = page.getByRole('dialog', { name: 'Edit effect' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(editBtn).toBeFocused();
});

test('popovers close on Escape restoring trigger focus and rapid view/hash navigation settles across reload', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);

  const statusBtn = page.locator('.status-chip');
  await statusBtn.click();
  await expect(page.locator('#status-details')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#status-details')).toHaveCount(0);
  await expect(statusBtn).toBeFocused();

  const setupBtn = page.locator('.mode-setup-button');
  await setupBtn.click();
  await expect(page.locator('.mode-setup-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mode-setup-menu')).toHaveCount(0);
  await expect(setupBtn).toBeFocused();

  await page.evaluate(() => {
    window.location.hash = '#perform';
    window.location.hash = '#rig/outputs';
    window.location.hash = '#effects';
    window.location.hash = '#settings/show';
    window.location.hash = '#rig/room';
  });
  await expect(page.locator('#panel-rig')).toBeVisible();
  expect(await page.evaluate(() => window.location.hash)).toBe('#rig/room');

  await page.reload();
  await waitForShowReady(page);
  await expect(page.locator('#panel-rig')).toBeVisible();
  expect(await page.evaluate(() => window.location.hash)).toBe('#rig/room');
});

test.describe('Perform touch smoke', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test('Freeze, Tap, Stop pads, Strobe, and bank pad work via touch with zero overlap or errors', async ({ page, request }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/#perform');
    await waitForShowReady(page);
    await page.waitForSelector('.perform-view', { state: 'visible' });

    const freezeBtn = page.locator('.pad-freeze');
    const tapBtn = page.locator('.pad-tap');
    const stopPadsBtn = page.locator('.pad-stop-voices');
    const strobeBtn = page.locator('.strobe-hold');
    const firstPad = page.locator('.pad-grid button').first();

    for (const loc of [freezeBtn, tapBtn, stopPadsBtn, strobeBtn, firstPad]) {
      await expect(loc).toBeVisible();
    }

    const boxes = await Promise.all([freezeBtn, tapBtn, stopPadsBtn, strobeBtn, firstPad].map((l) => l.boundingBox()));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(rectsOverlap(boxes[i], boxes[j]), `Perform controls ${i} and ${j} must not overlap`).toBe(false);
      }
    }

    const live = async () => (await (await request.get('/api/state/live')).json());
    const before = (await live()).clock.beatPos;
    await tapBtn.tap();
    await expect.poll(async () => (await live()).clock.beatPos).toBeGreaterThan(before);
    await page.getByRole('tab', { name: 'B', exact: true }).tap();
    const loop = page.locator('.pad-cell[title*="tap to loop"]').first();
    await loop.tap();
    await expect(loop).toHaveAttribute('aria-pressed', 'true');
    await stopPadsBtn.tap();
    await expect(loop).toHaveAttribute('aria-pressed', 'false');

    await freezeBtn.tap();
    await expect(freezeBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.global-resume')).toBeVisible();
    await freezeBtn.tap();
    await expect(freezeBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.global-resume')).toHaveCount(0);

    await strobeBtn.scrollIntoViewIfNeeded();
    const box = await strobeBtn.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
    const mode = async () => (await (await request.get('/api/strobe')).json()).mode;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
    await expect.poll(mode).toBe('hold');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(mode).toBeNull();
    expect(errors).toEqual([]);
  });
});

test('Show text stays readable in both themes and the four status colours remain distinct', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);
  const fixed = await page.evaluate(() => {
    const styles = rules => [...rules].flatMap(rule => rule.cssRules?.length ? styles(rule.cssRules) : [rule]);
    const show = [...document.styleSheets].flatMap(sheet => styles(sheet.cssRules))
      .filter(rule => /\.(?:mode-show|show-|contained-)/.test(rule.selectorText));
    return { count: show.length, selectors: show.filter(rule =>
      [...rule.style.cssText.matchAll(/([\d.]+)px\b/g)].some(([, value]) => Number(value) > 0)).map(rule => rule.selectorText) };
  });
  expect(fixed.count).toBeGreaterThan(0);
  expect(fixed.selectors).toEqual([]);
  await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
  for (const theme of ['dark', 'light']) {
    const result = await page.evaluate(async theme => {
      const root = document.documentElement;
      root.dataset.theme = theme;
      const style = getComputedStyle(root);
      const accents = ['--accent', '--accent-2', '--text-red', '--text-amber'].map(key => style.getPropertyValue(key));
      const { violations, passes } = await window.axe.run({ runOnly: ['color-contrast'] });
      return { accents, checked: passes.length, failures: violations.flatMap(v => v.nodes.map(n => [n.target, n.failureSummary])) };
    }, theme);
    expect(result.failures, theme).toEqual([]);
    expect(result.checked).toBeGreaterThan(0);
    expect(new Set(result.accents).size).toBe(4);
  }
});

test('Squid keeps effects available and Visualizer grading only enables its own sliders', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);
  const squid = page.getByRole('button', { name: 'Squid' });
  await squid.click();
  await expect(squid).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('searchbox', { name: 'Search effects' })).toBeVisible();
  await page.getByRole('button', { name: 'Visualizer' }).click();
  await page.getByRole('tab', { name: 'Perform' }).click();
  const grade = page.getByRole('group', { name: 'Picture colour grade' });
  const enable = grade.getByRole('checkbox');
  const initial = await enable.isChecked();
  for (const checked of [!initial, initial]) {
    await enable.setChecked(checked);
    await expect(page.getByRole('slider', { name: 'Black point' })).toBeEnabled();
    await expect(grade.getByRole('slider')).toHaveCount(4);
    for (const slider of await grade.getByRole('slider').all()) await expect(slider).toBeEnabled({ enabled: checked });
  }
});

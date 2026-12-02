// The Perform view, on a desktop and on a touch tablet: pads that hold,
// loop and let go, and what the live state shows of an energy pad; bank
// switching; blackout; palettes; the faders.

import { test, expect } from '@playwright/test';
import { control, open, reset, set, state, until } from './helpers.js';

test.beforeEach(async ({ request, page }) => {
  await reset(request);
  await page.addInitScript(() => { try { localStorage.removeItem('lightshow.perform.bank'); } catch { /* */ } });
});

async function hold(page, locator) {
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

/** The pad that plays `id` in the default layout, and its index in `pads.lit`. */
async function padOf(request, id) {
  const s = await state(request);
  const entry = s.pads.layout.find((p) => p.content && p.content.id === id);
  return { ...entry, index: entry.bank * 8 + entry.slot };
}
const cell = (page, { bank, slot }) => page.locator(`.pad-cell[data-bank="${bank}"][data-slot="${slot}"]`);

test('strobe settings keep the palette visible and close back to the deck', async ({ page }) => {
  await open(page, 'perform');
  const gear = page.getByRole('button', { name: 'Strobe settings', exact: true });
  await gear.click();
  const dialog = page.getByRole('dialog', { name: 'Strobe settings' });
  await expect(dialog).toBeVisible();
  const swatches = dialog.locator('.palette-swatches');
  const entry = swatches.locator('.palette-entry').first();
  const bounds = await swatches.boundingBox();
  const colour = await entry.boundingBox();
  expect(bounds.height).toBeGreaterThanOrEqual(colour.height);
  await expect(dialog.getByRole('slider', { name: 'Flashes per second', exact: true })).toHaveAttribute('max', '5');
  await dialog.getByRole('button', { name: 'Close the strobe settings' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(gear).toBeFocused();
});

test('an energy pad runs its effect while held, and stops when let go', async ({ page, request }) => {
  await open(page, 'perform');
  const blinder = await padOf(request, 'energy.blinder');
  const button = cell(page, blinder);
  await button.scrollIntoViewIfNeeded();
  await hold(page, button);
  // What MIDI, Home Assistant and the header read.
  await until(request, (s) => s.energyOverride === 'blinder');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.up();
  await until(request, (s) => s.energyOverride === null);
});

test('an energy pad set to loop starts its effect on a tap and the next tap stops it', async ({ page, request }) => {
  const { index: _i, bank, slot, ...before } = await padOf(request, 'energy.uvWash');
  await request.put(`/api/pads/${bank}/${slot}`, { data: { ...before, launch: 'loop' } });
  try {
    await open(page, 'perform');
    const uv = cell(page, { bank, slot });
    await uv.scrollIntoViewIfNeeded();
    await uv.click();
    await until(request, (s) => s.energyOverride === 'uv-wash');
    await page.waitForTimeout(700);
    await until(request, (s) => s.energyOverride === 'uv-wash', { timeout: 500 });
    await uv.click();
    await until(request, (s) => s.energyOverride === null);
  } finally {
    await request.put(`/api/pads/${bank}/${slot}`, { data: before });
  }
});

test('a hold pad runs while held, and lets go when the window loses focus', async ({ page, request }) => {
  await open(page, 'perform');
  const blinder = await padOf(request, 'energy.blinder');
  const button = cell(page, blinder);
  await button.scrollIntoViewIfNeeded();
  await hold(page, button);
  await until(request, (s) => !!s.pads.lit[blinder.index]);
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.dispatchEvent(new window.Event('blur')));
  await until(request, (s) => !s.pads.lit[blinder.index]);
  await page.mouse.up();
});

test('a hold pad lets go when the bank switches under it, and the finger\'s up starts nothing', async ({ page, request }) => {
  await open(page, 'perform');
  const blinder = await padOf(request, 'energy.blinder');
  const button = cell(page, blinder);
  await button.scrollIntoViewIfNeeded();
  await hold(page, button);
  await until(request, (s) => !!s.pads.lit[blinder.index]);
  // A second finger on bank B, as a programmatic click: the held button unmounts.
  await page.evaluate(() => window.document.querySelectorAll('.pad-bank')[1].click());
  await expect(cell(page, { bank: 1, slot: 0 })).toBeVisible();
  await until(request, (s) => !s.pads.lit[blinder.index]);
  await page.mouse.up();
  // The B pad under the finger stays dark.
  const under = cell(page, { bank: 1, slot: blinder.slot });
  await page.waitForTimeout(300);
  expect((await state(request)).pads.lit[8 + blinder.slot]).toBeFalsy();
  await expect(under).toHaveAttribute('aria-pressed', 'false');
});

test('armed, a rapid preset pad asks before the acknowledgement on the deck and on the command bar strip', async ({ page, request }) => {
  // Armed without the acknowledgement, as a remote leaves it; disarmed nothing asks.
  await control(request, 'arm');
  await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: false } } });
  // A1 as a fresh install has it: another spec may have changed it.
  const { bank: _b, slot: _s, ...before } = (await state(request)).pads.layout.find((p) => p.bank === 0 && p.slot === 0);
  await request.put('/api/pads/0/0', { data: { ...before, content: { kind: 'preset', id: 'energy.whiteStrobe' }, launch: 'hold' } });
  try {
    await open(page, 'perform');
    const white = await padOf(request, 'energy.whiteStrobe');
    // A voice another spec left on A1 may light it; the press must change nothing.
    const litBefore = !!(await state(request)).pads.lit[white.index];
    const pad = cell(page, white);
    await expect(pad).toHaveAttribute('data-safety', 'ask');
    await expect(cell(page, await padOf(request, 'energy.blinder'))).not.toHaveAttribute('data-safety', 'ask');
    await pad.click();
    const dialog = page.getByRole('alertdialog', { name: 'Rapid flashing' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(pad).toHaveAttribute('aria-pressed', String(litBefore));
    // G7: the command bar and its strip of bank A went; the deck is where the pads are played.
    const s = await state(request);
    expect(!!s.pads.lit[white.index]).toBe(litBefore);
    expect(s.safety.photosensitivityAcknowledged).toBe(false);
  } finally {
    await request.put('/api/pads/0/0', { data: before });
    await control(request, 'disarm');
  }
});

// G7: the command bar went; its typed tempo, beat division and −1/+1 (operator: "Keep on Perform") are Perform's, beside ½ and ×2.
test('Perform types the tempo, nudges it by one, halves and doubles it, and sets the beat division', async ({ page, request }) => {
  const before = await state(request);
  const now = async () => (await state(request)).bpm;
  try {
    await set(request, { bpm: 120, beatDivision: 1 });
    await open(page, 'perform');
    const tempo = page.getByRole('group', { name: 'Tempo', exact: true });
    await tempo.getByRole('button', { name: 'Tempo 120 BPM. Press to type a tempo.' }).click();
    await tempo.getByLabel('Tempo, BPM').fill('128.5');
    await tempo.getByLabel('Tempo, BPM').press('Enter');
    await expect.poll(now, 'typed').toBe(128.5);
    await tempo.getByRole('button', { name: 'Tempo 128.5 BPM. Press to type a tempo.' }).click();
    await tempo.getByLabel('Tempo, BPM').fill('90');
    await tempo.getByLabel('Tempo, BPM').press('Escape');
    await expect(tempo.getByRole('button', { name: 'Tempo 128.5 BPM. Press to type a tempo.' })).toBeVisible();
    expect(await now(), 'Escape leaves the tempo as it was').toBe(128.5);
    await tempo.getByRole('button', { name: 'Tempo +1 BPM' }).click();
    await expect.poll(now, '+1').toBe(129.5);
    await tempo.getByRole('button', { name: 'Tempo −1 BPM' }).click();
    await expect.poll(now, '−1').toBe(128.5);
    await tempo.getByRole('button', { name: 'Half tempo' }).click();
    await expect.poll(now, '½').toBeCloseTo(64.25, 1);
    await tempo.getByRole('button', { name: 'Double tempo, ×2' }).click();
    await expect.poll(now, '×2').toBeCloseTo(128.5, 1);
    const division = tempo.getByRole('group', { name: 'Beat division' });
    await division.getByRole('button', { name: '1/4', exact: true }).click();
    await expect.poll(async () => (await state(request)).beatDivision, 'beat division').toBe(4);
    await expect(division.getByRole('button', { name: '1/4', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await set(request, { bpm: before.bpm, beatDivision: before.beatDivision });
  }
});

// 2026-12-01, "why does the layout jitter?": a tempo heard live crosses whole numbers all the time, and each tenth that
// came or went changed the width of the Clock chip and of the tempo button, pushing what stands after them.
test('the tempo row keeps its place whatever the tempo reads', async ({ page, request }) => {
  const box = (locator) => locator.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page, 'perform');
  const sync = page.getByRole('region', { name: 'Sync health' });
  const tempo = sync.getByRole('group', { name: 'Tempo', exact: true });
  const button = tempo.locator('.perform-bpm');
  const parts = {
    clock: sync.locator('.perform-chip', { hasText: 'Clock' }), button, tempo,
    minus: tempo.getByRole('button', { name: 'Tempo −1 BPM' }), live: sync.locator('.perform-chip', { hasText: 'Live input' }),
  };
  const read = async (bpm, text) => {
    await set(request, { bpm });
    await expect(button).toHaveText(text);
    await expect(parts.clock).toContainText(`${text} BPM`);
    const at = {};
    for (const [name, locator] of Object.entries(parts)) at[name] = await box(locator);
    return at;
  };
  const whole = await read(166, '166');
  for (const [bpm, text] of [[166.4, '166.4'], [99.7, '99.7'], [20, '20'], [299.9, '299.9']]) expect(await read(bpm, text), `at ${bpm} BPM`).toEqual(whole);
});

test('the bank tabs switch the eight pads shown', async ({ page, request }) => {
  await open(page, 'perform');
  const { pads } = await state(request);
  await expect(page.locator('.pad-cell[data-bank="0"]')).toHaveCount(8);
  await page.getByRole('tab', { name: 'B' }).click();
  await expect(page.locator('.pad-cell[data-bank="1"]')).toHaveCount(8);
  await expect(page.locator('.pad-cell[data-bank="0"]')).toHaveCount(0);
  const first = pads.layout.find((p) => p.bank === 1 && p.slot === 0);
  await expect(cell(page, first).locator('.pad-label')).toHaveText(first.label);
});

test('a loop pad starts on a tap and stops on the next', async ({ page, request }) => {
  await open(page, 'perform');
  const loop = (await state(request)).pads.layout.find((p) => p.launch === 'loop' && p.content);
  const index = loop.bank * 8 + loop.slot;
  if (loop.bank === 1) await page.getByRole('tab', { name: 'B' }).click();
  const button = cell(page, loop);
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await until(request, (s) => !!s.pads.lit[index]);
  await page.waitForTimeout(700);
  await until(request, (s) => !!s.pads.lit[index], { timeout: 500 });
  await button.click();
  await until(request, (s) => !s.pads.lit[index]);
});

test('blackout, palettes and the master', async ({ page, request }) => {
  await open(page, 'perform');
  // Global controls stay in the header above every view.
  await page.getByRole('group', { name: 'Global show controls' }).getByRole('button', { name: 'Blackout', exact: true }).click();
  await until(request, (s) => s.masterBlackout === true);
  await page.getByRole('group', { name: 'Global show controls' }).getByRole('button', { name: 'Blackout, Restore', exact: true }).click();
  await until(request, (s) => s.masterBlackout === false);

  await page.locator('.palette-strip').getByRole('button', { name: 'Main effect', exact: true }).click();
  const palette = page.locator('[data-palette="solarPunch"]');
  await palette.scrollIntoViewIfNeeded();
  await palette.click();
  await expect(palette).toHaveAttribute('aria-pressed', 'true');
  const chosen = await until(request, (s) => !!s.palette);

  const master = page.getByRole('slider', { name: 'Master dimmer' });
  await master.scrollIntoViewIfNeeded();
  await master.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  await until(request, (s) => s.masterDimmer === 250);
  expect(chosen.palette).toBeTruthy();
});

test('Stop pads ends every voice and the look plays on', async ({ page, request }) => {
  await open(page, 'perform');
  const res = await request.post('/api/voices', { data: { preset: 'hd.auroraDrift', mode: 'latched' } });
  expect(res.ok()).toBe(true);
  await until(request, (s) => s.voices.length === 1);
  await page.getByRole('button', { name: 'Stop pads', exact: true }).click();
  const after = await until(request, (s) => s.voices.length === 0);
  expect([after.running, after.pattern]).toEqual([true, 'chase']);
});

test('every target on the view is at least 44 px on a touch screen', async ({ page }, info) => {
  test.skip(info.project.name !== 'tablet', 'touch sizing');
  await open(page, 'perform');
  // A checkbox is as big as the label that carries it: that is what is tapped.
  const small = await page.evaluate(() => [...document.querySelectorAll('button, select, input:not([type=range]):not([type=checkbox]), label:has(input[type=checkbox]), a[href]')]
    .filter((el) => el.getClientRects().length && !el.classList.contains('skip-link'))
    .map((el) => ({ what: el.textContent.trim().slice(0, 20) || el.getAttribute('aria-label'), h: el.getBoundingClientRect().height }))
    .filter((x) => x.h < 44));
  expect(small).toEqual([]);
});

test('armed, the strobe asks once before the acknowledgement, never after it, and again at the next arm', async ({ page, request }) => {
  try {
    await open(page, 'perform');
    const strobe = page.locator('.strobe-pad .strobe-hold');
    // Disarmed, nothing waits and nothing asks.
    await expect(strobe).not.toHaveAttribute('data-safety', 'ask');
    await control(request, 'arm');
    await expect(strobe).toHaveAttribute('data-safety', 'ask');
    await strobe.click();
    const dialog = page.getByRole('alertdialog', { name: 'Rapid flashing' });
    await expect(dialog).toContainText('Strobe');
    await dialog.getByRole('button', { name: 'I understand — play it' }).click();
    await expect(dialog).toBeHidden();
    await until(request, (s) => s.safety.photosensitivityAcknowledged === true);
    await expect(strobe).not.toHaveAttribute('data-safety', 'ask');
    await strobe.click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await request.post('/api/strobe/off');
    await control(request, 'disarm');
    await until(request, (s) => s.armed === false);
    await control(request, 'arm');
    await expect(strobe, 'this page gave it for the last arm only').toHaveAttribute('data-safety', 'ask');
  } finally {
    await request.post('/api/strobe/off');
    await control(request, 'disarm');
  }
});

test('the palette override goes on with one tap and comes off with Off', async ({ page, request }) => {
  await request.delete('/api/palette-override');
  await open(page, 'perform');
  const strip = page.getByRole('region', { name: 'Palette override' });
  await expect(strip.locator('[data-override="off"]')).toHaveAttribute('aria-pressed', 'true');
  const first = strip.locator('.override-pad:not([data-override="off"])').first();
  await first.click();
  await until(request, (s) => Array.isArray(s.paletteOverride));
  await expect(strip.locator('[data-override="off"]')).toHaveAttribute('aria-pressed', 'false');
  await strip.locator('[data-override="off"]').click();
  await until(request, (s) => s.paletteOverride === null);
  await expect(strip.locator('[data-override="off"]')).toHaveAttribute('aria-pressed', 'true');
});

test('the strobe sheet switches the strobe to a ROOT PAR program and back, keeping the rest', async ({ page, request }) => {
  const before = (await state(request)).strobe.settings;
  try {
    await open(page, 'perform');
    await page.getByRole('button', { name: 'Strobe settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Strobe settings' });
    await expect(sheet.getByRole('slider', { name: 'Flashes per second' })).toBeVisible();
    await sheet.getByRole('combobox', { name: 'Function' }).selectOption('ramp-up-rnd');
    await until(request, (s) => s.strobe.settings.function === 'ramp-up-rnd');
    // A program runs at its speed, on the beat: the rate and the clock are the palette flashes'.
    const speed = sheet.getByRole('slider', { name: 'Strobe speed' });
    await expect(speed).toBeVisible();
    await expect(sheet.getByRole('slider', { name: 'Flashes per second' })).toHaveCount(0);
    await speed.fill('200');
    await until(request, (s) => s.strobe.settings.speed === 200);
    const now = (await state(request)).strobe.settings;
    expect([now.flashesPerSecond, now.palette], 'the other strobe settings are kept').toEqual([before.flashesPerSecond, before.palette]);
    await sheet.getByRole('combobox', { name: 'Function' }).selectOption('palette');
    await until(request, (s) => s.strobe.settings.function === 'palette' && s.strobe.settings.speed === 200);
    await expect(sheet.getByRole('slider', { name: 'Flashes per second' })).toBeVisible();
  } finally {
    await request.put('/api/strobe', { data: { function: before.function ?? 'palette', speed: before.speed ?? 128 } });
  }
});

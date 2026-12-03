// The ported effects no picker offers are listed under Setup → Effect settings, by family, to be judged on the lamps
// (the operator, 2026-12-02: "Show for judging"): each starts from its row and opens its settings in the editor. Show
// keeps them out of its list.

import { test, expect } from '@playwright/test';
import { open, reset, set, state, until } from './helpers.js';

// All effects: the hundred Show lists and the ten utility effects.
const HIDDEN = 163, LISTED = 110, ON_SHOW = 100;
const FAMILIES = [['Channel', 32], ['Iteration', 53], ['Matrix', 4], ['Studio', 19], ['Audio-reactive', 7], ['Bitmap', 22], ['Scene Maker', 8],
  ['Simple ADSR', 7], ['Disco', 11]];

const section = (page) => page.getByRole('region', { name: 'Hidden effects' });
const hiddenRows = async (request) => (await state(request)).patterns.filter((row) => row.retired && !row.variantOf);

test.beforeEach(async ({ request }) => { await reset(request); });
test.afterEach(async ({ request }) => { await reset(request); });

test('Effect settings lists the hidden effects by family; one starts from its row and opens its settings, and Show keeps it out of its list', async ({ page, request }) => {
  const hidden = await hiddenRows(request);
  expect(hidden).toHaveLength(HIDDEN);
  // One the photosensitivity acknowledgement does not stand before.
  const pick = hidden.find((row) => row.family === 'ldj.channel' && !row.rapidFlash);
  await open(page, 'effects');
  await expect(section(page).locator('.effects-hidden-note')).toHaveText('Not offered on Show. Listed here to be judged on the lamps.');
  await expect(section(page).locator('.pattern-btn')).toHaveCount(HIDDEN);
  const groups = await section(page).getByRole('group').evaluateAll((families) => families.map((family) => [family.getAttribute('aria-label'), family.querySelectorAll('.pattern-btn').length]));
  expect(groups).toEqual(FAMILIES);
  await expect(page.locator('.effects-catalogue .pattern-btn'), 'All effects holds none of them').toHaveCount(LISTED);
  await expect(section(page).getByRole('button', { name: /^Favourite / }), 'no star that would lead no list').toHaveCount(0);

  // A tap starts it: the server plays it, and the page says so.
  const row = section(page).locator('.effect-row', { has: page.locator(`.pattern-btn[data-id="${pick.id}"]`) });
  await row.locator('.pattern-btn').click();
  await until(request, (s) => s.pattern === pick.id);
  await expect(row.locator('.pattern-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.effects-now .now-playing')).toContainText(`Main effect: ${pick.name}`);

  // Its pencil opens the editor on it, with settings to change and to save.
  await row.getByRole('button', { name: `Edit ${pick.name}`, exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Edit effect' });
  await expect(sheet.locator('.effect-inspector-head strong')).toHaveText(pick.name);
  await expect(sheet.locator('.effect-inspector-head')).toContainText('On stage');
  await expect(sheet.getByLabel('Foreground brightness', { exact: true })).toBeEnabled();
  await expect(sheet.getByRole('button', { name: 'Save as…', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // The search finds it in its section.
  await page.getByLabel('Search effects').fill(pick.id);
  await expect(section(page).locator('.pattern-btn')).toHaveCount(1);
  await expect(section(page).locator('.pattern-btn')).toHaveAttribute('data-id', pick.id);
  await expect(page.locator('.effects-catalogue .pattern-btn')).toHaveCount(0);

  // Show names what plays and offers it on no tile.
  await page.goto('/#show');
  const show = page.locator('.contained-effects');
  await expect(show.locator('.contained-current-name')).toHaveText(pick.name);
  await expect(show.locator('.contained-row')).toHaveCount(ON_SHOW);
  await expect(show.locator(`.contained-row[data-effect="${pick.id}"]`)).toHaveCount(0);
});

// What a row's tap sends: no guard of the server stands before any of them.
test('the server takes every hidden effect as the playing effect', async ({ request }) => {
  const hidden = await hiddenRows(request);
  for (const row of hidden) {
    await set(request, { pattern: row.id });
    expect((await state(request)).pattern, row.id).toBe(row.id);
  }
  const { control } = await state(request);
  expect(control.fault).toBeNull();
  expect(control.playing).toBe(true);
});

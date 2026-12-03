import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { control, open, reset } from './helpers.js';

const AXE = createRequire(import.meta.url).resolve('axe-core/axe.min.js');

// A Hue bridge the show cannot reach is named on the status chip without a tap, at every width, and the chip keeps
// its box whatever the line reads. The bridges here are addresses under .invalid, which never resolve (RFC 2606):
// the server's own area watch finds them unreachable, and no device is asked anything.

const bridge = (id, label) => ({ id, label, enabled: true, host: `${id}.invalid`, username: 'key', clientKey: 'aabb',
  applicationId: 'app', entertainmentId: '0123abcd-1234-5678-9abc-def012345678' });

async function setBridges(request, bridges) {
  const res = await request.put('/api/settings', { data: { hue: { bridges } } });
  if (!res.ok()) throw new Error(`PUT /api/settings ${res.status()}: ${await res.text()}`);
}

test.beforeEach(async ({ request }) => {
  await setBridges(request, []);
  await reset(request);
});
test.afterEach(async ({ request }) => {
  await setBridges(request, []);
  await reset(request);
});

// The first read of a bridge just added waits on a name lookup that fails.
const READ = { timeout: 15_000 };

for (const width of [360, 800, 1280]) {
  test(`at ${width}px a bridge that does not answer is named on the chip without a tap, and nothing in the header moves for it`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, 'show');
    const header = page.locator('.app-header'), chip = header.locator('.status-chip'), line = chip.locator('.status-chip-hue');
    const rows = (await header.boundingBox()).height;
    await expect(line, 'no bridge on: no Hue line').toHaveCount(0);

    await setBridges(request, [bridge('den', 'Den')]);
    await expect(line).toHaveText('Hue unreachable: Den', READ);
    await expect(line).toBeInViewport();
    await expect(chip).toHaveAccessibleName(/120.*BPM.*Online.*Hue unreachable: Den/);
    await expect(chip).toHaveAttribute('title', /^The show cannot reach the lamps of Hue bridge "Den": the bridge does not answer/);
    expect((await header.boundingBox()).height, 'the header keeps its rows').toBe(rows);
    expect(await header.locator('.picture-source-segments').evaluate((el) => el.scrollWidth <= el.clientWidth), 'the picture source is whole').toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'nothing runs off the page').toBe(true);

    // Other words on the line, the same box: a second bridge and a long name.
    const box = await chip.boundingBox();
    await setBridges(request, [bridge('den', 'The bridge in the den upstairs'), bridge('hall', 'Hall')]);
    await expect(line).toHaveText('Hue unreachable: The bridge in the den upstairs, Hall', READ);
    expect(await chip.boundingBox()).toEqual(box);
    expect(await line.evaluate((el) => getComputedStyle(el).textOverflow), 'what does not fit is cut with an ellipsis').toBe('ellipsis');
    expect((await header.boundingBox()).height).toBe(rows);
  });
}

// From 1001 px the header is one row: Resume takes its place after the master out of the free width, not out of the chip.
test('at 1001px the chip keeps its box when Resume shows', async ({ page, request }) => {
  await page.setViewportSize({ width: 1001, height: 900 });
  await setBridges(request, [bridge('den', 'Den')]);
  await open(page, 'show');
  const chip = page.locator('.app-header .status-chip');
  await expect(chip.locator('.status-chip-hue')).toHaveText('Hue unreachable: Den', READ);
  const box = await chip.boundingBox();
  await control(request, 'freeze');
  await expect(page.getByRole('group', { name: 'Global show controls' }).getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  expect(await chip.boundingBox()).toEqual(box);
});

test('the status details and the bridge\'s card say why in the one sentence, and the card leads there', async ({ page, request }) => {
  await setBridges(request, [bridge('den', 'Den')]);
  await open(page, 'show');
  const chip = page.locator('.app-header .status-chip');
  await expect(chip.locator('.status-chip-hue')).toHaveText('Hue unreachable: Den', READ);
  await chip.click();
  const details = page.getByRole('group', { name: 'Status details' });
  const note = details.locator('.status-details-hue');
  await expect(note).toContainText('The show cannot reach the lamps of Hue bridge "Den": the bridge does not answer');
  await expect(note).toContainText('Check that the bridge has power and is on this network');
  const sentence = await note.textContent();

  await details.locator('a.stat-pill[data-hue="warn"]').click();
  const card = page.locator('.hue-bridge[data-bridge="den"]');
  await expect(card.locator('[data-hue-state]')).toHaveAttribute('data-hue-state', 'unreachable');
  await expect(card.locator('[data-hue-state]')).toHaveText('paired · unreachable');
  await expect(card.locator('.hue-reason')).toHaveText(sentence);
  await expect(card.locator('.setting-note.warn'), 'said once: the card does not add its own failed requests to it').toHaveCount(1);
});

for (const theme of ['dark', 'light', 'red']) {
  test(`the warning on the chip and in the status details has no axe violations in the ${theme} theme`, async ({ page, request }) => {
    await setBridges(request, [bridge('den', 'Den')]);
    await open(page, 'show', { theme });
    await page.addScriptTag({ path: AXE });
    const chip = page.locator('.app-header .status-chip');
    await expect(chip.locator('.status-chip-hue.warn')).toHaveText('Hue unreachable: Den', READ);
    await chip.click();
    await expect(page.locator('.status-details-hue')).toBeVisible();
    const violations = await page.evaluate(async () => {
      const result = await window.axe.run(document.querySelector('.app-header'), { resultTypes: ['violations'] });
      return result.violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
    });
    expect(violations).toEqual([]);
  });
}

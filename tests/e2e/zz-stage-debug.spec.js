// DEBUG ONLY (draft PR, never merged): the stage-room test of line 285 with a dump of what differs.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
const OUT = path.join(process.cwd(), 'test-results', 'stage-dumps');
fs.mkdirSync(OUT, { recursive: true });
async function shot(page, file) {
  const box = await page.locator('.stage3d-canvas').boundingBox();
  const x = Math.ceil(box.x), y = Math.ceil(box.y);
  const clip = { x, y, width: Math.floor(box.x + box.width) - x, height: Math.floor(box.y + box.height) - y };
  await page.screenshot({ clip, path: path.join(OUT, file), style: '.stage3d-note.stage-dark, .preview-paused { visibility: hidden !important; }' });
}
import { control, open, state } from './helpers.js';
import { stageImage } from './stage-image.js';

const current = async (request) => (await request.get('/api/stage/room')).json();
async function replace(request, next) {
  const before = await current(request);
  const result = next ? await request.put('/api/stage/room', { headers: { 'If-Match': before.revision }, data: next })
    : await request.delete('/api/stage/room', { headers: { 'If-Match': before.revision } });
  expect(result.ok()).toBe(true);
}
test.beforeEach(async ({ request }) => { await replace(request, null); });
test.afterEach(async ({ request }) => { await replace(request, null); });
const HOME = {
  version: 1, name: 'Two rooms', bounds: { width: 8, depth: 4, height: 2.5 },
  rooms: [{ id: 'left', label: 'Left room', color: '#ffffff', polygon: [[-3.9, -1.9], [-0.1, -1.9], [-0.1, 1.9], [-3.9, 1.9]] },
    { id: 'right', label: 'Right room', color: '#ffffff', polygon: [[0.1, -1.9], [3.9, -1.9], [3.9, 1.9], [0.1, 1.9]] }],
  objects: [{ id: 'between', kind: 'box', role: 'wall', position: { x: 0, y: 1.25, z: 0 }, size: { x: 0.2, y: 2.5, z: 3.8 } },
    { id: 'block', kind: 'box', role: 'furniture', color: '#ffffff', position: { x: 2, y: 0.5, z: 0 }, size: { x: 1, y: 1, z: 1 } }],
};
const lamp = (id, fixtureId, x) => ({ id, fixtureId, unit: 0, position: { x, y: 2, z: 0 }, confidence: 'estimated' });

test('debug: home vs one room', async ({ page, request }, info) => {
  const [first, second] = (await state(request)).fixtures;
  const summary = page.locator('.stage-room-panel > summary');
  const reload = async (model) => {
    await replace(request, model);
    await summary.click();
    await page.getByRole('button', { name: 'Reload room', exact: true }).click();
    await expect(summary).toHaveText(`Room · ${model.name}`);
    await summary.click();
  };
  const differs = async () => (await stageImage(page, { against: 'home' })).changed;
  await control(request, 'blackout');
  try {
    await replace(request, { ...HOME, bindings: [lamp('lamp', first.id, -2)] });
    await open(page, 'stage');
    if (!(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')))) throw new Error('no WebGL 2 on this runner');
    await expect.poll(async () => {
      const { changed } = await stageImage(page, { against: 'home' });
      await stageImage(page, { remember: 'home' });
      return changed;
    }).toBe(0);
    await shot(page, `home-${info.repeatEachIndex}.png`);
    await reload({ ...HOME, name: 'Both rooms', bindings: [lamp('lamp', first.id, -2), lamp('other', second.id, 2)] });
    await expect.poll(differs).toBeGreaterThan(500);
    await reload({ ...HOME, name: 'One room', rooms: [HOME.rooms[0]], objects: [HOME.objects[0]], bindings: [lamp('lamp', first.id, -2)] });
    let last = null;
    for (let i = 0; i < 25; i++) { last = await differs(); if (last === 0) break; await page.waitForTimeout(200); }
    await stageImage(page, { remember: 'one' });
    const box = await page.locator('.stage3d-canvas').boundingBox();
    const dump = await page.evaluate(() => {
      const a = window.__stageFrames.home, b = window.__stageFrames.one, out = [];
      for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1) out.push({ i, home: a[i], one: b[i] });
      return { n: a.length, diffs: out.slice(0, 20), count: out.length };
    });
    const width = Math.floor(box.x + box.width) - Math.ceil(box.x), height = Math.floor(box.y + box.height) - Math.ceil(box.y);
    const record = { repeat: info.repeatEachIndex, last, box, width, height, n: dump.n, count: dump.count,
      diffs: dump.diffs.map((d) => ({ x: d.i % width, y: Math.floor(d.i / width), home: d.home, one: d.one })) };
    fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(record) + '\n');
    if (dump.count) { await shot(page, `one-${info.repeatEachIndex}.png`); console.log('DIFF', JSON.stringify(record)); }
    else fs.rmSync(path.join(OUT, `home-${info.repeatEachIndex}.png`), { force: true });
    expect(dump.count, 'pixels that differ').toBe(0);
  } finally {
    await control(request, 'restore');
  }
});

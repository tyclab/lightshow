import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import { control, open, state } from './helpers.js';
import { stageImage } from './stage-image.js';

const room = {
  version: 1, name: 'Test room', bounds: { width: 6, depth: 4, height: 2.5 },
  rooms: [{ id: 'floor', label: 'Floor', polygon: [[-3, -2], [3, -2], [3, 2], [-3, 2]] }],
  objects: [{ id: 'wall', kind: 'box', role: 'wall', position: { x: -2.9, y: 1.25, z: 0 }, size: { x: 0.2, y: 2.5, z: 4 } }],
  bindings: [],
};
const current = async (request) => (await request.get('/api/stage/room')).json();
async function replace(request, next) {
  const before = await current(request);
  const result = next ? await request.put('/api/stage/room', { headers: { 'If-Match': before.revision }, data: next })
    : await request.delete('/api/stage/room', { headers: { 'If-Match': before.revision } });
  expect(result.ok()).toBe(true);
}
async function showPanel(page) {
  await open(page, 'stage');
  await page.locator('.stage-room-panel > summary').click();
}
async function seeded(request) {
  const fixture = (await state(request)).fixtures[0];
  await replace(request, { ...room, bindings: [{ id: 'lamp', fixtureId: fixture.id, position: { x: 0, y: 1.2, z: 0 }, confidence: 'estimated' }] });
  return fixture;
}
test.beforeEach(async ({ request }) => { await replace(request, null); });
test.afterEach(async ({ request }) => { await replace(request, null); });

test('room import preserves the engine patch and output arm state', async ({ page, request }) => {
  const before = await state(request);
  await showPanel(page);
  await page.getByLabel('Choose room JSON').setInputFiles({ name: 'room.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(room)) });
  await page.getByRole('button', { name: 'Use Test room', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cutaway walls', exact: true })).toBeVisible();
  await expect.poll(async () => (await current(request)).room?.objects.length).toBe(1);
  const after = await state(request);
  expect(after.fixtures).toEqual(before.fixtures);
  expect(after.armed).toBe(before.armed);
});

test('an unplaced fixture gains a preview position through the editor', async ({ page, request }) => {
  await replace(request, room);
  const fixture = (await state(request)).fixtures[0];
  await showPanel(page);
  await page.getByRole('button', { name: 'Place', exact: true }).first().click();
  await page.getByLabel('Floor X (m)', { exact: true }).fill('1.25');
  await page.getByLabel('Height Y (m)', { exact: true }).fill('1.5');
  await page.getByRole('button', { name: 'Save position', exact: true }).click();
  await expect.poll(async () => (await current(request)).room.bindings[0]?.position).toEqual({ x: 1.25, y: 1.5, z: 0 });
  expect((await current(request)).room.bindings[0].fixtureId).toBe(fixture.id);
});

test('existing room positions can be edited without changing patch positions', async ({ page, request }) => {
  const fixture = await seeded(request);
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Floor Z (m)', { exact: true }).fill('-1.5');
  await page.getByRole('button', { name: 'Save position', exact: true }).click();
  await expect.poll(async () => (await current(request)).room.bindings[0].position.z).toBe(-1.5);
  expect((await state(request)).fixtures.find((entry) => entry.id === fixture.id).position).toEqual(fixture.position);
});

test('moving a strip translates every corner without changing its patch', async ({ page, request }) => {
  const fixture = (await state(request)).fixtures[0];
  const path = [{ x: -1, y: 1.2, z: 0 }, { x: 1, y: 1.2, z: 0 }, { x: 1, y: 1.2, z: 1 }];
  await replace(request, { ...room, bindings: [{ id: 'strip', fixtureId: fixture.id, path,
    position: { x: 0, y: 1.2, z: 0 }, confidence: 'estimated' }] });
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Floor Z (m)', { exact: true }).fill('-1');
  await page.getByRole('button', { name: 'Save position', exact: true }).click();
  await expect.poll(async () => (await current(request)).room.bindings[0].path)
    .toEqual(path.map((point) => ({ ...point, z: point.z - 1 })));
  expect((await state(request)).fixtures.find((entry) => entry.id === fixture.id)).toEqual(fixture);
});

test('a physical light can average several output sources through the editor', async ({ page, request }) => {
  const first = await seeded(request);
  const second = (await state(request)).fixtures.find((fixture) => fixture.id !== first.id);
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('combobox', { name: 'Colour preview', exact: true }).selectOption('average');
  await page.getByRole('button', { name: 'Add source', exact: true }).click();
  await page.getByRole('combobox', { name: 'Source 2 fixture', exact: true }).selectOption(String(second.id));
  await page.getByLabel('Source 2 weight', { exact: true }).fill('3');
  await page.getByRole('button', { name: 'Save position', exact: true }).click();
  await expect.poll(async () => (await current(request)).room.bindings[0]?.sources).toEqual([
    { fixtureId: first.id, unit: 0, weight: 1 }, { fixtureId: second.id, unit: 0, weight: 3 },
  ]);
  expect((await current(request)).room.bindings).toHaveLength(1);
});

test('switching an average to one output preserves it when declined', async ({ page, request }) => {
  const fixtures = (await state(request)).fixtures;
  const sources = fixtures.slice(0, 2).map((fixture) => ({ fixtureId: fixture.id, unit: 0, weight: 1 }));
  await replace(request, { ...room, bindings: [{ id: 'average', aggregation: 'weightedMean', sources,
    position: { x: 0, y: 1.2, z: 0 }, confidence: 'estimated' }] });
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('combobox', { name: 'Colour preview', exact: true }).selectOption('single');
  await expect(page.getByRole('combobox', { name: 'Colour preview', exact: true })).toHaveValue('average');
  await expect(page.locator('.stage-room-source')).toHaveCount(2);
  await page.getByRole('button', { name: 'Save position', exact: true }).click();
  await expect(page.locator('.stage-room-editor')).toHaveCount(0);
  expect((await current(request)).room.bindings[0].sources).toEqual(sources);
});

test('removing a room position returns the fixture to the placement list', async ({ page, request }) => {
  await seeded(request);
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(async () => (await current(request)).room.bindings.length).toBe(0);
  await expect(page.getByRole('button', { name: 'Place', exact: true })).toHaveCount((await state(request)).fixtures.length);
});

test('editing an imported position preserves sub-centimetre coordinates', async ({ page, request }) => {
  const fixture = (await state(request)).fixtures[0];
  const position = { x: -1.23456789, y: 0.0123, z: 0.34567 };
  await replace(request, { ...room, bindings: [{ id: 'lamp', fixtureId: fixture.id, position, confidence: 'estimated' }] });
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: 'Save position', exact: true }).click();
  await expect(page.locator('.stage-room-editor')).toHaveCount(0);
  expect((await current(request)).room.bindings[0].position).toEqual(position);
});

test('reloading a changed room discards its stale placement draft', async ({ page, request }) => {
  await seeded(request);
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await replace(request, room);
  await page.getByRole('button', { name: 'Reload room', exact: true }).click();
  await expect(page.locator('.stage-room-editor')).toHaveCount(0);
});

test('clearing a room asks before discarding an unsaved position', async ({ page, request }) => {
  await seeded(request);
  await showPanel(page);
  await page.locator('.stage-room-bindings > summary').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Floor X (m)', { exact: true }).fill('1.5');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Use generic venue', exact: true }).click();
  await expect(page.getByLabel('Floor X (m)', { exact: true })).toHaveValue('1.5');
  expect((await current(request)).room.bindings).toHaveLength(1);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Use generic venue', exact: true }).click();
  await expect.poll(async () => (await current(request)).room).toBeNull();
  await expect(page.locator('.stage-room-editor')).toHaveCount(0);
});

test('room download preserves geometry and saved light positions', async ({ page, request }) => {
  await seeded(request);
  await showPanel(page);
  const saved = (await current(request)).room;
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download room JSON', exact: true }).click();
  const download = await downloading;
  expect(JSON.parse(await fs.readFile(await download.path(), 'utf8'))).toEqual(saved);
});

test('placement fields cannot change during an in-flight save', async ({ page, request }) => {
  await replace(request, room);
  await showPanel(page);
  await page.getByRole('button', { name: 'Place', exact: true }).first().click();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/stage/room', async (route) => {
    if (route.request().method() === 'PUT') await gate;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Save position', exact: true }).click();
    await expect(page.getByLabel('Floor X (m)', { exact: true })).toBeDisabled();
  } finally { release(); }
  await expect(page.locator('.stage-room-editor')).toHaveCount(0);
});

test('a stale import cannot overwrite another room edit', async ({ page, request }) => {
  await replace(request, room);
  await showPanel(page);
  await expect(page.getByRole('button', { name: 'Use generic venue', exact: true })).toBeVisible();
  await replace(request, { ...room, name: 'Newer room' });
  await page.getByLabel('Choose room JSON').setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(room)) });
  const refused = page.waitForResponse((response) => response.url().endsWith('/api/stage/room') && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Use Test room', exact: true }).click();
  expect((await refused).status()).toBe(412);
  expect((await current(request)).room.name).toBe('Newer room');
});


test('private triangle mesh imports render distinct geometry and preserve outputs and downloaded data', async ({ page, request }) => {
  const before = await state(request);
  const object = { id: 'sculpture', kind: 'mesh', role: 'furniture', position: { x: 0, y: 1, z: 0 }, size: { x: 2, y: 2, z: 2 }, color: '#aabbdd',
    mesh: { vertices: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0, 0.5, -0.5], [0, 0, 0.5]], triangles: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]] } };
  const model = { ...room, objects: [object] }, errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await showPanel(page);
  await page.getByLabel('Choose room JSON').setInputFiles({ name: 'mesh-room.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(model)) });
  await page.getByRole('button', { name: 'Use Test room', exact: true }).click();
  await expect.poll(async () => (await current(request)).room?.objects[0]?.kind).toBe('mesh');
  const canvas = page.locator('.stage3d-canvas');
  await expect(canvas).toBeVisible();
  const meshImage = await canvas.screenshot();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download room JSON', exact: true }).click();
  const download = await downloading;
  expect(JSON.parse(await fs.readFile(await download.path(), 'utf8')).objects[0]).toEqual(object);
  const box = { ...object }; delete box.mesh;
  await replace(request, { ...model, objects: [{ ...box, kind: 'box' }] });
  await page.getByRole('button', { name: 'Reload room', exact: true }).click();
  await expect.poll(async () => Buffer.compare(await canvas.screenshot(), meshImage)).not.toBe(0);
  expect(errors).toEqual([]);
  const after = await state(request);
  expect(after.fixtures).toEqual(before.fixtures);
  expect(after.armed).toBe(before.armed);
});

// A home of two rooms, white-floored, with the wall between them and a white block in the right one.
const HOME = {
  version: 1, name: 'Two rooms', bounds: { width: 8, depth: 4, height: 2.5 },
  rooms: [{ id: 'left', label: 'Left room', color: '#ffffff', polygon: [[-3.9, -1.9], [-0.1, -1.9], [-0.1, 1.9], [-3.9, 1.9]] },
    { id: 'right', label: 'Right room', color: '#ffffff', polygon: [[0.1, -1.9], [3.9, -1.9], [3.9, 1.9], [0.1, 1.9]] }],
  objects: [{ id: 'between', kind: 'box', role: 'wall', position: { x: 0, y: 1.25, z: 0 }, size: { x: 0.2, y: 2.5, z: 3.8 } },
    { id: 'block', kind: 'box', role: 'furniture', color: '#ffffff', position: { x: 2, y: 0.5, z: 0 }, size: { x: 1, y: 1, z: 1 } }],
};
const lamp = (id, fixtureId, x) => ({ id, fixtureId, unit: 0, position: { x, y: 2, z: 0 }, confidence: 'estimated' });

test('a home is stored whole and drawn where the rig stands: the panel names the room, and the one without a light is left out', async ({ page, request }) => {
  const [first, second] = (await state(request)).fixtures;
  const home = { ...HOME, bindings: [lamp('lamp', first.id, -2)] };
  await replace(request, home);
  await showPanel(page);
  const panel = page.locator('.stage-room-panel');
  await expect(panel).toContainText('The stage draws where the rig stands: Left room. 1 room without a light is not drawn.');
  // What an outside tool reads back is what it stored, whatever the page draws of it, and so is the download.
  expect((await current(request)).room).toEqual(home);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download room JSON', exact: true }).click();
  expect(JSON.parse(await fs.readFile(await (await downloading).path(), 'utf8'))).toEqual(home);
  // A light in the other room: the rig stands in both, and nothing is left out.
  await replace(request, { ...HOME, name: 'Both rooms', bindings: [lamp('lamp', first.id, -2), lamp('other', second.id, 2)] });
  await page.getByRole('button', { name: 'Reload room', exact: true }).click();
  await expect(panel.locator('summary').first()).toHaveText('Room · Both rooms');
  await expect(panel).not.toContainText('The stage draws where the rig stands');
});

test('Cutaway walls is offered only where the stage draws a wall it would cut', async ({ page, request }) => {
  const [first] = (await state(request)).fixtures;
  const cutaway = page.getByRole('button', { name: 'Cutaway walls', exact: true });
  const summary = page.locator('.stage-room-panel > summary');
  const reload = async (model) => {
    await replace(request, model);
    await page.getByRole('button', { name: 'Reload room', exact: true }).click();
    await expect(summary).toHaveText(`Room · ${model.name}`);
  };
  await replace(request, { ...room, name: 'No wall', objects: [] });
  await showPanel(page);
  // The room is on the stage: its own viewpoint is offered.
  await expect(page.getByRole('button', { name: 'Eye level', exact: true })).toBeVisible();
  await expect(cutaway).toHaveCount(0);
  await reload({ ...room, name: 'High wall' });
  await expect(cutaway).toBeVisible();
  await reload({ ...room, name: 'Low wall', objects: [{ ...room.objects[0], position: { ...room.objects[0].position, y: 0.25 }, size: { ...room.objects[0].size, y: 0.5 } }] });
  await expect(cutaway).toHaveCount(0);
  // A home whose one wall bounds the room the rig does not stand in: stored, and not drawn.
  const far = { id: 'far', kind: 'box', role: 'wall', position: { x: -3.95, y: 1.25, z: 0 }, size: { x: 0.1, y: 2.5, z: 3.8 } };
  await reload({ ...HOME, name: 'Wall next door', objects: [far], bindings: [lamp('lamp', first.id, 2)] });
  await expect(page.locator('.stage-room-panel')).toContainText('The stage draws where the rig stands: Right room.');
  await expect(cutaway).toHaveCount(0);
  await reload({ ...HOME, name: 'Wall here', objects: [far], bindings: [lamp('lamp', first.id, -2)] });
  await expect(cutaway).toBeVisible();
});

test('a room the rig does not stand in is not in the picture: a home draws as its lit room alone, and with the other room once a light stands in it', async ({ page, request }) => {
  const [first, second] = (await state(request)).fixtures;
  const summary = page.locator('.stage-room-panel > summary');
  // The room reloaded through its panel, which is closed again: the stage lies where it lay, in the same page.
  const reload = async (model) => {
    await replace(request, model);
    await summary.click();
    await page.getByRole('button', { name: 'Reload room', exact: true }).click();
    await expect(summary).toHaveText(`Room · ${model.name}`);
    await summary.click();
  };
  const differs = async () => (await stageImage(page, { against: 'home' })).changed;
  // Under Blackout every light is drawn off: the picture is the room alone, and still.
  await control(request, 'blackout');
  try {
    await replace(request, { ...HOME, bindings: [lamp('lamp', first.id, -2)] });
    await open(page, 'stage');
    test.skip(!(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))), 'This browser has no WebGL 2: the 3D room is not drawn.');
    await expect(page.getByRole('button', { name: 'Cutaway walls', exact: true })).toBeVisible();
    // The home's picture once it stands, kept as `home`: two reads in a row the same.
    await expect.poll(async () => {
      const { changed } = await stageImage(page, { against: 'home' });
      await stageImage(page, { remember: 'home' });
      return changed;
    }, { message: 'the home\'s picture stands' }).toBe(0);
    // With a light in the right room the stage draws both: another picture.
    await reload({ ...HOME, name: 'Both rooms', bindings: [lamp('lamp', first.id, -2), lamp('other', second.id, 2)] });
    await expect.poll(differs, { message: 'the right room is in the picture' }).toBeGreaterThan(500);
    // The lit room as a model of its own (its outline, the wall, the lamp) draws as the home did, pixel for pixel.
    await reload({ ...HOME, name: 'One room', rooms: [HOME.rooms[0]], objects: [HOME.objects[0]], bindings: [lamp('lamp', first.id, -2)] });
    await expect.poll(differs, { message: 'the home drew its lit room and nothing else' }).toBe(0);
  } finally {
    await control(request, 'restore');
  }
});

test('room imports accept bounded files above one megabyte and reject files above the request limit', async ({ page, request }) => {
  await replace(request, room);
  await showPanel(page);
  const body = Buffer.from(JSON.stringify({ ...room, name: 'Detailed room' }) + ' '.repeat(1024 * 1024));
  await page.getByLabel('Choose room JSON').setInputFiles({ name: 'detailed-room.json', mimeType: 'application/json', buffer: body });
  await page.getByRole('button', { name: 'Use Detailed room', exact: true }).click();
  await expect.poll(async () => (await current(request)).room?.name).toBe('Detailed room');
  await page.getByLabel('Choose room JSON').setInputFiles({ name: 'too-large.json', mimeType: 'application/json', buffer: Buffer.alloc(12 * 1024 * 1024 + 1, ' ') });
  await expect(page.getByText('Room files must be at most 12 MiB.', { exact: true })).toBeVisible();
  expect((await current(request)).room.name).toBe('Detailed room');
});

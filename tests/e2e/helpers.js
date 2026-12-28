import { expect } from '@playwright/test';

export async function controlAction(request, action, extra = {}) {
  const { control: { version, session, revision } } = await (await request.get('/api/control')).json();
  const response = await request.post('/api/control', { data: { version, session, revision, action, ...extra } });
  await expect(response).toBeOK();
}

export async function resetServerState(request) {
  // Stop clears all pads. Keep the synthetic patch, discard every per-test override.
  for (const action of ['stop', 'disarm', 'resume', 'restore']) await controlAction(request, action);
  await expect(await request.post('/api/picture/source', { data: { source: 'effects' } })).toBeOK();
  await expect(await request.delete('/api/palette-override')).toBeOK();
  for (const id of [1, 2]) await expect(await request.post(`/api/fixture/${id}/clear`)).toBeOK();
  await expect(await request.post('/api/set', { data: { bpm: 120, pattern: 'ribbon', masterDimmer: 255 } })).toBeOK();
}

export async function waitForShowReady(page) {
  await expect(page.locator('.status-chip-conn')).toContainText('Online');
}

export function rectsOverlap(a, b, tolerance = 1) {
  return a.x + tolerance < b.x + b.width && a.x + a.width > b.x + tolerance
    && a.y + tolerance < b.y + b.height && a.y + a.height > b.y + tolerance;
}

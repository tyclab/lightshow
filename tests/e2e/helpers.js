// Shared HTTP state-reset helpers so every Playwright spec runs independently in any order.

export async function controlAction(request, action, extra = {}) {
  const getRes = await request.get('/api/control');
  const { control } = await getRes.json();
  const res = await request.post('/api/control', {
    data: { version: 1, session: control.session, revision: control.revision, action, ...extra },
  });
  return res.json();
}

export async function resetServerState(request) {
  await request.post('/api/control', { data: { action: 'stop' } });
  await request.post('/api/control', { data: { action: 'disarm' } });

  const { control } = await (await request.get('/api/control')).json();
  if (control.frozen) await controlAction(request, 'resume');
  if (control.blackout) await controlAction(request, 'restore');
  if (control.programme !== 'look') await controlAction(request, 'select', { programme: 'look' });

  await request.delete('/api/voices');
  await request.post('/api/energy/off');
  await request.post('/api/picture/source', { data: { source: 'effects' } });
  await request.delete('/api/palette-override');

  for (const id of [1, 2, 3]) {
    await request.post(`/api/fixture/${id}/clear`);
  }

  await request.post('/api/set', {
    data: {
      bpm: 120,
      pattern: 'ribbon',
      masterDimmer: 255,
      effectColours: null,
      background: { version: 1, mode: 'follow', level: 1, colour: { r: 255, g: 160, b: 70, w: 0, a: 0, uv: 0 } },
    },
  });
}

export async function waitForShowReady(page) {
  await page.waitForSelector('.app-header', { state: 'visible' });
  await page.waitForFunction(() => {
    const conn = document.querySelector('.status-chip-conn');
    return conn && /Online/i.test(conn.textContent || '');
  });
}

export function rectsOverlap(a, b, tolerance = 1) {
  return a.x + tolerance < b.x + b.width
    && a.x + a.width > b.x + tolerance
    && a.y + tolerance < b.y + b.height
    && a.y + a.height > b.y + tolerance;
}

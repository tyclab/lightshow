import { test, expect } from '@playwright/test';
import { resetServerState, waitForShowReady } from './helpers.js';

// Captures WebGL2 contexts with preserveDrawingBuffer enabled so pixel readback and leak counts are deterministic.
const TRACK_WEBGL_INIT = () => {
  const orig = HTMLCanvasElement.prototype.getContext;
  window.__e2eWebgl = { stage: [], all: [] };
  HTMLCanvasElement.prototype.getContext = function getContextPatched(type, attrs) {
    const isGl = type === 'webgl2' || type === 'webgl';
    const nextAttrs = isGl ? { ...(attrs || {}), preserveDrawingBuffer: true } : attrs;
    const ctx = orig.call(this, type, nextAttrs);
    if (isGl && ctx) {
      const entry = { type, canvas: this, ctx };
      window.__e2eWebgl.all.push(entry);
      if (this.classList.contains('stage3d-canvas')) window.__e2eWebgl.stage.push(entry);
    }
    return ctx;
  };
};

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  await page.addInitScript(TRACK_WEBGL_INIT);
});

async function waitForStage3dReady(page) {
  await page.waitForSelector('.stage3d-canvas', { state: 'visible' });
  await page.waitForFunction(() => {
    const entries = window.__e2eWebgl?.stage || [];
    const last = entries[entries.length - 1];
    return !!last && last.type === 'webgl2' && !last.ctx.isContextLost()
      && last.canvas.width > 100 && last.canvas.height > 100
      && !document.querySelector('.stage3d-note')?.textContent?.includes('Setting the stage');
  });
}

async function sampleBox(page, xFrac0, xFrac1, yFrac0, yFrac1) {
  return page.evaluate(([x0f, x1f, y0f, y1f]) => {
    const entry = window.__e2eWebgl.stage[window.__e2eWebgl.stage.length - 1];
    const { ctx: gl, canvas } = entry;
    const w = canvas.width, h = canvas.height;
    const x0 = Math.max(0, Math.floor(w * x0f));
    const x1 = Math.min(w, Math.ceil(w * x1f));
    // Canvas yFrac 0 = top of screen -> WebGL readPixels y = h - 1.
    const glY0 = Math.max(0, Math.floor(h * (1 - y1f)));
    const glY1 = Math.min(h, Math.ceil(h * (1 - y0f)));
    const rw = Math.max(1, x1 - x0), rh = Math.max(1, glY1 - glY0);
    const pixels = new Uint8Array(rw * rh * 4);
    gl.readPixels(x0, glY0, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let r = 0, g = 0, b = 0;
    const count = rw * rh;
    for (let i = 0; i < pixels.length; i += 4) {
      r += pixels[i]; g += pixels[i + 1]; b += pixels[i + 2];
    }
    return { r: r / count, g: g / count, b: b / count, width: w, height: h };
  }, [xFrac0, xFrac1, yFrac0, yFrac1]);
}

async function waitFrames(page, count = 4) {
  await page.evaluate((n) => new Promise((resolve) => {
    let left = n;
    const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  }), count);
}

test('WebGL2 3D stage occludes light behind hidden cutaway walls and preserves glass opacity', async ({ page, request }) => {
  await page.goto('/#show');
  await waitForShowReady(page);
  await waitForStage3dReady(page);

  const glInfo = await page.evaluate(() => {
    const entry = window.__e2eWebgl.stage[window.__e2eWebgl.stage.length - 1];
    const gl = entry.ctx;
    return {
      isWebGL2: gl instanceof window.WebGL2RenderingContext,
      lost: gl.isContextLost(),
      renderer: String(gl.getParameter(gl.RENDERER) || ''),
    };
  });
  expect(glInfo.isWebGL2).toBe(true);
  expect(glInfo.lost).toBe(false);
  expect(glInfo.renderer.length).toBeGreaterThan(0);

  const cutawayBtn = page.getByRole('button', { name: 'Cutaway walls' });
  await expect(cutawayBtn).toBeVisible();
  await expect(cutawayBtn).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Above' }).click();
  await waitFrames(page, 6);

  const darkLeft = await sampleBox(page, 0.36, 0.46, 0.45, 0.55);
  const darkRight = await sampleBox(page, 0.54, 0.64, 0.45, 0.55);
  const glassPatch = await sampleBox(page, 0.58, 0.66, 0.28, 0.38);
  const solidPatch = await sampleBox(page, 0.58, 0.66, 0.62, 0.72);

  // Glass (#88ddff, opacity 0.45) sits visually between bare dark floor (#3a3e48) and opaque panel (#88ddff, opacity 1).
  expect(glassPatch.b - darkRight.b).toBeGreaterThan(6);
  expect(solidPatch.b - glassPatch.b).toBeGreaterThan(6);

  // Turn on Fixture 1 (aimed across divider wall at y=1.8m > 0.9m cutaway) and Fixture 2 (bright bulb near wall) to pure red.
  for (const id of [1, 2]) {
    await request.post(`/api/fixture/${id}/override`, {
      data: { enabled: true, r: 255, g: 0, b: 0, w: 0, a: 0, uv: 0, dim: 255, strobe: 0 },
    });
  }
  await page.waitForTimeout(250);
  await waitFrames(page, 6);

  const litLeft = await sampleBox(page, 0.36, 0.46, 0.45, 0.55);
  const litRight = await sampleBox(page, 0.54, 0.64, 0.45, 0.55);

  expect(litLeft.r - darkLeft.r).toBeGreaterThan(35);
  expect(litRight.r - darkRight.r).toBeLessThan(5);
});

test('3D webglcontextlost falls back to 2D plot with reload alert, disables 3D toggle, and drops dead scene from pool', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);
  await waitForStage3dReady(page);

  const beforeCount = await page.evaluate(() => window.__e2eWebgl.stage.length);
  await page.evaluate(() => {
    const entry = window.__e2eWebgl.stage[window.__e2eWebgl.stage.length - 1];
    const ext = entry.ctx.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    else entry.canvas.dispatchEvent(new window.Event('webglcontextlost'));
  });

  const btn3d = page.getByRole('button', { name: '3D room' });
  const btn2d = page.getByRole('button', { name: '2D plot' });
  const alert = page.locator('.stage3d-tools [role="alert"]');

  await expect(btn2d).toHaveAttribute('aria-pressed', 'true');
  await expect(btn3d).toBeDisabled();
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/lost its graphics|2D plot|Reload/i);
  await expect(page.locator('.stage-surface')).toBeVisible();

  // Unmount Show (dead scene must be dropped from scenePool rather than cached), then remount Show.
  await page.getByRole('tab', { name: 'Perform' }).click();
  await page.waitForSelector('.perform-view', { state: 'visible' });

  await page.getByRole('tab', { name: 'Show' }).click();
  await waitForStage3dReady(page);

  const after = await page.evaluate(() => {
    const list = window.__e2eWebgl.stage;
    const latest = list[list.length - 1];
    return { count: list.length, lost: latest.ctx.isContextLost() };
  });
  expect(after.count).toBeGreaterThan(beforeCount);
  expect(after.lost).toBe(false);
  await expect(page.getByRole('button', { name: '3D room' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '3D room' })).toHaveAttribute('aria-pressed', 'true');
});

test('repeated Show -> Rig -> Effects -> Show switches leak no WebGL contexts or stall the main thread', async ({ page }) => {
  await page.goto('/#show');
  await waitForShowReady(page);
  await waitForStage3dReady(page);

  const maxSwitchMs = [];
  const rafDeltas = [];

  const openSetupView = async (label) => {
    await page.locator('.mode-setup-button').click();
    await page.getByRole('menuitem', { name: new RegExp(label, 'i') }).click();
  };

  for (let i = 0; i < 4; i++) {
    const t0 = Date.now();
    await openSetupView('Rig');
    await page.waitForSelector('#panel-rig', { state: 'visible' });

    await openSetupView('Effect settings');
    await page.waitForSelector('#panel-effects', { state: 'visible' });

    await page.getByRole('tab', { name: 'Show' }).click();
    await waitForStage3dReady(page);
    maxSwitchMs.push(Date.now() - t0);

    const delta = await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame((t1) => requestAnimationFrame((t2) => resolve(t2 - t1)));
    }));
    rafDeltas.push(delta);
  }

  const stats = await page.evaluate(() => ({
    stageCreated: window.__e2eWebgl.stage.length,
    totalActive: window.__e2eWebgl.all.filter((e) => !e.ctx.isContextLost()).length,
  }));

  expect(stats.stageCreated).toBeLessThanOrEqual(2);
  expect(stats.totalActive).toBeLessThanOrEqual(3);
  expect(Math.max(...maxSwitchMs)).toBeLessThan(6_000);
  expect(Math.max(...rafDeltas)).toBeLessThan(1_000);
});

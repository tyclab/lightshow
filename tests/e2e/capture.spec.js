import { test, expect } from '@playwright/test';
import { LIVE_PAGE, matchesTarget, pageAction } from '../../tools/browser-visuals/browser.js';
import { gpuCapture } from '../../tools/browser-visuals/gpu-capture.js';

test('the visualizer worker delivers oriented RGB pixels to both feeds and pauses on a fade', async ({ page }) => {
  const url = 'http://127.0.0.1' + LIVE_PAGE.path;
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body:
    '<div data-party-visualizer><div data-party-visualizer-layer><canvas data-party-visualizer-canvas width="8" height="8"></canvas></div></div>' }));
  await page.goto(url);
  // Install the same functions that the helper serializes into the visualizer tab.
  await page.addScriptTag({ content: `window.capture = options => (${pageAction})(options, ${matchesTarget}, ${gpuCapture})` });
  const result = await page.evaluate(async contract => {
    const ctx = document.querySelector(contract.canvas).getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 8, 4);
    ctx.fillStyle = 'blue'; ctx.fillRect(0, 4, 8, 4);
    const read = size => window.capture({ mode: 'capture', page: contract, expected: window.location.href,
      visible: true, width: size, height: size, fit: 'cover' });
    let frames;
    // A cold worker can discard its first sample while Chromium compiles the shaders.
    const deadline = performance.now() + 5000;
    do {
      frames = await Promise.all([read(4), read(2)]);
    } while (frames.some(frame => !frame.ok) && performance.now() < deadline);
    document.querySelector(contract.layer).style.opacity = '0';
    const fade = await read(2);
    await window.capture({ mode: 'cleanup', page: contract, expected: window.location.href });
    return { frames, fade };
  }, LIVE_PAGE);
  for (const [i, size] of [4, 2].entries()) {
    const half = Array(size * size / 2);
    expect(result.frames[i]).toMatchObject({ thread: 'worker', data: [
      ...half.fill([255, 0, 0]).flat(), ...half.fill([0, 0, 255]).flat(),
    ] });
  }
  expect(result.fade).toEqual({ ok: false, idle: true });
});

import { test, expect } from '@playwright/test';
import { LIVE_PAGE, matchesTarget, pageAction } from '../../tools/browser-visuals/browser.js';
import { gpuCapture } from '../../tools/browser-visuals/gpu-capture.js';

test.beforeEach(async ({ page }) => {
  const url = 'http://127.0.0.1' + LIVE_PAGE.path;
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body:
    '<div data-party-visualizer><div data-party-visualizer-layer><canvas data-party-visualizer-canvas width="8" height="8"></canvas></div></div>' }));
  await page.goto(url);
  // Install the same functions that the helper serializes into the visualizer tab.
  await page.addScriptTag({ content: `window.capture = options => (${pageAction})(options, ${matchesTarget}, ${gpuCapture})` });
});

test('the visualizer worker delivers oriented RGB pixels to both feeds and pauses on a fade', async ({ page }) => {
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

test('idle feeds keep their worker, a stalled worker recovers and a failed replacement falls back', async ({ page }) => {
  const result = await page.evaluate(async contract => {
    const source = document.querySelector(contract.canvas);
    const ctx = source.getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 8, 8);
    const clock = performance.now.bind(performance);
    let elapsed = 0, starts = 0, outstanding = 0, hold = false;
    performance.now = () => clock() + elapsed;
    const queued = [];
    // Delay actual worker replies. Advancing only the page clock leaves the GPU free to finish the jobs.
    window.Worker = class extends window.Worker {
      constructor(...args) {
        super(...args);
        starts++;
        this.addEventListener('message', event => {
          outstanding--;
          if (hold) {
            event.stopImmediatePropagation();
            queued.push(() => this.onmessage?.(event));
          }
        });
      }
      postMessage(...args) { outstanding++; super.postMessage(...args); }
    };
    const read = () => window.capture({ mode: 'capture', page: contract, expected: window.location.href,
      visible: true, width: 4, height: 4, fit: 'cover' });
    const good = async () => {
      const start = clock();
      let frame;
      do { frame = await read(); } while (!frame.ok && clock() - start < 6000);
      return frame.thread;
    };
    const warm = await good();
    const layer = source.parentElement;
    layer.style.opacity = '0';
    await read();
    while (outstanding) await new Promise(requestAnimationFrame);
    elapsed += 4000;
    layer.style.opacity = '1';
    const stall = async () => {
      hold = true;
      queued.length = 0;
      const start = clock();
      do { await read(); } while (queued.length < 3 && clock() - start < 5000);
    };
    await stall();
    await read(); // Request another sample while the first post-idle batch is outstanding.
    hold = false;
    queued.splice(0).forEach(deliver => deliver());
    const resumed = await good(), afterIdle = starts;
    if (resumed !== 'worker' || afterIdle !== 1) return { warm, resumed, afterIdle };
    await stall();
    elapsed += 4000;
    hold = false;
    const recovered = await good(), afterStall = starts;
    if (recovered !== 'worker' || afterStall !== 2) return { recovered, afterStall };
    await stall();
    elapsed += 4000;
    await stall();
    elapsed += 4000;
    const fallback = await good();
    elapsed += 4000;
    const again = await good();
    await window.capture({ mode: 'cleanup', page: contract, expected: window.location.href });
    return { warm, resumed, afterIdle, recovered, afterStall, fallback, again, starts };
  }, LIVE_PAGE);
  expect(result).toEqual({ warm: 'worker', resumed: 'worker', afterIdle: 1, recovered: 'worker', afterStall: 2,
    fallback: 'page: worker silent', again: 'page: worker silent', starts: 3 });
});

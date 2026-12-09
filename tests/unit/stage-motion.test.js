// The browser specs' motion reading, driven here by a stand-in page: each screenshot is one grey pixel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stageImage, stageMotion } from '../e2e/stage-image.js';

async function onFakeStage(greys, run) {
  let shots = 0;
  class Image {
    set src(url) {
      this.grey = Buffer.from(url.split(',')[1], 'base64')[0];
      this.width = 1; this.height = 1;
      this.onload();
    }
  }
  const createElement = () => {
    let grey = 0;
    return { getContext: () => ({ drawImage: (image) => { grey = image.grey; }, getImageData: () => ({ data: new Uint8ClampedArray([grey, grey, grey, 255]) }) }) };
  };
  const page = {
    locator: () => ({ scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => ({ x: 0, y: 0, width: 1, height: 1 }) }),
    screenshot: async () => Buffer.from([greys[Math.min(shots++, greys.length - 1)]]),
    evaluate: async (fn, args) => fn(args),
  };
  const before = globalThis.window;
  globalThis.window = { Image, document: { createElement }, __stageFrames: {} };
  try {
    return await run(page, () => shots);
  } finally {
    globalThis.window = before;
  }
}

test('motion against a frame that was never kept is an error, not stillness', async () => {
  await onFakeStage([10], async (page) => {
    await assert.rejects(stageMotion(page, 'absent', { timeout: 50 }), /no frame of this size is kept under "absent"/);
  });
});

test('motion against a kept frame of another size is an error, not stillness', async () => {
  await onFakeStage([10], async (page) => {
    globalThis.window.__stageFrames.wide = new Float32Array(2);
    await assert.rejects(stageMotion(page, 'wide', { timeout: 50 }), /no frame of this size is kept under "wide"/);
  });
});

test('a sampling window of no length still compares one frame', async () => {
  await onFakeStage([10, 10, 200], async (page, shots) => {
    await stageImage(page, { remember: 'still' });
    assert.equal(await stageMotion(page, 'still', { timeout: 0 }), 0);
    assert.equal(shots(), 2, 'one frame was taken and compared');
    assert.equal(await stageMotion(page, 'still', { pixels: 1, timeout: 0 }), 1, 'the changed pixel is counted');
  });
});

test('a still stage reads zero for the whole window and a moving one stops at the first frame that moved enough', async () => {
  await onFakeStage([10], async (page, shots) => {
    await stageImage(page, { remember: 'still' });
    assert.equal(await stageMotion(page, 'still', { timeout: 30 }), 0);
    assert.ok(shots() > 2, 'the window was sampled more than once');
  });
  await onFakeStage([10, 10, 200, 10], async (page, shots) => {
    await stageImage(page, { remember: 'rest' });
    assert.equal(await stageMotion(page, 'rest', { pixels: 1, timeout: 5000 }), 1);
    assert.equal(shots(), 3);
  });
});

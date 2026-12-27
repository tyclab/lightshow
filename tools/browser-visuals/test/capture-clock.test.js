import test from 'node:test';
import assert from 'node:assert/strict';
import { gpuCapture } from '../gpu-capture.js';
import { sleep } from '../wait.js';

/** A WebGL 2 context whose readback finishes `latencyMs` after it starts, and reads back the number of that readback. */
function fakeGl(clock, latencyMs) {
  const constants = { VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, PIXEL_PACK_BUFFER: 6, TIMEOUT_EXPIRED: 7, WAIT_FAILED: 8, CONDITION_SATISFIED: 9 };
  const state = { issued: 0, packed: null };
  const noop = () => {};
  const gl = new Proxy({ ...constants,
    createShader: () => ({}), getShaderParameter: () => true, createProgram: () => ({}), getProgramParameter: () => true, getAttribLocation: () => 0,
    createBuffer: () => ({ value: 0 }), createTexture: () => ({}), isContextLost: () => false, getExtension: () => null,
    bindBuffer: (target, buffer) => { if (target === constants.PIXEL_PACK_BUFFER) state.packed = buffer; },
    readPixels: () => { state.packed.value = ++state.issued; },
    fenceSync: () => ({ readyAt: clock() + latencyMs }),
    clientWaitSync: (sync) => (clock() >= sync.readyAt ? constants.CONDITION_SATISFIED : constants.TIMEOUT_EXPIRED),
    getBufferSubData: (_target, _offset, into) => { into[0] = state.packed.value; },
  }, { get: (target, key) => (key in target ? target[key] : noop) });
  return { gl, state };
}

test('the page samples the visualizer at the asked rate whatever the display rate and the GPU delay, and stops when nobody asks', async (t) => {
  let now = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => now);
  const advance = async (ms) => { for (let i = 0; i < ms; i++) { now += 1; t.mock.timers.tick(1); for (let k = 0; k < 8; k++) await Promise.resolve(); } };
  const saved = Object.fromEntries(['document', 'WebGL2RenderingContext', 'requestAnimationFrame', 'cancelAnimationFrame'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  // A 60 Hz display and a GPU that takes 60 ms, more than two frame periods of the 44 asked for.
  const { gl, state } = fakeGl(() => now, 60);
  globalThis.WebGL2RenderingContext = function WebGL2RenderingContext() {};
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(now), 17);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => gl }) };
  const source = { width: 8, height: 4, isConnected: true }, view = { querySelector: () => source };
  const options = { mode: 'capture', visible: true, width: 1, height: 1, fit: 'cover', fps: 44 };
  try {
    const got = [];
    let asking = true;
    const asker = (async () => { while (asking) { const picture = await gpuCapture(options, source, view); if (picture?.ok) got.push({ at: now, value: picture.data[0] }); } })();
    await advance(1000);
    asking = false; await advance(300); await asker;
    assert.ok(got.length >= 38, `${got.length} pictures in a second, of 44 asked for`);
    assert.ok(got.every((picture, i) => !i || picture.value > got[i - 1].value), 'each request got a picture newer than the one before');
    assert.ok(got.slice(2).every((picture, i) => picture.at - got[i + 1].at <= 30), 'at the frame period, not the GPU delay');
    await advance(600);
    const issued = state.issued;
    await advance(1500);
    assert.equal(state.issued, issued, 'no readbacks once nobody has asked for half a second');
    assert.equal((await gpuCapture({ mode: 'cleanup' }, source, view)), null);
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('a short wait ends on time on a timer that only fires every 15.6 ms; a long wait is left to the timer', async () => {
  let now = 0, timers = 0, turns = 0;
  const tick = 15.6;
  const coarse = { now: () => now, timer: (fn, ms) => { timers++; now = Math.ceil((now + ms) / tick) * tick; fn(); }, turn: (fn) => { turns++; now += 0.05; fn(); } };
  for (const ms of [1, 12, 23, 35]) {
    const started = now; timers = 0;
    await sleep(ms, coarse);
    assert.ok(now - started >= ms && now - started < ms + 0.1, `${ms} ms took ${(now - started).toFixed(2)}`);
    assert.equal(timers, ms > 32 ? 1 : 0);
  }
  const started = now; turns = 0;
  await sleep(250, coarse);
  assert.equal(turns, 0);
  assert.ok(now - started >= 250 && now - started <= 250 + tick);
  await sleep(0, coarse); await sleep(-5, coarse);
  assert.equal(turns, 0);
});

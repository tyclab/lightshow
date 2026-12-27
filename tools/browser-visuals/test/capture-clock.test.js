import test from 'node:test';
import assert from 'node:assert/strict';
import { gpuCapture } from '../gpu-capture.js';

/** A WebGL 2 context whose readback finishes `latencyMs` after it starts, and reads back the number of that readback. */
function fakeGl(clock, latencyMs) {
  const constants = { VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, PIXEL_PACK_BUFFER: 6, TIMEOUT_EXPIRED: 7, WAIT_FAILED: 8, CONDITION_SATISFIED: 9 };
  const state = { issued: 0, packed: null, startedAt: [] };
  const noop = () => {};
  const gl = new Proxy({ ...constants,
    createShader: () => ({}), getShaderParameter: () => true, createProgram: () => ({}), getProgramParameter: () => true, getAttribLocation: () => 0,
    createBuffer: () => ({ value: 0 }), createTexture: () => ({}), isContextLost: () => false, getExtension: () => null,
    bindBuffer: (target, buffer) => { if (target === constants.PIXEL_PACK_BUFFER) state.packed = buffer; },
    readPixels: () => { state.packed.value = ++state.issued; state.startedAt.push(clock()); },
    fenceSync: () => ({ readyAt: clock() + latencyMs }),
    clientWaitSync: (sync) => (clock() >= sync.readyAt ? constants.CONDITION_SATISFIED : constants.TIMEOUT_EXPIRED),
    getBufferSubData: (_target, _offset, into) => { into[0] = state.packed.value; },
  }, { get: (target, key) => (key in target ? target[key] : noop) });
  return { gl, state };
}

test('the page captures at the asked rate whatever the display rate and the GPU delay, and reads nothing back when nobody asks', async (t) => {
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
    const issued = state.issued;
    await advance(1500);
    assert.equal(state.issued, issued, 'no readback starts while nobody asks');
    assert.equal((await gpuCapture({ mode: 'cleanup' }, source, view)), null);
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

/** The page's globals around `run`, on virtual time: `advance(ms)` moves the clock a millisecond at a time. */
async function onFakePage(t, latencyMs, run) {
  let now = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => now);
  const advance = async (ms) => { for (let i = 0; i < ms; i++) { now += 1; t.mock.timers.tick(1); for (let k = 0; k < 8; k++) await Promise.resolve(); } };
  const saved = Object.fromEntries(['document', 'WebGL2RenderingContext'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const { gl, state } = fakeGl(() => now, latencyMs);
  globalThis.WebGL2RenderingContext = function WebGL2RenderingContext() {};
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => gl }) };
  const source = { width: 8, height: 4, isConnected: true }, view = { querySelector: () => source };
  const ask = (wait) => gpuCapture({ mode: 'capture', visible: true, width: 1, height: 1, fit: 'cover', fps: 44, wait }, source, view);
  try { await run({ ask, advance, state, clock: () => now }); await gpuCapture({ mode: 'cleanup' }, source, view); }
  finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test('the page hands the newest picture over when the frame is due, so the helper needs no short wait of its own', async (t) => {
  await onFakePage(t, 5, async ({ ask, advance, state, clock }) => {
    // The helper asks right after each frame and says how long until the next is due: 44 frames a second.
    const period = 1000 / 44, got = [];
    let asking = true, due = 20;
    const asker = (async () => {
      while (asking) {
        const picture = await ask(due - clock());
        if (picture?.ok) got.push({ at: clock(), due, value: picture.data[0], took: picture.took });
        due += period;
      }
    })();
    await advance(1000);
    asking = false; await advance(300); await asker;
    assert.ok(got.length >= 43 && got.length <= 45, `${got.length} pictures in a second, of 44 asked for`);
    assert.ok(got.every((picture) => picture.at >= picture.due && picture.at - picture.due <= 2), 'never before the frame is due, and at most a timer step after');
    assert.ok(got.every((picture, i) => !i || picture.value > got[i - 1].value), 'each a newer picture');
    assert.ok(state.issued >= got.length && state.issued <= got.length + 6, `${state.issued} readbacks for ${got.length} frames: one a frame, and it ends with the asking`);
    const age = got.slice(3).map((picture) => picture.at - state.startedAt[picture.value - 1]);
    assert.ok(Math.max(...age) <= period + 5 + 4, `a picture is at most ${Math.max(...age)} ms old when handed over: a frame period and its readback`);
    assert.ok(got.every((picture) => picture.took >= 5 && picture.took <= 10), 'the readback reports its own time, not the pacing wait');
  });
});

test('a readback slower than two frame periods delays the pictures, not their rate, with the page pacing', async (t) => {
  await onFakePage(t, 60, async ({ ask, advance, clock }) => {
    const period = 1000 / 44, got = [];
    let asking = true, due = 20;
    const asker = (async () => {
      while (asking) {
        const picture = await ask(Math.max(0, due - clock()));
        if (picture?.ok) got.push({ at: clock(), value: picture.data[0] });
        due = Math.max(due + period, clock() + 1000 / 60);
      }
    })();
    await advance(1000);
    asking = false; await advance(300); await asker;
    assert.ok(got.length >= 38, `${got.length} pictures in a second, of 44 asked for`);
    assert.ok(got.every((picture, i) => !i || picture.value > got[i - 1].value), 'each a newer picture');
  });
});

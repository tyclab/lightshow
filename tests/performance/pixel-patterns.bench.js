import test from 'node:test';
import assert from 'node:assert';
import { panel, LOUD_BASS } from '../helpers/pixel-patterns.js';

const W = 64, H = 32;

/** A timed frame counts only if the pattern wrote every cell with finite values and lit the panel. */
function assertRendered(id, out) {
  let written = 0, lit = 0;
  for (const cell of out) {
    if (!cell) continue;
    const [c, d] = cell;
    if (![c.r, c.g, c.b, d].every(Number.isFinite)) continue;
    written++;
    if (d > 0 && c.r + c.g + c.b > 0) lit++;
  }
  assert.strictEqual(written, W * H, `${id}: a timed frame wrote ${written} of ${W * H} cells`);
  assert.ok(lit > 0, `${id}: a timed frame left the panel dark`);
}

test('panel effects fit the established matrix render budget', () => {
  // Relative CPU-work regression, including each pattern's first call. Frames are checked after the clock stops.
  const cost = (id) => {
    let total = 0;
    for (let round = 0; round < 5; round++) {
      const frames = [];
      const started = performance.now();
      for (let k = 0; k < 6; k++) frames.push(panel(id, W, H, { stepPos: k * 0.1, dynamics: LOUD_BASS }).out);
      total += (performance.now() - started) / 6 / 5;
      for (const out of frames) assertRendered(id, out);
    }
    return total;
  };
  const plasma = cost('plasma');
  for (const id of ['bars', 'fire', 'rain']) {
    const took = cost(id);
    assert.ok(took < plasma * 2.5 + 0.5, `${id}: ${took.toFixed(2)} ms a frame, plasma ${plasma.toFixed(2)} ms`);
  }
});

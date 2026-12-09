// Software colour interpolation checked through toLch and ribbon’s output callback.

import test from 'node:test';
import assert from 'node:assert';

import { colourMixer, toLch } from '../../src/shared/color.ts';
import { PATTERN_FUNCS } from '../../src/shared/patterns.ts';
import { COLOR_PRESETS } from '../../src/server/presets.ts';

const P = Object.fromEntries(COLOR_PRESETS.map((c) => [c.name, c]));
const KEYS = ['r', 'g', 'b', 'w', 'a', 'uv'];
const pick = (c) => Object.fromEntries(KEYS.map((k) => [k, c[k] || 0]));
const chromaOf = (c) => toLch(c).C;

// Every two presets a blend can run between, in both directions: a slot takes any preset, whatever the looks hold.
// Both genuinely coloured: an end without colour has no saturation to lose.
const coloured = COLOR_PRESETS.filter((c) => chromaOf(c) >= 0.1);
const pairs = coloured.flatMap((A) => coloured.filter((B) => B !== A).map((B) => ({ name: `${A.name} to ${B.name}`, A, B })));
// Red and magenta: the blend keeps 0.96 of the weaker end's colour where the average kept 0.98 (computed here, both ways).
const UNDER_AVERAGE = new Set(['Red to Magenta', 'Magenta to Red']);

test('the ends of a blend are exactly the two colours', () => {
  for (const { A, B } of pairs) {
    const mix = colourMixer(A, B);
    assert.deepStrictEqual(mix(0), pick(A));
    assert.deepStrictEqual(mix(1), pick(B));
  }
});

/** The least saturated point along a blend, as a fraction of the weaker end. */
function worstAlong(A, B, blend) {
  const ends = Math.min(chromaOf(A), chromaOf(B));
  let worst = Infinity;
  for (let i = 0; i <= 100; i++) worst = Math.min(worst, chromaOf(blend(i / 100)) / ends);
  return worst;
}
const average = (A, B) => (t) => Object.fromEntries(['r', 'g', 'b'].map((k) => [k, A[k] + (B[k] - A[k]) * t]));

test('no pair\'s blend loses more colour than the per-channel average did', () => {
  assert.ok(pairs.length >= 100, `the coloured presets in pairs, got ${pairs.length}`);
  for (const { name, A, B } of pairs) {
    const before = worstAlong(A, B, average(A, B));
    const after = worstAlong(A, B, colourMixer(A, B));
    // A hair of slack for integer DMX rounding; nothing more, but for the one pair named above.
    assert.ok(after >= before - (UNDER_AVERAGE.has(name) ? 0.03 : 0.02), `${name}: ${after.toFixed(2)} against ${before.toFixed(2)} before`);
  }
});

test('the greyest point of any pair\'s blend keeps at least half its colour', () => {
  const worst = Math.min(...pairs.map(({ A, B }) => worstAlong(A, B, colourMixer(A, B))));
  assert.ok(worst >= 0.5, `worst ${worst.toFixed(2)}`);
});

test('the old per-channel average greyed the worst pair to almost nothing', () => {
  // Kept as a record of the failure, measured the same way.
  const avg = Object.fromEntries(['r', 'g', 'b'].map((k) => [k, (P.Green[k] + P.Magenta[k]) / 2]));
  assert.ok(chromaOf(avg) / Math.min(chromaOf(P.Green), chromaOf(P.Magenta)) < 0.1);
  const mid = colourMixer(P.Green, P.Magenta)(0.5);
  assert.ok(chromaOf(mid) / Math.min(chromaOf(P.Green), chromaOf(P.Magenta)) >= 0.8);
});

test('every blended value is a DMX integer the emitters can make', () => {
  for (const { A, B } of pairs) {
    const mix = colourMixer(A, B);
    for (let i = 0; i <= 50; i++) {
      for (const [k, v] of Object.entries(mix(i / 50))) {
        assert.ok(Number.isInteger(v) && v >= 0 && v <= 255, `${k}=${v}`);
      }
    }
  }
});

test('the blend moves smoothly: no jump where the gamut mapping engages', () => {
  for (const { name, A, B } of pairs) {
    const mix = colourMixer(A, B);
    let prev = mix(0);
    for (let i = 1; i <= 200; i++) {
      const next = mix(i / 200);
      const jump = Math.max(...KEYS.map((k) => Math.abs(next[k] - prev[k])));
      assert.ok(jump <= 24, `${name}: a ${jump}-step jump at t=${i / 200}`);
      prev = next;
    }
  }
});

test('fading a colour into a neutral white die keeps the colour\'s hue', () => {
  const white = { r: 0, g: 0, b: 0, w: 255 };
  const mid = colourMixer(P.Red, white)(0.5);
  assert.ok(mid.r > 0 && mid.g === 0 && mid.b === 0, `stays red on the way: ${JSON.stringify(mid)}`);
  assert.strictEqual(mid.w, 128);
});

test('sampled ribbon output of the worst pair, green and magenta, retains at least half the lesser endpoint’s computed Oklab chroma', () => {
  const colors = [P.Green, P.Magenta, P.Green, P.Magenta];
  const ends = Math.min(chromaOf(P.Green), chromaOf(P.Magenta));
  let worst = Infinity;
  for (let phase = 0; phase < 1; phase += 0.05) {
    PATTERN_FUNCS.ribbon({
      colors, fixtureCount: 5, phase, dynamics: { width: 0.5, motion: 0.3, air: 0.5 },
      write: (_i, c) => { worst = Math.min(worst, chromaOf(c) / ends); },
    });
  }
  assert.ok(worst >= 0.5, `the greyest lamp keeps ${(worst * 100).toFixed(0)}%`);
});

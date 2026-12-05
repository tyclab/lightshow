// Palette membership and the fourth-slot pale-colour rule.

import test from 'node:test';
import assert from 'node:assert';

import { COLOR_PRESETS } from '../../src/server/presets.ts';
import { TETRADS, TRIADS, DUOS, PALETTE_IDS, PALETTE_NAMES, WHITE_LOOKS } from '../../src/server/palettes.ts';

/** Synthetic swatch proxy using the coefficients in public-src/utils.js. */
function mixed(i) {
  const c = COLOR_PRESETS[i];
  const w = c.w || 0, a = c.a || 0, uv = c.uv || 0;
  let r = c.r + w + a + uv * 0.2;
  let g = c.g + w + a * 0.5;
  let b = c.b + w + uv * 0.9;
  const peak = Math.max(r, g, b);
  if (peak > 255) { const k = 255 / peak; r *= k; g *= k; b *= k; }

  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  return {
    name: c.name,
    sat: max ? d / max : 0,
    // UV has no visible RGBW component at all; blackout has nothing.
    isUv: uv > 0 && c.r + c.g + c.b + w === 0,
    isBlack: max === 0 && uv === 0,
  };
}
const isPale = (c) => !c.isUv && !c.isBlack && c.sat < 0.55;
// The looks the operator picks by name; the walks below go over these, so a bank that lost a look fails, not skips.
const LOOKS = Object.keys(PALETTE_NAMES);

test('every named look has a duo, a triad and a tetrad, and no bank holds a look without a name', () => {
  assert.ok(LOOKS.length > 0, 'the looks have names');
  for (const bank of [DUOS, TRIADS, TETRADS]) assert.deepEqual(Object.keys(bank).sort(), [...LOOKS].sort());
  assert.deepEqual([...PALETTE_IDS].sort(), [...LOOKS].sort());
  for (const id of WHITE_LOOKS) assert.ok(LOOKS.includes(id), `${id} is a named look`);
});

test('the fourth slot is white or pale only in the looks whose name says white', () => {
  // No white except where white is what was picked (the operator, 2026-11-18): slot D, the bed the classic
  // looks rest on, is a saturated hue or UV everywhere else.
  for (const id of LOOKS) {
    const bed = mixed(TETRADS[id][3]);
    assert.equal(isPale(bed), WHITE_LOOKS.has(id), `${id} ends on ${bed.name}`);
  }
});

test('no two looks resolve to the same colours at any size', () => {
  // Two buttons that write identical slots are one button and a lie.
  const key = (a) => a.slice().sort((x, y) => x - y).join(',');
  for (const [label, bank] of [['duo', DUOS], ['triad', TRIADS], ['tetrad', TETRADS]]) {
    const seen = new Map();
    for (const [id, colors] of Object.entries(bank)) {
      const k = key(colors);
      assert.ok(!seen.has(k), `${label}s ${id} and ${seen.get(k)} are the same colours`);
      seen.set(k, id);
    }
  }
});

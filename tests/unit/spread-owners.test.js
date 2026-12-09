// RGBW expansion follows the source-cell owners used by transmit and the Stage supply model.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spreadOwners, spreadPixels } from '../../src/server/ddp-routes.ts';

const SPREADS = [
  { cells: 6, leds: 60, columns: null },
  { cells: 7, leds: 60, columns: null },
  { cells: 1, leds: 45, columns: null },
  { cells: 5, leds: 64, columns: 16 },
  { cells: 3, leds: 32, columns: 8, areas: [[0, 0, 3, 4], [3, 0, 2, 4], [5, 1, 9, 2]] },
  { cells: 4, leds: 24, columns: 6, areas: [[0, 0, 6, 1], [0, 1, 3, 2], [3, 1, 3, 2], [0, 3, 6, 1]], white: [1, 2] },
];

test('each LED\'s owner is the cell whose bytes it is sent', () => {
  for (const spread of SPREADS) {
    const cells = Uint8Array.from({ length: spread.cells * 4 }, (_, k) => (k * 37 + 11) & 255);
    const sent = spreadPixels(cells, 4, spread);
    for (const [led, owner] of spreadOwners(spread).entries()) {
      const expected = owner < 0 ? new Uint8Array(4) : cells.subarray(owner * 4, owner * 4 + 4);
      assert.deepEqual(sent.subarray(led * 4, led * 4 + 4), expected, JSON.stringify({ spread, led, owner }));
    }
  }
});

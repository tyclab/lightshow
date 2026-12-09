import test from 'node:test';
import assert from 'node:assert';

import { PALETTES, PALETTE_IDS, TETRADS, TRIADS, DUOS, paletteColors, paletteSlots } from '../../src/server/palettes.ts';
import { COLOR_PRESETS } from '../../src/server/presets.ts';
import { applyPatch } from '../../src/server/patch.ts';
import { state } from '../../src/server/state.ts';

test('every look exists at all three sizes with the right number of colours', () => {
  for (const id of PALETTE_IDS) {
    assert.strictEqual(DUOS[id].length, 2, `${id} duo`);
    assert.strictEqual(TRIADS[id].length, 3, `${id} triad`);
    assert.strictEqual(TETRADS[id].length, 4, `${id} tetrad`);
  }
});

// An index past the preset table reaches COLOR_PRESETS[i] as undefined and the
// engine reads .r off it — a bank typo would take the render loop down.
test('no bank entry points past the colour preset table', () => {
  for (const bank of [DUOS, TRIADS, TETRADS]) {
    for (const [id, colors] of Object.entries(bank)) {
      for (const i of colors) {
        assert.ok(
          Number.isInteger(i) && i >= 0 && i < COLOR_PRESETS.length,
          `${id} has an out-of-range index ${i}`,
        );
      }
    }
  }
});

test('the catalogue carries a name and swatches for every size', () => {
  assert.ok(PALETTES.length > 0);
  for (const p of PALETTES) {
    assert.ok(p.name && p.name !== p.id, `${p.id} should have a display name`);
    assert.deepStrictEqual(Object.keys(p.colors).sort(), ['2', '3', '4']);
  }
});

test('an unknown look resolves to nothing rather than throwing', () => {
  assert.strictEqual(paletteColors('no-such-look'), null);
  assert.strictEqual(paletteSlots('no-such-look'), null);
});

// Four slots always get a colour: the four-colour patterns read all of them,
// and an undefined slot would render as black rather than as the look.
test('a palette smaller than four slots wraps to fill them all', () => {
  const duo = paletteSlots('aurora', 2);
  assert.deepStrictEqual(duo, {
    colorA: DUOS.aurora[0], colorB: DUOS.aurora[1],
    colorC: DUOS.aurora[0], colorD: DUOS.aurora[1],
  });

  const triad = paletteSlots('aurora', 3);
  assert.deepStrictEqual(triad, {
    colorA: TRIADS.aurora[0], colorB: TRIADS.aurora[1],
    colorC: TRIADS.aurora[2], colorD: TRIADS.aurora[0],
  });
});

test('applying a palette writes all four slots and names the look', () => {
  applyPatch({ palette: 'volcanic', paletteSize: 4 });
  assert.strictEqual(state.palette, 'volcanic');
  assert.deepStrictEqual(
    [state.colorA, state.colorB, state.colorC, state.colorD],
    TETRADS.volcanic,
  );
});

// The label is only true while the four slots are the look. Editing one by hand
// makes it a lie, and a lit palette button that is not what is on stage is worse
// than no button at all.
test('editing a colour slot by hand drops the palette name', () => {
  applyPatch({ palette: 'midnight' });
  assert.strictEqual(state.palette, 'midnight');

  applyPatch({ colorC: 0 });
  assert.strictEqual(state.palette, null, 'a hand-edited slot is no longer the named look');
  assert.strictEqual(state.colorC, 0);
});

test('re-selecting the colour a slot already holds is not an edit', () => {
  applyPatch({ palette: 'strobeLab' });
  applyPatch({ colorA: state.colorA });
  assert.strictEqual(state.palette, 'strobeLab', 'clicking the lit swatch changes nothing');
});

// "This look, but slot A in red" is one patch, and it should land that way
// round rather than depending on key order.
test('a palette and an explicit slot in one patch let the slot win', () => {
  applyPatch({ palette: 'midnight', colorA: 0 });
  assert.strictEqual(state.colorA, 0, 'the explicit slot wins');
  assert.strictEqual(state.colorB, TETRADS.midnight[1], 'the rest come from the look');
});

test('an unknown palette id is refused rather than silently ignored', () => {
  assert.throws(() => applyPatch({ palette: 'not-a-look' }));
});

test('a null palette clears the label without touching the slots', () => {
  applyPatch({ palette: 'solarPunch' });
  const before = [state.colorA, state.colorB, state.colorC, state.colorD];
  applyPatch({ palette: null });
  assert.strictEqual(state.palette, null);
  assert.deepStrictEqual([state.colorA, state.colorB, state.colorC, state.colorD], before);
});

// "Same look, two colours" is the obvious reading of a size change with no
// palette named, and the only alternative was a silent no-op.
test('a size change on its own re-resolves the look on stage', () => {
  applyPatch({ palette: 'aurora', paletteSize: 4 });
  assert.deepStrictEqual(
    [state.colorA, state.colorB, state.colorC, state.colorD], TETRADS.aurora,
  );

  applyPatch({ paletteSize: 2 });
  assert.strictEqual(state.palette, 'aurora', 'still the same look');
  assert.deepStrictEqual(
    [state.colorA, state.colorB, state.colorC, state.colorD],
    [DUOS.aurora[0], DUOS.aurora[1], DUOS.aurora[0], DUOS.aurora[1]],
  );

  applyPatch({ paletteSize: 3 });
  assert.deepStrictEqual(
    [state.colorA, state.colorB, state.colorC, state.colorD],
    [...TRIADS.aurora, TRIADS.aurora[0]],
  );
});

test('a size change with no look on stage leaves the slots alone', () => {
  applyPatch({ palette: null });
  const before = [state.colorA, state.colorB, state.colorC, state.colorD];
  applyPatch({ paletteSize: 4 });
  assert.strictEqual(state.palette, null);
  assert.deepStrictEqual([state.colorA, state.colorB, state.colorC, state.colorD], before);
});

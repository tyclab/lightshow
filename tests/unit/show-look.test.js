// The live director's look vocabulary (look.ts) on its own: which burst a drop
// gets, and which pattern a passage gets from what is heard.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as look from '../../src/show/look.ts';
import { PATTERNS } from '../../src/server/presets.ts';

const AVAILABLE = new Set(PATTERNS.map((p) => p.id));

// What is heard, with nothing in the levels a case does not name.
const heard = (levels) => ({ kick: 0, bassline: 0, vocal: 0, hats: 0, texture: 0, energy: 0, pulse: 0, ...levels });

// ── Which burst ─────────────────────────────────────────────────────────────

test('a drop bursts in the look\'s colour: a strobe when the music drives, a glow when it does not, never white', () => {
  const burst = (drive, energy = 0.8) => look.dropBurst({ character: heard({ energy }), drive });
  assert.equal(burst(0.9), 'color-strobe');
  assert.equal(burst(0.6), 'color-strobe');
  assert.equal(burst(0.3), 'glow');
  assert.equal(burst(0.9, 0.2), 'glow', 'a quiet passage glows however hard the rig works');
});

// ── Which pattern ───────────────────────────────────────────────────────────

const pick = (character, over = {}) => look.pickPattern({
  character: heard(character), available: AVAILABLE, seed: 0, drive: 0.8, dance: 0.5, pixels: false, ...over,
});

test('a quiet passage carried by a voice holds the centre instead of chasing', () => {
  const chosen = pick({ vocal: 0.8, kick: 0.2, bassline: 0.2, energy: 0.3, pulse: 0.5 },
    { drive: 0.4 });
  assert.ok(['ensemble', 'ribbon', 'wave', 'fade', 'twinkle', 'solid'].includes(chosen), chosen);
});

test('a voice over a driving passage still gets movement', () => {
  // "Vocal-led" is not the same as "quiet". A sung chorus over a four-to-the-
  // floor kick trips the same test a ballad does, and washing it out is how
  // most of a party track ended up static on a rig with no moving heads.
  const chosen = pick({ vocal: 0.8, kick: 0.2, bassline: 0.2, energy: 0.6, pulse: 0.5 });
  assert.ok(!['solid', 'fade', 'ribbon', 'twinkle'].includes(chosen),
    `a driving chorus got ${chosen}`);
});

test('a passage carried by a kick with a pulse locks to it', () => {
  const chosen = pick({ vocal: 0.1, kick: 0.8, bassline: 0.7, energy: 0.8, pulse: 0.8 },
    { dance: 0.8 });
  assert.ok(!['solid', 'fade', 'ribbon'].includes(chosen), `a groove got ${chosen}`);
});

test('the same measurements always give the same pattern', () => {
  // Repeats have to look like repeats, and that starts here.
  const character = { vocal: 0.1, kick: 0.7, bassline: 0.6, energy: 0.7, pulse: 0.7 };
  assert.equal(pick(character), pick(character));
});

test('a pattern is always one the rig actually has', () => {
  const tiny = new Set(['solid', 'chase']);
  for (const energy of [0.1, 0.5, 0.9]) {
    const chosen = pick({ energy, kick: energy, pulse: energy }, { available: tiny, seed: 3, drive: energy });
    assert.ok(tiny.has(chosen), `picked ${chosen} on a two-pattern rig`);
  }
});

test('a passage is quiet under a quarter of its loud level, and from there nothing chases', () => {
  const groove = { kick: 0.9, bassline: 0.9, pulse: 0.75 };
  const quiet = ['ribbon', 'fade', 'solid', 'wave', 'twinkle'];
  for (let seed = 0; seed < 12; seed++) {
    assert.ok(quiet.includes(pick({ ...groove, energy: 0.24 }, { seed })), 'under a quarter: a quiet look');
    assert.ok(!quiet.includes(pick({ ...groove, energy: 0.25 }, { seed, dance: 0.75 })), 'from a quarter: the groove\'s');
  }
});

test('with a pulse found the flowing look stays out, and without one the rhythmic ones', () => {
  const passage = { kick: 0.3, bassline: 0.3, energy: 0.5 };
  const rhythmic = ['chase', 'runner', 'ping-pong', 'pairs', 'color-cycle'];
  const picks = (dance) => new Set(Array.from({ length: 16 }, (_, seed) => pick(passage, { seed, dance })));
  assert.ok(!picks(0.55).has('wave'), 'from 0.55 the wave is out');
  assert.ok(picks(0.54).has('wave'), 'under it the wave plays');
  assert.ok(rhythmic.every((id) => !picks(0.3).has(id)), 'at 0.3 and under nothing rhythmic');
  assert.ok(rhythmic.some((id) => picks(0.31).has(id)), 'over it the rhythmic looks are back');
});

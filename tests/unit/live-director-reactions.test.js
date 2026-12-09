// What the live director does over one sequence of thirty steps: each event type the live input sends, on the rigs
// it can be given, with every Auto show switch on, at 128 and 174 BPM.
//
// The music goes in as the live input's readings and events, and the reactions are read off the patches the director
// applies.

import test from 'node:test';
import assert from 'node:assert/strict';

import LiveDirector from '../../src/show/live-director.ts';
import { SPATIAL_AUTO_PATTERNS, dropBurst } from '../../src/show/look.ts';
import { PATTERNS } from '../../src/server/presets.ts';
import { V2_PRESETS } from '../../src/shared/effects/v2/presets.ts';

// The looks the server gives the director (integrations.ts).
const LOOKS = [...PATTERNS, ...SPATIAL_AUTO_PATTERNS];

// The rigs: no coverage measured, two measured ones (a wash and a chase left; the drop's looks, the wall and a particle
// path among those left) and one with the classic patterns alone, as the director's other tests build it.
const RIGS = {
  unmeasured: { patterns: LOOKS },
  'two looks left': { patterns: LOOKS, usable: new Set(['v2.wash', 'v2.chase']) },
  'drop looks left': { patterns: LOOKS, usable: new Set(['v2.speakerShockwave', 'v2.fireworks', 'v2.orbCollision',
    'v2.risingWall', 'v2.lightOrbs', 'v2.zones', 'v2.noise', 'v2.scatterFade', 'v2.grooveWave']) },
  classic: { patterns: PATTERNS },
};

const FULL = { sub: 1, bass: 1, mid: 1, high: 1, air: 1, energy: 1 };
// The seconds from the music's first reading to one with a lock, 0 for none: the pulse the director then holds is
// 0.3, 0.41, 0.53 or 0.75, one in each stretch between the lines its picks draw at 0.3, 0.5 and 0.55.
const LOCKS = { no: 0, finding: 1 / 6, nearly: 1 / 3, locked: 1 };

/** A director that has heard `music` after a moment at full level, so each of its levels reads against that peak. */
function director(music, { patterns, usable, pixels = false, reactive = true }) {
  const patches = [];
  const timers = [];
  let now = 0;
  const d = new LiveDirector({
    applyPatch: (p) => { patches.push(p); },
    patterns,
    pixels: () => pixels,
    usablePatterns: () => usable,
    // A function is the audio mode as the test holds it: it may change while the director plays.
    reactive: () => (typeof reactive === 'function' ? reactive() : reactive),
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
  });
  const run = (ms) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(t), 1); t.fn(); }
  };
  const hear = (seconds, { sub, bass, mid, high, air, energy }, locked, bpm = music.bpm) => {
    run(seconds * 1000);
    // As the live input sends it: at its 22.05 kHz the 12-20 kHz band is null and the top band is `presence`.
    d.onReading({ bpm, locked, energy, bands: { sub, bass, mid, high, presence: air, air: null } });
  };
  hear(1, FULL, false, 0);
  hear(1, music, false);
  if (LOCKS[music.lock]) hear(LOCKS[music.lock], music, true);
  // An event as the director reads it: its type and, for a section change, where it goes.
  const event = (type, data) => d.onEvent({ t: now / 1000, type, data });
  return { d, patches, run, hear, event };
}

const ROTATIONS = ['rotation 1', 'rotation 2', 'rotation 3', 'rotation 4', 'rotation 5', 'rotation 6'];

/** One of everything the live input can send, in an order a track could: each step with the patches it brought. */
function play(music, rig) {
  const t = director(music, rig);
  const steps = [];
  let seen = 0;
  const step = (name, act) => {
    act();
    steps.push([name, t.patches.slice(seen)]);
    seen = t.patches.length;
  };
  const bars = (n) => { for (let i = 0; i < n; i++) t.event('BAR'); };
  step('start', () => t.d.start());
  // No answer to these: the beat is the pattern clock's, and the rest are not among the seven types the director reads.
  step('not read', () => { for (const type of ['BEAT', 'BASS_HIT', 'VOCAL_SECTION', 'MELODY_CHANGE', 'BREAK', 'SECTION']) t.event(type); });
  step('rise', () => t.event('TRANSITION', { to: 'high' }));
  step('fall', () => t.event('TRANSITION', { to: 'low' }));
  step('build', () => t.event('BUILDUP'));
  step('build again', () => t.event('BUILDUP'));
  step('drop', () => t.event('DROP'));
  step('spike in the cooldown', () => t.event('ENERGY_SPIKE'));
  step('the drop ends', () => t.run(4000));
  step('spike', () => t.event('ENERGY_SPIKE'));
  step('the spike ends', () => t.run(150));
  step('fifteen bars', () => bars(15));
  step('the sixteenth', () => bars(1));
  step('silence', () => t.event('SILENCE'));
  step('in silence', () => { for (const type of ['SILENCE', 'ENERGY_SPIKE', 'BUILDUP', 'DROP']) t.event(type); bars(16); });
  step('a section change in silence', () => { t.event('TRANSITION', { to: 'low' }); t.event('TRANSITION', { to: 'high' }); });
  step('heard in silence', () => t.hear(1, music, music.lock === 'locked'));
  step('the music returns', () => t.event('SOUND'));
  step('a hand picks', () => t.d.hold());
  step('held', () => { bars(16); t.event('TRANSITION', { to: 'high' }); t.event('BUILDUP'); });
  step('a drop while held', () => t.event('DROP'));
  step('the hold is up', () => { t.run(30_000); bars(1); });
  for (const turn of ROTATIONS) step(turn, () => bars(16));
  step('stop', () => t.d.stop());
  step('after', () => { t.run(60_000); t.event('DROP'); bars(16); });
  return steps;
}

function* musics() {
  for (const sub of [0, 0.9]) for (const bass of [0, 0.45, 0.9]) for (const mid of [0, 0.45, 0.9])
    for (const high of [0, 0.9]) for (const air of [0, 0.9]) for (const energy of [0.1, 0.28, 0.4, 0.6, 0.9])
      for (const lock of Object.keys(LOCKS)) for (const bpm of [128, 174]) yield { sub, bass, mid, high, air, energy, lock, bpm };
}

const patched = (steps, name) => steps.find(([step]) => step === name)[1];
const lookOf = (steps, name) => patched(steps, name).find((p) => 'pattern' in p)?.pattern;
const burstOf = (steps, name) => patched(steps, name).find((p) => p.energyOverride)?.energyOverride ?? null;
const looksOf = (steps, names) => [...new Set(names.map((name) => lookOf(steps, name)).filter(Boolean))].sort();

test('over every kind of music and rig: what a drop, a spike, a build and silence bring, and what brings nothing', () => {
  const reached = { drop: new Set(), spike: new Set(), build: new Set(), silence: new Set(), back: new Set() };
  const nothing = ['not read', 'build again', 'spike in the cooldown', 'fifteen bars', 'in silence', 'a section change in silence',
    'heard in silence', 'a hand picks', 'held', 'after'];
  for (const rig of Object.values(RIGS)) for (const pixels of [false, true]) for (const music of musics()) {
    const steps = play(music, { ...rig, pixels });
    reached.drop.add(burstOf(steps, 'drop'));
    reached.spike.add(burstOf(steps, 'spike'));
    reached.silence.add(JSON.stringify(patched(steps, 'silence')));
    reached.back.add(JSON.stringify(patched(steps, 'the music returns').map((p) => Object.keys(p).filter((k) => k === 'energyOverride' || k === 'pattern' || k === 'fadeMs'))));
    for (const p of patched(steps, 'build')) reached.build.add(p.pattern ?? `pace ${p.beatDivision}`);
    for (const name of nothing) assert.deepEqual(patched(steps, name), [], `${name} changes nothing`);
  }
  assert.deepEqual([...reached.drop].sort(), ['color-strobe', 'glow'], 'a drop bursts in the look\'s colour or glows');
  assert.deepEqual([...reached.spike].sort(), ['glow', null], 'an accent is the glow, or none while the music does not drive');
  assert.deepEqual([...reached.build].sort(), ['pace 2', 'v2.risingWall'], 'a build is the wall where the rig shows it, else the pace alone');
  assert.deepEqual([...reached.silence], [JSON.stringify([{ energyOverride: 'kill', beatDivision: 1 }])], 'silence is dark');
  assert.deepEqual([...reached.back], [JSON.stringify([['energyOverride'], ['pattern']])], 'sound brings the light back and cuts to a new look');
});

const HEARD = {
  'a loud groove': { sub: 0.9, bass: 0.9, mid: 0.2, high: 0.3, air: 0.2, energy: 0.9, lock: 'locked' },
  'a quiet passage': { sub: 0.2, bass: 0.2, mid: 0.2, high: 0.1, air: 0.1, energy: 0.1, lock: 'locked' },
  'a voice over a driving passage': { sub: 0.1, bass: 0.2, mid: 0.9, high: 0.3, air: 0.2, energy: 0.6, lock: 'locked' },
  'a voice alone': { sub: 0, bass: 0.1, mid: 0.9, high: 0.1, air: 0.1, energy: 0.3, lock: 'no' },
  'hats and air': { sub: 0, bass: 0.1, mid: 0.1, high: 0.9, air: 0.9, energy: 0.5, lock: 'locked' },
  'no pulse found': { sub: 0.4, bass: 0.4, mid: 0.3, high: 0.3, air: 0.3, energy: 0.5, lock: 'no' },
};

test('Auto reaches every spatial look the rig can use across music, rotations and drops', () => {
  const all = new Set(SPATIAL_AUTO_PATTERNS.map(({ id }) => id));
  const particles = new Set(V2_PRESETS.filter(({ spec }) => spec.kind === 'v2.particles').map(({ id }) => id));
  const partial = new Set(['v2.wash', 'v2.impact', 'v2.orbCollision', 'v2.rain', 'v2.globeSpectrum']);
  for (const [usable, expected] of [[all, all], [partial, partial], [undefined, all.difference(particles)]]) {
    for (const pixels of [false, true]) {
      const rotations = new Set(), drops = new Set();
      const rig = { patterns: LOOKS, usable, pixels };
      for (const music of Object.values(HEARD)) for (const bpm of [128, 174]) for (const lock of Object.keys(LOCKS)) {
        const t = director({ ...music, bpm, lock }, rig);
        t.d.start();
        // Each rotation advances the seed by one. No filtered pool can be longer than the list given to Auto.
        for (let turn = 0; turn < LOOKS.length; turn++) {
          rotations.add(t.d.status().pattern);
          for (let bar = 0; bar < 16; bar++) t.event('BAR');
        }
        for (let turn = 0; turn < LOOKS.length; turn++) {
          t.event('DROP');
          drops.add(t.d.status().pattern);
        }
        t.d.stop();
      }
      assert.equal(drops.has('v2.orbCollision'), expected.has('v2.orbCollision'), 'even when only one drop look qualified');
      if (usable === all) assert.deepEqual(drops, new Set(['v2.speakerShockwave', 'v2.fireworks', 'v2.orbCollision']));
      const played = rotations.union(drops);
      if (usable === partial) for (const { id } of PATTERNS) played.delete(id);
      assert.deepEqual(played, expected, `Auto with ${usable?.size ?? 'unmeasured'} qualified, pixels ${pixels}`);
    }
  }
});

test('outside the Reactive audio mode Auto leaves out Stems in Space, which would draw nothing there', () => {
  for (const reactive of [true, false]) {
    const played = new Set();
    for (const music of Object.values(HEARD)) for (const lock of Object.keys(LOCKS)) {
      const t = director({ ...music, bpm: 128, lock }, { patterns: LOOKS, usable: new Set(SPATIAL_AUTO_PATTERNS.map(({ id }) => id)), reactive });
      t.d.start();
      for (let turn = 0; turn < LOOKS.length; turn++) {
        played.add(t.d.status().pattern);
        for (let bar = 0; bar < 16; bar++) t.event('BAR');
      }
      t.d.stop();
    }
    assert.equal(played.has('v2.stemsSpace'), reactive, `reactive ${reactive}`);
  }
});

test('Stems in Space gives way at the next reading when the audio mode leaves Reactive while Auto plays it', () => {
  let reactive = true;
  const groove = { ...HEARD['a loud groove'], bpm: 128, lock: 'locked' };
  const t = director(groove, { patterns: LOOKS, usable: new Set(['v2.stemsSpace']), reactive: () => reactive });
  t.d.start();
  assert.equal(t.d.status().pattern, 'v2.stemsSpace');
  t.hear(0.1, groove, true);
  assert.equal(t.patches.length, 1, 'in Reactive it stays');
  reactive = false;
  t.hear(0.1, groove, true);
  assert.equal(t.patches.length, 2, 'one new look, without waiting for the sixteen bars');
  assert.notEqual(t.d.status().pattern, 'v2.stemsSpace');
  assert.ok(typeof t.patches[1].pattern === 'string' && !('fadeMs' in t.patches[1]), 'a cut: the look it replaces drew nothing');
  t.hear(0.1, groove, true);
  assert.equal(t.patches.length, 2, 'and that look stays');
});

test('outside the Reactive audio mode a look picked by hand stays, a silence stays dark, and a stopped Auto sets nothing', () => {
  const groove = { ...HEARD['a loud groove'], bpm: 128, lock: 'locked' };
  const playing = () => {
    const mode = { reactive: true };
    const t = director(groove, { patterns: LOOKS, usable: new Set(['v2.stemsSpace']), reactive: () => mode.reactive });
    t.d.start();
    assert.equal(t.d.status().pattern, 'v2.stemsSpace');
    return { t, mode };
  };
  const held = playing();
  held.t.d.hold();
  held.mode.reactive = false;
  held.t.hear(0.1, groove, true);
  assert.equal(held.t.patches.length, 1, 'the hand\'s look is not the director\'s to replace');

  const silent = playing();
  silent.t.event('SILENCE');
  silent.mode.reactive = false;
  silent.t.hear(0.1, groove, true);
  assert.equal(silent.t.patches.length, 2, 'the first look and the dark: nothing is set under it');
  silent.t.event('SOUND');
  assert.notEqual(silent.t.d.status().pattern, 'v2.stemsSpace', 'sound brings a look that draws in this mode');

  const stopped = playing();
  stopped.t.d.stop();
  const n = stopped.t.patches.length;
  stopped.mode.reactive = false;
  stopped.t.hear(0.1, groove, true);
  assert.equal(stopped.t.patches.length, n);
});

// Six passages on the unmeasured rig without pixels at 128 BPM, over the events in play().
const PLAYS = {
  'a loud groove': { looks: ['v2.ascent', 'v2.beatAccentWash', 'v2.fallingWall', 'v2.globePulse', 'v2.globeSpectrum', 'v2.impact',
    'v2.nearFar', 'v2.rotation', 'v2.speakerShockwave', 'v2.stemsSpace', 'v2.surroundAnswer'],
    rises: ['v2.risingWall', 'v2.zones'], drop: 'color-strobe', spike: 'glow' },
  'a quiet passage': { looks: ['v2.aurora'], rises: ['v2.risingWall', 'v2.zones'], drop: 'glow', spike: 'glow' },
  'a voice over a driving passage': { looks: ['v2.ascent', 'v2.beacon', 'v2.chase', 'v2.nearFar', 'v2.pathRunner', 'v2.rotation',
    'v2.stemsSpace', 'v2.surround', 'v2.surroundAnswer', 'v2.swagger', 'v2.volumeGateWash'],
    rises: ['v2.risingWall', 'v2.zones'], drop: 'color-strobe', spike: 'glow' },
  'a voice alone': { looks: ['v2.globeSpectrum', 'v2.stemsSpace', 'v2.volumeGateWash'],
    rises: ['v2.risingWall', 'v2.zones'], drop: 'color-strobe', spike: 'glow' },
  'hats and air': { looks: ['v2.aurora', 'v2.globeSpectrum', 'v2.stemsSpace'], rises: ['v2.risingWall', 'v2.zones'], drop: 'color-strobe', spike: 'glow' },
  'no pulse found': { looks: ['v2.aurora', 'v2.bigRoomWave', 'v2.doubleWave', 'v2.globeSpectrum', 'v2.grooveWave', 'v2.stemsSpace', 'v2.volumeGateWash'],
    rises: ['v2.risingWall', 'v2.zones'], drop: 'color-strobe', spike: 'glow' },
};

test('six kinds of passage play these looks and bursts', () => {
  const plays = {};
  for (const [name, music] of Object.entries(HEARD)) {
    const steps = play({ ...music, bpm: 128 }, RIGS.unmeasured);
    plays[name] = {
      looks: looksOf(steps, ['start', 'fall', 'the sixteenth', 'the music returns', 'the hold is up', ...ROTATIONS]),
      rises: looksOf(steps, ['rise', 'drop']),
      drop: burstOf(steps, 'drop'),
      spike: burstOf(steps, 'spike'),
    };
  }
  assert.deepEqual(plays, PLAYS);
});

test('the burst a drop asks for: a strobe in the look\'s colours once the music drives, else the glow', () => {
  const unit = Array.from({ length: 101 }, (_, i) => i / 100);
  for (const drive of unit) for (const energy of unit) {
    const character = { kick: 0.5, bassline: 0.5, vocal: 0.2, hats: 0.3, texture: 0.3, energy, pulse: 0.75 };
    assert.equal(dropBurst({ character, drive }), drive < 0.45 || energy < 0.3 ? 'glow' : 'color-strobe', `drop at ${drive}, ${energy}`);
  }
});

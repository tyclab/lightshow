// What the live director does over one sequence of thirty steps: each event type the live input sends, on the rigs
// it can be given, with every Auto show switch on, at 128 and 174 BPM. A digest holds those reactions, so a cut of
// code no input reaches proves here that it altered none of them. It does not say which reaction a change altered.
//
// The music goes in as the live input's readings and events, and the reactions are read off the patches the director
// applies. Only the burst pick is also held on its own, because the director plays a glow where that pick is the dark.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import LiveDirector from '../../src/show/live-director.ts';
import { SPATIAL_AUTO_PATTERNS, burstFor } from '../../src/show/look.ts';
import { PATTERNS } from '../../src/server/presets.ts';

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
function director(music, { patterns, usable, pixels = false }) {
  const patches = [];
  const timers = [];
  let now = 0;
  const d = new LiveDirector({
    applyPatch: (p) => { patches.push(p); },
    patterns,
    pixels: () => pixels,
    usablePatterns: () => usable,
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
  // No answer to these: the beat is the pattern clock's, and the rest are not among the six types the director reads.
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
  step('a fall in silence', () => t.event('TRANSITION', { to: 'low' }));
  step('still quiet', () => t.hear(1, { ...music, energy: 0.1 }, false));
  step('the music returns', () => t.hear(1, music, music.lock === 'locked'));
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
const looksOf = (steps, names) => [...new Set(names.map((name) => lookOf(steps, name)).filter(Boolean))];

test('the reactions over the held sequence are the ones recorded here', () => {
  const hash = createHash('sha256');
  const reached = { drop: new Set(), spike: new Set(), build: new Set(), silence: new Set(), unread: new Set() };
  for (const [name, rig] of Object.entries(RIGS)) for (const pixels of [false, true]) for (const music of musics()) {
    const steps = play(music, { ...rig, pixels });
    hash.update(JSON.stringify([name, pixels, music, steps]));
    reached.drop.add(burstOf(steps, 'drop'));
    reached.spike.add(burstOf(steps, 'spike'));
    reached.silence.add(JSON.stringify(patched(steps, 'silence')));
    reached.unread.add(patched(steps, 'not read').length);
    for (const p of patched(steps, 'build')) reached.build.add(p.pattern ?? `pace ${p.beatDivision}`);
  }
  assert.deepEqual([...reached.unread], [0], 'a beat, a bass hit and a type the director does not know change nothing');
  assert.deepEqual([...reached.drop].sort(), ['color-strobe', 'glow'], 'a drop bursts in the look\'s colour or glows');
  assert.deepEqual([...reached.spike].sort(), ['glow', null], 'an accent is the glow, or none while the music does not drive');
  assert.deepEqual([...reached.build].sort(), ['pace 2', 'v2.risingWall'], 'a build is the wall where the rig shows it, else the pace alone');
  assert.deepEqual([...reached.silence], [JSON.stringify([{ energyOverride: 'kill', beatDivision: 1 }])], 'silence is dark');
  assert.equal(hash.digest('hex'), '59cf6d4e453a55967061ba9c21917bb8e950b3237eaf5bde999f4b3fd093d0a9', 'the director reacts as it did: a change that is meant holds its new digest here');
});

// Six kinds of passage on the unmeasured rig without pixels, at 128 BPM: the looks each plays by itself (at the start,
// on a fall, on a rotation, when the music returns), the looks a rise or a drop takes it to, and its bursts.
const HEARD = {
  'a loud groove': { sub: 0.9, bass: 0.9, mid: 0.2, high: 0.3, air: 0.2, energy: 0.9, lock: 'locked' },
  'a quiet passage': { sub: 0.2, bass: 0.2, mid: 0.2, high: 0.1, air: 0.1, energy: 0.1, lock: 'locked' },
  'a voice over a driving passage': { sub: 0.1, bass: 0.2, mid: 0.9, high: 0.3, air: 0.2, energy: 0.6, lock: 'locked' },
  'a voice alone': { sub: 0, bass: 0.1, mid: 0.9, high: 0.1, air: 0.1, energy: 0.3, lock: 'no' },
  'hats and air': { sub: 0, bass: 0.1, mid: 0.1, high: 0.9, air: 0.9, energy: 0.5, lock: 'locked' },
  'no pulse found': { sub: 0.4, bass: 0.4, mid: 0.3, high: 0.3, air: 0.3, energy: 0.5, lock: 'no' },
};
const PLAYS = {
  'a loud groove': { looks: ['v2.risingWall', 'v2.surroundAnswer', 'v2.stemsSpace', 'v2.zones', 'v2.rotation', 'v2.speakerShockwave'],
    rises: ['v2.zones', 'v2.rotation'], drop: 'color-strobe', spike: 'glow' },
  'a quiet passage': { looks: ['v2.aurora'], rises: ['v2.zones', 'v2.rotation'], drop: 'glow', spike: 'glow' },
  'a voice over a driving passage': { looks: ['v2.zones', 'v2.rotation', 'v2.pathRunner', 'v2.surround', 'v2.surroundAnswer', 'v2.stemsSpace',
    'v2.swagger', 'v2.chase'], rises: ['v2.zones', 'v2.rotation'], drop: 'color-strobe', spike: 'glow' },
  'a voice alone': { looks: ['v2.stemsSpace'], rises: ['v2.zones', 'v2.rotation'], drop: 'color-strobe', spike: 'glow' },
  'hats and air': { looks: ['v2.aurora', 'v2.stemsSpace'], rises: ['v2.zones', 'v2.rotation'], drop: 'color-strobe', spike: 'glow' },
  'no pulse found': { looks: ['v2.aurora', 'v2.bigRoomWave', 'v2.stemsSpace', 'v2.grooveWave'], rises: ['v2.zones', 'v2.rotation'],
    drop: 'color-strobe', spike: 'glow' },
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

test('the burst the director asks for: a drop strobes in colour once the music drives, an accent is the dark or the glow', () => {
  const unit = Array.from({ length: 101 }, (_, i) => i / 100);
  for (const drive of unit) for (const energy of unit) {
    const character = { kick: 0.5, bassline: 0.5, vocal: 0.2, hats: 0.3, texture: 0.3, energy, pulse: 0.75 };
    assert.equal(burstFor({ moment: 'drop', character, drive }), drive < 0.45 || energy < 0.3 ? 'glow' : 'color-strobe', `drop at ${drive}, ${energy}`);
    assert.equal(burstFor({ moment: 'accent', character, drive }), drive < 0.32 || energy < 0.3 ? 'glow' : 'kill', `accent at ${drive}, ${energy}`);
  }
});

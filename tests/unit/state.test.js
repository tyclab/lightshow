import test from 'node:test';
import assert from 'node:assert';
import {
  getClientState, getLiveState, getRigState, getCatalogs, getDmxSnapshot, universeOf,
  activeUniverses, wireUniverses, countUniverses, placeAddresslessFixtures, state,
} from '../../src/server/state.ts';
import { INTERNAL_UNIVERSE } from '../../src/shared/placement.ts';
import { conductor } from '../../src/server/conductor.ts';
import { applyPatch } from '../../src/server/patch.ts';
import { registerProfile, unregisterProfile } from '../../src/server/profiles.ts';
import { barProfile } from '../../src/server/bar-profile.ts';

const STATIC = ['colorPresets', 'patterns', 'energyEffects', 'strobeFunctions', 'palettes',
  'builtinProfileIds', 'hueProfileIds', 'families', 'builtinPalettes'];

// The static catalogues were 63% of a 7 KB payload and went out
// ten times a second unchanged.
test('the live payload carries no static catalogues and no DMX snapshot', () => {
  const live = getLiveState();
  for (const key of [...STATIC, 'dmxSnapshot']) {
    assert.strictEqual(live[key], undefined, `${key} must not ride the live payload`);
  }
  // But everything the other socket clients read must still be there.
  for (const key of ['bpm', 'energyOverride', 'masterBlackout', 'pattern', 'running']) {
    assert.ok(key in live, `an integration reads ${key}`);
  }
  for (const key of ['artnet', 'universes']) {
    assert.ok(key in live, `the settings page reads ${key}`);
  }
});

// The fixtures and profiles were 98 % of the live state; the pages and the helper
// get them from the full state and the rig patches, which rigRevision tells them to expect.
test('the rig rides the full state and its own getter; the live state carries its revision', () => {
  const live = getLiveState(), rig = getRigState(), full = getClientState();
  assert.ok(!('fixtures' in live) && !('profiles' in live));
  assert.ok(Number.isFinite(live.rigRevision));
  assert.deepStrictEqual(Object.keys(rig).sort(), ['fixtures', 'profiles']);
  assert.deepStrictEqual(full.fixtures, rig.fixtures, 'the full state carries the fixtures');
  assert.deepStrictEqual(Object.keys(full.profiles), Object.keys(rig.profiles), 'the settings page reads profiles');
  assert.strictEqual(full.rigRevision, live.rigRevision);
  assert.strictEqual(getLiveState().rigRevision, live.rigRevision, 'nothing moved, nor does the revision');
});

test('the full snapshot still carries everything, for REST and first connect', () => {
  const full = getClientState();
  for (const key of [...STATIC, 'dmxSnapshot', 'bpm', 'fixtures', 'profiles']) {
    assert.ok(full[key] !== undefined, `${key} present in the full snapshot`);
  }
  assert.ok(JSON.stringify(getLiveState()).length < JSON.stringify(full).length, 'live is the smaller payload');
});

test('catalogues are the static half and the DMX snapshot is bytes keyed by universe', () => {
  const cat = getCatalogs();
  assert.deepStrictEqual(Object.keys(cat).sort(), [...STATIC].sort());
  assert.ok(cat.colorPresets.length > 0 && cat.patterns.length > 0);
  // The UI decides which profiles may be deleted from this rather than from a
  // hardcoded id, so it has to name every profile that ships with the server.
  assert.ok(cat.builtinProfileIds.includes('cameo-root-par-6-12ch'));
  assert.ok(cat.builtinProfileIds.includes('generic-hue-lamp-7ch'));

  const snap = getDmxSnapshot();
  assert.ok(!Array.isArray(snap) && typeof snap === 'object');
  const universes = Object.keys(snap);
  assert.ok(universes.length > 0, 'the default universe is always transmitted');
  for (const values of Object.values(snap)) {
    assert.ok(Array.isArray(values));
    assert.ok(values.every((v) => Number.isInteger(v) && v >= 0 && v <= 255));
  }
});

// A fixture patched onto its own universe gets its own 512 channels, rather
// than colliding with the same address on universe 0.
test('the snapshot carries one entry per universe the patch spans', () => {
  const original = state.fixtures.map((f) => f.universe);
  try {
    state.fixtures[state.fixtures.length - 1].universe = state.artnet.universe + 7;
    const live = getLiveState();
    assert.ok(live.universes.includes(state.artnet.universe + 7), 'the new universe is transmitted');
    assert.ok(live.universes.includes(state.artnet.universe), 'the default universe still is');

    const snap = getDmxSnapshot();
    assert.ok(String(state.artnet.universe + 7) in snap, 'and shows up in the DMX snapshot');
  } finally {
    state.fixtures.forEach((f, i) => { f.universe = original[i]; });
  }
});

// Each universe's channel count is memoised on what decides it (state.ts), and
// the patch is edited in place: every edit that moves a last channel must show.
test('the snapshot\'s channel counts follow every patch edit, in place or not', () => {
  const fixtures = state.fixtures, home = state.artnet.universe;
  const bar = (cells) => barProfile({ id: 'snapshot-size-bar', name: 'Size bar', cells, firstChannel: 1, order: 'RGB' });
  const counts = () => Object.fromEntries(Object.entries(getDmxSnapshot()).map(([u, values]) => [u, values.length]));
  try {
    state.artnet.universe = 0;
    state.fixtures = [{ id: 900, label: 'Par', profileId: 'cameo-root-par-6-12ch', universe: 0, address: 1, position: null, maxBrightness: 255, override: null }];
    assert.deepStrictEqual(counts(), { 0: 12 });
    state.fixtures[0].address = 101;
    assert.deepStrictEqual(counts(), { 0: 112 }, 'a new address');
    state.fixtures[0].universe = 3;
    assert.deepStrictEqual(counts(), { 3: 112 }, 'a new universe omits the unused default universe');
    delete state.fixtures[0].universe;
    state.artnet.universe = 2;
    assert.deepStrictEqual(counts(), { 2: 112 }, 'no universe of its own: the default one');
    state.artnet.universe = 4;
    assert.deepStrictEqual(counts(), { 4: 112 }, 'the default universe moved');
    registerProfile(bar(5));
    counts();
    state.fixtures[0].profileId = 'snapshot-size-bar';
    assert.deepStrictEqual(counts(), { 4: 115 }, 'another profile');
    registerProfile(bar(6));
    assert.deepStrictEqual(counts(), { 4: 118 }, 'the profile edited');
    state.fixtures = [...state.fixtures, { ...state.fixtures[0], id: 901, address: 201 }];
    assert.deepStrictEqual(counts(), { 4: 218 }, 'a fixture added');
  } finally {
    state.fixtures = fixtures;
    state.artnet.universe = home;
    unregisterProfile('snapshot-size-bar');
  }
});

// A show saved before universes existed has fixtures with no universe field at
// all. Those belong on the rig's default universe, where they used to live.
test('a fixture with no universe falls back to the default', () => {
  const fix = state.fixtures[0];
  const original = fix.universe;
  try {
    delete fix.universe;
    assert.strictEqual(universeOf(fix), state.artnet.universe);
    assert.strictEqual(getRigState().fixtures[0].universe, state.artnet.universe);
  } finally {
    fix.universe = original;
  }
});

// These objects used to leave the module by reference.
test('callers cannot mutate engine state through the snapshot', () => {
  const originalHost = state.artnet.host;
  const originalLabel = state.fixtures[0].label;

  const snap = getClientState();
  snap.artnet.host = '10.10.10.10';
  snap.fixtures[0].label = 'mutated by a caller';

  assert.strictEqual(state.artnet.host, originalHost, 'artnet is copied');
  assert.strictEqual(state.fixtures[0].label, originalLabel, 'fixtures are copied');
});

// The visuals keep their own beat: the clock says where its beat is and when
// that was read, so a screen carries it on as beatPos + (now - at) / 60000 * bpm.
test('the clock carries its beat position, its epoch and when it was read', async () => {
  const before = Date.now();
  const { clock } = getLiveState();
  const after = Date.now();
  assert.deepStrictEqual(Object.keys(clock).sort(), ['at', 'beatPos', 'bpm', 'byHand', 'epoch', 'source']);
  assert.strictEqual(clock.byHand, false, 'nothing taken by hand');
  for (const key of ['at', 'beatPos', 'bpm', 'epoch']) assert.ok(Number.isFinite(clock[key]), `${key}: ${clock[key]}`);
  assert.ok(before <= clock.at && clock.at <= after, `read at ${clock.at}, between ${before} and ${after}`);
  assert.deepStrictEqual({ source: clock.source, bpm: clock.bpm }, conductor.status());

  // Carried on to a later read, it lands where the clock is then. Wall ms are
  // whole and a busy runner may pause between any two reads, so the time
  // between the two beats is bounded by the wall clocks read around them: no
  // less than from the first's `at` to the second, no more than from before
  // the first to after the second. Read a few frames on, so a beat that ran
  // at any other tempo would land outside that.
  await new Promise((r) => setTimeout(r, 40));
  const from = Date.now();
  const later = conductor.phase();
  const to = Date.now();
  const carried = (ms) => clock.beatPos + (ms / 60000) * clock.bpm;
  assert.ok(later.beatPos >= carried(from - clock.at - 1) && later.beatPos <= carried(to - before + 1),
    `${later.beatPos}, carried on: ${carried(from - clock.at - 1)}..${carried(to - before + 1)}`);
  assert.strictEqual(later.epoch, clock.epoch);
  assert.deepStrictEqual(getClientState().clock.source, clock.source, 'GET /api/state carries it too');
});

test('a tempo change keeps the clock\'s beat moving forward, in its epoch', async () => {
  const bpm = state.bpm;
  const seen = [getLiveState().clock];
  try {
    for (const tempo of [60, 174, 90, 128]) {
      await new Promise((r) => setTimeout(r, 15));
      seen.push(getLiveState().clock);
      applyPatch({ bpm: tempo });
      seen.push(getLiveState().clock);
    }
  } finally {
    applyPatch({ bpm });
  }
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i].beatPos >= seen[i - 1].beatPos, `read ${i}: ${seen[i - 1].beatPos} → ${seen[i].beatPos}`);
    assert.strictEqual(seen[i].epoch, seen[0].epoch);
    assert.ok(seen[i].at >= seen[i - 1].at);
  }
});

test('unused default universe 0 is omitted when no fixture targets it, while inherited fixtures still emit it', () => {
  const fixtures = state.fixtures, home = state.artnet.universe;
  const cube = barProfile({ id: 'test-hypercube-288', name: 'HyperTycCube', cells: 288, firstChannel: 1, order: 'RGB' });
  registerProfile(cube);
  try {
    state.artnet.universe = 0;

    // HyperTycCube on universe 2 (288 RGB cells -> universes 2 & 3) plus an addressless WLED on INTERNAL_UNIVERSE.
    state.fixtures = [
      { id: 57, label: 'HyperTycCube', profileId: cube.id, universe: 2, address: 1, position: null, maxBrightness: 255, override: null, output: null },
      { id: 34, label: 'Couch', profileId: 'cameo-root-par-6-12ch', address: 1, position: null, maxBrightness: 255, override: null,
        output: { protocol: 'ddp', host: 'tyccouch.local' } },
    ];
    placeAddresslessFixtures();
    assert.deepStrictEqual(activeUniverses(), [2, 3, INTERNAL_UNIVERSE], 'empty default universe 0 is omitted');
    assert.deepStrictEqual(wireUniverses(), [2, 3], 'wire universes carry only universes 2 and 3');
    assert.deepStrictEqual(getLiveState().universes, [2, 3]);
    assert.ok(!('0' in getDmxSnapshot()), 'no empty universe 0 entry in DMX snapshot');
    assert.strictEqual(countUniverses(state.fixtures), 3);

    // Addressless-only rig: no wire universes at all.
    state.fixtures = [state.fixtures[1]];
    assert.deepStrictEqual(activeUniverses(), [INTERNAL_UNIVERSE]);
    assert.deepStrictEqual(wireUniverses(), []);
    assert.strictEqual(countUniverses(state.fixtures), 1);

    // Empty patch: no active or wire universes.
    state.fixtures = [];
    assert.deepStrictEqual(activeUniverses(), []);
    assert.deepStrictEqual(wireUniverses(), []);
    assert.strictEqual(countUniverses(state.fixtures), 0);

    // Backward compatibility: a DMX fixture with no explicit universe inherits state.artnet.universe.
    state.fixtures = [
      { id: 1, label: 'Legacy PAR', profileId: 'cameo-root-par-6-12ch', address: 1, position: null, maxBrightness: 255, override: null },
    ];
    assert.deepStrictEqual(activeUniverses(), [0], 'fixture without universe inherits default universe 0');
    assert.deepStrictEqual(wireUniverses(), [0]);
    assert.strictEqual(countUniverses(state.fixtures), 1);

    state.artnet.universe = 5;
    assert.deepStrictEqual(activeUniverses(), [5], 'tracks changes to default universe');
    assert.deepStrictEqual(wireUniverses(), [5]);
  } finally {
    state.fixtures = fixtures;
    state.artnet.universe = home;
    unregisterProfile(cube.id);
  }
});

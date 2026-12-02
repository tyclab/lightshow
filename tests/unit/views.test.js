import test from 'node:test';
import assert from 'node:assert/strict';
import { FORMER_KEYS, PANELS, resolveRoute, SETUP_GROUPS, SETUP_VIEWS, STRIP_VIEWS, VIEWS, viewShortcut } from '../../public-src/views.js';

// G7 (Show v3 fixes): the views behind Setup, the three former views Stage, Auto Show and Preflight as panels.
// Every address and digit there ever was keeps opening a place that exists.
test('every former hash, sub-hash and alias opens its place', () => {
  for (const [hash, expected] of [
    ['#show', 'show'], ['#effects', 'effects'], ['#manual', 'effects'],
    ['#perform', 'perform'], ['#perform/pads', 'perform/pads'], ['#perform/matrix', 'perform/matrix'], ['#matrix', 'perform/matrix'],
    ['#stage', 'rig/room'],
    ['#auto', 'sources/auto'], ['#auto/show', 'sources/auto'], ['#auto/timeline', 'sources/auto'], ['#timeline', 'sources/auto'],
    ['#rig', 'rig'], ['#rig/plan', 'rig/plan'], ['#rig/room', 'rig/room'], ['#rig/profiles', 'rig/profiles'], ['#rig/outputs', 'rig/outputs'],
    ['#sources', 'sources'], ['#sources/live', 'sources/live'], ['#sources/auto', 'sources/auto'],
    ['#settings', 'settings'], ['#settings/show', 'settings/show'], ['#settings/midi', 'settings/midi'],
    ['#settings/check', 'settings/check'], ['#settings/system', 'settings/system'],
    ['#preflight', 'settings/check'],
  ]) {
    const route = resolveRoute(hash);
    assert.equal(route?.canonical, expected, hash);
    const [view, sub] = expected.split('/');
    assert.deepEqual([route.view, route.sub], [view, sub ?? null], hash);
    if (sub && PANELS[view]) assert.ok(PANELS[view].some((panel) => panel.id === sub), `${hash}: ${view} has no panel ${sub}`);
  }
  assert.equal(resolveRoute('#unknown'), null);
  assert.equal(resolveRoute(''), null);
});

// 2026-12-02, "Delete Sequence": the view is gone. What plays is chosen on Show, where its shelf sent a leaving
// operator ("Use selected picture"), so its address, its digit and a stored last view of it open Show.
test('the Sequence view\'s address, whatever followed it, and a stored last view of it open Show', () => {
  assert.ok(!VIEWS.some((view) => view.id === 'sequence'), 'no Sequence view');
  for (const address of ['#sequence', '#sequence/patterns', '#sequence/anything/else', 'sequence']) {
    const route = resolveRoute(address);
    assert.deepEqual([route?.view, route?.sub, route?.canonical], ['show', null, 'show'], address);
  }
});

test('each of the ten digits opens a place: six views, the panels three former views became, and Show for the Sequence view\'s 6', () => {
  const opens = { 1: ['show', null], 2: ['effects', null], 3: ['perform', null], 4: ['rig', 'room'], 5: ['sources', 'auto'],
    6: ['show', null], 7: ['rig', null], 8: ['sources', null], 9: ['settings', null], 0: ['settings', 'check'] };
  for (const [key, [id, sub]] of Object.entries(opens)) {
    assert.deepEqual(viewShortcut({ key }), { id, sub }, key);
    assert.ok(VIEWS.some((view) => view.id === id), `${key} opens a view that exists`);
    for (const patch of [{ repeat: true }, { ctrlKey: true }, { shiftKey: true }, { defaultPrevented: true }, { target: { tagName: 'INPUT' } }, { target: { isContentEditable: true } }]) {
      assert.equal(viewShortcut({ key, ...patch }), null);
    }
  }
  for (const { id, sub } of FORMER_KEYS) {
    if (sub) assert.ok(PANELS[id].some((panel) => panel.id === sub), `${id} has no panel ${sub}`);
  }
});

test('the strip holds Show and Perform, and the Setup menu four entries in three groups', () => {
  assert.deepEqual(STRIP_VIEWS.map((v) => v.id), ['show', 'perform']);
  assert.deepEqual(SETUP_GROUPS.map((group) => [group.name, group.views.map((v) => [v.id, v.label, v.key])]), [
    ['Rig', [['rig', 'Rig', '7']]],
    ['Content', [['effects', 'Effect settings', '2']]],
    ['System', [['sources', 'Music', '8'], ['settings', 'Settings', '9']]],
  ]);
  assert.deepEqual(SETUP_VIEWS, SETUP_GROUPS.flatMap((group) => group.views));
  assert.deepEqual(Object.fromEntries(Object.entries(PANELS).map(([view, panels]) => [view, panels.map((panel) => panel.label)])), {
    effects: ['Effects', 'Cues'], rig: ['Plan & patch', 'Room', 'Profiles', 'Outputs'], sources: ['Live input', 'Auto show'],
    settings: ['Show', 'MIDI', 'Check', 'System'],
  });
});

test('every view has a distinct reachable digit shortcut', () => {
  assert.equal(new Set(VIEWS.map((view) => `${!!view.shift}:${view.key}`)).size, VIEWS.length);
  for (const view of VIEWS) {
    assert.equal(viewShortcut({ key: view.shift ? ')' : view.key, code: `Digit${view.key}`, shiftKey: !!view.shift })?.id, view.id);
  }
});

test('view shortcuts respect controls that consumed the digit', () => {
  assert.equal(viewShortcut({ key: '0', defaultPrevented: true }), null);
});

test('view shortcuts leave text input alone', () => {
  assert.equal(viewShortcut({ key: '0', target: { tagName: 'INPUT' } }), null);
});

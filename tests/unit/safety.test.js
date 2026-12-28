// The photosensitivity gate (src/server/safety.ts): since 2026-12-28 no confirmation is asked, so the gate is open
// for every effect, armed or not. The stored acknowledgement and its route remain and change nothing.

import test from 'node:test';
import assert from 'node:assert/strict';

import { safety } from '../../src/server/safety.ts';
import { settings } from '../../src/server/settings.ts';
import { isArmed, setArmedFlag } from '../../src/server/armed.ts';
import { armOutputs } from '../helpers/armed.js';
// The entry point registers every kind before a spec is validated.
import '../../src/shared/effects/index.ts';
import { validateSpec } from '../../src/shared/effects/registry.ts';
import { presetById } from '../../src/shared/effects/index.ts';

/**
 * The settings as they are, unacknowledged, given back after the test. `save`
 * stands in for the write: nothing reaches the checkout's settings.json.
 */
function holdSettings(t, save = () => {}) {
  const values = settings._values;
  const ownSave = Object.hasOwn(settings, 'save') ? settings.save : null;
  settings._values = { ...values, safety: { ...values.safety, photosensitivityAcknowledged: false } };
  settings.save = save;
  t.after(() => {
    settings._values = values;
    if (ownSave) settings.save = ownSave;
    else delete settings.save;
  });
}

const FADE = validateSpec({ kind: 'ldj.FadeCycle', params: { cadence: 2 } });
// Faster than the threshold at this cadence, though the spec says otherwise.
const FAST = validateSpec({ kind: 'ldj.StrobeCycle', params: { cadence: 0.25 }, rapidFlash: false });

const flip = presetById('ldj.Flip').spec;
const RAPID = [
  ['fast Flip', validateSpec({ ...flip, params: { ...flip.params, cadence: 0.25 }, rapidFlash: false })],
  ['fast StrobeCycle', FAST],
  ['strobe', validateSpec({ kind: 'strobe', params: {} })],
  ['explicit rapid flag', { ...FADE, rapidFlash: true }],
  ['visualizer', validateSpec({ kind: 'ldj.visualizer', params: {} })],
];

test('armed with no acknowledgement stored, every effect is taken', (t) => {
  holdSettings(t);
  armOutputs(t);
  assert.equal(settings.get('safety.photosensitivityAcknowledged'), false, 'none is stored');
  assert.equal(safety.acknowledged(), true);
  safety.requireAcknowledged(FADE);
  for (const [, spec] of RAPID) safety.requireAcknowledged(spec);
  safety.requireAcknowledgedPattern('flash-chase');
});

test('acknowledgement is persisted once', (t) => {
  let saves = 0;
  holdSettings(t, () => { saves++; });
  safety.acknowledge();
  assert.equal(safety.acknowledged(), true);
  assert.equal(settings.get('safety.photosensitivityAcknowledged'), true);
  assert.equal(saves, 1);
  safety.acknowledge();
  assert.equal(saves, 1);
});

test('safety status reports the acknowledgement as given and the flash limits', (t) => {
  holdSettings(t);
  armOutputs(t);
  assert.deepEqual(safety.status(), { photosensitivityAcknowledged: true, hdFlashIntervalMs: 350, strobeMaxLatchSec: 60 });
  setArmedFlag(false);
  assert.equal(safety.status().photosensitivityAcknowledged, true);
});

test('an acknowledgement given while disarmed ends at a disarm too', (t) => {
  holdSettings(t);
  safety.acknowledge();
  assert.equal(settings.get('safety.photosensitivityAcknowledged'), true);
  setArmedFlag(false);
  assert.equal(settings.get('safety.photosensitivityAcknowledged'), false);
});

test('arming, disarming and an acknowledgement still tell the listeners', (t) => {
  holdSettings(t);
  const heard = [];
  let listening = true;
  t.after(() => { listening = false; });
  safety.onChange(() => { if (listening) heard.push([isArmed(), safety.acknowledged()]); });
  armOutputs(t);
  assert.deepEqual(heard, [[true, true]]);
  safety.acknowledge();
  setArmedFlag(false);
  assert.deepEqual(heard.at(-1), [false, true]);
});

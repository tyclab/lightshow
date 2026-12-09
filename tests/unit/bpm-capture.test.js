import test from 'node:test';
import assert from 'node:assert/strict';
import { BpmCaptureSession } from '../../public-src/bpm-capture.js';

test('capture measures fresh consistent lock without treating duplicate, silent or half-time readings as confidence', () => {
  const stable = new BpmCaptureSession();
  for (let i = 0; i < 48; i++) stable.add({ listening: true, source: 'input', reading: { t: i / 4, bpm: 120 + i % 2 * .1, locked: true } }, i * 250);
  assert.equal(stable.result().ready, true);
  assert.ok(stable.result().confidence > .95);
  const duplicate = new BpmCaptureSession();
  for (let i = 0; i < 48; i++) duplicate.add({ listening: true, source: 'input', reading: { t: 0, bpm: 120, locked: true } }, i * 250);
  assert.equal(duplicate.result().ready, false);
  const mixed = new BpmCaptureSession();
  for (let i = 0; i < 48; i++) mixed.add({ listening: true, source: 'input', reading: { t: i / 4, bpm: i % 2 ? 60 : 120, locked: true } }, i * 250);
  assert.equal(mixed.result().ready, false);
  stable.add({ listening: true, source: 'loopback', reading: { t: 0, bpm: 180, locked: true } }, 12000);
  assert.equal(stable.result().ready, false);
  assert.equal(new BpmCaptureSession().result().bpm, null);
});

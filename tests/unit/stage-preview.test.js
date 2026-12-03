// What the stage preview's sampler is handed for a live state, and its "now playing" line.
import test from 'node:test';
import assert from 'node:assert';
import { previewOptions, matrixAsks, resolverOf } from '../../public-src/preview-inputs.js';
import { createPreviewSampler } from '../../src/shared/preview.ts';
import { buildRig } from '../../src/shared/rig.ts';
import { presetById } from '../../src/shared/effects/catalogue.ts';
import { safety } from '../../src/server/safety.ts';

const WASH = { kind: 'solid', params: {} };
const STROBE = { kind: 'strobe', params: {} };
const STATE = {
  pattern: 'solid',
  paletteOverride: ['#ff0000', '#0000ff'],
  // The live state carries safety.status() as the server builds it.
  safety: { ...safety.status(), photosensitivityAcknowledged: true, hdFlashIntervalMs: 350 },
  voices: [
    { id: 'v1', label: 'Blinder', tier: 'voice', kind: 'solid', targets: 'shared', launchSeq: 2, hidden: false, spec: WASH },
    { id: 'v2', label: 'Strobe', tier: 'strobe', kind: 'strobe', targets: [1, 2], launchSeq: 3, hidden: false, spec: STROBE },
    { id: 'v3', label: 'Latch', tier: 'voice', kind: 'solid', targets: 'shared', launchSeq: 1, hidden: true, spec: WASH },
  ],
  strobe: { active: true },
  matrix: { mode: 'flashes', colours: ['#ff0000'] },
};

test('preview samplers receive live rendering settings', () => {
  const o = previewOptions({ ...STATE, hueStrobe: 'pulse' });
  assert.strictEqual(o.hueStrobe, 'pulse');
  assert.deepStrictEqual(o.paletteOverride, ['#ff0000', '#0000ff']);
  assert.deepStrictEqual(o.safety, { acknowledged: true, hdFlashIntervalMs: 350 });
  assert.strictEqual(typeof o.resolveEffect, 'function');
});

test("the rig's Hue default is flash, and no palette override is none", () => {
  assert.strictEqual(previewOptions(STATE).hueStrobe, 'flash');
  assert.strictEqual(previewOptions({}).paletteOverride, null);
});

test('saved presets resolve before the catalogue', () => {
  const builtin = presetById('hd.auroraDrift') ? 'hd.auroraDrift' : null;
  const resolve = resolverOf([{ id: 'mine', spec: WASH }]);
  assert.deepStrictEqual(resolve('mine'), WASH);
  if (builtin) assert.deepStrictEqual(resolve(builtin), presetById(builtin).spec);
  assert.strictEqual(resolve('no-such'), null);
});

test('an unacknowledged server gives the preview acknowledged: false', () => {
  const o = previewOptions({ ...STATE, safety: { ...STATE.safety, photosensitivityAcknowledged: false } });
  assert.strictEqual(o.safety.acknowledged, false);
});

test('preview resolves saved presets from the effects library', () => {
  const library = { status: 'ready', families: [], builtin: [], user: [{ id: 'mine', name: 'Mine', spec: WASH }], palettes: { builtin: [], user: [] } };
  const o = previewOptions({ ...STATE, effects: [{ id: 'mine', name: 'Mine' }] }, { library });
  assert.deepStrictEqual(o.resolveEffect('mine'), WASH);
  assert.strictEqual(previewOptions(STATE).resolveEffect('mine'), null, 'nothing loaded yet: no saved preset');
});

test('a voice event plays over the look', () => {
  const fixtures = [{ id: 1, position: { x: 50, y: 50 }, maxBrightness: 255 }];
  const rig = buildRig(fixtures, () => null);
  const presets = Array.from({ length: 12 }, (_, i) => ({ r: (i * 97) % 256, g: (i * 53) % 256, b: (i * 151) % 256 }));
  const timeline = [{ timeMs: 0, action: 'patch', data: { pattern: 'solid', bpm: 120, colorA: 1, colorB: 2, colorC: 3, colorD: 4 } }];
  const voice = { timeMs: 0, action: 'voice', data: { id: 'v', effect: presetById('hd.auroraDrift').spec, targets: 'shared', tier: 'voice', launchSeq: 1 } };
  const alone = createPreviewSampler(timeline)(1000, fixtures, presets, rig);
  const withPad = createPreviewSampler([...timeline, voice], null, previewOptions({}))(1000, fixtures, presets, rig);
  assert.notDeepStrictEqual(withPad, alone);
});

test('the rapid board modes ask before the acknowledgement, the others never', () => {
  for (const m of ['fireworks', 'flashes', 'pulses']) assert.strictEqual(matrixAsks(m, false), true, m);
  assert.strictEqual(matrixAsks('flashes', true), false);
  assert.strictEqual(matrixAsks('cycle', false), false);
  assert.strictEqual(matrixAsks('solid', false), false);
});

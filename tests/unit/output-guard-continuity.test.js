import test from 'node:test';
import assert from 'node:assert/strict';
import { OutputGuard } from '../../src/shared/output-guard.ts';

for (const interval of [350, 3000]) test(`removed lamp histories expire after the ${Math.max(1000, interval)} ms safety window`, () => {
  const guard = new OutputGuard(interval), window = Math.max(1000, interval);
  guard.effectLevel('removed:0', 255, 1, 'v2.wash', 0);
  guard.retainEffects(new Set(['active:0']));
  guard.effectLevel('active:0', 0, 1, null, interval / 2);
  assert.equal(guard.effectLevel('removed:0', 255, 1, 'v2.wash', interval / 2), 0, 'remove/re-add retains the previous bright rise');
  guard.retainEffects(new Set(['active:0']));
  guard.effectLevel('active:0', 0, 1, null, window);
  assert.equal(guard.retainedEffectUnits, 2, 'a recent removed fixture remains guarded');
  guard.effectLevel('active:0', 0, 1, null, window * 2 + 1000);
  assert.equal(guard.retainedEffectUnits, 1, 'expired fixture identities are retired instead of accumulating across patches');
});

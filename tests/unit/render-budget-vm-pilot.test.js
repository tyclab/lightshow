import test from 'node:test';
import assert from 'node:assert/strict';
import { runVmSequence, vmExperimentPassed } from '../helpers/render-budget-vm-pilot.js';
import { vmFlags, workerReceipt } from '../helpers/render-budget-vm.js';

function fakeSample(step, options = {}) {
  const factor = options.slowMode === step.mode && step.label === 'candidate' ? 1.3 : 1;
  const row = (group, id, frames, batches) => ({ group, id, frames, cpu: factor * (1 + step.fraction),
    batches: Array.from({ length: batches }, () => ({
      base: { user: frames * 600 * factor, system: frames * 400 * factor },
      extra: { user: frames * 1000 * factor * step.fraction, system: 0 },
    })),
  });
  return { ...step, source: step.role === 'reference' ? 'ref' : 'head',
    worker: workerReceipt(step.mode, [...vmFlags(step.mode), '--test-concurrency=1']), calibrations: [1.5, 2.8], rows: [
      row('bars', 'startup', 20, 1), ...Array.from({ length: 9 }, (_, i) => row('bars', `warm-${i}`, 80, 5)),
      ...Array.from({ length: 82 }, (_, i) => row('spatial', `spatial-${i}`, 36, 4)),
    ] };
}

const report = () => ({ reference: 'ref', candidate: 'head', samples: [] });

test('both Node versions interleave modes through all five phases even when default fails', () => {
  for (const major of [24, 26]) {
    const result = report();
    runVmSequence(result, (step) => fakeSample(step, { slowMode: 'default' }), major);
    assert.equal(result.samples.length, 10);
    const order = major === 24 ? ['default', 'synchronous'] : ['synchronous', 'default'];
    assert.deepEqual(result.samples.map(({ mode }) => mode), Array.from({ length: 5 }, () => order).flat());
    assert.deepEqual(result.samples.map(({ label }) => label),
      ['reference-before', 'candidate', 'reference-middle', 'slowdown-30-percent', 'reference-after'].flatMap((label) => [label, label]));
    assert.deepEqual(result.samples.map(({ fraction }) => fraction), [0, 0, 0, 0, 0, 0, .3, .3, 0, 0]);
    assert.equal(result.modes.default.verdicts.candidate.pass, false);
    assert.equal(result.modes.synchronous.verdicts.candidate.pass, true);
    assert.equal(result.modes.synchronous.verdicts['slowdown-30-percent'].pass, false);
    assert.equal(result.experimentPassed, true);
    assert.equal(result.samples.reduce((frames, sample) => frames + sample.rows.reduce((sum, row) => sum + row.frames * row.batches.length, 0), 0), 154280);
  }
});

test('a synchronous unchanged failure is preserved after every planned sample', () => {
  const result = report();
  runVmSequence(result, (step) => fakeSample(step, { slowMode: 'synchronous' }), 24);
  assert.equal(result.samples.length, 10);
  assert.equal(result.modes.default.verdicts.candidate.pass, true);
  assert.equal(result.modes.synchronous.verdicts.candidate.pass, false);
  assert.equal(result.experimentPassed, false);
});

test('a green or inconclusive mutation cannot qualify the experimental mode', () => {
  const result = report();
  runVmSequence(result, fakeSample, 26);
  const mutation = result.modes.synchronous.verdicts['slowdown-30-percent'];
  assert.equal(vmExperimentPassed(result), true);
  mutation.pass = true;
  assert.equal(vmExperimentPassed(result), false);
  mutation.pass = false;
  mutation.separationEstablished = false;
  assert.equal(vmExperimentPassed(result), false);
  mutation.separationEstablished = true;
  mutation.failures = [{ kind: 'reference-uncertainty' }];
  assert.equal(vmExperimentPassed(result), false);
});

test('only the named intervention is allowed and its actual worker receipt must agree', () => {
  assert.deepEqual(vmFlags('default'), []);
  assert.deepEqual(vmFlags('synchronous'), ['--no-concurrent-recompilation']);
  assert.throws(() => vmFlags('--predictable'), /unknown render VM mode/);
  assert.throws(() => workerReceipt('synchronous', []), /flag does not match/);
  assert.throws(() => workerReceipt('default', ['--no-concurrent-recompilation']), /flag does not match/);
  assert.throws(() => runVmSequence(report(), fakeSample, 28), /covers Node 24 and 26/);
});

test('sample provenance, missing frames and fabricated mutation counters fail closed', () => {
  for (const corrupt of [
    (sample) => { sample.source = 'another-revision'; },
    (sample) => { sample.worker.execArgv = []; },
    (sample) => { sample.rows[0].frames = 19; },
    (sample) => { sample.rows[0].batches[0].extra.user = 0; sample.rows[0].cpu = 1; },
  ]) {
    assert.throws(() => runVmSequence(report(), (step) => {
      const sample = fakeSample(step);
      if (step.mode === 'synchronous' && step.fraction) corrupt(sample);
      return sample;
    }, 24));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addCpuCost, compareMeasurements, noiseLimits, PROFILE, validateMeasurement } from '../helpers/render-budget.js';

test('the mutation adds real user and system CPU until its fraction is reached', () => {
  const readings = [{ user: 1000, system: 1000 }, { user: 80, system: 10 }, { user: 170, system: 25 }, { user: 210, system: 90 }];
  let calls = 0;
  const clock = (start) => {
    if (calls > 0) assert.deepEqual(start, readings[0]);
    return readings[calls++];
  };
  assert.deepEqual(addCpuCost({ user: 600, system: 400 }, 0.3, clock), { user: 210, system: 90 });
  assert.equal(calls, 4);
  assert.deepEqual(addCpuCost({ user: 600, system: 400 }, 0, () => assert.fail('unchanged control must not burn CPU')), { user: 0, system: 0 });
});


function measurement() {
  const row = (group, id, frames, batches) => ({ group, id, frames, cpu: 1,
    batches: Array.from({ length: batches }, () => ({ base: { user: frames * 600, system: frames * 400 }, extra: { user: 0, system: 0 } })),
  });
  return { calibrations: [1.5, 2.8], rows: [
    row('bars', 'startup', 20, 1), ...Array.from({ length: 9 }, (_, i) => row('bars', `warm-${i}`, 80, 5)),
    ...Array.from({ length: 82 }, (_, i) => row('spatial', `spatial-${i}`, 36, 4)),
  ] };
}

test('measurement validation rejects a missing cold frame or Spatial batch', () => {
  validateMeasurement(measurement());
  const noCold = measurement();
  noCold.rows[0].frames = 19;
  assert.throws(() => validateMeasurement(noCold));
  const missingBatch = measurement();
  missingBatch.rows[10].batches.pop();
  assert.throws(() => validateMeasurement(missingBatch));
});

test('measurement validation rejects reporting the cheapest batch or omitting injected CPU', () => {
  const cheapest = measurement();
  cheapest.rows[10].batches[3].base.user += 36_000;
  assert.throws(() => validateMeasurement(cheapest), /every batch contributes/);
  const omitted = measurement();
  omitted.rows[0].batches[0].extra.user = 6000;
  assert.throws(() => validateMeasurement(omitted), /every batch contributes/);
});

const evidence = JSON.parse(readFileSync(new URL('./render-budget-evidence.json', import.meta.url), 'utf8'));
const recorded = (job, label) => evidence.cases.map(([id, group, frames], index) => ({ id, group, frames, cpu: job.costs[label][index] }));

for (const job of evidence.jobs) {
  test(`${job.node}: held-out unchanged sample passes and real 30% mutation fails`, () => {
    const reference = recorded(job, 'reference-before');
    assert.equal(compareMeasurements(reference, recorded(job, 'unchanged'), recorded(job, 'reference-middle')).pass, true);
    const mutation = compareMeasurements(recorded(job, 'reference-middle'), recorded(job, 'slowdown-30-percent'), recorded(job, 'reference-after'));
    assert.equal(mutation.pass, false);
    assert.ok(mutation.failures.some((failure) => failure.kind === 'reference-envelope'));
    assert.ok(mutation.failures.every((failure) => failure.kind !== 'frame-budget'), '30% can remain inside the normalized 8 ms target');
  });
}

test('candidate slowdown cannot increase its own machine scale', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  const candidate = recorded(evidence.jobs[0], 'unchanged');
  const before = compareMeasurements(reference, candidate, reference);
  const after = compareMeasurements(reference, candidate.map((row) => ({ ...row, cpu: row.cpu * 10 })), reference);
  assert.equal(after.pass, false);
  for (const group of ['startup', 'warm', 'spatial']) {
    for (const key of ['scale', 'profileLimit', 'referenceSpread', 'noiseLimit']) assert.equal(after.groups[group][key], before.groups[group][key]);
  }
});

test('one Spatial row crossing 8 normalized ms fails even when the group mean fits', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  const candidate = recorded(evidence.jobs[0], 'unchanged');
  const budget = compareMeasurements(reference, candidate, reference).groups.spatial.budgetMs;
  candidate.find((row) => row.group === 'spatial').cpu = budget;
  const result = compareMeasurements(reference, candidate, reference);
  assert.equal(result.pass, false);
  assert.ok(result.failures.some((failure) => failure.kind === 'frame-budget'));
  assert.ok(result.failures.every((failure) => failure.kind !== 'reference-envelope'));
});

test('a slowdown confined to the first cold frames cannot hide in warm groups', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  const candidate = reference.map((row) => ({ ...row, cpu: row.cpu * (row.group === 'startup' ? 1.3 : 1) }));
  const result = compareMeasurements(reference, candidate, reference);
  assert.equal(result.pass, false);
  assert.deepEqual(result.failures.map(({ kind, group }) => ({ kind, group })), [{ kind: 'reference-envelope', group: 'startup' }]);
});

test('fast references retain the 8 ms floor and all cases remain required', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before').map((row) => ({ ...row, cpu: row.cpu / 100 }));
  const result = compareMeasurements(reference, reference, reference);
  assert.equal(result.pass, true);
  assert.ok(Object.values(result.groups).every((group) => group.budgetMs === 8));
  assert.throws(() => compareMeasurements(reference, reference.slice(1), reference), /all measured cases/);
});

test('a reference envelope unable to distinguish the global mutation fails closed', () => {
  const noisy = structuredClone(PROFILE);
  for (const control of noisy.controls) {
    for (const group of Object.keys(control.means)) control.means[group] = [1, 1.2, 1.1];
  }
  assert.throws(() => noiseLimits(noisy), /reference noise overlaps/);
  const raised = structuredClone(PROFILE);
  raised.targetMs = 9;
  assert.throws(() => noiseLimits(raised), /target stays 8/);
});


test('each of the three groups can fail independently inside the 8 ms target', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  for (const changed of ['startup', 'warm', 'spatial']) {
    const candidate = reference.map((row) => ({ ...row, cpu: row.cpu * (row.group === changed ? 1.3 : 1) }));
    const result = compareMeasurements(reference, candidate, reference);
    assert.equal(result.pass, false);
    assert.deepEqual(result.failures.map(({ kind, group }) => ({ kind, group })), [{ kind: 'reference-envelope', group: changed }]);
  }
});

test('synthetic Spatial reference drift is accounted without discarding other groups', () => {
  const before = recorded(evidence.jobs[0], 'reference-before');
  const after = before.map((row) => ({ ...row, cpu: row.cpu * (row.group === 'spatial' ? 1.6 : 1) }));
  const candidate = before.map((row, index) => ({ ...row, cpu: (row.cpu + after[index].cpu) / 2 }));
  const result = compareMeasurements(before, candidate, after);
  assert.equal(result.pass, true);
  assert.equal(result.separationEstablished, true);
  assert.equal(result.groups.spatial.ratio, 1);
  assert.ok(result.groups.spatial.referenceSpread > result.groups.spatial.profileLimit);
  assert.equal(result.groups.spatial.noiseLimit, result.groups.spatial.referenceSpread);
  assert.equal(result.groups.spatial.separatesGlobalMutation, false);
  assert.equal(result.groups.startup.separatesGlobalMutation, true);
  const mutation = compareMeasurements(before, candidate.map((row) => ({ ...row, cpu: row.cpu * 1.3 })), after);
  assert.equal(mutation.pass, false);
  assert.ok(mutation.failures.some((failure) => failure.group === 'startup'));
  assert.ok(mutation.failures.some((failure) => failure.group === 'warm'));
});

test('a bracket with insufficient global sensitivity is inconclusive, never a pass', () => {
  const before = recorded(evidence.jobs[0], 'reference-before');
  const after = before.map((row) => ({ ...row, cpu: row.cpu * 1.2 }));
  const candidate = before.map((row, index) => ({ ...row, cpu: (row.cpu + after[index].cpu) / 2 }));
  const result = compareMeasurements(before, candidate, after);
  assert.equal(result.pass, false);
  assert.equal(result.separationEstablished, false);
  assert.deepEqual(result.failures.map(({ kind }) => kind), ['reference-uncertainty']);
});

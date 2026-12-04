import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addCpuCost, compareMeasurements, MEASUREMENT_FLAGS, relativeLimit, PROFILE, SPATIAL_FRAMES,
  validateMeasurement, workerReceipt } from '../helpers/render-budget.js';

test('CPU-cost accounting consumes injected readings until the requested fraction is reached', () => {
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
  const spatialCases = Array.from({ length: 82 }, (_, i) => `spatial-${i}`);
  return { calibrations: [1.5, 2.8], spatialCases, rows: [
    row('bars', 'startup', 20, 1), ...Array.from({ length: 9 }, (_, i) => row('bars', `warm-${i}`, 80, 5)),
    ...spatialCases.map((id) => row('spatial', id, 36, 1)),
  ] };
}

test('measurement validation rejects a missing cold frame or Spatial batch', () => {
  validateMeasurement(measurement());
  const noCold = measurement();
  noCold.rows[0].frames = 19;
  noCold.rows[0].batches[0].base = { user: 19 * 600, system: 19 * 400 };
  assert.throws(() => validateMeasurement(noCold));
  const missingBatch = measurement();
  missingBatch.rows[10].batches.pop();
  assert.throws(() => validateMeasurement(missingBatch));
  const missingCase = measurement();
  missingCase.rows.pop();
  assert.throws(() => validateMeasurement(missingCase), /every Spatial case is measured in every pair/);
});

test('measurement validation rejects reporting the cheapest batch or omitting injected CPU', () => {
  const cheapest = measurement();
  cheapest.rows[1].batches[3].base.user += 80_000;
  assert.throws(() => validateMeasurement(cheapest), /every batch contributes/);
  const omitted = measurement();
  omitted.rows[0].batches[0].extra.user = 6000;
  assert.throws(() => validateMeasurement(omitted), /every batch contributes/);
  const missingSystem = measurement();
  missingSystem.rows[0].cpu = .6;
  assert.throws(() => validateMeasurement(missingSystem), /every batch contributes/);
});

test('qualification requires actual added CPU in every batch and unchanged controls', () => {
  const sample = measurement();
  validateMeasurement(sample, 0);
  assert.throws(() => validateMeasurement(sample, .3), /missing real mutation/);
  for (const row of sample.rows) {
    for (const batch of row.batches) batch.extra.user = row.frames * 300;
    row.cpu = 1.3;
  }
  validateMeasurement(sample, .3);
  assert.throws(() => validateMeasurement(sample, 0), /mutated control/);
  sample.rows[0].batches[0].extra.user--;
  sample.rows[0].cpu = 1.3 - 1 / 1000 / 20;
  assert.throws(() => validateMeasurement(sample, .3), /missing real mutation/);
});

const evidence = JSON.parse(readFileSync(new URL('./render-budget-evidence.json', import.meta.url), 'utf8'));
// Recorded per-frame CPU means reused as inputs with the current test frame counts.
const FRAMES = { startup: 20, warm: 400, spatial: SPATIAL_FRAMES };
const recorded = (job, label) => evidence.cases.map(([id, group], index) => ({ id, group, frames: FRAMES[group], cpu: job.costs[label][index] }));

test('candidate slowdown cannot increase its own machine scale', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  const candidate = recorded(evidence.jobs[0], 'candidate');
  const before = compareMeasurements(reference, candidate);
  const after = compareMeasurements(reference, candidate.map((row) => ({ ...row, cpu: row.cpu * 10 })));
  assert.equal(after.pass, false);
  for (const group of ['startup', 'warm', 'spatial']) {
    for (const key of ['scale', 'budgetMs']) assert.equal(after.groups[group][key], before.groups[group][key]);
  }
});

test('one Spatial row crossing 8 normalized ms fails even when the group mean fits', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  const candidate = recorded(evidence.jobs[0], 'candidate');
  const budget = compareMeasurements(reference, candidate).groups.spatial.budgetMs;
  candidate.find((row) => row.group === 'spatial').cpu = budget;
  const result = compareMeasurements(reference, candidate);
  assert.equal(result.pass, false);
  assert.deepEqual(result.failures.map(({ kind }) => kind), ['frame-budget']);
});

test('a Spatial case only the candidate has meets the budget the reference machine sets', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before');
  const added = { id: 'spatial:v2.added', group: 'spatial', frames: SPATIAL_FRAMES };
  const budget = compareMeasurements(reference, reference).groups.spatial.budgetMs;
  assert.equal(compareMeasurements(reference, [...reference, { ...added, cpu: budget * .99 }]).pass, true);
  const slow = compareMeasurements(reference, [...reference, { ...added, cpu: budget }]);
  assert.deepEqual(slow.failures.map(({ kind, id }) => [kind, id]), [['frame-budget', added.id]]);
  assert.equal(compareMeasurements(reference, reference.filter((row) => row.id !== reference.at(-1).id)).pass, true);
});

test('fast references retain the 8 ms floor and all bar cases remain required', () => {
  const reference = recorded(evidence.jobs[0], 'reference-before').map((row) => ({ ...row, cpu: row.cpu / 100 }));
  const result = compareMeasurements(reference, reference);
  assert.equal(result.pass, true);
  assert.ok(Object.values(result.groups).every((group) => group.budgetMs === 8));
  assert.throws(() => compareMeasurements(reference, reference.slice(1)), /all bar cases/);
  assert.throws(() => compareMeasurements(reference, reference.filter((row) => row.group !== 'spatial')), /Spatial cases are required/);
});

// Job 141135691990 (run 46195518940, check (Node 24)) printed these CPU means per frame at 0.01 ms; each anchor is
// one of its readings, so a lower anchor, which raises every budget on a slower machine, is an edit of this record.
const ANCHOR_JOB = { job: 141135691990, node: 'v24.22.3', image: 'ubuntu-26.04 20261122.9.1', roundingMs: 0.01,
  startup: 4.99, warm: [1.37, 1.66, 0.78, 0.60, 1.15, 1.19, 0.61, 0.60, 2.79], slowestSpatial: 4.93 };

test('the benchmark profile matches the recorded anchor constants', () => {
  const { job, node, image, roundingMs, startup, warm, slowestSpatial } = ANCHOR_JOB;
  assert.deepEqual(PROFILE.anchorSource, { job, node, image, roundingMs });
  assert.deepEqual(PROFILE.anchorsMs, { startup, warm: warm.reduce((sum, value) => sum + value, 0) / warm.length, spatial: slowestSpatial });
});

test('the relative decision is the geometric midpoint and the 8 ms target stays fixed', () => {
  assert.equal(relativeLimit(), Math.sqrt(1.3));
  assert.ok(Math.abs(1.3 / relativeLimit() - relativeLimit()) < 1e-15);
  const raised = structuredClone(PROFILE);
  raised.targetMs = 9;
  assert.throws(() => relativeLimit(raised), /target stays 8/);
  const smallerMutation = structuredClone(PROFILE);
  smallerMutation.mutationFraction = .2;
  assert.throws(() => relativeLimit(smallerMutation), /must add 30/);
});

test('every measurement worker must receive the fixed synchronous optimization flag', () => {
  assert.deepEqual(MEASUREMENT_FLAGS, ['--no-concurrent-recompilation']);
  assert.throws(() => workerReceipt([]), /requires synchronous optimization/);
  assert.throws(() => workerReceipt(['--predictable']), /requires synchronous optimization/);
  const argv = [...MEASUREMENT_FLAGS, '--test-concurrency=1'];
  assert.deepEqual(workerReceipt(argv), { execArgv: argv, node: process.version, v8: process.versions.v8 });
});

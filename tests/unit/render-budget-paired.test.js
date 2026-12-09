import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { assertBudgetVerdicts, PROFILE, workerReceipt, MEASUREMENT_FLAGS } from '../helpers/render-budget.js';
import { comparePairedMeasurements, createPairedPlan, pairedVerdicts, PAIRS, RELATIVE_ALPHA,
  validatePairedPlan, validatePairedSamples } from '../helpers/render-budget-paired.js';
import { runPairedBudget } from '../helpers/render-budget-runner.js';

const referenceSha = '1'.repeat(40), candidateSha = '2'.repeat(40);
const groups = ['startup', 'warm', 'spatial'];
const CASES = Array.from({ length: 82 }, (_, i) => `spatial-${i}`);
function measurement(costs = [1000, 1000, 1000], fraction = 0, spatialBlock = 1, spatialCases = CASES) {
  const row = (group, id, frames, count, groupIndex) => {
    const total = frames * costs[groupIndex], user = Math.floor(total * .6);
    const base = { user, system: total - user };
    assert.ok(Number.isSafeInteger(base.user) && Number.isSafeInteger(base.system));
    const extra = { user: 0, system: Math.ceil((base.user + base.system) * fraction) };
    return { group, id, frames, batches: Array.from({ length: count }, () => ({ base: { ...base }, extra: { ...extra } })),
      cpu: (base.user + base.system + extra.user + extra.system) / frames / 1000 };
  };
  return { fraction, spatialBlock, spatialCases, worker: workerReceipt([...MEASUREMENT_FLAGS, '--test-concurrency=1']), calibrations: [1.5, 2.8], rows: [
    row('bars', 'startup', 20, 1, 0), ...Array.from({ length: 9 }, (_, i) => row('bars', `warm-${i}`, 80, 5, 1)),
    ...spatialCases.map((id) => row('spatial', id, 36, 1, 2)),
  ] };
}
const pairs = (reference = [1000, 1000, 1000], candidate = reference, cases = { reference: CASES, candidate: CASES }) =>
  Array.from({ length: PAIRS }, (_, i) => ({ reference: measurement(reference, 0, i + 1, cases.reference),
    candidate: measurement(candidate, 0, i + 1, cases.candidate) }));
const plan = (qualification = true) => createPairedPlan(referenceSha, candidateSha, qualification, (size) => size - 1);
const samples = (allocation) => allocation.samples.map((entry) => ({ ...entry, ...measurement(undefined, entry.fraction, entry.block) }));

test('eight is the minimum exact resolution for the declared per-job policy', () => {
  assert.equal(PAIRS, 8);
  assert.equal(RELATIVE_ALPHA, .005);
  assert.ok(1 / 2 ** PAIRS <= RELATIVE_ALPHA);
  assert.ok(1 / 2 ** (PAIRS - 1) > RELATIVE_ALPHA);
  assert.throws(() => comparePairedMeasurements(pairs().slice(1)), /eight complete/);
});

test('every permutation counts ties and unchanged vectors give p=1', () => {
  const result = comparePairedMeasurements(pairs());
  assert.equal(result.pass, true);
  assert.equal(result.randomization.assignments, 256);
  assert.equal(result.randomization.extremeCount, 256);
  assert.equal(result.randomization.p, 1);
});

test('each group including cold startup independently rejects 30% with all other groups unchanged', () => {
  for (const [index, group] of groups.entries()) {
    const costs = [1000, 1000, 1000];
    costs[index] = 1300;
    const result = comparePairedMeasurements(pairs(undefined, costs));
    assert.equal(result.pass, false);
    assert.equal(result.randomization.extremeCount, 1);
    assert.equal(result.randomization.p, 1 / 256);
    assert.deepEqual(result.failures.map(({ kind, group }) => ({ kind, group })), [{ kind: 'relative-cost', group }]);
  }
});

test('one equal pair prevents rejection despite a pooled ratio above the effect boundary', () => {
  const data = pairs(undefined, [1300, 1300, 1300]);
  data[7].candidate = measurement(undefined, 0, 8);
  const result = comparePairedMeasurements(data);
  assert.ok(result.groups.startup.ratio > Math.sqrt(1.3));
  assert.equal(result.randomization.extremeCount, 2);
  assert.equal(result.randomization.p, 2 / 256);
  assert.equal(result.pass, true);
});

test('opposite group changes swap together as one process, giving two joint extremes', () => {
  const result = comparePairedMeasurements(pairs([1000, 1300, 1000], [1300, 1000, 1000]));
  assert.equal(result.randomization.extremeCount, 2);
  assert.equal(result.pass, true);
  const large = comparePairedMeasurements(pairs([1e10, 13e9, 1e10], [13e9, 1e10, 1e10]));
  assert.equal(large.randomization.extremeCount, 2);
});

test('the exact fixed midpoint rejects only the upper side without fitting a noise allowance', () => {
  const below = comparePairedMeasurements(pairs([1e6, 1e6, 1e6], [1140175, 1140175, 1140175]));
  const above = comparePairedMeasurements(pairs([1e6, 1e6, 1e6], [1140176, 1140176, 1140176]));
  assert.equal(below.randomization.extremeCount, 1);
  assert.equal(below.pass, true);
  assert.equal(above.pass, false);
  assert.ok(above.failures.every(({ kind }) => kind === 'relative-cost'));
});

test('one Spatial preset at 8 ms fails even though the other 81 presets are cheap', () => {
  const data = pairs();
  for (const pair of data) {
    const row = pair.candidate.rows.at(-1);
    for (const batch of row.batches) { batch.base.user *= 8; batch.base.system *= 8; }
    row.cpu = 8;
  }
  const result = comparePairedMeasurements(data);
  assert.equal(result.randomization.extremeCount, 1, 'the preset is in every pair, so every pair carries the slowdown');
  assert.equal(result.pass, false);
  assert.deepEqual(result.failures.map(({ kind }) => kind), ['frame-budget']);
  assert.equal(result.failures[0].id, `spatial:${CASES.at(-1)}`);
  assert.equal(result.failures[0].budgetMs, 8);
});

test('candidate costs cannot enlarge the reference scale or change the randomization policy', () => {
  const baseline = comparePairedMeasurements(pairs());
  const slow = comparePairedMeasurements(pairs(undefined, [10000, 10000, 10000]));
  for (const group of groups) {
    assert.equal(slow.groups[group].scale, baseline.groups[group].scale);
    assert.equal(slow.groups[group].budgetMs, baseline.groups[group].budgetMs);
    assert.equal(slow.groups[group].ratioLimit, Math.sqrt(1.3));
  }
  assert.equal(slow.randomization.alpha, RELATIVE_ALPHA);
});

test('all batches, system CPU, real extra CPU, first frames and case order remain mandatory', () => {
  for (const corrupt of [
    (sample) => sample.rows[0].frames--,
    (sample) => sample.rows[10].batches.pop(),
    (sample) => { sample.rows[0].cpu *= .6; },
    (sample) => { sample.rows[0].batches[0].base.user += 1; },
    (sample) => sample.rows.reverse(),
  ]) {
    const data = pairs();
    corrupt(data[0].candidate);
    assert.throws(() => comparePairedMeasurements(data));
  }
  const real = pairs().map((pair, i) => ({ ...pair, candidate: measurement(undefined, .3, i + 1) }));
  const result = comparePairedMeasurements(real);
  assert.equal(result.randomization.extremeCount, 1);
  assert.equal(result.groups.startup.candidateCpuUs, String(8 * 20 * 1300));
  real[0].candidate.rows[0].batches[0].extra.system--;
  real[0].candidate.rows[0].cpu -= 1 / 20 / 1000;
  assert.throws(() => comparePairedMeasurements(real), /missing real mutation/);
});

test('every pair measures every Spatial case, so a slowdown of any case moves all eight pairs', () => {
  const data = pairs();
  for (const role of ['reference', 'candidate']) {
    const rows = data.flatMap((pair) => pair[role].rows);
    assert.equal(rows.reduce((sum, row) => sum + row.frames * row.batches.length, 0), PAIRS * (20 + 9 * 400 + 82 * 36));
  }
  const result = comparePairedMeasurements(data);
  assert.equal(result.groups.spatial.referenceCpuUs, String(PAIRS * 82 * 36 * 1000));
  assert.equal(result.groups.warm.referenceCpuUs, String(PAIRS * 9 * 400 * 1000));
  const missing = structuredClone(data);
  missing[3].candidate.rows.pop();
  assert.throws(() => comparePairedMeasurements(missing), /every Spatial case is measured in every pair/);
  const relisted = structuredClone(data);
  relisted[1].candidate = measurement(undefined, 0, 2, CASES.slice(1));
  assert.throws(() => comparePairedMeasurements(relisted), /changed its Spatial cases/);
});

test('a Spatial case measured in one pair only is refused', () => {
  const lone = 'v2.only-in-one-pair';
  const data = pairs();
  data[0] = { reference: measurement(undefined, 0, 1, [...CASES, lone]), candidate: measurement(undefined, 0, 1, [...CASES, lone]) };
  assert.throws(() => comparePairedMeasurements(data), /changed its Spatial cases|measured in every pair/);
  const listed = structuredClone(data);
  for (const pair of listed.slice(1)) for (const role of ['reference', 'candidate']) pair[role].spatialCases = [...CASES, lone];
  assert.throws(() => comparePairedMeasurements(listed), /every Spatial case is measured in every pair/);
});

test('Spatial cases the two sources do not share leave no paired verdict to pass', () => {
  const cases = { reference: ['reference-only'], candidate: ['candidate-only'] };
  const result = comparePairedMeasurements(pairs(undefined, undefined, cases));
  assert.deepEqual(result.cases, { added: ['candidate-only'], removed: ['reference-only'] });
  assert.equal(result.groups.spatial.ratio, null);
  assert.deepEqual(result.failures, [{ kind: 'not-compared', group: 'spatial', reason: 'no case is measured by both sources' }]);
  assert.equal(result.pass, false);
  assert.throws(() => assertBudgetVerdicts({ candidate: result }, false), /no case both sources measure/);
  const one = comparePairedMeasurements(pairs(undefined, undefined, { reference: ['kept', 'reference-only'], candidate: ['kept', 'candidate-only'] }));
  assert.equal(one.pass, true, 'one shared case is a comparison');
  assert.equal(one.groups.spatial.ratio, 1);
});

test('a preset added, removed or renamed by the candidate is paired by id, not by position', () => {
  const candidateCases = [...CASES.slice(2), 'v2.added', 'spatial-1 renamed'];
  const cases = { reference: CASES, candidate: candidateCases };
  const unchanged = comparePairedMeasurements(pairs(undefined, undefined, cases));
  assert.equal(unchanged.pass, true);
  assert.deepEqual(unchanged.cases, { added: ['v2.added', 'spatial-1 renamed'], removed: ['spatial-0', 'spatial-1'] });
  assert.equal(unchanged.groups.spatial.referenceCpuUs, String(PAIRS * 80 * 36 * 1000));
  assert.equal(unchanged.groups.spatial.referenceMean, 1);
  assert.equal(unchanged.randomization.p, 1);
  const slowAdded = pairs(undefined, undefined, cases);
  for (const pair of slowAdded) {
    for (const row of pair.candidate.rows.filter(({ id }) => id === 'v2.added')) {
      for (const batch of row.batches) { batch.base.user *= 7; batch.base.system *= 7; }
      row.cpu = 7;
    }
  }
  assert.equal(comparePairedMeasurements(slowAdded).pass, true, 'a new case is held by the 8 ms target, not by the cases it joins');
  for (const row of slowAdded.flatMap((pair) => pair.candidate.rows).filter(({ id }) => id === 'v2.added')) {
    for (const batch of row.batches) { batch.base.user = batch.base.user / 7 * 8; batch.base.system = batch.base.system / 7 * 8; }
    row.cpu = 8;
  }
  assert.deepEqual(comparePairedMeasurements(slowAdded).failures.map(({ kind, id }) => [kind, id]), [['frame-budget', 'spatial:v2.added']]);
  const slower = comparePairedMeasurements(pairs(undefined, [1000, 1000, 1300], cases));
  assert.deepEqual(slower.failures.map(({ kind, group }) => [kind, group]), [['relative-cost', 'spatial']]);
  assert.equal(slower.randomization.p, 1 / 256);
});

test('each independently requested uniform choice has all six complete triplet orders', () => {
  const observed = new Set();
  for (let choice = 0; choice < 6; choice++) {
    let calls = 0;
    const allocation = createPairedPlan(referenceSha, candidateSha, true, (size) => { calls++; assert.equal(size, 6); return choice; });
    assert.equal(calls, 8);
    observed.add(allocation.samples.slice(0, 3).map(({ role }) => role).join(','));
    validatePairedPlan(allocation);
  }
  assert.equal(observed.size, 6);
  assert.equal(plan(false).samples.length, 16);
  assert.throws(() => createPairedPlan(referenceSha, candidateSha, true, () => 6));
});

test('missing, duplicated, reordered or relabelled allocations and raw samples cannot qualify', () => {
  const allocation = plan(), raw = samples(allocation);
  validatePairedSamples(allocation, raw);
  for (const corrupt of [
    (value) => { value.blocks = 7; },
    (value) => value.samples.pop(),
    (value) => { value.samples[1] = { ...value.samples[0] }; },
    (value) => { [value.samples[0], value.samples[1]] = [value.samples[1], value.samples[0]]; },
    (value) => { value.samples[0].fraction = 0; },
  ]) {
    const invalid = structuredClone(allocation);
    corrupt(invalid);
    assert.throws(() => validatePairedPlan(invalid));
  }
  for (const corrupt of [
    (value) => value.pop(),
    (value) => { value[1] = structuredClone(value[0]); },
    (value) => { [value[0], value[1]] = [value[1], value[0]]; },
    (value) => { value[0].source = '3'.repeat(40); },
    (value) => { value[0].spatialBlock = 2; },
    (value) => { value[0].worker.execArgv = []; },
  ]) {
    const invalid = structuredClone(raw);
    corrupt(invalid);
    assert.throws(() => validatePairedSamples(allocation, invalid));
  }
});

test('qualification shares references but rejects a green mutation or failed unchanged source', () => {
  const allocation = plan();
  const verdicts = pairedVerdicts(allocation, samples(allocation));
  assertBudgetVerdicts(verdicts, true);
  assert.equal(verdicts.candidate.randomization.p, 1);
  assert.equal(verdicts['slowdown-30-percent'].randomization.p, 1 / 256);
  assert.throws(() => assertBudgetVerdicts({ ...verdicts, 'slowdown-30-percent': verdicts.candidate }, true), /mutation passed/);
  assert.throws(() => assertBudgetVerdicts({ ...verdicts, candidate: verdicts['slowdown-30-percent'] }, true), /unchanged source failed/);
});

test('runner saves allocation before calibration and retains all 24 fake processes when unchanged fails', () => {
  const directory = mkdtempSync(join(tmpdir(), 'render-paired-unit-'));
  const original = { execFileSync: childProcess.execFileSync, spawnSync: childProcess.spawnSync };
  const candidate = join(directory, 'candidate'), reference = join(directory, 'reference');
  let workers = 0, calibration = 0;
  let based = true, dirty = false, renderer = 'unchanged runtime tree';
  childProcess.execFileSync = (command, args) => {
    assert.equal(command, 'git');
    const operation = args.slice(2);
    if (operation[0] === 'rev-parse') return args[1] === reference ? referenceSha : candidateSha;
    if (operation[0] === 'status') return dirty && args[1] === reference ? ' M src/server/renderer.ts' : '';
    if (operation[0] === 'merge-base') {
      assert.deepEqual([args[1], ...operation], [candidate, 'merge-base', '--is-ancestor', referenceSha, 'HEAD']);
      if (!based) throw new Error('git exited with status 1');
      return '';
    }
    assert.equal(operation[0], 'ls-tree');
    return args[1] === candidate ? renderer : 'unchanged runtime tree';
  };
  childProcess.spawnSync = (command, args, options) => {
    assert.equal(command, process.execPath);
    const allocation = JSON.parse(readFileSync(join(directory, 'allocation.json'), 'utf8'));
    assert.equal(allocation.samples.length, 24, 'full allocation precedes the first measurement');
    if (args.length === 1) {
      calibration++;
      assert.equal(workers, 0);
      assert.match(args[0], /render-budget-calibration\.js$/);
      return { status: 0, stdout: JSON.stringify({ execArgv: [], node: process.version, v8: process.versions.v8, calibrationMs: 2 }), stderr: '' };
    }
    assert.equal(calibration, 1);
    assert.deepEqual(args.slice(0, 3), [...MEASUREMENT_FLAGS, '--test', '--test-concurrency=1']);
    const entry = allocation.samples[workers++];
    assert.equal(options.env.LIGHTSHOW_BUDGET_SOURCE, entry.role === 'reference' ? reference : candidate);
    assert.equal(Number(options.env.LIGHTSHOW_BUDGET_BLOCK), entry.block);
    const fake = measurement(entry.role === 'candidate' ? [1300, 1300, 1300] : undefined, entry.fraction, entry.block);
    writeFileSync(options.env.LIGHTSHOW_BUDGET_OUTPUT, JSON.stringify(fake));
    return { status: 0, stdout: '', stderr: '' };
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => runPairedBudget(candidate, reference, directory, true), /unchanged source failed/);
    const report = JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8'));
    assert.equal(workers, 24);
    assert.equal(report.samples.length, 24);
    assert.ok(report.planWrittenMs <= report.defaultCalibration.startedMs);
    assert.equal(report.planFileSha256, createHash('sha256').update(readFileSync(join(directory, 'allocation.json'))).digest('hex'));
    assert.deepEqual(report.plan, JSON.parse(readFileSync(join(directory, 'allocation.json'), 'utf8')));
    assert.equal(report.verdicts.candidate.pass, false);
    assert.equal(report.verdicts['slowdown-30-percent'].pass, false);
    assert.equal(report.profileFileSha256, createHash('sha256').update(readFileSync(new URL('../helpers/render-budget-profile.json', import.meta.url))).digest('hex'));
    assert.equal(report.relativeLimit, Math.sqrt(1 + PROFILE.mutationFraction));
    assert.equal(report.reference, referenceSha);
    based = false;
    assert.throws(() => runPairedBudget(candidate, reference, directory, true), /the commit the candidate is based on/);
    based = true;
    dirty = true;
    assert.throws(() => runPairedBudget(candidate, reference, directory, true), /reference must be unmodified/);
    dirty = false;
    renderer = 'changed runtime tree';
    assert.throws(() => runPairedBudget(candidate, reference, directory, true), /unchanged renderer/);
  } finally {
    Object.assign(childProcess, original);
    syncBuiltinESMExports();
    rmSync(directory, { recursive: true, force: true });
  }
});

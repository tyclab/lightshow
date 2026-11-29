import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const PROFILE = JSON.parse(readFileSync(new URL('./render-budget-profile.json', import.meta.url), 'utf8'));
export const REFERENCE_COMMIT = PROFILE.referenceCommit;
export const MEASUREMENT_FLAGS = Object.freeze(['--no-concurrent-recompilation']);
export const PAIRS = 8;
export const SPATIAL_CASES = 82;

export function workerReceipt(execArgv = process.execArgv) {
  assert.ok(execArgv.includes(MEASUREMENT_FLAGS[0]), 'render worker requires synchronous optimization');
  return { execArgv: [...execArgv], node: process.version, v8: process.versions.v8 };
}

export function addCpuCost(base, fraction, clock = process.cpuUsage) {
  assert.ok(Number.isFinite(fraction) && fraction >= 0);
  const target = Math.ceil((base.user + base.system) * fraction);
  if (!target) return { user: 0, system: 0 };
  const start = clock();
  let extra = clock(start);
  while (extra.user + extra.system < target) extra = clock(start);
  return extra;
}

export function validateMeasurement(sample, fraction) {
  if (fraction !== undefined) assert.ok(fraction === 0 || fraction === PROFILE.mutationFraction);
  assert.equal(sample.calibrations.length, 2);
  assert.ok(sample.calibrations.every((value) => Number.isFinite(value) && value > 0));
  const bars = sample.rows.filter((row) => row.group === 'bars');
  const spatial = sample.rows.filter((row) => row.group === 'spatial');
  assert.equal(bars.length, 10);
  assert.equal(bars[0].id, 'startup');
  assert.equal(bars[0].frames, 20);
  assert.equal(bars[0].batches.length, 1);
  assert.ok(bars.slice(1).every((row) => row.frames === 80 && row.batches.length === 5));
  const block = sample.spatialBlock;
  if (block !== undefined) assert.ok(Number.isInteger(block) && block >= 1 && block <= PAIRS, 'invalid Spatial block');
  assert.equal(spatial.length, block === undefined ? SPATIAL_CASES : Math.ceil((SPATIAL_CASES - block + 1) / PAIRS));
  assert.ok(spatial.every((row) => row.frames === 36 && row.batches.length === 4));
  assert.equal(sample.rows.length, bars.length + spatial.length);
  assert.equal(new Set(sample.rows.map((row) => `${row.group}:${row.id}`)).size, sample.rows.length);
  for (const row of sample.rows) {
    for (const { base, extra } of row.batches) {
      assert.ok([base.user, base.system, extra.user, extra.system].every((value) => Number.isInteger(value) && value >= 0));
      const used = base.user + base.system, added = extra.user + extra.system;
      assert.ok(used > 0);
      if (fraction !== undefined) assert.ok(fraction === 0 ? added === 0 : added >= Math.ceil(used * fraction), 'missing real mutation or mutated control');
    }
    const total = row.batches.reduce((sum, { base, extra }) => sum + base.user + base.system + extra.user + extra.system, 0);
    assert.ok(Math.abs(row.cpu - total / 1000 / row.frames / row.batches.length) < 1e-9, `${row.id}: every batch contributes`);
  }
}

export function summarize(sample, fraction) {
  validateMeasurement(sample, fraction);
  return sample.rows.map((row) => ({ id: `${row.group}:${row.id}`, cpu: row.cpu,
    group: row.group === 'spatial' ? 'spatial' : row.id === 'startup' ? 'startup' : 'warm',
    frames: row.frames * row.batches.length,
  }));
}

export function relativeLimit(profile = PROFILE) {
  assert.equal(profile.targetMs, 8, 'the normalized frame target stays 8 ms');
  assert.equal(profile.mutationFraction, 0.3, 'qualification must add 30% CPU');
  assert.deepEqual(Object.keys(profile.anchorsMs).sort(), ['spatial', 'startup', 'warm']);
  assert.ok(Object.values(profile.anchorsMs).every((value) => Number.isFinite(value) && value > 0));
  return Math.sqrt(1 + profile.mutationFraction);
}

function groups(rows) {
  assert.equal(rows.length, 10 + SPATIAL_CASES, 'all measured cases are required');
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
  const result = {};
  for (const [group, count, frames] of [['startup', 1, 20], ['warm', 9, 400], ['spatial', SPATIAL_CASES, 144]]) {
    const selected = rows.filter((row) => row.group === group);
    assert.equal(selected.length, count);
    assert.ok(selected.every((row) => row.frames === frames && Number.isFinite(row.cpu) && row.cpu > 0));
    result[group] = { rows: selected, mean: selected.reduce((sum, row) => sum + row.cpu * row.frames, 0) / (count * frames),
      maximum: Math.max(...selected.map((row) => row.cpu)),
    };
  }
  return result;
}

export function compareMeasurements(before, candidate, after, profile = PROFILE) {
  const ratioLimit = relativeLimit(profile);
  const first = groups(before), last = groups(after), measured = groups(candidate);
  const ids = (rows) => rows.map((row) => row.id).sort();
  assert.deepEqual(ids(candidate), ids(before), 'reference and candidate cases must match');
  assert.deepEqual(ids(after), ids(before), 'both references must measure the same cases');
  const lastById = new Map(after.map((row) => [row.id, row]));
  const controls = groups(before.map((row) => ({ ...row, cpu: (row.cpu + lastById.get(row.id).cpu) / 2 })));
  const result = { pass: true, groups: {}, failures: [] };
  for (const group of Object.keys(controls)) {
    const control = controls[group], current = measured[group];
    const referenceBeforeMean = first[group].mean, referenceAfterMean = last[group].mean;
    const referenceSpread = Math.max(referenceBeforeMean, referenceAfterMean) / Math.min(referenceBeforeMean, referenceAfterMean);
    const statistic = group === 'spatial' ? control.maximum : control.mean;
    const scale = Math.max(1, statistic / profile.anchorsMs[group]);
    const budgetMs = profile.targetMs * scale;
    const ratio = current.mean / control.mean;
    result.groups[group] = { scale, budgetMs, referenceMean: control.mean, referenceBeforeMean, referenceAfterMean,
      candidateMean: current.mean, ratio, ratioLimit, referenceSpread,
    };
    for (const row of current.rows) {
      if (row.cpu >= budgetMs) result.failures.push({ kind: 'frame-budget', group, id: row.id, cpu: row.cpu, budgetMs });
    }
    if (ratio > ratioLimit) result.failures.push({ kind: 'relative-cost', group, ratio, limit: ratioLimit });
  }
  result.pass = result.failures.length === 0;
  return result;
}

export function assertBudgetVerdicts(verdicts, qualification) {
  assert.ok(verdicts.candidate.pass, qualification
    ? 'unchanged source failed qualification; preserve evidence without retry or refitting'
    : 'render cost exceeds the normalized 8 ms target or fixed relative limit; see report.json');
  if (qualification) {
    const mutation = verdicts['slowdown-30-percent'];
    assert.ok(!mutation.pass && mutation.failures.some(({ kind }) => kind === 'frame-budget' || kind === 'relative-cost'),
      '30% mutation passed or lacks a measured cost failure; qualification failed');
  }
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const PROFILE = JSON.parse(readFileSync(new URL('./render-budget-profile.json', import.meta.url), 'utf8'));
export const MEASUREMENT_FLAGS = Object.freeze(['--no-concurrent-recompilation']);
export const PAIRS = 8;

// A case keeps its block when other presets are added, removed or renamed, so both sources measure it in the same pair.
export function spatialBlockOf(id) {
  return createHash('sha256').update(id).digest().readUInt32BE(0) % PAIRS + 1;
}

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
  const block = sample.spatialBlock, cases = sample.spatialCases;
  if (block !== undefined) assert.ok(Number.isInteger(block) && block >= 1 && block <= PAIRS, 'invalid Spatial block');
  assert.ok(Array.isArray(cases) && cases.length > 0 && cases.every((id) => typeof id === 'string'), 'the source lists its Spatial cases');
  assert.deepEqual(spatial.map((row) => row.id), block === undefined ? cases : cases.filter((id) => spatialBlockOf(id) === block),
    'every Spatial case of the block is measured');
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

function validateProfile(profile) {
  assert.equal(profile.targetMs, 8, 'the normalized frame target stays 8 ms');
  assert.equal(profile.mutationFraction, 0.3, 'qualification must add 30% CPU');
  assert.deepEqual(Object.keys(profile.anchorsMs).sort(), ['spatial', 'startup', 'warm']);
  assert.ok(Object.values(profile.anchorsMs).every((value) => Number.isFinite(value) && value > 0));
}

export function relativeLimit(profile = PROFILE) {
  validateProfile(profile);
  return Math.sqrt(1 + profile.mutationFraction);
}

function groups(rows) {
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
  const result = {};
  for (const [group, count, frames] of [['startup', 1, 20], ['warm', 9, 400], ['spatial', 0, 144]]) {
    const selected = rows.filter((row) => row.group === group);
    if (count) assert.equal(selected.length, count, 'all bar cases are required');
    else assert.ok(selected.length > 0, 'Spatial cases are required');
    assert.ok(selected.every((row) => row.frames === frames && Number.isFinite(row.cpu) && row.cpu > 0));
    result[group] = { rows: selected, mean: selected.reduce((sum, row) => sum + row.cpu * row.frames, 0) / (selected.length * frames),
      maximum: Math.max(...selected.map((row) => row.cpu)),
    };
  }
  return result;
}

// Every candidate case, also one the reference lacks, against 8 ms scaled by the reference's machine reading.
export function compareMeasurements(reference, candidate, profile = PROFILE) {
  validateProfile(profile);
  const controls = groups(reference), measured = groups(candidate);
  const result = { pass: true, groups: {}, failures: [] };
  for (const group of Object.keys(controls)) {
    const control = controls[group], current = measured[group];
    const statistic = group === 'spatial' ? control.maximum : control.mean;
    const scale = Math.max(1, statistic / profile.anchorsMs[group]);
    const budgetMs = profile.targetMs * scale;
    result.groups[group] = { scale, budgetMs, referenceMean: control.mean, candidateMean: current.mean };
    for (const row of current.rows) {
      if (row.cpu >= budgetMs) result.failures.push({ kind: 'frame-budget', group, id: row.id, cpu: row.cpu, budgetMs });
    }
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

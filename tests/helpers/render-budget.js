import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const PROFILE = JSON.parse(readFileSync(new URL('./render-budget-profile.json', import.meta.url), 'utf8'));
export const REFERENCE_COMMIT = PROFILE.referenceCommit;

export function addCpuCost(base, fraction, clock = process.cpuUsage) {
  assert.ok(Number.isFinite(fraction) && fraction >= 0);
  const target = Math.ceil((base.user + base.system) * fraction);
  if (!target) return { user: 0, system: 0 };
  const start = clock();
  let extra = clock(start);
  while (extra.user + extra.system < target) extra = clock(start);
  return extra;
}

export function validateMeasurement(sample) {
  assert.equal(sample.calibrations.length, 2);
  assert.ok(sample.calibrations.every((value) => Number.isFinite(value) && value > 0));
  const bars = sample.rows.filter((row) => row.group === 'bars');
  const spatial = sample.rows.filter((row) => row.group === 'spatial');
  assert.equal(bars.length, 10);
  assert.equal(bars[0].id, 'startup');
  assert.equal(bars[0].frames, 20);
  assert.equal(bars[0].batches.length, 1);
  assert.ok(bars.slice(1).every((row) => row.frames === 80 && row.batches.length === 5));
  assert.equal(spatial.length, 82);
  assert.ok(spatial.every((row) => row.frames === 36 && row.batches.length === 4));
  assert.equal(new Set(sample.rows.map((row) => `${row.group}:${row.id}`)).size, 92);
  for (const row of sample.rows) {
    const total = row.batches.reduce((sum, { base, extra }) => sum + base.user + base.system + extra.user + extra.system, 0);
    assert.ok(Math.abs(row.cpu - total / 1000 / row.frames / row.batches.length) < 1e-9, `${row.id}: every batch contributes`);
  }
}

export function summarize(sample) {
  validateMeasurement(sample);
  return sample.rows.map((row) => ({ id: `${row.group}:${row.id}`, cpu: row.cpu,
    group: row.group === 'spatial' ? 'spatial' : row.id === 'startup' ? 'startup' : 'warm',
    frames: row.frames * row.batches.length,
  }));
}

export function noiseLimits(profile = PROFILE) {
  assert.equal(profile.targetMs, 8, 'the normalized frame target stays 8 ms');
  assert.equal(profile.mutationFraction, 0.3, 'qualification must add 30% CPU');
  assert.deepEqual(Object.keys(profile.anchorsMs).sort(), ['spatial', 'startup', 'warm']);
  assert.ok(Object.values(profile.anchorsMs).every((value) => Number.isFinite(value) && value > 0));
  assert.ok(profile.controls.length > 0, 'reference observations are required');
  const limits = Object.fromEntries(Object.keys(profile.anchorsMs).map((group) => [group,
    Math.max(...profile.controls.map(({ means }) => {
      const values = means[group];
      assert.ok(values.length >= 2 && values.every((value) => Number.isFinite(value) && value > 0));
      return Math.max(...values) / Math.min(...values);
    })),
  ]));
  assert.ok(Object.values(limits).some((limit) => limit ** 2 < 1 + profile.mutationFraction),
    'reference noise overlaps the global 30% mutation in every group; profile cannot qualify the gate');
  return limits;
}

function groups(rows) {
  assert.equal(rows.length, 92, 'all measured cases are required');
  assert.equal(new Set(rows.map((row) => row.id)).size, 92);
  const result = {};
  for (const [group, count, frames] of [['startup', 1, 20], ['warm', 9, 400], ['spatial', 82, 144]]) {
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
  const limits = noiseLimits(profile);
  const first = groups(before), last = groups(after), measured = groups(candidate);
  const ids = (rows) => rows.map((row) => row.id).sort();
  assert.deepEqual(ids(candidate), ids(before), 'reference and candidate cases must match');
  assert.deepEqual(ids(after), ids(before), 'both references must measure the same cases');
  const lastById = new Map(after.map((row) => [row.id, row]));
  const controls = groups(before.map((row) => ({ ...row, cpu: (row.cpu + lastById.get(row.id).cpu) / 2 })));
  const result = { pass: true, separationEstablished: false, groups: {}, failures: [] };
  for (const group of Object.keys(controls)) {
    const control = controls[group], current = measured[group];
    const referenceBeforeMean = first[group].mean, referenceAfterMean = last[group].mean;
    const referenceSpread = Math.max(referenceBeforeMean, referenceAfterMean) / Math.min(referenceBeforeMean, referenceAfterMean);
    const effectiveLimit = Math.max(limits[group], referenceSpread);
    const statistic = group === 'spatial' ? control.maximum : control.mean;
    const scale = Math.max(1, statistic / profile.anchorsMs[group]);
    const budgetMs = profile.targetMs * scale;
    const ratio = current.mean / control.mean;
    result.groups[group] = { scale, budgetMs, referenceMean: control.mean, referenceBeforeMean, referenceAfterMean,
      candidateMean: current.mean, ratio, profileLimit: limits[group], referenceSpread, noiseLimit: effectiveLimit,
      separatesGlobalMutation: effectiveLimit ** 2 < 1 + profile.mutationFraction,
    };
    for (const row of current.rows) {
      if (row.cpu >= budgetMs) result.failures.push({ kind: 'frame-budget', group, id: row.id, cpu: row.cpu, budgetMs });
    }
    if (ratio > effectiveLimit) result.failures.push({ kind: 'reference-envelope', group, ratio, limit: effectiveLimit });
  }
  result.separationEstablished = Object.values(result.groups).some((group) => group.separatesGlobalMutation);
  if (!result.separationEstablished) result.failures.push({ kind: 'reference-uncertainty',
    message: 'this bracket cannot separate the global 30% mutation over the observed reference variation',
  });
  result.pass = result.failures.length === 0;
  return result;
}

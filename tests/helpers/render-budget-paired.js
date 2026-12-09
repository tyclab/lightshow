import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { compareMeasurements, PAIRS, PROFILE, relativeLimit, summarize, validateMeasurement, workerReceipt } from './render-budget.js';

export { PAIRS };
export const RELATIVE_ALPHA = 0.005;
const GROUPS = ['startup', 'warm', 'spatial'];
const MUTATION = 'slowdown-30-percent';
const ORDERS = [['reference', 'candidate', MUTATION], ['reference', MUTATION, 'candidate'],
  ['candidate', 'reference', MUTATION], ['candidate', MUTATION, 'reference'],
  [MUTATION, 'reference', 'candidate'], [MUTATION, 'candidate', 'reference']];

export function createPairedPlan(reference, candidate, qualification, choose = randomInt) {
  const orders = qualification ? ORDERS : [['reference', 'candidate'], ['candidate', 'reference']];
  const plan = { version: 2, reference, candidate, qualification, blocks: PAIRS, alpha: RELATIVE_ALPHA, samples: [] };
  for (let block = 1; block <= PAIRS; block++) {
    const choice = choose(orders.length);
    assert.ok(Number.isInteger(choice) && choice >= 0 && choice < orders.length);
    for (const role of orders[choice]) plan.samples.push({ index: plan.samples.length, block, role,
      label: `block-${String(block).padStart(2, '0')}-${role}`,
      source: role === 'reference' ? reference : candidate, fraction: role === MUTATION ? PROFILE.mutationFraction : 0 });
  }
  validatePairedPlan(plan);
  return plan;
}

export function validatePairedPlan(plan) {
  assert.equal(plan.version, 2);
  assert.equal(plan.blocks, PAIRS, 'eight process pairs are required for the declared probability resolution');
  assert.equal(plan.alpha, RELATIVE_ALPHA);
  assert.equal(typeof plan.qualification, 'boolean');
  assert.ok([plan.reference, plan.candidate].every((sha) => /^[0-9a-f]{40}$/.test(sha)));
  const roles = plan.qualification ? ORDERS[0] : ['reference', 'candidate'];
  assert.equal(plan.samples.length, PAIRS * roles.length, 'allocation must be complete');
  for (let block = 1; block <= PAIRS; block++) {
    const entries = plan.samples.slice((block - 1) * roles.length, block * roles.length);
    assert.deepEqual(entries.map(({ role }) => role).sort(), [...roles].sort(), 'one sample of each source per block');
    for (const [slot, sample] of entries.entries()) {
      assert.equal(sample.index, (block - 1) * roles.length + slot, 'allocation order changed');
      assert.equal(sample.block, block);
      assert.equal(sample.label, `block-${String(block).padStart(2, '0')}-${sample.role}`);
      assert.equal(sample.source, sample.role === 'reference' ? plan.reference : plan.candidate);
      assert.equal(sample.fraction, sample.role === MUTATION ? PROFILE.mutationFraction : 0);
    }
  }
}

export function validatePairedSamples(plan, samples) {
  validatePairedPlan(plan);
  assert.equal(samples.length, plan.samples.length, 'every allocated process is required');
  for (const [index, expected] of plan.samples.entries()) {
    const sample = samples[index];
    for (const key of Object.keys(expected)) assert.equal(sample[key], expected[key], `sample ${index}: ${key} differs from allocation`);
    assert.equal(sample.spatialBlock, expected.block, 'worker Spatial block differs from allocation');
    assert.deepEqual(sample.worker, workerReceipt(sample.worker.execArgv));
    validateMeasurement(sample, expected.fraction);
  }
}

function rowCpu(row) {
  return row.batches.reduce((total, { base, extra }) => {
    const values = [base.user, base.system, extra.user, extra.system];
    assert.ok(values.every(Number.isSafeInteger), 'CPU microseconds must be exact integers');
    return total + values.reduce((sum, value) => sum + BigInt(value), 0n);
  }, 0n);
}

function sumVectors(vectors) {
  return vectors.reduce((sum, vector) => sum.map((value, group) => value + vector[group]), [0n, 0n, 0n]);
}

function maximumRatio(candidate, reference) {
  return candidate.reduce((maximum, numerator, group) => {
    const denominator = reference[group];
    return numerator * maximum.denominator > maximum.numerator * denominator ? { numerator, denominator } : maximum;
  }, { numerator: 0n, denominator: 1n });
}

// The relative check compares only cases both sources measure; a case one side lacks meets the 8 ms target alone.
// A group in which the sources share no case has no ratio: that is a failure of its own kind, never a pass.
export function comparePairedMeasurements(pairs, profile = PROFILE) {
  assert.equal(pairs.length, PAIRS, 'eight complete process pairs are required');
  const roles = ['reference', 'candidate'];
  const sampleFraction = pairs[0].candidate.fraction;
  assert.ok(sampleFraction === 0 || sampleFraction === PROFILE.mutationFraction);
  const cases = Object.fromEntries(roles.map((role) => [role, pairs[0][role].spatialCases]));
  const shared = new Set(cases.reference.filter((id) => cases.candidate.includes(id)).map((id) => `spatial:${id}`));
  const compared = (id) => !id.startsWith('spatial:') || shared.has(id);
  const totals = { reference: new Map(), candidate: new Map() };
  const vectors = pairs.map((pair, blockIndex) => {
    assert.equal(pair.reference.fraction, 0, 'reference must be unchanged');
    assert.equal(pair.candidate.fraction, sampleFraction);
    const measured = {};
    for (const role of roles) {
      assert.equal(pair[role].spatialBlock, blockIndex + 1, 'measurement belongs to a different Spatial block');
      assert.deepEqual(pair[role].spatialCases, cases[role], 'a source changed its Spatial cases between processes');
      measured[role] = summarize(pair[role], role === 'reference' ? 0 : sampleFraction);
    }
    const ids = (role) => measured[role].map(({ id }) => id).filter(compared);
    assert.deepEqual(ids('candidate'), ids('reference'), 'paired cases differ');
    const vector = { reference: [0n, 0n, 0n], candidate: [0n, 0n, 0n] };
    for (const role of roles) {
      for (const [index, row] of measured[role].entries()) {
        const cpu = rowCpu(pair[role].rows[index]);
        if (compared(row.id)) vector[role][GROUPS.indexOf(row.group)] += cpu;
        const total = totals[role].get(row.id) ?? { row, cpu: 0n, samples: 0 };
        total.cpu += cpu;
        total.samples++;
        totals[role].set(row.id, total);
      }
    }
    return vector;
  });
  const pooled = (role) => Array.from(totals[role].values(), ({ row, cpu, samples }) => {
    assert.equal(samples, PAIRS, `${row.id} is measured in every pair`);
    return { ...row, cpu: Number(cpu) / samples / row.frames / 1000 };
  });
  const result = compareMeasurements(pooled('reference'), pooled('candidate'), profile);
  result.cases = { added: cases.candidate.filter((id) => !shared.has(`spatial:${id}`)),
    removed: cases.reference.filter((id) => !shared.has(`spatial:${id}`)) };
  const ratioLimit = relativeLimit(profile);
  const referenceTotals = sumVectors(vectors.map((pair) => pair.reference));
  const candidateTotals = sumVectors(vectors.map((pair) => pair.candidate));
  const observed = maximumRatio(candidateTotals, referenceTotals);
  const assignments = 2 ** PAIRS;
  let extremeCount = 0;
  for (let mask = 0; mask < assignments; mask++) {
    const swappedReference = [], swappedCandidate = [];
    for (const [index, pair] of vectors.entries()) {
      swappedReference.push(mask & (1 << index) ? pair.candidate : pair.reference);
      swappedCandidate.push(mask & (1 << index) ? pair.reference : pair.candidate);
    }
    const permuted = maximumRatio(sumVectors(swappedCandidate), sumVectors(swappedReference));
    if (permuted.numerator * observed.denominator >= observed.numerator * permuted.denominator) extremeCount++;
  }
  const p = extremeCount / assignments;
  result.randomization = { pairs: PAIRS, assignments, extremeCount, p, alpha: RELATIVE_ALPHA,
    statistic: 'maximum pooled group CPU ratio',
    maximumRatio: { numerator: observed.numerator.toString(), denominator: observed.denominator.toString() } };
  for (const [index, group] of GROUPS.entries()) {
    const control = referenceTotals[index], current = candidateTotals[index];
    const values = result.groups[group];
    values.referenceCpuUs = control.toString();
    values.candidateCpuUs = current.toString();
    values.ratio = control === 0n ? null : Number(current) / Number(control);
    values.ratioLimit = ratioLimit;
    if (control === 0n) {
      result.failures.push({ kind: 'not-compared', group, reason: 'no case is measured by both sources' });
    } else if (10n * current * current > 13n * control * control && p <= RELATIVE_ALPHA) {
      result.failures.push({ kind: 'relative-cost', group, ratio: values.ratio, limit: ratioLimit, p, alpha: RELATIVE_ALPHA });
    }
  }
  result.pass = result.failures.length === 0;
  return result;
}

export function pairedVerdicts(plan, samples) {
  validatePairedSamples(plan, samples);
  const verdicts = {};
  for (const role of plan.qualification ? ['candidate', MUTATION] : ['candidate']) {
    const pairs = Array.from({ length: PAIRS }, (_, index) => ({
      reference: samples.find((sample) => sample.block === index + 1 && sample.role === 'reference'),
      candidate: samples.find((sample) => sample.block === index + 1 && sample.role === role),
    }));
    verdicts[role] = comparePairedMeasurements(pairs);
  }
  return verdicts;
}

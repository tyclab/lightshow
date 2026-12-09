import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBudgetVerdicts, MEASUREMENT_FLAGS, relativeLimit, PROFILE, summarize,
  validateMeasurement, workerReceipt } from './render-budget.js';
import { createPairedPlan, pairedVerdicts } from './render-budget-paired.js';

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
}

export function assertCleanRuntime(directory) {
  assert.equal(git(directory, 'status', '--porcelain', '--untracked-files=no', '--',
    'src', 'package.json', 'package-lock.json', 'tests/helpers/runtime-rig.js'), '',
  'qualification runtime must match its committed tree');
}

function createBudgetReport(candidate, reference, destination, qualification) {
  assert.ok(reference, 'set LIGHTSHOW_RENDER_REFERENCE to a checkout of the commit the candidate is based on; see README');
  reference = resolve(reference);
  assert.notEqual(reference, resolve(candidate), 'reference must be a separate immutable checkout');
  const referenceCommit = git(reference, 'rev-parse', 'HEAD');
  assert.equal(git(reference, 'status', '--porcelain', '--untracked-files=no'), '', 'reference must be unmodified');
  assert.doesNotThrow(() => git(candidate, 'merge-base', '--is-ancestor', referenceCommit, 'HEAD'),
    'reference must be the commit the candidate is based on');
  const runtimeTree = (root) => git(root, 'ls-tree', '-r', 'HEAD', '--', 'src', 'package.json', 'package-lock.json', 'tests/helpers/runtime-rig.js');
  if (qualification) {
    assertCleanRuntime(candidate);
    assert.equal(runtimeTree(candidate), runtimeTree(reference), 'qualification requires unchanged renderer/dependencies');
  }
  mkdirSync(destination, { recursive: true });
  return {
    purpose: qualification ? 'fresh unchanged and real 30% mutation qualification' : 'required render budget',
    reference: referenceCommit, candidate: git(candidate, 'rev-parse', 'HEAD'),
    referenceTreeSha256: createHash('sha256').update(runtimeTree(reference)).digest('hex'),
    candidateTreeSha256: createHash('sha256').update(runtimeTree(candidate)).digest('hex'),
    profileSha256: createHash('sha256').update(JSON.stringify(PROFILE)).digest('hex'),
    profileFileSha256: createHash('sha256').update(readFileSync(new URL('./render-budget-profile.json', import.meta.url))).digest('hex'),
    relativeLimit: relativeLimit(), measurementFlags: MEASUREMENT_FLAGS,
    node: process.version, v8: process.versions.v8, platform: process.platform, architecture: process.arch, kernel: release(),
    cpuModels: [...new Set(cpus().map((cpu) => cpu.model))], logicalCpus: cpus().length,
    runnerImage: { os: process.env.ImageOS ?? null, version: process.env.ImageVersion ?? null }, samples: [], verdicts: {},
  };
}

function measureBudgetSample(root, destination, { label, fraction, block }) {
  mkdirSync(destination, { recursive: true });
  const output = join(destination, `${label}.json`), startedMs = performance.now();
  const environment = { ...process.env, LIGHTSHOW_BUDGET_SOURCE: root, LIGHTSHOW_BUDGET_OUTPUT: output,
    LIGHTSHOW_BUDGET_MUTATION: String(fraction), LIGHTSHOW_BUDGET_BLOCK: String(block) };
  delete environment.NODE_TEST_CONTEXT;
  const launchArgv = [...MEASUREMENT_FLAGS, '--test', '--test-concurrency=1', fileURLToPath(new URL('./render-budget-worker.js', import.meta.url))];
  const result = spawnSync(process.execPath, launchArgv, {
    cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: environment,
  });
  const finishedMs = performance.now();
  writeFileSync(join(destination, `${label}.log`), `${result.stdout ?? ''}${result.stderr ?? ''}`);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${label}: workload/visibility assertion failed; see ${label}.log`);
  const measurement = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(measurement.spatialBlock, block, 'worker measured the wrong Spatial block');
  assert.deepEqual(measurement.worker, workerReceipt(measurement.worker.execArgv), 'worker runtime receipt differs');
  validateMeasurement(measurement, fraction);
  const rows = summarize(measurement);
  console.log(`[budget] ${label}: ${rows.length} cases; synchronous-VM arithmetic diagnostic ${measurement.calibrations.map((value) => value.toFixed(3)).join('/')} ms`);
  return { label, launchArgv, source: git(root, 'rev-parse', 'HEAD'), fraction, startedMs, finishedMs,
    elapsedMs: finishedMs - startedMs, ...measurement };
}

function measureDefaultCalibration(destination) {
  const launchArgv = [fileURLToPath(new URL('./render-budget-calibration.js', import.meta.url))];
  const startedMs = performance.now();
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, launchArgv, { encoding: 'utf8', env: environment });
  const finishedMs = performance.now();
  writeFileSync(join(destination, 'default-calibration.log'), `${result.stdout ?? ''}${result.stderr ?? ''}`);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'default-VM arithmetic diagnostic failed');
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt.execArgv, []);
  assert.equal(receipt.node, process.version);
  assert.equal(receipt.v8, process.versions.v8);
  assert.ok(Number.isFinite(receipt.calibrationMs) && receipt.calibrationMs > 0);
  writeFileSync(join(destination, 'default-calibration.json'), JSON.stringify(receipt, null, 2) + '\n');
  return { ...receipt, launchArgv, startedMs, finishedMs, elapsedMs: finishedMs - startedMs };
}

export function runPairedBudget(candidate, reference, destination, qualification = false) {
  const report = createBudgetReport(candidate, reference, destination, qualification);
  report.design = 'randomized-process-pairs-v2';
  report.startedMs = performance.now();
  try {
    report.plan = createPairedPlan(report.reference, report.candidate, qualification);
    const allocation = JSON.stringify(report.plan, null, 2) + '\n';
    writeFileSync(join(destination, 'allocation.json'), allocation);
    report.planFileSha256 = createHash('sha256').update(allocation).digest('hex');
    report.planWrittenMs = performance.now();
    report.defaultCalibration = measureDefaultCalibration(destination);
    for (const entry of report.plan.samples) {
      const root = entry.role === 'reference' ? resolve(reference) : candidate;
      const sample = measureBudgetSample(root, destination, entry);
      assert.equal(sample.source, entry.source, 'measured source changed during the run');
      report.samples.push({ ...entry, ...sample });
    }
    if (qualification) {
      assertCleanRuntime(candidate);
      assertCleanRuntime(reference);
    }
    report.verdicts = pairedVerdicts(report.plan, report.samples);
    for (const [role, verdict] of Object.entries(report.verdicts)) {
      console.log(`[budget] ${role}: ${verdict.pass ? 'PASS' : 'FAIL'}; exact paired p=${verdict.randomization.extremeCount}/${verdict.randomization.assignments}; ${JSON.stringify(verdict.failures)}`);
    }
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    report.finishedMs = performance.now();
    report.elapsedMs = report.finishedMs - report.startedMs;
    writeFileSync(join(destination, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  assertBudgetVerdicts(report.verdicts, qualification);
  return report;
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareMeasurements, noiseLimits, PROFILE, REFERENCE_COMMIT, summarize } from './render-budget.js';
import { vmFlags, workerReceipt } from './render-budget-vm.js';

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
}

export function assertCleanRuntime(directory) {
  assert.equal(git(directory, 'status', '--porcelain', '--untracked-files=no', '--',
    'src', 'package.json', 'package-lock.json', 'tests/helpers/runtime-rig.js'), '',
  'qualification runtime must match its committed tree');
}

export function createBudgetReport(candidate, reference, destination, qualification) {
  assert.ok(reference, 'set LIGHTSHOW_RENDER_REFERENCE to the pinned checkout; see README');
  reference = resolve(reference);
  assert.notEqual(reference, resolve(candidate), 'reference must be a separate immutable checkout');
  assert.equal(git(reference, 'rev-parse', 'HEAD'), REFERENCE_COMMIT);
  assert.equal(git(reference, 'status', '--porcelain', '--untracked-files=no'), '', 'reference must be unmodified');
  const runtimeTree = (root) => git(root, 'ls-tree', '-r', 'HEAD', '--', 'src', 'package.json', 'package-lock.json', 'tests/helpers/runtime-rig.js');
  if (qualification) {
    assertCleanRuntime(candidate);
    assert.equal(runtimeTree(candidate), runtimeTree(reference), 'qualification requires unchanged renderer/dependencies');
  }
  const limits = noiseLimits();
  mkdirSync(destination, { recursive: true });
  return {
    purpose: qualification ? 'fresh unchanged and real 30% mutation qualification' : 'required render budget',
    reference: REFERENCE_COMMIT, candidate: git(candidate, 'rev-parse', 'HEAD'),
    referenceTreeSha256: createHash('sha256').update(runtimeTree(reference)).digest('hex'),
    candidateTreeSha256: createHash('sha256').update(runtimeTree(candidate)).digest('hex'),
    profileSha256: createHash('sha256').update(JSON.stringify(PROFILE)).digest('hex'),
    profileFileSha256: createHash('sha256').update(readFileSync(new URL('./render-budget-profile.json', import.meta.url))).digest('hex'),
    noiseLimits: limits, node: process.version, v8: process.versions.v8, platform: process.platform, architecture: process.arch, kernel: release(),
    cpuModels: [...new Set(cpus().map((cpu) => cpu.model))], logicalCpus: cpus().length,
    runnerImage: { os: process.env.ImageOS ?? null, version: process.env.ImageVersion ?? null }, samples: [], verdicts: {},
  };
}

export function measureBudgetSample(root, destination, label, fraction, mode = 'default') {
  const flags = vmFlags(mode);
  mkdirSync(destination, { recursive: true });
  const output = join(destination, `${label}.json`), startedMs = performance.now();
  const environment = { ...process.env, LIGHTSHOW_BUDGET_SOURCE: root, LIGHTSHOW_BUDGET_OUTPUT: output,
    LIGHTSHOW_BUDGET_MUTATION: String(fraction), LIGHTSHOW_BUDGET_MODE: mode };
  delete environment.NODE_TEST_CONTEXT;
  const launchArgv = [...flags, '--test', '--test-concurrency=1', fileURLToPath(new URL('./render-budget-worker.js', import.meta.url))];
  const result = spawnSync(process.execPath, launchArgv, {
    cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: environment,
  });
  const finishedMs = performance.now();
  writeFileSync(join(destination, `${label}.log`), `${result.stdout ?? ''}${result.stderr ?? ''}`);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${label}: workload/visibility assertion failed; see ${label}.log`);
  const measurement = JSON.parse(readFileSync(output, 'utf8'));
  assert.deepEqual(measurement.worker, workerReceipt(mode, measurement.worker.execArgv), 'worker runtime receipt differs');
  const rows = summarize(measurement);
  console.log(`[budget] ${mode} ${label}: ${rows.length} cases; arithmetic diagnostic ${measurement.calibrations.map((value) => value.toFixed(3)).join('/')} ms`);
  return { label, mode, launchArgv, source: git(root, 'rev-parse', 'HEAD'), fraction, startedMs, finishedMs,
    elapsedMs: finishedMs - startedMs, ...measurement };
}

export function runBudget(candidate, reference, destination, qualification = false) {
  const report = createBudgetReport(candidate, reference, destination, qualification);
  reference = resolve(reference);
  const sequence = [['reference-before', reference, 0], ['candidate', candidate, 0], ['reference-middle', reference, 0]];
  if (qualification) sequence.push(['slowdown-30-percent', candidate, PROFILE.mutationFraction], ['reference-after', reference, 0]);
  const started = Date.now();
  try {
    for (const [label, root, fraction] of sequence) {
      report.samples.push(measureBudgetSample(root, destination, label, fraction));
      if (label === 'reference-middle' || label === 'reference-after') {
        const bracket = report.samples.slice(-3);
        const candidateLabel = bracket[1].label;
        const verdict = compareMeasurements(...bracket.map(summarize));
        report.verdicts[candidateLabel] = verdict;
        for (const [group, values] of Object.entries(verdict.groups)) {
          console.log(`[budget] ${candidateLabel} ${group}: budget ${values.budgetMs.toFixed(3)} ms = 8 × ${values.scale.toFixed(4)}; relative ${values.ratio.toFixed(4)} ≤ E ${values.noiseLimit.toFixed(4)} (profile L ${values.profileLimit.toFixed(4)}, bracket S ${values.referenceSpread.toFixed(4)}); separates30 ${values.separatesGlobalMutation}`);
        }
        console.log(`[budget] ${candidateLabel}: ${verdict.pass ? 'PASS' : 'FAIL'}; separation ${verdict.separationEstablished}; ${JSON.stringify(verdict.failures)}`);
      }
    }
  } finally {
    report.elapsedMs = Date.now() - started;
    writeFileSync(join(destination, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  assert.ok(report.verdicts.candidate.pass, qualification
    ? 'unchanged source failed the frozen gate; qualification failed, preserve evidence without retry or refitting'
    : 'render cost exceeds the normalized 8 ms target or empirical reference envelope; see report.json');
  if (qualification) {
    assert.ok(report.verdicts['slowdown-30-percent'].separationEstablished,
      'mutation bracket is inconclusive; observed reference uncertainty cannot establish 30% sensitivity');
    assert.ok(!report.verdicts['slowdown-30-percent'].pass,
      '30% mutation passed: observed noise/sensitivity gap; qualification failed, do not widen the envelope');
  }
  return report;
}

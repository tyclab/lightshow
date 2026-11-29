import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareMeasurements, PROFILE, summarize } from './render-budget.js';
import { assertCleanRuntime, createBudgetReport, measureBudgetSample } from './render-budget-runner.js';
import { vmFlags, workerReceipt } from './render-budget-vm.js';

export function runVmSequence(report, measure, major) {
  assert.ok(major === 24 || major === 26, 'VM pilot covers Node 24 and 26');
  report.modeOrder = major === 24 ? ['default', 'synchronous'] : ['synchronous', 'default'];
  report.modes = Object.fromEntries(report.modeOrder.map((mode) => [mode, { flags: vmFlags(mode), verdicts: {} }]));
  const phases = [
    ['reference-before', 'reference', 0], ['candidate', 'candidate', 0], ['reference-middle', 'reference', 0],
    ['slowdown-30-percent', 'candidate', PROFILE.mutationFraction], ['reference-after', 'reference', 0],
  ];
  for (const [label, role, fraction] of phases) {
    for (const mode of report.modeOrder) {
      const sample = measure({ label, role, fraction, mode });
      report.samples.push(sample);
      assert.equal(sample.label, label);
      assert.equal(sample.mode, mode);
      assert.equal(sample.source, report[role]);
      assert.equal(sample.fraction, fraction);
      assert.deepEqual(sample.worker, workerReceipt(mode, sample.worker.execArgv));
      summarize(sample);
      for (const row of sample.rows) {
        for (const { base, extra } of row.batches) {
          const used = base.user + base.system, added = extra.user + extra.system;
          assert.ok(used > 0 && (fraction === 0 ? added === 0 : added >= Math.ceil(used * fraction)), 'missing real mutation or mutated control');
        }
      }
      if (label === 'reference-middle' || label === 'reference-after') {
        const bracket = report.samples.filter((entry) => entry.mode === mode).slice(-3);
        report.modes[mode].verdicts[bracket[1].label] = compareMeasurements(...bracket.map(summarize));
      }
    }
  }
  report.experimentPassed = vmExperimentPassed(report);
}

export function vmExperimentPassed(report) {
  const { candidate, 'slowdown-30-percent': mutation } = report.modes.synchronous.verdicts;
  return candidate.pass && candidate.separationEstablished && mutation.separationEstablished && !mutation.pass &&
    mutation.failures.some(({ kind }) => kind === 'frame-budget' || kind === 'reference-envelope');
}

export function runVmPilot(candidate, reference, destination) {
  assert.ok(!process.env.NODE_OPTIONS && !process.env.NODE_V8_COVERAGE, 'VM pilot requires default runtime options without coverage');
  const report = createBudgetReport(candidate, reference, destination, true);
  report.purpose = 'paired compiler scheduling measurement pilot';
  report.startedMs = performance.now();
  try {
    runVmSequence(report, ({ label, role, fraction, mode }) =>
      measureBudgetSample(role === 'reference' ? reference : candidate, join(destination, mode), label, fraction, mode),
    Number(process.versions.node.split('.')[0]));
    assertCleanRuntime(candidate);
    assertCleanRuntime(reference);
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    report.finishedMs = performance.now();
    report.elapsedMs = report.finishedMs - report.startedMs;
    writeFileSync(join(destination, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify({ experimentPassed: report.experimentPassed, modes: report.modes }, null, 2));
  assert.ok(report.experimentPassed, 'synchronous pilot failed; preserve all evidence without retry or refitting');
  return report;
}

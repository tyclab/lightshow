import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REFERENCE_COMMIT = '4290d5138843bcd845ca294d312da04001763b57';
const BENCHMARK = 'tests/performance/render-budget.bench.js';

export function addCpuCost(base, fraction, clock = process.cpuUsage) {
  assert.ok(Number.isFinite(fraction) && fraction >= 0);
  const target = Math.ceil((base.user + base.system) * fraction);
  if (!target) return { user: 0, system: 0 };
  const start = clock();
  let extra = clock(start);
  while (extra.user + extra.system < target) extra = clock(start);
  return extra;
}

function replaceExactly(source, pattern, replacement, count = 1) {
  let found = 0;
  const output = source.replace(pattern, (...args) => {
    found++;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  assert.equal(found, count, `benchmark instrumentation: ${pattern}`);
  return output;
}

// Instrument a disposable copy; normal performance assertions and CI stay unchanged.
export function instrumentBenchmark(source, output, fraction, helperUrl) {
  let text = replaceExactly(source, /const calibration = calibrate\(\);/g,
    'const calibration = calibrate(); __pilot.calibrations.push(calibration);', 2);
  text = replaceExactly(text, /const used = process\.cpuUsage\(cpu0\);\n(\s+)cpu \+=/g, (_, indent) =>
    `const used = process.cpuUsage(cpu0);
${indent}const extra = __addCpuCost(used, ${fraction});
${indent}__batches.push({ base: { ...used }, extra });
${indent}used.user += extra.user; used.system += extra.system;
${indent}cpu +=`, 2);
  text = replaceExactly(text, /timings\[label\] = \{([\s\S]*?)\n {6}\};/g, (match) =>
    `${match}
      __pilot.rows.push({ group: 'bars', id: label, frames, batches: __batches.splice(0), ...timings[label] });`);
  text = replaceExactly(text, / {4}timings\.push\(\[preset\.id, cpu, wall\[Math\.floor\(wall\.length \* 0\.95\)\]\]\);/g,
    `    __pilot.rows.push({ group: 'spatial', id: preset.id, frames: 36, batches: __batches.splice(0), cpu,
      mean: wall.reduce((a, b) => a + b, 0) / wall.length, p95: wall[Math.floor(wall.length * 0.95)] });
    timings.push([preset.id, cpu, wall[Math.floor(wall.length * 0.95)]]);`);
  text = replaceExactly(text, /assert\.ok\(cpu < budget, ([^\n]+)\);/g,
    'assert.ok(Number.isFinite(cpu) && cpu > 0, "measurement must report positive CPU");', 2);
  const prefix = `import { after as __after } from 'node:test';
import { writeFileSync as __writeFile } from 'node:fs';
import { addCpuCost as __addCpuCost } from ${JSON.stringify(helperUrl)};
const __pilot = { calibrations: [], rows: [] };
const __batches = [];
__after(() => __writeFile(${JSON.stringify(output)}, JSON.stringify(__pilot, null, 2) + '\\n'));
`;
  return prefix + text.replaceAll('[budget]', '[measurement only]');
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

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
}

export function runPilot(candidate, reference, destination) {
  assert.equal(git(reference, 'rev-parse', 'HEAD'), REFERENCE_COMMIT);
  for (const root of [candidate, reference]) assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '', 'measure committed source');
  const runtimeTree = (root) => git(root, 'ls-tree', '-r', 'HEAD', '--', 'src', 'package.json', 'package-lock.json', 'tests/helpers/runtime-rig.js');
  assert.equal(runtimeTree(candidate), runtimeTree(reference), 'unchanged-source pilot must use the same renderer and dependencies');
  const source = readFileSync(join(reference, BENCHMARK), 'utf8');
  assert.equal(readFileSync(join(candidate, BENCHMARK), 'utf8'), source, 'pilot uses the unchanged workload');
  assert.equal(readFileSync(join(candidate, 'tests/helpers/runtime-rig.js'), 'utf8'),
    readFileSync(join(reference, 'tests/helpers/runtime-rig.js'), 'utf8'), 'pilot uses the unchanged rig');
  mkdirSync(destination, { recursive: true });
  const report = {
    purpose: 'measurement only; production gate is unchanged; no regression verdict yet',
    reference: REFERENCE_COMMIT, candidate: git(candidate, 'rev-parse', 'HEAD'),
    runtimeTreeSha256: createHash('sha256').update(runtimeTree(reference)).digest('hex'),
    benchmarkSha256: createHash('sha256').update(source).digest('hex'),
    node: process.version, platform: process.platform, architecture: process.arch, kernel: release(),
    cpuModels: [...new Set(cpus().map((cpu) => cpu.model))], logicalCpus: cpus().length,
    runnerImage: { os: process.env.ImageOS ?? null, version: process.env.ImageVersion ?? null },
    samples: [],
  };
  const sequence = [
    ['reference-before', reference, 0], ['unchanged', candidate, 0],
    ['reference-middle', reference, 0], ['slowdown-30-percent', candidate, 0.3],
    ['reference-after', reference, 0],
  ];
  const reportPath = join(destination, 'report.json');
  const started = Date.now();
  try {
    for (const [label, root, fraction] of sequence) {
      const output = join(destination, `${label}.json`);
      const temporary = join(root, 'tests/performance', `.render-pilot-${process.pid}.mjs`);
      const begin = Date.now();
      writeFileSync(temporary, instrumentBenchmark(source, output, fraction, import.meta.url), { flag: 'wx' });
      let result;
      try {
        result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', temporary], {
          cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
        });
      } finally {
        unlinkSync(temporary);
      }
      writeFileSync(join(destination, `${label}.log`), `${result.stdout ?? ''}${result.stderr ?? ''}`);
      if (result.error) throw result.error;
      assert.equal(result.status, 0, `${label}: workload/visibility assertion failed; see ${label}.log`);
      const measurement = JSON.parse(readFileSync(output, 'utf8'));
      validateMeasurement(measurement);
      report.samples.push({ label, source: git(root, 'rev-parse', 'HEAD'), fraction, elapsedMs: Date.now() - begin, ...measurement });
      console.log(`[pilot] ${label}: ${measurement.rows.length} rows, ${(Date.now() - begin) / 1000} s; measurement only`);
    }
  } finally {
    report.elapsedMs = Date.now() - started;
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(`[pilot] retained every sample in ${reportPath}; inspect controls before defining a verdict`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 5, 'usage: node scripts/render-budget-pilot.js <candidate> <reference> <output>');
  runPilot(...process.argv.slice(2).map((path) => resolve(path)));
}

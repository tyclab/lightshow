// The ruleset on main requires one check, `gate` (.github/workflows/ci.yml).
// A job that `gate` does not wait for still runs, but a red one no longer
// holds a merge back, and nothing else would say so.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WORKFLOW = path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'ci.yml');

/** The `jobs:` section as { id: text of that job }. Job ids sit at two spaces. */
function readJobs() {
  const text = fs.readFileSync(WORKFLOW, 'utf8');
  const section = text.slice(text.indexOf('\njobs:\n') + '\njobs:\n'.length);
  const jobs = {};
  let id = null;
  for (const line of section.split('\n')) {
    const head = /^ {2}([\w-]+):\s*$/.exec(line);
    if (head) {
      id = head[1];
      jobs[id] = '';
    } else if (id) {
      jobs[id] += `${line}\n`;
    }
  }
  return jobs;
}

test('gate waits for every other job', () => {
  const jobs = readJobs();
  assert.ok(jobs.gate, 'ci.yml has a job named gate');
  const needs = /^ {4}needs: \[([^\]]*)\]$/m.exec(jobs.gate);
  assert.ok(needs, 'gate lists its needs on one line');
  const waited = needs[1].split(',').map((s) => s.trim()).sort();
  const others = Object.keys(jobs).filter((id) => id !== 'gate').sort();
  assert.ok(others.length > 0);
  assert.deepEqual(waited, others);
});

test('gate runs when a job it waits for failed', () => {
  // Skipped is what a failed `needs` gives a job without this, and GitHub
  // counts a skipped required check as passed.
  assert.match(readJobs().gate, /^ {4}if: always\(\)$/m);
});

/** Whether gate's own step, run from the repository root as the job runs it after its checkout, passes these `needs` results. */
function gatePasses(needs) {
  const block = /^( +)run: \|\n((?:\1 {2}.*\n|\n)+)/m.exec(readJobs().gate);
  assert.ok(block, 'gate decides in one multi-line run step');
  assert.equal(readJobs().gate.match(/^ +run:/gm).length, 1, 'and runs nothing else');
  const script = block[2].split('\n').map((line) => line.slice(block[1].length + 2)).join('\n');
  const step = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
    cwd: path.join(import.meta.dirname, '..', '..'), encoding: 'utf8', env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs) },
  });
  assert.equal(step.error, undefined);
  assert.ok(step.status === 0 || step.status === 1, step.stderr);
  return step.status === 0;
}

test('gate reads the jobs it waits for from its own needs line', () => {
  const jobs = readJobs();
  assert.match(jobs.gate, /^ {6}- uses: actions\/checkout@[0-9a-f]{40} # v\d+$/m, 'the step reads this file, so the job checks it out');
  assert.ok(jobs.gate.includes(String.raw`waited=$(sed -n '/^  gate:$/,$ s/^    needs: \[\(.*\)\]$/\1/p' .github/workflows/ci.yml)`));
});

test('gate waits for the render budget qualification whenever the change touches the benchmark', () => {
  const done = (result, outputs = {}) => ({ result, outputs });
  const passed = { check: done('success'), e2e: done('success'), python: done('success'), audit: done('success') };
  const touched = done('success', { run: 'true' }), untouched = done('success', { run: 'false' });
  assert.equal(gatePasses({ ...passed, 'qualification-scope': touched, qualification: done('success') }), true);
  assert.equal(gatePasses({ ...passed, 'qualification-scope': untouched, qualification: done('skipped') }), true);
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.equal(gatePasses({ ...passed, 'qualification-scope': touched, qualification: done(result) }), false, result);
  }
  assert.equal(gatePasses({ ...passed, 'qualification-scope': done('failure'), qualification: done('skipped') }), false);
  assert.equal(gatePasses({ ...passed, 'qualification-scope': untouched, qualification: done('failure') }), false);
  assert.equal(gatePasses({ ...passed, check: done('skipped'), 'qualification-scope': untouched, qualification: done('skipped') }), false,
    'no other job may be skipped');
});

test('gate fails when a job it waits for has no result, or a result comes from a job it does not wait for', () => {
  const done = (result, outputs = {}) => ({ result, outputs });
  const all = { check: done('success'), e2e: done('success'), python: done('success'), audit: done('success'),
    'qualification-scope': done('success', { run: 'true' }), qualification: done('success') };
  assert.equal(gatePasses(all), true);
  assert.equal(gatePasses({}), false, 'no results at all');
  assert.equal(gatePasses({ check: done('success') }), false, 'one job of six');
  for (const id of Object.keys(all)) {
    const { [id]: _missing, ...rest } = all;
    assert.equal(gatePasses(rest), false, `${id} is missing`);
  }
  assert.equal(gatePasses({ ...all, other: done('success') }), false, 'a job that is not in needs');
});

test('the qualification job runs the qualification workflow unless the scope finds the benchmark untouched', () => {
  const jobs = readJobs();
  assert.ok(jobs['qualification-scope'].includes(
    'run: node tests/helpers/render-budget-qualification-scope.js HEAD^1 HEAD >> "$GITHUB_OUTPUT" || echo "run=true" >> "$GITHUB_OUTPUT"'));
  assert.match(jobs['qualification-scope'], /^ {6}run: \$\{\{ steps\.scope\.outputs\.run \}\}$/m);
  assert.match(jobs['qualification-scope'], /^ {10}fetch-depth: 2$/m);
  assert.match(jobs.qualification, /^ {4}needs: qualification-scope$/m);
  assert.match(jobs.qualification, /^ {4}if: needs\.qualification-scope\.outputs\.run != 'false'$/m);
  assert.match(jobs.qualification, /^ {4}uses: \.\/\.github\/workflows\/render-budget-qualification\.yml$/m);
});

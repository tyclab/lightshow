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

/** Whether gate's own jq program passes these `needs` results. */
function gatePasses(needs) {
  const program = /jq -e '([^']+)' <<<"\$NEEDS"/.exec(readJobs().gate);
  assert.ok(program, 'gate decides with one jq -e program');
  const jq = spawnSync('jq', ['-e', program[1]], { input: JSON.stringify(needs), encoding: 'utf8' });
  assert.equal(jq.error, undefined);
  assert.ok(jq.status === 0 || jq.status === 1, jq.stderr);
  return jq.status === 0;
}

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

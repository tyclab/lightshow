import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decide } from '../helpers/render-budget-qualification-scope.js';

const BENCHMARK = ['.github/workflows/render-budget-qualification.yml', 'scripts/render-budget-qualification.js',
  'tests/helpers/render-budget-paired.js', 'tests/helpers/render-budget-profile.json', 'tests/helpers/render-budget-qualification-scope.js',
  'tests/performance/render-budget.bench.js', 'tests/unit/render-budget.test.js'];
const ELSEWHERE = ['README.md', 'src/server/renderer.ts', '.github/workflows/ci.yml', 'package-lock.json', 'tests/unit/ci-gate.test.js',
  'tests/performance/effects.bench.js', 'tests/helpers/runtime-rig.js', 'tests/helpers/render-budget/nested.js'];

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'qualification-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (message) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message); };
  git('init', '-q');
  for (const file of [...BENCHMARK, ...ELSEWHERE]) write(file, `${file}\n`);
  commit('base');
  return { root, write, commit, git };
}

test('a change to any part of the benchmark runs the qualification and names it', (t) => {
  const { root, write, commit } = repository(t);
  for (const file of BENCHMARK) {
    write(file, `${file} changed\n`);
    write('README.md', `${file}\n`);
    commit(file);
    assert.deepEqual(decide(root), { run: true, reason: `the change touches the benchmark: ${file}` });
  }
});

test('a change outside the benchmark skips the qualification and says why', (t) => {
  const { root, write, commit } = repository(t);
  for (const file of ELSEWHERE) write(file, `${file} changed\n`);
  commit('elsewhere');
  assert.deepEqual(decide(root), { run: false, reason: `none of the ${ELSEWHERE.length} changed files belongs to the benchmark` });
});

test('a file renamed out of the benchmark still runs it', (t) => {
  const { root, commit, git } = repository(t);
  git('mv', 'tests/helpers/render-budget-paired.js', 'tests/helpers/paired.js');
  commit('rename');
  assert.equal(decide(root).run, true);
});

test('a change it cannot read runs the qualification', (t) => {
  const { root, write, commit } = repository(t);
  assert.equal(decide(root, 'HEAD^1', 'HEAD').run, true, 'no first parent, as in a shallow or first commit');
  assert.match(decide(root, 'HEAD^1', 'HEAD').reason, /could not be read/);
  write('README.md', 'docs\n');
  commit('docs');
  assert.equal(decide(root, 'HEAD^1', 'HEAD', () => { throw new Error('git exited with status 128'); }).run, true);
});

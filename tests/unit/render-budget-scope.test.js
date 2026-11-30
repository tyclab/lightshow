import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decide, renderScope } from '../helpers/render-budget-scope.js';

const ROOT = resolve(import.meta.dirname, '../..');

test('the render scope holds what the measured processes read, the dependencies and the workflow, and no docs', () => {
  const scope = renderScope(ROOT);
  for (const file of ['src/server/renderer.ts', 'src/server/engine.ts', 'src/shared/effects/v2/presets.ts', 'src/shared/demo-track.ts',
    'tests/helpers/runtime-rig.js', 'tests/helpers/render-budget-worker.js', 'tests/helpers/render-budget-calibration.js',
    'tests/helpers/render-budget-profile.json', 'tests/helpers/render-budget-workload.js', 'tests/performance/render-budget.bench.js',
    'scripts/render-budget-qualification.js', 'package.json', 'package-lock.json', '.github/workflows/ci.yml']) {
    assert.ok(scope.has(file), file);
  }
  for (const file of ['README.md', 'renovate.json', 'tests/unit/render-budget.test.js', 'public-src/stage3d/scene.js']) assert.ok(!scope.has(file), file);
});

// Node's own loader is the witness: every repository file it loads for the measuring modules and the sources the
// workload loads must be in the scope the decision reads.
test('every repository file Node loads for the measurement is in the render scope', () => {
  const workload = readFileSync(join(ROOT, 'tests/helpers/render-budget-workload.js'), 'utf8');
  const roots = [...workload.matchAll(/\bload\(\s*'([^']+)'\s*\)/g)].map(([, path]) => path);
  assert.ok(roots.includes('src/server/renderer.ts'));
  const modules = ['tests/helpers/render-budget-runner.js', 'tests/helpers/render-budget-workload.js', ...roots]
    .map((path) => pathToFileURL(join(ROOT, path)).href);
  const script = `import { registerHooks } from 'node:module';
const seen = new Set();
registerHooks({ load(url, context, next) { seen.add(url); return next(url, context); } });
for (const url of ${JSON.stringify(modules)}) await import(url);
console.log(JSON.stringify([...seen]));`;
  const loaded = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, encoding: 'utf8' }))
    .filter((url) => url.startsWith(pathToFileURL(ROOT).href + '/') && !url.includes('/node_modules/'))
    .map((url) => url.slice(pathToFileURL(ROOT).href.length + 1));
  assert.ok(loaded.length > 100, `${loaded.length} files loaded`);
  const scope = renderScope(ROOT);
  assert.deepEqual(loaded.filter((file) => !scope.has(file)), []);
});

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'render-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (message) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message); };
  git('init', '-q');
  write('tests/performance/render-budget.bench.js', "import { run } from '../helpers/render-budget-runner.js';\nrun();\n");
  write('scripts/render-budget-qualification.js', "import { run } from '../tests/helpers/render-budget-runner.js';\nrun();\n");
  write('tests/helpers/render-budget-runner.js', "export const run = () => new URL('./render-budget-worker.js', import.meta.url);\n");
  write('tests/helpers/render-budget-worker.js', "import { measure } from './render-budget-workload.js';\nmeasure();\n");
  write('tests/helpers/render-budget-workload.js', "import { join } from 'node:path';\nimport { pathToFileURL } from 'node:url';\n" +
    'export async function measure(sourceRoot) {\n  const load = (path) => import(pathToFileURL(join(sourceRoot, path)).href);\n' +
    "  return load('src/renderer.ts');\n}\n");
  write('src/renderer.ts', "export { mix } from './colour.ts';\nexport const later = () => import('./lazy.ts');\n");
  write('src/lazy.ts', 'export const lazy = 1;\n');
  write('src/colour.ts', 'export const mix = (a: number) => a;\n');
  for (const file of ['package.json', 'package-lock.json', '.github/workflows/ci.yml', 'tests/helpers/render-budget-scope.js', 'README.md']) write(file, `${file}\n`);
  commit('base');
  return { root, write, commit };
}

test('a change to a file the renderer imports runs the render budget', (t) => {
  const { root, write, commit } = repository(t);
  write('src/colour.ts', 'export const mix = (a: number) => a * 2;\n');
  commit('colour');
  assert.deepEqual(decide(root), { run: true, reason: 'changed render inputs: src/colour.ts' });
});

test('a change to nothing the render budget reads skips it and says why', (t) => {
  const { root, write, commit } = repository(t);
  write('README.md', 'docs\n');
  write('tests/unit/other.test.js', 'export {};\n');
  commit('docs');
  assert.deepEqual(decide(root), { run: false, reason: 'none of the 2 changed files is among the 12 files the render budget reads' });
});

test('an import added to a measured file joins the scope without a list to update', (t) => {
  const { root, write } = repository(t);
  assert.ok(renderScope(root).has('src/lazy.ts'), 'an import made when it is first needed counts too');
  assert.ok(!renderScope(root).has('src/extra.ts'));
  write('src/extra.ts', 'export const extra = 1;\n');
  write('src/colour.ts', "import { extra } from './extra.ts';\nexport const mix = (a: number) => a + extra;\n");
  assert.ok(renderScope(root).has('src/extra.ts'));
});

test('a change it cannot read for certain runs the full check', (t) => {
  const { root, write, commit } = repository(t);
  assert.equal(decide(root, 'HEAD^1', 'HEAD').run, true, 'no first parent, as in a shallow or first commit');
  assert.match(decide(root, 'HEAD^1', 'HEAD').reason, /could not be read/);
  write('README.md', 'docs\n');
  commit('docs');
  assert.equal(decide(root, 'HEAD^1', 'HEAD', () => { throw new Error('git exited with status 128'); }).run, true);
  write('src/colour.ts', "export const mix = (name: string) => import(`./${name}.ts`);\n");
  write('README.md', 'more docs\n');
  assert.equal(decide(root, 'HEAD', 'HEAD').run, true, 'an import by a computed name is not read for certain');
});

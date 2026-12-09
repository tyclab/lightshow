// Whether a change can alter the render budget's verdict: it does when it touches a file the measured processes
// load, the dependencies, this decision or the workflow that runs it. The files are read from the imports of the
// entry points, never listed by hand; whatever cannot be read for certain, and any error, means run.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENTRIES = Object.freeze(['tests/performance/render-budget.bench.js', 'scripts/render-budget-qualification.js']);
export const ALWAYS = Object.freeze(['package.json', 'package-lock.json', '.github/workflows/ci.yml', 'tests/helpers/render-budget-scope.js']);

const STATIC = /\b(?:import|export)\s[^;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const ASSET = /\bnew URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
// The workload loads each source's modules by repository path through its own load(): those are roots too.
const LOADED = /\bload\(\s*['"]([^'"]+)['"]\s*\)/g;
const LOADER = /\bconst load = \(path\) => import\(pathToFileURL\(join\(sourceRoot, path\)\)\.href\);/;

export class Unsure extends Error {}

/** Every repository file the measured processes can load, plus the dependencies and the workflow. */
export function renderScope(root) {
  const files = new Set(ALWAYS), queue = [];
  const visit = (path) => {
    const file = relative(root, path);
    if (file.startsWith('..') || file.split('/').includes('node_modules') || files.has(file)) return;
    if (!existsSync(path)) throw new Unsure(`${file} is imported but missing`);
    files.add(file);
    if (/\.[cm]?[jt]sx?$/.test(file)) queue.push(path);
  };
  for (const entry of ENTRIES) visit(join(root, entry));
  while (queue.length) {
    const path = queue.shift(), source = readFileSync(path, 'utf8');
    const loader = LOADER.test(source);
    const rest = source.replace(LOADER, '');
    if (/\bimport\(\s*(?!['"])/.test(rest)) throw new Unsure(`${relative(root, path)} imports by a computed name`);
    if (/\bload\(\s*(?!['"])/.test(rest) && loader) throw new Unsure(`${relative(root, path)} loads by a computed name`);
    const relativeTo = (specifier) => specifier.startsWith('.') && visit(resolve(dirname(path), specifier));
    for (const [, from, bare] of source.matchAll(STATIC)) relativeTo(from ?? bare);
    for (const [, specifier] of source.matchAll(DYNAMIC)) relativeTo(specifier);
    for (const [, specifier] of source.matchAll(ASSET)) relativeTo(specifier);
    if (loader) for (const [, specifier] of rest.matchAll(LOADED)) visit(join(root, specifier));
  }
  return files;
}

const gitIn = (root) => (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** run: false only when the diff was read and none of its files is in the render scope. */
export function decide(root, base = 'HEAD^1', head = 'HEAD', git = gitIn(root)) {
  try {
    const changed = git(['diff', '--name-only', '--no-renames', base, head]).split('\n').filter(Boolean);
    const scope = renderScope(root);
    const inputs = changed.filter((file) => scope.has(file));
    if (inputs.length) return { run: true, reason: `changed render inputs: ${inputs.slice(0, 10).join(', ')}${inputs.length > 10 ? ', …' : ''}` };
    return { run: false, reason: `none of the ${changed.length} changed files is among the ${scope.size} files the render budget reads` };
  } catch (error) {
    return { run: true, reason: `the change could not be read (${String(error.message).split('\n')[0]}), so the full check runs` };
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const { run, reason } = decide(root, process.argv[2], process.argv[3]);
  const line = `Render budget ${run ? 'runs' : 'skipped'}: ${reason}`;
  console.error(line);
  try {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  } catch { /* the summary only explains; the decision stands */ }
  console.log(`run=${run}`);
}

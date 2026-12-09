// Whether a change touches the render budget's benchmark, which render-budget-qualification.yml qualifies: that
// workflow, its script, the render budget helpers (this file too), the bench and their unit tests. CI then runs the
// qualification and `gate` waits for it; a change it cannot read runs it as well.
import { execFileSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BENCHMARK = Object.freeze([
  /^\.github\/workflows\/render-budget-qualification\.yml$/,
  /^scripts\/render-budget-qualification\.js$/,
  /^tests\/helpers\/render-budget[^/]*$/,
  /^tests\/performance\/render-budget\.bench\.js$/,
  /^tests\/unit\/render-budget[^/]*$/,
]);

const gitIn = (root) => (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** run: false only when the diff was read and none of its files belongs to the benchmark. */
export function decide(root, base = 'HEAD^1', head = 'HEAD', git = gitIn(root)) {
  try {
    const changed = git(['diff', '--name-only', '--no-renames', base, head]).split('\n').filter(Boolean);
    const touched = changed.filter((file) => BENCHMARK.some((path) => path.test(file)));
    if (touched.length) return { run: true, reason: `the change touches the benchmark: ${touched.join(', ')}` };
    return { run: false, reason: `none of the ${changed.length} changed files belongs to the benchmark` };
  } catch (error) {
    return { run: true, reason: `the change could not be read (${String(error.message).split('\n')[0]}), so the qualification runs` };
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const { run, reason } = decide(root, process.argv[2], process.argv[3]);
  const line = `Render budget qualification ${run ? 'runs' : 'skipped'}: ${reason}`;
  console.error(line);
  try {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  } catch { /* the summary only explains; the decision stands */ }
  console.log(`run=${run}`);
}

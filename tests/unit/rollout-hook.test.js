// A push to main tells the deployment that main moved (.github/workflows/rollout.yml), so its build pin follows
// within minutes. The step's own script runs here against a stand-in `curl`: this repository is public and so are
// its workflow logs, and the hook's address is a credential.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WORKFLOW = path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'rollout.yml');
const HOOK = 'https://deploy.invalid/hook?token=s3cret-value';
const ANSWER = '{"id":1,"user":{"username":"someone"},"web_url":"https://deploy.invalid/group/project/-/pipelines/1"}';

const workflow = () => fs.readFileSync(WORKFLOW, 'utf8');

/** The one `run: |` block of the workflow, without its indent. */
function script() {
  const block = /^( +)run: \|\n((?:\1 {2}.*\n|\n)+)/m.exec(workflow());
  assert.ok(block, 'the workflow has one multi-line run step');
  assert.equal(workflow().match(/^ +run:/gm).length, 1, 'and no other step that runs something');
  return block[2].split('\n').map((line) => line.slice(block[1].length + 2)).join('\n');
}

/** Runs the step with a `curl` that records its arguments, prints `answer` and reports `code`. */
function run({ hook, code = '201', answer = ANSWER, exit = 0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollout-hook-'));
  try {
    const calls = path.join(dir, 'calls');
    // Honours -o and -w as curl does: the body goes where -o says, the status code to stdout.
    fs.writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${calls}"
out=/dev/stdout
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift ;;
    -w) format=$2; shift ;;
  esac
  shift
done
printf '%s' '${answer}' > "$out"
[ -n "\${format:-}" ] && printf '%s' "\${format//%\\{http_code\\}/${code}}"
echo 'curl: (6) Could not resolve host: deploy.invalid' >&2
exit ${exit}
`, { mode: 0o755 });
    const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script()], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, ...(hook === undefined ? {} : { ROLLOUT_HOOK_URL: hook }) },
    });
    return { ...result, log: result.stdout + result.stderr, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('only a push to main calls the hook', () => {
  const on = /^on:\n((?: .*\n)+)/m.exec(workflow());
  assert.ok(on);
  assert.equal(on[1], '  push:\n    branches: [main]\n');
});

test('the job holds no permission on this repository', () => {
  assert.match(workflow(), /^permissions: \{\}$/m);
});

test('the hook is called once, by POST, and its accepted answer passes', () => {
  const done = run({ hook: HOOK });
  assert.equal(done.status, 0, done.log);
  assert.equal(done.calls.trim().split('\n').length, 1);
  assert.ok(done.calls.includes('POST') && done.calls.includes(HOOK));
});

test('neither the hook address nor its answer reaches the log', () => {
  for (const outcome of [{ code: '201' }, { code: '403' }, { code: '000', exit: 6 }]) {
    const done = run({ hook: HOOK, ...outcome });
    for (const secret of ['deploy.invalid', 's3cret-value', 'someone', 'web_url']) {
      assert.ok(!done.log.includes(secret), `${secret} in the log of ${JSON.stringify(outcome)}: ${done.log}`);
    }
    assert.ok(done.log.includes(outcome.code), 'the status code is what the log says');
  }
});

test('a refused or unreachable hook fails the job', () => {
  assert.notEqual(run({ hook: HOOK, code: '403' }).status, 0);
  assert.notEqual(run({ hook: HOOK, code: '500' }).status, 0);
  assert.notEqual(run({ hook: HOOK, code: '000', exit: 6 }).status, 0);
});

test('a call that curl did not complete fails the job, whatever status line came first', () => {
  for (const code of ['200', '201']) {
    const done = run({ hook: HOOK, code, exit: 28 });
    assert.notEqual(done.status, 0, done.log);
    assert.ok(done.log.includes(code) && done.log.includes('curl ended with 28'), done.log);
  }
});

test('a repository without the secret, a fork among them, calls nothing and passes', () => {
  for (const hook of [undefined, '']) {
    const done = run({ hook });
    assert.equal(done.status, 0, done.log);
    assert.equal(done.calls, '');
  }
});

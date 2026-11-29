import assert from 'node:assert/strict';

export function vmFlags(mode) {
  assert.ok(mode === 'default' || mode === 'synchronous', 'unknown render VM mode');
  return mode === 'synchronous' ? ['--no-concurrent-recompilation'] : [];
}

export function workerReceipt(mode, execArgv = process.execArgv) {
  vmFlags(mode);
  assert.equal(execArgv.includes('--no-concurrent-recompilation'), mode === 'synchronous', 'worker VM flag does not match its mode');
  return { mode, execArgv: [...execArgv], node: process.version, v8: process.versions.v8 };
}

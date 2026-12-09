import assert from 'node:assert/strict';
import { calibrate } from './render-budget-workload.js';

assert.equal(process.execArgv.length, 0, 'arithmetic diagnostic requires the default VM');
assert.ok(!process.env.NODE_OPTIONS && !process.env.NODE_V8_COVERAGE, 'arithmetic diagnostic requires default runtime options without coverage');
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, execArgv: [...process.execArgv], calibrationMs: calibrate() }));

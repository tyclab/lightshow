import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runPairedBudget } from '../tests/helpers/render-budget-runner.js';

assert.equal(process.argv.length, 5, 'usage: node scripts/render-budget-qualification.js <candidate> <reference> <output>');
runPairedBudget(...process.argv.slice(2).map((path) => resolve(path)), true);

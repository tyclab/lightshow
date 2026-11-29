import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runVmPilot } from '../tests/helpers/render-budget-vm-pilot.js';

assert.equal(process.argv.length, 5, 'usage: node scripts/render-budget-vm-pilot.js <candidate> <reference> <output>');
runVmPilot(...process.argv.slice(2).map((path) => resolve(path)));

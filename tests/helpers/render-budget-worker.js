import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { measureRenderBudget } from './render-budget-workload.js';
import { workerReceipt } from './render-budget.js';

test('measure every frame and batch against the selected source', async () => {
  const root = process.env.LIGHTSHOW_BUDGET_SOURCE;
  const output = process.env.LIGHTSHOW_BUDGET_OUTPUT;
  const fraction = Number(process.env.LIGHTSHOW_BUDGET_MUTATION);
  const spatialBlock = Number(process.env.LIGHTSHOW_BUDGET_BLOCK);
  assert.ok(root && output && [0, 0.3].includes(fraction));
  const worker = workerReceipt();
  writeFileSync(output, JSON.stringify({ worker, ...await measureRenderBudget(root, fraction, spatialBlock) }, null, 2) + '\n');
});

import test from 'node:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { runPairedBudget } from '../helpers/render-budget-runner.js';

test('every render case meets its workload-calibrated 8 ms target and paired regression check', () => {
  const candidate = resolve(import.meta.dirname, '../..');
  const results = join(candidate, 'test-results');
  mkdirSync(results, { recursive: true });
  runPairedBudget(candidate, process.env.LIGHTSHOW_RENDER_REFERENCE, mkdtempSync(join(results, 'render-budget-')));
});

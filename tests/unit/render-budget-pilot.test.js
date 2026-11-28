import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addCpuCost, instrumentBenchmark, validateMeasurement } from '../../scripts/render-budget-pilot.js';

test('the mutation adds real user and system CPU until its fraction is reached', () => {
  const readings = [{ user: 1000, system: 1000 }, { user: 80, system: 10 }, { user: 170, system: 25 }, { user: 210, system: 90 }];
  let calls = 0;
  const clock = (start) => {
    if (calls > 0) assert.deepEqual(start, readings[0]);
    return readings[calls++];
  };
  assert.deepEqual(addCpuCost({ user: 600, system: 400 }, 0.3, clock), { user: 210, system: 90 });
  assert.equal(calls, 4);
  assert.deepEqual(addCpuCost({ user: 600, system: 400 }, 0, () => assert.fail('unchanged control must not burn CPU')), { user: 0, system: 0 });
});

test('instrumentation refuses a changed measurement boundary', () => {
  const source = readFileSync(new URL('../performance/render-budget.bench.js', import.meta.url), 'utf8');
  assert.throws(() => instrumentBenchmark(source.replace('cpu +=', 'cpu ='), '/tmp/unused', 0.3, import.meta.url), /benchmark instrumentation/);
  const result = instrumentBenchmark(source, '/tmp/unused', 0.3, import.meta.url);
  const calibration = result.slice(result.indexOf('function calibrate'), result.indexOf('const BAR'));
  assert.doesNotMatch(calibration, /__addCpuCost/);
  assert.match(result, /getBuffer\(0\)\[2\] > 0/);
  assert.match(result, /activeFrames > 0/);
});

function measurement() {
  const row = (group, id, frames, batches) => ({ group, id, frames, cpu: 1,
    batches: Array.from({ length: batches }, () => ({ base: { user: frames * 600, system: frames * 400 }, extra: { user: 0, system: 0 } })),
  });
  return { calibrations: [1.5, 2.8], rows: [
    row('bars', 'startup', 20, 1), ...Array.from({ length: 9 }, (_, i) => row('bars', `warm-${i}`, 80, 5)),
    ...Array.from({ length: 82 }, (_, i) => row('spatial', `spatial-${i}`, 36, 4)),
  ] };
}

test('measurement validation rejects a missing cold frame or Spatial batch', () => {
  validateMeasurement(measurement());
  const noCold = measurement();
  noCold.rows[0].frames = 19;
  assert.throws(() => validateMeasurement(noCold));
  const missingBatch = measurement();
  missingBatch.rows[10].batches.pop();
  assert.throws(() => validateMeasurement(missingBatch));
});

test('measurement validation rejects reporting the cheapest batch or omitting injected CPU', () => {
  const cheapest = measurement();
  cheapest.rows[10].batches[3].base.user += 36_000;
  assert.throws(() => validateMeasurement(cheapest), /every batch contributes/);
  const omitted = measurement();
  omitted.rows[0].batches[0].extra.user = 6000;
  assert.throws(() => validateMeasurement(omitted), /every batch contributes/);
});

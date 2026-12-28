import { dir, startApi } from '../helpers/api.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { SettingsStore } from '../../src/server/settings.ts';
import { LookStore, currentLook, putBack } from '../../src/server/look-store.ts';
import { state } from '../../src/server/state.ts';
import { tellSupervisor } from '../../src/server/supervised.ts';
import { setupIntegrations } from '../../src/server/integrations.ts';
import LiveInput from '../../src/live-input.ts';
import { loopDelayOf, LOOP_RESOLUTION_MS, performanceSample } from '../../src/server/health.ts';
import { FrameStats, FRAME_MS } from '../../src/server/frame-clock.ts';
import { checkEngine } from '../../src/server/preflight.ts';
import { startLogging, releaseConsole, logWritten, readTail, logger } from '../../src/server/log.ts';
import { startEngine, awaitFrameApplied, waitForEngineReady, stopEngine } from '../../src/server/engine.ts';

test('settings edits preserve secrets and a failed save or unsupported version leaves recoverable data intact', t => {
  const file = join(dir, 'saved.json');
  const token = randomUUID();
  const store = new SettingsStore(file);
  store.update({ homeAssistant: { token } });
  store.update({ server: { port: 4321 } });
  assert.equal(new SettingsStore(file).load().get('homeAssistant.token') === token, true);
  assert.equal(JSON.stringify(store.redacted()).includes(token), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const failed = t.mock.method(fs, 'renameSync', () => { throw new Error('disk full'); });
  assert.throws(() => store.update({ server: { port: 4322 } }), /disk full/);
  failed.mock.restore();
  assert.equal(store.get('server.port'), 4321);
  assert.equal(new SettingsStore(file).load().get('server.port'), 4321);

  const future = JSON.stringify({ formatVersion: 999, values: {} });
  fs.writeFileSync(file, future);
  const unreadable = new SettingsStore(file);
  assert.throws(() => unreadable.load(), /Unsupported/);
  assert.throws(() => unreadable.update({ server: { port: 4322 } }));
  assert.equal(fs.readFileSync(file, 'utf8'), future);
  fs.writeFileSync(file, '{broken');
  const reset = new SettingsStore(file).load();
  assert.equal(reset.get('server.port'), new SettingsStore(file).get('server.port'));
  const backup = fs.readdirSync(dir).find(name => name.startsWith('saved.json.invalid-'));
  assert.equal(fs.readFileSync(join(dir, backup), 'utf8'), '{broken');
});

test('idle look saves leave the file alone and recovery never relaunches held energy', () => {
  const file = join(dir, 'look.json');
  const store = new LookStore(file);
  const look = currentLook();
  look.look.energyOverride = 'blinder';
  assert.ok(store.save(look));
  fs.utimesSync(file, 1, 1);
  assert.equal(store.save(structuredClone(look)), false);
  assert.equal(fs.statSync(file).mtimeMs, 1000);
  assert.ok(putBack(store.load()));
  assert.equal(state.energyOverride, null);
});

test('supervisor disconnects are harmless and integration shutdown clears its timers', t => {
  const error = Object.assign(new Error('closed pipe'), { code: 'EPIPE' });
  assert.equal(tellSupervisor({}, () => { throw error; }), false);
  let onComplete;
  assert.ok(tellSupervisor({}, (_, done) => { onComplete = done; }));
  assert.equal(typeof onComplete, 'function');
  assert.doesNotThrow(() => onComplete(error));
  const opened = t.mock.method(globalThis, 'setInterval');
  const closed = t.mock.method(globalThis, 'clearInterval');
  const integrations = setupIntegrations({ io: new Server(), midi: {}, liveInput: new LiveInput() });
  integrations.stopTimers();
  assert.ok(opened.mock.callCount() > 0);
  for (const { result } of opened.mock.calls) assert.ok(closed.mock.calls.some(c => c.arguments[0] === result));
});

test('render worker warnings reach the app during a stalled disk write and reach disk on recovery', { timeout: 20000 }, async t => {
  const { call } = await startApi(t);
  const entry = join(dir, 'warning.mjs');
  const worker = new URL('../../src/server/engine-worker.ts', import.meta.url);
  fs.writeFileSync(entry, `import ${JSON.stringify(worker.href)}; console.warn('[render] sample warning');`);
  const { file } = startLogging({ dir, terminal: 'none' });
  t.after(releaseConsole);
  const waiting = Promise.withResolvers();
  const write = fs.write;
  const stall = t.mock.method(fs, 'write', (...args) => {
    stall.mock.restore();
    waiting.resolve(() => write(...args));
  });
  logger('test').info('start');
  const resumeDisk = await waiting.promise;
  startEngine({ thread: 'worker', file: entry });
  t.after(stopEngine);
  try {
    await waitForEngineReady();
    await awaitFrameApplied();
    const { body } = await call('GET', '/api/logs?level=warn');
    assert.ok(body.entries.some(e => e.component === 'render' && e.msg === 'sample warning'));
  } finally { resumeDisk(); }
  await logWritten();
  assert.ok(readTail(file).some(e => e.level === 'warn' && e.component === 'render' && e.msg === 'sample warning'));
});

test('diagnostics distinguish startup, current drops and recovery and ignore unused Art-Net routes', async t => {
  let now = 0;
  const stats = new FrameStats(FRAME_MS, 60, () => now);
  const sample = () => ({ thread: 'worker', running: true, rate: 44, ...stats.summary() });
  const check = () => checkEngine(sample());
  assert.equal(check().status, 'warn');
  const before = sample();
  for (let i = 0; i < 40; ++i) stats.record(0, 1);
  now = 1000;
  assert.equal(performanceSample(sample(), null, process.memoryUsage(), false, before).actualFps, 40);
  stats.skip(1);
  assert.equal(check().status, 'warn');
  now = 61000;
  stats.record(0, 1);
  assert.equal(check().status, 'ok');
  const tick = LOOP_RESOLUTION_MS * 1e6;
  assert.deepEqual(loopDelayOf({ count: 10, percentile: () => tick, max: tick + 2e6 }),
    { p50Ms: 0, p99Ms: 0, maxMs: 2 });

  const { call } = await startApi(t);
  state.fixtures = [{ ...state.fixtures[0], output: { protocol: 'ddp', device: 'generic', host: '127.0.0.1' } }];
  state.artnet.enabled = true;
  const { body } = await call('POST', '/api/preflight');
  assert.equal(body.report.checks.find(c => c.id === 'artnet').status, 'info');
  assert.equal(body.report.checks.find(c => c.id === 'engine').status, 'fail');
});

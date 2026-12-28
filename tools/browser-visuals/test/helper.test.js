import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { run } from '../cli.js';
import { captureCanvas, LIVE_PAGE, matchesTarget } from '../browser.js';
import { LeasePump } from '../pump.js';
import { StateMirror } from '../state.js';

test('a BOM-prefixed stop closes the display on the first command', async () => {
  const stdin = new PassThrough();
  let displays = 0, closed = false;
  await run({}, {
    stdin, log() {}, readControls: async () => ({ ok: true, visible: true }),
    connectPage: async () => ({
      connected: true,
      action() {
        stdin.write(++displays === 1 ? '\uFEFFstop\r\n' : 'stop\n');
        return { ok: true, live: true };
      },
      close() { closed = true; },
    }),
  });
  assert.equal(closed, true);
  assert.equal(displays, 1);
});

test('a fade releases the panel and the next visible picture resumes without error backoff', async () => {
  const target = { width: 2, height: 2, fixtureId: 7 };
  let now = 0, idle = false;
  const events = [];
  const browser = { action: () => idle ? { idle: true } : { ok: true, width: 2, height: 2, data: Array(12).fill(48) } };
  const pump = new LeasePump({ ...target, now: () => now, target: () => ({ ok: true, key: 'panel' }),
    capture: () => captureCanvas(browser, target),
    transport: { connected: true, id: 'tab', request(event) {
      events.push(event);
      return { ok: true, leaseId: 'one', format: 'rgb24', order: 'row-major', maxFps: 60, ttlMs: 2000 };
    } },
  });
  await pump.step();
  idle = true; now += 25; await pump.step();
  idle = false; now += 250; await pump.step();
  assert.deepEqual(events, ['pixel-input:claim', 'pixel-input:frame', 'pixel-input:release', 'pixel-input:claim', 'pixel-input:frame']);
});

test('a gap discards old rig positions until a complete live sync arrives', () => {
  const mirror = new StateMirror();
  const state = { rigRevision: 7, fixtures: [], profiles: {} };
  const sync = { protocol: 2, state, versions: { rig: 1 } };
  mirror.snapshot(sync);
  mirror.live({ ...sync, state: { rigRevision: 7 } });
  assert.equal(mirror.rigRevision(), 7);
  assert.equal(mirror.patch({ d: 'rig', v: 3, set: { rigRevision: 8 } }), false);
  assert.equal(mirror.rigRevision(), undefined);
  mirror.live({ ...sync, state: { ...state, rigRevision: 8 } });
  assert.equal(mirror.rigRevision(), 8);
});

test('the helper selects only the configured player or the live visualizer', () => {
  const page = 'http://127.0.0.1:9090';
  const player = page + '/#/now-playing?player=main&frameless=true';
  const live = page + LIVE_PAGE.path;
  assert.ok(matchesTarget(player, player));
  assert.ok(matchesTarget(live, live));
  assert.ok(!matchesTarget(player.replace('main', 'other'), player));
  assert.ok(!matchesTarget(live + '?extra=1', live));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('arm refreshes the owner without blocking the room or holding other PCs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lighting-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.LIGHTSHOW_DATA_DIR = dir;
  const { settings } = await import('../../src/server/settings.ts');
  const { createApplier } = await import('../../src/server/apply.ts');
  const { state } = await import('../../src/server/state.ts');
  const { applyPatch } = await import('../../src/server/patch.ts');
  const { transmitConfig, isArmed } = await import('../../src/server/output.ts');
  const { BUILTIN_PROFILE_ID } = await import('../../src/server/profiles.ts');
  const { createTransmitter } = await import('../../src/server/transmit.ts');
  const app = createApplier({ applyPatch, broadcast() {} });
  const calls = [];
  const reply = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', (url, opts) => {
    calls.push([url, JSON.parse(opts.body).entity_id, isArmed()]);
    return reply.promise;
  });
  const arm = armed => app.applyChanged(settings.update({ outputs: { armed } }));
  arm(true);
  arm(false);
  assert.deepEqual(calls, []);
  settings.update({ homeAssistant: { url: 'http://localhost/', token: 'test',
    openRgb: { host: 'pc.local', sensor: 'sensor.stream' } } });
  state.fixtures = ['PC.local', 'other.local'].map((host, i) => ({
    id: i + 1, profileId: BUILTIN_PROFILE_ID, universe: 0, address: 1 + 12 * i,
    output: { protocol: 'openrgb', host, device: 0, leds: 1 },
  }));
  state.artnet.enabled = false;
  const sends = [];
  const tx = createTransmitter({ wires: {
    openrgb: target => { sends.push([target.host, !!target.waitForEffects, !!target.retiring]); return true; },
    openrgbClose() {},
  } });
  arm(true);
  const cfg = transmitConfig();
  tx.send(0, Buffer.alloc(512), cfg);
  assert.ok(tx.endFrame(cfg));
  arm(false);
  tx.endFrame(transmitConfig());
  assert.deepEqual(sends, [
    ['PC.local', true, false], ['other.local', false, false],
    ['PC.local', true, true], ['other.local', false, false],
  ]);
  assert.deepEqual(calls, [['http://localhost/api/services/homeassistant/update_entity', 'sensor.stream', true]]);
  reply.resolve(new Response(null, { status: 204 }));
});

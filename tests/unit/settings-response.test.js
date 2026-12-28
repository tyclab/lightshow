import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

test('GET /api/settings reports the running address without either the active or pending token', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lightshow-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.LIGHTSHOW_CONFIG_DIR = dir;
  const { attachSetupRoutes } = await import('../../src/server/routes/setup.ts');
  const { createApplier } = await import('../../src/server/apply.ts');
  const { settings } = await import('../../src/server/settings.ts');
  const active = randomUUID(), pending = randomUUID();
  settings.update({ server: { host: '127.0.0.1', port: 4321, token: active } });
  const app = express();
  attachSetupRoutes(app, { applier: createApplier({}) });
  settings.update({ server: { port: 4322, token: pending } });

  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/settings`);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.equal(body.includes(active) || body.includes(pending), false);
  const reply = JSON.parse(body);
  assert.deepEqual(reply.running, { host: '127.0.0.1', port: 4321 });
  assert.equal(reply.settings.server.port, 4322);
  assert.ok(reply.pendingRestart.includes('server.token'));
});

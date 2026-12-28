import { after } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import express from 'express';
import { Server } from 'socket.io';

// Import first. The server stores are process singletons, so each test file gets its own rig.
export const dir = mkdtempSync(join(tmpdir(), 'lightshow-api-'));
after(() => rmSync(dir, { recursive: true, force: true }));
process.env.LIGHTSHOW_DATA_DIR = process.env.LIGHTSHOW_CONFIG_DIR = process.env.LIGHTSHOW_LOG_DIR = dir;
process.env.LIGHTSHOW_WLED_READS = '0';
writeFileSync(join(dir, 'settings.json'), JSON.stringify({ formatVersion: 1, values: {
  artnet: { host: '127.0.0.1', enabled: false, discovery: false }, sacn: { enabled: false },
} }));

export async function startApi(t, { token = '', liveInput = null, midi, sockets = false, ...deps } = {}) {
  const { createAuth, sourceMapsForLoopback } = await import('../../src/server/auth.ts');
  const { attachRoutes } = await import('../../src/server/routes.ts');
  const { setupIntegrations } = await import('../../src/server/integrations.ts');
  const { createApplier } = await import('../../src/server/apply.ts');
  const { state } = await import('../../src/server/state.ts');
  const { applyPatch, processTap } = await import('../../src/server/patch.ts');
  const { default: Midi, sequencer } = await import('../../src/midi.ts');
  const { ROOM_SCENE_BODY_LIMIT } = await import('../../src/shared/room-limits.ts');

  const auth = createAuth({ token });
  const app = express();
  const server = createServer(app);
  const io = new Server(server, { allowRequest: auth.allowSocketRequest });
  app.use(auth.hostMiddleware, sourceMapsForLoopback);
  app.use('/api', auth.httpMiddleware);
  app.use('/api/stage/room', express.json({ limit: ROOM_SCENE_BODY_LIMIT }));
  app.use(express.json());
  io.use(auth.socketMiddleware);

  if (!midi) {
    t.mock.method(sequencer, 'present', () => false);
    midi = new Midi(state, applyPatch, processTap);
  }
  const integrations = setupIntegrations({ io, midi, liveInput });
  const applier = createApplier({ midi, applyPatch, broadcast: integrations.broadcast });
  t.after(async () => {
    integrations.stopTimers();
    midi.close();
    await io.close();
  });
  attachRoutes(app, { midi, integrations, applier, ...deps });
  if (sockets) {
    const { attachSockets } = await import('../../src/server/sockets.ts');
    attachSockets(io, { midi, integrations });
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, body, headers = {}) {
    const req = request(url + path, { method, headers: { 'Content-Type': 'application/json', ...headers } });
    req.end(JSON.stringify(body));
    const [res] = await once(req, 'response');
    let text = '';
    for await (const chunk of res.setEncoding('utf8')) text += chunk;
    return { status: res.statusCode, headers: res.headers,
      body: res.headers['content-type']?.includes('json') ? JSON.parse(text) : text };
  }
  return { url, server, io, integrations, midi, applier, call };
}

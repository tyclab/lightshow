// Isolated loopback test server for Playwright specs (outputs disabled, synthetic rig + room).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const host = '127.0.0.1';
const port = Number(process.env.E2E_PORT) || 3999;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightshow-e2e-'));
process.on('exit', () => fs.rmSync(tempDir, { recursive: true, force: true }));
Object.assign(process.env, {
  LIGHTSHOW_SUPERVISOR: '0', LIGHTSHOW_WLED_READS: '0',
  LIGHTSHOW_DATA_DIR: tempDir, LIGHTSHOW_CONFIG_DIR: tempDir, LIGHTSHOW_LOG_DIR: tempDir,
});

const { ddpDeviceProfile } = await import('../../src/server/ddp-device.ts');
const { BUILTIN_PROFILE_ID } = await import('../../src/server/profiles.ts');
const artnet = { enabled: false, host, port: 6454, universe: 0, discovery: false, sync: false };
const settings = { formatVersion: 1, values: {
  server: { host, port, token: '' }, artnet, sacn: { enabled: false }, engine: { thread: 'main' },
} };
const panel = ddpDeviceProfile({ host, label: 'LED Panel', columns: 4, rows: 4 }, 'e2e-panel-4x4');
const fixtures = [
  { id: 1, label: 'Aimed Spot', address: 1, profileId: BUILTIN_PROFILE_ID,
    position: { x: 25, y: 50, height: 60 }, emission: { kind: 'beam', beamAngle: 35, lumen: 1200 } },
  { id: 2, label: 'Room Lamp', address: 13, profileId: BUILTIN_PROFILE_ID,
    position: { x: 35, y: 50, height: 45 }, emission: { kind: 'bulb', lumen: 806 } },
  { id: 3, label: 'LED Panel', profileId: panel.id, position: { x: 25, y: 20, height: 50 },
    output: { protocol: 'ddp', host, device: 'generic' } },
];
const show = { formatVersion: 1, revision: 1, show: { artnet, profiles: [panel], fixtures } };

const roomScene = {
  version: 1,
  name: 'E2E Patched Room',
  bounds: { width: 8, depth: 6, height: 3 },
  rooms: [
    { id: 'main', label: 'Main Room', polygon: [[-4, -3], [4, -3], [4, 3], [-4, 3]], color: '#3a3e48' },
  ],
  objects: [
    {
      id: 'divider-wall',
      label: 'Occluder Wall',
      kind: 'box',
      role: 'wall',
      position: { x: 0, y: 1.5, z: 0 },
      size: { x: 0.14, y: 3.0, z: 5.8 },
      color: '#484c56',
      opacity: 1,
    },
    {
      id: 'glass-panel',
      label: 'Glass Surface',
      kind: 'box',
      role: 'furniture',
      position: { x: 2.0, y: 0.08, z: -1.4 },
      size: { x: 1.8, y: 0.12, z: 1.6 },
      color: '#88ddff',
      opacity: 0.45,
    },
    {
      id: 'solid-panel',
      label: 'Opaque Reference',
      kind: 'box',
      role: 'furniture',
      position: { x: 2.0, y: 0.08, z: 1.4 },
      size: { x: 1.8, y: 0.12, z: 1.6 },
      color: '#88ddff',
      opacity: 1,
    },
  ],
  bindings: [
    {
      id: 'spot-binding',
      fixtureId: 1,
      unit: 0,
      position: { x: -2.0, y: 1.8, z: 0 },
      lightTarget: { x: 2.0, y: 1.8, z: 0 },
      lightTargetConfidence: 'measured',
      confidence: 'measured',
    },
    {
      id: 'bulb-binding',
      fixtureId: 2,
      unit: 0,
      position: { x: -0.9, y: 1.1, z: 0 },
      confidence: 'measured',
    },
    {
      id: 'panel-binding',
      fixtureId: 3,
      unit: 0,
      position: { x: -2.0, y: 1.5, z: -2.0 },
      confidence: 'measured',
    },
  ],
};

fs.writeFileSync(path.join(tempDir, 'settings.json'), JSON.stringify(settings, null, 2));
fs.writeFileSync(path.join(tempDir, 'show.json'), JSON.stringify(show, null, 2));
fs.writeFileSync(path.join(tempDir, 'stage-room.json'), `${JSON.stringify(roomScene)}\n`);

await import('../../server.js');

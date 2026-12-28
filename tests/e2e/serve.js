// Isolated loopback test server for Playwright specs (outputs disabled, synthetic rig + room).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = Number(process.env.E2E_PORT) || 3999;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightshow-e2e-'));

function cleanup() {
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
}

function makePanelProfile() {
  const cells = [];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const base = (y * 4 + x) * 3;
      cells.push({
        name: `Pixel ${y * 4 + x + 1}`,
        channelMap: { red: base, green: base + 1, blue: base + 2 },
        at: { x, y },
      });
    }
  }
  return {
    id: 'e2e-panel-4x4',
    name: 'E2E 4x4 Panel',
    manufacturer: 'Synthetic',
    modeName: 'RGB 4x4',
    channelCount: 48,
    channelMap: {},
    cells,
    grid: { columns: 4, rows: 4 },
  };
}

const settings = {
  formatVersion: 1,
  values: {
    server: { host: '127.0.0.1', port: PORT, token: '', publicUrl: '' },
    artnet: { enabled: false, host: '127.0.0.1', port: 6454, universe: 0, discovery: false, sync: false },
    sacn: { enabled: false, host: '', priority: 100, sourceName: 'E2E', universeOffset: 1, cid: '', interface: '' },
    hue: { bridges: [], latencyMs: 0, strobe: 'flash' },
    midi: { input: '', output: '', controlFeedback: false, clockOutput: '' },
    live: { enabled: false, source: 'loopback', device: '', latencyMs: 0, pythonPath: '' },
    outputs: { armed: false, idleDisarmMin: 15, idleStopMin: 60 },
    safety: { flashLimit: false, hdFlashIntervalMs: 350, photosensitivityAcknowledged: true, strobeMaxLatchSec: 60 },
    engine: { thread: 'main' },
  },
};

const show = {
  formatVersion: 1,
  revision: 1,
  show: {
    artnet: { enabled: false, host: '127.0.0.1', port: 6454, universe: 0, discovery: false, sync: false },
    nextFixtureId: 4,
    profiles: [makePanelProfile()],
    fixtures: [
      {
        id: 1,
        label: 'Aimed Spot',
        address: 1,
        universe: 0,
        profileId: 'cameo-root-par-6-12ch',
        maxBrightness: 255,
        position: { x: 25, y: 50, height: 60 },
        group: 'front',
        emission: { kind: 'beam', beamAngle: 35, lumen: 1200 },
      },
      {
        id: 2,
        label: 'Room Lamp',
        address: 13,
        universe: 0,
        profileId: 'cameo-root-par-6-12ch',
        maxBrightness: 255,
        position: { x: 35, y: 50, height: 45 },
        group: 'room',
        emission: { kind: 'bulb', lumen: 806 },
      },
      {
        id: 3,
        label: 'LED Panel',
        profileId: 'e2e-panel-4x4',
        maxBrightness: 255,
        position: { x: 25, y: 20, height: 50 },
        group: 'back',
        output: { protocol: 'ddp', host: '127.0.0.1', leds: 16, columns: 4 },
      },
    ],
  },
};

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

const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: {
    ...process.env,
    LIGHTSHOW_SUPERVISOR: '0',
    LIGHTSHOW_WLED_READS: '0',
    LIGHTSHOW_DATA_DIR: tempDir,
    LIGHTSHOW_CONFIG_DIR: tempDir,
    LIGHTSHOW_LOG_DIR: tempDir,
  },
});

let exiting = false;
function stop(signal) {
  if (exiting) return;
  exiting = true;
  if (!child.killed) child.kill(signal);
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('exit', cleanup);

child.on('exit', (code) => {
  cleanup();
  process.exit(code ?? 0);
});

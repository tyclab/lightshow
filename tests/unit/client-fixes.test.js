// A client piece without a natural test home: the Disco gate dots, bundled
// by esbuild with a socket that never connects.

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.join(import.meta.dirname, '..', '..');

async function load() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { gateDots } from './public-src/components/AudioMeters.jsx';
      `,
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.js': 'jsx' },
    alias: { 'socket.io-client': path.join(ROOT, 'tests', 'helpers', 'fake-socket-io.js') },
    logLevel: 'silent',
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'client-fixes-')), 'bundle.mjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  return import(file);
}

const ui = await load();

test('Disco gate dots follow band hits', () => {
  // The audio frame's disco block: each band's power, the power that would hit, and whether it hit this frame.
  const disco = { level: [0.4, 0.2, 0.1], gate: [0.3, 0.25, 0.05], hit: [true, false, false], peakHit: false };
  assert.deepStrictEqual(ui.gateDots(disco), [true, false, false]);
  assert.deepStrictEqual(ui.gateDots({ ...disco, hit: [false, false, true] }), [false, false, true]);
  assert.deepStrictEqual(ui.gateDots(null), []);
});

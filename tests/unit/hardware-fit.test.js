import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.join(import.meta.dirname, '..', '..');
const result = await esbuild.build({
  stdin: { contents: `export { hardwareFitRows } from './public-src/components/HardwareFit.jsx';`, resolveDir: ROOT },
  bundle: true, format: 'esm', platform: 'node', write: false, jsx: 'automatic', jsxImportSource: 'preact',
  alias: { 'socket.io-client': path.join(ROOT, 'tests/helpers/fake-socket-io.js') }, logLevel: 'silent',
});
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hardware-fit-'));
const file = path.join(directory, 'bundle.mjs');
fs.writeFileSync(file, result.outputFiles[0].text);
const { hardwareFitRows } = await import(file);
fs.rmSync(directory, { recursive: true, force: true });

const FAST = { kind: 'hd.pulse', params: { cadence: .125 } };
const SLOW = { kind: 'energy.glow', params: {} };
const MACRO = { kind: 'macro', params: { loopBeats: 8, steps: [{ beats: 4, effect: SLOW }, { beats: 4, effect: FAST }] } };
const state = (more = {}) => ({
  bpm: 120, running: false, hardware: { technologies: {}, products: {} },
  fixtures: [1, 2].map((id) => ({ id, label: `Lamp ${id}`, hardware: { maxFlashHz: 2, minTransitionMs: 0 } })),
  ...more,
});

test('shared voices report adaptation for every fixture', () => {
  const fit = hardwareFitRows(state({ voices: [{ id: 'v', spec: FAST, targets: 'shared' }] }));
  assert.deepEqual(fit.rows.map((row) => [row.key, row.mode]), [['v:1', 'slower'], ['v:2', 'slower']]);
  assert.equal(fit.incomplete, false);
});

test('voice targets restrict hardware checks to their fixtures', () => {
  const fit = hardwareFitRows(state({ voices: [{ id: 'v', spec: FAST, targets: [2] }] }));
  assert.deepEqual(fit.rows.map((row) => row.key), ['v:2']);
});

test('hardware fit uses the followed clock tempo', () => {
  const spec = { ...FAST, params: { cadence: .5 } };
  const fit = hardwareFitRows(state({ bpm: 60, clock: { bpm: 120 }, voices: [{ id: 'v', spec }] }));
  assert.deepEqual(fit.rows.map((row) => row.mode), ['slower', 'slower']);
});

test('hidden voices contribute no hardware adaptation rows', () => {
  const fit = hardwareFitRows(state({ voices: [{ id: 'v', spec: FAST, hidden: true }] }));
  assert.deepEqual(fit.rows, []);
});

test('a macro without its live launch phase stays explicitly unknown', () => {
  const fit = hardwareFitRows(state({ clock: { beatPos: 6 }, voices: [{ id: 'v', spec: MACRO, targets: 'shared' }] }));
  assert.deepEqual(fit.rows.map((row) => row.mode), ['unknown', 'unknown']);
  assert.equal(fit.incomplete, true);
});


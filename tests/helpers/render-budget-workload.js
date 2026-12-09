import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addCpuCost, PAIRS, SPATIAL_FRAMES } from './render-budget.js';

const CELLS = 16;
export function calibrate(tries = 5) {
  let best = Infinity;
  let sink = 0;
  for (let t = 0; t < tries; t++) {
    const cpu0 = process.cpuUsage();
    for (let i = 0; i < 1_000_000; i++) sink += Math.sqrt(i) * 1e-9;
    const used = process.cpuUsage(cpu0);
    best = Math.min(best, (used.user + used.system) / 1000);
  }
  if (sink < 0) throw new Error('unreachable');
  return best;
}
const BAR = {
  id: 'budget-bar-16', name: 'Budget bar', channelCount: 2 + CELLS * 4,
  channelMap: { dimmer: 0, strobe: 1 },
  cells: Array.from({ length: CELLS }, (_, i) => ({
    channelMap: { red: 2 + i * 4, green: 3 + i * 4, blue: 4 + i * 4, white: 5 + i * 4 },
  })),
};

// Fresh process per source: reference modules never resolve through the candidate.
export async function measureRenderBudget(sourceRoot, fraction, spatialBlock) {
  assert.ok(Number.isInteger(spatialBlock) && spatialBlock >= 1 && spatialBlock <= PAIRS);
  const load = (path) => import(pathToFileURL(join(sourceRoot, path)).href);
  const { control } = await load('src/server/control.ts');
  const { state } = await load('src/server/state.ts');
  const { renderFrame, resizeFixtureBuffers } = await load('src/server/engine.ts');
  const { getBuffer } = await load('src/server/universes.ts');
  const { conductor } = await load('src/server/conductor.ts');
  const { applyPatch } = await load('src/server/patch.ts');
  const { registerProfile, unregisterProfile } = await load('src/server/profiles.ts');
  const result = { spatialBlock, calibrations: [], rows: [] };
  const measured = [];
  registerProfile(BAR);
  const before = { fixtures: state.fixtures, artnet: state.artnet.enabled, playing: control.playing };
  let beat = 0;
  conductor.setLiveSource(() => ({ beatPos: beat, bpm: 128 }));
  state.artnet.enabled = false;
  control.playing = true;
  try {
    const perUniverse = Math.floor(512 / BAR.channelCount);
    state.fixtures = Array.from({ length: 64 }, (_, i) => ({
      id: i, label: `Bar ${i + 1}`, profileId: BAR.id, maxBrightness: 255, override: null,
      universe: Math.floor(i / perUniverse), address: 1 + (i % perUniverse) * BAR.channelCount,
      position: { x: 5 + (i % 16) * 6, y: 20 + Math.floor(i / 16) * 20 },
    }));
    resizeFixtureBuffers();

    // The renderer clears whole universes in every frame and writes only patched channels. A byte put on a channel
    // nobody is patched to is therefore gone after a batch only if one of that batch's frames rendered, whatever
    // the look shows. It is set and read outside the CPU window.
    const rigUniverses = [...new Set(state.fixtures.map((f) => f.universe))];
    const SPARE = 511;
    assert.ok(perUniverse * BAR.channelCount <= SPARE, 'the last channel of each universe is unpatched');
    const mark = () => { for (const u of rigUniverses) getBuffer(u)[SPARE] = 255; };
    const rendered = () => rigUniverses.every((u) => getBuffer(u)[SPARE] === 0);
    const lit = () => rigUniverses.some((u) => getBuffer(u).some((value) => value > 0));

    const run = (label, patch, frames = 80, batches = 5) => {
      applyPatch({ running: true, masterDimmer: 255, masterBlackout: false, colorA: 1, colorB: 5, colorC: 3, colorD: 8, ...patch });
      const ms = [];
      let cpu = 0, litBatches = 0;
      for (let b = 0; b < batches; b++) {
        mark();
        const cpu0 = process.cpuUsage();
        for (let f = 0; f < frames; f++) {
          beat += 0.1;
          const t0 = performance.now();
          renderFrame();
          ms.push(performance.now() - t0);
        }
        const used = process.cpuUsage(cpu0);
        assert.ok(rendered(), `${label}: no frame of timed batch ${b + 1} reached the renderer`);
        if (lit()) litBatches++;
        const extra = addCpuCost(used, fraction);
        measured.push({ base: { ...used }, extra });
        used.user += extra.user; used.system += extra.system;
        cpu += (used.user + used.system) / 1000 / frames / batches;
      }
      assert.ok(litBatches > 0, `${label}: no timed batch ended on a frame that lights the rig`);
      ms.sort((a, b) => a - b);
      result.rows.push({ group: 'bars', id: label, frames, batches: measured.splice(0),
        cpu,
        mean: ms.reduce((a, b) => a + b, 0) / ms.length,
        p95: ms[Math.floor(ms.length * 0.95)],
      });
    };

    result.calibrations.push(calibrate());
    run('startup', { pattern: 'solid' }, 20, 1);
    assert.ok(getBuffer(0)[2] > 0, 'the startup budget measures the playing solid look');
    run('wave', { pattern: 'wave' });
    run('ribbon', { pattern: 'ribbon', showDynamics: { level: 0.8, width: 0.6, air: 0.5, motion: 0.6 } });
    run('chase', { pattern: 'chase', showDynamics: null });
    run('twinkle', { pattern: 'twinkle' });
    run('gradient', { pattern: 'gradient', pixelMap: 'stage' });
    run('plasma', { pattern: 'plasma', pixelMap: 'mirror' });
    run('comet', { pattern: 'comet', pixelMap: 'bar' });
    run('two-part', { pattern: 'hit', pixelPattern: 'impact', pixelMap: 'stage' });
    run('crossfade', { pattern: 'wave', colorA: 6, fadeMs: 5000 });
  } finally {
    conductor.setLiveSource(null);
    state.fixtures = before.fixtures;
    state.artnet.enabled = before.artnet;
    control.playing = before.playing;
    resizeFixtureBuffers();
    unregisterProfile(BAR.id);
  }

  const { createRenderer } = await load('src/server/renderer.ts');
  const universes = await load('src/server/universes.ts');
  const { V2_PRESETS } = await load('src/shared/effects/v2/presets.ts');
  const { DEMO_AUDIO_SOURCE, DEMO_BPM } = await load('src/shared/demo-track.ts');
  const { runtimeRig } = await load('tests/helpers/runtime-rig.js');
  const { profileOf, rig, space, base } = runtimeRig();
  assert.equal(rig.units.length, 3000);
  result.calibrations.push(calibrate());
  // Beside the presets, the costliest Shell a spec allows: slow rings launched every sixteenth live long.
  const { validateSpec } = await load('src/shared/effects/registry.ts');
  const slowShell = (space, origin) => ({ id: `slow shell ${space} ${origin}`, spec: validateSpec({ kind: 'v2.shell',
    params: { space, origin, speed: 0.05, width: 0.3, trigger: { mode: 'timeline', band: 'full', beatInterval: 1 / 16, threshold: 0.15, reactiveDepth: 1 } } }) });
  const rows = [...V2_PRESETS, slowShell('room', 'anchor'), slowShell('plan', 'anchor'), slowShell('room', 'random'),
    { id: 'room-limited wash', flashLimit: true, spec: validateSpec({ kind: 'v2.wash', palette: ['#FFFFFF'],
      params: { shape: 'envelope', cycleBeats: 0.25, envelope: { attack: 0, hold: 0.04, release: 0.02, curve: 'linear' } } }) }];
  result.spatialCases = rows.map((row) => row.id);
  // A fresh renderer per preset; rendering is deterministic, so a dry run finds the frame it first lights. The 36
  // measured frames start there and hold its light; it must light within the frames all pairs measure together.
  const start = (preset) => {
    const renderer = createRenderer({ profileOf, now: 0 });
    renderer.setSpace(space);
    const store = universes.createUniverseStore(universes.allocateShared());
    const input = { ...base, pattern: preset.id, effect: preset.spec, audioMode: 'reactive', flashLimit: !!preset.flashLimit,
      safety: { acknowledged: true, hdFlashIntervalMs: preset.flashLimit ? 0 : 350 } };
    let frameIndex = 0;
    return (wall) => {
      const now = frameIndex++ * 1000 / 44, beat = now * DEMO_BPM / 60000;
      input.audio = DEMO_AUDIO_SOURCE.frameAt(now);
      const begin = performance.now();
      renderer.frame(input, { beatPos: beat, bpm: DEMO_BPM, epoch: 0 }, now, store);
      wall?.push(performance.now() - begin);
      return base.universes.some((u) => store.getBuffer(u).some((value) => value > 0));
    };
  };
  for (const preset of rows) {
    const dry = start(preset);
    let lightsAt = 0;
    while (!dry() && ++lightsAt < PAIRS * SPATIAL_FRAMES);
    assert.ok(lightsAt < PAIRS * SPATIAL_FRAMES, `${preset.id}: the measured path must write visible bytes`);
    const frame = start(preset);
    for (let f = 0; f < lightsAt; f++) frame();
    let activeFrames = 0;
    const wall = [];
    const cpu0 = process.cpuUsage();
    for (let f = 0; f < SPATIAL_FRAMES; f++) if (frame(wall)) activeFrames++;
    const used = process.cpuUsage(cpu0);
    const extra = addCpuCost(used, fraction);
    measured.push({ base: { ...used }, extra });
    used.user += extra.user; used.system += extra.system;
    assert.ok(activeFrames > 0, `${preset.id}: the measured frames write visible bytes`);
    wall.sort((a, b) => a - b);
    result.rows.push({ group: 'spatial', id: preset.id, frames: SPATIAL_FRAMES, lightsAt, batches: measured.splice(0),
      cpu: (used.user + used.system) / 1000 / SPATIAL_FRAMES,
      mean: wall.reduce((a, b) => a + b, 0) / wall.length, p95: wall[Math.floor(wall.length * 0.95)] });
  }
  return result;
}

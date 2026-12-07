import { ambient, backgroundScope, composeBackground, followColourOf, followFilling, withFollow } from './background.ts';
import type { BackgroundSettings, BackgroundUse } from './background.ts';
import { RAPID_PATTERNS, drawnByTheShow, strobeLevel } from './strobe-fx.ts';
import { outputEmitters } from './emitter-capability.ts';
import { hueEmitterColour } from './hue-colour.ts';
import { isHueProfile } from './hue-lamp.ts';
import { HardwareClock } from './hardware-clock.ts';
import { hueLightMeasure } from './hue-light.ts';
import { OutputGuard } from './output-guard.ts';
import { fixtureLuminance, limitRoomFlashes } from './room-flash.ts';
import { hardwareStrobe } from './hardware-strobe.ts';
import { hardwareOf } from './hardware.ts';
import type { UnitSpace } from './space.ts';
import type { HardwareCaps, HardwareSettings } from './hardware.ts';
import type { Profile } from '../types/rig.ts';
import { fixedColours, colourSlots, resolveGradient } from './palette-model.ts';
import type { PaletteBody } from './palette-model.ts';
import { PATTERN_FUNCS, paletteOf } from './patterns.ts';
import { renderLayer } from './layer.ts';
import { buildRig, rigSignature, isHueLamp } from './rig.ts';
import { EXPRESSION_REST, blendExpression } from './look-math.ts';
import { stepAt, motionAdvance } from './beat-clock.ts';
import { canonical, effectContentKey, relaunchEffect, renderEffectLayer } from './effects/layer.ts';
import { ridesLevel, validateSpec } from './effects/registry.ts';
import { EffectStepper } from './effects/stepper.ts';
import { seedFrom } from './effects/hash.ts';
import { STROBE_FRAME_MS } from './effects/strobe.ts';
import { HD_MASTER_DEFAULTS } from './effects/types.ts';
import { parseHex } from './effects/palette.ts';
import type { AudioFrame } from './effects/audio-frame.ts';
import type { Layout, Rig } from './rig.ts';
import type { UnitLight } from './look-math.ts';
import type { EffectInstance } from './effects/stepper.ts';
import type { EffectSpec, FrameBase, Seed } from './effects/types.ts';
import type { ChannelMap, Colour, Expression, ShowDynamics, StageFixture } from '../types/rig.ts';

/** The look the preview plays, supplied by audition and the effect editor. */
export interface PreviewLook {
  background?: BackgroundSettings;
  basePalette?: PaletteBody | null;
  pattern: string;
  colorA: number;
  colorB: number;
  colorC: number;
  colorD: number;
  bpm: number;
  beatDivision: number;
  split?: number | null;
  pixelMap?: string | null;
  pixelPattern?: string | null;
  pixelSpan?: number | null;
  pixelFrom?: number | null;
  panelPattern?: string | null;
  showDynamics?: ShowDynamics | null;
  [key: string]: unknown;
}

/** A fixture as the preview needs it: where it stands, how bright it may go, and its id for the effects. */
export interface PreviewFixture extends StageFixture {
  id?: number;
  maxBrightness?: number;
}

/** The rig's lights at a moment: one colour per unit, emitter values 0–255. */
export type PreviewSample = (
  positionMs: number,
  fixtures: readonly PreviewFixture[],
  presets: readonly Colour[] | null | undefined,
  rig?: Rig,
) => Colour[];

/** The settings' safety, as the renderer reads it. */
export interface PreviewSafety {
  hdFlashIntervalMs: number;
  acknowledged: boolean;
}

export interface PreviewAudioSource {
  /** Pure, seekable samples at a position in milliseconds; never reads the live audio input. */
  frameAt(positionMs: number): AudioFrame | null;
  modulationAt?(positionMs: number): FrameBase['modulation'];
}

export interface PreviewOptions {
  background?: BackgroundSettings;
  audioSource?: PreviewAudioSource;
  hardware?: HardwareSettings;
  profiles?: Record<string, Profile>;
  resolveEffect?: ((id: string) => EffectSpec | null | undefined) | null;
  /** How Hue lamps take a flash. Absent is 'pulse', as for a renderer input without it. */
  hueStrobe?: 'flash' | 'pulse';
  safety?: Partial<PreviewSafety> | null;
  paletteOverride?: readonly string[] | null;
  basePalette?: PaletteBody | null;
  overridePalette?: PaletteBody | null;
  /** Room metres per unit of the rig being sampled, as the renderer's setSpace; absent is plan-only. */
  space?: UnitSpace | null;
  /** Each light as it emits, as the page reads the rig's DMX: a dimmer channel's level times the emitters.
   * Absent, the emitter channel values the renderer writes. */
  light?: boolean;
}

/** The override's colours, parsed once; anything that is not a list of hex colours is none. */
function overrideOf(hex: PreviewOptions['paletteOverride']): Colour[] | null {
  if (!Array.isArray(hex) || !hex.length) return null;
  try {
    return hex.map((entry) => parseHex(entry));
  } catch {
    return null;
  }
}

interface LayerEntry {
  strobe?: number;
  color: Colour;
  dim: number;
}

const COLOUR_KEYS = ['colorA', 'colorB', 'colorC', 'colorD'] as const;

const OPENING: PreviewLook = {
  pattern: 'solid', colorA: 0, colorB: 0, colorC: 0, colorD: 0, bpm: 120, beatDivision: 1,
};

// The engine's frame (server/frame-clock.ts), which the browser cannot import.
const FRAME_MS = STROBE_FRAME_MS;
// Float rounding of grid times: a moment at 500 ms is the frame at 22 × 1000/44.
const SLACK_MS = 1e-6;
const gridTime = (k: number): number => k * FRAME_MS;
/** The last frame of the grid at or before `ms`. */
const frameAt = (ms: number): number => Math.floor((ms + SLACK_MS) / FRAME_MS);
const CHECKPOINT_FRAMES = 44;
const CHECKPOINTS = 16;
// A copy costs about five frames' stepping: a walk moves to one ahead of it only when that saves more.
const COPY_FRAMES = 8;

// The rig's clock epoch, which a reset of its clock moves: the preview's clock never resets.
const PREVIEW_EPOCH = 0;
// The step the look's pattern counts from: the look starts on beat 0.
const ANCHOR = 0;

/** An object's JSON: read afresh each time, as a caller may change an object it hands over again. */
const contentOf = (value: unknown): string => JSON.stringify(value) ?? 'undefined';

/** Everything a rig built by buildRig draws from its patch and profiles. */
function rigContent(rig: Rig): string {
  // The bars of one profile share their cells' maps: each read once per call.
  const seen = new Map<object, string>();
  const mapOf = (map: ChannelMap) => {
    let text = seen.get(map);
    if (text === undefined) { text = contentOf(map); seen.set(map, text); }
    return text;
  };
  let key = rigSignature(rig.fixtures);
  for (let i = 0; i < rig.fixtures.length; i++) {
    const maps = rig.cellMaps[i];
    key += `#${rig.ranges[i].count};${maps ? maps.map(mapOf).join(',') : ''};${contentOf(rig.grids[i])};${rig.zoned[i] ? 'z' : ''}`;
  }
  return key;
}

/** What the preview reads of each fixture: its id, its trim and whether it is a Hue lamp. */
function fixturesContent(fixtures: readonly PreviewFixture[]): string {
  let key = `${fixtures.length}`;
  for (const f of fixtures) key += JSON.stringify([f.hardware, f.productId, f.admission, f.output?.protocol]) + `|${f.id ?? ''};${f.maxBrightness ?? 255};${isHueLamp(f) ? 'h' : ''}`;
  return key;
}

/** Specs checked once per content: the resolver may hand over the same effect as a new object each time. */
const checked = new Map<string, EffectSpec | null>();
function checkedSpec(raw: unknown): { spec: EffectSpec | null; key: string } {
  if (!raw || typeof raw !== 'object') return { spec: null, key: 'null' };
  const key = canonical(raw);
  if (!checked.has(key)) {
    if (checked.size >= 512) checked.clear();
    let spec: EffectSpec | null;
    try { spec = validateSpec(raw); } catch { spec = null; }
    checked.set(key, spec);
  }
  return { spec: checked.get(key)!, key };
}

/** The cells of a layout with each cell's fixture id and Hue flag, as the renderer's effects read them. */
interface Cells {
  hardware?: HardwareCaps[];
  key: string;
  layout: Layout;
  ids: (number | string)[];
}

interface Env {
  hardware?: HardwareCaps[];
  key: string;
  fixtures: readonly PreviewFixture[];
  presets: readonly Colour[];
  rig: Rig;
  /** The look's pattern as an effect, or null for one the pattern layer draws. */
  spec: EffectSpec | null;
  hue: boolean[];
  cells: Map<string, Cells>;
}

// ── The stepped history ─────────────────────────────────────────────────────

/** Everything a frame of the grid leaves for the next: a checkpoint is a copy of one. */
interface Walk {
  /** The last frame rendered (its index on the grid), or the one before the first. */
  k: number;
  stepper: EffectStepper;
  outputGuard: OutputGuard;
  /** The strobe's permit per lamp, as the renderer keeps it. */
  hardwareClock: HardwareClock;
  expression: Expression;
  phase: number;
  lastBeat: number | null;
  lastNow: number | null;
  lastSweep: number;
  base: { key: string; id: string; kind: string; seed: Seed; startedAtMs: number } | null;
  /** The last frame's lights. */
  output: Colour[] | null;
}

/** A checkpoint's own copy: nothing in it is shared with the walk it came from but what is never changed. */
function copyWalk(w: Walk): Walk {
  return {
    // The output is made afresh and never changed.
    ...w,
    stepper: w.stepper.clone(),
    outputGuard: w.outputGuard.clone(),
    hardwareClock: w.hardwareClock.clone(),
    expression: { ...w.expression },
    base: w.base && { ...w.base },
  };
}

/** A copy of the walk to start from again: the one before the first frame for good, a periodic one while it is used. */
interface Checkpoint { walk: Walk; periodic: boolean; used: number }

const emptyWalk = (k: number, intervalMs: number): Walk => ({
  k, stepper: new EffectStepper(), outputGuard: new OutputGuard(intervalMs), hardwareClock: new HardwareClock(), expression: { ...EXPRESSION_REST }, phase: 0,
  lastBeat: null, lastNow: null, lastSweep: -Infinity, base: null, output: null,
});

/** A light of the layer, as the renderer keeps one (its setUnitColor). */
const unitLight = (c: Colour, dim: number, strobe = 0): UnitLight => ({
  r: c.r, g: c.g, b: c.b, w: c.w || 0, a: c.a || 0, uv: c.uv || 0, dim, strobe,
});

/** The dimmer byte the rig writes for a light at `scale` (renderer.ts writeDimmer), as a reader of its DMX sees it. */
function dimmerByte(scale: number, fine: boolean): number {
  const level = Math.max(0, Math.min(1, scale));
  return fine ? Math.round(level * 65535) >> 8 : Math.round(level * 255);
}

function previewOutput(colour: Colour, scale: number, map: ChannelMap | undefined, profile: Profile | undefined, light = false): Colour {
  const emitters = outputEmitters(colour, scale, map);
  if (map && isHueProfile(profile)) {
    const dimmer = Math.round(Math.max(0, Math.min(255, 255 * scale)));
    return { ...hueEmitterColour(emitters, dimmer, map, profile.hue), w: 0, a: 0, uv: 0 };
  }
  // The rig drives a dimmer at the light's level as well as the emitters (writePar, cellDrive): it emits both.
  const fixture = profile?.channelMap ?? map;
  if (!light || !map || (map.dimmer === undefined && fixture?.dimmer === undefined)) return emitters;
  const k = dimmerByte(scale, fixture?.dimmerFine !== undefined) / 255;
  return { r: Math.round(emitters.r * k), g: Math.round(emitters.g * k), b: Math.round(emitters.b * k),
    w: Math.round(emitters.w * k), a: Math.round(emitters.a * k), uv: Math.round(emitters.uv * k) };
}

/** The lights of one look, playing from 0 ms on the frame grid at the look's own tempo. */
function createPreviewSampler(given: Partial<PreviewLook>, options: PreviewOptions = {}): PreviewSample {
  const hueStrobe = options.hueStrobe === 'flash' ? 'flash' : 'pulse';
  const safetyGiven = options.safety != null;
  const givenInterval = options.safety?.hdFlashIntervalMs;
  const intervalMs = typeof givenInterval === 'number' && Number.isFinite(givenInterval) && givenInterval >= 0 ? givenInterval : 350;
  const acknowledged = options.safety?.acknowledged === true;
  const paletteOverride = options.overridePalette ? fixedColours(options.overridePalette, []) : overrideOf(options.paletteOverride);

  const s: PreviewLook = { ...OPENING, ...(options.background ? { background: options.background } : {}), ...(options.basePalette ? { basePalette: options.basePalette } : {}), ...given };
  const bpm = Math.max(20, s.bpm || 120);
  /** Where the music is at `timeMs`, in beats. */
  const beatAt = (timeMs: number): number => (timeMs / 60000) * bpm;

  /** The look's four colours, resolved against the colour table. */
  const coloursOf = (presets: readonly Colour[]): Colour[] => fixedColours(s.basePalette, COLOUR_KEYS.map((key) => presets[s[key]] || presets[0]));

  /** The Background setting each unit takes: the look's inside its fixture scope, none (as authored) outside it; with `follow` and the
   * fill on, Follow fills the main effect's gaps with that colour. */
  function backgroundOf(rig: Rig, follow: Colour | null): (u: number) => BackgroundUse | undefined {
    const scope = backgroundScope(s.background, rig.cellMaps, (i) => (rig.fixtures[i] as PreviewFixture | undefined)?.id);
    const scoped = follow && followFilling(s.background) ? withFollow(s.background!, follow) : s.background;
    return (u) => (!scope || scope[rig.units[u].fixture] ? scoped : undefined);
  }

  // As the renderer: a classic program that strikes flashes stays dark until the photosensitivity acknowledgement.
  const held = (id: string | null | undefined): boolean => safetyGiven && !acknowledged && !!id && RAPID_PATTERNS.has(id);

  function drawPattern(positionMs: number, rig: Rig, colors: Colour[], expr: Expression, phase: number, hardware?: HardwareCaps[], hardwareClock?: HardwareClock): LayerEntry[] {
    const division = Math.max(1, s.beatDivision || 1);
    const beatPos = beatAt(positionMs);
    const step = stepAt(beatPos, ANCHOR, division);
    colors = colourSlots(paletteOverride ?? colors);
    const settingsOf = backgroundOf(rig, colors[0]);
    const layer: LayerEntry[] = rig.units.map(() => ({ color: colors[0], dim: 0 }));
    renderLayer(rig, {
      pattern: PATTERN_FUNCS[s.pattern] ? s.pattern : 'solid',
      colors,
      gradient: resolveGradient(paletteOverride ? options.overridePalette : s.basePalette, colors),
      split: s.split,
      pixelMap: s.pixelMap,
      pixelPattern: s.pixelPattern && PATTERN_FUNCS[s.pixelPattern] ? s.pixelPattern : null,
      pixelSpan: s.pixelSpan ?? null,
      pixelFrom: s.pixelFrom ?? null,
      panelPattern: s.panelPattern && PATTERN_FUNCS[s.panelPattern] ? s.panelPattern : null,
    }, {
      beatPos,
      step,
      anchor: ANCHOR,
      division,
      phase,
      expression: expr,
      dynamicsOn: !!s.showDynamics,
      bpm,
      hueStrobe, hardware, hardwareClock,
      fixtureCount: rig.fixtures.length,
      twinkle: rig.units.map(() => 0),
      pixelTwinkle: rig.units.map(() => 0),
      panelTwinkle: rig.units.map(() => 0),
    }, (u, color, dim, strobe, background) => {
      const resolved = composeBackground(color, dim / 255, background, settingsOf(u));
      layer[u] = { color: resolved.colour, dim: resolved.level * 255, strobe };
    }, { skipPattern: held(s.pattern), skipPixelPattern: held(s.pixelPattern), skipPanelPattern: held(s.panelPattern) });
    return layer;
  }

  // ── The stepped look ──────────────────────────────────────────────────────

  let env: Env | null = null;
  let walk: Walk | null = null;
  let checkpoints: Checkpoint[] = [];
  let periodicCount = 0;
  let uses = 0;
  let tail: { positionMs: number; output: Colour[] } | null = null;

  /** The environment of this sample: the same one while its content is the same. */
  function environment(fixtures: readonly PreviewFixture[], presets: readonly Colour[], rig: Rig): Env {
    const { spec, key: effectKey } = options.resolveEffect ? checkedSpec(options.resolveEffect(s.pattern)) : { spec: null, key: 'null' };
    const key = `${effectKey}\n${fixturesContent(fixtures)}\n${rigContent(rig)}\n${presets.map(contentOf).join(',')}`;
    if (env && env.key === key) {
      // The same content: keep the history, but read this call's objects.
      env.fixtures = fixtures; env.presets = presets; env.rig = rig;
      return env;
    }
    env = { key, fixtures, presets, rig, spec, hue: rig.hue, cells: new Map(),
      hardware: options.hardware ? fixtures.map((f) => hardwareOf(f, options.profiles?.[f.profileId ?? ''], options.hardware)) : undefined };
    forgetHistory();
    return env;
  }

  function forgetHistory(): void {
    walk = null;
    checkpoints = [];
    periodicCount = 0;
    tail = null;
  }

  /** A layout's cells with their current fixture ids and Hue flags, as renderer.ts effectCells. */
  function cellsOf(e: Env, key: string, layout: () => Layout): Cells {
    let cells = e.cells.get(key);
    if (!cells) {
      const base = layout();
      const { list } = base.units;
      const ids = list.map((u) => { const i = e.rig.units[u].fixture; return e.fixtures[i]?.id ?? `#${i}`; });
      const flags = list.map((u) => e.hue[e.rig.units[u].fixture]);
      const noFlash = flags.some(Boolean) ? flags : null;
      cells = { key, layout: { ...base, units: { ...base.units, noFlash } }, ids,
        hardware: e.hardware && list.map((u) => e.hardware![e.rig.units[u].fixture]) };
      e.cells.set(key, cells);
    }
    return cells;
  }

  function render(w: Walk, t: number, e: Env, lights: boolean): Colour[] | null {
    const { fixtures, presets, rig, spec } = e;
    const dt = w.lastNow === null ? 0 : Math.max(0, t - w.lastNow);
    w.lastNow = t;
    const target = s.showDynamics || null;
    w.expression = blendExpression(w.expression, target, Math.min(0.25, dt / 1000));
    const beatPos = beatAt(t);
    const dBeats = w.lastBeat !== null ? Math.min(4, Math.max(0, beatPos - w.lastBeat)) : 0;
    w.lastBeat = beatPos;
    w.phase = (w.phase + motionAdvance(dBeats, w.expression.motion)) % 1;
    if (t - w.lastSweep >= 1000 || t < w.lastSweep) {
      w.stepper.sweep(t);
      w.lastSweep = t;
    }
    w.outputGuard.setInterval(intervalMs);

    const colors = coloursOf(presets);
    const settingsOf = backgroundOf(rig, followColourOf(spec, paletteOverride, colors[0]));
    const n = rig.units.length;
    const units: UnitLight[] = new Array<UnitLight>(n);
    const baseKind: (string | null)[] = new Array<string | null>(n).fill(null);
    const baseOwner: (string | undefined)[] = new Array(n);

    if (spec) {
      const fb: FrameBase = {
        beatPos, bpm, nowMs: t, dtMs: dt, anchorBeat: 0, lookPalette: s.basePalette?.gradients?.length ? colors : paletteOf({ colors }), paletteOverride,
        lookGradient: s.basePalette, overrideGradient: options.overridePalette,
        audio: options.audioSource?.frameAt(t) ?? null, audioMode: options.audioSource ? 'reactive' : 'tempo',
        modulation: {
          ...options.audioSource?.modulationAt?.(t),
          ...(s.pixelSpan ? { sectionProgress: Math.max(0, Math.min(1, (s.pixelFrom ?? 0)
            + (beatPos - ANCHOR / Math.max(1, s.beatDivision)) / s.pixelSpan)) } : {}),
        },
        master: { ...HD_MASTER_DEFAULTS }, seed: [0, 0, 0, 0], acknowledged, hueStrobe,
        manualStrobeActive: false, expressionLevel: w.expression.level,
        unitSpace: options.space && options.space.n === n ? options.space : null,
      };
      // The base effect over the look's split cells, launched as the
      // renderer launches it, the split look's wash holding colour B.
      const split = s.split ?? null;
      const pixelMap = s.pixelMap ?? 'stage';
      const cells = cellsOf(e, `${split}|${pixelMap}`, () => rig.layout(split, pixelMap));
      const division = Math.max(1, s.beatDivision || 1);
      const id = `base:${s.pattern}:${ANCHOR}`;
      // Keyed as the renderer keys it: new content or a new layout launches it again.
      const key = canonical([id, effectContentKey(spec), cells.key, PREVIEW_EPOCH]);
      if (!w.base || w.base.key !== key) {
        relaunchEffect(w.stepper, w.base, id, spec.kind);
        w.base = { key, id, kind: spec.kind, seed: seedFrom(id), startedAtMs: t };
      }
      const instance: EffectInstance = { id, spec, seed: w.base.seed, anchorBeat: ANCHOR / division, startedAtMs: w.base.startedAtMs, targets: null };
      const modulation = s.pixelSpan ? { ...fb.modulation, spanProgress: fb.modulation?.sectionProgress } : fb.modulation;
      renderEffectLayer(rig, cells.layout, { ...fb, modulation, fixtureIds: cells.ids, hardware: cells.hardware }, instance, w.stepper, (u, colour, dim, strobe, kind, owner, background) => {
        const resolved = composeBackground(colour, dim / 255, background, settingsOf(u));
        units[u] = unitLight(resolved.colour, resolved.level * 255, strobe);
        baseKind[u] = kind;
        baseOwner[u] = owner;
      });
      for (const i of cells.layout.wash) {
        const { start, count } = rig.ranges[i];
        for (let u = start; u < start + count; u++) {
          const colour = colourSlots(paletteOverride ?? colors)[1];
          const resolved = composeBackground(colour, 1, ambient(colour, 1), settingsOf(u));
          units[u] = unitLight(resolved.colour, resolved.level * 255); baseKind[u] = null;
        }
      }
    } else {
      const layer = drawPattern(t, rig, colors, w.expression, w.phase, e.hardware, w.hardwareClock);
      for (let u = 0; u < n; u++) units[u] = unitLight(layer[u].color, layer[u].dim, layer[u].strobe);
    }

    const cols: Colour[] = new Array<Colour>(n);
    const dims: number[] = new Array<number>(n);
    const flashes: number[] = new Array(n);
    for (let u = 0; u < n; u++) {
      const layer = units[u];
      cols[u] = layer;
      // Glow rides the level on its own curve (renderer.ts lightOf): not multiplied again.
      const rides = ridesLevel(baseKind[u]);
      dims[u] = target?.level === 0 ? 0 : layer.dim * (rides ? 1 : w.expression.level);
      flashes[u] = s.pattern === 'strobe' ? Number(s.strobeSpeed) || 0 : layer.strobe;
    }
    const programs = new Array<boolean>(n).fill(false);
    for (let u = 0; u < n; u++) {
      const fixture = rig.units[u].fixture;
      const fn = String(s.strobeFunction ?? 'standard');
      if (!drawnByTheShow(fn) || !(flashes[u] > 0)) continue;
      programs[u] = true;
      const caps = e.hardware?.[fixture] ?? hardwareOf(fixtures[fixture], options.profiles?.[fixtures[fixture]?.profileId ?? ''], options.hardware);
      const maxHz = Math.min(caps.maxFlashHz, s.flashLimit ? 3 : Infinity);
      dims[u] *= strobeLevel(fn, flashes[u], beatPos, bpm, u, maxHz > 0 ? 1000 / maxHz : Infinity);
    }
    if (e.hardware) for (let u = 0; u < n; u++) {
      const { fixture: i, cell } = rig.units[u];
      const owner = spec ? baseOwner[u] ?? 'base:excluded' : `legacy:${s.pattern}`;
      const cut = baseKind[u] === 'energy.kill' || target?.level === 0;
      const guardedLight = w.outputGuard.light(`${fixtures[i]?.id ?? i}:${cell}`, cols[u], dims[u], t, e.hardware[i], owner, cut);
      cols[u] = guardedLight.colour; dims[u] = guardedLight.dim;
      if (e.hardware[i].technology !== 'hue' && !programs[u]) {
        const planned = hardwareStrobe(flashes[u], e.hardware[i], t, s.flashLimit ? 3 : undefined);
        if (w.outputGuard.nativeLevel(String(fixtures[i]?.id ?? i), planned.previewLevel, t,
          { ...e.hardware[i], maxFlashHz: Math.min(e.hardware[i].maxFlashHz, s.flashLimit ? 3 : Infinity), minTransitionMs: 0 }, planned.cycle) === 0) dims[u] = 0;
      }
    }
    for (let u = 0; u < n; u++) {
      const trim = (fixtures[rig.units[u].fixture]?.maxBrightness ?? 255) / 255;
      dims[u] = w.outputGuard.effectLevel(u, dims[u], trim, baseKind[u], t);
    }

    if (s.flashLimit) {
      const all = rig.ranges.map(({ start, count }) => Array.from({ length: count }, (_, c) => ({ col: cols[start + c], dim: dims[start + c] })));
      const measure = (gain = 1) => all.reduce((sum, lights, i) => sum + fixtureLuminance(lights,
        options.profiles?.[fixtures[i]?.profileId ?? ''] ?? { channelMap: { red: 0, green: 1, blue: 2 } },
        rig.cellMaps[i], (fixtures[i]?.maxBrightness ?? 255) / 255, gain), 0) / Math.max(1, all.length);
      limitRoomFlashes(w.outputGuard, measure, (gain) => {
        for (let i = 0; i < all.length; i++) for (let c = 0; c < all[i].length; c++) {
          const dim = Math.min(255, all[i][c].dim * gain);
          all[i][c].dim = dim; dims[rig.ranges[i].start + c] = dim;
        }
      }, t);
    }

    if (e.hardware) for (let u = 0; u < n; u++) {
      const { fixture: i, cell } = rig.units[u], fixture = fixtures[i], caps = e.hardware[i];
      const profile = options.profiles?.[fixture?.profileId ?? ''];
      if (caps.technology !== 'hue' || !profile) continue;
      const owner = spec ? baseOwner[u] ?? 'base:excluded' : `legacy:${s.pattern}`;
      const cut = baseKind[u] === 'energy.kill' || target?.level === 0;
      const map = rig.cellMaps[i]?.[cell] ?? profile.channelMap;
      if (!programs[u]) {
        const planned = hardwareStrobe(flashes[u], caps, t, s.flashLimit ? 3 : undefined);
        if (w.outputGuard.nativeLevel(String(fixture.id), planned.previewLevel, t,
          { ...caps, maxFlashHz: Math.min(caps.maxFlashHz, s.flashLimit ? 3 : Infinity), minTransitionMs: 0 }, planned.cycle) === 0) dims[u] = 0;
      }
      const guardedLight = w.outputGuard.measuredLight(`${fixture?.id ?? i}:${cell}`, cols[u], dims[u], t, caps, owner, cut,
        hueLightMeasure(profile, map), (fixture.maxBrightness ?? 255) / 255);
      cols[u] = guardedLight.colour; dims[u] = guardedLight.dim;
    }
    if (!lights) return null;
    const out = new Array<Colour>(n);
    for (let u = 0; u < n; u++) {
      const { fixture: i, cell } = rig.units[u];
      const scale = (dims[u] / 255) * ((fixtures[i]?.maxBrightness ?? 255) / 255);
      const profile = options.profiles?.[fixtures[i]?.profileId ?? ''];
      out[u] = previewOutput(cols[u], scale, rig.cellMaps[i]?.[cell] ?? profile?.channelMap, profile, options.light);
    }
    return out;
  }

  /** Where the checkpoint of frame `k` is, or would go: the first index past every one at or before it. */
  function checkpointIndex(k: number): number {
    let lo = 0, hi = checkpoints.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (checkpoints[mid].walk.k <= k) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /** Keep a copy of the walk as it stands, unless one of its frame is kept already (which counts as used). */
  function keep(w: Walk): void {
    const at = checkpointIndex(w.k);
    const kept = checkpoints[at - 1];
    if (kept?.walk.k === w.k) { kept.used = ++uses; return; }
    checkpoints.splice(at, 0, { walk: copyWalk(w), periodic: true, used: ++uses });
    if (++periodicCount <= CHECKPOINTS) return;
    // Too many kept every second: the one used longest ago goes.
    let oldest = -1;
    for (let i = 0; i < checkpoints.length; i++) {
      if (checkpoints[i].periodic && (oldest < 0 || checkpoints[i].used < checkpoints[oldest].used)) oldest = i;
    }
    checkpoints.splice(oldest, 1);
    periodicCount--;
  }

  /** The walk at frame `k`, with that frame's lights: its last frame is rendered with them, as each kept second's is. */
  function walkTo(k: number, e: Env): Walk {
    if (!checkpoints.length) checkpoints.push({ walk: emptyWalk(-1, intervalMs), periodic: false, used: 0 });
    if (walk && walk.k === k) return walk;
    const from = checkpoints[checkpointIndex(k) - 1];
    // Back in time, or a copy far enough ahead of the walk: start from the copy.
    if (!walk || walk.k > k || from.walk.k > walk.k + COPY_FRAMES) {
      walk = copyWalk(from.walk);
      from.used = ++uses;
    }
    while (walk.k < k) {
      const next = walk.k + 1;
      const t = gridTime(next);
      // A second's frame is kept with its lights, so that frame can be shown from it.
      const periodic = next % CHECKPOINT_FRAMES === 0 && k - next < CHECKPOINTS * CHECKPOINT_FRAMES;
      walk.output = render(walk, t, e, next === k || periodic);
      walk.k = next;
      if (periodic) keep(walk);
    }
    return walk;
  }

  /** The look at `positionMs`. */
  function sampleStepped(positionMs: number, e: Env): Colour[] {
    const k = frameAt(positionMs);
    // A frame of the grid; anything else renders on a copy.
    if (Math.abs(positionMs - gridTime(k)) <= SLACK_MS) return copyOut(walkTo(k, e).output!);
    if (tail && tail.positionMs === positionMs) return copyOut(tail.output);
    // Between two frames: the frame before, then this moment on a copy that is thrown away.
    const copy = copyWalk(walkTo(k, e));
    const output = render(copy, positionMs, e, true)!;
    tail = { positionMs, output };
    return copyOut(output);
  }

  return (positionMs, fixtures, presets, rig = buildRig(fixtures, () => null)) => {
    // Before the look begins (or no colours to show): nothing plays.
    if (!presets?.length || !(0 <= positionMs + SLACK_MS)) return dark(rig);
    return sampleStepped(positionMs, environment(fixtures, presets, rig));
  };
}

/** Every light dark, before the look begins. */
const dark = (rig: Rig): Colour[] => rig.units.map(() => ({ r: 0, g: 0, b: 0 }));

/** The caller's own copy of a frame's lights. */
const copyOut = (lights: readonly Colour[]): Colour[] => lights.map((c) => ({ ...c }));


export {
  createPreviewSampler,
};

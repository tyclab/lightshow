import { z } from 'zod';
import type { MusicalTime } from './conductor.ts';
import { HttpError } from '../errors.ts';
import { validate } from './validation.ts';

type Axis = 'tempo' | 'brightness';

/**
 * Timed changes of the tempo or the master. `period` counts beats
 * for brightness and seconds for tempo; `target` is where target mode goes.
 */
export interface Automation {
  mode: 'none' | 'target' | 'triangle' | 'sawtooth' | 'sine';
  period: number;
  min: number;
  max: number;
  growing: boolean;
  target?: number;
}

/** What an automation changes on the rig, applied as one patch a frame: the tempo, the master. */
export interface AutomationPatch { bpm?: number; masterDimmer?: number }

/** One automation, in the units of what it moves: tempo 20–300, the master 0–255. The period runs 1 to 512. */
function automationSchema({ min, max }: { min: number; max: number }) {
  const value = z.number().min(min).max(max);
  return z.object({
    mode: z.enum(['none', 'target', 'triangle', 'sawtooth', 'sine']),
    period: z.number().int().min(1).max(512),
    min: value,
    max: value,
    growing: z.boolean().default(true),
    target: value.optional(),
  }).strict().superRefine((a, ctx) => {
    if (a.min > a.max) ctx.addIssue({ code: 'custom', path: ['min'], message: 'is above max' });
    if (a.mode === 'target' && a.target === undefined) ctx.addIssue({ code: 'custom', path: ['target'], message: 'target mode needs a target' });
  }).nullable().default(null);
}

const SCHEMAS = { tempo: automationSchema({ min: 20, max: 300 }), brightness: automationSchema({ min: 0, max: 255 }) };

/**
 * The automation timer: where an automation stands `elapsed` into it (beats for
 * the master, seconds for the tempo), having started from `from`, the value
 * there when it began. Null for none.
 *
 * Target goes from `from` to its target in a straight line over one period,
 * then holds it. The cycles start from `from` (held inside min..max), up when
 * `growing`, down when not: the triangle's period is one leg, there and back
 * takes two; the sawtooth's and the sine's a whole cycle. The sawtooth's
 * wrap point belongs to the start of its next cycle.
 */
export function automationValue(a: Automation, from: number, elapsed: number): number | null {
  const t = Math.max(0, elapsed) / a.period;
  if (a.mode === 'none') return null;
  if (a.mode === 'target') {
    const target = a.target ?? from;
    return t >= 1 ? target : from + (target - from) * t;
  }
  const span = a.max - a.min;
  if (!(span > 0)) return a.min;
  const x = Math.max(0, Math.min(1, (from - a.min) / span));
  let v: number;
  if (a.mode === 'triangle') {
    const p = (((a.growing ? x : 2 - x) + t) % 2 + 2) % 2;
    v = p <= 1 ? p : 2 - p;
  } else if (a.mode === 'sawtooth') {
    v = (((a.growing ? x + t : x - t) % 1) + 1) % 1;
  } else {
    const start = Math.acos(2 * x - 1);
    v = (1 + Math.cos((a.growing ? 2 * Math.PI - start : start) + 2 * Math.PI * t)) / 2;
  }
  return a.min + v * span;
}

interface Run { settings: Automation; from: number; startMs: number; elapsedBeats: number; last: MusicalTime | null; armed: boolean }
interface Context { bpm: number; masterDimmer: number; running: boolean; masterBlackout: boolean; armed: boolean }

export class LiveAutomation {
  private runs: Record<Axis, Run | null> = { tempo: null, brightness: null };
  private readonly current: () => Context;
  private readonly apply: (patch: AutomationPatch) => void;
  private readonly now: () => number;

  constructor(current: () => Context, apply: (patch: AutomationPatch) => void, now = () => performance.now()) {
    this.current = current; this.apply = apply; this.now = now;
  }

  start(axis: Axis, raw: unknown): void {
    if (axis !== 'tempo' && axis !== 'brightness') throw new HttpError(400, 'Choose tempo or brightness');
    const settings = validate(SCHEMAS[axis], raw, `${axis} automation`);
    if (!settings || settings.mode === 'none') { this.runs[axis] = null; return; }
    const state = this.current();
    if (!state.running || state.masterBlackout) throw new HttpError(409, 'Resume the look and release blackout before starting live automation.');
    this.runs[axis] = { settings, from: axis === 'tempo' ? state.bpm : state.masterDimmer,
      startMs: this.now(), elapsedBeats: 0, last: null, armed: state.armed };
  }

  stop(axis?: Axis): void {
    if (axis) this.runs[axis] = null;
    else this.runs = { tempo: null, brightness: null };
  }

  handEdit({ bpm, masterDimmer }: { bpm: boolean; masterDimmer: boolean }): void {
    if (bpm) this.stop('tempo');
    if (masterDimmer) this.stop('brightness');
  }

  status() {
    return { tempo: this.runs.tempo ? structuredClone(this.runs.tempo.settings) : null,
      brightness: this.runs.brightness ? structuredClone(this.runs.brightness.settings) : null };
  }

  frame(reading: MusicalTime): boolean {
    if (!this.runs.tempo && !this.runs.brightness) return false;
    const state = this.current();
    if (!state.running || state.masterBlackout) { this.stop(); return true; }
    const patch: AutomationPatch = {};
    for (const axis of ['tempo', 'brightness'] as const) {
      const run = this.runs[axis];
      if (!run) continue;
      if (run.armed && !state.armed) { this.stop(axis); continue; }
      run.armed = state.armed;
      if (run.last?.epoch === reading.epoch) run.elapsedBeats += Math.max(0, reading.beatPos - run.last.beatPos);
      // Do not count a clock handover or backward correction twice.
      run.last = run.last?.epoch === reading.epoch && run.last.beatPos > reading.beatPos ? run.last : { ...reading };
      const elapsed = axis === 'tempo' ? Math.max(0, this.now() - run.startMs) / 1000 : run.elapsedBeats;
      const value = automationValue(run.settings, run.from, elapsed);
      if (value !== null) {
        if (axis === 'tempo') patch.bpm = Math.max(20, Math.min(300, Math.round(value * 100) / 100));
        else patch.masterDimmer = Math.max(0, Math.min(255, Math.round(value)));
      }
      if (run.settings.mode === 'target' && elapsed >= run.settings.period) this.stop(axis);
    }
    if (Object.keys(patch).length) this.apply(patch);
    return true;
  }
}

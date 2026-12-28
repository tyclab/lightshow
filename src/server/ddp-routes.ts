import { footprintOf, isWled, stripOf } from '../shared/placement.ts';
import { DDP_PORT } from './ddp.ts';
import { openrgbConflict } from './openrgb-routes.ts';
import type { LedOrder } from './wled-order.ts';
import type { DdpOutput, Fixture, Profile } from '../types/rig.ts';

export interface DdpRoute {
  host: string;
  port: number;
  rgbw: boolean;
  parts: { universe: number; from: number; bytes: number }[];
  runs: LedRun[];
  spread?: Spread;
  /** Set for a WLED that takes its frames in LED order (wled-order.ts): what goes out in place of `runs`. */
  wired?: Wired;
}

export interface LedRun { at: number; count: number }

/** A route's LEDs in the lamp's own order: `from[i]` is the place in the route's canvas data of the i-th LED sent. */
export interface Wired {
  from: Int32Array;
  runs: LedRun[];
}

export interface Spread {
  cells: number;
  leds: number;
  columns: number | null;
  areas?: [number, number, number, number][];
  white?: number[];
}

type ProfileOf = (fixture: Pick<Fixture, 'profileId'>) => Profile;
type UniverseOf = (fixture: Pick<Fixture, 'universe'>) => number;

function ddpRoutes(fixtures: readonly Fixture[], profileOf: ProfileOf, universeOf: UniverseOf,
  orderOf: (host: string) => LedOrder = () => null): DdpRoute[] {
  const routes: DdpRoute[] = [];
  for (const fix of fixtures) {
    const output = fix.output;
    if (!output || output.protocol !== 'ddp') continue;
    const profile = profileOf(fix);
    const parts = footprintOf(universeOf(fix), fix.address, profile)
      .map((part) => ({ universe: part.universe, from: part.first - 1, bytes: part.last - part.first + 1 }));
    const width = pixelWidth(profile) || profile.channelCount;
    const spread = spreadOf(output, profile, width), runs = runsOf(output, profile, width);
    const order = isWled(fix) ? orderOf(output.host) : null;
    routes.push({
      host: output.host, port: output.port ?? DDP_PORT, rgbw: width === 4, parts, runs,
      ...(spread ? { spread } : {}), ...(order ? { wired: wiredOf(order, runs) } : {}),
    });
  }
  return routes;
}

function pixelsOf(profile: Profile, width: number): number {
  return Math.max(1, Math.round(profile.channelCount / Math.max(1, width)));
}

const wirings = new WeakMap<object, Map<string, Wired>>();

/** Runs of canvas cells as runs of the LEDs behind them, worked out once for each order read. */
function wiredOf(order: NonNullable<LedOrder>, runs: readonly LedRun[]): Wired {
  const key = runs.map((run) => `${run.at}+${run.count}`).join();
  const known = wirings.get(order) ?? new Map<string, Wired>();
  wirings.set(order, known);
  let wired = known.get(key);
  if (!wired) known.set(key, wired = wire(order, runs));
  return wired;
}

function wire(order: NonNullable<LedOrder>, runs: readonly LedRun[]): Wired {
  const place = new Map<number, number>();
  let k = 0;
  // Of two cells on one LED the later one shows, as in WLED's show().
  for (const run of runs) for (let i = 0; i < run.count; i++, k++) if (order[run.at + i] >= 0) place.set(order[run.at + i], k);
  const leds = [...place.keys()].sort((a, b) => a - b), out: LedRun[] = [];
  for (const led of leds) {
    const last = out[out.length - 1];
    if (last && last.at + last.count === led) last.count++;
    else out.push({ at: led, count: 1 });
  }
  return { from: Int32Array.from(leds, (led) => place.get(led) as number), runs: out };
}

function wiredPixels(pixels: Uint8Array, width: number, { from }: Wired): Uint8Array {
  const out = new Uint8Array(from.length * width);
  for (let i = 0; i < from.length; i++) for (let c = 0; c < width; c++) out[i * width + c] = pixels[from[i] * width + c];
  return out;
}

function runsOf(output: DdpOutput, profile: Profile, width: number): LedRun[] {
  const at = output.at ?? 0;
  const pixels = pixelsOf(profile, width);
  const leds = output.leds && output.leds > pixels ? output.leds : pixels;
  const columns = leds !== pixels ? output.columns : profile.grid && profile.grid.columns * profile.grid.rows === pixels ? profile.grid.columns : undefined;
  if (output.rowStride && columns && leds % columns === 0 && output.rowStride > columns) {
    return Array.from({ length: leds / columns }, (_, r) => ({ at: at + r * (output.rowStride as number), count: columns }));
  }
  return [{ at, count: leds }];
}

function spreadOf(output: DdpOutput, profile: Profile, width: number): Spread | null {
  const cells = pixelsOf(profile, width);
  if (!output.leds || output.leds <= cells) return null;
  const columns = output.columns && output.leds % output.columns === 0 ? output.columns : null;
  const white = (profile.cells || []).flatMap((cell, c) => (cell.channelMap.white !== undefined && cell.channelMap.red === undefined ? [c] : []));
  return {
    cells, leds: output.leds, columns,
    ...(columns && output.areas && output.areas.length === cells ? { areas: output.areas } : {}),
    ...(white.length ? { white } : {}),
  };
}

/** The cell each LED of a spread shows, -1 for none: what spreadPixels sends and the Stage's supply model counts. */
function spreadOwners(spread: Spread): Int32Array {
  if (spread.areas && spread.columns) return areaOwners(spread.areas, spread.columns, spread.leds);
  const owner = new Int32Array(spread.leds), n = spread.cells;
  for (let i = 0; i < spread.leds; i++) {
    owner[i] = spread.columns ? Math.floor(((i % spread.columns) * n) / spread.columns) : Math.floor((i * n) / spread.leds);
  }
  return owner;
}

function spreadPixels(cells: Uint8Array, width: number, spread: Spread): Uint8Array {
  const out = new Uint8Array(spread.leds * width);
  const owner = spreadOwners(spread);
  const white = spread.white && width === 3 ? new Set(spread.white) : null;
  for (let i = 0; i < spread.leds; i++) {
    const cell = owner[i];
    if (cell < 0) continue;
    if (white && white.has(cell)) out.fill(cells[cell * width], i * width, i * width + width);
    else out.set(cells.subarray(cell * width, cell * width + width), i * width);
  }
  return out;
}

function areaOwners(areas: readonly [number, number, number, number][], columns: number, leds: number): Int32Array {
  const owner = new Int32Array(leds).fill(-1);
  areas.forEach(([x, y, w, h], c) => {
    for (let r = y; r < y + h; r++) {
      for (let k = x; k < Math.min(columns, x + w); k++) {
        const i = r * columns + k;
        if (i < leds) owner[i] = c;
      }
    }
  });
  return owner;
}

function pixelWidth(profile: Profile): number {
  const strip = stripOf(profile);
  if (strip) return strip.width;
  const cells = profile.cells;
  if (!Array.isArray(cells) || cells.length < 2) return 0;
  const width = profile.channelCount / cells.length;
  return Number.isInteger(width) ? width : 0;
}

function ddpConflict(fixtures: readonly Fixture[], profileOf: ProfileOf): string | null {
  const twice = openrgbConflict(fixtures);
  if (twice) return twice;

  const leds = new Map<string, { fixture: Fixture; from: number; to: number }[]>();
  for (const fix of fixtures) {
    const output = fix.output;
    if (!output || output.protocol !== 'ddp') continue;
    const profile = profileOf(fix);
    const key = `${output.host.toLowerCase()}:${output.port ?? DDP_PORT}`;
    const taken = leds.get(key) || [];
    for (const run of runsOf(output, profile, pixelWidth(profile) || profile.channelCount)) {
      const clash = taken.find((t) => t.fixture !== fix && run.at <= t.to && t.from <= run.at + run.count - 1);
      if (clash) {
        return `"${fix.label}" and "${clash.fixture.label}" both drive LEDs ${Math.max(run.at, clash.from) + 1}–`
          + `${Math.min(run.at + run.count - 1, clash.to) + 1} of the WLED at ${output.host}; give each a segment of its own`;
      }
      taken.push({ fixture: fix, from: run.at, to: run.at + run.count - 1 });
    }
    leds.set(key, taken);
  }
  return null;
}

export {
  ddpRoutes,
  ddpConflict,
  runsOf,
  spreadOf,
  spreadOwners,
  spreadPixels,
  wiredOf,
  wiredPixels,
  pixelWidth,
};

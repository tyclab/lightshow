// The live director's helpers (live-director.ts): which looks an automatic show may pick, which to pick for what
// is playing, and the burst a drop gets.

import { V2_PRESETS } from '../shared/effects/v2/presets.ts';
import { requiresAcknowledgement } from '../shared/effects/registry.ts';

/** What is playing, each level 0 to 1: the director reads it off the live bands (live-director.ts onReading). */
export interface Character {
  kick: number;
  bassline: number;
  vocal: number;
  hats: number;
  texture: number;
  energy: number;
  pulse: number;
}

/** The energy effect a drop's burst plays (presets.ts ENERGY_EFFECTS): never one in white, which plays only when picked. */
export type BurstKind = 'color-strobe' | 'glow';

const RHYTHMIC = new Set(['chase', 'runner', 'pairs', 'ping-pong',
  'split', 'sections', 'stack-up', 'random-flash', 'hit', 'color-cycle', 'comet', 'burst', 'drums']);
const FLOWY = new Set(['solid', 'fade', 'wave', 'sparkle', 'twinkle', 'gradient', 'plasma']);

const SPATIAL_MATCH: Record<string, string[]> = {
  solid: ['v2.wash'], fade: ['v2.breathe'], ribbon: ['v2.lightOrbs', 'v2.aurora'],
  wave: ['v2.grooveWave', 'v2.doubleWave'], gradient: ['v2.bigRoomWave'], plasma: ['v2.noise', 'v2.fire'],
  twinkle: ['v2.scatterGrow'], sparkle: ['v2.scatterFade', 'v2.rain'],
  chase: ['v2.chase', 'v2.surround', 'v2.beacon'], runner: ['v2.pathRunner', 'v2.lightOrbs'], 'ping-pong': ['v2.swagger'],
  pairs: ['v2.surroundAnswer', 'v2.nearFar'], sections: ['v2.zones'], split: ['v2.rotation'],
  'stack-up': ['v2.risingWall', 'v2.fallingWall'], 'random-flash': ['v2.scatterFade'],
  hit: ['v2.speakerShockwave', 'v2.impact', 'v2.orbCollision'], burst: ['v2.fireworks'],
  drums: ['v2.speakerShockwave', 'v2.beatAccentWash', 'v2.globePulse'], comet: ['v2.lightOrbs', 'v2.ascent'],
  ensemble: ['v2.stemsSpace', 'v2.globeSpectrum'], stems: ['v2.stemsSpace', 'v2.volumeGateWash'],
  'color-cycle': ['v2.swirl', 'v2.vortex'],
};
const INPUT_ONLY = new Set(V2_PRESETS.filter((p) => p.spec.kind === 'v2.neural').map((p) => p.id));
const PARTICLE_PATHS = new Set(V2_PRESETS.filter((p) => p.spec.kind === 'v2.particles').map((p) => p.id));
// Stems in Space follows the reactive bands (zones.ts stemsLevels): in another audio mode it draws nothing.
const FOLLOWS_BANDS = new Set(V2_PRESETS.filter((p) => p.spec.kind === 'v2.zones' && p.spec.params.partition === 'stems').map((p) => p.id));
export const followsBands = (id: string): boolean => FOLLOWS_BANDS.has(id);

// A measured rig plays the looks that light a real share of its fixtures (look-coverage.ts), independently of fixture
// count or pixel capability; until one is measured (no set, or an empty one), every look but the particle paths.
export const automaticPattern = (id: string, usable?: ReadonlySet<string>): boolean => !INPUT_ONLY.has(id)
  && (!!usable?.has(id) || !(PARTICLE_PATHS.has(id) || (!!usable?.size && MEASURED_LOOKS.has(id))));
// A show plays a wall once over its own length by scheduling that span; picked by hand it repeats.
export const fillBeats = (id: string): number | null => {
  const spec = V2_PRESETS.find((p) => p.id === id)?.spec;
  return spec?.kind === 'v2.sweep' && spec.params.profile === 'fill' ? Number(spec.params.lengthBeats) : null;
};
export const SPATIAL_AUTO_PATTERNS = V2_PRESETS.filter((p) => !p.id.endsWith('.2d') && !INPUT_ONLY.has(p.id) && !requiresAcknowledgement(p.spec))
  .map(({ id, name, desc }) => ({ id, name, desc }));
/** The looks coverage measures on a rig: every spatial look an automatic show may pick. */
export const MEASURED_LOOKS: ReadonlySet<string> = new Set(SPATIAL_AUTO_PATTERNS.map((p) => p.id));
for (const id of [...RHYTHMIC]) for (const spatial of SPATIAL_MATCH[id] ?? []) RHYTHMIC.add(spatial);
for (const id of [...FLOWY]) for (const spatial of SPATIAL_MATCH[id] ?? []) FLOWY.add(spatial);

function goldenStep(index: number, length: number): number {
  return Math.round(index * length * 0.618033988749895) % length;
}

function pickPattern({ character: c, available, seed, drive, dance, pixels, usable, reactive = true }: {
  character: Character;
  available: ReadonlySet<string>;
  seed: number;
  drive: number;
  dance: number;
  pixels: boolean;
  usable?: ReadonlySet<string>;
  reactive?: boolean;
}): string {
  available = new Set([...available].filter((id) => automaticPattern(id, usable) && (reactive || !FOLLOWS_BANDS.has(id))));
  const low = c.kick * 0.6 + c.bassline * 0.4;
  const voice = c.vocal;
  const air = c.texture * 0.6 + c.hats * 0.4;
  const { energy, pulse } = c;

  const pickFrom = (pool: string[], pixelPool: string[]): string => {
    let filtered = [...pool, ...(pixels ? pixelPool : [])].filter((p) => available.has(p));
    const spatial = [...pool, ...pixelPool].flatMap((p) => SPATIAL_MATCH[p] ?? []).filter((p) => available.has(p));
    if (spatial.length) filtered = [...new Set(spatial)];
    if (dance >= 0.55) {
      const rhythmic = filtered.filter((p) => !FLOWY.has(p));
      if (rhythmic.length) filtered = rhythmic;
    } else if (dance <= 0.3) {
      const flowy = filtered.filter((p) => !RHYTHMIC.has(p));
      if (flowy.length) filtered = flowy;
    }
    if (!filtered.length) {
      return available.has('ribbon') ? 'ribbon'
        : available.has('chase') ? 'chase' : [...available][0];
    }
    return filtered[Math.abs(Math.round(seed)) % filtered.length];
  };

  // Quiet: nothing is carrying the passage, so nothing should be chasing.
  if (energy < 0.25) {
    return pickFrom(['ribbon', 'fade', 'solid', 'wave', 'twinkle'], ['gradient', 'plasma']);
  }

  if (voice > low + 0.12) {
    return drive >= 0.5 || energy >= 0.5
      ? pickFrom(['pairs', 'sections', 'ensemble', 'split', 'ping-pong', 'runner', 'chase'], ['comet', 'stems'])
      : pickFrom(['ensemble', 'ribbon', 'wave', 'fade', 'twinkle', 'solid'], ['gradient']);
  }

  if (low >= 0.4 && pulse >= 0.5) {
    const hard = drive >= 0.75 && energy > 0.7;
    return hard
      ? pickFrom(['hit', 'stack-up', 'sections', 'pairs', 'split', 'random-flash', 'ensemble'], ['burst', 'comet', 'drums'])
      : pickFrom(['pairs', 'sections', 'ensemble', 'runner', 'split', 'chase', 'stack-up'], ['comet', 'burst', 'drums']);
  }

  // Top-heavy: shimmer rather than punch.
  if (air > 0.45 && air > low) {
    return pickFrom(['sparkle', 'twinkle', 'ensemble', 'ribbon', 'wave', 'random-flash'], ['plasma']);
  }

  // Travelling patterns supply movement when the rig has no moving heads.
  return pickFrom(['chase', 'runner', 'ping-pong', 'pairs', 'ensemble', 'ribbon', 'wave', 'color-cycle'], ['comet', 'gradient', 'stems']);
}

// A drop bursts in the look's colours: a strobe where the music drives, the glow where it does not.
function dropBurst({ character, drive }: { character: Character; drive: number }): BurstKind {
  return drive < 0.45 || character.energy < 0.3 ? 'glow' : 'color-strobe';
}

export {
  goldenStep,
  pickPattern,
  dropBurst,
};

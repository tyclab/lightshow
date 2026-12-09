import { COLOR_PRESETS } from './presets.ts';

// Preset indices: 0 Red, 1 Amber, 2 Lime, 3 Green, 4 Cyan, 5 Blue, 6 Congo Blue, 7 Violet,
// 8 Magenta, 9 Warm White, 10 Cool White, 11 Lavender, 12 Moonlight, 13 UV, 14 Blackout.
// Tetrad slots: A dominant, B contrast, C accent, D the bed the classic looks rest on.
// Separate saturated hues by about 30° so each slot remains visible across the room.
// No look holds white or a pale preset (9-12): white plays only where it is picked.

export type PaletteBank = Record<string, number[]>;

const TETRADS: PaletteBank = {
  solarPunch:  [0, 5, 2, 4],   // Red / Blue / Lime / Cyan — a primary triad, maximum separation
  volcanic:    [0, 6, 1, 7],   // Red / Congo / Amber / Violet — fire against a cold sky
  aurora:      [3, 7, 4, 5],   // Green / Violet / Cyan / Blue — the actual northern-lights hues
  strobeLab:   [5, 4, 0, 1],   // Blue / Cyan / Red / Amber — clinical blue, hot and cold
  iceFire:     [4, 0, 8, 5],   // Cyan / Red / Magenta / Blue — the cold/hot split, hard edge
  midnight:    [5, 8, 2, 4],   // Blue / Magenta / Lime / Cyan — deep blue with two sharp cuts
};

// Triads usually omit the lift so a third lamp still contributes a distinct hue.
const TRIADS: PaletteBank = {
  solarPunch:  [0, 5, 2],     // Red / Blue / Lime
  volcanic:    [0, 6, 1],     // Red / Congo / Amber
  aurora:      [3, 7, 4],     // Green / Violet / Cyan
  strobeLab:   [5, 4, 0],     // Blue / Cyan / Red
  iceFire:     [4, 0, 8],     // Cyan / Red / Magenta
  midnight:    [5, 8, 2],     // Blue / Magenta / Lime
};

// Duos need strong hue or brightness contrast because each colour occupies half the rig.
const DUOS: PaletteBank = {
  solarPunch:  [0, 5],        // Red / Blue
  volcanic:    [0, 6],        // Red / Congo
  aurora:      [3, 7],        // Green / Violet
  strobeLab:   [5, 2],        // Blue / Lime — clinical
  iceFire:     [4, 0],        // Cyan / Red
  midnight:    [5, 8],        // Blue / Magenta
};

function paletteBankForSize(size: number): PaletteBank {
  if (size === 2) return DUOS;
  if (size === 3) return TRIADS;
  return TETRADS;
}

const PALETTE_NAMES: Record<string, string> = {
  solarPunch:  'Solar Punch',
  volcanic:    'Volcanic',
  aurora:      'Aurora',
  strobeLab:   'Strobe Lab',
  iceFire:     'Ice & Fire',
  midnight:    'Midnight',
};

const PALETTES = Object.keys(TETRADS).map((id) => ({
  id,
  name: PALETTE_NAMES[id] || id,
  colors: { 2: DUOS[id], 3: TRIADS[id], 4: TETRADS[id] },
}));

const PALETTE_IDS = PALETTES.map((p) => p.id);

function paletteColors(id: string, size = 4): number[] | null {
  const bank = paletteBankForSize(size);
  const raw = bank[id];
  if (!Array.isArray(raw) || !raw.length) return null;
  const maxIdx = COLOR_PRESETS.length - 1;
  return raw.map((i) => Math.max(0, Math.min(maxIdx, i)));
}

function paletteSlots(id: string, size = 4): { colorA: number; colorB: number; colorC: number; colorD: number } | null {
  const colors = paletteColors(id, size);
  if (!colors) return null;
  return {
    colorA: colors[0 % colors.length],
    colorB: colors[1 % colors.length],
    colorC: colors[2 % colors.length],
    colorD: colors[3 % colors.length],
  };
}

export {
  TETRADS,
  TRIADS,
  DUOS,
  PALETTES,
  PALETTE_IDS,
  PALETTE_NAMES,
  paletteBankForSize,
  paletteColors,
  paletteSlots,
};

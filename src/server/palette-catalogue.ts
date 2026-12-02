import { BUILTIN_PALETTES } from '../shared/effects/index.ts';
import { SRGB_DECODE } from '../shared/color.ts';
import { parseHex, toHex } from '../shared/palette-model.ts';
import { COLOR_PRESETS } from './presets.ts';
import { PALETTES } from './palettes.ts';
import type { BuiltinPalette } from '../shared/effects/ldj-palettes.ts';

// The product's mark as its page shows it: blue and red. Its violet is what the two make where they mix, not a
// colour of its own (the operator, 2026-12-01), so an effect running round the palette goes blue, red, blue.
const MARK = ['#5AA2FF', '#FF4A3D'];
/**
 * A screen colour as the light it stands for, at full saturation at its own hue: a colour tinted for a dark page
 * reads pale as light. The engine's values are linear light and an output's byte is duty.
 */
function lightOf(screen: string): string {
  const { r, g, b } = parseHex(screen), low = Math.min(r, g, b), top = Math.max(r, g, b);
  const full = (v: number) => SRGB_DECODE[top > low ? Math.round((v - low) * 255 / (top - low)) : v];
  return toHex({ r: full(r), g: full(g), b: full(b), w: 0, a: 0, uv: 0 });
}
const TYCSTATION: BuiltinPalette = { id: 'tycStation', name: 'TycStation', app: 'own', colours: MARK.map(lightOf) };

/** Every palette an id resolves to: the effects' own tables, the looks and the mark's. */
export const ALL_PALETTES: readonly BuiltinPalette[] = Object.freeze([
  ...BUILTIN_PALETTES,
  ...PALETTES.map((p) => ({ id: p.id, name: p.name, app: 'look' as const,
    colours: p.colors[4].map((i) => toHex(COLOR_PRESETS[i])) })),
  TYCSTATION,
]);

/**
 * The palettes offered for picking: the looks and the mark's (the operator, 2026-11-16). The tables the effects
 * came with are what those effects draw from, not a choice: an id saved before still resolves (ALL_PALETTES).
 */
export const OFFERED_PALETTES: readonly BuiltinPalette[] = Object.freeze(ALL_PALETTES.filter((p) => p.app === 'look' || p.app === 'own'));

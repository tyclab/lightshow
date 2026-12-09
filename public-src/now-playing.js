import { presetById } from '../src/shared/effects/catalogue.ts';

export const NOW_PLAYING_FIELDS = ['pattern', 'effectColours', 'patterns', 'effects', 'running', 'control', 'voices', 'strobe', 'matrix', 'paletteOverride', 'pixelPattern', 'panelPattern', 'fixtures', 'profiles'];

export function effectName(id, s = {}) {
  return (s.effects || []).find((row) => row.id === id)?.name
    || (s.patterns || []).find((row) => row.id === id)?.name
    || presetById(id)?.name || id || 'No look';
}

export function padLabel(pad, s = {}) {
  if (pad.label?.trim()) return pad.label.trim();
  const content = pad.content;
  if (!content) return 'Empty';
  if (content.kind === 'strobe') return 'Strobe';
  return effectName(content.id, s);
}

/** The main effect's name as the header and the now-playing line say it: the strobes are one Strobe. */
export function mainEffectName(s = {}) {
  return ['energy.whiteStrobe', 'energy.colorStrobe', 'white-strobe', 'color-strobe'].includes(s.pattern) ? 'Strobe' : effectName(s.pattern, s);
}

export function playingState(s) {
  const pixels = (s.fixtures || []).map((fixture) => s.profiles?.[fixture.profileId]).filter((profile) => profile?.cells?.length >= 2);
  const layers = [
    pixels.length && s.pixelPattern ? { target: 'Bars', id: s.pixelPattern } : null,
    pixels.some((profile) => profile.grid && !profile.zoned) && s.panelPattern ? { target: 'Panels', id: s.panelPattern } : null,
  ].filter(Boolean).map((layer) => ({ ...layer, name: effectName(layer.id, s) }));
  return {
    layers,
    base: { id: s.pattern || null, name: mainEffectName(s), running: s.running !== false, frozen: !!s.control?.frozen },
    voices: (s.voices || []).filter((voice) => !voice.hidden).map((voice) => ({ ...voice, label: voice.label?.trim() || effectName(voice.kind || voice.id, s) })),
    strobe: !!s.strobe?.active,
    // The board keeps its colours while its voice is stopped (the acknowledgement taken back): then nothing plays.
    matrix: s.matrix?.colours?.length && s.matrix.voice ? s.matrix : null,
    override: Array.isArray(s.paletteOverride) && s.paletteOverride.length > 0,
  };
}

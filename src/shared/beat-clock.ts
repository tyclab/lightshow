const FADE_BEATS = 8;

// Numeric slack for float noise: 3 × (1/3) must still floor to 1.
const EPS = 1e-9;

// Round the anchor so a scene firing slightly after a downbeat still starts on step zero.
function anchorStep(beatPos: number, division = 1): number {
  return Math.round(beatPos * Math.max(1, division));
}

function stepAt(beatPos: number, anchor: number, division = 1): number {
  return Math.max(0, Math.floor(beatPos * Math.max(1, division) + EPS) - anchor);
}

function hitPhase(beatPos: number, division = 1): number {
  const x = beatPos * Math.max(1, division);
  return Math.max(0, Math.min(1, x - Math.floor(x + EPS)));
}

function fadePhase(beatPos: number, anchor = 0, division = 1): number {
  const since = beatPos - anchor / Math.max(1, division);
  const p = (since / FADE_BEATS) % 1;
  return p < 0 ? p + 1 : p;
}

function motionAdvance(dBeats: number, motion = 0.3): number {
  const m = Math.max(0, Math.min(1, Number.isFinite(motion) ? motion : 0.3));
  return Math.max(0, dBeats) / (8 - 6 * m);
}

export {
  FADE_BEATS,
  anchorStep,
  stepAt,
  hitPhase,
  fadePhase,
  motionAdvance,
};

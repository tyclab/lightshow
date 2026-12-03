import { pick, librarySig } from '../state.js';
import { resolverOf } from '../preview-inputs.js';
import { hardwareOf, maximumFlashHz } from '../../src/shared/hardware.ts';
import { effectAdmission } from '../../src/shared/effects/hardware.ts';

const LABELS = { play: 'Full rate', slower: 'Adapted', hold: 'Holding', exclude: 'Excluded', unknown: 'Live phase unavailable' };

export function hardwareFitRows(s, { spec = null, library = null } = {}) {
  const fixtures = s.fixtures || [];
  const base = spec || resolverOf(library?.user)(s.pattern);
  const effects = spec ? [{ id: 'preset', spec, label: 'Preset', beatPos: 0, anchorBeat: 0 }] : [
    ...(base && s.running !== false ? [{ id: 'base', spec: base, label: 'Main effect', beatPos: s.clock?.beatPos }] : []),
    ...(s.voices || []).filter((v) => v.spec && !v.hidden).map((v) => ({ ...v, label: v.label || v.spec.kind, beatPos: s.clock?.beatPos })),
  ];
  const rows = effects.flatMap((effect) => fixtures.filter((f) => !Array.isArray(effect.targets) || effect.targets.includes(f.id)).map((f) => {
    const caps = hardwareOf(f, s.profiles?.[f.profileId], s.hardware);
    // Missing launch phase must not masquerade as a container's first step.
    const unknown = effect.spec.kind === 'macro' && (!Number.isFinite(effect.beatPos) || !Number.isFinite(effect.anchorBeat));
    const decision = unknown ? { mode: 'unknown', ratio: 1, limitHz: maximumFlashHz(caps) }
      : effectAdmission(effect.spec, { bpm: s.clock?.bpm || s.bpm || 120, beatPos: effect.beatPos, anchorBeat: effect.anchorBeat, fixtureIds: [f.id] }, caps);
    return { key: `${effect.id}:${f.id}`, label: `${effect.label} · ${f.label}`, caps, ...decision };
  }));
  return { rows, incomplete: rows.some((r) => r.mode === 'unknown') || !spec && s.running !== false && !base };
}

export function HardwareFit({ spec = null }) {
  const s = pick(['hardware', 'profiles', 'fixtures', 'bpm', 'voices', 'pattern', 'running', 'clock']);
  if (!s.hardware || !s.fixtures?.length) return null;
  const { rows, incomplete } = hardwareFitRows(s, { spec, library: librarySig.value });
  const changed = rows.filter((r) => r.mode !== 'play' && r.mode !== 'unknown');
  const summary = [changed.length ? `${changed.length} adaptations` : !incomplete && rows.length ? 'Full rate' : null, incomplete || !rows.length ? 'Some checks unavailable' : null].filter(Boolean).join(' · ');
  return <details class="hardware-fit card"><summary>Hardware fit · {summary}</summary>
    {rows.length ? <ul>{rows.map((r) => <li key={r.key}>{r.label}: <strong>{LABELS[r.mode]}</strong>
      {r.mode === 'slower' && r.ratio < 1 ? ` (${Math.round(r.ratio * 100)}% speed)` : ''} · {r.limitHz.toFixed(1)} Hz limit{r.caps.measured ? ', measured' : ', unverified'}
    </li>)}</ul> : <p class="setting-help">Fixture limits also apply to classic patterns. Select a preset to inspect its fit.</p>}
    {incomplete && <p class="setting-help">The live phase is unavailable for some checks. Device limits still apply during playback.</p>}
    <p class="setting-help">RGB outputs approximate missing white, amber and UV with visible colour.{spec?.kind === 'macro' ? ' Preset inspection starts at the first step.' : ''}</p>
  </details>;
}

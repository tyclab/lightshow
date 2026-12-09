import { api, pick } from '../state.js';
import { useDraft } from '../draft.js';
import { saveSettings } from '../setup-state.js';
import { PICTURE_BLACK_POINT_DEFAULT, PICTURE_GRADE_DEFAULTS } from '../../src/shared/picture-grade.ts';

const SLIDERS = [
  ['whiteLimit', 'White limit', 0, 100, 'How much of the picture’s shared RGB component is removed.'],
  ['saturation', 'Saturation', 0, 200, 'How strongly the remaining colour shows; 100 % keeps it.'],
  ['ceiling', 'Ceiling', 10, 100, 'Peak channel limit for non-Hue picture output, before master and fixture trim.'],
  ['hueCeiling', 'Hue ceiling', 10, 100, 'Peak channel limit for picture output sent to Hue, before master and fixture trim.'],
];
const BLACK_POINT_PCT = Math.round(PICTURE_BLACK_POINT_DEFAULT * 100);

// Ten saves a second while a slider moves: each one is a settings write and a state broadcast.
const settleEvery = (fn) => setTimeout(fn, 100);
const save = (patch) => api('api/picture/grade', { method: 'POST', body: JSON.stringify(patch) });
const savePicture = (patch) => saveSettings({ picture: patch });

function LevelSlider({ id, label, min, max, hint, value, disabled, onSave, marks }) {
  const [pct, onPct, commitPct] = useDraft(Math.round(value * 100), (v) => onSave(v / 100), settleEvery);
  return (
    <label class="picture-grade-slider">
      <span class="picture-grade-label">{label}</span>
      <input type="range" min={min} max={max} step="1" value={pct} disabled={disabled} aria-label={label}
        aria-valuetext={`${pct} percent`} aria-describedby={`picture-grade-${id}-help`} list={marks ? `picture-grade-${id}-marks` : undefined}
        onInput={(e) => onPct(parseInt(e.target.value, 10))} onChange={(e) => commitPct(parseInt(e.target.value, 10))} />
      <span class="picture-grade-value">{pct}%</span>
      {marks && <datalist id={`picture-grade-${id}-marks`}>{marks.map((m) => <option key={m} value={m} label="default" />)}</datalist>}
      <small class="setting-help" id={`picture-grade-${id}-help`}>{hint}</small>
    </label>
  );
}

/** The picture's lift and colour grade, for the room's lamps and a panel's pixels alike, live while the visualizer paints; stored under picture. */
export function PictureGrade() {
  const s = pick(['picture']);
  if (s.picture?.source !== 'visualizer') return null;
  const grade = { ...PICTURE_GRADE_DEFAULTS, ...(s.picture.grade || {}) };
  const decode = !!s.picture.decode, blackPoint = s.picture.blackPoint ?? PICTURE_BLACK_POINT_DEFAULT;
  return (
    <section class="card picture-grade" aria-label="Picture colour grade">
      <fieldset>
        <legend>Picture levels</legend>
        <LevelSlider id="blackPoint" label="Black point" min={0} max={50} value={blackPoint} marks={[BLACK_POINT_PCT]}
          onSave={(v) => savePicture({ blackPoint: v })}
          hint={`Picture peaks at or below this input level contribute zero; higher peaks ramp up. ${BLACK_POINT_PCT} % is the default.`} />
        <label class="picture-grade-toggle">
          <input type="checkbox" checked={decode} onChange={(e) => savePicture({ decode: e.target.checked })} />
          {decode ? 'sRGB decode (on): convert picture values to linear RGB' : 'sRGB decode (off): keep the input encoding'}
        </label>
        <small class="setting-help">Decoding converts screen RGB values before the colour grade. Black point, grade, master and trim still apply with decoding off. Switch it off only for an output that decodes by itself; a WLED board does not while its "Disable realtime gamma correction" is on, the firmware's default.</small>
      </fieldset>
      <fieldset>
        <legend>Picture colour grade</legend>
        <label class="picture-grade-toggle">
          <input type="checkbox" checked={grade.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
          {grade.enabled ? 'Graded: the sliders below apply' : 'Off: the picture\'s own colours'}
        </label>
        {SLIDERS.map(([id, label, min, max, hint]) => (
          <LevelSlider key={id} id={id} label={label} min={min} max={max} hint={hint} value={grade[id]} disabled={!grade.enabled}
            onSave={(v) => save({ [id]: v })} />
        ))}
        <button type="button" class="btn" onClick={() => save({ ...PICTURE_GRADE_DEFAULTS })}>Use defaults</button>
      </fieldset>
    </section>
  );
}

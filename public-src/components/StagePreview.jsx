import { performanceReport } from '../performance.js';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { pick, dmxSig, connectedSig, emitFixture, idlePause, latestSent, stagePreviewSig } from '../state.js';
import { patchedAt, plotColours, stageMode } from '../utils.js';
import { pictureUnmetSig } from '../picture-source.js';
import { useDmxFeed, useDmxPaint } from '../use-dmx.js';
import { frames } from '../frame-paint.js';
import { useUnitSpace } from '../unit-space.js';
import { auditionSig, demoBeatSig, useAuditionSampler, useDemoLookSampler } from '../audition.js';
import { NowPlaying } from './NowPlaying.jsx';
import { PreviewPaused, StageTag } from './PreviewPaused.jsx';
import { stagePositions } from '../../src/shared/stage.ts';
import { buildRig, gridLabel, lineOf, rigSignature } from '../../src/shared/rig.ts';
import { STAGE_EDGES, clamp, geometryOf, placeAt, pointIn, surfaceStyle } from '../stage-geometry.js';
import { layoutOf, paintLayer, useCellLayer } from '../cell-layer.js';
import { supplyOf, supplySig } from '../stage-supply.js';

// The state the plot draws from; any other key changes without waking it.
const KEYS = ['fixtures', 'profiles', 'armed', 'colorPresets', 'masterBlackout', 'masterDimmer', 'control'];
const NONE = [];

/**
 * Light the plot: the light layer's cells and lamps, and each lamp's data-light.
 * Runs outside rendering, once per animation frame the DMX feed moved in, so a
 * frame costs one paint of the layer and no restyle or repaint of an element.
 */
function paintPlot(surface, layer, { drawn, rig, supply, positions, preview, shown, connected, live }) {
  const dmx = live ? dmxSig.peek() : null;
  const lamps = surface ? surface.querySelectorAll(':scope > .stage-fixture') : NONE;
  const cells = layer && layer.size ? layoutOf(layer, rig, positions) : null;
  const painted = plotColours(drawn, rig, { preview, state: shown, connected, dmx, supply });
  const lights = new Array(drawn.length);
  drawn.forEach((fix, i) => {
    const color = painted.lamps[i];
    lights[i] = { key: fix.id, colour: color };
    const lamp = lamps[i];
    if (lamp && lamp.dataset.light !== color) lamp.dataset.light = color;
  });
  // An unchanged picture is not painted again: a still or dark rig costs no new frame.
  // While a lamp eases, the next frames draw the lamps alone (cell-layer.js easeLayer).
  if (cells && paintLayer(cells, cells.units.map((u) => painted.cells[u]), lights)) frames.schedule(cells.ease);
}

/**
 * The stage's 2D plot, under the toolbar of the stage it belongs to (StageView), which holds the unmet source's line
 * and the audition. `draftLook` ({ id, spec, name }): the effect editor's draft, drawn on the demo beat in the selected
 * look's place (G7).
 */
export function StagePreview({ draftLook = null } = {}) {
  const s = pick(KEYS);
  const fixtures = s.fixtures || NONE;
  const connected = connectedSig.value;
  const audition = auditionSig.value;
  const drafting = !!draftLook;
  const auditioning = !drafting && audition.active && !s.armed;
  const { edit } = stagePreviewSig.value;
  const setUi = (patch) => { stagePreviewSig.value = { ...stagePreviewSig.value, ...patch }; };
  const [draft, setDraft] = useState(null);
  const drag = useRef(null);
  // The patch as it is being dragged: a lamp moved, or a bar turned, shows
  // where it is going before the server has it.
  const drawn = useMemo(() => (draft
    ? fixtures.map((f) => (f.id === draft.id ? { ...f, ...draft.patch } : f))
    : fixtures), [fixtures, draft]);
  // Stored or default, from the same module the engine orders patterns by, so
  // where a lamp is drawn is where the chase will find it — and every cell of
  // a bar where the engine puts it (shared/rig.js). Built once per patch.
  const positions = useMemo(() => stagePositions(drawn), [drawn]);
  const rig = useMemo(() => {
    const started = performanceReport ? performance.now() : 0;
    const built = buildRig(drawn, (f) => (s.profiles && s.profiles[f.profileId]) || null);
    if (performanceReport) {
      performanceReport.count('plot.rigBuilds');
      performanceReport.sample('plot.rigBuild', performance.now() - started);
    }
    return built;
  }, [drawn, s.profiles]);
  const signature = useMemo(() => rigSignature(drawn), [drawn]);
  const unplaced = drawn.filter((f) => !f.position).length;
  const feed = { connected, armed: s.armed, blackout: s.masterBlackout,
    playing: !!s.control?.playing, layers: !!s.control?.layers, frozen: !!s.control?.frozen, unmet: pictureUnmetSig.value };
  const paused = idlePause.paused.value;
  const mode = stageMode({ ...feed, paused });
  // The pause's notice lies over the plot and is the control that ends it (PreviewPaused). The line under the plot keeps
  // the box of what the feed says, unseen, so nothing under the plot moves when the pause begins or ends.
  const halted = connected && paused !== null && !auditioning;
  const under = halted ? stageMode(feed) : mode;
  // An idle page's lights draw as the blackout draws them: off.
  const shown = mode.lit ? s : { ...s, masterBlackout: true };
  const space = useUnitSpace(rig, [signature, s.profiles]);
  // One entry per light: a par, or each cell of a bar.
  const auditionSample = useAuditionSampler(space, auditioning);
  // The editor's draft on the demo beat (G7); its clock re-renders only this plot.
  const demoSample = useDemoLookSampler(space, drafting, draftLook);
  const preview = auditioning ? auditionSample(audition.position, fixtures, s.colorPresets, rig)
    : demoSample ? demoSample(demoBeatSig.value, fixtures, s.colorPresets, rig) : null;
  // Live, the plot paints the DMX feed; auditioning, it draws the audition's own frames.
  const live = !auditioning && !drafting;
  useDmxFeed(live);
  const surface = useRef(null);
  const lightHost = useRef(null);
  const inputs = useRef(null);
  // Each WLED's current limiter as last read (stage-supply.js); a new read paints the plot again.
  const supply = supplyOf(rig, supplySig.value.models);
  inputs.current = { drawn, rig, supply, positions, preview, shown, connected, live };
  const layer = useCellLayer(lightHost, drawn.length > 0, () => paintPlot(surface.current, layer.current, inputs.current));
  useDmxPaint(() => paintPlot(surface.current, layer.current, inputs.current), live && !demoSample);
  const paintedSupply = useRef(supply);
  useEffect(() => {
    if (paintedSupply.current === supply) return undefined;
    paintedSupply.current = supply;
    const paint = () => paintPlot(surface.current, layer.current, inputs.current);
    frames.schedule(paint);
    return () => frames.cancel(paint);
  }, [supply]);

  useEffect(() => { if (!connected) { drag.current = null; setDraft(null); setUi({ edit: false }); } }, [connected]);

  /** Where the pointer is on the plot, in the percent space positions use. */
  const pointOf = (event) => pointIn(event.currentTarget.parentElement.getBoundingClientRect(), event.clientX, event.clientY);
  const move = (event) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const at = pointOf(event);
    if (!at) return;
    if (active.turn) {
      // The handle is the bar's far end: the bar points at it and reaches it.
      const dx = at.x - active.centre.x;
      const dy = at.y - active.centre.y;
      active.patch = { geometry: geometryOf(2 * Math.hypot(dx, dy), (Math.atan2(dy, dx) * 180) / Math.PI) };
    } else {
      active.patch = { position: { x: clamp(at.x), y: clamp(at.y) } };
    }
    setDraft({ id: active.id, patch: active.patch });
  };
  const finish = (event, save) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (save && !auditionSig.peek().active && active.patch) emitFixture({ id: active.id, ...active.patch });
    setDraft(null);
  };
  const grab = (event, id, extra = {}) => {
    if (!edit || event.button !== 0) return;
    event.preventDefault(); event.currentTarget.focus();
    drag.current = { id, pointerId: event.pointerId, ...extra };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  return <section class="panel stage-panel">
    <header class="panel-head">
      <h2 class="panel-title">Stage preview</h2>
      <StageTag class={`panel-tag${!auditioning && !drafting && mode.tag === 'Blackout' ? ' blackout' : ''}`}
        tag={drafting ? (s.control?.frozen ? 'Draft · held by Freeze' : 'Draft · demo beat') : auditioning ? 'Audition · browser only' : mode.tag} />
      <span class="stage-head-actions">
        <button class={`btn sm ${edit ? 'active' : ''}`} disabled={!connected || auditioning || drafting} aria-pressed={edit}
          onClick={() => { setUi({ edit: !edit }); drag.current = null; setDraft(null); }}> {edit ? 'Done positioning' : 'Position fixtures'}</button>
      </span>
    </header>
    <div ref={surface} class={`stage-surface ${edit ? 'editing' : ''}`} role="group"
      aria-label="Stage layout, viewed from the audience"
      style={surfaceStyle}>
      {halted && <PreviewPaused />}
      <span class="stage-back">{STAGE_EDGES.top}</span>
      {/* The light layer first (cell-layer.js), so every lamp's ring, number and label sit on top. */}
      {drawn.length > 0 && <span ref={lightHost} class="stage-light-host" aria-hidden="true" />}
      {drawn.map((fix, i) => {
        const point = positions[i];
        const { count } = rig.ranges[i];
        const bar = !!rig.cellMaps[i];
        // A panel's line is its top edge, as wide as its columns (shared/rig.js).
        const grid = rig.grids[i];
        const line = bar ? lineOf(fix, grid ? grid.columns : count, fix.position ? 0 : unplaced) : null;
        const shape = grid ? `a panel of ${gridLabel(grid, count)}` : `a bar of ${count} cells`;
        const turnHelp = bar ? ' [ and ] turn it, minus and equals change its length, 0 resets both.' : '';
        return <button key={fix.id} type="button" class={`stage-fixture ${bar ? 'bar' : ''}`}
          style={placeAt(point)}
          aria-label={`${i + 1} ${fix.label}${bar ? `, ${shape}` : ''}, position ${Math.round(point.x)}, ${Math.round(point.y)}${edit ? `. Arrow keys move, Shift moves faster.${turnHelp}` : ''}`}
          title={`${fix.label} · ${patchedAt(fix)}${bar ? ` · ${grid ? gridLabel(grid, count) : `${count} cells`}` : ''}`}
          onPointerDown={(event) => grab(event, fix.id)}
          onPointerMove={move} onPointerUp={(event) => finish(event, true)}
          onPointerCancel={(event) => finish(event, false)} onLostPointerCapture={(event) => finish(event, false)}
          onKeyDown={(event) => {
            if (!edit) return;
            if (event.key.startsWith('Arrow')) {
              event.preventDefault();
              const step = event.shiftKey ? 10 : 2;
              const at = latestSent(fix.id, 'position', point);
              const next = { x: clamp(at.x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0)),
                y: clamp(at.y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)) };
              emitFixture({ id: fix.id, position: next });
              return;
            }
            if (!bar) return;
            const turn = event.shiftKey ? 5 : 15;
            const stretch = event.shiftKey ? 10 : 2;
            const l = { ...line, ...latestSent(fix.id, 'geometry', { length: line.length, angle: line.angle }) };
            let geometry;
            if (event.key === '[' || event.key === '{') geometry = geometryOf(l.length, l.angle - turn);
            else if (event.key === ']' || event.key === '}') geometry = geometryOf(l.length, l.angle + turn);
            else if (event.key === '-' || event.key === '_') geometry = geometryOf(l.length - stretch, l.angle);
            else if (event.key === '=' || event.key === '+') geometry = geometryOf(l.length + stretch, l.angle);
            else if (event.key === '0') geometry = null;
            else return;
            event.preventDefault();
            emitFixture({ id: fix.id, geometry });
          }}><i class="stage-glow" /><span class="stage-lamp">{i + 1}</span>{' '}<span class="stage-label">{fix.label}</span></button>;
      })}
      {/* In positioning mode, a bar's far end is a handle: drag it round to
          turn the bar, and out or in to lengthen or shorten it. */}
      {edit && drawn.map((fix, i) => {
        if (!rig.cellMaps[i]) return null;
        const centre = positions[i];
        const { count } = rig.ranges[i];
        const grid = rig.grids[i];
        const line = lineOf(fix, grid ? grid.columns : count, fix.position ? 0 : unplaced);
        const rad = (line.angle * Math.PI) / 180;
        const end = { x: centre.x + (line.length / 2) * Math.cos(rad), y: centre.y + (line.length / 2) * Math.sin(rad) };
        return <button key={`turn-${fix.id}`} type="button" class="stage-handle" style={placeAt(end)}
          tabIndex={-1} aria-hidden="true" title={`Turn or stretch ${fix.label}`}
          onPointerDown={(event) => grab(event, fix.id, { turn: true, centre })}
          onPointerMove={move} onPointerUp={(event) => finish(event, true)}
          onPointerCancel={(event) => finish(event, false)} onLostPointerCapture={(event) => finish(event, false)} />;
      })}
      {!fixtures.length && <p class="panel-empty">Add fixtures under Rig, Plan &amp; patch to build your stage.</p>}
      <span class="stage-audience">{STAGE_EDGES.bottom}</span>
    </div>
    <p class="look-note">{edit
      ? `Drag fixtures or use arrow keys.${rig.hasPixels ? ' Drag a bar\'s end handle to turn or stretch it.' : ''} Positions are saved with the show.`
      : 'Numbers are patch order. Patterns travel across the stage as placed here, left to right. Colours approximate the output.'}</p>
    {!auditioning && !drafting && under.note && <p class={`look-note stage-dark${under.tag === 'Blackout' ? ' blackout' : ''}${halted ? ' kept' : ''}`} role="status">{under.note}</p>}
    <p class="stage-now" aria-live="polite"><strong>{drafting ? 'Draft' : auditioning ? 'Audition' : 'Now playing'}</strong> {drafting ? draftLook.name || draftLook.id : auditioning ? audition.name || audition.id : <NowPlaying />}</p>
  </section>;
}

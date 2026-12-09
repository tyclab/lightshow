import { LAMP_PATTERNS } from '../../src/shared/patterns.ts';
import { Strobe } from './Strobe.jsx';
import { NowPlaying, PictureLayers } from './NowPlaying.jsx';
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { librarySig, pick, send } from '../state.js';
import { effectIcon } from '../effect-icons.js';
import { useFocusTrap } from '../focus-trap.js';
import { Inspector, effectHasSettings, familyOf } from './Inspector.jsx';
import { Photosensitivity as PhotosensitivityConfirm, acknowledgeThen } from './Photosensitivity.jsx';
import { mappingOf, MAPPING_LABELS } from '../../src/shared/effects/mapping.ts';
import { REACTIVE_TAGS, SOURCES, TAG_AXES, TAG_NOTES, TAGS } from '../../src/shared/effects/tags.ts';

/**
 * Effect settings' Effects panel: under a sticky search, the tag filters, then
 * every look in one list, A to Z, each with the tags its code states. A plain
 * tap puts a row on stage and nothing else; where the editor has settings for
 * it, its pencil, or a long press, opens the inspector in a sheet over the
 * page. A star puts a look at the head of Show's list. Under the list, the
 * effects no picker offers, by family, to be judged on the lamps.
 */

// One chip per tag, but the three narrow reactions fold into Reactive; each stays a badge on its rows.
const REACTIVE_CHIP = { id: 'reactive', name: 'Reactive', tags: [...REACTIVE_TAGS],
  desc: `Any of ${[...REACTIVE_TAGS].map((tag) => TAGS[tag].name).join(', ')}` };
export const FILTER_AXES = TAG_AXES.map((axis) => {
  const own = axis.tags.filter((tag) => !REACTIVE_TAGS.has(tag)).map((tag) => ({ id: tag, name: TAGS[tag].name, tags: [tag], desc: TAGS[tag].desc }));
  const folded = axis.tags.some((tag) => REACTIVE_TAGS.has(tag)) ? [REACTIVE_CHIP] : [];
  return { id: axis.id, name: axis.name, chips: [...own, ...folded].map((chip) => ({ ...chip, axis: axis.id })) };
});
const FILTER_CHIPS = FILTER_AXES.flatMap((axis) => axis.chips);
const BY_NAME = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const FAVOURITES_KEY = 'lightshow.effects.favourites';
const LONG_PRESS_MS = 500;

/** The effect the inspector is open on, or null: one editor for the page, on Show and in Effect settings. */
export const editingSig = signal(null);
export const editEffect = (id) => { editingSig.value = id; };
/** The filter chips switched on, by id; kept while the view is away. */
export const filtersSig = signal([]);

// How a pattern is laid over the rig. Per bar needs bars; the other two
// order a rig of pars as well.
const PIXEL_MAPS = [
  { id: 'stage', name: 'Across stage', desc: 'One picture across the rig, as it stands on the stage plot' },
  { id: 'bar', name: 'Per bar', desc: 'Every bar draws the whole picture along itself', bars: true },
  { id: 'mirror', name: 'Mirrored', desc: 'Mirrored about the centre of the stage: a chase runs from the middle out to both ends at once' },
];

/** Does the patch have a fixture that is more than one light? */
function hasBars(s) {
  const profiles = s.profiles || {};
  return (s.fixtures || []).some((f) => {
    const cells = profiles[f.profileId] && profiles[f.profileId].cells;
    return Array.isArray(cells) && cells.length >= 2;
  });
}

/** Does the patch have a panel: a fixture whose cells stand in rows? */
function hasPanels(s) {
  const profiles = s.profiles || {};
  return (s.fixtures || []).some((f) => {
    const p = profiles[f.profileId];
    // A panel of zones (a strobe panel) plays the bars' programs, not a screen's.
    return !!(p && p.grid && !p.zoned && Array.isArray(p.cells) && p.cells.length >= 2);
  });
}

const tagsOf = (row) => (row.rapidFlash && !row.tags?.includes('rapid') ? [...(row.tags ?? []), 'rapid'] : row.tags ?? []);
const chipMatches = (row, chip) => chip.tags.some((tag) => tagsOf(row).includes(tag));

/** The rows the chips let through: any chip within an axis, and every axis with a chip on (one axis can be left out). */
export function filterByChips(rows, active, skipAxis = null) {
  const axes = FILTER_AXES.filter((axis) => axis.id !== skipAxis)
    .map((axis) => axis.chips.filter((chip) => active.includes(chip.id))).filter((chips) => chips.length);
  return rows.filter((row) => axes.every((chips) => chips.some((chip) => chipMatches(row, chip))));
}

/** Each chip's count: the rows it would list with the other axes' chips as they are. */
export function chipCounts(rows, active) {
  return new Map(FILTER_CHIPS.map((chip) => [chip.id, filterByChips(rows, active, chip.axis).filter((row) => chipMatches(row, chip)).length]));
}

/** The list A to Z by name; looks of one name keep the order the server sends. */
export function byName(rows) {
  return [...rows].sort((a, b) => BY_NAME.compare(a.name || a.id, b.name || b.id));
}

// The one Strobe starts in the look's first colour: white only where White emitters is chosen in Colours.
const mainEffectRow = (row) => row.id === 'energy.colorStrobe'
  ? { ...row, name: 'Strobe', desc: 'All fixtures flash on the beat in the first colour. Choose First colour, Cycle palette or White emitters in Colours.' }
  : row.id === 'energy.whiteStrobe' ? { ...row, retired: true, variantOf: 'energy.colorStrobe' }
    : row.id === 'strobe' ? { ...row, name: 'Fixture strobe' } : row;

/** One card per look, retaining the playing or pinned variant's playback id. */
export function catalogueRows(rows, playingId, favourites = []) {
  rows = rows.map(mainEffectRow);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const preferred = new Map();
  for (const id of [playingId, ...favourites]) {
    const row = byId.get(id);
    if (row && !preferred.has(row.variantOf || id)) preferred.set(row.variantOf || id, row);
  }
  return rows.filter((r) => !r.retired).map((row) => {
    const selected = preferred.get(row.id);
    return selected?.variantOf === row.id ? { ...selected, name: row.name } : row;
  });
}

/** Every look as the catalogue lists it, with the one on stage and the starred ones resolved to their rows. */
export function catalogueOf(s, lib, families, favourites) {
  // The presets saved here ride the live state as summaries; they list like the built-ins.
  const userRows = (s.effects || []).map((e) => {
    const family = familyOf(e.kind, families);
    const spec = lib.user?.find((p) => p.id === e.id)?.spec;
    return { ...e, user: true, family: family?.id || 'user', mapping: spec ? mappingOf(spec) : null, desc: 'A preset saved on this server' };
  });
  const allRows = [...userRows, ...(s.patterns || []).map(mainEffectRow)];
  const canonicalId = (id) => allRows.some((row) => row.id === id) ? id : (lib.builtin || []).find((row) => row.aliases?.includes(id))?.id || id;
  const playingId = canonicalId(s.pattern);
  const savedPins = favourites.map(canonicalId);
  const rows = catalogueRows(allRows, playingId, savedPins);
  const familyId = (id) => allRows.find((row) => row.id === id)?.variantOf || id;
  const pins = [...new Set(savedPins.flatMap((id) => {
    const row = rows.find((r) => familyId(r.id) === familyId(id));
    return row ? [row.id] : [];
  }))];
  return { allRows, rows, playingId, savedPins, pins, familyId };
}

/** The deck: the favourites in the order they were starred, then the presets saved here, then the party looks. */
export function quickDeck(rows, favourites = []) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const pinned = favourites.flatMap((id) => (byId.has(id) ? [byId.get(id)] : []));
  const rest = rows.filter((r) => !favourites.includes(r.id));
  return [...pinned, ...rest.filter((r) => r.user), ...rest.filter((r) => r.party && !r.user)];
}

/** A ported effect no picker offers: `retired`, and no hidden twin or variant of a listed effect, which that effect's own row plays. */
const hiddenEffect = (row) => !!row.retired && !row.variantOf;

/**
 * The hidden effects by family, in the families' order and A to Z in each, to be judged on the lamps (the operator,
 * 2026-12-02: "Show for judging"). A family the page does not know keeps its rows, under its id.
 */
export function hiddenByFamily(rows, families) {
  const hidden = rows.filter(hiddenEffect);
  const stray = [...new Set(hidden.map((row) => row.family))].filter((id) => !families.some((family) => family.id === id));
  return [...families, ...stray.map((id) => ({ id, name: String(id) }))]
    .map(({ id, name }) => ({ id, name, rows: byName(hidden.filter((row) => row.family === id)) })).filter((group) => group.rows.length);
}

/** The catalogue's utility family (strobes, Blinder, UV Wash, Kill, Glow, strobe overlays): Show leaves it to pads, cues and the API. */
export const utilityEffect = (row) => !row.user && row.family === 'own.energy';

/** The editor's Play: the row's tap, so a rapid flash asks first; an id no row has is sent as it is. */
export function playId(id, rows, tap) {
  const row = rows.find((r) => r.id === id);
  if (row) tap(row); else send({ pattern: id });
}

/** What a plain tap does: puts the row on stage, nothing else. A rapid flash before the acknowledgement asks first. */
export function tapRow(row, acknowledged, ask = () => {}) {
  if (row.rapidFlash && !acknowledged) {
    ask(row);
    return false;
  }
  return send({ pattern: row.id });
}

// The favourites live in this browser, as the view mode does.
export function readFavourites() {
  try {
    const ids = JSON.parse(localStorage.getItem(FAVOURITES_KEY) || '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
function writeFavourites(ids) {
  try { localStorage.setItem(FAVOURITES_KEY, JSON.stringify(ids)); } catch { /* private mode */ }
}

/** Does a row match the search: its name, description, id or family as before, or its tags and where it reacts from. */
export function matchesSearch(row, q, families) {
  if (!q) return true;
  const family = row.family ? families.find((f) => f.id === row.family) : null;
  const tags = tagsOf(row);
  const words = [...tags.map((tag) => TAGS[tag]?.name), ...(tags.some((tag) => REACTIVE_TAGS.has(tag)) ? [REACTIVE_CHIP.name] : []),
    ...(row.via ?? []).map((source) => SOURCES[source]?.name)];
  return [row.name, row.desc, row.id, family && family.name, ...words].some((text) => text && text.toLowerCase().includes(q));
}

// The warning before the first rapid flash, shared with the strobe pad and the matrix.
export { PhotosensitivityConfirm };

/** The press logic behind usePress; `stop` cancels a pending long press. */
export function createPress(callbacks) {
  let timer = null;
  let pressed = false;
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const handlers = {
    onPointerDown: () => { pressed = false; stop(); timer = setTimeout(() => { timer = null; pressed = true; callbacks.onLongPress(); }, LONG_PRESS_MS); },
    onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop,
    // The click that ends a long press is the press's. One from the keyboard (detail 0) is a tap of its own: the sheet a
    // long press opens covers the row, so the press's own click may never have come.
    onClick: (e) => { if (pressed) { pressed = false; if (e?.detail !== 0) return; } callbacks.onTap(); },
    // A long press on a touch screen is the editor's, not the browser menu's.
    onContextMenu: (e) => e.preventDefault(),
  };
  return { handlers, stop };
}

/** A tap target that also takes a long press: the press opens the editor, and the click that follows it is not a tap. */
export function usePress(onTap, onLongPress) {
  const latest = useRef(null);
  latest.current = { onTap, onLongPress };
  const press = useRef(null);
  if (!press.current) press.current = createPress({ onTap: () => latest.current.onTap(), onLongPress: () => latest.current.onLongPress() });
  // A row removed mid-press must not open the sheet on it.
  useEffect(() => press.current.stop, []);
  return press.current.handlers;
}

/**
 * The inspector as a sheet over the page: opened by Edit or a long press, closed by Close, Escape or the veil. A preset
 * deleted in it takes its tile or row from the page, before the sheet closes or after: the focus then goes to the
 * element `afterDelete` names for that id, not back to the pencil that leaves.
 */
export function InspectorSheet({ id, onSelect, onPlay, onClose, afterDelete }) {
  const box = useRef(null);
  const deleted = useRef(null);
  const host = useRef(null);
  host.current = afterDelete;
  useFocusTrap(box, true, onClose, () => (deleted.current && host.current ? host.current(deleted.current) : null));
  // The editor selects nothing only after it deleted its preset.
  const select = (next) => { if (next === null) deleted.current = id; onSelect(next); };
  return (
    <div class="effect-sheet-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} class="effect-sheet" role="dialog" aria-modal="true" aria-label="Edit effect" tabIndex={-1}>
        <Inspector id={id} onSelect={select} onPlay={onPlay} onClose={onClose} stage />
      </div>
    </div>
  );
}

/** A tag's name with its ⚡ kept from screen readers, which would read it out as a word. */
function TagName({ tag }) {
  const name = TAGS[tag].name;
  return name.endsWith(' ⚡') ? <>{name.slice(0, -2)} <span aria-hidden="true">⚡</span></> : name;
}

/** A look's tags as badges on its row; a reaction says where its input comes from. */
function TagBadges({ row }) {
  const tags = tagsOf(row).filter((tag) => TAGS[tag]);
  if (!tags.length && !row.user) return null;
  return (
    <span class="effect-tags">
      {tags.map((tag) => {
        const sources = REACTIVE_TAGS.has(tag) ? (row.via ?? []).filter((source) => SOURCES[source]) : [];
        const note = TAG_NOTES[row.variantOf || row.id]?.[tag];
        const title = [TAGS[tag].desc, ...(note ? [note] : []), ...sources.map((source) => SOURCES[source].desc)].join('. ');
        return (
          <span key={tag} class={`effect-tag${tag === 'rapid' ? ' badge-rapid' : ''}`} data-tag={tag} title={title}>
            <TagName tag={tag} />{sources.length > 0 && <span class="effect-tag-via"> · {sources.map((source) => SOURCES[source].name).join(' + ')}</span>}
          </span>
        );
      })}
      {row.user && <span class="effect-tag effect-tag-yours">Yours</span>}
    </span>
  );
}

/** The layout mapping, when it is not already said by the Room-placed badge. */
const Mapping = ({ row }) => (row.mapping && row.mapping !== 'room' ? <span class="effect-mapping">{MAPPING_LABELS[row.mapping]}</span> : null);

export const iconOf = (row) => effectIcon(row.id, tagsOf(row));

/** An effect's symbol beside or over its name; the name says what it is, so the symbol is hidden from assistive technology. */
export const EffectIcon = ({ row }) => (
  <svg class="effect-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={iconOf(row)} /></svg>
);

function Star({ row, on, onToggle }) {
  return (
    <button type="button" class={`effect-star ${on ? 'on' : ''}`} aria-pressed={on} aria-label={`Favourite ${row.name}`}
      title={on ? 'Remove from favourites' : 'Add to favourites'} onClick={() => onToggle(row.id)}>{on ? '★' : '☆'}</button>
  );
}

/**
 * The edit action: a pencil that opens the inspector's sheet, offered where the editor has settings (effectHasSettings).
 * It takes the focus as it opens, so the closing sheet gives the focus back to it in every browser.
 */
export function EditButton({ row, onEdit, name = row.name, class: className = 'effect-edit', ...rest }) {
  return (
    <button type="button" class={className} aria-label={`Edit ${name}`} title="Open in the inspector" {...rest}
      onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onEdit(row.id); }}>✎</button>
  );
}

/** The pencil's box where the effect has no settings: the star and the name keep their place from row to row. */
const NoEdit = () => <span class="effect-edit absent" aria-hidden="true" />;

/** A catalogue row: the pattern button, with the star where one is offered and, where the effect has settings, the pencil beside. */
function Row({ row, active, onBars, onPanels, favourite, canEdit, onTap, onEdit, onToggleFavourite }) {
  const press = usePress(() => onTap(row), () => onEdit(row.id));
  const where = [onBars && 'the bars', onPanels && 'the panels'].filter(Boolean).join(' and ');
  return (
    <div class="effect-row">
      <button type="button" class={`pattern-btn ${active ? 'active' : ''} ${where ? 'on-bars' : ''}`} data-id={row.id}
        aria-pressed={active} title={row.desc || row.name} {...(canEdit ? press : { onClick: () => onTap(row) })}>
        <span class="icon" aria-hidden="true"><EffectIcon row={row} /></span>
        <span class="body">
          <span class="name">{row.name}{active && <span class="layer-tag" data-layer="base"> · Main effect</span>}{where && <span class="layer-tag"> · on {where}</span>}</span>
          <Mapping row={row} />
          {row.desc && <span class="effect-row-desc">{row.desc}</span>}
          <TagBadges row={row} />
        </span>
      </button>
      {onToggleFavourite && <Star row={row} on={favourite} onToggle={onToggleFavourite} />}
      {canEdit ? <EditButton row={row} onEdit={onEdit} /> : <NoEdit />}
    </div>
  );
}

export function Effects() {
  const s = pick(['pattern', 'patterns', 'families', 'effects', 'safety', 'pixelMap', 'pixelPattern', 'panelPattern', 'fixtures', 'profiles']);
  const lib = librarySig.value;
  const editing = editingSig.value;
  const families = s.families || lib.families || [];
  const [q, setQ] = useState('');
  const filters = filtersSig.value;
  const [favourites, setFavourites] = useState(readFavourites);
  const [confirm, setConfirm] = useState(null);
  const card = useRef(null);
  const acknowledged = !!(s.safety && s.safety.photosensitivityAcknowledged);

  const { allRows, rows, playingId, savedPins, pins, familyId } = catalogueOf(s, lib, families, favourites);
  // The search and the chips go over both lists: All effects, and the hidden effects under it.
  const judged = allRows.filter(hiddenEffect);
  const query = q.trim().toLowerCase();
  const found = [...rows, ...judged].filter((r) => matchesSearch(r, query, families));
  const visible = filterByChips(found, filters);
  const counts = chipCounts(found, filters);
  const list = byName(visible.filter((row) => !hiddenEffect(row)));
  const hidden = hiddenByFamily(visible, families);
  const hiddenShown = hidden.reduce((n, group) => n + group.rows.length, 0);
  const toggleChip = (id) => { filtersSig.value = filters.includes(id) ? filters.filter((x) => x !== id) : [...filters, id]; };

  const tap = (row) => tapRow(row, acknowledged, setConfirm);
  const confirmPlay = async () => {
    const row = confirm;
    setConfirm(null);
    await acknowledgeThen(() => send({ pattern: row.id }));
  };
  const canEdit = (id) => effectHasSettings(id, lib, s.patterns || []);
  // The row of what plays, or the first: where the focus goes when a deleted preset's row leaves.
  const afterDelete = (gone) => {
    const left = [...(card.current?.querySelectorAll('.pattern-btn') || [])].filter((button) => button.dataset.id !== gone);
    return left.find((button) => button.classList.contains('active')) || left[0];
  };
  const toggleFavourite = (id) => {
    const next = pins.includes(id) ? savedPins.filter((x) => familyId(x) !== familyId(id)) : [...savedPins, id];
    setFavourites(next);
    writeFavourites(next);
  };

  const bars = hasBars(s);
  // The auto show gives the pars and the bars a look each, and the panels
  // theirs. Both are marked; a pattern picked here runs on the whole rig again.
  const onBars = bars && s.pixelPattern ? s.pixelPattern : null;
  const panels = hasPanels(s);
  const onPanels = panels && s.panelPattern ? s.panelPattern : null;
  const playing = s.pattern ? rows.find((r) => r.id === playingId) || allRows.find((r) => r.id === playingId) || { id: s.pattern, name: s.pattern } : null;
  const activePreset = [...(lib.builtin || []), ...(lib.user || [])].find((p) => p.id === playingId);
  const activeKind = activePreset?.spec?.kind || playing?.kind;
  const lampLevel = LAMP_PATTERNS.has(s.pattern) || families.some((f) => f.kinds?.some((k) => k.kind === activeKind && k.level === 'lamp'));
  const pixel = (s.patterns || []).filter((p) => p.pixel && !p.retired);
  // Along each bar is across the stage on a rig without bars.
  const map = !bars && s.pixelMap === 'bar' ? 'stage' : (s.pixelMap || 'stage');
  const rowProps = (row) => ({
    row, active: playingId === row.id, favourite: pins.includes(row.id), canEdit: canEdit(row.id), onTap: tap, onEdit: editEffect,
    onToggleFavourite: toggleFavourite,
  });

  return <>
    <div class="card effects" ref={card}>
      <div class="card-title">Effects</div>
      <div class="effects-tools">
        <div class="effects-now" role="status" aria-live="polite">
          <NowPlaying />
        </div>
        <PictureLayers />
        <input class="effects-search" type="search" aria-label="Search effects" placeholder="Search effects" value={q} onInput={(e) => setQ(e.target.value)} />
      </div>
      <div class="effects-filters effects-chips" role="group" aria-label="Filters">
        {FILTER_AXES.map((axis) => (
          <div key={axis.id} class="effects-chip-set" role="group" aria-label={axis.name}>
            <span class="effects-chip-axis" aria-hidden="true">{axis.name}</span>
            {axis.chips.map((chip) => {
              const on = filters.includes(chip.id);
              const n = counts.get(chip.id);
              return (
                <button key={chip.id} type="button" class={`effects-chip ${on ? 'active' : ''}`} data-chip={chip.id} aria-pressed={on}
                  disabled={!on && n === 0} title={chip.desc} onClick={() => toggleChip(chip.id)}>
                  {chip.id in TAGS ? <TagName tag={chip.id} /> : chip.name}<span class="effects-chip-count">{n}</span>
                </button>
              );
            })}
          </div>
        ))}
        {filters.length > 0 && <button type="button" class="effects-chip effects-chip-clear" onClick={() => { filtersSig.value = []; }}>Clear</button>}
      </div>
      <div class="effects-catalogue">
        <div class="effects-list-title">All effects <span class="effects-list-count">{list.length === rows.length ? rows.length : `${list.length} of ${rows.length}`}</span></div>
        {list.length === 0 && <p class="effects-empty">Nothing matches.</p>}
        <div class="pattern-grid">
          {list.map((row) => (
            <Row key={row.id} {...rowProps(row)} onBars={onBars === row.id} onPanels={onPanels === row.id} />
          ))}
        </div>
      </div>
      {panels && pixel.length > 0 && (
        <label class="panel-pattern">
          <span>Panels</span>
          <select class="auto-select" value={onPanels || ''} aria-label="The panels' own picture"
            onChange={(e) => send({ panelPattern: e.target.value || null })}>
            <option value="">Same as the bars</option>
            {pixel.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {(s.fixtures || []).length >= 3 && (
        <div class="pixel-map" role="group" aria-label="How the effect is laid over the rig">
          {PIXEL_MAPS.filter((m) => bars || !m.bars).map((m) => (
            <button key={m.id} type="button" class={`btn sm ${map === m.id ? 'active' : ''}`}
              aria-pressed={map === m.id} disabled={m.id === 'bar' && lampLevel}
              title={m.id === 'bar' && lampLevel ? 'This effect selects whole fixtures; Per bar applies to pixel effects.' : m.desc}
              onClick={() => send({ pixelMap: m.id })}>{m.name}</button>
          ))}
        </div>
      )}
      {judged.length > 0 && (
        <section class="effects-hidden" aria-label="Hidden effects">
          <div class="effects-list-title">Hidden effects <span class="effects-list-count">{hiddenShown === judged.length ? judged.length : `${hiddenShown} of ${judged.length}`}</span></div>
          <p class="effects-hidden-note">Not offered on Show. Listed here to be judged on the lamps.</p>
          {hiddenShown === 0 && <p class="effects-empty">Nothing matches.</p>}
          {hidden.map((group) => (
            <div key={group.id} class="effects-family" role="group" aria-label={group.name}>
              <div class="effects-family-title">{group.name} <span class="effects-list-count">{group.rows.length}</span></div>
              <div class="pattern-grid">
                {group.rows.map((row) => <Row key={row.id} {...rowProps(row)} onToggleFavourite={null} />)}
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
    <Strobe />
    {editing && <InspectorSheet id={editing} onSelect={editEffect} onPlay={(id) => playId(id, allRows, tap)} onClose={() => editEffect(null)}
      afterDelete={afterDelete} />}
    {confirm && <PhotosensitivityConfirm preset={confirm} onConfirm={confirmPlay} onCancel={() => setConfirm(null)} />}
  </>;
}

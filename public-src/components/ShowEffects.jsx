import { signal } from '@preact/signals';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { librarySig, pick, send } from '../state.js';
import { pictureSourceSig, pictureUnmetSig } from '../picture-source.js';
import { EditButton, EffectIcon, InspectorSheet, byName, catalogueOf, editEffect, editingSig, matchesSearch, playId, quickDeck, readFavourites,
  tapRow, usePress, utilityEffect } from './Effects.jsx';
import { effectHasSettings } from './Inspector.jsx';
import { Photosensitivity, acknowledgeThen } from './Photosensitivity.jsx';
import { AudioReactiveColours, audioReactiveChoices, isAudioReactive } from './AudioReactiveColours.jsx';

/** The one-sentence form: the Visualizer source, met or not (G5), offers no effect to choose. */
export const pictureForm = (source) => source === 'visualizer';

/** E asks for the effects search; the card takes the request once it is on screen, from whichever view E was pressed on. */
export const searchRequestSig = signal(0);

const typing = (target) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName) || target?.isContentEditable;

/**
 * E chooses an effect: true when it is taken, and Show's search is asked for. Not in a field, under a modal dialog
 * or while the card offers nothing to choose (the Visualizer source); the caller switches to Show.
 */
export function effectsKey(e) {
  if (e.repeat || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || typing(e.target) || e.key?.toLowerCase() !== 'e') return false;
  if (document.querySelector('[aria-modal="true"]') || pictureForm(pictureSourceSig.value)) return false;
  e.preventDefault();
  searchRequestSig.value += 1;
  return true;
}

const HELD = { frozen: ['The picture is frozen.', 'after Resume'], stopped: ['The show is stopped.', 'when the show plays'],
  both: ['The picture is frozen and the show is stopped.', 'after Resume and play'] };
const PICTURE = 'the Visualizer picture paints the room; effects are chosen here while the picture source is Effects.';

/** What the Effects box says, from the show, Freeze and the picture source: it never names as playing what Freeze or a stop holds back. */
export function effectsBox({ running, frozen, source }) {
  const [held, when] = HELD[frozen && !running ? 'both' : frozen ? 'frozen' : running ? '' : 'stopped'] ?? [];
  if (pictureForm(source)) {
    return { picture: true, text: held ? `${held} ${when[0].toUpperCase()}${when.slice(1)}, ${PICTURE}` : `${PICTURE[0].toUpperCase()}${PICTURE.slice(1)}` };
  }
  const hint = held ? `${held} The selected effect plays ${when}.` : null;
  return { picture: false, label: held ? 'Selected effect' : 'Current effect', hint };
}

/** What tells tiles of one name apart: their family as Effect settings names it, Classic for a classic pattern. */
function kindOf(row, families) {
  if (row.user) return 'Saved preset';
  return families.find((family) => family.id === row.family)?.name || (row.legacy ? 'Classic' : 'Effect');
}

/** A second line for each tile whose name another listed tile shares; a kind two of them share is numbered. */
function twinLines(rows, families) {
  const byName = new Map();
  for (const row of rows) byName.set(row.name, [...(byName.get(row.name) || []), row]);
  const lines = new Map();
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const kinds = group.map((row) => kindOf(row, families));
    group.forEach((row, i) => {
      const same = kinds.filter((kind) => kind === kinds[i]).length;
      lines.set(row.id, same > 1 ? `${kinds[i]} ${kinds.slice(0, i + 1).filter((kind) => kind === kinds[i]).length}` : kinds[i]);
    });
  }
  return lines;
}

/** How many tiles a row of the grid holds, as the stylesheet laid them out. */
const columnsOf = (list) => getComputedStyle(list).gridTemplateColumns.split(' ').filter(Boolean).length || 1;

/**
 * One effect: the tile chooses it. Where the editor has settings for it (the operator, 2026-12-02: "Settings on Show"),
 * the pencil at the tile's end and a long press open them; every tile keeps the pencil's room, so both kinds are one box.
 */
function Tile({ row, current, stop, twin, canEdit, onFocus, onChoose }) {
  const button = useRef(null);
  // The closing sheet gives the focus back to what opened it: the tile after a long press, which a touch does not focus by itself.
  const press = usePress(() => onChoose(row), () => { button.current?.focus({ preventScroll: true }); editEffect(row.id); });
  return <li>
    <button ref={button} type="button" class="contained-row" data-effect={row.id} aria-current={current ? 'true' : undefined}
      tabIndex={stop ? 0 : -1} title={[row.name, row.desc || (row.tags || []).join(' · ')].filter(Boolean).join(': ')}
      onFocus={() => onFocus(row.id)} {...(canEdit ? press : { onClick: () => onChoose(row) })}>
      <EffectIcon row={row} />
      <span class="contained-row-text">
        <span class="contained-row-title">{row.name}</span>
        {twin && <span class="contained-row-family">{twin}</span>}
      </span>
      {current && <span class="contained-row-mark" aria-hidden="true">✓</span>}
      {row.rapidFlash && <span class="contained-rapid" title="Rapid flashing">⚡<span class="sr-only"> Rapid flashing</span></span>}
    </button>
    {canEdit && <EditButton row={row} name={twin ? `${row.name}, ${twin}` : row.name} class="contained-edit" tabIndex={stop ? 0 : -1}
      onFocus={() => onFocus(row.id)} onEdit={editEffect} />}
  </li>;
}

export function ShowEffects() {
  const s = pick(['pattern', 'patterns', 'effects', 'families', 'safety', 'running', 'control', 'live']);
  const box = effectsBox({ running: !!s.running, frozen: !!s.control?.frozen, source: pictureSourceSig.value });
  const unmet = pictureUnmetSig.value;
  const lib = librarySig.value;
  const families = s.families || lib.families || [];
  const favourites = useMemo(readFavourites, []);
  const { allRows, rows: catalogue, playingId, pins } = catalogueOf(s, lib, families, favourites);
  const rows = catalogue.filter((row) => !utilityEffect(row));
  const twins = twinLines(rows, families);
  const [query, setQuery] = useState('');
  const [focusId, setFocusId] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const search = useRef(null), list = useRef(null), scroll = useRef(null);
  const id = useId();
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = byName(rows.filter((row) => words.every((word) => matchesSearch(row, word, families))));
  // One list (the operator, 2026-11-17, "One list"). With no search the deck the header's picker had leads it, in its
  // order (starred, saved here, party looks), then the rest A to Z, each effect once; a search lists its matches A to Z.
  const deck = words.length ? [] : quickDeck(rows, pins);
  const leading = new Set(deck.map((row) => row.id));
  const found = [...deck, ...matches.filter((row) => !leading.has(row.id))];
  const playing = rows.find((row) => row.id === playingId) || allRows.find((row) => row.id === playingId);
  const currentName = playing?.name || s.pattern || 'None';
  const focused = found.find((row) => row.id === focusId) || found.find((row) => row.id === playingId) || found[0];
  const choose = (row) => tapRow(row, !!s.safety?.photosensitivityAcknowledged, setConfirm);
  const editing = editingSig.value;
  // The tile of what plays, or the first: where the focus goes when a deleted preset's tile leaves.
  const afterDelete = (gone) => {
    const left = [...(list.current?.querySelectorAll('.contained-row') || [])].filter((button) => button.dataset.effect !== gone);
    return left.find((button) => button.getAttribute('aria-current') === 'true') || left[0];
  };
  // What the editor has settings for, read once for every tile: from the library and the rows the editor itself reads.
  const editable = useMemo(() => new Set([...(s.effects || []), ...(s.patterns || [])].map((row) => row.id)
    .filter((effect) => effectHasSettings(effect, lib, s.patterns || []))), [lib, s.patterns, s.effects]);
  // The selected look's family, whether it plays, is frozen or stopped: what the header's picker offered before (G3).
  const looks = isAudioReactive(playingId, lib) ? audioReactiveChoices(lib) : [];
  const requested = searchRequestSig.value;

  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [query]);
  useEffect(() => {
    if (!requested || !search.current) return;
    search.current.focus();
    searchRequestSig.value = 0;
  }, [requested, box.picture]);

  const focusRow = (button) => {
    if (!button) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const clear = () => {
    setQuery('');
    search.current?.focus({ preventScroll: true });
  };
  const searchKey = (e) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusRow(list.current?.querySelector('[tabindex="0"]'));
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      clear();
    }
  };
  // The arrow keys go from tile to tile, also from a tile's pencil; Tab goes from the tile to its pencil.
  const listKey = (e) => {
    const buttons = [...e.currentTarget.querySelectorAll('.contained-row')];
    const at = buttons.indexOf(e.target.closest('li')?.querySelector('.contained-row'));
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? (e.key === 'ArrowUp' || e.key === 'ArrowDown'
      ? (e.key === 'ArrowUp' ? -1 : 1) * columnsOf(e.currentTarget) : undefined);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : step === undefined ? undefined : Math.max(0, Math.min(buttons.length - 1, at + step));
    if (e.code === 'Space' && buttons[at] === e.target) {
      e.preventDefault();
      if (!e.repeat) buttons[at].click();
    } else if (next !== undefined) {
      e.preventDefault();
      focusRow(buttons[next]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      search.current?.focus({ preventScroll: true });
    }
  };

  const tile = (row) => <Tile key={row.id} row={row} current={row.id === playingId} stop={row.id === focused?.id} twin={twins.get(row.id)}
    canEdit={editable.has(row.id)} onFocus={setFocusId} onChoose={choose} />;

  return <>
    {box.picture ? <section class="card contained-effects contained-picture" aria-labelledby={`${id}-title`}>
      <h2 class="card-title" id={`${id}-title`}>Effects</h2>
      <p role="status">{box.text}</p>
      {unmet && <p class="hint unmet-line" role="status">{unmet}</p>}
    </section> : <section class="card contained-effects" aria-labelledby={`${id}-title`}>
      <div class="contained-head">
        <h2 class="card-title" id={`${id}-title`}>Effects</h2>
        <span class="contained-count" role="status" aria-live="polite" aria-atomic="true">
          {words.length ? `${found.length} of ${rows.length} effects` : `${rows.length} effects`}
        </span>
      </div>
      {unmet && <p class="hint unmet-line" role="status">{unmet}</p>}
      {box.hint && <p class="hint contained-hint" role="status">{box.hint}</p>}
      {s.live?.director?.holding && <p class="hint contained-hold" role="status">
        Auto holds the picked look; it chooses again on a bar half a minute after the last pick.</p>}
      <div class="contained-tools">
        <div class="contained-current" role="status" aria-live="polite" aria-atomic="true">
          <div class="contained-current-text">
            <span class="contained-current-label">{box.label}</span>
            <span class="contained-current-name">{currentName}</span>
          </div>
          <span class="contained-current-context">{rows.some((row) => row.id === playingId) && !found.some((row) => row.id === playingId)
            ? 'Outside these results' : ''}</span>
        </div>
        <div class="contained-search-tools">
          <input ref={search} id={`${id}-search`} type="search" aria-label="Search effects" placeholder="Name, description or tag"
            autoComplete="off" spellCheck={false} aria-controls={`${id}-list`} aria-describedby={`${id}-help`} value={query}
            onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={searchKey} />
          <button class="btn" type="button" disabled={!query} onClick={clear}>Clear</button>
        </div>
      </div>
      {looks.length > 0 && <div class="show-audio-reactive" role="group" aria-label="Audio-reactive looks">
        {['Active', 'Mellow'].map((group) => (
          <div key={group} class="show-audio-reactive-row" role="group" aria-label={`Audio-reactive ${group}`}>
            <span class="show-audio-reactive-label" aria-hidden="true">{group}</span>
            {looks.filter((look) => look.group === group).map((look) => (
              <button key={look.id} type="button" class={`btn sm${playingId === look.id ? ' active' : ''}`} aria-pressed={playingId === look.id}
                aria-label={`Audio-reactive ${look.name}`} onClick={() => choose(rows.find((row) => row.id === look.id) || { id: look.id, rapidFlash: true, name: look.name })}>
                {look.name}
              </button>
            ))}
          </div>
        ))}
      </div>}
      {looks.length > 0 && <AudioReactiveColours />}
      <div class="contained-scroll" ref={scroll}>
        <ul class="contained-list" id={`${id}-list`} ref={list} aria-label="Effects" onKeyDown={listKey}>
          {found.map(tile)}
        </ul>
        {!found.length && <div class="contained-empty"><strong>No matching effects.</strong>Try another name or clear the search.</div>}
      </div>
      <p class="contained-help" id={`${id}-help`}>Arrow keys to browse · Enter or Space to select. Enter in search moves into the list.</p>
    </section>}
    {editing && <InspectorSheet id={editing} onSelect={editEffect} onPlay={(effect) => playId(effect, allRows, choose)} onClose={() => editEffect(null)}
      afterDelete={afterDelete} />}
    {confirm && <Photosensitivity preset={confirm} onCancel={() => setConfirm(null)}
      onConfirm={async () => { const row = confirm; setConfirm(null); await acknowledgeThen(() => send({ pattern: row.id })); }} />}
  </>;
}

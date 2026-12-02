import { z } from 'zod';
import { PAD_BANKS, PAD_SLOTS, PAD_COUNT, STROBE_ID, padFieldsSchema as fieldsSchema, padLayoutSchema as layoutSchema } from '../shared/party-setup.ts';
import type { PadContent, PadContentKind, PadEntry, PadLaunchMode } from '../shared/party-setup.ts';
export { PAD_BANKS, PAD_SLOTS, PAD_COUNT, STROBE_ID };
export type { PadContent, PadContentKind, PadEntry, PadLaunchMode };

import { deepFreeze, presetById } from '../shared/effects/index.ts';
import { canonical } from '../shared/effects/layer.ts';
import { HttpError, messageOf } from '../errors.ts';
import { JsonStore } from './json-store.ts';
import { snapshot } from './effect-library.ts';
import { validate, ValidationError } from './validation.ts';
import { launchOf, targetsOf } from './voices.ts';
import type { PresetLookup, Voice, VoiceManager, VoiceMode, VoiceTargets } from './voices.ts';

/**
 * Pads: two banks of eight. Each pad plays a preset or the strobe; held,
 * once or as a loop that a second press stops; on a grid of its own (0 is
 * now) and on the whole rig or some fixtures. The layout lives in
 * config/pads.json; what a pad plays is a voice (voices.ts), one per pad.
 *
 *   hold   plays while its owner renews the lease: a page over the socket
 *   once   plays its length: `?ms=`, else the preset's, else its loop's
 *   loop   latched until the pad is pressed or toggled again
 */

// The party default: 240 of the 960 ticks to the beat.
export const DEFAULT_QUANTISE = 0.25;

/** The manual strobe's hold, which the strobe installs: the strobe pad and voice-hold's `{ preset: 'strobe' }` both go through it. */
export interface StrobeHook {
  hold(owner: string, token: string, launch: { targets: VoiceTargets; quantise: number }): Voice;
  release(owner: string, token: string): void;
}

/** One issue with a new assignment, under its path in the entry. */
export interface PadIssue { path: (string | number)[]; message: string }
/** Asked of an entry before it is saved, with the one it replaces: what it names that is not there. */
export type PadAdmission = (entry: PadEntry, before: PadEntry) => PadIssue[];

/** A pad's place in the layout, bank by bank; a 400 naming the bank or the slot that is none. */
export function padIndex(bank: unknown, slot: unknown): number {
  if (bank !== 0 && bank !== 1) throw new HttpError(400, `pad: bank must be 0 or ${PAD_BANKS - 1}`);
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= PAD_SLOTS) {
    throw new HttpError(400, `pad: slot must be 0 to ${PAD_SLOTS - 1}`);
  }
  return bank * PAD_SLOTS + slot;
}

const padKey = (index: number) => `pad:${Math.floor(index / PAD_SLOTS)}:${index % PAD_SLOTS}`;

// ── The layout file ─────────────────────────────────────────────────────────

const fileSchema = z.object({ pads: layoutSchema }).strict();

const ordered = (pads: readonly PadEntry[]): PadEntry[] =>
  [...pads].sort((a, b) => (a.bank * PAD_SLOTS + a.slot) - (b.bank * PAD_SLOTS + b.slot));

// New installations pair held energy controls with spatial showpieces on the shared beat grid.
const DEFAULTS: [content: PadContent, launch: PadLaunchMode, accent: string][] = [
  [{ kind: 'preset', id: 'energy.whiteStrobe' }, 'hold', '#FFFFFF'],
  [{ kind: 'preset', id: 'energy.colorStrobe' }, 'hold', '#F472B6'],
  [{ kind: 'preset', id: 'energy.blinder' }, 'hold', '#FDE047'],
  [{ kind: 'preset', id: 'energy.uvWash' }, 'hold', '#7C3AED'],
  [{ kind: 'preset', id: 'energy.kill' }, 'hold', '#334155'],
  [{ kind: 'preset', id: 'energy.glow' }, 'hold', '#FB923C'],
  [{ kind: 'strobe', id: STROBE_ID }, 'hold', '#E2E8F0'],
  [{ kind: 'preset', id: 'v2.speakerShockwave' }, 'once', '#FF006E'],
  [{ kind: 'preset', id: 'v2.aurora' }, 'loop', '#06B6D4'],
  [{ kind: 'preset', id: 'v2.surround' }, 'loop', '#FF2BD6'],
  [{ kind: 'preset', id: 'v2.risingWall' }, 'loop', '#A855F7'],
  [{ kind: 'preset', id: 'v2.fireworks' }, 'once', '#38BDF8'],
  [{ kind: 'preset', id: 'v2.lightOrbs' }, 'loop', '#22D3EE'],
  [{ kind: 'preset', id: 'v2.grooveWave' }, 'loop', '#22C55E'],
  [{ kind: 'preset', id: 'v2.stemsSpace' }, 'loop', '#10B981'],
  [{ kind: 'preset', id: 'v2.rain' }, 'loop', '#FACC15'],
];
const startsAtOnce = (content: PadContent): boolean => content.kind === 'strobe' || content.id.startsWith('energy.');
/** The layout a fresh install starts with, frozen; labels are the presets' names. */
export const DEFAULT_PADS: readonly PadEntry[] = deepFreeze(DEFAULTS.map(([content, launch, accent], i): PadEntry => ({
  bank: Math.floor(i / PAD_SLOTS) as 0 | 1, slot: i % PAD_SLOTS,
  label: content.kind === 'strobe' ? 'Strobe' : presetById(content.id)!.name,
  accent, content, launch, quantise: startsAtOnce(content) ? 0 : DEFAULT_QUANTISE, targets: 'shared',
})));

/** A refusal in the form validate() gives one: each issue under its path. */
function refusal(label: string, issues: PadIssue[]): ValidationError {
  return new ValidationError(`${label}: ${issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
    issues.map((i) => ({ code: 'custom', path: i.path, message: i.message, input: undefined })) as unknown as z.ZodIssue[]);
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

// What a deck saved before 2026-12-02 may still hold: pads that played a pattern of the Sequence view's shelf or
// dropped one into the sequence, and the id of a named pad layout, which were kept in the sequencer's file.
const PATTERN_KINDS = new Set(['pattern', 'sequencePattern']);

/** Such a deck keeps every other pad: a pattern pad is emptied and named in a note, the layout's id is dropped. */
function withoutPatterns(doc: unknown): string[] {
  if (!isRecord(doc)) return [];
  delete doc.activeLayoutId;
  const notes: string[] = [];
  for (const pad of Array.isArray(doc.pads) ? doc.pads as unknown[] : []) {
    if (!isRecord(pad) || !isRecord(pad.content) || !PATTERN_KINDS.has(String(pad.content.kind))) continue;
    notes.push(`emptied pad ${String(pad.bank)}:${String(pad.slot)} (${String(pad.label)}), which played the pattern ${String(pad.content.id)}: patterns went with the Sequence view`);
    Object.assign(pad, { label: 'Empty', content: null });
  }
  return notes;
}

export class PadStore extends JsonStore {
  declare _layout: readonly PadEntry[];
  declare _listeners: (() => void)[];
  declare _admit: PadAdmission | null;

  /** pads.json. No file is the default layout; one that does not validate is moved aside whole (JsonStore). */
  constructor(file: string) {
    super(file, { tag: 'pads', fallback: 'starting with the default pads' });
    this._layout = DEFAULT_PADS;
    this._listeners = [];
    this._admit = null;
  }

  // Shapes only: a preset deleted since, or a fixture gone, leaves the pad
  // assigned (refused at launch), rather than costing the whole layout.
  load(): this {
    const saved = this.readMigrated(fileSchema, withoutPatterns);
    if (saved) this._layout = deepFreeze(ordered(saved.pads));
    return this;
  }

  useDefaults(): void {
    this._layout = DEFAULT_PADS;
  }

  /** Every pad, bank 0 then bank 1, as copies. */
  layout(): PadEntry[] {
    return this.view().map(snapshot);
  }

  /** The layout itself, frozen, for the live state (it rides every broadcast). */
  view(): readonly PadEntry[] {
    return this._layout;
  }

  /** One pad, as a copy. */
  get(bank: number, slot: number): PadEntry {
    return snapshot(this.view()[padIndex(bank, slot)]);
  }

  /** What decides whether an entry names what is there; asked only of what changed. */
  setAdmission(fn: PadAdmission | null): void {
    this._admit = fn;
  }

  /** Called after every saved change; never for a refused, failed or empty one. */
  onChange(fn: () => void): void {
    this._listeners.push(fn);
  }

  /** Assign one pad. Its bank and slot may come along when they are the place's own. */
  set(bank: number, slot: number, input: unknown): PadEntry {
    const index = padIndex(bank, slot);
    let body = input;
    if (isRecord(input) && (Object.hasOwn(input, 'bank') || Object.hasOwn(input, 'slot'))) {
      const { bank: b, slot: s, ...rest } = input;
      if (b !== undefined && b !== bank) throw refusal('pad', [{ path: ['bank'], message: `${String(b)} is not this pad's (${bank})` }]);
      if (s !== undefined && s !== slot) throw refusal('pad', [{ path: ['slot'], message: `${String(s)} is not this pad's (${slot})` }]);
      body = rest;
    }
    const entry: PadEntry = { bank: bank as 0 | 1, slot, ...validate(fieldsSchema, body, 'pad') };
    const issues = this._admit?.(entry, this.view()[index]) ?? [];
    if (issues.length) throw refusal('pad', issues);
    this._commit(this.view().map((p, i) => (i === index ? entry : p)));
    return snapshot(entry);
  }

  /** Replace the whole layout: sixteen pads, each place once. All or nothing. */
  validate(input: unknown, before: readonly PadEntry[] = this.view()): PadEntry[] {
    const entries = validate(layoutSchema, input, 'pads') as PadEntry[];
    const issues = entries.flatMap((entry, i) => (this._admit?.(entry, before[entry.bank * PAD_SLOTS + entry.slot]) ?? [])
      .map((issue) => ({ ...issue, path: [i, ...issue.path] })));
    if (issues.length) throw refusal('pads', issues);
    return ordered(entries);
  }

  replace(input: unknown): PadEntry[] {
    this._commit(this.validate(input));
    return this.layout();
  }

  /** Back to the default layout. */
  reset(): PadEntry[] {
    this._commit(DEFAULT_PADS);
    return this.layout();
  }

  // Written first, then published, as the effect library does; a change that
  // changes nothing is neither written nor told.
  _commit(next: readonly PadEntry[]): void {
    if (canonical(next) === canonical(this.view())) return;
    try {
      this.writeJson({ pads: next });
    } catch (err) {
      console.warn(`[pads] could not save ${this.file}: ${messageOf(err)}`);
      throw new HttpError(500, `Could not save the pads: ${messageOf(err)}`);
    }
    this._layout = deepFreeze([...next]);
    for (const fn of this._listeners) {
      try { fn(); } catch (err) { console.warn(`[pads] listener: ${messageOf(err)}`); }
    }
  }
}

// ── Playing them ────────────────────────────────────────────────────────────

export interface PadsOptions {
  beforePress?: () => void;
  voices: VoiceManager;
  store: PadStore;
  /** Presets by id or alias, as a launch reads them now (the library's, saved ones included). */
  lookup: () => PresetLookup;
  /** The patch's fixture ids now. */
  fixtureIds: () => readonly number[];
  strobe?: StrobeHook;
}

/** A voice a pad launched, or a strobe hold: what lights a pad, and what a release lets go of. */
interface PadRecord {
  /** The pad, or null for voice-hold's `{ preset: 'strobe' }`. */
  index: number | null;
  id: string;
  launchSeq: number;
  via: 'voice' | 'strobe';
  owner: string | null;
  token: string | null;
}

const HELD_ONLY = 'The strobe pad plays while it is held: press and release it';

export class Pads {
  private beforePress: (() => void) | undefined;
  declare store: PadStore;
  declare strobe: StrobeHook | undefined;
  declare _voices: VoiceManager;
  declare _lookup: () => PresetLookup;
  declare _fixtureIds: () => readonly number[];
  declare _records: PadRecord[];

  constructor({ voices, store, lookup, fixtureIds, strobe, beforePress }: PadsOptions) {
    this.beforePress = beforePress;
    this.store = store;
    this.strobe = strobe;
    this._voices = voices;
    this._lookup = lookup;
    this._fixtureIds = fixtureIds;
    this._records = [];
    store.setAdmission((entry, before) => this._admit(entry, before));
  }

  /** One pad, as a copy. */
  entry(bank: number, slot: number): PadEntry {
    return this.store.get(bank, slot);
  }

  /** A press, as the pad's launch says; null when nothing plays (an empty pad, a loop stopped). */
  press(bank: number, slot: number, owner: string, token: string): Voice | null {
    this.beforePress?.();
    const index = padIndex(bank, slot);
    const entry = this.store.get(bank, slot);
    const content = entry.content;
    if (!content) return null;
    if (content.kind === 'strobe') return this._holdStrobe(index, owner, token, this._targets(entry), entry.quantise);
    if (entry.launch === 'loop') return this._toggle(index, entry);
    if (entry.launch === 'once') return this._launch(index, entry, 'once');
    return this._launch(index, entry, 'hold', { owner, token });
  }

  /** Let go of the hold this pad launched for `owner` and `token`, whatever the pad holds now; whether one went. */
  release(bank: number, slot: number, owner: string, token: string): boolean {
    const index = padIndex(bank, slot);
    const record = this._alive().find((r) => r.index === index && r.owner === owner && r.token === token);
    if (record) this._stop(record);
    return record !== undefined;
  }

  /** Play the pad once, whatever its launch: `ms` long, else its preset's length. */
  once(bank: number, slot: number, ms?: number): Voice | null {
    this.beforePress?.();
    const index = padIndex(bank, slot);
    const entry = this.store.get(bank, slot);
    const content = entry.content;
    if (!content) return null;
    if (content.kind === 'strobe') throw new HttpError(409, HELD_ONLY);
    return this._launch(index, entry, 'once', null, ms);
  }

  /** Stop what the pad plays, or start it as a loop, whatever its launch. Null when it stopped. */
  toggle(bank: number, slot: number): Voice | null {
    this.beforePress?.();
    const index = padIndex(bank, slot);
    const entry = this.store.get(bank, slot);
    if (entry.content?.kind === 'strobe') throw new HttpError(409, HELD_ONLY);
    return this._toggle(index, entry);
  }

  /** Stop every voice a pad launched, the strobe pad's hold included; the others play on. How many. */
  stopAll(): number {
    let n = 0;
    for (const record of this._alive()) {
      if (record.index !== null && record.via === 'strobe') {
        this._stop(record);
        n++;
      }
    }
    return n + this._voices.stopWhere((v) => v.source === 'pad');
  }

  /** voice-hold's `{ preset: 'strobe' }`, through the strobe pad's hook; without one, a preset by that id (a 400). */
  holdStrobe(owner: string, token: string, targets?: unknown): Voice {
    this.beforePress?.();
    return this._holdStrobe(null, owner, token, targets);
  }

  /** Let go of `owner`'s hold under `token`, a pad's or not, by the way it was pressed. */
  releaseHold(owner: string, token: string): void {
    const record = this._alive().find((r) => r.owner === owner && r.token === token);
    if (record) this._stop(record);
    else this._voices.release(owner, token);
  }

  /** The voice each pad plays, bank 0 then bank 1, or null for a dark one. */
  lit(): (string | null)[] {
    const out: (string | null)[] = Array(PAD_COUNT).fill(null);
    // In launch order: the latest on a pad lights it.
    for (const record of this._alive()) if (record.index !== null) out[record.index] = record.id;
    return out;
  }

  /** The live state's `pads`: the layout, and which pads are lit. */
  view(): { layout: readonly PadEntry[]; lit: (string | null)[] } {
    return { layout: this.store.view(), lit: this.lit() };
  }

  _toggle(index: number, entry: PadEntry): Voice | null {
    // Stopping first, before anything a launch would ask (the acknowledgement among it).
    const current = this._alive().filter((r) => r.index === index).at(-1);
    if (current) {
      this._stop(current);
      return null;
    }
    return entry.content ? this._launch(index, entry, 'latched') : null;
  }

  _launch(index: number, entry: PadEntry, mode: VoiceMode, lease: { owner: string; token: string } | null = null, ms?: number): Voice {
    // A copy of the preset as it is now: a later edit leaves this launch as it was.
    const found = launchOf({ preset: entry.content!.id }, this._lookup());
    // Under the pad's key: a pad plays one voice at a time.
    const voice = this._voices.start({
      targets: this._targets(entry), mode, quantise: entry.quantise, key: padKey(index), source: 'pad',
      ...(lease ?? {}), ...(ms !== undefined ? { lengthMs: ms } : {}),
      spec: found.spec, tier: 'voice', label: entry.label || found.label,
      // A once with no length plays its preset's, then its kind's (voices.ts lengthBeatsOf).
      ...(mode === 'once' && ms === undefined ? { lengthBeats: found.lengthBeats } : {}),
    });
    this._remember(index, voice, 'voice', lease);
    return voice;
  }

  _holdStrobe(index: number | null, owner: string, token: string, targets: unknown, quantise = 0): Voice {
    if (this.strobe) {
      const voice = this.strobe.hold(owner, token, { targets: targetsOf(targets, this._fixtureIds()), quantise });
      this._remember(index, voice, 'strobe', { owner, token });
      return voice;
    }
    // voice-hold's own way with `{ preset: 'strobe' }`, as it was before the strobe.
    const found = launchOf({ preset: STROBE_ID }, this._lookup());
    const voice = this._voices.start({
      spec: found.spec, targets: targetsOf(targets, this._fixtureIds()), mode: 'hold', tier: 'voice', source: 'api', label: found.label, owner, token,
    });
    this._remember(index, voice, 'voice', { owner, token });
    return voice;
  }

  /** The pad's fixtures that are still patched: a fixture removed since is gone, never another's id. */
  _targets(entry: PadEntry): VoiceTargets {
    if (entry.targets === 'shared') return 'shared';
    const known = new Set(this._fixtureIds());
    return entry.targets.filter((id) => known.has(id));
  }

  _stop(record: PadRecord): void {
    this._records = this._records.filter((r) => r !== record);
    if (record.via === 'strobe' && this.strobe && record.owner !== null && record.token !== null) this.strobe.release(record.owner, record.token);
    else if (record.owner !== null && record.token !== null) this._voices.release(record.owner, record.token);
    else this._voices.stop(record.id);
  }

  _remember(index: number | null, voice: Voice, via: PadRecord['via'], lease: { owner: string; token: string } | null): void {
    // A renewal hands back the same launch: one record for it.
    this._records = this._alive().filter((r) => !(r.id === voice.id && r.launchSeq === voice.launchSeq));
    this._records.push({ index, id: voice.id, launchSeq: voice.launchSeq, via, owner: lease?.owner ?? null, token: lease?.token ?? null });
  }

  /**
   * The records whose launch still plays. One ended (a stop, a disarm, a
   * lease run out, its page gone, a launch on the same pad) is forgotten:
   * nothing hidden is left for a release or a toggle to find.
   */
  _alive(): PadRecord[] {
    this._records = this._records.filter((r) => this._voices.get(r.id)?.launchSeq === r.launchSeq);
    return this._records;
  }

  /** What a new assignment names must be there now: its preset, its fixtures. Only what changed is asked. */
  _admit(entry: PadEntry, before: PadEntry): PadIssue[] {
    const issues: PadIssue[] = [];
    const { content, targets } = entry;
    if (content && canonical(content) !== canonical(before.content)) {
      if (content.kind === 'preset' && !this._lookup()(content.id)) {
        issues.push({ path: ['content', 'id'], message: `No such preset: ${content.id}` });
      }
    }
    if (Array.isArray(targets) && canonical(targets) !== canonical(before.targets)) {
      const known = new Set(this._fixtureIds());
      for (const id of targets) if (!known.has(id)) issues.push({ path: ['targets'], message: `no fixture ${id}` });
    }
    return issues;
  }
}

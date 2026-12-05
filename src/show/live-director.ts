import { automaticPattern, fillBeats, followsBands, pickPattern, dropBurst, goldenStep } from './look.ts';
import { messageOf } from '../errors.ts';
import type { Character } from './look.ts';
import { LOCK_HOLD_MS } from '../live-input.ts';
import type { LiveEvent, LiveReading } from '../live-input.ts';

/**
 * The live director: the auto show, played by ear.
 *
 * Nothing names the track or knows it ahead: the live input hears the music,
 * and this answers what it hears as it hears it:
 *
 *   the beat         the patterns step on it already: the pattern clock
 *                    follows the live input (conductor.ts `live`);
 *   a section change a new look, chosen by pickPattern from what is playing
 *                    now — cut when the music rises, faded when it falls;
 *   a build-up       the pattern doubles its pace until what it builds to;
 *   a drop           a look of its own and the biggest gesture the moment allows
 *                    (dropBurst), on the rise — live there is no waiting to
 *                    confirm it;
 *   a spike          a short glow, rarely;
 *   silence          the rig goes dark, and comes back with a new look when the
 *                    live input hears sound again.
 *
 * Every sixteen bars without a change of section the look moves on anyway, so
 * a long passage does not sit on one pattern.
 *
 * The settings' `autoShow` switches take the patterns (Effects), the palette (Colours) or the accents out of this.
 *
 * What is playing is read off the live bands, each against its own recent
 * peak: there is no whole track to normalise against, so "loud" means loud for
 * the last minute.
 */

/** The saturated wheel of the colour presets, by index (see presets.ts), without Amber (1): on a rig it is mostly bright light. */
const WHEEL = [0, 2, 3, 4, 5, 6, 7, 8];
const COLOUR_SLOTS = ['colorA', 'colorB', 'colorC', 'colorD'];
// How fast a band's remembered peak fades, per second: about a minute to half.
const PEAK_DECAY_PER_SEC = 0.988;
// How much of a section's character comes from the last second: a few seconds
// of memory, so a single hit does not decide the look.
const CHARACTER_SMOOTHING = 0.15;
const ROTATE_BARS = 16;
// A look picked by hand stays this long before the director changes looks again: about one of its own rotations at
// dance tempo (16 bars at 128 BPM), long enough to be seen as the host's choice without taking the automatic show away.
const HAND_HOLD_MS = 30_000;
const ACCENT_COOLDOWN_MS = 4000;

type Patch = Record<string, unknown>;

export interface AutoShowChanges { effects: boolean; colours: boolean; accents: boolean }

export interface LiveDirectorOptions {
  applyPatch: (patch: Patch) => unknown;
  /** What the director may change on the rig, read at each look and event: a switch applies from the next one. All of it unless given. */
  changes?: () => AutoShowChanges;
  /** The patterns the rig can play. */
  patterns: readonly { id: string }[];
  /** Whether a rig with LED bars can take the pixel patterns. */
  pixels?: () => boolean;
  usablePatterns?: () => ReadonlySet<string> | undefined;
  /** Whether the looks hear the live bands: the audio mode is Reactive. Yes unless given. */
  reactive?: () => boolean;
  /** Whether a drop may strobe: the photosensitivity acknowledgement is given. Without it the glow plays. Yes unless given. */
  flashes?: () => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

class LiveDirector {
  declare _apply: (patch: Patch) => unknown;
  declare _changes: () => AutoShowChanges;
  declare _available: Set<string>;
  declare _pixels: () => boolean;
  declare _usablePatterns: () => ReadonlySet<string> | undefined;
  declare _reactive: () => boolean;
  declare _flashes: () => boolean;
  declare _now: () => number;
  declare _setTimer: (fn: () => void, ms: number) => unknown;
  declare _clearTimer: (timer: unknown) => void;
  declare active: boolean;
  declare _peaks: Record<string, number>;
  declare _character: Character;
  declare _lastReadingAt: number;
  declare _lockedAt: number;
  /** The live input process the readings come from (live-input.ts): a restarted one starts its count anew. */
  declare _generation: number | undefined;
  declare _bpm: number;
  declare _seed: number;
  /** The rises played, so their looks take turns whatever else changed looks in between. */
  declare _rises: number;
  declare _hue: number;
  declare _look: Patch | null;
  declare _bars: number;
  /** When the hand's look may end (the director's clock), 0 while none is held. */
  declare _heldUntil: number;
  declare _silent: boolean;
  declare _building: boolean;
  declare _doubled: boolean;
  declare _lastAccentAt: number;
  declare _burstTimer: unknown;

  constructor({ applyPatch, patterns, changes = () => ({ effects: true, colours: true, accents: true }),
    pixels = () => false, usablePatterns = () => undefined, reactive = () => true, flashes = () => true, now = () => performance.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }: LiveDirectorOptions) {
    // Called from the live input's events, where a throw would end the server:
    // a patch refused (a look that needs the photosensitivity
    // acknowledgement, 409) is logged with why, and the director plays on.
    this._apply = (patch) => {
      try {
        return applyPatch(patch);
      } catch (err) {
        console.warn(`[live] ${Object.keys(patch).join(', ')} refused: ${messageOf(err)}`);
        return undefined;
      }
    };
    this._changes = changes;
    this._available = new Set(patterns.map((p) => p.id));
    this._pixels = pixels;
    this._usablePatterns = usablePatterns;
    this._reactive = reactive;
    this._flashes = flashes;
    this._now = now;
    this._setTimer = setTimer;
    this._clearTimer = clearTimer;
    this.active = false;
    this._peaks = {};
    this._character = { kick: 0, bassline: 0, vocal: 0, hats: 0, texture: 0, energy: 0.4, pulse: 0.3 };
    this._lastReadingAt = 0;
    this._lockedAt = -Infinity;
    this._generation = undefined;
    this._bpm = 0;
    this._seed = 0;
    this._rises = 0;
    this._hue = 0;
    this._look = null;
    this._bars = 0;
    this._heldUntil = 0;
    this._silent = false;
    this._building = false;
    this._doubled = false;
    this._lastAccentAt = -Infinity;
    this._burstTimer = null;
  }

  /** Take the rig: a first look from what is playing now. */
  start(): void {
    if (this.active) return;
    this.active = true;
    this._bars = 0;
    this._heldUntil = 0;
    this._newLook({ fadeMs: 1000 });
  }

  /** Hand the rig back, with nothing of ours left on it. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    this._cancelBurst();
    this._silent = false;
    this._building = false;
    this._apply({ energyOverride: null, ...this._pace() });
  }

  /**
   * A look was picked by hand while this plays (the page, a remote, a cue): it stays for HAND_HOLD_MS, counted
   * anew from each pick. Accents keep playing over it; looks, builds and section changes wait.
   */
  hold(): void {
    if (!this.active) return;
    this._heldUntil = this._now() + HAND_HOLD_MS;
    this._look = null;
    this._building = false;
  }

  /** What the rig is showing, for the UI. `holding`: a hand's look stays until the director's next one. */
  status(): { active: boolean; pattern: string | null; silent: boolean; holding: boolean } {
    return { active: this.active, pattern: typeof this._look?.pattern === 'string' ? this._look.pattern : null, silent: this._silent,
      holding: this.active && this._heldUntil > 0 };
  }

  /** Every hop: keep the character of what is playing up to date. */
  onReading(r: LiveReading): void {
    const now = this._now();
    const dt = this._lastReadingAt ? Math.min(1, (now - this._lastReadingAt) / 1000) : 0;
    this._lastReadingAt = now;
    if (r.bpm > 0) this._bpm = r.bpm;
    const bands = r.bands || {};
    const level = (name: string, value: number | null | undefined) => {
      const v = Math.max(0, Number(value) || 0);
      const peak = Math.max(v, (this._peaks[name] || 0) * PEAK_DECAY_PER_SEC ** dt);
      this._peaks[name] = peak;
      return peak > 1e-9 ? v / peak : 0;
    };
    const sub = level('sub', bands.sub);
    const bass = level('bass', bands.bass);
    const mid = level('mid', bands.mid);
    const high = level('high', bands.high);
    const air = level('air', bands.air ?? bands.presence);
    const energy = level('energy', r.energy);
    const reading = {
      kick: sub * 0.5 + bass * 0.5,
      bassline: bass,
      vocal: mid * 0.7,
      hats: high,
      texture: air,
      energy,
    };
    const a = Math.min(1, CHARACTER_SMOOTHING * dt * 10);
    const c = this._character;
    for (const k of Object.keys(reading) as (keyof typeof reading)[]) c[k] = c[k] + (reading[k] - c[k]) * a;
    // Smoothed while locked and over a gap the live input still holds as locked. Past that hold there is no beat to follow,
    // and smoothing alone would stay above the line where the rhythmic looks give way.
    if (r.locked) this._lockedAt = now;
    c.pulse = r.locked || now - this._lockedAt <= LOCK_HOLD_MS ? c.pulse + ((r.locked ? 0.75 : 0.3) - c.pulse) * a : 0.3;

    // A restarted live input knows nothing of the silence the last one called, and will not end it.
    if (r.generation !== this._generation) {
      this._generation = r.generation;
      this._sound();
    }

    // The audio mode left Reactive under a look that follows the bands: it draws nothing now, so it gives way here and
    // not at its sixteenth bar. A hand's look is not in _look, and in a silence the rig is dark until SOUND picks anew.
    const playing = this._look?.pattern;
    if (!this._silent && typeof playing === 'string' && followsBands(playing) && !this._reactive()) this._newLook();
  }

  /** Sound after silence: the rig comes back with something new. */
  _sound(): void {
    if (!this.active || !this._silent) return;
    this._silent = false;
    this._apply({ energyOverride: null });
    if (this._heldUntil && this._now() >= this._heldUntil) this._heldUntil = 0;
    if (!this._heldUntil) this._newLook({ fadeMs: 0 });
  }

  /** How hard the rig should work: mostly how loud it is, and whether it is a dance tempo. */
  _drive(): number {
    const c = this._character;
    const danceTempo = this._bpm >= 110 && this._bpm <= 150 ? 0.15 : 0;
    return Math.max(0, Math.min(1, 0.25 + c.energy * 0.45 + c.kick * 0.15 + danceTempo));
  }

  _barMs(): number {
    return this._bpm > 0 ? (4 * 60000) / this._bpm : 2000;
  }

  /** The pace back to 1 where it is the director's: Accents is on, or a build it doubled is still on the rig. */
  _pace(): Patch {
    const mine = this._doubled || this._changes().accents;
    this._doubled = false;
    return mine ? { beatDivision: 1 } : {};
  }

  /** A new pattern for what is playing, and the palette turned on: each where its switch is on. */
  _newLook({ fadeMs = 0, rise = false }: { fadeMs?: number; rise?: boolean } = {}): void {
    if (!this.active) return;
    const { effects, colours } = this._changes();
    this._seed++;
    // Well apart from the last few, round the wheel.
    this._hue = goldenStep(this._seed, WHEEL.length);
    // A rise is picked as the hard passage it starts: the meters still read the quiet before it.
    const hard = (v: number) => Math.max(0.8, v);
    const c = this._character;
    const character: Character = rise ? { ...c, energy: hard(c.energy), kick: hard(c.kick), pulse: hard(c.pulse) } : c;
    const drive = rise ? Math.max(0.8, this._drive()) : this._drive();
    const dropLooks = ['v2.speakerShockwave', 'v2.fireworks', 'v2.orbCollision']
      .filter((id) => this._available.has(id) && automaticPattern(id, this._usablePatterns()));
    // A rise takes turns through the drop's own looks while the rig has two of them to alternate; with one left every
    // rise would land on the same look, so the pick for a hard passage chooses instead.
    const pattern = rise && dropLooks.length > 1 ? dropLooks[this._rises++ % dropLooks.length] : pickPattern({
      character, available: this._available, seed: this._seed, drive,
      dance: character.pulse, pixels: this._pixels(), usable: this._usablePatterns(), reactive: this._reactive(),
    });
    const at = (k: number) => WHEEL[(this._hue + k) % WHEEL.length];
    const look: Patch = {
      ...(effects ? { pattern } : {}),
      ...(colours ? { colorA: at(0), colorB: at(3), colorC: at(5), colorD: at(7) } : {}),
      ...this._pace(),
      ...(effects && pattern.startsWith('v2.') ? { pixelPattern: null, panelPattern: null, pixelMap: 'stage', pixelSpan: null, pixelFrom: null, split: null } : {}),
      // Only with something to fade to: a fade alone would blend the frame it started on into the picture that plays on.
      ...(fadeMs > 0 && (effects || colours) ? { fadeMs: Math.min(10000, Math.round(fadeMs)) } : {}),
    };
    this._look = look;
    this._bars = 0;
    this._building = false;
    if (Object.keys(look).length) this._apply(look);
  }

  _cancelBurst(): void {
    if (this._burstTimer !== null) this._clearTimer(this._burstTimer);
    this._burstTimer = null;
  }

  _burst(kind: string, ms: number): void {
    this._cancelBurst();
    this._burstTimer = this._setTimer(() => {
      this._burstTimer = null;
      this._apply({ energyOverride: null });
    }, ms);
    this._apply({ energyOverride: kind });
  }

  /** A musical event from the live input. */
  onEvent(e: LiveEvent): void {
    if (!this.active) return;
    const now = this._now();
    switch (e.type) {
      case 'BAR':
        // The hand's look ends on the first bar after its time is up, so the change lands on the bar line.
        if (this._heldUntil) {
          if (now >= this._heldUntil && !this._silent) { this._heldUntil = 0; this._newLook({ fadeMs: this._barMs() / 2 }); }
          break;
        }
        if (++this._bars >= ROTATE_BARS && !this._silent) this._newLook({ fadeMs: this._barMs() / 2 });
        break;
      case 'TRANSITION': {
        // In a silence there is no passage to change: a look set under the dark would be replaced when sound is back.
        if (this._heldUntil || this._silent) break;
        const rising = !!(e.data && e.data.to === 'high');
        // Into a quieter passage the room is settling, and a cut would jar;
        // into a louder one the change is the moment.
        this._newLook({ fadeMs: rising ? 0 : this._barMs() * 2, rise: rising });
        break;
      }
      case 'BUILDUP': {
        if (this._building || this._silent || this._heldUntil) break;
        this._building = true;
        const { effects, colours, accents } = this._changes();
        const pace: Patch = accents ? { beatDivision: 2 } : {};
        if (accents) this._doubled = true;
        if (effects && this._available.has('v2.risingWall') && automaticPattern('v2.risingWall', this._usablePatterns())) {
          // The wall plays over the look as it was set, less what a switch has taken from the director since.
          const kept: Patch = { ...this._look };
          if (!colours) for (const slot of COLOUR_SLOTS) delete kept[slot];
          if (!accents) delete kept.beatDivision;
          this._look = { ...kept, pattern: 'v2.risingWall', ...pace, pixelPattern: null, panelPattern: null,
            pixelMap: 'stage', pixelSpan: fillBeats('v2.risingWall'), pixelFrom: null, split: null };
          this._apply(this._look);
        } else if (accents) this._apply(pace);
        break;
      }
      case 'DROP': {
        // A drop heard in a pause is not one: its gesture would light the dark and stay, as no timer ends a burst in silence.
        if (this._silent) break;
        if (!this._heldUntil) this._newLook({ rise: true });
        if (!this._changes().accents) break;
        const kind = this._flashes() ? dropBurst({ character: this._character, drive: this._drive() }) : 'glow';
        // A bar, at most 2.5 s: the live input's tempo (60 to 190 BPM) keeps a bar over a second.
        this._burst(kind, Math.min(2500, this._barMs()));
        this._lastAccentAt = now;
        break;
      }
      case 'ENERGY_SPIKE': {
        if (!this._changes().accents || now - this._lastAccentAt < ACCENT_COOLDOWN_MS || this._silent) break;
        if (this._drive() < 0.45) break;
        this._lastAccentAt = now;
        // An accent marks a loud moment and never blacks the rig: darkness is silence's.
        this._burst('glow', 150);
        break;
      }
      case 'SOUND':
        this._sound();
        break;
      case 'SILENCE':
        if (this._silent) break;
        this._cancelBurst();
        this._silent = true;
        this._building = false;
        // Held, not timed: the rig stays dark until the live input hears sound again (SOUND).
        this._apply({ energyOverride: 'kill', ...this._pace() });
        break;
      default:
        break;
    }
  }
}

export default LiveDirector;

import { HardwareGuard } from './hardware-guard.ts';
import type { LightMeasure } from './hardware-guard.ts';
import type { RateLimits } from './hardware.ts';
import type { Colour } from '../types/rig.ts';
import { HdFlashGuard } from './effects/flash-guard.ts';
import { hdGuarded } from './effects/layer.ts';
import { createFlashLimiter } from './flash-limit.ts';

// One output policy owns device, effect and room history across every voice handover.
export class OutputGuard {
  private hardware = new HardwareGuard();
  private emitted = new HardwareGuard();
  private nativeStrobe = new HardwareGuard();
  private party: HdFlashGuard;
  private intervalMs: number;
  private room = createFlashLimiter();
  private seen = new Map<number | string, number>();
  private nextSweep = -Infinity;

  constructor(intervalMs: number) { this.intervalMs = intervalMs; this.party = new HdFlashGuard(intervalMs); }

  get retainedEffectUnits(): number { return this.seen.size; }

  setInterval(intervalMs: number): void { this.party.setInterval(intervalMs); this.intervalMs = intervalMs; }

  light(id: string, colour: Colour, dim: number, now: number, limits: RateLimits, owner: string,
    immediateBlack = false): { colour: Colour; dim: number } {
    return this.hardware.light(id, colour, dim, now, limits, owner, immediateBlack);
  }

  measuredLight(id: string, colour: Colour, dim: number, now: number, limits: RateLimits, owner: string,
    immediateBlack: boolean, measure: LightMeasure, scale = 1): { colour: Colour; dim: number } {
    return this.emitted.light(id, colour, dim, now, limits, owner, immediateBlack, measure, scale);
  }

  nativeLevel(id: string, level: number, now: number, limits: RateLimits, cycle?: number): number {
    return this.nativeStrobe.apply(id, level, now, limits, cycle);
  }

  effectLevel(unit: number | string, dim: number, scale: number, kind: string | null | undefined, now: number): number {
    if (now >= this.nextSweep) {
      this.nextSweep = now + 1000;
      for (const [key, at] of this.seen) if (now - at > Math.max(1000, this.intervalMs)) {
        this.party.forget(key); this.seen.delete(key);
      }
    }
    if (hdGuarded(kind)) {
      if (this.party.apply(unit, dim / 255 * scale, now) === 0) dim = 0;
    } else this.party.clear(unit);
    this.seen.set(unit, now);
    return dim;
  }

  targetRoom(luminance: number, now: number): number { return this.room.target(luminance, now); }
  /** The room's light as it went out, on every frame; `limited` while the flash limit is on. */
  commitRoom(luminance: number, now: number, limited: boolean): void { this.room.commit(luminance, now, limited); }
  /** The most changes of the room's light the flash limit has counted in any one second since it was switched on. */
  get roomChanges(): number { return this.room.most(); }

  retain(ids: ReadonlySet<string>): void {
    this.hardware.retain(ids);
  }

  retainEmitted(ids: ReadonlySet<string>): void { this.emitted.retain(ids); }
  retainNative(ids: ReadonlySet<string>): void { this.nativeStrobe.retain(ids); }

  retainEffects(ids: ReadonlySet<number | string>): void {
    for (const unit of this.seen.keys()) if (!ids.has(unit)) this.party.clear(unit);
  }

  blackout(): void {
    this.hardware.blackout(); this.emitted.blackout(); this.nativeStrobe.blackout();
    for (const unit of this.seen.keys()) this.party.clear(unit);
  }

  resetEffects(): void { this.party.reset(); this.seen.clear(); this.nextSweep = -Infinity; }

  clone(): OutputGuard {
    const copy = new OutputGuard(this.intervalMs);
    copy.hardware = this.hardware.clone(); copy.emitted = this.emitted.clone(); copy.nativeStrobe = this.nativeStrobe.clone();
    copy.party = this.party.clone(); copy.room = this.room.clone();
    copy.seen = new Map(this.seen);
    copy.nextSweep = this.nextSweep;
    return copy;
  }
}

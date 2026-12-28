// Only bright rises spend the hd.* guard; held light must not consume another admission.

export class HdFlashGuard {
  private intervalMs: number;
  private units = new Map<number | string, { bright: boolean; lastRise: number | null }>();
  private bright = 0;

  constructor(intervalMs: number) { this.intervalMs = intervalMs; }

  get size(): number { return this.units.size; }

  get brightCount(): number { return this.bright; }

  // New limits retain admitted rises so edits cannot reset the safety history.
  setInterval(intervalMs: number): void {
    if (!(Number.isFinite(intervalMs) && intervalMs >= 0)) throw new RangeError('the flash interval must be a finite number of ms, 0 or more');
    this.intervalMs = intervalMs;
  }

  apply(unit: number | string, output01: number, nowMs: number): number {
    if (this.intervalMs <= 0) return output01;
    let state = this.units.get(unit);
    if (!state) { state = { bright: false, lastRise: null }; this.units.set(unit, state); }
    if (!(output01 >= 0.55)) { this.dim(state); return output01; }
    if (state.bright) return output01;
    // A blocked rise must not latch bright or advance its admission time.
    if (state.lastRise !== null && nowMs - state.lastRise < this.intervalMs) return 0;
    state.bright = true;
    this.bright++;
    state.lastRise = nowMs;
    return output01;
  }

  private dim(state: { bright: boolean }): void {
    if (state.bright) { state.bright = false; this.bright--; }
  }

  // Other layers end held brightness without spending a rise.
  clear(unit: number | string): void {
    const state = this.units.get(unit);
    if (state) this.dim(state);
  }

  forget(unit: number | string): void { this.clear(unit); this.units.delete(unit); }

  reset(): void { this.units.clear(); this.bright = 0; }

  clone(): HdFlashGuard {
    const copy = new HdFlashGuard(this.intervalMs);
    for (const [unit, state] of this.units) copy.units.set(unit, { ...state });
    copy.bright = this.bright;
    return copy;
  }
}

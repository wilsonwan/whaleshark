/** A clock that is corrected by less than this counts as the same clock. */
export const smallStepMs = 10_000;

/** Notices when the clock of the computer was set back, as every end would then come later. */
export class SetBack {
  #latest = -Infinity;

  /** A time that has passed already. */
  saw(time: number): void {
    this.#latest = Math.max(this.#latest, time);
  }

  /** By how many milliseconds the clock went back since the latest time seen, or 0. */
  by(now: number): number {
    const back = this.#latest - now;
    if (back < smallStepMs) {
      this.saw(now);
      return 0;
    }
    this.#latest = now;
    return back;
  }
}

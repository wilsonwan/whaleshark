import type { SessionClock } from "../timeline.ts";

/** What reading one line costs beside its bytes. */
const lineBytes = 1024;

/** How many bytes another computer may send: so many at once, and so many more in every second. */
export class Share {
  readonly #clock: Pick<SessionClock, "now">;
  readonly #atOnce: number;
  readonly #perSecond: number;
  #left: number;
  #at: number;

  constructor(
    clock: Pick<SessionClock, "now">,
    { atOnce, perSecond }: { atOnce: number; perSecond: number },
  ) {
    this.#clock = clock;
    this.#atOnce = atOnce;
    this.#perSecond = perSecond;
    this.#left = atOnce;
    this.#at = clock.now();
  }

  /** How many milliseconds nothing more may be read, or 0. */
  take(bytes: number, lines: number): number {
    const now = this.#clock.now();
    const gained = (Math.max(0, now - this.#at) / 1000) * this.#perSecond;
    this.#at = now;
    this.#left = Math.min(this.#atOnce, this.#left + gained) - bytes - lines * lineBytes;
    return this.#left >= 0 ? 0 : Math.ceil((-this.#left / this.#perSecond) * 1000);
  }
}

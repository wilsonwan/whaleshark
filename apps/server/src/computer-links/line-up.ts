import type { SessionClock } from "../timeline.ts";

/** How often those who wait look for room again. */
export const lookAgainMs = 10_000;
/** How long the place is kept of one whose call ended before there was room. */
export const keptPlaceMs = 120_000;
const maxWaiting = 100;

interface Waiting {
  who: string;
  /** Undefined while nobody waits at this place. */
  look: (() => Promise<void>) | undefined;
  timer?: unknown;
}

export type Turn<T> = { found: T } | { place: number };

/** Those who wait for room, in the order in which they came. */
export class LineUp {
  readonly #clock: SessionClock;
  #line: Waiting[] = [];
  #looking: Promise<void> | undefined;
  #isStale = false;
  #timer: unknown;

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  /**
   * Looks for room until there is some or the time is over, and rejects when `look` does or the
   * signal ends it. `giveBack` gets what was found too late. The place stays for a while for whoever
   * asks again. Undefined when too many wait.
   */
  wait<T>(
    who: string,
    look: () => Promise<T | undefined>,
    giveBack: (found: T) => void,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<Turn<T>> | undefined {
    let place = this.#line.find((one) => one.who === who && !one.look);
    if (!place) {
      if (this.#line.length >= maxWaiting) return undefined;
      this.#line.push((place = { who, look: undefined }));
    }
    this.#clock.clearTimeout(place.timer);
    const waiting = place;
    return new Promise<Turn<T>>((resolve, reject) => {
      const end = () => {
        this.#clock.clearTimeout(waiting.timer);
        signal.removeEventListener("abort", stop);
        waiting.look = undefined;
      };
      const leave = () => {
        end();
        this.#line = this.#line.filter((one) => one !== waiting);
      };
      const stop = () => {
        leave();
        reject(signal.reason as Error);
      };
      const lookForThisCall = async () => {
        const isOver = () => waiting.look !== lookForThisCall;
        try {
          const found = await look();
          if (found === undefined) return;
          if (isOver()) return giveBack(found);
          leave();
          resolve({ found });
        } catch (error) {
          if (isOver()) return;
          leave();
          reject(error as Error);
        }
      };
      waiting.look = lookForThisCall;
      waiting.timer = this.#clock.setTimeout(() => {
        const at = this.#line.indexOf(waiting) + 1;
        end();
        waiting.timer = this.#clock.setTimeout(leave, keptPlaceMs);
        resolve({ place: at });
      }, waitMs);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) return stop();
      this.look();
    });
  }

  /** There may be room now. */
  look(): void {
    if (this.#looking) {
      this.#isStale = true;
      return;
    }
    this.#clock.clearTimeout(this.#timer);
    this.#looking = this.#lookInOrder().finally(() => {
      this.#looking = undefined;
      if (this.#isStale) {
        this.#isStale = false;
        return this.look();
      }
      if (this.#line.some((one) => one.look))
        this.#timer = this.#clock.setTimeout(() => this.look(), lookAgainMs);
    });
  }

  stop(): void {
    this.#clock.clearTimeout(this.#timer);
    for (const { timer } of this.#line) this.#clock.clearTimeout(timer);
    this.#line = [];
  }

  async #lookInOrder(): Promise<void> {
    for (const one of this.#line) {
      let looked;
      while (one.look && one.look !== looked) {
        looked = one.look;
        await looked();
      }
    }
  }
}

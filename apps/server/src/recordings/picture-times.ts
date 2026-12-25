import type { SessionClock } from "../timeline.ts";

/** Longer than a picture is ever on its way, so the device tells the time in another way now. */
const otherClockMs = 5_000;

/**
 * Tells when each picture of a video was on the screen, in milliseconds after the first one. The
 * time of a picture is 32 bits of the device's own clock. The picture that came fastest ties that
 * clock to ours.
 */
export class PictureTimes {
  readonly #clock: Pick<SessionClock, "now">;
  #startedAt: number | undefined;
  #last = 0;
  #device = 0;
  #shortestWay = Infinity;

  constructor(clock: Pick<SessionClock, "now">) {
    this.#clock = clock;
  }

  /** Takes the time of the picture that came now. */
  next(time: number): number {
    const now = this.#clock.now();
    if (this.#startedAt !== undefined) this.#device += (time - this.#last) | 0;
    this.#startedAt ??= now;
    this.#last = time;
    const way = now - this.#device;
    if (way - this.#shortestWay > otherClockMs) this.#shortestWay = way;
    this.#shortestWay = Math.min(this.#shortestWay, way);
    return Math.max(0, this.#device + this.#shortestWay - this.#startedAt);
  }
}

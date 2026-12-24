import type { SessionClock } from "../timeline.ts";

/** What reading one line costs beside its bytes. */
const lineBytes = 1024;
/** What a new connection costs. Node reads up to so much of it before anything can be decided. */
export const connectionBytes = 64 * 1024;
/** So many connections are read at once, and after them one in each of these times. */
export const connectionsAtOnce = 5;
export const betweenConnectionsMs = 5000;
const sameWordsMs = 60_000;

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
    this.#gain();
    return this.#spend(bytes + lines * lineBytes);
  }

  /** Like `take`, but what is owed does not grow over what may be sent at once. */
  takeWithin(bytes: number): number {
    this.#gain();
    return this.#spend(Math.min(bytes, Math.max(0, this.#left + this.#atOnce)));
  }

  #gain(): void {
    const now = this.#clock.now();
    const gained = (Math.max(0, now - this.#at) / 1000) * this.#perSecond;
    this.#at = now;
    this.#left = Math.min(this.#atOnce, this.#left + gained);
  }

  #spend(bytes: number): number {
    this.#left -= bytes;
    return this.#left >= 0 ? 0 : Math.ceil((-this.#left / this.#perSecond) * 1000);
  }
}

/** What one computer may do here, over all its connections together. */
export class ComputerLimits {
  readonly share: Share;
  readonly #clock: Pick<SessionClock, "now">;
  readonly #said = new Map<string, number>();
  /** When every connection that was read has had its time. */
  #free = -Infinity;

  constructor(clock: Pick<SessionClock, "now">, limits: { atOnce: number; perSecond: number }) {
    this.#clock = clock;
    this.share = new Share(clock, limits);
  }

  /** How many milliseconds nothing may be read of a new connection, or 0. */
  connect(): number {
    const crowded = this.#busyMs - (connectionsAtOnce - 1) * betweenConnectionsMs;
    return Math.max(this.share.takeWithin(connectionBytes), crowded, 0);
  }

  reads(): void {
    this.#free = this.#clock.now() + this.#busyMs + betweenConnectionsMs;
  }

  get #busyMs(): number {
    const left = Math.max(0, this.#free - this.#clock.now());
    return Math.min(left, connectionsAtOnce * betweenConnectionsMs);
  }

  /** Whether the log gets these words now. It gets the same ones once a minute. */
  mayLog(words: string): boolean {
    const now = this.#clock.now();
    if (Math.abs(now - (this.#said.get(words) ?? -Infinity)) < sameWordsMs) return false;
    this.#said.set(words, now);
    return true;
  }
}

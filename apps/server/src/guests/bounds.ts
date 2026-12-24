import type { SessionClock } from "../timeline.ts";
import {
  connectionsOfOne,
  connectionsOfWide,
  keptConnections,
  maxConnections,
} from "./program/wire.ts";

type Clock = Pick<SessionClock, "now">;

/** Allows so much in a second, and as much at once. What it lent too much is paid back first. */
export class Allowance {
  readonly #clock: Clock;
  readonly #aSecond: number;
  readonly #most: number;
  #left: number;
  #at: number;

  constructor(clock: Clock, aSecond: number, most = aSecond) {
    this.#clock = clock;
    this.#aSecond = aSecond;
    this.#most = most;
    this.#left = most;
    this.#at = clock.now();
  }

  /** Whether at most an eighth of it is in use. */
  get isHardlyUsed(): boolean {
    return this.open && this.#left >= (this.#most * 7) / 8;
  }

  /** Whether nothing of it is in use. */
  get full(): boolean {
    return this.open && this.#left === this.#most;
  }

  /** Whether anything is left. A clock that was set back gives nothing. */
  get open(): boolean {
    const now = this.#clock.now();
    const passed = Math.max(0, now - this.#at);
    this.#at = now;
    this.#left = Math.min(this.#most, this.#left + (passed * this.#aSecond) / 1000);
    return this.#left > 0;
  }

  spend(amount: number): boolean {
    const { open } = this;
    this.#left -= amount;
    return open;
  }
}

interface Rate {
  aSecond: number;
  atOnce: number;
}

/** What some connections together may take: how many are open, how fast they come, and bytes. */
export interface Limits {
  most: number;
  arrivals: Rate;
  bytesIn: Rate;
  bytesOut: Rate;
}

const KiB = 1024;
const MiB = 1024 * KiB;

/**
 * The program keeps to its own numbers by ending the connections that matter least. Until it did,
 * a few more stand here, so that somebody who holds every place cannot keep the next one out.
 */
export const ofOne: Limits = {
  most: connectionsOfOne + 16,
  arrivals: { aSecond: 10, atOnce: connectionsOfOne + 16 },
  bytesIn: { aSecond: 64 * KiB, atOnce: 256 * KiB },
  bytesOut: { aSecond: MiB, atOnce: 2 * MiB },
};
/** The same for a /48 of IPv6 as a whole. */
export const ofWide: Limits = {
  most: connectionsOfWide + 64,
  arrivals: { aSecond: 40, atOnce: connectionsOfWide + 64 },
  bytesIn: { aSecond: 256 * KiB, atOnce: MiB },
  bytesOut: { aSecond: 4 * MiB, atOnce: 8 * MiB },
};
/** The same for every address that showed no right key. Its arrivals are for those who come often. */
export const ofStrangers: Limits = {
  most: maxConnections - keptConnections + 200,
  arrivals: { aSecond: 50, atOnce: 100 },
  bytesIn: { aSecond: 512 * KiB, atOnce: 512 * KiB },
  bytesOut: { aSecond: 4 * MiB, atOnce: 4 * MiB },
};
/** The arrivals of strangers from whose address few came lately, such as a guest's first visit. */
export const newcomers: Rate = { aSecond: 100, atOnce: 200 };
/** The same for every address that showed one. Strangers take nothing of it. */
export const ofGuests: Limits = {
  most: keptConnections + 100,
  arrivals: { aSecond: 50, atOnce: 100 },
  bytesIn: { aSecond: 512 * KiB, atOnce: 512 * KiB },
  bytesOut: { aSecond: 8 * MiB, atOnce: 8 * MiB },
};

export class Bound {
  readonly #most: number;
  readonly arrivals: Allowance;
  readonly bytesIn: Allowance;
  readonly bytesOut: Allowance;
  held = 0;

  constructor(clock: Clock, { most, arrivals, bytesIn, bytesOut }: Limits) {
    const allowance = ({ aSecond, atOnce }: Rate) => new Allowance(clock, aSecond, atOnce);
    this.#most = most;
    this.arrivals = allowance(arrivals);
    this.bytesIn = allowance(bytesIn);
    this.bytesOut = allowance(bytesOut);
  }

  get hasPlace(): boolean {
    return this.held < this.#most;
  }

  /** Whether another one in its place would allow no more. */
  get isUnused(): boolean {
    return !this.held && this.arrivals.full && this.bytesIn.full && this.bytesOut.full;
  }
}

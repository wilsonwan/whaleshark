import type { Device } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import type { PlatformPhones } from "./platform.ts";

const lookMs = 2_000;
/** How often a phone is kept on: less than the shortest time after which it turns its screen off. */
const looksToKeepOn = 4;
/** Longer than a view needs to move into another window. */
const restMs = 5_000;
/** Shorter than the time that the server has to stop. */
const closeMs = 1_500;

export interface PhoneCareOptions {
  clock: SessionClock;
  phones: PlatformPhones;
  isViewed: (phone: string) => boolean;
  isUsedByAgent: (phone: string) => boolean;
  /** `isAsleep` may be different now. */
  changed: () => void;
}

interface Cared {
  isAsleep: boolean;
  looks: number;
  usedAt: number;
}

/**
 * Looks after the real phones that are in use from here. It keeps one on while an agent works on
 * it, and puts it back as it was when nobody uses it any more.
 */
export class PhoneCare {
  readonly #options: PhoneCareOptions;
  readonly #cared = new Map<string, Cared>();
  #ready: ReadonlySet<string> = new Set();
  #timer: unknown;
  #isLooking = false;
  #isStopped = false;

  constructor(options: PhoneCareOptions) {
    this.#options = options;
  }

  /** Whether the screen of a phone that somebody looks at is off. */
  isAsleep(phone: string): boolean {
    return this.#cared.get(phone)?.isAsleep ?? false;
  }

  check(devices: readonly Device[]): void {
    const { phones } = this.#options;
    if (this.#isStopped) return;
    const before = this.#ready;
    this.#ready = new Set(
      devices
        .filter(({ kind, state }) => kind === "phone" && state === "ready")
        .map(({ id }) => id),
    );
    for (const phone of this.#ready) {
      if (this.#cared.has(phone)) continue;
      if (this.#isUsed(phone))
        this.#cared.set(phone, { isAsleep: false, looks: 0, usedAt: this.#options.clock.now() });
      else if (!before.has(phone)) phones.putBack(phone).catch(() => {});
    }
    if (this.#cared.size && !this.#isLooking && this.#timer === undefined) void this.#look();
  }

  async release() {
    this.#options.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    const phones = [...this.#cared.keys()];
    this.#cared.clear();
    this.#ready = new Set();
    const results = await Promise.allSettled(
      phones.map((phone) => this.#options.phones.putBack(phone)),
    );
    if (results.some((result) => result.status === "rejected"))
      throw new Error("A phone could not be restored.");
  }

  /** Puts the phones back that are still in use. */
  async stop(): Promise<void> {
    this.#isStopped = true;
    const { clock, phones } = this.#options;
    clock.clearTimeout(this.#timer);
    const all = [...this.#cared.keys()].map((phone) => phones.putBack(phone).catch(() => {}));
    this.#cared.clear();
    if (all.length)
      await Promise.race([
        Promise.all(all),
        new Promise<void>((resolve) => clock.setTimeout(resolve, closeMs)),
      ]);
  }

  #isUsed(phone: string): boolean {
    return this.#options.isViewed(phone) || this.#options.isUsedByAgent(phone);
  }

  async #look(): Promise<void> {
    const { clock } = this.#options;
    this.#timer = undefined;
    this.#isLooking = true;
    await Promise.all([...this.#cared].map(([phone, cared]) => this.#lookAt(phone, cared)));
    this.#isLooking = false;
    if (this.#cared.size && !this.#isStopped)
      this.#timer = clock.setTimeout(() => void this.#look(), lookMs);
  }

  async #lookAt(phone: string, cared: Cared): Promise<void> {
    const { clock, phones, isUsedByAgent, changed } = this.#options;
    if (this.#isUsed(phone)) cared.usedAt = clock.now();
    else if (clock.now() - cared.usedAt >= restMs) {
      this.#cared.delete(phone);
      await phones.putBack(phone).catch(() => {});
      return;
    }
    if (isUsedByAgent(phone) && cared.looks++ % looksToKeepOn === 0)
      await phones.keepOn(phone).catch(() => {});
    const isAsleep = !(await phones.isOn(phone).catch(() => true));
    if (isAsleep === cared.isAsleep || !this.#cared.has(phone)) return;
    cared.isAsleep = isAsleep;
    changed();
  }
}

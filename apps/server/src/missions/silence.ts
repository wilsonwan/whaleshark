import type { SessionClock } from "../timeline.ts";

const minute = 60_000;
/** How long the agent of a working coordinator may report nothing, without and with a running step. */
export const silentAfterMs = { soon: 5 * minute, later: 30 * minute };

const lookMs = 15_000;
/** How much later than planned a look may come before the computer is taken to have slept. */
const lateMs = 15_000;

interface Watched {
  signAt: number;
  /** How long it has owed a sign, by the looks so far. */
  waited: number;
  /** Whether it owed a sign at the last look too. */
  owes: boolean;
  isSilent: boolean;
}

interface Options {
  clock: SessionClock;
  /** Whether a sign is due soon, or later because a step runs, or not at all now. */
  owesSign: (session: string) => keyof typeof silentAfterMs | undefined;
  /** Called when a session falls silent or gives a sign again. */
  changed: (session: string) => void;
}

/**
 * Watches which coordinators work and give no sign. It looks several times a minute and adds up the
 * time between two looks, as the clock alone does not say whether the computer slept.
 */
export class Silence {
  readonly #options: Options;
  readonly #watched = new Map<string, Watched>();
  #timer: unknown;
  #lookedAt = 0;
  #lookDueAt = 0;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Since when a session gives no sign, or null while it is not silent. */
  since(session: string): number | null {
    const watched = this.#watched.get(session);
    return watched?.isSilent ? watched.signAt : null;
  }

  /** Watches a session while it works. The caller hears nothing of a silence that ends with that. */
  follow(session: string, works: boolean): void {
    if (!works) this.#watched.delete(session);
    else if (!this.#watched.has(session)) {
      const signAt = this.#options.clock.now();
      this.#watched.set(session, { signAt, waited: 0, owes: true, isSilent: false });
      if (this.#timer === undefined) this.#plan(signAt);
    }
  }

  sign(session: string): void {
    const watched = this.#watched.get(session);
    if (!watched) return;
    watched.signAt = this.#options.clock.now();
    watched.waited = 0;
    if (!watched.isSilent) return;
    watched.isSilent = false;
    this.#options.changed(session);
  }

  close(): void {
    this.#watched.clear();
    this.#options.clock.clearTimeout(this.#timer);
  }

  #plan(now: number): void {
    this.#timer = undefined;
    if (!this.#watched.size) return;
    const left = [...this.#watched].flatMap(([session, { waited, isSilent, signAt }]) => {
      const due = isSilent ? undefined : this.#options.owesSign(session);
      return due ? silentAfterMs[due] - waited + Math.max(0, signAt - now) : [];
    });
    const wait = Math.max(0, Math.min(lookMs, ...left));
    this.#lookedAt = now;
    this.#lookDueAt = now + wait;
    this.#timer = this.#options.clock.setTimeout(() => this.#look(), wait);
  }

  #look(): void {
    const now = this.#options.clock.now();
    const hasSlept = now < this.#lookedAt || now > this.#lookDueAt + lateMs;
    for (const [session, watched] of this.#watched) {
      if (watched.isSilent) continue;
      const due = this.#options.owesSign(session);
      const passed = Math.max(0, now - Math.max(this.#lookedAt, watched.signAt));
      if (hasSlept) watched.waited = 0;
      else if (due && watched.owes) watched.waited += passed;
      watched.owes = due !== undefined;
      if (!due || watched.waited < silentAfterMs[due]) continue;
      watched.isSilent = true;
      this.#options.changed(session);
    }
    this.#plan(now);
  }
}

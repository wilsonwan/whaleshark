import type { SessionClock } from "../timeline.ts";
import { choose, type Candidate, type Wanted } from "./choice.ts";
import type { Described } from "./describe.ts";
import { LineUp, type Turn } from "./line-up.ts";

const dayMs = 24 * 60 * 60_000;
/** A computer that went away this often within a day is chosen last. */
export const oftenAway = 3;

export interface SharingOptions {
  clock: SessionClock;
  here: () => { computer: string; name: string };
  describeHere: () => Promise<Described>;
  linked: () => { computer: string; name: string }[];
  /** Undefined when it does not answer. */
  describe: (computer: string) => Promise<Described | undefined>;
}

export interface Given {
  computer: string;
  isHere: boolean;
  /** The session began there, or did not. Until then it counts as an agent there. */
  settled: () => void;
}

export class NowhereError extends Error {}

/** Chooses the computer for work that nobody gave to one by name. */
export class Sharing {
  readonly #options: SharingOptions;
  readonly #lineUp: LineUp;
  readonly #given = new Set<{ computer: string; settledAt: number }>();
  readonly #wentAway = new Map<string, number[]>();
  #moment = 0;

  constructor(options: SharingOptions) {
    this.#options = options;
    this.#lineUp = new LineUp(options.clock);
  }

  stop(): void {
    this.#lineUp.stop();
  }

  wentAway(computer: string): void {
    this.#wentAway.set(computer, [...this.#timesAway(computer), this.#options.clock.now()]);
  }

  /** A computer has room again, perhaps. */
  look(): void {
    this.#lineUp.look();
  }

  /** Rejects with a `NowhereError` when no computer could take it. Undefined when too many wait. */
  find(
    who: string,
    wanted: Wanted,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<Turn<Given>> | undefined {
    const giveBack = ({ settled }: Given) => settled();
    return this.#lineUp.wait(who, () => this.#choose(wanted), giveBack, waitMs, signal);
  }

  #timesAway(computer: string): number[] {
    const since = this.#options.clock.now() - dayMs;
    return (this.#wentAway.get(computer) ?? []).filter((at) => at > since).slice(-oftenAway);
  }

  async #choose(wanted: Wanted): Promise<Given | undefined> {
    const { here, linked, describe, describeHere } = this.#options;
    const askedAt = ++this.#moment;
    const own = here();
    const places = [
      { ...own, isHere: true, asks: describeHere },
      ...linked().map((one) => ({ ...one, isHere: false, asks: () => describe(one.computer) })),
    ].filter(({ computer }) => wanted.among?.includes(computer) ?? true);
    const candidates = await Promise.all(
      places.map(async ({ asks, ...one }) => ({ ...one, described: await asks() })),
    );
    const choice = choose(
      candidates.map((one): Candidate => ({
        ...one,
        given: this.#givenSince(one.computer, askedAt),
        isOftenAway: this.#timesAway(one.computer).length >= oftenAway,
      })),
      wanted,
    );
    if (choice.is === "none") throw new NowhereError(choice.why.join(". "));
    if (choice.is === "full") return undefined;
    const { computer } = choice;
    const given = { computer, settledAt: Infinity };
    this.#given.add(given);
    const settled = () => {
      given.settledAt = Math.min(given.settledAt, ++this.#moment);
    };
    return { computer, isHere: computer === own.computer, settled };
  }

  /** What was still beginning there when the computer was asked how busy it is. */
  #givenSince(computer: string, askedAt: number): number {
    for (const one of this.#given) if (one.settledAt < askedAt) this.#given.delete(one);
    return [...this.#given].filter((one) => one.computer === computer).length;
  }
}

import type { SessionClock } from "../timeline.ts";
import type { DeviceNotes } from "./device-notes.ts";

/** `host` draws with the graphics card, and `swangle` with the processor. */
export type GraphicsWay = "host" | "swangle";

const dayMs = 24 * 60 * 60_000;
const weekMs = 7 * dayMs;

/**
 * Which way an emulator draws. After a crash of the fast way the other one is used for a day, and
 * for a week when the fast way crashes again within a day of its next try.
 */
export class GraphicsWays {
  readonly #notes: DeviceNotes;
  readonly #clock: SessionClock;
  readonly #log: (line: string) => void;

  constructor(notes: DeviceNotes, clock: SessionClock, log: (line: string) => void) {
    this.#notes = notes;
    this.#clock = clock;
    this.#log = log;
  }

  /** The way for a start now. */
  next(): GraphicsWay {
    const { hostCrash } = this.#notes.values;
    if (!hostCrash) return "host";
    const now = this.#clock.now();
    if (now < hostCrash.pausedUntil) return "swangle";
    if (hostCrash.triedAt === undefined) this.#remember({ ...hostCrash, triedAt: now });
    return "host";
  }

  /** Takes a crash, and gives the other way. */
  afterCrash(way: GraphicsWay): GraphicsWay {
    if (way === "swangle") return "host";
    const now = this.#clock.now();
    const triedAt = this.#notes.values.hostCrash?.triedAt;
    const isAgain = triedAt !== undefined && now - triedAt < dayMs;
    this.#remember({ pausedUntil: now + (isAgain ? weekMs : dayMs) });
    return "swangle";
  }

  #remember(hostCrash: DeviceNotes["values"]["hostCrash"]): void {
    try {
      this.#notes.set({ hostCrash });
    } catch (error) {
      this.#log(`Could not remember the graphics: ${(error as Error).message}`);
    }
  }
}

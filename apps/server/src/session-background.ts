import { randomUUID } from "node:crypto";
import {
  maxBackgroundEntries,
  maxBackgroundTextLength,
  maxNoticeLength,
  type SessionBackground as Entry,
} from "@whaleshark/protocol";
import type { BackgroundWork } from "./adapter.ts";
import { cutString } from "./item-size.ts";

/**
 * How long after the last turn that the agent did not begin by itself what runs in the background
 * may go on. A turn the agent begins by itself does not start it anew, or a watcher never ended.
 */
export const backgroundLimitMs = 4 * 60 * 60_000;

const maxNamed = 80;
const mostNamed = 5;

interface Kept extends Entry {
  key: string;
  stopConfirmed?: boolean;
}

/** What the agent of one session runs in the background now, under ids for the apps. */
export class SessionBackground {
  #kept: Kept[] = [];

  /** Takes the agent's whole list. `itemOf` finds the item of a subagent's key. */
  set(
    works: readonly BackgroundWork[],
    canStop: boolean,
    scrub: (text: string) => string,
    itemOf: (key: string) => string | undefined,
  ): void {
    const before = new Map(this.#kept.map((entry) => [entry.key, entry]));
    this.#kept = works.slice(-maxBackgroundEntries).map((work) => {
      const { key, kind, since, subagent, end } = work;
      const known = before.get(key);
      const item = (subagent === undefined ? undefined : itemOf(subagent)) ?? known?.item;
      return {
        key,
        id: work.canStop === false && item !== undefined ? item : (known?.id ?? randomUUID()),
        stopConfirmed: known?.stopConfirmed,
        kind,
        text: cutString(scrub(work.text), maxBackgroundTextLength),
        since,
        ...(item !== undefined && { item }),
        canStop: canStop && work.canStop !== false && !end,
        ...(end && { end }),
      };
    });
  }

  clear(): void {
    this.#kept = [];
  }

  get entries(): Entry[] {
    return this.#kept.map(({ key: _key, stopConfirmed: _confirmed, ...entry }) => entry);
  }

  get running(): Entry[] {
    return this.#kept.filter((entry) => !entry.end);
  }

  confirmStop(id: string): void {
    const entry = this.#kept.find((entry) => entry.id === id);
    if (entry) entry.stopConfirmed = true;
  }

  get unfinished(): Entry[] {
    return this.#kept.filter((entry) => !entry.end && !entry.stopConfirmed);
  }

  runningEntry(id: string): Kept | undefined {
    return this.#kept.find((entry) => entry.id === id && !entry.end);
  }
}

const quoted = (text: string) => `“${cutString(text, maxNamed)}”`;

const endings = { done: "ended", failed: "failed", stopped: "was stopped" } as const;

/** Why the agent began a turn by itself. */
export function ownTurnText(after: BackgroundWork | undefined): string {
  if (!after) return "The agent went on by itself, because of something in the background.";
  const { text, end } = after;
  return `${quoted(text)} ${endings[end?.how ?? "done"]} in the background, so the agent went on by itself.`;
}

/** What still ran in the background when its agent was closed, after the words for why. */
export function endedWithAgentText(why: string, running: readonly Entry[]): string {
  const names = running.slice(0, mostNamed).map(({ text }) => quoted(text));
  const more = running.length - names.length;
  return cutString(
    `${why}: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
    maxNoticeLength,
  );
}

export const limitWords = `Ended what still ran in the background ${backgroundLimitMs / 3_600_000} hours after the last turn`;

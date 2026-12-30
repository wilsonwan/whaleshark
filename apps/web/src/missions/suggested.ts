import {
  type MissionPart,
  type MissionThread,
  partHasRun,
  type ThreadMention,
} from "@whaleshark/protocol";
import { partIsStarting, placedLine, type Thread } from "./threads";

/** An item of the chat with threads that a person can start. It never changes. */
export interface SuggestedItem {
  id: string;
  /** In milliseconds since the epoch. */
  time: number;
  threads: readonly ThreadMention[];
}

/** How a row of the card stands. */
export type Standing =
  /** It belongs to a newer card. */
  | "elsewhere"
  | "started"
  | "starting"
  /** It starts when there is room. */
  | "waiting"
  | "put-away"
  | "resolved"
  | "failed"
  | "open"
  /** The project does not have it any more. */
  | "gone"
  | "unknown";

type CardThread = Pick<MissionThread, "state" | "session" | "title" | "about" | "suggestion"> & {
  on?: MissionThread["on"] | Thread["on"];
};

/** What is known of a suggested thread now. */
export interface Known {
  /** A directory entry, or a resolved thread with its formatted line in `about`. */
  named?: CardThread | undefined;
  /** What the plan says of it. */
  part?:
    | Pick<
        MissionPart,
        "session" | "on" | "state" | "title" | "note" | "starting" | "deletedWithFolder"
      >
    | undefined;
  /** When the plan that was read last had changed, in milliseconds since the epoch. */
  readAt?: number | undefined;
  /** Whether a start of this window is on its way. */
  isStarting: boolean;
}

/** Where the card of a row stands. */
export interface CardPage {
  item: Pick<SuggestedItem, "id" | "time">;
  /** The threads that a later card on the page names as well. */
  namedLater: ReadonlySet<string>;
  /** Whether messages after this card are not loaded. */
  hasNewer: boolean;
}

const placeOf = ({ named, part }: Known) => named?.on ?? part?.on;

/** Whether it has a session, here or on another computer. */
export const hasStarted = (known: Known) =>
  (known.named?.session ?? known.part?.session ?? placeOf(known) ?? null) !== null;

function isElsewhere(thread: string, { named }: Known, { item, namedLater, hasNewer }: CardPage) {
  const card = named?.suggestion?.card ?? null;
  return namedLater.has(thread) || (hasNewer && card !== null && card !== item.id);
}

/** How the row of a thread stands on a card. The first that fits counts. */
export function standingOf(thread: string, known: Known, page: CardPage): Standing {
  const { named, part, readAt, isStarting } = known;
  if (isElsewhere(thread, known, page)) return "elsewhere";
  if (hasStarted(known)) return "started";
  if (isStarting) return "starting";
  if (named?.state === "queued") return named.suggestion?.starting ? "starting" : "waiting";
  if (named?.state === "archived") return "put-away";
  if (named?.state === "resolved") return "resolved";
  if (part && partIsStarting(part, named)) return "starting";
  if (named && named.state !== "suggested") return "unknown";
  if (part && partHasRun(part.state)) return "resolved";
  if (named) return named.suggestion?.failed ? "failed" : "open";
  if (part) return "open";
  // The card and its threads are written at once, so an older plan cannot say that one is gone.
  return readAt !== undefined && readAt >= page.item.time ? "gone" : "unknown";
}

export const canStart = (standing: Standing) => standing === "open" || standing === "failed";
export const canOpen = (standing: Standing) => standing === "started" || standing === "resolved";

const lines: Partial<Record<Standing, string>> = {
  started: "Started",
  starting: "Starting",
  waiting: "Starts when there is room",
  "put-away": "Put away",
  gone: "No longer suggested",
};

/** The line below the title. */
export function lineOf(standing: Standing, known: Known, mention: ThreadMention) {
  const { named, part } = known;
  if (standing === "resolved") return (part?.note ?? named?.about) || "Resolved";
  const on = placeOf(known);
  if (typeof on === "string") return [named?.about, lines[standing]].filter(Boolean).join(" · ");
  return placedLine(on, lines[standing] ?? (named?.about || mention.about || ""));
}

export const titleOf = ({ named, part }: Known, mention: ThreadMention) =>
  named?.title ?? part?.title ?? mention.title;

/** What a card says when newer ones took rows of it, or null. */
export function newerWords(standings: readonly Standing[]): string | null {
  if (!standings.includes("elsewhere")) return null;
  return standings.some(canStart)
    ? "The others are in a newer card below."
    : "Replaced by a newer card below.";
}

/** The threads of each card that a later one names as well, by the ids of the cards. */
export function namedLater(
  items: readonly SuggestedItem[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const later = new Set<string>();
  const found = new Map<string, ReadonlySet<string>>();
  for (const { id, threads } of items.toReversed()) {
    found.set(id, new Set(threads.map((thread) => thread.id).filter((one) => later.has(one))));
    for (const thread of threads) later.add(thread.id);
  }
  return found;
}

import type { News, NewsKind } from "./store.ts";
import type { ThreadSession } from "./thread-state.ts";

/** News that comes within this time of each other is told together. */
export const newsQuietMs = 2000;
/** News is told after this time even when more keeps coming. */
export const longestNewsQuietMs = 10_000;

const ends: readonly NewsKind[] = ["done", "stopped"];

/** Whether the news says that a thread ended its turn, which can wait for the others. */
export const isEnd = ({ kind }: Pick<News, "kind">) => ends.includes(kind);

export interface HoldFacts {
  news: readonly News[];
  /** Whether any thread of the project works. */
  works: boolean;
  /** Whether the person wants to hear of each thread as soon as it is done. */
  reportsEach: boolean;
  /** Whether the plan has work that can begin now. */
  hasWorkToStart: boolean;
  /** Whether the coordinator was refused for lack of room and was not told news since. */
  wasRefused: boolean;
  /** The sessions whose next end other work waits for. */
  wakes: ReadonlySet<string>;
}

/** The news that can be told now. That a thread ended is held back while others work. */
export function tellable(facts: HoldFacts): News[] {
  const { news, wakes } = facts;
  if (!facts.works || facts.reportsEach || facts.hasWorkToStart || facts.wasRefused)
    return [...news];
  return news.filter((one) => !isEnd(one) || (one.session !== null && wakes.has(one.session)));
}

/**
 * Whether a session of a thread goes on by itself now. One that waits for the person, for a usage
 * limit or after a failure does not, as that can take hours.
 */
export const goesOn = (session: ThreadSession): boolean =>
  session.archivedAt === null &&
  !session.waitsForLimit &&
  session.requestedAt === undefined &&
  session.state !== "error" &&
  session.state !== "needs-you" &&
  (session.state === "working" || session.hasRunningChildren || session.sendsQueue);

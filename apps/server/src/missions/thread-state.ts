import type { MissionThreadState } from "@whaleshark/protocol";

export interface ThreadSession {
  state: string;
  lastActivity: number;
  workingSince: number | undefined;
  /** When it was archived alone, and not with its project. */
  archivedAt: number | null;
  hasRunningChildren: boolean;
  /** Whether a message of its queue goes out by itself. */
  sendsQueue: boolean;
  waitsForLimit: boolean;
  /** When the oldest open request of it or of a subagent of it arrived. */
  requestedAt: number | undefined;
  /** Whether the news that it failed is still to be told, or is being told. */
  hasFailureNews: boolean;
}

export interface ThreadFacts {
  /** Whether it is archived with its project, also while the others are still to follow. */
  isPutAway: boolean;
  /** Whether the coordinator is there, not archived, not paused, not stopped and not failed. */
  canCoordinatorAct: boolean;
  isPartDone: boolean;
  resolvedAt: number;
  createdAt: number;
  /** When the person turned it down, which counts only before it has started. */
  dismissedAt: number | null;
  /** When it was started and there was no room. */
  waitsSince: number | null;
  /** When its start began, until its session runs or did not come about. */
  startedAt: number | null;
  /** Null before it has started. */
  session: ThreadSession | null;
  /** What the coordinator asked the person about it. */
  asks: readonly { kind: string; at: number }[];
  hasOpenPullRequest: boolean;
  /** Whether an open one does not merge by itself, as far as is known. */
  hasPullToMerge: boolean;
}

export interface Standing {
  state: MissionThreadState;
  /** In milliseconds since the epoch. */
  since: number;
}

export function threadState(facts: ThreadFacts): Standing {
  const { session, waitsSince, startedAt, isPartDone, resolvedAt, createdAt } = facts;
  const isLive = !facts.isPutAway;
  const isStarting = isLive && startedAt !== null;
  if (session && session.archivedAt !== null && !isStarting)
    return { state: "archived", since: session.archivedAt };
  if (isPartDone && !isStarting && !(isLive && session && runs(session)))
    return { state: "resolved", since: resolvedAt };
  if (!session && facts.dismissedAt !== null)
    return { state: "archived", since: facts.dismissedAt };
  if (!session && isLive && waitsSince !== null) return { state: "queued", since: waitsSince };
  if (!session && !isStarting) return { state: "suggested", since: createdAt };
  const since = session?.lastActivity ?? createdAt;
  if (isLive) {
    const waiting = waitingSince(facts);
    if (waiting.length) return { state: "waiting", since: Math.min(...waiting) };
    if (isStarting || (session && runs(session)))
      return { state: "working", since: session?.workingSince ?? startedAt ?? since };
    if (facts.hasOpenPullRequest && !facts.hasPullToMerge) return { state: "landing", since };
    if (facts.hasOpenPullRequest || facts.asks.some(isLook)) return { state: "review", since };
  }
  return { state: "idle", since };
}

const isLook = ({ kind }: { kind: string }) => kind === "look";

export function runs({ state, ...session }: ThreadSession): boolean {
  return (
    state === "working" ||
    state === "needs-you" ||
    session.hasRunningChildren ||
    session.sendsQueue ||
    session.waitsForLimit
  );
}

/** Whether its session failed and nothing starts it again. */
export const hasFailed = ({ session, startedAt }: ThreadFacts): boolean =>
  startedAt === null && session?.state === "error" && !session.waitsForLimit;

/** Whether it failed and the coordinator does not deal with that, or not any more. */
export const isFailureLeft = (facts: ThreadFacts): boolean =>
  hasFailed(facts) && !(facts.session?.hasFailureNews && facts.canCoordinatorAct);

function waitingSince(facts: ThreadFacts): number[] {
  const { session, asks } = facts;
  return [
    ...(session?.requestedAt === undefined ? [] : [session.requestedAt]),
    ...asks.filter((ask) => !isLook(ask)).map(({ at }) => at),
    ...(session && hasFailed(facts) ? [session.lastActivity] : []),
  ];
}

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
  /** When a person asked to start it and there was no room. */
  waitsSince: number | null;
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
  const { session, waitsSince, isPartDone, resolvedAt, createdAt } = facts;
  const isLive = !facts.isPutAway;
  if (session && session.archivedAt !== null)
    return { state: "archived", since: session.archivedAt };
  if (isPartDone && !(isLive && session && runs(session)))
    return { state: "resolved", since: resolvedAt };
  if (!session && facts.dismissedAt !== null)
    return { state: "archived", since: facts.dismissedAt };
  if (!session)
    return isLive && waitsSince !== null
      ? { state: "queued", since: waitsSince }
      : { state: "suggested", since: createdAt };
  const { lastActivity, workingSince = lastActivity } = session;
  if (isLive) {
    const waiting = waitingSince(facts, session);
    if (waiting.length) return { state: "waiting", since: Math.min(...waiting) };
    if (runs(session) || hasFailed(session)) return { state: "working", since: workingSince };
    if (facts.hasOpenPullRequest && !facts.hasPullToMerge)
      return { state: "landing", since: lastActivity };
    if (facts.hasOpenPullRequest || facts.asks.some(isLook))
      return { state: "review", since: lastActivity };
  }
  return { state: "idle", since: lastActivity };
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

const hasFailed = ({ state, waitsForLimit }: ThreadSession) => state === "error" && !waitsForLimit;

/** Whether its session failed and the coordinator does not deal with that, or not any more. */
export const isFailureLeft = ({ session, canCoordinatorAct }: ThreadFacts): boolean =>
  !!session && hasFailed(session) && !(session.hasFailureNews && canCoordinatorAct);

function waitingSince(facts: ThreadFacts, session: ThreadSession): number[] {
  const { requestedAt, lastActivity } = session;
  return [
    ...(requestedAt === undefined ? [] : [requestedAt]),
    ...facts.asks.filter((ask) => !isLook(ask)).map(({ at }) => at),
    ...(isFailureLeft(facts) ? [lastActivity] : []),
  ];
}

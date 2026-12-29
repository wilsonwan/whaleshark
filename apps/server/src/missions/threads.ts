import { isDeepStrictEqual } from "node:util";
import {
  maxThreadAboutLength,
  missionLimits,
  partHasRun,
  type MissionAsk,
  type MissionThread,
  type ParsedParams,
  type Result,
  type SessionEntity,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { Sessions } from "../sessions.ts";
import type { AwayThreads } from "./away-threads.ts";
import type { Suggestions } from "./suggestions.ts";
import type { Resting } from "./old-parts.ts";
import { readStart } from "./suggestion-store.ts";
import type { MissionStore, PartSession, StoredMission, StoredPart, ThreadRow } from "./store.ts";
import { goesOn } from "./hold.ts";
import { originOf, withStarts, type Starts } from "./starts.ts";
import {
  hasFailed,
  isFailureLeft,
  runs,
  threadState,
  type ThreadFacts,
  type ThreadSession,
} from "./thread-state.ts";

/** The most threads that the directory holds, so that all of it fits in one frame. */
export const maxDirectoryThreads = 2000;
export const maxRestingAtFirst = 50;

interface Thread {
  id: string;
  data: MissionThread;
  /** Whether it waits because its session failed and nobody but the person deals with that. */
  isFailureLeft?: boolean;
  /** Whether it waits because its session failed, whoever deals with that. */
  hasFailed?: boolean;
}

interface Options {
  store: MissionStore;
  directory: Directory;
  sessions: Pick<Sessions, "hasRunningChildren" | "oldestRequest" | "onlyAsks" | "sendsQueue">;
  /**
   * The parts of the plan of a project in its order, each with the session that works on it. With
   * ids, those that there are, also when they left the plan.
   */
  parts: (mission: string, ids?: Iterable<string>) => StoredPart[];
  /** The parts that left the plan and in which something runs all the same. */
  busyOutside: (mission: string) => string[];
  canCoordinatorAct: (mission: string) => boolean;
  suggestions: Pick<Suggestions, "standing">;
  /** The parts that were started and have no message yet, or wait for room. */
  startsSoon: (mission: string) => Iterable<string>;
  /** Those that hold a place until their session runs, by the part. */
  starts: (mission: string) => Starts;
  away: Pick<AwayThreads, "goingOn" | "isBusy" | "standing">;
}

type SessionData = SessionEntity["data"];

export const canAct = (data: SessionData | undefined): boolean =>
  !!data && data.archivedAt == null && data.state !== "stopped" && data.state !== "error";

export const standing = (data: SessionData) => [
  data.state,
  data.lastActivity,
  data.workingSince,
  data.archivedAt ?? null,
  data.request?.id,
  data.request?.at,
  data.queue?.version,
  data.worktree?.state,
  !!data.limitWait,
];

const noStarts: Starts = new Map();

const isResting = ({ data: { state } }: Thread) => state === "resolved" || state === "archived";

const byWorth = (a: Thread, b: Thread) =>
  Number(isResting(a)) - Number(isResting(b)) ||
  b.data.since - a.data.since ||
  (a.id < b.id ? -1 : 1);

/** The sessions whose failure is left to the person. */
const leftFailures = (threads: readonly Thread[]) =>
  threads.flatMap(({ isFailureLeft, data }) => (isFailureLeft && data.session) || []);

export class Threads {
  readonly #options: Options;
  readonly #sent = new Map<string, MissionThread>();

  constructor(options: Options) {
    this.#options = options;
  }

  /** Gives the sessions whose failure is left to the person. */
  follow(missions: readonly string[]): string[] {
    const { store, starts } = this.#options;
    const sent = missions.flatMap((id) => {
      const mission = store.find(id);
      const every = () => new Set([...store.everyId(id), ...starts(id).keys()]);
      const threads = mission && mission.archivedAt === null ? this.#shown(mission, every()) : [];
      const there = new Set(threads.map((thread) => thread.id));
      for (const [thread, { mission }] of this.#sent)
        if (mission === id && !there.has(thread)) this.#remove(thread);
      const latest = threads.filter(isResting).sort(byWorth).slice(0, maxRestingAtFirst);
      const kept = new Set(latest);
      return threads.filter(
        (thread) => !isResting(thread) || this.#sent.has(thread.id) || kept.has(thread),
      );
    });
    this.#send(sent);
    return leftFailures(sent);
  }

  /** Gives the sessions of these parts whose failure is left to the person. */
  refresh(
    id: string,
    parts: ReadonlySet<string>,
    added: ReadonlySet<string> = new Set<string>(),
  ): string[] {
    if (!parts.size) return [];
    const mission = this.#options.store.find(id);
    if (!mission || mission.archivedAt !== null) return [];
    const threads = this.#shown(mission, parts);
    const there = new Set(threads.map((thread) => thread.id));
    for (const part of parts) if (!there.has(part) && this.#sent.has(part)) this.#remove(part);
    this.#send(
      threads.filter(
        (thread) => !isResting(thread) || this.#sent.has(thread.id) || added.has(thread.id),
      ),
    );
    return leftFailures(threads);
  }

  page({
    id,
    before = Number.MAX_SAFE_INTEGER,
    limit = missionLimits.threads,
  }: ParsedParams<"missions.threads">): Result<"missions.threads"> {
    const { store } = this.#options;
    const mission = store.get(id);
    const parts = store.lastParts(id, before, limit + 1);
    const shown = parts.slice(0, limit);
    const threads = this.#shown(mission, new Set(shown.map((part) => part.id)));
    return {
      threads: threads.reverse().map((thread) => ({ id: thread.id, ...thread.data })),
      next: parts.length > limit ? shown.at(-1)!.position : null,
    };
  }

  standing(id: string, parts: ReadonlySet<string>) {
    const threads = this.#read(this.#options.store.get(id), parts);
    return threads.map(({ id, data: { title, state } }) => ({ id, title, state }));
  }

  /** Those of the parts that wait because their session failed. */
  failed(id: string, parts: ReadonlySet<string>): string[] {
    const threads = this.#shown(this.#options.store.get(id), parts);
    return threads.flatMap((thread) => (thread.hasFailed ? thread.id : []));
  }

  /**
   * Which of its sessions have something to go on with, also those that it does not show, and
   * whether each only waits for the answer to a question.
   */
  working(id: string, part: string): { session: string; onlyAsks: boolean }[] {
    return this.#options.store.partSessions(id, [part]).flatMap((stored) => {
      if (stored.archivedAt !== null) return [];
      const { session } = stored;
      const facts = this.#session(stored, new Set());
      if (!runs(facts)) return [];
      const goesOn = facts.sendsQueue || facts.waitsForLimit;
      return { session, onlyAsks: !goesOn && this.#options.sessions.onlyAsks(session) };
    });
  }

  /** The parts that go on by themselves now, for the news that waits for them. */
  goingOn(id: string): Set<string> {
    const { store, busyOutside } = this.#options;
    return new Set([
      ...store
        .partSessions(id, [...store.planIds(id), ...busyOutside(id)])
        .flatMap((stored) => (goesOn(this.#session(stored, new Set())) ? stored.part : [])),
      ...this.#options.away.goingOn(id),
      ...this.#options.startsSoon(id),
    ]);
  }

  /** The state word of each thread of the plan, or of those with these ids, by its id. */
  states(id: string, only?: ReadonlySet<string>): Map<string, string> {
    const mission = this.#options.store.get(id);
    return new Map(this.#read(mission, only).map((thread) => [thread.id, thread.data.state]));
  }

  /** What is at rest in the plan, in its order. */
  resting(id: string): Resting[] {
    const { store, parts, away } = this.#options;
    const plan = parts(id);
    const ids = plan.map((part) => part.id);
    const rows = store.threads(id, ids);
    const dismissed = store.dismissed(id, ids);
    const sessions = byPart(store.partSessions(id, ids));
    const elsewhere = away.standing(id);
    const asks = store.openAsks(id);
    return plan.flatMap((part) => {
      const own = sessions.get(part.id) ?? [];
      const isDone =
        own.length || elsewhere.has(part.id)
          ? part.state === "done" &&
            !own.some((one) => this.#runs(one)) &&
            !away.isBusy(id, part.id)
          : partHasRun(part.state);
      const since = isDone
        ? (rows.get(part.id)?.resolvedAt ?? part.updatedAt)
        : dismissed.get(part.id);
      const isNeeded =
        [elsewhere.get(part.id), ...own].some((one) => one?.hasOpenPullRequest || one?.hasDraft) ||
        isNamed(asks, part.id, own);
      return since === undefined ? [] : { id: part.id, since, isNeeded };
    });
  }

  #runs(stored: PartSession): boolean {
    return stored.archivedAt === null && runs(this.#session(stored, new Set()));
  }

  #send(threads: readonly Thread[]): void {
    const others: Thread[] = [];
    for (const thread of threads) {
      const held = this.#sent.get(thread.id);
      if (!held) others.push(thread);
      else if (!isDeepStrictEqual(held, thread.data)) this.#put(thread);
    }
    for (const thread of others.sort(byWorth)) {
      if (this.#sent.size >= maxDirectoryThreads) {
        const last = this.#leastWorth();
        if (byWorth(thread, last) > 0) return;
        this.#remove(last.id);
      }
      this.#put(thread);
    }
  }

  #leastWorth(): Thread {
    return Array.from(this.#sent, ([id, data]) => ({ id, data })).reduce((a, b) =>
      byWorth(a, b) > 0 ? a : b,
    );
  }

  #put({ id, data }: Thread): void {
    this.#sent.set(id, data);
    this.#options.directory.put({ kind: "mission-thread", id, data });
  }

  #remove(id: string): void {
    this.#sent.delete(id);
    this.#options.directory.put({ kind: "mission-thread", id, data: { removed: true } });
  }

  /** The threads as the apps see them, also those that are only being started. */
  #shown(mission: StoredMission, only: ReadonlySet<string>): Thread[] {
    return this.#read(mission, only, this.#options.starts(mission.id));
  }

  /** Those of the plan, or those with these ids wherever they stand. */
  #read(mission: StoredMission, only?: ReadonlySet<string>, starts = noStarts): Thread[] {
    const { store, parts } = this.#options;
    const { id } = mission;
    const canCoordinatorAct = this.#options.canCoordinatorAct(id);
    const wanted = withStarts(parts(id, only), starts).filter((part) => !only || only.has(part.id));
    const ids = wanted.map((part) => part.id);
    const rows = store.threads(id, ids);
    const dismissed = store.dismissed(id, ids);
    const sessions = byPart(store.partSessions(id, ids));
    const elsewhere = this.#options.away.standing(id);
    const asks = store.openAsks(id);
    const failures = new Set(
      store.news(id).flatMap(({ kind, session }) => (kind === "failed" && session) || []),
    );
    const read = (part: StoredPart): Omit<Thread, "id"> => {
      const row = rows.get(part.id);
      const start = starts.get(part.id);
      const own = sessions.get(part.id) ?? [];
      const session = own.find((one) => one.session === part.session);
      const isPartDone = part.state === "done";
      const away = session ? undefined : elsewhere.get(part.id);
      const resolvedAt = row?.resolvedAt ?? part.updatedAt;
      const createdAt =
        row?.createdAt ??
        (own.length ? Math.min(...own.map(({ created }) => created)) : part.updatedAt);
      const facts: ThreadFacts = {
        isPutAway:
          mission.archivedAt !== null || !!(session?.isPutAway && session.archivedAt !== null),
        canCoordinatorAct,
        partState: part.state,
        resolvedAt,
        createdAt,
        dismissedAt: dismissed.get(part.id) ?? null,
        waitsSince: row?.waitsSince ?? null,
        startedAt: start?.at ?? null,
        session: session
          ? this.#session(session, failures)
          : away
            ? {
                ...away.session,
                ...(isPartDone && { state: "idle", requestedAt: undefined }),
                hasFailureNews: away.id !== null && failures.has(away.id),
              }
            : null,
        asks: asks.filter((ask) => isNamed([ask], part.id, own)),
        hasOpenPullRequest:
          !!away?.hasOpenPullRequest || own.some(({ hasOpenPullRequest }) => hasOpenPullRequest),
        hasPullToMerge:
          !!away?.hasOpenPullRequest || own.some(({ hasPullToMerge }) => hasPullToMerge),
      };
      const { state, since } = threadState(facts);
      const suggestion =
        !session && !away && (state === "suggested" || state === "queued")
          ? this.#options.suggestions.standing(id, part.id, row)
          : undefined;
      const data = {
        mission: id,
        title: part.title,
        state,
        since,
        session: session?.session ?? null,
        ...(away && { on: away.on }),
        ...(state === "resolved" && part.deletedWithFolder && { deletedWithFolder: true as const }),
        about:
          session || away || state === "working"
            ? ""
            : beginning(
                state === "resolved"
                  ? part.note
                  : (row?.problem ?? readStart(row?.start)?.about ?? part.detail),
              ),
        ...(suggestion && { suggestion }),
        origin: row?.origin ?? (start ? originOf(start) : "coordinator"),
        resolvedAt: isPartDone ? resolvedAt : null,
        resolvedBy: isPartDone
          ? session || away
            ? resolver(row)
            : (row?.resolvedBy ?? null)
          : null,
        createdAt,
      };
      const waits = state === "waiting";
      return {
        data,
        isFailureLeft: waits && isFailureLeft(facts),
        hasFailed: waits && hasFailed(facts),
      };
    };
    return wanted.map((part) => ({ id: part.id, ...read(part) }));
  }

  #session(stored: PartSession, failures: ReadonlySet<string>): ThreadSession {
    const { session } = stored;
    const { sessions } = this.#options;
    const data = this.#data(session);
    return {
      state: data?.state ?? stored.state,
      lastActivity: data?.lastActivity ?? stored.lastActivity,
      workingSince: data?.workingSince,
      archivedAt: stored.isPutAway ? null : stored.archivedAt,
      hasRunningChildren: sessions.hasRunningChildren(session),
      sendsQueue: sessions.sendsQueue(session),
      waitsForLimit: !!data?.limitWait,
      requestedAt: sessions.oldestRequest(session),
      hasFailureNews: failures.has(session),
    };
  }

  #data(session: string): SessionData | undefined {
    return this.#options.directory.get("session", session)?.data;
  }
}

function byPart(sessions: readonly PartSession[]): Map<string, PartSession[]> {
  const parts = new Map<string, PartSession[]>();
  for (const session of sessions) {
    const others = parts.get(session.part);
    if (others) others.push(session);
    else parts.set(session.part, [session]);
  }
  return parts;
}

const isNamed = (
  asks: readonly Pick<MissionAsk, "part" | "session">[],
  part: string,
  own: readonly PartSession[],
) =>
  asks.some((ask) =>
    ask.part === null ? own.some((one) => one.session === ask.session) : ask.part === part,
  );

export const resolver = (row: ThreadRow | undefined) =>
  row?.resolvedAt == null ? "coordinator" : (row.resolvedBy ?? "coordinator");

const beginning = (text: string) =>
  text.slice(0, maxThreadAboutLength).replace(/[\uD800-\uDBFF]$/, "");

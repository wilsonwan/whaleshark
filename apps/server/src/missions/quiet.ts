import type { DatabaseSync } from "node:sqlite";
import type { Directory } from "../directory.ts";
import { osReason } from "../exit.ts";
import { inDurableTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";
import { isPaused } from "./pause.ts";
import type { MissionStore, PartSession, StoredMission } from "./store.ts";
import type { Threads } from "./threads.ts";
import type { AwayThreads } from "./away-threads.ts";

export const quietWeekMs = 7 * 24 * 60 * 60_000;
export const quietLookMs = 60 * 60_000;
/** The phone app knows it by its exact words, like those in missions.ts. */
export const quietNotice = "This thread was resolved after a week in which nothing happened.";

export interface QuietFacts {
  mission: Pick<StoredMission, "endless" | "archivedAt" | "pausedAt" | "quietFrom">;
  isBeingArchived: boolean;
  /** The state word of the thread. */
  state: string;
  /** Whether any session of it runs or it is being started, also one that it does not show. */
  isBusy: boolean;
  /** When its sessions, its part and its own row last changed. */
  changes: readonly number[];
  isPinned: boolean;
  hasDraft: boolean;
  /** Whether a pause cut it off and nobody let it go on. */
  isCutOff: boolean;
  hasQueuedMessage: boolean;
  hasAutomation: boolean;
  /** Whether it is on another computer that cannot be reached, so that nobody knows. */
  isOutOfReach: boolean;
}

/** Whether a mission resolves any of its threads by itself. */
const resolvesQuiet = ({
  mission,
  isBeingArchived,
}: Pick<QuietFacts, "mission" | "isBeingArchived">) =>
  mission.endless && mission.archivedAt === null && !isBeingArchived && !isPaused(mission);

/** Whether nothing happened in an idle thread for a week, and nothing keeps it open. */
export function isQuiet(facts: QuietFacts, now: number): boolean {
  const { quietFrom } = facts.mission;
  return (
    resolvesQuiet(facts) &&
    quietFrom !== undefined &&
    facts.state === "idle" &&
    !facts.isBusy &&
    now - Math.max(quietFrom, ...facts.changes) >= quietWeekMs &&
    !facts.isPinned &&
    !facts.hasDraft &&
    !facts.isCutOff &&
    !facts.hasQueuedMessage &&
    !facts.hasAutomation &&
    !facts.isOutOfReach
  );
}

interface Options {
  db: DatabaseSync;
  store: MissionStore;
  threads: Threads;
  directory: Directory;
  clock: SessionClock;
  log: (line: string) => void;
  isBeingArchived: (mission: string) => boolean;
  isStarting: (mission: string, part: string) => boolean;
  isCutOff: (session: string) => boolean;
  away: Pick<AwayThreads, "standing" | "cutOff">;
  resolve: (mission: string, parts: ReadonlySet<string>) => void;
}

/** Resolves the threads in which nothing happened for a week, once an hour. */
export class QuietWeeks {
  readonly #options: Options;
  #timer: unknown;
  #isClosed = false;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Looks now and then each hour. A project that fails is looked at again an hour later. */
  look(): void {
    if (this.#isClosed) return;
    const { store, clock, log } = this.#options;
    try {
      for (const mission of store.all()) this.#tryProject(mission);
    } catch (error) {
      log(`Could not look for quiet threads: ${osReason(error)}`);
    } finally {
      this.#timer = clock.setTimeout(() => this.look(), quietLookMs);
    }
  }

  close(): void {
    this.#isClosed = true;
    this.#options.clock.clearTimeout(this.#timer);
  }

  #tryProject(mission: StoredMission): void {
    const { log, resolve } = this.#options;
    try {
      if (mission.quietFrom === undefined) return this.#beginWeek(mission);
      const due = this.#due(mission);
      if (due.size) resolve(mission.id, due);
    } catch (error) {
      log(`Could not resolve the quiet threads of the project ${mission.id}: ${osReason(error)}`);
    }
  }

  #beginWeek(mission: StoredMission): void {
    const { db, store, clock } = this.#options;
    inDurableTransaction(db, () => store.save({ ...mission, quietFrom: clock.now() }));
  }

  #due(mission: StoredMission): Set<string> {
    const { store, threads, clock } = this.#options;
    const { id } = mission;
    const isBeingArchived = this.#options.isBeingArchived(id);
    if (!resolvesQuiet({ mission, isBeingArchived })) return new Set();
    const now = clock.now();
    const states = threads.states(id);
    const rows = store.threads(id);
    const idle = store.parts(id).filter((part) => states.get(part.id) === "idle");
    const sessions = store.partSessions(
      id,
      idle.map((part) => part.id),
    );
    const written = this.#written(sessions);
    const elsewhere = this.#options.away.standing(id);
    const cutElsewhere = this.#options.away.cutOff(id);
    const due = idle.filter((part) => {
      const own = sessions.filter((session) => session.part === part.id);
      const away = elsewhere.get(part.id);
      return isQuiet(
        {
          mission,
          isBeingArchived,
          state: "idle",
          isBusy: this.#options.isStarting(id, part.id) || threads.working(id, part.id).length > 0,
          changes: [
            part.updatedAt,
            rows.get(part.id)?.updatedAt ?? 0,
            ...own.flatMap(({ session, lastActivity }) => [
              lastActivity,
              this.#data(session)?.lastActivity ?? 0,
            ]),
            ...(away ? [away.session.lastActivity] : []),
          ],
          isPinned: part.session !== null && this.#data(part.session)?.pinnedAt != null,
          hasDraft: !!away?.hasDraft || own.some((session) => session.hasDraft),
          isCutOff:
            cutElsewhere.has(part.id) || own.some(({ session }) => this.#options.isCutOff(session)),
          hasQueuedMessage: own.some(({ session }) => written.queued.has(session)),
          hasAutomation: own.some(({ session }) => written.automated.has(session)),
          isOutOfReach: !!away?.awaitsConnection,
        },
        now,
      );
    });
    return new Set(due.map((part) => part.id));
  }

  /** Those of the sessions that have a message in their queue, or that an automation will write to. */
  #written(sessions: readonly PartSession[]) {
    const { db } = this.#options;
    const ids = JSON.stringify(sessions.map(({ session }) => session));
    const read = (sql: string) =>
      new Set(
        db
          .prepare(sql)
          .all(ids)
          .map(({ session }) => String(session)),
      );
    return {
      queued: read(
        `SELECT DISTINCT session_id AS session FROM queue_entries
        WHERE session_id IN (SELECT value FROM json_each(?))`,
      ),
      automated: read(
        `SELECT json_extract(definition, '$.target.session') AS session FROM schedules
        WHERE enabled=1 AND (next_due_at IS NOT NULL OR EXISTS
          (SELECT 1 FROM schedule_runs WHERE schedule=schedules.id AND ended_at IS NULL))
          AND json_extract(definition, '$.target.kind')='self'
          AND json_extract(definition, '$.target.session') IN (SELECT value FROM json_each(?))`,
      ),
    };
  }

  #data(session: string) {
    return this.#options.directory.get("session", session)?.data;
  }
}

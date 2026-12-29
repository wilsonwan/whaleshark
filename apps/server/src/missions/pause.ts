import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type SessionEntity } from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { osReason } from "../exit.ts";
import { requireDurableWrite } from "../full-disk.ts";
import { cutString } from "../item-size.ts";
import { turnRuns } from "../session-entity.ts";
import { inDurableTransaction, inTransaction } from "../session-store.ts";
import { ActionError, type CutByPause, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import type { AwayThreads } from "./away-threads.ts";
import type { Member, MissionStore, StoredMission } from "./store.ts";

/** What a session is sent to go on after a pause. */
export const goOnText = "Continue where you stopped.";
const maxTitleLength = 100;

export const isPaused = (mission: Pick<StoredMission, "pausedAt"> | undefined): boolean =>
  mission?.pausedAt != null;

/** Asked by all that would start something in a project. */
export function refusePaused(mission: Pick<StoredMission, "pausedAt"> | undefined): void {
  if (isPaused(mission))
    throw new ActionError(errorCode.projectPaused, "This project is paused. Resume it to go on.");
}

interface Mark {
  mission: string;
  session: string;
  what: CutByPause;
  /** When it was cut off, moved on until all of it had stopped. */
  at: number;
  toldAt: number | null;
}

const kinds: ReadonlySet<string> = new Set(["background", "queue", "limit"] satisfies CutByPause[]);
const readKind = (what: string) => (kinds.has(what) ? (what as CutByPause) : "turn");

/** The sessions that a pause cut off and that did nothing since. */
class CutOffMarks {
  readonly #db: DatabaseSync;
  readonly #marks = new Map<string, Mark>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS mission_cut_off (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      session TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      what TEXT NOT NULL,
      at INTEGER NOT NULL,
      told_at INTEGER,
      PRIMARY KEY (mission, session)
    ) STRICT;`);
    for (const row of db.prepare("SELECT * FROM mission_cut_off").all())
      this.#marks.set(String(row.session), {
        mission: String(row.mission),
        session: String(row.session),
        what: readKind(String(row.what)),
        at: Number(row.at),
        toldAt: row.told_at === null ? null : Number(row.told_at),
      });
  }

  get(session: string): Mark | undefined {
    return this.#marks.get(session);
  }

  all(): Mark[] {
    return [...this.#marks.values()];
  }

  /** Marks what is not marked yet, in the transaction that `transact` runs. */
  add(
    mission: string,
    cut: ReadonlyMap<string, CutByPause>,
    at: number,
    transact: (db: DatabaseSync, insert: () => void) => void = inTransaction,
  ): void {
    const added = [...cut].filter(([session]) => !this.#marks.has(session));
    transact(this.#db, () => {
      const insert = this.#db.prepare(
        "INSERT OR REPLACE INTO mission_cut_off (mission,session,what,at) VALUES (?,?,?,?)",
      );
      for (const [session, what] of added) insert.run(mission, session, what, at);
    });
    for (const [session, what] of added)
      this.#marks.set(session, { mission, session, what, at, toldAt: null });
  }

  move(mark: Mark, at: number): void {
    this.#db.prepare("UPDATE mission_cut_off SET at=? WHERE session=?").run(at, mark.session);
    mark.at = at;
  }

  tell(sessions: readonly string[], at: number): void {
    const update = this.#db.prepare("UPDATE mission_cut_off SET told_at=? WHERE session=?");
    for (const session of sessions) {
      const mark = this.#marks.get(session);
      if (!mark || mark.toldAt !== null) continue;
      update.run(at, session);
      mark.toldAt = at;
    }
  }

  remove(session: string): boolean {
    if (!this.#marks.delete(session)) return false;
    this.#db.prepare("DELETE FROM mission_cut_off WHERE session=?").run(session);
    return true;
  }
}

type SessionData = SessionEntity["data"];

interface Options {
  db: DatabaseSync;
  store: MissionStore;
  directory: Directory;
  sessions: Pick<
    Sessions,
    "cutByPause" | "stopByPause" | "resumeQueues" | "sendNext" | "queue" | "goOn"
  >;
  clock: SessionClock;
  log: (line: string) => void;
  /** The mission, or a refusal when there is none or it is archived. */
  open: (id: string) => StoredMission;
  members: (mission: string) => Member[];
  send: (params: ParsedParams<"sessions.send">) => unknown;
  /** Called when the project was paused or resumed, once that is written. */
  turned: (mission: string) => void;
  /** Called when other sessions than before are cut off. */
  changed: (mission: string) => void;
  away: Pick<AwayThreads, "cutOff" | "cutOffTold" | "goOn">;
}

/** Pauses projects, and keeps what each pause cut off until it goes on. */
export class Pauses {
  readonly #options: Options;
  readonly #marks: CutOffMarks;
  /** What the running turn of a coordinator was told of. */
  readonly #telling = new Map<string, string[]>();
  readonly #going = new Map<string, Promise<void>>();

  constructor(options: Options) {
    this.#options = options;
    this.#marks = new CutOffMarks(options.db);
  }

  isCutOff(session: string): boolean {
    return this.#marks.get(session) !== undefined;
  }

  /**
   * Forgets the marks of sessions that worked since, as after an older server ran, and holds the
   * paused projects still: what the restart ended is cut off, and what runs is stopped.
   */
  start(missions: readonly StoredMission[]): Promise<void>[] {
    for (const { session, at } of this.#marks.all()) {
      const data = this.#data(session);
      if (data && data.lastActivity > at) this.#tryToSave(() => this.#marks.remove(session));
    }
    return missions.filter(isPaused).map(({ id }) => {
      const cut = this.#cut(id, true);
      if (cut.size) this.#tryToSave(() => this.#marks.add(id, cut, this.#options.clock.now()));
      return this.#stop(id, cut);
    });
  }

  #tryToSave(save: () => void): void {
    try {
      save();
    } catch (error) {
      this.#options.log(`Could not save what the pause of a project cut off: ${osReason(error)}`);
    }
  }

  async set({ id, paused }: ParsedParams<"missions.pause">): Promise<void> {
    const { db, store, clock, open, turned } = this.#options;
    const mission = open(id);
    requireDurableWrite(db);
    const now = clock.now();
    const save = (pausedAt: number | null) => {
      const updatedAt = Math.max(now, mission.updatedAt + 1);
      const quietFrom = pausedAt === null ? now : mission.quietFrom;
      store.save({ ...mission, pausedAt, quietFrom, updatedAt });
    };
    if (paused) {
      const cut = this.#cut(id);
      const isNew = !isPaused(mission);
      if (isNew || cut.size)
        this.#marks.add(id, cut, now, (db, insert) =>
          inDurableTransaction(db, () => {
            if (isNew) save(now);
            insert();
          }),
        );
      if (isNew) turned(id);
      else if (cut.size) this.#options.changed(id);
      await this.#stop(id, cut);
    } else if (isPaused(mission)) {
      inDurableTransaction(db, () => save(null));
      turned(id);
      this.#resumeQueues(id);
    }
  }

  #cut(id: string, afterRestart?: boolean): Map<string, CutByPause> {
    const { members, sessions } = this.#options;
    return new Map(
      members(id).flatMap(({ session }) => {
        const what = sessions.cutByPause(session, afterRestart);
        return what ? [[session, what] as const] : [];
      }),
    );
  }

  /** Begins to stop everything before it returns. One that cannot be stopped holds up no other. */
  async #stop(id: string, cut: ReadonlyMap<string, CutByPause>): Promise<void> {
    const stops = this.#options
      .members(id)
      .map(({ session }) => this.#stopSession(id, session, cut.get(session)));
    const failed = (await Promise.allSettled(stops)).find((stop) => stop.status === "rejected");
    if (failed) throw failed.reason;
  }

  async #stopSession(id: string, session: string, what: CutByPause | undefined): Promise<void> {
    const { sessions, changed } = this.#options;
    let isCut = false;
    try {
      isCut = await sessions.stopByPause(session, what);
    } catch (error) {
      isCut = !turnRuns(this.#data(session)?.state ?? "stopped");
      throw error;
    } finally {
      if (what && !isCut && this.#marks.remove(session)) {
        changed(id);
        if (!isPaused(this.#options.store.find(id))) sessions.resumeQueues(session);
      }
    }
  }

  #resumeQueues(id: string): void {
    const { members, sessions } = this.#options;
    for (const { session } of members(id))
      if (!this.isCutOff(session)) sessions.resumeQueues(session);
  }

  /** Keeps the marks in step with what a session of a project does. */
  sessionChanged(mission: string, session: string, before: SessionData | undefined): void {
    const mark = this.#marks.get(session);
    const data = this.#data(session);
    if (!mark || !data) return;
    if (!turnRuns(data.state)) {
      if (before && data.lastActivity > mark.at) this.#marks.move(mark, data.lastActivity);
    } else if (!before || !turnRuns(before.state)) {
      this.#marks.remove(session);
      this.#options.changed(mission);
      queueMicrotask(() => this.#options.sessions.resumeQueues(session));
    }
  }

  removed(session: string): void {
    this.#marks.remove(session);
  }

  /** The sessions to show as cut off: the coordinator, then those of the plan in its order. */
  cutOff(id: string): string[] {
    const marks = this.#marks.all().filter(({ mission }) => mission === id);
    const away = this.#options.away.cutOff(id);
    if (!marks.length && !away.size) return [];
    const latest = new Map<string | null, Mark>();
    for (const { session, part } of this.#options.members(id)) {
      const mark = this.#marks.get(session);
      const other = latest.get(part);
      const data = this.#data(session);
      if (mark && data && data.archivedAt == null && (!other || mark.at >= other.at))
        latest.set(part, mark);
    }
    const open = this.#options.store.parts(id).filter(({ state }) => state !== "done");
    return [null, ...open.map((part) => part.id)].flatMap(
      (part) => latest.get(part)?.session ?? (part && away.get(part)?.session) ?? [],
    );
  }

  /** What the coordinator is told in its first turn after a pause that cut threads off. */
  brief(id: string, isNew: boolean): string | undefined {
    const { store, members } = this.#options;
    const parts = new Map(members(id).map(({ session, part }) => [session, part]));
    const told = new Set<string>();
    for (const [part, { session, isTold }] of this.#options.away.cutOff(id)) {
      parts.set(session, part);
      if (isTold) told.add(session);
    }
    const isTold = (session: string) => {
      const mark = this.#marks.get(session);
      return mark ? mark.toldAt !== null : told.has(session);
    };
    const untold = this.cutOff(id).filter(
      (session) => parts.get(session) && (isNew || !isTold(session)),
    );
    this.#telling.delete(id);
    if (!untold.length) return undefined;
    this.#telling.set(id, untold);
    const titles = new Map(store.parts(id).map((part) => [part.id, part.title]));
    return pauseText(
      untold.map((session) => ({ session, title: titles.get(parts.get(session)!) ?? "" })),
    );
  }

  /** Runs in the transaction that ends the turn of a coordinator. */
  briefed(id: string, isDone: boolean): void {
    if (isDone) {
      const told = this.#telling.get(id) ?? [];
      const now = this.#options.clock.now();
      this.#marks.tell(told, now);
      this.#options.away.cutOffTold(told, now);
    }
    this.#telling.delete(id);
  }

  async goOn({ id, sessions }: ParsedParams<"missions.goOn">): Promise<void> {
    refusePaused(this.#options.open(id));
    requireDurableWrite(this.#options.db);
    const coordinator = this.#options.members(id).find(({ part }) => part === null)?.session;
    const cut = this.cutOff(id).filter((session) => !sessions || sessions.includes(session));
    const threads = cut.filter((session) => session !== coordinator);
    const results = await Promise.allSettled(threads.map((session) => this.#goOn(id, session)));
    if (cut.length > threads.length)
      results.push(...(await Promise.allSettled([this.#goOn(id, coordinator!)])));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  #goOn(id: string, session: string): Promise<void> {
    const under = this.#going.get(session);
    if (under) return under;
    const going = this.#goOnWith(id, session).finally(() => this.#going.delete(session));
    this.#going.set(session, going);
    return going;
  }

  async #goOnWith(id: string, session: string): Promise<void> {
    const { sessions, clock, send, changed } = this.#options;
    const what = this.#marks.get(session)?.what;
    if (!what) return this.#options.away.goOn(session, goOnText);
    if (what === "queue") {
      const { entries } = sessions.queue({ session });
      if (entries.some(({ kind, held }) => kind === "follow-up" && !held))
        return sessions.sendNext(session);
    } else {
      const resetsAt = what === "limit" && this.#data(session)?.limitWait?.resetsAt;
      if (!resetsAt || resetsAt <= clock.now()) {
        await send({ session, text: goOnText });
        return;
      }
      sessions.goOn({ session, on: true });
    }
    this.#marks.remove(session);
    changed(id);
  }

  #data(session: string): SessionData | undefined {
    return this.#options.directory.get("session", session)?.data;
  }
}

const pauseText = (threads: readonly { session: string; title: string }[]) =>
  [
    "News from Whaleshark, not written by the person: they paused this project and resumed it. The pause cut off these threads:",
    threads
      .map(({ session, title }) => `- “${cutString(title, maxTitleLength)}” (session ${session})`)
      .join("\n"),
    "They stay stopped. Do not start them again, write to them or give their work to another session unless the person asks for it.",
  ].join("\n\n");

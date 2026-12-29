import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  missionLimits,
  permissionModes,
  type ParsedParams,
  type PermissionMode,
  type Result,
  type SessionEntity,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { osReason } from "../exit.ts";
import { requireDurableWrite } from "../full-disk.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import type { Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { startMode } from "../tools/session-tools.ts";
import { type PlanRoom, TooManyThreads } from "./old-parts.ts";
import { refusePaused } from "./pause.ts";
import {
  newId,
  type Member,
  type MissionStore,
  type StoredMission,
  type StoredPart,
} from "./store.ts";
import { threadLink } from "./thread-link.ts";

export const joinedNotice = (project: string) =>
  `This session is now a thread of the project “${project}”.`;
export const leftNotice = (project: string) => `This session left the project “${project}”.`;

const maxNamed = 20;
const maxNamedTitle = 100;
const noTitle = "Untitled session";

/** A session that was moved into a mission, or that left one with its thread. */
interface Move {
  session: string;
  part: string;
  title: string;
  /** Null for a session that the project started. */
  movedAt: number | null;
  /** Null while it is there. */
  leftAt: number | null;
  /** Whether the coordinator takes it for a thread. */
  isKnown: boolean;
}

class MoveStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS mission_moves (
      session TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      part TEXT NOT NULL,
      title TEXT NOT NULL,
      moved_at INTEGER,
      left_at INTEGER,
      coordinator_knows INTEGER NOT NULL,
      session_told INTEGER NOT NULL,
      PRIMARY KEY (session, mission)
    ) STRICT;`);
  }

  of(mission: string): Move[] {
    return this.#db
      .prepare(
        "SELECT * FROM mission_moves WHERE mission=? ORDER BY coalesce(left_at, moved_at), rowid",
      )
      .all(mission)
      .map((row) => ({
        session: String(row.session),
        part: String(row.part),
        title: String(row.title),
        movedAt: row.moved_at === null ? null : Number(row.moved_at),
        leftAt: row.left_at === null ? null : Number(row.left_at),
        isKnown: !!row.coordinator_knows,
      }));
  }

  /** The missions that a session left and whose leaving its agent was not told, the first one first. */
  untold(session: string): { mission: string; title: string; leftAt: number }[] {
    return this.#db
      .prepare(
        `SELECT v.mission, v.left_at, json_extract(m.definition, '$.title') AS title
        FROM mission_moves v JOIN missions m ON m.id=v.mission
        WHERE v.session=? AND v.left_at IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM timeline_items i WHERE i.session_id=v.session AND i.seq=v.session_told)
        ORDER BY v.left_at`,
      )
      .all(session)
      .map((row) => ({
        mission: String(row.mission),
        title: String(row.title),
        leftAt: Number(row.left_at),
      }));
  }

  /** The parts that are gone while a session that was moved in still belongs to them. */
  dropped(): { mission: string; part: string }[] {
    return this.#db
      .prepare(
        `SELECT DISTINCT v.mission, v.part FROM mission_moves v
        JOIN mission_sessions s ON s.session=v.session AND s.mission=v.mission AND s.part=v.part
        WHERE v.left_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM mission_parts p WHERE p.mission=v.mission AND p.id=v.part)
        AND NOT EXISTS (
          SELECT 1 FROM mission_old_parts o WHERE o.mission=v.mission AND o.id=v.part)`,
      )
      .all()
      .map((row) => ({ mission: String(row.mission), part: String(row.part) }));
  }

  join(mission: string, session: string, part: string, title: string, at: number): void {
    this.#db
      .prepare(
        `INSERT INTO mission_moves
          (session,mission,part,title,moved_at,left_at,coordinator_knows,session_told)
        VALUES (?,?,?,?,?,NULL,0,1) ON CONFLICT(session,mission) DO UPDATE SET part=excluded.part,
        title=excluded.title,moved_at=excluded.moved_at,left_at=NULL,session_told=1`,
      )
      .run(session, mission, part, title, at);
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO mission_threads (mission,part,origin,created,updated)
        VALUES (?1,?2,'moved',?3,?3)`,
      )
      .run(mission, part, at);
  }

  leave(mission: string, session: string, part: string, title: string, at: number): void {
    this.#db
      .prepare(
        `INSERT INTO mission_moves
          (session,mission,part,title,moved_at,left_at,coordinator_knows,session_told)
        VALUES (?,?,?,?,NULL,?,1,0) ON CONFLICT(session,mission) DO UPDATE SET part=excluded.part,
        title=excluded.title,
        coordinator_knows=CASE WHEN left_at IS NULL THEN coordinator_knows ELSE 1 END,
        left_at=excluded.left_at,session_told=0`,
      )
      .run(session, mission, part, title, at);
    this.#db.prepare("DELETE FROM mission_sessions WHERE session=?").run(session);
  }

  /** Takes back that a session goes on by itself after a usage limit. */
  cancelContinue(session: string): void {
    this.#db.prepare("UPDATE sessions SET continue_at=NULL WHERE id=?").run(session);
  }

  setKnown(mission: string, session: string, isKnown: boolean): void {
    this.#db
      .prepare("UPDATE mission_moves SET coordinator_knows=? WHERE mission=? AND session=?")
      .run(Number(isKnown), mission, session);
  }

  /** Keeps the message whose turn told the agent. It counts as told while that is in the chat. */
  setTold(mission: string, session: string, leftAt: number, message: number): void {
    this.#db
      .prepare(
        "UPDATE mission_moves SET session_told=? WHERE mission=? AND session=? AND left_at=?",
      )
      .run(message, mission, session, leftAt);
  }

  /** The `seq` of the last message in a chat, or 0. */
  lastMessage(session: string): number {
    const row = this.#db
      .prepare(
        `SELECT seq FROM timeline_items WHERE session_id=? AND json_extract(body, '$.kind')='user'
        ORDER BY seq DESC LIMIT 1`,
      )
      .get(session);
    return Number(row?.seq ?? 0);
  }

  /** How many lines about moves a chat has, or undefined when it has anything else. */
  onlyLines(session: string): number | undefined {
    const items = this.#db
      .prepare(
        `SELECT json_extract(body, '$.kind')='threads'
          AND json_extract(body, '$.act') IN ('moved','left') AS is_line
        FROM timeline_items WHERE session_id=? ORDER BY seq`,
      )
      .iterate(session);
    let lines = 0;
    for (const { is_line: isLine } of items) {
      if (!isLine) return undefined;
      lines += 1;
    }
    return lines;
  }

  /** Drops the news of sessions that have left since, except what a running turn carries. */
  dropNews(mission: string, carried: readonly number[]): void {
    this.#db
      .prepare(
        `DELETE FROM mission_news AS n WHERE mission=?
        AND id NOT IN (SELECT value FROM json_each(?)) AND EXISTS (
          SELECT 1 FROM mission_moves v WHERE v.mission=n.mission AND v.session=n.session
          AND (v.left_at IS NOT NULL OR n.at<v.moved_at))`,
      )
      .run(mission, JSON.stringify(carried));
  }

  /** When the person or an agent last wrote in a chat, of what stands in it before `from`. */
  lastWritten(session: string, from: number): number {
    const row = this.#db
      .prepare(
        `SELECT max(json_extract(body, '$.time')) AS at FROM timeline_items
        WHERE session_id=? AND seq<? AND json_extract(body, '$.kind')='user'`,
      )
      .get(session, from);
    return Number(row?.at ?? 0);
  }

  /** The threads that a line with this act names, of what stands in a chat from `from` on. */
  named(session: string, from: number, act: string): Set<string> {
    const rows = this.#db
      .prepare(
        `SELECT json_extract(t.value, '$.id') AS part
        FROM timeline_items i, json_each(i.body, '$.threads') t WHERE i.session_id=? AND i.seq>=?
        AND json_extract(i.body, '$.kind')='threads' AND json_extract(i.body, '$.act')=?`,
      )
      .all(session, from, act);
    return new Set(rows.map((row) => String(row.part)));
  }
}

interface Host {
  db: DatabaseSync;
  clock: SessionClock;
  log: (line: string) => void;
  store: MissionStore;
  directory: Directory;
  sessions: Sessions;
  items: { session: (id: string) => object | undefined };
  /** Where the folder with that id is. */
  path: (folder: string) => string | undefined;
  /** Whether the mission is archived or is being archived. */
  isArchived: (mission: StoredMission) => boolean;
  owner: (session: string) => Member | undefined;
  members: (mission: string) => Member[];
  coordinator: (mission: string) => string | undefined;
  /** The highest permission mode that a session of a part may have. */
  ceiling: (mission: string) => PermissionMode | undefined;
  /** A thread with the session that works on it, also when it left the plan. */
  part: (mission: string, part: string) => StoredPart | undefined;
  /** The state words of these threads, by their id. */
  states: (mission: string, parts: ReadonlySet<string>) => Map<string, string>;
  room: PlanRoom;
  /** Whether a session is being started for a thread, or its turn is stopped to resolve it. */
  isChanging: (mission: string, part: string) => boolean;
  /** The ids of the news that the running turn of the coordinator carries. */
  carried: (mission: string) => readonly number[];
  /** Whether a pause holds the queues of a session. */
  isHeld: (session: string) => boolean;
  /** Forgets, in the transaction, what is kept of a thread and its sessions. */
  forget: (mission: string, part: string, sessions: readonly string[]) => () => void;
  /** After the commit: the session belongs to a mission now, or no longer. */
  entered: (member: Member) => void;
  left: (mission: string, session: string) => void;
  save: (mission: StoredMission, isWork: boolean) => void;
  durable: <T>(write: () => T) => T;
  /** Tells the apps, and looks what can go on now. */
  changed: (mission: string, parts: Iterable<string>, added?: Iterable<string>) => void;
  /** Writes a line about a thread into the chat of its coordinator. */
  line: (
    coordinator: string,
    act: "moved" | "left",
    thread: Pick<StoredPart, "id" | "title" | "session">,
  ) => void;
}

const refusal = (code: string, text: string) => new MethodError(code, text);
const tooHigh = () =>
  refusal(
    errorCode.modeTooHigh,
    "This session may do more than the project allows. It can join with a lower permission mode.",
  );

type SessionData = SessionEntity["data"];

/** Moves sessions of the person into projects as threads, and takes them out again. */
export class Moves {
  readonly #host: Host;
  readonly #store: MoveStore;
  /** The move of each session that runs now. It never rejects. */
  readonly #joining = new Map<string, Promise<void>>();
  /** What the running turn of a coordinator was told, by its session: who is a thread and who left. */
  readonly #telling = new Map<string, { mission: string; known: ReadonlyMap<string, boolean> }>();
  /** What the running turn of a session was told that it left. */
  readonly #leaving = new Map<
    string,
    { message: number; left: readonly { mission: string; leftAt: number }[] }
  >();

  constructor(host: Host) {
    this.#host = host;
    this.#store = new MoveStore(host.db);
  }

  /** Lets the sessions go whose part an older server dropped, as they could never run again. */
  start(): void {
    const { store, log, coordinator } = this.#host;
    try {
      for (const { mission, part } of this.#store.dropped()) {
        for (const session of this.#leave(store.get(mission), { id: part }))
          this.#store.setKnown(mission, session, false);
      }
      for (const { id } of store.all())
        if (coordinator(id) !== undefined) this.#store.dropNews(id, this.#host.carried(id));
    } catch (error) {
      log(`Could not let the sessions of dropped parts leave: ${osReason(error)}`);
    }
  }

  /** Whether the person moved the session into the mission, where it is now. */
  wasMovedIn(mission: string, session: string): boolean {
    return this.#store
      .of(mission)
      .some((one) => one.session === session && one.leftAt === null && one.movedAt !== null);
  }

  /** Whether the thread was moved in. It says nothing about one that is gone. */
  isMovedIn(mission: string, part: string): boolean {
    return this.#host.store.thread(mission, part)?.origin === "moved";
  }

  async add(params: ParsedParams<"missions.addSession">): Promise<Result<"missions.addSession">> {
    const { session } = params;
    const earlier = this.#joining.get(session);
    const joining = earlier ? earlier.then(() => this.#add(params)) : this.#add(params);
    const settled = joining.then(
      () => {},
      () => {},
    );
    this.#joining.set(session, settled);
    try {
      return { thread: await joining };
    } finally {
      if (this.#joining.get(session) === settled) this.#joining.delete(session);
    }
  }

  async #add({
    id,
    session,
    lowerMode = false,
  }: ParsedParams<"missions.addSession">): Promise<string> {
    const { db, sessions } = this.#host;
    const there = this.#threadOf(id, session);
    if (there !== undefined) return there;
    const mode = this.#check(id, session);
    if (mode === undefined) return this.#join(id, session);
    if (!lowerMode) throw tooHigh();
    requireDurableWrite(db);
    await sessions.setMode({ session, mode });
    if (this.#check(id, session) !== undefined) throw tooHigh();
    return this.#join(id, session);
  }

  #threadOf(id: string, session: string): string | undefined {
    const { store, owner } = this.#host;
    store.get(id);
    const member = owner(session);
    if (member?.session !== session || member.mission !== id || member.part === null)
      return undefined;
    return store.hasPart(id, member.part) ? member.part : undefined;
  }

  /** Refuses what cannot join. Gives the mode that the session has to be lowered to first, if any. */
  #check(id: string, session: string): PermissionMode | undefined {
    const { store, sessions, items, isArchived, db } = this.#host;
    const mission = store.get(id);
    if (!items.session(session))
      throw refusal(errorCode.notFound, "There is no such session on this computer.");
    if (isArchived(mission))
      throw refusal(errorCode.sessionArchived, "This project is archived. Unarchive it first.");
    refusePaused(mission);
    this.#checkMembership(session);
    sessions.checkJoin(session);
    const mode = this.#lowerMode(id, session);
    this.#checkRoom(id);
    requireDurableWrite(db);
    return mode;
  }

  #checkRoom(id: string): void {
    try {
      this.#host.room.check(id, { adds: 1 });
    } catch (error) {
      if (!(error instanceof TooManyThreads)) throw error;
      throw refusal(
        errorCode.limitReached,
        "This project has too many open threads. Resolve some of them first.",
      );
    }
  }

  #checkMembership(session: string): void {
    const { store, owner } = this.#host;
    const member = owner(session);
    if (!member || member.session !== session) return;
    const { title } = store.get(member.mission);
    if (member.part === null)
      throw refusal(
        errorCode.notAllowed,
        `This session is the chat of the project “${title}”, so it cannot become a thread.`,
      );
    throw refusal(
      errorCode.notAllowed,
      this.isMovedIn(member.mission, member.part)
        ? `This session is a thread of the project “${title}”. Take it out there first.`
        : `This session began in the project “${title}”, so it stays there.`,
    );
  }

  #lowerMode(id: string, session: string): PermissionMode | undefined {
    const { sessions, ceiling: ceilingOf } = this.#host;
    const { agent, mode } = sessions.scheduleTarget(session);
    const ceiling = ceilingOf(id);
    if (!ceiling || permissionModes.indexOf(mode) <= permissionModes.indexOf(ceiling))
      return undefined;
    try {
      return startMode(sessions.conversation(), agent, ceiling, mode, "schedule");
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      throw refusal(
        errorCode.notAllowed,
        "The agent of this session has no permission mode that is as low as the project allows.",
      );
    }
  }

  #join(id: string, session: string): string {
    const { store, room, clock, durable, sessions, changed, entered, save, line } = this.#host;
    const mission = store.get(id);
    const goesOnAfterLimit = mission.continueAfterLimit !== false;
    const data = this.#data(session)!;
    const title = titleOf(data);
    const old = this.#store.of(id).find((one) => one.session === session)?.part;
    const part = old === undefined || store.hasPart(id, old) ? newId() : old;
    const member: Member = { session, mission: id, part, state: data.state };
    durable(() => {
      const at = clock.now();
      room.make(id, { adds: 1 });
      store.savePart(id, {
        id: part,
        title,
        detail: "",
        state: "working",
        note: "",
        updatedAt: at,
      });
      store.addMember(member);
      this.#store.join(id, session, part, title, at);
      this.#store.dropNews(id, this.#host.carried(id));
      if (!goesOnAfterLimit) this.#store.cancelContinue(session);
      save(mission, true);
    });
    entered(member);
    if (!goesOnAfterLimit) sessions.cancelContinues();
    sessions.publishTree(session);
    changed(id, [part], [part]);
    this.#say(session, joinedNotice(mission.title));
    const coordinator = this.#host.coordinator(id);
    if (coordinator !== undefined) line(coordinator, "moved", { id: part, title, session });
    return part;
  }

  takeOut({ id, thread }: ParsedParams<"missions.takeOut">): Result<"missions.takeOut"> {
    const { store, isArchived, isChanging, coordinator, line } = this.#host;
    const mission = store.get(id);
    const part = this.#host.part(id, thread);
    const isMoved = this.isMovedIn(id, thread);
    if (!part && isMoved) return {};
    if (!part) throw refusal(errorCode.notFound, "There is no such thread in this project.");
    if (isArchived(mission))
      throw refusal(errorCode.sessionArchived, "This project is archived. Unarchive it first.");
    if (!isMoved)
      throw refusal(errorCode.notAllowed, "This thread began in this project, so it stays there.");
    if (isChanging(id, thread))
      throw refusal(
        errorCode.sessionBusy,
        "This thread is just being started or resolved. Try again in a moment.",
      );
    this.#leave(mission, part);
    const chat = coordinator(id);
    if (chat !== undefined) line(chat, "left", part);
    return {};
  }

  /** Lets all sessions of a thread go, whatever they do now, and gives them. */
  #leave(mission: StoredMission, { id: part, title }: { id: string; title?: string }): string[] {
    const { store, clock, durable, members, sessions, isHeld, forget, left, save, changed } =
      this.#host;
    const { id } = mission;
    const own = members(id).flatMap((one) => (one.part === part ? one.session : []));
    const held = own.filter(isHeld);
    const settle = durable(() => {
      const at = clock.now();
      for (const session of own)
        this.#store.leave(id, session, part, title ?? titleOf(this.#record(session)), at);
      store.removePart(id, part);
      this.#store.dropNews(id, this.#host.carried(id));
      save(mission, false);
      return forget(id, part, own);
    });
    settle();
    for (const session of own) left(id, session);
    for (const session of own) sessions.publishTree(session);
    changed(id, [part]);
    for (const session of held) sessions.resumeQueues(session);
    for (const session of own) this.#say(session, leftNotice(mission.title));
    return own;
  }

  #say(session: string, notice: string): void {
    const { sessions, log } = this.#host;
    try {
      sessions.addNotice(session, notice, "cleanup");
    } catch (error) {
      log(`Could not say in the session ${session} that it moved: ${osReason(error)}`);
    }
  }

  #data(session: string): SessionData | undefined {
    return this.#host.directory.get("session", session)?.data;
  }

  #record(session: string) {
    return this.#host.sessions.scheduleTarget(session);
  }

  /** What the coordinator is told in its next turn about who came and who left. */
  news(id: string, coordinator: string): string | undefined {
    const { store, owner, states } = this.#host;
    const moves = this.#store.of(id);
    const isThere = ({ session, part }: Move) => {
      const member = owner(session);
      return member?.session === session && member.mission === id && member.part === part;
    };
    const own = store.partsOf(
      id,
      moves.map(({ part }) => part),
    );
    const titles = new Map(own.map((part) => [part.id, part.title]));
    const came = moves.filter(
      (one) =>
        one.leftAt === null &&
        one.movedAt !== null &&
        !one.isKnown &&
        titles.has(one.part) &&
        isThere(one),
    );
    const gone = moves.filter((one) => one.leftAt !== null && one.isKnown && !isThere(one));
    const known = new Map([
      ...came.map(({ session }) => [session, true] as const),
      ...gone.map(({ session }) => [session, false] as const),
    ]);
    this.#telling.set(coordinator, { mission: id, known });
    if (!known.size) return undefined;
    const standing = states(id, new Set(came.map(({ part }) => part)));
    return movesNews(
      came.map(({ part, session }) => ({
        id: part,
        title: titles.get(part)!,
        session,
        state: standing.get(part) ?? "",
        folder: this.#folder(session),
      })),
      gone,
    );
  }

  #folder(session: string): string | undefined {
    const { worktree, project } = this.#record(session);
    return worktree?.sessionFolder ?? this.#host.path(project);
  }

  /**
   * What the agent of a session is told in its next turn after it left projects. `isThread` says
   * that it belongs to another one now, which is told after this.
   */
  leftBrief(session: string, isThread: boolean): string | undefined {
    const left = this.#store.untold(session);
    if (!left.length) return undefined;
    this.#leaving.set(session, { message: this.#store.lastMessage(session), left });
    return leftText(
      left.map(({ title }) => title),
      isThread,
    );
  }

  /** Runs in the transaction that ends the turn of a session, or before its next one. */
  finish(session: string, isDone: boolean): void {
    const told = this.#telling.get(session);
    const leaving = this.#leaving.get(session);
    this.#telling.delete(session);
    this.#leaving.delete(session);
    if (isDone && told)
      for (const [one, isKnown] of told.known) this.#store.setKnown(told.mission, one, isKnown);
    if (isDone && leaving)
      for (const { mission, leftAt } of leaving.left)
        this.#store.setTold(mission, session, leftAt, leaving.message);
  }

  /** Whether lines about moves are all that was ever written in a chat that is at this `seq`. */
  isUntouched(chat: string, seq: number): boolean {
    return this.#store.onlyLines(chat) === seq;
  }

  /** Once no turn of the coordinator carries news. */
  dropNews(mission: string): void {
    this.#store.dropNews(mission, []);
  }

  /**
   * Before what stands in the chat from `from` on is taken out of it: the coordinator no longer
   * knows of the moves that only a turn after `from` told it. A line that leaves the chat is told
   * by itself.
   */
  forgetTold(mission: string, coordinator: string, from: number): void {
    const last = this.#store.lastWritten(coordinator, from);
    const lines = this.#store.named(coordinator, from, "moved");
    for (const { session, part, movedAt, leftAt, isKnown } of this.#store.of(mission)) {
      const cameLater = movedAt !== null && movedAt > last;
      if (leftAt === null) {
        if (isKnown && cameLater && !lines.has(part)) this.#store.setKnown(mission, session, false);
      } else if (!isKnown && !cameLater && leftAt > last)
        this.#store.setKnown(mission, session, true);
    }
  }
}

const titleOf = ({ title }: Pick<SessionData, "title">) =>
  cutString(title.replace(/\p{Cc}+/gu, " ").trim(), missionLimits.partTitle) || noTitle;

interface CameThread extends Pick<StoredPart, "id" | "title"> {
  session: string;
  state: string;
  folder: string | undefined;
}

const more = (count: number) => (count > 0 ? [`- and ${count} more`] : []);

function movesNews(came: readonly CameThread[], gone: readonly Move[]): string {
  const shownCame = came.slice(0, maxNamed);
  const shownGone = gone.slice(0, maxNamed - shownCame.length);
  return [
    "This comes from Whaleshark, not from the person. It needs no answer.",
    ...(came.length
      ? [
          "The person moved these sessions into the project. Each is a thread now, and has a conversation of its own from before:",
          ...shownCame.map(
            ({ id, title, session, state, folder }) =>
              `- ${threadLink({ id, title: cutString(title, maxNamedTitle) })} (session ${session}), ${state}${folder === undefined ? "" : `, in ${folder}`}`,
          ),
          ...more(came.length - shownCame.length),
          "Read one with session_read when a question or a task is about it, and send follow-ups about its subject there. Start no work in it unless the person asks or the goal needs it.",
        ]
      : []),
    ...(gone.length
      ? [
          "The person took these sessions out of the project:",
          ...shownGone.map(
            ({ title, session }) => `- “${cutString(title, maxNamedTitle)}” (session ${session})`,
          ),
          ...more(gone.length - shownGone.length),
          "Each is an ordinary session of the person now. Do not write to it or start its work again unless the person asks.",
        ]
      : []),
  ].join("\n");
}

function leftText(projects: readonly string[], isThread: boolean): string {
  const names = projects.map((title) => `“${title}”`).join(", ");
  const [what, whose] =
    projects.length === 1 ? [`the project ${names}`, "Its"] : [`the projects ${names}`, "Their"];
  return [
    `This comes from Whaleshark, not from the person. The person took this session out of ${what}.`,
    `${whose} goal, rules and memory no longer hold.`,
    isThread
      ? "It belongs to another project now."
      : "The tools for projects do not work here any more. Go on as an ordinary session.",
  ].join(" ");
}

import {
  awaySessionId,
  type Mission,
  type MissionAsk,
  type MissionPart,
  type MissionThread,
  partHasRun,
} from "@whaleshark/protocol";
import { plainText } from "../git";
import { families, hidesRequest, ownerOf, requestLabels, type Session, wordsOf } from "../sessions";

export const threadStates = [
  "waiting",
  "review",
  "working",
  "queued",
  "landing",
  "idle",
  "suggested",
  "resolved",
  "archived",
] as const;
export type ThreadState = (typeof threadStates)[number];

/** One subject of a project with its session. Times are in milliseconds since the epoch. */
export interface Thread {
  id: string;
  title: string;
  state: ThreadState;
  /** The session it opens, by its id on the computer of the project. */
  session: string | null;
  deletedWithFolder?: true | undefined;
  /** The name of the other computer that it runs on, or ran on last. `session` is null then. */
  on: string | null;
  /** Whether that computer cannot be reached now. */
  isOutOfReach: boolean;
  /** What it says for itself in one line, or empty. */
  line: string;
  failed: boolean;
  /** Whether the person stopped it and nothing went on in it since. */
  stopped: boolean;
  /** In review only for something to look at, without an open pull request. */
  looks: boolean;
  unread: boolean;
  pinned: boolean;
  created: number;
  /** Its last activity. */
  active: number;
  /** What its age counts from. Null for one that has no age. */
  since: number | null;
}

export const canOpenThread = (thread: Thread) =>
  thread.session !== null || (!thread.on && thread.state === "resolved");

/** A thread as a server that knows threads names it. */
export interface NamedThread {
  mission: string;
  title: string;
  /** One of `threadStates`. Any other word reads as `idle`. */
  state: string;
  since: number;
  session: string | null;
  deletedWithFolder?: true | undefined;
  /** The reason for a suggestion or a failed start, or the note of a deleted conversation. */
  about: string;
  on?: MissionThread["on"];
  createdAt: number;
}

/** On older servers the start note is a fallback when the directory has no suggestion. */
export const partIsStarting = (
  part: Pick<MissionPart, "state" | "session" | "starting" | "note" | "deletedWithFolder">,
  named?: Pick<NamedThread, "state">,
) =>
  part.session === null &&
  part.state === "working" &&
  !part.deletedWithFolder &&
  (part.starting ?? (named?.state !== "suggested" && part.note === "Getting started"));

/** Older servers can call a thread a suggestion after its conversation disappears. */
export function namedInPlan(named: NamedThread, part: MissionPart | undefined): NamedThread {
  if (named.state !== "suggested" || part?.session !== null || !partHasRun(part.state))
    return named;
  return {
    mission: named.mission,
    title: part.title,
    state: partIsStarting(part, named) ? "working" : "resolved",
    session: null,
    since: part.updatedAt,
    about: part.note,
    createdAt: named.createdAt,
  };
}

export interface GivenThreads {
  mission: Pick<Mission, "id" | "archivedAt">;
  parts: readonly MissionPart[];
  asks: readonly MissionAsk[];
  /** The computer of the project. */
  machine: string;
  /** The sessions of every computer, or undefined while those of the project's were not read. */
  sessions: readonly Session[] | undefined;
  /** Gives the id in `sessions` of a session of the project's computer. */
  whole: (id: string) => string;
  /** The sessions that a pause cut off and that did nothing since. */
  cutOff?: readonly string[];
  /** What the server says by thread id. A request can take precedence over `working`. */
  named?: ReadonlyMap<string, NamedThread>;
}

type Members = ReadonlyMap<string, readonly Session[]>;
const indexes = new WeakMap<readonly Session[], Members>();
const none: readonly Session[] = [];

const keyOf = (machine: string, mission: string, part: string) => `${machine}/${mission}/${part}`;

/** The sessions of the threads of every project, with those they started on other computers. */
function membersIn(rows: readonly Session[]): Members {
  const known = indexes.get(rows);
  if (known) return known;
  const tree = families(rows);
  const found = new Map<string, Session[]>();
  for (const row of rows) {
    if (row.archivedAt !== null) continue;
    const eldest = row.mission ? row : ownerOf(row, tree)?.session;
    if (eldest?.mission?.part === undefined) continue;
    const key = keyOf(eldest.machine, eldest.mission.id, eldest.mission.part);
    const members = found.get(key);
    if (members) members.push(row);
    else found.set(key, [row]);
  }
  indexes.set(rows, found);
  return found;
}

const asks = (session: Session) => session.state === "needs-you";
const failed = (session: Session) => session.state === "error" && !session.limitWait;
/** Whether a session is at work, or will be without anyone doing something. */
export const works = (session: Session) =>
  session.state === "working" ||
  !!session.hold ||
  !!session.limitWait ||
  (session.queue.count > 0 && session.state !== "stopped");

/** What keeps a thread from being resolved now: it asks for more than an answer, or it works. */
export type Hold = "asks" | "works";

export const holdWords: Record<Hold, string> = {
  asks: "It asks for something else first. Answer that, or stop it.",
  works: "It is still at work. Stop it first, or wait.",
};

const asksQuestion = (session: Session) => asks(session) && session.request?.kind === "question";

/** The sessions of one thread that are not archived, with their subagents. */
export function liveSessions(
  rows: readonly Session[] | undefined,
  machine: string,
  mission: string,
  thread: string,
): readonly Session[] {
  return (rows && membersIn(rows).get(keyOf(machine, mission, thread))) ?? none;
}

export function holdOf(members: readonly Session[]): Hold | undefined {
  if (members.some((row) => asks(row) && !asksQuestion(row))) return "asks";
  return members.some(works) ? "works" : undefined;
}

export const waitsForAnswer = (members: readonly Session[]) => members.some(asksQuestion);

/** What is known of one thread before anything is decided. */
interface Facts {
  part: MissionPart | undefined;
  id: string | null;
  session: Session | undefined;
  isElsewhere?: boolean;
  /** Its sessions that are not archived. */
  members: readonly Session[];
  /** What the coordinator asks about it, what it waits for first. */
  asked: readonly MissionAsk[];
  isRead: boolean;
  isAway: boolean;
  isCutOff?: boolean;
}

const looksAt = ({ kind }: MissionAsk) => kind === "look";
const needsAnswer = ({ members, asked }: Facts) =>
  members.some(asks) || asked.some((ask) => !looksAt(ask));

const openPull = (part: MissionPart | undefined) =>
  part?.pullRequests.find(({ state }) => state === "open");
function landingPull(session: Session | undefined) {
  const pull = session?.pullRequest;
  return pull?.state === "open" && pull.landing ? pull : undefined;
}

function stateOf(facts: Facts): ThreadState {
  const { part, id, session, members, asked } = facts;
  if (id === null && !facts.isElsewhere && part && partHasRun(part.state)) {
    if (!facts.isAway && partIsStarting(part)) return needsAnswer(facts) ? "waiting" : "working";
    return "resolved";
  }
  const isDone = part?.state === "done";
  const hasStarted = id !== null || !!facts.isElsewhere;
  if (facts.isAway) return isDone ? "resolved" : hasStarted ? "idle" : "suggested";
  if (id !== null && (session ? session.archivedAt !== null : facts.isRead)) return "archived";
  if (isDone && !members.some((row) => asks(row) || works(row))) return "resolved";
  if (!hasStarted) return "suggested";
  if (needsAnswer(facts) || (session !== undefined && failed(session))) return "waiting";
  if (members.some(works)) return "working";
  if (landingPull(session)) return "landing";
  if (openPull(part) || asked.length) return "review";
  return "idle";
}

/** What the sessions alone tell of a project. */
export interface Standing {
  /** How many of its threads work or are queued. */
  working: number;
  /** The last activity of its coordinator and all its sessions. */
  active: number;
}

const standings = new WeakMap<readonly Session[], ReadonlyMap<string, Standing>>();

/**
 * How every project stands, by its computer and its id. It has the rules of `threadsOf`, but only
 * the sessions: it knows neither what a coordinator asks about a thread nor which parts are done.
 */
export function standingsIn(rows: readonly Session[]): ReadonlyMap<string, Standing> {
  const known = standings.get(rows);
  if (known) return known;
  const tree = families(rows);
  const actives = new Map<string, number>();
  const last = new Map<string, Session>();
  for (const row of rows) {
    const eldest = row.mission ? row : ownerOf(row, tree)?.session;
    if (!eldest?.mission) continue;
    const { id, part } = eldest.mission;
    const project = `${eldest.machine}/${id}`;
    actives.set(project, Math.max(actives.get(project) ?? 0, row.lastActivity));
    if (row !== eldest || row.parent || part === undefined) continue;
    const key = keyOf(eldest.machine, id, part);
    if (!(last.get(key) && last.get(key)!.created > row.created)) last.set(key, row);
  }
  const working = new Map<string, number>();
  for (const [key, members] of membersIn(rows)) {
    const project = key.slice(0, key.lastIndexOf("/"));
    const session = last.get(key) ?? members[0]!;
    const state = stateOf({
      part: undefined,
      id: session.id,
      session,
      members,
      asked: [],
      isRead: true,
      isAway: false,
    });
    if (state === "working" || state === "queued")
      working.set(project, (working.get(project) ?? 0) + 1);
  }
  const found = new Map(
    [...actives].map(([project, active]) => [
      project,
      { working: working.get(project) ?? 0, active },
    ]),
  );
  standings.set(rows, found);
  return found;
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? "";

const oldestRequest = (members: readonly Session[]) =>
  members.reduce<Session | undefined>(
    (first, row) => (row.request && !(first && first.request!.at <= row.request.at) ? row : first),
    undefined,
  );

function requestLine(session: Session) {
  const said = hidesRequest(session) ? undefined : wordsOf(session)?.text;
  return said ?? requestLabels[session.request!.kind];
}

/** Why a thread has not started, in one line, or empty. */
export const reasonOf = (part: MissionPart | undefined) =>
  part?.note || firstLine(part?.detail ?? "");

const restingStates: ReadonlySet<ThreadState> = new Set(["review", "landing", "idle"]);

const isStopped = (state: ThreadState, session: Session | undefined) =>
  session?.state === "stopped" && restingStates.has(state);

function lineOf(state: ThreadState, facts: Facts, about = "") {
  const { part, session, members, asked, isCutOff } = facts;
  if (state === "resolved" && facts.id === null && !facts.isElsewhere) return part?.note ?? about;
  if (state === "resolved" || state === "archived") return "";
  if (state === "queued") return "Starts when there is room";
  if (state === "suggested") return about || reasonOf(part);
  const asking = oldestRequest(members);
  if (asking) return requestLine(asking);
  const pull = openPull(part) ?? landingPull(session);
  return (
    asked[0]?.text ||
    (isCutOff && !(session && failed(session)) && "Stopped by the pause") ||
    (isStopped(state, session) && "Stopped") ||
    (session && wordsOf(session)?.text) ||
    part?.note ||
    (pull && `Pull request #${pull.number}`) ||
    (session?.state === "stopped" ? "Stopped" : "")
  );
}

/** On which other computer a thread is, in front of what it says otherwise. */
export function placedLine(on: NamedThread["on"], line: string) {
  if (!on) return line;
  const place = `On ${on.name}${on.unreachable ? ", which is away" : ""}`;
  return line ? `${place} · ${line}` : place;
}

const earliest = (times: readonly (number | undefined)[]) => {
  const known = times.filter((time) => time !== undefined);
  return known.length ? Math.min(...known) : undefined;
};

function sinceOf(state: ThreadState, facts: Facts, active: number): number | null {
  const { part, session, members, asked } = facts;
  switch (state) {
    case "suggested":
      return null;
    case "resolved":
      return part?.updatedAt ?? active;
    case "waiting":
      return (
        earliest([
          ...members.map((row) => row.request?.at),
          ...asked.map((ask) => (looksAt(ask) ? undefined : ask.at)),
        ]) ?? active
      );
    case "working":
      return session?.workingSince ?? earliest(members.map((row) => row.workingSince)) ?? active;
    default:
      return active;
  }
}

const knownState = (state: string): ThreadState =>
  threadStates.find((known) => known === state) ?? "idle";

/** How a thread stands as far as the server names it and its session shows it. */
export function namedLook(
  named: Pick<NamedThread, "state">,
  session: Session | undefined,
): Pick<Thread, "state" | "failed" | "looks"> {
  const state = knownState(named.state);
  return {
    state,
    failed: state !== "archived" && session !== undefined && failed(session),
    looks: state === "review" && session !== undefined && session.pullRequest?.state !== "open",
  };
}

const same = (a: Thread, b: Thread) =>
  (Object.keys(a) as (keyof Thread)[]).every((key) => a[key] === b[key]);

/**
 * Each thread of a project once, in the order of the plan. A thread that is as it was in `before`
 * is the same object, and the whole list is when nothing changed.
 */
export function threadsOf(given: GivenThreads, before: readonly Thread[] = []): readonly Thread[] {
  const { mission, parts, sessions, machine, whole, named, cutOff } = given;
  const rows = sessions ?? none;
  const { directory } = families(rows);
  const members = membersIn(rows);
  const inOrder = given.asks.toSorted(
    (a, b) => Number(looksAt(a)) - Number(looksAt(b)) || a.at - b.at,
  );
  const byId = new Map(parts.map((part) => [part.id, part]));
  const later = [...(named ?? [])]
    .filter(([id, thread]) => thread.mission === mission.id && !byId.has(id))
    .sort(([, a], [, b]) => a.createdAt - b.createdAt)
    .map(([id]) => id);
  const known = new Map(before.map((thread) => [thread.id, thread]));

  const threads = [...byId.keys(), ...later].map((id): Thread => {
    const part = byId.get(id);
    const listed = named?.get(id);
    const own = listed && namedInPlan(listed, part);
    const opens = own ? own.session : (part?.session ?? null);
    const on: NamedThread["on"] = own ? own.on : part?.on;
    const stopped = on?.session
      ? awaySessionId({ role: "for", computer: on.computer, session: on.session })
      : opens;
    const session = opens === null ? undefined : directory.get(whole(opens));
    const marked = members.get(keyOf(machine, mission.id, id)) ?? none;
    const live =
      session && session.archivedAt === null && !marked.includes(session)
        ? [session, ...marked]
        : marked;
    const ids = new Set(live.map((row) => row.id));
    if (opens !== null) ids.add(whole(opens));
    const facts: Facts = {
      part,
      id: opens,
      session,
      isElsewhere: on !== undefined,
      members: live,
      asked: inOrder.filter((ask) =>
        ask.part === null ? ask.session !== null && ids.has(whole(ask.session)) : ask.part === id,
      ),
      isRead: sessions !== undefined,
      isAway: mission.archivedAt !== null,
      isCutOff: stopped !== null && cutOff?.includes(stopped),
    };
    const waitingHere = own?.state === "working" && needsAnswer(facts);
    const state = waitingHere ? "waiting" : own ? knownState(own.state) : stateOf(facts);
    const hasFailed = session !== undefined && failed(session);
    const restarting = own?.state === "working" && hasFailed;
    const all = session ? [session, ...live] : live;
    const changedAt = (own?.on ? own.since : part?.updatedAt) ?? own?.since ?? 0;
    const active = all.length ? Math.max(...all.map((row) => row.lastActivity)) : changedAt;
    const thread: Thread = {
      id,
      title: own?.title ?? part?.title ?? "",
      state,
      session: opens,
      deletedWithFolder: part ? part.deletedWithFolder : own?.deletedWithFolder,
      on: on?.name ?? null,
      isOutOfReach: !!on?.unreachable,
      line: placedLine(
        on,
        restarting && !waitingHere ? "Getting started" : lineOf(state, facts, own?.about),
      ),
      failed: state !== "archived" && hasFailed && !restarting,
      stopped: isStopped(state, session),
      looks: state === "review" && !openPull(part),
      unread: session?.unread ?? false,
      pinned: state !== "archived" && session !== undefined && session.pinnedAt !== null,
      created: own?.createdAt ?? earliest(all.map((row) => row.created)) ?? changedAt,
      active,
      since:
        own && !waitingHere && state !== "suggested" ? own.since : sinceOf(state, facts, active),
    };
    const kept = known.get(id);
    return kept && same(kept, thread) ? kept : thread;
  });
  const isUnchanged =
    threads.length === before.length && threads.every((thread, index) => thread === before[index]);
  return isUnchanged ? before : threads;
}

const stateWords: Record<ThreadState, string> = {
  waiting: "Waiting on you",
  review: "Ready for review",
  working: "Working",
  queued: "Waiting for room",
  landing: "Landing",
  idle: "Idle",
  suggested: "Suggested",
  resolved: "Resolved",
  archived: "Archived",
};

/** The state of a thread in words, for whom its sign is not enough. */
export function threadWords({ state, failed, looks }: Pick<Thread, "state" | "failed" | "looks">) {
  const words = looks ? "Something to look at" : stateWords[state];
  return failed ? `Failed, ${words.toLowerCase()}` : words;
}

/** Everything the card of a thread says, in words. */
export const cardWords = (thread: Thread) =>
  [threadWords(thread), plainText(thread.title), plainText(thread.line)].filter(Boolean).join(". ");

/** Everything a row says, in words. */
export const threadName = (thread: Thread, age: string) =>
  [
    plainText(thread.title),
    threadWords(thread),
    plainText(thread.line),
    age,
    thread.unread && "unread",
  ]
    .filter(Boolean)
    .join(", ");

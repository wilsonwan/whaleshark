import { matchSession } from "@whaleshark/protocol";
import {
  families,
  type MissionRow,
  type Missions,
  type MissionThreadRow,
  ownerOf,
  queryWords,
  type Session,
  type SessionPlaces,
} from "../sessions";
import { linkedProject } from "../markdown";
import { fold } from "../ui/FoundName";
import { namedInPlan, namedLook, type NamedThread, type Thread } from "./threads";
import { keyOf, waitingAway } from "./use";

export const foundThreadLimit = 10;

/** What the app holds of the projects of one computer. */
export interface MissionShelf {
  machine: string;
  rows: ReadonlyMap<string, MissionRow>;
  threads: ReadonlyMap<string, MissionThreadRow>;
  store?: Pick<Missions, "known">;
}

export interface KnownMission {
  /** Stays the same while the project does. */
  key: string;
  machine: string;
  id: string;
  name: string;
  icon: string;
  color: string | undefined;
  /** Its chat, by its id among the sessions of every computer. */
  chat: string | null;
  coordinator: Session | undefined;
  /** How much waits for the person. Nothing does in an archived project. */
  needsYou: number;
  archivedAt: number | null;
  /** The last activity of the project and of all its sessions. */
  active: number;
}

export interface KnownThread {
  key: string;
  mission: KnownMission;
  /** The id of its part. */
  id: string;
  name: string;
  /** The session it opens, by its id among the sessions of every computer. */
  opens: string | null;
  /** Undefined while it has none, or none that the app holds. */
  session: Session | undefined;
  /** How it stands, when that is known without its session. */
  look: Pick<Thread, "state" | "failed" | "looks"> | undefined;
  unread: boolean;
  archivedAt: number | null;
  active: number;
}

interface Words {
  text: string;
  /** What to say when only this has the words. */
  reason?: string;
}

interface ReadMission extends KnownMission {
  text: string;
  linked: Session | undefined;
}

interface Searched {
  /** Its name, and then what else is its own. */
  own: readonly Words[];
  /** What it stands in. This alone does not find it. */
  around: readonly Words[];
  /** The session whose branch and links can match as a whole. */
  linked: Session | undefined;
}

type ReadThread = KnownThread & Searched;

export interface MissionIndex extends SessionPlaces {
  missions: ReadonlyMap<string, ReadMission>;
  threads: readonly ReadThread[];
  /** The project whose chat the session is or was. */
  chatOf: (session: Session) => KnownMission | undefined;
  /** The thread that the session works on now. */
  threadOf: (session: Session) => KnownThread | undefined;
}

export interface GivenToSearch {
  shelves: readonly MissionShelf[];
  /** The sessions of every computer. */
  sessions: readonly Session[];
  folders: readonly { id: string; name: string }[];
  /** The computers whose sessions are found by their titles alone. */
  titlesOnly: ReadonlySet<string>;
  /** Gives the id in `sessions` of a session of a computer. */
  whole: (machine: string, id: string) => string;
}

function wordsOf(name: string, session: Session | undefined, titles: boolean): Words[] {
  const own: Words[] = [{ text: fold(name) }];
  if (!session) return own;
  if (session.title && session.title !== name)
    own.push({ text: fold(session.title), reason: session.title });
  if (titles) return own;
  const branch = session.search?.branch ?? session.worktree?.branch;
  if (branch) own.push({ text: fold(branch), reason: branch });
  for (const { number, title } of session.search?.links ?? [])
    own.push({ text: fold(title), reason: `#${number} ${title}`.trimEnd() });
  return own;
}

/** Reads the projects and their threads once, for all the searches in them. */
export function indexMissions(given: GivenToSearch): MissionIndex {
  const { shelves, sessions, titlesOnly, whole } = given;
  const tree = families(sessions);
  const away = waitingAway(sessions);
  const folders = new Map(given.folders.map(({ id, name }) => [id, name]));
  const missions = new Map<string, ReadMission>();
  for (const { machine, rows } of shelves)
    for (const { id, data } of rows.values()) {
      const key = keyOf(machine, id);
      const chat = data.session === null ? null : whole(machine, data.session);
      const coordinator = chat === null ? undefined : tree.directory.get(chat);
      missions.set(key, {
        key,
        machine,
        id,
        name: data.title,
        icon: data.icon,
        color: data.color,
        chat,
        coordinator,
        needsYou: data.archivedAt === null ? data.needsYou + (away.get(key)?.length ?? 0) : 0,
        archivedAt: data.archivedAt,
        active: data.updatedAt,
        text: fold(data.title),
        linked: titlesOnly.has(machine) ? undefined : coordinator,
      });
    }

  const homes = new Map<string, ReadMission>();
  const newest = new Map<string, Session>();
  for (const session of sessions) {
    const owner = ownerOf(session, tree);
    if (owner?.kind !== "mission") continue;
    const mission = missions.get(keyOf(owner.session.machine, owner.id));
    if (!mission) continue;
    homes.set(session.id, mission);
    mission.active = Math.max(mission.active, session.lastActivity);
    if (session.mission?.part === undefined || session.parent) continue;
    const key = `${mission.key}/${session.mission.part}`;
    const before = newest.get(key);
    if (!before || compareCreated(session, before) > 0) newest.set(key, session);
  }

  const threads: ReadThread[] = [];
  const working = new Map<string, ReadThread>();
  function add(mission: ReadMission, id: string, named: NamedThread | undefined) {
    const latest = newest.get(`${mission.key}/${id}`);
    const opens = named?.session ? whole(mission.machine, named.session) : (latest?.id ?? null);
    const session = opens === null ? undefined : tree.directory.get(opens);
    const name = named?.title ?? session?.title ?? "";
    const folder = session && folders.get(session.project);
    const thread: ReadThread = {
      key: keyOf(mission.machine, id),
      mission,
      id,
      name,
      opens,
      session,
      look: named && namedLook(named, session),
      unread: !!session?.unread && session.archivedAt === null,
      archivedAt:
        session?.archivedAt ?? (named?.state === "archived" ? named.since : mission.archivedAt),
      active: session?.lastActivity ?? named?.since ?? 0,
      own: wordsOf(name, session, titlesOnly.has(mission.machine)),
      around: [
        { text: mission.text },
        ...(folder === undefined ? [] : [{ text: fold(folder), reason: folder }]),
      ],
      linked: titlesOnly.has(mission.machine) ? undefined : session,
    };
    threads.push(thread);
    if (opens !== null) working.set(opens, thread);
  }
  const named = new Set<string>();
  for (const { machine, threads: rows, store } of shelves)
    for (const [id, row] of rows) {
      const mission = missions.get(keyOf(machine, row.mission));
      if (!mission) continue;
      named.add(`${mission.key}/${id}`);
      const part =
        row.state === "suggested"
          ? store?.known(row.mission)?.parts.find((part) => part.id === id)
          : undefined;
      add(mission, id, namedInPlan(row, part));
    }
  for (const [key, session] of newest)
    if (!named.has(key)) add(homes.get(session.id)!, session.mission!.part!, undefined);

  const chatOf = (session: Session) =>
    session.mission && session.mission.part === undefined && !session.parent
      ? homes.get(session.id)
      : undefined;
  const elsewhere = new Set(working.keys());
  for (const session of sessions) if (chatOf(session)) elsewhere.add(session.id);
  return {
    missions,
    threads,
    elsewhere,
    chatOf,
    threadOf: (session) => working.get(session.id),
    missionOf: (session) => homes.get(session.id)?.name,
  };
}

const compareCreated = (a: Session, b: Session) =>
  a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

interface Aged {
  key: string;
  archivedAt: number | null;
  active: number;
}

/** Those that are not archived first, the last active first. Then the last archived first. */
export function byAge(a: Aged, b: Aged): number {
  if (a.archivedAt === null && b.archivedAt !== null) return -1;
  if (a.archivedAt !== null && b.archivedAt === null) return 1;
  const newer = a.archivedAt === null ? b.active - a.active : b.archivedAt! - a.archivedAt;
  return newer || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** The branch or the link of a session that has the words, without its title. */
const linkedWith = (session: Session | undefined, words: readonly string[]) =>
  session && matchSession({ ...session, title: "" }, "", words);

interface Hit {
  exact: boolean;
  reason?: string | undefined;
}

function hitOf(
  { own, around, linked }: Searched,
  raw: readonly string[],
  folded: readonly string[],
): Hit | undefined {
  const whole = raw.length === 1 ? linkedWith(linked, raw) : undefined;
  if (whole?.exact) return whole;
  const all = own.find(({ text }) => folded.every((word) => text.includes(word)));
  if (all) return { exact: false, reason: all.reason };
  const places = [...own, ...around];
  const isIn = (some: readonly Words[]) => (word: string) =>
    some.some(({ text }) => text.includes(word));
  if (!folded.some(isIn(own)) || !folded.every(isIn(places))) return undefined;
  const isShown = isIn(places.filter(({ reason }) => reason === undefined));
  const further = folded.find((word) => !isShown(word));
  const reason =
    further === undefined ? undefined : places.find(({ text }) => text.includes(further))?.reason;
  return { exact: false, reason };
}

export interface FoundMission {
  mission: KnownMission;
  reason?: string | undefined;
}

export interface FoundThread {
  thread: KnownThread;
  reason?: string | undefined;
}

/**
 * The projects and threads with the words, in the order they are shown, at most 10 threads. With a
 * computer only those there. A link to a project finds that alone, on every computer.
 */
export function findMissions(
  { missions, threads }: MissionIndex,
  query: string,
  machine?: string | null,
): { missions: FoundMission[]; threads: FoundThread[] } {
  const linked = linkedProject(query);
  if (linked !== null) {
    const mission = [...missions.values()].find(({ id }) => id === linked);
    return { missions: mission ? [{ mission }] : [], threads: [] };
  }
  const raw = queryWords(query);
  if (!raw.length) return { missions: [], threads: [] };
  const folded = raw.map(fold);
  const isThere = (one: KnownMission) => !machine || one.machine === machine;
  const found: FoundMission[] = [];
  for (const mission of missions.values()) {
    if (!isThere(mission)) continue;
    if (folded.every((word) => mission.text.includes(word))) {
      found.push({ mission });
      continue;
    }
    const linked = linkedWith(mission.linked, raw);
    if (linked) found.push({ mission, reason: linked.reason });
  }
  const hits: (FoundThread & Hit)[] = [];
  for (const thread of threads) {
    if (!isThere(thread.mission)) continue;
    const hit = hitOf(thread, raw, folded);
    if (hit) hits.push({ thread, ...hit });
  }
  return {
    missions: found.sort((a, b) => byAge(a.mission, b.mission)),
    threads: hits
      .sort((a, b) => Number(b.exact) - Number(a.exact) || byAge(a.thread, b.thread))
      .slice(0, foundThreadLimit),
  };
}

/** The threads of one project to search in, with everything the app has read of it. */
export function readWithin(
  threads: readonly Thread[],
  mission: KnownMission,
  { sessions, titlesOnly, whole }: Pick<GivenToSearch, "sessions" | "titlesOnly" | "whole">,
): ReadThread[] {
  const { directory } = families(sessions);
  const titles = titlesOnly.has(mission.machine);
  const read = threads.map((thread): ReadThread => {
    const { id, title, state, failed, looks, unread, active } = thread;
    const opens = thread.session === null ? null : whole(mission.machine, thread.session);
    const session = opens === null ? undefined : directory.get(opens);
    return {
      key: keyOf(mission.machine, id),
      mission,
      id,
      name: title,
      opens,
      session,
      look: { state, failed, looks },
      unread,
      archivedAt: state === "archived" ? (session?.archivedAt ?? active) : null,
      active,
      own: wordsOf(title, session, titles),
      around: [],
      linked: titles ? undefined : session,
    };
  });
  const isResolved = ({ look }: ReadThread) => look?.state === "resolved";
  return read.sort((a, b) =>
    a.archivedAt === null && b.archivedAt === null
      ? Number(isResolved(a)) - Number(isResolved(b)) || byAge(a, b)
      : byAge(a, b),
  );
}

/** Those with the words, in the order given. Without words all of them. */
export function findWithin(threads: readonly ReadThread[], query: string): FoundThread[] {
  const raw = queryWords(query);
  if (!raw.length) return threads.map((thread) => ({ thread }));
  const folded = raw.map(fold);
  return threads.flatMap((thread) => {
    const hit = hitOf(thread, raw, folded);
    return hit ? [{ thread, reason: hit.reason }] : [];
  });
}

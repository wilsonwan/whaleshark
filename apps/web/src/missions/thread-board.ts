import {
  missionsOf,
  projectKey,
  type MissionDetail,
  type Missions,
  type Session,
  type SessionSource,
} from "../sessions";
import { type NamedThread, type Thread, threadsOf } from "./threads";

/** The threads of one project, worked out once for everything on the page that shows them. */
export interface ThreadBoard {
  /** The same list, and the same thread in it, for as long as nothing in it changed. */
  threads: () => readonly Thread[];
  /** Null when the project does not have the thread, and undefined while that is not known. */
  thread: (id: string) => Thread | null | undefined;
  /** Whether the project was read since it changed. */
  isRead: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

const boards = new WeakMap<SessionSource, Map<string, ThreadBoard>>();
const none: readonly Thread[] = [];

type Named = ReadonlyMap<string, NamedThread>;
type Entities = ReturnType<Missions["snapshot"]>["threads"];

/**
 * What the server knows of working threads and those without a session. A thread is at work
 * before its session is made, and before that session begins.
 */
function namedByServer(
  threads: Entities,
  { mission, parts }: MissionDetail,
  before: Named | undefined,
): Named {
  const sessions = new Map(parts.map(({ id, session }) => [id, session]));
  const named = new Map<string, NamedThread>();
  for (const [id, thread] of threads) {
    if (thread.mission !== mission.id) continue;
    const { state, session } = thread;
    const linked = sessions.get(id);
    const pending = !linked && (state === "suggested" || state === "queued");
    const inPlan = linked === null && (state === "resolved" || state === "waiting");
    if (state === "working" || (session === null && (pending || inPlan))) named.set(id, thread);
  }
  const isSame =
    before?.size === named.size && [...named].every(([id, thread]) => before.get(id) === thread);
  return isSame ? before : named;
}

function createBoard(source: SessionSource, machine: string, mission: string): ThreadBoard {
  const store = missionsOf(source, machine);
  const whole = (id: string) => (source.forMachine ? `${machine}/${id}` : id);
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  let from: {
    detail?: MissionDetail;
    sessions?: readonly Session[];
    cutOff?: readonly string[];
    entities?: Entities;
    named?: Named;
  } = {};
  let byId: ReadonlyMap<string, Thread> = new Map();
  let threads = none;

  function read() {
    const detail = store?.known(mission);
    const state = source.getState();
    const isListed =
      state?.projects.some((row) => row.machine === machine) ||
      state?.sessions.some((row) => row.machine === machine);
    const sessions = isListed ? state?.sessions : undefined;
    const cutOff = store?.missions().rows.get(mission)?.data.cutOff;
    const entities = store?.snapshot().threads;
    const named =
      detail === from.detail && entities === from.entities
        ? from.named
        : entities && detail && namedByServer(entities, detail, from.named);
    if (
      detail === from.detail &&
      sessions === from.sessions &&
      cutOff === from.cutOff &&
      named === from.named
    ) {
      if (entities) from.entities = entities;
      return threads;
    }
    from = {
      ...(detail && { detail }),
      ...(sessions && { sessions }),
      ...(cutOff && { cutOff }),
      ...(entities && { entities }),
      ...(named && { named }),
    };
    const next = detail
      ? threadsOf(
          {
            mission: detail.mission,
            parts: detail.parts,
            asks: detail.asks,
            machine,
            whole,
            sessions,
            cutOff,
            named,
          },
          threads,
        )
      : none;
    if (next !== threads) byId = new Map(next.map((thread) => [thread.id, thread]));
    return (threads = next);
  }

  const isRead = () => !!store?.known(mission) && !store.isOutdated(mission);

  function start() {
    let shown = read();
    let wasRead = isRead();
    const look = () => {
      const next = read();
      if (next === shown && isRead() === wasRead) return;
      shown = next;
      wasRead = isRead();
      for (const listener of listeners) listener();
    };
    stops = [source.subscribe(look), ...(store ? [store.subscribe(look)] : [])];
  }

  return {
    threads: read,
    thread(id) {
      read();
      return byId.get(id) ?? (isRead() ? null : undefined);
    },
    isRead,
    subscribe(listener) {
      if (!listeners.size) start();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        for (const stop of stops) stop();
        stops = [];
      };
    },
  };
}

/** The threads of a project of the computer, the same object for everyone who asks. */
export function threadBoard(source: SessionSource, machine: string, mission: string): ThreadBoard {
  let ofSource = boards.get(source);
  if (!ofSource) boards.set(source, (ofSource = new Map<string, ThreadBoard>()));
  const key = projectKey({ machine, id: mission });
  let board = ofSource.get(key);
  if (!board) ofSource.set(key, (board = createBoard(source, machine, mission)));
  return board;
}

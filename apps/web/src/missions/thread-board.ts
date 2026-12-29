import { missionLimits, type Result } from "@whaleshark/protocol";
import { useCallback, useSyncExternalStore } from "react";
import {
  MissionError,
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
  /** With an id, look for the thread in older pages if the plan and directory lack it. */
  subscribe: (listener: () => void, id?: string) => () => void;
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
  history: Named,
  before: Named | undefined,
): Named {
  const sessions = new Map(parts.map(({ id, session }) => [id, session]));
  const named = new Map<string, NamedThread>();
  for (const [id, thread] of threads) {
    if (thread.mission !== mission.id) continue;
    const { state, session } = thread;
    const linked = sessions.get(id);
    const listed = !linked && (state === "suggested" || state === "queued" || state === "resolved");
    const waiting = linked === null && state === "waiting";
    if (state === "working" || (session === null && (listed || waiting))) named.set(id, thread);
  }
  for (const [id, thread] of history)
    if (!sessions.has(id) && !threads.has(id)) named.set(id, thread);
  const isSame =
    before?.size === named.size && [...named].every(([id, thread]) => before.get(id) === thread);
  return isSame ? before : named;
}

function createBoard(source: SessionSource, machine: string, mission: string): ThreadBoard {
  const store = missionsOf(source, machine);
  const whole = (id: string) => (source.forMachine ? `${machine}/${id}` : id);
  const listeners = new Map<() => void, string | undefined>();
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
  let history: Named = new Map();
  let checked: number | undefined;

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
        : entities && detail && namedByServer(entities, detail, history, from.named);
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
  let pending: { connection: number } | undefined;
  let shown = none;
  let ready = false;

  async function readHistory(connection: number) {
    const request = { connection };
    pending = request;
    const earlier = new Map<string, NamedThread>();
    let before: number | undefined;
    try {
      for (;;) {
        const page: Result<"missions.threads"> = await store!.call("missions.threads", {
          id: mission,
          ...(before !== undefined && { before }),
        });
        if (pending !== request) return;
        for (const thread of page.threads)
          if (thread.mission === mission && thread.state === "resolved" && thread.session === null)
            earlier.set(thread.id, thread);
        if (page.next === null || (before !== undefined && page.next >= before)) break;
        before = page.next;
      }
      history = earlier;
      from = {};
    } catch (problem) {
      if (!(problem instanceof MissionError)) throw problem;
    }
    if (pending !== request) return;
    pending = undefined;
    checked = connection;
    look();
  }

  function checkHistory() {
    if (!store) return;
    const { connection, rows } = store.missions();
    if (pending?.connection !== connection) pending = undefined;
    if (connection === undefined) {
      checked = undefined;
      return;
    }
    if (pending || checked === connection || !isRead()) return;
    const size = store.known(mission)!.parts.length;
    if (
      size >= missionLimits.threads ||
      size < (rows.get(mission)?.data.total ?? 0) ||
      [...listeners.values()].some((id) => id && !byId.has(id))
    )
      void readHistory(connection);
  }

  function look() {
    const next = read();
    checkHistory();
    const complete = isRead() && !pending;
    if (next === shown && complete === ready) return;
    shown = next;
    ready = complete;
    for (const listener of listeners.keys()) listener();
  }

  return {
    threads: read,
    thread(id) {
      read();
      return (
        byId.get(id) ?? (isRead() && checked === store?.snapshot().connection ? null : undefined)
      );
    },
    isRead,
    subscribe(listener, id) {
      if (!listeners.size) {
        shown = read();
        stops = [source.subscribe(look), ...(store ? [store.subscribe(look)] : [])];
      }
      listeners.set(listener, id);
      if (listeners.size === 1 || (id && !byId.has(id))) checkHistory();
      ready = isRead() && !pending;
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        pending = undefined;
        for (const stop of stops) stop();
        stops = [];
      };
    },
  };
}

/** A named thread, including those that have left both the plan and the directory. */
export function useBoardThread(board: ThreadBoard | undefined, id: string | undefined) {
  const subscribe = useCallback(
    (listener: () => void) => board?.subscribe(listener, id) ?? (() => {}),
    [board, id],
  );
  const read = () => (id === undefined ? undefined : board?.thread(id));
  return useSyncExternalStore(subscribe, read, read);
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

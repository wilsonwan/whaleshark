import { errorCode, type SessionPort } from "@whaleshark/protocol";
import type { SessionSource, Outcome } from "../sessions";

interface Snapshot {
  ports?: readonly SessionPort[];
  problem?: string;
  stopping?: number;
  failure?: { port: number; message: string };
}

const lists = new WeakMap<SessionSource, Map<string, ReturnType<typeof createList>>>();
const everyMs = 3000;

/** The open views of a session share one lookup, timer and pending stop on this connection. */
export function serverList(source: SessionSource, session: string, connection: number) {
  let known = lists.get(source);
  if (!known) {
    known = new Map();
    lists.set(source, known);
  }
  const key = JSON.stringify([session, connection]);
  const existing = known.get(key);
  if (existing) return existing;
  const list = createList(source, session, connection, () => {
    if (known.get(key) === list) known.delete(key);
  });
  known.set(key, list);
  return list;
}

function createList(
  source: SessionSource,
  session: string,
  connection: number,
  release: () => void,
) {
  const subscribers = new Set<() => void>();
  let state: Snapshot = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looking: Promise<Outcome<readonly SessionPort[]>> | undefined;
  let generation = 0;

  function publish(next: Snapshot) {
    state = next;
    for (const update of subscribers) update();
  }

  function look() {
    looking ??= source.listPorts(session).finally(() => {
      looking = undefined;
      if (!subscribers.size && !state.stopping) release();
    });
    return looking;
  }

  async function refresh() {
    clearTimeout(timer);
    const expected = ++generation;
    const result = await look();
    if (expected !== generation) return;
    const { failure } = state;
    if (result.ok) publish({ ports: result.value, failure });
    else {
      const unsupported =
        result.failure.code === errorCode.unsupported ||
        result.failure.code === errorCode.unknownMethod;
      publish({
        problem: unsupported
          ? "Finding local servers requires a Linux host."
          : "Could not look up local servers. Try again.",
        failure,
      });
    }
    if (subscribers.size) timer = setTimeout(() => void refresh(), everyMs);
    else release();
  }

  async function stop({ port, stopToken }: SessionPort) {
    if (
      !stopToken ||
      state.stopping ||
      !state.ports?.some((row) => row.source && row.port === port && row.stopToken === stopToken)
    )
      return;
    clearTimeout(timer);
    generation++;
    publish({ ports: state.ports, stopping: port });
    const result = await source.stopPort(session, stopToken, connection);
    if (looking) await looking;
    if (!result.ok) {
      const message =
        result.failure.code === errorCode.changed
          ? "The listener changed. Check the refreshed list."
          : result.failure.message;
      publish({ ...state, failure: { port, message } });
    }
    if (subscribers.size) await refresh();
    else {
      state = {};
      release();
    }
  }

  return {
    look,
    stop,
    retry: () => {
      if (!looking && !state.stopping) void refresh();
    },
    snapshot: () => state,
    subscribe: (update: () => void) => {
      subscribers.add(update);
      if (!state.stopping) void refresh();
      return () => {
        subscribers.delete(update);
        if (subscribers.size) return;
        clearTimeout(timer);
        if (!state.stopping) {
          generation++;
          state = {};
          release();
        }
      };
    },
  };
}

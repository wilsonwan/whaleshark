import type { Cursor, DirectoryChanged, Entity, MachineEntity } from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop/server";
import type { ConnectionStatus, SessionSource, SourceChange, SourceState } from "./data";

/*
  The source the desktop app uses: the server on this computer, reached through the desktop
  interface's `server` part. It subscribes to the directory on each connection, keeps it with a
  cursor across reconnects, and keeps what it holds while the connection is down. The server has
  no projects or sessions yet, so it reports none.
*/

/** Why every session action fails: no session exists to act on. */
export const noSessionsYet = "The server has no sessions yet";

/** The wait before subscribing again after a subscription that failed on a live connection. */
export const subscribeRetryMs = 5000;

export interface ServerSource extends SessionSource {
  /** The cursor the source holds, if any. */
  readonly cursor: Cursor | undefined;
  /** Stops listening to the server part. */
  close(): void;
}

/** What the source reports once the first subscription has replied: the server has nothing yet. */
const emptyState: SourceState = { projects: [], sessions: [] };

type DirectoryEvent = Extract<ServerEventMessage, { kind: "event" }>;

export function createServerSource(server: DesktopServer): ServerSource {
  let state: ServerState = { state: "connecting", socket: "" };
  /** The connection the source subscribed on, while the state is connected. */
  let connection: number | undefined;
  let cursor: Cursor | undefined;
  let machines = new Map<string, MachineEntity>();
  let data: SourceState | undefined;
  let live = false;
  let tooOld = false;
  /** Counts subscriptions, so that the reply to an earlier one is ignored. */
  let subscription = 0;
  let subscribing = false;
  /** Events that arrived while a subscription was in flight. */
  let held: ServerEventMessage[] = [];
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let status: ConnectionStatus = currentStatus();
  let stateSeen = false;
  const dataListeners = new Set<(change: SourceChange) => void>();
  const connectionListeners = new Set<() => void>();

  function currentStatus(): ConnectionStatus {
    const machine = machines.values().next().value;
    return { source: "server", state, machine: machine?.data.name ?? null, live, tooOld };
  }

  function notifyConnection() {
    const next = currentStatus();
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const listener of connectionListeners) listener();
  }

  function apply(entities: readonly Entity[]) {
    for (const entity of entities) {
      // The machine is the only kind the source keeps. The package leaves out unknown kinds.
      if (entity.kind === "machine") machines.set(entity.id, entity);
    }
  }

  function applyState(next: ServerState) {
    state = next;
    if (next.state === "connected") {
      if (next.connection !== connection) {
        connection = next.connection;
        live = false;
        tooOld = false;
        subscribe();
      }
    } else {
      // The connection is gone. What the source holds, and its cursor, stay.
      connection = undefined;
      live = false;
      subscription++;
      subscribing = false;
      held = [];
      clearTimeout(retryTimer);
    }
    notifyConnection();
  }

  function subscribe() {
    clearTimeout(retryTimer);
    if (tooOld || connection === undefined) return;
    const generation = ++subscription;
    const on = connection;
    subscribing = true;
    held = [];
    void server.request("directory.subscribe", cursor ? { cursor } : {}).then((outcome) => {
      if (generation !== subscription) return;
      subscribing = false;
      const pending = held;
      held = [];
      if (outcome.outcome === "result" && outcome.connection === on) {
        const { result } = outcome;
        if (result.reset) machines = new Map();
        apply(result.entities);
        cursor = { epoch: result.epoch, seq: result.seq };
        live = true;
        if (data === undefined) {
          data = emptyState;
          const change = { projects: [], sessions: [], removedProjects: [], removedSessions: [] };
          for (const listener of dataListeners) listener(change);
        }
        notifyConnection();
        for (const event of pending) {
          judge(event);
          // Judging an event can start a new subscription, which covers the rest.
          if (subscribing) break;
        }
      } else if (outcome.outcome === "error" && outcome.code === "unknown_method") {
        // A server too old for the directory: not asked again on this connection.
        tooOld = true;
        notifyConnection();
      } else if (
        outcome.outcome === "failure" &&
        (outcome.reason === "connection_lost" || outcome.reason === "not_connected")
      ) {
        // The next connection subscribes again.
      } else {
        retryTimer = setTimeout(subscribe, subscribeRetryMs);
      }
    });
  }

  /** Applies an event that follows on, ignores an old one, and subscribes again on a gap. */
  function judge(event: ServerEventMessage) {
    if (connection === undefined || tooOld) return;
    if (event.kind === "event" && event.connection !== connection) return;
    if (subscribing) {
      held.push(event);
      return;
    }
    if (event.kind === "invalid") return subscribe();
    if (event.name !== "directory.changed" || !cursor) return;
    const change: DirectoryChanged = (event as DirectoryEvent & { name: "directory.changed" }).data;
    if (change.epoch !== cursor.epoch) return subscribe();
    if (change.seq <= cursor.seq) return;
    if (change.previous !== cursor.seq) return subscribe();
    apply(change.entities);
    cursor = { epoch: change.epoch, seq: change.seq };
    notifyConnection();
  }

  const stopStates = server.onStateChange((next) => {
    stateSeen = true;
    applyState(next);
  });
  const stopEvents = server.onEvent(judge);
  void server.getState().then((first) => {
    // A change reported while the read was on its way is newer.
    if (!stateSeen) applyState(first);
  });

  const noSessions = () => Promise.reject(new Error(noSessionsYet));

  return {
    get cursor() {
      return cursor;
    },
    close() {
      stopStates();
      stopEvents();
      clearTimeout(retryTimer);
      subscription++;
    },
    getState: () => data,
    subscribe: (listener) => {
      dataListeners.add(listener);
      return () => {
        dataListeners.delete(listener);
      };
    },
    getConnection: () => status,
    subscribeConnection: (listener) => {
      connectionListeners.add(listener);
      return () => {
        connectionListeners.delete(listener);
      };
    },
    retryConnection: () => server.retry(),
    pin: noSessions,
    unpin: noSessions,
    rename: noSessions,
    snooze: noSessions,
    wake: noSessions,
    archive: noSessions,
    unarchive: noSessions,
    markRead: noSessions,
    markUnread: noSessions,
    send: noSessions,
    stop: noSessions,
    answer: noSessions,
    fetchTimeline: noSessions,
    subscribeTimeline: () => () => {},
  };
}

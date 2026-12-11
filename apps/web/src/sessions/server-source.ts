import type {
  Cursor,
  DirectoryChanged,
  Entity,
  MachineEntity,
  MethodName,
  Params,
  Result,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop/server";
import type { ConnectionStatus, SessionSource, SourceChange, SourceState } from "./data";
import type { Project } from "./model";
import { appFailures, checkName, checkPath, failed, ok, type Outcome } from "./project-actions";

/*
  The source the desktop app uses: the server on this computer, reached through the desktop
  interface's `server` part. It subscribes to the directory on each connection, keeps it with a
  cursor across reconnects, and keeps what it holds while the connection is down. It keeps the
  machine and the projects, and reports each project's change as the whole project. The server
  has no sessions yet, so it reports none. The project actions call the server's methods.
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

type DirectoryEvent = Extract<ServerEventMessage, { kind: "event" }>;

export function createServerSource(server: DesktopServer): ServerSource {
  let state: ServerState = { state: "connecting", socket: "" };
  /** The connection the source subscribed on, while the state is connected. */
  let connection: number | undefined;
  let cursor: Cursor | undefined;
  let machines = new Map<string, MachineEntity>();
  let projects = new Map<string, Project>();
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

  /** Keeps the machine and the projects. The package leaves out unknown kinds. */
  function apply(entities: readonly Entity[]): Project[] {
    const changed: Project[] = [];
    for (const entity of entities) {
      if (entity.kind === "machine") machines.set(entity.id, entity);
      else if (entity.kind === "project") {
        const { name, path } = entity.data;
        // Only the fields the UI knows are kept.
        if (typeof name !== "string" || typeof path !== "string") continue;
        const project = { id: entity.id, name, path };
        const before = projects.get(project.id);
        projects.set(project.id, project);
        if (before?.name !== name || before.path !== path) changed.push(project);
      }
    }
    return changed;
  }

  /** Takes the new projects into the state, and tells the listeners what changed. */
  function report(changed: readonly Project[], removed: readonly string[], first: boolean) {
    if (!first && changed.length === 0 && removed.length === 0) return;
    data = { projects: [...projects.values()], sessions: [] };
    const change = {
      projects: changed,
      sessions: [],
      removedProjects: removed,
      removedSessions: [],
    };
    for (const listener of dataListeners) listener(change);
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
        const before = projects;
        if (result.reset) {
          machines = new Map();
          projects = new Map();
        }
        // After a reset every project it holds is reported, and those it left out are removed.
        const changed = apply(result.entities);
        const removed = [...before.keys()].filter((id) => !projects.has(id));
        cursor = { epoch: result.epoch, seq: result.seq };
        live = true;
        report(changed, removed, data === undefined);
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
    const changed = apply(change.entities);
    cursor = { epoch: change.epoch, seq: change.seq };
    report(changed, [], false);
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

  /** Calls a method, and turns its outcome into the action's. */
  async function call<M extends MethodName, T>(
    method: M,
    params: Params<M>,
    value: (result: Result<M>) => T,
  ): Promise<Outcome<T>> {
    const outcome = await server.request(method, params);
    if (outcome.outcome === "result") return ok(value(outcome.result));
    if (outcome.outcome === "error") return failed(outcome.message, outcome.code);
    return failed(appFailures[outcome.reason]);
  }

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
    listFolder: ({ path, hidden }) => {
      const invalid = path === undefined ? undefined : checkPath(path);
      if (invalid) return Promise.resolve({ ok: false, failure: invalid });
      return call("folders.list", path === undefined ? { hidden } : { path, hidden }, (r) => r);
    },
    addProject: (path) => {
      const invalid = checkPath(path);
      if (invalid) return Promise.resolve({ ok: false, failure: invalid });
      return call("projects.add", { path }, (result) => {
        const { id, name, path: real } = result.project;
        return { id, name, path: real };
      });
    },
    renameProject: (id, name) => {
      const checked = checkName(name);
      if ("failure" in checked) return Promise.resolve({ ok: false, failure: checked.failure });
      return call("projects.rename", { id, name: checked.name }, () => undefined);
    },
  };
}

import type {
  Cursor,
  DirectoryChanged,
  Entity,
  MachineEntity,
  MethodName,
  Params,
  Result,
  SessionEntity,
  TimelineChanged,
} from "@whaleshark/protocol";
import type {
  DesktopServer,
  RequestOutcome,
  ServerEventMessage,
  ServerState,
} from "../desktop/server";
import type { TimelineItem } from "../timeline/model";
import type {
  AgentState,
  ConnectionStatus,
  SessionSource,
  SourceChange,
  SourceState,
  StartOutcome,
  StartRequest,
  TimelineListener,
} from "./data";
import type { Project, Session, SessionState } from "./model";
import { appFailures, checkName, checkPath, failed, ok, type Outcome } from "./project-actions";
import { timelineItem } from "./server-items";

/*
  The source the desktop app uses: the server on this computer, reached through the desktop
  interface's `server` part. It subscribes to the directory on each connection, keeps it with a
  cursor across reconnects, and keeps what it holds while the connection is down. It keeps the
  machine, the projects and the sessions, and reports each change as whole entities.
*/

/** Why the session row actions fail: the server cannot do them yet. */
export const noSessionsYet = "The server has no sessions yet";

/** Why answering fails: the server asks no requests yet. */
export const noRequestsYet = "The server asks no requests yet, so there is none to answer";

/** The wait before subscribing again after a subscription that failed on a live connection. */
export const subscribeRetryMs = 5000;

export interface ServerSource extends SessionSource {
  /** The cursor the source holds, if any. */
  readonly cursor: Cursor | undefined;
  /** Stops listening to the server part. */
  close(): void;
}

type DirectoryEvent = Extract<ServerEventMessage, { kind: "event" }>;

const connectionGone = (outcome: RequestOutcome) =>
  outcome.outcome === "failure" &&
  (outcome.reason === "connection_lost" || outcome.reason === "not_connected");

const sessionStates: Readonly<Record<string, Exclude<SessionState, "needs-you">>> = {
  idle: "idle",
  working: "working",
  done: "done",
  stopped: "stopped",
  error: "error",
};

const agentStates: Readonly<Record<string, AgentState>> = {
  ready: "ready",
  missing: "missing",
  outdated: "outdated",
  "signed-out": "signed-out",
  unknown: "unknown",
};

function sessionOf({ id, data }: SessionEntity): Session {
  return {
    id,
    project: data.project,
    title: "",
    state: Object.hasOwn(sessionStates, data.state) ? sessionStates[data.state]! : "idle",
    unread: false,
    pinnedAt: null,
    snoozedUntil: null,
    archivedAt: null,
    lastActivity: data.lastActivity,
  };
}

interface Follow {
  listeners: Set<TimelineListener>;
  cursor: Cursor | undefined;
  generation: number;
  subscribing: boolean;
  held: TimelineChanged[];
  retryTimer: ReturnType<typeof setTimeout> | undefined;
}

export function createServerSource(server: DesktopServer): ServerSource {
  let state: ServerState = { state: "connecting", socket: "" };
  /** The connection the source subscribed on, while the state is connected. */
  let connection: number | undefined;
  let cursor: Cursor | undefined;
  let machines = new Map<string, MachineEntity>();
  let projects = new Map<string, Project>();
  let sessions = new Map<string, Session>();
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

  const follows = new Map<string, Follow>();

  function apply(entities: readonly Entity[]): Pick<SourceChange, "projects" | "sessions"> {
    const changedProjects: Project[] = [];
    const changedSessions: Session[] = [];
    for (const entity of entities) {
      if (entity.kind === "machine") machines.set(entity.id, entity);
      else if (entity.kind === "project") {
        const { name, path } = entity.data;
        // Only the fields the UI knows are kept.
        if (typeof name !== "string" || typeof path !== "string") continue;
        const project = { id: entity.id, name, path };
        const before = projects.get(project.id);
        projects.set(project.id, project);
        if (before?.name !== name || before.path !== path) changedProjects.push(project);
      } else if (entity.kind === "session") {
        const session = sessionOf(entity);
        const before = sessions.get(session.id);
        sessions.set(session.id, session);
        if (JSON.stringify(before) !== JSON.stringify(session)) changedSessions.push(session);
      }
    }
    return { projects: changedProjects, sessions: changedSessions };
  }

  function report(change: SourceChange, first: boolean) {
    const empty =
      change.projects.length === 0 &&
      change.sessions.length === 0 &&
      change.removedProjects.length === 0 &&
      change.removedSessions.length === 0;
    if (!first && empty) return;
    data = { projects: [...projects.values()], sessions: [...sessions.values()] };
    for (const listener of dataListeners) listener(change);
  }

  function deliver(follow: Follow, send: (listener: TimelineListener) => void) {
    for (const listener of follow.listeners) send(listener);
  }

  function followTimeline(session: string, follow: Follow) {
    clearTimeout(follow.retryTimer);
    if (connection === undefined) return;
    const generation = ++follow.generation;
    const on = connection;
    follow.subscribing = true;
    follow.held = [];
    const { cursor } = follow;
    void server
      .request("timeline.subscribe", cursor ? { session, cursor } : { session })
      .then((outcome) => {
        if (follows.get(session) !== follow || generation !== follow.generation) return;
        follow.subscribing = false;
        const pending = follow.held;
        follow.held = [];
        if (outcome.outcome === "result" && outcome.connection === on) {
          const { result } = outcome;
          follow.cursor = { epoch: result.epoch, seq: result.seq };
          const items = result.items.map(timelineItem);
          if (result.reset) {
            const page = { items, hasOlder: result.older };
            deliver(follow, (listener) => listener.reload(page));
          } else {
            for (const item of items) deliver(follow, (listener) => listener.item(item));
          }
          for (const change of pending) {
            judgeTimeline(session, follow, change);
            if (follow.subscribing) break;
          }
        } else if (outcome.outcome !== "error" && !connectionGone(outcome)) {
          follow.retryTimer = setTimeout(() => followTimeline(session, follow), subscribeRetryMs);
        }
      });
  }

  function judgeTimeline(session: string, follow: Follow, change: TimelineChanged) {
    if (follow.subscribing) {
      follow.held.push(change);
      return;
    }
    const { cursor } = follow;
    if (!cursor) return;
    if (change.epoch !== cursor.epoch) return followTimeline(session, follow);
    if (change.seq <= cursor.seq) return;
    if (change.previous !== cursor.seq) return followTimeline(session, follow);
    follow.cursor = { epoch: change.epoch, seq: change.seq };
    const items: TimelineItem[] = change.items.map(timelineItem);
    for (const item of items) deliver(follow, (listener) => listener.item(item));
  }

  function followAll() {
    for (const [session, follow] of follows) followTimeline(session, follow);
  }

  function stopFollowing(follow: Follow) {
    follow.generation++;
    follow.subscribing = false;
    follow.held = [];
    clearTimeout(follow.retryTimer);
  }

  function applyState(next: ServerState) {
    state = next;
    if (next.state === "connected") {
      if (next.connection !== connection) {
        connection = next.connection;
        live = false;
        tooOld = false;
        subscribe();
        followAll();
      }
    } else {
      connection = undefined;
      live = false;
      subscription++;
      subscribing = false;
      held = [];
      clearTimeout(retryTimer);
      for (const follow of follows.values()) stopFollowing(follow);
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
        const before = { projects, sessions };
        if (result.reset) {
          machines = new Map();
          projects = new Map();
          sessions = new Map();
        }
        const changed = apply(result.entities);
        cursor = { epoch: result.epoch, seq: result.seq };
        live = true;
        report(
          {
            ...changed,
            removedProjects: [...before.projects.keys()].filter((id) => !projects.has(id)),
            removedSessions: [...before.sessions.keys()].filter((id) => !sessions.has(id)),
          },
          data === undefined,
        );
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
      } else if (!connectionGone(outcome)) {
        retryTimer = setTimeout(subscribe, subscribeRetryMs);
      }
    });
  }

  /** Applies an event that follows on, ignores an old one, and subscribes again on a gap. */
  function judge(event: ServerEventMessage) {
    if (connection === undefined) return;
    if (event.kind === "event" && event.connection !== connection) return;
    if (event.kind === "event" && event.name === "timeline.changed") {
      const follow = follows.get(event.data.session);
      if (follow) judgeTimeline(event.data.session, follow, event.data);
      return;
    }
    if (event.kind === "invalid") followAll();
    if (tooOld) return;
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
    report({ ...changed, removedProjects: [], removedSessions: [] }, false);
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

  async function startSession({ project, agent, text }: StartRequest): Promise<StartOutcome> {
    const started = await call("sessions.start", { project, agent }, (result) => result.session.id);
    if (!started.ok) return { outcome: "not-started", failure: started.failure };
    const session = started.value;
    const sent = await call("sessions.send", { session, text }, () => undefined);
    return sent.ok
      ? { outcome: "started", session }
      : { outcome: "not-sent", session, failure: sent.failure };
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
      for (const follow of follows.values()) stopFollowing(follow);
      follows.clear();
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
    send: (session, text) => call("sessions.send", { session, text }, () => undefined),
    stop: (session) => call("sessions.stop", { session }, () => undefined),
    answer: () => Promise.reject(new Error(noRequestsYet)),
    fetchTimeline: async (session, before) => {
      const outcome = await server.request(
        "timeline.fetch",
        before === undefined ? { session } : { session, before },
      );
      if (outcome.outcome === "error") throw new Error(outcome.message);
      if (outcome.outcome === "failure") throw new Error(appFailures[outcome.reason]);
      return { items: outcome.result.items.map(timelineItem), hasOlder: outcome.result.older };
    },
    subscribeTimeline: (session, listener) => {
      let follow = follows.get(session);
      const entry = { ...listener };
      if (follow) follow.listeners.add(entry);
      else {
        follow = {
          listeners: new Set([entry]),
          cursor: undefined,
          generation: 0,
          subscribing: false,
          held: [],
          retryTimer: undefined,
        };
        follows.set(session, follow);
        followTimeline(session, follow);
      }
      const followed = follow;
      return () => {
        if (!followed.listeners.delete(entry) || followed.listeners.size > 0) return;
        follows.delete(session);
        stopFollowing(followed);
        if (connection !== undefined) void server.request("timeline.unsubscribe", { session });
      };
    },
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
    listAgents: () =>
      call("agents.list", {}, ({ agents }) =>
        agents.map(({ id, name, state, version, message }) => ({
          id,
          name,
          state: Object.hasOwn(agentStates, state) ? agentStates[state]! : "unknown",
          version,
          message,
        })),
      ),
    startSession,
  };
}

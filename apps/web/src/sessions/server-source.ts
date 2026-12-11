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
import { errorCode, settingsEntityId } from "@whaleshark/protocol";
import type {
  DesktopServer,
  RequestOutcome,
  ServerEventMessage,
  ServerState,
} from "../desktop/server";
import { requestClosedText, type Request, type SummaryKind } from "../requests/model";
import type { TimelineItem } from "../timeline/model";
import type {
  AgentState,
  ConnectionStatus,
  MachineSettings,
  SessionSource,
  SourceChange,
  SourceState,
  StartOutcome,
  StartRequest,
  TimelineListener,
} from "./data";
import { noCapabilities } from "./data";
import type { Project, Session, SessionState } from "./model";
import {
  alreadySentText,
  appFailures,
  checkName,
  checkPath,
  failed,
  failureTexts,
  ok,
  type Outcome,
} from "./project-actions";
import { requestDetails, timelineItem } from "./server-items";

/*
  The source the desktop app uses: the server of the chosen machine, reached through the
  desktop interface's `server` part. It subscribes to the directory on each connection, keeps it
  with a cursor across reconnects, and keeps what it holds while the connection is down. It
  keeps the machine, the projects and the sessions, and reports each change as whole entities.
  When the chosen machine changes it starts over, as after a reload.
*/

/** Why the session row actions fail: the server cannot do them yet. */
export const noSessionsYet = "The server has no sessions yet";

export const noSecretsYet = "The server cannot take a secret yet, so this cannot be answered here";

export const requestMissingText = "The details of this request could not be found.";

export const requestUnshowableText = "This request needs a newer version of the app.";

/** The most fetches of a request's details at once. */
export const maxDetailFetches = 4;

/**
  How long the main process waits for a call that reads an agent's models, which the server may
  take 30 seconds over, and for a switch of model, which may follow that listing with 10 seconds
  more.
*/
export const modelCallTimeoutMs = 60_000;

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

const summaryKinds: readonly string[] = ["approval", "question", "trust"];

const agentStates: Readonly<Record<string, AgentState>> = {
  ready: "ready",
  missing: "missing",
  outdated: "outdated",
  "signed-out": "signed-out",
  unknown: "unknown",
};

function sessionOf({ id, data }: SessionEntity): Session {
  const fields = {
    id,
    project: data.project,
    agent: data.agent,
    mode: data.mode ?? null,
    title: "",
    unread: false,
    pinnedAt: null,
    snoozedUntil: null,
    archivedAt: null,
    lastActivity: data.lastActivity,
    queue: data.queue ?? { count: 0, version: 0 },
    model: data.model ?? null,
    thinkingLevel: data.thinkingLevel ?? null,
    context: data.context ?? null,
  };
  if (data.state === "needs-you") {
    if (!data.request) return { ...fields, state: "working" };
    const { id: request, kind, at, seq } = data.request;
    const known = (summaryKinds.includes(kind) ? kind : "unknown") as SummaryKind;
    return { ...fields, state: "needs-you", request: { id: request, kind: known, at, seq } };
  }
  return {
    ...fields,
    state: Object.hasOwn(sessionStates, data.state) ? sessionStates[data.state]! : "idle",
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
  let state: ServerState = { state: "connecting", socket: "", machine: "local" };
  /** The machine of the newest state. A state of another machine starts the source over. */
  let machine: string | undefined;
  /** The connection the source subscribed on, while the state is connected. */
  let connection: number | undefined;
  let cursor: Cursor | undefined;
  let machines = new Map<string, MachineEntity>();
  let projects = new Map<string, Project>();
  let sessions = new Map<string, Session>();
  let settings: MachineSettings | null = null;
  const details = new Map<string, { request: string; result: Promise<Outcome<Request>> }>();
  let fetching = 0;
  const waiting: (() => void)[] = [];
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

  function apply(
    entities: readonly Entity[],
  ): Pick<SourceChange, "projects" | "sessions" | "settings"> {
    const changedProjects: Project[] = [];
    const changedSessions: Session[] = [];
    let changedSettings: MachineSettings | undefined;
    for (const entity of entities) {
      if (entity.kind === "machine") machines.set(entity.id, entity);
      else if (entity.kind === "project") {
        const { name, path } = entity.data;
        // Only the fields the UI knows are kept.
        if (typeof name !== "string" || typeof path !== "string") continue;
        const project = { id: entity.id, name, path, trust: entity.data.trust ?? null };
        const before = projects.get(project.id);
        projects.set(project.id, project);
        if (JSON.stringify(before) !== JSON.stringify(project)) changedProjects.push(project);
      } else if (entity.kind === "session") {
        const session = sessionOf(entity);
        const before = sessions.get(session.id);
        sessions.set(session.id, session);
        if (before?.request && before.request.id !== session.request?.id)
          details.delete(session.id);
        if (JSON.stringify(before) !== JSON.stringify(session)) changedSessions.push(session);
      } else if (entity.kind === "settings" && entity.id === settingsEntityId) {
        const { defaultPermissionMode, defaultProjectTrust } = entity.data;
        const next = { defaultPermissionMode, defaultProjectTrust };
        if (JSON.stringify(settings) !== JSON.stringify(next)) changedSettings = next;
        settings = next;
      }
    }
    return {
      projects: changedProjects,
      sessions: changedSessions,
      ...(changedSettings && { settings: changedSettings }),
    };
  }

  function report(change: SourceChange, first: boolean) {
    const empty =
      change.projects.length === 0 &&
      change.sessions.length === 0 &&
      change.settings === undefined &&
      change.removedProjects.length === 0 &&
      change.removedSessions.length === 0;
    if (!first && empty) return;
    data = { projects: [...projects.values()], sessions: [...sessions.values()], settings };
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

  /**
    Forgets everything the previous machine gave, as after a reload, and reports it removed. The
    source then holds no data until the new machine's directory arrives.
  */
  function startOver() {
    const before = { projects, sessions, settings };
    // The new machine's first connection may have the number of the old one's last.
    connection = undefined;
    cursor = undefined;
    machines = new Map();
    projects = new Map();
    sessions = new Map();
    settings = null;
    details.clear();
    for (const follow of follows.values()) {
      stopFollowing(follow);
      follow.cursor = undefined;
    }
    if (data === undefined) return;
    data = undefined;
    const change: SourceChange = {
      projects: [],
      sessions: [],
      ...(before.settings !== null && { settings: null }),
      removedProjects: [...before.projects.keys()],
      removedSessions: [...before.sessions.keys()],
    };
    for (const listener of dataListeners) listener(change);
  }

  function applyState(next: ServerState) {
    if (machine !== undefined && next.machine !== machine) startOver();
    machine = next.machine;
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
        const before = { projects, sessions, settings };
        if (result.reset) {
          machines = new Map();
          projects = new Map();
          sessions = new Map();
          settings = null;
          details.clear();
        }
        const changed = apply(result.entities);
        cursor = { epoch: result.epoch, seq: result.seq };
        live = true;
        report(
          {
            ...changed,
            ...(before.settings !== null && settings === null && { settings: null }),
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
    timeoutMs?: number,
  ): Promise<Outcome<T>> {
    const outcome = await server.request(
      method,
      params,
      timeoutMs === undefined ? undefined : { timeoutMs },
    );
    if (outcome.outcome === "result") return ok(value(outcome.result));
    if (outcome.outcome === "error") {
      return failed(
        outcome.code === "request_closed"
          ? requestClosedText
          : (failureTexts[outcome.code] ?? outcome.message),
        outcome.code,
      );
    }
    return failed(appFailures[outcome.reason]);
  }

  async function turn<T>(run: () => Promise<T>): Promise<T> {
    if (fetching >= maxDetailFetches) await new Promise<void>((resume) => waiting.push(resume));
    else fetching++;
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else fetching--;
    }
  }

  async function fetchDetails(session: string, seq: number, request: string) {
    const outcome = await turn(() =>
      server.request("timeline.fetch", { session, before: seq + 1 }),
    );
    if (outcome.outcome === "error") {
      return failed<Request>(
        outcome.code === "request_closed" ? requestClosedText : outcome.message,
        outcome.code,
      );
    }
    if (outcome.outcome === "failure") return failed<Request>(appFailures[outcome.reason]);
    const item = outcome.result.items.at(-1);
    if (item?.kind !== "request" || item.request !== request) {
      return failed<Request>(requestMissingText);
    }
    if (item.outcome !== "open") return failed<Request>(requestClosedText);
    const shown = requestDetails(item.details);
    return shown ? ok({ ...shown, id: request }) : failed<Request>(requestUnshowableText);
  }

  function requestDetailsOf(session: string, request: string): Promise<Outcome<Request>> {
    const summary = sessions.get(session)?.request;
    if (summary?.id !== request) return Promise.resolve(failed(requestClosedText));
    const held = details.get(session);
    if (held?.request === request) return held.result;
    const entry = {
      request,
      result: fetchDetails(session, summary.seq, request).then((outcome) => {
        if (!outcome.ok && details.get(session) === entry) details.delete(session);
        return outcome;
      }),
    };
    details.set(session, entry);
    return entry.result;
  }

  async function startSession({
    project,
    agent,
    text,
    mode,
    model,
    thinkingLevel,
  }: StartRequest): Promise<StartOutcome> {
    const started = await call(
      "sessions.start",
      {
        project,
        agent,
        ...(mode !== null && { mode }),
        ...(model !== null && { model }),
        ...(thinkingLevel !== null && { thinkingLevel }),
      },
      (result) => result.session.id,
      model === null ? undefined : modelCallTimeoutMs,
    );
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
    send: (session, text, delivery) =>
      call(
        "sessions.send",
        delivery === "start" ? { session, text } : { session, text, delivery },
        () => undefined,
      ),
    queue: (session) =>
      call("sessions.queue", { session }, ({ entries }) =>
        entries.map(({ id, kind, text, at }) => ({
          id,
          kind: kind === "steer" || kind === "follow-up" ? kind : "unknown",
          text,
          at,
        })),
      ),
    unqueue: async (session, entry) => {
      const outcome = await call("sessions.unqueue", { session, entry }, () => undefined);
      return !outcome.ok && outcome.failure.code === errorCode.notFound && sessions.has(session)
        ? failed(alreadySentText, errorCode.notFound)
        : outcome;
    },
    listModels: (agent) =>
      call(
        "agents.models",
        { agent },
        ({ models }) =>
          models.map(({ id, name, description, default: isDefault, thinkingLevels }) => ({
            id,
            name,
            description,
            isDefault,
            levels: thinkingLevels.map((level) => ({ id: level.id, name: level.name })),
          })),
        modelCallTimeoutMs,
      ),
    setModel: (session, model, thinkingLevel) =>
      call(
        "sessions.setModel",
        { session, model, thinkingLevel },
        () => undefined,
        modelCallTimeoutMs,
      ),
    compact: (session) => call("sessions.compact", { session }, () => undefined),
    stop: (session) => call("sessions.stop", { session }, () => undefined),
    answer: (session, request, answer) => {
      if (answer.kind === "secret") return Promise.resolve(failed(noSecretsYet));
      const given =
        answer.kind === "question"
          ? {
              kind: answer.kind,
              answers: answer.answers?.map((one) => ({ ...one, chosen: [...one.chosen] })) ?? null,
            }
          : answer;
      return call("sessions.answer", { session, request, answer: given }, () => undefined);
    },
    requestDetails: requestDetailsOf,
    setMode: (session, mode) => call("sessions.setMode", { session, mode }, () => undefined),
    setProjectTrust: (project, trust) =>
      call("projects.setTrust", { project, trust }, () => undefined),
    updateSettings: (change) => call("settings.update", change, () => undefined),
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
        const { id, name, path: real, trust } = result.project;
        return { id, name, path: real, trust: trust ?? null };
      });
    },
    renameProject: (id, name) => {
      const checked = checkName(name);
      if ("failure" in checked) return Promise.resolve({ ok: false, failure: checked.failure });
      return call("projects.rename", { id, name: checked.name }, () => undefined);
    },
    listAgents: () =>
      call("agents.list", {}, ({ agents }) =>
        agents.map(({ id, name, state, version, message, permissionModes, capabilities }) => ({
          id,
          name,
          state: Object.hasOwn(agentStates, state) ? agentStates[state]! : "unknown",
          version,
          message,
          modes: permissionModes ?? null,
          capabilities: capabilities
            ? {
                steer: capabilities.steer,
                models: capabilities.models,
                compact: capabilities.compact,
                contextUsage: capabilities.contextUsage,
              }
            : noCapabilities,
        })),
      ),
    startSession,
  };
}

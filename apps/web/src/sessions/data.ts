import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ServerState } from "../desktop/server";
import type { OfferedMode, PermissionMode, ProjectTrust } from "../permissions/modes";
import type { Answer, Request } from "../requests/model";
import type { TimelineItem, TimelinePage } from "../timeline/model";
import type { Project, Session } from "./model";
import type { Failure, FolderListing, ListFolderParams, Outcome } from "./project-actions";

/*
  The one data interface the UI reads projects, sessions and timelines through. A source fills
  it: the server source in the desktop app, and the mock source in a plain browser and in tests.
  The UI never changes its own copy of the data. After an action it shows what the source
  reports.
*/

export interface MachineSettings {
  /** An open string: a mode this app does not know is shown by its id. */
  defaultPermissionMode: string;
  defaultProjectTrust: ProjectTrust;
}

export type SettingsChange =
  | { defaultPermissionMode: PermissionMode; defaultProjectTrust?: ProjectTrust }
  | { defaultPermissionMode?: PermissionMode; defaultProjectTrust: ProjectTrust };

export interface SourceState {
  projects: readonly Project[];
  sessions: readonly Session[];
  /** Null while the source has none, as from an older server. */
  settings: MachineSettings | null;
}

/** A change, as whole entities. */
export interface SourceChange {
  /** Projects added or changed. */
  projects: readonly Project[];
  /** Sessions added or changed. */
  sessions: readonly Session[];
  removedProjects: readonly string[];
  removedSessions: readonly string[];
  /** The settings, when they changed. Null when the source no longer has any. */
  settings?: MachineSettings | null;
}

/** Where the data comes from, and the state of its connection. */
export type ConnectionStatus =
  /** Sample data, with no server: the mock source. */
  | { source: "sample" }
  | {
      source: "server";
      /** The state the main process reports. */
      state: ServerState;
      /** The machine's name, once the directory has given it. */
      machine: string | null;
      /** True while a subscription has replied on the current connection. */
      live: boolean;
      /** The server on the current connection does not know the directory. */
      tooOld: boolean;
    };

export interface TimelineListener {
  item: (item: TimelineItem) => void;
  /** Everything held before is stale: start over from this page, the newest. */
  reload: (page: TimelinePage) => void;
}

/** `unknown` stands for any state this app does not know. Only `ready` can run. */
export type AgentState = "ready" | "missing" | "outdated" | "signed-out" | "unknown";

/** What an agent can do beyond what every agent does. */
export interface AgentCapabilities {
  /** It can take a message during a turn. */
  steer: boolean;
  /** It offers a choice of model. */
  models: boolean;
  /** It can compact its conversation on request. */
  compact: boolean;
  /** It reports how full its context is. */
  contextUsage: boolean;
}

export const noCapabilities: AgentCapabilities = {
  steer: false,
  models: false,
  compact: false,
  contextUsage: false,
};

export interface Agent {
  id: string;
  name: string;
  state: AgentState;
  version: string | null;
  /** For any state but `ready`, what is wrong and what the user can do. */
  message: string | null;
  /** The modes it offers now, in ladder order. Null when the source does not say. */
  modes: readonly OfferedMode[] | null;
  /** All false when the source does not say. */
  capabilities: AgentCapabilities;
}

/**
  How a send is delivered. With no turn running, each starts one. While a turn runs, `start`
  fails as busy, `steer` hands the message to the running turn, and `queue` adds a follow-up.
*/
export type Delivery = "start" | "steer" | "queue";

/**
  An entry of a session's queue. A `steer` entry was handed to the running turn and not yet
  taken; a `follow-up` waits for a turn to end. `unknown` is a kind this app does not know.
*/
export interface QueueEntry {
  id: string;
  kind: "steer" | "follow-up" | "unknown";
  text: string;
  /** When the user sent it, in milliseconds since the epoch. */
  at: number;
}

export interface ThinkingLevel {
  id: string;
  name: string;
}

export interface Model {
  id: string;
  name: string;
  description: string | null;
  /** Whether the agent runs it when no model is chosen. */
  isDefault: boolean;
  /** From the least thinking to the most. */
  levels: readonly ThinkingLevel[];
}

export interface StartRequest {
  project: string;
  agent: string;
  /** The first message, already trimmed. */
  text: string;
  /** Null to let the source choose, as for an agent that offers no modes. */
  mode: PermissionMode | null;
  /** Null for the agent's default. */
  model: string | null;
  /** Null for the model's default. Always null when `model` is. */
  thinkingLevel: string | null;
}

/**
  How a start ended. `not-started` created no session. `not-sent` created the session but its
  first message was not sent.
*/
export type StartOutcome =
  | { outcome: "started"; session: string }
  | { outcome: "not-started"; failure: Failure }
  | { outcome: "not-sent"; session: string; failure: Failure };

export interface SessionSource {
  /** The current projects and sessions, or undefined while the source has delivered nothing. */
  getState: () => SourceState | undefined;
  /** Calls the listener after each change. Returns an unsubscribe. */
  subscribe: (listener: (change: SourceChange) => void) => () => void;
  /** The state of the connection behind the data. */
  getConnection: () => ConnectionStatus;
  /** Calls the listener after each change of the connection's state. Returns an unsubscribe. */
  subscribeConnection: (listener: () => void) => () => void;
  /** Asks for a connection attempt now. */
  retryConnection: () => void;

  pin: (id: string) => Promise<void>;
  unpin: (id: string) => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
  /** Hides the session until the time, in milliseconds since the epoch. */
  snooze: (id: string, until: number) => Promise<void>;
  wake: (id: string) => Promise<void>;
  archive: (id: string) => Promise<void>;
  unarchive: (id: string) => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markUnread: (id: string) => Promise<void>;

  /** Sends the user's message to the session's agent, delivered as `delivery` says. */
  send: (session: string, text: string, delivery: Delivery) => Promise<Outcome<void>>;
  /** The session's queue, oldest first. */
  queue: (session: string) => Promise<Outcome<readonly QueueEntry[]>>;
  /** Removes a follow-up from the session's queue. */
  unqueue: (session: string, entry: string) => Promise<Outcome<void>>;
  /** The agent's models, in the agent's order. */
  listModels: (agent: string) => Promise<Outcome<readonly Model[]>>;
  /**
    Switches the session's model and thinking level together. Resolves once the source has
    switched; the new values reach the UI through a change.
  */
  setModel: (session: string, model: string | null, level: string | null) => Promise<Outcome<void>>;
  /** Starts a turn that compacts the session's conversation. Resolves once it has started. */
  compact: (session: string) => Promise<Outcome<void>>;
  /** Stops the reply that is running. The mock source ignores it unless one is running. */
  stop: (session: string) => Promise<Outcome<void>>;
  /**
    Answers one of the session's open requests. Only a person answers a request, so only the UI
    calls this, on the user's action. Fails with `requestClosedText` for a request that is no
    longer open. The closed request reaches the UI through a change.
  */
  answer: (session: string, request: string, answer: Answer) => Promise<Outcome<void>>;
  /** An open request of the session with its details. Fails when it is missing or closed. */
  requestDetails: (session: string, request: string) => Promise<Outcome<Request>>;
  /** Switches the session's permission mode. The new mode reaches the UI through a change. */
  setMode: (session: string, mode: PermissionMode) => Promise<Outcome<void>>;

  /**
    A page of a session's timeline: the newest items placed before `before`, or the newest of
    all when it is missing. The fetch is the truth.
  */
  fetchTimeline: (session: string, before?: number) => Promise<TimelinePage>;
  /**
    Calls the listener with every version of an item written to the session's timeline after
    the subscription began, as whole items, in `rev` order, or with a reload when what came
    before can no longer be continued. Returns an unsubscribe. A source that talks to a server
    fills any gap itself. The mock source never reloads.
  */
  subscribeTimeline: (session: string, listener: TimelineListener) => () => void;

  /*
    The project actions. None changes the source's projects itself: a new or renamed project
    reaches the UI through a change, as every change does.
  */
  /** Lists the folders inside a folder of the server's machine, for the folder browser. */
  listFolder: (params: ListFolderParams) => Promise<Outcome<FolderListing>>;
  /** Adds a folder as a project. */
  addProject: (path: string) => Promise<Outcome<Project>>;
  /** Changes a project's name. */
  renameProject: (id: string, name: string) => Promise<Outcome<void>>;
  setProjectTrust: (id: string, trust: ProjectTrust) => Promise<Outcome<void>>;

  /** Changes the machine's default settings. The new values reach the UI through a change. */
  updateSettings: (change: SettingsChange) => Promise<Outcome<void>>;

  /*
    The session start actions. Neither changes the source's sessions itself: the new session
    reaches the UI through a change, as every change does.
  */
  listAgents: () => Promise<Outcome<readonly Agent[]>>;
  startSession: (request: StartRequest) => Promise<StartOutcome>;
}

const SourceContext = createContext<SessionSource | null>(null);

export function SourceProvider({
  source,
  children,
}: {
  source: SessionSource;
  children: ReactNode;
}) {
  return createElement(SourceContext.Provider, { value: source }, children);
}

export function useSource(): SessionSource {
  const source = useContext(SourceContext);
  if (!source) throw new Error("No session source");
  return source;
}

/** The source's current state. Undefined while it has delivered nothing. */
export function useSourceState(): SourceState | undefined {
  const source = useSource();
  return useSyncExternalStore(source.subscribe, source.getState, source.getState);
}

/** The state of the connection behind the source's data. */
export function useConnection(): ConnectionStatus {
  const source = useSource();
  return useSyncExternalStore(
    source.subscribeConnection,
    source.getConnection,
    source.getConnection,
  );
}

/** A project's name, or "Unknown project" when the source does not list it. */
export function projectName(state: SourceState | undefined, id: string): string {
  return state?.projects.find((project) => project.id === id)?.name ?? "Unknown project";
}

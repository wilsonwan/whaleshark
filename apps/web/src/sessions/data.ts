import { defaultMachine } from "./default-machine";
import type { Playback } from "../media";
import { WatchProvider } from "./watch-actions";
import type { Directory, Dispatch, Target } from "../mcp/source";
import type { CloneInput, CloneSnapshot } from "./clones";
import type {
  ComparisonRequest,
  ComparisonResult,
  WindowsShell,
  WindowsShells,
  PullSource,
  QuoteLink,
  ChangedEntries,
  ModelsRefresh,
  AcpChange,
  AcpResult,
  Agent as ProtocolAgent,
  ArchiveAfterMerge,
  BranchNamingChoice,
  GitTextStyle,
  KnownEvent,
  ListedRepository,
  MachineIcon,
  NewSessionAgent,
  TitleApi,
  TitleWriter,
  ShortTextWriter,
  AgentDetails,
  AgentPreferences,
  OnlyModels,
  AgentVariable,
  Notification,
  PriceRow,
  ModelAlias,
  SettingsScope,
  EventData,
  Params,
  Result,
  SetupRun,
  Attachment,
  Page,
  FilesFindResult,
  FolderMark,
  GitFolders,
  GitTarget,
  CopilotAgents,
  ContextTier,
  SessionsCommandsResult,
  SkillsListResult,
  SkillsReadResult,
  KeptWorktrees,
  ProjectRemoval,
  ProjectRepository,
  SessionPort,
  SideChat,
  SideChatSummary,
  LostFiles,
  SessionPoint,
  UsageSource,
} from "@whaleshark/protocol";
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ServerState } from "../desktop/server";
import type { OfferedMode, PermissionMode, ProjectTrust } from "../permissions";
import type { Answer, Request } from "../requests/model";
import type { EditsPage, TimelineItem, TimelinePage } from "../timeline/model";
import type { SearchInside } from "./conversation-search";
import type { MadeProject, Project, Session } from "./model";
import type { Failure, FolderListing, ListFolderParams, Outcome } from "./project-actions";

export interface MachineSettings {
  agentSettingsAccess?: "default" | "widened";
  agentAnswerScope?: "started" | "any";
  subagentFailures?: number;
  subagentsRunning?: number;
  subagentDepth?: number;
  /** An open string: a mode this app does not know is shown by its id. */
  defaultPermissionMode: string;
  defaultProjectTrust: ProjectTrust;
  newSessionAgent?: NewSessionAgent | null;
  titleWriter?: TitleWriter | null;
  gitTextWriter?: ShortTextWriter | null;
  dictationWriter?: ShortTextWriter | null;
  titleInstructions?: string;
  titleApi?: TitleApi | null;
  titleKeySet?: boolean;
  worktreeFolder?: string | null;
  projectsFolder?: string | null;
  branchPrefix?: string;
  branchNaming?: BranchNamingChoice;
  branchInstructions?: string;
  gitTextStyle?: GitTextStyle;
  gitTextRules?: string;
  pullRequestTemplate?: boolean;
  dropAgentCredit?: boolean;
  gitAutoPull?: boolean;
  /** Absent or empty while the machine goes by its host name. */
  displayName?: string;
  displayIcon?: string;
  worktreeIdleDays?: number;
  prepareWorktrees?: boolean;
  worktreeSweep?: boolean;
  updateByItself?: boolean;
  updateAgents?: boolean;
  checkAgentUpdates?: boolean;
  priceOverrides?: PriceRow[];
  modelAliases?: ModelAlias[];
  continueAfterLimit?: boolean;
  snoozeUntilLimit?: boolean;
  windowsShell?: WindowsShell;
  windowsShells?: WindowsShells;
  agentBrowserAccess?: boolean;
  allowPortForwardStreams?: boolean;
  discoverSessionPorts?: boolean;
  agentPreferences?: AgentPreferences;
  /** Absent from a server that cannot limit an agent to some models. */
  onlyModels?: OnlyModels;
  /** Absent from an older server, which must never be sent it. */
  agentDetails?: AgentDetails;
  quickReplies?: Record<string, boolean>;
  /** Whether usage outside Whaleshark may be read, by agent. Absent from an older server. */
  usageSources?: Record<string, boolean>;
  promptSuggestions?: boolean;
  archiveAfterMerge?: ArchiveAfterMerge;
  archiveInactive?: boolean;
  archiveIdleDays?: number;
  archiveKeepPullRequests?: boolean;
  archiveOnClose?: boolean;
  keepAwake?: boolean;
  keepRecord?: boolean;
  /**
    The settings that follow the person and have a value for this computer only. Absent from an older
    server, whose settings do not follow.
  */
  onlyHere?: string[];
}

export type Bases = Result<"worktrees.bases">;
export type Base = Bases["default"];
export type WorktreeDefaults = Bases["defaults"];
export type MoveResult = Omit<Result<"sessions.moveToWorktree">, "session"> & { session: Session };
export type WorktreeDetails = Result<"sessions.worktree">;
type SetupResult = Promise<Outcome<Result<"sessions.worktreeSetup">["setup"]>>;
export type WorktreeCheck = Result<"worktrees.check">;
export type CleanupPlan = Result<"worktrees.cleanupPlan"> & {
  names?: ReadonlyMap<string, Pick<Session, "title" | "project">>;
};
export type CleanupResult = Result<"worktrees.cleanUp">["results"][number];
export type Copied = NonNullable<Result<"sessions.start">["copied"]>;

export type SettingsChange = {
  /** Whom a setting that follows the person is changed for. The server decides without it. */
  scope?: SettingsScope;
  /** The entries of its lists that it changes or removes, where it does not replace them whole. */
  changed?: ChangedEntries;
} & (
  | { priceOverrides: PriceRow[]; modelAliases?: ModelAlias[] }
  | { modelAliases: ModelAlias[] }
  | { agentSettingsAccess: "default" | "widened" }
  | { agentAnswerScope: "started" | "any" }
  | { subagentFailures: number }
  | { subagentsRunning: number }
  | { subagentDepth: number }
  | { continueAfterLimit: boolean }
  | { snoozeUntilLimit: boolean }
  | { quickReplies: Record<string, boolean> }
  | { usageSources: Record<string, boolean> }
  | { promptSuggestions: boolean }
  | { archiveAfterMerge: ArchiveAfterMerge }
  | Params<"sessions.previewArchive">
  | { archiveInactive: false }
  | { archiveOnClose: boolean }
  | { keepAwake: boolean }
  | { keepRecord: boolean }
  | { windowsShell: WindowsShell }
  | { agentBrowserAccess: boolean }
  | { allowPortForwardStreams: boolean }
  | { discoverSessionPorts: boolean }
  | { worktreeIdleDays: number }
  | { prepareWorktrees: boolean }
  | { worktreeSweep: boolean }
  | { updateByItself: boolean }
  | { updateAgents: boolean }
  | { checkAgentUpdates: boolean }
  | { newSessionAgent: NewSessionAgent | null }
  | { titleWriter: TitleWriter | null }
  | { gitTextWriter: ShortTextWriter | null }
  | { dictationWriter: ShortTextWriter | null }
  | { titleInstructions: string }
  | { titleApi: TitleApi | null }
  | { agentPreferences: AgentPreferences; onlyModels?: OnlyModels; agentDetails?: AgentDetails }
  | { agentDetails: AgentDetails }
  | { worktreeFolder: string | null }
  | { projectsFolder: string | null }
  | { branchPrefix: string }
  | { branchNaming: BranchNamingChoice }
  | { branchInstructions: string }
  | { gitTextStyle: GitTextStyle }
  | { gitTextRules: string }
  | { pullRequestTemplate: boolean }
  | { dropAgentCredit: boolean }
  | { gitAutoPull: boolean }
  | { displayName: string; displayIcon?: MachineIcon | "" }
  | { defaultPermissionMode: PermissionMode; defaultProjectTrust?: ProjectTrust }
  | { defaultPermissionMode?: PermissionMode; defaultProjectTrust: ProjectTrust }
);

export interface ArchivedList {
  next?: import("./archived").ArchivedPlace | null;
  incomplete?: readonly string[];
  searchFailure?: string;
  searchRevision?: number;
  /** Newest archived first: the pages loaded since the last reset, with no gap between them. */
  sessions: readonly Session[];
  /** Whether a page has been loaded since the last reset. */
  loaded: boolean;
  more: boolean;
  /** Whether more may follow but the list is at its most, so no more are loaded. */
  full: boolean;
  loading: boolean;
  /** Why the last load failed, until the next load starts. */
  failure: Failure | null;
}

export const noArchived: ArchivedList = {
  sessions: [],
  loaded: false,
  more: true,
  full: false,
  loading: false,
  failure: null,
};

export interface SourceMachine {
  mcp?: Directory;
  id: string;
  /** The id its server gave itself. Absent until it was connected once. */
  serverId?: string;
  name: string;
  /** The last icon its server gave. */
  icon?: MachineIcon;
  kind: "local" | "ssh";
  active: boolean;
  connection: ConnectionStatus;
  settings: MachineSettings | null;
  archivedCount: number | null;
}

export interface SourceState {
  mcp?: Directory;
  machines: readonly SourceMachine[];
  filter?: string | null;
  projects: readonly Project[];
  /** Every session that is not archived, and the archived sessions the source holds. */
  sessions: readonly Session[];
  /** Null while the source has none, as from an older server. */
  settings: MachineSettings | null;
  /** How many archived sessions there are. Null while it is unknown, as from an older server. */
  archivedCount: number | null;
  archived: ArchivedList;
}

/** A change, as whole entities. */
export interface SourceChange {
  mcp?: Directory | null;
  machines?: readonly SourceMachine[];
  retired?: readonly string[];
  /** Projects added or changed. */
  projects: readonly Project[];
  /** Sessions added or changed. */
  sessions: readonly Session[];
  removedProjects: readonly string[];
  /**
   * The projects among removedProjects that their server removed. The others left for another
   * reason, such as a lost link or a retired machine.
   */
  removedOnServer?: readonly string[];
  /** Sessions the server confirmed are gone, excluding archive cache evictions. */
  deletedSessions?: readonly string[];
  /** Sessions the source no longer holds, or a session it started and can no longer find. */
  removedSessions: readonly string[];
  /** The settings, when they changed. Null when the source no longer has any. */
  settings?: MachineSettings | null;
  archivedCount?: number | null;
  archived?: ArchivedList;
}

export type RowAction =
  | "pin"
  | "unpin"
  | "keep in the list"
  | "take out of the list"
  | "change automatic archive for"
  | "rename"
  | "suggest a new name for"
  | "snooze"
  | "wake"
  | "go on"
  | "archive"
  | "delete"
  | "unarchive"
  | "mark as read"
  | "mark as unread";

export type ConnectionStatus =
  | { source: "sample" }
  | {
      source: "server";
      state: ServerState;
      /** Features of this computer before the connection dropped. */
      lastFeatures?: readonly string[];
      /** The machine's name, once the directory has given it. */
      machine: string | null;
      /** Absent until the directory has given it, and from a server too old to be renamed. */
      hostName?: string;
      /** The icon chosen on the server, and empty while none is. Absent as `hostName` is. */
      icon?: string;
      detectedIcon?: string;
      /** What was in the way when the server last tried to keep its computer awake. */
      awakeProblem?: string;
      /** True while a subscription has replied on the current connection. */
      live: boolean;
      syncFailed?: boolean;
      /** The server on the current connection does not know the directory. */
      tooOld: boolean;
    };

export interface TimelineListener {
  quickReply?: (reply: EventData<"quickReplies.changed">) => void;
  item: (item: TimelineItem) => void;
  /**
    Called at most once, before the subscribe returns, with the end of the conversation when the
    source still holds it. It may be behind: what was written since comes as items, or a reload.
  */
  held?: (page: TimelinePage) => void;
  /** Confirms the held page is current, even when there were no new items. */
  caughtUp?: () => void;
  /** Everything held before is stale: start over from this page, the newest. */
  reload: (page: TimelinePage) => void;
}

/** What to do with the files when a conversation goes back: bring them back when neither is set. */
export interface FilesGoingBack {
  keepFiles?: true;
  confirmed?: string;
}

/** `unknown` stands for any state this app does not know. Only `ready` can run. */
export type AgentState = "ready" | "missing" | "outdated" | "signed-out" | "unknown";

export interface AgentCapabilities {
  relayedServers: boolean;
  steer: boolean;
  models: boolean;
  compact: boolean;
  contextUsage: boolean;
  commands: boolean;
  images: boolean;
  files: boolean;
  /** Recordings with every model. A model of the agent may take them where this is false. */
  audio: boolean;
  limits: boolean;
  limitStop: boolean;
  spendReset: boolean;
  subagents: boolean;
  stopSubagent: boolean;
  sideChat: boolean;
}

export const noCapabilities: AgentCapabilities = {
  relayedServers: false,
  steer: false,
  models: false,
  compact: false,
  contextUsage: false,
  commands: false,
  images: false,
  files: false,
  audio: false,
  limits: false,
  limitStop: false,
  spendReset: false,
  subagents: false,
  stopSubagent: false,
  sideChat: false,
};

export type SetupEvent = Extract<
  KnownEvent,
  {
    name:
      | "agents.modelsChanged"
      | "agents.setupChanged"
      | "agents.setupOutput"
      | "agents.setupStep";
  }
>;
export type SetupSnapshot = Result<"agents.setupRuns">["runs"];
type Scope = [] | [machine: string];
export interface SetupSource<T extends Scope = []> {
  setupProviders: (
    ...args: [...T, params: Params<"agents.setupProviders">]
  ) => Promise<Outcome<Result<"agents.setupProviders">["providers"]>>;
  setupStart: (...args: [...T, params: Params<"agents.setupStart">]) => Promise<Outcome<SetupRun>>;
  setupInput: (...args: [...T, params: Params<"agents.setupInput">]) => Promise<Outcome<void>>;
  setupStop: (...args: [...T, params: Params<"agents.setupStop">]) => Promise<Outcome<void>>;
  /** Called on receipt of the snapshot, before the source resolves the returned promise. */
  setupRuns: (
    ...args: [...T, receive?: (runs: SetupSnapshot) => void]
  ) => Promise<Outcome<SetupSnapshot>>;
  subscribeSetup: (...args: [...T, listener: (event: SetupEvent) => void]) => () => void;
}

/** GitHub's own sign-in with a one-time code, on the source's computer. */
export interface ForgeSignInSource {
  /** The account as the server knows it, or as GitHub says with `refresh`. */
  account: (refresh: boolean) => Promise<Outcome<Result<"forge.account">>>;
  /** Gives the id of the run, which `subscribe` then tells about. */
  start: (params: Params<"forge.signIn">) => Promise<Outcome<string>>;
  stop: (params: Params<"forge.signInStop">) => Promise<Outcome<void>>;
  subscribe: (listener: (event: EventData<"forge.signInChanged">) => void) => () => void;
}

export interface Agent {
  release?: ProtocolAgent["release"];
  acp?: ProtocolAgent["acp"];
  canWriteTitles?: boolean;
  tools?: boolean;
  setup?: ProtocolAgent["setup"];
  id: string;
  /** The person's own name for it, when there is one. */
  name: string;
  /** The name without the person's choice. Absent while they are the same. */
  usualName?: string;
  state: AgentState;
  /** Only for `ready`: whether anyone is signed in is not known. */
  signInUnknown?: boolean;
  version: string | null;
  /** For any state but `ready`, what is wrong and what the user can do. */
  message: string | null;
  /** The modes it offers now, in ladder order. Null when the source does not say. */
  modes: readonly OfferedMode[] | null;
  /** All false when the source does not say. */
  capabilities: AgentCapabilities;
}

/**
  With no turn running, each starts one. While a turn runs, `start` fails as busy, `steer` hands
  the message to the running turn, and `queue` adds a follow-up.
*/
export type Delivery = "start" | "steer" | "queue";

/**
  An entry of a session's queue. A `steer` entry was handed to the running turn and not yet
  taken; a `follow-up` waits for a turn to end. `unknown` is a kind this app does not know.
*/
export interface QueueEntry {
  held?: boolean;
  reused?: readonly string[];
  revision?: number;
  id: string;
  from?: { session: string };
  kind: "steer" | "follow-up" | "unknown";
  text: string;
  attachments?: readonly Attachment[];
  /** When the user sent it, in milliseconds since the epoch. */
  at: number;
}

export interface ThinkingLevel {
  id: string;
  name: string;
}

export interface Model {
  contextTiers?: ContextTier[];
  defaultContextTier?: string;
  retirementDate?: string;
  retentionNote?: string;
  id: string;
  name: string;
  description: string | null;
  provider?: string;
  isDefault: boolean;
  defaultLevel?: string;
  fast?: boolean;
  /** It takes recordings. */
  audio?: boolean;
  /** A person added it by id on this connection. */
  added?: boolean;
  /** From the least thinking to the most. */
  levels: readonly ThinkingLevel[];
}

export interface StartRequest {
  contextTier?: string;
  copilotAgent?: string;
  secrets?: { name: string; value: string }[];
  acpOptions?: import("@whaleshark/protocol").AcpSelection;
  ultracode?: boolean;
  fast?: boolean;
  worktree?: { base: Base; branch?: string; preparation?: string };
  project: string;
  agent: string;
  /** The first message, already trimmed. */
  text: string;
  /** The first message's own key, as in `SessionSource.send`. */
  key?: string;
  attachments?: string[];
  /** Null to let the source choose, as for an agent that offers no modes. */
  mode: PermissionMode | null;
  /** Null for the agent's default. */
  model: string | null;
  /** Null for the model's default. Always null when `model` is. */
  thinkingLevel: string | null;
  /** The forge issue or pull request the session starts from. */
  from?: { kind: "issue" | "pullRequest"; number: number; source?: PullSource };
}

/**
  `not-started` created no session. `not-sent` created the session but its first message was not
  sent.
*/
export type StartOutcome =
  | { outcome: "started"; session: string; copied?: Copied }
  | { outcome: "not-started"; failure: Failure }
  | { outcome: "not-sent"; session: string; copied?: Copied; failure: Failure; keyed?: true };

export type LinkMethod =
  | "links.list"
  | "links.refresh"
  | "links.get"
  | "links.add"
  | "links.remove";

/** A picture the person sent, or one that a reply or notice names, in the message `item`. */
export interface MessagePicture {
  /** `file` is one of the session's folder. */
  kind: "sent" | "reply" | "file" | "proof";
  /** The message that holds it, or the version of the file that was read. */
  item: string;
  /**
   * The id of the attachment sent, the address as the Markdown of the reply gives it, a path, or
   * which picture of a proof.
   */
  id: string;
}

export type MediaSource = Params<"media.read">["source"];
export interface MediaPart {
  bytes: Uint8Array<ArrayBuffer>;
  /** Of the whole file, in bytes. */
  size: number;
  version: string;
}

export type ProjectChoices = Omit<Params<"projects.setChoices">, "project">;

export interface IconChoice {
  path: string;
  url: string;
}

export interface SessionSource<T extends Scope = []> extends SetupSource<T> {
  forge: (project: string, session?: string) => import("../forge/source").RoutedForge;
  /** Null while the server cannot sign in to GitHub, as when it is older or not connected. */
  forgeSignIn: (...args: T) => ForgeSignInSource | null;
  webhooks?: import("../webhooks").Webhooks;
  schedules?: import("../schedules/source").Schedules;
  missions?: import("./mission-store").Missions;
  /** Absent from a source whose favorite models stay in the browser. */
  favorites?: import("../new-session/favorites").Favorites;
  changeMcp?: Dispatch;
  scanMcp?: (target: Target) => Promise<Outcome<Result<"mcp.scanImports">>>;
  importMcp?: (target: Target, found: string[]) => Promise<Outcome<Result<"mcp.importServers">>>;
  mcpApp?: (params: Params<"mcp.app">) => Promise<Outcome<Result<"mcp.app">>>;
  repoMcp?: (target: Target, project: string) => Promise<Outcome<Result<"mcp.repoFiles">>>;
  currentMcp?: (target: Target, project?: string) => boolean;
  watch: (params: Params<"pullRequests.watch">) => Promise<Outcome<Result<"pullRequests.watch">>>;
  /** For a session that has `links`. */
  links: <M extends LinkMethod>(method: M, params: Params<M>) => Promise<Outcome<Result<M>>>;
  reloadDirectory?: () => void;
  canSignInMcp?: boolean;
  forMachine?: (id: string) => SessionSource;
  machineId?: string;
  routeKey?: string;
  /** Read the owning machine before an action, without publishing the next merged frame. */
  readOwner?: (
    connection: ConnectionStatus,
  ) => Pick<SourceState, "sessions" | "settings" | "projects" | "archived"> | undefined;
  close?: () => void;
  getClones: (...args: T) => CloneSnapshot;
  subscribeClones: (...args: [...T, listener: () => void]) => () => void;
  retryClones: (...args: T) => void;
  startClone: (...args: [...T, input: CloneInput]) => Promise<Outcome<string>>;
  cancelClone: (...args: [...T, id: string]) => Promise<Outcome<void>>;
  dismissClone: (...args: [...T, id: string]) => void;

  startGit: (target: GitTarget) => Promise<Outcome<void>>;
  prepareWorktree: (project: string, base: Base, preparation: string) => Promise<Outcome<boolean>>;
  releaseWorktree: (project: string, preparation: string) => Promise<Outcome<void>>;
  listBases: (project: string) => Promise<Outcome<Bases>>;
  setWorktreeSettings: (
    project: string,
    change: Omit<Params<"projects.setWorktreeSettings">, "project">,
  ) => Promise<Outcome<void>>;
  moveToWorktree: (session: string, branch?: string) => Promise<Outcome<MoveResult>>;
  worktreeDetails: (session: string) => Promise<Outcome<WorktreeDetails>>;
  cleanupSetup: (session: string) => Promise<Outcome<Result<"sessions.worktreeSetup">>>;
  setupAfterCleanup: (session: string, cacheCleanup: string) => SetupResult;
  cleanCaches: (
    ...args: [...T, selection: Params<"worktrees.cleanCaches">]
  ) => Promise<Outcome<Result<"worktrees.cleanCaches">>>;
  worktreeSetup: (session: string) => SetupResult;
  retryWorktreeSetup: (session: string, attempt: string) => SetupResult;
  cancelWorktreeSetup: (session: string, attempt: string) => SetupResult;
  readTerminal: (session: string, terminal: string) => Promise<Outcome<string[]>>;
  listFolderApprovals: (
    ...args: T
  ) => Promise<Outcome<Result<"folderApprovals.list">["approvals"]>>;
  revokeFolderApprovals: (...args: [...T, ids: string[]]) => Promise<Outcome<void>>;
  cleanupPlan: (...args: [...T, signal?: AbortSignal]) => Promise<Outcome<CleanupPlan>>;
  cleanUp: (
    ...args: [...T, selection: Params<"worktrees.cleanUp">]
  ) => Promise<Outcome<Result<"worktrees.cleanUp">>>;
  checkWorktree: (session: string) => Promise<Outcome<WorktreeCheck>>;
  removeWorktree: (
    session: string,
    fingerprint: string,
    deleteUnpushedBranch: boolean,
  ) => Promise<Outcome<Result<"worktrees.remove">>>;
  /** The current projects and sessions, or undefined while the source has delivered nothing. */
  getState: () => SourceState | undefined;
  /** Calls the listener after each change. Returns an unsubscribe. */
  subscribe: (listener: (change: SourceChange) => void) => () => void;
  /** A mark, a picture as a `data:` URL, or null for the folder's letter. */
  projectIcon: (project: string) => FolderMark | string | null;
  /** Keeps the icon current while it is shown, and calls the listener after each change. */
  watchProjectIcon: (project: string, listener: () => void) => () => void;
  getConnection: () => ConnectionStatus;
  /** Calls the listener after each change of the connection's state. Returns an unsubscribe. */
  subscribeConnection: (listener: () => void) => () => void;
  subscribeNotifications(
    listener: (notification: Notification, first: boolean) => void,
  ): () => void;
  retryConnection: (...args: T) => void;

  /*
    None changes the source's sessions itself: the change reaches the UI
    through a change, as every change does.
  */
  /** Puts a session of an automation among the person's sessions, or takes it out again. */
  keep: (id: string, kept: boolean) => Promise<Outcome<void>>;
  reportUnsent?: (device: string, sessions: string[]) => Promise<Outcome<void>>;
  pin: (id: string, restore?: number) => Promise<Outcome<void>>;
  setAutoArchive: (id: string, neverAutoArchive: boolean) => Promise<Outcome<void>>;
  previewArchive: (
    ...args: [...T, proposal: Params<"sessions.previewArchive">]
  ) => Promise<Outcome<number>>;
  unpin: (id: string) => Promise<Outcome<void>>;
  canWriteTitles?: (agent: string) => boolean;
  suggestName: (id: string, title: string) => Promise<Outcome<string>>;
  /** Fails with `titleRule` for a title the server would refuse, without asking it. */
  rename: (id: string, title: string, expected?: string) => Promise<Outcome<void>>;
  /** Hides the session until the time, in milliseconds since the epoch. */
  snooze: (id: string, until: number, expected?: number | null) => Promise<Outcome<void>>;
  wake: (id: string, expected?: number) => Promise<Outcome<void>>;
  /** Continues the session by itself once its usage limit resets, or takes that back. */
  goOn: (id: string, on: boolean) => Promise<Outcome<void>>;
  archive: (id: string) => Promise<Outcome<void>>;
  inspectMove: (session: string) => Promise<Outcome<Result<"sessions.inspectMove">>>;
  expectMove: (
    params: Params<"sessions.expectMove">,
  ) => Promise<Outcome<Result<"sessions.expectMove">>>;
  decideMove: (params: Params<"sessions.decideMove">) => Promise<Outcome<void>>;
  startMove: (params: Params<"sessions.startMove">) => Promise<Outcome<void>>;
  stopMove: (session: string) => Promise<Outcome<void>>;
  reclaimMove: (session: string) => Promise<Outcome<void>>;
  privateFiles: (id: string) => Promise<Outcome<Result<"sessions.privateFiles">>>;
  /** `removeWorktree` is the fingerprint that `privateFiles` gave for the session's worktree. */
  deleteSession: (
    id: string,
    deleteFiles?: true,
    removeWorktree?: string,
  ) => Promise<Outcome<Result<"sessions.delete">>>;
  unarchive: (id: string) => Promise<Outcome<void>>;
  /** With an expected revision, clears only that mark on servers with checked-reads. */
  markRead: (id: string, expected?: number) => Promise<Outcome<void>>;
  markUnread: (id: string) => Promise<Outcome<void>>;
  /**
    Marks the session read as far as this window has shown its timeline. Succeeds and does
    nothing while no timeline listener follows the session. A mark the user made stays.
  */
  markSeen: (id: string) => Promise<Outcome<void>>;

  /** Loads the drawer's next page, or its first after a reset. Does nothing while one loads. */
  loadArchived: (retryFailed?: boolean) => void;
  /**
    Up to 10 archived sessions whose title or project's name holds every word of the text,
    newest archived first. The source then holds them as it holds retained sessions, until the
    next search answers. Null when a newer search replaced this one before its answer was used.
  */
  searchArchived: (text: string) => Promise<Outcome<readonly Session[]> | null>;
  /** The source holds the sessions of the places found until the next search. */
  searchInside: SearchInside;
  /**
    The sessions the UI may show again: the one open and those in the history of views. The
    source never lets go of them while it holds them, and reads them again after a reset. Each
    call replaces the last.
  */
  retain: (ids: readonly string[]) => void;
  /** Looks up a displayed reference without retaining it. Stop when it leaves the view. */
  showReference: (id: string, settled?: () => void) => () => void;

  switchAgent: (session: string, agent: string, giveSummary?: boolean) => Promise<Outcome<void>>;
  restartAgent: (session: string) => Promise<Outcome<void>>;
  listCommands: (session: string) => Promise<Outcome<SessionsCommandsResult>>;
  /** The skills of the person and of the project, also before the agent has started. */
  listCopilotAgents: (target: GitTarget) => Promise<Outcome<CopilotAgents>>;
  listSkills: (agent: string, target: GitTarget) => Promise<Outcome<SkillsListResult>>;
  readSkill: (agent: string, target: GitTarget, name: string) => Promise<Outcome<SkillsReadResult>>;
  findChats: (...args: [...T, query: string]) => Promise<Outcome<Result<"sideChats.find">>>;
  findFiles: (
    target: GitTarget,
    query: string,
    folders?: true,
  ) => Promise<Outcome<FilesFindResult>>;
  upload: (
    ...args: [
      ...T,
      name: string,
      bytes: Uint8Array | File,
      signal: AbortSignal,
      /** Stores it as a `file` whatever its bytes are. Only for a server with `mission-library`. */
      asFile?: boolean,
    ]
  ) => Promise<Outcome<Attachment>>;
  /** Uploads a WAV recording as an attachment of the kind `audio`. */
  uploadRecording: (
    ...args: [...T, name: string, bytes: Uint8Array, signal: AbortSignal]
  ) => Promise<Outcome<Attachment>>;
  /** The bytes of a stored recording. */
  readRecording: (...args: [...T, id: string]) => Promise<Outcome<Uint8Array>>;
  /** A part of a file, of at most `mediaPageBytes`. Fails with `changed` when it has another version. */
  readMedia: (
    ...args: [...T, source: MediaSource, part: { offset: number; length: number; version?: string }]
  ) => Promise<Outcome<MediaPart>>;
  openMedia: (
    ...args: [...T, source: MediaSource, name: string, version?: string]
  ) => Promise<Outcome<Playback>>;
  /** A picture of a message, as a `data:` URL. */
  favicon: (session: string, host: string) => Promise<Outcome<string | null>>;
  readPicture: (
    session: string,
    picture: MessagePicture,
    wanted?: () => boolean,
  ) => Promise<Outcome<string>>;
  /** The MP4 file of a proof, which has `size` bytes. Stops early when `signal` fires. */
  readVideo: (
    session: string,
    item: string,
    size: number,
    signal: AbortSignal,
  ) => Promise<Outcome<Uint8Array<ArrayBuffer>>>;
  send: (
    session: string,
    text: string,
    delivery: Delivery,
    attachments?: string[],
    /** Whether it is an earlier message, whose attachments go along again. */
    again?: boolean,
    /** Only for a server with `message-keys`: the same key again adds nothing. */
    key?: string,
    /** The person's earlier message it takes the place of, with all that came after it. */
    replaces?: string,
    quotes?: QuoteLink[],
    replaceThrough?: number,
    secrets?: StartRequest["secrets"],
  ) => Promise<Outcome<void>>;
  /** What can be done from the person's messages. None from a server that cannot go back. */
  sessionPoints: (session: string) => Promise<Outcome<readonly SessionPoint[]>>;
  /**
    Takes a message and all after it out of the conversation. Gives the files that the agent did
    not change itself, and then nothing happened yet: ask again with their `confirmed` token, or
    to keep the files.
  */
  goBack: (
    session: string,
    item: string,
    files?: FilesGoingBack,
  ) => Promise<Outcome<LostFiles | undefined>>;
  /** Brings back what `goBack` took. Answers as it does. */
  undoGoBack: (session: string, files?: FilesGoingBack) => Promise<Outcome<LostFiles | undefined>>;
  /** Makes a session that goes on from the answer to a message. Gives its id. */
  copySession: (session: string, item: string) => Promise<Outcome<string>>;
  /** The session's queue, oldest first. */
  queue: (session: string) => Promise<Outcome<readonly QueueEntry[]>>;
  unqueue: (session: string, entry: string, revision?: number) => Promise<Outcome<void>>;
  /** Changes a waiting message in its place. `attachments` are all it carries from now on. */
  editQueued: (
    session: string,
    entry: string,
    text: string,
    attachments: string[],
    revision?: number,
  ) => Promise<Outcome<void>>;
  /** Puts a waiting message right before another one, or at the end for null. */
  moveQueued: (session: string, entry: string, before: string | null) => Promise<Outcome<void>>;
  /** Sends a waiting message ahead of the others, into the running turn if there is one. */
  sendQueued: (session: string, entry: string, revision?: number) => Promise<Outcome<void>>;
  /** Puts a message that `unqueue` removed a moment ago back in its place. */
  restoreQueued: (session: string, entry: string) => Promise<Outcome<void>>;
  /** The agent's models, in the agent's order. Without `refresh` they may be 10 minutes old. */
  listModels: (
    ...args: [...T, agent: string, refresh?: ModelsRefresh]
  ) => Promise<Outcome<readonly Model[]>>;
  /**
    Switches the session's model and thinking level together. Resolves once the source has
    switched; the new values reach the UI through a change.
  */
  setModel: (
    session: string,
    model: string | null,
    level: string | null,
    ultracode?: boolean,
    fast?: boolean,
    contextTier?: string | null,
    acpOptions?: import("@whaleshark/protocol").AcpSelection,
  ) => Promise<Outcome<void>>;
  /** Starts a turn that compacts the session's conversation. Resolves once it has started. */
  compact: (session: string) => Promise<Outcome<void>>;
  /** The mock source ignores it unless one is running. */
  stop: (session: string) => Promise<Outcome<void>>;
  stopSubagent: (session: string, item: string) => Promise<Outcome<void>>;
  /** Stops one entry of the session's `background`. */
  stopBackground: (session: string, id: string) => Promise<Outcome<void>>;
  /** The ports that the programs of the session's folder listen on. */
  listPorts: (session: string) => Promise<Outcome<readonly SessionPort[]>>;
  stopPort: (session: string, stopToken: string, connection: number) => Promise<Outcome<void>>;
  listSideChats: (session: string, archived?: boolean) => Promise<Outcome<SideChatSummary[]>>;
  watchSideChatList: (session: string, listener: () => void) => () => void;
  /**
    The session's side chat, made when there is none, with its agent readied for the next
    question. Replacement succeeds only if `replace` matches the current chat's id. Use the
    chat's id in place of the session's in `fetchTimeline` and `subscribeTimeline`.
  */
  openSideChat: (
    session: string,
    replace?: string,
    check?: string,
    target?: { create: true } | { chat: string },
  ) => Promise<Outcome<SideChat>>;
  sideChatReceived: (session: string, key: string) => Promise<Outcome<boolean>>;
  askSideChat: (
    chat: string,
    text: string,
    quotes?: QuoteLink[],
    key?: string,
  ) => Promise<Outcome<void>>;
  stopSideChat: (chat: string) => Promise<Outcome<void>>;
  deleteSideChat: (chat: string) => Promise<Outcome<void>>;
  /** Restores an archived side chat. */
  restoreSideChat: (chat: string) => Promise<Outcome<SideChat>>;
  /** Calls the listener with each new state of the chat, while its timeline is subscribed to. */
  watchSideChat: (chat: string, listener: (chat: SideChat) => void) => () => void;
  /**
    Only a person answers a request, so only the UI calls this, on the user's action. Fails with
    `requestClosedText` for a request that is no longer open. The closed request reaches the UI
    through a change.
  */
  answer: (session: string, request: string, answer: Answer) => Promise<Outcome<void>>;
  /** An open request of the session with its details. Fails when it is missing or closed. */
  requestDetails: (session: string, request: string) => Promise<Outcome<Request>>;
  /** The new mode reaches the UI through a change. */
  setMode: (session: string, mode: PermissionMode) => Promise<Outcome<void>>;

  listPages: (session: string) => Promise<Outcome<Page[]>>;
  /** Makes an earlier version of a page the newest one again, as a new version. Gives the page. */
  restorePage: (session: string, page: string, version: number) => Promise<Outcome<Page>>;
  /** The current cursor once caught up, or the last visible item’s sequence even while offline. */
  timelinePosition: (session: string, boundary?: "visible") => number | undefined;
  findTimeline: (
    session: string,
    query: string,
    before?: number,
  ) => Promise<Outcome<Result<"timeline.find">>>;
  /**
    A page of a session's timeline: the newest items placed before `before`, or the newest of
    all when it is missing. The fetch is the truth.
  */
  fetchTimeline: (session: string, before?: number) => Promise<TimelinePage>;
  /**
    A page of the edits placed before `before`, newest first as `fetchTimeline`. Nothing when the
    session's server gives only whole timelines.
  */
  fetchEdits: (session: string, before: number) => Promise<EditsPage | undefined>;
  /**
    Calls the listener with every version of an item written to the session's timeline after
    the subscription began, as whole items, in `rev` order, or with a reload when what came
    before can no longer be continued. Returns an unsubscribe. A source that talks to a server
    fills any gap itself. The mock source never reloads.
  */
  subscribeTimeline: (session: string, listener: TimelineListener) => () => void;

  /*
    None changes the source's projects itself: a new or renamed project
    reaches the UI through a change, as every change does.
  */
  listFolder: (...args: [...T, params: ListFolderParams]) => Promise<Outcome<FolderListing>>;
  /**
    Looks for Git folders in the usual places, or in those of Windows when an earlier answer said
    that it can. Those that are projects are left out.
  */
  findGitFolders: (...args: [...T, place?: "windows"]) => Promise<Outcome<GitFolders>>;
  /** The repositories the GitHub account of the computer owns or works on, last pushed to first. */
  listRepositories: (
    ...args: [...T, params: Omit<Params<"forge.repositories">, "forge">]
  ) => Promise<Outcome<Result<"forge.repositories">>>;
  /** The projects that are clones of a repository on GitHub. */
  projectRepositories: (...args: T) => Promise<Outcome<readonly ProjectRepository[]>>;
  listCli: (...args: T) => Promise<Outcome<Result<"sessions.cli">>>;
  continueCli: (...args: [...T, id: string, confirmed?: boolean]) => Promise<Outcome<string>>;
  /** The folders of the computer where projects may come from. */
  projectPlaces: (...args: T) => Promise<Outcome<Result<"projects.places">>>;
  /** One repository as GitHub shows it to the computer's account, also one of somebody else. */
  readRepository: (
    ...args: [...T, repository: { owner: string; name: string }]
  ) => Promise<Outcome<ListedRepository>>;
  addProject: (...args: [...T, path: string]) => Promise<Outcome<Project>>;
  /** Makes a folder and adds it as a project. Without a parent the server chooses where it goes. */
  createProject: (
    ...args: [...T, input: Params<"projects.create">]
  ) => Promise<Outcome<MadeProject>>;
  /** The name itself, or the first with a number that nothing has where the folder would go. */
  freeName: (...args: [...T, input: Params<"projects.freeName">]) => Promise<Outcome<string>>;
  /** Gives the computer a project of another one: it is there, or the clone that brings it. */
  bringProject: (
    ...args: [...T, what: Params<"projects.bring">]
  ) => Promise<Outcome<Result<"projects.bring">>>;
  /** Keeps a project apart from those with the same folder name on other computers, or joins them. */
  setProjectApart: (id: string, apart: boolean) => Promise<Outcome<void>>;
  renameProject: (id: string, name: string) => Promise<Outcome<void>>;
  setProjectArchived: (id: string, archived: boolean) => Promise<Outcome<void>>;
  projectMissing: (id: string) => Promise<Outcome<boolean>>;
  moveToFolder: (session: string, project: string, destination: string) => Promise<Outcome<string>>;
  continueWithoutFolder: (session: string, project: string) => Promise<Outcome<string>>;
  relocateProject: (
    id: string,
    path: string,
    confirm?: string,
  ) => Promise<Outcome<Result<"projects.relocate">>>;
  /** Whether the project's folder holds something that agents read by themselves. */
  holdsSomethingToTrust: (id: string) => Promise<Outcome<boolean>>;
  reviewRepositoryCommand: (
    id: string,
    command: Params<"projects.reviewRepositoryCommand">["command"],
    allow: boolean,
  ) => Promise<Outcome<void>>;
  /** Null lets the project follow its computer again. What is left out stays. */
  setProjectChoices: (id: string, change: ProjectChoices) => Promise<Outcome<void>>;
  /** The pictures in the project that may be its icon, the best first, each as a `data:` URL. */
  listProjectIcons: (id: string) => Promise<Outcome<readonly IconChoice[]>>;
  setProjectTrust: (id: string, trust: ProjectTrust) => Promise<Outcome<void>>;
  /** `changed` names the variables to change or remove; the project's others stay as they are. */
  setProjectVariables: (
    id: string,
    env: AgentVariable[],
    changed: string[],
  ) => Promise<Outcome<void>>;
  /** Saves a secret variable of a project, or withdraws it with a null value. */
  setProjectSecret: (
    id: string,
    name: string,
    value: string | null,
    replace?: string,
    onlyIfAbsent?: boolean,
  ) => Promise<Outcome<void | "replaced">>;
  /** What removing the project would stop and delete now, as its server counts it. */
  projectRemoval: (id: string) => Promise<Outcome<ProjectRemoval>>;
  /**
    Removes the project. It and its sessions leave the UI through a change. The value lists the
    worktrees kept on disk because they hold unsaved work.
  */
  removeProject: (id: string, sessions?: number) => Promise<Outcome<KeptWorktrees>>;

  /** The new values reach the UI through a change. */
  updateSettings: (...args: [...T, change: SettingsChange]) => Promise<Outcome<void>>;
  checkWindowsShells: (...args: T) => Promise<Outcome<void>>;
  /** Goes back to the values shared by every computer, for settings with one for this computer only. */
  followSharedSettings: (...args: [...T, names: string[]]) => Promise<Outcome<void>>;
  titleApiState: (...args: T) => Promise<Outcome<Result<"titleApi.state">>>;
  checkTitleApi: (
    ...args: [...T, params: Params<"titleApi.check">]
  ) => Promise<Outcome<Result<"titleApi.check">>>;
  setTitleKey: (...args: [...T, params: Params<"titleApi.setKey">]) => Promise<Outcome<void>>;
  removeTitleKey: (...args: T) => Promise<Outcome<void>>;
  getLaunch: (...args: [...T, agent: string]) => Promise<Outcome<Result<"agents.getLaunch">>>;
  setLaunch: (
    ...args: [...T, params: Params<"agents.setLaunch">]
  ) => Promise<Outcome<Result<"agents.setLaunch">>>;
  /**
    Saves the value of a secret environment variable of an agent, or deletes it with a null value.
    The value is never sent back; the listing reaches the UI through a change.
  */
  setAgentSecret: (
    ...args: [...T, agent: string, name: string, value: string | null, replace?: string]
  ) => Promise<Outcome<void | "replaced">>;

  computerProcesses: (...args: T) => Promise<Outcome<Result<"computer.processes">>>;
  stopProcess: (...args: [...T, params: Params<"computer.stopProcess">]) => Promise<Outcome<void>>;
  computerUse: (...args: T) => Promise<Outcome<Result<"computer.use">>>;
  /** What was slow or failed on the server's computer, and where the time went. */
  diagnostics: (
    ...args: [...T, params: Params<"record.report">]
  ) => Promise<Outcome<Result<"record.report">>>;
  /** The record of the last hours as text to pass on, without ids or names. */
  exportRecord: (...args: [...T, hours: number]) => Promise<Outcome<Result<"record.export">>>;
  recordReceiver: (...args: T) => Promise<Outcome<Result<"record.receiver">>>;
  setRecordReceiver: (
    ...args: [...T, params: Params<"record.setReceiver">]
  ) => Promise<Outcome<void>>;
  removeRecordReceiver: (...args: T) => Promise<Outcome<void>>;
  testRecordReceiver: (
    ...args: [...T, params: Params<"record.testReceiver">]
  ) => Promise<Outcome<void>>;

  usageReport: (
    ...args: [...T, params: Params<"usage.report">]
  ) => Promise<Outcome<Result<"usage.report">>>;
  /** Only for a server whose settings have `usageSources`. */
  usageSources: (...args: T) => Promise<Outcome<readonly UsageSource[]>>;
  limitSource: (...args: T) => Promise<Outcome<Result<"usage.limitSource">>>;
  setLimitSource: (
    ...args: [...T, params: Params<"usage.setLimitSource">]
  ) => Promise<Outcome<void>>;
  enableLimitSource: (...args: [...T, enabled: boolean]) => Promise<Outcome<void>>;
  disconnectLimitSource: (...args: T) => Promise<Outcome<void>>;
  customLimits: (
    ...args: [...T, params: Params<"usage.customLimits">]
  ) => Promise<Outcome<Result<"usage.customLimits">>>;
  usageLimits: (
    ...args: [...T, params: Params<"usage.limits">]
  ) => Promise<Outcome<Result<"usage.limits">>>;
  spendReset: (
    ...args: [...T, params: Params<"usage.spendReset">]
  ) => Promise<Outcome<Result<"usage.spendReset">>>;

  /*
    Neither changes the source's sessions itself: the new session
    reaches the UI through a change, as every change does.
  */
  acpOffers: (
    ...args: [...T, params: Params<"agents.acpOffers">]
  ) => Promise<Outcome<Result<"agents.acpOffers">>>;
  changeAcp: (...args: [...T, AcpChange]) => Promise<Outcome<AcpResult>>;
  listAgents: (
    ...args: [...T, fresh?: boolean, checkUpdates?: boolean]
  ) => Promise<Outcome<readonly Agent[]>>;
  startComparison: (request: ComparisonRequest) => Promise<Outcome<ComparisonResult>>;
  startSession: (request: StartRequest) => Promise<StartOutcome>;
}

export function actionState(source: SessionSource, connection: ConnectionStatus) {
  if (source.getConnection() !== connection) return;
  return source.readOwner ? source.readOwner(connection) : source.getState();
}

const SourceContext = createContext<SessionSource | null>(null);

export function SourceProvider({
  source,
  children,
}: {
  source: SessionSource;
  children: ReactNode;
}) {
  return createElement(
    SourceContext.Provider,
    { value: source },
    createElement(WatchProvider, null, children),
  );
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

/**
 * What `select` finds in the source's state. The component draws again only when that is `same` no
 * more, so that a change to another session leaves it alone.
 */
export function useFromSource<T>(
  select: (state: SourceState | undefined) => T,
  same: (before: T, now: T) => boolean = Object.is,
): T {
  useSource();
  return useMaybeFromSource(select, same);
}

export function useFolderArchived(project: string) {
  return useFromSource(
    (state) => state?.projects.find((row) => row.id === project)?.archived === true,
  );
}

/** Like `useFromSource`, for what is also drawn where there is no source. */
export function useMaybeFromSource<T>(
  select: (state: SourceState | undefined) => T,
  same: (before: T, now: T) => boolean = Object.is,
): T {
  const source = useContext(SourceContext);
  const last = useRef<{ value: T } | null>(null);
  const read = () => {
    const value = select(source?.getState());
    if (!last.current || !same(last.current.value, value)) last.current = { value };
    return last.current.value;
  };
  return useSyncExternalStore(source?.subscribe ?? noSubscription, read, read);
}

/** Whether two lists hold the very same entries in the same order. */
export const sameEntries = <T>(before: readonly T[], now: readonly T[]) =>
  before.length === now.length && before.every((entry, at) => entry === now[at]);

const noMachines: readonly SourceMachine[] = [];

/** The rows of the computers. The list stays the same one until something in one of them changes. */
export function useMachineRows(): readonly SourceMachine[] {
  return useFromSource((state) => state?.machines ?? noMachines, sameEntries);
}

export function useMachineStores<T>(select: (source: SessionSource) => T | undefined) {
  const source = useSource();
  const state = useSourceState();
  const stores: { machine: string; store: T }[] = [];
  const add = (machine: string, part: SessionSource) => {
    const store = select(part);
    if (store !== undefined) stores.push({ machine, store });
  };
  if (source.forMachine) {
    for (const { id } of state?.machines ?? []) add(id, source.forMachine(id));
  } else {
    add(source.machineId ?? defaultMachine(state?.filter, state?.machines), source);
  }
  const [previous, setPrevious] = useState(stores);
  if (
    stores.length === previous.length &&
    stores.every(
      ({ machine, store }, i) => previous[i]!.machine === machine && previous[i]!.store === store,
    )
  )
    return previous;
  setPrevious(stores);
  return stores;
}

const noSubscription = () => () => {};
const noState = () => undefined;

export function useSessionReference(id: string | null | undefined) {
  const provider = useContext(SourceContext);
  const source = id ? provider : null;
  const read = source?.getState ?? noState;
  const state = useSyncExternalStore(source?.subscribe ?? noSubscription, read, read);
  useEffect(() => {
    if (id && source) return source.showReference(id);
  }, [id, source]);
  return { source, state };
}

export function useConnection(): ConnectionStatus {
  const source = useSource();
  return useSyncExternalStore(
    source.subscribeConnection,
    source.getConnection,
    source.getConnection,
  );
}

/** A project's name, or "Unknown folder" when the source does not list it. */
export function projectName(state: SourceState | undefined, id: string): string {
  return state?.projects.find((project) => project.id === id)?.name ?? "Unknown folder";
}

export function isWithoutFolder(state: SourceState | undefined, project: string | undefined) {
  return state?.projects.some((row) => row.id === project && row.withoutFolder) ?? false;
}

export function useClones() {
  const source = useSource();
  return useSyncExternalStore(source.subscribeClones, source.getClones, source.getClones);
}

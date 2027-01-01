import { folderAgentEnabled } from "../agents";
import { giveFile } from "../ui/give-file";
import { newKey } from "./message-key";
import { mockMoves } from "./mock-moves";
import { mockNetwork, type MockComputer } from "./mock-network";
import { createMockForgeSource } from "../forge/mock-source";
import { mockLibraries, type MockFile } from "./mock-library";
import { mockMissions, type MockMission } from "./mock-missions";
import { mockWebhooks } from "../webhooks";
import { mockSchedules } from "../schedules/mock";
import { sampleDirectory, mockMcp, mockDiscovery } from "../mcp/mock";
import { sampleReport } from "../usage/sample-report";
import { sampleDiagnostics } from "../diagnostics";
import { families, runningBelow } from "./subagents";
import { mockUsage, sampleUsageSources } from "../usage/mock-usage";
import { canRun } from "../new-session/choose";
import { restartBlock } from "./agent-restart";
import { noSwitchMode, switchBlock, switchMode } from "./agent-switch";
import { mockClones } from "./mock-clones";
import { mockRepositories, type MockRepositories } from "./mock-repositories";
import { mockGoingBack } from "./mock-going-back";
import { mockLinks } from "./mock-links";
import { mockSideChats, sideReply } from "./mock-side-chats";
import { mockWorktrees } from "./mock-worktrees";
import { machineSettingsError } from "./worktree-actions";
import { mockSetup, sampleSetup } from "../agents/mock";
import {
  countOccurrences,
  timelineWords,
  describeIssue,
  errorCode,
  isFollowedSetting,
  filesFindParamsSchema,
  maxFindPaths,
  maxHandoverLength,
  noHandover,
  maxMessageAttachments,
  letterIcon,
  maxPagesPerSession,
  maxPageVersions,
  maxSnoozeMs,
  untilWoken,
  newProjectsFolder,
  type QuoteLink,
  sessionsSendParamsSchema,
  sessionsStopSubagentParamsSchema,
  turnedOffText,
  withAddedModels,
  type AgentLaunch,
  type AgentVariable,
  type Attachment,
  type KeptWorktrees,
  type Mission,
  type MissionAsk,
  type ProjectRemoval,
  type Result,
  type SessionLinks,
  type UsageSource,
  entryPath,
} from "@whaleshark/protocol";
import { agentRunning } from "./current";
import {
  pageSize,
  type EditsPage,
  type TimelineItem,
  type TimelinePage,
  type ToolCall,
  type ToolStatus,
} from "../timeline/model";
import { startingMode, type PermissionMode, type ProjectTrust } from "../permissions";
import {
  closeRecord,
  requestClosedText,
  type Answer,
  type ClosedRecord,
  type Request,
} from "../requests/model";
import {
  compareArchived,
  drawerSessions,
  keepIdentity,
  archiveHits,
  placeOf,
  type ArchivedPlace,
} from "./archived";
import type {
  Agent,
  AgentCapabilities,
  Bases,
  ConnectionStatus,
  Delivery,
  ForgeSignInSource,
  MachineSettings,
  Model,
  QueueEntry,
  RowAction,
  SettingsChange,
  SessionSource,
  SourceChange,
  SourceState,
  IconChoice,
  StartOutcome,
  StartRequest,
  TimelineListener,
} from "./data";
import { noArchived, noCapabilities, projectName } from "./data";
import {
  compactionTurn,
  mockAgent,
  steeredReply,
  type MockAgent,
  type ReplyContext,
} from "./mock-agent";
import {
  folder,
  maxProjects,
  mockFolders,
  projectNameFor,
  repo,
  type FolderTree,
} from "./mock-folders";
import { moved } from "../ui/reorder";
import { putBack, removedFrom, type Removed } from "./queue-order";
import {
  mockUploads,
  sampleCommands,
  sampleMatches,
  sampleSkills,
  sampleSkillText,
} from "./mock-inputs";
import { placesWithin, type SearchInside } from "./conversation-search";
import { moving, type ContextFigure, type Project, type Session, type SessionState } from "./model";
import {
  alreadySentText,
  leftQueueText,
  checkName,
  checkTitle,
  failed,
  ok,
  queueFullText,
  unsupportedText,
  type Failure,
  type Outcome,
} from "./project-actions";
import { sessionMatches } from "./search";

export { file, folder, repo, type FolderTree, type TreeFolder } from "./mock-folders";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An item as the mock writes it. The mock gives it its sequence numbers. */
export type ItemDraft = DistributiveOmit<TimelineItem, "seq" | "rev">;

/** An item a script adds. It takes the time the step plays. */
export type ScriptItem = DistributiveOmit<ItemDraft, "time">;

/**
  A status other than running with no duration given takes the time since the call was added.
*/
export interface ToolUpdate {
  id: string;
  status?: ToolStatus;
  /** For a command only. */
  exitCode?: number | null;
  duration?: number | null;
}

/**
  `delay` is the time after the step before it, in milliseconds.
  `append` adds text to an agent message or thinking, or output to a tool call. `finish` ends
  the streaming of either, and `tool` changes a tool call. `ask` asks a person a request: the
  session needs the user, the request is added to the timeline, and the script waits for the
  answer. It goes on with the steps `after` gives for the answer, or with the agent's follow-up when it has none.
*/
export type ScriptStep = { delay: number } & (
  | { add: ScriptItem }
  | { append: { id: string; text: string } }
  | { finish: string }
  | { tool: ToolUpdate }
  | { hold: string | null }
  | { state: Exclude<SessionState, "needs-you"> }
  | { ask: Request; after?: (record: ClosedRecord) => readonly ScriptStep[] }
);

export interface Script {
  session: string;
  steps: readonly ScriptStep[];
}

export interface SampleSet {
  bases?: Readonly<Record<string, Bases | null>>;
  changedWorktrees?: readonly string[];
  projects: readonly Project[];
  sessions: readonly Session[];
  /** Each session's timeline, oldest first. Each item is written as one row. */
  timelines?: Readonly<Record<string, readonly ItemDraft[]>>;
  /** Scripts the source plays once, from when it is made. */
  scripts?: readonly Script[];
  queues?: Readonly<Record<string, readonly QueueEntry[]>>;
  /** The folders the folder browser lists. An empty home folder when missing. */
  folders?: FolderTree;
  links?: Readonly<Record<string, SessionLinks>>;
  /** The machine's settings: the sample settings when missing, none when null, as from an older server. */
  settings?: MachineSettings | null;
}

export interface MockSource extends SessionSource {
  /** Adds or replaces whole entities, as a server would report them. */
  put(entities: {
    settings?: MachineSettings;
    projects?: readonly Project[];
    sessions?: readonly Session[];
  }): void;
  setGitLink(
    this: void,
    session: string,
    summary: Session["pullRequest"],
    repository: import("../git/source").PullRequestReading["repository"],
  ): void;
  setPullRequest(session: string, pullRequest: Session["pullRequest"]): void;
  /** Gives a session several pull requests and issues, as a server with that feature would. */
  setLinks(session: string, links: SessionLinks): void;
  remove(ids: { projects?: readonly string[]; sessions?: readonly string[] }): void;
  /**
    Writes an item into a session's timeline as one row: a new item, or a new version of the
    item with the same id, which keeps its place and its time. Returns the version written.
  */
  write(session: string, item: ItemDraft): TimelineItem;
  /**
    Plays a script with timers, in place of any the session is playing. Returns a way to stop
    it.
  */
  play(script: Script): () => void;
  /** Adds a file to a mission as an agent does, in the place of one with its path. */
  putFile(mission: string, file: MockFile): void;
  /** Lets the coordinator of a mission ask the person for something. */
  askFor(mission: string, ask: MissionAsk): void;
}

export interface MockOptions {
  webhookHub?: boolean;
  computer?: MockComputer;
  /** The missions there are at first. */
  missions?: readonly MockMission[];
  /**
    Links each session to the pull request of its project with the session's pull request number
    in the made-up forge, as the server does when the repository matches.
  */
  forgeLinksByNumber?: boolean;
  /** A `data:` URL for each project that has an icon. */
  projectIcons?: Readonly<Record<string, string>>;
  /** What each project has to choose its icon from. */
  iconChoices?: Readonly<Record<string, readonly IconChoice[]>>;
  filePaths?: readonly string[];
  /** The agent that answers messages. The scripted mock agent unless a test gives its own. */
  agent?: MockAgent;
  /** The agents a session can be started with. The sample agents unless a test gives its own. */
  agents?: readonly Agent[];
  models?: Readonly<Record<string, readonly Model[]>>;
  /** What Usage can read outside Whaleshark. */
  usageSources?: readonly UsageSource[];
  /** Absent, the source cannot sign in to GitHub. */
  forgeSignIn?: ForgeSignInSource;
  /** What GitHub answers about the repositories of the signed-in person. */
  repositories?: MockRepositories;
  /**
    Runs before each row action, Mark seen and each load or search of archived sessions, with
    the session's id, or null for a load or a search. A failure makes the action fail with it,
    or a load end with it as the list's failure. A promise holds the action until it settles.
  */
  gate?: (
    action: RowAction | "mark seen" | "load archived" | "search archived" | "search inside",
    session: string | null,
  ) => Failure | undefined | Promise<Failure | undefined>;
}

/** The most sessions that are not archived, as the server holds. */
export const maxSessions = 2000;

function pageRecord({
  page,
  title,
  size,
  removed,
  version,
  versions,
  time,
}: Extract<TimelineItem, { kind: "page" }>) {
  return { id: page, title, size, removed, version, versions, createdAt: time, updatedAt: time };
}

export const mockArchivedPageSize = 20;

export const maxQueuedMessages = 20;

/** In tokens. */
export const contextLimit = 200_000;

export const replyContextTokens = 6_000;

const compactedShare = 0.15;

export const sampleModels: Readonly<Record<string, readonly Model[]>> = {
  "sample-ready": [
    {
      id: "sample-large",
      name: "Sample large",
      description: "The larger sample model, which thinks in three levels",
      isDefault: true,
      levels: [
        { id: "low", name: "Low" },
        { id: "medium", name: "Medium" },
        { id: "high", name: "High" },
      ],
    },
    { id: "sample-small", name: "Sample small", description: null, isDefault: false, levels: [] },
    {
      id: "sample-ear",
      name: "Sample listener",
      description: "A sample model that hears recordings",
      isDefault: false,
      audio: true,
      levels: [],
    },
  ],
};

export const sampleSettings: MachineSettings = {
  agentSettingsAccess: "default",
  agentAnswerScope: "started",
  subagentFailures: 3,
  subagentsRunning: 4,
  subagentDepth: 4,
  agentBrowserAccess: true,
  allowPortForwardStreams: true,
  discoverSessionPorts: true,
  updateAgents: false,
  checkAgentUpdates: true,
  defaultPermissionMode: "full-access",
  projectsFolder: null,
  defaultProjectTrust: "ask",
  newSessionAgent: null,
  titleWriter: null,
  titleInstructions: "",
  titleApi: null,
  worktreeFolder: null,
  branchPrefix: "whaleshark/",
  branchNaming: "prefix",
  branchInstructions: "",
  gitTextStyle: "repository",
  gitTextRules: "",
  pullRequestTemplate: true,
  dropAgentCredit: false,
  gitAutoPull: false,
  worktreeIdleDays: 14,
  worktreeSweep: false,
  continueAfterLimit: false,
  snoozeUntilLimit: false,
  agentPreferences: {},
  onlyModels: {},
  agentDetails: {},
  quickReplies: {},
  modelAliases: [],
  usageSources: Object.fromEntries(sampleUsageSources.map(({ agent }) => [agent, true])),
  promptSuggestions: true,
  archiveAfterMerge: "off",
  archiveInactive: false,
  archiveIdleDays: 7,
  archiveKeepPullRequests: false,
  archiveOnClose: false,
  keepAwake: true,
  keepRecord: true,
  onlyHere: [],
};

export const sampleAgents: readonly Agent[] = [
  {
    id: "sample-ready",
    canWriteTitles: true,
    tools: true,
    setup: sampleSetup,
    name: "Sample agent",
    state: "ready",
    version: "1.0.0",
    message: null,
    modes: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ],
    capabilities: {
      steer: true,
      models: true,
      compact: true,
      contextUsage: true,
      commands: true,
      images: true,
      files: true,
      audio: false,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: true,
      sideChat: true,
      relayedServers: true,
    },
  },
  {
    id: "sample-careful",
    tools: false,
    name: "Sample agent, no auto mode",
    state: "ready",
    version: "1.0.0",
    message: null,
    modes: [
      { mode: "ask", enforcedBy: "app" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "app" },
    ],
    capabilities: { ...noCapabilities, limits: true },
  },
  {
    id: "sample-missing",
    canWriteTitles: true,
    setup: sampleSetup,
    name: "Sample agent, not installed",
    state: "missing",
    version: null,
    message: "The sample agent is not installed. Install it, then try again.",
    modes: null,
    capabilities: { ...noCapabilities, limits: true },
  },
  {
    id: "sample-outdated",
    setup: sampleSetup,
    name: "Sample agent, out of date",
    state: "outdated",
    version: "0.1.0",
    message: "The sample agent is too old. Update it, then try again.",
    modes: null,
    capabilities: noCapabilities,
  },
  {
    id: "sample-signed-out",
    canWriteTitles: true,
    setup: sampleSetup,
    name: "Sample agent, signed out",
    state: "signed-out",
    version: "1.0.0",
    message: "No one is signed in to the sample agent. Sign in, then try again.",
    modes: null,
    capabilities: { ...noCapabilities, limits: true },
  },
  {
    id: "sample-unknown",
    setup: {
      ...sampleSetup,
      signIn: { command: "sample login <provider>", docs: null, provider: true },
    },
    name: "Sample agent, state unknown",
    state: "unknown",
    version: null,
    message: "The sample agent's state could not be checked. Try again in a moment.",
    modes: null,
    capabilities: noCapabilities,
  },
];

/** The folder tree of a sample set that gives none: an empty home folder. */
export function emptyFolderTree(): FolderTree {
  return { home: "/home/user", root: folder({ home: folder({ user: folder() }) }) };
}

const sampleConnection: ConnectionStatus = { source: "sample" };

export { sideReply };

/** The author of a reply when the session has no agent message. */
export const defaultAuthor = { author: "Mock agent", model: null } as const;

export const olderPageDelay = 300;

interface StoredTimeline {
  last: number;
  items: TimelineItem[];
  index: Map<string, number>;
  listeners: Set<TimelineListener>;
}

function withOutput(call: ToolCall, text: string): ToolCall {
  const { tool } = call;
  if (tool.kind === "edit" || tool.kind === "read") return call;
  return { ...call, tool: { ...tool, output: (tool.output ?? "") + text } };
}

function updateTool(call: ToolCall, update: ToolUpdate): ToolCall {
  const status = update.status ?? call.status;
  let duration = update.duration === undefined ? call.duration : update.duration;
  if (update.duration === undefined && status !== "running" && call.status === "running") {
    duration = Date.now() - call.time;
  }
  const tool =
    call.tool.kind === "command" && update.exitCode !== undefined
      ? { ...call.tool, exitCode: update.exitCode }
      : call.tool;
  return { ...call, tool, status, duration };
}

interface Player {
  stop(): void;
  resume(request: string, record: ClosedRecord): boolean;
}

function keyForRepository(repo: import("../git/source").PullRequestReading["repository"]) {
  return JSON.stringify([repo?.forge, repo?.owner.toLowerCase(), repo?.name.toLowerCase()]);
}

export function createMockSource(sample: SampleSet, options: MockOptions = {}): MockSource {
  const agent = options.agent ?? mockAgent;
  const agents = [...(options.agents ?? sampleAgents)];
  const models = options.models ?? sampleModels;
  let details = (sample.settings === undefined ? sampleSettings : sample.settings)?.agentDetails;
  const listedAgents = () =>
    agents.map((usual) => {
      const own = details?.[usual.id]?.name;
      return own === undefined ? usual : { ...usual, name: own, usualName: usual.name };
    });
  const named = (session: Session): Session => {
    const name = listedAgents().find((candidate) => candidate.id === session.agent)?.name;
    const agentName = name ?? session.agent;
    const namedById = name === session.agent || undefined;
    if (agentName === session.agentName && namedById === session.namedById) return session;
    return { ...session, agentName, namedById };
  };
  const repositories = new Map<string, string>();
  const forges = new Map<string, ReturnType<typeof createMockForgeSource>>();
  const hidden = new Map<string, Session>();
  const userMarks = new Set<string>();
  let end: ArchivedPlace | null | undefined;
  let pagesLoading = false;
  let pagesFailure: Failure | null = null;
  let searchToken = 0;
  for (const session of sample.sessions) {
    if (session.archivedAt !== null && session.state !== "needs-you") {
      hidden.set(session.id, named(session));
    }
  }
  const shownAtFirst = sample.sessions.filter((session) => !hidden.has(session.id)).map(named);
  let state: SourceState = {
    machines: [],
    projects: [...sample.projects],
    mcp: sampleDirectory(sample.projects[0]?.id),
    sessions: shownAtFirst,
    settings: sample.settings === undefined ? sampleSettings : sample.settings,
    archivedCount:
      hidden.size + shownAtFirst.filter((session) => session.archivedAt !== null).length,
    archived: noArchived,
  };
  const listeners = new Set<(change: SourceChange) => void>();
  const timelines = new Map<string, StoredTimeline>();
  const players = new Map<string, Player>();
  const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const queues = new Map<string, readonly QueueEntry[]>(Object.entries(sample.queues ?? {}));
  const uploads = mockUploads(maxSessions * maxMessageAttachments);
  const libraries = mockLibraries(uploads.bytesOf);
  const missions = mockMissions(
    options.missions,
    startCoordinator,
    libraries,
    {
      find: (session, change) => ruleLine(session, change)?.rules,
      markUndone(session, change) {
        const line = ruleLine(session, change);
        if (line?.rules) write(session!, { ...line, rules: { ...line.rules, undone: true } });
      },
    },
    {
      find: (id) => findAny(id),
      change(id, fields) {
        const session = findAny(id);
        if (session) publish({ sessions: [{ ...session, ...fields } as Session] });
      },
    },
  );
  for (const queue of queues.values()) {
    for (const entry of queue) uploads.mark(entry.attachments ?? [], "queued");
  }
  const compacting = new Map<string, number | null>();
  let queued = 0;
  let sent = 0;
  let added = 0;
  let started = 0;
  const folders = mockFolders(
    sample.folders ?? emptyFolderTree(),
    (realPath) => state.projects.find((project) => project.path === realPath)?.id,
  );

  function publish(change: Partial<SourceChange>, give: readonly string[] = []) {
    const shown: Session[] = [];
    for (const session of (change.sessions ?? []).map(named)) {
      if (!session.unread) userMarks.delete(session.id);
      if (hidden.has(session.id) && session.archivedAt !== null && !give.includes(session.id)) {
        hidden.set(session.id, session);
      } else {
        hidden.delete(session.id);
        shown.push(session);
      }
    }
    for (const id of change.removedSessions ?? []) {
      hidden.delete(id);
      userMarks.delete(id);
    }
    for (const project of change.removedProjects ?? []) forges.delete(project);
    const partial = {
      projects: change.projects ?? [],
      sessions: shown,
      removedProjects: change.removedProjects ?? [],
      removedSessions: change.removedSessions ?? [],
      ...(change.deletedSessions && { deletedSessions: change.deletedSessions }),
      ...(change.removedOnServer && { removedOnServer: change.removedOnServer }),
      ...(change.mcp && { mcp: change.mcp }),
      ...(change.settings !== undefined && { settings: change.settings }),
    };
    const replace = <T extends { id: string }>(
      list: readonly T[],
      changed: readonly T[],
      removed: readonly string[],
    ) => {
      const byId = new Map(changed.map((entity) => [entity.id, entity]));
      const kept = list
        .filter((entity) => !removed.includes(entity.id))
        .map((entity) => byId.get(entity.id) ?? entity);
      const known = new Set(list.map((entity) => entity.id));
      return [...kept, ...changed.filter((entity) => !known.has(entity.id))];
    };
    const sessions = replace(state.sessions, partial.sessions, partial.removedSessions);
    const archivedCount =
      hidden.size + sessions.filter((session) => session.archivedAt !== null).length;
    const archived = keepIdentity(state.archived, {
      sessions: drawerSessions(sessions, end),
      next: end,
      loaded: end !== undefined,
      more: end !== null,
      full: false,
      loading: pagesLoading,
      failure: pagesFailure,
    });
    const full: SourceChange = {
      ...partial,
      ...(archivedCount !== state.archivedCount && { archivedCount }),
      ...(archived !== state.archived && { archived }),
    };
    state = {
      machines: [],
      mcp: full.mcp ?? state.mcp,
      projects: replace(state.projects, full.projects, full.removedProjects),
      sessions,
      settings: full.settings === undefined ? state.settings : full.settings,
      archivedCount,
      archived,
    };
    for (const listener of listeners) listener(full);
  }

  const find = (id: string) => state.sessions.find((candidate) => candidate.id === id);
  const findAny = (id: string) => find(id) ?? hidden.get(id);
  const linked = mockLinks(findAny, (session) => publish({ sessions: [session] }));
  for (const [session, links] of Object.entries(sample.links ?? {}))
    linked.setLinks(session, links);

  const trees = mockWorktrees(
    sample.bases,
    sample.changedWorktrees,
    findAny,
    () => state,
    (session) => publish({ sessions: [session] }),
  );

  const capabilitiesOf = (session: Session): AgentCapabilities =>
    agents.find((candidate) => candidate.id === session.agent)?.capabilities ?? noCapabilities;

  const takenBy = (session: Session): AgentCapabilities => {
    const capabilities = capabilitiesOf(session);
    const models = sampleModels[session.agent] ?? [];
    const model = models.find((item) =>
      session.model === null ? item.isDefault : item.id === session.model,
    );
    return { ...capabilities, audio: capabilities.audio || !!model?.audio };
  };

  const taken = new Map<string, Map<string, Removed>>();
  const queueOf = (session: string): readonly QueueEntry[] => queues.get(session) ?? [];

  function withQueue(session: Session, entries: readonly QueueEntry[]): Session {
    queues.set(session.id, entries);
    return { ...session, queue: { count: entries.length, version: session.queue.version + 1 } };
  }

  function setState(id: string, next: Exclude<SessionState, "needs-you">) {
    const entry = find(id);
    if (!entry) return;
    const { request: _request, line: _line, ...session } = entry;
    if (next === "working" || (entry.state !== "working" && entry.state !== "needs-you")) {
      publish({ sessions: [{ ...session, state: next }] });
    } else endTurn({ ...session, state: next });
  }

  function contextAfterTurn(session: Session): ContextFigure | null {
    const dropsTo = compacting.get(session.id);
    compacting.delete(session.id);
    if (!capabilitiesOf(session).contextUsage) return session.context;
    if (dropsTo !== undefined) {
      return dropsTo !== null && session.state === "done" && session.context
        ? { ...session.context, used: dropsTo }
        : session.context;
    }
    const { used = 0, limit = contextLimit } = session.context ?? {};
    return { used: used + replyContextTokens, limit };
  }

  function endTurn(ended: Session) {
    const held = queueOf(ended.id);
    const untaken = held.filter((entry) => entry.kind === "steer");
    const entries =
      untaken.length === 0
        ? held
        : [
            ...untaken.map((entry) => ({ ...entry, kind: "follow-up" as const })),
            ...held.filter((entry) => entry.kind !== "steer"),
          ];
    const session: Session = {
      ...ended,
      context: contextAfterTurn(ended),
      unread: true,
      snoozedUntil: null,
    };
    if (session.hold) {
      if (session.state === "done") session.state = "working";
      else {
        cancelExpiry(session.id);
        session.hold = null;
      }
    }
    const [oldest, ...rest] = entries;
    if (ended.state === "done" && oldest?.kind === "follow-up") {
      beginTurn(withQueue(session, rest), oldest.text, {}, oldest.attachments, oldest.from);
    } else {
      publish({ sessions: [untaken.length === 0 ? session : withQueue(session, entries)] });
    }
  }

  function takeSteers(session: string): ScriptStep[] {
    const held = queueOf(session);
    const entry = find(session);
    const steers = held.filter((candidate) => candidate.kind === "steer");
    if (!entry || steers.length === 0) return [];
    publish({
      sessions: [
        withQueue(
          entry,
          held.filter((candidate) => candidate.kind !== "steer"),
        ),
      ],
    });
    return steers.flatMap((steer) => {
      const context = replyContext(session);
      write(session, {
        id: `${context.prefix}message`,
        kind: "user",
        text: steer.text,
        continuesTurn: true,
        ...(steer.from && { from: steer.from }),
        ...(steer.attachments && { attachments: steer.attachments }),
        time: Date.now(),
      });
      return steeredReply(steer.text, context);
    });
  }

  function timeline(session: string): StoredTimeline {
    let stored = timelines.get(session);
    if (!stored) {
      stored = { last: 0, items: [], index: new Map(), listeners: new Set() };
      timelines.set(session, stored);
    }
    return stored;
  }

  function write(session: string, draft: ItemDraft): TimelineItem {
    if (draft.kind === "user" && draft.attachments) uploads.mark(draft.attachments, "sent");
    const stored = timeline(session);
    const rev = ++stored.last;
    const position = stored.index.get(draft.id);
    const previous = position === undefined ? undefined : stored.items[position]!;
    const item = {
      ...draft,
      seq: previous?.seq ?? rev,
      rev,
      time: previous?.time ?? draft.time,
    } as TimelineItem;
    if (position === undefined) {
      stored.index.set(item.id, stored.items.length);
      stored.items.push(item);
    } else {
      stored.items[position] = item;
    }
    for (const listener of stored.listeners) listener.item(item);
    return item;
  }

  const ruleLine = (session: string | null, change: string) =>
    timelines
      .get(session ?? "")
      ?.items.find((item) => item.kind === "notice" && item.rules?.change === change) as
      | Extract<TimelineItem, { kind: "notice" }>
      | undefined;

  const back = mockGoingBack({
    find: findAny,
    publish: (session) => publish({ sessions: [session] }),
    items: (session) => timeline(session).items,
    setItems(session, items) {
      const stored = timeline(session);
      const kept = new Set(items);
      for (const item of stored.items)
        if (item.kind === "user" && item.attachments && !kept.has(item))
          uploads.mark(item.attachments, "pending");
      stored.items = [...items];
      stored.index = new Map(items.map(({ id }, index) => [id, index]));
      stored.last = Math.max(stored.last, items.at(-1)?.seq ?? 0);
      for (const listener of stored.listeners) listener.reload(page(session, undefined));
    },
    stop,
  });

  function latest(session: string, id: string) {
    const stored = timelines.get(session);
    const position = stored?.index.get(id);
    return position === undefined ? undefined : stored!.items[position];
  }

  function ask(session: string, request: Request) {
    const { id, ...details } = request;
    const at = Date.now();
    const { seq } = write(session, {
      id,
      kind: "request",
      request: id,
      details,
      outcome: "open",
      time: at,
    } as ItemDraft);
    const entry = find(session);
    if (!entry || (entry.state === "needs-you" && openRequest(session, entry.request.id))) return;
    publish({
      sessions: [
        {
          ...entry,
          state: "needs-you",
          unread: true,
          request: { id, kind: request.kind, at, seq },
        },
      ],
    });
  }

  function cancelExpiry(id: string) {
    clearTimeout(holdTimers.get(id));
    holdTimers.delete(id);
  }

  function betweenTurns(
    entry: Session,
  ): entry is Session & { state: "working"; hold: NonNullable<Session["hold"]> } {
    return entry.hold !== null && entry.state === "working" && !players.has(entry.id);
  }

  function setHold(id: string, reason: string | null) {
    const entry = find(id);
    if (!entry) return;
    cancelExpiry(id);
    if (reason === null) {
      const next: Session = betweenTurns(entry) ? { ...entry, state: "done" } : entry;
      publish({ sessions: [{ ...next, hold: null }] });
      return;
    }
    const minute = 60_000;
    holdTimers.set(
      id,
      setTimeout(() => setHold(id, null), minute),
    );
    publish({ sessions: [{ ...entry, hold: { reason, until: Date.now() + minute } }] });
  }

  function playStep(session: string, step: ScriptStep) {
    if ("ask" in step) {
      ask(session, step.ask);
    } else if ("hold" in step) {
      setHold(session, step.hold);
    } else if ("add" in step) {
      write(session, { ...step.add, time: Date.now() } as ItemDraft);
    } else if ("append" in step) {
      const item = latest(session, step.append.id);
      if (item?.kind === "agent" || item?.kind === "thinking") {
        write(session, { ...item, text: item.text + step.append.text });
      }
      if (item?.kind === "tool") write(session, withOutput(item, step.append.text));
    } else if ("tool" in step) {
      const item = latest(session, step.tool.id);
      if (item?.kind === "tool") write(session, updateTool(item, step.tool));
    } else if ("finish" in step) {
      const item = latest(session, step.finish);
      if (item?.kind === "agent" || item?.kind === "thinking") {
        write(session, { ...item, streaming: false });
      }
    } else {
      setState(session, step.state);
    }
  }

  function play(script: Script) {
    const { session } = script;
    players.get(session)?.stop();
    let queue = [...script.steps];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiting: Extract<ScriptStep, { ask: Request }> | null = null;
    const player: Player = {
      stop() {
        clearTimeout(timer);
        waiting = null;
        if (players.get(session) === player) players.delete(session);
      },
      resume(request, record) {
        if (waiting?.ask.id !== request) return false;
        const after = waiting.after ?? ((closed) => agent.followUp(closed, replyContext(session)));
        waiting = null;
        queue = [...after(record), ...queue];
        next();
        return true;
      },
    };
    const next = () => {
      const step = queue.shift();
      if (!step) {
        player.stop();
        return;
      }
      timer = setTimeout(() => {
        const steered = takeSteers(session);
        if (steered.length > 0) {
          queue = [...steered, { ...step, delay: 0 }, ...queue];
          next();
          return;
        }
        playStep(session, step);
        if ("ask" in step) waiting = step;
        else next();
      }, step.delay);
    };
    players.set(session, player);
    next();
    return () => player.stop();
  }

  function replyContext(session: string): ReplyContext {
    const items = timelines.get(session)?.items ?? [];
    const last = items.findLast((item) => item.kind === "agent" || item.kind === "agent-switch");
    const entry = find(session);
    const folder = state.projects.find((project) => project.id === entry?.project)?.path ?? "/";
    return {
      prefix: freshPrefix(session),
      author:
        last?.kind === "agent-switch"
          ? { author: last.to.name, model: entry?.model ?? null }
          : last?.kind === "agent"
            ? { author: last.author, model: last.model }
            : defaultAuthor,
      folder,
    };
  }

  function freshPrefix(session: string) {
    const ids = [...(timelines.get(session)?.index.keys() ?? [])];
    let prefix: string;
    do prefix = `reply${++sent}.`;
    while (ids.some((id) => id.startsWith(prefix)));
    return prefix;
  }

  const done = Promise.resolve(ok(undefined));

  const refusal = <T>(message: string, code: string): Promise<Outcome<T>> =>
    Promise.resolve(failed<T>(message, code));

  const noSuchSession = <T>(session: string) =>
    refusal<T>(`No session has the id ${JSON.stringify(session)}`, errorCode.notFound);

  function beginTurn(
    entry: Session,
    text: string,
    fields: Partial<Session>,
    attachments?: readonly Attachment[],
    from?: QueueEntry["from"],
    quotes?: QuoteLink[],
  ) {
    back.settle(entry.id);
    const { wentBack: _wentBack, ...rest } = entry;
    entry = rest as Session;
    const context = replyContext(entry.id);
    write(entry.id, {
      id: `${context.prefix}message`,
      kind: "user",
      text,
      ...(from && { from }),
      ...(quotes && { quotes }),
      ...(attachments?.length && { attachments }),
      time: Date.now(),
    });
    publish({
      sessions: [{ ...entry, limitWait: undefined, state: "working", ...fields } as Session],
    });
    play({ session: entry.id, steps: agent.reply(text, context) });
  }

  const listCommands: SessionSource["listCommands"] = async (session) => {
    const entry = findAny(session);
    if (!entry) return noSuchSession(session);
    if (!capabilitiesOf(entry).commands) return failed(unsupportedText, errorCode.unsupported);
    const last = timelines
      .get(session)
      ?.items.findLast((item) => item.kind === "user" || item.kind === "agent-switch");
    const known = entry.state !== "idle" && last?.kind !== "agent-switch";
    return ok({ known, commands: known ? sampleCommands : [] });
  };

  const listSkills: SessionSource["listSkills"] = async (id) => {
    const agent = agents.find((entry) => entry.id === id);
    return ok({ skills: agent?.capabilities.commands ? sampleSkills : [] });
  };

  const readSkill: SessionSource["readSkill"] = async (id, target, name) => {
    const listed = await listSkills(id, target);
    const text = sampleSkillText.get(name);
    return text && listed.ok && listed.value.skills.some((skill) => skill.name === name)
      ? ok({ text })
      : failed("This skill is no longer available.", errorCode.notFound);
  };

  const findFiles: SessionSource["findFiles"] = async (target, query) => {
    const parsed = filesFindParamsSchema.safeParse({ target, query });
    if (!parsed.success)
      return failed(describeIssue(parsed.error, "params"), errorCode.invalidParams);
    if (target.session !== undefined && !findAny(target.session))
      return noSuchSession(target.session);
    if (
      target.project !== undefined &&
      !state.projects.some((project) => project.id === target.project)
    ) {
      return failed(`No folder has the id ${JSON.stringify(target.project)}`, errorCode.notFound);
    }
    return ok({
      paths: sampleMatches(query, options.filePaths).slice(0, maxFindPaths),
      complete: true,
    });
  };

  function send(
    session: string,
    text: string,
    delivery: Delivery,
    ids: string[] = [],
    _again?: boolean,
    _key?: string,
    replaces?: string,
    quotes?: QuoteLink[],
  ): Promise<Outcome<void>> {
    const current = findAny(session);
    if (current && moving(current))
      return refusal("This session is moving.", errorCode.sessionBusy);
    if (replaces !== undefined)
      return back
        .replace(session, replaces)
        .then((cut) => (cut.ok ? send(session, text, delivery, ids) : cut));
    const parsed = sessionsSendParamsSchema.safeParse({
      session,
      text,
      delivery,
      attachments: ids,
    });
    if (!parsed.success)
      return refusal(describeIssue(parsed.error, "params"), errorCode.invalidParams);
    const entry = findAny(session);
    if (!entry) return noSuchSession(session);
    if (entry.worktree && entry.worktree.state !== "ready")
      return refusal("The session’s worktree is unavailable.", "worktree_" + entry.worktree.state);
    const checked = uploads.check(ids, takenBy(entry));
    if (!checked.ok) return Promise.resolve(checked);
    const attachments = checked.value;
    if (entry.archivedAt !== null && atCap()) return capRefusal();
    missions.asked(session);
    const now = Date.now();
    const fresh = {
      lastActivity: now,
      unread: false,
      snoozedUntil: null,
      archivedAt: null,
      move: undefined,
    };
    if (betweenTurns(entry) || (entry.state !== "working" && entry.state !== "needs-you")) {
      beginTurn(entry, text, fresh, attachments, undefined, quotes);
      return done;
    }
    if (delivery === "start") {
      return refusal(
        "The session is working on a turn, so it cannot take a message",
        errorCode.sessionBusy,
      );
    }
    if (delivery === "steer" && !capabilitiesOf(entry).steer) {
      return refusal(unsupportedText, errorCode.unsupported);
    }
    const held = queueOf(session);
    if (held.length >= maxQueuedMessages) return refusal(queueFullText, errorCode.queueFull);
    const added: QueueEntry = {
      id: `q${++queued}`,
      kind: delivery === "steer" ? "steer" : "follow-up",
      text,
      at: now,
      ...(attachments.length && { attachments }),
    };
    uploads.mark(attachments, "queued");
    publish({ sessions: [{ ...withQueue(entry, [...held, added]), ...fresh } as Session] });
    return done;
  }

  const atCap = () =>
    state.sessions.filter((session) => session.archivedAt === null).length >= maxSessions;

  const capRefusal = () =>
    refusal<void>(
      `This connection already has ${maxSessions.toLocaleString("en-GB")} sessions that are not archived, its most. Archive some to make room.`,
      errorCode.tooManySessions,
    );

  function gated(
    action: RowAction | "mark seen",
    session: string,
    run: (entry: Session) => Promise<Outcome<void>>,
  ): Promise<Outcome<void>> {
    const act = (refused: Failure | undefined): Promise<Outcome<void>> => {
      if (refused) return Promise.resolve({ ok: false, failure: refused });
      const entry = findAny(session);
      return entry ? run(entry) : noSuchSession(session);
    };
    const verdict = options.gate?.(action, session);
    return verdict instanceof Promise ? verdict.then(act) : act(verdict);
  }

  function change(entry: Session, fields: Partial<Session>): Promise<Outcome<void>> {
    const next = { ...entry, ...fields } as Session;
    if (JSON.stringify(next) !== JSON.stringify(entry)) publish({ sessions: [next] });
    return done;
  }

  const refuseArchived = (entry: Session, what: "pinned" | "snoozed") =>
    entry.archivedAt === null
      ? undefined
      : refusal<void>(
          `The session is archived, so it cannot be ${what}`,
          errorCode.sessionArchived,
        );

  function pin(id: string, pinned: boolean, restore?: number) {
    return gated(pinned ? "pin" : "unpin", id, (entry) => {
      if (!pinned) return change(entry, { pinnedAt: null });
      return (
        refuseArchived(entry, "pinned") ??
        change(entry, { pinnedAt: entry.pinnedAt ?? restore ?? Date.now() })
      );
    });
  }

  function snooze(id: string, until: number | null, expected?: number | null) {
    return gated(until === null ? "wake" : "snooze", id, (entry) => {
      if (expected !== undefined && entry.snoozedUntil !== expected)
        return Promise.resolve(failed<void>("The snooze has changed.", "session_busy"));
      if (until === null) return change(entry, { snoozedUntil: null });
      const now = Date.now();
      if (until !== untilWoken && (until <= now || until > now + maxSnoozeMs)) {
        return refusal(
          "A session is snoozed until a time after now and at most 366 days after now",
          errorCode.invalidParams,
        );
      }
      return refuseArchived(entry, "snoozed") ?? change(entry, { snoozedUntil: until });
    });
  }

  function goOn(id: string, on: boolean) {
    return gated("go on", id, (entry) => {
      const resetsAt = entry.limitWait?.resetsAt ?? null;
      if (on && resetsAt === null)
        return refusal("This session cannot go on by itself", errorCode.conflict);
      if (!entry.limitWait) return done;
      return change(entry, { limitWait: { resetsAt, action: on ? "continue" : "none" } });
    });
  }

  const groups = new Map<string, symbol>();
  function archive(id: string, archived: boolean) {
    return gated(archived ? "archive" : "unarchive", id, (entry) => {
      if (!archived && entry.archivedAt === null) return done;
      const all = [...state.sessions, ...hidden.values()];
      const descendants = families(all).descendants.get(id) ?? [];
      const group = archived ? Symbol() : groups.get(id);
      const affected = [entry, ...descendants].filter((row) =>
        archived
          ? row.archivedAt === null
          : row.id === id || (row.archivedAt !== null && group && groups.get(row.id) === group),
      );
      if (affected.some((row) => row.state === "working" || row.state === "needs-you" || row.hold))
        return refusal(
          "The session is working on a turn, so it cannot be archived until the turn ends",
          errorCode.sessionBusy,
        );
      if (
        !archived &&
        state.sessions.filter((row) => row.archivedAt === null).length + affected.length >
          maxSessions
      )
        return capRefusal();
      const fields = archived
        ? { archivedAt: Date.now(), pinnedAt: null, snoozedUntil: null }
        : { archivedAt: null, move: undefined };
      for (const row of affected) {
        if (archived && group) groups.set(row.id, group);
        else groups.delete(row.id);
      }
      if (affected.length) publish({ sessions: affected.map((row) => ({ ...row, ...fields })) });
      return done;
    });
  }

  function rename(id: string, title: string, expected?: string) {
    return gated("rename", id, (entry) => {
      if (expected !== undefined && expected !== entry.title)
        return Promise.resolve(failed<void>("The session name has changed.", "session_busy"));
      const checked = checkTitle(title);
      if ("failure" in checked) return Promise.resolve({ ok: false, failure: checked.failure });
      missions.named(id, checked.title);
      return change(entry, { title: checked.title });
    });
  }

  function markUnread(id: string) {
    return gated("mark as unread", id, (entry) => {
      userMarks.add(id);
      return change(entry, { unread: true });
    });
  }

  function markSeen(id: string) {
    return gated("mark seen", id, (entry) =>
      userMarks.has(id) ? done : change(entry, { unread: false }),
    );
  }

  function allArchived(): Session[] {
    return [
      ...hidden.values(),
      ...state.sessions.filter((session) => session.archivedAt !== null),
    ].sort((a, b) => compareArchived(placeOf(a), placeOf(b)));
  }

  function giveOut(sessions: readonly Session[]) {
    publish(
      { sessions },
      sessions.map((session) => session.id),
    );
  }

  function loadArchived() {
    if (pagesLoading || end === null) return;
    const after = end;
    pagesLoading = true;
    pagesFailure = null;
    publish({});
    const load = (refused: Failure | undefined) => {
      pagesLoading = false;
      if (refused) {
        pagesFailure = refused;
        publish({});
        return;
      }
      const rest = allArchived().filter(
        (session) => after === undefined || compareArchived(placeOf(session), after) > 0,
      );
      const page = rest.slice(0, mockArchivedPageSize);
      end = rest.length > page.length ? placeOf(page.at(-1)!) : null;
      giveOut(page);
    };
    const verdict = options.gate?.("load archived", null);
    void Promise.resolve(verdict).then(load);
  }

  function searchArchived(text: string): Promise<Outcome<readonly Session[]> | null> {
    const token = ++searchToken;
    const search = (refused: Failure | undefined): Outcome<readonly Session[]> | null => {
      if (token !== searchToken) return null;
      if (refused) return { ok: false, failure: refused };
      const found = archiveHits(
        allArchived().filter((session) =>
          sessionMatches(session, projectName(state, session.project), text),
        ),
        text,
      );
      giveOut(found);
      return ok(found.map((session) => find(session.id) ?? session));
    };
    return Promise.resolve(options.gate?.("search archived", null)).then(search);
  }

  const searchInside: SearchInside = (text, answer, within) => {
    const whose = { computer: "", name: "" };
    const word = text.trim().toLowerCase();
    let stopped = false;
    answer({ ...whose, state: "searching" });
    void Promise.resolve(options.gate?.("search inside", null)).then((refused) => {
      if (stopped) return;
      if (refused) return answer({ ...whose, state: "failed" });
      const every = [...state.sessions, ...allArchived()];
      const found = every.flatMap((session) => {
        const item = (timelines.get(session.id)?.items ?? []).findLast(
          (item): item is Extract<TimelineItem, { kind: "user" | "agent" }> =>
            (item.kind === "user" || item.kind === "agent") &&
            item.text.toLowerCase().includes(word),
        );
        if (!item) return [];
        const at = item.text.toLowerCase().indexOf(word);
        const line = [
          { text: (at > 24 ? "…" : "") + item.text.slice(Math.max(0, at - 24), at), found: false },
          { text: item.text.slice(at, at + word.length), found: true },
          { text: item.text.slice(at + word.length), found: false },
        ].filter((piece) => piece.text);
        return [{ session, seq: item.seq, time: item.time, line }];
      });
      const places = within ? placesWithin(found, every, within.mission) : found;
      giveOut(places.map((place) => place.session).filter((row) => row.archivedAt !== null));
      answer({ ...whose, state: "found", complete: true, places });
    });
    return () => {
      stopped = true;
    };
  };

  function readQueue(session: string): Promise<Outcome<readonly QueueEntry[]>> {
    return findAny(session) ? Promise.resolve(ok(queueOf(session))) : noSuchSession(session);
  }

  function unqueue(session: string, entry: string): Promise<Outcome<void>> {
    const found = find(session);
    if (!found) return noSuchSession(session);
    const held = queueOf(session);
    const target = held.find((candidate) => candidate.id === entry);
    if (!target) return refusal(leftQueueText, errorCode.notFound);
    if (target.kind === "steer") return refusal(alreadySentText, errorCode.alreadySent);
    uploads.mark(target.attachments ?? [], "pending");
    const removals = taken.get(session) ?? new Map<string, Removed>();
    removals.set(entry, removedFrom(putBack(held, [...removals.values()]), target));
    taken.set(session, removals);
    return setQueue(
      found,
      held.filter((candidate) => candidate !== target),
    );
  }

  /** Runs `act` on a waiting message, unless the agent has it. */
  function onWaiting(
    session: string,
    entry: string,
    act: (
      found: Session,
      held: readonly QueueEntry[],
      target: QueueEntry,
    ) => Promise<Outcome<void>>,
  ): Promise<Outcome<void>> {
    const found = find(session);
    if (!found) return noSuchSession(session);
    const held = queueOf(session);
    const target = held.find((candidate) => candidate.id === entry);
    if (!target) return refusal(leftQueueText, errorCode.notFound);
    if (target.kind === "steer") return refusal(alreadySentText, errorCode.alreadySent);
    return act(found, held, target);
  }

  function setQueue(session: Session, entries: readonly QueueEntry[]) {
    publish({ sessions: [withQueue(session, entries)] });
    return done;
  }

  const editQueued: SessionSource["editQueued"] = (session, entry, text, ids, revision) =>
    onWaiting(session, entry, (found, held, target) => {
      if ((revision ?? 0) !== (target.revision ?? 0))
        return refusal("This message changed while you were editing it.", errorCode.conflict);
      const attachments = (target.attachments ?? []).filter(({ id }) => ids.includes(id));
      const { attachments: _all, ...rest } = target;
      const changed = {
        ...rest,
        text,
        revision: (revision ?? 0) + 1,
        ...(attachments.length && { attachments }),
      };
      return setQueue(
        found,
        held.map((candidate) => (candidate === target ? changed : candidate)),
      );
    });

  const moveQueued: SessionSource["moveQueued"] = (session, entry, before) =>
    onWaiting(session, entry, (found, held, target) =>
      setQueue(found, moved(held, target, before)),
    );

  const sendQueued: SessionSource["sendQueued"] = (session, entry) =>
    onWaiting(session, entry, (found, held, target) => {
      if (agentRunning(found)) {
        if (!capabilitiesOf(found).steer) return refusal(unsupportedText, errorCode.unsupported);
        return setQueue(
          found,
          held.map((other) => (other === target ? { ...other, kind: "steer" as const } : other)),
        );
      }
      uploads.mark(target.attachments ?? [], "sent");
      beginTurn(
        withQueue(
          found,
          held.filter((other) => other !== target),
        ),
        target.text,
        { lastActivity: Date.now(), unread: false, snoozedUntil: null },
        target.attachments,
      );
      return done;
    });

  const restoreQueued: SessionSource["restoreQueued"] = (session, entry) => {
    const found = find(session);
    if (!found) return noSuchSession(session);
    const removals = taken.get(session);
    const removed = removals?.get(entry);
    if (!removals || !removed)
      return refusal("The removed message can no longer be put back", "not_found");
    const restored = putBack(queueOf(session), [...removals.values()], entry);
    removals.delete(entry);
    uploads.mark(removed.entry.attachments ?? [], "queued");
    return setQueue(found, restored);
  };

  function modelRefusal(
    agent: string,
    capabilities: AgentCapabilities,
    model: string | null,
    level: string | null,
  ) {
    if (!capabilities.models) return { message: unsupportedText, code: errorCode.unsupported };
    if (model === null) {
      return level === null
        ? undefined
        : { message: "Expected a model with a thinking level", code: errorCode.invalidParams };
    }
    const listed = offeredModels(agent).find((candidate) => candidate.id === model);
    if (!listed) {
      return {
        message: `The agent does not list the model ${model}`,
        code: errorCode.modelUnavailable,
      };
    }
    if (model.startsWith("refuse-")) {
      return { message: `The agent refused the model ${model}`, code: errorCode.modelUnavailable };
    }
    if (level !== null && !listed.levels.some((candidate) => candidate.id === level)) {
      return {
        message: `The model ${model} does not offer the thinking level ${level}`,
        code: errorCode.modelUnavailable,
      };
    }
    return undefined;
  }

  function listModels(agentId: string): Promise<Outcome<readonly Model[]>> {
    const listed = agents.find((candidate) => candidate.id === agentId);
    if (!listed) {
      return refusal(`No agent has the id ${JSON.stringify(agentId)}`, errorCode.unknownAgent);
    }
    if (!listed.capabilities.models) return refusal(unsupportedText, errorCode.unsupported);
    return Promise.resolve(ok(offeredModels(agentId)));
  }

  function offeredModels(agent: string): readonly Model[] {
    const listed = models[agent] ?? [];
    const added = state.settings?.agentPreferences?.[agent]?.added ?? [];
    if (added.length === 0) return listed;
    const merged = withAddedModels(
      listed.map((model) => ({
        id: model.id,
        name: model.name,
        description: model.description,
        ...(model.provider !== undefined && { provider: model.provider }),
        default: model.isDefault,
        thinkingLevels: [],
        defaultThinkingLevel: null,
      })),
      added,
    );
    const kept = new Set(merged.map((model) => model.id));
    return [
      ...listed.filter((model) => kept.has(model.id)),
      ...merged
        .filter((model) => model.added)
        .map((model) => ({
          id: model.id,
          name: model.name,
          description: null,
          ...(model.provider !== undefined && { provider: model.provider }),
          isDefault: false,
          added: true,
          levels: [],
        })),
    ];
  }

  function turnedOff(agent: string, project: string) {
    return !folderAgentEnabled(
      state.settings,
      state.projects.find((row) => row.id === project),
      agent,
    );
  }

  function switchAgent(
    session: string,
    agent: string,
    giveSummary?: boolean,
  ): Promise<Outcome<void>> {
    const entry = findAny(session);
    if (!entry) return noSuchSession(session);
    const startAnew = giveSummary !== undefined;
    if (startAnew && entry.agent !== agent)
      return refusal("The session now runs another agent.", errorCode.invalidParams);
    if (!startAnew && entry.agent === agent) return done;
    const block = switchBlock(entry, startAnew);
    if (block) return refusal(block.message, block.code);
    if (turnedOff(agent, entry.project)) return refusal(turnedOffText, errorCode.agentUnavailable);
    const chosen = agents.find((candidate) => candidate.id === agent);
    if (!chosen || !canRun(chosen))
      return refusal(chosen?.message || "Agent unavailable", errorCode.agentUnavailable);
    const mode = switchMode(entry, chosen, findAny);
    if (mode === null) return refusal(chosen.name + noSwitchMode, errorCode.modeUnavailable);

    const messages = timeline(session).items.filter(
      (item) => item.kind === "user" || item.kind === "agent",
    );
    const lines: string[] = [];
    let remaining = maxHandoverLength;
    for (const message of messages.reverse()) {
      const line = (message.kind === "user" ? "You" : message.author) + ": " + message.text;
      remaining -= Array.from(line).length + (lines.length ? 1 : 0);
      if (remaining < 0) break;
      lines.push(line);
    }
    back.settle(session);
    write(session, {
      id: freshPrefix(session) + "switch",
      time: Date.now(),
      kind: "agent-switch",
      from: { id: entry.agent, name: entry.agentName },
      to: { id: agent, name: chosen.name },
      handover:
        giveSummary === false
          ? noHandover
          : lines.reverse().join("\n") || "No messages in this sample record.",
      leftOut: giveSummary === false ? 0 : messages.length - lines.length,
    });
    publish({
      sessions: [
        {
          ...entry,
          agent,
          agentName: chosen.name,
          wentBack: undefined,
          mode: startAnew ? entry.mode : (mode ?? entry.mode),
          model: startAnew ? entry.model : null,
          thinkingLevel: startAnew ? entry.thinkingLevel : null,
          ultracode: startAnew ? entry.ultracode : undefined,
          fast: startAnew ? entry.fast : undefined,
          context: null,
          limitWait: null,
        },
      ],
    });
    return done;
  }

  function setModel(
    session: string,
    model: string | null,
    level: string | null,
    ultracode?: boolean,
    fast?: boolean,
    contextTier?: string | null,
  ): Promise<Outcome<void>> {
    const entry = find(session);
    if (!entry) return noSuchSession(session);
    const refused = modelRefusal(entry.agent, capabilitiesOf(entry), model, level);
    if (refused) return refusal(refused.message, refused.code);
    publish({
      sessions: [
        {
          ...entry,
          model,
          thinkingLevel: level,
          contextTier:
            contextTier === undefined && model === entry.model ? entry.contextTier : contextTier,
          ultracode: ultracode ?? entry.ultracode,
          fast: fast ?? (entry.model === model && entry.fast),
        },
      ],
    });
    return done;
  }

  function compact(session: string): Promise<Outcome<void>> {
    const entry = find(session);
    if (!entry) return noSuchSession(session);
    if (!capabilitiesOf(entry).compact) return refusal(unsupportedText, errorCode.unsupported);
    if (entry.state === "working" || entry.state === "needs-you") {
      return refusal(
        "The session is working on a turn, so it cannot compact its conversation",
        errorCode.sessionBusy,
      );
    }
    if (entry.state === "idle") {
      return refusal(
        "The session has no conversation to compact yet: send it a message first",
        errorCode.invalidParams,
      );
    }
    const before = entry.context?.used ?? null;
    const after = before === null ? null : Math.round(before * compactedShare);
    compacting.set(session, after);
    publish({
      sessions: [
        { ...entry, limitWait: undefined, state: "working", lastActivity: Date.now() } as Session,
      ],
    });
    play({ session, steps: compactionTurn(replyContext(session), before, after) });
    return done;
  }

  function makePrivateFolder(session: string) {
    const id = "private-" + session;
    publish({
      projects: [
        {
          machine: "local",
          id,
          name: "Without a folder",
          path: "/data/without-folder/" + id,
          trust: "ask",
          withoutFolder: true,
        },
      ],
    });
    return id;
  }

  function startCoordinator({ id, title, folders, standIn, coordinator, createdAt }: Mission) {
    const session = `coordinator-${id}`;
    const folder = standIn?.includes("folder") ? makePrivateFolder(session) : folders[0]!;
    const chosen = agents.find((agent) => agent.id === coordinator.agent);
    const mode = startingMode(
      chosen?.modes?.map((entry) => entry.mode) ?? [],
      state.settings?.defaultPermissionMode ?? null,
    );
    publish({
      sessions: [
        {
          machine: "local",
          id: session,
          project: folder,
          agent: coordinator.agent,
          agentName: chosen?.name ?? coordinator.agent,
          mode,
          title,
          state: "idle",
          unread: false,
          pinnedAt: null,
          snoozedUntil: null,
          archivedAt: null,
          created: createdAt,
          lastActivity: createdAt,
          queue: { count: 0, version: 0 },
          model: coordinator.model,
          thinkingLevel: coordinator.thinkingLevel,
          context: null,
          hold: null,
          worktree: null,
          pullRequest: null,
          mission: { id },
        },
      ],
    });
    return { session, folder };
  }

  function startSession({
    project,
    agent: agentId,
    text,
    attachments,
    mode: wanted,
    model,
    thinkingLevel,
    ultracode,
    contextTier,
    copilotAgent,
    fast,
    worktree,
  }: StartRequest): Promise<StartOutcome> {
    const notStarted = (message: string, code: string): Promise<StartOutcome> =>
      Promise.resolve({ outcome: "not-started", failure: { message, code } });
    if (project !== "no-folder" && !state.projects.some((candidate) => candidate.id === project)) {
      return notStarted(`No folder has the id ${JSON.stringify(project)}`, errorCode.notFound);
    }
    if (turnedOff(agentId, project)) return notStarted(turnedOffText, errorCode.agentUnavailable);
    const chosen = agents.find((candidate) => candidate.id === agentId);
    if (chosen?.state !== "ready") {
      return notStarted(
        chosen?.message ?? `No agent has the id ${JSON.stringify(agentId)}`,
        errorCode.agentUnavailable,
      );
    }
    const offered = chosen.modes?.map((entry) => entry.mode) ?? [];
    if (wanted !== null && !offered.includes(wanted)) {
      return notStarted(
        `${chosen.name} does not offer the mode ${wanted}`,
        errorCode.modeUnavailable,
      );
    }
    const refused =
      model === null && thinkingLevel === null
        ? undefined
        : modelRefusal(chosen.id, chosen.capabilities, model, thinkingLevel);
    if (refused) return notStarted(refused.message, refused.code);
    const mode = wanted ?? startingMode(offered, state.settings?.defaultPermissionMode ?? null);
    let id: string;
    do id = `started-${++started}`;
    while (find(id));
    if (project === "no-folder") project = makePrivateFolder(id);
    const created = worktree ? trees.create(id, project, worktree, text) : null;
    if (created && !created.ok)
      return Promise.resolve({ outcome: "not-started", failure: created.failure });
    publish({
      sessions: [
        {
          machine: "local",
          id,
          project,
          agent: agentId,
          agentName: chosen.name,
          mode,
          title: "",
          state: "idle",
          unread: false,
          pinnedAt: null,
          snoozedUntil: null,
          archivedAt: null,
          created: Date.now(),
          lastActivity: Date.now(),
          queue: { count: 0, version: 0 },
          model,
          thinkingLevel,
          ...(contextTier && { contextTier }),
          ...(copilotAgent && { copilotAgent }),
          ...(ultracode && { ultracode }),
          ...(fast && (agentId === "claudecode" || agentId === "pi") && { fast }),
          context: null,
          hold: null,
          worktree: created?.value ?? null,
          pullRequest: null,
        },
      ],
    });
    return send(id, text, "start", attachments).then((sent) =>
      sent.ok
        ? { outcome: "started", session: id }
        : { outcome: "not-sent", session: id, failure: sent.failure },
    );
  }

  function stop(session: string): Promise<Outcome<void>> {
    for (const child of runningBelow(families(state.sessions), session)) void stopOne(child.id);
    return stopOne(session);
  }

  function stopOne(session: string): Promise<Outcome<void>> {
    const entry = find(session);
    if (!entry || (entry.state !== "working" && entry.state !== "needs-you")) return done;
    if (betweenTurns(entry)) {
      cancelExpiry(session);
      publish({ sessions: [{ ...entry, state: "stopped", hold: null }] });
      return done;
    }
    players.get(session)?.stop();
    for (const item of timelines.get(session)?.items ?? []) {
      if ((item.kind === "agent" || item.kind === "thinking") && item.streaming) {
        write(session, { ...item, streaming: false });
      }
      if (item.kind === "compaction" && item.status === "running") {
        write(session, { ...item, status: "cancelled" });
      }
      if (item.kind === "tool" && item.status === "running") {
        write(session, updateTool(item, { id: item.id, status: "cancelled" }));
      }
      if (item.kind === "request" && item.outcome === "open") {
        write(session, { ...item, outcome: "cancelled" } as ItemDraft);
      }
    }
    write(session, {
      id: `${freshPrefix(session)}end`,
      kind: "turn-end",
      outcome: "stopped",
      time: Date.now(),
    });
    setState(session, "stopped");
    return done;
  }

  function openRequest(session: string, request: string) {
    const item = latest(session, request);
    return item?.kind === "request" && item.outcome === "open" ? item : undefined;
  }

  function requestDetails(session: string, request: string): Promise<Outcome<Request>> {
    const item = latest(session, request);
    if (item?.kind !== "request") {
      return Promise.resolve(
        failed(
          `The session has no request with the id ${JSON.stringify(request)}`,
          errorCode.notFound,
        ),
      );
    }
    if (item.outcome !== "open") {
      return Promise.resolve(failed(requestClosedText, errorCode.requestClosed));
    }
    return Promise.resolve(ok({ ...item.details, id: item.request } as Request));
  }

  function answer(session: string, request: string, given: Answer): Promise<Outcome<void>> {
    const entry = find(session);
    const item = openRequest(session, request);
    if (entry?.state !== "needs-you" || !item) {
      return Promise.resolve(failed(requestClosedText, errorCode.requestClosed));
    }
    const record = closeRecord(item.details, given);
    if (!record) {
      return Promise.resolve(
        failed("The answer does not fit the request", errorCode.invalidParams),
      );
    }
    write(session, { ...item, ...record } as ItemDraft);
    if (record.details.kind === "trust") {
      void setProjectTrust(
        entry.project,
        given.kind === "trust" && given.trusted ? "trusted" : "untrusted",
      );
    }
    const next = timeline(session).items.find(
      (other) => other.kind === "request" && other.outcome === "open",
    );
    if (next?.kind === "request") {
      const { request: id, details, time: at, seq } = next;
      publish({ sessions: [{ ...entry, request: { id, kind: details.kind, at, seq } }] });
      return done;
    }
    setState(session, "working");
    if (!players.get(session)?.resume(request, record)) {
      play({ session, steps: agent.followUp(record, replyContext(session)) });
    }
    return done;
  }

  function setMode(session: string, mode: PermissionMode): Promise<Outcome<void>> {
    const entry = find(session);
    if (!entry) {
      return Promise.resolve(
        failed(`No session has the id ${JSON.stringify(session)}`, errorCode.notFound),
      );
    }
    const offered = agents.find((candidate) => candidate.id === entry.agent)?.modes;
    if (!offered?.some((candidate) => candidate.mode === mode)) {
      return Promise.resolve(
        failed(`The agent does not offer the mode ${mode}`, errorCode.modeUnavailable),
      );
    }
    publish({ sessions: [{ ...entry, mode }] });
    return done;
  }

  function setProjectTrust(id: string, trust: ProjectTrust): Promise<Outcome<void>> {
    const project = state.projects.find((candidate) => candidate.id === id);
    if (!project) {
      return Promise.resolve(
        failed(`No folder has the id ${JSON.stringify(id)}`, errorCode.notFound),
      );
    }
    publish({ projects: [{ ...project, trust }] });
    return done;
  }

  function changeProjectVariables(
    id: string,
    change: (env: readonly AgentVariable[]) => AgentVariable[],
  ): Promise<Outcome<void>> {
    const project = state.projects.find((candidate) => candidate.id === id);
    if (!project) {
      return Promise.resolve(
        failed(`No folder has the id ${JSON.stringify(id)}`, errorCode.notFound),
      );
    }
    const { env: before = [], ...rest } = project;
    const env = change(before);
    publish({ projects: [env.length ? { ...rest, env } : rest] });
    return done;
  }

  function setProjectSecret(
    id: string,
    name: string,
    value: string | null,
  ): Promise<Outcome<void>> {
    if (value !== null && Array.from(value).length < 4)
      return Promise.resolve(
        failed("A secret value needs at least four characters.", errorCode.invalidParams),
      );
    return changeProjectVariables(id, (env) => {
      if (value === null) return env.filter((row) => row.name !== name || "value" in row);
      return [...env.filter((row) => row.name !== name), { name, secret: true }];
    });
  }

  function projectRemoval(id: string): Promise<Outcome<ProjectRemoval>> {
    const project = state.projects.find((candidate) => candidate.id === id);
    if (!project) {
      return Promise.resolve(
        failed(`No folder has the id ${JSON.stringify(id)}`, errorCode.notFound),
      );
    }
    const owned = state.sessions.filter((session) => session.project === id);
    return Promise.resolve(
      ok({
        sessions: owned.length,
        running: owned.filter((session) => agentRunning(session)).length,
        terminals: 0,
        automations: 0,
        variables: project.env?.length ?? 0,
        worktrees: owned.filter((session) => session.worktree?.state === "ready").length,
        kept: { count: 0, listed: [] },
      }),
    );
  }

  function removeProject(id: string): Promise<Outcome<KeptWorktrees>> {
    const owned = state.sessions.filter((session) => session.project === id).map(({ id }) => id);
    if (state.projects.some((project) => project.id === id)) {
      for (const session of owned) {
        players.get(session)?.stop();
        cancelExpiry(session);
        queues.delete(session);
      }
      publish({ removedProjects: [id], removedOnServer: [id], removedSessions: owned });
    }
    return Promise.resolve(ok({ count: 0, listed: [] }));
  }

  let titleKeySet = false;
  let limits: Result<"usage.limitSource"> = {
    address: null,
    name: null,
    enabled: false,
    keySet: false,
  };
  let recordReceiver: Result<"record.receiver"> = { address: null, keySet: false };

  const sharedSettings: Partial<MachineSettings> = {};

  function followSharedSettings(names: string[]): Promise<Outcome<void>> {
    if (state.settings?.onlyHere) {
      const back = Object.fromEntries(
        Object.entries(sharedSettings).filter(([name]) => names.includes(name)),
      );
      const onlyHere = state.settings.onlyHere.filter((name) => !names.includes(name));
      publish({ settings: { ...state.settings, ...back, onlyHere } });
    }
    return done;
  }

  function updateSettings({
    scope,
    changed: _,
    ...change
  }: SettingsChange): Promise<Outcome<void>> {
    if (
      !state.settings ||
      ("allowPortForwardStreams" in change &&
        state.settings.allowPortForwardStreams === undefined) ||
      ("discoverSessionPorts" in change && state.settings.discoverSessionPorts === undefined)
    ) {
      return Promise.resolve(failed("The server does not keep settings, so they cannot change"));
    }
    const error = machineSettingsError(change);
    if (error) return Promise.resolve(failed(error, "invalid_params"));
    if ("titleInstructions" in change && !change.titleInstructions.trim())
      change.titleInstructions = "";
    if (
      "titleApi" in change &&
      (!change.titleApi ||
        change.titleApi.kind !== state.settings.titleApi?.kind ||
        change.titleApi.address !== state.settings.titleApi.address)
    ) {
      titleKeySet = false;
      if (state.settings.titleApi) {
        if (state.settings.titleWriter === "api") Object.assign(change, { titleWriter: null });
        for (const field of ["dictationWriter", "gitTextWriter"] as const) {
          const writer = state.settings[field];
          if (writer && "api" in writer) Object.assign(change, { [field]: null });
        }
      }
    }
    const before = state.settings.onlyHere;
    const names = Object.keys(change).filter(isFollowedSetting);
    const own = before?.filter((name) => scope !== "everywhere" || !names.some((n) => n === name));
    if (scope === "here" && own)
      for (const name of names)
        if (!own.includes(name)) {
          own.push(name);
          Object.assign(sharedSettings, { [name]: state.settings[name] });
        }
    if ("agentDetails" in change) details = change.agentDetails;
    publish({
      settings: { ...state.settings, ...change, ...(own && { onlyHere: own }) },
      sessions: state.sessions.filter((session) => named(session) !== session),
    });
    return done;
  }

  const launches = new Map<string, AgentLaunch>();
  function setAgentSecret(
    agent: string,
    name: string,
    value: string | null,
  ): Promise<Outcome<void>> {
    const preferences = state.settings?.agentPreferences;
    if (!state.settings || preferences === undefined)
      return Promise.resolve(failed("The server does not keep settings, so they cannot change"));
    const { env = [], ...rest } = preferences[agent] ?? {};
    const others = env.filter((row) => row.name !== name || (value === null && "value" in row));
    const rows = value === null ? others : [...others, { name, secret: true as const }];
    const preference = rows.length ? { ...rest, env: rows } : rest;
    publish({
      settings: { ...state.settings, agentPreferences: { ...preferences, [agent]: preference } },
    });
    return done;
  }

  function page(session: string, before: number | undefined): TimelinePage {
    const items = timelines.get(session)?.items ?? [];
    let end = items.length;
    if (before !== undefined) {
      let low = 0;
      while (low < end) {
        const middle = (low + end) >>> 1;
        if (items[middle]!.seq < before) low = middle + 1;
        else end = middle;
      }
    }
    const start = Math.max(0, end - pageSize);
    return { items: items.slice(start, end), hasOlder: start > 0 };
  }

  for (const [session, drafts] of Object.entries(sample.timelines ?? {})) {
    for (const draft of drafts) write(session, draft);
  }
  for (const script of sample.scripts ?? []) play(script);

  const { close: closeSideChats, ...sideChats } = mockSideChats(
    (id) => {
      const entry = find(id);
      if (!entry) return "Session not found.";
      if (entry.archivedAt !== null) return "This session is archived.";
      return capabilitiesOf(entry).sideChat ? undefined : unsupportedText;
    },
    write,
    (chat) => timeline(chat).listeners.size > 0,
  );
  const { settle: _settle, replace: _replace, ...goingBack } = back;
  const { start: clone, ...clones } = mockClones(
    folders,
    () => state.projects.length >= maxProjects,
  );
  const { closeMoves, ...moves } = mockMoves(
    options.computer ?? { network: mockNetwork(), id: newKey(), name: "Local" },
    {
      projectExists: (id) => state.projects.some((p) => p.id === id),
      sessions: () => state.sessions,
      agents,
      put: (sessions) => publish({ sessions }),
      write,
      copy: (row) => ({
        row,
        links: linked.read(row.id),
        items: timeline(row.id).items,
        queue: queueOf(row.id),
      }),
      receive: ({ row, items, queue, links }) => {
        if (links) linked.receive(row.id, links);
        for (const item of items) write(row.id, item);
        queues.set(row.id, queue);
      },
      archive: (id) => void archive(id, true),
    },
  );
  return {
    ...moves,
    forge(project) {
      let forge = forges.get(project);
      if (!forge) {
        forge = createMockForgeSource(
          project,
          () => state.sessions.find((s) => s.project === project)?.id,
          options.forgeLinksByNumber
            ? (number) =>
                state.sessions
                  .filter((s) => s.project === project && s.pullRequest?.number === number)
                  .map((s) => s.id)
            : undefined,
        );
        forges.set(project, forge);
      }
      return forge;
    },
    ...clones,
    ...sideChats,
    ...goingBack,
    webhooks: mockWebhooks(
      sample.projects.find((p) => !p.withoutFolder)?.id,
      async (hook, text) => {
        const reply = await startSession({
          ...hook,
          text,
          worktree: { base: { kind: "local", branch: "main" } },
        });
        if (reply.outcome !== "started") throw new Error(reply.failure.message);
        const session = find(reply.session);
        if (session) publish({ sessions: [{ ...session, webhook: hook.id }] });
        return reply.session;
      },
      newKey,
      options.webhookHub,
    ),
    schedules: mockSchedules(shownAtFirst.find((s) => !s.parent && s.archivedAt === null)),
    missions,
    putFile: (mission, file) => libraries.put(mission, file),
    askFor: (mission, ask) => missions.wants(mission, ask),
    canSignInMcp: true,
    ...mockDiscovery(
      () => state.mcp!,
      (mcp) => publish({ mcp }),
      (id) => state.projects.some((p) => p.id === id),
    ),
    changeMcp: mockMcp(
      () => state.mcp!,
      (mcp) => publish({ mcp }),
    ),
    close() {
      for (const player of players.values()) player.stop();
      for (const id of holdTimers.keys()) cancelExpiry(id);
      closeMoves();
      closeSideChats();
      listeners.clear();
    },
    startClone(input) {
      return clone(input, this.addProject);
    },
    getState: () => state,
    getConnection: () => sampleConnection,
    subscribeConnection: () => () => {},
    subscribeNotifications: () => () => {},
    retryConnection: () => {},
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    keep: (id, kept) =>
      gated(kept ? "keep in the list" : "take out of the list", id, (entry) =>
        change(entry, { kept: kept || undefined }),
      ),
    pin: (id, restore) => pin(id, true, restore),
    setAutoArchive: (id, neverAutoArchive) =>
      gated("change automatic archive for", id, (entry) => change(entry, { neverAutoArchive })),
    previewArchive: () => Promise.resolve(ok(0)),
    unpin: (id) => pin(id, false),
    canWriteTitles: (id) =>
      agents.some((agent) => agent.id === id && agent.state === "ready" && agent.canWriteTitles),
    suggestName: async (id, title) => {
      const next = "Update the tests";
      const result = await gated("suggest a new name for", id, (entry) => {
        if (entry.title !== title)
          return Promise.resolve(failed<void>("The session name has changed."));
        missions.named(id, next);
        return change(entry, { title: next });
      });
      return result.ok ? ok(next) : result;
    },
    rename,
    snooze,
    wake: (id, expected) => snooze(id, null, expected),
    goOn,
    archive: (id) => archive(id, true),
    privateFiles: async (id) => ok({ worktree: trees.deletion(id) }),
    deleteSession: async (id) => {
      const result = await gated("delete", id, (entry) => {
        if (entry.archivedAt === null)
          return refusal("Archive the session before deleting it.", errorCode.notAllowed);
        publish({ removedSessions: [id], deletedSessions: [id] });
        return done;
      });
      return result.ok ? ok({}) : result;
    },
    unarchive: (id) => archive(id, false),
    markRead: (id) => gated("mark as read", id, (entry) => change(entry, { unread: false })),
    markUnread,
    markSeen,
    loadArchived,
    searchArchived,
    searchInside,
    retain: () => {},
    showReference(id, settled) {
      const session = hidden.get(id);
      if (session) giveOut([session]);
      settled?.();
      return () => {};
    },
    listCommands,
    listCopilotAgents: async () => ok({ agents: [] }),
    listSkills,
    readSkill,
    findFiles,
    upload: uploads.upload,
    uploadRecording: uploads.uploadRecording,
    readRecording: uploads.readRecording,
    readMedia: async (source, part) => libraries.read(source, part),
    openMedia: async (source, name, version) => {
      const part = { offset: 0, length: 0, ...(version !== undefined && { version }) };
      const found = libraries.read(source, part);
      if (!found.ok) return found;
      const save = async () => {
        giveFile(name, new Blob([found.value.file.bytes]));
        return true;
      };
      return ok({ url: "", close: () => {}, save });
    },
    readPicture: uploads.readPicture,
    readVideo: uploads.readVideo,
    send,
    queue: readQueue,
    unqueue,
    editQueued,
    moveQueued,
    sendQueued,
    restoreQueued,
    listModels,
    switchAgent,
    restartAgent: (id) => {
      const session = findAny(id);
      if (!session) return noSuchSession(id);
      const reason = restartBlock(session, state.sessions, missions);
      return reason ? refusal(reason, errorCode.sessionBusy) : done;
    },
    setModel,
    compact,
    stop,
    async stopBackground(session, id) {
      const entry = find(session);
      if (!entry) return noSuchSession(session);
      const end = { at: Date.now(), how: "stopped" };
      const background = entry.background?.map((one) =>
        one.id === id && !one.end ? { ...one, canStop: false, end } : one,
      );
      return change(entry, { background });
    },
    listPorts: async () => ok([]),
    stopPort: async () => failed("There is no server running here."),
    async stopSubagent(session, item) {
      if (!sessionsStopSubagentParamsSchema.safeParse({ session, item }).success)
        return failed("Invalid session or subagent item.", errorCode.invalidParams);
      const entry = find(session);
      if (!entry) return noSuchSession(session);
      if (!capabilitiesOf(entry).stopSubagent)
        return failed(unsupportedText, errorCode.unsupported);
      const run = latest(session, item);
      if (run?.kind !== "subagent" || run.status !== "running")
        return failed("This subagent is not running.", errorCode.notFound);
      write(session, { ...run, status: "stopped" });
      return done;
    },
    answer,
    requestDetails,
    setMode,
    listPages(session) {
      return Promise.resolve(
        ok(
          timeline(session)
            .items.filter((item) => item.kind === "page")
            .slice(-maxPagesPerSession)
            .reverse()
            .map(pageRecord),
        ),
      );
    },
    restorePage(session, page, version) {
      const item = timeline(session).items.find(
        (item) => item.kind === "page" && item.page === page,
      );
      if (item?.kind !== "page" || !item.version || !item.versions || version > item.version)
        return Promise.resolve(failed("This version is not kept any more.", errorCode.notFound));
      const restored = {
        ...item,
        version: item.version + 1,
        versions: Math.min(item.versions + 1, maxPageVersions),
      };
      write(session, restored);
      return Promise.resolve(ok(pageRecord(restored)));
    },
    timelinePosition: (session, boundary) =>
      boundary === "visible" ? timeline(session).items.at(-1)?.seq : timeline(session).last,
    async findTimeline(session, query, before) {
      const { items, hasOlder } = page(session, before);
      const matches = items.flatMap((item) => {
        const count =
          item.kind === "page"
            ? Number(!item.removed && !!countOccurrences(item.title, query))
            : timelineWords(item).reduce((n, part) => n + countOccurrences(part, query), 0);
        return count ? [{ item: item.id, seq: item.seq, rev: item.rev, count }] : [];
      });
      return ok({ matches, ...(hasOlder && { before: items[0]!.seq }) });
    },
    fetchTimeline(session, before) {
      const result = page(session, before);
      if (before === undefined) return Promise.resolve(result);
      return new Promise((resolve) => setTimeout(() => resolve(result), olderPageDelay));
    },
    fetchEdits(session, before) {
      const tools = (timelines.get(session)?.items ?? []).filter(
        (item) => item.kind === "tool" && item.seq < before,
      ) as ToolCall[];
      const page: EditsPage = {
        items: tools.filter((item) => item.tool.kind === "edit"),
        hasOlder: false,
        commandsRan: tools.some(
          (item) => item.tool.kind === "command" && item.status !== "declined",
        ),
      };
      return new Promise((resolve) => setTimeout(() => resolve(page), olderPageDelay));
    },
    subscribeTimeline(session, listener) {
      const stored = timeline(session);
      const subscription = { ...listener };
      stored.listeners.add(subscription);
      return () => {
        stored.listeners.delete(subscription);
      };
    },
    listFolder: (params) => Promise.resolve(folders.list(params)),
    findGitFolders: (place) => Promise.resolve(folders.repositories(Date.now(), place)),
    ...mockRepositories(options.repositories, () => clones.getClones().clones),
    listCli: async () => ok({ missing: false, conversations: [] }),
    continueCli: async () => failed("This conversation is no longer available."),
    projectPlaces: () =>
      Promise.resolve(
        folders.places(Date.now(), state.settings?.projectsFolder ?? newProjectsFolder),
      ),
    projectMissing: async () => ok(false),
    async moveToFolder(id, project, destination) {
      const row = find(id);
      if (
        !row ||
        row.project !== project ||
        row.archivedAt !== null ||
        row.state === "working" ||
        row.state === "needs-you"
      )
        return failed("This session cannot move right now.");
      const target = state.projects.find((item) => item.id === destination);
      if (
        destination !== "no-folder" &&
        (!target || target.archived || target.withoutFolder || target.folderMissing)
      )
        return failed("This folder is unavailable.");
      const next = destination === "no-folder" ? makePrivateFolder(newKey()) : destination;
      publish({ sessions: [{ ...row, project: next, worktree: null }] });
      return ok(next);
    },
    continueWithoutFolder: async () => failed("This folder is still here."),
    relocateProject: async () => failed("This folder is still here."),
    async holdsSomethingToTrust(id) {
      const project = state.projects.find((candidate) => candidate.id === id);
      return ok(project !== undefined && folders.holdsInstructions(project.path));
    },
    addProject(path) {
      const checked = folders.checkProjectFolder(path);
      if (!checked.ok) return Promise.resolve(checked);
      const real = checked.value;
      const existing = state.projects.find((project) => project.path === real);
      if (existing) {
        return Promise.resolve(
          failed(`${real} is already added, as ${existing.name}`, errorCode.alreadyAdded),
        );
      }
      if (state.projects.length >= maxProjects) {
        return Promise.resolve(
          failed(
            `The server already holds ${maxProjects} folders, its most, so ${real} cannot be added`,
            errorCode.tooManyProjects,
          ),
        );
      }
      let id: string;
      do id = `added-${++added}`;
      while (state.projects.some((project) => project.id === id));
      const project: Project = {
        machine: "local",
        id,
        name: projectNameFor(real),
        path: real,
        trust: state.settings?.defaultProjectTrust ?? "ask",
      };
      publish({ projects: [project] });
      return Promise.resolve(ok(project));
    },
    createProject({ name, parent, session }) {
      const checked = folders.checkParent(parent ?? state.settings?.projectsFolder ?? undefined);
      if (!checked.ok) return Promise.resolve(checked);
      if (!folders.make(checked.value, name, repo()))
        return Promise.resolve(
          failed(
            `A file or folder named ${name} is already in that folder.`,
            errorCode.alreadyExists,
          ),
        );
      if (session) {
        const original = state.projects.find(
          (row) => row.id === find(session)?.project && row.withoutFolder,
        );
        if (!original) return Promise.resolve(failed("This session already has a folder."));
        const project: Project = {
          machine: original.machine,
          id: original.id,
          name,
          path: entryPath(checked.value, name),
          trust: original.trust,
        };
        publish({ projects: [project] });
        return Promise.resolve(ok({ project }));
      }
      return this.addProject(entryPath(checked.value, name)).then((added) => {
        if (!added.ok) return added;
        const project: Project = { ...added.value, trust: "trusted" };
        publish({ projects: [project] });
        return ok({ project });
      });
    },
    freeName: async ({ name, parent }) =>
      folders.freeName(name, parent, state.settings?.projectsFolder ?? undefined),
    async bringProject({ address, folder }) {
      const here = state.projects.find((project) =>
        address === undefined
          ? project.sharedKey === `folder:${folder}`
          : project.address === address,
      );
      if (here) return ok({ project: here.id });
      if (address === undefined)
        return failed(
          `There is no folder ${folder} in the usual places on this computer.`,
          errorCode.notFound,
        );
      const begun = await this.startClone({ url: address });
      return begun.ok ? ok({ clone: begun.value }) : begun;
    },
    async setProjectApart(id, apart) {
      const project = state.projects.find((candidate) => candidate.id === id);
      if (!project) return failed("This folder is gone.", errorCode.notFound);
      const { apart: _before, ...rest } = project;
      publish({ projects: [{ ...rest, ...(apart && { apart }) }] });
      return ok(undefined);
    },
    favicon: () => Promise.resolve(ok(null)),
    projectIcon: (id) => {
      const project = state.projects.find((project) => project.id === id);
      if (project?.folderMark) return project.folderMark;
      const chosen = project?.icon ?? project?.repositoryDefaults?.icon;
      if (chosen === letterIcon) return null;
      const pictures = options.iconChoices?.[id];
      return chosen === undefined
        ? (options.projectIcons?.[id] ?? pictures?.[0]?.url ?? null)
        : (pictures?.find(({ path }) => path === chosen)?.url ?? null);
    },
    watchProjectIcon(id, listener) {
      const changed = ({ projects }: SourceChange) => {
        if (projects.some((project) => project.id === id)) listener();
      };
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
      };
    },
    listProjectIcons: (id) => Promise.resolve(ok(options.iconChoices?.[id] ?? [])),
    reviewRepositoryCommand(id, command, allow) {
      const project = state.projects.find((row) => row.id === id);
      const repository = project?.repositoryDefaults;
      if (!project || !repository)
        return Promise.resolve(failed("Commands changed.", errorCode.conflict));
      const commands = repository.commands.map((row) =>
        row.command === command
          ? { command, state: allow ? ("approved" as const) : ("pending" as const) }
          : row,
      );
      publish({ projects: [{ ...project, repositoryDefaults: { ...repository, commands } }] });
      return done;
    },
    setProjectChoices(
      id,
      {
        agentOverride,
        startAgent,
        startMode,
        icon,
        folderMark,
        commands,
        gitText,
        gitAutoPull,
        titleInstructions,
        agentBrowserAccess,
      },
    ) {
      const project = state.projects.find((candidate) => candidate.id === id);
      if (!project)
        return Promise.resolve(
          failed(`No folder has the id ${JSON.stringify(id)}`, errorCode.notFound),
        );
      const next = { ...project };
      if (commands)
        next.commands = commands.map(({ name, line, page, setup, waitForSetup, cleanup }) => ({
          ...(cleanup && { cleanup }),
          name,
          line,
          ...(setup && { setup }),
          ...(setup && waitForSetup && { waitForSetup }),
          ...(page && { page }),
        }));
      if (gitAutoPull === null) delete next.gitAutoPull;
      else if (gitAutoPull !== undefined) next.gitAutoPull = gitAutoPull;
      if (gitText) next.gitText = gitText;
      if (agentBrowserAccess === null) delete next.agentBrowserAccess;
      else if (agentBrowserAccess !== undefined) next.agentBrowserAccess = agentBrowserAccess;
      if (titleInstructions !== undefined) {
        const error = machineSettingsError({ titleInstructions });
        if (error) return Promise.resolve(failed(error, "invalid_params"));
        if (titleInstructions.trim()) next.titleInstructions = titleInstructions;
        else delete next.titleInstructions;
      }
      if (agentOverride) {
        const { agent, enabled } = agentOverride;
        next.agentOverrides = { ...project.agentOverrides };
        if (enabled === null) delete next.agentOverrides[agent];
        else next.agentOverrides[agent] = enabled;
        if (!Object.keys(next.agentOverrides).length) delete next.agentOverrides;
      }
      if (startAgent) next.startAgent = startAgent;
      else if (startAgent === null) delete next.startAgent;
      if (startMode) next.startMode = startMode;
      else if (startMode === null) delete next.startMode;
      if (typeof icon === "string") next.icon = icon;
      else if (icon === null) delete next.icon;
      if (folderMark) next.folderMark = folderMark;
      else if (icon !== undefined || folderMark === null) delete next.folderMark;
      publish({ projects: [next] });
      return done;
    },
    setProjectArchived(id, archived) {
      const project = state.projects.find((row) => row.id === id);
      if (!project || project.withoutFolder)
        return Promise.resolve(failed("This folder is unavailable.", errorCode.notFound));
      const next = { ...project };
      if (archived) next.archived = true;
      else delete next.archived;
      publish({ projects: [next] });
      return done;
    },
    renameProject(id, name) {
      const checked = checkName(name);
      if ("failure" in checked) return Promise.resolve({ ok: false, failure: checked.failure });
      const project = state.projects.find((candidate) => candidate.id === id);
      if (!project) {
        return Promise.resolve(
          failed(`No folder has the id ${JSON.stringify(id)}`, errorCode.notFound),
        );
      }
      if (project.name !== checked.name)
        publish({ projects: [{ ...project, name: checked.name }] });
      return Promise.resolve(ok(undefined));
    },
    setProjectTrust,
    listFolderApprovals: () => Promise.resolve(ok([])),
    revokeFolderApprovals: () => Promise.resolve(ok(undefined)),
    setProjectVariables: (id: string, env: AgentVariable[]) =>
      changeProjectVariables(id, () => env),
    setProjectSecret,
    projectRemoval,
    removeProject,
    ...trees.actions,
    updateSettings,
    checkWindowsShells: () => done,
    followSharedSettings,
    titleApiState: async () => ({
      ok: true,
      value: {
        keySet: titleKeySet,
        canWriteTitles:
          !!state.settings?.titleApi && (state.settings.titleApi.kind === "openai" || titleKeySet),
      },
    }),
    checkTitleApi: async ({ endpoint, key, model }) => {
      const saved = state.settings?.titleApi;
      const api = endpoint ?? saved;
      if (!api) return failed("Set a model API connection first.");
      const stored =
        key === undefined &&
        api.kind === saved?.kind &&
        api.address === saved.address &&
        titleKeySet;
      if (api.kind === "anthropic" && !key && !stored) return failed("Anthropic needs a key.");
      return ok(
        model
          ? { models: [], respondingModel: model }
          : { models: ["sample-small", "sample-large"] },
      );
    },
    setTitleKey: ({ kind, address }) => {
      const saved = state.settings?.titleApi;
      if (saved?.kind !== kind || saved.address !== address)
        return Promise.resolve(failed("The connection changed."));
      titleKeySet = true;
      return done;
    },
    removeTitleKey: () => {
      titleKeySet = false;
      return done;
    },
    getLaunch: (agent) => Promise.resolve(ok(launches.get(agent) ?? { command: null, args: [] })),
    setLaunch: ({ agent, command, args }) => {
      launches.set(agent, { command, args });
      return Promise.resolve(ok({ command, args }));
    },
    setAgentSecret,
    ...mockUsage(agents, {
      sources: options.usageSources,
      answers: () => state.settings?.usageSources,
      ownName: (agent) => details?.[agent]?.name,
    }),
    computerProcesses: async () => ok({ sampledAt: Date.now(), processes: [] }),
    stopProcess: async () => failed("There is no server running here."),
    computerUse: () =>
      Promise.resolve(ok({ lowDisk: false, lowMemory: false, sessions: [], other: {} })),
    diagnostics: ({ range }) =>
      Promise.resolve(ok(sampleDiagnostics(range, sample.sessions, Date.now()))),
    exportRecord: (hours) => Promise.resolve(ok({ text: '{"whaleshark":"record"}\n', hours })),
    limitSource: async () => ok(limits),
    setLimitSource: async ({ address, key, name }) => {
      limits = {
        address,
        name: name ?? new URL(address).host,
        enabled: true,
        keySet: !!key || (key === undefined && address === limits.address && limits.keySet),
      };
      return ok(undefined);
    },
    enableLimitSource: async (enabled) => {
      limits = { ...limits, enabled };
      return ok(undefined);
    },
    disconnectLimitSource: async () => {
      limits = { ...limits, enabled: false, keySet: false };
      return ok(undefined);
    },
    customLimits: async () => ok({ source: null }),
    recordReceiver: () => Promise.resolve(ok(recordReceiver)),
    setRecordReceiver: ({ address, key }) => {
      const keySet = key ? true : key === undefined && recordReceiver.keySet;
      recordReceiver = { address, keySet };
      return done;
    },
    removeRecordReceiver: () => {
      recordReceiver = { address: null, keySet: false };
      return done;
    },
    testRecordReceiver: () => done,
    usageReport: sampleReport(
      sample,
      () => state.settings?.priceOverrides ?? [],
      () => state.settings?.modelAliases ?? [],
    ),
    ...mockSetup(agents),
    forgeSignIn: () => options.forgeSignIn ?? null,
    acpOffers: async () => failed("Connect to a computer to inspect options."),
    changeAcp: async () => failed("Connect to a computer to add an agent."),
    listAgents: () =>
      Promise.resolve(
        ok(
          listedAgents().map((agent) =>
            state.settings?.checkAgentUpdates === false && agent.release
              ? { ...agent, release: undefined }
              : agent,
          ),
        ),
      ),
    startComparison: async () => failed("Connect to a computer to compare models."),
    startSession,
    watch({ session, number, on, repository }) {
      const row = find(session);
      if (!row) return refusal("Session not found.", "not_found");
      if (row.archivedAt !== null) return refusal("Session archived.", "session_archived");
      const several = linked.holds({ session, number, on, repository });
      const link = several ?? row.pullRequest;
      const stored = repositories.get(session);
      if (
        link?.number !== number ||
        (!several && stored !== undefined && stored !== keyForRepository(repository))
      )
        return refusal("The link changed.", "forge_conflict");
      if (link.state === "merged" || link.state === "closed")
        return refusal("The pull request is closed.", "pull_request_closed");
      const watch = on
        ? {
            state: "on",
            on,
            by: "person" as const,
            since: Date.now(),
            wakes: 0,
            pending: 0,
            lastWakeAt: null,
          }
        : null;
      if (several) linked.setWatch({ session, number, on, repository }, watch);
      else if (row.pullRequest)
        publish({ sessions: [{ ...row, pullRequest: { ...row.pullRequest, watch } }] });
      return Promise.resolve(ok({ watch }));
    },
    links: linked.links,
    setLinks: linked.setLinks,
    setGitLink(id, summary, repository) {
      const session = findAny(id);
      if (!session) return;
      const key = keyForRepository(repository);
      const previous = session.pullRequest;
      const same =
        previous && summary && previous.number === summary.number && repositories.get(id) === key;
      if (summary) repositories.set(id, key);
      else repositories.delete(id);
      const pullRequest = same ? { ...summary, watch: previous.watch } : summary;
      publish({ sessions: [{ ...session, pullRequest }] });
    },
    setPullRequest(id, pullRequest) {
      const session = findAny(id);
      if (session) publish({ sessions: [{ ...session, pullRequest }] });
    },
    put: ({ settings, projects = [], sessions = [] }) =>
      publish(
        { projects, sessions, ...(settings && { settings }) },
        sessions.map((session) => session.id),
      ),
    remove: ({ projects = [], sessions = [] }) => {
      for (const session of sessions) {
        players.get(session)?.stop();
        cancelExpiry(session);
        queues.delete(session);
      }
      publish({ removedProjects: projects, removedSessions: sessions });
    },
    write,
    play,
  };
}

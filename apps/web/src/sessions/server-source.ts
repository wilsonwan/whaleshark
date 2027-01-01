import { stream } from "../media";
import { createForgeServerSource } from "../forge/server-source";
import { createProjectIcons } from "../projects/icon-store";
import { browserKey, createFavorites } from "../new-session/favorites";
import { createMissions } from "./mission-store";
import { serverWebhooks } from "../webhooks";
import { createSchedules } from "../schedules/source";
import {
  signIn,
  stale,
  outcome as mcpOutcome,
  forOlderServer,
  uncertain,
  type Target,
  type Bridge,
  type Directory,
  definition,
} from "../mcp/source";
import type { FollowSlots } from "./follow-slots";
import { FollowedItems, KeptTimelines } from "./kept-timelines";
import { createMeasuring, endingOf } from "./measuring";
import { noMachine } from "../desktop/server";
import { reserveTransfer } from "../desktop";
import { serverClones } from "./server-clones";
import { terminalActivity } from "./terminal-activity";
import type {
  CommandChoice,
  Cursor,
  DirectoryChanged,
  Entity,
  EventData,
  MachineEntity,
  MethodName,
  Params,
  ProofPicture,
  Result,
  SessionEntity,
  TimelineChanged,
} from "@whaleshark/protocol";
import {
  computerProcessesFeature,
  agentUpdateChecksFeature,
  checkedSessionActionsFeature,
  checkedReadsFeature,
  worktreeCacheCleanupFeature,
  worktreePreparationFeature,
  worktreeSetupFeature,
  worktreeSetupWaitFeature,
  worktreeArchiveCommandFeature,
  terminalReadFeature,
  restorePinFeature,
  mcpAppsFeature,
  mcpCommandStartupFeature,
  mcpEditsFeature,
  changedQuickRepliesFeature,
  changedSettingsFeature,
  queueActionRevisionsFeature,
  agentLaunchFeature,
  changedVariablesFeature,
  replaceSideChatFeature,
  sideChatKeysFeature,
  sideChatListFeature,
  replaceVariableFeature,
  conversationSearchFeature,
  maxFoundSessions,
  missionConversationSearchFeature,
  projectChoicesFeature,
  projectRemovalCountFeature,
  faviconFeature,
  folderAgentsFeature,
  folderCustomIconsFeature,
  folderApprovalsFeature,
  GrowingItems,
  iconTypes,
  isTitle,
  methods,
  errorCode,
  forgeSignInFeature,
  forgeComparisonFeature,
  goingBackFeature,
  startAnewFeature,
  modelComparisonFeature,
  restartAgentFeature,
  moveProposalsFeature,
  sessionMoveFeature,
  sessionServersFeature,
  sessionMoveMethods,
  maxBranchHintCharacters,
  maxDataBytes,
  maxArchivedPageSessions,
  maxArchivedQueryLength,
  maxGetSessions,
  sessionsStopSubagentParamsSchema,
  archiveAfterMergeFeature,
  automaticArchiveFeature,
  sessionFolderMoveFeature,
  quickRepliesFeature,
  skillTextFeature,
  customLimitMethods,
  customLimitsFeature,
  composerReferencesFeature,
  usageChoiceFeature,
  usagePricingFeature,
  deleteSessionWorktreeFeature,
  gitAutoPullFeature,
  gitTextRulesFeature,
  agentBrowserAccessFeature,
  sessionTitleInstructionsFeature,
  windowsShellFeature,
  settingsEntityId,
  type AppWork,
  messageKeysFeature,
  messageSecretsFeature,
  quotePlacesFeature,
  answerAttachmentsFeature,
} from "@whaleshark/protocol";
import type {
  DesktopServer,
  RequestOptions,
  RequestOutcome,
  ServerEventMessage,
  ServerState,
} from "../desktop/server";
import { receiveNotifications } from "../notifications";
import type { TimelineItem, TimelinePage } from "../timeline";
import { requestClosedText, type Request, type SummaryKind } from "../requests/model";
import {
  compareArchived,
  drawerSessions,
  keepIdentity,
  maxEmptyPages,
  maxHeldArchived,
  maxSearchResults,
  placeOf,
  type ArchivedPlace,
} from "./archived";
import type {
  Agent,
  AgentState,
  ArchivedList,
  ConnectionStatus,
  MachineSettings,
  SessionSource,
  ForgeSignInSource,
  SetupEvent,
  SourceChange,
  SourceState,
  StartOutcome,
  StartRequest,
  TimelineListener,
} from "./data";
import { noArchived, noCapabilities } from "./data";
import { copilotOptionsFeature } from "@whaleshark/protocol";
import { hasFeature } from "./ready";
import { placesWithin, type SearchInside } from "./conversation-search";
import type { PlanStep, Project, Session, SessionState } from "./model";
import {
  leftQueueText,
  appFailures,
  archivedFolderText,
  checkName,
  checkPath,
  checkTitle,
  expiredAttachmentText,
  failed,
  failureTexts,
  ok,
  type Failure,
  type Outcome,
} from "./project-actions";
import { machineSettingsError, projectSettingsError, startFailure } from "./worktree-actions";
import { ownSessions } from "./owner";
import { requestDetails, timelineItem } from "./server-items";

export const requestMissingText = "The details of this request could not be found.";

export const requestUnshowableText = "This request needs a newer version of the app.";

export const maxDetailFetches = 4;

/**
  How long the main process waits for a call that reads an agent's models, which the server may
  take 30 seconds over, and for a switch of model, which may follow that listing with 10 seconds
  more.
*/
export const modelCallTimeoutMs = 60_000;

/** The wait before subscribing again after a subscription that failed on a live connection. */
export const subscribeRetryMs = 5000;
const searchRetryMs = 2000;

export const unknownAgentRetryMs = 10_000;

export const maxAwaitedStarts = 8;

export const archivedChangedText = "The server's sessions changed while it answered. Try again.";

export interface ServerSource extends SessionSource {
  readonly cursor: Cursor | undefined;
  /** Stops for good: nothing more is sent or reported, and every later call fails. */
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

const summaryKinds: readonly string[] = ["approval", "question", "trust", "secret"];

const agentStates: Readonly<Record<string, AgentState>> = {
  ready: "ready",
  missing: "missing",
  outdated: "outdated",
  "signed-out": "signed-out",
  unknown: "unknown",
};

const planStates: readonly string[] = ["todo", "doing", "done"];

function planStep(step: { text: string; state: string }): PlanStep {
  return {
    text: step.text,
    state: planStates.includes(step.state) ? (step.state as PlanStep["state"]) : "todo",
  };
}

function sessionOf(
  { id, data }: Pick<SessionEntity, "id" | "data">,
  name: Pick<Session, "agentName" | "namedById">,
  server: ServerState,
): Session {
  const fields = {
    id,
    machine: server.machine ?? "local",
    project: data.project,
    ...(data.moveProposal && { moveProposal: data.moveProposal }),
    ...(data.move && { move: data.move }),
    ...(data.parent !== undefined && { parent: data.parent }),
    ...(data.limitWait && { limitWait: data.limitWait }),
    ...(data.webhook && { webhook: data.webhook }),
    ...(data.comparison && { comparison: data.comparison }),
    ...(data.schedule && { schedule: data.schedule }),
    ...(data.kept && { kept: data.kept }),
    ...(data.mission && { mission: data.mission }),
    ...(data.startedBy !== undefined && { startedBy: data.startedBy }),
    agent: data.agent,
    ...name,
    mode: data.mode ?? null,
    title: data.title,
    unread: data.unread ?? false,
    ...(data.unreadRevision !== undefined && { unreadRevision: data.unreadRevision }),
    pinnedAt: data.pinnedAt ?? null,
    ...(data.neverAutoArchive && { neverAutoArchive: true }),
    snoozedUntil: data.snoozedUntil ?? null,
    archivedAt: data.archivedAt ?? null,
    ...(data.wokeAt !== undefined && { wokeAt: data.wokeAt }),
    created: data.created,
    lastActivity: data.lastActivity,
    ...(data.workingSince !== undefined && { workingSince: data.workingSince }),
    queue: data.queue ?? { count: 0, version: 0 },
    model: data.model ?? null,
    thinkingLevel: data.thinkingLevel ?? null,
    ...(data.fast && { fast: true }),
    ...(data.piStatus?.length && { piStatus: data.piStatus }),
    ...(data.contextTier && { contextTier: data.contextTier }),
    ...(data.copilotAgent && { copilotAgent: data.copilotAgent }),
    ...(data.ultracode && { ultracode: true }),
    context: data.context ?? null,
    ...(data.plan && { plan: data.plan.map(planStep) }),
    ...(data.suggestion && { suggestion: data.suggestion }),
    ...(data.wentBack && { wentBack: data.wentBack }),
    hold: data.hold ?? null,
    ...(data.background?.length && { background: data.background }),
    ...(data.hasRunningSubagents && { hasRunningSubagents: true }),
    ...(data.unconfirmedCommands && { unconfirmedCommands: true }),
    ...(data.line && { line: data.line }),
    ...(data.earlierAgents?.length && { earlierAgents: data.earlierAgents }),
    worktree: data.worktree ?? null,
    ...(data.search && { search: data.search }),
    pullRequest: data.pullRequest ?? null,
    ...(server.state === "connected" &&
      server.features.includes("session-links") && {
        links: data.links ?? { pulls: 0, issues: 0, state: null },
      }),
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

type ListedAgent = Result<"agents.list">["agents"][number];

function agentOf({
  acp,
  id,
  name,
  usualName,
  state,
  signInUnknown,
  release,
  version,
  message,
  permissionModes,
  setup,
  tools,
  canWriteTitles,
  capabilities,
}: ListedAgent): Agent {
  return {
    ...(acp && { acp }),
    id,
    name,
    ...(usualName !== undefined && { usualName }),
    state: Object.hasOwn(agentStates, state) ? agentStates[state]! : "unknown",
    ...(signInUnknown && { signInUnknown }),
    ...(release && { release }),
    version,
    message,
    ...(setup && { setup }),
    ...(tools !== undefined && { tools }),
    ...(canWriteTitles !== undefined && { canWriteTitles }),
    modes: permissionModes ?? null,
    capabilities: capabilities
      ? {
          relayedServers: capabilities.relayedServers ?? false,
          steer: capabilities.steer,
          models: capabilities.models,
          compact: capabilities.compact,
          contextUsage: capabilities.contextUsage,
          commands: capabilities.commands,
          images: capabilities.images,
          files: capabilities.files,
          audio: capabilities.audio ?? false,
          limits: capabilities.limits ?? false,
          limitStop: capabilities.limitStop ?? false,
          spendReset: capabilities.spendReset ?? false,
          subagents: capabilities.subagents ?? false,
          stopSubagent: capabilities.stopSubagent ?? false,
          sideChat: capabilities.sideChat ?? false,
        }
      : noCapabilities,
  };
}

type SearchResult = Outcome<readonly Session[]> | null;

/** The server's limit for removing a worktree is 5 minutes. */
const worktreeRemovalMs = 315_000;

function failureOf(outcome: Exclude<RequestOutcome, { outcome: "result" }>): Failure {
  if (outcome.outcome === "failure") return { message: appFailures[outcome.reason] };
  const message =
    outcome.code === "request_closed"
      ? requestClosedText
      : (failureTexts[outcome.code] ?? outcome.message);
  return { message, code: outcome.code };
}

function secretAnswerOutcome(outcome: RequestOutcome<"sessions.answer">): Outcome<void> {
  if (outcome.outcome === "result") return ok(undefined);
  if (outcome.outcome === "failure" || outcome.code === errorCode.requestClosed)
    return { ok: false, failure: failureOf(outcome) };
  if (outcome.code === errorCode.invalidParams)
    return failed("The secret answer is invalid.", outcome.code);
  return failed("The server could not take this answer.");
}

function cutQuery(text: string): string {
  return Array.from(text).slice(0, maxArchivedQueryLength).join("");
}

interface Follow {
  replies: Map<string, EventData<"quickReplies.changed">>;
  release?: () => void;
  listeners: Set<TimelineListener>;
  cursor: Cursor | undefined;
  /** What the listeners have received, up to the cursor. */
  items: FollowedItems;
  growing: GrowingItems;
  generation: number;
  state: "idle" | "subscribing" | "current";
  held: TimelineChanged[];
  /** The newest page as the running subscribe brings it. Nothing when it brings none. */
  newest: Promise<TimelinePage | undefined> | undefined;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  seen: Cursor | undefined;
  marked: Cursor | undefined;
  marking: Promise<Outcome<void>> | undefined;
  /** Measured while the person sees nothing of the session yet. */
  opening: AppWork | undefined;
}

const pageOf = ({ items, older }: Result<"timeline.fetch">): TimelinePage => ({
  items: items.map(timelineItem),
  hasOlder: older,
});

const sameCursor = (a: Cursor, b: Cursor | undefined) => a.epoch === b?.epoch && a.seq === b.seq;

const gitTextSettings = [
  "gitTextStyle",
  "gitTextRules",
  "pullRequestTemplate",
  "dropAgentCredit",
] as const;
const updateForGitText = "Update the server to choose how commits and pull requests are written.";
const updateForTitleInstructions = "Update the server to set instructions for session titles.";

type SharedFields = {
  [
    Name in
      | "withoutFolder"
      | "archived"
      | "sharedKey"
      | "address"
      | "apart"
      | "startAgent"
      | "agentOverrides"
      | "startMode"
      | "icon"
      | "folderMark"
      | "commands"
      | "repositoryDefaults"
      | "gitAutoPull"
      | "gitAutoPullStatus"
      | "gitText"
      | "agentBrowserAccess"
      | "titleInstructions"
  ]?: Project[Name] | undefined;
};

const sharing = ({
  withoutFolder,
  archived,
  sharedKey,
  address,
  apart,
  startAgent,
  agentOverrides,
  startMode,
  commands,
  repositoryDefaults,
  icon,
  folderMark,
  gitText,
  gitAutoPull,
  gitAutoPullStatus,
  agentBrowserAccess,
  titleInstructions,
}: SharedFields): Partial<Project> => ({
  ...(withoutFolder && { withoutFolder }),
  ...(archived && { archived }),
  ...(sharedKey !== undefined && { sharedKey }),
  ...(address !== undefined && { address }),
  ...(apart && { apart }),
  ...(startAgent && { startAgent }),
  ...(commands && { commands }),
  ...(repositoryDefaults && { repositoryDefaults }),
  ...(agentOverrides && { agentOverrides }),
  ...(startMode !== undefined && { startMode }),
  ...(icon !== undefined && { icon }),
  ...(folderMark && { folderMark }),
  ...(gitText && { gitText }),
  ...(gitAutoPull !== undefined && { gitAutoPull }),
  ...(gitAutoPullStatus && { gitAutoPullStatus }),
  ...(agentBrowserAccess !== undefined && { agentBrowserAccess }),
  ...(titleInstructions && { titleInstructions }),
});

export function createServerSource(
  server: DesktopServer,
  localServer = true,
  slots?: FollowSlots,
  owner = "local",
  bridge?: Bridge,
): ServerSource {
  let closed = false;
  let state: ServerState = localServer
    ? { state: "connecting", socket: "", machine: owner }
    : noMachine;
  let machine: string | undefined;
  let lastFeatures: readonly string[] | undefined;
  let connection: number | undefined;
  let cursor: Cursor | undefined;
  let machines = new Map<string, MachineEntity>();
  let projects = new Map<string, Project>();
  let sessions = new Map<string, Session>();
  const versions = new Map<string, { epoch: string; seq: number }>();
  const used = new Set<string>();
  let retained = new Set<string>();
  let found = new Set<string>();
  let foundInside = new Set<string>();
  let awaited: string[] = [];
  let settings: MachineSettings | null = null;
  let archivedCount: number | null = null;
  let end: ArchivedPlace | null | undefined;
  let pagesLoading = false;
  let pagesFailure: Failure | null = null;
  let pagesGeneration = 0;
  let archived: ArchivedList = noArchived;
  let askingArchived = false;
  const archivedTurns: (() => void)[] = [];
  let searching = false;
  let searchToken = 0;
  let searchWaiting:
    | { text: string; token: number; resolve: (result: SearchResult) => void }
    | undefined;
  let getQueue: string[] = [];
  let getting: { generation: number; batch: string[] } | undefined;
  const references = new Map<string, { count: number; listeners: Set<() => void> }>();
  const pendingReferences = new Set<string>();
  let getGeneration = 0;
  let epochAsked: string | undefined;
  let names = new Map<string, Agent>();
  let removed = new Map<string, string>();
  const signInListeners = new Set<(event: EventData<"forge.signInChanged">) => void>();
  const setupListeners = new Set<(event: SetupEvent) => void>();
  let listing: { on: number | undefined; result: Promise<Outcome<readonly Agent[]>> } | undefined;
  let listings = 0;
  let namedBy = 0;
  let askedForUnknown = -Infinity;
  const details = new Map<string, { request: string; result: Promise<Outcome<Request>> }>();
  let fetching = 0;
  const waiting: (() => void)[] = [];
  let mcp: Directory | undefined;
  let data: SourceState | undefined;
  let live = false;
  /** How often in a row the added text of an event did not fit on this connection. */
  let misfits = 0;
  let tooOld = false;
  let subscription = 0;
  let subscribing = false;
  let syncFailed = false;
  let held: ServerEventMessage[] = [];
  let heldBytes = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let status: ConnectionStatus = currentStatus();
  let stateSeen = false;
  const dataListeners = new Set<(change: SourceChange) => void>();
  const connectionListeners = new Set<() => void>();
  const unanswered = new Set<() => void>();

  function ask<M extends MethodName>(
    method: M,
    params: Params<M>,
    options?: RequestOptions,
  ): Promise<RequestOutcome<M>> {
    return onMachine<M>(() => server.request(method, params, options));
  }

  function onMachine<M extends MethodName>(
    run: () => Promise<RequestOutcome<M>>,
  ): Promise<RequestOutcome<M>> {
    if (closed || state.state === "no-machine")
      return Promise.resolve({ outcome: "failure", reason: "not_connected" });
    return new Promise((resolve, reject) => {
      const lose = () => resolve({ outcome: "failure", reason: "connection_lost" });
      unanswered.add(lose);
      run()
        .then(resolve, reject)
        .finally(() => unanswered.delete(lose));
    });
  }

  const measuring = createMeasuring(
    () => state,
    (params) => ask("record.add", params),
  );
  const webhooks = serverWebhooks(ask, () => connection);
  const schedules = createSchedules(ask);
  const missions = createMissions(ask);
  const icons = createProjectIcons(
    async (params) => {
      const path = projects.get(params.project)?.icon;
      if (!path || announces(folderCustomIconsFeature) || !announces(projectChoicesFeature))
        return ask("projects.icon", params);
      // Older servers can answer projects.icon with another picture when the chosen file is gone.
      const reply = await ask("projects.icons", { project: params.project, types: params.types });
      if (reply.outcome !== "result") return reply;
      const icon = reply.result.icons.find((item) => item.path === path) ?? null;
      return { outcome: "result", connection: reply.connection, result: { icon } };
    },
    (id) => {
      const project = projects.get(id);
      return project?.folderMark ?? project?.icon ?? project?.repositoryDefaults?.icon;
    },
  );
  const favorites = createFavorites(ask, browserKey(owner));
  const notifications = receiveNotifications(
    () => ask("notifications.subscribe", {}),
    (id) => sessions.has(id),
    subscribeRetryMs,
  );

  const isKept = (id: string) => retained.has(id) || found.has(id) || foundInside.has(id);

  function currentStatus(): ConnectionStatus {
    const machine = machines.values().next().value;
    return {
      source: "server",
      state,
      ...(state.state !== "connected" && lastFeatures?.length && { lastFeatures }),
      machine: machine?.data.name ?? null,
      ...(machine?.data.hostName !== undefined && { hostName: machine.data.hostName }),
      ...(machine?.data.icon !== undefined && { icon: machine.data.icon }),
      ...(machine?.data.detectedIcon !== undefined && { detectedIcon: machine.data.detectedIcon }),
      ...(machine?.data.awakeProblem !== undefined && { awakeProblem: machine.data.awakeProblem }),
      live,
      tooOld,
      ...(syncFailed && { syncFailed }),
    };
  }

  const terminals = terminalActivity(server, (ids) => {
    const changed: Session[] = [];
    for (const id of ids) {
      const before = sessions.get(id);
      if (!before) continue;
      const next = { ...before, terminals: terminals.forSession(id) };
      sessions.set(id, next);
      changed.push(next);
    }
    if (changed.length) report({ ...noChange, sessions: changed });
  });

  function notifyConnection() {
    const next = currentStatus();
    schedules.sync(next);
    missions.sync(next);
    icons.sync(next);
    favorites.sync(next);
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    terminals.sync(next);
    for (const listener of connectionListeners) listener();
  }

  const follows = new Map<string, Follow>();
  const chatLists = new Map<string, Set<() => void>>();
  const sideChats = new Map<string, Set<(chat: EventData<"sideChats.changed">) => void>>();
  const kept = new KeptTimelines();

  function nameOf(agent: string) {
    const name = names.get(agent)?.name ?? removed.get(agent);
    return { agentName: name ?? agent, namedById: name === agent || undefined } as const;
  }

  function touch(id: string) {
    used.delete(id);
    used.add(id);
  }

  function forget(id: string) {
    sessions.delete(id);
    notifications.forget(id);
    versions.delete(id);
    used.delete(id);
    details.delete(id);
    kept.drop(id);
  }

  const withAutomation = ({ automation: _, ...session }: Session): Session =>
    session.schedule && schedules.snapshot().rows.has(session.schedule)
      ? { ...session, automation: session.schedule }
      : session;

  function followAutomations(): Session[] {
    const changed: Session[] = [];
    for (const [id, before] of sessions) {
      if (!before.schedule) continue;
      const session = withAutomation(before);
      if (session.automation === before.automation) continue;
      sessions.set(id, session);
      changed.push(session);
    }
    return changed;
  }

  function hold(entity: SessionEntity, epoch: string): Session | undefined {
    const version = versions.get(entity.id);
    if (version?.epoch === epoch && version.seq > entity.seq) return undefined;
    versions.set(entity.id, { epoch, seq: entity.seq });
    touch(entity.id);
    awaited = awaited.filter((id) => id !== entity.id);
    const session = withAutomation(sessionOf(entity, nameOf(entity.data.agent), state));
    const records = terminals.forSession(session.id);
    if (records) session.terminals = records;
    const before = sessions.get(session.id);
    if (JSON.stringify(before) === JSON.stringify(session)) return undefined;
    sessions.set(session.id, session);
    // A snooze that ends makes the session unread without moving its timeline.
    const follow = follows.get(session.id);
    if (follow && session.wokeAt !== undefined && session.wokeAt !== before?.wokeAt)
      follow.marked = undefined;
    if (before?.request && before.request.id !== session.request?.id) details.delete(session.id);
    return session;
  }

  function holdAll(entities: readonly SessionEntity[], epoch: string): Session[] {
    return entities.flatMap((entity) => hold(entity, epoch) ?? []);
  }

  function apply(
    entities: readonly Entity[],
    epoch: string,
  ): Pick<
    SourceChange,
    | "projects"
    | "sessions"
    | "settings"
    | "mcp"
    | "removedProjects"
    | "removedOnServer"
    | "deletedSessions"
    | "removedSessions"
  > {
    schedules.apply(entities);
    if (entities.some(({ kind }) => kind === "webhooks")) webhooks.refresh();
    missions.apply(entities);
    favorites.apply(entities);
    const previousMcp = mcp;
    const changedProjects: Project[] = [];
    const changedSessions: Session[] = [];
    const removedProjects: string[] = [];
    const removedSessions: string[] = [];
    let changedSettings: MachineSettings | undefined;
    for (const entity of entities) {
      if (entity.kind === "machine") {
        machines.set(entity.id, entity);
        const id = entity.data.deletedSession;
        if (id) {
          forget(id);
          versions.set(id, { epoch, seq: entity.seq });
          removedSessions.push(id);
        }
      } else if (entity.kind === "mcp" && entity.id === "machine") mcp = entity.data;
      else if (entity.kind === "project") {
        const { data } = entity;
        if ("removed" in data) {
          projects.delete(entity.id);
          removedProjects.push(entity.id);
          for (const [id, session] of sessions) {
            if (session.project !== entity.id) continue;
            forget(id);
            removedSessions.push(id);
          }
          continue;
        }
        const { name, path } = data;
        if (typeof name !== "string" || typeof path !== "string") continue;
        const project = {
          machine: state.machine ?? "local",
          id: entity.id,
          name,
          path,
          trust: data.trust ?? null,
          ...(data.folderMissing !== undefined && { folderMissing: data.folderMissing }),
          ...(data.env ? { env: data.env } : {}),
          ...sharing(data),
        };
        const before = projects.get(project.id);
        if (JSON.stringify(before) === JSON.stringify(project)) continue;
        projects.set(project.id, project);
        changedProjects.push(project);
        icons.changed(project.id);
      } else if (entity.kind === "session") {
        const session = hold(entity, epoch);
        if (session) changedSessions.push(session);
      } else if (entity.kind === "settings" && entity.id === settingsEntityId) {
        const {
          defaultPermissionMode,
          defaultProjectTrust,
          newSessionAgent,
          titleWriter,
          gitTextWriter,
          dictationWriter,
          titleInstructions,
          titleApi,
          titleKeySet,
          worktreeFolder,
          projectsFolder,
          branchPrefix,
          branchNaming,
          branchInstructions,
          gitTextStyle,
          gitTextRules,
          pullRequestTemplate,
          dropAgentCredit,
          gitAutoPull,
          displayName,
          displayIcon,
          worktreeIdleDays,
          agentBrowserAccess,
          allowPortForwardStreams,
          windowsShell,
          windowsShells,
          discoverSessionPorts,
          agentSettingsAccess,
          agentAnswerScope,
          subagentDepth,
          subagentsRunning,
          subagentFailures,
          prepareWorktrees,
          worktreeSweep,
          updateByItself,
          updateAgents,
          checkAgentUpdates,
          priceOverrides,
          modelAliases,
          continueAfterLimit,
          snoozeUntilLimit,
          agentPreferences,
          onlyModels,
          agentDetails,
          quickReplies,
          usageSources,
          promptSuggestions,
          archiveAfterMerge,
          archiveInactive,
          archiveIdleDays,
          archiveKeepPullRequests,
          archiveOnClose,
          keepAwake,
          keepRecord,
          onlyHere,
        } = entity.data;
        const next = {
          defaultPermissionMode,
          defaultProjectTrust,
          ...(newSessionAgent !== undefined && { newSessionAgent }),
          ...(titleWriter !== undefined && { titleWriter }),
          ...(announces("short-text-writers") && {
            gitTextWriter: gitTextWriter ?? null,
            dictationWriter: dictationWriter ?? null,
          }),
          ...(announces(sessionTitleInstructionsFeature) && {
            titleInstructions: titleInstructions ?? "",
          }),
          ...(titleApi !== undefined && { titleApi }),
          ...(titleKeySet !== undefined && { titleKeySet }),
          ...(worktreeFolder !== undefined && { worktreeFolder }),
          ...(projectsFolder !== undefined && { projectsFolder }),
          ...(branchPrefix !== undefined && { branchPrefix }),
          ...(branchNaming !== undefined && { branchNaming }),
          ...(branchInstructions !== undefined && { branchInstructions }),
          ...(gitTextStyle !== undefined && { gitTextStyle }),
          ...(gitTextRules !== undefined && { gitTextRules }),
          ...(pullRequestTemplate !== undefined && { pullRequestTemplate }),
          ...(gitAutoPull !== undefined && { gitAutoPull }),
          ...(dropAgentCredit !== undefined && { dropAgentCredit }),
          ...(displayName !== undefined && { displayName }),
          ...(displayIcon !== undefined && { displayIcon }),
          ...(worktreeIdleDays !== undefined && { worktreeIdleDays }),
          ...(announces(windowsShellFeature) && {
            windowsShell: windowsShell ?? "auto",
            windowsShells,
          }),
          ...(announces(agentBrowserAccessFeature) && {
            agentBrowserAccess: agentBrowserAccess ?? true,
          }),
          ...(allowPortForwardStreams !== undefined && { allowPortForwardStreams }),
          ...(discoverSessionPorts !== undefined &&
            lastFeatures?.includes(sessionServersFeature) && { discoverSessionPorts }),
          ...(agentSettingsAccess !== undefined && { agentSettingsAccess }),
          ...(agentAnswerScope !== undefined && { agentAnswerScope }),
          ...(subagentDepth !== undefined && { subagentDepth }),
          ...(subagentsRunning !== undefined && { subagentsRunning }),
          ...(subagentFailures !== undefined && { subagentFailures }),
          ...(announces(worktreePreparationFeature) && {
            prepareWorktrees: prepareWorktrees ?? false,
          }),
          ...(worktreeSweep !== undefined && { worktreeSweep }),
          ...(updateByItself !== undefined && { updateByItself }),
          ...(updateAgents !== undefined && { updateAgents }),
          ...(announces(agentUpdateChecksFeature) &&
            checkAgentUpdates !== undefined && { checkAgentUpdates }),
          ...(priceOverrides && { priceOverrides }),
          ...(announces(usagePricingFeature) && { modelAliases: modelAliases ?? [] }),
          ...(continueAfterLimit !== undefined && { continueAfterLimit }),
          ...(agentPreferences !== undefined && { agentPreferences }),
          ...(onlyModels !== undefined && { onlyModels }),
          ...(agentDetails !== undefined && { agentDetails }),
          ...(snoozeUntilLimit !== undefined && { snoozeUntilLimit }),
          ...(quickReplies && announces(quickRepliesFeature) && { quickReplies }),
          ...(usageSources && announces(usageChoiceFeature) && { usageSources }),
          ...(promptSuggestions !== undefined && { promptSuggestions }),
          ...(archiveAfterMerge !== undefined &&
            announces(archiveAfterMergeFeature) && { archiveAfterMerge }),
          ...(announces(automaticArchiveFeature) && {
            archiveInactive: archiveInactive ?? false,
            archiveIdleDays: archiveIdleDays ?? 7,
            archiveKeepPullRequests: archiveKeepPullRequests ?? false,
            archiveOnClose: archiveOnClose ?? false,
          }),
          ...(keepAwake !== undefined && { keepAwake }),
          ...(keepRecord !== undefined && { keepRecord }),
          ...(onlyHere !== undefined && { onlyHere }),
        };
        if (JSON.stringify(settings) !== JSON.stringify(next)) changedSettings = next;
        const isRenamed =
          settings !== null &&
          JSON.stringify(settings.agentDetails) !== JSON.stringify(next.agentDetails);
        settings = next;
        if (isRenamed) void listAgents(true);
      }
    }
    if (entities.some(({ kind }) => kind === "schedule"))
      changedSessions.push(...followAutomations());
    const latestSessions = new Map(changedSessions.map((session) => [session.id, session]));
    return {
      ...(previousMcp !== mcp && { mcp }),
      projects: changedProjects.filter((project) => projects.has(project.id)),
      sessions: [...latestSessions.values()].filter((session) => sessions.has(session.id)),
      removedProjects,
      ...(removedProjects.length > 0 && { removedOnServer: removedProjects }),
      ...(removedSessions.length && { deletedSessions: removedSessions }),
      removedSessions,
      ...(changedSettings && { settings: changedSettings }),
    };
  }

  function letGoOfLongestUnused(): string[] {
    let count = 0;
    for (const session of sessions.values()) if (session.archivedAt !== null) count++;
    if (count <= maxHeldArchived) return [];
    const removed: string[] = [];
    const shown = drawerSessions(sessions.values(), end);
    const inDrawer = new Set(shown.map((session) => session.id));
    for (const id of used) {
      if (count <= maxHeldArchived) break;
      if (sessions.get(id)?.archivedAt == null || isKept(id) || inDrawer.has(id)) continue;
      forget(id);
      removed.push(id);
      count--;
    }
    let cut = shown.length;
    while (count > maxHeldArchived && cut > 0) {
      const { id } = shown[--cut]!;
      if (isKept(id)) continue;
      forget(id);
      removed.push(id);
      count--;
    }
    if (cut < shown.length) end = cut > 0 ? placeOf(shown[cut - 1]!) : undefined;
    return removed;
  }

  function askForUnknownAgents(arrived: readonly Session[]) {
    if (
      connection === undefined ||
      arrived.every((session) => names.has(session.agent) || removed.has(session.agent))
    )
      return;
    if (Date.now() - askedForUnknown < unknownAgentRetryMs) return;
    askedForUnknown = Date.now();
    void listAgents();
  }

  function isFull(shown: readonly Session[]) {
    const occupied = new Set(shown.map(({ id }) => id));
    for (const session of sessions.values()) {
      if (session.archivedAt !== null && isKept(session.id)) occupied.add(session.id);
    }
    return occupied.size > maxHeldArchived - maxArchivedPageSessions;
  }

  /** The server counts the sessions of runs too, so the number is known only once all are here. */
  function archivedOwn(onServer: number | null) {
    if (!schedules.snapshot().rows.size && !missions.snapshot().rows.size) return onServer;
    if (end !== null) return null;
    return ownSessions([...sessions.values()]).filter((row) => row.archivedAt !== null).length;
  }

  function report(change: Omit<SourceChange, "archivedCount" | "archived">, first = false) {
    if (closed) return;
    const evicted = letGoOfLongestUnused();
    const machine = machines.values().next().value;
    const count = archivedOwn(machine?.data.archivedSessions ?? null);
    const shown = drawerSessions(sessions.values(), end);
    const list = keepIdentity(archived, {
      sessions: shown,
      next: end,
      loaded: end !== undefined,
      more: end !== null,
      full: end !== null && isFull(shown),
      loading: pagesLoading,
      failure: pagesFailure,
    });
    const full: SourceChange = {
      ...change,
      sessions: change.sessions.filter((session) => sessions.has(session.id)),
      removedSessions: [...change.removedSessions, ...evicted],
      ...(count !== archivedCount && { archivedCount: count }),
      ...(list !== archived && { archived: list }),
    };
    archivedCount = count;
    archived = list;
    const empty =
      full.projects.length === 0 &&
      full.sessions.length === 0 &&
      full.mcp === undefined &&
      full.settings === undefined &&
      full.removedProjects.length === 0 &&
      !full.deletedSessions?.length &&
      full.removedSessions.length === 0 &&
      full.archivedCount === undefined &&
      full.archived === undefined;
    if (!first && (empty || data === undefined)) return;
    data = {
      machines: [],
      ...(mcp && { mcp }),
      projects: [...projects.values()],
      sessions: [...sessions.values()],
      settings,
      archivedCount,
      archived,
    };
    for (const listener of dataListeners) listener(full);
    askForUnknownAgents(full.sessions);
  }

  const noChange = { projects: [], sessions: [], removedProjects: [], removedSessions: [] };

  async function fetchPage(session: string, before: number | undefined) {
    const outcome = await ask(
      "timeline.fetch",
      before === undefined ? { session } : { session, before },
    );
    if (outcome.outcome === "error") throw new Error(outcome.message);
    if (outcome.outcome === "failure") throw new Error(appFailures[outcome.reason]);
    return pageOf(outcome.result);
  }

  function deliver(follow: Follow, item: TimelineItem) {
    follow.items.add(item);
    for (const listener of follow.listeners) listener.item(item);
  }

  function followTimeline(session: string, follow: Follow) {
    clearTimeout(follow.retryTimer);
    if (connection === undefined || closed) return;
    for (const [message, reply] of follow.replies) {
      follow.replies.delete(message);
      for (const listener of follow.listeners)
        listener.quickReply?.({ ...reply, text: "", complete: true });
    }
    const generation = ++follow.generation;
    const on = connection;
    follow.state = "subscribing";
    follow.held = [];
    const { cursor } = follow;
    follow.release?.();
    const params = { session, ...(cursor && { cursor }), ...(misfits > 1 && { whole: true }) };
    const { opening } = follow;
    const options = opening && { trace: opening.trace };
    const reply = slots?.start(() => server.request("timeline.subscribe", params, options));
    follow.release = reply?.cancel;
    const answered = reply ? reply.result : ask("timeline.subscribe", params, options);
    const newest = answered.then((outcome) =>
      outcome.outcome === "result" && outcome.connection === on && outcome.result.reset
        ? pageOf(outcome.result)
        : undefined,
    );
    follow.newest = newest;
    void Promise.all([answered, newest]).then(([outcome, page]) => {
      if (follow.newest === newest) follow.newest = undefined;
      if (follows.get(session) !== follow || generation !== follow.generation) return;
      if (opening) {
        follow.opening = undefined;
        setTimeout(() => opening.end(endingOf(outcome)));
      }
      follow.state = "idle";
      const pending = follow.held;
      follow.held = [];
      if (outcome.outcome === "result" && outcome.connection === on) {
        const { result } = outcome;
        follow.state = "current";
        follow.cursor = { epoch: result.epoch, seq: result.seq };
        follow.growing = new GrowingItems(result.items);
        if (page) {
          follow.seen = undefined;
          follow.items.start(page);
          for (const listener of follow.listeners) listener.reload(page);
        } else {
          for (const item of result.items.map(timelineItem)) deliver(follow, item);
        }
        for (const change of pending) {
          judgeTimeline(session, follow, change);
          if (generation !== follow.generation) break;
        }
        if (!page && generation === follow.generation)
          for (const listener of follow.listeners) listener.caughtUp?.();
        void sendSeen(session, follow);
      } else if (outcome.outcome !== "error" && !connectionGone(outcome)) {
        follow.retryTimer = setTimeout(() => followTimeline(session, follow), subscribeRetryMs);
      }
    });
  }

  function judgeTimeline(session: string, follow: Follow, change: TimelineChanged) {
    if (follow.state === "subscribing") {
      follow.held.push(change);
      return;
    }
    const { cursor } = follow;
    if (!cursor) return;
    if (change.epoch !== cursor.epoch) return followTimeline(session, follow);
    if (change.seq <= cursor.seq) return;
    if (change.previous !== cursor.seq) return followTimeline(session, follow);
    const items = follow.growing.receive(change);
    if (!items) {
      misfits++;
      if (misfits === 2) console.warn("Added text did not fit twice. Reading whole items instead.");
      return followTimeline(session, follow);
    }
    if (change.grown?.length && misfits < 2) misfits = 0;
    follow.cursor = { epoch: change.epoch, seq: change.seq };
    for (const item of items.map(timelineItem)) deliver(follow, item);
  }

  function followAll() {
    for (const [session, follow] of follows) followTimeline(session, follow);
  }

  function stopFollowing(follow: Follow) {
    follow.generation++;
    follow.opening?.end(
      connection === undefined ? { error: "connection_lost" } : { cancelled: true },
    );
    follow.opening = undefined;
    follow.release?.();
    follow.state = "idle";
    follow.held = [];
    clearTimeout(follow.retryTimer);
  }

  function startOver() {
    clones.disconnect(true);
    notifications.reset();
    listing = undefined;
    const removedProjects = [...projects.keys()];
    const removedSessions = [...sessions.keys()];
    const before = { settings, archivedCount, mcp };
    for (const lose of unanswered) lose();
    for (const id of removedSessions) forget(id);
    awaited = [];
    references.clear();
    reset([]);
    icons.clear();
    connection = undefined;
    cursor = undefined;
    names = new Map();
    removed.clear();
    archivedCount = null;
    kept.clear();
    for (const follow of follows.values()) {
      follow.cursor = undefined;
      follow.seen = undefined;
    }
    if (data === undefined) return;
    data = undefined;
    const change: SourceChange = {
      projects: [],
      sessions: [],
      removedProjects,
      removedSessions,
      ...(before.mcp && { mcp: null }),
      ...(before.settings !== null && { settings: null }),
      ...(before.archivedCount !== null && { archivedCount: null }),
      ...(archived !== noArchived && { archived: noArchived }),
    };
    for (const listener of dataListeners) listener(change);
  }

  function applyState(next: ServerState) {
    if (closed) return;
    if (
      slots &&
      connection !== undefined &&
      (next.state !== "connected" || next.connection !== connection)
    ) {
      for (const lose of unanswered) lose();
      for (const follow of follows.values()) follow.seen = undefined;
    }
    if (machine !== undefined && next.machine !== machine) startOver();
    if (machine === next.machine && state.socket !== next.socket) {
      clones.disconnect(true);
      if (next.state === "connected" && next.connection === connection)
        clones.connect(next.connection);
    }
    if (next.state === "connected") lastFeatures = next.features;
    else if (machine !== next.machine) lastFeatures = undefined;
    machine = next.machine ?? undefined;
    state = next;
    if (next.state !== "connected") syncFailed = false;
    if (next.state === "connected") {
      if (next.connection !== connection) {
        connection = next.connection;
        misfits = 0;
        retryReferences();
        live = false;
        tooOld = false;
        subscribe(true);
        followAll();
        measuring.handOver();
        void listAgents();
        if (slots) clones.disconnect();
        else clones.connect(next.connection);
      }
    } else {
      clones.disconnect();
      notifications.pause(true);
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

  function subscribe(newConnection = false) {
    clearTimeout(retryTimer);
    if (tooOld || connection === undefined) return;
    notifications.pause(newConnection);
    const generation = ++subscription;
    const on = connection;
    subscribing = true;
    heldBytes = 0;
    held = [];
    if (live || syncFailed) {
      syncFailed = false;
      live = false;
      notifyConnection();
    }
    void ask("directory.subscribe", cursor ? { cursor } : {}).then((outcome) => {
      if (generation !== subscription) return;
      subscribing = false;
      const pending = held;
      held = [];
      if (outcome.outcome === "result" && outcome.connection === on) {
        const { result } = outcome;
        const before = { projects, sessions, settings, mcp };
        if (result.reset) reset(result.entities);
        const changed = apply(result.entities, result.epoch);
        const removedOnServer = [
          ...new Set([
            ...(changed.removedOnServer ?? []),
            ...[...before.projects.keys()].filter((id) => !projects.has(id)),
          ]),
        ];
        if (mcp && mcp === before.mcp) {
          mcp = { ...mcp };
          changed.mcp = mcp;
        }
        cursor = { epoch: result.epoch, seq: result.seq };
        live = true;
        if (slots) clones.connect(on);
        report(
          {
            ...changed,
            ...(before.mcp && !mcp && { mcp: null }),
            ...(before.settings !== null && settings === null && { settings: null }),
            removedProjects: [...new Set([...changed.removedProjects, ...removedOnServer])],
            ...(removedOnServer.length > 0 && { removedOnServer }),
            removedSessions: [
              ...new Set([
                ...changed.removedSessions,
                ...[...before.sessions.keys()].filter((id) => !sessions.has(id)),
              ]),
            ],
          },
          data === undefined,
        );
        notifyConnection();
        void drainGets();
        for (const event of pending) {
          judge(event);
          if (subscribing) break;
        }
        if (generation === subscription) notifications.ready(on, result.epoch);
      } else if (outcome.outcome === "error" && outcome.code === "unknown_method") {
        tooOld = true;
        notifyConnection();
      } else if (!connectionGone(outcome)) {
        syncFailed = true;
        notifyConnection();
        retryTimer = setTimeout(subscribe, subscribeRetryMs);
      }
    });
  }

  function reset(entities: readonly Entity[]) {
    schedules.apply([], true);
    missions.apply([], true);
    favorites.apply(entities, true);
    const given = new Set(
      entities.flatMap((entity) => (entity.kind === "session" ? entity.id : [])),
    );
    const kept = new Map<string, Session>();
    for (const [id, session] of sessions) {
      if (!given.has(id) && isKept(id)) kept.set(id, session);
    }
    for (const id of sessions.keys()) {
      if (kept.has(id)) continue;
      versions.delete(id);
      used.delete(id);
      if (!given.has(id)) notifications.forget(id);
    }
    machines = new Map();
    projects = new Map();
    sessions = kept;
    mcp = undefined;
    settings = null;
    details.clear();
    pagesGeneration++;
    end = undefined;
    pagesLoading = false;
    pagesFailure = null;
    getGeneration++;
    getQueue = [...kept.keys(), ...awaited.filter((id) => !given.has(id))];
    retryReferences();
  }

  function retryReferences() {
    pendingReferences.clear();
    for (const id of references.keys()) {
      if (!sessions.has(id) && !getQueue.includes(id)) pendingReferences.add(id);
    }
  }

  function staleReply(epoch: string, sentOn: string | undefined) {
    if (cursor === undefined || sentOn !== cursor.epoch || epoch === epochAsked) return;
    epochAsked = epoch;
    if (!subscribing) subscribe();
  }

  function showReference(id: string, settled?: () => void) {
    const entry = references.get(id) ?? { count: 0, listeners: new Set<() => void>() };
    if (settled) entry.listeners.add(settled);
    entry.count++;
    references.set(id, entry);
    const inFlight = getting?.generation === getGeneration && getting.batch.includes(id);
    if (!sessions.has(id) && !inFlight && !getQueue.includes(id)) {
      if (pendingReferences.size === 0) queueMicrotask(() => void drainGets());
      pendingReferences.add(id);
    }
    return () => {
      if (settled) entry.listeners.delete(settled);
      if (--entry.count || references.get(id) !== entry) return;
      references.delete(id);
      pendingReferences.delete(id);
    };
  }

  function finishReference(id: string) {
    const listeners = references.get(id)?.listeners;
    if (!listeners) return;
    for (const listener of listeners) listener();
    listeners.clear();
  }

  async function drainGets() {
    if (closed || getting || !live) return;
    const on = connection;
    const generation = getGeneration;
    const required = getQueue.splice(0, maxGetSessions);
    const batch = [...required];
    for (const id of pendingReferences) {
      if (batch.length === maxGetSessions) break;
      pendingReferences.delete(id);
      if (!sessions.has(id)) batch.push(id);
      else finishReference(id);
    }
    if (!batch.length) return;
    getting = { generation, batch };
    const sentOn = cursor?.epoch;
    const outcome = await ask("sessions.get", { sessions: batch });
    getting = undefined;
    if (closed) return;
    if (generation === getGeneration) {
      settleGets(required, outcome, sentOn);
      if (connection === on) for (const id of batch) finishReference(id);
    }
    if (!connectionGone(outcome) || connection !== on) void drainGets();
  }

  function settleGets(
    required: readonly string[],
    outcome: RequestOutcome<"sessions.get">,
    sentOn: string | undefined,
  ) {
    if (connectionGone(outcome)) {
      getQueue = [...required, ...getQueue];
      for (const id of required) pendingReferences.delete(id);
      return;
    }
    if (outcome.outcome !== "result") {
      const ended = required.filter((id) => awaited.includes(id));
      awaited = awaited.filter((id) => !ended.includes(id));
      report({ ...noChange, removedSessions: ended });
      return;
    }
    const { epoch, sessions: given, missing } = outcome.result;
    if (epoch !== cursor?.epoch) return staleReply(epoch, sentOn);
    const changed = holdAll(given, epoch);
    const gone = missing.filter(
      (id) => required.includes(id) && (sessions.has(id) || awaited.includes(id)),
    );
    for (const id of gone) forget(id);
    awaited = awaited.filter((id) => !gone.includes(id));
    const deleted = missing.filter((id) => !sessions.has(id));
    report({
      ...noChange,
      sessions: changed,
      removedSessions: gone,
      ...(deleted.length && { deletedSessions: deleted }),
    });
  }

  async function askArchived(params: Params<"sessions.archived">) {
    if (askingArchived) await new Promise<void>((resume) => archivedTurns.push(resume));
    else askingArchived = true;
    try {
      const sentOn = cursor?.epoch;
      const outcome = await ask("sessions.archived", params);
      return { outcome, sentOn };
    } finally {
      const next = archivedTurns.shift();
      if (next) next();
      else askingArchived = false;
    }
  }

  function loadArchived() {
    if (pagesLoading || end === null) return;
    if (isFull(drawerSessions(sessions.values(), end))) return;
    pagesLoading = true;
    pagesFailure = null;
    report(noChange);
    void loadPages(pagesGeneration);
  }

  async function loadPages(generation: number) {
    for (let followed = 0; ; followed++) {
      const { outcome, sentOn } = await askArchived(end ? { before: end } : {});
      if (generation !== pagesGeneration) return;
      if (outcome.outcome !== "result") {
        pagesLoading = false;
        pagesFailure = failureOf(outcome);
        report(noChange);
        return;
      }
      const { epoch, sessions: page, next } = outcome.result;
      if (epoch !== cursor?.epoch) {
        pagesLoading = false;
        pagesFailure = { message: archivedChangedText };
        report(noChange);
        staleReply(epoch, sentOn);
        return;
      }
      const changed = holdAll(page, epoch);
      end = next;
      const follow = page.length === 0 && next !== null && followed < maxEmptyPages;
      if (!follow) pagesLoading = false;
      report({ ...noChange, sessions: changed });
      if (!follow) return;
    }
  }

  function searchArchived(text: string): Promise<SearchResult> {
    const token = ++searchToken;
    const query = cutQuery(text.trim());
    if (query === "") {
      searchWaiting?.resolve(null);
      searchWaiting = undefined;
      return Promise.resolve(ok([]));
    }
    return new Promise((resolve) => {
      if (!searching) return void runSearch(query, token, resolve);
      searchWaiting?.resolve(null);
      searchWaiting = { text: query, token, resolve };
    });
  }

  async function runSearch(query: string, token: number, resolve: (result: SearchResult) => void) {
    searching = true;
    const epoch = cursor?.epoch;
    const taken: SessionEntity[] = [];
    let before: Result<"sessions.archived">["next"] = null;
    try {
      do {
        const { outcome, sentOn } = await askArchived(before ? { query, before } : { query });
        if (token !== searchToken) return resolve(null);
        if (outcome.outcome !== "result")
          return resolve({ ok: false, failure: failureOf(outcome) });
        const { sessions: matches, next } = outcome.result;
        if (outcome.result.epoch !== cursor?.epoch || outcome.result.epoch !== epoch) {
          staleReply(outcome.result.epoch, sentOn);
          return resolve(failed(archivedChangedText));
        }
        taken.push(...matches.slice(0, maxSearchResults - taken.length));
        if (next && JSON.stringify(next) === JSON.stringify(before))
          return resolve(failed(archivedChangedText));
        before = next;
      } while (before && taken.length < maxSearchResults);
    } finally {
      searching = false;
      const next = searchWaiting;
      searchWaiting = undefined;
      if (next) void runSearch(next.text, next.token, next.resolve);
    }
    found = new Set(taken.map((entity) => entity.id));
    report({ ...noChange, sessions: holdAll(taken, epoch) });
    resolve(
      ok(
        taken
          .flatMap((entity) => sessions.get(entity.id) ?? [])
          .filter((session) => session.archivedAt !== null)
          .sort((a, b) => compareArchived(placeOf(a), placeOf(b))),
      ),
    );
  }

  const searchInside: SearchInside = (text, answer, within) => {
    const whose = { computer: "", name: "" };
    const query = cutQuery(text.trim());
    const status = state;
    const can = status.state === "connected" && status.features.includes(conversationSearchFeature);
    if (!query || !can) return () => {};
    const limits = !!within && status.features.includes(missionConversationSearchFeature);
    const params = limits ? { query, mission: within.mission } : { query };
    let stopped = false;
    answer({ ...whose, state: "searching" });
    const sentOn = cursor?.epoch;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function retrySoon() {
      if (!stopped) retry = setTimeout(() => void search(true), searchRetryMs);
    }
    async function search(refresh: boolean) {
      if (stopped || closed) return;
      const outcome = await ask("sessions.search", params);
      if (stopped || closed) return;
      if (outcome.outcome !== "result") {
        if (refresh) return retrySoon();
        return answer({ ...whose, state: "failed" });
      }
      const { epoch, places, sessions: entities, complete } = outcome.result;
      if (epoch !== cursor?.epoch) {
        staleReply(epoch, sentOn);
        return answer({ ...whose, state: "failed" });
      }
      foundInside = new Set(entities.map(({ id }) => id));
      report({ ...noChange, sessions: holdAll(entities, epoch) });
      const known = places.flatMap(({ session: id, seq, time, line }) => {
        const session = sessions.get(id);
        return session ? [{ session, seq, time, line }] : [];
      });
      const chosen = within && !limits;
      answer({
        ...whose,
        state: "found",
        complete,
        places: chosen ? placesWithin(known, [...sessions.values()], within.mission) : known,
        ...(chosen && places.length === maxFoundSessions && { cut: true }),
      });
      if (!complete) retrySoon();
    }
    void search(false);
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  };

  function retain(ids: readonly string[]) {
    retained = new Set(ids);
    for (const id of ids) if (sessions.has(id)) touch(id);
  }

  function listAgents(fresh = false, checkUpdates = false): Promise<Outcome<readonly Agent[]>> {
    const check =
      checkUpdates && announces(agentUpdateChecksFeature) && settings?.checkAgentUpdates !== false;
    if (!fresh && !check && listing && listing.on === connection) return listing.result;
    const generation = ++listings;
    const entry = {
      on: connection,
      result: call("agents.list", check ? { checkUpdates: true } : {}, (result) => result).then(
        (outcome) => {
          if (listing === entry) listing = undefined;
          if (!outcome.ok) return outcome;
          const show = announces(agentUpdateChecksFeature) && settings?.checkAgentUpdates !== false;
          const agents = outcome.value.agents.map((agent) =>
            agentOf(show ? agent : { ...agent, release: undefined }),
          );
          if (generation > namedBy) {
            namedBy = generation;
            removed = new Map(
              Object.entries(outcome.value.removed ?? {}).map(([id, name]) => [
                id,
                name + " (removed)",
              ]),
            );
            nameAgents(agents);
          }
          return ok(agents);
        },
      ),
    };
    if (!check) listing = entry;
    return entry.result;
  }

  function nameAgents(agents: readonly Agent[]) {
    names = new Map(agents.map((agent) => [agent.id, agent]));
    const renamed: Session[] = [];
    for (const session of sessions.values()) {
      const name = nameOf(session.agent);
      if (name.agentName === session.agentName && name.namedById === session.namedById) continue;
      const next = { ...session, ...name };
      sessions.set(session.id, next);
      renamed.push(next);
    }
    report({ ...noChange, sessions: renamed });
  }

  function judge(event: ServerEventMessage) {
    if (connection === undefined) return;
    if (event.kind === "event" && event.connection !== connection) return;
    terminals.event(event);
    if (event.kind === "event" && event.name === "clones.changed")
      return clones.changed(event.data.clones);
    if (
      event.kind === "event" &&
      (event.name === "agents.modelsChanged" ||
        event.name === "agents.setupChanged" ||
        event.name === "agents.setupOutput" ||
        event.name === "agents.setupStep")
    ) {
      for (const listener of setupListeners) listener(event);
      return;
    }
    if (event.kind === "event" && event.name === "forge.signInChanged") {
      for (const listener of signInListeners) listener(event.data);
      return;
    }
    if (event.kind === "event" && event.name === "timeline.changed") {
      const follow = follows.get(event.data.session);
      if (follow) judgeTimeline(event.data.session, follow, event.data);
      return;
    }
    if (event.kind === "event" && event.name === "quickReplies.changed") {
      const follow = follows.get(event.data.session);
      if (follow) {
        if (event.data.text) follow.replies.set(event.data.message, event.data);
        else follow.replies.delete(event.data.message);
        for (const listener of follow.listeners) listener.quickReply?.(event.data);
      }
      return;
    }
    if (event.kind === "event" && event.name === "sideChats.listChanged") {
      for (const listener of chatLists.get(event.data.session) ?? []) listener();
      return;
    }
    if (event.kind === "event" && event.name === "sideChats.changed") {
      for (const listener of sideChats.get(event.data.id) ?? []) listener(event.data);
      return;
    }
    if (event.kind === "event" && event.name === "notifications.sent")
      return notifications.sent(event.data);
    if (event.kind === "invalid") followAll();
    if (tooOld) return;
    if (subscribing) {
      heldBytes += new TextEncoder().encode(JSON.stringify(event)).length;
      if (held.length >= 1000 || heldBytes > 8 * 1024 * 1024) {
        cursor = undefined;
        return subscribe();
      }
      held.push(event);
      return;
    }
    if (event.kind === "invalid") return subscribe();
    if (event.name !== "directory.changed" || !cursor) return;
    const change: DirectoryChanged = (event as DirectoryEvent & { name: "directory.changed" }).data;
    if (change.epoch !== cursor.epoch) return subscribe();
    if (change.seq <= cursor.seq) return;
    if (change.previous !== cursor.seq) return subscribe();
    const changed = apply(change.entities, change.epoch);
    cursor = { epoch: change.epoch, seq: change.seq };
    report(changed);
    notifyConnection();
  }

  const clones = serverClones(ask, () => live);
  const stopEvents = server.onEvent(judge);
  const stopStates = server.onStateChange((next) => {
    stateSeen = true;
    applyState(next);
  });
  void server.getState().then((first) => {
    if (!stateSeen) applyState(first);
  });

  async function call<M extends MethodName, T>(
    method: M,
    params: Params<M>,
    value: (result: Result<M>) => T,
    timeoutMs?: number,
  ): Promise<Outcome<T>> {
    if (Object.hasOwn(customLimitMethods, method) && !announces(customLimitsFeature))
      return failed("Update the server to use custom limits.", errorCode.unsupported);
    if (
      (method === "folderApprovals.list" || method === "folderApprovals.revoke") &&
      !announces(folderApprovalsFeature)
    )
      return failed("This computer cannot manage folder approvals.", errorCode.unsupported);
    if (
      (method === "agents.getLaunch" || method === "agents.setLaunch") &&
      !announces(agentLaunchFeature)
    )
      return failed("Update the server to change launch settings.", errorCode.unsupported);
    if (
      (method === "sessions.decideMove" ||
        (method === "sessions.expectMove" && "resume" in params) ||
        (method === "sessions.startMove" && "proposal" in params)) &&
      !announces(moveProposalsFeature)
    )
      return failed("Update both computers to continue automatically.", errorCode.unsupported);
    if (Object.hasOwn(sessionMoveMethods, method) && !announces(sessionMoveFeature))
      return failed("Update Whaleshark to move a session.", errorCode.unsupported);
    const outcome = await ask(method, params, timeoutMs === undefined ? undefined : { timeoutMs });
    return outcome.outcome === "result"
      ? ok(value(outcome.result))
      : (method === "skills.read" ||
            method === "sessions.continueCli" ||
            method === "sessions.switchAgent" ||
            method === "sessions.restartAgent" ||
            method === "sessions.suggestName" ||
            Object.hasOwn(customLimitMethods, method) ||
            method === "usage.report" ||
            method === "usage.limits" ||
            method === "usage.spendReset") &&
          outcome.outcome === "error"
        ? failed(outcome.message, outcome.code)
        : { ok: false, failure: failureOf(outcome) };
  }

  const announces = (feature: string) =>
    status.source === "server" &&
    status.state.state === "connected" &&
    status.state.features.includes(feature);

  function queueAction(session: string, entry: string, revision?: number) {
    return {
      session,
      entry,
      ...(announces(queueActionRevisionsFeature) && revision !== undefined && { revision }),
    };
  }

  function addedProject({ project }: Result<"projects.add">): Project {
    const { id, name, path, trust } = project;
    return {
      machine: state.machine ?? "local",
      id,
      name,
      path,
      trust: trust ?? null,
      ...sharing(project),
    };
  }

  const cleanupPlan: SessionSource["cleanupPlan"] = async (signal) => {
    const target = status;
    const epoch = cursor?.epoch;
    const plan = await call("worktrees.cleanupPlan", {}, (result) => result, 330_000);
    if (!plan.ok) return plan;
    const names = new Map<string, Pick<Session, "title" | "project">>();
    const ids = new Set(
      [...plan.value.proposed, ...plan.value.skipped].map((item) => item.session),
    );
    const missing = [...ids].filter((id) => !sessions.has(id));
    while (missing.length && status === target && !signal?.aborted) {
      const batch = missing.splice(0, maxGetSessions);
      const reply = await ask("sessions.get", { sessions: batch });
      if (reply.outcome !== "result" || reply.result.epoch !== epoch || cursor?.epoch !== epoch)
        break;
      for (const { id, data } of reply.result.sessions)
        names.set(id, { title: data.title, project: data.project });
    }
    return status === target ? ok({ ...plan.value, names }) : failed(appFailures.connection_lost);
  };

  async function connectionCall<
    M extends
      | "sessions.stopSubagent"
      | "forge.account"
      | "forge.signIn"
      | "forge.signInStop"
      | "agents.setupProviders"
      | "agents.setupStart"
      | "agents.setupInput"
      | "agents.setupStop"
      | "agents.setupRuns",
    T,
  >(
    method: M,
    params: Params<M>,
    read: (result: Result<M>) => T,
    receive?: (value: T) => void,
  ): Promise<Outcome<T>> {
    const on = connection;
    const reply = await onMachine<M>(() =>
      server.request(method, params).then((outcome) => {
        if (outcome.outcome === "result" && on === connection && outcome.connection === on)
          receive?.(read(outcome.result));
        return outcome;
      }),
    );
    if (on !== connection || (reply.outcome === "result" && reply.connection !== on))
      return failed(appFailures.connection_lost);
    if (reply.outcome === "error") return failed(reply.message, reply.code);
    return reply.outcome === "result" ? ok(read(reply.result)) : failed(appFailures[reply.reason]);
  }

  const done = () => undefined;
  function snooze(session: string, until: number | null, expected?: number | null) {
    return call(
      "sessions.snooze",
      {
        session,
        until,
        ...(expected !== undefined && announces(checkedSessionActionsFeature) && { expected }),
      },
      done,
    );
  }

  function secretReplacement(replace?: string) {
    return replace && announces(replaceVariableFeature) ? { replace } : {};
  }

  const forgeSignIn: ForgeSignInSource = {
    account: (refresh) =>
      connectionCall("forge.account", { forge: "github", refresh }, (account) => account),
    start: (params) => connectionCall("forge.signIn", params, ({ run }) => run),
    stop: (params) => connectionCall("forge.signInStop", params, done),
    subscribe(listener) {
      signInListeners.add(listener);
      return () => signInListeners.delete(listener);
    },
  };

  async function markSeen(session: string): Promise<Outcome<void>> {
    const follow = follows.get(session);
    if (!follow?.cursor) return ok(undefined);
    follow.seen = follow.cursor;
    return sendSeen(session, follow);
  }

  function sendSeen(session: string, follow: Follow): Promise<Outcome<void>> {
    if (follow.marking) return follow.marking;
    if (!follow.seen || sameCursor(follow.seen, follow.marked)) {
      return Promise.resolve(ok(undefined));
    }
    follow.marking = markUpToSeen(session, follow, follow.seen);
    return follow.marking;
  }

  async function markUpToSeen(
    session: string,
    follow: Follow,
    first: Cursor,
  ): Promise<Outcome<void>> {
    for (let sent = first; ; sent = follow.seen) {
      const outcome = await call("sessions.markRead", { session, seq: sent.seq }, done);
      if (outcome.ok) follow.marked = sent;
      if (!follow.seen || sameCursor(follow.seen, sent)) {
        follow.marking = undefined;
        return outcome;
      }
    }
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
    const outcome = await turn(() => ask("timeline.fetch", { session, before: seq + 1 }));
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

  /** Says in the app's words that the message a change was for left the queue. */
  const leftQueue = (outcome: Outcome<undefined>): Outcome<void> =>
    !outcome.ok &&
    outcome.failure.code === errorCode.notFound &&
    outcome.failure.message.startsWith("The session has no queued message ")
      ? failed(leftQueueText, errorCode.notFound)
      : outcome;

  const send: SessionSource["send"] = async (
    session,
    text,
    delivery,
    attachments,
    again,
    key,
    replaces,
    quotes,
    replaceThrough,
    secrets,
  ) => {
    if (secrets?.length) {
      if (
        !key ||
        delivery !== "start" ||
        again ||
        replaces ||
        !live ||
        !hasFeature(status, messageSecretsFeature)
      )
        return failed("Temporary secrets need an idle connected session on an updated server.");
      const result = await call(
        "sessions.sendWithSecrets",
        { session, key, text, attachments, quotes, secrets },
        () => undefined,
      );
      return result.ok
        ? result
        : failed("Could not send the protected message. Check the connection and retry.");
    }
    const sending = measuring.start("app_send", session);
    const reply = await ask(
      "sessions.send",
      {
        session,
        text,
        ...(delivery !== "start" && { delivery }),
        ...(delivery === "steer" &&
          hasFeature(status, quickRepliesFeature) && { quickReply: true as const }),
        ...(attachments?.length && { attachments }),
        ...(again && { again }),
        ...(key && { key }),
        ...(replaces !== undefined && { replaces }),
        ...(replaceThrough !== undefined && { replaceThrough }),
        ...(quotes && hasFeature(status, quotePlacesFeature) && { quotes }),
      },
      sending && { trace: sending.trace },
    );
    sending?.end(endingOf(reply));
    const outcome: Outcome<void> =
      reply.outcome === "result" ? ok(undefined) : { ok: false, failure: failureOf(reply) };
    if (outcome.ok || outcome.failure.code !== errorCode.notFound || !attachments?.length)
      return outcome;
    const { code, message } = outcome.failure;
    if (message.startsWith("No session has the id ")) return outcome;
    const attachment = attachments.find((id) => message.includes(JSON.stringify(id)));
    return {
      ok: false,
      failure: { code, message: expiredAttachmentText, ...(attachment && { attachment }) },
    };
  };

  const unavailableOptions =
    "This connection cannot use the selected agent options. Reconnect and check your choices.";
  async function startSession({
    acpOptions,
    project,
    agent,
    text,
    key,
    attachments,
    mode,
    model,
    thinkingLevel,
    fast,
    ultracode,
    contextTier,
    copilotAgent,
    worktree,
    from,
    secrets,
  }: StartRequest): Promise<StartOutcome> {
    if (acpOptions && !hasFeature(status, "acp-offers"))
      return { outcome: "not-started", failure: { message: unavailableOptions } };
    if (projects.get(project)?.archived)
      return { outcome: "not-started", failure: { message: archivedFolderText } };
    const startedOn = state.machine;
    const on = connection;
    const branch = worktree?.branch?.trim();
    const request = worktree && {
      base: worktree.base,
      ...(worktree.preparation &&
        announces(worktreePreparationFeature) && { preparation: worktree.preparation }),
      ...(branch
        ? { branch }
        : { hint: Array.from(text.trim()).slice(0, maxBranchHintCharacters).join("") }),
    };
    if (request) {
      const failure = startFailure(request);
      if (failure) return { outcome: "not-started", failure };
    }
    const started = await call(
      "sessions.start",
      {
        project,
        agent,
        ...(acpOptions && { acpOptions }),
        ...(request && { worktree: request }),
        ...(mode !== null && { mode }),
        ...(model !== null && { model }),
        ...(thinkingLevel !== null && { thinkingLevel }),
        ...(fast && { fast }),
        ...(contextTier && hasFeature(status, copilotOptionsFeature) && { contextTier }),
        ...(copilotAgent && hasFeature(status, copilotOptionsFeature) && { copilotAgent }),
        ...(ultracode && { ultracode }),
        ...(from && { from }),
      },
      (result) => result,
      worktree ? 600_000 : model === null ? undefined : modelCallTimeoutMs,
    );
    if (!started.ok) return { outcome: "not-started", failure: started.failure };
    const { session: entity, copied } = started.value;
    const session = entity.id;
    const created = { session, ...(copied && { copied }) };
    if (state.machine !== startedOn || (worktree && on !== connection)) {
      return { outcome: "not-sent", ...created, failure: { message: appFailures.connection_lost } };
    }
    if (!sessions.has(session)) awaited = [...awaited, session].slice(-maxAwaitedStarts);
    if (worktree && !entity.data.worktree) {
      return {
        outcome: "not-sent",
        ...created,
        failure: {
          message:
            "The server started the session without a worktree, in the folder itself. Your message was not sent.",
        },
      };
    }
    const taken = key && hasFeature(status, messageKeysFeature) ? key : undefined;
    const sent = secrets?.length
      ? await send(
          session,
          text,
          "start",
          attachments,
          undefined,
          key,
          undefined,
          undefined,
          undefined,
          secrets,
        )
      : await send(session, text, "start", attachments, undefined, taken);
    return sent.ok
      ? { outcome: "started", ...created }
      : {
          outcome: "not-sent",
          ...created,
          failure: sent.failure,
          ...(taken && { keyed: true as const }),
        };
  }

  function currentMcp(target: Target) {
    return (
      !closed &&
      live &&
      connection !== undefined &&
      state.machine === owner &&
      status === target.connection &&
      target.directory === mcp
    );
  }

  async function discover<M extends "mcp.scanImports" | "mcp.importServers" | "mcp.repoFiles">(
    target: Target,
    method: M,
    params: Params<M>,
  ): Promise<Outcome<Result<M>>> {
    const on = connection;
    if (
      !currentMcp(target) ||
      !methods[method].params.safeParse(params).success ||
      ("project" in params && !projects.has(params.project))
    )
      return failed(stale);
    const lost = () =>
      method === "mcp.importServers"
        ? failed<Result<M>>(uncertain, "uncertain")
        : failed<Result<M>>("Could not read the preview. It may be too large or unavailable.");
    try {
      const reply = await ask(method, params, { connection: on });
      if (
        closed ||
        connection !== on ||
        status !== target.connection ||
        reply.outcome === "failure"
      )
        return lost();
      if (reply.outcome === "error") {
        if (reply.code === "not_found") return failed("This folder is no longer available.");
        if (reply.code === "unknown_method")
          return failed("The server on this connection is too old for this.", "unknown_method");
        return failed("Request refused. The entries may be too large.");
      }
      if (reply.connection !== on) return lost();
      return ok(reply.result);
    } catch {
      return lost();
    }
  }

  const readMedia: SessionSource["readMedia"] = (source, part) =>
    call("media.read", { source, ...part }, ({ data, size, version }) => ({
      bytes: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)),
      size,
      version,
    }));

  return {
    forge: (project, session) => ({
      ...createForgeServerSource(server, project, announces, session),
      checksComparison: announces(forgeComparisonFeature),
    }),
    get cursor() {
      return cursor;
    },
    webhooks,
    schedules,
    missions,
    favorites,
    close() {
      schedules.apply([], true);
      missions.apply([], true);
      closed = true;
      connection = undefined;
      live = false;
      status = currentStatus();
      terminals.sync(status);
      schedules.sync(status);
      missions.sync(status);
      icons.close();
      favorites.sync(status);
      for (const lose of unanswered) lose();
      unanswered.clear();
      setupListeners.clear();
      signInListeners.clear();
      clones.close();
      notifications.pause(true);
      stopStates();
      stopEvents();
      clearTimeout(retryTimer);
      subscription++;
      for (const follow of follows.values()) stopFollowing(follow);
      follows.clear();
      kept.clear();
    },
    subscribeNotifications: (listener) => notifications.listen(listener),
    getState: () => data,
    favicon: (_session, host) =>
      announces(faviconFeature)
        ? call("images.favicon", { host }, ({ icon }) =>
            icon ? `data:${icon.type};base64,${icon.data}` : null,
          )
        : Promise.resolve(ok(null)),
    projectIcon: icons.read,
    watchProjectIcon: icons.watch,
    ...clones.actions,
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
    retryConnection: () => {
      if (closed) return;
      if (syncFailed) subscribe();
      else server.retry();
    },
    keep: (session, kept) => call("sessions.keep", { session, kept }, done),
    reportUnsent: (device, sessions) => call("sessions.unsent", { device, sessions }, done),
    setAutoArchive: (session, neverAutoArchive) =>
      announces(automaticArchiveFeature)
        ? call("sessions.setAutoArchive", { session, neverAutoArchive }, done)
        : Promise.resolve(
            failed("Update the server to change automatic archive.", errorCode.unsupported),
          ),
    previewArchive: (proposal) =>
      announces(automaticArchiveFeature)
        ? call("sessions.previewArchive", proposal, ({ count }) => count)
        : Promise.resolve(
            failed("Update the server to preview automatic archive.", errorCode.unsupported),
          ),
    pin: (session, restore) =>
      call(
        "sessions.pin",
        {
          session,
          pinned: true,
          ...(restore !== undefined && announces(restorePinFeature) && { restore }),
        },
        done,
      ),
    unpin: (session) => call("sessions.pin", { session, pinned: false }, done),
    canWriteTitles: (id) => {
      const agent = names.get(id);
      return agent?.state === "ready" && !!agent.canWriteTitles;
    },
    suggestName: (session, title) =>
      call("sessions.suggestName", { session, title }, (result) => result.title, 135_000),
    rename: (session, title, expected) => {
      const checked = checkTitle(title);
      if ("failure" in checked) return Promise.resolve({ ok: false, failure: checked.failure });
      if (
        expected !== undefined &&
        !(expected === "" && announces(checkedSessionActionsFeature)) &&
        (!isTitle(expected) || expected !== expected.trim())
      ) {
        if (sessions.get(session)?.title !== expected)
          return Promise.resolve(
            failed<void>("The session name has changed.", errorCode.sessionBusy),
          );
        return call("sessions.rename", { session, title: checked.title }, done);
      }
      return call(
        "sessions.rename",
        { session, title: checked.title, ...(expected !== undefined && { expected }) },
        done,
      );
    },
    snooze,
    wake: (session, expected) => snooze(session, null, expected),
    goOn: (session, on) => call("sessions.goOn", { session, on }, done),
    archive: (session) => call("sessions.archive", { session, archived: true }, done),
    inspectMove: (session) => call("sessions.inspectMove", { session }, (result) => result),
    expectMove: (params) => call("sessions.expectMove", params, (result) => result),
    decideMove: (params) => call("sessions.decideMove", params, done),
    startMove: (params) => call("sessions.startMove", params, done),
    stopMove: (session) => call("sessions.stopMove", { session }, done),
    reclaimMove: (session) => call("sessions.reclaimMove", { session }, done),
    privateFiles: (session) => call("sessions.privateFiles", { session }, (result) => result),
    deleteSession: (session, deleteFiles, fingerprint) => {
      const removeWorktree = announces(deleteSessionWorktreeFeature) ? fingerprint : undefined;
      return call(
        "sessions.delete",
        {
          session,
          ...(deleteFiles && { deleteFiles }),
          ...(removeWorktree && { removeWorktree }),
        },
        (result) => result,
        removeWorktree ? worktreeRemovalMs : undefined,
      );
    },
    unarchive: (session) => call("sessions.archive", { session, archived: false }, done),
    markRead: (session, expected) =>
      call(
        "sessions.markRead",
        { session, ...(expected !== undefined && announces(checkedReadsFeature) && { expected }) },
        done,
      ),
    markUnread: (session) => call("sessions.markUnread", { session }, done),
    markSeen,
    loadArchived,
    searchArchived,
    searchInside,
    retain,
    showReference,
    switchAgent: (session, agent, giveSummary) =>
      giveSummary !== undefined && !announces(startAnewFeature)
        ? Promise.resolve(failed("This server cannot start the agent anew."))
        : call(
            "sessions.switchAgent",
            { session, agent, ...(giveSummary !== undefined && { giveSummary }) },
            () => undefined,
            modelCallTimeoutMs,
          ),
    restartAgent: (session) =>
      announces(restartAgentFeature)
        ? call("sessions.restartAgent", { session }, done)
        : Promise.resolve(failed("This server cannot restart the agent.", errorCode.unsupported)),
    listCommands: (session) => call("sessions.commands", { session }, (result) => result),
    listCopilotAgents: (target) => call("copilot.agents", { target }, (result) => result),
    listSkills: (agent, target) => call("skills.list", { agent, target }, (result) => result),
    readSkill: (agent, target, name) =>
      announces(skillTextFeature)
        ? call("skills.read", { agent, target, name }, (result) => result)
        : Promise.resolve(failed("This server cannot insert skill text.", errorCode.unsupported)),
    findChats: (query) =>
      announces(composerReferencesFeature)
        ? call("sideChats.find", { query }, (result) => result)
        : Promise.resolve(ok({ chats: [] })),
    findFiles: (target, query, folders) =>
      call(
        "files.find",
        { target, query, ...(folders && announces(composerReferencesFeature) && { folders }) },
        (result) => result,
      ),
    upload: async (name, bytes, signal, asFile) => {
      const size = "size" in bytes ? bytes.size : bytes.byteLength;
      const outcome = await onMachine<"attachments.upload">(() =>
        server.upload({ name, size, ...(asFile && { asFile }) }, bytes, signal),
      );
      return outcome.outcome === "result"
        ? ok(outcome.result.attachment)
        : { ok: false, failure: failureOf(outcome) };
    },
    uploadRecording: async (name, bytes, signal) => {
      const outcome = await onMachine<"attachments.upload">(() =>
        server.upload({ name, size: bytes.byteLength, audio: true }, bytes, signal),
      );
      return outcome.outcome === "result"
        ? ok(outcome.result.attachment)
        : { ok: false, failure: failureOf(outcome) };
    },
    readMedia,
    openMedia: async (source, name, known) => {
      if (state.state !== "connected" || !announces("media"))
        return failed("This file is not available.");
      const { machine, connection } = state;
      const first = await readMedia(source, {
        offset: 0,
        length: 1,
        ...(known && { version: known }),
      });
      if (!first.ok) return first;
      const { size, version } = first.value;
      try {
        return ok(
          await stream(
            { source, name, size, version },
            machine,
            connection,
            async (offset, length) => {
              if (state.state !== "connected" || state.connection !== connection)
                throw new Error("The connection changed.");
              const page = await readMedia(source, { offset, length, version });
              if (!page.ok || page.value.version !== version || page.value.size !== size)
                throw new Error("Could not read the file.");
              return page.value.bytes;
            },
          ),
        );
      } catch {
        return failed("Could not open the file.");
      }
    },
    readRecording: (id) =>
      call("attachments.read", { id }, ({ data }) =>
        Uint8Array.from(atob(data), (char) => char.charCodeAt(0)),
      ),
    readVideo: async (session, item, size, signal) => {
      const whole = new Uint8Array(size);
      let offset = 0;
      const transfer = reserveTransfer(server);
      const stop = server.onData?.((frame) => {
        if (frame.kind !== "data" || frame.transfer !== transfer) return;
        whole.set(frame.bytes.subarray(0, size - offset), offset);
        offset += frame.bytes.length;
      });
      try {
        while (offset < size && !signal.aborted) {
          const length = Math.min(maxDataBytes, size - offset);
          const from = offset;
          const params = { session, item, offset, length, transfer };
          const part = await call("proofs.video", params, () => undefined);
          if (!part.ok) return part;
          if (offset === from) return failed(appFailures.connection_lost, "connection_lost");
        }
        return ok(whole);
      } finally {
        stop?.();
      }
    },
    readPicture: async (session, { kind, item, id }, wanted) => {
      const source: Params<"images.read">["source"] =
        kind === "file"
          ? { kind, session, path: id, version: item }
          : kind === "sent"
            ? { kind, session, item, attachment: id }
            : kind === "proof"
              ? { kind, session, item, picture: id as ProofPicture }
              : { kind, session, item, address: id };
      let bytes = "";
      let after: Params<"images.read">["after"];
      for (;;) {
        const page = await call(
          "images.read",
          {
            source,
            ...((kind === "reply" || (kind === "file" && /\.svg$/i.test(id))) && { svg: true }),
            ...(after && { after }),
          },
          (result) => result,
        );
        if (wanted && !wanted()) return failed("Picture loading stopped.");
        if (!page.ok) return page;
        const { mediaType, version, data, next } = page.value;
        bytes += atob(data);
        if (next === null) return ok(`data:${mediaType};base64,${btoa(bytes)}`);
        after = { version, offset: next };
      }
    },
    send,
    queue: (session) =>
      call("sessions.queue", { session }, ({ entries }) =>
        entries.map(({ id, kind, text, at, attachments, from, revision, held, reused }) => ({
          ...(reused && { reused }),
          ...(held && { held }),
          ...(revision !== undefined && { revision }),
          id,
          kind: kind === "steer" || kind === "follow-up" ? kind : "unknown",
          text,
          at,
          ...(from && { from }),
          ...(attachments && { attachments }),
        })),
      ),
    unqueue: async (session, entry, revision) =>
      leftQueue(
        await call("sessions.unqueue", queueAction(session, entry, revision), () => undefined),
      ),
    editQueued: async (session, entry, text, attachments, revision) => {
      const params = {
        session,
        entry,
        text,
        ...(revision !== undefined && { revision }),
        ...(attachments.length > 0 && { attachments }),
      };
      const outcome = await call("sessions.editQueued", params, () => undefined);
      return leftQueue(outcome);
    },
    moveQueued: async (session, entry, before) =>
      leftQueue(await call("sessions.moveQueued", { session, entry, before }, () => undefined)),
    sendQueued: async (session, entry, revision) =>
      leftQueue(
        await call(
          "sessions.sendQueued",
          {
            ...queueAction(session, entry, revision),
            ...(hasFeature(status, quickRepliesFeature) && { quickReply: true as const }),
          },
          () => undefined,
        ),
      ),
    restoreQueued: (session, entry) =>
      call("sessions.restoreQueued", { session, entry }, () => undefined),
    listModels: (agent, refresh) =>
      call(
        "agents.models",
        { agent, ...(refresh && { refresh }) },
        ({ models }) =>
          models.map(
            ({
              id,
              name,
              description,
              provider,
              default: isDefault,
              thinkingLevels,
              defaultThinkingLevel,
              contextTiers,
              defaultContextTier,
              retirementDate,
              retentionNote,
              fast,
              audio,
              added,
            }) => ({
              ...(fast && { fast }),
              ...(audio && { audio }),
              ...(added && { added }),
              ...(provider && { provider }),
              ...(contextTiers && { contextTiers, defaultContextTier }),
              ...(retirementDate && { retirementDate }),
              ...(retentionNote && { retentionNote }),
              ...(defaultThinkingLevel && { defaultLevel: defaultThinkingLevel }),
              id,
              name,
              description,
              isDefault,
              levels: thinkingLevels.map((level) => ({ id: level.id, name: level.name })),
            }),
          ),
        modelCallTimeoutMs,
      ),
    setModel: (session, model, thinkingLevel, ultracode, fast, contextTier, acpOptions) =>
      acpOptions && !hasFeature(status, "acp-offers")
        ? Promise.resolve(failed(unavailableOptions, errorCode.unsupported))
        : call(
            "sessions.setModel",
            {
              session,
              model,
              thinkingLevel,
              ...(acpOptions && { acpOptions }),
              ...(fast !== undefined && { fast }),
              ...(contextTier !== undefined &&
                hasFeature(status, copilotOptionsFeature) && { contextTier }),
              ...(ultracode !== undefined && { ultracode }),
            },
            () => undefined,
            modelCallTimeoutMs,
          ),
    compact: (session) => call("sessions.compact", { session }, () => undefined),
    stop: (session) => call("sessions.stop", { session }, () => undefined),
    async stopSubagent(session, item) {
      const params = sessionsStopSubagentParamsSchema.safeParse({ session, item });
      if (!params.success)
        return failed("Invalid session or subagent item.", errorCode.invalidParams);
      const follow = follows.get(session);
      if (follow && follow.state !== "current")
        return failed("Wait for the conversation to catch up.", errorCode.sessionBusy);
      return connectionCall("sessions.stopSubagent", params.data, done);
    },
    stopBackground: (session, id) => call("sessions.stopBackground", { session, id }, done),
    async listPorts(session) {
      if (settings?.discoverSessionPorts === false) return ok([]);
      const on = connection;
      if (!live || on === undefined) return failed(appFailures.not_connected);
      const reply = await ask("ports.list", { session }, { connection: on });
      if (!live || connection !== on || (reply.outcome === "result" && reply.connection !== on))
        return failed(appFailures.connection_lost);
      if (reply.outcome === "error") return failed(reply.message, reply.code);
      return reply.outcome === "result"
        ? ok(reply.result.ports)
        : failed(appFailures[reply.reason]);
    },
    async stopPort(session, stopToken, on) {
      if (!live || on !== connection) return failed(appFailures.connection_lost);
      if (!announces(sessionServersFeature))
        return failed("This server cannot stop listeners.", errorCode.unsupported);
      if (settings?.discoverSessionPorts === false) return failed("Find local servers is off.");
      const reply = await ask("ports.stop", { session, stopToken }, { connection: on });
      if (!live || connection !== on || (reply.outcome === "result" && reply.connection !== on))
        return failed(appFailures.connection_lost);
      if (reply.outcome === "error") return failed(reply.message, reply.code);
      return reply.outcome === "result" ? ok(undefined) : failed(appFailures[reply.reason]);
    },
    sessionPoints: (session) =>
      announces(goingBackFeature)
        ? call("sessions.points", { session }, ({ points }) => points)
        : Promise.resolve(ok([])),
    goBack: (session, item, files) =>
      call("sessions.goBack", { session, item, ...files }, ({ lost }) => lost),
    undoGoBack: (session, files) =>
      call("sessions.undoGoBack", { session, ...files }, ({ lost }) => lost),
    copySession: (session, item) =>
      call("sessions.copy", { session, item }, (made) => made.session),
    listSideChats: (session, archived) =>
      announces(sideChatListFeature)
        ? call(
            "sideChats.list",
            { session, ...(archived && { archived: true }) },
            ({ chats }) => chats,
          )
        : Promise.resolve(failed("Update the server to list side chats.")),
    watchSideChatList(session, listener) {
      const listeners = chatLists.get(session) ?? new Set();
      chatLists.set(session, listeners.add(listener));
      return () => {
        listeners.delete(listener);
        if (!listeners.size) chatLists.delete(session);
      };
    },
    openSideChat: (session, replace, check, target) =>
      target && !announces(sideChatListFeature)
        ? Promise.resolve(failed("Update the server to choose a side chat."))
        : replace && !announces(replaceSideChatFeature)
          ? Promise.resolve(failed("Update the server to replace a side chat."))
          : call(
              "sideChats.open",
              replace
                ? { session, fresh: true, replace }
                : { session, ...target, ...(check && announces(sideChatKeysFeature) && { check }) },
              ({ chat }) => chat,
            ),
    sideChatReceived: (session, key) =>
      call("sideChats.received", { session, key }, ({ accepted }) => accepted),
    askSideChat: (chat, text, quotes, key) =>
      call(
        "sideChats.send",
        {
          chat,
          text,
          ...(key && announces(sideChatKeysFeature) && { key }),
          ...(quotes && hasFeature(status, quotePlacesFeature) && { quotes }),
        },
        done,
      ),
    stopSideChat: (chat) => call("sideChats.stop", { chat }, done),
    deleteSideChat: (chat) => call("sideChats.delete", { chat }, done),
    restoreSideChat: (chat) => call("sideChats.restore", { chat }, (result) => result.chat),
    watchSideChat: (chat, listener) => {
      const listeners = sideChats.get(chat) ?? new Set();
      sideChats.set(chat, listeners.add(listener));
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) sideChats.delete(chat);
      };
    },
    answer: (session, request, answer) => {
      if (
        answer.kind === "approval" &&
        answer.choice === "allow-folder" &&
        !announces(folderApprovalsFeature)
      )
        return Promise.resolve(
          failed("This computer cannot remember approvals for a folder.", errorCode.unsupported),
        );
      if (answer.kind === "secret")
        return ask("sessions.answer", { session, request, answer }).then(secretAnswerOutcome);
      if (
        answer.kind === "question" &&
        answer.answers?.some((one) => one.attachments?.length) &&
        !announces(answerAttachmentsFeature)
      )
        return Promise.resolve(failed("This computer cannot take files with an answer."));
      const given =
        answer.kind === "question"
          ? {
              kind: answer.kind,
              answers:
                answer.answers?.map((one) => ({
                  written: one.written,
                  chosen: [...one.chosen],
                  ...(one.attachments?.length && {
                    attachments: one.attachments.map((file) => file.id),
                  }),
                })) ?? null,
            }
          : answer;
      return call("sessions.answer", { session, request, answer: given }, () => undefined);
    },
    requestDetails: requestDetailsOf,
    setMode: (session, mode) => call("sessions.setMode", { session, mode }, () => undefined),
    moveToFolder: (session, project, destination) =>
      hasFeature(status, sessionFolderMoveFeature)
        ? call(
            "sessions.moveToFolder",
            { session, project, destination },
            (result) => result.project,
          )
        : Promise.resolve(
            failed("This server cannot move sessions to folders.", errorCode.unsupported),
          ),
    continueWithoutFolder: (session, project) =>
      call("sessions.continueWithoutFolder", { session, project }, (result) => result.project),
    projectMissing: (project) => call("projects.missing", { project }, (result) => result.missing),
    relocateProject: (project, path, confirm) =>
      call("projects.relocate", { project, path, ...(confirm && { confirm }) }, (result) => result),
    holdsSomethingToTrust: (project) => call("projects.toTrust", { project }, ({ holds }) => holds),
    reviewRepositoryCommand: (project, command, allow) =>
      call("projects.reviewRepositoryCommand", { project, command, allow }, done),
    setProjectChoices: async (project, change) => {
      if (change.gitAutoPull !== undefined && !announces(gitAutoPullFeature))
        return failed(
          "Update the server to keep the default branch up to date.",
          errorCode.unsupported,
        );
      if ("agentBrowserAccess" in change && (!live || !announces(agentBrowserAccessFeature)))
        return failed(
          "Connect to an updated server to change Agent browser access.",
          errorCode.unsupported,
        );
      if (change.agentOverride && !announces(folderAgentsFeature))
        return failed("Update the server to choose folder agents.", errorCode.unsupported);
      if (change.gitText && !announces(gitTextRulesFeature))
        return failed(updateForGitText, errorCode.unsupported);
      if (change.titleInstructions !== undefined) {
        if (!announces(sessionTitleInstructionsFeature))
          return failed(updateForTitleInstructions, errorCode.unsupported);
        const error = machineSettingsError({ titleInstructions: change.titleInstructions });
        if (error) return failed(error, "invalid_params");
      }
      if (change.folderMark && !announces(folderCustomIconsFeature))
        return failed("Update the server to choose a custom folder icon.", errorCode.unsupported);
      const params = { project, ...change };
      const setupSupported = announces(worktreeSetupFeature);
      const wait = setupSupported && announces(worktreeSetupWaitFeature);
      const cleanupSupported = announces(worktreeArchiveCommandFeature);
      if (!wait || !cleanupSupported) {
        const compatible = ({ setup, waitForSetup, cleanup, ...command }: CommandChoice) => ({
          ...command,
          ...(setupSupported && setup !== undefined && { setup }),
          ...(wait && waitForSetup !== undefined && { waitForSetup }),
          ...(cleanupSupported && cleanup !== undefined && { cleanup }),
        });
        if (params.commands) params.commands = params.commands.map(compatible);
        if (params.expectedCommands)
          params.expectedCommands = params.expectedCommands.map(compatible);
      }
      return call("projects.setChoices", params, done);
    },
    listProjectIcons: (project) =>
      call("projects.icons", { project, types: [...iconTypes] }, ({ icons }) =>
        icons.map(({ path, type, data }) => ({ path, url: `data:${type};base64,${data}` })),
      ),
    setProjectTrust: (project, trust) =>
      call("projects.setTrust", { project, trust }, () => undefined),
    listFolderApprovals: () => call("folderApprovals.list", {}, ({ approvals }) => approvals),
    revokeFolderApprovals: (ids) => call("folderApprovals.revoke", { ids }, done),
    setProjectVariables: (project, env, changed) =>
      call(
        "projects.setVariables",
        { project, env, ...(announces(changedVariablesFeature) && { changed }) },
        done,
      ),
    setProjectSecret: (project, name, value, replace, onlyIfAbsent) => {
      const params = {
        project,
        name,
        value,
        ...secretReplacement(replace),
        ...(onlyIfAbsent && { onlyIfAbsent: true as const }),
      };
      return call("projects.setSecret", params, () =>
        params.replace ? ("replaced" as const) : undefined,
      );
    },
    projectRemoval: (id) => call("projects.removal", { id }, (result) => result, 60_000),
    removeProject: (id, sessions) =>
      call(
        "projects.remove",
        announces(projectRemovalCountFeature) ? { id, sessions } : { id },
        (result) => result.kept,
        180_000,
      ),
    startGit: (target) => call("git.init", { target }, () => undefined),
    prepareWorktree: async (project, base, preparation) =>
      announces(worktreePreparationFeature)
        ? call("worktrees.prepare", { project, base, preparation }, (result) => result.accepted)
        : ok(false),
    releaseWorktree: async (_project, preparation) =>
      announces(worktreePreparationFeature)
        ? call("worktrees.release", { preparation }, () => undefined)
        : ok(undefined),
    listBases: (project) => call("worktrees.bases", { project }, (result) => result, 45_000),
    moveToWorktree: async (session, branch) => {
      const server = state;
      const reply = await ask(
        "sessions.moveToWorktree",
        branch ? { session, branch } : { session },
        { timeoutMs: 600_000 },
      );
      if (reply.outcome === "failure") return failed(appFailures[reply.reason], reply.reason);
      if (reply.outcome === "error") return failed(reply.message, reply.code);
      const { result } = reply;
      if (result.session.id !== session) return failed(appFailures.invalid, "invalid");
      return ok({
        ...result,
        session: sessionOf(result.session, nameOf(result.session.data.agent), server),
      });
    },
    worktreeDetails: (session) => call("sessions.worktree", { session }, (result) => result),
    cleanupSetup: async (session) =>
      announces(worktreeCacheCleanupFeature) && announces(worktreeSetupFeature)
        ? call("sessions.worktreeSetup", { session }, (result) => result)
        : failed("This server does not support setup after cleanup.", errorCode.unsupported),
    setupAfterCleanup: async (session, cacheCleanup) =>
      announces(worktreeCacheCleanupFeature) && announces(worktreeSetupFeature)
        ? call("sessions.setupAfterCleanup", { session, cacheCleanup }, ({ setup }) => setup)
        : failed("This server does not support setup after cleanup.", errorCode.unsupported),
    cleanCaches: async (selection) =>
      announces(worktreeCacheCleanupFeature)
        ? call("worktrees.cleanCaches", selection, (result) => result, 600_000)
        : failed("This server does not support cache cleanup.", errorCode.unsupported),
    worktreeSetup: async (session) =>
      announces(worktreeSetupFeature)
        ? call("sessions.worktreeSetup", { session }, ({ setup }) => setup)
        : ok(null),
    retryWorktreeSetup: async (session, attempt) =>
      announces(worktreeSetupFeature)
        ? call("sessions.retryWorktreeSetup", { session, attempt }, ({ setup }) => setup)
        : failed("This server does not support worktree setup.", errorCode.unsupported),
    cancelWorktreeSetup: async (session, attempt) =>
      announces(worktreeSetupFeature)
        ? call("sessions.cancelWorktreeSetup", { session, attempt }, ({ setup }) => setup)
        : failed("This server does not support worktree setup.", errorCode.unsupported),
    readTerminal: async (session, terminal) =>
      announces(terminalReadFeature)
        ? call("terminals.read", { target: { session }, terminal }, ({ lines }) => lines)
        : failed("This server cannot read terminal output.", errorCode.unsupported),
    cleanupPlan,
    cleanUp: (selection) => call("worktrees.cleanUp", selection, (result) => result, 600_000),
    checkWorktree: (session) => call("worktrees.check", { session }, (result) => result, 75_000),
    removeWorktree: (session, fingerprint, deleteUnpushedBranch) =>
      call(
        "worktrees.remove",
        { session, fingerprint, deleteUnpushedBranch },
        (result) => result,
        worktreeRemovalMs,
      ),
    setWorktreeSettings: async (project, change) => {
      const error = projectSettingsError(change);
      return error
        ? failed(error, "invalid_params")
        : call("projects.setWorktreeSettings", { project, ...change }, done);
    },
    titleApiState: () => call("titleApi.state", {}, (result) => result),
    checkTitleApi: async (params) => {
      if (params.model && !announces("short-text-writers"))
        return failed("Update the server to test generation.");
      const reply = await ask("titleApi.check", params, { timeoutMs: 15_000 });
      if (reply.outcome === "result") return ok(reply.result);
      if (reply.outcome === "failure") return failed(appFailures[reply.reason]);
      return failed(
        reply.code === errorCode.failed && !(params.key && reply.message.includes(params.key))
          ? reply.message
          : "Could not check the model API.",
      );
    },
    setTitleKey: async (params) => {
      const reply = await ask("titleApi.setKey", params);
      return reply.outcome === "result"
        ? ok(undefined)
        : failed("Could not save the model API key.");
    },
    removeTitleKey: () => call("titleApi.removeKey", {}, done),
    checkWindowsShells: async () =>
      live && announces(windowsShellFeature)
        ? call("settings.checkWindowsShells", {}, done)
        : failed("Windows shell selection is unavailable."),
    updateSettings: async (change) => {
      if ("windowsShell" in change && (!live || !announces(windowsShellFeature)))
        return failed("Windows shell selection is unavailable.");

      if (
        ("dictationWriter" in change || "gitTextWriter" in change) &&
        !announces("short-text-writers")
      )
        return failed("Update the server to choose separate writers.");
      if (
        ("archiveInactive" in change ||
          "archiveOnClose" in change ||
          "archiveIdleDays" in change ||
          "archiveKeepPullRequests" in change) &&
        !announces(automaticArchiveFeature)
      )
        return failed("Update the server to change automatic archive.", errorCode.unsupported);
      if ("prepareWorktrees" in change && (!live || !announces(worktreePreparationFeature)))
        return failed(
          "Update the server to prepare worktrees while typing.",
          errorCode.unsupported,
        );
      if ("agentBrowserAccess" in change && (!live || !announces(agentBrowserAccessFeature)))
        return failed(
          "Connect to an updated server to change Agent browser access.",
          errorCode.unsupported,
        );
      if ("checkAgentUpdates" in change && !announces(agentUpdateChecksFeature))
        return failed("Update the server to check for agent updates.", errorCode.unsupported);
      if (
        "allowPortForwardStreams" in change &&
        (!live || settings?.allowPortForwardStreams === undefined)
      )
        return failed("The port forwarding setting is unavailable.");
      if (
        "discoverSessionPorts" in change &&
        (!live || !announces(sessionServersFeature) || settings?.discoverSessionPorts === undefined)
      )
        return failed("The local server setting is unavailable.");
      const error = machineSettingsError(change);
      const { changed, ...values } = change;
      if (("modelAliases" in change || changed?.modelAliases) && !announces(usagePricingFeature))
        return failed("Update the server to combine model names.", errorCode.unsupported);
      if ("usageSources" in change && !announces(usageChoiceFeature))
        return failed("Update the server to choose what Usage reads.", errorCode.unsupported);
      if ("titleInstructions" in change && !announces(sessionTitleInstructionsFeature))
        return failed(updateForTitleInstructions, errorCode.unsupported);
      if ("gitAutoPull" in change && !announces(gitAutoPullFeature))
        return failed(
          "Update the server to keep the default branch up to date.",
          errorCode.unsupported,
        );
      if (gitTextSettings.some((name) => name in change && settings?.[name] === undefined))
        return failed(updateForGitText, errorCode.unsupported);
      const feature = changed?.quickReplies ? changedQuickRepliesFeature : changedSettingsFeature;
      const takesChanged = changed?.agentDetails ? settings?.agentDetails : announces(feature);
      return error
        ? failed(error, "invalid_params")
        : call("settings.update", changed && takesChanged ? change : values, done);
    },
    followSharedSettings: (names) => call("settings.follow", { names }, done),
    getLaunch: (agent) => call("agents.getLaunch", { agent }, (result) => result),
    setLaunch: (params) => call("agents.setLaunch", params, (result) => result),
    setAgentSecret: (agent, name, value, replace) => {
      const params = { agent, name, value, ...secretReplacement(replace) };
      return call("agents.setSecret", params, () =>
        params.replace ? ("replaced" as const) : undefined,
      );
    },
    listPages: (session) => call("pages.list", { session }, (result) => result.pages),
    restorePage: (session, page, version) =>
      call("pages.restore", { session, page, version }, (result) => result.page),
    timelinePosition(session, boundary) {
      const follow = follows.get(session);
      if (boundary === "visible") return follow?.items.page().items.at(-1)?.seq;
      return follow?.state === "current" ? follow.cursor?.seq : undefined;
    },
    findTimeline: (session, query, before) =>
      announces("timeline-find")
        ? call(
            "timeline.find",
            { session, query, ...(before !== undefined && { before }) },
            (result) => result,
          )
        : Promise.resolve(failed("This server cannot search the conversation.")),
    fetchTimeline: async (session, before) => {
      const arriving = before === undefined && follows.get(session)?.newest;
      return (arriving && (await arriving)) || fetchPage(session, before);
    },
    fetchEdits: async (session, before) => {
      if (state.state === "connected" && !state.features.includes("timeline-edits"))
        return undefined;
      const outcome = await ask("timeline.edits", { session, before });
      if (outcome.outcome === "error") throw new Error(outcome.message);
      if (outcome.outcome === "failure") throw new Error(appFailures[outcome.reason]);
      const { items, older, commandsRan } = outcome.result;
      return { items: items.map(timelineItem), hasOlder: older, commandsRan };
    },
    subscribeTimeline: (session, listener) => {
      let follow = follows.get(session);
      const entry = { ...listener };
      if (follow) follow.listeners.add(entry);
      else {
        const before = kept.take(session);
        const items = new FollowedItems();
        if (before) items.start(before.page);
        follow = {
          replies: new Map(),
          listeners: new Set([entry]),
          cursor: before?.cursor,
          items,
          growing: new GrowingItems(),
          generation: 0,
          state: "idle",
          held: [],
          newest: undefined,
          retryTimer: undefined,
          seen: undefined,
          marked: undefined,
          marking: undefined,
          opening:
            before || connection === undefined || sideChats.has(session)
              ? undefined
              : measuring.start("app_open_session", session),
        };
        follows.set(session, follow);
        followTimeline(session, follow);
      }
      const followed = follow;
      if (listener.quickReply)
        for (const reply of follow.replies.values()) listener.quickReply(reply);
      if (followed.cursor) listener.held?.(followed.items.page());
      if (followed.state === "current") listener.caughtUp?.();
      return () => {
        if (!followed.listeners.delete(entry) || followed.listeners.size > 0) return;
        follows.delete(session);
        stopFollowing(followed);
        if (!closed && followed.cursor && sessions.has(session))
          kept.keep(session, { cursor: followed.cursor, page: followed.items.page() });
        if (connection !== undefined) void ask("timeline.unsubscribe", { session });
      };
    },
    listFolder: ({ path, hidden }) => {
      const invalid = path === undefined ? undefined : checkPath(path);
      if (invalid) return Promise.resolve({ ok: false, failure: invalid });
      return call("folders.list", path === undefined ? { hidden } : { path, hidden }, (r) => r);
    },
    findGitFolders: (place) =>
      call("folders.repositories", place ? { place } : {}, (result) => result),
    listRepositories: (params) =>
      call("forge.repositories", { forge: "github", ...params }, (result) => result, 60_000),
    projectRepositories: () => call("projects.repositories", {}, ({ projects }) => projects),
    listCli: () => call("sessions.cli", {}, (r) => r, 40000),
    continueCli: (id, confirmed) =>
      call("sessions.continueCli", { id, confirmed }, (r) => r.session, 40000),
    projectPlaces: () => call("projects.places", {}, (result) => result),
    readRepository: ({ owner, name }) =>
      call(
        "forge.repository",
        { forge: "github", owner, name },
        ({ repository }) => repository,
        60_000,
      ),
    addProject: (path) => {
      const invalid = checkPath(path);
      if (invalid) return Promise.resolve({ ok: false, failure: invalid });
      return call("projects.add", { path }, addedProject);
    },
    createProject: (input) =>
      call("projects.create", input, ({ project, noCommit }) => ({
        project: addedProject({ project }),
        ...(noCommit && { noCommit }),
      })),
    freeName: (input) => call("projects.freeName", input, ({ name }) => name),
    bringProject: (what) => call("projects.bring", what, (brought) => brought, 60_000),
    setProjectApart: (project, apart) => call("projects.setApart", { project, apart }, done),
    setProjectArchived: (id, archived) => call("projects.setArchived", { id, archived }, done),
    renameProject: (id, name) => {
      const checked = checkName(name);
      if ("failure" in checked) return Promise.resolve({ ok: false, failure: checked.failure });
      return call("projects.rename", { id, name: checked.name }, () => undefined);
    },
    computerProcesses: () =>
      announces(computerProcessesFeature)
        ? call("computer.processes", {}, (result) => result)
        : Promise.resolve(failed("Update the server to see processes.")),
    stopProcess: (params) =>
      announces(computerProcessesFeature)
        ? call("computer.stopProcess", params, () => undefined)
        : Promise.resolve(failed("Update the server to stop processes.")),
    computerUse: () => call("computer.use", {}, (result) => result),
    diagnostics: (params) => call("record.report", params, (result) => result, 90_000),
    exportRecord: (hours) => call("record.export", { hours }, (result) => result, 90_000),
    recordReceiver: () => call("record.receiver", {}, (result) => result),
    setRecordReceiver: (params) => call("record.setReceiver", params, done),
    removeRecordReceiver: () => call("record.removeReceiver", {}, done),
    testRecordReceiver: (params) => call("record.testReceiver", params, done, 15_000),
    usageReport: (params) => call("usage.report", params, (result) => result),
    usageSources: () =>
      announces(usageChoiceFeature)
        ? call("usage.sources", {}, (result) => result.agents)
        : Promise.resolve(
            failed("Update the server to choose what Usage reads.", errorCode.unsupported),
          ),
    limitSource: () => call("usage.limitSource", {}, (result) => result),
    setLimitSource: (params) => call("usage.setLimitSource", params, done, 15_000),
    enableLimitSource: (enabled) => call("usage.enableLimitSource", { enabled }, done),
    disconnectLimitSource: () => call("usage.disconnectLimitSource", {}, done),
    customLimits: (params) => call("usage.customLimits", params, (result) => result, 15_000),
    usageLimits: (params) => call("usage.limits", params, (result) => result),
    spendReset: (params) => call("usage.spendReset", params, (result) => result, 120_000),
    acpOffers: (params) => call("agents.acpOffers", params, (result) => result, modelCallTimeoutMs),
    changeAcp: (change) =>
      call(
        "agents.acp",
        change,
        (result) => result,
        change.action === "registry" ? undefined : change.action === "download" ? 600_000 : 150_000,
      ),
    listAgents,
    currentMcp,
    scanMcp: (target) => discover(target, "mcp.scanImports", {}),
    importMcp: (target, found) => discover(target, "mcp.importServers", { found }),
    repoMcp: (target, project) => discover(target, "mcp.repoFiles", { project }),
    canSignInMcp: !!bridge,
    async watch(params) {
      const on = connection;
      if (closed || !live || on === undefined)
        return failed(appFailures.not_connected, "not_connected");
      if (!methods["pullRequests.watch"].params.safeParse(params).success)
        return failed("The request is invalid.", "invalid_params");
      const reply = await ask("pullRequests.watch", params, { connection: on, timeoutMs: 45000 });
      if (closed || on !== connection || (reply.outcome === "result" && reply.connection !== on))
        return failed(appFailures.connection_lost, "uncertain");
      if (reply.outcome === "failure")
        return failed(
          appFailures[reply.reason],
          reply.reason === "not_connected" ? reply.reason : "uncertain",
        );
      return reply.outcome === "result" ? ok(reply.result) : failed(reply.message, reply.code);
    },
    async mcpApp(params) {
      const on = connection;
      if (!announces(mcpAppsFeature) || on === undefined || closed) return failed(stale);
      const reply = await ask("mcp.app", params, {
        connection: on,
        timeoutMs: params.call ? 330_000 : undefined,
      });
      return !closed && on === connection && reply.outcome === "result"
        ? ok(reply.result)
        : failed(stale);
    },
    async links(method, params) {
      const on = connection;
      if (closed || !live || on === undefined)
        return failed(appFailures.not_connected, "not_connected");
      if (!methods[method].params.safeParse(params).success)
        return failed("The request is invalid.", "invalid_params");
      const reply = await ask(method, params, { connection: on, timeoutMs: 45_000 });
      if (closed || on !== connection) return failed(appFailures.connection_lost);
      if (reply.outcome === "failure") return failed(appFailures[reply.reason], reply.reason);
      return reply.outcome === "result" ? ok(reply.result) : failed(reply.message, reply.code);
    },
    reloadDirectory: () => {
      if (!closed && live && !subscribing) subscribe();
    },
    async changeMcp(target, action) {
      const on = connection;
      if (!currentMcp(target)) return failed(stale);
      try {
        if (action.method === "signIn")
          return bridge
            ? await signIn(bridge, owner, action)
            : failed("Update the desktop app to sign in.");
        if (action.method === "mcp.update" && announces(mcpEditsFeature)) {
          const { params } = action;
          const row = target.directory.servers.find((server) => server.id === params.id);
          if (!row) return failed(stale);
          const { name, enabled, transport } = definition(row);
          if (transport.kind === "command") transport.startWithSession ??= false;
          const ifUnchanged = {
            ...(params.name !== undefined && { name }),
            ...(params.enabled !== undefined && { enabled }),
            ...(params.transport !== undefined && { transport }),
          };
          action = { ...action, params: { ...params, ifUnchanged } };
        }
        if (!announces(mcpCommandStartupFeature)) action = forOlderServer(action);
        if (!methods[action.method].params.safeParse(action.params).success)
          return failed("Invalid MCP settings. Check the fields.");
        const reply = await ask(action.method, action.params, { connection: on });
        if (connection !== on || closed || (reply.outcome === "result" && reply.connection !== on))
          return failed(uncertain, "uncertain");
        return mcpOutcome(action.method, reply);
      } catch {
        return failed(uncertain, "uncertain");
      }
    },
    forgeSignIn: () =>
      status.source === "server" &&
      status.live &&
      status.state.state === "connected" &&
      status.state.features.includes(forgeSignInFeature)
        ? forgeSignIn
        : null,
    setupProviders: (params) =>
      connectionCall("agents.setupProviders", params, ({ providers }) => providers),
    setupStart: (params) => connectionCall("agents.setupStart", params, ({ run }) => run),
    setupInput: (params) => connectionCall("agents.setupInput", params, done),
    setupStop: (params) => connectionCall("agents.setupStop", params, done),
    setupRuns: (receive) =>
      connectionCall(
        "agents.setupRuns",
        {},
        ({ runs, waiting = [] }) => [...runs, ...waiting],
        receive,
      ),
    subscribeSetup(listener) {
      setupListeners.add(listener);
      return () => setupListeners.delete(listener);
    },
    startComparison: (request) =>
      live && announces(modelComparisonFeature)
        ? call("sessions.startComparison", request, (r) => r, 600_000)
        : Promise.resolve(failed("Connect to a computer that supports model comparison.")),
    startSession,
  };
}

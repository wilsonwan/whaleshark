import { checkedTier } from "./copilot-agents.ts";
import { acpOffersFeature } from "@whaleshark/protocol";
import { invalidChoice, mergedChoices, selectedOptions, type ChoiceCheck } from "./acp-offers.ts";
import type { BuiltInSsh } from "./phones/built-in-ssh.ts";
import type { DataDir } from "./data-dir.ts";
import { comparisons } from "./model-comparisons.ts";
import { findTimelinePage } from "./timeline-find.ts";
import { createHash } from "node:crypto";
import { ComputerMoves, noMoves } from "./session-moves.ts";
import type { MovePacking, MovePackingOptions } from "./session-move-pack.ts";
import { directoryMissing, folderMissing, relocate } from "./project-relocation.ts";
import type { ForwardSocketFactory } from "./forward-socket.ts";
import { skillsHandlers } from "./skills/handlers.ts";
import { PortForwards } from "./port-forwards.ts";
import {
  agentLaunchFeature,
  errorCode,
  windowsShellFeature,
  gitAutoPullFeature,
  acpDownloadsFeature,
  customAcpFeature,
  runningJob,
  sessionWorking,
  deleteSessionFeature,
  fileViewsFeature,
  answerAttachmentsFeature,
  attachmentLimits,
  grownItemsFeature,
  worktreePreparationFeature,
  quickRepliesFeature,
  worktreeRestoreFeature,
  sideChatListFeature,
  folderApprovalsFeature,
  sessionFolderMoveFeature,
  agentBrowserAccessFeature,
  cloneDetailsFeature,
  gitTurnChangesFeature,
  restartAgentFeature,
  modelComparisonFeature,
  usageChoiceFeature,
  quickReplyDefault,
  maxFilePageBytes,
  sessionSearchFeature,
  missionNamesFeature,
  privateFilesFeature,
  deleteSessionWorktreeFeature,
  maxTimelineSubscriptions,
  newProjectsFolder,
  noFolderFeature,
  type DirectoryChanged,
  type TimelineChanged,
  type Entity,
  type ForwardCarrier,
  type EventData,
  type EventName,
  type MethodName,
  type ParsedParams,
  type ProjectTrust,
  type Result,
  turnedOffText,
} from "@whaleshark/protocol";
import { audioFeature } from "./attachments/older-clients.ts";
import { keepVariables, leavesOutVariables } from "./older-phones.ts";
import { freemem, homedir, totalmem, userInfo } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import type { AgentAdapter } from "./adapter.ts";
import { programs, type Programs } from "./program.ts";
import { piEnvironment, piFolder } from "./pi-program.ts";
import { setupEnvironment } from "./agent-setup/commands.ts";
import type { ReleaseSource } from "./agent-setup/releases.ts";
import { AgentSetups } from "./agent-setup/runs.ts";
import { AgentLaunches } from "./agent-launch.ts";
import { AgentChecks } from "./agent-checks.ts";
import { AgentModels, agentsWithOtherModels } from "./agent-models.ts";
import { CustomAcp } from "./custom-acp.ts";
import { AgentModes, checkAdapterModes } from "./agent-modes.ts";
import {
  AgentEnvironments,
  userShell,
  type EnvironmentReader,
  type AgentEnvironment,
} from "./agent-environment.ts";
import { Attachments, type AttachmentLimits, type WriteBytes } from "./attachments/attachments.ts";
import { agentRecordsFolder, type AgentProcessRecorder } from "./agent-records.ts";
import { BrowserShares } from "./browser-shares.ts";
import type { ClientRequester, Clock, Transfers } from "./connection.ts";
import { createDictationHandlers, type DictationHandlerOptions } from "./dictation/handlers.ts";
import type { Directory } from "./directory.ts";
import { Favorites } from "./favorites.ts";
import { createReadAloudHandlers, type ReadAloudHandlerOptions } from "./read-aloud/handlers.ts";
import { Files } from "./files-methods.ts";
import { allKeys, openCloudKeys } from "./cloud-keys.ts";
import { Clones, cloneSnapshot } from "./clone.ts";
import { Folders, type FolderReader } from "./folders.ts";
import {
  cleanPrivateFolders,
  moveToFolder,
  continueWithoutFolder,
  movePrivateFolder,
  privateProject,
  privateFiles,
  checkFileDeletion,
  checkFolderRemoval,
  clearPrivateFolder,
  startWithoutFolder,
  restorePrivateFolder,
  privateRoot,
} from "./private-folders.ts";
import { createProject } from "./new-folder.ts";
import { PullRequests } from "./pull-requests.ts";
import { Forges } from "./forge.ts";
import { forgePullWrites } from "./forge-pull-write.ts";
import { forgeWrites, toolDestination } from "./forge-write.ts";
import { Watches } from "./watches.ts";
import { ForgeLogs } from "./forge-log.ts";
import { forgeReads } from "./forge-read.ts";
import { GitHub } from "./forge-github.ts";
import { gitHubCloneWays } from "./forge-github-clone.ts";
import { GitHubSignIn } from "./forge-github-sign-in.ts";
import { GitHubTool, type GitHubToolOptions } from "./forge-github-tool.ts";
import { SessionMoves } from "./git-move.ts";
import { join } from "node:path";
import { Favicons } from "./favicons.ts";
import { Images } from "./images.ts";
import { counterReader } from "./computer-counters.ts";
import { processHandlers } from "./computer-processes.ts";
import { computerReader } from "./computer-use.ts";
import { SessionServers } from "./session-ports.ts";
import { gitTextRules } from "./git-text-rules.ts";
import { GitReader } from "./git.ts";
import { gitRunner, GitWrites, type RunGit } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import { CommitTexts } from "./commit-text.ts";
import { GitAutoPull } from "./git-auto-pull.ts";
import { GitWriter, GitWriteSlots, remoteTimeLimitMs } from "./git-write.ts";
import { Guests, type GuestsOptions } from "./guests/index.ts";
import { wayLauncher } from "./guests/way/launch.ts";
import { foldersOf } from "./guests/folders.ts";
import { Hider } from "./guests/hide.ts";
import { unitLauncher, type Launcher } from "./guests/launch.ts";
import { AwayStore } from "./computer-links/away-store.ts";
import { describe } from "./computer-links/describe.ts";
import { ComputerLinks, type LinkedWork } from "./computer-links/index.ts";
import { Hub } from "./hub/index.ts";
import { readServerId, type Machine } from "./machine.ts";
import { createMcpHandlers } from "./mcp/handlers.ts";
import { FilePoints } from "./going-back/file-points.ts";
import { FolderFiles } from "./going-back/folder-files.ts";
import { PointStore } from "./going-back/store.ts";
import { workingTrees } from "./going-back/working-tree.ts";
import { Reading } from "./side-chats/reading.ts";
import { Catalogue } from "./tools/catalogue.ts";
import { SideChats } from "./side-chats/side-chats.ts";
import { SideChatStore } from "./side-chats/store.ts";
import { sideChatTools } from "./side-chats/tools.ts";
import { MethodError } from "./method-error.ts";
import type { LibraryOptions } from "./missions/library.ts";
import { Missions } from "./missions/missions.ts";
import { notificationHandlers } from "./notifications/handlers.ts";
import { ProjectBringer } from "./bring-project.ts";
import { SharedProjects } from "./shared-projects.ts";
import { readRemoteName } from "./project-origins.ts";
import { projectRepositories } from "./project-repositories.ts";
import { ProjectIcons } from "./project-icons.ts";
import { clientProject, Projects } from "./projects.ts";
import { Recordings } from "./recordings/recordings.ts";
import { ProjectRemovals } from "./project-removal.ts";
import { RawLog } from "./raw-log.ts";
import { genAi } from "./record/genai.ts";
import { known, record, type Attributes } from "./record/index.ts";
import { recordHandlers } from "./record/handlers.ts";
import { RecordReceiver } from "./record/receiver.ts";
import { ActionError, quickMessage, activeSender, maxQueued, Sessions } from "./sessions.ts";
import { heldWorktreeNames } from "./session-store.ts";
import { readLinked } from "./files-linked.ts";
import { SessionStore } from "./session-store.ts";
import { SessionWorktrees } from "./session-worktrees.ts";
import { WorktreeArchiveCommands } from "./worktree-archive-command.ts";
import { WorktreeSetups } from "./worktree-setups.ts";
import { MergeArchive } from "./merge-archive.ts";
import { WorktreeCleanup } from "./worktree-cleanup.ts";
import { WorktreeDeletion } from "./worktree-deletion.ts";
import { CleanupChecks } from "./cleanup-check.ts";
import { scheduled } from "./schedules/delivery.ts";
import { WebhookWay } from "./webhooks/way/index.ts";
import { Webhooks } from "./webhooks/index.ts";
import { Schedules } from "./schedules/schedules.ts";
import { SavedSettings } from "./saved-settings/index.ts";
import { discoverWindowsShells } from "./terminals/shell.ts";
import { Settings } from "./settings.ts";
import { TitleService } from "./title-api.ts";
import { Underway } from "./underway.ts";
import { cliConversations } from "./cli-conversations.ts";
import {
  agentEnvironment,
  agentVariableOwners,
  type AgentVariableValues,
  projectVariableOwners,
  MissingSecretError,
  Variables,
} from "./variables.ts";
import { otherComputers } from "./other-computers/index.ts";
import { ownNetwork } from "./phones/addresses.ts";
import { phoneHandlers } from "./phones/handlers.ts";
import type { PhonesOptions } from "./phones/phones.ts";
import { planForClient } from "./usage/plan-for-client.ts";
import { customLimitHandlers } from "./usage/custom-limits.ts";
import { PlanLimits } from "./usage/limits.ts";
import { usageReport } from "./usage/report.ts";
import { NativeHistory, conversationRoot } from "./usage/native.ts";
import { usageSources } from "./usage/sources.ts";
import { projectPlaces } from "./project-places.ts";
import { holdsSomethingToTrust } from "./to-trust.ts";
import { systemFiles } from "./files-system.ts";
import { VisualChecks } from "./visual-checks.ts";
import { WorktreePreparations } from "./worktree-preparation.ts";
import { worktreeFolder, Worktrees } from "./worktrees.ts";
import { windowsHomes } from "./wsl.ts";
import { WorktreePresence, type PresenceFiles } from "./worktree-presence.ts";
import { createBuildHandlers } from "./builds/handlers.ts";
import { createProofHandlers } from "./proofs/handlers.ts";
import { createDeviceHandlers } from "./devices/handlers.ts";
import { AgentDevices } from "./devices/agent-devices.ts";
import { Android } from "./devices/android.ts";
import { DeviceNotes } from "./devices/device-notes.ts";
import { Devices, type DevicesOptions } from "./devices/devices.ts";
import type { DevicePlatform } from "./devices/platform.ts";
import { Screenshots } from "./devices/screenshots.ts";
import { findVideoProgram } from "./devices/video-program.ts";
import { createTerminalHandlers } from "./terminals/handlers.ts";
import { hostLaunch, unitStarter } from "./terminals/launch.ts";
import { archivedSessionCount } from "./session-store.ts";
import { Awake } from "./awake/awake.ts";
import type { SleepBlock } from "./awake/sleep-block.ts";
import { TerminalJobs } from "./terminals/jobs.ts";
import { closeSetupTerminal, Terminals } from "./terminals/terminals.ts";
import { ConversationSearch } from "./search/search.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import type { ToolEntry } from "./tools/catalogue.ts";
import type { Conversation, ConversationMethods } from "./tools/session-tools.ts";
import type { ToolsEndpoint } from "./tools/endpoint.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { LoadedTools } from "./tools/loaded-tools.ts";

function checkBrowserSetting(value: boolean | null | undefined, call: Call) {
  if (value !== undefined && !call.features?.includes(agentBrowserAccessFeature))
    throw new MethodError(errorCode.unsupported, "Update the app to change Agent browser access.");
}

export interface Call {
  requester?: ClientRequester;
  canReadFiles?: (session: string) => boolean;
  features?: readonly string[];
  /** The `app.name` of the client's hello. */
  app?: string;
  /** Sends an event to the client, as long as the connection is open. */
  sendEvent<N extends EventName>(name: N, data: EventData<N>): void;
  /**
   * Keeps a subscription to a stream for this connection. It ends the connection's earlier
   * subscription to the same stream, and is ended when the connection ends, or at once when this
   * call's reply cannot be sent. A handler whose subscription sends events is synchronous, so that
   * its reply is written before any event the subscription sends.
   */
  subscribe(stream: string, unsubscribe: () => void): void;
  /** Ends the connection's subscription to a stream, if it has one. */
  unsubscribe(stream: string): void;
  subscriptions(): readonly string[];
  /** The connection's data transfers, the same object for every call on it. */
  transfers: Transfers;
  /** The id of the phone whose connection this is. */
  phone?: string;
  /** What the record says of the client. */
  client?: Attributes;
  /** Runs `callback` right after this call's reply is written, and never if it is not. */
  afterReply(callback: () => void): void;
}

export type Handlers = {
  desktopHeld?: () => boolean;
  offersSessionMoves?: () => boolean;
  offersWindowsShell?: () => boolean;
  offersFolderCommands?: () => boolean;
  connected?: (
    peer: Pick<Call, "transfers" | "sendEvent" | "requester" | "app" | "phone"> & {
      forwards?: (open: NonNullable<ForwardCarrier["onOpen"]>) => void;
    },
  ) => () => void;
  /**
   * Names the phone of a connection. Undefined when the phone may not connect, else what to call
   * when the connection ended.
   */
  phoneConnected?: (
    id: string,
    cut: () => void | Promise<void>,
    withdraw: () => void,
  ) => (() => void) | undefined;
} & {
  [M in MethodName]: (params: ParsedParams<M>, call: Call) => Result<M> | Promise<Result<M>>;
};

export type StopWork = (waitForWrite?: (write: Promise<unknown>) => void) => Promise<void>;

export interface ServerParts {
  builtInSsh?: BuiltInSsh | undefined;
  platform?: NodeJS.Platform;
  identity?: DataDir["identity"];
  directory: Directory;
  db: DatabaseSync;
  /** The data folder, by its real path. */
  dataDir: string;
  /** The home folder, as the operating system gives it to the server process. */
  home: string;
  /** The user the server runs as. */
  uid: number | undefined;
  log: (line: string) => void;
  /**
   * Registers work to finish when the server stops, after its connections closed and before its
   * database closes. The server waits for it, within its time to stop.
   */
  onStop: (close: StopWork) => void;
  /**
   * Escalates an error found outside a method, such as a database that cannot be written while a
   * turn runs: the server logs it and exits with the code it calls for.
   */
  fail: (error: unknown) => void;
  processes: AgentProcessRecorder;
  /** Must already be listening. */
  tools: Pick<ToolsEndpoint, "serve" | "containsToken" | "url">;
  /** Not started: the handlers start it before they put anything else in the directory. */
  machine: Pick<
    Machine,
    "start" | "setArchivedSessions" | "setDisplay" | "setAwakeProblem" | "shown" | "follow"
  >;
}

export interface HandlerOptions {
  movePacking?: (options: MovePackingOptions) => MovePacking;
  forwardSocket?: ForwardSocketFactory;
  maxProjects: number;
  /** Where a listing reads folders. The file system unless a test gives a fake. */
  reader?: FolderReader;
  sessionFolderMissing?: (path: string) => boolean;
  /** The clock that times a listing. The system's unless a test gives a fake. */
  clock?: Clock;
  adapters: readonly AgentAdapter[];
  maxSessions: number;
  /** The production limit when absent. */
  maxQueued?: number;
  /** How long a message to the coordinator of a project waits for more of the person. Not at all when absent. */
  gatherMs?: number;
  /** What stands in for the links to other computers in a test. */
  linkedWork?: (work: LinkedWork) => Pick<ComputerLinks, "computers" | "awaySessions">;
  /** What runs Git. A runner of the server's own unless a test gives a fake. */
  runGit?: RunGit;
  /** What searches the conversations. A thread of the server's own unless a test gives a stand-in. */
  search?: Pick<ConversationSearch, "find" | "refresh" | "close">;
  /** The clock of the sessions. The system's unless a test gives a fake. */
  sessionClock?: SessionClock;
  idleCloseMs: number;
  checkCacheMs: number;
  releaseSource?: ReleaseSource;
  environment: EnvironmentReader;
  environmentSystem?: Programs;
  /** Where GitHub's tool comes from. Without it the server uses only a `gh` that is there. */
  gitHubTool?: Pick<GitHubToolOptions, "release" | "source">;
  dictation: DictationHandlerOptions;
  readAloud?: ReadAloudHandlerOptions;
  /**
   * Whether the server may start its terminal host and the scripts of automations as user units
   * when it runs under the service manager.
   */
  serviceManager?: boolean;
  /** Excludes `find_tools`. An entry that breaks a catalogue rule fails the start. */
  tools: readonly ToolEntry[];
  attachments?: { limits?: AttachmentLimits; write?: WriteBytes };
  library?: Pick<LibraryOptions, "limits" | "write" | "free">;
  presenceFiles?: PresenceFiles;
  /** The server leaves the computer's sleep alone when absent. */
  sleepBlock?: (clock: SessionClock) => SleepBlock;
  /** Where phones are let in. Without it the server lets none in, and touches no SSH file. */
  phones?: Pick<PhonesOptions, "home" | "program" | "ssh" | "user" | "builtInSsh">;
  /** How the program that serves guests is started. Under the service manager when absent. */
  guestLauncher?: Launcher;
  webhookLocalPort?: number;
  /** The devices that the server shows. The Android ones of this computer unless a test gives a fake. */
  devices?: DevicePlatform;
  /** The memory for emulators. That of this computer unless a test gives its own. */
  memory?: DevicesOptions["memory"];
  /** The same for the program that lets guests in from outside. */
  guestsOutside?: GuestsOptions["outside"];
}

export function createProjectHandlers(
  parts: ServerParts,
  options: Pick<HandlerOptions, "maxProjects" | "reader" | "clock"> & {
    defaultTrust: () => ProjectTrust;
    worktreeFolder?: () => string;
    projectsFolder?: () => string;
  },
): {
  projects: Projects;
  folders: Folders;
  handlers: Pick<Handlers, "folders.list" | "folders.repositories">;
} {
  const projects = new Projects({
    db: parts.db,
    directory: parts.directory,
    log: parts.log,
    limit: options.maxProjects,
    privateRoot: privateRoot(parts.dataDir),
    defaultTrust: options.defaultTrust,
  });
  const folders = new Folders({
    platform: parts.platform,
    home: parts.home,
    dataDir: parts.dataDir,
    projectAt: (path) => projects.at(path)?.id,
    ...(options.worktreeFolder ? { worktreeFolder: options.worktreeFolder } : {}),
    ...(options.projectsFolder ? { projectsFolder: options.projectsFolder } : {}),
    ...(options.reader ? { reader: options.reader } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    windowsHomes: windowsHomes(),
  });
  return {
    projects,
    folders,
    handlers: {
      "folders.list": (params) => folders.list(params),
      "folders.repositories": (params) => folders.repositories(params),
    },
  };
}

type ConversationHandlers = {
  "agents.list": ConversationMethods["agents"];
  "agents.models": ConversationMethods["models"];
  "sessions.start": ConversationMethods["start"];
  "sessions.send": ConversationMethods["send"];
  "sessions.pin": ConversationMethods["pin"];
  "sessions.snooze": ConversationMethods["snooze"];
  "sessions.archive": ConversationMethods["archive"];
  "sessions.setModel": ConversationMethods["setModel"];
  "sessions.queue": ConversationMethods["queue"];
  "sessions.unqueue": ConversationMethods["unqueue"];
  "sessions.stop": ConversationMethods["stop"];
  "sessions.answer": ConversationMethods["answer"];
};

export function createHandlers(
  parts: ServerParts,
  options: Omit<HandlerOptions, "adapters"> & {
    adapters: readonly AgentAdapter[] | ((launches: AgentLaunches) => readonly AgentAdapter[]);
  },
): Handlers {
  const launches = new AgentLaunches(parts.dataDir);
  const adapters =
    typeof options.adapters === "function" ? options.adapters(launches) : options.adapters;
  const underway = new Underway();
  const handlers: Handlers & ConversationHandlers = underway.count(
    serverHandlers(parts, { ...options, adapters }, () => handlers, underway, launches),
  );
  return handlers;
}

function keepAwake(
  { directory, machine, log }: ServerParts,
  clock: SessionClock,
  settings: Settings,
  sleepBlock: (clock: SessionClock) => SleepBlock,
): Awake {
  const awake = new Awake({
    block: () => sleepBlock(clock),
    enabled: () => settings.values.keepAwake ?? true,
    report: (problem) => machine.setAwakeProblem(problem),
    clock,
    log,
  });
  awake.observe(directory);
  return awake;
}

function serverHandlers(
  parts: ServerParts,
  options: HandlerOptions,
  conversation: () => ConversationHandlers,
  underway: Underway,
  launches: AgentLaunches,
): Handlers & ConversationHandlers {
  parts.machine.start(archivedSessionCount(parts.db), readServerId(parts.db));
  const platform = parts.platform ?? process.platform;
  const windows = parts.identity?.kind === "windows" || platform === "win32";
  const adapters = [...options.adapters];
  const builtInSsh = parts.builtInSsh ?? options.phones?.builtInSsh;
  options = { ...options, adapters };
  const account: HandlerOptions["phones"] = builtInSsh
    ? {
        home: parts.home,
        user: builtInSsh.user,
        builtInSsh,
        program: () => {
          throw new Error("Built-in SSH uses no key commands.");
        },
      }
    : !windows && parts.uid !== undefined
      ? options.phones
      : undefined;
  const memberDoors = !windows || builtInSsh !== undefined;
  const custom = new CustomAcp(
    parts.db,
    parts.dataDir,
    adapters,
    parts.log,
    (agent, modelsChanged) => {
      checks.forget(agent);
      if (modelsChanged)
        sessions.reopenAgents(
          (record, opened) => record.agent === agent && opened?.canResume === true,
          "its available models changed",
        );
      setups.modelsChanged(agent);
    },
  );
  parts.onStop(async () => custom.close());
  checkAdapterModes(options.adapters);
  const modes = new AgentModes(options.adapters, parts.log);
  const titleApi: TitleService = new TitleService(
    parts.dataDir,
    parts.log,
    () => settings.values.titleApi,
  );
  const saved = new SavedSettings(parts.db, () => sessionClock.now());
  const system = options.environmentSystem ?? programs;
  const supportsWindowsShell =
    system.windows && (parts.platform === undefined || parts.platform === "win32");
  const settings = new Settings({
    platform: supportsWindowsShell ? "win32" : parts.platform,
    saved,
    titleKeySet: () => titleApi.state().keySet,
    removeTitleKey: () => titleApi.removeKey(),
    adapters: options.adapters,
    containsToken: (text) => parts.tools.containsToken(text),
    db: parts.db,
    directory: parts.directory,
    log: parts.log,
    changed(params, before) {
      if (params.allowPortForwardStreams === false) forwards.cancel();
      if (params.discoverSessionPorts === false) servers.clear();
      if (
        params.archiveAfterMerge !== undefined ||
        params.archiveInactive !== undefined ||
        params.archiveIdleDays !== undefined ||
        params.archiveKeepPullRequests !== undefined ||
        params.archiveOnClose !== undefined
      )
        mergeArchive.changed();
      if (params.gitAutoPull !== undefined) autoPull.changed();
      if (params.prepareWorktrees === false || params.worktreeFolder !== undefined)
        preparations.clear();
      if (params.worktreeSweep !== undefined) cleanup.settingsChanged();
      if (params.continueAfterLimit === false) sessions.cancelContinues();
      if (params.promptSuggestions === false) sessions.withdrawSuggestions();
      if (params.checkAgentUpdates !== undefined) setups.releases.schedule();
      if (params.updateAgents !== undefined || params.checkAgentUpdates !== undefined)
        setups.daily.schedule();
      if (params.keepAwake !== undefined) awake?.update();
      if (params.keepRecord !== undefined) record.keep(params.keepRecord);
      if (params.usageSources !== undefined) {
        const after = params.usageSources;
        for (const agent of Object.keys({ ...before.usageSources, ...after })) {
          if (after[agent] === true || after[agent] === before.usageSources?.[agent]) continue;
          sessions.usage.native?.forget(agent);
          limits.refuse(agent);
        }
      }
      parts.machine.setDisplay({ name: params.displayName, icon: params.displayIcon });
      if (params.agentPreferences !== undefined) {
        variables.prune();
        const added = agentsWithOtherModels(before.agentPreferences, params.agentPreferences);
        for (const agent of variables.changed()) {
          added.delete(agent);
          custom.invalidate(agent);
          recheck(agent);
          reopenAgentSessions(agent);
        }
        for (const agent of added) setups.modelsChanged(agent);
      }
    },
  });
  const variables = new Variables({
    dataDir: parts.dataDir,
    uid: parts.uid,
    log: parts.log,
    owners: agentVariableOwners(settings),
  });
  const favorites = new Favorites({
    saved,
    now: () => sessionClock.now(),
    containsToken: (text) => parts.tools.containsToken(text),
    db: parts.db,
    directory: parts.directory,
    log: parts.log,
  });
  const projectsFolder = () => settings.values.projectsFolder ?? newProjectsFolder;
  const { projects, folders, handlers } = createProjectHandlers(parts, {
    ...options,
    defaultTrust: () => settings.values.defaultProjectTrust,
    worktreeFolder: () => worktreeFolder(settings.values.worktreeFolder, parts.dataDir),
    projectsFolder,
  });
  const projectVariables = new Variables({
    dataDir: parts.dataDir,
    uid: parts.uid,
    log: parts.log,
    owners: projectVariableOwners(projects),
  });
  function reopenAgentSessions(
    agent: string,
    reason = "the environment variables of its agent changed",
  ) {
    sessions.reopenAgents((record) => record.agent === agent, reason);
    sideChats?.reopen((record) => record.agent === agent);
  }
  function reopenProjectSessions(
    project: string,
    reason = "the environment variables of its project changed",
    folderOnly = false,
  ) {
    custom.invalidate();
    const matches = (record: { project: string; id: string }) =>
      record.project === project && (!folderOnly || sessions.usesProjectFolder(record.id));
    sessions.reopenAgents(matches, reason);
    sideChats?.reopen(matches);
  }
  const projectIcons = new ProjectIcons({
    projects,
    dataDir: parts.dataDir,
    clock: options.sessionClock ?? systemSessionClock,
  });
  const rawLog = new RawLog({ dataDir: parts.dataDir, uid: parts.uid, log: parts.log });
  const sessionClock = options.sessionClock ?? systemSessionClock;
  const hub = new Hub({
    id: readServerId(parts.db),
    db: parts.db,
    dataDir: parts.dataDir,
    uid: parts.uid,
    directory: parts.directory,
    saved,
    clock: sessionClock,
    log: parts.log,
    shown: () => parts.machine.shown,
    displayName: () => settings.values.displayName,
    automationName: (id) => schedules.name(id),
    hubChanged: () => webhooks.hubChanged(),
    account,
    notify: (notice) => notifications.say(notice),
  });
  parts.onStop(() => hub.stop());
  const notifications: ReturnType<typeof notificationHandlers> = windows
    ? {
        handlers: {
          "notifications.subscribe": () => ({ epoch: parts.directory.epoch, notifications: [] }),
        },
        say: () => {},
        about: () => {},
        answered: () => {},
        standing: () => undefined,
        quiet: () => {},
      }
    : notificationHandlers(
        parts.directory,
        sessionClock,
        parts.log,
        (notice) => hub.made(notice),
        (session) => sessions.restsAfterOwnTurn(session),
        (session, request) => hub.answered(session, request),
        (session, request) => sessions.personOnlyQuestion(session, request),
        (mission) => hub.quieted(mission),
      );
  const { sleepBlock } = options;
  const awake =
    !windows && sleepBlock ? keepAwake(parts, sessionClock, settings, sleepBlock) : undefined;
  const gitHubTool =
    options.gitHubTool &&
    new GitHubTool({
      ...options.gitHubTool,
      dataDir: parts.dataDir,
      clock: sessionClock,
      log: parts.log,
    });
  if (gitHubTool) parts.onStop(async () => gitHubTool.shutdown());
  const environments = new AgentEnvironments({
    system,
    programs: gitHubTool?.folder,
    read: options.environment,
    fallback: () => process.env,
    clock: sessionClock,
    log: parts.log,
  });
  async function checkWindowsShells(call: Call, reason?: "check") {
    if (!supportsWindowsShell || !call.features?.includes(windowsShellFeature))
      throw new MethodError(errorCode.unsupported, "Windows shell selection is unavailable.");
    if (reason && environments.usingFallback) await environments.afterInstall();
    const env = await environments.get(reason);
    if (environments.usingFallback)
      throw new MethodError(
        errorCode.internal,
        "Could not check the Windows environment. Check again.",
      );
    const shells = discoverWindowsShells(system, env, settings.values.windowsShell ?? "auto");
    settings.shellsChecked(shells);
  }
  const readVariables = (agent: string) => variables.values(agent);
  const signInEnvironment = (agent: string, inherited: AgentEnvironment) => {
    const saved: Record<string, string> = {};
    for (const row of settings.values.agentPreferences?.[agent]?.env ?? []) {
      if ("value" in row) saved[row.name] = row.value;
    }
    const merged = system.environment(inherited, saved);
    const filtered = setupEnvironment(merged, system.variable(merged, "HOME") ?? parts.home);
    const lookup = agent === "pi" ? piEnvironment(filtered) : filtered;
    const env = system.environment(lookup, { HOME: system.variable(saved, "HOME") ?? parts.home });
    return {
      lookup,
      env: agent === "pi" ? { ...env, PI_CODING_AGENT_DIR: piFolder(lookup) } : env,
    };
  };
  const autoRefresh = () => settings.values.checkAgentUpdates !== false;
  const checks = new AgentChecks({
    autoRefresh,
    signInEnvironment,
    adapters: options.adapters,
    modes,
    environment: (reason) => environments.get(reason),
    system,
    variables: readVariables,
    cacheMs: options.checkCacheMs,
    clock: sessionClock,
    log: parts.log,
  });
  const usageAnswer = (agent: string) => settings.values.usageSources?.[agent];
  const limits = new PlanLimits({
    answer: usageAnswer,
    adapters: options.adapters,
    check: (adapter) => checks.get(adapter),
    environment: () => environments.get(),
    variables: readVariables,
    clock: sessionClock,
    log: parts.log,
  });
  const models = new AgentModels({
    autoRefresh,
    check: (adapter) => checks.get(adapter),
    environment: () => environments.get(),
    variables: readVariables,
    clock: sessionClock,
    log: parts.log,
    added: (agent) => settings.values.agentPreferences?.[agent]?.added ?? [],
    noModels: (agent) => checks.saw(agent, "signed-out"),
  });
  function recheck(agent: string) {
    checks.forget(agent);
    models.forget(agent);
    limits.forget(agent);
    setups.modelsChanged(agent);
  }
  const ownName = (agent: string) => settings.values.agentDetails?.[agent]?.name;
  const usualName = (id: string) => options.adapters.find((adapter) => adapter.id === id)?.name;
  const wasRemoved = (agent: string) =>
    settings.values.agentDetails?.[agent]?.removed === true &&
    settings.values.agentPreferences?.[agent]?.off === true;
  const agentsByUsualName = async (downloads = false): Promise<Result<"agents.list">> => ({
    agents: (await checks.list()).map((agent) =>
      custom.describe(
        agent,
        settings.values.agentPreferences?.[agent.id]?.env?.map(({ name }) => name) ?? [],
        downloads,
      ),
    ),
    removed: custom.removed(),
  });
  function agentBlock(
    { project, agent }: { project?: string | undefined; agent: string },
    use: "choice" | "message" = "choice",
  ) {
    const overrides = project ? projects.get(project)?.choices?.agentOverrides : undefined;
    if (overrides && Object.hasOwn(overrides, agent)) {
      if (!overrides[agent]) return "This agent is turned off for this folder on this computer.";
      return wasRemoved(agent) || custom.removedName(agent) ? turnedOffText : undefined;
    }
    return use === "choice" && settings.values.agentPreferences?.[agent]?.off
      ? turnedOffText
      : undefined;
  }
  function checkAgent(
    target: { project?: string | undefined; agent: string },
    use: "choice" | "message" = "choice",
  ) {
    const reason = agentBlock(target, use);
    if (reason) throw new ActionError(errorCode.agentUnavailable, reason);
  }
  const stopCli = new AbortController();
  function storeScope(agent: string, env: AgentEnvironment) {
    if (!custom.has(agent)) return conversationRoot(agent, env);
    return createHash("sha256")
      .update(JSON.stringify(env, Object.keys(env).sort()))
      .digest("hex");
  }
  function storeKeys(agent: string) {
    if (custom.has(agent)) return undefined;
    const names: Record<string, string[]> = {
      pi: ["PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"],
      claudecode: ["CLAUDE_CONFIG_DIR"],
      codex: ["CODEX_HOME"],
      opencode: ["XDG_DATA_HOME"],
    };
    return ["HOME", ...(names[agent] ?? [])];
  }
  function storeVariables(agent: string) {
    return variables.values(agent, storeKeys(agent));
  }
  function stores(agent: string, base: AgentEnvironment) {
    const root = storeScope(agent, base);
    const locations = new Map([[root, base]]);
    const folders = new Map<string, string>();
    const keys = storeKeys(agent);
    for (const project of projects.inOrder()) {
      if (!project.env.some((row) => !keys || keys.includes(row.name))) continue;
      try {
        const env = { ...base, ...projectVariables.values(project.id, keys).env };
        const path = storeScope(agent, env);
        if (!locations.has(path)) locations.set(path, env);
        folders.set(project.path, path);
      } catch {
        folders.set(project.path, "");
      }
    }
    return { locations, forFolder: (path: string) => folders.get(path) ?? root };
  }
  const cli = cliConversations(
    parts.db,
    options.adapters,
    models,
    stores,
    (folder) => folders.checkProjectFolder(folder),
    async (adapter, choice) => {
      const folder = choice?.folder;
      checkAgent({
        agent: adapter.id,
        project: choice?.path ? projects.at(choice.path)?.id : undefined,
      });
      let values: AgentVariableValues;
      try {
        values = readVariables(adapter.id);
      } catch (error) {
        if (!(error instanceof MissingSecretError)) throw error;
        if (folder) throw new ActionError(errorCode.agentUnavailable, error.message);
        values = { env: storeVariables(adapter.id).env, secrets: variables.allSecrets() };
      }
      const path = folder && (await folders.checkProjectFolder(folder));
      if (path !== choice?.path)
        throw new MethodError(errorCode.notFound, "This folder has changed.");
      const existing = path ? projects.at(path) : undefined;
      const { env, clean } = agentEnvironment(
        await environments.get(),
        adapter.id,
        () => values,
        existing
          ? projectVariables.values(existing.id)
          : { env: {}, secrets: projectVariables.allSecrets() },
      );
      if (choice && storeScope(adapter.id, env) !== choice.scope)
        throw new MethodError(errorCode.notFound, "This conversation is no longer available.");
      let project;
      if (folder && path) {
        const trust = existing?.trust ?? settings.values.defaultProjectTrust;
        project = {
          folder,
          ask: trust === "ask",
          trusted:
            trust === "trusted" ||
            (trust === "ask" && !(await holdsSomethingToTrust(path, parts.home))),
        };
      }
      return {
        env,
        clean,
        project,
        signal: AbortSignal.any([stopCli.signal, AbortSignal.timeout(20000)]),
      };
    },
    ownName,
  );
  const attachments = new Attachments({
    db: parts.db,
    dataDir: parts.dataDir,
    uid: parts.uid,
    log: parts.log,
    clock: sessionClock,
    fail: parts.fail,
    ...options.attachments,
  });
  const toolConversation = (): Conversation => ({
    ...sessions.conversation(),
    mcpList: () => mcp.list,
    computers: linkedWork.computers,
    schedules,
    missions,
    projects,
    agents: agentsByUsualName,
    agentBlock,
    models: conversation()["agents.models"],
    start: conversation()["sessions.start"],
    send: conversation()["sessions.send"],
    attachments,
    readPieces: (session, path, signal, keep) => files.readPieces(session, path, signal, keep),
    rename: (params) => sessions.rename(params),
    pin: conversation()["sessions.pin"],
    snooze: conversation()["sessions.snooze"],
    archive: conversation()["sessions.archive"],
    setModel: conversation()["sessions.setModel"],
    queue: conversation()["sessions.queue"],
    unqueue: conversation()["sessions.unqueue"],
    stop: conversation()["sessions.stop"],
    answer: conversation()["sessions.answer"],
    readSettings: (from, names) => settings.read(sessions.settingsScrub(from), names),
    updateSettings: (from, values) => settings.update(sessions.settingsCaller(from), values),
  });
  const catalogue = catalogueOf(options.tools);
  const sessionTools = parts.tools.serve({
    catalogue,
    browserDisabled: (session) => {
      const { project } = sessions.conversation().session(session).data;
      const choice = projects.get(project)?.choices?.agentBrowserAccess;
      if (choice !== undefined) return choice ? undefined : "folder";
      return settings.values.agentBrowserAccess ? undefined : "computer";
    },
    browser: () => browser,
    visuals: () => visuals,
    forge: () => toolForge,
    conversation: () => toolConversation(),
    terminals: () => terminals,
    devices: () => agentDevices,
    screenshots: () => screenshots,
    recordings: () => recordings,
    sessions: () => sessions,
    loaded: new LoadedTools(parts.db),
    clock: sessionClock,
  });
  let sideChats: SideChats | undefined;
  let folderFiles: FolderFiles | undefined;
  function checkControl(session: string) {
    sessions.check(session);
    sessions.checkComputerMove(session);
    if (sessions.isArchived(session))
      throw new MethodError(errorCode.sessionArchived, "This session is archived.");
  }
  const servers: SessionServers = new SessionServers({
    agents: join(parts.dataDir, agentRecordsFolder),
    enabled: () => settings.values.discoverSessionPorts !== false,
    folder: async (session) => {
      await terminals.settled();
      return gitTargets.folder({ session });
    },
    background: (session) => sessions.backgroundCommands(session),
    controlPort: (port) => sessions.agentControlsPort(port),
    checkControl,
  });
  const sessions: Sessions = new Sessions({
    copilotHome: parts.home,
    autoRefresh,
    agentLaunched: (session, pid, mark) => servers.launches.agent(session, pid, mark),
    removedAgent: (id) => custom.removedName(id),
    ownAgentName: ownName,
    restoreFolder: (id) => restorePrivateFolder(projects.get(id)),
    projectMissing: (id) => {
      const project = projects.get(id);
      return (
        !project ||
        (!project.withoutFolder && (options.sessionFolderMissing ?? directoryMissing)(project.path))
      );
    },
    moves: {
      preflight: (project, signal, started) => moves.preflight(project, signal, started),
      run: (params) => sessionWorktrees.move(params, "after-turn"),
    },
    limits,
    limitSettings: (session) => missions.limitSettings(session, settings.values),
    computerName: () => parts.machine.shown.name,
    linkedName: (id) => linkedWork.computers.nameOf?.(id),
    toolTitle: (tool) => catalogue.entries.get(tool)?.title,
    threadTitle: (session, thread) => missions.threadTitle(session, thread),
    titleWriter: () => settings.values.titleWriter,
    shortWriter: (field) => settings.values[field],
    titleInstructions: (project) =>
      projects.get(project)?.choices?.titleInstructions ?? settings.values.titleInstructions,
    containsToken: (text) => parts.tools.containsToken(text),
    titleApi,
    gitText: (project) => gitTextRules(projects.get(project)?.choices?.gitText, settings.values),
    writerChecks: checks,
    agentBlock,
    agentReady: (adapter) => checks.get(adapter),
    answerScope: () => settings.values.agentAnswerScope,
    subagentSettings: () => settings.values,
    promptSuggestions: () => settings.values.promptSuggestions ?? true,
    turnEnded: (session) => {
      pullRequests.after(session, "turn");
      recordings.turnEnded(session);
      const tree = sessions.worktreeUse(session)?.worktree;
      if (tree) sessionWorktrees.remember(tree);
    },
    signInSeen: (agent, seen) => checks.saw(agent, seen),
    tools: sessionTools,
    prepareTools: () => hub.prepareMcp(),
    db: parts.db,
    directory: parts.directory,
    adapters: options.adapters,
    limit: options.maxSessions,
    projects,
    readForWrite: async (session, path) => {
      const { content, next } = await files.read({ target: { session }, path }, maxFilePageBytes);
      return next === null && content.kind === "text" ? content.text : undefined;
    },
    holdsSomethingToTrust: (folder) => holdsSomethingToTrust(folder, parts.home),
    modes,
    defaultMode: () => settings.values.defaultPermissionMode,
    log: parts.log,
    rawLog,
    environment: () => environments.get(),
    variables: readVariables,
    projectVariables: (project) => projectVariables.values(project),
    fail: parts.fail,
    processes: parts.processes,
    idleCloseMs: options.idleCloseMs,
    maxQueued: options.maxQueued ?? maxQueued,
    gatherMs: options.gatherMs,
    models,
    clock: sessionClock,
    attachments,
    folderFiles: () => folderFiles,
    pages: {
      dataDir: parts.dataDir,
      uid: parts.uid,
      readPage: (id, path, signal) => files.readPage(id, path, signal),
      readBuild: (id, path, signal, keep) => files.readBuild(id, path, signal, keep),
      readPicture: (id, path, signal) => files.readPicture(id, path, signal),
    },
    archivedCount: (count, deleted) => parts.machine.setArchivedSessions(count, deleted),
    shared: (id) => guests?.shared(id),
    away: {
      caller: (id) => linkedWork.awaySessions.caller(id),
      running: (starter) => linkedWork.awaySessions.running(starter),
      modeChanged: (id) => linkedWork.awaySessions.modeChanged(id),
    },
    workerCeiling: (id) => missions.workerCeiling(id),
    checkWorkerStart: (id) => missions.checkWorkerStart(id),
    mission: (id, parent) => missions.of(id, parent),
    beforePullChange: (id) => missions.beforePullChange(id),
    brief: (id, isNew) => missions.brief(id, isNew),
    forgetBrief: (id) => missions.forgetBrief(id),
    names: (id, text) => missions.names(id, text),
    aside: (id, message) => missions.aside(id, message),
    cancelReopening: (id) => missions.cancelReopening(id),
    sign: (id) => missions.silence.sign(id),
    finishNews: (id, done) => missions.finishNews(id, done),
    toldTurn: (id) => missions.toldTurn(id),
    leaving: (id, from, returns) => missions.leaving(id, from, returns),
    asked: (id, by) => missions.asked(id, by),
    personWrote: (id) => browser.personWrote(id),
    named: (id, title) => missions.named(id, title),
    pause: {
      of: (id) => missions.pauseHook.of(id),
      refuse: (id) => missions.pauseHook.refuse(id),
    },
    archived: (id) => {
      browser.archive(id);
      forwards.cancel(id);
      sideChats?.forget(id);
    },
    agentChanged: (id) => browser.withdraw(id),
    modeChanged: (id) => browser.withdrawControl(id),
    modelLine: (...change) => missions.modelLine(...change),
    jobSecretGiven: (id) => jobs?.secretGiven(id),
    archiveJobs: (id) => jobs?.archive(id),
    quickReplies: () => sideChats?.quick,
    quickEnabled: (agent) => settings.values.quickReplies?.[agent] ?? quickReplyDefault(agent),
    sideChatWorking: (id) => sideChats?.working(id) ?? false,
    checkSideChatRecovery: (id) => sideChats?.checkRecovery(id),
    closeSideChats: (id) => sideChats?.closeSession(id),
    closeTerminals: async (id, removal, waitForExit) => {
      await Promise.all([
        closeSessionTerminals(terminals, id, parts.log, removal, waitForExit),
        sideChats?.closeSession(id),
      ]);
    },
    presence: new WorktreePresence({
      clock: sessionClock,
      log: parts.log,
      ...(options.presenceFiles ? { files: options.presenceFiles } : {}),
    }),
  });
  let guests: Guests | undefined;
  const browser = new BrowserShares(sessions, sessionClock);
  const visuals = new VisualChecks(sessionClock);
  const forwards = new PortForwards({
    builtInSsh,
    sessions,
    clock: sessionClock,
    allowed: () => settings.values.allowPortForwardStreams === true,
    socket: options.forwardSocket,
    fail: parts.fail,
  });
  const gitOptions = {
    environment: () => environments.get(),
    clock: sessionClock,
    processes: parts.processes,
  };
  const gitWrites = new GitWrites();
  const runGit = gitWrites.track(options.runGit ?? gitRunner(gitOptions));
  parts.onStop(async (waitForWrite) => {
    const done = gitWrites.close(sessionClock, remoteTimeLimitMs);
    if (waitForWrite) waitForWrite(done);
    else await done;
  });
  const gitHub = new GitHub({
    tool: gitHubTool,
    environment: () => environments.get(),
    clock: sessionClock,
    log: parts.log,
    dropAgentCredit: () => settings.values.dropAgentCredit ?? false,
  });
  const cloneWays = gitHubCloneWays(gitHub, () => forges.request());
  const clones = new Clones({
    ways: cloneWays,
    projects,
    folders,
    runGit,
    clock: sessionClock,
    processes: parts.processes,
    dataDir: parts.dataDir,
    log: parts.log,
  });
  parts.onStop(() => clones.stop());
  const shared = new SharedProjects({
    projects,
    saved,
    db: parts.db,
    runGit,
    clock: sessionClock,
    log: parts.log,
  });
  const bringer = new ProjectBringer({
    home: parts.home,
    db: parts.db,
    projects,
    shared,
    folders,
    projectsFolder,
    clones,
    gitHub: cloneWays,
    runGit,
    clock: sessionClock,
  });
  const gitTargets = new GitTargets({
    db: parts.db,
    projects,
    removal: (session) => sessions.whenRemoved(session),
  });
  const pointsGit = gitWrites.track(gitRunner(gitOptions));
  folderFiles = new FolderFiles({
    points: new FilePoints({ git: pointsGit, clock: sessionClock, dataDir: parts.dataDir }),
    store: new PointStore(parts.db),
    clock: sessionClock,
    folder: workingTrees({
      git: pointsGit,
      targets: gitTargets,
      clock: sessionClock,
      trusted: (session) => sessions.isOfTrustedProject(session),
    }),
    log: parts.log,
  });
  if (!windows) folderFiles.start();
  parts.onStop(() => folderFiles?.close());
  const forges = new Forges({
    forges: [gitHub],
    notOnForge: "This repository's remote is not on GitHub.",
    targets: gitTargets,
    runGit,
    clock: sessionClock,
  });
  const logs = new ForgeLogs(forges, sessionClock, parts.dataDir, parts.uid);
  const reads = { ...forgeReads(forges, parts.db), ...logs.handlers };
  const git = new GitReader({
    async comparison(session, run, repository, hidden) {
      const source = sessions.links.pullSource(session);
      const pull = sessions.links
        .pulls(session)
        .find((link) => link.pullRequest.linkedBy === "started");
      if (pull || source) {
        const branch = pull?.pullRequest.base ?? source!.base;
        const wanted = pull
          ? { forge: pull.forge, ...pull.repository, remote: source?.remote }
          : { forge: "github", ...source! };
        const { remote, matches } = await forges.forFetch(run, repository.root, hidden, wanted);
        return { remote, branch, alternatives: matches.map((match) => match.remote) };
      }
      const base = sessions.givenBase(session);
      return base?.kind === "remote" ? { remote: base.remote } : undefined;
    },
    runGit,
    clock: sessionClock,
    targets: gitTargets,
    log: parts.log,
  });
  const gitSlots = new GitWriteSlots((dir) => git.clearStatus(dir));
  const autoPull = new GitAutoPull({
    runGit,
    targets: gitTargets,
    projects,
    sessions,
    slots: gitSlots,
    clock: sessionClock,
    enabled: () => settings.values.gitAutoPull === true,
  });
  parts.onStop(() => autoPull.close());
  parts.onStop(async () => git.clearStatus());
  const publication = { github: gitHub, dataDir: parts.dataDir, request: () => forges.request() };
  const gitWriter = new GitWriter({
    forges,
    dataDir: parts.dataDir,
    runGit,
    clock: sessionClock,
    targets: gitTargets,
    slots: gitSlots,
    log: parts.log,
    branchNaming: () => settings.values,
  });
  const commitTexts = new CommitTexts({
    dataDir: parts.dataDir,
    sessions,
    forges,
    clock: sessionClock,
    log: parts.log,
  });
  const pullRequests = new PullRequests({
    dataDir: parts.dataDir,
    sessions,
    forges,
    writer: gitWriter,
    slots: gitSlots,
    template: () => settings.values.pullRequestTemplate ?? true,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
  });
  sessions.onStartedFrom = (session) => pullRequests.after(session, "turn");
  const writes = forgeWrites(forges);
  const pullWrites = forgePullWrites(forges, parts.db, pullRequests);
  const watches = new Watches({
    removedPart: (id) => missions.removedPart(id),
    db: parts.db,
    sessions,
    forges,
    logs,
    pullRequests,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
  });
  const toolForge = {
    watches,
    ...reads,
    ...writes,
    ...pullWrites,
    destination: (session: string, signal: AbortSignal) => toolDestination(forges, session, signal),
    link: pullRequests.linkFromTool.bind(pullRequests),
    unlink: pullRequests.unlinkFromTool.bind(pullRequests),
    linkIssue: pullRequests.linkIssueFromTool.bind(pullRequests),
    create: pullRequests.createFromTool.bind(pullRequests),
  };
  const worktrees = new Worktrees({
    runGit,
    clock: sessionClock,
    targets: gitTargets,
    slots: gitSlots,
    files: systemFiles,
    projects,
    settings: () => settings.values,
    held: heldWorktreeNames(parts.db),
    dataDir: parts.dataDir,
    log: parts.log,
  });
  const fileItems = new SessionStore(parts.db);
  const files = new Files({
    dataDir: parts.dataDir,
    folder: (target) => gitTargets.workingFolder(target),
    runGit,
    clock: sessionClock,
    log: parts.log,
  });
  const reading = new Reading({ files, git });
  const sideChatCatalogue = sideChatTools(
    () => reading,
    (chat) => chats.sessionOf(chat),
  );
  const chats = new SideChats({
    autoRefresh,
    checkAgent: (target) => checkAgent(target, "message"),
    store: new SideChatStore(parts.db),
    epoch: parts.directory.epoch,
    adapters: options.adapters,
    source: (session) => sessions.sideChatSource(session),
    usage: sessions.usage,
    emptyTools: parts.tools.serve({
      catalogue: new Catalogue([]),
      sessions: () => sessions,
      clock: sessionClock,
    }),
    tools: parts.tools.serve({
      catalogue: sideChatCatalogue,
      sessions: () => sessions,
      clock: sessionClock,
    }),
    toolNames: new Set(sideChatCatalogue.entries.keys()),
    environment: () => environments.get(),
    variables: readVariables,
    projectVariables: (project) => projectVariables.values(project),
    processesFor: (session) => sessions.processesFor(session),
    rawLog,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
  });
  sideChats = chats;
  const favicons = new Favicons();
  const images = new Images({
    attachments,
    files,
    git,
    items: fileItems,
    proofs: sessions.proofs,
  });
  const moves = new SessionMoves({
    db: parts.db,
    sessions,
    worktrees,
    targets: gitTargets,
    runGit,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
    dataDir: parts.dataDir,
  });
  const shell = () => userShell(process.env, () => userInfo().shell ?? undefined);
  const terminals = new Terminals({
    system,
    windowsShell: () => settings.values.windowsShell ?? "auto",
    shellsChecked: (shells) => {
      if (!environments.usingFallback) settings.shellsChecked(shells);
    },
    launched: (terminal, pid, mark) => servers.launches.terminal(terminal, pid, mark),
    dataDir: parts.dataDir,
    log: parts.log,
    clock: sessionClock,
    checkCreate: (session, job, command) => sessions.checkTerminalCreation(session, job, command),
    isSetup: (terminal) => worktreeSetups.ran(terminal),
    folder: (target) => gitTargets.folder(target),
    environment: () => environments.get(),
    shell,
    launch: () =>
      hostLaunch({
        serviceManager: options.serviceManager ?? false,
        env: process.env,
        dataDir: parts.dataDir,
        nodePath: process.execPath,
      }),
  });
  const worktreeSetups = new WorktreeSetups({
    cleanup: {
      addNoticeWith: sessions.addNoticeWith.bind(sessions),
      busy: (session) => {
        const store = new SessionStore(parts.db);
        const tree = store.session(session)?.worktree;
        if (!tree || sessionWorktrees.starting(tree.id)) return true;
        for (const id of store.worktreeUsers(session)) {
          const state = sessions.read({ sessions: [id] }).sessions[0]?.data.state;
          if (
            state === "working" ||
            state === "needs-you" ||
            terminals.opening(id) ||
            terminals.list({ session: id }).some((t) => t.state === "running")
          )
            return true;
        }
        return false;
      },
    },
    db: parts.db,
    clock: sessionClock,
    log: parts.log,
    sessions,
    terminals,
    approved: (id) => {
      const project = projects.refreshRepository(id);
      const personal = project?.choices?.commands?.find((command) => command.setup);
      if (personal) return personal;
      const entry = project?.repositoryDefaults?.commands.find((row) => row.command.setup);
      return entry?.state === "approved" ? { ...entry.command, repository: true } : undefined;
    },
    unapproved: (project) =>
      projects.get(project)?.repositoryDefaults?.commands.find((row) => row.command.setup),
  });
  const archiveCommands = new WorktreeArchiveCommands({
    store: new SessionStore(parts.db),
    terminals,
    approved: (project) =>
      projects.get(project)?.choices?.commands?.find((command) => command.cleanup),
    notice: (id, text) => sessions.addNotice(id, text, "cleanup"),
    notify: (notice) => notifications.say(notice),
    log: parts.log,
  });
  sessions.archiveCommands = archiveCommands;
  sessions.waitForSetup = (session, resume) => worktreeSetups.waitForSetup(session, resume);
  sessions.onAgentStart = (session, state) => worktreeSetups.agent(session, state);
  const preparations = new WorktreePreparations(
    parts.db,
    sessionClock,
    worktrees,
    parts.log,
    () => settings.values.prepareWorktrees === true,
  );
  const sessionWorktrees = new SessionWorktrees({
    preparations,
    checkAgent,
    moves,
    setups: worktreeSetups,
    recovered: () => {
      schedules.resumeMoves(true);
      cleanup.start();
      mergeArchive.start();
    },
    db: parts.db,
    sessions,
    worktrees,
    files,
    settings: () => settings.values,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
  });
  const notes = new DeviceNotes(parts.dataDir, parts.log);
  const devices = new Devices({
    ...(platform === "linux" && {
      desktops: { dataDir: parts.dataDir, directory: parts.directory },
    }),
    notes,
    memory:
      options.memory ??
      (() => ({
        total: totalmem(),
        free: platform === "linux" ? freemem() : undefined,
      })),
    isWorking: (session) => sessions.turnRunning(session),
    clock: sessionClock,
    log: parts.log,
    platform:
      options.devices ??
      new Android({
        environment: () => environments.get(),
        home: homedir(),
        clock: sessionClock,
        log: parts.log,
        videoProgram: findVideoProgram(),
        notes,
        ownAvds: join(parts.dataDir, "emulators"),
        ownTools: join(parts.dataDir, "android"),
      }),
  });
  const agentDevices = new AgentDevices({
    devices,
    clock: sessionClock,
    folder: async (session) => (await gitTargets.workingFolder({ session })).path,
    computer: () => parts.machine.shown.name,
  });
  parts.onStop(() => devices.stop());
  const recordings = new Recordings({
    dataDir: parts.dataDir,
    uid: parts.uid,
    devices: () => agentDevices,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
  });
  const mergeArchive = new MergeArchive({
    db: parts.db,
    clock: sessionClock,
    sessions,
    settings: () => settings.values,
    refresh: (session) => pullRequests.after(session, "turn", { ended: "all" }),
    fail: parts.fail,
  });
  sessions.onArchiveChange = () => mergeArchive.changed();
  parts.onStop(async () => mergeArchive.close());
  const cleanupChecks = new CleanupChecks({
    clock: sessionClock,
    runGit,
    targets: gitTargets,
    sessions,
  });
  const worktreeDeletion = new WorktreeDeletion({
    clock: sessionClock,
    sessions,
    store: new SessionStore(parts.db),
    sessionWorktrees,
    worktrees,
    checks: cleanupChecks,
    log: parts.log,
  });
  parts.onStop(() => worktreeDeletion.close());
  const cleanup = new WorktreeCleanup({
    archiveCommands,
    cache: {
      dataDir: parts.dataDir,
      sessions,
      setups: worktreeSetups,
      check: (record, window, copies) => cleanupChecks.caches(record, window, copies),
      copies: (project) => projects.worktreeSettings(project).copyIgnored,
    },
    setups: worktreeSetups,
    cleanPrivateFolders: () =>
      cleanPrivateFolders(
        parts.db,
        projects,
        sessionClock.now(),
        settings.values.worktreeIdleDays ?? 14,
      ),
    clock: sessionClock,
    store: new SessionStore(parts.db),
    sessions,
    terminals,
    sessionWorktrees,
    worktrees,
    checks: cleanupChecks,
    pullRequests,
    settings: () => settings.values,
    log: parts.log,
    fail: parts.fail,
  });
  parts.onStop(() => cleanup.close());
  function requireOffers(call?: Call) {
    if (!call?.features?.includes(acpOffersFeature))
      throw new MethodError(errorCode.unsupported, "This connection cannot use ACP options.");
  }
  async function acpRun(agent: string, project?: string) {
    return {
      ...agentEnvironment(
        await environments.get(),
        agent,
        readVariables,
        project ? projectVariables.values(project) : undefined,
      ),
      signal: AbortSignal.timeout(120_000),
    };
  }
  async function offers(
    { agent, target, model }: ParsedParams<"agents.acpOffers">,
    validate?: ChoiceCheck,
  ) {
    const session = target?.session;
    const record = session ? sessions.scheduleTarget(session) : undefined;
    if (record && record.agent !== agent)
      throw new MethodError(errorCode.invalidParams, "Choose the session’s agent.");
    const folder = target ? await gitTargets.workingFolder(target) : undefined;
    if (folder && projects.get(folder.project)?.trust !== "trusted")
      throw new MethodError(errorCode.notAllowed, "Trust this folder before inspecting its agent.");
    const choice = model === undefined ? record?.model : model;
    const saved =
      session && !validate && choice === record?.model
        ? sessions.acpState(session, agent)
        : undefined;
    const replay = saved?.options ? undefined : saved?.choices;
    const result = await custom.offers(
      agent,
      await acpRun(agent, folder?.project),
      JSON.stringify([target, folder?.path, choice, replay]),
      folder?.path,
      choice,
      validate,
      folder ? () => acpRun(agent) : undefined,
      replay,
    );
    if (!session || validate) return result;
    const state = sessions.acpState(session, agent);
    const options = choice === record?.model && state.options ? state.options : result.options;
    return {
      ...result,
      ...(state.commands.known && state.commands),
      options: options === state.options ? options : selectedOptions(options, state.choices),
    };
  }
  async function checkAcp(
    params: ParsedParams<"sessions.start"> | ParsedParams<"sessions.setModel">,
    call?: Call,
  ) {
    if (params.acpOptions) requireOffers(call);
    const record = "session" in params ? sessions.scheduleTarget(params.session) : undefined;
    const agent = "agent" in params ? params.agent : record!.agent;
    if (!params.acpOptions && (!record || !custom.has(agent) || record.model === params.model))
      return;
    const state = record && sessions.acpState(record.id, agent);
    const saved = state?.choices ?? [];
    if (!params.acpOptions && !saved.length) return;
    const requested = params.acpOptions ?? [];
    const current = record?.model === params.model ? state?.options : undefined;
    const stale = current && invalidChoice(current, requested);
    if (stale) throw new MethodError(errorCode.invalidParams, stale);
    const check = {
      saved: current ? mergedChoices(current, { saved, requested: [] }) : saved,
      requested,
    };
    const target =
      "session" in params
        ? { session: params.session }
        : params.project === noFolderFeature
          ? undefined
          : { project: params.project };
    const available = await offers({ agent, target, model: params.model }, check);
    const error = invalidChoice(available.options, requested);
    if (error) throw new MethodError(errorCode.invalidParams, error);
    params.acpOptions = mergedChoices(available.options, check);
  }
  async function checkStart(params: ParsedParams<"sessions.start">) {
    const { adapter } = sessions.checkStart(params, params.project === noFolderFeature);
    const check = await checks.get(adapter);
    activeSender(params);
    if (check.state !== "ready") throw new ActionError(errorCode.agentUnavailable, check.message);
    if (params.model !== undefined) {
      const offered = await models.checkChoice(
        adapter,
        params.model,
        params.thinkingLevel ?? null,
        params.fast,
      );
      if (adapter.id === "copilot" && params.contextTier !== undefined)
        checkedTier(offered, params.contextTier);
      activeSender(params);
    }
  }
  const start = (params: ParsedParams<"sessions.start">, call?: Call) =>
    record.time(
      "start_session",
      {
        [genAi.agent]: known(genAi.agent, params.agent),
        [genAi.model]: params.model,
        "whaleshark.project.id": params.project,
      },
      async (span) => {
        const owner = call?.features?.includes(worktreePreparationFeature)
          ? call.transfers
          : undefined;
        const started = await startSession(params, owner).finally(() => {
          if (owner && params.worktree?.preparation)
            preparations.release(owner, params.worktree.preparation);
        });
        span.set({ [genAi.conversation]: started.session.id });
        return started;
      },
    );
  async function startSession(params: ParsedParams<"sessions.start">, owner?: object) {
    await record.time("step", { "whaleshark.step": "check_agent" }, () => checkStart(params));
    const delivery = scheduled(params);
    if (delivery?.validateFolder) await delivery.validateFolder();
    activeSender(params);
    let { worktree } = params;
    const source = params.from?.source;
    if (source) {
      const location = await forges.locate({ project: params.project }, forges.request());
      const { remote } = await forges.forFetch(location.run, location.repository.root, location, {
        forge: "github",
        ...source,
      });
      if (
        worktree?.base.kind === "remote" &&
        worktree.base.remote === source.remote &&
        worktree.base.branch === source.branch
      )
        worktree = { ...worktree, base: { ...worktree.base, remote } };
      params = { ...params, from: { ...params.from!, source: { ...source, remote } } };
    }
    if (params.project === noFolderFeature) {
      if (worktree || params.from || delivery || activeSender(params))
        throw new MethodError(errorCode.invalidParams, "Choose a folder for this session.");
      return startWithoutFolder(parts.dataDir, projects, sessions, params);
    }
    if (worktree !== undefined)
      return record.time("step", { "whaleshark.step": "worktree" }, () =>
        sessionWorktrees.start({ ...params, worktree }, owner),
      );
    return sessions.start(params);
  }
  function send(params: ParsedParams<"sessions.send">, call?: Call) {
    browser.apps.used(call?.requester);
    if (missions.toldInstead(params)) return {};
    const deliver = sessions.beforeStop(
      params.session,
      () =>
        sessions.send(
          params.quickReply && call?.features?.includes(quickRepliesFeature)
            ? { ...params, [quickMessage]: true }
            : params,
          call && attachmentLimits(call.features),
        ).pending ?? {},
    );
    if (
      call?.features?.includes(worktreeRestoreFeature) &&
      (params.delivery === undefined || params.delivery === "start") &&
      params.replaces === undefined &&
      !scheduled(params) &&
      !activeSender(params)
    ) {
      return sessions.inWorktree(
        params.session,
        sessions.beforeStop(params.session, () =>
          sessions.restoreForSend(
            params,
            (project, tree) => sessionWorktrees.restore(params.session, project, tree),
            deliver,
          ),
        ),
        params,
      );
    }
    const validate = scheduled(params)?.validateFolder;
    return sessions.inWorktree(
      params.session,
      validate ? () => validate().then(deliver) : deliver,
      params,
    );
  }
  const compareModels = comparisons(parts.db, {
    resolve: (project, base) => worktrees.comparisonCommit(project, base),
    start,
    send,
  });
  const missions: Missions = new Missions({
    db: parts.db,
    directory: parts.directory,
    sessions,
    items: new SessionStore(parts.db),
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
    project: (id) => projects.get(id),
    goneProject: (id) => projects.removed(id),
    folders: {
      check: (path) => folders.checkNamedFolder(path),
      add: (path) => projects.at(path) ?? projects.add(path),
    },
    check: checkStart,
    start,
    send,
    notify: (session, notice) => notifications.about(session, notice),
    standing: (session) => notifications.standing(session)?.request?.id,
    answered: (session, request) => notifications.answered(session, request),
    quieted: (mission) => notifications.quiet(mission),
    library: { dataDir: parts.dataDir, uid: parts.uid, attachments, ...options.library },
    newsFiles: { files, folder: (session) => gitTargets.folder({ session }) },
    projects,
    attachments,
    undoStart: async (session) => {
      if (sessions.conversation().session(session).data.worktree) await undoWorktree(session);
      await sessions.archive({ session, archived: true });
      const { project: _, ...deleted } = sessions.deleteArchived(session);
      search.refresh();
      removals.removeFiles(deleted);
    },
  });
  async function undoWorktree(session: string) {
    try {
      const { project, worktree } = sessions.worktreeOf(session, "refused");
      const { fingerprint } = await worktrees.check(project, worktree);
      await sessionWorktrees.removeChecked(session, worktree.id, {
        fingerprint,
        deleteUnpushed: true,
      });
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      parts.log(`Could not remove the worktree of the session ${session}: ${error.code}`);
    }
  }
  sessions.onStandingChanged = (id) => missions.standingChanged(id);
  const screenshots = new Screenshots({
    dataDir: parts.dataDir,
    uid: parts.uid,
    clock: sessionClock,
    log: parts.log,
    fail: parts.fail,
  });
  const removals = new ProjectRemovals({
    removed: (project) => {
      webhooks.removed(project);
      missions.folderChanged(project);
    },
    db: parts.db,
    projects,
    sessions,
    screenshots,
    recordings,
    schedules: {
      visible: (project) => schedules.visible(project),
    },
    terminals,
    closeTerminals: (target) =>
      "session" in target
        ? closeSessionTerminals(terminals, target.session, parts.log, true)
        : closeProjectTerminals(terminals, target.project, parts.log),
    worktrees,
    sessionWorktrees,
    variables: projectVariables,
    attachments,
    forgetFiles: (ids) => folderFiles?.forget(ids) ?? Promise.resolve(),
    now: () => sessionClock.now(),
    log: parts.log,
  });
  const search =
    options.search ??
    new ConversationSearch({
      dataDir: parts.dataDir,
      clock: sessionClock,
      log: parts.log,
      sessions: (ids) => sessions.read({ sessions: ids }),
      epoch: () => parts.directory.epoch,
    });
  parts.onStop(() => search.close());
  const schedules = new Schedules({
    ...parts,
    sessions,
    clock: sessionClock,
    check: checkStart,
    shell,
    environment: () => environments.get(),
    folder: (target) => gitTargets.workingFolder(target),
    refusePaused: (session) => missions.pauseHook.refuse(session),
    threads: missions.scheduled,
    scope: () => {
      const systemdRun = unitStarter({
        serviceManager: options.serviceManager ?? false,
        env: process.env,
      });
      return systemdRun === undefined ? undefined : { systemdRun, env: process.env };
    },
    start,
    send,
  });
  missions.onRoom = () => schedules.roomChanged();
  settings.load();
  const usageHistory = new NativeHistory(
    parts.home,
    process.env,
    async (agent) => {
      if (!options.adapters.some((a) => a.id === agent && a.cli !== undefined)) return [];
      const env = { ...(await environments.get()), ...storeVariables(agent).env };
      return stores(agent, env).locations.keys();
    },
    usageAnswer,
    { dataDir: parts.dataDir, uid: parts.uid },
  );
  sessions.usage.native = usageHistory;
  record.describe({ "whaleshark.server.id": readServerId(parts.db) });
  const receiver = new RecordReceiver({ record, dataDir: parts.dataDir, log: parts.log });
  if (!windows) receiver.start();
  record.keep(settings.values.keepRecord ?? true);
  variables.changed();
  parts.machine.setDisplay({
    name: settings.values.displayName,
    icon: settings.values.displayIcon,
  });
  sessions.recover();
  projects.load();
  projects.watchRepositories();
  shared.start();
  projectVariables.prune();
  const awayStore = new AwayStore(parts.db);
  sessions.load(awayStore.startersWithWorkingChildren());
  autoPull.start();
  const guest = (id: string) => guests?.hearsGuests(id) ?? false;
  const choose: MovePackingOptions["choose"] = async (wanted, refreshed) => {
    try {
      checkAgent(wanted);
      return await sessions.moveChoice(wanted, checks, refreshed);
    } catch (error) {
      if (error instanceof MethodError) return;
      throw error;
    }
  };
  const packing = options.movePacking?.({
    choose,
    agentName: (id) => ownName(id) ?? usualName(id),
    usualAgentName: usualName,
    log: parts.log,
    git: pointsGit,
    db: parts.db,
    dataDir: parts.dataDir,
    worktreeFolder: () => worktreeFolder(settings.values.worktreeFolder, parts.dataDir),
    projectFolder: (id) => sessions.checkProject(id).path,
    now: () => sessionClock.now(),
    live: (id) => ({
      ...sessions.moveLive(id, true),
      terminals: terminals.list({ session: id }).length,
      previews: forwards.count(id),
      guestCanWrite: guest(id),
    }),
  });
  const transfers: ComputerMoves | undefined =
    packing &&
    new ComputerMoves({
      log: parts.log,
      db: parts.db,
      clock: sessionClock,
      packing,
      sessions,
      guest,
      links: {
        source: (id) => computerLinks.source(id),
        destination: (id) => computerLinks.destination(id),
      },
      project: (id) => {
        try {
          return !sessions.checkProject(id).withoutFolder && !folderMissing(projects, id);
        } catch {
          return false;
        }
      },
      choose,
    });
  if (!windows) watches.load();
  sessions.useSchedules(schedules);
  if (!windows) hub.start();
  const jobs = windows
    ? undefined
    : new TerminalJobs({
        db: parts.db,
        sessions,
        terminals,
        now: () => sessionClock.now(),
        fail: parts.fail,
      });
  if (awake) {
    const countJobs = () => awake.setJobs(terminals.list().some(runningJob));
    terminals.watch(countJobs);
    countJobs();
  }
  if (!windows) {
    closeArchivedTerminals(terminals, sessions, parts.log).catch(parts.fail);
    attachments.start();
    sessions.pages.start();
    sessions.builds.start();
    sessions.proofs.start();
    screenshots.start();
    recordings.open();
    sessions.usage.start();
    sessionWorktrees.recover().catch(parts.fail);
    sessions.goOnAfterRestart();
  }
  parts.onStop(async () => {
    if (transfers) await transfers.close();
    awake?.stop();
    browser.close();
    forwards.cancel();
    const readers = limits.close();
    stopCli.abort();
    checks.close();
    watches.close();
    forges.stop();
    attachments.stop();
    sessions.pages.stop();
    sessions.builds.stop();
    sessions.proofs.stop();
    screenshots.stop();
    recordings.close();
    sessions.usage.stop();
    usageHistory.close();
    await archiveCommands.stop();
    jobs?.stop();
    projects.stop();
    worktreeSetups.stop();
    await preparations.stop();
    terminals.stop();
    await Promise.all([readers, sessions.close(), missions.close(), chats.close(), logs.close()]);
    await sessionWorktrees.finish();
    rawLog.close();
  });
  const setups = new AgentSetups({
    acp: async (agent, id) => custom.setup(agent, id, await acpRun(agent)),
    db: parts.db,
    adapters: options.adapters,
    enabled: () => !windows && settings.values.updateAgents === true,
    checksEnabled: autoRefresh,
    releaseSource: options.releaseSource,
    removed: wasRemoved,
    signInEnvironment,
    limits,
    models,
    dataDir: parts.dataDir,
    checks,
    environments,
    sessions,
    clock: sessionClock,
    home: parts.home,
    log: parts.log,
  });
  parts.onStop(async () => setups.shutdown());
  const gitHubSignIn = new GitHubSignIn({
    gitHub,
    tool: gitHubTool,
    request: () => forges.request(),
    clock: sessionClock,
    home: parts.home,
    log: parts.log,
  });
  parts.onStop(async () => gitHubSignIn.shutdown());
  const mcp = createMcpHandlers(parts, projects, files, options.adapters, sessionClock);
  favorites.load();
  const hubServers = !memberDoors
    ? undefined
    : hub.serveMcp({
        list: mcp.list,
        environment: () => environments.get(),
        processes: parts.processes,
        listener: parts.tools.url,
      });
  sessionTools.relay?.({
    apps: mcp.apps,
    list: mcp.list,
    hub: hubServers,
    used: (server) => hub.mcpUsed(server),
    folder: (session) => gitTargets.workingFolder({ session }),
    trusted: (project, session) => sessions.isTrusted(project, session),
    notice: (session, text) => sessions.addNotice(session, text),
    processesFor: (session) => sessions.processesFor(session),
    log: parts.log,
    clock: sessionClock,
  });
  parts.directory.beforeSubscribe = mcp.refresh;
  const phones = phoneHandlers(
    account
      ? {
          ...account,
          uid: parts.uid,
          dataDir: parts.dataDir,
          clock: sessionClock,
          log: parts.log,
          displayName: () => settings.values.displayName,
          notify: (notice) => notifications.say(notice),
        }
      : undefined,
  );
  parts.onStop(async () => phones.stop());
  const others = otherComputers({
    id: readServerId(parts.db),
    dataDir: parts.dataDir,
    clock: sessionClock,
    log: parts.log,
    shown: () => parts.machine.shown,
    account,
  });
  parts.machine.follow(() => others.shownChanged());
  parts.onStop(async () => others.stop());
  const deviceHandlers = hub.useDevices(phones.phones, () => others.current());
  hub.tellAddresses(() => others.addresses());
  if (memberDoors)
    others.onChanged(
      hub.serveReach({
        sshServer: (signal) => others.sshServer(signal),
        network: ownNetwork,
      }),
    );
  const work: LinkedWork = {
    store: awayStore,
    conversation: toolConversation,
    sessions: () => sessions,
    toolSessions: () => sessions,
    lowerStarted: (starter, limit) => sessions.lowerStartedAway(starter, limit),
    project: async (id) => {
      await shared.ready();
      return projects.get(id);
    },
    projects: () => projects.inOrder(),
    projectWith: (key) => shared.withKey(key),
    repository: async (target) => (await git.status({ target })).repository,
    remote: (project) => readRemoteName(project, { runGit, clock: sessionClock }),
    hearsGuests: (session) => guests?.hearsGuests(session) ?? false,
    threads: missions.away,
    describe: async () => {
      await shared.ready();
      const { agents } = await toolConversation().agents();
      const working = sessions
        .conversation()
        .active()
        .filter(({ data }) => data.state === "working");
      const isAtLimit = (agent: string) =>
        !!limits
          .latest(agent)
          ?.windows.some(
            ({ scope, percentUsed, resetsAt }) =>
              scope === null &&
              (percentUsed ?? 0) >= 100 &&
              (resetsAt === null || resetsAt > sessionClock.now()),
          );
      return describe(projects.inOrder(), agents, working.length, isAtLimit);
    },
    observe: (changed) => parts.directory.observeSessions({ changed, log: parts.log }),
  };
  const computerLinks: ComputerLinks = new ComputerLinks({
    ...(transfers && { moves: transfers }),
    id: readServerId(parts.db),
    dataDir: parts.dataDir,
    uid: parts.uid,
    clock: sessionClock,
    log: parts.log,
    hub: hub.forLinks,
    addresses: () => others.addresses(),
    displayName: () => settings.values.displayName,
    account,
    work,
  });
  const linkedWork = options.linkedWork?.(work) ?? computerLinks;
  if (!windows) missions.start();
  hub.useLinks(computerLinks);
  parts.onStop(() => computerLinks.stop());
  if (memberDoors) computerLinks.start();
  const keys = openCloudKeys(parts.dataDir, parts.log);
  const dictation = createDictationHandlers(
    { ...parts, saved, keys: keys.dictation },
    { clock: sessionClock, ...options.dictation },
  );
  dictation.useSessions(sessions);
  const readAloud = createReadAloudHandlers(
    { ...parts, keys: keys.readAloud },
    { clock: sessionClock, ...options.readAloud },
  );
  const wayOptions = {
    launcher:
      options.guestLauncher ??
      unitLauncher({ serviceManager: options.serviceManager ?? false, env: process.env }),
    outside: options.guestsOutside ?? {
      launcher: wayLauncher({ serviceManager: options.serviceManager ?? false, env: process.env }),
    },
    clock: sessionClock,
    home: parts.home,
    dataDir: parts.dataDir,
    log: parts.log,
  };
  const guestLinks = new Guests({
    doors: builtInSsh?.doors,
    checkComputerMove: (id) => sessions.checkComputerMove(id),
    db: parts.db,
    directory: parts.directory,
    sessions,
    around: (session) => ({
      folders: foldersOf(parts.db, projects, session),
      home: parts.home,
    }),
    hider: new Hider({
      clock: sessionClock,
      known: () => [
        ...variables.allSecrets(),
        ...projectVariables.allSecrets(),
        ...mcp.list.allSecrets(),
        ...allKeys(keys),
        ...(titleApi.key ? [titleApi.key] : []),
      ],
      given: (text, options) => sessions.hideGiven(text, options),
      isToken: (text) => parts.tools.containsToken(text),
    }),
    ...wayOptions,
    forgetDevice: () => webhooks.forgetDevice(),
    hub: hub.forGuests,
    notify: (notice) => notifications.say(notice),
  });
  const webhooks = new Webhooks({
    ...parts,
    clock: sessionClock,
    connect: (hooks) =>
      new WebhookWay({
        ...wayOptions,
        ...hooks,
        device: guestLinks.device,
        changed: () => {
          hooks.changed();
          guestLinks.deviceChanged();
        },
        ...(options.webhookLocalPort !== undefined && { localPort: options.webhookLocalPort }),
      }),
    start,
    send,
    now: () => sessionClock.now(),
    isHub: () => hub.isHub,
    checkFolder: (project) => worktrees.bases({ project }),
    checkSession: (id, hook) => {
      const record = sessions.scheduleTarget(id);
      return (
        record.project === hook.project &&
        record.agent === hook.agent &&
        record.worktree?.state === "ready" &&
        record.mode === hook.mode &&
        record.model === hook.model &&
        record.thinkingLevel === hook.thinkingLevel
      );
    },
  });
  parts.onStop(() => webhooks.stop());
  guests = guestLinks;
  hub.useGuests(guestLinks);
  parts.onStop(() => guestLinks.stop());
  if (!windows) guestLinks.start();
  const readUse = computerReader(
    parts.dataDir,
    () => [...sessions.agentOwners(), ...terminals.sessionShells()],
    counterReader(system),
  );
  let desktops = 0;
  const toDirectory = directoryHandlers(parts.directory);
  return {
    ...toDirectory,
    desktopHeld() {
      if (desktops > 0 || terminals.list().some(runningJob)) return true;
      const { result, unsubscribe } = parts.directory.subscribe(undefined, () => {});
      unsubscribe();
      return result.entities.some(({ kind, data }) => kind === "session" && sessionWorking(data));
    },
    "directory.subscribe": (params, call) => {
      const subscribe = () => toDirectory["directory.subscribe"](params, call);
      if (supportsWindowsShell && call.features?.includes(windowsShellFeature)) {
        return Promise.all([
          shared.starting(),
          checkWindowsShells(call).catch(() =>
            parts.log("Could not check Windows shells on connection."),
          ),
        ]).then(subscribe);
      }
      return shared.starting()?.then(subscribe) ?? subscribe();
    },
    ...notifications.handlers,
    ...handlers,
    "projects.create": async (params) => {
      if (params.session) {
        const moved = await movePrivateFolder(params.session, params, projects, sessions, folders);
        missions.folderChanged(moved.id);
        return { project: clientProject(await shared.joined(moved)) };
      }
      const { project, ...made } = await createProject(params, {
        home: parts.home,
        folders,
        projectsFolder,
        projects,
        runGit,
        clock: sessionClock,
        log: parts.log,
      });
      return { project: clientProject(await shared.joined(project)), ...made };
    },
    "projects.freeName": async ({ name, parent }) => ({
      name: await folders.freeName(name, parent),
    }),
    "projects.add": async (params) => {
      const project = projects.add(await folders.checkProjectFolder(params.path));
      return { project: clientProject(await shared.joined(project)) };
    },
    "projects.clone": (params) => clones.start(params),
    "projects.bring": (params) => bringer.bring(params),
    "projects.places": () =>
      projectPlaces({
        db: parts.db,
        folders,
        usual: projectsFolder(),
        history: usageHistory,
        projects: projects.list(),
      }),
    "projects.toTrust": async ({ project }) => {
      const found = projects.get(project);
      if (!found) throw new MethodError(errorCode.notFound, "There is no such folder.");
      return { holds: await holdsSomethingToTrust(found.path, parts.home) };
    },
    "projects.missing": ({ project }) => {
      const missing = folderMissing(projects, project);
      projects.checkedFolder(project, missing);
      return { missing };
    },
    "projects.relocate": (params) =>
      relocate(
        {
          projects,
          folders,
          db: parts.db,
          runGit,
          clock: sessionClock,
          checkSessions: (id, trustChanged) => sessions.checkRelocation(id, trustChanged),
          reopen: (id, trustChanged) =>
            reopenProjectSessions(id, "the folder of its project changed", !trustChanged),
          refresh: async (id) => {
            await sessions.checkWorktrees(id);
            await shared.relocated(id);
          },
        },
        params,
      ),
    "projects.rename": async (params) => ({ project: clientProject(await shared.rename(params)) }),
    "projects.setArchived": (params) => ({ project: clientProject(projects.setArchived(params)) }),
    "projects.setApart": async (params) => {
      await shared.setApart(params);
      return {};
    },
    "clones.subscribe": (_params, call) => {
      const details = call.features?.includes(cloneDetailsFeature) ?? false;
      call.subscribe(
        "clones",
        clones.subscribe((list) => call.sendEvent("clones.changed", cloneSnapshot(list, details))),
      );
      return cloneSnapshot(clones.list(), details);
    },
    "clones.cancel": ({ clone }) => clones.cancel(clone),
    ...mcp.handlers,
    ...phones.handlers,
    ...others.handlers,
    ...hub.handlers,
    ...deviceHandlers,
    ...computerLinks.handlers,
    ...(transfers?.handlers ?? noMoves),
    offersSessionMoves: () => transfers !== undefined,
    ...guestLinks.handlers,
    ...webhooks.handlers,
    ...(phones.connected ? { phoneConnected: phones.connected } : {}),
    ...dictation.handlers,
    "titleApi.state": () => titleApi.state(),
    "titleApi.setKey": (params) => {
      titleApi.setKey(params);
      settings.publish();
      return {};
    },
    "titleApi.removeKey": () => {
      titleApi.removeKey();
      settings.publish();
      return {};
    },
    "titleApi.check": (params, call) => {
      if (params.model && !call.features?.includes("short-text-writers"))
        throw new MethodError(errorCode.notAllowed, "This app does not support model testing.");
      return titleApi.check(params);
    },
    ...readAloud.handlers,
    "server.activity": async () => ({
      busy:
        [
          setups,
          devices,
          gitHubSignIn,
          mcp.list.oauth,
          clones,
          dictation.dictation,
          readAloud.readAloud,
          schedules,
          underway,
          ...(transfers ? [transfers] : []),
        ].some(({ busy }) => busy) || (await terminals.busy()),
      midStep: sessions.midStep,
    }),
    ...createTerminalHandlers(terminals),
    offersWindowsShell: () => supportsWindowsShell,
    offersFolderCommands: () => terminals.offersFolderCommands,
    ...createDeviceHandlers(devices, sessions.builds),
    ...createBuildHandlers(sessions.builds),
    ...createProofHandlers(sessions.proofs),
    connected: (peer) => {
      phones.greeted(peer);
      shared.appConnected();
      const disconnect = setups.connect(peer);
      const leaveSignIn = gitHubSignIn.connect(peer.transfers);
      if (peer.requester) {
        visuals.connect(peer.requester, peer.app ?? "");
        browser.apps.connect(peer.requester, peer.app ?? "", peer.phone);
      }
      peer.forwards?.((open, request) => {
        if (open.type === "open-computer") hub.connect(open.computer, request);
        else forwards.open(open, request);
      });
      const desktop = peer.app === "whaleshark-desktop";
      if (desktop) desktops++;
      return () => {
        if (desktop) desktops--;
        if (peer.requester) {
          browser.disconnect(peer.requester);
          visuals.disconnect(peer.requester);
        }
        custom.disconnect(peer.transfers);
        mcp.list.oauth.disconnect(peer.transfers);
        preparations.clear(peer.transfers);
        phones.disconnected(peer.transfers);
        others.disconnected(peer.transfers);
        disconnect();
        leaveSignIn();
      };
    },
    "agents.setupProviders": (params) => setups.providers(params),
    "agents.setupStart": (params, call) => {
      if (params.acpMethod) requireOffers(call);
      return setups.start(params, call);
    },
    "agents.setupInput": (params, call) => setups.input(params, call),
    "agents.setupStop": ({ run }, call) => setups.stop(run, call),
    "agents.setupRuns": () => setups.list(),
    "agents.acpOffers": (params, call) => {
      requireOffers(call);
      return offers(params);
    },
    "agents.acp": async (params, call) => {
      if (params.action === "remove" && sessions.hasRunningTurn(params.id))
        throw new MethodError(
          errorCode.invalidParams,
          "Stop the running turn before removing this agent.",
        );
      return custom.change(
        params,
        call,
        () => environments.get(),
        variables,
        (id) => {
          if (params.action === "remove") {
            const agentPreferences = { ...settings.values.agentPreferences };
            delete agentPreferences[id];
            const agentDetails = { ...settings.values.agentDetails };
            delete agentDetails[id];
            settings.update("person", {
              agentPreferences,
              agentDetails,
              ...(settings.values.newSessionAgent?.agent === id && { newSessionAgent: null }),
            });
          }
          recheck(id);
          reopenAgentSessions(id);
        },
        ownName,
      );
    },
    "agents.list": async ({ checkUpdates }: ParsedParams<"agents.list"> = {}, call?: Call) => {
      if (checkUpdates) await setups.releases.refresh(true);
      const { agents, removed } = await agentsByUsualName(
        call?.features?.includes(customAcpFeature) && call.features.includes(acpDownloadsFeature),
      );
      return {
        agents: agents.map((agent) => {
          const name = ownName(agent.id);
          const release = setups.releases.result(agent.id, agent);
          return {
            ...agent,
            ...(name && { name, usualName: agent.name }),
            ...(release && { release }),
          };
        }),
        removed,
      };
    },
    "copilot.agents": async ({ target }) => {
      const { path, project } = await gitTargets.workingFolder(target);
      const { agents, message } = sessions.copilotAgents(project, path, target.session);
      return { agents, message };
    },
    "agents.models": async (params) => ({
      models: await models.list(sessions.adapter(params.agent), params.refresh),
    }),
    "sessions.cli": async () => ({ ...(await cli.list()), home: parts.home }),
    "sessions.continueCli": ({ id, confirmed }) =>
      cli.take(id, confirmed === true, async (row, agent, current) => {
        const path = await folders.checkProjectFolder(row.folder);
        const existing = current();
        if (existing) return existing;
        checkAgent({ agent, project: projects.at(path)?.id });
        const project = projects.at(path) ?? (await shared.joined(projects.add(path)));
        return (
          current() ??
          sessions.start(
            { agent, project: project.id, model: row.model, thinkingLevel: row.thinkingLevel },
            undefined,
            row,
          ).session.id
        );
      }),
    "sessions.start": async (params, call?: Call) => {
      await checkAcp(params, call);
      return start(params, call);
    },
    "sessions.startComparison": (params, call) => {
      if (!call.features?.includes(modelComparisonFeature))
        throw new MethodError(errorCode.unsupported, "Update the app to compare models.");
      return compareModels(params);
    },
    "sessions.switchAgent": (params) => {
      return sessions.switchAgent(params, checks);
    },
    "sessions.restartAgent": (params, call) => {
      if (!call.features?.includes(restartAgentFeature))
        throw new MethodError(errorCode.unsupported, "This connection cannot restart an agent.");
      return sessions.restartIdleAgent(params);
    },
    "sessions.setMode": (params) => {
      missions.checkMode(params);
      return sessions.setMode(params);
    },
    "sessions.setModel": async (params, call?: Call) => {
      await checkAcp(params, call);
      return sessions.setModel(params);
    },
    "sessions.compact": (params) =>
      sessions.inWorktree(params.session, () => sessions.compact(params).pending ?? {}),
    "sessions.commands": (params) => sessions.commands(params),
    "sessions.moveToFolder": (params, call) => {
      if (!call.features?.includes(sessionFolderMoveFeature))
        throw new MethodError(
          errorCode.unsupported,
          "This connection cannot move sessions to folders.",
        );
      return moveToFolder(parts.dataDir, projects, sessions, params);
    },
    "sessions.continueWithoutFolder": (params) =>
      continueWithoutFolder(parts.dataDir, projects, sessions, params),
    "sessions.send": send,
    "sessions.sendWithSecrets": (params, call) => {
      browser.apps.used(call?.requester);
      const deliver = sessions.beforeStop(
        params.session,
        () => sessions.send(params).pending ?? {},
      );
      return sessions.inWorktree(params.session, deliver, params);
    },
    "sessions.stop": (params) => sessions.stop(params),
    "sessions.points": (params) => sessions.sessionPoints(params),
    "sessions.goBack": (params) => sessions.goBack(params),
    "sessions.undoGoBack": (params) => sessions.undoGoBack(params),
    "sessions.copy": (params) => sessions.copySession(params),
    "sessions.stopSubagent": (params) => sessions.stopSubagent(params),
    "sessions.stopBackground": (params) => sessions.stopBackground(params),
    "folderApprovals.list": ({ project }, call) => {
      if (!call.features?.includes(folderApprovalsFeature))
        throw new MethodError(
          errorCode.unsupported,
          "This connection cannot list folder approvals.",
        );
      return { approvals: sessions.folderApprovals.list(project) };
    },
    "folderApprovals.revoke": ({ ids }, call) => {
      if (!call.features?.includes(folderApprovalsFeature))
        throw new MethodError(
          errorCode.unsupported,
          "This connection cannot revoke folder approvals.",
        );
      sessions.folderApprovals.revoke(ids);
      return {};
    },
    "sessions.answer": (params, call?: Call) => {
      browser.apps.used(call?.requester);
      if (
        params.answer.kind === "question" &&
        params.answer.answers?.some((answer) => answer.attachments?.length) &&
        !activeSender(params) &&
        !call?.features?.includes(answerAttachmentsFeature)
      )
        throw new MethodError(
          errorCode.unsupported,
          "This connection cannot send files with an answer.",
        );
      return (
        sessions.answer(params, call?.features?.includes(folderApprovalsFeature)).pending ?? {}
      );
    },
    "sessions.queue": (params) => sessions.queue(params),
    "sessions.unqueue": (params, call?: Call) =>
      sessions.unqueue(params, call && attachmentLimits(call.features)),
    "sessions.editQueued": (params, call) =>
      sessions.editQueued(params, attachmentLimits(call.features)),
    "sessions.moveQueued": (params) => sessions.moveQueued(params),
    "sessions.sendQueued": (params, call) =>
      sessions.inWorktree(
        params.session,
        sessions.beforeStop(
          params.session,
          () =>
            sessions.sendQueued(
              params,
              params.quickReply && call?.features?.includes(quickRepliesFeature),
            ).pending ?? {},
        ),
      ),
    "sessions.restoreQueued": (params) => sessions.restoreQueued(params),
    "sessions.suggestName": (params) => sessions.suggestName(params),
    "sessions.rename": (params) => sessions.rename(params, "person"),
    "sessions.unsent": (params) => mergeArchive.unsent(params),
    "sessions.setAutoArchive": (params) => sessions.setAutoArchive(params),
    "sessions.previewArchive": (params) => mergeArchive.preview(params),
    "sessions.pin": (params) => sessions.pin(params),
    "sessions.keep": (params) => sessions.keep(params),
    "sessions.snooze": (params) => sessions.snooze(params),
    "sessions.goOn": (params) => sessions.goOn(params),
    "sessions.privateFiles": async ({ session }, call) => {
      const id = sessions.archivedProject(session);
      const files = await privateFiles(parts.db, privateProject(parts.dataDir, projects.get(id)));
      if (!call.features?.includes(deleteSessionWorktreeFeature)) return files;
      return { ...files, worktree: await worktreeDeletion.offer(session) };
    },
    "sessions.delete": async ({ session, deleteFiles, removeWorktree }, call) => {
      if (removeWorktree !== undefined && deleteFiles)
        throw new MethodError(
          errorCode.invalidParams,
          "A session with a worktree has no private files to delete.",
        );
      const clearWorktree =
        removeWorktree === undefined ? undefined : worktreeDeletion.accept(session, removeWorktree);
      await terminals.settled();
      await folderFiles?.settled(session);
      if (terminals.opening(session) || terminals.list({ session }).length)
        throw new MethodError(
          errorCode.sessionBusy,
          "Close the session’s terminals before deleting it.",
        );
      if (deleteFiles)
        checkFileDeletion(
          parts.db,
          privateProject(parts.dataDir, projects.get(sessions.archivedProject(session))),
        );
      const release = folderFiles?.releaseFiles(session);
      const { project, ...deleted } = sessions.deleteArchived(session);
      search.refresh();
      removals.removeFiles(deleted);
      await release?.();
      const keptWorktree = await clearWorktree?.();
      const place = privateProject(parts.dataDir, projects.get(project));
      let keptPath: string | undefined;
      if (place) {
        if (
          await sessions.whileClearingFolder(project, () =>
            clearPrivateFolder(parts.db, place, deleteFiles === true),
          )
        )
          await removals.remove(project, 0);
        else if (call.features?.includes(privateFilesFeature)) keptPath = place.path;
      }
      return { ...(keptPath && { keptPath }), ...(keptWorktree && { keptWorktree }) };
    },
    "sessions.archive": async (params) => {
      missions.checkArchive(params);
      return sessions.archive(params);
    },
    "sessions.markRead": (params, call?: Call) => {
      browser.apps.used(call?.requester);
      return sessions.markRead(params);
    },
    "sessions.markUnread": (params) => sessions.markUnread(params),
    "sessions.archived": (params, call) =>
      sessions.archivedPage(params, call.features?.includes(sessionSearchFeature)),
    "sessions.get": (params) => sessions.read(params),
    "sessions.search": (params) => search.find(params),
    "projects.setTrust": (params) => {
      if (projects.setTrust(params.project, params.trust)) sessions.trustChanged(params.project);
      return {};
    },
    ...customLimitHandlers(parts.dataDir),
    "usage.limits": async (params, call) => {
      const { agents } = await limits.list(params.refresh, call.transfers);
      return {
        agents: agents.map((entry) =>
          planForClient(entry, {
            includeScopedCredits: params.includeScopedCredits,
            takesChoice: call.features?.includes(usageChoiceFeature),
          }),
        ),
      };
    },
    "usage.spendReset": async (params, call) =>
      planForClient(
        await limits.spend(
          params.agent,
          params.accountKey,
          params.handle,
          params.resetId,
          call.transfers,
        ),
        {
          includeScopedCredits: params.handle !== undefined,
          takesChoice: call.features?.includes(usageChoiceFeature),
        },
      ),
    "usage.sources": () =>
      usageSources({
        adapters: options.adapters,
        settings: settings.values,
        history: usageHistory,
        check: (adapter) => checks.get(adapter),
      }),
    "usage.report": (params) =>
      usageReport(
        sessions.usage,
        params,
        settings.values.priceOverrides,
        undefined,
        undefined,
        settings.values.modelAliases,
      ),
    "settings.follow": ({ names }) => {
      settings.follow(names);
      return {};
    },
    "settings.checkWindowsShells": async (_, call) => {
      await checkWindowsShells(call, "check");
      return {};
    },
    "settings.update": (params, call) => {
      checkBrowserSetting(params.agentBrowserAccess, call);
      if (
        params.prepareWorktrees !== undefined &&
        !call.features?.includes(worktreePreparationFeature)
      )
        throw new MethodError(errorCode.invalidParams, "Worktree preparation is unavailable.");
      if (params.gitAutoPull !== undefined && !call.features?.includes(gitAutoPullFeature))
        throw new MethodError(errorCode.unsupported, "Automatic updates are unavailable.");
      if (
        (params.gitTextWriter !== undefined || params.dictationWriter !== undefined) &&
        !call.features?.includes("short-text-writers")
      )
        throw new MethodError(errorCode.notAllowed, "This app does not support separate writers.");
      const save = () => {
        settings.update("person", {
          ...params,
          ...(params.agentPreferences &&
            leavesOutVariables(call) && {
              agentPreferences: keepVariables(
                settings.values.agentPreferences ?? {},
                params.agentPreferences,
              ),
            }),
        });
        return {};
      };
      return params.windowsShell === undefined
        ? save()
        : checkWindowsShells(call, "check").then(save);
    },
    "agents.getLaunch": ({ agent }, call) => {
      if (!call.features?.includes(agentLaunchFeature))
        throw new MethodError(errorCode.unsupported, "Launch settings are unavailable.");
      return launches.get(agent);
    },
    "agents.setLaunch": ({ agent, command, args }, call) => {
      if (!call.features?.includes(agentLaunchFeature))
        throw new MethodError(errorCode.unsupported, "Launch settings are unavailable.");
      if (launches.set(agent, { command, args }, system)) {
        recheck(agent);
        reopenAgentSessions(agent, "its launch settings changed");
      }
      return launches.get(agent);
    },
    "agents.setSecret": ({ agent, name, value, replace }) => {
      variables.setSecret(agent, name, value, replace);
      custom.invalidate(agent);
      recheck(agent);
      reopenAgentSessions(agent);
      return {};
    },
    "projects.setVariables": ({ project, env, changed }) => {
      if (projects.setVariables(project, env, changed)) {
        projectVariables.prune();
        reopenProjectSessions(project);
      }
      return {};
    },
    "projects.retiredSecrets": ({ project }) => ({ entries: projectVariables.retired(project) }),
    "projects.restoreSecret": ({ project, id }) => {
      projectVariables.restore(project, id);
      reopenProjectSessions(project);
      return {};
    },
    "projects.setSecret": ({ project, name, value, replace, onlyIfAbsent }) => {
      if (onlyIfAbsent && projects.get(project)?.env.some((row) => row.name === name))
        throw new MethodError(
          errorCode.alreadyExists,
          "The variable already exists. Review its name.",
        );
      projectVariables.setSecret(project, name, value, replace);
      reopenProjectSessions(project);
      return {};
    },
    "projects.removal": ({ id }) => removals.preview(id),
    "projects.remove": ({ id, sessions }) => {
      checkFolderRemoval(parts.db, privateProject(parts.dataDir, projects.get(id)));
      transfers?.removeProject(id);
      return removals.remove(id, sessions).finally(() => search.refresh());
    },
    ...saved.handlers,
    "favorites.add": (params) => {
      favorites.add(params);
      return {};
    },
    "favorites.remove": (params) => {
      favorites.remove(params);
      return {};
    },
    "sideChats.list": (params) => chats.list(params),
    "sideChats.find": ({ query }) => chats.find(query),
    "sideChats.open": (params) => chats.open(params),
    "sideChats.received": (params) => chats.received(params),
    "sideChats.send": (params) => chats.send(params),
    "sideChats.stop": (params) => chats.stop(params),
    "sideChats.delete": (params) => chats.delete(params),
    "sideChats.restore": (params, call) =>
      chats.restore(params, !!call.features?.includes(sideChatListFeature)),
    "timeline.find": ({ session, query, before }) =>
      findTimelinePage(
        chats.has(session) ? chats.fetch({ session, before }) : sessions.fetch({ session, before }),
        query,
        (page) => sessions.pages.read({ session, page }),
      ),
    "timeline.fetch": (params) =>
      chats.has(params.session) ? chats.fetch(params) : sessions.fetch(params),
    "timeline.edits": (params) => sessions.edits(params),
    "timeline.subscribe": (params, call) => {
      const ofSideChat = chats.has(params.session);
      if (!ofSideChat) sessions.check(params.session);
      const stream = timelineStream(params.session);
      const held = call.subscriptions();
      if (
        !held.includes(stream) &&
        held.filter(isTimelineStream).length >= maxTimelineSubscriptions
      ) {
        parts.log(
          `Refused a subscription to the timeline of session ${params.session}: the connection already follows ${maxTimelineSubscriptions} timelines`,
        );
        throw new MethodError(
          errorCode.tooManySubscriptions,
          `This connection already follows ${maxTimelineSubscriptions} timelines, its most, so it cannot follow another`,
        );
      }
      const sendItems = (change: TimelineChanged) => call.sendEvent("timeline.changed", change);
      const takesGrown = call.features?.includes(grownItemsFeature);
      const subscription = ofSideChat
        ? chats.subscribe(
            params,
            sendItems,
            (chat) => call.sendEvent("sideChats.changed", chat),
            takesGrown,
          )
        : sessions.subscribe(params, sendItems, takesGrown);
      const stop =
        !ofSideChat && call.features?.includes(quickRepliesFeature)
          ? chats.quick.subscribe(params.session, (data) =>
              call.sendEvent("quickReplies.changed", data),
            )
          : undefined;
      const stopList =
        !ofSideChat && call.features?.includes(sideChatListFeature)
          ? chats.watchList(params.session, () =>
              call.sendEvent("sideChats.listChanged", { session: params.session }),
            )
          : undefined;
      const leave = ofSideChat ? undefined : browser.apps.showing(params.session, call.requester);
      call.subscribe(stream, () => {
        leave?.();
        stopList?.();
        stop?.();
        subscription.unsubscribe();
      });
      return subscription.result;
    },
    "timeline.unsubscribe": (params, call) => {
      call.unsubscribe(timelineStream(params.session));
      return {};
    },
    "forge.account": (params) => forges.account(params),
    "forge.repositories": (params) => gitHub.listRepositories(params, forges.request()),
    "forge.repository": (params) => gitHub.readRepository(params, forges.request()),
    "projects.repositories": () =>
      projectRepositories({
        projects,
        repositoryOf: (remote) => gitHub.repositoryOf(remote),
        runGit,
        clock: sessionClock,
      }),
    "forge.signIn": (params, call) => gitHubSignIn.start(params, call),
    "forge.signInStop": ({ run }, call) => gitHubSignIn.stop(run, call),
    ...reads,
    ...writes,
    "git.init": (params) => gitWriter.init(params),
    "git.status": (params) => git.status(params),
    "git.diff": (params) => git.diff(params),
    "git.turnChanges": async ({ session, turn }, call) => {
      if (!call.features?.includes(gitTurnChangesFeature) || !folderFiles)
        throw new MethodError(errorCode.unsupported, "This connection cannot review turns.");
      await gitTargets.folder({ session });
      return (await folderFiles.comparison(session, turn)).result;
    },
    "git.turnDiff": async ({ session, turn, path }, call) => {
      if (!call.features?.includes(gitTurnChangesFeature) || !folderFiles)
        throw new MethodError(errorCode.unsupported, "This connection cannot review turns.");
      await gitTargets.folder({ session });
      const { result, trees } = await folderFiles.comparison(session, turn, false);
      if (!trees || !result.files.some((file) => file.path === path))
        throw new MethodError(errorCode.notFound, "This file is not in the saved comparison.");
      return git.turnDiff(session, path, trees);
    },
    "git.commits": (params) => git.commits(params),
    "git.whitespaceOnly": (params) => git.whitespaceOnly(params),
    "git.baseFiles": (params) => git.baseFiles(params),
    "git.stage": (params) => gitWriter.stage(params),
    "git.unstage": (params) => gitWriter.unstage(params),
    "git.commit": (params) => gitWriter.commit(params),
    "git.repositoryOwners": () => gitHub.repositoryOwners(forges.request()),
    "git.putOnGitHub": async (params) => {
      const result = await gitWriter.putOnGitHub(params, publication);
      if (params.target.session) pullRequests.after(params.target.session, "push");
      return result;
    },
    "git.stop": ({ run }, call) => gitWriter.stop(run, call.transfers),
    "git.fetch": (params, call) => gitWriter.fetch(params, call.transfers),
    "git.pull": (params, call) => gitWriter.pull(params, call.transfers),
    "git.push": async (params, call) => {
      const result = await gitWriter.push(params, call.transfers, publication);
      if (params.target.session) pullRequests.after(params.target.session, "push");
      return result;
    },
    "git.writeMessage": (params) => commitTexts.write(params),
    "git.branches": (params) => gitWriter.branches(params),
    "git.createBranch": (params) => gitWriter.switchBranch(params, sessions),
    "git.switchBranch": (params) => gitWriter.switchBranch(params, sessions),
    "git.startBranch": (params) => gitWriter.startBranch(params),
    "links.list": (params) => pullRequests.list(params),
    "links.refresh": (params) => pullRequests.refreshLinks(params),
    "links.get": (params) => pullRequests.getLink(params),
    "links.add": (params) => pullRequests.addLink(params),
    "links.remove": (params) => pullRequests.removeLink(params),
    "pullRequests.watch": (params) => watches.change(params),
    "pullRequests.get": (params) => pullRequests.get(params),
    "pullRequests.refresh": (params) => pullRequests.refresh(params),
    "pullRequests.generate": (params) => pullRequests.generate(params),
    "pullRequests.publish": (params) => pullRequests.publish(params),
    "files.list": (params) => files.list(params),
    "files.readLinked": (params, call) => readLinked(files, fileItems, params, call),
    "files.read": (params) => files.read(params),
    "images.favicon": ({ host }) => favicons.read(host),
    "images.read": (params, call) =>
      images.read(
        params.source.kind === "file" && params.svg && !call.features?.includes(fileViewsFeature)
          ? { ...params, svg: false }
          : params,
      ),
    "computer.use": readUse,
    ...processHandlers({
      agents: () => sessions.agentOwners(),
      shells: () => terminals.sessionShells(),
      launches: servers.launches,
      checkControl,
      read: counterReader(system, servers.launches),
      windows,
    }),
    "media.read": async ({ source, offset, length, version }) => {
      if ("session" in source)
        return files.media(source.session, source.path, offset, length, version);
      if ("mission" in source) return missions.library.media(source, offset, length, version);
      if (version !== undefined && version !== source.attachment)
        throw new MethodError(errorCode.changed, "This attachment changed.");
      const { size, bytes } = await attachments.readPart(source.attachment, offset, length);
      return { size, version: source.attachment, data: bytes.toString("base64") };
    },
    ...servers.handlers,
    ...recordHandlers(parts.dataDir, receiver),
    ...skillsHandlers({
      commands: (session, agent) =>
        sessions.scheduleTarget(session).agent === agent
          ? sessions.commands({ session })
          : undefined,
      adapters: options.adapters,
      home: parts.home,
      environment: () => environments.get(),
      variables: readVariables,
      folder: async (target) => {
        const { path, project } = await gitTargets.workingFolder(target);
        return { path, trusted: projects.get(project)?.trust === "trusted" };
      },
    }),
    "files.find": (params) => files.find(params),
    "files.locate": (params) => files.locate(params),
    "worktrees.prepare": (params, call) => {
      const project = projects.get(params.project);
      return {
        accepted:
          !!call.features?.includes(worktreePreparationFeature) &&
          !!call.transfers &&
          !!project &&
          !project.archived &&
          !project.withoutFolder &&
          preparations.prepare(call.transfers, params),
      };
    },
    "worktrees.release": ({ preparation }, call) => {
      if (call.features?.includes(worktreePreparationFeature))
        preparations.release(call.transfers, preparation);
      return {};
    },
    "worktrees.bases": (params) => worktrees.bases(params),
    "sessions.moveToWorktree": (params) => sessionWorktrees.move(params),
    "sessions.worktree": (params) => sessionWorktrees.details(params),
    "sessions.worktreeSetup": (params) => worktreeSetups.read(params),
    "sessions.setupAfterCleanup": (params) => worktreeSetups.afterCleanup(params),
    "worktrees.cleanCaches": (params) => cleanup.cleanCaches(params),
    "sessions.retryWorktreeSetup": (params) => worktreeSetups.retry(params),
    "sessions.cancelWorktreeSetup": (params) => worktreeSetups.cancel(params),
    "worktrees.check": (params) => sessionWorktrees.check(params),
    "worktrees.remove": (params) => sessionWorktrees.remove(params),
    "worktrees.cleanupPlan": () => cleanup.plan(),
    "worktrees.cleanUp": (params) => cleanup.cleanUp(params),
    "projects.icon": (params) => projectIcons.read(params),
    "projects.icons": (params) => projectIcons.choices(params),
    "projects.reviewRepositoryCommand": (params) => {
      projects.review(params);
      return {};
    },
    "projects.setChoices": async (params, call) => {
      if (params.gitAutoPull !== undefined && !call.features?.includes(gitAutoPullFeature))
        throw new MethodError(errorCode.unsupported, "Automatic updates are unavailable.");
      checkBrowserSetting(params.agentBrowserAccess, call);
      await shared.setChoices(params);
      return {};
    },
    "projects.setWorktreeSettings": async (params) => {
      await shared.setWorktreeSettings(params);
      return {};
    },
    "browser.announce": (params, call) => browser.announce(params, call.requester),
    "browser.filmEnded": (params, call) => browser.filmEnded(params, call.requester),
    "pages.list": (params) => sessions.pages.list(params),
    "pages.read": (params) => sessions.pages.read(params),
    "pages.restore": (params) => sessions.pages.restore(params),
    "attachments.upload": (params, call) =>
      attachments.upload(
        { ...params, audio: params.audio === true && !!call.features?.includes(audioFeature) },
        call.transfers,
        attachmentLimits(call.features),
      ),
    "attachments.cancelUpload": ({ transfer }, call) => {
      attachments.cancelUpload(transfer, call.transfers);
      return {};
    },
    "attachments.read": (params) => attachments.read(params.id),
    "files.search": async (params, call) => {
      const search = new AbortController();
      call.subscribe(searchStream, () =>
        search.abort(new MethodError(errorCode.superseded, "A newer search replaced this one.")),
      );
      try {
        return await files.search(params, search.signal);
      } finally {
        if (!search.signal.aborted) call.unsubscribe(searchStream);
      }
    },
    ...pullWrites,
    "missions.create": (params, call) =>
      missions.create(params, call.features?.includes(missionNamesFeature)),
    "missions.update": (params) => missions.update(params),
    "missions.get": (params) => missions.get(params),
    "missions.threads": (params) => missions.threads(params),
    "missions.usage": (params) =>
      missions.usage(params, settings.values.priceOverrides, settings.values.modelAliases),
    "missions.changeThread": (params) => missions.changeThread(params),
    "missions.startThreads": (params) => missions.startThreads(params),
    "missions.changeTask": (params) => missions.changeTask(params),
    "missions.addSession": (params) => missions.moves.add(params),
    "missions.takeOut": (params) => missions.moves.takeOut(params),
    "missions.undoRules": (params) => missions.undoRules(params),
    "missions.archive": (params) => missions.archive(params),
    "missions.answer": (params) => missions.answer(params),
    "missions.keepDecision": (params) => missions.keepDecision(params),
    "missions.pause": (params) => missions.pause(params),
    "missions.goOn": (params) => missions.goOn(params),
    "missions.tellNews": (params) => missions.tellNews(params),
    "missions.restartCoordinator": (params) => missions.restartCoordinator(params),
    "missions.seen": (params) => missions.seen(params),
    "missions.readFile": (params) => missions.readFile(params),
    "missions.writeFile": (params) => missions.changeFile(params),
    "missions.library": (params) => missions.library.list(params),
    "missions.libraryRemoved": (params) => missions.library.removed(params),
    "missions.libraryAdd": (params) => missions.library.add(params),
    "missions.libraryFolder": (params) => missions.library.addFolder(params),
    "missions.libraryPin": (params) => missions.library.pin(params),
    "missions.libraryRemove": (params) => missions.library.remove(params),
    "schedules.create": (params) => schedules.create(params),
    "schedules.update": (params) => schedules.update(params),
    "schedules.get": ({ id }) => schedules.get(id),
    "schedules.delete": ({ id }) => schedules.delete(id),
    "schedules.runs": (params, call) => {
      const page = schedules.runs(params);
      if (!call.features?.includes("schedule-checks")) {
        for (const run of page.runs) {
          if (run.outcome === "no-work") {
            run.outcome = "skipped";
            run.reason = "the check found no work";
          }
        }
      }
      return page;
    },
    "schedules.runNow": ({ id }) => schedules.runNow(id),
  };
}

async function closeSessionTerminals(
  terminals: Terminals,
  session: string,
  log: (line: string) => void,
  removal = false,
  waitForExit = false,
): Promise<void> {
  await terminals.settleSession(session);
  let failed = false;
  for (const terminal of terminals.list({ session })) {
    if (terminal.state === "lost") failed = true;
    const closing =
      waitForExit || (terminal.state === "running" && terminals.isSetup(terminal.id))
        ? closeSetupTerminal(terminals, terminal.id)
        : terminals.close(terminal.id, removal);
    await closing.catch((error: unknown) => {
      failed = true;
      log(
        `Cannot close terminal ${terminal.id} of session ${session}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
  if (waitForExit && failed) throw new Error("Could not stop all session terminals.");
}

async function closeProjectTerminals(
  terminals: Terminals,
  project: string,
  log: (line: string) => void,
): Promise<void> {
  for (const terminal of terminals.list({ project })) {
    await terminals.close(terminal.id, true).catch((error: unknown) => {
      log(
        `Cannot close terminal ${terminal.id} of project ${project}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
}

async function closeArchivedTerminals(
  terminals: Terminals,
  sessions: Sessions,
  log: (line: string) => void,
): Promise<void> {
  await terminals.settled();
  const archived = new Set(
    terminals
      .list()
      .flatMap(({ target }) => (target.session === undefined ? [] : [target.session]))
      .filter((session) => sessions.shouldCloseArchivedTerminals(session)),
  );
  for (const session of archived) await closeSessionTerminals(terminals, session, log);
}

const searchStream = "files.search";

const timelinePrefix = "timeline:";

function timelineStream(session: string): string {
  return `${timelinePrefix}${session}`;
}

function isTimelineStream(stream: string): boolean {
  return stream.startsWith(timelinePrefix);
}

function legacyOutcome(entity: Entity): Entity {
  if (
    entity.kind !== "schedule" ||
    !("lastRun" in entity.data) ||
    entity.data.lastRun?.outcome !== "no-work"
  )
    return entity;
  return {
    ...entity,
    data: { ...entity.data, lastRun: { ...entity.data.lastRun, outcome: "skipped" } },
  };
}

function withoutPreparation(entity: Entity): Entity {
  if (entity.kind !== "settings" || entity.data.prepareWorktrees === undefined) return entity;
  const data = { ...entity.data };
  delete data.prepareWorktrees;
  return { ...entity, data };
}

export function directoryHandlers(
  directory: Directory,
): Pick<Handlers, "ping" | "directory.subscribe"> {
  const legacyEvents = new WeakMap<DirectoryChanged, DirectoryChanged>();
  function legacyEvent(change: DirectoryChanged) {
    const cached = legacyEvents.get(change);
    if (cached) return cached;
    const entities = change.entities.map(legacyOutcome);
    const event = entities.every((entity, index) => entity === change.entities[index])
      ? change
      : { ...change, entities };
    legacyEvents.set(change, event);
    return event;
  }
  return {
    ping: () => ({}),
    "directory.subscribe": (params, call) => {
      const checks = call.features?.includes("schedule-checks");
      const writers = call.features?.includes("short-text-writers");
      function compatible(entity: Entity): Entity {
        if (writers || entity.kind !== "settings") return entity;
        const { gitTextWriter: _git, dictationWriter: _speech, ...data } = entity.data;
        return { ...entity, data };
      }
      const deletes = call.features?.includes(deleteSessionFeature);
      const supports = call.features?.includes(worktreePreparationFeature);
      const prepared = <T extends { entities: Entity[] }>(value: T) =>
        supports ||
        !value.entities.some(
          (entity) => entity.kind === "settings" && entity.data.prepareWorktrees !== undefined,
        )
          ? value
          : { ...value, entities: value.entities.map(withoutPreparation) };
      const subscription = directory.subscribe(params.cursor, (change) => {
        const current = checks ? change : legacyEvent(change);
        const event = prepared(
          writers || !current.entities.some((e) => e.kind === "settings")
            ? current
            : { ...current, entities: current.entities.map(compatible) },
        );
        if (
          !deletes &&
          event.entities.some((entity) => entity.kind === "machine" && entity.data.deletedSession)
        ) {
          // Older clients resubscribe on a gap and get a reset from their pre-deletion cursor.
          call.sendEvent("directory.changed", { ...event, previous: 0 });
        } else call.sendEvent("directory.changed", event);
      });
      call.subscribe("directory", subscription.unsubscribe);
      const { result } = subscription;
      return prepared(
        checks && writers
          ? result
          : {
              ...result,
              entities: result.entities.map((e) => compatible(checks ? e : legacyOutcome(e))),
            },
      );
    },
  };
}

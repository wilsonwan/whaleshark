import { checkedTier, discoverCopilot } from "./copilot-agents.ts";
import { acpOptionsSchema, type AcpSelection } from "@whaleshark/protocol";
import type { Options as AcpOptions } from "./acp-offers.ts";
import type { ProgramTree } from "./program-tree.ts";
import { activeSideChat } from "./side-chats/store.ts";
import { z } from "zod";
import type { Schedules } from "./schedules/schedules.ts";
import { DeliveryBlockedByMove, scheduled, type Scheduled } from "./schedules/delivery.ts";
import { linkOf, missionAnswer, newsOf } from "./missions/link.ts";
import type { ModelChoice } from "./missions/model-line.ts";
import type { SentWords } from "./missions/named.ts";
import { markedText } from "./missions/passed-on.ts";
import { withoutQuietWords } from "./missions/quiet-words.ts";
import {
  beforeTheLast,
  beforeTheNext,
  takesMore,
  Together,
  togetherText,
  type Words,
} from "./missions/together.ts";
import { join } from "node:path";
import { existsSync, realpathSync, rmSync } from "node:fs";
import { osReason } from "./exit.ts";
import { PatientDatabase } from "./full-disk.ts";
import { isInside } from "./folders.ts";
import {
  defaultSubagentSettings,
  SettingsError,
  type SettingsAgent,
  type SettingsCommit,
} from "./settings.ts";
import { isDeepStrictEqual } from "node:util";
import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type AgentModel,
  errorCode,
  type FolderCommand,
  type MoveProposal,
  moveProposalSchema,
  type SessionMove,
  type SessionMoveItem,
  sessionMoveItemSchema,
  itemContentSchema,
  timelineItemSchema,
  maxAgentTextLength,
  maxEarlierAgents,
  noHandover,
  maxSecretLabelLength,
  mcpSecretSchema,
  secretValueSchema,
  maxArchivedPageSessions,
  maxArchivedReads,
  maxHoldReasonLength,
  maxNoticeLength,
  maxMessageAttachmentBytes,
  largeAttachmentLimits,
  legacyAttachmentLimits,
  maxMessageAttachments,
  startsWithCommand,
  maxMessageLength,
  subagentLimits,
  maxQueryWords,
  matchSession,
  maxSessionQueue,
  maxSnoozeMs,
  untilWoken,
  permissionModes,
  requestDetailsSchema,
  type ArchivedPlace,
  type ItemContent,
  type ThreadMention,
  type Forwarded,
  type NamedThreads,
  type StartedSuggestion,
  type QuestionAnswer,
  type ParsedParams,
  type Delivery,
  type Page,
  type PermissionMode,
  type ProjectTrust,
  type QueueEntry,
  type RequestDetails,
  type Result,
  type Schedule,
  type Session,
  maxSessionPoints,
  newerMessagesText,
  type SessionHold,
  type SessionLine,
  type Subagent,
  type WorktreeState,
  type TitleWriter,
  type ShortTextWriter,
  planStepSchema,
  maxPlanSteps,
  promptSuggestionSchema,
  trustWhyText,
  readAwaySession,
} from "@whaleshark/protocol";
import type {
  AdapterAttachment,
  AdapterEvent,
  AdapterSession,
  AgentAdapter,
  BackgroundWork,
  ModelSwitch,
  RestartContext,
} from "./adapter.ts";
import {
  backgroundLimitMs,
  endedWithAgentText,
  limitWords,
  ownTurnText,
  SessionBackground,
} from "./session-background.ts";
import { takenKinds } from "./adapter.ts";
import { cliImages, type CliConversation } from "./cli-conversations.ts";
import type { AgentChecks } from "./agent-checks.ts";
import { FolderApprovals } from "./folder-approvals.ts";
import { UntrustedError } from "./untrusted.ts";
import { conversationHeld, failureInWords, noErrorGiven, unexpectedExit } from "./failure-words.ts";
import { isOurOwn, saysSignedOut, signedOutError } from "./signed-out.ts";
import { buildHandover, handoverOpening } from "./handover.ts";
import { isStorageError } from "./database.ts";
import type { AgentModels } from "./agent-models.ts";
import type { SessionAttachments } from "./attachments/attachments.ts";
import { publicAttachment, type StoredAttachment } from "./attachments/store.ts";
import { commandFor, SessionCommands } from "./agent-commands.ts";
import { chooseMode, type AgentModes } from "./agent-modes.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { agentEnvironment, scrubbedError, type AgentVariableValues } from "./variables.ts";
import { agentVariable } from "./agent-programs.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import type { Directory } from "./directory.ts";
import { bestEffort } from "./best-effort.ts";
import { Builds, type BuildInput, type BuildsOptions } from "./builds/builds.ts";
import { Proofs, type ProofInput, type ProofSources, type ProofsOptions } from "./proofs/proofs.ts";
import { goBackNote, Pages, type PageStorage } from "./pages/pages.ts";
import type { PageInput } from "./tools/show-page.ts";
import { cleanIssue, cleanPull } from "./link-text.ts";
import { TextCleaner } from "./clean-text.ts";
import type { GitTextRules } from "./git-text-rules.ts";
import { MessageSecrets } from "./message-secrets.ts";
import { GivenSecrets, maxGivenSecrets, secretMark, type ScrubOptions } from "./given-secrets.ts";
import { deleteSessionRecords, previousFolderKey, projectSessionIds } from "./project-records.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { RawLogWriter } from "./raw-log.ts";
import { TurnRecord } from "./record/turns.ts";
import {
  answerForm,
  closingOf,
  maxOpenRequests,
  maxRequestKeyLength,
  settingsRequest,
  tooManyRequestsText,
  unshownRequestText,
  type OpenRequest,
  type RefusalRequest,
  type SecretRequest,
  type SettingsRequest,
  type StoredClosing,
  type TrustRequest,
} from "./requests.ts";
import {
  folderOwner,
  inDurableTransaction,
  inTransaction,
  movedSchedule,
  SessionStore,
  type ArchivedRow,
  type QueuedEntry,
  type QueueKind,
  type SessionRecord,
  type SessionWorktree,
  type StoredItem,
  type Unread,
} from "./session-store.ts";
import { cutString, fitContent } from "./item-size.ts";
import { hasSideChats } from "./side-chats/agent.ts";
import { quickNote, type QuickReplies } from "./side-chats/quick-replies.ts";
import { boundedPlan } from "./plan.ts";
import {
  closed,
  systemSessionClock,
  Timeline,
  userContent,
  type SessionClock,
} from "./timeline.ts";
import { filesOnly } from "./files-only.ts";
import { filesLine, requestFiles } from "./files-together.ts";
import { askWords, ownApproval, startApproval, type RequestContext } from "./request-words.ts";
import { placedBefore, RemovedEntries } from "./removed-entries.ts";
import { LineFeed, RestingLines } from "./session-line.ts";
import { pathShortener } from "./short-paths.ts";
import {
  holdText,
  requestText,
  StepText,
  startedText,
  compactingText,
  type Scrub,
} from "./session-line-text.ts";
import { headAfter, headBefore, type Turns } from "./going-back/heads.ts";
import type { FolderFiles, Plan, Trees } from "./going-back/folder-files.ts";
import { PointsError } from "./going-back/file-points.ts";
import { PointStore, type TurnPoint, type WentBack } from "./going-back/store.ts";
import {
  type CutMessage,
  compactAgainNotice,
  type CutWork,
  CutOffStore,
  cutOffNotice,
  cutOffPrompt,
  forgetAfterMs,
  goOnAfterMs,
  goOnWithinMs,
  lastTurn,
  type LeftOff,
} from "./cut-off.ts";
import { StarterTurns, type EndedTurn } from "./starter-turns.ts";
import {
  endedWords,
  interruptedWords,
  maxReportedLength,
  questionWords,
  type Reporter,
  type ReportSource,
} from "./report-words.ts";
import { copyTitle, filesNewerNote } from "./going-back/words.ts";
import { agentTitle, firstTitle, prefix, sharesScripts } from "./session-title.ts";
import { TextWriters } from "./text-writers.ts";
import { TitleQueue } from "./title-queue.ts";
import type { TitleService } from "./title-api.ts";
import { TimelineFeed, type TimelineListener } from "./timeline-feed.ts";
import type { SessionTools } from "./tools/endpoint.ts";
import {
  secretOpenText,
  secretRefusedText,
  tooManyOpenRequestsText,
  tooManySecretsText,
} from "./tools/ask-for-secret.ts";
import {
  characters,
  type ApprovalAnswer,
  type ToolOutcome,
  type ToolSessions,
} from "./tools/catalogue.ts";
import type { PlanLimits } from "./usage/limits.ts";
import {
  ContinueTimer,
  continueText,
  continueTime,
  dropReason,
  planContinue,
  resolveReset,
  type LimitSettings,
} from "./usage/continuations.ts";
import { UsageHistory } from "./usage/history.ts";
import { cancelledText, needsTurnText, stoppingText, turnStoppedText } from "./tools/calls.ts";
import { releasing } from "./tools/releasing.ts";
import {
  clearWatches,
  getWatch,
  saveWatch,
  sessionWatches,
  stop as stopWatch,
  updateHead,
  type Watch,
} from "./watch-state.ts";
import { isOpen, type Checkout, type LinkKey, type LinkKind } from "./link-state.ts";
import { type LinkMode, type NewIssueLink, type NewPullLink } from "./link-store.ts";
import type { WorktreeArchiveCommands } from "./worktree-archive-command.ts";
import { WorktreePresence, worktreeMissing, worktreeRemoved } from "./worktree-presence.ts";
import { archiveActivity, restored, wroteAgain, recordMerge } from "./merge-archive.ts";
import { session, turnRuns } from "./session-entity.ts";
import {
  type Live,
  jobDelivery,
  type JobDelivery,
  watchDelivery,
  type WatchDelivery,
  cutting,
  type Cut,
  onlyAsks,
  worksOrRuns,
  scopesOf,
  worked,
  type Turn,
  type SwitchKind,
  type Switch,
  type GivenInput,
  type WrittenRequest,
  type RestingScope,
  openRequests,
  hasAgentRequests,
  refusalRequest,
  stateBehindRefusal,
  type RequestScope,
  worksOn,
  type TurnInput,
  type Writer,
  causeOf,
} from "./live-session.ts";
import {
  modeNotOffered,
  changeInProgress,
  modelTarget,
  describe,
  errorKind,
  trustChangedReason,
  busySubagents,
  SwitchFailed,
  diagnostic,
  lateSwitch,
} from "./session-errors.ts";
import { refusalAnswer, refusalMessage, refusalQuestion, refusedAfter } from "./auto-refusals.ts";
import { awaitsJob } from "./terminals/jobs.ts";
import { type StoppedBy, type TurnOutcome, settlement, failureCode } from "./turn-outcome.ts";
import {
  itemEvents,
  cutByStop,
  besideTheTurn,
  mayChangeFiles,
  showsTaken,
} from "./reported-events.ts";

/** The most sessions that are not archived the production server holds. */
export const maxSessions = 2000;

function stopNotSaved() {
  return new MethodError(
    errorCode.storageFull,
    "The agent stopped, but it may start again if the server restarts before there is space on the disk.",
  );
}

/** The most archived sessions held in memory that no timeline subscriber follows. */
export const maxHeldArchived = 100;
export const maxForwardedMessageLength = 20_000;

const maxPageCallsPerMinute = 10;
const pageCallWindowMs = 60_000;
const storageRetryMs = 1000;
const lookAgainMs = 60_000;
const maxFreshFailures = 10;

/** The longest the server waits between two checks of the snoozed sessions. */
export const wakeCheckMs = 60_000;

/**
 * The most queue entries the production server holds across every session. Only a test entry
 * gives the start code another limit.
 */
export const maxQueued = 1000;

/** How long a stopped turn has to end before the server closes its agent. */
export const stopTimeoutMs = 5000;

export const idleCloseMs = 15 * 60_000;

export const modeSwitchMs = 10_000;

const reportedPlanSchema = z.array(planStepSchema).max(maxPlanSteps);

/** The shortest time between two changes of a session's context figure. */
export const contextIntervalMs = 2000;

const maxReferenceLength = 1024;

export const conversationGoneText =
  "The agent's earlier conversation could not be found. The next message starts a new conversation, without the earlier context.";

/** How many dropped events of a session are logged one by one, in a turn or between two turns. */
export const loggedDrops = 10;

/** What a side chat beside a session starts from. */
export interface SideChatSource {
  session: Readonly<SessionRecord>;
  /** Wait and retry, or release the original once the side chat has its own conversation. */
  beginCopy(): Promise<void> | (() => void) | undefined;
  /** Why the session has no side chat now, such as that it is archived. */
  refusal: MethodError | undefined;
  /** Whether a turn of the session runs. */
  working: boolean;
  folder: string;
  movedFrom?: (folder: string, forkOf?: string) => boolean;
  /** Whether an agent may start in the folder with what the folder brings along. */
  trusted: () => Promise<boolean>;
  /** Replaces the secrets the session was given. */
  scrub: Readonly<Record<"content" | "withheld", (content: ItemContent) => ItemContent>>;
  cleanCopy(copy: GivenSecrets): TextCleaner;
}

export interface SessionsProjects {
  commands?(project: string): FolderCommand[];
  get(id: string):
    | {
        withoutFolder?: boolean;
        name?: string;
        path: string;
        trust: ProjectTrust;
        choices?: { startMode?: PermissionMode; commands?: FolderCommand[] };
      }
    | undefined;
  writeTrust(id: string, trust: ProjectTrust): void;
  trustStored(id: string, trust: ProjectTrust): boolean;
}

export interface SessionsOptions {
  autoRefresh?: () => boolean;
  moves?: {
    preflight(project: string, signal: AbortSignal, started: number): Promise<void>;
    run(
      params: ParsedParams<"sessions.moveToWorktree">,
    ): Promise<Result<"sessions.moveToWorktree">>;
  };
  limits?: Pick<PlanLimits, "latest" | "merge">;
  limitSettings?: (session: string) => LimitSettings;
  /** The name of this computer that people see. */
  computerName?: () => string | undefined;
  linkedName?: (id: string) => string | undefined;
  /** What a tool of our own server is called, when there is one of that name. */
  toolTitle?: (tool: string) => string | undefined;
  /** The name of a thread, by the id that an agent of the session gives for its project. */
  threadTitle?: (session: string, thread: string) => string | undefined;
  titleWriter?: () => TitleWriter | null | undefined;
  shortWriter?: (field: "gitTextWriter" | "dictationWriter") => ShortTextWriter | null | undefined;
  titleInstructions?: (project: string) => string | undefined;
  containsToken?: (text: string) => boolean;
  writerChecks?: Pick<AgentChecks, "get">;
  agentReady?: AgentChecks["get"];
  agentBlock?: (
    target: { project: string; agent: string },
    use: "choice" | "message",
  ) => string | undefined;
  titleApi?: TitleService;
  /** How the commits and pull requests of a project are written now. */
  gitText?: (project: string) => GitTextRules;
  answerScope?: () => "started" | "any" | undefined;
  subagentSettings?: () => Partial<typeof defaultSubagentSettings>;
  promptSuggestions?: () => boolean;
  db: DatabaseSync;
  directory: Directory;
  adapters: readonly AgentAdapter[];
  /** The most sessions this server holds. */
  limit: number;
  projects: SessionsProjects;
  readForWrite?: (session: string, path: string) => Promise<string | undefined>;
  /** Whether an agent that starts in the folder reads something there by itself. True when absent. */
  holdsSomethingToTrust?: (folder: string) => Promise<boolean>;
  modes: AgentModes;
  defaultMode: () => PermissionMode;
  log: (line: string) => void;
  rawLog: RawLogWriter;
  /** The environment an agent's process starts with. It never rejects. */
  environment: () => Promise<AgentEnvironment>;
  removedAgent?: (agent: string) => string | undefined;
  /** The name a person gave the agent. */
  ownAgentName?: (agent: string) => string | undefined;
  /** The environment variables set for an agent in its preferences. It may throw to refuse a start. */
  variables?: (agent: string) => AgentVariableValues;
  /**
   * The environment variables set for a project, over its agent's. It may throw to refuse a
   * start. Title runs do not get them.
   */
  projectVariables?: (project: string) => AgentVariableValues;
  restoreFolder?: (id: string) => void;
  projectMissing?: (id: string) => boolean;
  /**
   * Escalates an error that the server cannot go on from, such as a database that cannot be
   * written. The server's escalation logs it and exits with the code it calls for.
   */
  fail: (error: unknown) => void;
  processes: AgentProcessRecorder;
  agentLaunched?: (session: string, pid: number, mark: string) => void;
  idleCloseMs: number;
  /** How long after a message to a coordinator its agent gets it at the earliest. */
  gatherMs?: number;
  maxQueued: number;
  copilotHome?: string;
  models: Pick<AgentModels, "checkChoice">;
  clock?: SessionClock;
  turnEnded?: (session: string) => void;
  /** Told what a turn that ended shows about the sign-in of its agent. */
  signInSeen?: (agent: string, seen: "signed-in" | "signed-out") => void;
  tools?: SessionTools;
  /** Runs before a session gets its tools, and only for an agent that takes MCP servers. */
  prepareTools?: () => Promise<void>;
  attachments: SessionAttachments;
  /** Keeps the files around each turn. Without it, only conversations go back. */
  folderFiles?: () => FolderFiles | undefined;
  pages: PageStorage &
    Pick<BuildsOptions, "readBuild" | "buildBytes"> &
    Pick<ProofsOptions, "readPicture" | "proofBytes">;
  /** Told the number of archived sessions at load and at each change of it. */
  archivedCount?: (count: number, deletedSession?: string) => void;
  /** How guests may watch a session now, or undefined when none may. */
  shared?: (id: string) => { links: number; watching: number } | undefined;
  away?: AwayWork;
  workerCeiling?: (id: string) => PermissionMode | undefined;
  checkWorkerStart?: (id: string) => void;
  /** The mission of a session, or of the parent it is a subagent of. */
  mission?: (id: string, parent: string | null | undefined) => Session["data"]["mission"];
  beforePullChange?: (session: string) => (() => void) | undefined;
  brief?: (id: string, isNew: boolean) => string | undefined;
  forgetBrief?: (id: string) => void;
  /** The threads that a message of the person to a session names. */
  names?: (id: string, text: string) => NamedThreads | undefined;
  /** What the agent reads before a message of the person, also one that was passed on to it. */
  aside?: (id: string, message: SentWords) => string | undefined;
  cancelReopening?: (id: string) => void;
  finishNews?: (id: string, done: boolean) => void;
  /** Before the items from `from` on leave the conversation, or give way to those that left. */
  leaving?: (id: string, from: number, returns: boolean) => void;
  /** The agent took what `tellTurn` handed it last. */
  toldTurn?: (id: string) => void;
  /**
   * Told in the transaction that takes a message in which something new is asked of a session. What
   * it returns is for after the commit.
   */
  asked?: (id: string, by: Writer) => (() => void) | undefined;
  personWrote?: (id: string) => void;
  /**
   * Told in the transaction in which a person names a session. What it returns is for after the
   * commit.
   */
  named?: (id: string, title: string) => (() => void) | undefined;
  pause?: PauseHook;
  /** A turn began, or its agent reported something about it. Called many times a second. */
  sign?: (id: string) => void;
  archived?: (id: string) => void;
  agentChanged?: (id: string) => void;
  modeChanged?: (id: string) => void;
  /** The line that a session of a mission gets for another model or thinking level, if any. */
  modelLine?: (
    id: string,
    before: ModelChoice,
    now: ModelChoice,
    offered: AgentModel | undefined,
  ) => string | undefined;
  jobSecretGiven?: (session: string) => void;
  archiveJobs?: (session: string) => void;
  quickReplies?: () => QuickReplies | undefined;
  quickEnabled?: (agent: string) => boolean;
  sideChatWorking?: (session: string) => boolean;
  checkSideChatRecovery?: (session: string) => void;
  closeSideChats?: (session: string) => Promise<void> | undefined;
  /** With waitForExit, rejects if any tracked process could not be stopped. */
  closeTerminals?: (sessionId: string, removal?: boolean, waitForExit?: boolean) => Promise<void>;
  presence?: Pick<WorktreePresence, "present">;
}

/** What the pause of a project means for a session of it, and for a subagent below one. */
export interface PauseHook {
  /** Whether its project is paused, or a pause cut it off and it did not go on since. */
  of: (id: string) => "paused" | "cut-off" | undefined;
  /** Throws while its project is paused. */
  refuse: (id: string) => void;
}

const noop = () => {};
const goesOnByPerson = { byPerson: true, turn: "goes-on" } as const;

/** What a pause ended in a session. */
export type CutByPause = "turn" | "background" | "queue" | "limit";

/** What the owner of a session says about a restart of its agent. */
export interface RestartHooks {
  /** What began the running turn is given again by `rest`, so the turn itself does not go on. */
  isToldAgain: boolean;
  /** Whether the session may still go on once its agent ended. */
  mayGoOn: () => boolean;
  /** Starts what else waits, when neither a turn nor a queued message goes on. */
  rest: (isOver: () => boolean) => Promise<void>;
}

/** A session on another computer, as this server lets it act here. */
export interface AwayCaller {
  mode: PermissionMode;
  hops: number;
  depth: number;
}

export interface AwayWork {
  /** Undefined when nothing from that computer may act here. */
  caller(id: string): AwayCaller | undefined;
  /** How many subagents of a session work on other computers now. */
  running(starter: string): number;
  /** The mode of a session here may have changed. */
  modeChanged(id: string): void;
}

export const quickMessage = Symbol("quick message");
const deferredDenial = Symbol("deferred denial");

interface TurnStart {
  pending?: Promise<Record<string, never>>;
}

type Notice = Extract<ItemContent, { kind: "notice" }>;

const requestClosed = () =>
  new MethodError(
    errorCode.requestClosed,
    "The request is no longer open: it was answered, dismissed or cancelled",
  );

const answerFirst = () =>
  new MethodError(errorCode.sessionBusy, "Answer the open request before switching.");

const answeredFiles = (closing: StoredClosing): string[] =>
  "answers" in closing
    ? closing.answers.flatMap(({ attachments }) => attachments?.map(({ id }) => id) ?? [])
    : [];

interface ModeChange {
  id: string;
  mode: PermissionMode | undefined;
  limit: PermissionMode;
  depth: number;
}

export const defaultModeNotOffered =
  "The agent does not offer your default permission level, or a stricter one. Choose a level for this session or automation, or change the default in Settings.";

/**
 * Every change to a session is one transaction, and the directory changes after it committed.
 * What a transaction wrote to a timeline reaches the timeline's subscribers after the commit and
 * before the directory changes, so a client that follows both sees a turn's last items before
 * the state that ends it.
 */
export class Sessions implements ToolSessions {
  readonly folderApprovals: FolderApprovals;
  readonly pages: Pages;
  readonly builds: Builds;
  readonly proofs: Proofs;
  readonly #points: PointStore;
  readonly #cutOff: CutOffStore;
  readonly #starterTurns: StarterTurns;
  #goOnTimer: unknown;
  #waitingDrains = new Map<Live, { timer: unknown; ms: number; version: number }>();
  /** The holds that show the sessions as working until they go on after a restart. */
  #goOnHolds = new Map<string, Live["hold"]>();
  readonly usage: UsageHistory;
  #waiting = new Set<(id: string) => void>();
  #childWaits = new Map<string, number>();
  #starts = new Map<string, number[]>();
  #failures = new Map<string, number>();
  #starting = new Set<ChildStart>();
  #parentsWithRemoteSubagents = new Set<string>();
  #stopping = new Set<string>();
  /** Those of them that the pause of their project or a restart of its coordinator stops. */
  #pausing = new Set<string>();
  /** The sessions whose turn the last restart ended. */
  #interrupted = new Set<string>();
  #removing = new Set<string>();

  #depth(record: SessionRecord) {
    let depth = 0;
    while (record.startedBy && depth < 8) {
      if (readAwaySession(record.startedBy)) return depth + 1 + (record.awayDepth ?? 0);
      record = this.#get(record.startedBy).record;
      depth++;
    }
    return depth;
  }

  #limit(name: keyof typeof defaultSubagentSettings) {
    return this.#options.subagentSettings?.()[name] ?? defaultSubagentSettings[name];
  }

  #place(parent: string, child?: string, own?: ChildStart) {
    const limit = this.#limit("subagentsRunning");
    let count = this.#options.away?.running(parent) ?? 0;
    for (const live of this.#sessions.values()) {
      if (live.record.parent === parent && live.record.id !== child && (live.turn || live.hold))
        count++;
    }
    for (const start of this.#starting) {
      if (start === own || start.parent !== parent || (child && start.child === child)) continue;
      const live = start.child && this.#find(start.child);
      if (!live || (!live.turn && !live.hold)) count++;
    }
    if (count >= limit)
      throw new ActionError(
        errorCode.limitReached,
        `This session already has ${limit} subagents running (setting subagentsRunning). Wait for one to finish or stop one.`,
      );
  }

  #reserveChild(parent: string, signal: AbortSignal) {
    const start: ChildStart = { parent };
    const check = () => {
      if (start.stopped || this.#stopping.has(parent))
        throw new ActionError("busy", "The session is being stopped");
      this.#refuseClaim(parent);
      const live = this.#get(parent);
      this.#parentMode(live);
      if (live.record.archivedAt !== null)
        throw new ActionError(errorCode.sessionArchived, "The session is archived");
      const depth = this.#limit("subagentDepth");
      if (this.#depth(live.record) >= depth)
        throw new ActionError(
          errorCode.limitReached,
          `Subagents may nest only ${depth} levels deep (setting subagentDepth).`,
        );
      const failures = this.#limit("subagentFailures");
      if ((this.#failures.get(parent) ?? 0) >= failures)
        throw new ActionError(
          errorCode.limitReached,
          `This session has had ${failures} failed starts in a row (setting subagentFailures). A person must write to continue.`,
        );
      this.#place(parent, start.child, start);
    };
    check();
    this.#starting.add(start);
    this.#showWork(this.#find(parent));
    this.onStandingChanged?.(parent);
    const release = () => {
      this.#endStart(start);
      signal.removeEventListener("abort", release);
    };
    signal.addEventListener("abort", release, { once: true });
    return { start, check, release, failed: () => this.#failedStart(parent) };
  }

  #failedStart(parent: string) {
    this.#failures.set(parent, (this.#failures.get(parent) ?? 0) + 1);
  }

  #lateSwitches = {
    mode: new WeakMap<AdapterSession, number>(),
    model: new WeakMap<AdapterSession, number>(),
  };

  #mode(live: Live) {
    if (live.switching.has("mode") || (live.adapter && this.#lateSwitches.mode.has(live.adapter)))
      throw new ActionError(errorCode.sessionBusy, "The permission mode is changing");
    return live.record.mode;
  }

  #awayCaller(id: string): AwayCaller | undefined {
    if (!readAwaySession(id)) return undefined;
    const caller = this.#options.away?.caller(id);
    if (caller) return caller;
    throw new ActionError(errorCode.notAllowed, "That computer may not use this one any more");
  }

  /** Whether another computer has a say in what the session does now. */
  #isGuidedFromAway(id: string): boolean {
    let live = this.#find(id);
    for (let depth = 0; live && depth <= 8; depth++) {
      const { startedBy } = live.record;
      if (live.record.guidedFromAway || (startedBy && readAwaySession(startedBy))) return true;
      live = startedBy ? this.#find(startedBy) : undefined;
    }
    return false;
  }

  #guides(origin: string | undefined): boolean {
    if (origin === undefined) return false;
    const away = readAwaySession(origin);
    return away ? away.role === "from" : this.#isGuidedFromAway(origin);
  }

  /** Only a message of the person ends it. */
  #staysGuided({ record }: Live, input: TurnInput): boolean {
    if (input.kind !== "message") return !!record.guidedFromAway;
    if (input.origin) return !!record.guidedFromAway || this.#guides(input.origin.session);
    return !!input.automatic && !!record.guidedFromAway;
  }

  #ceiling(caller: string, mode: PermissionMode, original?: PermissionMode) {
    this.#refuseClaim(caller);
    const current = this.#awayCaller(caller)?.mode ?? this.#mode(this.#get(caller));
    const ceiling = original && higher(current, original) ? original : current;
    if (higher(mode, ceiling))
      throw new ActionError(
        errorCode.notAllowed,
        "This session has a higher permission mode than yours",
      );
    return ceiling;
  }

  #message(
    caller: string,
    mode: PermissionMode,
    original?: PermissionMode,
    isPersonsWish: boolean = false,
  ) {
    const ceiling = this.#ceiling(caller, mode, original);
    const before = isPersonsWish ? 0 : (this.#awayCaller(caller) ?? this.#get(caller)).hops;
    const hops = before + 1;
    if (hops > 8)
      throw new SessionLimitError(
        errorCode.limitReached,
        "This chain of sessions writing to each other has reached 8 messages with no person in it. A person must write to continue it.",
      );
    return { session: caller, ceiling, hops };
  }

  #forwarded(caller: string, text: string, limit: number) {
    const clean = readAwaySession(caller) ? text : this.#get(caller).secrets.scrub(text);
    if (characters(clean) > limit)
      throw new ActionError(
        "invalid_input",
        `The text exceeds ${limit} characters after secrets are removed`,
      );
    return clean;
  }

  conversation() {
    return {
      clock: this.#clock,
      modes: this.#options.modes,
      adapter: (agent: string) => this.adapter(agent),
      starts: this.#starts,
      depth: (id: string) => this.#depth(this.#get(id).record),
      hops: (id: string) => this.#get(id).hops,
      reportsBack: (caller: string, id: string) => this.#reportsBack(caller, id),
      starterTurn: (id: string) => this.#starterTurn(id),
      isHere: (id: string) => this.#store.session(id) !== undefined,
      isGuidedFromAway: (id: string) => this.#isGuidedFromAway(id),
      isFromForge: (id: string) => this.#store.hasForgeItem(id),
      listWorktrees: (project: string, before?: ArchivedPlace) =>
        this.#store.listWorktrees(project, before),
      proposeMove: (
        session: string,
        reason: string,
        computer: string | undefined,
        signal: AbortSignal,
      ) => {
        activeSender({ [sender]: { session, signal } });
        const live = this.#get(session);
        if (!live.turn || live.turn.stop || this.#closed || this.#proposals.has(session))
          throw changeInProgress();
        const refusal = this.moveRefusal(session);
        if (refusal && refusal.reason !== "turn")
          throw new ActionError(errorCode.notAllowed, refusal.message);
        const proposal = moveProposalSchema.safeParse({
          id: randomUUID(),
          reason,
          computer,
          state: "offered",
        });
        if (!proposal.success)
          throw new ActionError("invalid_input", "Give a reason up to 500 characters");
        this.#proposals.set(session, proposal.data);
        this.#put(live);
        return { pending: true };
      },
      requestMove: (
        params: ParsedParams<"sessions.moveToWorktree">,
        signal: AbortSignal,
        started: number,
      ) => this.#requestMove(params, signal, started),
      children: (id: string, before?: ArchivedPlace) => this.#store.children(id, before),
      reserveChild: (id: string, signal: AbortSignal) => this.#reserveChild(id, signal),
      forwarded: (caller: string, text: string, limit = maxForwardedMessageLength) =>
        this.#forwarded(caller, text, limit),
      checkMode: (caller: string, target: string) =>
        this.#ceiling(caller, this.#mode(this.#get(target))),
      checkMessage: (
        caller: string,
        target: { mode: PermissionMode } | { session: string },
        original?: PermissionMode,
        isPersonsWish?: boolean,
      ) =>
        this.#message(
          caller,
          "mode" in target ? target.mode : this.#deliveryMode(this.#get(target.session)),
          original,
          isPersonsWish,
        ),
      worktree: (caller: string) => {
        const tree = this.#owner(caller).record.worktree;
        return tree?.state === "ready" ? tree.folder : undefined;
      },
      waiting: this.#waiting,
      waitForChildren: (caller: string, ids: string[]) => this.#waitForChildren(caller, ids),
      fail: this.#escalate,
      session: (id: string) => {
        const live = this.#get(id);
        return { id, data: this.#data(live), mode: live.record.mode };
      },
      active: () =>
        Array.from(this.#sessions, ([id, live]) => ({ id, data: this.#data(live) })).sort(
          (a, b) => b.data.lastActivity - a.data.lastActivity,
        ),
      scrub: (id: string, text: string, options?: ScrubOptions) =>
        this.#find(id)?.secrets.scrub(text, options) ?? text,
      mcpTrusted: (id: string, project: string) =>
        this.#get(id).record.project === project && this.isTrusted(project, id),
      askForMcpKey: (
        id: string,
        details: Extract<RequestDetails, { kind: "secret" }>,
        signal: AbortSignal,
        save: NonNullable<SecretRequest["saveMcp"]>,
      ) => this.#waitForSecret(id, details, signal, save),
      browserTurn: (id: string) => {
        const live = this.#get(id);
        const turn = live.turn;
        if (!turn || turn.stop || this.#closed || this.#stopping.has(id)) return;
        turn.browserActions ??= new AbortController();
        return {
          signal: turn.browserActions.signal,
          containsSecret: (value: string) => live.secrets.contains(value),
        };
      },
      heldTail: (id: string, text: string) => this.#find(id)?.secrets.heldTail(text) ?? 0,
      lastMessage: (id: string) => this.#store.lastAgentMessage(id),
      openQuestions: (id: string) => this.#openQuestions(id),
      fetch: (session: string, before: number | undefined) => this.fetch({ session, before }),
      archived: (query: string, before: ArchivedPlace | undefined) =>
        this.archivedPage({ query, before }),
      matches: (title: string, project: string, query: string) =>
        matchesWords({ record: { title }, projectName: project }, queryWords(query)),
    };
  }

  #options: SessionsOptions;
  #store: SessionStore;
  #shortenPaths: (text: string) => string;
  #restingLines: RestingLines;
  #titles: TitleQueue;
  readonly #writers: TextWriters;
  #clock: SessionClock;
  #messageSecrets: MessageSecrets;
  #findAdapter(id: string) {
    return this.#options.adapters.find((adapter) => adapter.id === id);
  }
  readonly #agentProcesses = new Map<
    number | ProgramTree,
    { session: string; mark: string | undefined; controlPort?: number }
  >();
  #sessions = new Map<string, Live>();
  #sideForks = new Set<{ agent: string; reference: string; done: Promise<void> }>();
  #heldArchived = new Map<string, Live>();
  #removed = new Map<string, RemovedEntries>();
  #archivedCount = 0;
  #wakeTimer: unknown;
  #continues: ContinueTimer;
  #schedules?: Schedules;

  get schedules() {
    return this.#schedules;
  }

  useSchedules(schedules: Schedules) {
    this.#schedules = schedules;
    this.#continues.schedules = schedules;
    schedules.load(() => this.#continues.schedule());
  }

  scrubCheck(id: string, text: string, cut = false, options?: ScrubOptions) {
    const secrets = this.#find(id)?.secrets;
    if (!secrets) return text;
    const clean = secrets.scrub(text, options);
    return cut ? clean.slice(0, clean.length - secrets.heldTail(clean)) : clean;
  }

  #reported = new Map<string, { agent: string; options: AcpOptions }>();
  acpState(session: string, agent: string) {
    const row = this.#options.db
      .prepare("SELECT choices FROM session_acp_choices WHERE session=? AND agent=?")
      .get(session, agent);
    const choices = row ? acpOptionsSchema.parse(JSON.parse(String(row.choices))) : [];
    const live = this.#reported.get(session);
    return {
      choices,
      options: live?.agent === agent ? live.options : undefined,
      commands: this.#commands.get(session),
    };
  }
  #saveAcp(session: string, agent: string, choices: AcpSelection) {
    this.#options.db
      .prepare("INSERT OR REPLACE INTO session_acp_choices(session,agent,choices) VALUES (?,?,?)")
      .run(session, agent, JSON.stringify(choices));
  }
  scheduleTarget(id: string) {
    const record = this.#store.session(id);
    if (!record) throw new MethodError(errorCode.notFound, "No such session");
    return record;
  }

  canRunWorktreeSetup(source: SentBy[typeof sender]) {
    try {
      this.#ceiling(source.session, "full-access", source.ceiling);
      if (readAwaySession(source.session)) return true;
      const limit = this.#turnCeiling(this.#get(source.session));
      return !limit || limit === "full-access";
    } catch (error) {
      if (error instanceof MethodError) return false;
      throw error;
    }
  }

  creatorMode(id: string) {
    this.scheduleTarget(id);
    return this.#mode(this.#get(id));
  }
  #closed = false;
  #queuedEverywhere = 0;
  #commands = new SessionCommands((id) => {
    const live = this.#sessions.get(id);
    return live !== undefined && (live.adapter !== undefined || live.opening !== undefined);
  });
  #escalated = new WeakSet<object>();
  #reserved = 0;
  #restoredSetup = new Map<string, () => void>();
  #removals = new Map<string, { done: Promise<void>; terminals: "close" | "preserve" }>();
  #cleaningCaches = new Set<string>();
  #worktreeWork = new Map<string, Promise<unknown>>();
  #presence: Pick<WorktreePresence, "present">;

  constructor(options: SessionsOptions) {
    this.#options = options;
    this.#store = new SessionStore(options.db);
    options.db.exec(
      "CREATE TABLE IF NOT EXISTS session_acp_choices(session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, agent TEXT NOT NULL, choices TEXT NOT NULL, PRIMARY KEY(session,agent)) STRICT",
    );
    this.#points = new PointStore(options.db);
    this.#cutOff = new CutOffStore(options.db);
    this.#starterTurns = new StarterTurns(options.db);
    this.#shortenPaths = pathShortener(options.pages.dataDir);
    this.#restingLines = new RestingLines(options.db, this.#shortenPaths);
    this.#clock = options.clock ?? systemSessionClock;
    this.folderApprovals = new FolderApprovals(options.db, () => this.#clock.now());
    this.#messageSecrets = new MessageSecrets(
      options.pages.dataDir,
      options.pages.uid,
      this.#clock,
    );
    this.#continues = new ContinueTimer(
      options.db,
      this.#clock,
      (id, at) => this.#continue(id, at),
      this.#escalate,
    );
    this.#titles = new TitleQueue({
      autoRefresh: options.autoRefresh,
      clock: this.#clock,
      dataDir: options.pages.dataDir,
      environment: options.environment,
      variables: options.variables,
      processes: options.processes,
      log: options.log,
      fail: this.#escalate,
      apply: (session, title) => {
        const live = this.#lookup(session);
        if (!live || this.#claims.get(session)?.computer) return;
        if (live.record.titleByUser) {
          options.log(
            `Dropped the agent's title for session ${session} because the user renamed it`,
          );
        } else if (live.record.title !== title) {
          this.#change(live, { title });
        }
      },
    });
    this.usage = new UsageHistory(options.db, this.#clock, options.fail);
    const kept = {
      ...options.pages,
      store: this.#store,
      timeline: (id: string) => this.#get(id).timeline,
      clock: this.#clock,
      log: options.log,
      fail: options.fail,
    };
    this.pages = new Pages(kept);
    this.builds = new Builds(kept);
    this.proofs = new Proofs({
      ...kept,
      findPage: (session, page) => this.findPage(session, page),
    });

    this.#writers = new TextWriters(options, {
      titles: this.#titles,
      adapter: (id) => this.#findAdapter(id),
      live: (id) => this.#get(id),
      firstRequest: (id) => this.#store.firstRequest(id),
      secrets: () =>
        [...this.#sessions.values(), ...this.#heldArchived.values()].map((live) => live.secrets),
      now: () => this.#clock.now(),
    });
    this.#presence =
      options.presence ?? new WorktreePresence({ clock: this.#clock, log: options.log });
  }

  /** The number of sessions that are not archived. */
  get size(): number {
    return this.#sessions.size;
  }

  /** The number of sessions held in memory, archived or not. */
  get held(): number {
    return this.#sessions.size + this.#heldArchived.size;
  }

  /**
   * Cancels outstanding requests and marks unfinished turns as interrupted, each session in its
   * own transaction. `goOnAfterRestart` lets those go on that may.
   */
  recover(): void {
    const { db } = this.#options;
    if (db instanceof PatientDatabase)
      db.recoverStops(maxSessions, (ids, receipts) => this.#recover(ids, receipts), maxQueued);
    else this.#recover(new Set(), new Set());
  }

  #recover(stops: Set<string>, receipts: Set<string>): void {
    this.#cutOff.load();
    for (const id of stops) {
      this.#cutOff.recoverStop(id);
      this.#store.clearDelay(id);
    }
    for (const { id: sessionId } of this.#store.interrupted()) {
      const record = this.#store.session(sessionId)!;
      const now = this.#clock.now();
      const cancelled: { id: string; kind: string }[] = [];
      const compactions: string[] = [];
      let returned: string[] = [];
      const recovery = record.state === "needs-you" && this.#cutOff.recovery(record.id);
      const resting = recovery && "resting" in recovery && recovery.resting;
      inTransaction(this.#options.db, () => {
        let seq = record.seq;
        for (const item of this.#store.openItems(record.id)) {
          const closedItem = closeStored(item, ++seq);
          this.#store.updateItem(record.id, closedItem.item);
          if (closedItem.request) cancelled.push(closedItem.request);
          if (closedItem.compaction) compactions.push(closedItem.compaction);
        }
        if (resting) {
          this.#store.updateSession({ ...record, state: resting, seq });
          this.#cutOff.clearRecovery(record.id);
          return;
        }
        this.usage.settle(record.id, now);
        this.#store.endWorktreeTurn(record, now);
        const rev = ++seq;
        const id = randomUUID();
        const turnEnd = fitContent({ kind: "turn-end", outcome: "interrupted" }).content;
        const body = JSON.stringify({ id, seq: rev, rev, time: now, ...turnEnd });
        this.#store.insertItem(record.id, { seq: rev, id, rev, open: false, body });
        const stopped: SessionRecord = {
          ...record,
          state: "stopped",
          seq,
          unread: afterActivity(record.unread, seq),
          snoozedUntil: null,
        };
        this.#store.updateSession(stopped);
        if (record.wentBack)
          this.#points.setWentBack(record.id, { ...record.wentBack, sent: false });
        const canGoOn = record.reference !== undefined || !!this.#lastTurn(record.id).message;
        const stopping = stops.has(record.id) || this.#cutOff.isStopping(record.id);
        const isManual = compactions.includes("manual");
        const compacted = this.#cutOff.recoverCompaction(record, { isManual, stopping });
        if (!stopping) this.#interrupted.add(record.id);
        if (canGoOn && !compacted) this.#cutOff.setTurn(record.id, stopping ? "told" : "goes-on");
        const starter =
          this.#starterTurns.owner(record.id) === "runs" ? this.#starterOf(record) : undefined;
        const isAway = starter !== undefined && readAwaySession(starter) !== undefined;
        if (isAway && !this.#goesOn(stopped))
          this.#starterTurns.ends(record.id, { turn: seq, state: "stopped" });
        const hearer = record.parent ?? (isAway ? undefined : starter);
        if (hearer && !this.#goesOn(stopped)) {
          const parent = this.#store.session(hearer)!;
          const title = oneLine(record.title, subagentLimits.name);
          const reporter = record.parent ? "subagent" : "session";
          const hears = parent.state === "done" || this.#cutOff.left(parent.id)?.turn !== undefined;
          if (
            !stopping &&
            hears &&
            !parent.parent &&
            parent.archivedAt === null &&
            !stops.has(parent.id)
          )
            this.#cutOff.addChild(parent.id, record.id, title, reporter);
          else
            this.#recoverNotice(parent, interruptedWords({ reporter, title, id: record.id }), now);
          if (starter) this.#starterTurns.ends(record.id);
        }
        if (receipts.size) {
          for (const entry of this.#store.queue(record.id)) {
            if (receipts.has(record.id + ":" + entry.id))
              this.#store.holdEntry(record.id, entry.id);
          }
        }
        returned = this.#store.steersToFront(record.id);
      });
      for (const request of cancelled) {
        this.#logClosed(record.id, request.id, request.kind, "cancelled");
      }
      for (const trigger of compactions) this.#logCompaction(record.id, trigger, "cancelled");
      if (resting) continue;
      this.#options.log(`Recorded the turn of session ${record.id} as interrupted`);
      this.#logReturned(record.id, returned);
    }
    for (const record of this.#store.sessionsWithOpenSubagents()) {
      inTransaction(this.#options.db, () => {
        let seq = record.seq;
        for (const item of this.#store.openItems(record.id)) {
          if (this.#store.itemKind(record.id, item.id) === "subagent") {
            this.#store.updateItem(record.id, closeStored(item, ++seq).item);
          }
        }
        this.#store.updateSession({ ...record, seq });
      });
    }
    for (const report of this.#store.pendingReports()) {
      inTransaction(this.#options.db, () => {
        this.#recoverNotice(this.#store.session(report.parent)!, report.notice, this.#clock.now());
        this.#store.finishReport(report.id);
      });
      this.#options.log(`Recorded a pending result in session ${report.parent} after restart`);
    }
  }

  #recoverNotice(parent: SessionRecord, text: string, now: number) {
    const id = randomUUID();
    const seq = parent.seq + 1;
    this.#store.insertItem(parent.id, {
      id,
      seq,
      rev: seq,
      open: false,
      body: JSON.stringify({ id, seq, rev: seq, time: now, kind: "notice", text }),
    });
    this.#store.updateSession({ ...parent, seq });
  }

  /**
   * Wakes, in one transaction, every snoozed session whose time passed while the server was not
   * running, then reads every stored session that is not archived and puts each in the directory,
   * in the order they started.
   */
  load(parentsWithRemoteSubagents: readonly string[] = []): void {
    this.#parentsWithRemoteSubagents = new Set(parentsWithRemoteSubagents);
    inTransaction(this.#options.db, () => this.#points.recoverCopies());
    const now = this.#clock.now();
    const due = this.#store.snoozesDue(now);
    if (due.length > 0) {
      inTransaction(this.#options.db, () => {
        for (const id of due) {
          this.#saveWake(this.#store.session(id)!, now, "timer");
        }
      });
      for (const id of due) this.#logWoken(id);
    }
    for (const record of this.#store.sessions()) {
      const live = this.#live(record);
      live.queue = this.#store.queue(record.id);
      this.#sessions.set(record.id, live);
      this.#put(live);
    }
    this.#queuedEverywhere = this.#store.queuedCount();
    this.#archivedCount = this.#store.archivedCount();
    const { limit } = this.#options;
    if (this.#sessions.size > limit) {
      this.#options.log(
        `The server holds ${this.#sessions.size} sessions that are not archived, more than its most of ${limit}: no session can be started or unarchived until some are archived`,
      );
    }
    this.#scheduleWake();
    this.#continues.schedule();
  }

  #refuseProjectRemoval(project: string): void {
    if (this.#removing.has(project))
      throw new MethodError(errorCode.sessionBusy, "The folder is being removed");
  }

  checkProject(id: string) {
    const project = this.#options.projects.get(id);
    if (!project) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    this.#refuseProjectRemoval(id);
    return project;
  }

  copilotAgents(project: string, folder: string, session?: string) {
    const { db, copilotHome } = this.#options;
    if (!copilotHome)
      throw new MethodError(errorCode.invalidParams, "Choose a folder for this Copilot agent.");
    const current = this.checkProject(project);
    const id = session ? this.#store.session(session)?.copilotAgent : undefined;
    const prefix = previousFolderKey(project, "");
    const previousFolders = id
      ? db
          .prepare("SELECT name FROM settings WHERE name GLOB ?")
          .all(prefix + "*")
          .map((row) => String(row.name).slice(prefix.length))
      : [];
    if (id && folder !== current.path) previousFolders.push(current.path);
    return discoverCopilot(
      copilotHome,
      project,
      folder,
      current.trust === "trusted",
      id ? { id, previousFolders } : undefined,
    );
  }

  #checkAgent(target: { project: string; agent: string }, use: "choice" | "message"): void {
    const reason = this.#options.agentBlock?.(target, use);
    if (reason) throw new ActionError(errorCode.agentUnavailable, reason);
  }

  checkStart(
    params: ParsedParams<"sessions.start">,
    withoutFolder = false,
  ): {
    adapter: AgentAdapter;
    mode: PermissionMode;
  } {
    const project = withoutFolder
      ? this.#options.projects.get(params.project)
      : this.checkProject(params.project);
    this.#checkAgent(params, "choice");
    const adapter = this.adapter(params.agent);
    if ((params.copilotAgent || params.contextTier) && adapter.id !== "copilot")
      throw new MethodError(errorCode.invalidParams, "Choose Copilot to use these options.");
    if (params.contextTier && !params.model)
      throw new MethodError(errorCode.invalidParams, "Choose a model for this context window.");
    if (params.copilotAgent) {
      if (!project)
        throw new MethodError(errorCode.invalidParams, "Choose a folder for this Copilot agent.");
      this.copilotAgents(params.project, project.path).resolve(params.copilotAgent);
    }
    if (params.ultracode !== undefined && adapter.id !== "claudecode")
      throw new MethodError(errorCode.invalidParams, "Ultracode requires Claude Code");
    if (
      params.fast &&
      ((adapter.id !== "codex" && adapter.id !== "claudecode" && adapter.id !== "pi") ||
        !params.model)
    )
      throw new MethodError(
        errorCode.invalidParams,
        "Fast mode needs a supported Codex, Claude Code or Pi model",
      );
    if (params.thinkingLevel !== undefined && params.model === undefined) {
      throw new MethodError(errorCode.invalidParams, "A thinking level needs a model");
    }
    if (params.model !== undefined) this.#checkModels(adapter);
    const schedule = scheduled(params);
    if (schedule && project && !params.worktree && this.#movingSource(project.path))
      throw new DeliveryBlockedByMove();
    const mode =
      schedule?.mode?.() ?? this.#startMode(params.agent, params.mode, project?.choices?.startMode);
    this.#checkCap();
    return { adapter, mode };
  }

  /**
   * Starts a session in a project with an agent. It starts no process. Given `worktree`, whose
   * record a start wrote as `creating`, the session runs in that worktree, and the record becomes
   * `ready` in the transaction that inserts the session.
   */
  start(
    params: ParsedParams<"sessions.start"> & { comparison?: { id: string; position: number } },
    worktree?: SessionWorktree,
    history?: CliConversation,
  ): Result<"sessions.start"> {
    const source = activeSender(params);
    const { adapter, mode } = this.checkStart(params);
    let copilotAgent = params.copilotAgent;
    if (copilotAgent && worktree) {
      const project = this.checkProject(params.project);
      copilotAgent = this.copilotAgents(params.project, project.path).forWorktree(
        copilotAgent,
        worktree.sessionFolder,
      );
    }
    if (source) this.#message(source.session, mode, undefined, source.isPersonsWish);
    const schedule = scheduled(params);
    const now = this.#clock.now();
    const record: SessionRecord = {
      id: randomUUID(),
      project: params.project,
      startedBy: source?.session ?? null,
      ...(source && { awayDepth: this.#awayCaller(source.session)?.depth }),
      schedule: schedule?.id,
      parent: source?.childStart?.parent ?? null,
      agent: params.agent,
      ...(params.comparison && {
        comparison: { id: params.comparison.id, agent: params.agent, model: params.model! },
      }),
      title: history?.title ?? "",
      state: history ? "done" : "idle",
      created: now,
      lastActivity: now,
      seq: 0,
      reference: history?.reference,
      mode,
      queueVersion: 0,
      ...(params.contextTier && { contextTier: params.contextTier }),
      ...(copilotAgent && { copilotAgent }),
      ...(params.ultracode && { ultracode: true }),
      ...(params.fast && { fast: true }),
      model: params.model ?? null,
      thinkingLevel: params.thinkingLevel ?? null,
      context: null,
      titleByUser: false,
      unread: null,
      pinnedAt: null,
      continueAt: null,
      continueCount: 0,
      snoozedUntil: null,
      archivedAt: null,
      pullRequest: null,
      worktree: worktree === undefined ? null : { ...worktree, state: "ready" },
    };
    const items = history?.items ?? [];
    for (const item of items) {
      const images = item[cliImages];
      if (item.kind !== "user" || !images) continue;
      const files = this.#options.attachments.importImages(images.map((image) => image.data));
      if (!files.length) continue;
      item.attachments = files.map((file) => file.attachment);
      const lines = item.text.split("\n");
      for (const { index } of files) {
        const line = lines.length - 1 - images[index]!.linesAfter;
        if (lines[line] === "Image") lines.splice(line, 1);
      }
      item.text = lines.join("\n");
    }
    inDurableTransaction(this.#options.db, () => {
      this.#store.insertSession(record);
      if (params.comparison)
        this.#options.db
          .prepare("UPDATE model_comparisons SET session=? WHERE batch=? AND position=?")
          .run(record.id, params.comparison.id, params.comparison.position);
      if (history) {
        this.usage.takeOver(record.agent, history.reference, record.created);
        if (adapter.usesInheritedModel) this.#store.inheritModel(record.id, history.reference);
        this.#store.setReference(record.id, history.reference);
        for (const item of items) {
          if (item.kind === "user" && item.attachments)
            this.#options.attachments.send(
              item.attachments.map((file) => file.id),
              now,
            );
          const id = randomUUID();
          const seq = ++record.seq;
          this.#store.insertItem(record.id, {
            id,
            seq,
            rev: seq,
            open: false,
            body: JSON.stringify({ id, seq, rev: seq, ...item }),
          });
        }
        this.#store.updateSession(record);
      }
      if (params.from) this.#store.setForgeItem(record.id, params.from, now);
      if (params.acpOptions) this.#saveAcp(record.id, record.agent, params.acpOptions);
      schedule?.created(record.id);
      if (worktree !== undefined) this.#store.attachWorktree(record.id, worktree.id);
      linkOf(params)?.created(record.id);
    });
    if (source?.childStart) source.childStart.child = record.id;
    source?.started?.(record.id);
    const live = this.#live(record);
    this.#sessions.set(record.id, live);
    this.#put(live);
    this.#options.log(
      `Started the session ${record.id} in the project ${record.project} with the agent ${record.agent}`,
    );
    if (params.from) this.onStartedFrom?.(record.id);
    return { session: session(record, undefined, 0) };
  }

  async stopSubagent({
    session,
    item,
  }: ParsedParams<"sessions.stopSubagent">): Promise<Result<"sessions.stopSubagent">> {
    this.checkComputerMove(session);
    const live = this.#get(session);
    if (this.#store.itemKind(session, item) !== "subagent") {
      throw new MethodError(errorCode.notFound, "No such subagent in this session");
    }
    const child = this.#store.runChild(session, item);
    if (child) {
      const running = this.#sessions.get(child);
      if (running?.record.parent !== session || running.turn?.run?.id !== item)
        throw new MethodError(errorCode.invalidParams, "The subagent is no longer running");
      if (this.#stopping.has(child))
        throw new MethodError(errorCode.sessionBusy, "The subagent is already being stopped");
      return this.stop({ session: child });
    }
    if (!this.adapter(live.record.agent).capabilities.stopSubagent) {
      throw new MethodError(errorCode.unsupported, "This agent cannot stop a subagent");
    }
    const key = live.timeline.runningSubagent(item);
    const adapter = live.adapter;
    if (key === undefined || !adapter) {
      throw new MethodError(errorCode.invalidParams, "The subagent is no longer running");
    }
    if (live.stoppingSubagents.has(key)) {
      throw new MethodError(errorCode.sessionBusy, "The subagent is already being stopped");
    }
    const unavailable = new MethodError(
      errorCode.agentUnavailable,
      "The agent could not stop the subagent",
    );
    if (!adapter.stopSubagent) throw unavailable;
    const background = live.background.running.find((entry) => entry.item === item);
    const deadline = this.#deadline();
    let cancel!: () => void;
    const closed = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    live.stoppingSubagents.set(key, cancel);
    try {
      const result = await Promise.race([deadline.expired, closed, adapter.stopSubagent(key)]);
      if (result === "timed-out")
        throw new MethodError(
          errorCode.timedOut,
          "The agent did not confirm the stop within 10 seconds",
        );
      if (!result || live.adapter !== adapter) throw unavailable;
      if (result.outcome === "failed") {
        const text = live.secrets.scrub(result.text).replace(/\p{Cc}/gu, " ");
        throw new MethodError(errorCode.agentUnavailable, cutString(text, maxAgentTextLength));
      }
      if (background) this.#confirmBackgroundStop(live, background.id);
      return {};
    } finally {
      deadline.cancel();
      if (live.stoppingSubagents.get(key) === cancel) live.stoppingSubagents.delete(key);
    }
  }

  *agentOwners(): Iterable<[number | string, string]> {
    for (const [owner, { session, mark }] of this.#agentProcesses) {
      if (typeof owner !== "number") {
        for (const member of owner.members()) yield [member.pid, session];
        continue;
      }
      yield [owner, session];
      if (mark) yield [agentVariable + "=" + mark, session];
    }
  }

  agentControlsPort(port: number) {
    for (const agent of this.#agentProcesses.values()) if (agent.controlPort === port) return true;
    return false;
  }

  processesFor(session: string, started?: (pid: number) => void): AgentProcessRecorder {
    const recorder = this.#options.processes;
    return {
      add: (pid, mark, tree) => {
        recorder.add(pid, mark, tree);
        const owner = tree?.windows ? tree : pid;
        this.#agentProcesses.set(owner, { session, mark });
        try {
          if (mark) this.#options.agentLaunched?.(session, pid, mark);
          started?.(pid);
        } catch (error) {
          this.#agentProcesses.delete(owner);
          recorder.remove(pid, tree);
          throw error;
        }
      },
      controlPort: (pid, port) => {
        for (const [owner, agent] of this.#agentProcesses) {
          if (
            agent.session === session &&
            (typeof owner === "number" ? owner : owner.child.pid) === pid
          )
            agent.controlPort = port;
        }
      },
      remove: (pid, tree) => {
        this.#agentProcesses.delete(tree?.windows ? tree : pid);
        recorder.remove(pid, tree);
      },
    };
  }

  /** The commands that a session's agent runs in the background, and the agent's process. */
  backgroundCommands(session: string) {
    const live = this.#find(session);
    if (!live?.adapter || live.agentProcess === undefined) return undefined;
    const commands = live.background.running.filter(({ kind }) => kind === "command");
    return { agent: live.agentProcess, commands };
  }

  async stopBackground({
    session,
    id,
  }: ParsedParams<"sessions.stopBackground">): Promise<Result<"sessions.stopBackground">> {
    this.checkComputerMove(session);
    const live = this.#get(session);
    const entry = live.background.runningEntry(id);
    const { adapter } = live;
    if (!entry || !adapter) throw new MethodError(errorCode.invalidParams, "It no longer runs");
    if (!entry.canStop || !adapter.stopBackground)
      throw new MethodError(errorCode.unsupported, "This agent cannot stop it alone");
    const deadline = this.#deadline();
    try {
      const result = await Promise.race([deadline.expired, adapter.stopBackground(entry.key)]);
      if (result === "timed-out")
        throw new MethodError(
          errorCode.timedOut,
          "The agent did not confirm the stop within 10 seconds",
        );
      if (result.outcome === "failed" && live.background.runningEntry(id) !== undefined) {
        const text = live.secrets.scrub(result.text).replace(/\p{Cc}/gu, " ");
        throw new MethodError(errorCode.agentUnavailable, cutString(text, maxAgentTextLength));
      }
      if (result.outcome === "stopped") this.#confirmBackgroundStop(live, id);
      return {};
    } finally {
      deadline.cancel();
    }
  }

  /**
   * Switches a session's mode to one its agent offers. With an adapter session open, the adapter
   * switches its agent first. The 10-second deadline includes opening the adapter session.
   * A process replacement waits for the turn and uses its own opening deadline. With none open,
   * the next open uses the mode stored at once. A refusal narrows the agent's modes. A switch
   * that failed, or that resolves after its adapter session closed, stores and narrows nothing and
   * fails with `agent_unavailable`. A switch that outlasts the 10 seconds and then succeeds closes
   * its adapter session, so that the agent never runs in a mode the server did not store. One
   * switch of a session runs at a time.
   */
  async setMode(params: ParsedParams<"sessions.setMode">): Promise<Result<"sessions.setMode">> {
    this.#refuseClaim(params.session);
    const live = this.#get(params.session);
    const { agent } = live.record;
    const ceiling = this.#parentMode(live);
    if (ceiling && higher(params.mode, ceiling))
      throw new MethodError(
        errorCode.invalidParams,
        "A subagent cannot have a higher permission mode than the session that started it",
      );
    if (!this.#options.modes.offers(agent, params.mode))
      throw new MethodError(errorCode.modeUnavailable, modeNotOffered(agent, params.mode));
    if (this.#stopping.has(params.session))
      throw new MethodError(errorCode.sessionBusy, "The session is being stopped");
    this.#claimSwitch(live, "mode");
    try {
      const changes = this.#modeChanges(live, params.mode);
      if (changes.length) await this.#applyModes(changes);
      await this.#switchMode(live, params.mode);
      return {};
    } finally {
      live.switching.delete("mode");
      this.#trimArchived();
    }
  }

  #modeChanges(live: Live, target: PermissionMode) {
    if (!higher(live.record.mode, target)) return [];
    const ceilings = new Map([[live.record.id, target]]);
    const changes = [];
    for (const id of this.#store.descendants(live.record.id)) {
      if (this.#claims.has(id)) throw changeInProgress();
      const child = this.#get(id);
      const current = this.#mode(child);
      const parent = ceilings.get(child.record.parent!)!;
      const limit = higher(current, parent) ? parent : current;
      const mode = this.#allowedMode(child, limit);
      ceilings.set(id, mode ?? limit);
      if (mode !== current) changes.push({ id, mode, limit, depth: this.#depth(child.record) });
    }
    return changes;
  }

  async #applyModes(changes: ModeChange[]) {
    for (const { id, mode, limit } of changes.sort((a, b) => b.depth - a.depth)) {
      const child = this.#get(id);
      this.#claimSwitch(child, "mode");
      try {
        await this.#lowerOrStop(child, mode, limit);
      } finally {
        child.switching.delete("mode");
      }
    }
  }

  async #lowerOrStop(live: Live, mode: PermissionMode | undefined, limit: PermissionMode) {
    if (mode) {
      try {
        return await this.#switchMode(live, mode, true);
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
      }
    }
    this.#noChildMode(live);
    this.#endHold(live);
    void this.#closeWithLastItems(live);
    this.#settle(live, { kind: "stopped" });
    this.#storeMode(live, mode ?? limit);
  }

  /**
   * Lowers the sessions that a session of another computer started, or those of all, with their
   * subagents. It stops one that cannot be lowered. False when one was busy with another change.
   */
  async lowerStartedAway(starter: string | undefined, limit: PermissionMode): Promise<boolean> {
    if (this.#closed) return true;
    const lowerOne = async (id: string) => {
      try {
        const live = this.#get(id);
        this.#claimSwitch(live, "mode");
        try {
          const mode = this.#allowedMode(live, limit);
          const changes = this.#modeChanges(live, mode ?? limit);
          if (changes.length) await this.#applyModes(changes);
          await this.#lowerOrStop(live, mode, limit);
          return true;
        } finally {
          live.switching.delete("mode");
        }
      } catch (error) {
        if (!(error instanceof MethodError)) this.#escalate(error);
        return false;
      }
    };
    const lowered = await Promise.all(this.#store.startedAway(starter, limit).map(lowerOne));
    this.#trimArchived();
    return lowered.every(Boolean);
  }

  #switchMode(live: Live, mode: PermissionMode, loweringChild = false) {
    let notice: string | undefined;
    return this.#switch(live, {
      kind: "mode",
      value: mode,
      target: `the mode ${mode}`,
      run: async (adapter) => {
        const text = "The agent could not lower the subagent’s permission mode";
        try {
          const result = await adapter.setMode(mode);
          if (result.outcome === "switched") notice = result.notice;
          else if (loweringChild) return { outcome: result.outcome, text };
          return result;
        } catch (error) {
          if (!loweringChild) throw error;
          return { outcome: "failed", text };
        }
      },
      store: () => {
        this.#storeMode(live, mode);
        if (notice) this.#notice(live, notice);
      },
      refused: (text) => {
        this.#options.modes.narrow(live.record.agent, mode, text);
        return new MethodError(errorCode.modeUnavailable, text);
      },
    });
  }

  #parentMode(live: Live) {
    let ceiling: PermissionMode | undefined;
    for (let i = 0; live.record.parent && i < 8; i++) {
      live = this.#get(live.record.parent);
      const mode = this.#mode(live);
      if (!ceiling || higher(ceiling, mode)) ceiling = mode;
    }
    return ceiling;
  }

  #allowedMode(live: Live, ceiling: PermissionMode) {
    return chooseMode(
      this.#options.modes.offered(live.record.agent).map((offer) => offer.mode),
      ceiling,
    );
  }

  #noChildMode(live: Live) {
    this.#notice(
      live,
      live.record.parent
        ? "The agent could not use a permission mode at or below its parent’s. The subagent cannot run."
        : "The agent could not use a permission mode as low as this session may have now, so its work was stopped.",
    );
  }

  #turnCeiling(live: Live) {
    const parent = this.#parentMode(live);
    const project = this.#options.workerCeiling?.(live.record.id);
    const limit = parent && (!project || higher(project, parent)) ? parent : project;
    if (!limit) return undefined;
    return higher(live.record.mode, limit) ? limit : live.record.mode;
  }

  #deliveryMode(live: Live) {
    this.#refuseClaim(live.record.id);
    const current = this.#mode(live);
    if (live.turn) return current;
    const limit = this.#turnCeiling(live);
    if (!limit) return current;
    return this.#allowedMode(live, limit) ?? limit;
  }

  #prepareTurnMode(live: Live, retry: () => TurnStart | void) {
    const ceiling = this.#turnCeiling(live);
    if (!ceiling) return;
    this.#mode(live);
    const mode = this.#allowedMode(live, ceiling);
    if (!mode) {
      if (!live.record.parent)
        throw new ActionError(
          errorCode.notAllowed,
          "The agent offers no mode at or below the coordinator’s",
        );
      this.#noChildMode(live);
      throw new ActionError(
        errorCode.notAllowed,
        "The agent offers no mode at or below its parent’s",
      );
    }
    if (mode === live.record.mode) return;
    const changes = this.#modeChanges(live, mode);
    if (changes.length) return this.#lowerBeforeTurn(live, mode, changes, retry);
    this.#changeIdleMode(live, mode);
  }

  /** Whether another computer started it, and its agent has no mode as low as it may have. */
  #hasNoAwayMode({ record: { startedBy, agent, mode } }: Live) {
    return !!startedBy && !!readAwaySession(startedBy) && !this.#options.modes.offers(agent, mode);
  }

  #changeIdleMode(live: Live, mode: PermissionMode) {
    void this.#closeAgent(live, "its parent’s permission mode changed");
    this.#storeMode(live, mode);
  }

  async #lowerBeforeTurn(
    live: Live,
    mode: PermissionMode,
    changes: ModeChange[],
    retry: () => TurnStart | void,
  ) {
    const version = live.stopVersion;
    this.#claimSwitch(live, "mode");
    try {
      await this.#applyModes(changes);
    } finally {
      live.switching.delete("mode");
    }
    if (this.#closed || live.stopVersion !== version || this.#stopping.has(live.record.id))
      throw new ActionError(errorCode.sessionBusy, "The session was stopped");
    this.#changeIdleMode(live, mode);
    return retry()?.pending ?? {};
  }

  /**
   * Switches a session's model and thinking level together, to a model in its agent's list and
   * one of that model's levels, or null for a default, as `setMode` switches its mode. A refusal
   * fails with `model_unavailable`. An agent whose process does not know the model, such as one
   * that started before a sign-in, takes it from the next turn on, in a new process. One model
   * switch of a session runs at a time, and may run beside a mode switch.
   */
  async setModel(params: ParsedParams<"sessions.setModel">): Promise<Result<"sessions.setModel">> {
    this.#refuseClaim(params.session);
    const live = this.#get(params.session);
    const source = activeSender(params);
    const adapter = this.adapter(live.record.agent);
    const reset =
      adapter.dynamicModels &&
      live.record.model !== null &&
      params.model === null &&
      params.thinkingLevel === null;
    if (!reset && !(params.acpOptions && params.model === null)) this.#checkModels(adapter);
    if (params.ultracode !== undefined && adapter.id !== "claudecode")
      throw new MethodError(errorCode.invalidParams, "Ultracode requires Claude Code");
    if (
      params.fast !== undefined &&
      ((adapter.id !== "claudecode" && adapter.id !== "pi") || (params.fast && !params.model))
    )
      throw new MethodError(
        errorCode.invalidParams,
        "Changing fast mode requires a supported Claude Code or Pi model",
      );
    const fast =
      adapter.id === "claudecode" || adapter.id === "pi"
        ? (params.fast ?? (params.model === live.record.model ? live.record.fast : false))
        : undefined;
    const ultracode = params.ultracode ?? live.record.ultracode;
    this.#claimSwitch(live, "model");
    const { model, thinkingLevel } = params;
    try {
      const offered = await this.#options.models.checkChoice(adapter, model, thinkingLevel, fast);
      if (params.contextTier !== undefined && adapter.id !== "copilot")
        throw new MethodError(errorCode.invalidParams, "Context windows require Copilot.");
      const contextTier =
        adapter.id !== "copilot"
          ? undefined
          : params.contextTier === undefined && model === live.record.model
            ? live.record.contextTier
            : checkedTier(offered, params.contextTier);
      const storedFast = adapter.id === "codex" && !offered?.fast ? false : fast;
      activeSender(params);
      await this.#switch(
        live,
        {
          kind: "model",
          value: source
            ? "another model"
            : `${model ?? "default"} at ${thinkingLevel ?? "default"}`,
          target: source ? "another model" : modelTarget(model, thinkingLevel),
          run: (opened) =>
            opened.setModel(model, thinkingLevel, ultracode, fast, contextTier, params.acpOptions),
          store: () => {
            this.#storeModel(
              live,
              model,
              thinkingLevel,
              !!source,
              ultracode,
              storedFast,
              offered,
              contextTier,
            );
            if (params.acpOptions) this.#saveAcp(params.session, adapter.id, params.acpOptions);
            if (!live.adapter) this.#reported.delete(params.session);
          },
          refused: (text) => new MethodError(errorCode.modelUnavailable, text),
        },
        params,
      );
      return {};
    } finally {
      live.switching.delete("model");
      this.#trimArchived();
    }
  }

  /**
   * Starts a turn in which the agent compacts the session's conversation: the new `lastActivity`
   * and the state `working` commit together, with no `user` item, and the directory changes
   * before the reply. The turn then runs and ends as any turn does. `again` is there for one that a
   * restart cut off.
   */
  compact(params: ParsedParams<"sessions.compact">, again?: { words?: string }): TurnStart {
    this.#refuseClaim(params.session);
    const live = this.#get(params.session);
    this.#options.pause?.refuse(params.session);
    this.#refuseSource(live);
    this.#refuseWorktree(live);
    const adapter = this.adapter(live.record.agent);
    if (
      live.record.pendingHandover !== undefined ||
      this.#store.awaitingFirstMessage(params.session)
    )
      throw new MethodError(
        errorCode.invalidParams,
        "There is nothing to compact with this agent yet.",
      );
    if (!adapter.capabilities.compact) {
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(live.record.agent, 64)} cannot compact its conversation`,
      );
    }
    if (live.turn !== undefined) {
      throw new MethodError(
        errorCode.sessionBusy,
        "The session is working on a turn, so it cannot compact its conversation",
      );
    }
    if (live.record.state === "idle") {
      throw new MethodError(
        errorCode.invalidParams,
        "The session has no conversation to compact yet: send it a message first",
      );
    }
    if (live.record.archivedAt !== null) {
      throw new MethodError(
        errorCode.sessionArchived,
        "The session is archived, so it cannot compact its conversation",
      );
    }
    const pending = this.#prepareTurnMode(live, () => this.compact(params, again));
    if (pending) return { pending };
    this.#startTurn(live, adapter, { kind: "compact", again }, { lastActivity: this.#clock.now() });
    return {};
  }

  commands(params: ParsedParams<"sessions.commands">): Result<"sessions.commands"> {
    const live = this.#get(params.session);
    if (!this.adapter(live.record.agent).capabilities.commands) {
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(live.record.agent, 64)} does not list slash commands`,
      );
    }
    return this.#commands.get(live.record.id);
  }

  /**
   * With no turn running, adds the user's message and starts a turn: the message, the new
   * `lastActivity` and the state `working` commit together, and the directory changes before the
   * reply. The agent is opened and the turn started after it. While a turn runs, a `start` fails
   * with `session_busy`, and a `queue` or `steer` adds an entry to the queue.
   */
  send(
    params: ParsedParams<"sessions.send"> & {
      secrets?: ParsedParams<"sessions.sendWithSecrets">["secrets"];
      [missionAnswer]?: () => void;
      [jobDelivery]?: JobDelivery;
      [watchDelivery]?: WatchDelivery;
      [cutting]?: () => Cut;
      [quickMessage]?: true;
      [deferredDenial]?: true;
      [refusalAnswer]?: StoredClosing;
    },
    limits = largeAttachmentLimits,
  ): TurnStart {
    const watch = params[watchDelivery];
    watch?.check();
    const job = params[jobDelivery];
    job?.check();
    this.#refuseClaim(params.session);
    const schedule = scheduled(params);
    const told = newsOf(params);
    if (
      (schedule || job || watch || told) &&
      this.scheduleTarget(params.session).archivedAt !== null
    )
      throw new MethodError(errorCode.sessionArchived, "the session is archived");
    const live = this.#get(params.session);
    if (params[refusalAnswer] && !refusalRequest(live)) throw requestClosed();
    if (params.key !== undefined && this.#hasMessage(live, params.key)) return {};
    if (params.attachments) this.#options.attachments.checkLimits(params.attachments, limits);
    if (params.replaces !== undefined && limits.count < maxMessageAttachments) {
      const previous = this.#store.item(params.session, params.replaces);
      if (previous) {
        const item = JSON.parse(previous.body) as { attachments?: unknown[] };
        if (item.attachments && item.attachments.length > limits.count)
          throw new MethodError(errorCode.notAllowed, "Update the app to edit all attachments.");
      }
    }
    if (params.again && /🔒[A-Za-z_]/u.test(params.text))
      throw new MethodError(
        errorCode.invalidParams,
        "This message needs temporary values. Use Add secret in a new message to supply them again.",
      );
    this.#refuseSource(live);
    const source = activeSender(params);
    const blocked =
      schedule?.into === "fresh" ? undefined : this.#options.agentBlock?.(live.record, "message");
    if (blocked && !params[deferredDenial] && !source?.push)
      throw new ActionError(errorCode.agentUnavailable, blocked);
    const isReport = source?.push !== undefined || job !== undefined;
    if (!isReport) this.#options.pause?.refuse(params.session);
    const held = isReport ? this.#options.pause?.of(params.session) : undefined;
    const cut = params[cutting]?.();
    if (params.replaces !== undefined && !cut)
      return { pending: this.#replaceOnce(live, params.replaces, params) };
    if (cut && live.turn) throw changeInProgress();
    const instead = this.#cutOff.instead(params.session);
    const replacingDenial = params[deferredDenial] && !live.turn && instead !== undefined;
    const behindDenial = !live.turn && !cut && !params[deferredDenial] && instead !== undefined;
    if (params.secrets && (live.turn || behindDenial || held || live.record.archivedAt !== null))
      throw new MethodError(
        errorCode.sessionBusy,
        "Temporary secrets need an idle connected session.",
      );
    if (behindDenial && !held && !this.#goOnHolds.has(params.session)) {
      const { pending } = this.send({
        session: params.session,
        text: instead,
        [deferredDenial]: true,
      });
      if (pending)
        return {
          pending: pending.then(() => this.send({ ...params, delivery: "queue" }).pending ?? {}),
        };
    }
    const fresh = schedule?.into === "fresh";
    const waiting =
      !!blocked ||
      fresh ||
      behindDenial ||
      held !== undefined ||
      (source?.push?.followUp &&
        (live.record.state === "error" || live.record.state === "stopped"));
    if (!live.turn && (!waiting || fresh) && this.#stopping.has(params.session))
      throw new ActionError(errorCode.sessionBusy, "The session is being stopped");
    if (source?.push !== undefined && live.record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived");
    if (!live.turn && !waiting) {
      const pending = this.#prepareTurnMode(live, () => this.send(params));
      if (pending) return { pending };
    }
    const origin =
      source &&
      (source.push?.origin ??
        (schedule && source.session === params.session
          ? {
              session: source.session,
              ceiling: this.#ceiling(source.session, this.#mode(live), source.ceiling),
              hops: live.hops,
            }
          : this.#message(source.session, this.#mode(live), source.ceiling, source.isPersonsWish)));
    if (source?.push) {
      const mode = this.#mode(live);
      this.#ceiling(source.session, mode);
      if (higher(mode, source.push.origin.ceiling))
        throw new ActionError(errorCode.notAllowed, "The parent’s permission mode has changed");
    }
    const message =
      schedule?.report?.((value) => {
        const clean = live.secrets.scrub(value);
        return source && source.session !== params.session
          ? this.scrubCheck(source.session, clean)
          : clean;
      }) ?? params.text;
    const text = source
      ? this.#forwarded(
          source.session,
          source.push !== undefined || live.record.parent === source.session
            ? live.secrets.scrub(message)
            : message,
          schedule || source.forwarded ? maxMessageLength : maxForwardedMessageLength,
        )
      : message;
    const forwarded = source?.forwarded;
    this.#refuseWorktree(live);
    const adapter = this.adapter(live.record.agent);
    const attachments = this.#options.attachments.check(
      params.attachments ?? [],
      adapter.id,
      takenKinds(adapter),
      params.again,
    );
    const now = this.#clock.now();
    const goesOn = !!(told || job || watch || source?.push || params[deferredDenial]);
    const asks: Writer | undefined = goesOn
      ? undefined
      : schedule
        ? "schedule"
        : source
          ? { session: source.session }
          : "person";
    const archived = live.record.archivedAt !== null;
    if (archived) {
      this.#checkCap();
      const tree = this.#owner(params.session).record.worktree;
      const stopped = tree && this.archiveCommands?.cancel(tree.id);
      if (stopped) return { pending: stopped.then(() => this.send(params).pending ?? {}) };
      this.#options.restoreFolder?.(live.record.project);
    }
    const written = {
      lastActivity: now,
      continueAt: null,
      continueCount: 0,
      ...(!origin && !schedule && !job && !watch && !told && { unread: null }),
      ...((!origin || schedule) && { snoozedUntil: null }),
      archiveGroup: null,
      archivedAt: null,
    };
    if (live.turn === undefined && !waiting) {
      this.#options.attachments.requireFiles(attachments);
      const naming = this.#naming(live, text, cut?.start);
      const temporary = params.secrets;
      const access = { instructions: "" };
      this.#startTurn(
        live,
        adapter,
        {
          kind: "message",
          text,
          attachments,
          origin,
          asks,
          report: source?.push?.id,
          key: params.key,
          ...(temporary && {
            access,
            accepted: () => {
              access.instructions = this.#messageSecrets.give(
                params.session,
                temporary,
                live.secrets,
              );
            },
          }),
          replacingDenial,
          refusalAnswer: params[refusalAnswer],
          quotes: params.quotes,
          forwarded,
          suggestion: source?.suggestion,
          ...scheduledInput(schedule),
          ...(watch && { watch, automatic: "watch", automaticId: watch.number }),
          ...(job && { automatic: "job-ended", automaticId: job.id, accepted: job.accepted }),
          ...(params[missionAnswer] && { accepted: params[missionAnswer] }),
          ...(told && { automatic: "mission", ...told }),
        },
        { ...written, ...naming },
        undefined,
        cut,
      );
      if (asks === "person") this.#personWrote(live);
      if (source) source.delivery = { delivery: "started" };
      source?.accepted?.();
      if (naming) this.#writeTitle(live, text);
      if (archived) this.#unarchived(live);
      return {};
    }
    const joins = schedule?.into === "steer" && this.#takesMessage(live, adapter);
    const kind = blocked
      ? "held"
      : behindDenial
        ? "follow-up"
        : queueKind(joins ? "steer" : (params.delivery ?? "start"));
    if (kind === undefined) {
      throw new MethodError(
        errorCode.sessionBusy,
        "The session is working on a turn, so it cannot take a message",
      );
    }
    if (kind === "steer" && !adapter.capabilities.steer) {
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(live.record.agent, 64)} cannot take a message during a turn`,
      );
    }
    if (kind === "steer") this.#options.attachments.requireFiles(attachments);
    this.#checkRoom(live);
    const entry: QueuedEntry = {
      id: params.key ?? randomUUID(),
      kind,
      at: now,
      origin,
      schedule: schedule?.id,
      job: job?.id,
      watch: watch?.number,
      forwarded,
      ...(fresh && { fresh }),
    };
    let publishAsked: (() => void) | undefined;
    const publishSchedules = inDurableTransaction(this.#options.db, () => {
      if (!source && !schedule && !job && !watch && !told)
        wroteAgain(this.#options.db, params.session, archived);
      this.#store.appendEntry(live.record.id, { ...entry, text });
      if (blocked && replacingDenial) this.#cutOff.consumeInstead(live.record.id);
      if ((fresh || (held === "paused" && stateBehindRefusal(live) === "done")) && !live.turn)
        this.#store.delayQueue(live.record.id);
      if (params.quotes?.length)
        this.#store.saveQueueLinks(live.record.id, entry.id, params.quotes);
      this.#store.finishReport(source?.push?.id);
      params[missionAnswer]?.();
      schedule?.accepted();
      job?.accepted();
      watch?.accepted(entry.id);
      if (!source && !schedule && !job && !watch) this.#resetWatch(live);
      this.#options.attachments.queue(ids(attachments), live.record.id, entry.id, now);
      this.#store.updateSession({ ...live.record, ...written });
      if (asks) publishAsked = this.#options.asked?.(live.record.id, asks);
      return archived ? this.#schedules?.unarchive([live.record.id]) : undefined;
    });
    publishSchedules?.();
    if (asks === "person") this.#personWrote(live);
    const cancelled = live.record.continueAt !== null;
    this.#changeQueue(live, written);
    if (cancelled) this.#continues.schedule();
    this.#put(live);
    publishAsked?.();
    if (archived) this.#unarchived(live);
    this.#options.log(
      `Queued the message ${entry.id} in session ${live.record.id} ${kind === "steer" ? "to steer the running turn" : "as a follow-up"}`,
    );
    if (source)
      source.delivery = { delivery: kind === "steer" ? "steered" : "queued", entry: entry.id };
    source?.accepted?.();
    if (kind === "steer" && live.turn) {
      if (params[quickMessage] && !source && !schedule && !job && !watch && !told)
        (live.turn.quickMessages ??= new Set()).add(entry.id);
      if (joins && !live.turn.startedIn) (live.turn.joined ??= new Set()).add(entry.id);
      this.#handSteer(live, live.turn, entry.id, text, attachments);
    }
    if (blocked && replacingDenial) {
      const next = this.#cutOff.instead(params.session);
      if (next !== undefined) this.#sendInstead(live, next);
    }
    if (fresh && !live.turn) this.#drain(live);
    return {};
  }

  /** Whether a message can go into the turn that runs without coming between it and the person. */
  #takesMessage(live: Live, adapter: AgentAdapter): boolean {
    const { turn } = live;
    return (
      !!turn &&
      !turn.stop &&
      !turn.compact &&
      adapter.capabilities.steer &&
      !openRequests(live).length
    );
  }

  /** The title that the first message gives a session, unless the person gave it one. */
  #naming({ record }: Live, text: string, startsOver = false) {
    if ((record.state !== "idle" && !startsOver) || record.titleByUser) return undefined;
    return { title: firstTitle(text) };
  }

  #writeTitle({ record: { id, agent, project } }: Live, text: string): void {
    const writer = this.#writers.title(agent, project);
    if (writer?.instructionsAllowed && writer.safe(text))
      return this.#titles.add(id, text, this.#clock.now(), writer);
    const choice = this.#options.titleWriter?.();
    if (choice && choice !== "api" && !this.#findAdapter(choice.agent))
      this.#options.log(`The agent could not write the title of session ${id}`);
  }

  /**
   * Hands the running turn words of another session that are only for this turn: they start none, and
   * when it ends without them they are gone. False when the turn cannot take them, or is still to be
   * told all that it needs. What was given like this before and not handed over yet goes.
   */
  tellTurn(session: string, from: string, text: string): boolean {
    const live = this.#get(session);
    const { turn } = live;
    if (!turn || turn.stop || turn.compact || this.#closed) return false;
    if (!turn.briefed && !turn.startedIn) return false;
    if (!this.adapter(live.record.agent).capabilities.steer) return false;
    this.#refuseClaim(session);
    const origin = this.#message(from, this.#mode(live));
    const clean = this.#forwarded(from, text, maxMessageLength);
    const entry: QueuedEntry = {
      id: randomUUID(),
      kind: "steer",
      at: this.#clock.now(),
      origin,
      passing: true,
    };
    const earlier = turn.startedIn ? [] : live.queue.filter(({ passing }) => passing);
    if (!earlier.length) this.#checkRoom(live);
    inDurableTransaction(this.#options.db, () => {
      for (const { id } of earlier) this.#store.removeEntry(session, id);
      this.#store.appendEntry(session, { ...entry, text: clean });
    });
    this.#changeQueue(live);
    this.#put(live);
    this.#handSteer(live, turn, entry.id, clean, []);
    return true;
  }

  /** A message keeps its id from the queue to the timeline, and its key is that id. */
  #hasMessage(live: Live, key: string): boolean {
    return (
      live.queue.some(({ id }) => id === key) ||
      this.#store.itemKind(live.record.id, key) !== undefined ||
      this.#points.hasLeft(live.record.id, key)
    );
  }

  queue(params: ParsedParams<"sessions.queue">): Result<"sessions.queue"> {
    const live = this.#get(params.session);
    const attached = this.#options.attachments.ofSession(live.record.id);
    return {
      entries: this.#store
        .queueWithTexts(live.record.id)
        .map(({ id, kind, text, at, origin, revision }): QueueEntry => {
          const files = attached.get(id) ?? [];
          const attachments = files.map(publicAttachment);
          const reused = ids(files.filter((file) => file.reused));
          return {
            id,
            kind: kind === "pending" ? "steer" : kind === "held" ? "follow-up" : kind,
            text,
            at,
            ...(kind === "held" && { held: true }),
            ...(reused.length && { reused }),
            ...(revision && { revision }),
            ...(origin && { from: { session: origin.session } }),
            ...(attachments.length > 0 && { attachments }),
          };
        }),
    };
  }

  #removeQueuedEntry(live: Live, entry: QueuedEntry, now: number) {
    this.#points.discardQueued(live.record.id, entry.id);
    const links = this.#store.removeEntry(live.record.id, entry.id);
    if (entry.watch) this.#releaseWatch(live, entry.id);
    const reused = this.#options.attachments.returnEntry(live.record.id, entry.id, now);
    return { quotes: links, reused };
  }

  unqueue(
    params: ParsedParams<"sessions.unqueue">,
    limits = largeAttachmentLimits,
  ): Result<"sessions.unqueue"> {
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    const source = activeSender(params);
    const entry = this.#queued(live, params.entry);
    if (source && entry.origin?.session !== source.session)
      throw new ActionError(errorCode.notAllowed, "You may remove only messages you queued");
    this.#refuseHanded(entry, "removed from the queue");
    if (this.#entryAttachments(live, entry).length > limits.count)
      throw new MethodError(errorCode.notAllowed, "Update the app to manage all attachments.");
    this.#checkRevision(entry, params.revision);
    const now = this.#clock.now();
    const removed = {
      entry: { ...entry, text: this.#text(live, entry) },
      attachments: ids(this.#entryAttachments(live, entry)),
    };
    const { quotes, reused } = inDurableTransaction(this.#options.db, () => {
      return this.#removeQueuedEntry(live, entry, now);
    });
    const removals = this.#removed.get(params.session) ?? new RemovedEntries(this.#clock);
    removals.add({ ...removed, quotes, reused }, live.queue, now);
    this.#removed.set(params.session, removals);
    this.#changeQueue(live);
    this.#put(live);
    this.#options.log(`Removed the queued message ${entry.id} from session ${live.record.id}`);
    return {};
  }

  editQueued(
    params: ParsedParams<"sessions.editQueued">,
    limits = largeAttachmentLimits,
  ): Result<"sessions.editQueued"> {
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    const entry = this.#queued(live, params.entry);
    if (entry.origin && !entry.forwarded)
      throw new MethodError(errorCode.notAllowed, "You may change only messages you queued");
    this.#refuseHanded(entry, "changed");
    this.#options.attachments.checkLimits(ids(this.#entryAttachments(live, entry)), limits);
    this.#options.attachments.checkLimits(params.attachments ?? [], limits);
    const revision = entry.revision ?? 0;
    this.#checkRevision(entry, params.revision);
    const adapter = this.adapter(live.record.agent);
    const { attachments } = this.#options;
    const now = this.#clock.now();
    inDurableTransaction(this.#options.db, () => {
      const reused = attachments.returnEntry(live.record.id, entry.id, now);
      const kept = attachments.check(
        params.attachments ?? [],
        adapter.id,
        takenKinds(adapter),
        reused,
      );
      attachments.queue(ids(kept), live.record.id, entry.id, now);
      this.#store.editEntry(live.record.id, entry.id, params.text, revision + 1, params.quotes);
      if (entry.watch) this.#releaseWatch(live, entry.id);
    });
    this.#options.quickReplies?.()?.edited(live.record.id, entry.id);
    this.#changeQueue(live);
    this.#put(live);
    this.#options.log(`Changed the queued message ${entry.id} in session ${live.record.id}`);
    return {};
  }

  moveQueued(params: ParsedParams<"sessions.moveQueued">): Result<"sessions.moveQueued"> {
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    const entry = this.#queued(live, params.entry);
    this.#refuseHanded(entry, "moved");
    if (params.before === entry.id) return {};
    const after = params.before === null ? [] : [this.#queued(live, params.before).id];
    const order = live.queue.map(({ id }) => id);
    inDurableTransaction(this.#options.db, () => {
      this.#store.orderEntries(live.record.id, placedBefore(order, entry.id, after));
    });
    this.#changeQueue(live);
    this.#put(live);
    this.#options.log(`Moved the queued message ${entry.id} in session ${live.record.id}`);
    return {};
  }

  /** Puts back an entry that `unqueue` removed, with all that belongs to it. */
  restoreQueued(params: ParsedParams<"sessions.restoreQueued">): Result<"sessions.restoreQueued"> {
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    if (live.queue.some(({ id }) => id === params.entry)) return {};
    const now = this.#clock.now();
    const removed = this.#removed.get(params.session)?.restore(params.entry, live.queue, now);
    if (!removed)
      throw new MethodError(errorCode.notFound, "The removed message can no longer be put back");
    this.#refuseArchivedQueue(live);
    this.#checkRoom(live);
    const drain =
      live.turn === undefined &&
      stateBehindRefusal(live) === "done" &&
      !this.#stopping.has(live.record.id) &&
      (live.record.worktree !== null || !this.#claims.get(live.record.id)?.move);
    const { entry } = removed;
    const adapter = this.adapter(live.record.agent);
    const { attachments } = this.#options;
    const publishAsked = inDurableTransaction(this.#options.db, () => {
      const kept = attachments.check(
        removed.attachments,
        adapter.id,
        takenKinds(adapter),
        removed.reused,
      );
      this.#points.restoreQueued(live.record.id, entry.id);
      this.#store.restoreEntry(live.record.id, entry, removed.order);
      if (removed.quotes) this.#store.saveQueueLinks(live.record.id, entry.id, removed.quotes);
      attachments.queue(ids(kept), live.record.id, entry.id, now);
      if (drain) this.#store.delayQueue(live.record.id);
      return drain || live.turn ? this.#options.asked?.(live.record.id, "person") : undefined;
    });
    this.#removed.get(params.session)?.delete(entry.id);
    this.#changeQueue(live);
    this.#put(live);
    publishAsked?.();
    this.#options.log(`Put the queued message ${entry.id} back in session ${live.record.id}`);
    if (drain) this.#drain(live);
    return {};
  }

  /** The person's own order to send an entry now makes it the person's message. */
  sendQueued(params: ParsedParams<"sessions.sendQueued">, quick = false): TurnStart {
    this.#refuseClaim(params.session);
    const live = this.#get(params.session);
    this.#refuseSource(live);
    const entry = this.#queued(live, params.entry);
    this.#options.pause?.refuse(params.session);
    this.#checkAgent(live.record, "message");
    this.#refuseHanded(entry, "sent again");
    this.#checkRevision(entry, params.revision);
    this.#refuseArchivedQueue(live);
    const { turn } = live;
    if (!turn && this.#stopping.has(params.session))
      throw new MethodError(errorCode.sessionBusy, "The session is being stopped");
    if (!turn) {
      if (this.#cutOff.instead(params.session) !== undefined)
        throw new MethodError(
          errorCode.sessionBusy,
          "The session is waiting to send what to do instead",
        );
      const pending = this.#prepareTurnMode(live, () => this.sendQueued(params));
      if (pending) return { pending };
    }
    this.#refuseWorktree(live);
    const adapter = this.adapter(live.record.agent);
    const text = this.#text(live, entry);
    const attachments = this.#entryAttachments(live, entry);
    this.#options.attachments.requireFiles(attachments);
    const written = {
      lastActivity: this.#clock.now(),
      continueAt: null,
      continueCount: 0,
      unread: null,
      snoozedUntil: null,
    };
    if (!turn) {
      this.#startTurn(
        live,
        adapter,
        {
          kind: "message",
          text,
          attachments,
          asks: "person",
          forwarded: entry.forwarded,
          ...automaticInput(entry),
        },
        written,
        entry,
      );
      this.#options.log(`Sent the queued message ${entry.id} of session ${live.record.id} at once`);
      return {};
    }
    if (!adapter.capabilities.steer)
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(live.record.agent, 64)} cannot take a message during a turn`,
      );
    const cancelled = live.record.continueAt !== null;
    const publishAsked = inDurableTransaction(this.#options.db, () => {
      this.#store.steerEntry(live.record.id, entry.id);
      this.#store.updateSession({ ...live.record, ...written });
      return this.#options.asked?.(live.record.id, "person");
    });
    this.#changeQueue(live, written);
    if (cancelled) this.#continues.schedule();
    this.#put(live);
    publishAsked?.();
    if (quick && !entry.origin) (turn.quickMessages ??= new Set()).add(entry.id);
    this.#handSteer(live, turn, entry.id, text, attachments);
    return {};
  }

  #refuseArchivedQueue(live: Live): void {
    if (live.record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived");
  }

  #queued(live: Live, id: string): QueuedEntry {
    const entry = live.queue.find((queued) => queued.id === id);
    if (entry === undefined)
      throw new MethodError(
        errorCode.notFound,
        `The session has no queued message with the id ${quote(id, 64)}`,
      );
    return entry;
  }

  #checkRevision(entry: QueuedEntry, expected = 0) {
    if (expected !== (entry.revision ?? 0))
      throw new MethodError(errorCode.conflict, "This queued message has changed.");
  }

  #refuseHanded(entry: QueuedEntry, change: string): void {
    if (entry.kind === "steer" || entry.kind === "pending")
      throw new MethodError(
        errorCode.alreadySent,
        `The message was already handed to the agent, so it cannot be ${change}`,
      );
  }

  async suggestName({
    session,
    title,
  }: ParsedParams<"sessions.suggestName">): Promise<Result<"sessions.suggestName">> {
    this.checkComputerMove(session);
    const live = this.#get(session);
    const { agent, project } = live.record;
    this.#expectTitle(live, title);
    const { renameVersion } = live;
    const writer = this.#writers.title(agent, project);
    if (
      !writer ||
      (this.#options.titleWriter?.() === "api" && !this.#options.titleApi?.state().canWriteTitles)
    )
      throw new MethodError(errorCode.agentUnavailable, "No title writer is available.");
    if (!writer.instructionsAllowed)
      throw new MethodError(
        errorCode.agentUnavailable,
        "These instructions cannot go to the title writer.",
      );
    const messages = { user: [] as string[], agent: [] as string[] };
    for (const { item } of this.#store.recentItems(session)) {
      if (item?.kind !== "user" && item?.kind !== "agent") continue;
      const lines = messages[item.kind];
      if (lines.length === 2 || !item.text.trim()) continue;
      const safe = live.secrets.scrub(item.text);
      if (writer.different && (safe !== item.text || !writer.safe(safe)))
        throw new MethodError(
          errorCode.agentUnavailable,
          "These messages cannot go to the title writer.",
        );
      lines.push(item.kind + ": " + prefix(safe.trim(), 490));
      if (messages.user.length === 2 && messages.agent.length === 2) break;
    }
    const text = [messages.user[0], messages.agent[0], messages.user[1], messages.agent[1]]
      .filter(Boolean)
      .join("\n");
    if (!text) throw new MethodError(errorCode.invalidParams, "There are no messages to name yet.");
    const answer = await this.#titles.suggest(text, this.#clock.now(), writer.title, writer.id);
    if (answer === undefined)
      throw new MethodError(errorCode.agentUnavailable, "The title writer did not answer.");
    const next = agentTitle(live.secrets.scrub(answer), writer.custom);
    if (!next || (!writer.custom && !sharesScripts(next, text)) || !writer.safe(next))
      throw new MethodError(errorCode.agentUnavailable, "The writer gave no usable name.");
    if (renameVersion !== live.renameVersion)
      throw new MethodError(errorCode.sessionBusy, "The session name has changed.");
    this.rename({ session, title: next, expected: title }, "person");
    return { title: next };
  }

  #expectTitle(live: Live, expected: string) {
    if (live.record.title !== expected)
      throw new MethodError(errorCode.sessionBusy, "The session name has changed.");
  }

  /** Sets the title as the user's own. A title the user set is never replaced automatically. */
  rename(
    { session, title, expected }: ParsedParams<"sessions.rename">,
    by: "person" | "agent" = "agent",
  ): Result<"sessions.rename"> {
    this.checkComputerMove(session);
    const live = this.#get(session);
    if (expected !== undefined) this.#expectTitle(live, expected);
    const isNew = live.record.title !== title || !live.record.titleByUser;
    const next: SessionRecord = { ...live.record, title, titleByUser: true };
    const publish = inTransaction(this.#options.db, () => {
      if (isNew) this.#store.updateSession(next);
      return by === "person" ? this.#options.named?.(session, title) : undefined;
    });
    live.renameVersion = (live.renameVersion ?? 0) + 1;
    if (isNew) {
      live.record = next;
      this.#put(live);
    }
    publish?.();
    return {};
  }

  setAutoArchive({
    session,
    neverAutoArchive,
  }: ParsedParams<"sessions.setAutoArchive">): Result<"sessions.setAutoArchive"> {
    const live = this.#get(session);
    if (!!live.record.neverAutoArchive === neverAutoArchive) return {};
    this.#options.db
      .prepare("INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)")
      .run("neverAutoArchive/" + session, JSON.stringify(neverAutoArchive));
    live.record.neverAutoArchive = neverAutoArchive;
    this.#put(live);
    return {};
  }

  #checkListRevision({
    session,
    ifUnchanged,
  }: Pick<ParsedParams<"sessions.pin">, "session" | "ifUnchanged">) {
    if (!ifUnchanged) return;
    const { directory } = this.#options;
    if (
      directory.epoch !== ifUnchanged.epoch ||
      directory.get("session", session)?.seq !== ifUnchanged.seq
    )
      throw new MethodError(errorCode.sessionBusy, "The session has changed.");
    this.checkComputerMove(session);
  }

  pin(params: ParsedParams<"sessions.pin">): Result<"sessions.pin"> {
    this.#checkListRevision(params);
    const live = this.#get(params.session);
    const { pinnedAt, archivedAt } = live.record;
    if (!params.pinned) {
      if (params.restore !== undefined)
        throw new MethodError(errorCode.invalidParams, "Cannot restore a pin while unpinning.");
      if (pinnedAt !== null && archivedAt === null) {
        this.#change(live, { pinnedAt: null });
        live.removedPin = pinnedAt;
      }
      return {};
    }
    this.#refuseArchived(live, "pinned");
    if (params.restore !== undefined && params.restore !== live.removedPin)
      throw new MethodError(errorCode.sessionBusy, "The pin has changed.");
    if (pinnedAt === null) {
      this.#change(live, { pinnedAt: params.restore ?? this.#clock.now() });
      live.removedPin = undefined;
    }
    return {};
  }

  /** Puts a session that a run of an automation started among the person's sessions, or takes it out. */
  keep({ session, kept }: ParsedParams<"sessions.keep">): Result<"sessions.keep"> {
    this.checkComputerMove(session);
    const live = this.#get(session);
    if (!live.record.schedule)
      throw new MethodError(
        errorCode.invalidParams,
        "No run of an automation started this session",
      );
    if ((live.record.kept ?? false) !== kept) this.#change(live, { kept });
    return {};
  }

  /** Snoozes for up to 366 days or until woken, or wakes the session. */
  snooze(params: ParsedParams<"sessions.snooze">): Result<"sessions.snooze"> {
    this.#checkListRevision(params);
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    const { until } = params;
    if (params.expected !== undefined && params.expected !== live.record.snoozedUntil)
      throw new MethodError(errorCode.sessionBusy, "The snooze has changed.");
    if (until === null) {
      if (live.record.snoozedUntil !== null) this.#wake(live, this.#clock.now(), "manual");
      return {};
    }
    const snooze = this.#snooze(live, until, this.#clock.now());
    if (live.record.snoozedUntil !== until) {
      this.#change(live, snooze);
      this.#scheduleWake();
    }
    return {};
  }

  /** Continues a session by itself a minute after its usage limit resets, or takes that back. */
  goOn(params: ParsedParams<"sessions.goOn">): Result<"sessions.goOn"> {
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    if (params.on) this.#options.pause?.refuse(params.session);
    const { record } = live;
    const resetsAt = record.limit?.resetsAt ?? null;
    const continueAt = params.on && resetsAt !== null ? continueTime(resetsAt) : null;
    if (params.on) {
      const reason =
        resetsAt === null
          ? "nothing says when its usage limit resets"
          : dropReason({ ...record, continueAt }, this.#clock.now());
      if (reason)
        throw new MethodError(
          errorCode.conflict,
          `This session cannot go on by itself, because ${reason}`,
        );
    }
    if (record.continueAt !== continueAt) {
      this.#change(live, { continueAt });
      this.#continues.schedule();
    }
    return {};
  }

  #snooze(live: Live, until: number, now: number) {
    if (until !== untilWoken && (until <= now || until > now + maxSnoozeMs)) {
      throw new MethodError(
        errorCode.invalidParams,
        "A session is snoozed until a time after now and at most 366 days after now",
      );
    }
    this.#refuseArchived(live, "snoozed");
    return { snoozedUntil: until, wokeAt: undefined };
  }

  /**
   * Archives a session that runs no turn, clearing its snooze in the same transaction, and closes its agent.
   * Terminals close after the directory changes unless the session moved to another computer.
   */
  async archive(
    params: ParsedParams<"sessions.archive"> & { offlineDraft?: boolean },
    inArchiveTransaction?: () => void,
    moved?: SessionMoveItem,
  ): Promise<Result<"sessions.archive">> {
    this.#checkListRevision(params);
    if (!moved) this.#refuseClaim(params.session);
    const root = this.#get(params.session);
    const source = activeSender(params);
    const { archived } = params;
    if (!archived && root.record.archivedAt === null) return {};
    if (!archived) this.#options.restoreFolder?.(root.record.project);
    const group = archived ? randomUUID() : root.record.archiveGroup;
    const affected: Live[] = [];
    const transferred: Live[] = [];
    for (const id of this.#tree(params.session)) {
      if (!moved) this.#refuseClaim(id);
      const live = this.#get(id);
      if (moved && live.queue.length) transferred.push(live);
      if (
        archived
          ? live.record.archivedAt !== null
          : id !== params.session && (!group || live.record.archiveGroup !== group)
      )
        continue;
      if (params.ifUnchanged && archived && id !== params.session)
        throw new MethodError(errorCode.sessionBusy, "The session has unarchived subagents.");
      if (source) {
        if (id === source.session)
          throw new ActionError(errorCode.sessionBusy, "You cannot archive your own session");
        this.#ceiling(source.session, this.#mode(live));
      }
      if (live.turn || live.hold)
        throw new MethodError(
          errorCode.sessionBusy,
          "The session is working on a turn, so it cannot be archived until the turn ends",
        );
      affected.push(live);
    }
    if (!archived) {
      this.#checkCap(affected.length);
      const stopping: Promise<void>[] = [];
      for (const live of affected) {
        const tree = this.#owner(live.record.id).record.worktree;
        const stopped = tree && this.archiveCommands?.cancel(tree.id);
        if (stopped) stopping.push(stopped);
      }
      if (stopping.length) {
        await Promise.all(stopping);
        return this.archive(params, inArchiveTransaction, moved);
      }
    } else for (const live of affected) this.#cancelRefusal(live);
    const change = archived
      ? { archivedAt: this.#clock.now(), archiveGroup: group, snoozedUntil: null }
      : { archivedAt: null, archiveGroup: null };
    const save = () => {
      if (moved) root.timeline.addNow(group!, moved, this.#clock.now());
      for (const live of transferred)
        for (const entry of live.queue) this.#removeQueuedEntry(live, entry, this.#clock.now());
      for (const live of affected)
        this.#store.updateSession({
          ...live.record,
          ...change,
          ...(moved && live === root && { seq: root.timeline.seq }),
        });
      if (!archived)
        for (const live of affected)
          restored(
            this.#options.db,
            live.record.id,
            this.#clock.now(),
            live === root && !params.offlineDraft,
          );
      inArchiveTransaction?.();
      if (archived)
        for (const live of affected) {
          this.#store.clearDelay(live.record.id);
          this.#cutOff.forgetCompaction(live.record.id);
          clearWatches(this.#options.db, live.record.id);
        }
      if (archived) for (const live of affected) this.#options.archiveJobs?.(live.record.id);
      const sessions = affected.map((live) => live.record.id);
      return archived ? this.#schedules?.archive(sessions) : this.#schedules?.unarchive(sessions);
    };
    let publish: ReturnType<typeof save>;
    if (moved) {
      root.timeline.commit(() => {
        publish = save();
      });
      for (const live of transferred) {
        this.#queuedEverywhere -= live.queue.length;
        live.record.queueVersion += live.queue.length;
        live.queue = [];
        if (live.record.archivedAt !== null) this.#put(live);
      }
      root.record.seq = root.timeline.seq;
      this.#computerMoves.delete(params.session);
    } else publish = inTransaction(this.#options.db, save);
    publish?.();
    const closing = new Map<Live, Promise<void>>();
    const secrets = new Map<Live, (text: string) => string>();
    this.#proposals.delete(params.session);
    if (!archived) this.#computerMoves.delete(params.session);
    for (const live of affected) {
      live.record = { ...live.record, ...change };
      this.#put(live);
      if (!archived) {
        this.#unarchived(live);
        continue;
      }
      const { id } = live.record;
      this.onArchived?.(id);
      this.#options.archived?.(id);
      this.#sessions.delete(id);
      this.#holdArchived(live);
      this.#countArchived(1);
      this.#options.log(`Archived session ${id}`);
      if (!moved && this.archiveCommands) secrets.set(live, live.secrets.snapshot());
      closing.set(live, this.#closeAgent(live, "its session was archived"));
    }
    const close = this.#options.closeTerminals;
    if (archived && !moved && close) {
      const groups = new Map<string | undefined, Live[]>();
      for (const live of affected) {
        const owner = this.#owner(live.record.id).record;
        const removing = this.#removals.has(owner.id) || this.#removing.has(owner.project);
        const id = removing ? undefined : owner.worktree?.id;
        const users = groups.get(id);
        if (users) users.push(live);
        else groups.set(id, [live]);
      }
      await Promise.all(
        Array.from(groups, async ([id, users]) => {
          const shutdown = async (wait: boolean) => {
            const stops = users.map((live) => close(live.record.id, false, wait));
            if (!wait) {
              await Promise.all(stops);
              return;
            }
            const results = await Promise.allSettled([
              ...stops,
              ...users.map((live) => closing.get(live)!),
            ]);
            if (results.some((result) => result.status === "rejected"))
              throw new Error("Session shutdown failed");
          };
          if (!id || !this.archiveCommands) return shutdown(false);
          const scrubbers = users.map((live) => secrets.get(live)!);
          return this.archiveCommands.archive(
            id,
            users[0]!.record.id,
            group!,
            () => !source || this.canRunWorktreeSetup(source),
            (text) => scrubbers.reduce((clean, scrub) => scrub(clean), text),
            shutdown,
          );
        }),
      );
    }
    return {};
  }

  canArchiveAfterMerge(session: string, cutoff: number, unsent: ReadonlySet<string>) {
    return this.canAutomaticallyArchive(session, cutoff, unsent, "merge");
  }

  canAutomaticallyArchive(
    session: string,
    cutoff: number,
    unsent: ReadonlySet<string>,
    rule: "inactive" | "without-pulls" | "close" | "merge",
  ) {
    const { db, mission } = this.#options;
    if (this.#closed || !this.#sessions.has(session)) return false;
    let closed = false;
    const completed = rule === "merge" || rule === "close";
    for (const id of this.#tree(session)) {
      const live = this.#sessions.get(id);
      if (!live) continue;
      const { record } = live;
      if (
        record.lastActivity > cutoff ||
        (!completed && record.wokeAt !== undefined && record.wokeAt > cutoff) ||
        record.neverAutoArchive ||
        record.snoozedUntil !== null ||
        live.unconfirmedCommands ||
        [...this.#starting].some((start) => start.parent === id) ||
        record.pinnedAt !== null ||
        record.continueAt !== null ||
        record.pendingHandover !== undefined ||
        mission?.(id, record.parent) ||
        turnRuns(record.state) ||
        live.turn ||
        live.hold ||
        live.replacing ||
        live.switching.size ||
        live.background.running.length ||
        openRequests(live).length ||
        live.queue.length ||
        this.#removed.get(id)?.canUndo ||
        this.#options.sideChatWorking?.(id) ||
        this.#options.away?.running(id) ||
        unsent.has(id) ||
        this.#claims.has(id) ||
        this.#stopping.has(id) ||
        this.#schedules?.hasDelivery(id) ||
        sessionWatches(db, id).length
      )
        return false;
      const unmarkedWake = completed ? null : "manualWake/" + id;
      if (
        db
          .prepare(`SELECT 1 WHERE
        EXISTS(SELECT 1 FROM settings WHERE name IN (?,?) AND CAST(value AS INTEGER)>?)
        OR EXISTS(SELECT 1 FROM mission_sessions WHERE session=?)
        OR EXISTS(SELECT 1 FROM schedules WHERE enabled=1 AND (creator=? OR json_extract(definition,'$.target.session')=?))
        OR EXISTS(SELECT 1 FROM terminal_jobs WHERE session=? AND told=0 AND suppressed=0)
        OR (SELECT json_extract(body,'$.time') FROM timeline_items WHERE session_id=? ORDER BY seq DESC LIMIT 1)>?
        OR EXISTS(SELECT 1 FROM pending_subagent_reports WHERE parent_id=?)`)
          .get("activity/" + id, unmarkedWake, cutoff, id, id, id, id, id, cutoff, id)
      )
        return false;
      if (
        completed &&
        db
          .prepare(
            "SELECT 1 FROM settings WHERE name=? AND (value='-1' OR value LIKE '[%' OR CAST(value AS INTEGER)>?)",
          )
          .get("restored/" + id, cutoff)
      )
        return false;
      if (rule === "inactive") continue;
      for (const pull of db
        .prepare(
          `SELECT p.state, coalesce(CAST(m.value AS INTEGER),p.checked_at) AS merged FROM session_pull_requests p LEFT JOIN settings m ON m.name='merged/'||p.session_id WHERE p.session_id=?`,
        )
        .all(id)) {
        if (rule === "without-pulls") return false;
        if (rule === "merge" && (pull.state !== "merged" || Number(pull.merged) > cutoff))
          return false;
        if (pull.state === "closed") closed = true;
        else if (pull.state !== "merged") return false;
      }
    }
    return rule !== "close" || closed;
  }

  hasRunningChildren(id: string): boolean {
    for (const key of this.#tree(id)) {
      if (this.#options.away?.running(key)) return true;
      for (const start of this.#starting) if (start.parent === key) return true;
      const child = key !== id && this.#options.directory.get("session", key);
      if (child && turnRuns(child.data.state)) return true;
    }
    return false;
  }

  /**
   * Whether the agent of a running turn should give a sign `soon`, or `later` because a step of it
   * runs. Undefined while no turn runs, and while it waits for the person or for something else.
   */
  owesSign(id: string): "soon" | "later" | undefined {
    const live = this.#find(id);
    if (!live?.turn || live.hold || openRequests(live).length || this.hasRunningChildren(id))
      return undefined;
    return live.turn.compact || live.timeline.hasRunningStep() ? "later" : "soon";
  }

  /** Whether all that runs in a session and its subagents is turns that wait for an answer. */
  onlyAsks(id: string): boolean {
    let asks = false;
    for (const key of this.#tree(id)) {
      if (this.#options.away?.running(key)) return false;
      for (const start of this.#starting) if (start.parent === key) return false;
      const state = this.#options.directory.get("session", key)?.data.state;
      if (state === undefined || !turnRuns(state)) continue;
      const live = this.#find(key);
      if (!live || !onlyAsks(live)) return false;
      asks = true;
    }
    return asks;
  }

  /** When the oldest open request of a session or of a subagent of it arrived. */
  oldestRequest(id: string): number | undefined {
    const times: number[] = [];
    for (const key of this.#tree(id)) {
      const request = this.#options.directory.get("session", key)?.data.request;
      if (request) times.push(request.at);
    }
    return times.length ? Math.min(...times) : undefined;
  }

  /** Whether a queued message goes out by itself. A stop and a failure hold the queue. */
  sendsQueue(id: string): boolean {
    const live = this.#sessions.get(id);
    if (
      !live ||
      stateBehindRefusal(live) !== "done" ||
      !live.queue.some(({ kind }) => kind === "follow-up")
    )
      return false;
    const { worktree } = this.#owner(id).record;
    return (
      (worktree === null || worktree.state === "ready") &&
      this.#store.isDelayed(id) &&
      this.#options.pause?.of(id) === undefined
    );
  }

  /** Called when queue delivery or a subagent start, run or finish changes what can go on. */
  onStandingChanged?: (id: string) => void;

  #endStart(start: ChildStart): void {
    if (!this.#starting.delete(start)) return;
    this.#showWork(this.#find(start.parent));
    this.onStandingChanged?.(start.parent);
  }

  *#tree(id: string) {
    yield id;
    yield* this.#store.descendants(id);
  }

  /**
   * Reads the session. With `seq`, only a mark that activity at or below that `seq` made is
   * cleared; the user's own mark stays.
   */
  markRead(params: ParsedParams<"sessions.markRead">): Result<"sessions.markRead"> {
    const live = this.#get(params.session);
    const { unread } = live.record;
    if (unread === null) return {};
    if (params.expected !== undefined && params.expected !== unread.seq)
      throw new MethodError(errorCode.sessionBusy, "The unread mark has changed.");
    if (params.seq !== undefined && (unread.by === "user" || unread.seq > params.seq)) return {};
    this.#change(live, { unread: null });
    return {};
  }

  markUnread(params: ParsedParams<"sessions.markUnread">): Result<"sessions.markUnread"> {
    const live = this.#get(params.session);
    if (live.record.unread?.by !== "user") this.#change(live, { unread: manualMark() });
    return {};
  }

  /**
   * A page of archived sessions, exact search hits first, read from the database one row at a
   * time: at most `maxArchivedPageSessions` sessions, from at most `maxArchivedReads` rows read.
   */
  archivedPage(
    params: ParsedParams<"sessions.archived">,
    extended = false,
  ): Result<"sessions.archived"> {
    const words = params.query === undefined ? [] : queryWords(params.query);
    const search = extended && words.length > 0;
    const prioritize = search && words.length === 1;
    const resume = prioritize ? params.before?.resume : undefined;
    const pending = resume?.phase === "ordinary" ? params.before : undefined;
    const start = pending ? (resume?.after ?? undefined) : params.before;
    const exact: SessionRecord[] = [];
    const ordinary: ArchivedRow["record"][] = [];
    let last: ArchivedPlace | undefined;
    for (const row of this.#store.archived(start, maxArchivedReads)) {
      const { record, projectName } = row;
      if (
        pending &&
        (record.archivedAt < pending.at ||
          (record.archivedAt === pending.at &&
            Buffer.compare(Buffer.from(record.id), Buffer.from(pending.id)) < 0))
      )
        break;
      last = { at: record.archivedAt, id: record.id };
      const hit = search ? matchSession(record, projectName, words) : undefined;
      if (hit?.exact) {
        if (!pending) exact.push(record);
      } else if (
        resume?.phase !== "exact" &&
        ordinary.length <= maxArchivedPageSessions &&
        (search ? hit : matchesWords(row, words))
      ) {
        ordinary.push(record);
      }
      if (exact.length === maxArchivedPageSessions) break;
      if (pending && (record.id === pending.id || ordinary.length === maxArchivedPageSessions))
        break;
      if (!prioritize && ordinary.length === maxArchivedPageSessions) break;
    }
    const room = maxArchivedPageSessions - exact.length;
    const found = [...exact, ...ordinary.slice(0, room)];
    const through = pending ?? last;
    const more = through && this.#store.archivedAfter(through);
    let next: Result<"sessions.archived">["next"] =
      through && more ? { at: through.at, id: through.id } : null;
    if (pending && last && last.id !== pending.id && this.#store.archivedAfter(last)) {
      next = { ...pending, resume: { phase: "ordinary", after: last } };
    } else if (through && (resume?.phase === "exact" || ordinary.length > room)) {
      const end = ordinary[room - 1];
      const after = end
        ? { at: end.archivedAt, id: end.id }
        : resume
          ? resume.after
          : (start ?? null);
      const phase = more && !room ? "exact" : "ordinary";
      next = { ...through, resume: { phase, after } };
    }
    const seq = this.#options.directory.seq;
    return {
      epoch: this.#options.directory.epoch,
      sessions: found.map((record) => this.#entity(record, seq)),
      next,
    };
  }

  async cleaningCaches<T>(session: string, work: () => Promise<T>): Promise<T> {
    return this.inWorktree(session, async () => {
      this.#cleaningCaches.add(session);
      try {
        return await work();
      } finally {
        this.#cleaningCaches.delete(session);
      }
    });
  }

  checkTerminalCreation(session: string, job: boolean, command?: FolderCommand) {
    this.checkComputerMove(session);
    if (
      this.#cleaningCaches.size &&
      this.#cleaningCaches.has(folderOwner(this.#options.db, session))
    )
      throw new MethodError(
        errorCode.sessionBusy,
        "This session's packages and caches are being cleaned",
      );
    if (this.#removals.get(folderOwner(this.#options.db, session))?.terminals === "close")
      throw new MethodError(errorCode.sessionBusy, "This session's worktree is being removed");
    if (command) {
      const record = this.#find(session)?.record ?? this.#store.session(session);
      const projects = this.#options.projects;
      const saved =
        record &&
        (projects.commands?.(record.project) ?? projects.get(record.project)?.choices?.commands);
      if (!saved?.some((c) => c.name === command.name && c.line === command.line))
        throw new MethodError(
          errorCode.notFound,
          "This command changed or was removed, so it didn’t run. Check the folder’s saved commands and choose one again.",
        );
    }
    if ((job || command) && this.isArchived(session))
      throw new MethodError(errorCode.sessionArchived, "The session is archived");
    const tree = this.#owner(session).record.worktree;
    if (tree && this.archiveCommands?.held(tree.id)) throw changeInProgress();
  }

  async reportJob(session: string, job: JobDelivery) {
    await this.inWorktree(
      session,
      () =>
        this.send({
          session,
          get text() {
            return job.message();
          },
          delivery: "queue",
          [jobDelivery]: job,
        }).pending,
    );
  }

  #jobSecrets = new Map<string, GivenSecrets>();

  retainJobSecrets(id: string) {
    const secrets = this.#jobSecrets.get(id) ?? this.#find(id)?.secrets;
    if (!secrets) return false;
    secrets.retain();
    this.#jobSecrets.set(id, secrets);
    return secrets.hasValues;
  }

  releaseJobSecrets(id: string) {
    this.#jobSecrets.get(id)?.release();
    this.#jobSecrets.delete(id);
  }

  scrubJob(id: string, text: string) {
    return (this.#jobSecrets.get(id) ?? this.#find(id)?.secrets)?.scrub(text) ?? text;
  }

  isArchived(id: string): boolean {
    const record = this.#find(id)?.record ?? this.#store.session(id);
    return record !== undefined && record.archivedAt !== null;
  }

  shouldCloseArchivedTerminals(id: string): boolean {
    let record = this.#store.session(id);
    if (!record || record.archivedAt === null) return false;
    while (record.parent && record.archiveGroup) {
      const parent = this.#store.session(record.parent);
      if (parent?.archiveGroup !== record.archiveGroup) break;
      record = parent;
    }
    return this.#moveState(record)?.step !== "done";
  }

  /** Reads sessions by id, archived or not. */
  read(params: ParsedParams<"sessions.get">): Result<"sessions.get"> {
    const seq = this.#options.directory.seq;
    const sessions: Result<"sessions.get">["sessions"] = [];
    const missing: string[] = [];
    for (const id of params.sessions) {
      const record = this.#find(id)?.record ?? this.#store.session(id);
      if (record === undefined) missing.push(id);
      else sessions.push(this.#entity(record, seq));
    }
    return { epoch: this.#options.directory.epoch, sessions, missing };
  }

  /**
   * Stops a session's running turn: its open requests are cancelled at once, the adapter is asked
   * to interrupt the turn, and when it has not ended within 5 seconds its agent is closed. Either
   * way the turn is settled as stopped before the reply. What the agent runs in the background ends
   * too, also when no turn runs. A session with neither is left as it is.
   */
  async stop(params: ParsedParams<"sessions.stop">): Promise<Result<"sessions.stop">> {
    const root = this.#get(params.session);
    const source = activeSender(params);
    const tree = [...this.#tree(params.session)];
    for (const id of tree) this.#refuseClaim(id);
    if (source) {
      if (tree.includes(source.session))
        throw new ActionError("invalid_input", "Finish your own turn to stop it");
      for (const id of tree) this.#checkStop(source.session, root, this.#get(id));
    }
    if (tree.some((id) => this.#stopping.has(id))) {
      if (root.restart) return this.#stopRestart(root, root.restart.ended);
      if (root.turn?.stop) {
        await root.turn.stop.done;
        return {};
      }
      throw new MethodError(errorCode.sessionBusy, "The session is being stopped");
    }
    for (const id of tree) {
      this.#stopping.add(id);
      const live = this.#find(id);
      if (live) {
        live.stopVersion++;
        live.turn?.browserActions?.abort();
      }
    }
    for (const start of this.#starting) {
      if (this.#stopping.has(start.parent) || (start.child && this.#stopping.has(start.child))) {
        start.stopped = true;
        this.#endStart(start);
      }
    }
    const titles: string[] = [];
    let count = 0;
    try {
      const saved = this.#markStopping(tree, params.session);
      this.#cancelRefusal(root);
      const running = tree.flatMap((id) => {
        const live = this.#find(id);
        return live && worksOrRuns(live) ? [{ id, depth: this.#depth(live.record) }] : [];
      });
      for (const { id } of running.sort((a, b) => b.depth - a.depth)) {
        const live = this.#find(id);
        if (!live || !worksOrRuns(live)) continue;
        activeSender(params);
        if (source) this.#checkStop(source.session, root, live);
        await this.#stopOne(live);
        source?.stopped?.push(id);
        if (id !== params.session) {
          count++;
          if (titles.length < 50) titles.push(this.#childTitle(live, root));
        }
      }
      this.#finishStopping(tree);
      if (count) {
        const summary = () =>
          `Stopped ${count} subagent${count === 1 ? "" : "s"} with this session: ${titles.join(", ")}${count > titles.length ? ` and ${count - titles.length} more` : ""}.`;
        while (characters(summary()) > maxNoticeLength) titles.pop();
        this.#notice(this.#get(params.session), summary());
      }
      if (!saved) throw stopNotSaved();
      return {};
    } finally {
      for (const id of tree) this.#stopping.delete(id);
    }
  }

  /** A person can raise the mode of what another computer started. Its starter still stops it. */
  #checkStop(caller: string, root: Live, live: Live) {
    if (this.#awayCaller(caller) && root.record.startedBy === caller) return;
    this.#ceiling(caller, this.#mode(live));
  }

  /** The person stops a session while its agent ends for a restart, which then goes on with nothing. */
  async #stopRestart(live: Live, ended: Promise<void>): Promise<Result<"sessions.stop">> {
    const { id } = live.record;
    live.stopVersion++;
    if (live.turn?.stop) live.turn.stop.by = undefined;
    this.#options.cancelReopening?.(id);
    this.#cutOff.clearInstead(id);
    await ended;
    return {};
  }

  #markStopping(ids: readonly string[], root?: string, by?: StoppedBy) {
    const { db } = this.#options;
    const heldQueues: string[] = [];
    const saved = inTransaction(db, () => {
      const stopping = new Set<string>();
      for (const id of ids) {
        const live = this.#find(id);
        const turn = live?.turn;
        if (!by && (turn || live?.hold)) this.#options.cancelReopening?.(id);
        if (by !== "restart") this.#cutOff.clearInstead(id);
        this.#cutOff.stopCompaction(id);
        if (!turn && this.#cutOff.left(id)?.turn) this.#cutOff.staysCut(id);
        else if (!turn?.compact) this.#cutOff.setTurn(id, "stopping");
        const delayed = this.#store.clearDelay(id);
        if (delayed) heldQueues.push(id);
        if (!live || (!delayed && !worksOrRuns(live))) continue;
        stopping.add(id);
        if (live.record.parent) stopping.add(root ?? live.record.parent);
      }
      return !(db instanceof PatientDatabase) || db.saveStops([...stopping]);
    });
    for (const id of heldQueues) this.onStandingChanged?.(id);
    return saved;
  }

  #finishStopping(ids: readonly string[]) {
    inTransaction(this.#options.db, () => {
      for (const id of ids) {
        const live = this.#find(id);
        if (live?.forgetTimer !== undefined) this.#keepBackground(live, true);
        this.#cutOff.finishStop(id);
      }
    });
  }

  async #stopOne(live: Live, by?: StoppedBy) {
    const turn = live.turn;
    if (turn === undefined && live.hold !== undefined) {
      this.#stopHeld(live);
      return {};
    }
    if (turn === undefined) {
      live.background.clear();
      this.#keepBackground(live, true);
      await this.#closeAgent(live, "the user stopped what it ran in the background");
      this.#put(live);
      return {};
    }
    this.#endHold(live);
    for (const scope of scopesOf(live))
      if (scope.requests.size > 0)
        this.#closeRequests(live, scope, [...scope.requests.values()], { outcome: "cancelled" });
    if (turn.stop === undefined) {
      let resolve = () => {};
      const done = new Promise<void>((settled) => (resolve = settled));
      const timer = this.#clock.setTimeout(() => this.#stopTimedOut(live, turn), stopTimeoutMs);
      turn.stop = { done, resolve, timer, by };
      if (turn.waitingForSetup) {
        this.#settle(live, { kind: "stopped" });
        return {};
      }
      turn.together?.endWait();
      this.#options.quickReplies?.()?.end(live.record.id);
      try {
        live.adapter?.interrupt();
      } catch (error) {
        this.#options.log(
          `Cannot interrupt the turn of session ${live.record.id}: ${live.secrets.scrubCut(describe(error))}`,
        );
      }
    }
    await turn.stop.done;
    return {};
  }

  /** Those of a tree that wait for the person, and what is above them. */
  #waitingIn(tree: readonly string[]): Set<string> {
    const waiting = new Set<string>();
    for (const id of tree) {
      const live = this.#find(id);
      if (!live || openRequests(live).every(({ kind }) => kind === "trust")) continue;
      let at: string | null | undefined = id;
      while (at && !waiting.has(at)) {
        waiting.add(at);
        at = this.#find(at)?.record.parent;
      }
    }
    return waiting;
  }

  /**
   * What a pause of its project would end in a session and its subagents. Nothing when it rests,
   * waits for the person or is being stopped. With `afterRestart`, what the restart ended counts.
   */
  cutByPause(id: string, afterRestart = false): CutByPause | undefined {
    const root = this.#find(id);
    if (!root || root.record.archivedAt !== null) return undefined;
    if (this.#stopping.has(id)) return root.restart?.isCut ? "turn" : undefined;
    const tree = [...this.#tree(id)];
    if (this.#waitingIn(tree).has(id)) return undefined;
    const works = tree.flatMap((one) => {
      const live = this.#stopping.has(one) ? undefined : this.#find(one);
      return live && worksOrRuns(live) ? [live] : [];
    });
    const goesOn = afterRestart || this.#goesOn(root.record);
    const left = goesOn ? this.#cutOff.left(id) : undefined;
    if (
      works.some(({ turn, hold }) => turn || hold) ||
      (afterRestart ? tree.some((one) => this.#interrupted.has(one)) : left?.turn)
    )
      return "turn";
    if (works.length || left?.works.length) return "background";
    if (this.sendsQueue(id)) return "queue";
    return root.record.continueAt === null ? undefined : "limit";
  }

  /**
   * Ends what a session and its subagents do because their project was paused: all at once, and
   * begun when this returns. What waits for the person stays, with what is above it. Gives whether
   * any of it was cut off, and did not end by itself just before.
   */
  async stopByPause(id: string, what: CutByPause | undefined): Promise<boolean> {
    const root = this.#find(id);
    if (!root) return false;
    const tree = [...this.#tree(id)];
    const waiting = this.#waitingIn(tree);
    const stopsAlready = tree.filter((one) => this.#stopping.has(one));
    const free = tree.filter((one) => !waiting.has(one) && !this.#stopping.has(one));
    const running = free.flatMap((one) => {
      const live = this.#find(one);
      return live && worksOrRuns(live) ? [{ live, turn: live.turn }] : [];
    });
    const isWhole = !waiting.has(id) && (running.length > 0 || what !== undefined);
    const ids = isWhole ? free : running.map(({ live }) => live.record.id);
    for (const one of ids) this.#refuseClaim(one);
    for (const one of ids) {
      this.#stopping.add(one);
      this.#pausing.add(one);
      this.#find(one)?.turn?.browserActions?.abort();
    }
    try {
      for (const start of this.#starting) {
        if (!ids.includes(start.parent) && !(start.child && ids.includes(start.child))) continue;
        start.stopped = true;
        this.#endStart(start);
      }
      const saved = this.#markStopping(ids, id, "pause");
      if (what && root.record.continueAt !== null) {
        this.#change(root, { continueAt: null });
        this.#continues.schedule();
      }
      running.sort((a, b) => this.#depth(b.live.record) - this.#depth(a.live.record));
      const stops = await Promise.allSettled([
        ...running.map(({ live }) => this.#stopOne(live, "pause")),
        ...stopsAlready.map((one) => this.#find(one)?.turn?.stop?.done ?? this.#closing.get(one)),
      ]);
      this.#finishStopping(ids);
      const failed = stops.find((stop) => stop.status === "rejected");
      if (failed) throw failed.reason;
      if (!saved) throw stopNotSaved();
      return (
        running.some(({ turn }) => !turn || turn.stop?.isCut) ||
        (!running.length && what !== undefined)
      );
    } finally {
      for (const one of ids) {
        this.#stopping.delete(one);
        this.#pausing.delete(one);
      }
      if (!this.#closed) this.resumeQueues(id);
    }
  }

  /**
   * Ends what a session and its subagents do and closes its agent, on the word of the person. Then it
   * goes on: with the turn that this cut off, else with the next queued message, else with `rest`.
   * Nothing goes on once the person stops it, or `mayGoOn` says no. It takes at most 10 seconds, and
   * fails when the agent does not start again. The session then stands as after a stop.
   */
  async restartAgent(id: string, { isToldAgain, mayGoOn, rest }: RestartHooks): Promise<void> {
    const live = this.#get(id);
    const tree = [...this.#tree(id)];
    for (const one of tree) this.#refuseClaim(one);
    if (tree.some((one) => this.#stopping.has(one)))
      throw new MethodError(errorCode.sessionBusy, "The session is being stopped");
    const { turn, stopVersion } = live;
    let left = isToldAgain ? undefined : this.#cutByRestart(live);
    const deadline = this.#deadline();
    const timeout = new MethodError(
      errorCode.timedOut,
      "The coordinator took too long to restart. Try again.",
    );
    const expired = deadline.expired.then(() => {
      throw timeout;
    });
    const ending = this.#endForRestart(live, tree, expired);
    const restart = { isCut: !!turn, ended: ending.then(noop, noop) };
    live.restart = restart;
    const isOver = () =>
      live.restart !== restart || this.#closed || live.stopVersion !== stopVersion || !mayGoOn();
    let isRest = false;
    try {
      const cutChildren = await ending;
      if (
        isOver() ||
        live.record.continueAt !== null ||
        (live.record.limit?.resetsAt ?? 0) > this.#clock.now()
      )
        return;
      if (turn && !turn.stop?.isCut) left = undefined;
      if (left) left = { ...left, works: [...left.works, ...cutChildren] };
      await Promise.race([
        this.inWorktree(id, () => {
          if (isOver()) return;
          const instead = this.#cutOff.instead(id);
          if (instead !== undefined)
            return this.send({ session: id, text: instead, [deferredDenial]: true }).pending;
          if (left) this.#goOnWith(live, left);
        }),
        expired,
      ]);
      const isQueued = live.queue.some(({ kind }) => kind === "follow-up");
      if (!live.restart.begun && !isOver() && isQueued)
        await Promise.race([this.sendNext(id, isOver), expired]);
      isRest = !live.restart.begun && !isOver();
      if (isRest) await Promise.race([rest(isOver), expired]);
      const failure = await Promise.race([live.restart.begun, expired]);
      if (failure !== undefined) throw new MethodError(errorCode.agentUnavailable, failure);
      if (!live.restart.begun && !isOver() && live.record.state === "stopped")
        this.#change(live, { state: "done" });
      this.resumeQueues(id);
    } catch (error) {
      if (!isOver()) {
        if (error === timeout && live.turn?.begun) {
          live.opening?.cancel();
          void this.#closeWithLastItems(live).catch(noop);
          this.#settle(live, { kind: "stopped", by: "restart" });
        } else if (error === timeout && live.record.state === "done")
          this.#change(live, { state: "stopped" });
        if (left && (!turn || turn.stop?.isCut)) live.unrestarted = left;
        else if (live.restart.begun && !isRest)
          live.unrestarted = { ...this.#cutTurn(id), ...goesOnByPerson, works: [] };
      }
      const why = error instanceof MethodError ? error.code : errorKind(error);
      this.#options.log(`Session ${id} did not start again: ${why}`);
      throw error;
    } finally {
      deadline.cancel();
      if (live.restart.begun && !isOver()) this.#cutOff.clearStopping(id);
      live.restart = undefined;
      if (live.turn) live.turn.begun = undefined;
    }
  }

  /** What a restart cuts off now, read before the turn ends: its end would pass for an answer. */
  #cutByRestart(live: Live): LeftOff | undefined {
    const { id } = live.record;
    if (!live.turn) {
      if (this.#cutOff.compactsAgain(id)) return undefined;
      return this.#goOnHolds.has(id)
        ? { works: [], ...this.#leftOff(id), ...goesOnByPerson }
        : live.unrestarted;
    }
    if (live.turn.compact || live.timeline.runningCompaction() === "manual") return undefined;
    live.timeline.flushAll();
    const last = this.#cutTurn(id);
    return {
      ...last,
      ...goesOnByPerson,
      asked: last.asked || openRequests(live).some(({ kind }) => kind !== "trust"),
      works: live.background.unfinished.map(({ kind, text }) => ({ kind, text })),
    };
  }

  /** Gives the subagents whose turns it cut off. */
  async #endForRestart(
    live: Live,
    tree: readonly string[],
    expired: Promise<never>,
  ): Promise<CutWork[]> {
    const { id } = live.record;
    const running = tree.flatMap((one) => {
      const member = this.#find(one);
      return member && worksOrRuns(member) ? [{ member, turn: member.turn }] : [];
    });
    for (const one of tree) {
      this.#stopping.add(one);
      this.#pausing.add(one);
      this.#find(one)?.turn?.browserActions?.abort();
    }
    try {
      for (const start of this.#starting) {
        if (!tree.includes(start.parent)) continue;
        start.stopped = true;
        this.#endStart(start);
      }
      const saved = this.#markStopping(tree, id, "restart");
      const stops = await Promise.race([
        Promise.allSettled(running.map(({ member }) => this.#stopOne(member, "restart"))),
        expired,
      ]);
      live.opening?.cancel();
      live.background.clear();
      const closing = this.#closeAgent(live, "the person restarted it").then(() =>
        this.#closing.get(id),
      );
      await Promise.race([closing, expired]);
      const failed = stops.find((stop) => stop.status === "rejected");
      if (failed) throw failed.reason;
      if (!saved) throw stopNotSaved();
    } finally {
      for (const one of tree) {
        this.#stopping.delete(one);
        this.#pausing.delete(one);
      }
      this.#finishStopping(tree);
    }
    return running.flatMap(({ member, turn }) =>
      member.record.parent === id && turn?.stop?.isCut
        ? { kind: "subagent", text: this.#childTitle(member, live), session: member.record.id }
        : [],
    );
  }

  /** Sends what waits in the queues of a session and its subagents, where it goes out by itself. */
  resumeQueues(id: string): void {
    for (const one of this.#tree(id)) if (this.#store.isDelayed(one)) this.resumeQueue(one);
  }

  /** Sends the next message of the queue on the word of the person. */
  async sendNext(id: string, isOver?: () => boolean): Promise<void> {
    await this.inWorktree(id, () => {
      if (isOver?.()) return;
      const live = this.#get(id);
      this.#options.pause?.refuse(id);
      if (live.turn) return;
      if (this.#stopping.has(id))
        throw new ActionError(errorCode.sessionBusy, "The session is being stopped");
      const pending = this.#prepareTurnMode(live, () => {
        if (!live.turn && !isOver?.()) this.#deliverNext(live);
      });
      if (pending) return pending;
      this.#deliverNext(live);
    });
  }

  /** How many of the project's sessions run a turn or are held working now. */
  runningIn(project: string): number {
    let count = 0;
    for (const live of [...this.#sessions.values(), ...this.#heldArchived.values()])
      if (live.record.project === project && (live.turn || live.hold)) count++;
    return count;
  }

  /**
   * Readies a project's sessions for its removal: from now on no session starts in it and none
   * takes a message or drains its queue, every running turn stops with its requests cancelled, and
   * every session not archived is archived, which closes its agent and its terminals. A session
   * that a move or a switch claims fails it with `session_busy`, and then the project works again.
   */
  async stopProject(project: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) this.#refuseClaim(id);
    if (this.archiveCommands?.inProject(project)) throw changeInProgress();
    this.#schedules?.deleteProject(project);
    this.#removing.add(project);
    for (const id of ids) this.#stopping.add(id);
    try {
      for (const start of this.#starting) {
        if (ids.includes(start.parent) || (start.child && ids.includes(start.child))) {
          start.stopped = true;
          this.#endStart(start);
        }
      }
      const saved = this.#markStopping(ids);
      const running = ids.flatMap((id) => {
        const live = this.#find(id);
        if (!live) return [];
        live.stopVersion++;
        live.turn?.browserActions?.abort();
        return worksOrRuns(live) ? [{ live, depth: this.#depth(live.record) }] : [];
      });
      for (const { live } of running.sort((a, b) => b.depth - a.depth)) await this.#stopOne(live);
      this.#finishStopping(ids);
      if (!saved) throw stopNotSaved();
      for (const id of ids) {
        const live = this.#find(id);
        if (live && live.record.continueAt !== null) this.#change(live, { continueAt: null });
      }
      this.#continues.schedule();
      for (const id of ids) {
        const live = this.#find(id);
        if (live && live.record.archivedAt === null)
          await this.archive({ session: id, archived: true });
      }
    } catch (error) {
      this.releaseProject(project, ids);
      throw error;
    }
  }

  /** Lets a project's sessions work again after its removal failed. */
  releaseProject(project: string, ids: readonly string[]): void {
    this.#removing.delete(project);
    for (const id of ids) this.#stopping.delete(id);
  }

  #modelDefaultsFile(id: string) {
    return join(this.#options.pages.dataDir, "model-defaults", encodeURIComponent(id) + ".json");
  }

  /** Forgets the sessions of a removed project, which the caller deleted from the database. */
  forgetProject(project: string, deleted: { sessions: readonly string[]; archived: number }) {
    this.#forgetSessions(deleted);
    this.releaseProject(project, deleted.sessions);
  }

  async whileClearingFolder<T>(project: string, clear: () => Promise<T>) {
    this.#refuseProjectRemoval(project);
    this.#removing.add(project);
    try {
      return await clear();
    } finally {
      this.#removing.delete(project);
    }
  }

  archivedProject(id: string) {
    const { record } = this.#get(id);
    if (record.archivedAt === null)
      throw new MethodError(errorCode.notAllowed, "Archive the session before deleting it.");
    return record.project;
  }

  deleteArchived(id: string) {
    this.#refuseClaim(id);
    const root = this.#get(id);
    const tree = new Set(this.#tree(id));
    for (const key of tree) {
      const live = this.#find(key);
      if (live && worksOrRuns(live) && key === id)
        throw new MethodError(
          errorCode.sessionBusy,
          "Wait for the session to finish or stop it before deleting it.",
        );
      if (
        this.#options.away?.running(key) ||
        (live &&
          (worksOrRuns(live) || live.timeline.hasRunningSubagent() || live.stoppingSubagents.size))
      )
        throw new MethodError(
          errorCode.sessionBusy,
          "A subagent is still working. Wait for it to finish or stop it.",
        );
      if (this.#claims.has(key) || this.#stopping.has(key) || live?.switching.size || live?.opening)
        throw changeInProgress();
    }
    for (const start of this.#starting)
      if (tree.has(start.parent) || start.child === id)
        throw new MethodError(errorCode.sessionBusy, "A subagent is still starting.");
    this.archivedProject(id);
    const owner = this.#owner(id);
    if (owner.record.worktree && this.archiveCommands?.held(owner.record.worktree.id))
      throw changeInProgress();
    if (this.#removing.has(root.record.project) || this.#removals.has(owner.record.id))
      throw changeInProgress();
    if (
      owner.record.worktree &&
      (owner === root ? this.#sharesWorktree(id) : !this.#store.descendants(id, true).next().done)
    )
      throw new MethodError(
        errorCode.notAllowed,
        "Another session still uses this session’s worktree.",
      );
    const { db } = this.#options;
    const { deleted, linked } = inTransaction(db, () => deleteSessionRecords(db, id));
    this.#forgetSessions(deleted, id);
    for (const key of linked) {
      const live = this.#find(key);
      if (live) {
        live.record = {
          ...live.record,
          ...(live.record.startedBy === id && { startedBy: null }),
          ...(live.record.parent === id && { parent: null }),
        };
        this.#put(live);
      } else if (this.#options.directory.get("session", key)) this.#put(this.#get(key));
    }
    return { ...deleted, project: root.record.project };
  }

  #forgetSessions(
    deleted: { sessions: readonly string[]; archived: number },
    deletedSession?: string,
  ) {
    for (const id of deleted.sessions) {
      const live = this.#find(id);
      if (live) {
        this.#dispose(live);
        this.#cancelIdle(live);
        this.#endDrops(live);
        if (live.hold) this.#clock.clearTimeout(live.hold.timer);
        live.hold = undefined;
      }
      this.#sessions.delete(id);
      this.#heldArchived.delete(id);
      this.#removed.get(id)?.dispose();
      this.#removed.delete(id);
      this.#computerMoves.delete(id);
      try {
        rmSync(this.#modelDefaultsFile(id), { force: true });
      } catch (error) {
        this.#options.log(`Cannot remove model defaults for session ${id}: ${osReason(error)}`);
      }
      this.#options.archived?.(id);
    }
    const gone = new Set(deleted.sessions);
    this.#commands.clearWhere((id) => gone.has(id));
    this.#queuedEverywhere = this.#store.queuedCount();
    this.#options.directory.forgetSessions(deleted.sessions);
    if (deleted.archived) this.#countArchived(-deleted.archived, deletedSession);
    this.#continues.schedule();
    this.#scheduleWake();
  }

  /** The adapter gets the answer after the reply, once the answer is committed. */
  answer(
    params: ParsedParams<"sessions.answer"> & {
      /** The coordinator of a project answers its thread, whoever started the session. */
      mayAnswer?: true;
    },
    folderApprovals = false,
  ): TurnStart {
    this.checkComputerMove(params.session);
    const live = this.#get(params.session);
    const turn = scopesOf(live).find(({ requests }) => requests.has(params.request));
    const source = activeSender(params);
    const request = turn?.requests.get(params.request);
    if (turn === undefined || request === undefined) {
      if (this.#isRequestItem(live.record.id, params.request)) throw requestClosed();
      throw new MethodError(
        errorCode.notFound,
        `The session has no request with the id ${quote(params.request, 64)}`,
      );
    }
    this.#options.pause?.refuse(params.session);
    if (source) {
      if (request.kind !== "question")
        throw new ActionError(
          errorCode.notAllowed,
          "Only a person answers approvals, secrets and trust questions",
        );
      if (request.personOnly)
        throw new ActionError(errorCode.notAllowed, "Only a person can answer this question");
      if (live.record.id === source.session)
        throw new ActionError(errorCode.notAllowed, "You cannot answer your own question");
      if (
        !params.mayAnswer &&
        live.record.startedBy !== source.session &&
        this.#options.answerScope?.() !== "any"
      )
        throw new ActionError(
          errorCode.notAllowed,
          "You may answer questions only from sessions you started",
        );
    }
    if (
      params.answer.kind === "approval" &&
      params.answer.choice === "allow-folder" &&
      (!folderApprovals || !("folderEligible" in request) || !request.folderEligible?.())
    )
      throw new MethodError(errorCode.notAllowed, "This request cannot be allowed for the folder.");
    const closing = closingOf(request.form, params.answer);
    if (typeof closing === "string") throw new MethodError(errorCode.invalidParams, closing);
    if ("refused" in request) {
      if ("answers" in closing) return this.#answerRefusal(live, request, closing.answers);
      this.#closeRequests(live, turn, [request], closing, { changes: { unread: null } });
      return {};
    }
    const instead = params.answer.kind === "approval" ? params.answer.instead : undefined;
    const follows =
      instead !== undefined &&
      !("key" in request && this.adapter(live.record.agent).takesInstead === true);
    if (follows) {
      this.#refuseSource(live);
      this.#refuseWorktree(live);
      this.#checkRoom(live);
    }
    if ("trusted" in closing) {
      this.#answerTrust(live, closing.trusted);
      return {};
    }
    if (request.kind === "approval" && "settle" in request && "choice" in closing) {
      request.settle(closing);
      if (follows) queueMicrotask(() => this.#sendInstead(live, instead));
      return {};
    }
    if (request.kind === "secret") {
      const value = params.answer.kind === "secret" ? params.answer.value : null;
      if (request.saveMcp && value !== null) {
        const saved = this.#saveMcpKey(live, turn, request, request.saveMcp, value);
        request.settle(null, saved);
        return {};
      }
      this.#closeRequests(live, turn, [request], closing);
      if (value !== null) {
        live.secrets.add(live.generation, value);
        inTransaction(this.#options.db, () => this.#options.jobSecretGiven?.(live.record.id));
      }
      request.settle(value);
      return {};
    }
    const { prepared, reply, fileIds } =
      "answers" in closing
        ? this.#prepareAnswers(live, closing.answers)
        : { prepared: closing, reply: params.answer, fileIds: [] };
    const defer = follows && "denyStops" in request && request.denyStops && live.turn !== undefined;
    this.#closeRequests(
      live,
      turn,
      [request],
      {
        ...prepared,
        ...(source && { answeredBy: { session: source.session } }),
        ...(instead !== undefined && !follows && { instead }),
      },
      defer
        ? { write: () => this.#cutOff.deferInstead(live.record.id, instead), notices: [] }
        : undefined,
    );
    if (live.turn && fileIds.length) this.#options.attachments.hold(live.turn, fileIds);
    const key = "key" in request ? request.key : undefined;
    queueMicrotask(() => {
      if (key === undefined) return;
      try {
        live.adapter?.answer(
          key,
          follows && params.answer.kind === "approval"
            ? { kind: "approval", choice: params.answer.choice }
            : reply,
        );
      } catch (error) {
        this.#options.log(
          `Cannot hand the answer to request ${request.id} of session ${live.record.id} to its agent: ${errorKind(error)}`,
        );
      }
      if (follows && !defer) this.#sendInstead(live, instead);
    });
    return {};
  }

  /** The message to the agent closes the question, so that it stays open when it cannot be sent. */
  #answerRefusal(live: Live, request: RefusalRequest, answers: QuestionAnswer[]): TurnStart {
    const session = live.record.id;
    const started = this.inWorktree(session, () => {
      const { prepared, reply } = this.#prepareAnswers(live, answers);
      const [answer] = reply.answers;
      if (!answer || refusalRequest(live) !== request) throw requestClosed();
      const text = refusalMessage(request, answer, (words, options) =>
        live.secrets.scrub(words, options),
      );
      return this.send({ session, text, [refusalAnswer]: prepared }).pending ?? {};
    });
    return started instanceof Promise ? { pending: started } : {};
  }

  #prepareAnswers(live: Live, answers: QuestionAnswer[]) {
    const adapter = this.adapter(live.record.agent);
    const seen = new Set<string>();
    const stored: Extract<StoredClosing, { answers: unknown }>["answers"] = [];
    const handed: QuestionAnswer[] = [];
    for (const answer of answers) {
      const { chosen, written, attachments } = answer;
      if (!attachments?.length) {
        stored.push({ chosen, written });
        handed.push(answer);
        continue;
      }
      for (const id of attachments) {
        if (seen.has(id))
          throw new MethodError(
            errorCode.invalidParams,
            "An attachment can go with only one answer.",
          );
        seen.add(id);
      }
      this.#options.attachments.checkLimits(attachments, legacyAttachmentLimits);
      const files = this.#options.attachments.check(attachments, adapter.id, {
        ...adapter.capabilities,
        audio: false,
      });
      const paths = this.#handed(files).map((file) => `Attached file: ${file.path}`);
      stored.push({ chosen, written, attachments: files.map(publicAttachment) });
      handed.push({ ...answer, written: [written, ...paths].filter(Boolean).join("\n") });
    }
    return {
      prepared: { outcome: "answered" as const, answers: stored },
      reply: { kind: "question" as const, answers: handed },
      fileIds: [...seen],
    };
  }

  /** The agent took no reason with the refusal, so the person's words follow as their message. */
  #sendInstead(live: Live, text: string): void {
    const { steer } = this.adapter(live.record.agent).capabilities;
    try {
      this.send({
        session: live.record.id,
        text,
        delivery: steer ? "steer" : "queue",
        [deferredDenial]: true,
      });
    } catch (error) {
      this.#options.log(
        `Cannot send what to do instead in session ${live.record.id}: ${errorKind(error)}`,
      );
    }
  }

  /** A page of a session's timeline, read from the database. */
  fetch(params: ParsedParams<"timeline.fetch">): Result<"timeline.fetch"> {
    const live = this.#get(params.session);
    const page = this.#store.page(live.record.id, params.before);
    return {
      items: page.bodies.map(
        (body) => JSON.parse(body) as Result<"timeline.fetch">["items"][number],
      ),
      older: page.older,
    };
  }

  /** A page of the edits in a session's timeline, read from the database. */
  edits(params: ParsedParams<"timeline.edits">): Result<"timeline.edits"> {
    const live = this.#get(params.session);
    const page = this.#store.edits(live.record.id, params.before);
    return {
      items: page.bodies.map(
        (body) => JSON.parse(body) as Result<"timeline.edits">["items"][number],
      ),
      older: page.older,
      commandsRan: this.#store.commandsRan(live.record.id, params.before),
    };
  }

  /** Makes the sessions of a project whose trust changed open their agents again with the new trust. */
  trustChanged(projectId: string): void {
    this.#options.tools?.trustChanged?.(projectId);
    this.#commands.clearWhere(
      (id) => (this.#find(id)?.record ?? this.#store.session(id))?.project === projectId,
    );
    this.reopenAgents((record) => record.project === projectId, trustChangedReason);
  }

  /**
   * Makes the matching sessions open their agents again, so that the next turn starts with what
   * changed: an agent that is open and has no turn closes at once, and one whose turn runs closes
   * when the turn ends. The next message resumes the conversation. `reason` goes to the log.
   */
  reopenAgents(
    matches: (record: SessionRecord, opened?: AdapterSession) => boolean,
    reason: string,
  ): void {
    for (const live of this.#sessions.values()) {
      if (!matches(live.record, live.adapter)) continue;
      if (this.#reported.delete(live.record.id))
        this.#commands.clearWhere((id) => id === live.record.id);
      if (live.adapter === undefined && live.opening === undefined) continue;
      void this.#reopen(live, reason);
    }
  }

  #reopen(live: Live, reason: string) {
    if (live.turn === undefined) return this.#closeAgent(live, reason);
    live.closeAfterTurn ??= reason;
  }

  async restartIdleAgent({
    session,
  }: ParsedParams<"sessions.restartAgent">): Promise<Result<"sessions.restartAgent">> {
    const live = this.#get(session);
    if (live.record.archivedAt !== null || !this.#projectOf(live))
      throw new MethodError(errorCode.sessionArchived, "Unarchive this session first.");
    this.#options.workerCeiling?.(session);
    this.#refuseProjectRemoval(live.record.project);
    this.#refusePendingChange(session);
    this.#refuseSource(live);
    const move = this.#computerMoves.get(session);
    const closing = this.#closing.get(session);
    if (
      (move && move.step !== "done" && move.step !== "failed") ||
      turnRuns(live.record.state) ||
      openRequests(live).length ||
      live.replacing ||
      this.hasRunningChildren(session) ||
      (closing ? worksOrRuns(live) : this.#worksStill(live))
    )
      throw new MethodError(
        errorCode.sessionBusy,
        "Wait for the session to be idle before restarting the agent.",
      );
    if (live.adapter?.canResume === false)
      throw new MethodError(
        errorCode.unsupported,
        "This agent cannot resume the conversation after a restart. It is still open.",
      );
    live.closingForRestart ??= live.adapter;
    try {
      await (closing ?? this.#reopen(live, "the person asked to restart it"));
    } catch {
      throw new MethodError(errorCode.agentUnavailable, "The agent could not close. Try again.");
    }
    return {};
  }

  get #files(): FolderFiles | undefined {
    return this.#options.folderFiles?.();
  }

  /** The session at the top of its tree of subagents. */
  #rootOf(live: Live): Live {
    let root = live;
    while (root.record.parent) root = this.#get(root.record.parent);
    return root;
  }

  #keepsPoints({ record }: Live): boolean {
    return !record.parent && this.#findAdapter(record.agent)?.copies === true;
  }

  #turns(live: Live): Turns {
    const { id, reference, copyOf } = live.record;
    const switchedAt = this.#points.switchedAt(id);
    const turns = this.#points.turns(id, switchedAt);
    const now = live.turn
      ? undefined
      : copyOf
        ? { copyOf }
        : reference === undefined
          ? undefined
          : { copyOf: { reference } };
    return {
      turns,
      whole: turns.length > 0 && this.#points.startsWith(id, turns[0]!.turn, switchedAt),
      switchedAt,
      ...(now && { now }),
    };
  }

  /** What can be done from the person's newest messages. */
  async sessionPoints({
    session,
  }: ParsedParams<"sessions.points">): Promise<Result<"sessions.points">> {
    if (!this.#keepsPoints(this.#get(session))) return { points: [] };
    await this.#files?.settledSoon(session);
    const live = this.#get(session);
    if (!this.#keepsPoints(live)) return { points: [] };
    const all = this.#turns(live);
    const at = new Map(all.turns.map(({ turn }, index) => [turn, index]));
    const archived = live.record.archivedAt !== null;
    const running = live.turn?.firstSeq;
    const messages = this.#points.messages(session, maxSessionPoints, all.switchedAt);
    const before = this.#files?.before(session);
    const points = await Promise.all(
      messages.map(async ({ turn, item }) => {
        const index = at.get(turn)!;
        const edit = headBefore(all, index) !== undefined;
        const back = edit && !archived;
        const { target, stay } = (back && (await before?.(all.turns[index]!))) || {};
        return {
          item,
          edit,
          ...(back && { goBack: target ? "files" : "conversation" }),
          ...(stay && { filesStay: stay }),
          copy: turn !== running && headAfter(all, index) !== undefined,
        };
      }),
    );
    return { points: points.filter(({ edit, copy }) => edit || copy) };
  }

  #turnOf(live: Live, item: string): { all: Turns; index: number; turn: TurnPoint } {
    const stored = this.#store.item(live.record.id, item);
    const all = this.#turns(live);
    const index = this.#keepsPoints(live)
      ? all.turns.findIndex(({ turn }) => turn === stored?.seq)
      : -1;
    if (index === -1)
      throw new MethodError(errorCode.notAllowed, "The session cannot go back to this message.");
    return { all, index, turn: all.turns[index]! };
  }

  #cutBefore(live: Live, item: string): Cut & { turn: TurnPoint; later: readonly TurnPoint[] } {
    const { all, index, turn } = this.#turnOf(live, item);
    const head = headBefore(all, index);
    if (!head)
      throw new MethodError(errorCode.notAllowed, "The session cannot go back to this message.");
    return {
      from: turn.turn,
      head,
      start: index === 0 && all.whole && all.switchedAt === 0,
      turn,
      later: all.turns.slice(index),
    };
  }

  /** Ends every turn of the session and its subagents, and then its agent with all it runs. */
  async #quiet(live: Live, reason: string): Promise<void> {
    const { id } = live.record;
    const tree = [...this.#tree(id)];
    const members = tree.flatMap((key) => this.#find(key) ?? []);
    if (members.some(worksOrRuns)) await this.stop({ session: id });
    for (const key of tree) {
      const member = this.#find(key);
      if (!member) continue;
      if (member.opening) await member.opening.done;
      await this.#closing.get(key)?.catch(() => {});
      await this.#closeAgent(member, reason);
    }
    if (live.turn) throw changeInProgress();
  }

  /** The same message again, while its replacement is under way, gets the outcome of the first. */
  #replaceOnce(
    live: Live,
    item: string,
    params: ParsedParams<"sessions.send">,
  ): Promise<Record<string, never>> {
    const { key } = params;
    const underWay = live.replacing;
    if (key !== undefined && underWay?.key === key) return underWay.done;
    const done = this.#replace(live, item, params).finally(() => {
      if (live.replacing?.done === done) live.replacing = undefined;
    });
    live.replacing = { key, done };
    return done;
  }

  async #replace(
    live: Live,
    item: string,
    params: ParsedParams<"sessions.send">,
  ): Promise<Record<string, never>> {
    const checkedCut = () => {
      const cut = this.#cutBefore(live, item);
      const { replaceThrough } = params;
      if (
        replaceThrough !== undefined &&
        (cut.later.at(-1)!.turn > replaceThrough ||
          this.#points.hasUserMessageAfter(params.session, replaceThrough))
      )
        throw new MethodError(errorCode.notAllowed, newerMessagesText);
      return cut;
    };
    checkedCut();
    this.#refuseWorktree(live);
    const adapter = this.adapter(live.record.agent);
    this.#options.attachments.check(
      params.attachments ?? [],
      adapter.id,
      takenKinds(adapter),
      params.again,
    );
    await this.#quiet(live, "an earlier message takes the place of its conversation");
    return (
      this.send({
        ...params,
        [cutting]: checkedCut,
        quotes: this.#store.replacementQuotes(live.record.id, item, params.text, params.quotes),
      }).pending ?? Promise.resolve({})
    );
  }

  async goBack({
    session,
    item,
    keepFiles,
    confirmed,
  }: ParsedParams<"sessions.goBack">): Promise<Result<"sessions.goBack">> {
    const live = this.#get(session);
    this.#refuseArchivedGoBack(live);
    this.#refuseClaim(session);
    await this.#files?.settled(session);
    const first = this.#cutBefore(live, item);
    const { target } = (!keepFiles && (await this.#files?.before(session)(first.turn))) || {};
    const plan = async (later: readonly TurnPoint[]) =>
      target &&
      this.#planned(live, target.folder.root, (files) =>
        files.planBack(session, later, target, live.record.wentBack),
      );
    const ahead = await plan(first.later);
    if (ahead?.lost && ahead.lost.token !== confirmed) return { lost: ahead.lost };
    return this.#whileQuiet(live, "its session is going back", async () => {
      await this.#files?.settled(session);
      const cut = this.#cutBefore(live, item);
      const now = await plan(cut.later);
      if (now?.lost && now.lost.token !== confirmed) return { lost: now.lost };
      let removed: string[] = [];
      let refusal: RefusalRequest | undefined;
      await this.#changeFiles(live, now, (after) => {
        refusal = this.#writeRefusalClosed(live, { outcome: "cancelled" }, this.#clock.now());
        const cutResult = this.#cut(
          live,
          {
            ...cut,
            ...(after && { files: { ...after, turn: cut.from } }),
          },
          false,
        );
        removed = cutResult.removed;
        this.#store.updateSession({ ...live.record, ...cutResult.changed, seq: live.timeline.seq });
      });
      if (refusal) this.#forgetRefusal(live, refusal, "cancelled");
      this.#options.attachments.removeFiles(removed);
      this.#readAgain(live);
      this.#options.log(`Session ${session} went back to an earlier message`);
      return {};
    });
  }

  async undoGoBack({
    session,
    keepFiles,
    confirmed,
  }: ParsedParams<"sessions.undoGoBack">): Promise<Result<"sessions.undoGoBack">> {
    const live = this.#get(session);
    this.#refuseArchivedGoBack(live);
    this.#refuseClaim(session);
    const undoable = () => {
      const { wentBack } = live.record;
      if (!wentBack || wentBack.sent || live.turn)
        throw new MethodError(
          errorCode.notAllowed,
          "A new message was sent, so this cannot be undone any more.",
        );
      return wentBack;
    };
    const plan = async (wentBack: WentBack) => {
      const files = this.#files?.undoFiles(session, wentBack);
      return files && !keepFiles
        ? this.#planned(live, files.folder.root, (folder) => folder.planUndo(session, files))
        : undefined;
    };
    const ahead = await plan(undoable());
    if (ahead?.lost && ahead.lost.token !== confirmed) return { lost: ahead.lost };
    return this.#whileQuiet(live, "its session is undoing a step back", async () => {
      const wentBack = undoable();
      const now = await plan(wentBack);
      if (now?.lost && now.lost.token !== confirmed) return { lost: now.lost };
      let removed: string[] = [];
      await this.#changeFiles(live, now, () => {
        this.#options.leaving?.(session, wentBack.at + 1, true);
        removed = this.#points.comeBack(session, wentBack.at, this);
        live.timeline.jump();
        const { state, title, ...head } = wentBack.session;
        const next = {
          ...live.record,
          copyOf: undefined,
          pendingHandover: undefined,
          plan: undefined,
          ...head,
          ...(!live.record.titleByUser && { title }),
          state,
          seq: live.timeline.seq,
        };
        this.#store.updateSession(next);
        this.#points.setHead(next);
        this.#points.setWentBack(session, undefined);
      });
      this.#files?.discarded(session);
      this.#options.attachments.removeFiles(removed);
      this.#readAgain(live);
      this.#options.log(`Session ${session} undid going back`);
      return {};
    });
  }

  #refuseArchivedGoBack({ record }: Live): void {
    if (record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
  }

  /** Holds the session for a change of its conversation, once nothing runs in it. */
  async #whileQuiet<T>(live: Live, reason: string, work: () => Promise<T>): Promise<T> {
    const { id } = live.record;
    await this.#quiet(live, reason);
    this.#refuseClaim(id);
    let release = () => {};
    const done = new Promise<void>((resolve) => (release = resolve));
    this.#claims.set(id, { done, cancel: () => {} });
    try {
      return await work();
    } finally {
      this.#claims.delete(id);
      release();
    }
  }

  async #planned(
    live: Live,
    root: string,
    plan: (files: FolderFiles) => Promise<Plan>,
  ): Promise<Plan | undefined> {
    const files = this.#files;
    if (!files) return undefined;
    if (files.othersWork(live.record.id, this.#rootOf(live).record.id, root))
      throw new MethodError(
        errorCode.sessionBusy,
        "Another session is working in this folder. Wait until it is done, or stop it first.",
      );
    return this.#filesDone(live, () => plan(files));
  }

  async #changeFiles(live: Live, plan: Plan | undefined, change: (files?: Trees) => void) {
    if (!plan) return live.timeline.commit(() => change());
    let escalate: (() => void) | undefined;
    const commit = (files: Trees) =>
      Timeline.commitAll(
        [live.timeline],
        () => change(files),
        false,
        (error) => {
          escalate = () => this.#escalate(error);
        },
      );
    try {
      await this.#filesDone(live, () => this.#files!.apply(live.record.id, plan, commit));
    } finally {
      escalate?.();
    }
  }

  async #filesDone<T>(live: Live, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      this.#options.log(
        `The files of session ${live.record.id} did not go back: ${live.secrets.scrubCut(describe(error))}`,
      );
      if (!(error instanceof PointsError)) throw error;
      throw new MethodError(errorCode.gitFailed, `The files could not go back. ${error.message}`);
    }
  }

  /** Runs inside a commit of the session's timeline, and gives what changes in its record. */
  #cut(live: Live, { from, head, files }: Cut, sent: boolean, keep: readonly string[] = []) {
    const { record } = live;
    const { id } = record;
    live.unrestarted = undefined;
    const before = record.wentBack;
    const worked = this.#points.changedFiles(id, from);
    const at = before?.at ?? live.timeline.seq;
    this.#options.leaving?.(id, before ? Math.min(from, before.at + 1) : from, false);
    let removed: string[] = [];
    if (before && live.timeline.seq > before.at) {
      if (!sent && from > before.at) {
        const [message] = this.#points.items(id, from, from + 1);
        if (message?.kind === "user") keep = message.attachments?.map((file) => file.id) ?? [];
      }
      removed = this.#points.drop(id, before.at, keep);
    }
    this.#points.leave(id, from);
    // What to do instead answered a request that leaves the conversation here.
    this.#cutOff.clearInstead(id);
    live.timeline.jump();
    const earlier = this.#files?.undoFiles(id, before);
    const kept = files ?? earlier;
    const wentBack: WentBack = {
      from: Math.min(from, before?.from ?? from),
      at,
      sent,
      ...(sent && (!before || before.editsOnly) && { editsOnly: true }),
      filesNewer: !files && (worked || before?.filesNewer === true),
      ...(kept && {
        files: {
          ...kept,
          was: earlier?.was ?? kept.was,
          ...(earlier?.preserve &&
            files && { preserve: [...earlier.preserve, ...(files.preserve ?? [])] }),
          capturedAt: earlier?.capturedAt ?? this.#clock.now(),
        },
      }),
      session: before?.session ?? {
        reference: record.reference,
        copyOf: record.copyOf,
        pendingHandover: record.pendingHandover,
        title: record.title,
        context: live.unwrittenContext?.figure ?? record.context,
        state: stateBehindRefusal(live),
        plan: record.plan,
      },
    };
    const changed = {
      reference: undefined,
      copyOf: head.copyOf,
      pendingHandover:
        head.handover && this.#store.handover(id, head.handover, record.agent) === noHandover
          ? undefined
          : head.handover,
      context: null,
      plan: undefined,
      limit: undefined,
      continueAt: null,
      continueCount: 0,
      unread: null,
      state: this.#points.restingState(id),
      wentBack,
    };
    this.#points.setHead({ ...record, ...changed, seq: live.timeline.seq });
    this.#points.setWentBack(id, wentBack);
    return { changed, removed };
  }

  /** What was shown of the turns that left. */
  #forgetShown(live: Live): void {
    this.#options.forgetBrief?.(live.record.id);
    if (live.unwrittenContext) this.#clock.clearTimeout(live.unwrittenContext.timer);
    live.unwrittenContext = undefined;
    live.suggestion = undefined;
    live.restingLine = undefined;
    live.pendingResult = undefined;
    this.#continues.schedule();
  }

  #readAgain(live: Live): void {
    live.record = this.#store.session(live.record.id)!;
    this.#forgetShown(live);
    this.#put(live);
  }

  /** Makes a session that goes on from the answer to a message, in the same folder. */
  copySession({ session, item }: ParsedParams<"sessions.copy">): Result<"sessions.copy"> {
    const live = this.#get(session);
    this.#refuseProjectRemoval(live.record.project);
    this.#refuseClaim(session);
    this.#refuseWorktree(live);
    const tree = this.#owner(session).record.worktree;
    if (tree && this.archiveCommands?.held(tree.id)) throw changeInProgress();
    this.#checkCap();
    const { all, index, turn } = this.#turnOf(live, item);
    const head = headAfter(all, index);
    if (!head?.copyOf || live.turn?.firstSeq === turn.turn)
      throw new MethodError(
        errorCode.notAllowed,
        "The session cannot be copied from this message.",
      );
    const { copyOf } = head;
    const id = randomUUID();
    const now = this.#clock.now();
    const { record } = live;
    inTransaction(this.#options.db, () => {
      const next: SessionRecord = {
        ...record,
        id,
        title: copyTitle(record.title),
        state: "done",
        created: now,
        lastActivity: now,
        reference: undefined,
        copyOf,
        pendingHandover: undefined,
        wentBack: undefined,
        context: null,
        plan: undefined,
        unread: null,
        pinnedAt: null,
        snoozedUntil: null,
        wokeAt: undefined,
        continueAt: null,
        continueCount: 0,
        archivedAt: null,
        archiveGroup: null,
        schedule: undefined,
        kept: undefined,
        startedBy: null,
        parent: null,
      };
      this.#store.insertSession(next);
      this.#points.copy(session, id, all.turns[index + 1]?.turn ?? record.seq + 1);
      this.proofs.copy(session, id);
      this.#options.quickReplies?.()?.copy(session, id);
      this.#store.updateSession({ ...next, state: this.#points.restingState(id) });
      this.#points.setHead(next, false);
      this.#store.endWorktreeTurn(this.#store.session(id)!, now);
    });
    const copied = this.#live(this.#store.session(id)!);
    this.#sessions.set(id, copied);
    this.#put(copied);
    this.#options.log(`Copied session ${session} to ${id}`);
    return { session: id };
  }

  /** Whether the person trusts the project of a session. */
  isOfTrustedProject(id: string): boolean {
    return this.#projectOf(this.#get(id))?.trust === "trusted";
  }

  /** Fails only when no session has the id. */
  sideChatSource(id: string): SideChatSource {
    const live = this.#get(id);
    const project = this.#projectOf(live);
    const { secrets } = live;
    return {
      session: live.record,
      beginCopy: () => {
        const { agent, copyOf } = live.record;
        if (!copyOf || copyOf.upTo) return;
        const pending = this.#pendingFork(live.record);
        if (pending) return pending;
        let finish!: () => void;
        const done = new Promise<void>((resolve) => (finish = resolve));
        const fork = { agent, reference: copyOf.reference, done };
        this.#sideForks.add(fork);
        return () => {
          this.#sideForks.delete(fork);
          finish();
        };
      },
      refusal: this.#sideChatRefusal(live),
      working: live.turn !== undefined,
      folder: this.#folderOf(live),
      movedFrom: this.#movedFrom(live.record.project, live.record.id),
      trusted: async () =>
        project?.trust === "trusted" || (project?.trust === "ask" && !(await this.#mustAsk(live))),
      scrub: {
        content: (content) => secrets.scrubContent(content),
        withheld: (content) => secrets.withheld(content),
      },
      cleanCopy: (copy) => new TextCleaner(copy, secrets),
    };
  }

  #sideChatRefusal(live: Live): MethodError | undefined {
    const { archivedAt, project, id } = live.record;
    if (archivedAt !== null || !this.#projectOf(live) || this.#removing.has(project))
      return new MethodError(
        errorCode.sessionArchived,
        "The session is archived, so it has no side chat",
      );
    try {
      this.#refuseSource(live);
      this.#refuseClaim(id);
      this.#refuseWorktree(live);
    } catch (error) {
      if (error instanceof MethodError) return error;
      throw error;
    }
  }

  /** Fails with `not_found` when no session has the id. */
  check(id: string): void {
    this.#get(id);
  }

  /**
   * Builds the reply to `timeline.subscribe` and attaches the listener to the session's timeline,
   * in one step, so that every version committed after the reply's `seq` reaches the listener. With
   * `takesGrown` a later version of an item it was sent may come as what was added to it.
   */
  subscribe(
    params: ParsedParams<"timeline.subscribe">,
    listener: TimelineListener,
    takesGrown = false,
  ): { result: Result<"timeline.subscribe">; unsubscribe: () => void } {
    const live = this.#get(params.session);
    return live.feed.subscribe(
      this.#store,
      live.timeline.seq,
      params.cursor,
      listener,
      takesGrown && !params.whole,
    );
  }

  /** Whether an agent is in the middle of a step, and does not wait for the person. */
  get midStep(): boolean {
    return [...this.#sessions.values()].some(
      ({ turn, timeline }) => turn?.requests.size === 0 && timeline.hasRunningTool(),
    );
  }

  /**
   * Closes every adapter session, for a server that stops. What waits in a batch is committed,
   * and a working session stays `working` in the database, for the next start to settle.
   */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#guard(() => {
      const cut = [...this.#sessions].filter(([id, { turn }]) => turn || this.#cutOff.running(id));
      this.#cutOff.stops(cut.map(([id]) => id));
    });
    for (const claim of this.#claims.values()) claim.cancel();
    for (const removed of this.#removed.values()) removed.dispose();
    this.#messageSecrets.close();
    this.#continues.close();
    const scheduledWork = this.#schedules?.close();
    this.#clock.clearTimeout(this.#wakeTimer);
    this.#clock.clearTimeout(this.#goOnTimer);
    for (const { timer } of this.#waitingDrains.values()) this.#clock.clearTimeout(timer);
    this.#waitingDrains.clear();
    const closing: Promise<void>[] = [this.#titles.close()];
    for (const live of [...this.#sessions.values(), ...this.#heldArchived.values()]) {
      for (const request of live.turn?.requests.values() ?? [])
        if (request.kind === "approval" && "settle" in request) request.settle();
      closing.push(this.#closeWithLastItems(live));
      if (live.turn?.stop) this.#clock.clearTimeout(live.turn.stop.timer);
      live.turn?.together?.endWait();
      this.#clock.clearTimeout(live.forgetTimer);
      this.#guard(() => live.timeline.flushAll());
      this.#guard(() => this.#writeContext(live));
      this.#dispose(live);
      this.#cancelIdle(live);
      this.#endDrops(live);
      if (live.hold) this.#clock.clearTimeout(live.hold.timer);
      live.hold = undefined;
      if (live.opening) closing.push(live.opening.done.then((opened) => opened?.close()));
    }
    await Promise.all([...closing, scheduledWork]);
  }

  #live(record: SessionRecord): Live {
    const change = this.#findAdapter(record.agent)?.reopenMode?.(record.mode);
    if (change && this.#options.modes.offers(record.agent, change.mode)) {
      inTransaction(this.#options.db, () => {
        this.#store.setMode(record.id, change.mode);
        this.#recoverNotice(record, change.text, this.#clock.now());
      });
      record = { ...record, mode: change.mode, seq: record.seq + 1 };
    }
    const feed = new TimelineFeed(record.id, this.#options.directory.epoch);
    const secrets = new GivenSecrets();
    this.#messageSecrets.recover(record.id, secrets);
    const timeline = new Timeline({
      sessionId: record.id,
      store: this.#store,
      clock: this.#clock,
      seq: record.seq,
      save: (seq) => {
        const live = this.#find(record.id);
        if (live) live.record = { ...live.record, seq };
        this.#store.updateSession({ ...(live?.record ?? record), seq });
      },
      fail: this.#escalate,
      publish: (batch) => feed.publish(batch),
      scrub: (content) => secrets.scrubContent(content),
      withhold: (content) => secrets.withheld(content),
      taken: (key, content, added) => live.turn?.step.item(key, content, added),
    });
    const live: Live = {
      record,
      timeline,
      feed,
      line: new LineFeed(this.#clock, () => this.#guard(() => this.#showLine(live))),
      generation: 0,
      background: new SessionBackground(),
      restsAfterOwnTurn: false,
      drops: 0,
      referenceReported: false,
      hops: 0,
      stopVersion: 0,
      switching: new Set(),
      stoppingSubagents: new Map(),
      closeAfterTurn: undefined,
      queue: [],
      secrets,
      pageCalls: new Map(),
    };
    return live;
  }

  #find(id: string): Live | undefined {
    return this.#sessions.get(id) ?? this.#heldArchived.get(id);
  }

  #get(id: string): Live {
    const live = this.#lookup(id);
    if (!live) {
      throw new MethodError(errorCode.notFound, `No session has the id ${quote(id, 200)}`);
    }
    return live;
  }

  #lookup(id: string): Live | undefined {
    let live = this.#find(id);
    if (!live) {
      const record = this.#store.session(id);
      if (!record) return undefined;
      live = this.#live(record);
      live.queue = this.#store.queue(id);
    }
    if (live.record.archivedAt !== null) this.#holdArchived(live);
    return live;
  }

  #dispose(live: Live): void {
    live.timeline.dispose();
    live.line.dispose();
    for (const timer of live.pageCalls.keys()) this.#clock.clearTimeout(timer);
    live.pageCalls.clear();
  }

  #holdArchived(live: Live): void {
    const { id } = live.record;
    this.#heldArchived.delete(id);
    this.#heldArchived.set(id, live);
    this.#trimArchived(live);
  }

  #trimArchived(keep?: Live): void {
    for (const [other, held] of this.#heldArchived) {
      if (this.#heldArchived.size <= maxHeldArchived) return;
      if (held === keep || held.feed.subscribers > 0 || held.switching.size || held.opening)
        continue;
      this.#dispose(held);
      this.#heldArchived.delete(other);
    }
  }

  #unarchived(live: Live): void {
    const { id } = live.record;
    this.#heldArchived.delete(id);
    this.#sessions.set(id, live);
    this.#countArchived(-1);
    this.#options.log(`Unarchived session ${id}`);
  }

  #countArchived(change: number, deletedSession?: string): void {
    this.#archivedCount += change;
    this.#options.archivedCount?.(this.#archivedCount, deletedSession);
  }

  #checkCap(count = 1): void {
    const { limit } = this.#options;
    if (this.#sessions.size + this.#reserved + count > limit) {
      throw new SessionLimitError(
        errorCode.tooManySessions,
        `This connection already has ${limit.toLocaleString("en-GB")} sessions that are not archived, its most. Archive some to make room.`,
      );
    }
  }

  #refuseArchived(live: Live, done: "pinned" | "snoozed"): void {
    if (live.record.archivedAt !== null) {
      throw new MethodError(
        errorCode.sessionArchived,
        `The session is archived, so it cannot be ${done}`,
      );
    }
  }

  #change(live: Live, changed: Partial<SessionRecord>): void {
    const next: SessionRecord = { ...live.record, ...changed };
    inTransaction(this.#options.db, () => this.#store.updateSession(next));
    live.record = next;
    this.#put(live);
  }

  /** Lets the sessions go on whose turn, or what ran in the background, the restart cut off. */
  goOnAfterRestart(): void {
    for (const id of this.#store.delayedQueues()) this.resumeQueue(id);
    const ids = this.#cutOff.sessions.filter((id) => this.#goesOn(this.#sessions.get(id)?.record));
    for (const id of this.#cutOff.compactions)
      if (!ids.includes(id)) this.#cutOff.forgetCompaction(id);
    if (!ids.length) return;
    for (const id of ids) {
      if (
        this.#cutOff.left(id)?.turn === undefined &&
        this.#cutOff.instead(id) === undefined &&
        !this.#cutOff.compactsAgain(id)
      )
        continue;
      try {
        this.setHold(id, {
          reason: "Goes on after a restart",
          until: this.#clock.now() + goOnAfterMs + goOnWithinMs,
        });
      } catch (error) {
        if (!(error instanceof MethodError) || error.code !== errorCode.limitReached) throw error;
        continue;
      }
      this.#goOnHolds.set(id, this.#get(id).hold);
    }
    this.#goOnTimer = this.#clock.setTimeout(() => {
      for (const id of ids)
        this.#goOn(id)
          .finally(() => this.#endGoOnHold(id))
          .catch(this.#escalate);
    }, goOnAfterMs);
  }

  #endGoOnHold(id: string): void {
    const hold = this.#goOnHolds.get(id);
    this.#goOnHolds.delete(id);
    const live = this.#find(id);
    if (hold && live?.hold === hold) this.#endHold(live);
  }

  #goesOn(record: SessionRecord | undefined): boolean {
    if (!record || record.archivedAt !== null) return false;
    const { id } = record;
    if (this.#options.pause?.of(id)) return false;
    const left = this.#cutOff.left(id);
    const deferred = this.#cutOff.instead(id) !== undefined;
    const compacts = this.#cutOff.compactsAgain(id) !== undefined;
    const adapter = this.#findAdapter(record.agent);
    return (
      (deferred
        ? ["done", "stopped", "error"].includes(record.state)
        : left?.turn === "goes-on" || compacts
          ? record.state === "stopped"
          : record.state === "done" && !!left?.works.length) &&
      (deferred || !record.parent) &&
      (!record.worktree || record.worktree.state === "ready") &&
      adapter !== undefined &&
      (deferred || !compacts || (adapter.capabilities.compact && record.reference !== undefined)) &&
      !this.#cutOff.isStopping(id) &&
      (deferred || compacts || !this.#cutOff.wentOn(id))
    );
  }

  async #goOn(id: string): Promise<void> {
    let resumed = false;
    try {
      while (!this.#closed) {
        const claim = this.#claims.get(id);
        if (claim) {
          await claim.done;
          continue;
        }
        if (!this.#goesOn(this.#sessions.get(id)?.record)) return;
        const retry = await this.inWorktree(id, async () => {
          if (this.#closed) return false;
          if (this.#claims.has(id)) return true;
          if (!this.#goesOn(this.#sessions.get(id)?.record)) return false;
          const instead = this.#cutOff.instead(id);
          if (instead !== undefined) {
            const { pending } = this.send({ session: id, text: instead, [deferredDenial]: true });
            if (pending) await pending;
            resumed = true;
            return false;
          }
          const compaction = this.#cutOff.compactsAgain(id);
          if (compaction) {
            const { pending } = this.compact({ session: id }, compaction);
            if (pending) await pending;
            this.#options.log(
              `Session ${id} compacts again, because the restart cut off its compaction`,
            );
            return false;
          }
          const left = this.#leftOff(id);
          if (!left) return false;
          this.#goOnWith(this.#get(id), left);
          this.#options.log(
            `Session ${id} goes on, because the restart cut off ${left.turn ? "its turn" : "its background work"}`,
          );
          return false;
        });
        if (!retry) return;
      }
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#options.log(`Session ${id} did not go on after the restart: ${error.code}`);
    } finally {
      const child = this.#sessions.get(id);
      if (!child?.turn && !this.#closed) this.#cutOff.forgetCompaction(id);
      if (
        !resumed &&
        !this.#closed &&
        child?.record.parent &&
        this.#cutOff.instead(id) !== undefined
      ) {
        const parent = this.#get(child.record.parent);
        const line = `Subagent "${this.#childTitle(child, parent)}" (${id}) could not resume after the restart. Its instructions are still waiting.`;
        this.#push(id, parent, { text: line, notice: line });
      }
      if (child && !child.turn && !this.#closed) this.#endCutStarterTurn(child);
    }
  }

  /** Begins the turn that goes on with what was cut off. */
  #goOnWith(live: Live, left: LeftOff): void {
    const { message } = left;
    const again = message !== undefined && live.record.reference === undefined;
    const text =
      message && !left.byPerson && (again || message.combined)
        ? message.text
        : cutOffPrompt(left, message?.text);
    const attachments = this.#stillStored(live, message?.attachments ?? []);
    this.#startTurn(
      live,
      this.adapter(live.record.agent),
      { kind: "message", text, automatic: "restart", attachments, left: { ...left, again } },
      { lastActivity: this.#clock.now() },
    );
  }

  /** What a restart cut off in the session, with what its last turn was in the middle of. */
  #leftOff(id: string, replacing = false): LeftOff | undefined {
    const left = this.#cutOff.left(id);
    if (replacing) return left?.works.length ? { works: left.works } : undefined;
    if (!left?.turn) return left;
    const last = this.#cutTurn(id);
    const isNew = this.#get(id).record.reference === undefined;
    return { ...left, ...last, again: isNew && last.message !== undefined };
  }

  #cutTurn(id: string) {
    return this.#lastTurn(id, (message) => this.#options.aside?.(id, message));
  }

  #restartContext(
    id: string,
    prompt: string,
    message: CutMessage,
    history?: string,
  ): RestartContext {
    const seqs = message.combined ? this.#cutOff.missed(id) : [];
    if (!seqs.length && message.seq !== undefined) seqs.push(message.seq);
    const sent = this.#store.messagesAt(id, seqs);
    const words = sent.length
      ? sent.reduce((total, item) => total + characters(item.text), 0)
      : characters(message.text);
    const handover = history ? characters(history) : 0;
    return { handover, notes: characters(prompt) - words - handover };
  }

  #lastTurn(id: string, asideOf?: (message: SentWords) => string | undefined) {
    const { bodies } = this.#store.page(id);
    return lastTurn(
      bodies.map((body) => JSON.parse(body) as { kind?: string }),
      this.#cutOff.recovery(id),
      asideOf,
    );
  }

  /** Those of `wanted` that the agent can still get in one message with `beside`. */
  #stillStored(
    live: Live,
    wanted: readonly string[],
    beside: readonly StoredAttachment[] = [],
  ): StoredAttachment[] {
    const { id, agent } = live.record;
    let bytes = beside.reduce((sum, { size }) => sum + size, 0);
    return wanted.slice(0, maxMessageAttachments - beside.length).flatMap((attachment) => {
      try {
        const takes = takenKinds(this.adapter(agent));
        const found = this.#options.attachments.check([attachment], agent, takes, true);
        this.#options.attachments.requireFiles(found);
        bytes += found.reduce((sum, { size }) => sum + size, 0);
        return bytes > maxMessageAttachmentBytes ? [] : found;
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        this.#options.log(`Session ${id} goes on without an attachment: ${error.code}`);
        return [];
      }
    });
  }

  /** Forgets each wait for a usage limit that is no longer in the database. */
  cancelContinues() {
    const waiting = this.#store.continuing();
    for (const live of [...this.#sessions.values(), ...this.#heldArchived.values()]) {
      if (live.record.continueAt === null || waiting.has(live.record.id)) continue;
      live.record.continueAt = null;
      this.#put(live);
    }
    this.#continues.schedule();
  }

  async #continue(id: string, at: number) {
    while (!this.#closed) {
      const claim = this.#claims.get(id);
      if (claim) {
        await claim.done;
        continue;
      }
      const retry = await this.inWorktree(id, async () => {
        if (this.#closed) return;
        if (this.#claims.has(id)) return true;
        const live = this.#get(id);
        const now = this.#clock.now();
        if (live.record.continueAt !== at || now < at) return;
        if (this.#options.pause?.of(id) === "paused")
          return this.#change(live, { continueAt: null });
        const adapter = this.#findAdapter(live.record.agent);
        let reason: string | undefined =
          dropReason(live.record, now) ??
          (this.#hasNoAwayMode(live) ? "its agent does not offer its permission mode" : undefined);
        if (!reason && adapter) {
          try {
            const pending = this.#prepareTurnMode(live, () => {});
            if (pending) {
              await pending;
              return true;
            }
            this.#startTurn(
              live,
              adapter,
              { kind: "message", text: continueText, automatic: "limit-reset", attachments: [] },
              { lastActivity: now, snoozedUntil: null },
            );
            return;
          } catch (error) {
            if (!(error instanceof MethodError)) throw error;
            if (live.record.continueAt !== at) return;
            reason = "the session could not start a turn. " + error.message;
          }
        }
        const text =
          "Whaleshark did not continue this session because " +
          (reason ?? "the agent is unavailable") +
          ".";
        const next = { ...live.record, continueAt: null };
        live.timeline.commit(() => {
          live.timeline.addNow(randomUUID(), { kind: "notice", text }, now);
          next.seq = live.timeline.seq;
          this.#store.updateSession(next);
        });
        live.record = next;
        this.#put(live);
      });
      if (!retry) return;
    }
  }

  #scheduleWake(): void {
    this.#clock.clearTimeout(this.#wakeTimer);
    this.#wakeTimer = undefined;
    const next = this.#store.nextSnooze();
    if (next === undefined) return;
    const delay = Math.min(next - this.#clock.now(), wakeCheckMs);
    this.#wakeTimer = this.#clock.setTimeout(() => this.#guard(() => this.#wakeDue()), delay);
  }

  #wakeDue(): void {
    this.#wakeTimer = undefined;
    const now = this.#clock.now();
    for (const id of this.#store.snoozesDue(now)) {
      this.#wake(this.#get(id), now, "timer");
      this.#logWoken(id);
    }
    this.#scheduleWake();
  }

  #wake(live: Live, now: number, cause: "timer" | "manual"): void {
    live.record = inTransaction(this.#options.db, () => this.#saveWake(live.record, now, cause));
    this.#put(live);
  }

  #saveWake(record: SessionRecord, now: number, cause: "timer" | "manual"): SessionRecord {
    const mark =
      cause === "timer" &&
      !record.parent &&
      (!record.schedule || record.kept) &&
      record.archivedAt === null &&
      !this.#options.mission?.(record.id, record.parent);
    const next = { ...record, snoozedUntil: null };
    if (mark) {
      next.wokeAt = now;
      next.unread = afterActivity(record.unread, record.seq);
    } else {
      this.#options.db
        .prepare("INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)")
        .run("manualWake/" + record.id, String(now));
    }
    this.#store.updateSession(next);
    return next;
  }

  #logWoken(id: string): void {
    this.#options.log(`Woke session ${id}: its snooze ended`);
  }

  #moveState(record: SessionRecord): SessionMove | undefined {
    const current = this.#computerMoves.get(record.id);
    if (current || !record.archiveGroup || record.archivedAt === null) return current;
    const item = this.#store.item(record.id, record.archiveGroup);
    if (!item) return;
    const line = sessionMoveItemSchema.safeParse(JSON.parse(item.body)).data;
    if (line?.direction === "to") {
      const { name, computer, session } = line;
      return { step: "done", name, computer, session };
    }
  }

  #entity(record: SessionRecord, seq: number): Result<"sessions.get">["sessions"][number] {
    const live = this.#find(record.id);
    const data = live
      ? this.#data(live)
      : session(
          record,
          undefined,
          this.#store.queueLength(record.id),
          undefined,
          undefined,
          this.#restingLines.read(record),
        ).data;
    if (!live) {
      const move = this.#moveState(record);
      if (move) data.move = move;
    }
    return { kind: "session", id: record.id, seq, data };
  }

  #projectOf(live: Live): { path: string; trust: ProjectTrust } | undefined {
    return this.#options.projects.get(live.record.project);
  }

  /** The folder where its agent starts. */
  #folderOf(live: Live) {
    const { worktree } = this.#owner(live.record.id).record;
    return worktree?.sessionFolder ?? this.#projectOf(live)?.path ?? "";
  }

  /** Whether a person has to decide about trust before the session's agent starts. */
  async #mustAsk(live: Live): Promise<boolean> {
    if (this.#projectOf(live)?.trust !== "ask") return false;
    const holds = (await this.#options.holdsSomethingToTrust?.(this.#folderOf(live))) ?? true;
    live.needsNoTrust = !holds;
    return holds && this.#projectOf(live)?.trust === "ask";
  }

  /** Whether what the project's folder brings along may run in the session. */
  isTrusted(project: string, session: string): boolean {
    const trust = this.#options.projects.get(project)?.trust;
    return (
      trust === "trusted" || (trust === "ask" && this.#sessions.get(session)?.needsNoTrust === true)
    );
  }

  hasAgentWork(agent: string): boolean {
    for (const live of this.#sessions.values()) {
      if (live.record.agent !== agent) continue;
      if (
        worksOrRuns(live) ||
        turnRuns(live.record.state) ||
        this.#hasRunningSubagents(live) ||
        live.stoppingSubagents.size ||
        this.#options.sideChatWorking?.(live.record.id)
      )
        return true;
    }
    return false;
  }

  hasRunningTurn(agent: string): boolean {
    for (const live of this.#sessions.values()) {
      if (live.record.agent === agent && (live.turn !== undefined || turnRuns(live.record.state)))
        return true;
    }
    return false;
  }

  /** Fails with `unknown_agent` when no adapter has the id. */
  adapter(agent: string): AgentAdapter {
    const adapter = this.#findAdapter(agent);
    if (!adapter) {
      const removed = this.#options.removedAgent?.(agent);
      if (removed) throw new MethodError(errorCode.unknownAgent, `${removed} was removed.`);
      throw new MethodError(
        errorCode.unknownAgent,
        `This server has no agent with the id ${quote(agent, 64)}`,
      );
    }
    return adapter;
  }

  #startMode(
    agent: string,
    requested: PermissionMode | undefined,
    ofProject: PermissionMode | undefined,
  ): PermissionMode {
    const { modes, defaultMode } = this.#options;
    if (requested !== undefined) {
      if (!modes.offers(agent, requested)) {
        throw new MethodError(errorCode.modeUnavailable, modeNotOffered(agent, requested));
      }
      return requested;
    }
    const offered = modes.offered(agent).map((offer) => offer.mode);
    const mode = chooseMode(offered, ofProject ?? defaultMode());
    if (mode === undefined && offered.length) {
      throw new MethodError(errorCode.modeUnavailable, defaultModeNotOffered);
    }
    if (mode === undefined) {
      throw new MethodError(
        errorCode.modeUnavailable,
        `The agent ${quote(agent, 64)} offers no permission mode now`,
      );
    }
    return mode;
  }

  #movingSources = new Map<string, Set<string>>();

  #folder(live: Live | string) {
    const path =
      typeof live === "string"
        ? live
        : (this.#owner(live.record.id).record.worktree?.sessionFolder ??
          this.#options.projects.get(live.record.project)?.path);
    if (!path) return;
    try {
      return realpathSync.native(path);
    } catch {
      return path;
    }
  }

  #movingSource(live: Live | string) {
    if (!this.#movingSources.size) return false;
    const path = this.#folder(live);
    for (const [root, independent] of this.#movingSources) {
      if (path && isInside(path, root) && !independent.has(path)) return true;
    }
    return false;
  }

  #refuseSource(live: Live | string) {
    if (this.#movingSource(live)) throw changeInProgress();
  }

  moveBlocksDelivery(target: Schedule["target"]) {
    if (target.kind === "new") {
      const project = this.#options.projects.get(target.project);
      return !target.worktree && !!project && this.#movingSource(project.path);
    }
    if (this.#claims.get(target.session)?.move) return true;
    const live = this.#sessions.get(target.session);
    return !!live && this.#movingSource(live);
  }

  async protectSource<T>(
    root: string,
    matches: (folder: string) => Promise<boolean>,
    work: () => Promise<T>,
    mode: "manual" | "automatic" = "manual",
  ) {
    const independent = new Set<string>();
    if (this.#movingSources.has(root)) throw changeInProgress();
    this.#movingSources.set(root, independent);
    try {
      const paths = new Set<string>();
      for (const live of this.#sessions.values()) {
        const path = this.#folder(live);
        if (path && isInside(path, root) && path !== root) paths.add(path);
      }
      for (const path of paths)
        if (existsSync(path) && !(await matches(path))) independent.add(path);
      let count = 0;
      for (const live of this.#sessions.values()) {
        const working =
          mode === "automatic"
            ? worksOrRuns(live) ||
              live.timeline.hasRunningSubagent() ||
              this.#options.sideChatWorking?.(live.record.id) ||
              [...this.#starting].some((start) => start.parent === live.record.id)
            : live.turn || live.hold;
        if (!working && !this.#schedules?.hasDelivery(live.record.id)) continue;
        const path = this.#folder(live);
        if (path && isInside(path, root) && !independent.has(path)) count++;
      }
      if (count)
        throw new MethodError(
          errorCode.sessionBusy,
          `Another session is working in this folder (${count})`,
        );
      return await work();
    } finally {
      this.#movingSources.delete(root);
      this.#schedules?.resumeMoves();
    }
  }

  #movedFrom(project: string, session: string) {
    return (folder: string, forkOf?: string) =>
      this.#options.projects.get(project)?.path === folder ||
      (forkOf !== undefined &&
        !!this.#options.db
          .prepare(`SELECT 1 FROM sessions s JOIN worktrees w ON w.id=s.worktree_id
            WHERE s.project_id=?1 AND w.session_folder=?2 AND (
              (s.agent='opencode' AND s.agent_reference=?3) OR EXISTS (
                SELECT 1 FROM turn_points WHERE session_id=s.id AND agent_reference=?3
              )
            )`)
          .get(project, folder, forkOf)) ||
      !!this.#options.db
        .prepare("SELECT 1 FROM settings WHERE name IN (?, ?)")
        .get(previousFolderKey(project, folder), previousFolderKey("session/" + session, folder));
  }

  async #checkResume(agent: string, canResume?: boolean) {
    const adapter = this.#findAdapter(agent);
    const resume = canResume ?? adapter?.canResumeInAnotherFolder;
    if (resume === undefined || resume === true) return;
    if (
      resume &&
      (await resume({
        ...agentEnvironment(await this.#options.environment(), agent, this.#options.variables),
        signal: AbortSignal.timeout(120_000),
      }))
    )
      return;
    throw new MethodError(
      errorCode.notAllowed,
      `${adapter?.name ?? "This program"} cannot resume this conversation in another folder. Keep it here.`,
    );
  }

  async #requireResume(ids: string[]) {
    const chats = this.#options.db.prepare(
      `SELECT DISTINCT agent FROM side_chats WHERE session_id=? AND ${activeSideChat} AND agent_reference IS NOT NULL`,
    );
    for (const id of ids) {
      if (this.#options.sideChatWorking?.(id))
        throw new MethodError(
          errorCode.sessionBusy,
          "Wait for the side chat to finish before moving.",
        );
      for (const chat of chats.all(id)) await this.#checkResume(String(chat.agent));
      const live = this.#find(id);
      const record = live?.record ?? this.#store.session(id);
      if (
        record &&
        (live?.adapter?.canResume === false ||
          record.reference ||
          record.copyOf ||
          record.wentBack?.session.reference ||
          record.wentBack?.session.copyOf)
      )
        await this.#checkResume(record.agent, live?.adapter?.canResume);
    }
  }

  #requireRecoverableAgents(id: string) {
    this.#options.checkSideChatRecovery?.(id);
    const live = this.#find(id);
    if (live?.adapter && (!live.record.reference || live.adapter.canResume === false)) {
      const agent = this.#findAdapter(live.record.agent)?.name ?? "This program";
      throw new MethodError(
        errorCode.notAllowed,
        `${agent} cannot resume this conversation after it closes. Restore the original folder and check again.`,
      );
    }
  }

  usesProjectFolder(id: string) {
    return !this.#store.session(folderOwner(this.#options.db, id))?.worktree;
  }

  #projectUsers(project: string) {
    return projectSessionIds(this.#options.db, project).filter((id) => this.usesProjectFolder(id));
  }

  async checkRelocation(project: string, trustChanged: boolean) {
    const checkIdle = () => {
      this.#refuseProjectRemoval(project);
      const affected = trustChanged
        ? projectSessionIds(this.#options.db, project)
        : this.#projectUsers(project);
      for (const id of affected) {
        const live = this.#find(id);
        this.#refusePendingChange(id);
        if (
          live?.turn ||
          live?.hold ||
          live?.replacing ||
          live?.background.running.length ||
          this.#options.sideChatWorking?.(id) ||
          this.#closing.has(id) ||
          live?.switching.size
        )
          throw changeInProgress();
        this.#requireRecoverableAgents(id);
      }
    };
    checkIdle();
    await this.#requireResume(this.#projectUsers(project));
    return checkIdle;
  }

  async recoverFolder(
    params: ParsedParams<"sessions.continueWithoutFolder"> | ParsedParams<"sessions.moveToFolder">,
    checkFolder: () => void,
    bind: (worktree: SessionWorktree | null) => string,
  ) {
    const { session, project } = params;
    const moving = "destination" in params;
    const release = this.claimMove(session, moving);
    try {
      const check = () => {
        const live = this.#moveOwner(session, moving);
        if (moving) {
          const { schedule, startedBy, worktree } = live.record;
          if (schedule || startedBy || this.#options.mission?.(session, live.record.parent))
            throw new MethodError(
              errorCode.notAllowed,
              "Only your own top-level sessions can change folders.",
            );
          if (worktree && (worktree.owner || this.#sharesWorktree(session)))
            throw new MethodError(errorCode.notAllowed, "Another session uses this worktree.");
          this.#refuseProjectRemoval(params.destination);
          const path = this.#options.projects.get(params.destination)?.path;
          if (path) this.#refuseSource(path);
        }
        if (live.record.project !== project || live.record.parent || this.#owner(session) !== live)
          throw new MethodError(errorCode.notAllowed, "This session does not own that folder.");
        this.#refuseProjectRemoval(project);
        this.#refuseSource(live);
        this.#checkSwitch(session, "anew");
        if (
          this.#closed ||
          live.replacing ||
          (moving && live.unconfirmedCommands) ||
          live.background.running.length ||
          openRequests(live).length ||
          this.#options.sideChatWorking?.(session) ||
          this.#schedules?.hasDelivery(session)
        )
          throw changeInProgress();
        this.adapter(live.record.agent);
        checkFolder();
        this.#requireRecoverableAgents(session);
        return live;
      };
      check();
      await this.#closeForMove([session]);
      const live = check();
      const next = bind(live.record.worktree);
      live.record = { ...live.record, project: next, worktree: null };
      this.#syncLinks(live);
      live.needsNoTrust = false;
      this.#commands.clearWhere((id) => id === session);
      this.#put(live);
      return { project: next };
    } finally {
      release();
    }
  }

  closeForPromotion(project: string) {
    return this.#closeForMove(this.#projectUsers(project));
  }

  async #closeForMove(ids: string[]) {
    await this.#requireResume(ids);
    for (const id of ids) {
      await this.#options.closeSideChats?.(id);
      await this.#closing.get(id);
      const member = this.#find(id);
      if (member) await this.#closeAgent(member, "its session is moving to another folder");
    }
  }

  #moveOwner(id: string, allowWorktree = false) {
    const live = this.#get(id);
    if (live.record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived");
    if (!allowWorktree && this.#owner(id).record.worktree)
      throw new MethodError(errorCode.invalidParams, "This session already has a worktree");
    return live;
  }

  #refusePendingChange(id: string) {
    this.#refuseClaim(id);
    if (this.#schedules?.hasDelivery(id)) throw changeInProgress();
  }

  #personWrote(live: Live) {
    const { id } = live.record;
    if (this.#proposals.delete(id)) {
      this.#put(live);
      this.addNotice(id, "Your new message cancelled the move. This session stays here.");
    }
    this.#options.personWrote?.(id);
  }

  readonly #proposals = new Map<string, MoveProposal>();

  hasMoveProposal(id: string) {
    return this.#proposals.has(id);
  }

  decideMove({ session, id, decision, computer }: ParsedParams<"sessions.decideMove">) {
    const proposal = this.#proposals.get(session);
    if (
      !proposal ||
      proposal.id !== id ||
      (proposal.state === "accepted") !== (decision === "cancel") ||
      (decision === "accept" && !computer)
    )
      throw new MethodError(errorCode.sessionBusy, "This move proposal has changed.");
    const live = this.#get(session);
    if (decision === "accept")
      this.#proposals.set(session, { ...proposal, state: "accepted", computer });
    else this.#proposals.delete(session);
    this.#put(live);
    if (decision !== "accept" && !live.turn) this.#drain(live);
    return {};
  }

  async resumeMove(session: string) {
    try {
      await this.send({
        session,
        text: "Continue the work requested in the conversation on this computer, starting from the last completed answer. Keep the existing permission limits.",
      }).pending;
    } catch {
      this.addNotice(
        session,
        "The agent couldn’t continue after the move. Send a message here to continue.",
      );
    }
  }

  readonly #computerMoves = new Map<string, SessionMove>();

  checkComputerMove(id: string) {
    if (this.#claims.get(id)?.computer) throw changeInProgress();
  }

  moveLive(id: string, packing = false) {
    const live = this.#get(id);
    let changing = false;
    try {
      const claimed = packing && this.#claims.get(id)?.computer;
      if (!claimed) this.#refusePendingChange(id);
      this.#refuseSource(live);
      this.#refuseProjectRemoval(live.record.project);
      if (!claimed && !(packing && live.turn && this.#proposals.has(id)))
        this.#checkSwitch(id, "move");
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      changing = true;
    }
    return {
      changing:
        changing || !!live.replacing || (!live.record.parent && live.record.archivedAt !== null),
      question: openRequests(live).length > 0,
      turn: !!(live.turn || live.hold),
      background: live.background.running.length,
    };
  }

  moveRefusal(
    id: string,
  ): Extract<Result<"sessions.inspectMove">, { state: "refused" }> | undefined {
    const live = this.#get(id);
    const { parent, startedBy } = live.record;
    if (this.#options.projects.get(live.record.project)?.withoutFolder)
      return {
        state: "refused",
        reason: "changing",
        message: "Choose a folder for this workspace before moving.",
      };
    if (parent)
      return {
        state: "refused",
        reason: "subagent",
        message: "A subagent cannot move separately.",
      };
    if (startedBy && readAwaySession(startedBy))
      return {
        state: "refused",
        reason: "away",
        message: "Another computer asked for this session.",
      };
    if (this.#options.mission?.(id, parent))
      return {
        state: "refused",
        reason: "mission",
        message: "This session belongs to a project coordinator.",
      };
    const state = this.moveLive(id);
    if (state.question)
      return { state: "refused", reason: "question", message: "Answer the open question first." };
    if (state.turn)
      return { state: "refused", reason: "turn", message: "Wait for the turn to finish." };
    if (state.changing)
      return {
        state: "refused",
        reason: "changing",
        message: "Wait for the session to finish changing or unarchive it first.",
      };
    try {
      this.#checkSwitch(id, "anew");
      for (const key of this.#tree(id)) if (this.#options.away?.running(key)) throw busySubagents();
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      return {
        state: "refused",
        reason: "subagent-running",
        message: "Wait for the subagents to finish.",
      };
    }
  }

  async moveChoice(
    wanted: ParsedParams<"sessions.expectMove">["wanted"],
    checks: Pick<AgentChecks, "get">,
    refreshed = new Set<string>(),
  ) {
    const { agent, model, thinkingLevel } = wanted;
    const adapter = this.adapter(agent);
    const { modes, models } = this.#options;
    if ((await checks.get(adapter)).state !== "ready") return;
    const mode = chooseMode(
      modes.offered(agent).map((one) => one.mode),
      wanted.mode,
    );
    if (!mode) return;
    const choice = {
      agent,
      mode,
      ...(agent === "claudecode" && wanted.ultracode && { ultracode: true }),
    };
    if (model && adapter.capabilities.models) {
      for (const level of new Set([thinkingLevel, null])) {
        const refresh = !refreshed.has(agent);
        try {
          const offered = await models.checkChoice(
            adapter,
            model,
            level,
            false,
            refresh ? "now" : undefined,
          );
          if (refresh) refreshed.add(agent);
          const fast =
            wanted.fast &&
            offered?.fast &&
            (agent === "codex" || agent === "claudecode" || agent === "pi");
          return { ...choice, model, thinkingLevel: level, ...(fast && { fast: true }) };
        } catch (error) {
          if (!(error instanceof MethodError && error.code === errorCode.modelUnavailable))
            throw error;
          if (refresh) refreshed.add(agent);
        }
      }
    }
    return { ...choice, model: null, thinkingLevel: null };
  }

  claimComputerMove(id: string, proposal?: string, computer?: string) {
    const current = this.#proposals.get(id);
    if (
      proposal &&
      (current?.id !== proposal || current.state !== "accepted" || current.computer !== computer)
    )
      throw new MethodError(errorCode.sessionBusy, "This move is no longer approved.");
    const { project, mode } = this.#get(id).record;
    const release = this.#claimTreeMove([...this.#tree(id)], true);
    this.#proposals.delete(id);
    return { release, project, mode };
  }

  showMove(id: string, state?: SessionMove) {
    if (state) this.#computerMoves.set(id, state);
    else this.#computerMoves.delete(id);
    this.#put(this.#get(id));
  }

  publishMove(id: string) {
    for (const key of this.#tree(id)) {
      if (this.#find(key)) continue;
      const live = this.#get(key);
      if (live.record.archivedAt === null) this.#sessions.set(key, live);
      else this.#countArchived(1);
      this.#put(live);
    }
    this.#queuedEverywhere = this.#store.queuedCount();
  }

  claimMove(id: string, allowWorktree = false) {
    this.#refusePendingChange(id);
    const live = this.#moveOwner(id, allowWorktree);
    if (live.turn || live.hold) throw changeInProgress();
    this.#checkSwitch(id, "move");
    return this.#claimTreeMove([id]);
  }

  #claimTreeMove(ids: string[], computer = false) {
    let resolve!: () => void;
    const done = new Promise<void>((release) => {
      resolve = release;
    });
    for (const id of ids) this.#claims.set(id, { done, move: true, computer, cancel: resolve });
    return () => {
      for (const id of ids) this.#claims.delete(id);
      resolve();
      this.#schedules?.resumeMoves();
    };
  }

  moveOwner(id: string) {
    const live = this.#moveOwner(id);
    return {
      project: live.record.project,
      scrub: live.secrets.snapshot(),
      title: live.record.title,
      close: () => this.#closeForMove([id, ...this.#store.descendants(id, true)]),
      publish: (worktree: SessionWorktree) => {
        live.record = { ...live.record, worktree };
        if (live.record.search?.branch) this.#syncLinks(live);
        this.#put(live);
        return { id, data: this.#data(live) };
      },
    };
  }

  async #requestMove(
    params: ParsedParams<"sessions.moveToWorktree">,
    signal: AbortSignal,
    started: number,
  ) {
    const { session } = params;
    const moves = this.#options.moves;
    const active = () => activeSender({ [sender]: { session, signal } });
    active();
    const live = this.#moveOwner(session);
    const turn = live.turn;
    if (!turn || turn.stop || !moves) throw changeInProgress();
    await moves.preflight(live.record.project, signal, started);
    active();
    if (live.turn !== turn || turn.stop || this.#closed) throw changeInProgress();
    this.#moveOwner(session);
    active();
    turn.move = () => moves.run(params);
    return { pending: true };
  }

  async #moveAfterTurn(live: Live, move: NonNullable<Turn["move"]>) {
    const scrub = live.secrets.snapshot();
    const notice = (text: string) =>
      this.addNotice(live.record.id, cutString(scrub(text), maxNoticeLength));
    let result;
    try {
      result = await move();
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      notice("Worktree move: " + error.message);
      return;
    }
    notice(
      `Moved ${result.moved.paths} paths to ${result.session.data.worktree?.branch}, including ${result.moved.untrackedBytes} untracked bytes. Copied ${result.copied.files} ignored files and skipped ${result.copied.skippedCount}. Left ${result.left.count} paths and ${result.submodules.count} submodules in place.`,
    );
    if (!this.#closed) this.#drain(live);
  }

  #claims = new Map<
    string,
    {
      done: Promise<void>;
      cancel: () => void;
      move?: boolean;
      computer?: boolean;
      /** The agent starts anew for a message that goes first, so another one waits for that. */
      sends?: boolean;
    }
  >();
  #closing = new Map<string, Promise<void>>();

  #refuseClaim(id: string) {
    if (!this.#claims.size) return;
    let at: string | null | undefined = id;
    for (let depth = 0; at && depth <= 8 && !readAwaySession(at); depth++) {
      if (this.#claims.has(at)) throw changeInProgress();
      at = this.#get(at).record.parent;
    }
  }

  #checkSwitch(id: string, change: "switch" | "move" | "anew" = "switch") {
    const live = this.#get(id);
    if (live.turn?.requests.size) throw answerFirst();
    if (live.turn)
      throw new MethodError(
        errorCode.sessionBusy,
        "Wait for the agent to finish, or stop it, before switching.",
      );
    if (live.hold)
      throw new MethodError(
        errorCode.sessionBusy,
        "An agent holds this session working. Stop it before switching.",
      );
    if (this.#removals.has(this.#owner(id).record.id)) throw changeInProgress();
    const tree = new Set(this.#tree(id));
    for (const key of tree) {
      const member = this.#find(key);
      if (
        this.#stopping.has(key) ||
        this.#closing.has(key) ||
        (member?.adapter &&
          (this.#lateSwitches.mode.has(member.adapter) ||
            this.#lateSwitches.model.has(member.adapter))) ||
        (member?.opening && !member.turn) ||
        member?.switching.size ||
        (key !== id && this.#claims.has(key))
      )
        throw changeInProgress();
    }
    if (live.record.parent) {
      this.#refuseClaim(live.record.parent);
      try {
        this.#parentMode(live);
      } catch (error) {
        if (error instanceof ActionError) throw changeInProgress();
        throw error;
      }
    }
    if (change === "move") return live;
    for (const key of tree) {
      const member = this.#find(key);
      if (
        member &&
        (member.turn ||
          member.hold ||
          member.timeline.hasRunningSubagent() ||
          member.stoppingSubagents.size)
      )
        throw busySubagents();
    }
    for (const start of this.#starting) {
      if (tree.has(start.parent) || start.child === id) throw busySubagents();
    }
    if (change !== "anew" && (live.queue.length || this.#store.queueLength(id)))
      throw new MethodError(
        errorCode.sessionBusy,
        "Send or remove the queued messages before switching.",
      );
    return live;
  }

  #switchAgentMode(live: Live, adapter: AgentAdapter) {
    const parent = this.#parentMode(live);
    const ceiling = parent && higher(live.record.mode, parent) ? parent : live.record.mode;
    const offered = this.#options.modes
      .offered(adapter.id)
      .map((offer) => offer.mode)
      .filter((mode) => !higher(mode, ceiling));
    const mode = chooseMode(offered, ceiling);
    if (adapter.id === live.record.agent && mode !== live.record.mode)
      throw new MethodError(
        errorCode.modeUnavailable,
        "The current permission mode is unavailable.",
      );
    if (!mode)
      throw new MethodError(
        errorCode.modeUnavailable,
        cutString(adapter.name, maxAgentTextLength) +
          " offers no mode with this session's permissions or fewer. Change the session's mode first.",
      );
    return mode;
  }

  async switchAgent(
    params: ParsedParams<"sessions.switchAgent">,
    checks: Pick<AgentChecks, "get">,
  ): Promise<Result<"sessions.switchAgent">> {
    const live = this.#get(params.session);
    this.#refusePendingChange(params.session);
    if (refusalRequest(live)) throw answerFirst();
    return this.#changeAgent(params, checks);
  }

  /**
   * With `send`, an agent that knows nothing yet stays, and `send` runs right after the change, in the
   * same step, so that no other message comes first.
   */
  async #changeAgent(
    { session, agent, giveSummary }: ParsedParams<"sessions.switchAgent">,
    checks: Pick<AgentChecks, "get">,
    send?: () => void,
  ): Promise<Result<"sessions.switchAgent">> {
    const until = this.#clock.now() + 30_000;
    const { agent: old, project } = this.#get(session).record;
    this.#checkAgent({ agent, project }, "choice");
    if (Array.from(this.#claims.values()).filter((claim) => !claim.move).length >= 4)
      throw new MethodError(
        errorCode.sessionBusy,
        "Four agent switches are in progress. Try again shortly.",
      );
    const adapter = this.adapter(agent);
    const startAnew = giveSummary !== undefined;
    if (startAnew && old !== agent)
      throw new MethodError(errorCode.invalidParams, "The session now runs another agent.");
    if (!startAnew && old === agent)
      throw new MethodError(errorCode.invalidParams, "The session already runs this agent.");
    const previous = this.#checkSwitch(session, startAnew ? "anew" : "switch").adapter;
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reject!: (error: MethodError) => void;
    const timeout = new Promise<never>((_, fail) => {
      reject = fail;
    });
    const expired = new MethodError(
      errorCode.timedOut,
      "The agent switch took too long. Try again.",
    );
    let isReady = false;
    const claim = { done, cancel: () => reject(expired), sends: send !== undefined };
    this.#claims.set(session, claim);
    const timer = this.#clock.setTimeout(claim.cancel, Math.max(0, until - this.#clock.now()));
    const active = () => {
      if (this.#closed || this.#clock.now() >= until || this.#claims.get(session) !== claim)
        throw expired;
    };
    const current = (expected: AdapterSession | undefined) => {
      active();
      const live = this.#checkSwitch(session, startAnew ? "anew" : "switch");
      if (live.adapter !== expected) throw changeInProgress();
      this.#refuseWorktree(live);
      return live;
    };
    try {
      active();
      await Promise.race([this.inWorktree(session, active, undefined, active), timeout]);
      current(previous);
      active();
      const check = await Promise.race([checks.get(adapter), timeout]);
      const live = current(previous);
      if (check.state !== "ready") throw new MethodError(errorCode.agentUnavailable, check.message);
      this.#switchAgentMode(live, adapter);
      if (send && this.#knowsNothing(live)) {
        isReady = true;
        return {};
      }
      const seq = live.timeline.seq;
      const usualName = (id: string) => this.#findAdapter(id)?.name;
      const shownName = (id: string) =>
        usualName(id) && (this.#options.ownAgentName?.(id) ?? usualName(id));
      const previousName = shownName(old);
      const removedName = previousName ? undefined : this.#options.removedAgent?.(old);
      const from = {
        id: old,
        name: cutString(
          previousName ?? (removedName ? `${removedName} (removed)` : old),
          maxAgentTextLength,
        ),
      };
      const to = {
        id: agent,
        name: cutString(shownName(agent) ?? adapter.name, maxAgentTextLength),
      };
      let record;
      try {
        active();
        if (live.secrets.contains(from.name) || live.secrets.contains(to.name))
          throw new SwitchFailed();
        record =
          giveSummary === false
            ? { handover: noHandover, leftOut: 0, kept: 0 }
            : buildHandover(this.#store, session, live.secrets, usualName);
      } catch (error) {
        active();
        if (isStorageError(error)) throw error;
        throw new SwitchFailed();
      }
      active();
      if (live.adapter) {
        const closeBy = this.#clock.now() + modeSwitchMs;
        const deadline = this.#deadline();
        try {
          const closed = await Promise.race([
            this.#closeAgent(live, "its agent is changing"),
            deadline.expired,
            timeout,
          ]);
          if (closed === "timed-out" || this.#clock.now() >= closeBy) throw new SwitchFailed();
        } catch {
          active();
          throw new SwitchFailed();
        } finally {
          deadline.cancel();
        }
      }
      const latest = current(undefined);
      this.#checkAgent({ agent, project: latest.record.project }, "choice");
      if (latest.timeline.seq !== seq) throw changeInProgress();
      const mode = this.#switchAgentMode(latest, adapter);
      const changes = this.#modeChanges(latest, mode);
      const model = startAnew ? latest.record.model : null;
      const thinkingLevel = startAnew ? latest.record.thinkingLevel : null;
      const ultracode = startAnew ? latest.record.ultracode : undefined;
      const contextTier = startAnew ? latest.record.contextTier : undefined;
      const copilotAgent = startAnew ? latest.record.copilotAgent : undefined;
      const fast = startAnew ? latest.record.fast : undefined;
      const { handover, leftOut, kept } = record;
      const earlierAgents = [from, ...(latest.record.earlierAgents ?? [])]
        .filter(
          ({ id }, index, all) =>
            id !== agent && all.findIndex((other) => other.id === id) === index,
        )
        .slice(0, maxEarlierAgents);
      active();
      let removed: string[] = [];
      latest.timeline.commit(() => {
        const item = latest.timeline.addNow(
          randomUUID(),
          { kind: "agent-switch", from, to, handover, leftOut },
          this.#clock.now(),
        );
        this.#store.switchAgent(session, {
          agent,
          earlierAgents,
          model,
          thinkingLevel,
          fast,
          ultracode,
          contextTier,
          copilotAgent,
          mode,
          seq: item.seq,
          pendingHandover: giveSummary === false ? undefined : item.seq,
        });
        removed = this.#points.forgetLeft(session);
        this.#cutOff.clearMissed(session);
        for (const child of changes) this.#store.setMode(child.id, child.mode ?? child.limit);
      });
      if (latest.record.wentBack) this.#files?.discarded(session);
      this.#options.attachments.removeFiles(removed);
      latest.record = {
        ...latest.record,
        agent,
        earlierAgents,
        mode,
        seq: latest.timeline.seq,
        pendingHandover: giveSummary === false ? undefined : latest.timeline.seq,
        reference: undefined,
        copyOf: undefined,
        wentBack: undefined,
        model,
        thinkingLevel,
        ultracode,
        contextTier,
        copilotAgent,
        fast,
        context: null,
        plan: undefined,
        limit: undefined,
        continueAt: null,
        continueCount: 0,
      };
      if (startAnew && this.#cutOff.has(session))
        this.#cutOff.turnBegins(session, { goesOn: false, told: true });
      if (latest.unwrittenContext) this.#clock.clearTimeout(latest.unwrittenContext.timer);
      latest.unwrittenContext = undefined;
      latest.suggestion = undefined;
      latest.restingLine = undefined;
      latest.usageTurn = undefined;
      latest.pendingResult = undefined;
      this.#commands.clearWhere((id) => id === session);
      this.#continues.schedule();
      for (const change of changes.reverse()) {
        const child = this.#get(change.id);
        child.record = { ...child.record, mode: change.mode ?? change.limit };
        this.#modeChanged(child.record.id);
        void this.#closeAgent(child, "its parent’s permission mode changed");
        this.#put(child);
      }
      this.#options.agentChanged?.(session);
      this.#options.away?.modeChanged(session);
      this.#put(latest);
      this.#options.log(
        `Switched session ${session} from ${old} to ${agent}, kept ${kept} entries, left out ${leftOut}, ${characters(handover)} characters`,
      );
      isReady = true;
      return {};
    } finally {
      this.#clock.clearTimeout(timer);
      this.#claims.delete(session);
      try {
        if (isReady) send?.();
      } finally {
        release();
      }
    }
  }

  /** Whether the agent has had no message and is to be given no summary of earlier ones. */
  #knowsNothing({ record }: Live): boolean {
    const { id, reference, copyOf, wentBack, pendingHandover } = record;
    if (pendingHandover !== undefined) return false;
    if (this.#store.awaitingFirstMessage(id)) return true;
    return !reference && !copyOf && !wentBack && !this.#store.hasMessages(id);
  }

  #deadline(): { expired: Promise<"timed-out">; cancel: () => void } {
    let timer: unknown;
    const expired = new Promise<"timed-out">((resolve) => {
      timer = this.#clock.setTimeout(() => resolve("timed-out"), modeSwitchMs);
    });
    return { expired, cancel: () => this.#clock.clearTimeout(timer) };
  }

  #checkModels(adapter: AgentAdapter): void {
    if (!adapter.capabilities.models) {
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(adapter.id, 64)} offers no choice of model`,
      );
    }
  }

  #claimSwitch(live: Live, kind: SwitchKind): void {
    this.#refuseClaim(live.record.id);
    if (live.switching.has(kind)) {
      throw new MethodError(
        errorCode.sessionBusy,
        `The session is switching its ${kind}, so it cannot switch it again yet`,
      );
    }
    live.switching.add(kind);
  }

  async #switch(live: Live, change: Switch, params: object = {}): Promise<void> {
    let deadline = this.#deadline();
    try {
      if (live.opening) {
        const outcome = await Promise.race([live.opening.done, deadline.expired]);
        if (outcome === "timed-out") throw this.#switchTimedOut(change.target);
      }
      if (change.kind === "model" && live.replacingProcess) {
        deadline.cancel();
        const result = await live.replacingProcess;
        if (result.outcome !== "switched")
          throw this.#switchFailed(live, change.target, result.text);
        deadline = this.#deadline();
      }
      const source = activeSender(params);
      const adapter = live.adapter;
      if (adapter === undefined) {
        change.store();
        return;
      }
      const replacement = change.kind === "mode" && adapter.replacesProcessOnModeChange;
      if (replacement) deadline.cancel();
      const switching = change.run(adapter);
      if (replacement) live.replacingProcess = switching;
      const result = replacement
        ? await switching
        : await Promise.race([switching, deadline.expired]);
      if (result === "timed-out") {
        this.#closeOnLateSwitch(live, adapter, switching, change, !!source);
        throw this.#switchTimedOut(change.target);
      }
      try {
        activeSender(params);
      } catch (error) {
        if (result.outcome === "switched") this.#closeSwitched(live, adapter, change.kind);
        throw error;
      }
      if (live.adapter !== adapter) {
        throw this.#switchFailed(live, change.target, "The agent ended before it switched");
      }
      if (result.outcome === "failed")
        throw this.#switchFailed(
          live,
          change.target,
          source ? "The agent could not switch model" : result.text,
        );
      if (result.outcome === "refused" && result.unlisted && adapter.canResume !== false) {
        void this.#reopen(live, "it did not know the model its session now uses");
      } else if (result.outcome === "refused") {
        throw change.refused(
          cutString(live.secrets.scrubCut(diagnostic(result.text)), maxAgentTextLength),
        );
      }
      change.store();
    } finally {
      if (change.kind === "mode") {
        live.replacingProcess = undefined;
        this.#endScope(live, "replacement");
      }
      deadline.cancel();
    }
  }

  #switchTimedOut(target: string): MethodError {
    return new MethodError(
      errorCode.timedOut,
      `The agent did not switch to ${target} within ${modeSwitchMs / 1000} seconds`,
    );
  }

  #closeOnLateSwitch(
    live: Live,
    adapter: AdapterSession,
    switching: Promise<ModelSwitch>,
    change: Switch,
    byAgent: boolean,
  ): void {
    const pending = this.#lateSwitches[change.kind];
    const held = live.secrets.snapshot();
    pending.set(adapter, (pending.get(adapter) ?? 0) + 1);
    const finished = () => {
      const remaining = (pending.get(adapter) ?? 1) - 1;
      if (remaining) pending.set(adapter, remaining);
      else pending.delete(adapter);
    };
    switching.then(
      (late) => {
        finished();
        if (late.outcome === "switched") {
          this.#guard(() => this.#closeSwitched(live, adapter, change.kind));
        }
      },
      (error: unknown) => {
        finished();
        if (byAgent)
          return this.#options.log(`The late model switch of session ${live.record.id} failed`);
        this.#options.log(
          `The late ${change.kind} switch of session ${live.record.id} to ${change.value} failed: ${quote(live.secrets.scrubCut(held(describe(error))), 256)}`,
        );
      },
    );
  }

  #closeSwitched(live: Live, adapter: AdapterSession, kind: SwitchKind): void {
    if (this.#closed || live.adapter !== adapter) return;
    void this.#closeAgent(live, lateSwitch[kind].reason);
    this.#settle(live, { kind: "failed", error: lateSwitch[kind].text });
  }

  #switchFailed(live: Live, target: string, text: string): MethodError {
    const cut = cutString(live.secrets.scrubCut(diagnostic(text)), maxAgentTextLength);
    this.#options.log(
      `Could not switch session ${live.record.id} to ${target}: ${quote(cut, 256)}`,
    );
    return new MethodError(errorCode.agentUnavailable, cut);
  }

  #modeChanged(id: string): void {
    this.#options.modeChanged?.(id);
    this.#options.away?.modeChanged(id);
  }

  #storeMode(live: Live, mode: PermissionMode): void {
    inTransaction(this.#options.db, () => this.#store.setMode(live.record.id, mode));
    const changed = mode !== live.record.mode;
    live.record = { ...live.record, mode };
    if (changed) this.#modeChanged(live.record.id);
    this.#put(live);
    this.#options.log(`Set the mode of session ${live.record.id} to ${mode}`);
  }

  #modelFallback(live: Live, generation: number, keepModel = false) {
    if (generation !== live.generation || live.record.model === null) return;
    const next = {
      ...live.record,
      model: keepModel ? live.record.model : null,
      ...(!keepModel && live.record.agent === "pi" && { fast: false }),
      thinkingLevel: null,
    };
    inTransaction(this.#options.db, () => this.#store.setModel(next, true));
    live.record = next;
    this.#put(live);
    this.#notice(
      live,
      keepModel
        ? "The previous thinking level is unavailable. Using the model’s default."
        : "Could not restore the model or thinking level. Using the current settings.",
    );
  }

  #storeModel(
    live: Live,
    model: string | null,
    thinkingLevel: string | null,
    byAgent: boolean,
    ultracode?: boolean,
    fast?: boolean,
    offered?: AgentModel,
    contextTier?: string,
  ): void {
    const before = live.record;
    const next = {
      ...live.record,
      model,
      thinkingLevel,
      ultracode,
      contextTier,
      fast: fast ?? live.record.fast,
    };
    inTransaction(this.#options.db, () => this.#store.setModel(next));
    live.record = next;
    live.suggestion = undefined;
    this.#put(live);
    const line = this.#options.modelLine?.(next.id, before, next, offered);
    if (line) this.#notice(live, line);
    if (byAgent) return this.#options.log(`Changed the model of session ${live.record.id}`);
    this.#options.log(
      `Set the model of session ${live.record.id} to ${model ?? "the agent's default"} and its thinking level to ${thinkingLevel ?? "the model's default"}`,
    );
  }

  async #prepareTools(): Promise<void> {
    try {
      await this.#options.prepareTools?.();
    } catch (error) {
      this.#options.log(`Could not prepare the tools of a session: ${osReason(error)}`);
    }
  }

  #pendingFork({ agent, reference, copyOf }: SessionRecord): Promise<void> | undefined {
    if (copyOf?.upTo || (reference === undefined && !copyOf)) return;
    for (const fork of this.#sideForks)
      if (fork.agent === agent && fork.reference === reference) return fork.done;
    for (const { record, turn } of this.#sessions.values()) {
      if (!turn || turn.preparing || turn.point || record.agent !== agent) continue;
      if (
        copyOf
          ? record.reference === copyOf.reference
          : record.copyOf?.reference === reference && !record.copyOf?.upTo
      )
        return new Promise<void>((resolve) => (turn.copyWaiters ??= new Set()).add(resolve));
    }
  }

  #isCoordinator(id: string): boolean {
    const mission = this.#options.mission?.(id, null);
    return mission !== undefined && mission.part === undefined;
  }

  /** Gives the person a moment to send more. False when the agent does not get the turn any more. */
  async #gather(live: Live, turn: Turn): Promise<boolean> {
    const { together } = turn;
    if (!together || together.isOver(this.#clock)) return true;
    await turn.record.step("more_messages", () => together.wait(this.#clock));
    if (this.#closed || live.turn !== turn) return false;
    if (!turn.stop) return true;
    this.#guard(() => this.#settle(live, { kind: "stopped" }));
    return false;
  }

  /** Puts what the person sent since into the chat, for the agent to get it with `first`. */
  #join(live: Live, turn: Turn, adapter: AgentAdapter, first: Words): void {
    const { together } = turn;
    if (!together || this.#options.agentBlock?.(live.record, "message")) return;
    const { id } = live.record;
    const waiting = together.among(live.queue, first, adapter.capabilities.steer, (entry) => {
      const attachments = this.#entryAttachments(live, entry);
      try {
        this.#options.attachments.requireFiles(attachments);
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        return undefined;
      }
      return { text: this.#text(live, entry), attachments };
    });
    if (!waiting.length) return;
    const joined = waiting.map(({ entry, text, attachments }) => {
      const names = this.#options.names?.(id, text);
      turn.names.set(entry.id, names);
      return { text, attachments, aside: this.#options.aside?.(id, { text, names }) };
    });
    const all = [...together.joined, ...joined];
    const now = this.#clock.now();
    const next: SessionRecord = { ...live.record };
    const save = () => {
      const sent = turn.mayMiss ? this.#cutOff.missed(id) : [turn.messageSeq ?? turn.firstSeq];
      for (const { entry, text, attachments } of waiting) {
        this.#addTaken(live, turn, entry, text, attachments, now);
        sent.push(live.timeline.seq);
      }
      this.#cutOff.saveMissed(id, sent);
      next.seq = live.timeline.seq;
      this.#cutOff.saveRecovery(id, { seq: next.seq, prefix: beforeTheLast(first, all) });
      this.#store.updateSession(next);
    };
    try {
      Timeline.commitAll([live.timeline], save, true);
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#options.log(`Kept messages of session ${id} in its queue: ${error.code}`);
      return;
    }
    together.joined = all;
    turn.mayMiss = true;
    turn.messageSeq = next.seq;
    live.record = next;
    for (const { entry, attachments } of waiting) {
      this.#options.attachments.hold(turn, ids(attachments));
      turn.quickMessages?.delete(entry.id);
      this.#options.log(`Joined the queued message ${entry.id} of session ${id} to its turn`);
    }
    this.#changeQueue(live);
    this.#put(live);
  }

  /**
   * What the person sent and no agent got, for a turn that begins with `input`, which can be the
   * last of it sent again. Run it in the caller's transaction.
   */
  #missed(id: string, input: Words) {
    const noted = this.#cutOff.missed(id);
    if (!noted.length) return undefined;
    const sent = this.#store.messagesAt(id, noted);
    const last = sent.at(-1);
    if (!last) {
      this.#cutOff.clearMissed(id);
      return undefined;
    }
    const files = ({ attachments = [] }: (typeof sent)[number]) => attachments.map(({ id }) => id);
    const isLastAgain =
      last.text === input.text && isDeepStrictEqual(files(last), ids(input.attachments));
    const [first, ...others] = (isLastAgain ? sent.slice(0, -1) : sent).map((message) => ({
      text: message.text,
      aside: this.#options.aside?.(id, message),
      attachments: files(message),
    }));
    return {
      seqs: sent.map(({ seq }) => seq),
      isLastAgain,
      before: first && {
        text: beforeTheNext(first, others),
        attachments: [first, ...others].flatMap(({ attachments }) => attachments),
      },
    };
  }

  async #begin(live: Live, turn: Turn, adapter: AgentAdapter, input: GivenInput): Promise<void> {
    if (this.#closed || live.turn !== turn) return;
    if (input.kind === "message" && !this.#owner(live.record.id).record.worktree) {
      try {
        if (this.#options.projectMissing?.(live.record.project))
          throw new Error("The agent could not start because this session's folder is missing.");
      } catch (error) {
        this.#guard(() =>
          this.#settle(live, { kind: "failed", error: describe(error), code: "agent_not_started" }),
        );
        return;
      }
    }
    if (live.adapter && !live.adapter.closing && !(await this.#gather(live, turn))) return;
    if (live.opening) {
      const { opening } = live;
      await turn.record.step("earlier_agent", () => opening.done);
      if (this.#closed || live.turn !== turn) return;
    }
    if (live.adapter !== undefined && this.#projectOf(live)?.trust === "ask") {
      const mustAsk = await this.#mustAsk(live);
      if (this.#closed || live.turn !== turn) return;
      if (mustAsk) void this.#closeAgent(live, "its folder now holds something to trust");
    }
    const stopping = live.adapter?.stoppingBackground;
    if (stopping) {
      await turn.record.step("earlier_agent", () => stopping);
      if (this.#closed || live.turn !== turn) return;
    }
    if (live.adapter?.closing) void this.#closeWithLastItems(live);
    const closing =
      this.#closing.get(live.record.id) ??
      (live.closingForRestart && this.#closeWithLastItems(live));
    if (closing) {
      await turn.record.step("earlier_agent", () => closing.catch(() => {}));
      if (this.#closed || live.turn !== turn) return;
    }
    if (live.adapter === undefined) {
      bestEffort(() => this.#options.restoreFolder?.(live.record.project));
      if (!(await this.#decided(live, turn))) return;
    }
    while (adapter.copies) {
      const pending = this.#pendingFork(live.record);
      if (!pending) break;
      await pending;
      if (this.#closed || live.turn !== turn) return;
    }
    let outcome: TurnOutcome | undefined;
    let opened = live.adapter;
    const isNew = !opened && live.record.reference === undefined && !live.record.copyOf;
    turn.preparing = false;
    turn.untaken = opened && input;
    try {
      if (live.closingForRestart) throw new Error("The previous agent could not close. Try again.");
      if (opened === undefined) {
        const generation = ++live.generation;
        live.referenceReported = false;
        const { id } = live.record;
        turn.record.opensAgent();
        const [inherited] = await turn.record.step("environment", () =>
          Promise.all([
            this.#options.environment(),
            adapter.capabilities.relayedServers && this.#prepareTools(),
          ]),
        );
        if (this.#closed || generation !== live.generation) return;
        if (!(await this.#decided(live, turn))) return;
        if (this.#closed || generation !== live.generation) return;
        const owner = this.#owner(id);
        const { worktree } = owner.record;
        if (worktree !== null) {
          const present = await turn.record.step("worktree_presence", () =>
            this.#presence.present(worktree),
          );
          if (this.#closed || generation !== live.generation) return;
          this.#markPresence(owner, present);
          this.#refuseWorktree(live);
        }
        const project = this.#projectOf(live);
        if (project === undefined)
          throw new Error("The session's folder is no longer in Whaleshark");
        const agentVariables = this.#options.variables?.(live.record.agent);
        const projectVariables = this.#options.projectVariables?.(live.record.project);
        const env = { ...inherited, ...agentVariables?.env, ...projectVariables?.env };
        live.secrets.addVariables(generation, [
          ...(agentVariables?.secrets ?? []),
          ...(projectVariables?.secrets ?? []),
        ]);
        const grantTools = () =>
          adapter.tools === undefined
            ? undefined
            : this.#options.tools?.grant(
                id,
                adapter.capabilities.relayedServers
                  ? {
                      project: live.record.project,
                      agent: adapter.id,
                      env: inherited,
                      secrets: live.secrets,
                    }
                  : undefined,
                adapter.tools === "http-after-proof",
                adapter.agentDesktops,
              );
        let granted = grantTools();
        const release = () => {
          granted?.revoke();
          this.#endHold(live, generation);
        };
        const report = (event: AdapterEvent) => this.#report(live, generation, event);
        const take = this.#isCoordinator(id) ? withoutQuietWords(report) : report;
        const controller = new AbortController();
        const path = worktree?.sessionFolder ?? project.path;
        const projectId = live.record.project;
        const clean = new TextCleaner(live.secrets);
        const offerFolder =
          (adapter.id === "opencode" || adapter.id === "codex") &&
          !this.#options.projects.get(projectId)?.withoutFolder &&
          this.isTrusted(projectId, id)
            ? this.folderApprovals.bind(
                { project: projectId, path, agent: adapter.id },
                clean,
                () =>
                  !this.#closed &&
                  live.generation === generation &&
                  live.record.agent === adapter.id &&
                  live.record.project === projectId &&
                  this.isTrusted(projectId, id) &&
                  !live.switching.has("mode") &&
                  !live.turn?.stop &&
                  this.#folderOf(live) === path,
              )
            : undefined;
        const opening = turn.record
          .step("open_agent", () =>
            adapter.open({
              sessionId: id,
              refreshCatalogue: this.#options.autoRefresh?.(),
              openingSignal: controller.signal,
              knownSkills: this.#commands.knownSkills(id),
              readForWrite: async (path) => this.#options.readForWrite?.(id, path),
              onModelFallback:
                adapter.usesInheritedModel &&
                !!live.record.reference &&
                this.#store.inheritedModel(id, live.record.reference)
                  ? (keepModel) => this.#modelFallback(live, generation, keepModel)
                  : undefined,
              imported:
                ["claudecode", "codex", "pi"].includes(adapter.id) &&
                !!live.record.reference &&
                this.usage.imported(adapter.id, live.record.reference),
              usageSoFar: this.usage.soFar(id),
              ...(adapter.sessionModelDefaults && {
                modelDefaultsFile: this.#modelDefaultsFile(id),
              }),
              latestLimits: () => this.#options.limits?.latest(adapter.id),
              ...(adapter.id === "copilot" && {
                contextTier: live.record.contextTier,
                copilotAgent: live.record.copilotAgent
                  ? this.copilotAgents(live.record.project, path, id).resolve(
                      live.record.copilotAgent,
                    )
                  : undefined,
              }),
              folder: path,
              offerFolder,
              movedFrom: this.#movedFrom(live.record.project, live.record.id),
              mode: live.record.mode,
              ...(live.record.fast &&
                (live.record.agent === "claudecode" ||
                  live.record.agent === "pi" ||
                  !live.record.reference) && { fast: true }),
              model: live.record.model,
              thinkingLevel: live.record.thinkingLevel,
              ...(adapter.id.startsWith("acp") && {
                acp: {
                  choices: this.acpState(id, adapter.id).choices,
                  report: (options: AcpOptions, choices?: AcpSelection) => {
                    if (this.#closed || generation !== live.generation) return;
                    if (choices) this.#saveAcp(id, adapter.id, choices);
                    this.#reported.delete(id);
                    if (this.#reported.size >= 500)
                      this.#reported.delete(this.#reported.keys().next().value!);
                    this.#reported.set(id, { agent: adapter.id, options });
                  },
                },
              }),
              ...(live.record.ultracode && { ultracode: true }),
              ...(this.#suggestsIn(live) && { promptSuggestions: true }),
              trusted:
                project.trust === "trusted" ||
                (project.trust === "ask" && !adapter.startsUntrusted),
              reference: live.record.reference,
              ...(live.record.reference === undefined &&
                live.record.copyOf && { copyOf: live.record.copyOf }),
              ...this.#titleOptions(live, generation, turn.firstTitle),
              ...(granted && {
                tools: granted.tools,
                renewTools: () => {
                  if (this.#closed || live.generation !== generation) return;
                  granted = grantTools();
                  return granted?.tools;
                },
              }),
              report: (event) => {
                if (event.type === "exited") release();
                take(event);
                if (event.type === "exited") live.secrets.forget(generation);
              },
              drop: (reason) => {
                if (!this.#closed && generation === live.generation) this.#drop(live, reason);
              },
              rawLog: (line) => {
                if (!line.includes(handoverOpening))
                  this.#options.rawLog.write(id, live.secrets.scrub(line));
              },
              log: (line) => {
                if (!line.includes(handoverOpening)) this.#options.log(live.secrets.scrub(line));
              },
              env,
              clean,
              processes: this.processesFor(id, (pid) => {
                if (generation === live.generation) live.agentProcess = pid;
              }),
            }),
          )
          .then(
            (session) =>
              granted
                ? releasing(session, release, () => live.secrets.forget(generation))
                : session,
            (error: unknown) => {
              release();
              const clean = scrubbedError(error, (text) => live.secrets.scrubCut(text));
              live.secrets.forget(generation);
              throw clean;
            },
          );
        live.opening = {
          done: opening.catch(() => undefined),
          cancel: () => {
            live.opening = undefined;
            live.generation++;
            controller.abort();
            release();
          },
        };
        try {
          opened = await opening;
        } finally {
          if (!controller.signal.aborted) live.opening = undefined;
          if (live.record.archivedAt !== null) this.#trimArchived();
        }
        if (controller.signal.aborted) {
          await opened.close();
          return;
        }
        if (this.#closed) return;
        if (generation !== live.generation) {
          await this.#trackClose(id, opened.close());
          return;
        }
        live.adapter = opened;
        if (live.record.worktree) this.onAgentStart?.(id, "succeeded");
        if (!(await this.#gather(live, turn))) return;
      }
      if (live.turn !== turn) return;
      if (this.#files && !turn.stop) {
        await this.#files.settledSoon(live.record.id);
        if (this.#closed || live.turn !== turn || live.adapter !== opened) return;
      }
      if (turn.stop) outcome = { kind: "stopped" };
      else if (input.kind === "compact")
        await (input.again?.words === undefined
          ? opened.compact()
          : opened.startTurn(input.again.words, []));
      else {
        const person =
          !input.automatic && !input.origin && !input.forwarded && input.report === undefined;
        const aside =
          person || input.forwarded
            ? this.#options.aside?.(live.record.id, { ...input, names: turn.names.get("start") })
            : undefined;
        const message = markedText(input, input.text, aside);
        let prompt = person ? this.#withNote(live, turn, "start", message) : message;
        if (person && aside !== undefined) prompt = aside + "\n\n" + prompt;
        if (turn.missed) prompt = turn.missed.text + "\n\n" + prompt;
        const { pendingHandover, id, agent } = live.record;
        let handover: string | undefined;
        if (pendingHandover !== undefined) {
          handover = this.#store.handover(id, pendingHandover, agent);
          if (!handover) throw new Error("Whaleshark could not read the handover for this agent.");
          prompt = handover + "\n\n" + prompt;
          turn.handover = pendingHandover;
        }
        if (turn.filesNewer && !message.startsWith("/")) prompt = filesNewerNote + "\n\n" + prompt;
        if (turn.cutOff) prompt = turn.cutOff.text + "\n\n" + prompt;
        const startsWithSlash = prompt.startsWith("/");
        const list = !isNew && startsWithSlash ? this.#commands.get(id) : undefined;
        const deferBrief = list && (!list.known || commandFor(prompt, list.commands));
        const brief = deferBrief ? undefined : this.#options.brief?.(id, isNew);
        turn.briefed = true;
        const commandFirst = startsWithSlash && agent !== "codex";
        if (input.access && !commandFirst) prompt = input.access.instructions + "\n\n" + prompt;
        if (brief !== undefined) prompt = brief + "\n\n" + prompt;
        const replay = input.left?.byPerson ? input.left.message : undefined;
        const messageStart = prompt.length - (replay?.text ?? message).length;
        if (input.access && commandFirst) prompt += "\n\n" + input.access.instructions;
        const attachments = [
          ...(turn.cutOff?.attachments ?? []),
          ...(turn.missed?.attachments ?? []),
          ...input.attachments,
        ];
        const lead = [turn.cutOff?.text, turn.missed?.text, aside, message].filter(
          (part) => part !== undefined,
        );
        this.#join(live, turn, adapter, { text: lead.join("\n\n"), attachments });
        const joined = turn.together?.joined ?? [];
        const files = this.#handed([...attachments, ...joined.flatMap((one) => one.attachments)]);
        const context = replay && this.#restartContext(id, prompt, replay, handover);
        const taker = opened;
        await turn.record.step("send_message", async () =>
          taker.startTurn(togetherText(prompt, joined), files, messageStart, context),
        );
        if (live.turn !== turn || live.adapter !== opened) return;
        turn.startedIn = opened;
        if (turn.begun) {
          const started = () => {
            turn.begun?.();
            turn.begun = undefined;
          };
          if (opened.whenTurnStarts) opened.whenTurnStarts(started);
          else started();
        }
        for (const entry of live.queue) {
          if (entry.kind === "steer")
            this.#handSteer(
              live,
              turn,
              entry.id,
              this.#text(live, entry),
              this.#entryAttachments(live, entry),
            );
        }
      }
    } catch (error) {
      if (this.#closed || live.turn !== turn || live.adapter !== opened) return;
      outcome = turn.stop
        ? { kind: "stopped" }
        : {
            kind: "failed",
            error: describe(error),
            code: "agent_not_started",
            ...(error instanceof UntrustedError && {
              untrusted: true,
              code: "untrusted_project",
            }),
          };
    }
    if (outcome === undefined || this.#closed || live.turn !== turn) return;
    const settled = outcome;
    this.#guard(() => this.#settle(live, settled));
  }

  #restart(live: Live, turn: Turn, input: GivenInput): void {
    this.#options.log(
      `The agent of session ${live.record.id} ended before it took its turn, so a new agent gets it`,
    );
    this.#options.forgetBrief?.(live.record.id);
    turn.startedIn = undefined;
    turn.briefed = undefined;
    this.#dropPassing(live);
    turn.told.clear();
    this.#begin(live, turn, this.adapter(live.record.agent), input).catch(this.#escalate);
  }

  #report(live: Live, generation: number, event: AdapterEvent): void {
    const closing = generation === live.closingGeneration;
    if (closing && event.type === "exited") {
      const { notice } = event;
      if (notice && !this.#closed && this.#sessions.get(live.record.id) === live)
        this.#guard(() => this.#notice(live, live.secrets.scrub(notice)));
      return;
    }
    if (generation !== live.generation) return;
    if (closing ? !itemEvents.has(event.type) : this.#closed) return;
    this.#guard(() => this.#apply(live, event));
  }

  #apply(live: Live, reported: AdapterEvent): void {
    const now = this.#clock.now();
    const turn = live.turn;
    const event = turn?.stop ? cutByStop(reported) : reported;
    const untaken = turn?.untaken;
    if (turn && !besideTheTurn(event)) {
      turn.untaken = undefined;
      this.#options.sign?.(live.record.id);
    }
    if (turn?.mayMiss && showsTaken(event)) {
      turn.mayMiss = false;
      this.#cutOff.clearMissed(live.record.id);
    }
    switch (event.type) {
      case "exited": {
        if (event.notice) this.#notice(live, live.secrets.scrub(event.notice));
        this.#noteEnded(live, "The agent ended, and with it what ran in the background");
        this.#cancelIdle(live);
        this.#forgetAdapter(live);
        if (turn?.preparing && !turn.stop) return;
        if (turn && untaken && !turn.stop) return this.#restart(live, turn, untaken);
        if (turn) {
          this.#settle(
            live,
            turn.stop
              ? { kind: "stopped" }
              : { kind: "failed", error: unexpectedExit(event), code: "agent_exited" },
          );
        }
        return;
      }
      case "turn-accepted":
        if (turn) turn.queuedMessage = undefined;
        if (turn?.messageSeq !== undefined)
          this.#cutOff.saveRecovery(live.record.id, { seq: turn.messageSeq, accepted: true });
        return;
      case "turn-started":
        return this.#startOwnTurn(live, event.after);
      case "background-files":
        live.unconfirmedCommands = event.running;
        this.#showWork(live);
        return this.#trackBackground(live);
      case "background":
        return this.#reportBackground(live, event.works);
      case "turn-ended": {
        if (!turn) return this.#drop(live, "a turn end while no turn runs");
        if (event.own && !turn.own) return;
        if (event.untaken && untaken && !turn.stop) {
          turn.untaken = untaken;
          return;
        }
        if (event.usagePending) live.pendingResult = live.usageTurn;
        if (turn.stop && (!turn.stop.by || event.outcome === "interrupted"))
          return this.#settle(live, { kind: "stopped" });
        if (event.outcome === "failed") {
          const error =
            typeof event.error === "string" && /\S/u.test(event.error) ? event.error : noErrorGiven;
          const limit =
            event.limit &&
            typeof event.limit === "object" &&
            this.adapter(live.record.agent).capabilities.limitStop
              ? event.limit
              : undefined;
          return this.#settle(
            live,
            { kind: "failed", error, limit },
            event.unavailableSkill && !turn.begun ? turn.queuedMessage : undefined,
          );
        }
        return this.#settle(live, {
          kind: event.outcome === "interrupted" ? "interrupted" : "done",
        });
      }
      case "reference":
        return this.#storeReference(live, event.reference, event.replaces);
      case "point":
        if (turn) {
          turn.point = event.point;
          const { agent, reference } = live.record;
          const { point } = event;
          if (reference !== undefined && "before" in point) {
            const updates = inTransaction(this.#options.db, () =>
              this.#points.limitCopies(agent, reference, point.before),
            );
            for (const update of updates) {
              const copy = this.#find(update.id);
              if (copy) copy.record = { ...copy.record, ...update };
            }
          }
          for (const resume of turn.copyWaiters ?? []) resume();
        }
        return;
      case "request":
        return this.#openRequest(live, event);
      case "request-withdrawn":
        return this.#withdraw(live, event.key);
      case "message-pending": {
        const entry = turn && live.queue.find((queued) => queued.id === event.key);
        if (entry && (entry.kind === "steer" || entry.kind === "pending")) {
          this.#store.setSteerPending(live.record.id, event.key, event.pending);
          entry.kind = event.pending ? "pending" : "steer";
        }
        return;
      }
      case "message-refused": {
        const entry = turn && live.queue.find((queued) => queued.id === event.key);
        if (entry?.kind === "steer" || entry?.kind === "pending")
          this.#holdMessage(
            live,
            entry,
            cutString(live.secrets.scrub(event.text), maxNoticeLength),
          );
        return;
      }
      case "message-taken":
        return this.#taken(live, event.key);
      case "limits":
        return this.#options.limits?.merge(live.record.agent, event.limits, (text) =>
          live.secrets.scrub(text),
        );
      case "usage": {
        const usageTurn = event.late ? (live.pendingResult ?? live.usageTurn) : live.usageTurn;
        if (!usageTurn) return this.#drop(live, "usage before the first turn");
        if (event.late && !event.more) live.pendingResult = undefined;
        const model =
          typeof event.model === "string" ? live.secrets.scrub(event.model) : event.model;
        const usage = { ...event, model };
        const reason = this.usage.record(live.record, usageTurn, usage);
        if (reason) this.#drop(live, reason);
        else usageTurn.record.used(usage);
        return;
      }
      case "context":
        return this.#reportContext(live, event.used, event.limit);
      case "plan":
        return this.#reportPlan(live, event.steps);
      case "prompt-suggestion":
        return this.#suggest(live, event.text);
      case "pi-fast-refused":
        if (live.record.agent === "pi" && live.record.fast) {
          const next = { ...live.record, fast: false };
          inTransaction(this.#options.db, () => this.#store.setModel(next));
          live.record = next;
          this.#put(live);
        }
        return;
      case "pi-status":
        if (live.record.agent === "pi") {
          live.piStatus = event.entries.length ? event.entries : undefined;
          this.#put(live);
        }
        return;
      case "commands": {
        if (live.closeAfterTurn !== undefined) return;
        if (!this.adapter(live.record.agent).capabilities.commands) {
          return this.#drop(live, "a list of commands from an agent that lists none");
        }
        this.#commands.report(
          live.record.id,
          event.commands,
          (reason) => this.#drop(live, reason),
          (text) => live.secrets.scrubCut(text),
        );
        return;
      }
      case "mode-refused": {
        if (
          !(permissionModes as readonly string[]).includes(event.mode) ||
          typeof event.text !== "string"
        ) {
          return this.#drop(live, "a refused mode that cannot be read");
        }
        this.#options.modes.narrow(
          live.record.agent,
          event.mode,
          live.secrets.scrubCut(diagnostic(event.text)),
        );
        return;
      }
      case "conversation-gone": {
        this.#cancelIdle(live);
        void this.#closeWithLastItems(live);
        if (live.record.reference !== undefined || live.record.copyOf)
          this.#changeReference(live, undefined);
        if (turn) {
          this.#settle(
            live,
            turn.stop
              ? { kind: "stopped" }
              : {
                  kind: "failed",
                  code: "conversation_gone",
                  error:
                    live.record.pendingHandover === undefined
                      ? conversationGoneText
                      : "The agent's earlier conversation could not be found. The next message will still carry the handover.",
                },
          );
        }
        return;
      }
      case "item-added":
      case "item-changed":
      case "text-appended": {
        const subagent = event.type !== "text-appended" && event.content?.kind === "subagent";
        if (subagent && !this.adapter(live.record.agent).capabilities.subagents)
          return this.#drop(live, "a subagent from an agent that reports none");
        if (!turn && !(subagent && event.type === "item-changed"))
          return this.#drop(live, "an item event while no turn runs");
        if (event.type === "item-added" && event.noAnswer && turn?.beganWithNews) return;
        const { timeline } = live;
        let reason: string | undefined;
        if (typeof event.key !== "string") reason = "an item event with no key";
        else if (
          event.type === "item-added" &&
          event.omittedSubagents !== undefined &&
          Number.isSafeInteger(event.omittedSubagents) &&
          event.omittedSubagents > 0
        )
          return timeline.commit(() => timeline.omitSubagents(now, event.omittedSubagents));
        else if (event.type === "item-added")
          reason = timeline.add(
            event.key,
            event.content,
            now,
            event.replacesSubagent,
            event.outputPending,
          );
        else if (event.type === "item-changed")
          reason = timeline.change(
            event.key,
            event.content,
            now,
            event.keepOutput,
            event.outputPending,
            event.appendText,
          );
        else if (typeof event.text !== "string") reason = "appended text that is not a string";
        else reason = timeline.append(event.key, event.text, now);
        if (reason === "too many running subagents")
          timeline.commit(() => timeline.omitSubagents(now));
        else if (reason !== undefined) this.#drop(live, reason);
        else if (event.type !== "text-appended") {
          if (event.content && mayChangeFiles(event.content))
            this.#files?.toolStarted(live.record.id);
          turn?.record.item(event);
          if (turn) turn.refused = refusedAfter(turn.refused, event);
          this.#logEnded(live.record.id, event.content);
          this.#showLine(live);
          if (subagent) this.#showWork(live);
        }
        return;
      }
      default:
        return this.#drop(live, "an event of an unknown type");
    }
  }

  #openRequest(
    live: Live,
    {
      key,
      details: reported,
      folderEligible,
      answerLimits,
      personOnly,
      background,
      folder,
      more,
      replacesFile,
      denyStops,
    }: Extract<AdapterEvent, { type: "request" }>,
  ): void {
    if (!live.turn && live.switching.has("mode") && live.adapter?.replacesProcessOnModeChange)
      live.replacement ??= {
        requests: new Map(),
        requestKeys: new Set(),
        state: stateBehindRefusal(live),
      };
    const turn = background ? this.#besideScope(live) : (live.replacement ?? live.turn);
    if (turn === undefined) return this.#drop(live, "a request while no turn runs");
    if (turn.stop) return this.#drop(live, "a request while the turn stops");
    const parsed = requestDetailsSchema.safeParse(reported);
    const details =
      parsed.success && parsed.data.kind !== "trust" && parsed.data.kind !== "secret"
        ? parsed.data
        : undefined;
    let reason: string | undefined;
    if (typeof key !== "string" || key.length === 0 || key.length > maxRequestKeyLength) {
      reason = `a request with no key of 1 to ${maxRequestKeyLength} characters`;
    } else if (turn.requestKeys.has(key)) reason = "a request with a key already used";
    else if (!parsed.success) reason = "a request whose details fail their schema";
    else if (details === undefined)
      reason = `a ${parsed.data.kind} request, which only the server asks`;
    if (reason !== undefined || typeof key !== "string" || details === undefined) {
      this.#drop(live, reason ?? "a request that cannot be shown");
      return this.#failTurn(live, turn, unshownRequestText);
    }
    if (details.kind === "approval" && !folderEligible) delete details.folderChoice;
    turn.requestKeys.add(key);
    if (turn.requests.size >= maxOpenRequests) {
      this.#options.log(
        `Refused a request of session ${live.record.id}: ${maxOpenRequests} requests are open already`,
      );
      return this.#failTurn(live, turn, tooManyRequestsText);
    }
    let written: WrittenRequest;
    try {
      written = this.#writeRequest(live, details, { folder, more, replacesFile, background });
    } catch {
      return this.#failTurn(live, turn, unshownRequestText);
    }
    const { next, ...base } = written;
    if (details.kind === "approval" && !background)
      live.timeline.hold(base.id, details.subject, base.at);
    this.#registerRequest(
      live,
      turn,
      {
        ...base,
        kind: details.kind,
        key,
        form: answerForm(details, answerLimits),
        ...(details.kind === "approval" && details.folderChoice && { folderEligible }),
        ...(details.kind === "question" && personOnly && { personOnly }),
        ...(denyStops && { denyStops }),
      },
      next,
    );
  }

  #besideScope(live: Live): RestingScope {
    const { state } = live.record;
    live.beside ??= { requests: new Map(), requestKeys: new Set(), state };
    if (!openRequests(live).length) live.beside.state = state;
    return live.beside;
  }

  async #decided(live: Live, turn: Turn): Promise<boolean> {
    while (this.#projectOf(live)?.trust === "ask") {
      const mustAsk = await this.#mustAsk(live);
      if (this.#closed || live.turn !== turn) return false;
      const isStopped =
        turn.stop !== undefined || (mustAsk && (await this.#askTrust(live, turn)) === undefined);
      if (this.#closed || live.turn !== turn) return false;
      if (isStopped) {
        this.#guard(() => this.#settle(live, { kind: "stopped" }));
        return false;
      }
      if (!mustAsk) return true;
    }
    return true;
  }

  #askTrust(live: Live, turn: Turn): Promise<boolean | undefined> {
    const project = this.#projectOf(live);
    if (project === undefined) return Promise.resolve(undefined);
    return new Promise((settle) => {
      const written = this.#writeRequest(live, {
        kind: "trust",
        folder: project.path,
        why: trustWhyText,
      });
      const { next, ...base } = written;
      this.#registerRequest(
        live,
        turn,
        { ...base, kind: "trust", settle, form: { kind: "trust" } },
        next,
      );
    });
  }

  #writeRequest(
    live: Live,
    given: RequestDetails,
    context?: RequestContext & { background?: true },
  ): WrittenRequest {
    const details = this.#asked(live, given, context);
    const id = randomUUID();
    const at = this.#clock.now();
    const becomes = live.record.state !== "needs-you";
    const next: SessionRecord = { ...live.record, state: "needs-you" };
    let seq = 0;
    live.timeline.commit(() => {
      seq = live.timeline.addNow(
        id,
        {
          kind: "request",
          request: id,
          details,
          outcome: "open",
          ...(context?.background && { background: true }),
        },
        at,
      ).seq;
      next.seq = live.timeline.seq;
      if (becomes && !live.turn) this.#cutOff.saveRecovery(next.id, { resting: live.record.state });
      if (becomes) next.unread = afterActivity(next.unread, next.seq);
      this.#store.updateSession(next);
    });
    const line = requestText(details, (text, options) => live.secrets.scrub(text, options));
    const files = requestFiles(details);
    return { id, seq, at, line, ...(files && { files }), next };
  }

  #asked(live: Live, details: RequestDetails, context?: RequestContext): RequestDetails {
    if (details.kind !== "approval") return details;
    const start = context?.more
      ? undefined
      : startApproval(details.subject, {
          project: live.record.project,
          projectName: (id) => this.#options.projects.get(id)?.name,
          computerName: (id) => this.#options.linkedName?.(id),
        });
    const own = context?.more
      ? undefined
      : ownApproval(details.subject, {
          toolTitle: (tool) => this.#options.toolTitle?.(tool),
          threadTitle: (id) => this.#options.threadTitle?.(live.record.id, id),
          scrub: (text) => live.secrets.scrub(text),
        });
    const shown = start ?? own;
    const asks = live.secrets.scrub(start?.asks ?? own?.asks ?? askWords(details, context));
    const { kind, title, ...rest } = details;
    const files = filesOnly(details, this.#folder(live), context);
    const hidden = files.reads !== undefined && live.secrets.scrub(files.reads) !== files.reads;
    return {
      kind,
      title,
      ...(context?.more && { more: context.more }),
      ...rest,
      ...(shown && { subject: shown.subject }),
      asks,
      ...(!hidden && files),
    };
  }

  #registerRequest(
    live: Live,
    turn: RequestScope,
    request: OpenRequest,
    next: SessionRecord,
  ): void {
    turn.requests.set(request.id, request);
    if (live.turn === turn) live.turn.askedAt ??= request.at;
    turn.record?.asks(request.id, request.kind);
    live.record = next;
    live.suggestion = undefined;
    if (live.turn) {
      live.turn.suggestion = undefined;
      live.turn.refused = undefined;
    }
    this.#letJoinedWait(live);
    this.#put(live);
    const open = turn.requests.get(request.id);
    if (open?.kind === "question" && !open.personOnly) {
      const hearer = next.parent ? this.#get(next.parent) : this.#starterHere(live);
      if (hearer) {
        const source = this.#reportSource(live, hearer);
        const line = questionWords(source, open.id);
        this.#push(next.id, hearer, { text: line, notice: line, reporter: source.reporter });
      }
    }
    this.#options.log(`Opened the ${request.kind} ${request.id} in session ${live.record.id}`);
  }

  /** What an automation sent into a turn that has yet to start does not follow an answer. */
  #letJoinedWait(live: Live): void {
    const { turn } = live;
    if (!turn?.joined || turn.startedIn) return;
    const joined = turn.joined;
    turn.joined = undefined;
    inTransaction(this.#options.db, () => {
      for (const id of joined) this.#store.steerWaits(live.record.id, id);
    });
    this.#changeQueue(live);
  }

  #withdraw(live: Live, key: unknown): void {
    const scopes = scopesOf(live);
    if (!scopes.length) return this.#drop(live, "a withdrawal while no turn runs");
    const asks = (open: OpenRequest) => "key" in open && open.key === key;
    const turn = scopes.find(({ requests }) => [...requests.values()].some(asks));
    const request = turn && [...turn.requests.values()].find(asks);
    if (turn === undefined || request === undefined) {
      return this.#drop(
        live,
        typeof key === "string" && scopes.some(({ requestKeys }) => requestKeys.has(key))
          ? "a withdrawal of a request no longer open"
          : "a withdrawal of a key it does not know",
      );
    }
    this.#closeRequests(live, turn, [request], { outcome: "cancelled" });
  }

  #saveMcpKey(
    live: Live,
    turn: RequestScope,
    request: SecretRequest,
    save: NonNullable<SecretRequest["saveMcp"]>,
    value: string,
  ): ToolOutcome {
    if (!secretValueSchema.safeParse(value).success || !mcpSecretSchema.safeParse(value).success)
      throw new MethodError(
        errorCode.invalidParams,
        "Enter a valid single-line key of at least four characters and at most 8192 bytes.",
      );
    try {
      return save(value, (write) => {
        const db = this.#options.db;
        const settings = {
          mcpSaveFailed: false,
          write: () => {
            db.exec("SAVEPOINT mcp_add");
            try {
              write();
            } catch {
              db.exec("ROLLBACK TO mcp_add");
              settings.mcpSaveFailed = true;
            }
            db.exec("RELEASE mcp_add");
          },
        };
        this.#closeRequests(live, turn, [request], { outcome: "answered" }, settings);
        if (settings.mcpSaveFailed) throw new Error("MCP settings could not be saved");
      });
    } catch {
      if (turn.requests.has(request.id))
        this.#closeRequests(
          live,
          turn,
          [request],
          { outcome: "cancelled" },
          { mcpSaveFailed: true },
        );
      return {
        error:
          "The MCP server and key could not be saved. Check the name, access and private storage.",
      };
    }
  }

  #closeRequests(
    live: Live,
    turn: RequestScope,
    requests: readonly OpenRequest[],
    closing: StoredClosing & { answeredBy?: { session: string } },
    settings?: {
      write?: () => void;
      notices?: string[];
      changes?: Partial<SessionRecord>;
      mcpSaveFailed?: boolean;
    },
  ): void {
    const now = this.#clock.now();
    const open = openRequests(live).length - requests.length;
    const resting = live.replacement ?? live.beside;
    const state = live.turn ? "working" : (resting?.state ?? "working");
    const next: SessionRecord = {
      ...live.record,
      ...settings?.changes,
      state: open > 0 ? "needs-you" : state,
    };
    live.timeline.commit(() => {
      if (!open && !live.turn) this.#cutOff.clearRecovery(next.id);
      settings?.write?.();
      if (settings?.mcpSaveFailed) closing = { outcome: "cancelled" };
      this.#sendAnswered(closing, now);
      for (const request of requests)
        this.#writeClosed(live, request, closing, now, settings?.mcpSaveFailed);
      for (const text of settings?.notices ?? [])
        live.timeline.addNow(randomUUID(), { kind: "notice", text }, now);
      next.seq = live.timeline.seq;
      this.#store.updateSession(next);
    });
    for (const request of requests) {
      turn.requests.delete(request.id);
      turn.record?.answered(request.id, closing.outcome);
      live.timeline.release(request.id, now);
    }
    if (live.turn === turn) worksOn(live.turn, now);
    live.record = next;
    this.#put(live);
    for (const request of requests) {
      this.#logClosed(live.record.id, request.id, request.kind, closing.outcome);
      if (request.kind === "trust") request.settle(undefined);
      if (closing.outcome === "cancelled" && request.kind === "approval" && "settle" in request)
        request.settle();
    }
  }

  #sendAnswered(closing: StoredClosing, now: number): void {
    const sent = answeredFiles(closing);
    if (sent.length) this.#options.attachments.send(sent, now);
  }

  /** Whether the turn that ends leaves the person to say what becomes of the step Auto refused. */
  #asksAboutRefusal(live: Live, turn: Turn, outcome: TurnOutcome): boolean {
    const { id, parent, mode, archivedAt } = live.record;
    return (
      turn.refused !== undefined &&
      outcome.kind === "done" &&
      !turn.compact &&
      !turn.move &&
      mode === "auto" &&
      archivedAt === null &&
      !parent &&
      !this.#options.mission?.(id, parent) &&
      !this.#closed &&
      !this.#stopping.has(id) &&
      !live.hold &&
      !live.queue.some(({ passing }) => !passing) &&
      !openRequests(live).length &&
      !live.background.running.length &&
      !live.unconfirmedCommands &&
      !live.timeline.hasRunningSubagent() &&
      !this.hasRunningChildren(id) &&
      this.#cutOff.instead(id) === undefined &&
      !awaitsJob(this.#options.db, id)
    );
  }

  /** Runs inside a commit of the session's timeline. */
  #writeRefusal(live: Live, refused: ItemContent, at: number): RefusalRequest {
    const scrub: Scrub = (text, options) => live.secrets.scrub(text, options);
    const details = refusalQuestion(refused, scrub);
    const id = randomUUID();
    const { seq } = live.timeline.addNow(
      id,
      { kind: "request", request: id, details, outcome: "open", background: true },
      at,
    );
    return {
      id,
      seq,
      at,
      line: requestText(details, scrub),
      kind: "question",
      personOnly: true,
      form: answerForm(details),
      refused,
    };
  }

  /** Runs inside a commit of the session's timeline. `#forgetRefusal` follows once it is committed. */
  #writeRefusalClosed(live: Live, closing: StoredClosing, now: number): RefusalRequest | undefined {
    const request = refusalRequest(live);
    if (!request) return undefined;
    this.#cutOff.clearRecovery(live.record.id);
    this.#sendAnswered(closing, now);
    this.#writeClosed(live, request, closing, now);
    return request;
  }

  #forgetRefusal(live: Live, { id, kind }: RefusalRequest, outcome: string): void {
    live.beside?.requests.delete(id);
    this.#logClosed(live.record.id, id, kind, outcome);
  }

  #cancelRefusal(live: Live): void {
    const request = refusalRequest(live);
    if (request && live.beside)
      this.#closeRequests(
        live,
        live.beside,
        [request],
        { outcome: "cancelled" },
        { changes: { unread: null } },
      );
  }

  #answerTrust(live: Live, trusted: boolean): void {
    const projectId = live.record.project;
    const trust: ProjectTrust = trusted ? "trusted" : "untrusted";
    const answered: { live: Live; turn: Turn; request: TrustRequest; next: SessionRecord }[] = [];
    for (const other of this.#sessions.values()) {
      if (other.record.project !== projectId || other.turn === undefined) continue;
      const requests = [...other.turn.requests.values()];
      const request = requests.find((open) => open.kind === "trust");
      if (request?.kind !== "trust") continue;
      const state = requests.length > 1 ? "needs-you" : "working";
      answered.push({ live: other, turn: other.turn, request, next: { ...other.record, state } });
    }
    const now = this.#clock.now();
    Timeline.commitAll(
      answered.map((entry) => entry.live.timeline),
      () => {
        for (const { live: other, request, next } of answered) {
          this.#writeClosed(other, request, { outcome: "answered", trusted }, now);
          next.seq = other.timeline.seq;
          this.#store.updateSession(next);
        }
        this.#options.projects.writeTrust(projectId, trust);
      },
    );
    if (this.#options.projects.trustStored(projectId, trust)) this.trustChanged(projectId);
    for (const { live: other, turn, request, next } of answered) {
      turn.requests.delete(request.id);
      turn.record.answered(request.id, "answered");
      worksOn(turn, now);
      other.record = next;
      this.#put(other);
      this.#logClosed(other.record.id, request.id, request.kind, "answered");
    }
    for (const { request } of answered) request.settle(trusted);
  }

  #writeClosed(
    live: Live,
    request: OpenRequest,
    closing: StoredClosing,
    now: number,
    mcpSaveFailed = false,
  ): void {
    const stored = this.#store.item(live.record.id, request.id);
    if (stored === undefined) {
      throw new Error(`The item of request ${request.id} of session ${live.record.id} is missing`);
    }
    const {
      id,
      seq,
      time,
      rev: _rev,
      ...content
    } = JSON.parse(stored.body) as {
      id: string;
      seq: number;
      rev: number;
      time: number;
    } & ItemContent;
    if (mcpSaveFailed && content.kind === "request" && content.details.kind === "secret")
      content.details.mcpSaveFailed = true;
    live.timeline.rewrite({ id, seq, time }, { ...content, ...closing } as ItemContent, now);
  }

  #isRequestItem(sessionId: string, id: string): boolean {
    return this.#store.itemKind(sessionId, id) === "request";
  }

  #logClosed(sessionId: string, id: string, kind: string, outcome: string): void {
    this.#options.log(`Closed the ${kind} ${id} in session ${sessionId} as ${outcome}`);
  }

  #failTurn(live: Live, turn: RequestScope, error: string): void {
    const adapter = live.adapter;
    try {
      adapter?.interrupt();
    } catch (interruptError) {
      this.#options.log(
        `Cannot interrupt the turn of session ${live.record.id}: ${live.secrets.scrubCut(describe(interruptError))}`,
      );
    }
    void this.#closeWithLastItems(live);
    this.#settle(live, turn.stop ? { kind: "stopped" } : { kind: "failed", error });
  }

  #storeReference(live: Live, reference: unknown, replaces?: string): void {
    if (replaces === undefined ? live.referenceReported : replaces !== live.record.reference)
      return this.#drop(live, "a second reference from one agent session");
    if (
      typeof reference !== "string" ||
      reference.length === 0 ||
      reference.length > 2 * maxReferenceLength ||
      (reference.match(/./gsu)?.length ?? 0) > maxReferenceLength
    ) {
      return this.#drop(live, "a reference that is not 1 to 1,024 characters of text");
    }
    live.referenceReported = true;
    if (reference === live.record.reference) return;
    this.#changeReference(live, reference);
    this.#options.quickReplies?.()?.referenced(live.record.id);
    this.#options.log(`Stored the agent's reference for session ${live.record.id}`);
  }

  /**
   * Drops what the agent knows, so that its next turn begins a new conversation behind the same
   * timeline. Changes nothing and answers false while the session works, waits for an answer or
   * runs something in the background.
   */
  async startAfresh(id: string): Promise<boolean> {
    const live = this.#get(id);
    if (this.#claims.get(id)?.computer || worksOrRuns(live) || hasAgentRequests(live)) return false;
    try {
      this.#checkSwitch(id);
    } catch (error) {
      if (error instanceof MethodError) return false;
      throw error;
    }
    const why = "a fresh conversation follows its full one";
    const closing = this.#closeAgent(live, why);
    this.#changeReference(live, undefined, why);
    await closing;
    return true;
  }

  #changeReference(
    live: Live,
    reference: string | undefined,
    why = "the agent could not find its conversation",
  ): void {
    const { id, reference: old, copyOf, wentBack } = live.record;
    const taken = reference !== undefined && (copyOf ?? wentBack) !== undefined;
    const removed = inTransaction(this.#options.db, () => {
      this.#store.setReference(id, reference);
      if (taken) return this.#points.forgetLeft(id);
      if (reference === undefined) {
        const gone = old ?? copyOf?.reference;
        if (gone !== undefined) this.#points.forgetReference(id, gone);
        if (copyOf)
          this.#points.setHead({ ...live.record, copyOf: undefined, context: null }, false);
        else this.#store.setContext(id, null);
      }
    });
    if (copyOf) for (const resume of live.turn?.copyWaiters ?? []) resume();
    if (taken && wentBack) this.#files?.discarded(id);
    if (removed) this.#options.attachments.removeFiles(removed);
    live.record = {
      ...live.record,
      reference,
      copyOf: undefined,
      ...(taken && { wentBack: undefined }),
      ...(reference === undefined && { context: null }),
    };
    if (reference === undefined) {
      if (live.unwrittenContext) this.#clock.clearTimeout(live.unwrittenContext.timer);
      live.unwrittenContext = undefined;
      if (!live.turn) this.#put(live);
      this.#options.log(`Cleared the agent's reference for session ${live.record.id}: ${why}`);
    }
  }

  #drop(live: Live, reason: string): void {
    live.drops++;
    if (live.drops <= loggedDrops && !reason.includes(handoverOpening)) {
      this.#options.log(
        `Dropped an event of session ${live.record.id}: ${live.secrets.scrubCut(reason)}`,
      );
    }
  }

  #endDrops(live: Live): void {
    const rest = live.drops - loggedDrops;
    live.drops = 0;
    if (rest > 0) {
      this.#options.log(
        `Dropped ${rest} more ${rest === 1 ? "event" : "events"} of session ${live.record.id}, past the first ${loggedDrops} it logged`,
      );
    }
  }

  #guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.#escalate(error);
    }
  }

  #escalate = (error: unknown): void => {
    if (typeof error === "object" && error !== null) {
      if (this.#escalated.has(error)) return;
      this.#escalated.add(error);
    }
    this.#options.fail(error);
  };

  #startIdle(live: Live): void {
    this.#cancelIdle(live);
    if (live.adapter?.canResume === false) return;
    const now = this.#clock.now();
    live.idleTimer = this.#clock.setTimeout(
      () => this.#guard(() => this.#closeIdle(live)),
      live.background.running.length
        ? Math.max(0, (live.restedAt ?? now) + backgroundLimitMs - now)
        : this.#options.idleCloseMs,
    );
  }

  #closeIdle(live: Live): void {
    this.#noteEnded(live, limitWords);
    void this.#closeAgent(live, "it was idle after its turn ended");
  }

  /** Says in the conversation what still runs in the background and ends now, if anything does. */
  #noteEnded(live: Live, why: string): void {
    const { running } = live.background;
    if (this.#closed || !running.length) return;
    live.background.clear();
    this.#notice(live, endedWithAgentText(why, running));
    this.#put(live);
  }

  #reportBackground(live: Live, works: readonly BackgroundWork[]): void {
    const ran = live.background.running.length > 0;
    live.background.set(
      works,
      live.adapter?.stopBackground !== undefined,
      (text) => live.secrets.scrub(text),
      (key) => live.timeline.subagentItem(key),
    );
    const runs = live.background.running.length > 0;
    if (ran && !runs) archiveActivity(this.#options.db, live.record.id, this.#clock.now());
    if (ran !== runs && live.idleTimer !== undefined) this.#startIdle(live);
    this.#keepBackground(live);
    this.#put(live);
  }

  #trackBackground(live: Live): void {
    const running = live.unconfirmedCommands || live.background.running.length;
    this.#files?.backgroundChanged(
      live.record.id,
      running ? this.#rootOf(live).record.id : undefined,
    );
  }

  #confirmBackgroundStop(live: Live, id: string): void {
    if (this.#closed) return;
    live.background.confirmStop(id);
    if (!live.keptBackground) return;
    live.keptBackground = live.keptBackground.filter((entry) => entry.id !== id);
    this.#cutOff.save(live.record.id, live.keptBackground);
  }

  /** Writes down what runs, at once when there is more of it, and after a while when it ended. */
  #keepBackground(live: Live, atOnce = false): void {
    if (this.#closed) return;
    this.#clock.clearTimeout(live.forgetTimer);
    live.forgetTimer = undefined;
    const running = live.background.unfinished.length;
    this.#trackBackground(live);
    const save = () => {
      live.forgetTimer = undefined;
      live.keptBackground = live.background.unfinished;
      this.#cutOff.save(live.record.id, live.keptBackground);
    };
    const kept = live.keptBackground?.length ?? 0;
    if (!running && !kept) return;
    if (atOnce || running >= kept) return save();
    live.forgetTimer = this.#clock.setTimeout(() => this.#guard(save), forgetAfterMs);
  }

  #cancelIdle(live: Live): void {
    if (live.idleTimer === undefined) return;
    this.#clock.clearTimeout(live.idleTimer);
    live.idleTimer = undefined;
  }

  async #closeAgent(live: Live, reason: string): Promise<void> {
    this.#cancelIdle(live);
    if (this.#closed || (!live.adapter && !live.closingForRestart)) return;
    this.#options.log(`Closed the agent of session ${live.record.id}: ${reason}`);
    if (live.record.archivedAt === null)
      this.#noteEnded(live, `Ended what ran in the background, because ${reason}`);
    live.background.clear();
    this.#keepBackground(live, true);
    await this.#closeWithLastItems(live);
  }

  #stopTimedOut(live: Live, turn: Turn): void {
    this.#guard(() => this.#closeLate(live, turn));
  }

  #closeLate(live: Live, turn: Turn): void {
    if (live.turn !== turn) return;
    this.#options.log(
      `Closed the agent of session ${live.record.id}: it did not end its turn within ${stopTimeoutMs / 1000} seconds of the stop`,
    );
    void this.#closeWithLastItems(live);
    this.#settle(live, { kind: "stopped" });
  }

  async #closeWithLastItems(live: Live): Promise<void> {
    const { id } = live.record;
    const closing = this.#closing.get(id);
    const adapter = live.adapter ?? live.closingForRestart;
    if (!adapter || closing) {
      this.#forgetAdapter(live);
      return closing;
    }
    live.closingGeneration = live.generation;
    try {
      const closed = adapter.close().then(() => {
        live.closingForRestart = undefined;
      });
      return this.#trackClose(id, closed).finally(() => {
        live.closingGeneration = undefined;
      });
    } finally {
      this.#forgetAdapter(live);
    }
  }

  async #trackClose(id: string, closing: Promise<void>) {
    this.#closing.set(id, closing);
    try {
      await closing;
    } finally {
      this.#closing.delete(id);
    }
  }

  #endScope(live: Live, name: "replacement" | "beside") {
    const scope = live[name];
    if (!scope) return;
    const asked = [...scope.requests.values()].filter((request) => !("refused" in request));
    if (asked.length) this.#closeRequests(live, scope, asked, { outcome: "cancelled" });
    if (scope.requests.size) scope.requestKeys.clear();
    else live[name] = undefined;
  }

  #forgetAdapter(live: Live): void {
    this.#endScope(live, "replacement");
    this.#endScope(live, "beside");
    live.background.clear();
    live.unconfirmedCommands = false;
    this.#keepBackground(live);
    live.adapter = undefined;
    live.generation++;
    if (live.piStatus) {
      live.piStatus = undefined;
      this.#put(live);
    }
    for (const cancel of live.stoppingSubagents.values()) cancel();
    live.stoppingSubagents.clear();
    this.#guard(() => live.timeline.forgetSubagents(this.#clock.now()));
    this.#showWork(live);
  }

  #recognised(live: Live, outcome: Extract<TurnOutcome, { kind: "failed" }>): TurnOutcome {
    if (outcome.limit || outcome.untrusted) return outcome;
    const { agent } = live.record;
    const { name } = this.adapter(agent);
    if (conversationHeld.test(outcome.error) || !saysSignedOut(outcome.error)) {
      const computer = this.#options.computerName?.() || "its computer";
      return { ...outcome, why: failureInWords(outcome.error, { name, computer }) };
    }
    this.#options.signInSeen?.(agent, "signed-out");
    const error = signedOutError(name);
    return {
      ...outcome,
      error,
      signedOut: { words: isOurOwn(outcome.error, name) ? null : outcome.error },
    };
  }

  #settle(live: Live, outcome: TurnOutcome, retry?: Turn["queuedMessage"]): void {
    const turn = live.turn;
    if (turn === undefined) return;
    if (live.record.worktree && !live.adapter)
      this.onAgentStart?.(live.record.id, turn.waitingForSetup ? "cancelled" : "failed");
    if (outcome.kind !== "done") this.#options.forgetBrief?.(live.record.id);
    if (outcome.kind === "failed")
      outcome = this.#recognised(live, { ...outcome, error: diagnostic(outcome.error) });
    if (turn.begun) {
      turn.begun(outcome.kind === "failed" ? outcome.error : undefined);
      if (outcome.kind === "failed") outcome = { kind: "stopped", by: "restart" };
    }
    if (outcome.kind === "done" && !turn.compact)
      this.#options.signInSeen?.(live.record.agent, "signed-in");
    const now = this.#clock.now();
    const limit =
      outcome.kind === "failed" && outcome.limit
        ? {
            resetsAt: resolveReset(
              live.record.agent,
              outcome.limit.resetsAt,
              now,
              this.#options.limits?.latest(live.record.agent),
            ),
          }
        : undefined;
    if (turn.stop) turn.stop.isCut = outcome.kind === "stopped";
    const { turnEnd, state } = settlement(
      outcome.kind === "failed"
        ? { ...outcome, limit }
        : outcome.kind === "stopped"
          ? { by: turn.stop?.by, ...outcome }
          : outcome,
    );
    const refused = this.#asksAboutRefusal(live, turn, outcome) ? turn.refused : undefined;
    let refusal: RefusalRequest | undefined;
    const next: SessionRecord = {
      ...live.record,
      state: refused || live.beside?.requests.size ? "needs-you" : state,
      limit,
      lastActivity: now,
    };
    if (live.beside) live.beside.state = state;
    const parent = next.parent ? this.#get(next.parent) : undefined;
    const isStarters = this.#starterTurns.owner(next.id) === "runs";
    const hearer = parent ?? (isStarters ? this.#starterHere(live) : undefined);
    let delivery: (Report & { id: string }) | undefined;
    const requests = [...turn.requests.values()];
    const context = live.unwrittenContext;
    if (context !== undefined) next.context = context.figure;
    let returned: string[] = [];
    const hasPassing = live.queue.some(({ passing }) => passing);
    let ended: ItemContent[] = [];
    Timeline.commitAll(parent ? [live.timeline, parent.timeline] : [live.timeline], () => {
      for (const request of requests) {
        this.#writeClosed(live, request, { outcome: "cancelled" }, now);
      }
      if (outcome.kind === "stopped" && turn.stop?.by !== "restart")
        this.#cutOff.clearInstead(next.id);
      if (state === "stopped") live.timeline.stopSubagents(now);
      ended = live.timeline.settle(now, turnEnd);
      this.#options.finishNews?.(next.id, outcome.kind === "done");
      const isRestart = outcome.kind === "stopped" && (outcome.by ?? turn.stop?.by) === "restart";
      if (next.state === "needs-you") this.#cutOff.saveRecovery(next.id, { resting: state });
      else if (!isRestart) this.#cutOff.clearRecovery(next.id);
      if (turn.compact) this.#cutOff.endCompaction(next.id);
      const hasIt =
        outcome.kind === "done" || (outcome.kind !== "failed" && turn.startedIn && !isRestart);
      if (turn.mayMiss && hasIt) this.#cutOff.clearMissed(next.id);
      this.#releaseWatch(live, turn.firstSeq);
      if (this.#keepsPoints(live)) {
        const { reference } = next;
        const untaken = turn.startedIn === undefined && turn.point === undefined;
        this.#points.end(next.id, turn.firstSeq, { reference, point: turn.point, untaken });
      }
      if (next.wentBack?.sent) {
        next.wentBack = { ...next.wentBack, sent: false };
        this.#points.setWentBack(next.id, next.wentBack);
      }
      if (
        outcome.kind === "done" &&
        turn.handover !== undefined &&
        turn.handover === next.pendingHandover
      ) {
        this.#store.consumeHandover(next.id, turn.handover);
        next.pendingHandover = undefined;
      }
      if (outcome.kind === "done") this.pages.told(turn.told.get("start"));
      const message = this.#store.lastAgentMessage(next.id);
      const said = message && message.seq >= turn.firstSeq ? message.text : null;
      if (isStarters)
        this.#starterTurns.ends(
          next.id,
          this.#hasStarterAway(live) ? this.#endedTurn(live, state, outcome, said) : undefined,
        );
      const isKept = this.#pausing.has(next.id) && outcome.kind !== "stopped";
      if (hearer && (isKept || !(parent && this.#stopping.has(parent.record.id)))) {
        const report = said === null ? null : this.#cleanPair(live, hearer, said);
        delivery = this.#endReport(live, hearer, outcome, report);
        this.#store.saveReport(delivery.id, hearer.record.id, delivery.notice);
      }
      if (parent) {
        const report = said === null ? null : this.#cleanPair(live, parent, said);
        if (turn.run) {
          const result = report === null ? null : cutString(report, subagentLimits.result);
          parent.timeline.finishChild(
            turn.run,
            {
              ...this.#childItem(live, parent),
              status: outcome.kind === "interrupted" ? "stopped" : outcome.kind,
              duration: worked(turn, now),
              result,
              resultCut: result !== report,
              ...(outcome.kind === "failed" && {
                error: oneLine(this.#cleanPair(live, parent, outcome.error), subagentLimits.error),
              }),
            },
            now,
          );
        }
      }
      const used = this.usage.settle(live.record.id, now);
      this.#store.endWorktreeTurn(live.record, now);
      if (used && live.usageTurn && live.timeline.seq < live.usageTurn.seq) {
        const content = {
          kind: "compaction",
          trigger: "manual",
          status: "done",
          tokensBefore: null,
          tokensAfter: null,
        } as const;
        live.timeline.addNow(randomUUID(), content, now);
        ended.push(content);
      }
      next.snoozedUntil = null;
      if (limit) {
        const settings = this.#options.limitSettings?.(next.id) ?? {};
        if (settings.snoozeUntilLimit && limit.resetsAt !== null)
          Object.assign(next, this.#snooze(live, limit.resetsAt, now));
        const text = planContinue(next, settings);
        if (text) live.timeline.addNow(randomUUID(), { kind: "notice", text }, now);
      }
      if (refused) refusal = this.#writeRefusal(live, refused, now);
      next.seq = live.timeline.seq;
      next.unread = afterActivity(next.unread, next.seq);
      this.#store.updateSession(next);
      if (context !== undefined) this.#store.setContext(live.record.id, context.figure);
      returned = this.#store.steersToFront(live.record.id);
      if (retry) {
        const id = randomUUID();
        this.#store.appendEntry(next.id, { id, kind: "held", text: retry.text, at: now });
        if (retry.quotes) this.#store.saveQueueLinks(next.id, id, retry.quotes);
        this.#options.attachments.queue(retry.files, next.id, id, now);
      }
      if (
        outcome.kind === "done" &&
        live.queue.length &&
        !turn.move &&
        (!this.#stopping.has(next.id) || this.#pausing.has(next.id)) &&
        this.#cutOff.instead(next.id) === undefined
      )
        this.#store.delayQueue(next.id);
    });
    if (context !== undefined) {
      this.#clock.clearTimeout(context.timer);
      live.unwrittenContext = undefined;
    }
    if (live.usageTurn) live.usageTurn.at = now;
    for (const resume of turn.copyWaiters ?? []) resume();
    live.turn = undefined;
    this.#options.quickReplies?.()?.end(live.record.id);
    live.restsAfterOwnTurn = turn.own;
    if (!turn.own) live.restedAt = now;
    this.#files?.turnEnded(live.record.id);
    turn.record.end(outcome.kind, outcome.kind === "failed" ? failureCode(outcome) : undefined);
    live.suggestion = this.#suggests() ? turn.suggestion : undefined;
    turn.browserActions?.abort();
    if (turn.firstChildTurn && next.parent) {
      if (outcome.kind === "done") this.#failures.delete(next.parent);
      if (outcome.kind === "failed") this.#failedStart(next.parent);
    }
    this.#options.attachments.release(turn);
    if (turn.stop) this.#clock.clearTimeout(turn.stop.timer);
    if (refusal) {
      live.beside ??= { requests: new Map(), requestKeys: new Set(), state };
      live.beside.requests.set(refusal.id, refusal);
      this.#options.log(`Opened the question ${refusal.id} in session ${next.id}`);
    }
    if (outcome.kind !== "done" || this.#stopping.has(next.id)) this.#proposals.delete(next.id);
    live.record = next;
    if (returned.length > 0 || hasPassing || retry) this.#changeQueue(live);
    this.#endDrops(live);
    this.#put(live);
    if (limit && !this.#closed) {
      this.#scheduleWake();
      this.#continues.schedule();
    }
    this.#options.turnEnded?.(live.record.id);
    this.#options.tools?.turnEnded(live.record.id, outcome.kind === "stopped");
    for (const request of requests) {
      this.#logClosed(live.record.id, request.id, request.kind, "cancelled");
      if (request.kind === "approval" && "settle" in request) request.settle();
    }
    this.#logReturned(live.record.id, returned);
    for (const content of ended) this.#logEnded(live.record.id, content);
    const closeReason = live.closeAfterTurn;
    live.closeAfterTurn = undefined;
    if (live.adapter !== undefined && !this.#closed) {
      if (closeReason !== undefined) void this.#closeAgent(live, closeReason);
      else if (live.hold === undefined) this.#startIdle(live);
    }
    turn.stop?.resolve();
    if (hearer && delivery) this.#push(live.record.id, hearer, delivery);
    const instead = this.#cutOff.instead(next.id);
    if (turn.move && !this.#closed) {
      if (outcome.kind === "done" && !this.#stopping.has(next.id))
        this.#moveAfterTurn(live, turn.move).catch(this.#escalate);
      else
        this.addNotice(
          next.id,
          live.secrets.scrub("Work was not moved because the turn did not finish normally."),
        );
    } else if (outcome.kind !== "stopped" && instead !== undefined && !this.#closed)
      this.#sendInstead(live, instead);
    else if (outcome.kind === "done" && !this.#stopping.has(next.id)) this.#drain(live);
  }

  #cleanPair(live: Live, parent: Live, text: string) {
    return parent.secrets.scrub(live.secrets.scrub(text));
  }

  #childTitle(live: Live, parent: Live, title = live.record.title) {
    return oneLine(this.#cleanPair(live, parent, title), subagentLimits.name);
  }

  #waitForChildren(caller: string, ids: string[]) {
    const parent = this.#get(caller);
    const targets = ids.flatMap((id) => {
      const child = this.#get(id);
      const run = child.turn?.run;
      return child.record.parent === caller && run ? [{ child, run }] : [];
    });
    const change = (delta: number) => {
      for (const { child, run } of targets) {
        const before = this.#childWaits.get(run.id) ?? 0;
        const count = before + delta;
        if (count) this.#childWaits.set(run.id, count);
        else this.#childWaits.delete(run.id);
        if (!!before === !!count || child.turn?.run !== run) continue;
        const content = this.#childItem(child, parent);
        if (count) content.awaited = true;
        parent.timeline.commit(() => parent.timeline.rewrite(run, content, this.#clock.now()));
      }
    };
    change(1);
    return () => change(-1);
  }

  #childItem(live: Live, parent: Live, title?: string): Subagent {
    return {
      kind: "subagent",
      name: this.#childTitle(live, parent, title) || null,
      description: live.record.agent,
      depth: this.#depth(live.record),
      status: "running",
      progress: null,
      result: null,
      resultCut: false,
      duration: null,
    };
  }

  #endReport(live: Live, hearer: Live, outcome: TurnOutcome, report: string | null) {
    const status =
      outcome.kind === "failed"
        ? `failed: ${oneLine(this.#cleanPair(live, hearer, outcome.error), subagentLimits.error)}`
        : outcome.kind;
    const source = this.#reportSource(live, hearer);
    return {
      id: randomUUID(),
      reporter: source.reporter,
      ...endedWords(source, status, report),
    };
  }

  #reportSource(live: Live, hearer: Live): ReportSource {
    return {
      reporter: live.record.parent ? "subagent" : "session",
      title: this.#childTitle(live, hearer),
      id: live.record.id,
    };
  }

  /**
   * The session whose agent started this one for the person. The coordinator of a project hears of
   * its sessions by news, and an automation of no session.
   */
  #starterOf({ id, startedBy, parent, schedule }: SessionRecord): string | undefined {
    if (!startedBy || parent || schedule !== undefined) return undefined;
    return this.#options.mission?.(id, parent) ? undefined : startedBy;
  }

  #hasStarterAway({ record }: Live): boolean {
    const starter = this.#starterOf(record);
    return starter !== undefined && readAwaySession(starter) !== undefined;
  }

  /** The starter on this computer, while what the session does is for it. */
  #starterHere(live: Live): Live | undefined {
    const starter = this.#starterOf(live.record);
    if (starter === undefined || readAwaySession(starter)) return undefined;
    const owner = this.#starterTurns.owner(live.record.id);
    return owner === undefined || owner === "another" ? undefined : this.#lookup(starter);
  }

  /** How the caller hears of the turns that it starts in a session. */
  #reportsBack(caller: string, id: string): "message" | "notice" | undefined {
    const { record } = this.#get(id);
    if (this.#starterOf(record) !== caller) return undefined;
    return !readAwaySession(caller) && higher(this.#get(caller).record.mode, record.mode)
      ? "notice"
      : "message";
  }

  /** What a starter on another computer hears. */
  #starterTurn(id: string) {
    const live = this.#get(id);
    const owner = this.#starterTurns.owner(id);
    if (this.#starterOf(live.record) === undefined) return undefined;
    const question =
      owner === undefined || owner === "another"
        ? undefined
        : openRequests(live).find((open) => open.kind === "question" && !open.personOnly)?.id;
    return { runs: owner === "runs", question, ended: this.#starterTurns.lastEnded(id) };
  }

  #endedTurn(
    live: Live,
    state: SessionRecord["state"],
    outcome: TurnOutcome,
    said: string | null,
  ): EndedTurn {
    const clean = (text: string) => live.secrets.scrub(text);
    return {
      turn: live.timeline.seq,
      state: state === "error" || state === "stopped" ? state : "done",
      ...(said !== null && { report: cutString(clean(said), maxReportedLength + 1) }),
      ...(outcome.kind === "failed" && {
        error: oneLine(clean(outcome.error), subagentLimits.error),
      }),
    };
  }

  /** What becomes of whose turn it is when a turn with this input begins. */
  #turnOwner({ record }: Live, input: TurnInput): "runs" | "another" | "same" {
    if (input.kind !== "message") return "same";
    switch (input.automatic) {
      case "restart":
      case "limit-reset":
      case "job-ended":
        return "same";
      case undefined:
        break;
      default:
        return "another";
    }
    const from = input.origin?.session;
    if (from === undefined) return "another";
    if (from === this.#starterOf(record)) return "runs";
    const away = readAwaySession(from);
    const isOwnWork = away
      ? away.role === "for"
      : this.#store.session(from)?.startedBy === record.id;
    return isOwnWork ? "same" : "another";
  }

  #beginOwnedTurn(live: Live, input: TurnInput): void {
    const { id } = live.record;
    if (input.kind === "compact" || this.#starterOf(live.record) === undefined) return;
    const now = this.#turnOwner(live, input);
    const before = this.#starterTurns.owner(id);
    if (now !== "same") this.#starterTurns.begins(id, now);
    else if (before === "ended") this.#starterTurns.begins(id, "runs");
  }

  /** Tells the starter of a turn that a restart cut off and that does not go on. */
  #endCutStarterTurn(live: Live): void {
    const { id } = live.record;
    if (live.turn || this.#starterTurns.owner(id) !== "runs") return;
    const outcome = { kind: "interrupted" } as const;
    const starter = this.#starterHere(live);
    const delivery = starter && this.#endReport(live, starter, outcome, null);
    inTransaction(this.#options.db, () => {
      this.#starterTurns.ends(
        id,
        this.#hasStarterAway(live) ? this.#endedTurn(live, "stopped", outcome, null) : undefined,
      );
      if (starter && delivery)
        this.#store.saveReport(delivery.id, starter.record.id, delivery.notice);
    });
    if (starter && delivery) this.#push(id, starter, delivery);
  }

  /** Wakes the session that started work on another computer. */
  reportFromAway(child: string, starter: string, report: Report): void {
    if (report.reporter === "subagent" && this.#claims.get(starter)?.computer) return;
    this.#push(child, this.#get(starter), report);
  }

  /** Shows a run of work on another computer in the session that started it, or its next state. */
  showAwayRun(starter: string, content: Subagent, run?: AwayRun) {
    if (this.#claims.get(starter)?.computer) return run;
    const live = this.#get(starter);
    const now = this.#clock.now();
    const next = { ...live.record };
    let shown = run;
    live.timeline.commit(() => {
      if (run) live.timeline.finishChild(run, content, now);
      else shown = live.timeline.startChild(undefined, content, now);
      next.seq = live.timeline.seq;
      this.#store.updateSession(next);
    });
    live.record = next;
    return shown;
  }

  /** Publishes the starter's state after the other computer's report has been stored. */
  awayChanged(starter: string): void {
    if (this.#options.away?.running(starter)) this.#parentsWithRemoteSubagents.add(starter);
    else this.#parentsWithRemoteSubagents.delete(starter);
    const live = this.#find(starter);
    if (live) this.#put(live);
    this.onStandingChanged?.(starter);
  }

  #push(child: string, parent: Live, { text, notice, id, reporter = "subagent" }: Report) {
    const session = parent.record.id;
    const version = parent.stopVersion;
    const followUp = !!parent.turn;
    if (this.#closed) return;
    const isSubagent = reporter === "subagent";
    const claim = this.#claims.get(session);
    if (claim?.computer && !isSubagent) {
      const again = () => {
        const moved = this.#lookup(session);
        if (moved) this.#push(child, moved, { text, notice, id, reporter });
      };
      claim.done.then(again).catch(this.#escalate);
      return;
    }
    const fallBack = () => {
      const hearer = this.#lookup(session);
      if (hearer) this.#notice(hearer, cutString(notice, maxNoticeLength), id);
    };
    if (this.#stopping.has(session) && !this.#pausing.has(session)) {
      if (!isSubagent) fallBack();
      return;
    }
    const stopped = () => {
      if (this.#closed) return true;
      if (parent.stopVersion === version) return false;
      if (
        followUp &&
        (parent.turn || parent.record.state === "stopped" || parent.record.state === "error")
      )
        return false;
      if (isSubagent) this.#store.finishReport(id);
      else fallBack();
      return true;
    };
    const refused = (error: unknown) => {
      if (!(error instanceof MethodError)) return this.#escalate(error);
      if (stopped()) return;
      fallBack();
      this.#options.log(
        `${isSubagent ? "Subagent" : "Session"} ${child} could not send to session ${session}: ${error.code}`,
      );
    };
    try {
      if (parent.record.archivedAt !== null)
        throw new MethodError(errorCode.sessionArchived, "The session is archived");
      const origin = this.#message(child, this.#deliveryMode(parent));
      const from: SentBy = {
        [sender]: {
          session: child,
          signal: new AbortController().signal,
          push: { origin, followUp, id },
        },
      };
      const result = this.inWorktree(session, () => {
        if (stopped()) return;
        return this.send({ session, text, delivery: "queue", ...from }).pending;
      });
      if (result instanceof Promise) result.catch(refused);
    } catch (error) {
      refused(error);
    }
  }

  #titleOptions(live: Live, generation: number, first: Turn["firstTitle"]) {
    if (!first || live.record.reference !== undefined) return;
    const { title, message } = first;
    if (message === undefined) return { initialTitle: title };
    return {
      acceptTitle: (answer: string) => {
        if (
          !this.#closed &&
          generation === live.generation &&
          live.record.title === title &&
          this.#options.titleWriter?.() === null
        )
          this.#titles.applyGenerated(live.record.id, message, live.secrets.scrub(answer));
      },
    };
  }

  #startTurn(
    live: Live,
    adapter: AgentAdapter,
    input: TurnInput,
    from: Partial<SessionRecord> & { lastActivity: number },
    queued?: QueuedEntry,
    cut?: Cut,
  ): void {
    this.#checkAgent(live.record, "message");
    const entry = queued?.id;
    const now = this.#clock.now();
    this.#refuseClaim(live.record.id);
    this.#refuseSource(live);
    if (this.#hasNoAwayMode(live)) {
      const { agent, mode } = live.record;
      throw new ActionError(errorCode.notAllowed, modeNotOffered(agent, mode));
    }
    this.#options.checkWorkerStart?.(live.record.id);
    const ceiling = this.#options.workerCeiling?.(live.record.id);
    if (
      ceiling &&
      (higher(live.record.mode, ceiling) ||
        !this.#options.modes.offers(live.record.agent, live.record.mode))
    )
      throw new ActionError(
        errorCode.notAllowed,
        "The worker’s permission mode is no longer available for this project",
      );
    let firstSeq = live.timeline.seq + 1;
    if (this.#stopping.has(live.record.id))
      throw new MethodError(errorCode.sessionBusy, "The session is being stopped");
    if (
      live.record.parent &&
      (!live.hold || this.#goOnHolds.has(live.record.id)) &&
      input.kind !== "own"
    )
      this.#place(live.record.parent, live.record.id);
    const goesOn =
      input.kind === "message"
        ? input.automatic === "restart"
        : input.kind === "compact" && input.again !== undefined;
    if (!goesOn) this.#endCutStarterTurn(live);
    const cancelled = live.record.continueAt !== null;
    const next: SessionRecord = {
      ...live.record,
      ...from,
      state: hasAgentRequests(live) ? "needs-you" : "working",
      limit: undefined,
      guidedFromAway: this.#staysGuided(live, input),
    };
    const parent = next.parent ? this.#get(next.parent) : undefined;
    let run: Turn["run"];
    let removed: string[] = [];
    let cutOff: Turn["cutOff"];
    let missed: Turn["missed"];
    let mayMiss = false;
    let queuedMessage: Turn["queuedMessage"];
    let messageSeq: number | undefined;
    let names: NamedThreads | undefined;
    const broughtBack = live.record.archivedAt !== null && next.archivedAt === null;
    let publishSchedules: (() => void) | undefined;
    let publishAsked: (() => void) | undefined;
    const timelines = parent ? [live.timeline, parent.timeline] : [live.timeline];
    const refusalClosing: StoredClosing = (input.kind === "message" && input.refusalAnswer) || {
      outcome: "cancelled",
    };
    let refusal: RefusalRequest | undefined;
    const save = () => {
      this.#cancelIdle(live);
      live.timeline.beginTurn();
      refusal = this.#writeRefusalClosed(live, refusalClosing, now);
      firstSeq = live.timeline.seq + 1;
      this.#beginOwnedTurn(live, input);
      this.#store.clearDelay(next.id);
      this.#interrupted.delete(next.id);
      if (cut) {
        const result = this.#cut(
          live,
          cut,
          true,
          input.kind === "message" ? ids(input.attachments) : [],
        );
        removed = result.removed;
        Object.assign(next, result.changed, { state: next.state });
        firstSeq = live.timeline.seq + 1;
      } else if (next.wentBack && !next.wentBack.sent) {
        next.wentBack = { ...next.wentBack, sent: true };
        this.#points.setWentBack(next.id, next.wentBack);
      }
      if (parent)
        run = parent.timeline.startChild(next.id, this.#childItem(live, parent, next.title), now);
      const queuedLinks =
        entry !== undefined ? this.#store.removeEntry(live.record.id, entry) : undefined;
      if (
        entry &&
        adapter.id === "codex" &&
        input.kind === "message" &&
        !input.origin &&
        !input.forwarded &&
        !input.automatic
      )
        queuedMessage = { text: input.text, files: ids(input.attachments), quotes: queuedLinks };
      let recoveryPrefix: CutMessage | undefined;
      const replacing = input.kind === "message" && input.replacingDenial === true;
      const given = input.kind === "message" ? input.left : undefined;
      const left = given ?? this.#leftOff(next.id, replacing);
      const told = left && input.kind === "message" && (goesOn || !input.text.startsWith("/"));
      if (told) {
        const cut = goesOn ? left : { ...left, again: false };
        const notice = { kind: "notice", text: cutOffNotice(cut) } as const;
        const starts = goesOn && ({ startsTurn: true } as const);
        const { seq } = live.timeline.addNow(randomUUID(), { ...notice, ...starts }, now);
        if (goesOn) firstSeq = seq;
        else {
          const lost = left.turn === "goes-on" ? left.message : undefined;
          cutOff = {
            text: cutOffPrompt(cut, lost?.text, input.text.length),
            attachments: this.#stillStored(live, lost?.attachments ?? [], input.attachments),
          };
          if (lost) recoveryPrefix = { text: cutOff.text, attachments: ids(cutOff.attachments) };
        }
      }
      const holdsMissed = !!told && left.turn === "goes-on" && left.message?.combined === true;
      const noted =
        input.kind === "message" && (goesOn ? holdsMissed : !startsWithCommand(input.text))
          ? this.#missed(next.id, input)
          : undefined;
      mayMiss = noted !== undefined;
      if (input.kind === "message" && noted?.before && !holdsMissed) {
        const beside = [...(cutOff?.attachments ?? []), ...input.attachments];
        const { text, attachments } = noted.before;
        missed = { text, attachments: this.#stillStored(live, attachments, beside) };
        recoveryPrefix = {
          text: cutOff ? cutOff.text + "\n\n" + text : text,
          attachments: ids([...(cutOff?.attachments ?? []), ...missed.attachments]),
        };
      }
      if (!told || left.turn !== "goes-on") this.#options.finishNews?.(next.id, false);
      if (replacing) this.#cutOff.consumeInstead(next.id);
      this.#cutOff.turnBegins(next.id, {
        goesOn: goesOn && !given?.byPerson,
        told: !!told || replacing,
        ...(input.kind === "compact" && { compact: { lastActivity: next.lastActivity } }),
      });
      if (live.restart) this.#cutOff.setTurn(next.id, "stopping");
      if (input.kind === "compact" && goesOn) {
        const notice = { kind: "notice", text: compactAgainNotice, startsTurn: true } as const;
        firstSeq = live.timeline.addNow(randomUUID(), notice, now).seq;
      }
      if (input.kind === "own") {
        const text = live.secrets.scrub(ownTurnText(input.after));
        const notice = { kind: "notice", text, startsTurn: true } as const;
        firstSeq = live.timeline.addNow(randomUUID(), notice, now).seq;
      }
      if (input.kind === "message") {
        const turn = { model: next.model, effort: next.thinkingLevel };
        if (!input.origin && !input.automatic && !entry)
          wroteAgain(this.#options.db, next.id, live.record.archivedAt !== null);
        this.#store.finishReport(input.report);
        this.#options.attachments.send(ids(input.attachments), now);
        next.continueAt = null;
        input.accepted?.();
        if (input.asks) publishAsked = this.#options.asked?.(next.id, input.asks);
        next.continueCount = input.automatic === "limit-reset" ? live.record.continueCount + 1 : 0;
        if (input.automatic === "limit-reset") {
          live.timeline.addNow(
            randomUUID(),
            {
              kind: "notice",
              text: "Whaleshark continued this session because the usage limit reset.",
            },
            now,
          );
          firstSeq = live.timeline.addNow(
            randomUUID(),
            { kind: "user", turn, text: input.text, automatic: input.automatic },
            now,
          ).seq;
        } else if (
          input.automatic === "schedule" ||
          input.automatic === "job-ended" ||
          input.automatic === "watch"
        ) {
          const author = input.origin?.session ?? queued?.origin?.session ?? queued?.scheduledBy;
          firstSeq = live.timeline.addNow(
            randomUUID(),
            {
              kind: "user",
              turn,
              text: input.text,
              automatic: input.automatic,
              automaticId: input.automaticId,
              ...(author && { from: { session: author } }),
            },
            now,
          ).seq;
          if (input.automatic === "watch") {
            if (entry) this.#releaseWatch(live, entry, firstSeq);
            else input.watch?.accepted(undefined, firstSeq);
          }
        } else if (input.automatic === "mission") {
          const { text, news } = input;
          firstSeq = live.timeline.addNow(
            randomUUID(),
            { kind: "user", turn, text, news },
            now,
          ).seq;
        } else if (input.automatic !== "restart") {
          if (!entry && !input.origin) this.#resetWatch(live);
          if (!input.origin && !input.forwarded && input.report === undefined)
            names = this.#options.names?.(next.id, input.text);
          live.timeline.withSender(input.origin?.session ?? null, () =>
            live.timeline.addUser(
              input.text,
              now,
              input.attachments.map(publicAttachment),
              turn,
              entry ?? input.key,
              this.#store.quoteLinks(next.id, input.text, queuedLinks ?? input.quotes),
              { ...input, names },
            ),
          );
          firstSeq = live.timeline.seq;
        }
      }
      next.seq = live.timeline.seq;
      if (input.kind === "message") messageSeq = goesOn ? left?.message?.seq : next.seq;
      if (next.state === "needs-you") this.#cutOff.clearRecovery(next.id);
      if (noted) {
        const isNew = takesMore(input) && !noted.isLastAgain;
        this.#cutOff.saveMissed(next.id, isNew ? [...noted.seqs, next.seq] : noted.seqs);
      }
      if (recoveryPrefix)
        this.#cutOff.saveRecovery(next.id, { seq: next.seq, prefix: recoveryPrefix });
      this.#store.updateSession(next);
      if (this.#files || this.#keepsPoints(live)) this.#points.begin(next.id, firstSeq, now);
      if (broughtBack) publishSchedules = this.#schedules?.unarchive([next.id]);
    };
    Timeline.commitAll(timelines, save, entry !== undefined);
    if (refusal) this.#forgetRefusal(live, refusal, refusalClosing.outcome);
    live.record = next;
    publishSchedules?.();
    if (cut) {
      this.#options.attachments.removeFiles(removed);
      this.#forgetShown(live);
    }
    this.#files?.turnStarted(next.id, firstSeq, this.#rootOf(live).record.id, true);
    if (entry !== undefined) this.#changeQueue(live);
    this.#endDrops(live);
    const starting = [...this.#starting].find((start) => start.child === live.record.id);
    if (starting) this.#starting.delete(starting);
    if (input.kind === "message" && !input.automatic && !input.origin)
      this.#failures.delete(live.record.id);
    let begun: Turn["begun"];
    if (live.restart) live.restart.begun = new Promise((resolve) => (begun = resolve));
    live.unrestarted = undefined;
    const turn: Turn = {
      run,
      begun,
      firstSeq,
      messageSeq,
      queuedMessage,
      preparing: input.kind !== "own",
      compact: input.kind === "compact",
      own: input.kind === "own",
      beganWithNews: input.kind === "message" && input.automatic === "mission" && !input.begins,
      firstChildTurn: !!starting,
      requests: new Map(),
      requestKeys: new Set(),
      workingSince: now,
      told: new Map(),
      names: new Map([["start", names]]),
      filesNewer: next.wentBack?.filesNewer === true,
      cutOff,
      missed,
      mayMiss,
      ...(!queued &&
        takesMore(input) &&
        this.#isCoordinator(next.id) && {
          together: new Together(now + (this.#options.gatherMs ?? 0), live.queue),
        }),
      record: new TurnRecord({
        session: live.record.id,
        project: live.record.project,
        parentSession: live.record.parent,
        agent: live.record.agent,
        model: live.record.model,
        cause: causeOf(input),
      }),
      step: new StepText(input.kind === "compact" ? compactingText : startedText, (text, options) =>
        this.#shortenPaths(live.secrets.scrub(text, options)),
      ),
    };
    if (input.kind === "message") {
      this.#options.attachments.hold(
        turn,
        ids([...(cutOff?.attachments ?? []), ...(missed?.attachments ?? []), ...input.attachments]),
      );
      this.#options.attachments.hold(turn, answeredFiles(refusalClosing));
      if (adapter.id === "opencode" && next.reference === undefined && !next.copyOf) {
        if (
          this.#options.titleWriter?.() ||
          this.#options.titleInstructions?.(next.project)?.trim()
        )
          turn.firstTitle = { title: from.title ?? firstTitle(input.text) };
        else if (from.title !== undefined)
          turn.firstTitle = { title: from.title, message: prefix(input.text, 2000) };
      }
    }
    if (input.kind === "message" && (!input.automatic || input.origin)) {
      live.hops =
        input.automatic === "schedule" && input.origin?.session === live.record.id
          ? Math.max(live.hops, input.origin.hops)
          : (input.origin?.hops ?? 0);
    }
    live.turn = turn;
    live.suggestion = undefined;
    live.usageTurn = { seq: firstSeq, at: null, fast: !!live.record.fast, record: turn.record };
    this.#runRestoredSetup(next.id);
    if (cancelled && input.kind === "message" && input.automatic !== "limit-reset")
      this.#continues.schedule();
    this.#put(live);
    if (starting) this.#showWork(this.#find(starting.parent));
    this.#options.sign?.(live.record.id);
    publishAsked?.();
    this.#endGoOnHold(live.record.id);
    if (input.kind === "own") {
      turn.startedIn = live.adapter;
      return;
    }
    const begin = () => {
      if (this.#closed || live.turn !== turn) return;
      if (turn.waitingForSetup && (turn.stop || this.#stopping.has(next.id))) return;
      turn.waitingForSetup = false;
      if (next.worktree && !live.adapter) this.onAgentStart?.(next.id, "running");
      this.#begin(live, turn, adapter, input).catch(this.#escalate);
    };
    if (next.worktree && !live.adapter && this.waitForSetup?.(next.id, begin)) {
      turn.waitingForSetup = true;
      return;
    }
    queueMicrotask(begin);
  }

  #startOwnTurn(live: Live, after: BackgroundWork | undefined): void {
    if (live.turn) return;
    try {
      if (this.#options.pause?.of(live.record.id))
        throw new MethodError(errorCode.projectPaused, "A pause ended the work of this session");
      this.#startTurn(
        live,
        this.adapter(live.record.agent),
        { kind: "own", after },
        { lastActivity: live.record.lastActivity },
      );
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#options.log(
        `Refused a turn that the agent of session ${live.record.id} began by itself: ${error.code}`,
      );
      live.adapter?.interrupt();
    }
  }

  /** Whether the agent began the session's last turn by itself. */
  restsAfterOwnTurn(id: string): boolean {
    return this.#find(id)?.restsAfterOwnTurn ?? false;
  }

  /** The open questions of a session that another session may answer, the oldest first. */
  #openQuestions(id: string): { request: string; takesWords: boolean }[] {
    return openRequests(this.#get(id)).flatMap((open) =>
      open.kind === "question" && !open.personOnly && open.form.kind === "question"
        ? {
            request: open.id,
            takesWords: open.form.questions.length === 1 && open.form.questions[0]!.written,
          }
        : [],
    );
  }

  personOnlyQuestion(id: string, request: string): boolean {
    const live = this.#find(id);
    return (
      !!live &&
      scopesOf(live).some(({ requests }) => {
        const open = requests.get(request);
        return open?.kind === "question" && open.personOnly;
      })
    );
  }

  resumeQueue(id: string): void {
    const live = this.#sessions.get(id);
    if (
      !this.#closed &&
      live &&
      this.#sendsWaiting(live) &&
      live.record.archivedAt === null &&
      !this.#goesOn(live.record)
    )
      this.#drain(live);
  }

  /** A stop or a failure holds the queue, but not a run that came afterwards for a fresh agent. */
  #sendsWaiting(live: Live): boolean {
    return (
      stateBehindRefusal(live) === "done" ||
      (live.queue.some(waitsFresh) && this.#store.isDelayed(live.record.id))
    );
  }

  #drainLater(live: Live, ms: number): void {
    const version = live.stopVersion;
    const waiting = this.#waitingDrains.get(live);
    if (this.#closed || (waiting?.version === version && waiting.ms <= ms)) return;
    if (waiting) this.#clock.clearTimeout(waiting.timer);
    const timer = this.#clock.setTimeout(
      () =>
        this.#guard(() => {
          this.#waitingDrains.delete(live);
          if (
            !this.#closed &&
            this.#sessions.get(live.record.id) === live &&
            version === live.stopVersion &&
            this.#sendsWaiting(live) &&
            !live.turn &&
            live.record.archivedAt === null
          ) {
            if (ms === lookAgainMs && this.#keepsFresh(live)) this.#drainLater(live, ms);
            else this.#drain(live);
          }
        }),
      ms,
    );
    this.#waitingDrains.set(live, { timer, ms, version });
  }

  #drain(live: Live): void {
    const owner = this.#owner(live.record.id);
    if (owner.record.worktree === null) return this.#drainNow(live);
    this.#drainInWorktree(live, owner, live.stopVersion).catch(this.#escalate);
  }

  async #drainInWorktree(live: Live, owner: Live, version: number): Promise<void> {
    for (;;) {
      await this.whenRemoved(owner.record.id);
      const worktree = owner.record.worktree;
      if (
        worktree?.state !== "ready" ||
        !live.queue.some((queued) => queued.kind === "follow-up")
      ) {
        return;
      }
      const present = await this.#presence.present(worktree);
      if (this.#closed) return;
      if (this.#removals.has(owner.record.id)) continue;
      this.#markPresence(owner, present);
      if (
        live.turn !== undefined ||
        live.record.archivedAt !== null ||
        live.stopVersion !== version ||
        owner.record.worktree?.state !== "ready"
      ) {
        return;
      }
      return this.#drainNow(live);
    }
  }

  #drainNow(live: Live) {
    if (
      this.#proposals.get(live.record.id)?.state === "accepted" ||
      !live.queue.some((entry) => entry.kind === "follow-up") ||
      this.#cutOff.instead(live.record.id) !== undefined ||
      this.#stopping.has(live.record.id) ||
      this.#options.pause?.of(live.record.id)
    )
      return;
    const deferred = (error: unknown) => {
      if (!(error instanceof MethodError)) throw error;
      const next = this.#nextToSend(live);
      if (next?.fresh) return this.#freshFailed(live, next, error);
      if (error.code === errorCode.storageFull) this.#drainLater(live, storageRetryMs);
      else if (this.#keepsFresh(live)) this.#drainLater(live, lookAgainMs);
      this.#options.log(`Deferred queue drain for session ${live.record.id}: ${error.code}`);
    };
    try {
      this.#refuseClaim(live.record.id);
      const pending = this.#prepareTurnMode(live, () => {
        if (!live.turn && live.record.archivedAt === null) this.#drain(live);
      });
      if (pending) pending.catch(deferred).catch(this.#escalate);
      else this.#deliverNext(live, (entry) => this.#goesOut(live, entry));
    } catch (error) {
      deferred(error);
    }
  }

  #goesOut({ record: { state } }: Live, entry: QueuedEntry): boolean {
    const isHeld = state === "idle" || state === "error" || state === "stopped";
    return entry.kind === "follow-up" && (!isHeld || !!entry.fresh);
  }

  #nextToSend(live: Live): QueuedEntry | undefined {
    const keepsFresh = this.#keepsFresh(live);
    return live.queue.find((entry) => this.#goesOut(live, entry) && !(keepsFresh && entry.fresh));
  }

  /** Whether a message waits for a fresh agent until nothing works in the session any more. */
  #keepsFresh(live: Live): boolean {
    return (
      live.queue.some(waitsFresh) &&
      !this.#options.agentBlock?.(live.record, "message") &&
      this.#worksStill(live)
    );
  }

  #deliverNext(
    live: Live,
    goesOut = ({ kind }: QueuedEntry): boolean => kind === "follow-up",
  ): void {
    const reason = this.#options.agentBlock?.(live.record, "message");
    if (reason) {
      for (const entry of live.queue) {
        if (!goesOut(entry)) continue;
        if (entry.fresh) this.#holdFresh(live, entry, reason);
        else this.#holdMessage(live, entry, reason);
      }
      return;
    }
    const keepsFresh = this.#keepsFresh(live);
    if (keepsFresh) this.#drainLater(live, lookAgainMs);
    const entry = live.queue.find(
      (queued) =>
        goesOut(queued) && !(keepsFresh && queued.fresh) && this.#canDeliver(live, queued),
    );
    if (entry === undefined) return;
    if (entry.fresh) this.#deliverFresh(live, entry).catch(this.#escalate);
    else this.#deliverEntry(live, entry);
  }

  /** Starts the agent anew and sends it the message. */
  async #deliverFresh(live: Live, entry: QueuedEntry): Promise<void> {
    const { id, agent } = live.record;
    const version = live.stopVersion;
    try {
      await this.#changeAgent({ session: id, agent, giveSummary: false }, this.#freshChecks, () =>
        this.#sendFresh(live, entry.id, version),
      );
    } catch (error) {
      if (this.#closed) return;
      if (!(error instanceof MethodError)) throw error;
      this.#freshFailed(live, entry, error);
    }
  }

  #worksStill(live: Live): boolean {
    if (worksOrRuns(live) || hasAgentRequests(live)) return true;
    try {
      this.#checkSwitch(live.record.id, "anew");
      return false;
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      return true;
    }
  }

  readonly #freshChecks: Pick<AgentChecks, "get"> = {
    get: async (adapter) => {
      const check = await this.#options.agentReady?.(adapter);
      if (check?.state === "unknown") throw new MethodError(errorCode.timedOut, check.message);
      return check ?? { state: "ready", version: null };
    },
  };

  #sendFresh(live: Live, id: string, version: number): void {
    if (this.#closed || live.stopVersion !== version || live.record.archivedAt !== null) return;
    const entry = live.queue.find((queued) => queued.id === id && waitsFresh(queued));
    const isPaused = this.#options.pause?.of(live.record.id) !== undefined;
    if (!entry || isPaused || !this.#canDeliver(live, entry))
      return this.resumeQueue(live.record.id);
    live.freshFailures = 0;
    const text = this.#text(live, entry);
    const naming = this.#naming(live, text);
    this.#deliverEntry(live, entry, naming);
    if (naming) this.#writeTitle(live, text);
  }

  /** Tries again what may pass by itself, and holds the message for the person otherwise. */
  #freshFailed(live: Live, { id }: QueuedEntry, error: MethodError): void {
    const isFull = error.code === errorCode.storageFull;
    const isBusy = isFull || error.code === errorCode.sessionBusy;
    if (!isBusy) live.freshFailures = (live.freshFailures ?? 0) + 1;
    const passes = isBusy || error.code === errorCode.timedOut || error instanceof SwitchFailed;
    if (passes && (live.freshFailures ?? 0) < maxFreshFailures) {
      this.#drainLater(live, isFull ? storageRetryMs : lookAgainMs);
      this.#options.log(`Deferred a fresh start of session ${live.record.id}: ${error.code}`);
      return;
    }
    live.freshFailures = 0;
    const entry = live.queue.find((queued) => queued.id === id && waitsFresh(queued));
    if (entry) this.#holdFresh(live, entry, error.message);
    this.resumeQueue(live.record.id);
  }

  #holdFresh(live: Live, entry: QueuedEntry, reason: string): void {
    const why = live.secrets.scrub(reason);
    this.#holdMessage(
      live,
      entry,
      cutString(
        `The message of an automation was held because its agent could not start fresh. ${why}`,
        maxNoticeLength,
      ),
    );
  }

  #deliverEntry(
    live: Live,
    entry: QueuedEntry,
    from: Partial<Pick<SessionRecord, "title">> = {},
  ): void {
    const text = this.#text(live, entry);
    const attachments = this.#entryAttachments(live, entry);
    try {
      this.#options.attachments.requireFiles(attachments);
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#notice(
        live,
        "A queued message could not be sent because an attachment is missing or unreadable. Edit the message to remove or replace the file.",
        undefined,
        () => this.#store.clearDelay(live.record.id),
      );
      this.onStandingChanged?.(live.record.id);
      return;
    }
    this.#startTurn(
      live,
      this.adapter(live.record.agent),
      {
        kind: "message",
        text,
        attachments,
        origin: entry.origin,
        forwarded: entry.forwarded,
        ...automaticInput(entry),
      },
      { lastActivity: live.record.lastActivity, ...from },
      entry,
    );
    this.#options.log(
      `Sent the queued message ${entry.id} of session ${live.record.id} as a new turn`,
    );
  }

  #canDeliver(live: Live, entry: QueuedEntry): boolean {
    const reason = this.#options.agentBlock?.(live.record, "message");
    if (reason) {
      this.#holdMessage(live, entry, reason);
      return false;
    }
    const { origin } = entry;
    if (!origin) return true;
    try {
      const mode = this.#mode(live);
      this.#ceiling(origin.session, mode);
      if (permissionModes.indexOf(mode) <= permissionModes.indexOf(origin.ceiling)) return true;
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
    }
    this.#holdMessage(
      live,
      entry,
      "A queued message was held because the sender’s original and current permissions could not both be confirmed for this session.",
    );
    return false;
  }

  /** Takes what was only for the running turn out of the queue. */
  #dropPassing(live: Live): void {
    const passing = live.queue.filter((entry) => entry.passing);
    if (!passing.length) return;
    inTransaction(this.#options.db, () => {
      for (const { id } of passing) this.#store.removeEntry(live.record.id, id);
    });
    this.#changeQueue(live);
    this.#put(live);
  }

  #holdMessage(live: Live, entry: QueuedEntry, text: string): void {
    if (entry.passing) return this.#dropPassing(live);
    const next = { ...live.record };
    live.timeline.commit(() => {
      this.#store.holdEntry(live.record.id, entry.id);
      live.timeline.addNow(randomUUID(), { kind: "notice", text }, this.#clock.now());
      next.seq = live.timeline.seq;
      this.#store.updateSession(next);
    });
    this.#changeQueue(live, next);
    this.#put(live);
  }

  #handSteer(
    live: Live,
    turn: Turn,
    id: string,
    text: string,
    attachments: readonly StoredAttachment[],
  ): void {
    if (turn.startedIn === undefined || turn.stop || live.turn !== turn) return;
    const entry = live.queue.find((queued) => queued.id === id);
    if (entry?.kind !== "steer" || !this.#canDeliver(live, entry)) return;
    live.hops = Math.max(live.hops, entry.origin?.hops ?? 0);
    if (!live.record.guidedFromAway && this.#guides(entry.origin?.session)) {
      live.record = { ...live.record, guidedFromAway: true };
      this.#store.updateSession(live.record);
    }
    this.#options.attachments.hold(turn, ids(attachments));
    try {
      const session = live.record.id;
      const isPersons =
        !entry.origin && !entry.forwarded && !entry.schedule && !entry.job && !entry.watch;
      const names = isPersons ? this.#options.names?.(session, text) : undefined;
      turn.names.set(id, names);
      const { forwarded } = entry;
      const aside =
        isPersons || forwarded
          ? this.#options.aside?.(session, { text, names, forwarded })
          : undefined;
      const message = markedText(entry, text, aside);
      const noted = entry.origin || forwarded ? message : this.#withNote(live, turn, id, message);
      const prompt = isPersons && aside !== undefined ? aside + "\n\n" + noted : noted;
      const adapter = this.adapter(live.record.agent);
      const canReply = () =>
        live.turn === turn && !turn.stop && !turn.requests.size && !live.beside?.requests.size;
      const quick =
        turn.quickMessages?.delete(id) &&
        isPersons &&
        canReply() &&
        !startsWithCommand(text) &&
        (text.trim() || attachments.length) &&
        hasSideChats(adapter) &&
        adapter.capabilities.steer &&
        this.#options.quickEnabled?.(adapter.id) &&
        characters(quickNote + prompt) <= maxMessageLength
          ? this.#options.quickReplies?.()
          : undefined;
      const files = this.#handed(attachments);
      const sent = quick ? quickNote + prompt : prompt;
      turn.startedIn.steer(id, sent, files, sent.length - message.length);
      if (quick && canReply())
        quick.ask(session, {
          message: id,
          text,
          files,
          canReply,
          progress: () => ({
            step: live.record.plan?.find((step) => step.state === "doing")?.text,
            tool: live.timeline.runningTool()?.slice(0, 500),
            last: this.#store.lastAgentMessage(session)?.text.slice(-1000),
          }),
        });
      this.#options.log(
        `Handed the queued message ${id} of session ${live.record.id} to its agent`,
      );
    } catch (error) {
      this.#options.log(
        `Cannot hand the queued message ${id} of session ${live.record.id} to its agent: ${errorKind(error)}`,
      );
    }
  }

  /**
   * The person's message, after what the agent has to know first. A command goes without, since it
   * has to start the message, and so does a message that leaves no room. The next one tells it then.
   */
  #withNote(live: Live, turn: Turn, id: string, message: string): string {
    if (message.startsWith("/")) return message;
    const known = [...turn.told.values()].flat();
    const goBacks = this.pages
      .untold(live.record.id)
      .filter(({ page, as }) => !known.some((told) => told.page === page && told.as === as));
    if (!goBacks.length) return message;
    const text = goBackNote(goBacks) + "\n\n" + message;
    if (characters(text) > maxMessageLength) return message;
    turn.told.set(id, goBacks);
    return text;
  }

  /** Moves a message from the queue into the conversation. Run it in the caller's transaction. */
  #addTaken(
    live: Live,
    turn: Turn,
    entry: QueuedEntry,
    text: string,
    attachments: readonly StoredAttachment[],
    now: number,
  ): void {
    const { id } = live.record;
    const links = this.#store.removeEntry(id, entry.id);
    if (entry.watch) this.#releaseWatch(live, entry.id, turn.firstSeq);
    this.pages.told(turn.told.get(entry.id));
    this.#options.attachments.send(ids(attachments), now);
    live.timeline.addNow(
      entry.id,
      {
        ...userContent(
          text,
          attachments.map(publicAttachment),
          entry.origin?.session ?? entry.scheduledBy,
          this.#store.quoteLinks(id, text, links),
          { ...entry, names: turn.names.get(entry.id) },
        ),
        continuesTurn: true,
        ...automaticInput(entry),
      },
      now,
    );
  }

  #taken(live: Live, key: unknown): void {
    const { turn } = live;
    if (turn === undefined) return this.#drop(live, "a taken message while no turn runs");
    const entry = live.queue.find(
      (queued) => queued.id === key && (queued.kind === "steer" || queued.kind === "pending"),
    );
    if (entry === undefined) {
      return this.#drop(live, "a taken message whose key is not a steer waiting in the queue");
    }
    const text = this.#text(live, entry);
    const attachments = this.#entryAttachments(live, entry);
    const now = this.#clock.now();
    const next: SessionRecord = { ...live.record };
    live.timeline.commit(() => {
      const { db } = this.#options;
      if (db instanceof PatientDatabase) db.saveReceipt(live.record.id, entry.id);
      this.#addTaken(live, turn, entry, text, attachments, now);
      next.seq = live.timeline.seq;
      this.#cutOff.saveRecovery(next.id, { seq: next.seq, accepted: true });
      this.#store.updateSession(next);
    });
    live.record = next;
    turn.refused = undefined;
    if (entry.passing) this.#options.toldTurn?.(live.record.id);
    this.#changeQueue(live);
    this.#put(live);
    this.#options.log(`The agent of session ${live.record.id} took the queued message ${entry.id}`);
  }

  #entryAttachments(live: Live, entry: QueuedEntry): StoredAttachment[] {
    return this.#options.attachments.ofEntry(live.record.id, entry.id);
  }

  #handed(attachments: readonly StoredAttachment[]): AdapterAttachment[] {
    this.#options.attachments.requireFiles(attachments);
    return this.#options.attachments.handed(attachments);
  }

  #text(live: Live, entry: QueuedEntry): string {
    const text = this.#store.entryText(live.record.id, entry.id);
    if (text === undefined) throw new Error(`The text of queue entry ${entry.id} is missing`);
    return entry.job || entry.watch ? live.secrets.scrub(text) : text;
  }

  #checkRoom(live: Live): void {
    if (live.queue.length + (live.turn?.queuedMessage ? 1 : 0) >= maxSessionQueue) {
      throw new ActionError(
        errorCode.queueFull,
        `The session's queue already holds ${maxSessionQueue} messages, its most, so it cannot take another`,
      );
    }
    const { maxQueued: limit } = this.#options;
    if (this.#queuedEverywhere >= limit) {
      throw new ActionError(
        errorCode.queueFull,
        `The server already holds ${limit} queued messages, its most, so it cannot take another`,
      );
    }
  }

  #changeQueue(live: Live, changed: Partial<SessionRecord> = {}): void {
    const queue = this.#store.queue(live.record.id);
    archiveActivity(this.#options.db, live.record.id, this.#clock.now());
    this.#queuedEverywhere += queue.length - live.queue.length;
    live.queue = queue;
    live.record = {
      ...live.record,
      ...changed,
      queueVersion: live.record.queueVersion + 1,
    };
  }

  #logReturned(sessionId: string, returned: readonly string[]): void {
    for (const id of returned) {
      this.#options.log(
        `Turned the queued message ${id} of session ${sessionId} back into a follow-up: the agent did not take it`,
      );
    }
  }

  #reportContext(live: Live, used: unknown, limit: unknown): void {
    if (
      typeof used !== "number" ||
      typeof limit !== "number" ||
      !Number.isSafeInteger(used) ||
      !Number.isSafeInteger(limit) ||
      used < 0 ||
      limit < 1
    ) {
      return this.#drop(live, "a context figure that is not two whole numbers in bounds");
    }
    const figure = { used, limit };
    if (live.unwrittenContext !== undefined) {
      live.unwrittenContext.figure = figure;
      return;
    }
    const timer = this.#clock.setTimeout(
      () => this.#guard(() => this.#writeContext(live)),
      contextIntervalMs,
    );
    live.unwrittenContext = { figure, timer };
  }

  #reportPlan(live: Live, steps: unknown): void {
    const read = reportedPlanSchema.safeParse(
      Array.isArray(steps) ? boundedPlan(steps, (text) => live.secrets.scrub(text)) : steps,
    );
    if (!read.success) return this.#drop(live, "a plan that cannot be read");
    const plan = read.data;
    live.turn?.step.plan(plan);
    if (JSON.stringify(plan) === JSON.stringify(live.record.plan)) return this.#showLine(live);
    inTransaction(this.#options.db, () => this.#store.setPlan(live.record.id, plan));
    live.record = { ...live.record, plan };
    this.#put(live);
  }

  #suggests(): boolean {
    return this.#options.promptSuggestions?.() ?? false;
  }

  #suggestsIn(live: Live): boolean {
    return this.#suggests() && !live.record.parent && !live.record.startedBy;
  }

  #suggest(live: Live, reported: unknown): void {
    if (!this.#suggestsIn(live)) return;
    if (typeof reported !== "string")
      return this.#drop(live, "a prompt suggestion that is not text");
    const text = live.secrets.scrub(reported).trim();
    const suggestion =
      /[\p{L}\p{N}]/u.test(text) &&
      !text.includes(secretMark) &&
      promptSuggestionSchema.safeParse(text).success
        ? text
        : undefined;
    const turn = live.turn;
    if (turn) {
      if (turn.requests.size === 0) turn.suggestion = suggestion;
      return;
    }
    if (live.replacement?.requests.size) return;
    this.#showSuggestion(live, suggestion);
  }

  #showSuggestion(live: Live, suggestion: string | undefined): void {
    if (live.suggestion === suggestion) return;
    live.suggestion = suggestion;
    this.#put(live);
  }

  /** Withdraws every session's suggestion, as when suggestions are switched off. */
  withdrawSuggestions(): void {
    for (const live of this.#sessions.values()) {
      live.adapter?.stopSuggestions?.();
      if (live.turn) live.turn.suggestion = undefined;
      this.#guard(() => this.#showSuggestion(live, undefined));
    }
  }

  /** Withdraws what one session suggests now. Its next turn may suggest something again. */
  withdrawSuggestion(session: string): void {
    const live = this.#sessions.get(session);
    if (!live) return;
    if (live.turn) live.turn.suggestion = undefined;
    this.#guard(() => this.#showSuggestion(live, undefined));
  }

  #writeContext(live: Live): void {
    const held = live.unwrittenContext;
    if (held === undefined) return;
    this.#clock.clearTimeout(held.timer);
    inTransaction(this.#options.db, () => this.#store.setContext(live.record.id, held.figure));
    live.unwrittenContext = undefined;
    live.record = { ...live.record, context: held.figure };
    this.#put(live);
  }

  #logEnded(sessionId: string, content: Readonly<Record<string, unknown>>): void {
    const { kind, trigger, status } = content;
    if (kind !== "compaction" || status === "running") return;
    this.#logCompaction(sessionId, String(trigger), String(status));
  }

  #logCompaction(sessionId: string, trigger: string, status: string): void {
    this.#options.log(`A ${trigger} compaction of session ${sessionId} ended as ${status}`);
  }

  dictationWriter(agent?: string, project?: string, instructions?: string) {
    return this.#writers.dictation(agent, project, instructions);
  }

  pullRequestWriter(session: string) {
    return this.#writers.pullRequest(session);
  }

  commitWriter(session: string) {
    return this.#writers.commit(session);
  }

  /** Undefined without an answer, also when the agent cannot name a branch. It never rejects. */
  branchName(...params: Parameters<TextWriters["branchName"]>) {
    return this.#writers.branchName(...params);
  }

  givenBase(session: string) {
    const worktree = this.#get(session).record.worktree;
    return worktree && this.#store.worktree(worktree.id)?.base;
  }

  pullRequest(session: string) {
    return this.#store.links.main(session);
  }

  get links() {
    return this.#store.links;
  }

  archiveCommands?: WorktreeArchiveCommands;
  onArchived?: (id: string) => void;
  /** Told after a commit, with the links whose watch the change ended. */
  onPullsSaved?: (session: string, links: number[], ended: number[]) => void;
  onPullRemoved?: (link: number) => void;
  onStartedFrom?: (session: string) => void;
  waitForSetup?: (session: string, resume: () => void) => boolean;
  onAgentStart?: (session: string, state: "running" | "succeeded" | "failed" | "cancelled") => void;

  #resetWatch(live: Live) {
    if (!live.record.links?.pulls) return;
    const { db } = this.#options;
    for (const { link, watch } of sessionWatches(db, live.record.id))
      if (watch.wakes) saveWatch(db, link, { ...watch, wakes: 0 });
  }
  #releaseWatch(live: Live, key: string | number, turn?: number) {
    if (!live.record.links?.pulls) return;
    const { db } = this.#options;
    for (const { link, watch } of sessionWatches(db, live.record.id)) {
      const { last } = watch;
      if (last && (last.entry === key || last.turn === key))
        saveWatch(db, link, { ...watch, last: { ...last, entry: undefined, turn } });
    }
  }
  watchReady(id: string) {
    const live = this.#get(id);
    return (
      !this.#claims.get(id)?.computer &&
      !live.hold &&
      live.record.archivedAt === null &&
      !this.#closed &&
      this.#options.pause?.of(id) === undefined
    );
  }
  async reportWatch(session: string, text: string, delivery: WatchDelivery) {
    await this.inWorktree(
      session,
      () => this.send({ session, text, delivery: "queue", [watchDelivery]: delivery }).pending,
      undefined,
      delivery.check,
    );
  }
  onArchiveChange?: () => void;
  publishLinks(id: string) {
    const live = this.#get(id);
    recordMerge(this.#options.db, id, this.#clock.now(), live.record.links?.pulls ?? 0);
    if (this.#syncLinks(live)) this.#put(live);
  }
  #syncLinks(live: Live) {
    const { pullRequest, links, search } = this.#store.links.summaries(live.record.id);
    if (
      isDeepStrictEqual(pullRequest, live.record.pullRequest) &&
      isDeepStrictEqual(search, live.record.search) &&
      isDeepStrictEqual(links, live.record.links)
    )
      return false;
    live.record = { ...live.record, pullRequest, links, search };
    return true;
  }
  setCheckout(session: string, checkout: Checkout) {
    this.#get(session);
    if (this.#store.links.setCheckout(session, checkout)) this.publishLinks(session);
  }
  /** Stores a pull request with what its watch saw, in one change. */
  saveWatched(session: string, link: NewPullLink, id: number, watch: Watch) {
    const { secrets } = this.#get(session);
    const changed = this.#options.beforePullChange?.(session);
    inTransaction(this.#options.db, () => {
      this.#store.links.savePull(session, cleanPull(link, secrets), "update");
      saveWatch(this.#options.db, id, watch);
    });
    changed?.();
    this.publishLinks(session);
  }
  saveLinks(
    session: string,
    changes: { pulls?: readonly NewPullLink[]; issues?: readonly NewIssueLink[] },
    mode: LinkMode,
  ) {
    this.checkComputerMove(session);
    const { secrets } = this.#get(session);
    const { db } = this.#options;
    const { links } = this.#store;
    const { pulls = [], issues = [] } = changes;
    const changed = pulls.length ? this.#options.beforePullChange?.(session) : undefined;
    const saved: number[] = [];
    const ended: number[] = [];
    inTransaction(db, () => {
      for (const pull of pulls) {
        const id = links.savePull(session, cleanPull(pull, secrets), mode);
        if (id === undefined) continue;
        saved.push(id);
        const watch = getWatch(db, id);
        if (!watch || watch.stopped) continue;
        const { state, headCommit } = pull.pullRequest;
        updateHead(watch, headCommit);
        if (!isOpen({ state })) {
          stopWatch(watch, state);
          ended.push(id);
        }
        saveWatch(db, id, watch);
      }
      for (const issue of issues) links.saveIssue(session, cleanIssue(issue, secrets), mode);
    });
    changed?.();
    this.onPullsSaved?.(session, saved, ended);
    this.publishLinks(session);
  }
  removeLink(session: string, kind: LinkKind, key: LinkKey) {
    this.checkComputerMove(session);
    this.#get(session);
    const { links } = this.#store;
    const id = kind === "pullRequest" ? links.pull(session, key)?.id : undefined;
    const changed = id !== undefined ? this.#options.beforePullChange?.(session) : undefined;
    const removed = inTransaction(this.#options.db, () => links.remove(session, kind, key));
    changed?.();
    if (id !== undefined) this.onPullRemoved?.(id);
    this.publishLinks(session);
    return removed;
  }

  #hasRunningSubagents(live: Live): boolean {
    for (const start of this.#starting) if (start.parent === live.record.id) return true;
    return (
      this.#parentsWithRemoteSubagents.has(live.record.id) || live.timeline.hasRunningSubagent()
    );
  }

  #showWork(live: Live | undefined): void {
    if (!live || this.#closed) return;
    const shown = this.#options.directory.get("session", live.record.id)?.data;
    if (
      shown &&
      (!!shown.hasRunningSubagents !== this.#hasRunningSubagents(live) ||
        !!shown.unconfirmedCommands !== !!live.unconfirmedCommands)
    )
      this.#put(live);
  }

  #data(live: Live): Session["data"] {
    const [oldest] = openRequests(live);
    if (live.line.shown === undefined) live.line.offer(this.#latestLine(live));
    const line = live.line.shown ?? null;
    const { data } = session(
      live.record,
      oldest,
      live.queue.length,
      live.hold,
      live.suggestion,
      line,
    );
    const move = this.#moveState(live.record);
    if (move) data.move = move;
    const proposal = this.#proposals.get(live.record.id);
    if (proposal) data.moveProposal = proposal;
    if (live.turn && live.turn.askedAt === undefined) data.workingSince = live.turn.workingSince;
    const shared = this.#options.shared?.(live.record.id);
    if (shared) data.shared = shared;
    const mission = this.#options.mission?.(live.record.id, live.record.parent);
    if (mission) data.mission = mission;
    const { entries } = live.background;
    if (entries.length && live.record.archivedAt === null) data.background = entries;
    if (this.#hasRunningSubagents(live)) data.hasRunningSubagents = true;
    if (live.piStatus && live.record.agent === "pi") data.piStatus = live.piStatus;
    if (live.unconfirmedCommands) data.unconfirmedCommands = true;
    const { wentBack } = live.record;
    if (wentBack && !wentBack.sent)
      data.wentBack = { files: this.#files?.undoFiles(live.record.id, wentBack) !== undefined };
    return data;
  }

  /** Refuses a session that cannot become a thread of a project now, for what only this knows. */
  checkJoin(id: string): void {
    const live = this.#get(id);
    const { parent, startedBy, archivedAt, project } = live.record;
    if (parent)
      throw new MethodError(
        errorCode.notAllowed,
        "A subagent cannot become a thread. Move the session that started it.",
      );
    if (archivedAt !== null)
      throw new MethodError(
        errorCode.sessionArchived,
        "This session is archived. Unarchive it first.",
      );
    if (startedBy && readAwaySession(startedBy))
      throw new MethodError(errorCode.notAllowed, "Another computer asked for this session.");
    this.#refuseClaim(id);
    this.#refuseSource(live);
    this.#refuseProjectRemoval(project);
    if (live.switching.has("mode") || (live.adapter && this.#lateSwitches.mode.has(live.adapter)))
      throw new MethodError(
        errorCode.sessionBusy,
        "The permission mode of this session is changing. Try again in a moment.",
      );
    if (live.turn && this.#starterTurns.owner(id) === "runs")
      throw new MethodError(
        errorCode.sessionBusy,
        "This session works for the session that started it. Wait until its turn ends.",
      );
  }

  /** Tells the apps of a session and its subagents again, as the option `mission` changed. */
  publishTree(id: string): void {
    for (const key of this.#tree(id)) {
      const live = this.#find(key);
      if (live) this.#put(live);
    }
  }

  /** Tells the apps how guests may watch a session now, as the option `shared` says. */
  sharedChanged(id: string): void {
    const live = this.#find(id);
    if (live) this.#put(live);
  }

  /** The text without every secret that was given to an agent of any open session. */
  hideGiven(text: string, options?: ScrubOptions): string {
    for (const sessions of [this.#sessions, this.#heldArchived])
      for (const { secrets } of sessions.values()) text = secrets.scrub(text, options);
    return text;
  }

  #latestLine(live: Live): SessionLine | null {
    const { record, turn, hold } = live;
    const open = openRequests(live);
    const [oldest] = open;
    if (oldest === undefined && !turn && !hold) {
      if (live.restingLine?.state !== record.state) {
        const line = this.#restingLines.read(record, (text, options) =>
          live.secrets.scrub(text, options),
        );
        live.restingLine = { state: record.state, line };
      }
      return live.restingLine.line;
    }
    live.restingLine = undefined;
    if (oldest) return filesLine(open) ?? { kind: "request", text: oldest.line };
    return {
      kind: "step",
      text: turn?.step.text ?? holdText(this.#shortenPaths(hold?.reason ?? "")),
    };
  }

  #showLine(live: Live): void {
    if (live.line.offer(this.#latestLine(live))) this.#put(live);
  }

  #put(live: Live): void {
    if (live.record.links?.pulls) this.#syncLinks(live);
    live.line.offer(this.#latestLine(live));
    this.#options.directory.put({ kind: "session", id: live.record.id, data: this.#data(live) });
    if (live.record.archivedAt === null && !live.turn) this.onArchiveChange?.();
    if (this.#waiting.size && this.#data(live).state !== "working") {
      for (const notify of this.#waiting) notify(live.record.id);
    }
  }

  /**
   * Holds a place under the limit on sessions that are not archived, or fails with
   * `too_many_sessions`. The returned function lets the place go.
   */
  reserve(): () => void {
    this.#checkCap();
    this.#reserved++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#reserved--;
    };
  }

  #owner(id: string) {
    let live = this.#get(id);
    if (!live.record.worktree && live.record.parent)
      live = this.#get(folderOwner(this.#options.db, id));
    const owner = live.record.worktree?.owner;
    return owner === undefined ? live : this.#get(owner);
  }

  async whenRemoved(sessionId: string): Promise<void> {
    while (this.#removals.has(sessionId)) await this.#removals.get(sessionId)!.done;
  }

  /**
   * A session's worktree and project, archived or not. It fails with `not_found` for a session
   * without one, and with `worktree_removed` when it was removed and `removed` is not allowed.
   */
  worktreeOf(
    sessionId: string,
    removed: "allowed" | "refused",
  ): { project: string; worktree: SessionWorktree; detached?: boolean } {
    const tree = this.#store.detachedWorktree(sessionId);
    if (tree && tree.state !== "creating")
      return { project: tree.project, worktree: { ...tree, state: tree.state }, detached: true };
    const { record } = this.#get(sessionId);
    if (record.worktree === null) {
      throw new MethodError(errorCode.notFound, "This session has no worktree");
    }
    if (removed === "refused" && record.worktree.state === "removed") throw worktreeRemoved();
    return { project: record.project, worktree: record.worktree };
  }

  /**
   * The worktree a session works in, also one of another session, and whether any other session
   * works in it. Undefined without a worktree, or once it was removed.
   */
  worktreeUse(sessionId: string): { worktree: SessionWorktree; shared: boolean } | undefined {
    const owner = this.#owner(sessionId);
    const { worktree } = owner.record;
    if (worktree === null || worktree.state === "removed") return undefined;
    const shared = owner.record.id !== sessionId || this.#sharesWorktree(sessionId);
    return { worktree, shared };
  }

  #sharesWorktree(owner: string) {
    for (const id of this.#store.worktreeUsers(owner)) if (id !== owner) return true;
    return false;
  }

  /**
   * Removes a session's worktree with `remove`, once the session runs no turn and is not held
   * working. While it runs, sends, draining and the session's working folder wait for it. `remove`
   * calls `close` once nothing refuses the removal: the agent's process ends, then the session's
   * terminals close unless preserved. Only a successful removal changes the worktree's state.
   */
  async removeWorktree<T extends { removed: boolean }>(
    sessionId: string,
    remove: (project: string, worktree: SessionWorktree, close: () => Promise<void>) => Promise<T>,
    terminals: "close" | "preserve" = "close",
  ): Promise<T> {
    const { project, worktree, detached } = this.worktreeOf(sessionId, "refused");
    if (this.archiveCommands?.held(worktree.id))
      throw new MethodError(errorCode.sessionBusy, "Worktree cleanup is pending or running.");
    sessionId = worktree.owner ?? sessionId;
    const users = detached ? [] : [...this.#store.worktreeUsers(sessionId)];
    for (const id of users) this.#refuseClaim(id);
    if (users.some((id) => turnRuns(this.#data(this.#get(id)).state))) {
      throw new MethodError(
        errorCode.sessionBusy,
        "The session is working on a turn, so its worktree cannot be removed until the turn ends",
      );
    }
    if (this.#removals.has(sessionId)) {
      throw new MethodError(errorCode.sessionBusy, "This session's worktree is being removed");
    }
    let finished = () => {};
    this.#removals.set(sessionId, {
      terminals,
      done: new Promise<void>((settle) => (finished = settle)),
    });
    try {
      const result = await remove(project, worktree, async () => {
        for (const id of users) {
          await this.#closeAgent(this.#get(id), "its worktree is being removed");
          if (terminals === "close") await this.#options.closeTerminals?.(id, true);
        }
      });
      if (result.removed) {
        if (detached) this.#store.setWorktreeState(worktree.id, "removed", this.#clock.now());
        else this.#setWorktreeState(this.#get(sessionId), "removed", terminals === "preserve");
        for (const id of users)
          if (terminals === "close") await this.#options.closeTerminals?.(id, true);
      }
      return result;
    } finally {
      this.#removals.delete(sessionId);
      finished();
    }
  }

  async checkWorktrees(project?: string): Promise<void> {
    if (project)
      for (const live of this.#sessions.values()) {
        const tree = live.record.worktree;
        if (live.record.project !== project || !tree) continue;
        const stored = this.#store.worktree(tree.id);
        if (stored)
          live.record = { ...live.record, worktree: { ...tree, repository: stored.repository } };
      }
    for (const stored of this.#store.worktreesIn(["ready", "missing"])) {
      if (project && stored.project !== project) continue;
      if (stored.session === null || this.#closed) continue;
      const present = await this.#presence.present(stored);
      if (this.#closed || this.#removals.has(stored.session)) continue;
      if (present !== (stored.state === "ready")) {
        this.#markPresence(this.#get(stored.session), present);
      }
    }
  }

  #runRestoredSetup(id: string) {
    const start = this.#restoredSetup.get(id);
    if (!start) return;
    this.#restoredSetup.delete(id);
    start();
  }

  restoreForSend<T>(
    params: ParsedParams<"sessions.send">,
    restore: (
      project: string,
      tree: SessionWorktree,
    ) => Promise<{ notice: string; setup: () => void } | undefined>,
    deliver: () => T | Promise<T>,
  ): T | Promise<T> {
    const live = this.#get(params.session);
    const owner = this.#owner(params.session);
    const { worktree, project, id } = owner.record;
    if (
      !worktree ||
      (worktree.state !== "missing" && !worktree.cleaned) ||
      (params.key !== undefined && this.#hasMessage(live, params.key))
    )
      return deliver();
    this.#refuseSource(live);
    this.#options.pause?.refuse(params.session);
    const users = [...this.#store.worktreeUsers(id)];
    for (const user of users) {
      this.#refuseClaim(user);
      if (turnRuns(this.#data(this.#get(user)).state))
        throw new MethodError(
          errorCode.sessionBusy,
          "Wait for the current turn to finish before restoring this worktree.",
        );
    }
    let finished = () => {};
    this.#removals.set(id, {
      terminals: "preserve",
      done: new Promise<void>((settle) => (finished = settle)),
    });
    const resume = async () => {
      try {
        for (const user of users)
          await this.#closeAgent(this.#get(user), "its worktree is being restored");
        const result = await restore(project, worktree);
        this.#setWorktreeState(owner, "ready");
        if (result) {
          this.#notice(live, result.notice);
          this.#restoredSetup.set(params.session, result.setup);
        }
      } finally {
        this.#removals.delete(id);
        finished();
      }
      try {
        return await deliver();
      } finally {
        this.#runRestoredSetup(params.session);
      }
    };
    return resume();
  }

  beforeStop<T>(session: string, deliver: () => T): () => T {
    const live = this.#get(session);
    const version = live.stopVersion;
    return () => {
      if (live.stopVersion !== version)
        throw new MethodError(
          errorCode.conflict,
          "The session was stopped before the message could be sent.",
        );
      return deliver();
    };
  }

  /**
   * Runs `work`, a send or a compaction, at once for a session with no worktree. For one with a
   * worktree, it runs after the session's work that came before it, once no removal of the worktree
   * runs, right after the worktree's presence was checked and marked; `work` refuses a worktree that
   * is missing or removed. While the agent starts anew for a message, it runs after that.
   */
  inWorktree<T>(
    sessionId: string,
    work: () => T | Promise<T>,
    params?: object,
    active?: () => void,
  ): T | Promise<T> {
    if (!active) {
      const claim = this.#claims.get(sessionId);
      if (claim?.sends) return claim.done.then(() => this.inWorktree(sessionId, work, params));
      this.#refuseClaim(sessionId);
    }
    const owner = this.#owner(sessionId);
    if (owner.record.worktree === null) return work();
    return this.#inWorktree(owner.record.id, work, params, active);
  }

  async #inWorktree<T>(
    sessionId: string,
    work: () => T | Promise<T>,
    params?: object,
    active?: () => void,
  ): Promise<T> {
    const before = this.#worktreeWork.get(sessionId);
    const own = (async () => {
      await before?.catch(() => {});
      return this.#whenPresent(sessionId, work, params, active);
    })();
    this.#worktreeWork.set(sessionId, own);
    try {
      return await own;
    } finally {
      if (this.#worktreeWork.get(sessionId) === own) this.#worktreeWork.delete(sessionId);
    }
  }

  async #whenPresent<T>(
    sessionId: string,
    work: () => T | Promise<T>,
    params?: object,
    active?: () => void,
  ): Promise<T> {
    for (;;) {
      active?.();
      await this.whenRemoved(sessionId);
      active?.();
      if (params) activeSender(params);
      const worktree = this.#get(sessionId).record.worktree;
      if (worktree === null) return work();
      const present = await this.#presence.present(worktree);
      active?.();
      if (this.#removals.has(sessionId)) continue;
      if (params) activeSender(params);
      this.#markPresence(this.#get(sessionId), present);
      return work();
    }
  }

  #refuseWorktree(live: Live): void {
    const worktree = this.#owner(live.record.id).record.worktree;
    if (worktree?.state === "removed") throw worktreeRemoved();
    if (worktree !== null && worktree.state !== "ready") throw worktreeMissing(worktree.folder);
  }

  #markPresence(live: Live, present: boolean): void {
    const state = live.record.worktree?.state;
    if (state === "ready" && !present) this.#setWorktreeState(live, "missing");
    if (state === "missing" && present) this.#setWorktreeState(live, "ready");
  }

  #setWorktreeState(live: Live, state: WorktreeState, cleaned = false): void {
    const worktree = live.record.worktree;
    if (worktree === null) return;
    inTransaction(this.#options.db, () =>
      this.#store.setWorktreeState(
        worktree.id,
        state,
        state === "removed" ? this.#clock.now() : null,
        cleaned,
      ),
    );
    for (const id of this.#store.worktreeUsers(live.record.id)) {
      const user = this.#find(id);
      if (user?.record.worktree?.id !== worktree.id) continue;
      const updated = { ...user.record.worktree, state };
      if (cleaned) updated.cleaned = true;
      else delete updated.cleaned;
      user.record = { ...user.record, worktree: updated };
      this.#put(user);
    }
    this.#options.log(
      state === "ready"
        ? `The worktree of session ${live.record.id} is back`
        : state === "missing"
          ? `The worktree of session ${live.record.id} is gone`
          : `Removed the worktree of session ${live.record.id}`,
    );
  }

  findPage(session: string, page: string): Page {
    return this.pages.find(session, page);
  }

  readPage(session: string, page: string, version?: number): Result<"pages.read"> {
    return this.pages.read({ session, page, version });
  }

  showPage(session: string, input: PageInput, signal: AbortSignal): Promise<ToolOutcome> {
    const { pageCalls, secrets } = this.#get(session);
    const now = this.#clock.now();
    for (const [timer, expires] of pageCalls) {
      if (expires > now) continue;
      this.#clock.clearTimeout(timer);
      pageCalls.delete(timer);
    }
    if (pageCalls.size >= maxPageCallsPerMinute)
      return Promise.resolve({ error: "rate_limited: At most 10 pages a minute." });
    const timer = this.#clock.setTimeout(() => pageCalls.delete(timer), pageCallWindowMs);
    pageCalls.set(timer, now + pageCallWindowMs);
    return this.pages.show(session, input, secrets, signal);
  }

  offerBuild(session: string, input: BuildInput, signal: AbortSignal): Promise<ToolOutcome> {
    return this.builds.offer(session, input, this.#get(session).secrets, signal);
  }

  showProof(
    session: string,
    input: ProofInput,
    signal: AbortSignal,
    sources?: ProofSources,
  ): Promise<ToolOutcome> {
    return this.proofs.show(session, input, this.#get(session).secrets, signal, sources);
  }

  /** Ordered after every version still waiting in a running turn. */
  addNotice(
    sessionId: string,
    text: string,
    source: "tool" | "cleanup" | "browser-end" | { browserPage: string } = "tool",
  ): void {
    const live = this.#get(sessionId);
    if ((source === "tool" || typeof source === "object") && live.record.archivedAt !== null)
      return;
    if (typeof source === "object")
      this.#addItem(live, { kind: "notice", text, browserPage: source.browserPage });
    else this.#notice(live, text);
  }

  jobNotice(id: string, text: string, accepted: () => void) {
    if (!this.isArchived(id)) this.#notice(this.#get(id), text, undefined, accepted);
  }

  /**
   * Adds a line about threads to the chat of their coordinator, and does nothing else. `accepted`
   * runs in the transaction that writes it, and has to succeed. False when the chat takes none now.
   */
  addThreads(
    sessionId: string,
    act: string,
    threads: ThreadMention[],
    accepted?: () => void,
  ): boolean {
    return this.#addItem(this.#get(sessionId), { kind: "threads", act, threads }, accepted);
  }

  /** Adds a line under an id of the caller, in one transaction with `save`, which must not throw. */
  addNoticeWith(sessionId: string, id: string, line: Notice, save: () => void): void {
    const { timeline } = this.#get(sessionId);
    this.#refuseClaim(sessionId);
    const add = () => {
      save();
      timeline.addNow(id, line, this.#clock.now());
    };
    Timeline.commitAll([timeline], add, true);
  }

  /**
   * Changes a line in one transaction with `save`, which must not throw. When the line is gone,
   * `save` runs alone.
   */
  rewriteNoticeWith(
    sessionId: string,
    id: string,
    change: (line: Notice) => Notice,
    save?: () => void,
  ): void {
    const timeline = this.#lookup(sessionId)?.timeline;
    const stored = this.#store.item(sessionId, id);
    const item = stored && timelineItemSchema.parse(JSON.parse(stored.body));
    const line = itemContentSchema.safeParse(item).data;
    const next = line?.kind === "notice" ? change(line) : undefined;
    if (!timeline || !item || !next || isDeepStrictEqual(next, line)) {
      if (save) inDurableTransaction(this.#options.db, save);
      return;
    }
    const rewrite = () => {
      save?.();
      timeline.rewrite(item, next, this.#clock.now());
    };
    Timeline.commitAll([timeline], rewrite, true);
  }

  /**
   * Adds a notice to several chats in one transaction, in which `accepted` runs too and has to
   * succeed. False, with nothing written, when one of the chats takes none now.
   */
  addNotices(notices: readonly { session: string; text: string }[], accepted: () => void): boolean {
    return this.#addItems(
      notices.map(({ session, text }) => ({
        live: this.#get(session),
        content: { kind: "notice", text },
      })),
      accepted,
      true,
    );
  }

  #notice(live: Live, text: string, report?: string, accepted?: () => void) {
    this.#addItem(live, { kind: "notice", text }, () => {
      accepted?.();
      this.#store.finishReport(report);
    });
  }

  #addItem(live: Live, content: ItemContent, accepted?: () => void): boolean {
    return this.#addItems([{ live, content }], accepted);
  }

  /** At most one item for each session. */
  #addItems(
    items: readonly { live: Live; content: ItemContent }[],
    accepted?: () => void,
    durable = false,
  ): boolean {
    if (items.some(({ live }) => this.#claims.get(live.record.id)?.computer)) return false;
    const written = items.map(({ live, content }) => ({ live, content, next: { ...live.record } }));
    Timeline.commitAll(
      items.map(({ live }) => live.timeline),
      () => {
        accepted?.();
        for (const { live, content, next } of written) {
          live.timeline.addNow(randomUUID(), content, this.#clock.now());
          next.seq = live.timeline.seq;
          this.#store.updateSession(next);
        }
      },
      durable,
    );
    for (const { live, next } of written) live.record = next;
    return true;
  }

  /**
   * Holds the session `working` until `until`, replacing an earlier hold, or ends the hold. While
   * held, the idle close waits; when the hold ends, the session shows the state its last turn ended
   * with, and the idle close starts.
   */
  setHold(sessionId: string, hold: SessionHold | undefined): void {
    const live = this.#get(sessionId);
    if (hold === undefined) return this.#endHold(live);
    if (this.#claims.get(sessionId)?.move) throw changeInProgress();
    this.#options.pause?.refuse(sessionId);
    this.#refuseSource(live);
    if (
      live.record.archivedAt !== null ||
      this.#stopping.has(sessionId) ||
      this.#removals.has(this.#owner(sessionId).record.id)
    )
      return;
    if (live.record.parent && !live.turn && !live.hold) this.#place(live.record.parent, sessionId);
    if (live.hold) this.#clock.clearTimeout(live.hold.timer);
    const timer = this.#clock.setTimeout(
      () => this.#guard(() => this.#endHold(live)),
      hold.until - this.#clock.now(),
    );
    const reason = oneLine(live.secrets.scrub(hold.reason), maxHoldReasonLength);
    live.hold = { ...hold, reason, timer, adapterGeneration: live.generation };
    this.#cancelIdle(live);
    this.#put(live);
    this.#options.log(`Held session ${sessionId} working until ${hold.until}`);
  }

  settingsScrub(from: SentBy) {
    activeSender(from);
    const { session } = from[sender];
    const { secrets } = this.#get(session);
    const { scrub } = this.conversation();
    return (text: string) => {
      const cleaned = scrub(session, text);
      if (cleaned === text && secrets.contains(text))
        throw new SettingsError(errorCode.notAllowed, "A setting contains private text");
      return cleaned;
    };
  }

  #openApproval(
    live: Live,
    turn: Turn,
    details: Extract<RequestDetails, { kind: "approval" }>,
    signal: AbortSignal,
    stale: AbortSignal | undefined,
    settle: (
      request: SettingsRequest,
      withdraw: () => void,
      ...args: Parameters<SettingsRequest["settle"]>
    ) => void,
  ) {
    const { next, ...base } = this.#writeRequest(live, details);
    const withdraw = () => {
      if (this.#closed || signal.reason === stoppingText) return;
      if (live.turn !== turn || turn.requests.get(request.id) !== request) return;
      this.#guard(() => this.#closeRequests(live, turn, [request], { outcome: "cancelled" }));
    };
    const request = settingsRequest(base, details, (closing) => {
      signal.removeEventListener("abort", withdraw);
      stale?.removeEventListener("abort", withdraw);
      settle(request, withdraw, closing);
    });
    signal.addEventListener("abort", withdraw, { once: true });
    stale?.addEventListener("abort", withdraw, { once: true });
    this.#registerRequest(live, turn, request, next);
  }

  askForApproval(
    session: string,
    details: Extract<RequestDetails, { kind: "approval" }>,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const live = this.#get(session);
    const turn = live.turn;
    if (!turn || turn.stop || this.#closed || this.#stopping.has(session))
      throw new MethodError(errorCode.sessionBusy, needsTurnText);
    if (turn.requests.size >= maxOpenRequests)
      throw new MethodError(errorCode.limitReached, tooManyOpenRequestsText);
    return new Promise<ApprovalAnswer>((resolve, reject) => {
      this.#openApproval(live, turn, details, signal, undefined, (request, _withdraw, closing) => {
        if (!closing) {
          reject(new MethodError(errorCode.sessionBusy, cancelledText));
          return;
        }
        this.#closeRequests(live, turn, [request], closing);
        const { label, allows } = closing.choice;
        const chosen = details.choices.find((one) => one.label === label && one.allows === allows)!;
        resolve({ request: request.id, choice: chosen.id, allows });
      });
    });
  }

  settingsCaller(from: SentBy): SettingsAgent {
    const { session, signal } = from[sender];
    const live = this.#get(session);
    const turn = live.turn;
    if (!turn) throw new SettingsError("busy", needsTurnText);
    const check = () => {
      activeSender(from);
      if (
        this.#closed ||
        this.#sessions.get(session) !== live ||
        live.turn !== turn ||
        turn.stop ||
        this.#stopping.has(session)
      )
        throw new SettingsError("busy", "The calling turn is no longer running");
    };
    const commit =
      (requests: SettingsRequest[], closing: StoredClosing): SettingsCommit =>
      (write, notices) =>
        this.#closeRequests(live, turn, requests, closing, { write, notices });
    return {
      session,
      check,
      scrub: this.settingsScrub(from),
      now: () => this.#clock.now(),
      commit: commit([], { outcome: "cancelled" }),
      confirm: (details, stale, apply) => {
        if (turn.requests.size >= maxOpenRequests)
          throw new SettingsError(errorCode.limitReached, tooManyOpenRequestsText);
        return new Promise((resolve, reject) => {
          this.#openApproval(live, turn, details, signal, stale, (request, withdraw, closing) => {
            if (!closing) {
              reject(new SettingsError("busy", "The settings proposal was cancelled"));
              return;
            }
            if (!closing.choice.allows) {
              this.#closeRequests(live, turn, [request], closing);
              reject(new SettingsError(errorCode.notAllowed, "The person declined the change"));
              return;
            }
            try {
              resolve(apply(commit([request], closing)));
            } catch (error) {
              reject(error);
              if (!(error instanceof MethodError)) throw error;
              withdraw();
            }
          });
        });
      },
    };
  }

  turnRunning(sessionId: string): boolean {
    return this.#sessions.get(sessionId)?.turn !== undefined;
  }

  /**
   * As `ToolSessions.askForSecret`, except that a signal fired because the server is stopping
   * leaves the request open for the next start to cancel.
   */
  askForSecret(
    sessionId: string,
    asked: { label: string; reason: string | null },
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    return this.#waitForSecret(
      sessionId,
      { kind: "secret", label: asked.label, reason: asked.reason },
      signal,
    );
  }

  #waitForSecret(
    sessionId: string,
    asked: Extract<RequestDetails, { kind: "secret" }>,
    signal: AbortSignal,
    saveMcp?: SecretRequest["saveMcp"],
  ): Promise<ToolOutcome> {
    const live = this.#get(sessionId);
    const turn = live.turn;
    if (signal.aborted) return Promise.resolve({ error: cancelledText });
    if (turn === undefined) return Promise.resolve({ error: needsTurnText });
    if (turn.stop) return Promise.resolve({ error: turnStoppedText });
    if ([...turn.requests.values()].some((open) => open.kind === "secret")) {
      return Promise.resolve({ error: secretOpenText });
    }
    if (!saveMcp && live.secrets.count(live.generation) >= maxGivenSecrets) {
      return Promise.resolve({ error: tooManySecretsText });
    }
    if (turn.requests.size >= maxOpenRequests) {
      this.#options.log(
        `Refused a secret request of session ${sessionId}: ${maxOpenRequests} requests are open already`,
      );
      return Promise.resolve({ error: tooManyOpenRequestsText });
    }
    const label = new TextCleaner(live.secrets).line(asked.label, maxSecretLabelLength);
    const { next, ...base } = this.#writeRequest(
      live,
      saveMcp ? asked : { kind: "secret", label, reason: asked.reason },
    );
    return new Promise((resolve) => {
      const withdraw = () => {
        if (saveMcp) resolve({ error: cancelledText });
        if (this.#closed || signal.reason === stoppingText) return;
        if (live.turn !== turn || turn.requests.get(request.id) !== request) return;
        this.#guard(() => this.#closeRequests(live, turn, [request], { outcome: "cancelled" }));
      };
      const request: SecretRequest = {
        ...base,
        kind: "secret",
        form: { kind: "secret" },
        saveMcp,
        settle: (value, saved) => {
          signal.removeEventListener("abort", withdraw);
          if (saveMcp) resolve(saved ?? { error: "The person declined to save the key." });
          else resolve(value === null ? { error: secretRefusedText } : { text: value });
        },
      };
      this.#registerRequest(live, turn, request, next);
      signal.addEventListener("abort", withdraw, { once: true });
    });
  }

  #endHold(live: Live, generation?: number): void {
    const hold = live.hold;
    if (hold === undefined || (generation !== undefined && hold.adapterGeneration !== generation))
      return;
    this.#clock.clearTimeout(hold.timer);
    live.hold = undefined;
    if (this.#closed) return;
    this.#put(live);
    archiveActivity(this.#options.db, live.record.id, this.#clock.now());
    this.#options.log(`Ended the hold of session ${live.record.id}`);
    if (live.adapter !== undefined && live.turn === undefined) this.#startIdle(live);
  }

  #stopHeld(live: Live): void {
    const hold = live.hold;
    if (hold === undefined) return;
    this.#clock.clearTimeout(hold.timer);
    live.hold = undefined;
    this.#cutOff.staysCut(live.record.id);
    void this.#closeAgent(live, "the user stopped it while it was held");
    const next: SessionRecord = { ...live.record, state: "stopped", limit: undefined };
    inTransaction(this.#options.db, () => this.#store.updateSession(next));
    live.record = next;
    this.#put(live);
  }
}

export const sender = Symbol("sending session");

export class ActionError extends MethodError {}

export class SessionLimitError extends ActionError {}

/** Names many things, so an agent reads more of it than of another refusal. */
export class ListingError extends ActionError {}

type SentMessage = { delivery: "started" } | { delivery: "queued" | "steered"; entry: string };

export interface AwayRun {
  id: string;
  seq: number;
  time: number;
}

interface Report {
  text: string;
  /** For the conversation when the agent cannot get the text. */
  notice: string;
  /** Of the stored report that is delivered with it. */
  id?: string;
  reporter?: Reporter;
}

interface ChildStart {
  parent: string;
  child?: string;
  stopped?: boolean;
}

export interface SentBy {
  [sender]: {
    session: string;
    signal: AbortSignal;
    childStart?: ChildStart;
    ceiling?: PermissionMode;
    stopped?: string[];
    push?: { origin: NonNullable<QueuedEntry["origin"]>; followUp: boolean; id?: string };
    started?: (id: string) => void;
    check?: () => void;
    delivery?: SentMessage;
    /** Runs once, right after the message started a turn or joined the queue. */
    accepted?: () => void;
    /** The text is what the person wrote to the coordinator that sends it. */
    forwarded?: Forwarded;
    /** The text is the task of a suggestion, which a thread of the coordinator begins with. */
    suggestion?: StartedSuggestion;
    /**
     * A person wants it, now or each time an automation runs, so messages between sessions are
     * counted anew from here.
     */
    isPersonsWish?: true;
  };
}

function scheduledInput(schedule?: Scheduled) {
  if (schedule && !schedule.id) return { accepted: schedule.accepted };
  return (
    schedule && {
      automatic: "schedule" as const,
      automaticId: schedule.id,
      accepted: schedule.accepted,
    }
  );
}

export function activeSender(params: object) {
  scheduled(params);
  const source = (params as Partial<SentBy>)[sender];
  if (source?.signal.aborted) throw new MethodError("cancelled", cancelledText);
  source?.check?.();
  return source;
}

function automaticInput({ watch, job, schedule }: QueuedEntry) {
  return {
    ...(watch && ({ automatic: "watch", automaticId: watch } as const)),
    ...(job && ({ automatic: "job-ended", automaticId: job } as const)),
    ...(schedule &&
      ({
        automatic: "schedule",
        automaticId: schedule === movedSchedule ? undefined : schedule,
      } as const)),
  };
}

function ids(attachments: readonly StoredAttachment[]): string[] {
  return attachments.map((attachment) => attachment.id);
}

const waitsFresh = ({ kind, fresh }: QueuedEntry) => kind === "follow-up" && !!fresh;

function queueKind(delivery: Delivery): QueueKind | undefined {
  switch (delivery) {
    case "start":
      return undefined;
    case "queue":
      return "follow-up";
    case "steer":
      return "steer";
  }
}

function higher(mode: PermissionMode, ceiling: PermissionMode) {
  return permissionModes.indexOf(mode) > permissionModes.indexOf(ceiling);
}

function oneLine(text: string, max: number) {
  return cutString(text.replace(/[\p{Cc}\u2028\u2029]/gu, " "), max);
}

function manualMark(): Unread {
  return { by: "user", seq: -randomInt(1, 2 ** 48) };
}

function afterActivity(unread: Unread, seq: number): Unread {
  return unread?.by === "user" ? manualMark() : { by: "activity", seq };
}

function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "")
    .slice(0, maxQueryWords);
}

function matchesWords(
  row: { record: { title: string }; projectName: string },
  words: readonly string[],
): boolean {
  const title = row.record.title.toLowerCase();
  const project = row.projectName.toLowerCase();
  return words.every((word) => title.includes(word) || project.includes(word));
}

function closeStored(
  item: StoredItem,
  rev: number,
): { item: StoredItem; request?: { id: string; kind: string }; compaction?: string } {
  const stored = JSON.parse(item.body) as { id: string; seq: number; time: number };
  const content = itemContentSchema.safeParse(stored);
  const body = content.success
    ? JSON.stringify({
        id: stored.id,
        seq: stored.seq,
        rev,
        time: stored.time,
        ...fitContent(closed(content.data, null)).content,
      })
    : JSON.stringify({ ...stored, rev });
  const closedItem = { ...item, rev, open: false, body };
  if (!content.success) return { item: closedItem };
  const { data } = content;
  if (data.kind === "request") {
    return { item: closedItem, request: { id: data.request, kind: data.details.kind } };
  }
  return data.kind === "compaction"
    ? { item: closedItem, compaction: data.trigger }
    : { item: closedItem };
}

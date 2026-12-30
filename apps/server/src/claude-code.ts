import { claudeCli } from "./cli-files.ts";
import { ClaudeLimits, readClaudeLimits } from "./claude-code-limits.ts";
import { claudeCodeSkills } from "./skills/folders.ts";
import type { ClaudeResets } from "./claude-code-resets.ts";
import { ownMcpServers } from "./mcp/claude-code.ts";
import { randomUUID, type UUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  query,
  type CanUseTool,
  type EffortLevel,
  type HookInput,
  type HookJSONOutput,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKSessionWritesLostMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import type {
  AdapterAttachment,
  AdapterEvent,
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
  SubagentStop,
} from "./adapter.ts";
import { letsThrough, prepareCopy, OnlyToolsError } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
import {
  checkFolder,
  killGraceMs,
  LineSplitter,
  spawnAgentProcess,
  type AgentProcess,
  type ProcessExit,
} from "./agent-process.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readProgramVersion,
  runProgram,
} from "./agent-versions.ts";
import { claudeCodeCommands, terminalCommands } from "./claude-code-commands.ts";
import { onlyToolsMode, onlyToolsOptions, onlyToolsProblem } from "./claude-code-only-tools.ts";
import { ContextReader } from "./claude-code-context.ts";
import { steerPriority, userContent, UserMessages, type UserContent } from "./claude-code-input.ts";
import {
  ClaudeCodeMapping,
  compactCommand,
  isCompactCommand,
  type InitDetails,
} from "./claude-code-mapping.ts";
import {
  claudeCodeBranchName,
  claudeCodeCleanUp,
  claudeCodeCommitText,
  claudeCodePullRequest,
  claudeCodeTitle,
} from "./claude-code-title.ts";
import {
  defaultModelValue,
  listClaudeCodeModels,
  savedEffort,
  savedModel,
} from "./claude-code-models.ts";
import { ClaudeCodeOutput } from "./claude-code-output.ts";
import {
  claudeCodeModes,
  describeCall,
  modeMismatch,
  permissionOptions,
  resultOf,
  settingSourcesFor,
  switchFailure,
  switchOutcome,
  type PendingCall,
  type SwitchResult,
} from "./claude-code-permissions.ts";
import { maxLine, SdkProcess } from "./claude-code-process.ts";
import { HandedSteers, type HandedSteer } from "./claude-code-steers.ts";
import {
  ClaudeServers,
  initializationLine,
  preAllowed,
  toolFailure,
  toolOptions,
} from "./claude-code-tools.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface ClaudeCodeProgram {
  command: string;
  /** Arguments that come before the ones the Agent SDK passes. */
  args: readonly string[];
}

export interface ClaudeCodeOptions {
  /** Finds the program, each time a process is about to start. */
  locate: (env: AgentEnvironment) => ClaudeCodeProgram | undefined;
  clock?: SessionClock;
  /** Reads and redeems resets with the machine's Claude Code sign-in; absent, none are reported. */
  resets?: ClaudeResets;
}

export const claudeCodeId = "claudecode";
export const claudeCodeName = "Claude Code";

export const notInstalledText =
  "Claude Code is not installed on this connection. Install it, then send the message again.";
export const unreadableAttachmentText =
  "Whaleshark could not read an attachment of the message, so it did not send the message to Claude Code.";
/** How long Claude Code has for its first line, which it writes before it does anything slow. */
export const firstLineMs = 60_000;

export const silentText =
  "Claude Code did not answer, so Whaleshark ended it. Send the message again to start it again.";

export const modelNotRestoredText =
  "Claude Code refused the thinking level and would not go back to the model it had, so Whaleshark closed it. Send the message again.";
export const closedAfterStopText =
  "Claude Code did not stop what it ran in the background, so Whaleshark closed it. Send the message again.";
export const unreadableVersionText =
  "Whaleshark could not read the version of Claude Code, so it did not start it. Check that Claude Code runs, then send the message again.";

export const missingMessage =
  "Claude Code is not installed on this connection. Install it, then check again.";
export const unreadableVersionMessage =
  "Whaleshark could not read the version of Claude Code. Check that Claude Code runs, then check again.";
export const signedOutMessage = "You are not signed in to Claude Code.";
export const unreadableStatusMessage =
  "Whaleshark could not tell whether you are signed in to Claude Code. Check that `claude auth status` runs, then check again.";

export function outdatedMessage(found: string, minimum: string): string {
  return `Claude Code ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Claude Code, then check again.`;
}

export function tooOldText(found: string, minimum: string): string {
  return `Claude Code ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Claude Code, then send the message again.`;
}

/** How long Claude Code has after a stop to end what it runs in the background. */
const backgroundStopMs = 3000;

/**
 * Claude Code 2.1.345 writes this to stderr, followed by the id, and exits 1 when `--resume` names a
 * conversation it cannot find.
 */
const conversationGoneLine = "No conversation found with session ID:";
const pointGoneText = "No message found with message.uuid of:";

function saveWarning(message: SDKSessionWritesLostMessage): string | undefined {
  if (!Array.isArray(message.lost)) return;
  const parts = [];
  if (message.lost.includes("transcript"))
    parts.push("Claude Code could not save part of the conversation.");
  if (message.lost.includes("global_config"))
    parts.push("Claude Code could not save changes to its settings.");
  if (!parts.length) return;
  if (message.error_code === "ENOSPC") parts.push("The disk was full.");
  if (message.error_code === "EDQUOT") parts.push("The disk quota was used up.");
  return parts.join(" ");
}

const maxErrorLength = 2000;

/** The `startup_failure_reason` of a Claude Code that will not bypass permissions as root. */
const bypassRootReason = "bypass_root";

export const cancelQueuedCapability = "interrupt_cancel_queued_v1";

export const interruptOptions = { cancelQueued: true } as const;

// The SDK's declaration of `interrupt` omits the option its runtime takes.
type InterruptWith = (
  options: typeof interruptOptions,
) => Promise<{ cancelled?: string[]; still_queued?: string[] } | undefined>;

type TurnEnded = Extract<AdapterEvent, { type: "turn-ended" }>;

const noRecorder = { add: () => {}, remove: () => {} };

/** `claude` in the folders of the environment's `PATH`, then in `~/.local/bin`. */
export function installedClaudeCode(env: AgentEnvironment): ClaudeCodeProgram | undefined {
  const home = env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
  const command = findProgram("claude", [...pathFolders(env.PATH), join(home, ".local", "bin")]);
  return command === undefined ? undefined : { command, args: [] };
}

/**
 * Each adapter session is one SDK query in streaming input mode and one process, which serves
 * every turn of the session. Claude Code runs in the session's mode, asks a person through the
 * SDK's permission callback, and has no plan mode. What it runs in the background ends with the
 * process, and when it ends before, Claude Code may begin a turn by itself.
 */
export function claudeCodeAdapter(options: ClaudeCodeOptions): AgentAdapter {
  const clock = options.clock ?? systemSessionClock;
  const resets = options.resets;
  let cancelsQueued = true;
  async function installedVersion(
    program: ClaudeCodeProgram,
    env: AgentEnvironment,
    signal: AbortSignal,
  ) {
    const cwd = env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
    const version = await readProgramVersion({ ...program, env, cwd, clock, signal });
    return version && formatVersion(version);
  }
  return {
    id: claudeCodeId,
    cliCommand: "claude",
    name: claudeCodeName,
    setup: {
      install: {
        command: "curl -fsSL https://claude.ai/install.sh | bash",
        docs: "https://code.claude.com/docs/en/setup",
        update: ["update"],
        // Claude Code 2.1.357's installer uninstalls the claude package of npm's global folder.
        env: { npm_config_prefix: "/nonexistent" },
      },
      signIn: { program: options.locate, args: ["auth", "login"] },
    },
    ownMcpServers,
    agentDesktops: true,
    tools: "http",
    copies: true,
    onlyTools: true,
    projectMcpFiles: () => [".mcp.json"],
    startsUntrusted: true,
    skills: claudeCodeSkills,
    capabilities: {
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: resets?.supported ?? false,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      get steer() {
        return cancelsQueued;
      },
      images: true,
      files: true,
      audio: false,
      commands: true,
    },
    async cleanUp(request) {
      const program = options.locate(request.env);
      if (!program) throw new Error(notInstalledText);
      return claudeCodeCleanUp(program, request, clock);
    },
    async pullRequestText(request) {
      const program = options.locate(request.env);
      if (!program) throw new Error(notInstalledText);
      return claudeCodePullRequest(program, request, clock);
    },
    async commitText(request) {
      const program = options.locate(request.env);
      if (!program) throw new Error(notInstalledText);
      return claudeCodeCommitText(program, request, clock);
    },
    async readLimits({ env, signal, clean }) {
      const program = options.locate(env);
      if (!program) throw new Error(notInstalledText);
      const [limits, credits] = await Promise.all([
        readClaudeLimits({ program, env, clean, signal, processes: noRecorder, clock }),
        resets
          ? installedVersion(program, env, signal).then((version) =>
              resets.read(env, signal, version),
            )
          : [],
      ]);
      return { ...limits, ...(credits.length > 0 && { credits }) };
    },
    async spendReset({ env, signal }, _accountKey, handle, requestId) {
      if (!resets) throw new Error("Claude Code resets are not available on this connection.");
      if (!handle) throw new Error("Choose which Claude Code reset to use on the Limits page.");
      const program = options.locate(env);
      if (!program) throw new Error(notInstalledText);
      await resets.redeem(
        env,
        signal,
        handle,
        await installedVersion(program, env, signal),
        requestId,
      );
    },
    async title(request) {
      const program = options.locate(request.env);
      if (!program) throw new Error(notInstalledText);
      return claudeCodeTitle(program, request, clock);
    },
    async branchName(request) {
      const program = options.locate(request.env);
      if (!program) throw new Error(notInstalledText);
      return claudeCodeBranchName(program, request, clock);
    },
    defaultModelAlias: defaultModelValue,
    takesInstead: true,
    cli: claudeCli,
    async listModels({ env, signal, clean }) {
      const program = options.locate(env);
      if (program === undefined) throw new Error(notInstalledText);
      return listClaudeCodeModels({ clean, program, env, signal, processes: noRecorder, clock });
    },
    permissionModes: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ],
    async open(open) {
      const program = options.locate(open.env);
      if (program === undefined) throw new Error(notInstalledText);
      checkFolder(open.folder);
      const version = await readProgramVersion({
        command: program.command,
        args: program.args,
        env: open.env,
        cwd: open.folder,
        signal: open.openingSignal,
        clock,
      });
      open.openingSignal?.throwIfAborted();
      if (version === undefined) throw new Error(unreadableVersionText);
      const minimum = minimumVersions.claudecode;
      if (compareVersions(version, minimum) < 0) {
        throw new Error(tooOldText(formatVersion(version), formatVersion(minimum)));
      }
      const sources = settingSourcesFor(open.trusted).join(", ");
      open.log(
        `Starting Claude Code ${formatVersion(version)} at ${program.command} for session ${open.sessionId} in the mode ${open.mode}, with the setting sources ${sources}`,
      );
      const session = new ClaudeCodeSession(open, program, clock, (advertised) => {
        cancelsQueued = advertised;
      });
      if (open.onlyTools)
        await prepareCopy(
          open.openingSignal,
          () => session.close(),
          () => session.checkOnlyTools(),
        );
      return session;
    },
    async check({ env, signal }) {
      const program = options.locate(env);
      if (program === undefined)
        return { state: "missing", version: null, message: missingMessage };
      const cwd = env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
      const run = { command: program.command, env, cwd, clock, signal };
      const version = await readProgramVersion({ ...run, args: program.args });
      if (version === undefined) {
        return { state: "unknown", version: null, message: unreadableVersionMessage };
      }
      const found = formatVersion(version);
      const minimum = formatVersion(minimumVersions.claudecode);
      if (compareVersions(version, minimumVersions.claudecode) < 0) {
        return { state: "outdated", version: found, message: outdatedMessage(found, minimum) };
      }
      const output = await runProgram({
        ...run,
        args: [...program.args, "auth", "status", "--json"],
      });
      const signedIn = output === undefined ? undefined : readSignedIn(output.stdout);
      if (signedIn === undefined) {
        return { state: "unknown", version: found, message: unreadableStatusMessage };
      }
      return signedIn
        ? { state: "ready", version: found }
        : { state: "signed-out", version: found, message: signedOutMessage };
    },
  };
}

/** The `loggedIn` field of `claude auth status --json`, the only part of its output that is read. */
export function readSignedIn(stdout: string): boolean | undefined {
  let status: unknown;
  try {
    status = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof status !== "object" || status === null) return undefined;
  const { loggedIn } = status as { loggedIn?: unknown };
  return typeof loggedIn === "boolean" ? loggedIn : undefined;
}

const abortError = () =>
  Object.assign(new Error("Claude Code no longer needs the answer"), { name: "AbortError" });

/** Most commands run without a question, and Claude Code runs few at once. */
const maxKnownFolders = 64;

interface PendingPrompt {
  /** Something in the background asks, which goes on after the turn. */
  background: boolean;
  call: PendingCall;
  resolve: (result: PermissionResult) => void;
  reject: (error: Error) => void;
  release: () => void;
}

class ClaudeCodeSession implements AdapterSession {
  #open: Omit<AdapterOpenOptions, "tools">;
  #output: ClaudeCodeOutput;
  #preAllowed: readonly string[] | undefined;
  #asksPerson: readonly string[] | undefined;
  #mode: PermissionMode;
  #model: string | null;
  #pending = new Map<string, PendingPrompt>();
  #folders = new Map<string, string>();
  #interruptAsked = false;
  #clock: SessionClock;
  #learnCancels: (advertised: boolean) => void;
  #input = new UserMessages();
  #servers?: ClaudeServers;
  #writes: Promise<void> = Promise.resolve();
  #limits: ClaudeLimits;
  #mapping: ClaudeCodeMapping;
  #query: Query;
  #context: ContextReader;
  #lines: LineSplitter;
  #agent: AgentProcess | undefined;
  #process: SdkProcess | undefined;
  #exit: ProcessExit | undefined;
  #silence: unknown;
  #turnRunning = false;
  #turnStart: "confirmed" | (() => void) | undefined;
  /** The running turn is one that Claude Code began by itself. */
  #ownTurn = false;
  /** The person stopped it, so it begins no turn by itself until the next message. */
  #halted = false;
  stoppingBackground: Promise<void> | undefined;
  /** The message that began the turn, until Claude Code says that it took it. */
  #untaken: UUID | undefined;
  #awaitingTranscript: UUID | undefined;
  #closed = false;
  #closing: Promise<void> | undefined;
  #loopEnded = false;
  #abandoned = false;
  /** Undefined from a clear until a message names the conversation that follows. */
  #conversation: string | undefined;
  #cleared: string | undefined;
  /** The reference that the server holds. */
  #reference: string | undefined;
  #point: string | undefined;
  #referenceReported = false;
  #gone = false;
  #exitReported = false;
  #exitNotice?: string;
  #finished: Promise<void>;
  #cancelsQueued: boolean | undefined;
  #steersAwaitingInit: (() => void)[] = [];
  #steers = new HandedSteers();
  #turnEndHeldForSteer: TurnEnded | undefined;
  #turnEndAtExit: TurnEnded | undefined;
  #terminalCommandNames: Set<string> | undefined;

  constructor(
    { tools, ...open }: AdapterOpenOptions,
    program: ClaudeCodeProgram,
    clock: SessionClock,
    learnCancels: (advertised: boolean) => void,
  ) {
    this.#open = open;
    const token = tools?.token;
    this.#preAllowed = tools?.preAllowed;
    this.#asksPerson = tools?.asksPerson;
    this.#output = new ClaudeCodeOutput(open, token);
    this.#mode = open.mode;
    this.#model = open.model;
    this.#clock = clock;
    this.#learnCancels = learnCancels;
    this.#lines = new LineSplitter(
      maxLine,
      (line) => this.#line(this.#output.scrub(line)),
      () => {
        this.#output.raw("(a line over 8 MiB was left out)");
        open.drop("a line from Claude Code over 8 MiB");
      },
    );
    this.#limits = new ClaudeLimits(
      clock,
      (limits) => this.#report({ type: "limits", limits }),
      open.latestLimits,
    );
    const usageSoFar =
      open.reference || open.copyOf
        ? (open.usageSoFar ?? (open.imported ? null : undefined))
        : undefined;
    this.#mapping = new ClaudeCodeMapping({
      clean: open.clean,
      clock,
      inTurn: () => this.#turnRunning,
      ownTurn: () => this.#beginOwnTurn(),
      limitMessage: (message) => {
        if (this.#turnRunning) this.#limits.message(message);
      },
      usageSoFar,
      report: (event) => this.#reportOrHoldTurnEnd(event),
      drop: (reason) => this.#drop(reason),
      init: (version, reported, details) => this.#init(version, reported, details),
      startupFailed: (reason, text) => this.#startupFailed(reason, text),
      consumed: (uuids) => this.#consumed(uuids),
      commands: (list) => this.#reportCommands(list),
      compactionStarting: () => this.#compactionStarting(),
      compactionEnded: () => this.#context.ask(),
    });
    // Claude Code reads CLAUDE_CODE_RESUME_INTERRUPTED_TURN to re-run an interrupted turn by itself.
    const { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: _rerun, ...environment } = open.env;
    const conversation = open.reference ?? randomUUID();
    this.#conversation = conversation;
    this.#reference = open.reference;
    const upTo = open.copyOf?.upTo;
    const copiedUpTo = upTo && "after" in upTo ? upTo.after : undefined;
    const level = open.thinkingLevel;
    const only = open.onlyTools && onlyToolsOptions(tools?.preAllowed ?? []);
    const options: Options = {
      ...((open.ultracode || open.fast || only) && {
        settingsDelivery: "argv",
        settings: {
          ...(only && only.settings),
          ...(open.ultracode && { ultracode: true }),
          ...(open.fast && { fastMode: true }),
        },
      }),
      cwd: open.folder,
      pathToClaudeCodeExecutable: program.command,
      env: environment,
      includePartialMessages: true,
      ...(open.promptSuggestions && { promptSuggestions: true }),
      ...permissionOptions(open.mode, open.trusted),
      ...(only && only.options),
      ...(tools && token !== undefined && toolOptions(tools.url, token)),
      canUseTool: (toolName, input, callOptions) => this.#ask(toolName, input, callOptions),
      hooks: only
        ? only.options.hooks
        : { PreToolUse: [{ matcher: "Bash", hooks: [(input) => this.#commandComes(input)] }] },
      disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
      extraArgs: { "thinking-display": "summarized", ...(only && only.extraArgs) },
      systemPrompt: { type: "preset", preset: "claude_code" },
      ...(open.model === null ? {} : { model: open.model }),
      ...(level === null ? {} : { effort: level as EffortLevel }),
      ...(open.reference === undefined
        ? {
            sessionId: conversation,
            ...(open.copyOf && {
              resume: open.copyOf.reference,
              forkSession: true,
              ...(copiedUpTo && { resumeSessionAt: copiedUpTo }),
            }),
          }
        : { resume: conversation }),
      spawnClaudeCodeProcess: (spawn) => this.#spawn(program, environment, spawn),
    };
    this.#query = query({ prompt: this.#input, options });
    const host = options.mcpServers?.whaleshark;
    if (tools?.servers.length && tools.confirmServers && host?.type === "http" && host.headers) {
      this.#servers = new ClaudeServers(tools.confirmServers, (name) =>
        this.#report({
          type: "item-added",
          key: "mcp-" + name,
          content: {
            kind: "notice",
            text:
              "Claude Code skipped the MCP server " +
              name +
              ". The name is already in use or the server could not be added.",
          },
        }),
      );
      this.#writes = this.#servers.deliver(this.#query, tools.servers, host.headers, clock);
    }
    if (usageSoFar === null) this.#writes = this.#writes.then(() => this.#inheritUsage());
    this.#context = new ContextReader({
      read: () => this.#query.getContextUsage({ detail: "summary" }),
      alive: () => this.#alive(),
      report: (used, limit) => this.#report({ type: "context", used, limit }),
      quote: (text) => open.clean.quote(this.#output.scrub(text), 200),
      log: (line) => open.log(`${this.#output.scrub(line)}, in session ${open.sessionId}`),
      clock,
    });
    this.#finished = this.#run();
  }

  async #inheritUsage(): Promise<void> {
    let timer: unknown;
    const timeout = new Promise<undefined>((resolve) => {
      timer = this.#clock.setTimeout(() => resolve(undefined), 5000);
    });
    try {
      const reply = await Promise.race([
        this.#query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
          skipBehaviors: true,
        }),
        timeout,
      ]);
      if (reply?.session) this.#mapping.inheritUsage(reply.session);
      else this.#drop("missing Claude Code starting usage");
    } catch (error) {
      this.#log("Cannot read Claude Code starting usage", error);
    } finally {
      this.#clock.clearTimeout(timer);
    }
  }

  async checkOnlyTools(): Promise<void> {
    let problem: string | undefined;
    try {
      problem = await onlyToolsProblem(this.#query, this.#preAllowed ?? [], this.#clock);
    } catch (error) {
      problem = this.#open.clean.cut(this.#output.scrub(describe(error)), maxErrorLength);
    }
    if (problem === undefined) return;
    await this.close();
    throw new OnlyToolsError(claudeCodeName, problem);
  }

  startTurn(text: string, attachments: readonly AdapterAttachment[]): Promise<void> {
    const uuid = this.#beginTurn();
    if (isCompactCommand(text)) this.#mapping.compactionAsked();
    return this.#write(async () => {
      const content = await this.#content(text, attachments);
      if (!this.#interruptAsked) return { uuid, content };
      this.#endInterrupted();
      return undefined;
    }).catch((error: unknown) => {
      this.#clearTurn();
      this.#mapping.turnEndedWithoutResult();
      throw error;
    });
  }

  whenTurnStarts(started: () => void): void {
    if (!this.#turnRunning) return;
    if (this.#turnStart === "confirmed") started();
    else this.#turnStart = started;
  }

  #beginTurn(): UUID {
    const uuid = randomUUID();
    this.#turnRunning = true;
    this.#ownTurn = false;
    this.#halted = false;
    this.#untaken = uuid;
    this.#awaitingTranscript = uuid;
    return uuid;
  }

  #beginOwnTurn(): boolean {
    if (this.#halted) {
      void this.#interruptQuery();
      return false;
    }
    this.#turnRunning = true;
    this.#ownTurn = true;
    const after = this.#mapping.background.takeLastEnded();
    this.#report({ type: "turn-started", ...(after && { after }) });
    return true;
  }

  steer(key: string, text: string, attachments: readonly AdapterAttachment[]): void {
    try {
      if (!this.#turnRunning || this.#interruptAsked || !this.#alive()) return;
      if (this.#cancelsQueued === false) return;
      const uuid = randomUUID();
      if (!this.#steers.add(uuid, key, isCompactCommand(text))) return;
      const write = () => this.#writeSteer(uuid, key, text, attachments);
      if (this.#cancelsQueued === undefined) this.#steersAwaitingInit.push(write);
      else write();
    } catch (error) {
      this.#log("Cannot hand a steered message to Claude Code", error);
    }
  }

  #writeSteer(
    uuid: UUID,
    key: string,
    text: string,
    attachments: readonly AdapterAttachment[],
  ): void {
    this.#write(async () => {
      let content: UserContent;
      try {
        content = await this.#content(text, attachments);
      } catch (error) {
        this.#log("Cannot hand a steered message to Claude Code", error);
        this.#steers.delete(uuid);
        this.#releaseHeldEnd();
        return undefined;
      }
      if (!this.#steers.write(uuid)) return undefined;
      this.#report({ type: "message-pending", key, pending: true });
      return { uuid, content, priority: steerPriority };
    }).catch(() => {});
  }

  compact(): Promise<void> {
    const uuid = this.#beginTurn();
    this.#mapping.compactionAsked();
    return this.#write(async () => ({ uuid, content: compactCommand }));
  }

  #write(
    build: () => Promise<
      { uuid: UUID; content: UserContent; priority?: typeof steerPriority } | undefined
    >,
  ): Promise<void> {
    const written = this.#writes.then(async () => {
      const message = await build();
      if (message === undefined) return;
      this.#input.push({
        type: "user",
        message: { role: "user", content: message.content },
        parent_tool_use_id: null,
        uuid: message.uuid,
        ...(message.priority === undefined ? {} : { priority: message.priority }),
      });
    });
    this.#writes = written.catch(() => {});
    return written;
  }

  async #content(text: string, attachments: readonly AdapterAttachment[]): Promise<UserContent> {
    try {
      return await userContent(text, attachments, (path) => readFile(path));
    } catch (error) {
      throw new Error(unreadableAttachmentText, { cause: error });
    }
  }

  async setModel(
    model: string | null,
    thinkingLevel: string | null,
    ultracode?: boolean,
    fast?: boolean,
  ): Promise<ModelSwitch> {
    const target = model === null ? "its default model" : `the model ${model}`;
    if (!this.#alive()) return switchFailure(target, undefined, false, this.#open.clean);
    try {
      await this.#useModel(model);
    } catch (error) {
      return switchFailure(target, error, this.#alive(), this.#open.clean);
    }
    try {
      await this.#query.applyFlagSettings({
        ...(ultracode !== undefined && { ultracode }),
        ...(fast !== undefined && { fastMode: fast }),
        effortLevel: thinkingLevel as EffortLevel | null,
      });
      // A null level goes to the model's own default and passes over the one the person saved.
      const saved = thinkingLevel === null ? await savedEffort(this.#query) : undefined;
      if (saved) await this.#query.applyFlagSettings({ effortLevel: saved as EffortLevel });
    } catch (error) {
      const failure = switchFailure(target, error, this.#alive(), this.#open.clean);
      await this.#restoreModel();
      return failure;
    }
    this.#model = model;
    return { outcome: "switched" };
  }

  async #useModel(model: string | null): Promise<void> {
    await this.#query.setModel(model ?? (await savedModel(this.#query, this.#open.env)));
  }

  async #restoreModel(): Promise<void> {
    try {
      await this.#useModel(this.#model);
    } catch (error) {
      if (!this.#alive()) return;
      this.#log("Cannot put back the model of Claude Code", error);
      await this.#endProcess({
        type: "turn-ended",
        outcome: "failed",
        error: modelNotRestoredText,
      });
    }
  }

  async #endProcess(turnEnd: TurnEnded): Promise<void> {
    this.#turnEndAtExit ??= turnEnd;
    await this.#agent?.close();
    await this.#finished;
  }

  stopSubagent(key: string): Promise<SubagentStop> {
    return this.#mapping.tasks.stop(key, (id) => this.#query.stopTask(id));
  }

  stopBackground(key: string): Promise<SubagentStop> {
    return this.#mapping.background.stop(key, (id) => this.#query.stopTask(id));
  }

  /** Claude Code's own interrupt ends the turn and lets go on what runs in the background. */
  async #endBackground(): Promise<void> {
    const request = (id: string) => this.#query.stopTask(id);
    const ended = await this.#mapping.background.stopAll(request, backgroundStopMs);
    if (ended || !this.#alive()) return;
    this.#open.log(
      `Claude Code in session ${this.#open.sessionId} did not end what it runs in the background after a stop, so Whaleshark closed it`,
    );
    await this.#endProcess({ type: "turn-ended", outcome: "failed", error: closedAfterStopText });
  }

  interrupt(): void {
    if (this.#closed) return;
    this.#halted = true;
    if (this.#turnRunning) this.#interruptTurn();
    if (this.#mapping.background.running)
      this.stoppingBackground ??= this.#endBackground().finally(() => {
        this.stoppingBackground = undefined;
      });
  }

  #interruptTurn(): void {
    this.#interruptAsked = true;
    this.#steersAwaitingInit = [];
    this.#steers.dropUnwritten();
    this.#mapping.interruptRequested();
    void this.#interruptQuery();
  }

  async #interruptQuery(): Promise<void> {
    const handed = new Set<string>(this.#steers.uuids);
    if (this.#untaken) handed.add(this.#untaken);
    const interrupt: InterruptWith = this.#query.interrupt.bind(this.#query);
    try {
      const receipt = await interrupt(interruptOptions);
      for (const uuid of receipt?.cancelled ?? []) {
        const key = this.#steers.delete(uuid);
        if (key !== undefined) this.#report({ type: "message-pending", key, pending: false });
      }
      if (receipt?.still_queued?.some((uuid) => handed.has(uuid))) {
        this.#open.log(
          `Claude Code in session ${this.#open.sessionId} kept a steered message after a stop, so Whaleshark closed it`,
        );
        return await this.#endProcess({ type: "turn-ended", outcome: "interrupted" });
      }
      this.#releaseHeldEnd();
    } catch (error) {
      this.#log("Cannot interrupt the turn of Claude Code", error);
    }
  }

  #endInterrupted(): void {
    this.#mapping.turnEndedWithoutResult();
    this.#report({ type: "turn-ended", outcome: "interrupted" });
  }

  #dropSteers(): void {
    this.#steersAwaitingInit = [];
    this.#steers.clear();
  }

  answer(key: string, answer: Answer): void {
    try {
      const prompt = this.#pending.get(key);
      if (prompt === undefined) return;
      this.#pending.delete(key);
      prompt.release();
      const { result, refused } = resultOf(prompt.call, answer);
      if (refused) this.#mapping.refusedByPerson(key);
      prompt.resolve(result);
    } catch (error) {
      this.#log("Cannot hand an answer to Claude Code", error);
    }
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.#open.onlyTools) return { outcome: "switched" };
    let result: SwitchResult = { ok: false, error: undefined };
    if (this.#alive()) {
      try {
        result = { ok: true, response: await this.#query.setPermissionMode(claudeCodeModes[mode]) };
      } catch (error) {
        result = { ok: false, error };
      }
    }
    const outcome = switchOutcome(mode, result, this.#alive(), this.#open.clean);
    if (outcome.outcome === "switched") this.#mode = mode;
    return outcome;
  }

  #alive(): boolean {
    return !this.#closed && !this.#abandoned && this.#exit === undefined;
  }

  #log(what: string, error: unknown): void {
    this.#open.log(
      `${what} in session ${this.#open.sessionId}: ${this.#open.clean.quote(this.#output.scrub(describe(error)), 200)}`,
    );
  }

  /** Claude Code names the folder of a command only to a hook, before it asks. */
  #commandComes(input: HookInput): Promise<HookJSONOutput> {
    if (input.hook_event_name === "PreToolUse") {
      this.#folders.delete(input.tool_use_id);
      this.#folders.set(input.tool_use_id, input.cwd);
      const [oldest] = this.#folders.keys();
      if (this.#folders.size > maxKnownFolders && oldest !== undefined)
        this.#folders.delete(oldest);
    }
    return Promise.resolve({});
  }

  async #ask(...[toolName, input, options]: Parameters<CanUseTool>): Promise<PermissionResult> {
    const key = options.toolUseID;
    if (!this.#alive() || this.#pending.has(key) || options.signal.aborted) {
      return Promise.reject(abortError());
    }
    if (this.#open.onlyTools)
      return Promise.resolve({ behavior: "deny", message: "Only reading is possible here." });
    if (
      !options.matchedAskRule &&
      !options.autoModeUnchecked &&
      !options.defaultToNo &&
      (preAllowed(this.#preAllowed, toolName, options.mcpServer) ||
        (letsThrough(this.#mode) && preAllowed(this.#asksPerson, toolName, options.mcpServer)))
    ) {
      return Promise.resolve({ behavior: "allow", updatedInput: input });
    }
    const callFolder = this.#folders.get(key);
    const folder = callFolder ?? this.#open.folder;
    let oldText: string | undefined;
    if (toolName === "Write" && typeof input.file_path === "string" && input.file_path) {
      const path = relative(this.#open.folder, resolve(folder, input.file_path));
      if (path !== ".." && !path.startsWith("../"))
        oldText = await this.#open.readForWrite?.(path).catch(() => undefined);
      if (!this.#alive() || this.#pending.has(key) || options.signal.aborted) throw abortError();
    }
    let described: ReturnType<typeof describeCall>;
    try {
      described = describeCall(
        toolName,
        input,
        options,
        { folder, exists: existsSync, oldText },
        this.#open.clean,
      );
    } catch (error) {
      this.#log("Cannot describe a call of Claude Code", error);
      return Promise.reject(toError(error));
    }
    if ("denial" in described)
      return Promise.resolve({ behavior: "deny", message: described.denial });
    return new Promise((resolve, reject) => {
      const withdraw = () => this.#withdrawn(key);
      options.signal.addEventListener("abort", withdraw, { once: true });
      const { agentID } = options;
      const background = agentID !== undefined && this.#mapping.background.has(agentID);
      this.#pending.set(key, {
        background,
        call: described.call,
        resolve,
        reject,
        release: () => options.signal.removeEventListener("abort", withdraw),
      });
      this.#folders.delete(key);
      this.#report({
        type: "request",
        key,
        details: described.details,
        ...(background && { background }),
        ...(callFolder !== undefined && { folder: callFolder }),
        ...(described.replacesFile && { replacesFile: true }),
        ...(described.more && { more: described.more }),
      });
    });
  }

  #withdrawn(key: string): void {
    const prompt = this.#pending.get(key);
    if (prompt === undefined) return;
    this.#pending.delete(key);
    prompt.reject(abortError());
    if (!this.#interruptAsked) this.#report({ type: "request-withdrawn", key });
  }

  #endPending(all = true): void {
    for (const [key, prompt] of this.#pending) {
      if (!all && prompt.background) continue;
      this.#pending.delete(key);
      prompt.release();
      prompt.reject(abortError());
    }
  }

  #init(version: string, reported: unknown, details: InitDetails): string | undefined {
    this.#open.log(
      `Claude Code in session ${this.#open.sessionId} reports version ${this.#open.clean.quote(version, 40)}`,
    );
    this.#turnEndHeldForSteer = undefined;
    const capabilities = details.capabilities;
    this.#cancelsQueued =
      Array.isArray(capabilities) && capabilities.includes(cancelQueuedCapability);
    this.#learnCancels(this.#cancelsQueued);
    const terminal = terminalCommands(details.terminalCommands);
    if (
      this.#terminalCommandNames === undefined ||
      !sameSet(terminal, this.#terminalCommandNames)
    ) {
      this.#terminalCommandNames = terminal;
      this.#query.supportedCommands().then(
        (list) => this.#reportCommands(list),
        (error: unknown) => {
          if (this.#alive()) this.#log("Cannot read the commands of Claude Code", error);
        },
      );
    }
    const text = modeMismatch(
      this.#mode,
      reported,
      this.#open.clean,
      this.#open.onlyTools && onlyToolsMode,
    );
    if (text === undefined) {
      if (this.#turnRunning && this.#turnStart !== "confirmed") {
        this.#turnStart?.();
        this.#turnStart = "confirmed";
      }
      if (!this.#cancelsQueued) this.#dropSteers();
      for (const write of this.#steersAwaitingInit.splice(0)) write();
      return undefined;
    }
    this.#report({ type: "mode-refused", mode: this.#mode, text });
    this.#endPending();
    void this.#interruptQuery();
    this.#dropSteers();
    return text;
  }

  #startupFailed(reason: string, text: string): void {
    if (reason === "resume_target_not_found" && text.startsWith(conversationGoneLine))
      return this.#conversationGone();
    if (reason !== bypassRootReason || this.#mode !== "full-access") return;
    this.#report({ type: "mode-refused", mode: "full-access", text });
  }

  #consumed(uuids: readonly unknown[]): void {
    if (this.#untaken && uuids.includes(this.#untaken)) this.#untaken = undefined;
    for (const steer of this.#steers.taken(uuids)) this.#reportTaken(steer);
  }

  #reportTaken({ key, isCompactCommand: compacts }: HandedSteer): void {
    this.#awaitingTranscript = undefined;
    if (compacts) this.#mapping.compactionAsked();
    this.#report({ type: "message-taken", key });
  }

  /** Claude Code 2.1.345 reports a `/compact` as compacting before the `init` that lists its UUID. */
  #compactionStarting(): void {
    if (this.#turnEndHeldForSteer === undefined) return;
    const steer = this.#steers.takeFirstWrittenIfCompact();
    if (steer === undefined) return;
    this.#turnEndHeldForSteer = undefined;
    this.#reportTaken(steer);
  }

  #reportCommands(list: unknown): void {
    if (this.#terminalCommandNames === undefined) return;
    if (!Array.isArray(list)) return this.#drop("a list of commands that is not a list");
    this.#report({
      type: "commands",
      commands: claudeCodeCommands(list as unknown[], this.#terminalCommandNames, this.#open.clean),
    });
  }

  #reportOrHoldTurnEnd(event: AdapterEvent): void {
    if (event.type !== "turn-ended") return this.#report(event);
    this.#context.ask();
    const { own, ...end } = event;
    const beforeTheMessage = own && !this.#ownTurn && this.#untaken !== undefined;
    if (beforeTheMessage && !this.#interruptAsked) return;
    event = { ...end, ...(this.#ownTurn && { own: true }) };
    if (this.#cancelsQueued === true && this.#steers.untaken > 0) {
      this.#turnEndHeldForSteer = event;
      if (this.#interruptAsked) this.#mapping.interruptRequested();
      return;
    }
    this.#report(event);
  }

  #releaseHeldEnd(): void {
    const held = this.#turnEndHeldForSteer;
    if (held === undefined || this.#steers.untaken > 0) return;
    if (this.#interruptAsked) this.#endInterrupted();
    else this.#report(held);
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#mapping.tasks.close();
    this.#closed = true;
    this.#clock.clearTimeout(this.#silence);
    this.#servers?.cancel();
    this.#limits.close();
    this.#endPending();
    this.#input.end();
    await this.#agent?.close();
    // Query.close() discards unread SDK messages, including a final session_writes_lost warning.
    const drainOutput = this.#exit !== undefined;
    if (!drainOutput) this.#query.close();
    await this.#finished;
    if (drainOutput) this.#query.close();
    this.#output.flush();
  }

  #spawn(
    program: ClaudeCodeProgram,
    environment: AgentEnvironment,
    spawn: SpawnOptions,
  ): SpawnedProcess {
    const open = this.#open;
    const agent = spawnAgentProcess({
      command: program.command,
      args: [...program.args, ...spawn.args],
      env: environment,
      folder: open.folder,
      sessionId: open.sessionId,
      log: open.log,
      rawLog: (text) => this.#output.raw(this.#output.scrub(text)),
      processes: open.processes,
      clock: this.#clock,
      onStderr: (line) => this.#stderrLine(line),
      onOutput: (text) => this.#lines.push(text),
      onExit: (exit) => this.#processEnded(exit),
    });
    const sdkProcess = new SdkProcess(agent);
    this.#agent = agent;
    this.#process = sdkProcess;
    this.#silence = this.#clock.setTimeout(() => {
      open.log(`Claude Code in session ${open.sessionId} wrote nothing, so it is ended`);
      void this.#endProcess({ type: "turn-ended", outcome: "failed", error: silentText });
    }, firstLineMs);
    agent.started.catch((error: unknown) => sdkProcess.failToStart(toError(error)));
    return sdkProcess;
  }

  #stderrLine(line: string): void {
    if (line.startsWith(conversationGoneLine)) this.#conversationGone();
  }

  #conversationGone(): void {
    if (this.#gone) return;
    this.#clearTurn();
    this.#report({ type: "conversation-gone" });
    this.#gone = true;
  }

  #processEnded(exit: ProcessExit): void {
    this.#clock.clearTimeout(this.#silence);
    this.#lines.end();
    this.#output.flush();
    this.#exit = exit;
    this.#servers?.cancel();
    this.#endPending();
    this.#process?.end(exit);
    const timer = this.#clock.setTimeout(() => {
      if (this.#loopEnded) return;
      this.#abandoned = true;
      this.#query.close();
      this.#reportExited();
    }, killGraceMs);
    void this.#finished.then(() => this.#clock.clearTimeout(timer));
  }

  async #run(): Promise<void> {
    try {
      let checkTools = this.#preAllowed !== undefined;
      for await (const message of this.#query) {
        if (this.#abandoned || this.#turnEndAtExit !== undefined) break;
        if (message.type === "system" && message.subtype === "session_writes_lost") {
          this.#exitNotice = saveWarning(message);
          continue;
        }
        if (this.#closed) continue;
        if (message.type === "system" && message.subtype === "init")
          this.#servers?.check(message.mcp_servers);
        if (checkTools && message.type === "system" && message.subtype === "init") {
          const init = await this.#query.initializationResult();
          const reason = toolFailure(init.mcp_servers_applied, message.mcp_servers);
          if (reason) {
            checkTools = false;
            const text = `Claude Code did not take Whaleshark's tools in this session (${reason}).`;
            this.#open.log(`Session ${this.#open.sessionId}: ${text}`);
            this.#report({
              type: "item-added",
              key: "whaleshark-tools",
              content: { kind: "notice", text },
            });
          }
        }
        this.#reportTranscript(message);
        this.#notePoint(message);
        this.#mapping.message(message);
      }
    } catch (error) {
      this.#queryFailed(error);
    }
    this.#limits.close();
    this.#loopEnded = true;
    await this.#agent?.close();
    this.#reportExited();
  }

  /** By its first main-thread stream event or reply, Claude Code has written the user's message to its transcript. */
  #reportTranscript(message: SDKMessage): void {
    if (message.type === "conversation_reset") {
      // Its new_conversation_id only repeats its own uuid. The messages that follow carry the id
      // of the transcript, some of them still that of the old one.
      this.#cleared = this.#conversation ?? this.#cleared;
      this.#conversation = undefined;
      this.#point = undefined;
      this.#referenceReported = false;
      return;
    }
    if (this.#conversation === undefined && message.session_id !== this.#cleared)
      this.#conversation = message.session_id;
    if (this.#conversation === undefined || message.session_id !== this.#conversation) return;
    if (message.type === "result") {
      // The output of a clear has no reply, and is in the transcript by its result.
      if (this.#cleared !== undefined && message.subtype === "success") this.#reportReference();
      return;
    }
    if (message.type === "system" && message.subtype === "compact_boundary") {
      if (!this.#open.copyOf || message.compact_metadata?.trigger !== "manual") return;
    } else if (
      (message.type !== "stream_event" && message.type !== "assistant") ||
      message.parent_tool_use_id != null
    )
      return;
    this.#reportReference();
    const uuid = this.#awaitingTranscript;
    if (
      uuid &&
      message.type !== "system" &&
      (message.user_message_uuid === uuid || message.user_message_uuids?.includes(uuid))
    ) {
      this.#awaitingTranscript = undefined;
      this.#report({ type: "turn-accepted" });
    }
  }

  #reportReference(): void {
    const reference = this.#conversation;
    if (this.#referenceReported || reference === undefined) return;
    const replaces = this.#cleared === undefined ? undefined : this.#reference;
    this.#referenceReported = true;
    this.#reference = reference;
    this.#report({ type: "reference", reference, ...(replaces !== undefined && { replaces }) });
  }

  /**
   * Claude Code resumes at any entry of its transcript, but one that resumes at a
   * `compact_boundary` has lost the summary, which is in the user message after it.
   */
  #notePoint(message: SDKMessage): void {
    if (message.type !== "assistant" && message.type !== "user") return;
    if (message.parent_tool_use_id != null || message.session_id !== this.#conversation) return;
    if (typeof message.uuid === "string") this.#point = message.uuid;
  }

  #reportPoint(): void {
    if (this.#point === undefined || !this.#referenceReported) return;
    this.#output.report({ type: "point", point: { after: this.#point } });
    this.#point = undefined;
  }

  #queryFailed(error: unknown): void {
    if (this.#exit !== undefined || this.#closed) return;
    const message = this.#open.clean.cut(this.#output.scrub(describe(error)), maxErrorLength);
    this.#open.log(
      `Claude Code in session ${this.#open.sessionId} ended its stream: ${this.#open.clean.quote(message, 200)}`,
    );
    if (this.#turnRunning) this.#report({ type: "turn-ended", outcome: "failed", error: message });
  }

  #reportExited(): void {
    if (this.#exitReported) return;
    this.#exitReported = true;
    this.#mapping.background.close();
    this.#mapping.tasks.close();
    if (this.#turnRunning && this.#turnEndAtExit) this.#report(this.#turnEndAtExit);
    const exit = this.#exit ?? { code: null, signal: null };
    this.#output.report({
      type: "exited",
      ...exit,
      ...(this.#exitNotice && { notice: this.#exitNotice }),
    });
  }

  #report(event: AdapterEvent): void {
    if (this.#closed || this.#abandoned || this.#gone) return;
    if (event.type === "turn-ended") {
      if (
        event.outcome === "failed" &&
        this.#open.copyOf?.upTo &&
        event.error.includes(pointGoneText)
      ) {
        return this.#conversationGone();
      }
      this.#reportPoint();
      if (event.outcome === "failed") {
        const limit = this.#limits.stop(event.limit !== undefined);
        if (limit) event = { ...event, limit };
      }
      this.#clearTurn();
    }
    this.#output.report(event);
  }

  #clearTurn(): void {
    this.#limits.clearTurn();
    this.#endPending(this.#interruptAsked);
    this.#turnRunning = false;
    this.#turnStart = undefined;
    this.#ownTurn = false;
    this.#untaken = undefined;
    this.#awaitingTranscript = undefined;
    this.#interruptAsked = false;
    this.#turnEndHeldForSteer = undefined;
    this.#dropSteers();
  }

  #drop(reason: string): void {
    if (!this.#closed && !this.#abandoned) this.#open.drop(this.#output.scrub(reason));
  }

  #line(line: string): void {
    if (line.trim() === "") return;
    this.#clock.clearTimeout(this.#silence);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (!this.#servers) this.#output.raw(line);
      this.#drop("a line from Claude Code that is not JSON");
      return;
    }
    if (typeof parsed !== "object" || parsed === null) {
      this.#output.raw(line);
      this.#drop("a line from Claude Code that is not an object");
      return;
    }
    if (!this.#servers || !("type" in parsed && parsed.type === "control_response"))
      this.#output.raw(line, parsed);
    this.#process?.writeLine(this.#preAllowed ? initializationLine(parsed, line) : line);
  }
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((name) => b.has(name));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

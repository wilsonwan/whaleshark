import { ownMcpServers } from "./mcp/claude-code.ts";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { PassThrough, type Writable } from "node:stream";
import {
  query,
  type CanUseTool,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import type {
  AdapterEvent,
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
} from "./adapter.ts";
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
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import {
  claudeCodeModes,
  describeCall,
  modeMismatch,
  permissionOptions,
  resultOf,
  settingSourcesFor,
  switchOutcome,
  type PendingCall,
  type SwitchResult,
} from "./claude-code-permissions.ts";
import { cutString } from "./item-size.ts";
import { quote } from "./log.ts";
import { maxUncutEntryBytes } from "./raw-log.ts";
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
}

export const claudeCodeId = "claudecode";
export const claudeCodeName = "Claude Code";

export const notInstalledText =
  "Claude Code is not installed on this machine. Install it, then send the message again.";
export const unreadableVersionText =
  "Whaleshark could not read the version of Claude Code, so it did not start it. Check that Claude Code runs, then send the message again.";

export const missingMessage =
  "Claude Code is not installed on this machine. Install it, then check again.";
export const unreadableVersionMessage =
  "Whaleshark could not read the version of Claude Code. Check that Claude Code runs, then check again.";
export const signedOutMessage =
  "You are not signed in to Claude Code. Sign in to Claude Code in a terminal, then check again.";
export const unreadableStatusMessage =
  "Whaleshark could not tell whether you are signed in to Claude Code. Check that `claude auth status` runs, then check again.";

export function outdatedMessage(found: string, minimum: string): string {
  return `Claude Code ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Claude Code, then check again.`;
}

export function tooOldText(found: string, minimum: string): string {
  return `Claude Code ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Claude Code, then send the message again.`;
}

/** Claude Code reads this variable: when set, it turns off background commands and subagents. */
const backgroundTasksVariable = "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS";

/**
 * Claude Code 2.1.345 writes this to stderr, followed by the id, and exits 1 when `--resume` names a
 * conversation it cannot find.
 */
const conversationGoneLine = "No conversation found with session ID:";

const maxLine = 8 * 1024 * 1024;

const maxErrorLength = 2000;

/** The `startup_failure_reason` of a Claude Code that will not bypass permissions as root. */
const bypassRootReason = "bypass_root";

const outputBufferBytes = 1024 * 1024;

/** `claude` in the folders of the environment's `PATH`, then in `~/.local/bin`. */
export function installedClaudeCode(env: AgentEnvironment): ClaudeCodeProgram | undefined {
  const home = env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
  const command = findProgram("claude", [...pathFolders(env.PATH), join(home, ".local", "bin")]);
  return command === undefined ? undefined : { command, args: [] };
}

/**
 * The adapter of Claude Code, which it drives through the Agent SDK with the user's installed
 * program. Each adapter session is one SDK query in streaming input mode and one process, which
 * serves every turn of the session. Claude Code runs in the session's mode, asks a person through
 * the SDK's permission callback, and has no plan mode and no background work.
 */
export function claudeCodeAdapter(options: ClaudeCodeOptions): AgentAdapter {
  const clock = options.clock ?? systemSessionClock;
  return {
    id: claudeCodeId,
    name: claudeCodeName,
    ownMcpServers,
    projectMcpFiles: () => [".mcp.json"],
    capabilities: {
      models: false,
      compact: false,
      contextUsage: false,
      steer: false,
      images: false,
      files: false,
      commands: false,
    },
    listModels: async () => [],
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
        clock,
      });
      if (version === undefined) throw new Error(unreadableVersionText);
      const minimum = minimumVersions.claudecode;
      if (compareVersions(version, minimum) < 0) {
        throw new Error(tooOldText(formatVersion(version), formatVersion(minimum)));
      }
      const sources = settingSourcesFor(open.trusted).join(", ");
      open.log(
        `Starting Claude Code ${formatVersion(version)} at ${program.command} for session ${open.sessionId} in the mode ${open.mode}, with the setting sources ${sources}`,
      );
      return new ClaudeCodeSession(open, program, clock);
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

class UserMessages implements AsyncIterable<SDKUserMessage> {
  #pending: SDKUserMessage[] = [];
  #waiting: ((result: IteratorResult<SDKUserMessage, undefined>) => void) | undefined;
  #ended = false;

  push(text: string): void {
    if (this.#ended) return;
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    };
    if (this.#waiting) {
      const waiting = this.#waiting;
      this.#waiting = undefined;
      waiting({ done: false, value: message });
    } else {
      this.#pending.push(message);
    }
  }

  end(): void {
    this.#ended = true;
    this.#pending = [];
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage, undefined> {
    return {
      next: () => {
        const message = this.#pending.shift();
        if (message) return Promise.resolve({ done: false, value: message });
        if (this.#ended) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => (this.#waiting = resolve));
      },
      return: () => {
        this.end();
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  }
}

class SdkProcess implements SpawnedProcess {
  readonly stdin: Writable;
  readonly stdout = new PassThrough({ highWaterMark: outputBufferBytes });
  #events = new EventEmitter();
  #close: () => Promise<void>;
  #killed = false;
  #exitCode: number | null = null;
  #signalCode: NodeJS.Signals | null = null;

  constructor(stdin: Writable, close: () => Promise<void>) {
    this.stdin = stdin;
    this.#close = close;
  }

  get killed(): boolean {
    return this.#killed;
  }

  get exitCode(): number | null {
    return this.#exitCode;
  }

  get signalCode(): NodeJS.Signals | null {
    return this.#signalCode;
  }

  kill(): boolean {
    this.#killed = true;
    void this.#close();
    return true;
  }

  on(event: "exit" | "error", listener: (...args: never[]) => void): void {
    this.#events.on(event, listener as (...args: unknown[]) => void);
  }

  once(event: "exit" | "error", listener: (...args: never[]) => void): void {
    this.#events.once(event, listener as (...args: unknown[]) => void);
  }

  off(event: "exit" | "error", listener: (...args: never[]) => void): void {
    this.#events.off(event, listener as (...args: unknown[]) => void);
  }

  failToStart(error: Error): void {
    if (this.#events.listenerCount("error") > 0) this.#events.emit("error", error);
  }

  end(exit: ProcessExit): void {
    this.stdout.end();
    this.#exitCode = exit.code;
    this.#signalCode = exit.signal as NodeJS.Signals | null;
    this.#events.emit("exit", exit.code, exit.signal);
  }
}

/**
 * Stream messages written to the raw log together, as one entry that is a JSON array, which the raw
 * log keeps whole. A line of JSON holds no control character, so it counts 3 bytes for each of its
 * UTF-16 code units at most.
 */
export class StreamBatch {
  #write: (text: string) => void;
  #lines: string[] = [];
  #bytes = 2;

  constructor(write: (text: string) => void) {
    this.#write = write;
  }

  /** Adds a line, or returns false when it would not fit an entry alone. */
  add(line: string): boolean {
    const bytes = line.length * 3 + 1;
    if (2 + bytes > maxUncutEntryBytes) return false;
    if (this.#bytes + bytes > maxUncutEntryBytes) this.flush();
    this.#lines.push(line);
    this.#bytes += bytes;
    return true;
  }

  flush(): void {
    if (this.#lines.length === 0) return;
    const text = `[${this.#lines.join(",")}]`;
    this.#lines = [];
    this.#bytes = 2;
    this.#write(text);
  }
}

const abortError = () =>
  Object.assign(new Error("Claude Code no longer needs the answer"), { name: "AbortError" });

interface PendingPrompt {
  call: PendingCall;
  resolve: (result: PermissionResult) => void;
  reject: (error: Error) => void;
  release: () => void;
}

class ClaudeCodeSession implements AdapterSession {
  #open: AdapterOpenOptions;
  #mode: PermissionMode;
  #pending = new Map<string, PendingPrompt>();
  #interruptAsked = false;
  #clock: SessionClock;
  #input = new UserMessages();
  #mapping: ClaudeCodeMapping;
  #query: Query;
  #lines: LineSplitter;
  #batch: StreamBatch;
  #agent: AgentProcess | undefined;
  #process: SdkProcess | undefined;
  #exit: ProcessExit | undefined;
  #turnRunning = false;
  #closed = false;
  #closing: Promise<void> | undefined;
  #loopEnded = false;
  #abandoned = false;
  #conversation: string;
  #referenceReported = false;
  #gone = false;
  #exitReported = false;
  #draining = false;
  #finished: Promise<void>;

  constructor(open: AdapterOpenOptions, program: ClaudeCodeProgram, clock: SessionClock) {
    this.#open = open;
    this.#mode = open.mode;
    this.#clock = clock;
    this.#batch = new StreamBatch((text) => open.rawLog(text));
    this.#lines = new LineSplitter(
      maxLine,
      (line) => this.#line(line),
      () => {
        this.#writeRaw("(a line over 8 MiB was left out)");
        open.drop("a line from Claude Code over 8 MiB");
      },
    );
    this.#mapping = new ClaudeCodeMapping({
      usageSoFar: open.usageSoFar,
      report: (event) => this.#report(event),
      drop: (reason) => this.#drop(reason),
      init: (version, reported) => this.#init(version, reported),
      startupFailed: (reason, text) => this.#startupFailed(reason, text),
    });
    // Claude Code reads CLAUDE_CODE_RESUME_INTERRUPTED_TURN to re-run an interrupted turn by itself.
    const { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: _rerun, ...inherited } = open.env;
    const environment = { ...inherited, [backgroundTasksVariable]: "1" };
    this.#conversation = open.reference ?? randomUUID();
    const options: Options = {
      cwd: open.folder,
      pathToClaudeCodeExecutable: program.command,
      env: environment,
      includePartialMessages: true,
      ...permissionOptions(open.mode, open.trusted),
      canUseTool: (toolName, input, callOptions) => this.#ask(toolName, input, callOptions),
      disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
      extraArgs: { "thinking-display": "summarized" },
      systemPrompt: { type: "preset", preset: "claude_code" },
      ...(open.reference === undefined
        ? { sessionId: this.#conversation }
        : { resume: this.#conversation }),
      spawnClaudeCodeProcess: (spawn) => this.#spawn(program, environment, spawn),
    };
    this.#query = query({ prompt: this.#input, options });
    this.#finished = this.#run();
  }

  startTurn(text: string): void {
    this.#turnRunning = true;
    this.#input.push(text);
  }

  steer(): void {}

  compact(): void {}

  async setModel(): Promise<ModelSwitch> {
    return {
      outcome: "refused",
      text: "Claude Code does not switch its model through Whaleshark yet",
    };
  }

  interrupt(): void {
    if (!this.#turnRunning || this.#closed) return;
    this.#interruptAsked = true;
    this.#mapping.interruptRequested();
    this.#query.interrupt().catch((error: unknown) => {
      this.#open.log(
        `Cannot interrupt the turn of Claude Code in session ${this.#open.sessionId}: ${quote(describe(error), 200)}`,
      );
    });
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
      this.#open.log(
        `Cannot hand an answer to Claude Code in session ${this.#open.sessionId}: ${quote(describe(error), 200)}`,
      );
    }
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    let result: SwitchResult = { ok: false, error: undefined };
    if (this.#alive()) {
      try {
        result = { ok: true, response: await this.#query.setPermissionMode(claudeCodeModes[mode]) };
      } catch (error) {
        result = { ok: false, error };
      }
    }
    const outcome = switchOutcome(mode, result, this.#alive());
    if (outcome.outcome === "switched") this.#mode = mode;
    return outcome;
  }

  #alive(): boolean {
    return !this.#closed && !this.#abandoned && this.#exit === undefined;
  }

  #ask(...[toolName, input, options]: Parameters<CanUseTool>): Promise<PermissionResult> {
    const key = options.toolUseID;
    if (!this.#alive() || this.#pending.has(key) || options.signal.aborted) {
      return Promise.reject(abortError());
    }
    let described: ReturnType<typeof describeCall>;
    try {
      described = describeCall(toolName, input, options, {
        folder: this.#open.folder,
        exists: existsSync,
      });
    } catch (error) {
      this.#open.log(
        `Cannot describe a call of Claude Code in session ${this.#open.sessionId}: ${quote(describe(error), 200)}`,
      );
      return Promise.reject(toError(error));
    }
    return new Promise((resolve, reject) => {
      const withdraw = () => this.#withdrawn(key);
      options.signal.addEventListener("abort", withdraw, { once: true });
      this.#pending.set(key, {
        call: described.call,
        resolve,
        reject,
        release: () => options.signal.removeEventListener("abort", withdraw),
      });
      this.#report({ type: "request", key, details: described.details });
    });
  }

  /** Claude Code cancelled a prompt: after an interrupt the turn's end closes the request. */
  #withdrawn(key: string): void {
    const prompt = this.#pending.get(key);
    if (prompt === undefined) return;
    this.#pending.delete(key);
    prompt.reject(abortError());
    if (!this.#interruptAsked) this.#report({ type: "request-withdrawn", key });
  }

  #endPending(): void {
    const prompts = [...this.#pending.values()];
    this.#pending.clear();
    for (const prompt of prompts) {
      prompt.release();
      prompt.reject(abortError());
    }
  }

  #init(version: string, reported: unknown): string | undefined {
    this.#open.log(
      `Claude Code in session ${this.#open.sessionId} reports version ${quote(version, 40)}`,
    );
    const text = modeMismatch(this.#mode, reported);
    if (text === undefined) return undefined;
    this.#report({ type: "mode-refused", mode: this.#mode, text });
    this.#endPending();
    this.#query.interrupt().catch((error: unknown) => {
      this.#open.log(
        `Cannot interrupt the turn of Claude Code in session ${this.#open.sessionId}: ${quote(describe(error), 200)}`,
      );
    });
    return text;
  }

  #startupFailed(reason: string, text: string): void {
    if (reason !== bypassRootReason || this.#mode !== "full-access") return;
    this.#report({ type: "mode-refused", mode: "full-access", text });
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#closed = true;
    this.#endPending();
    this.#input.end();
    this.#query.close();
    this.#batch.flush();
    await this.#agent?.close();
    await this.#finished;
    this.#batch.flush();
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
      rawLog: (text) => this.#writeRaw(text),
      processes: open.processes,
      onStderr: (line) => this.#stderrLine(line),
      onOutput: (text) => this.#lines.push(text),
      onExit: (exit) => this.#processEnded(exit),
    });
    const sdkProcess = new SdkProcess(agent.stdin, () => agent.close());
    this.#agent = agent;
    this.#process = sdkProcess;
    agent.started.catch((error: unknown) => sdkProcess.failToStart(toError(error)));
    return sdkProcess;
  }

  #stderrLine(line: string): void {
    if (this.#gone || !line.startsWith(conversationGoneLine)) return;
    this.#report({ type: "conversation-gone" });
    this.#gone = true;
  }

  #processEnded(exit: ProcessExit): void {
    this.#lines.end();
    this.#batch.flush();
    this.#exit = exit;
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
      for await (const message of this.#query) {
        if (this.#abandoned) break;
        this.#reportReference(message);
        this.#mapping.message(message);
      }
    } catch (error) {
      this.#queryFailed(error);
    }
    this.#loopEnded = true;
    await this.#agent?.close();
    this.#reportExited();
  }

  /** By its first main-thread stream event or reply, Claude Code has written the user's message to its transcript. */
  #reportReference(message: SDKMessage): void {
    if (this.#referenceReported) return;
    if (message.type !== "stream_event" && message.type !== "assistant") return;
    if (message.parent_tool_use_id != null || message.session_id !== this.#conversation) return;
    this.#referenceReported = true;
    this.#report({ type: "reference", reference: this.#conversation });
  }

  #queryFailed(error: unknown): void {
    if (this.#exit !== undefined || this.#closed) return;
    const message = cutString(describe(error), maxErrorLength);
    this.#open.log(
      `Claude Code in session ${this.#open.sessionId} ended its stream: ${quote(message, 200)}`,
    );
    if (this.#turnRunning) this.#report({ type: "turn-ended", outcome: "failed", error: message });
  }

  #reportExited(): void {
    if (this.#exitReported) return;
    this.#exitReported = true;
    const exit = this.#exit ?? { code: null, signal: null };
    this.#open.report({ type: "exited", ...exit });
  }

  #report(event: AdapterEvent): void {
    if (this.#closed || this.#abandoned || this.#gone) return;
    if (event.type === "turn-ended") {
      this.#turnRunning = false;
      this.#interruptAsked = false;
      this.#endPending();
    }
    this.#open.report(event);
  }

  #drop(reason: string): void {
    if (!this.#closed && !this.#abandoned) this.#open.drop(reason);
  }

  #writeRaw(text: string): void {
    this.#batch.flush();
    this.#open.rawLog(text);
  }

  #line(line: string): void {
    if (line.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.#writeRaw(line);
      this.#drop("a line from Claude Code that is not JSON");
      return;
    }
    if (!isStreamEvent(parsed) || !this.#batch.add(line)) this.#writeRaw(line);
    const sdkProcess = this.#process;
    if (sdkProcess === undefined) return;
    if (!sdkProcess.stdout.write(`${line}\n`) && !this.#draining) {
      this.#draining = true;
      this.#agent?.pauseOutput();
      sdkProcess.stdout.once("drain", () => {
        this.#draining = false;
        this.#agent?.resumeOutput();
      });
    }
  }
}

function isStreamEvent(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "stream_event"
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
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
  startAgentProcess,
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
import { serverApp } from "./app.ts";
import { codexAuthor, CodexMapping } from "./codex-mapping.ts";
import { CodexAnswerError, CodexRpc, isFields, type Fields } from "./codex-rpc.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface CodexProgram {
  command: string;
  /** Arguments that come before the adapter's own. */
  args: readonly string[];
}

export interface CodexOptions {
  /** Finds the program, each time a process is about to start. */
  locate: (env: AgentEnvironment) => CodexProgram | undefined;
  clock?: SessionClock;
}

export const codexId = "codex";

export const notInstalledText =
  "Codex is not installed on this machine. Install it, then send the message again.";
export const unreadableVersionText =
  "Whaleshark could not read the version of Codex, so it did not start it. Check that Codex runs, then send the message again.";
export const untrustedText =
  "Codex cannot run in a project that is not trusted yet. Trust the project, then send the message again.";
export const notStartedText =
  "Codex's app server did not start. Check that Codex runs, then send the message again.";
export const unansweredText =
  "Codex did not answer, so Whaleshark ended it. Send the message again to start it again.";
export const unreadableAnswerText =
  "Codex gave an answer Whaleshark could not read, so Whaleshark ended it.";

export const missingMessage =
  "Codex is not installed on this machine. Install it, then check again.";
export const unreadableVersionMessage =
  "Whaleshark could not read the version of Codex. Check that Codex runs, then check again.";
export const signedOutMessage =
  "You are not signed in to Codex. Sign in to Codex in a terminal, then check again.";
export const unreadableStatusMessage =
  "Whaleshark could not tell whether you are signed in to Codex. Check that `codex login status` runs, then check again.";

export function outdatedMessage(found: string, minimum: string): string {
  return `Codex ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Codex, then check again.`;
}

export function tooOldText(found: string, minimum: string): string {
  return `Codex ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Codex, then send the message again.`;
}

export const initializeTimeoutMs = 10_000;
export const requestTimeoutMs = 30_000;
/** Less than the 10 seconds after which the server ends a check, so that a slow one still says what it waited for. */
export const checkTimeoutMs = 9_000;

/** Codex 0.177.1 answers `thread/resume` with this text and the id when it has no such thread. */
const threadGoneText = "no rollout found for thread id";

const fullAccess = { approvalPolicy: "never", sandbox: "danger-full-access" } as const;

/** Codex's ids are UUIDs. The pattern leaves room for another form, but not for an option. */
const threadIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const maxTurnIdLength = 256;
const maxPolicyLength = 64;

/** `codex` in the folders of the environment's `PATH`, then in `~/.local/bin`. */
export function installedCodex(env: AgentEnvironment): CodexProgram | undefined {
  const command = findProgram("codex", [
    ...pathFolders(env.PATH),
    join(homeFolder(env), ".local", "bin"),
  ]);
  return command === undefined ? undefined : { command, args: [] };
}

function homeFolder(env: AgentEnvironment): string {
  return env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
}

/**
 * The adapter of Codex, which it drives through `codex app-server` over standard input and output
 * with the user's installed program. Each adapter session is one process and one thread. Codex
 * runs in full access, and only in a trusted project.
 */
export function codexAdapter(options: CodexOptions): AgentAdapter {
  const clock = options.clock ?? systemSessionClock;
  return {
    id: codexId,
    name: codexAuthor,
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
    permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    async open(open) {
      if (!open.trusted) throw new Error(untrustedText);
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
      if (compareVersions(version, minimumVersions.codex) < 0) {
        throw new Error(tooOldText(formatVersion(version), formatVersion(minimumVersions.codex)));
      }
      open.log(
        `Starting Codex ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
      );
      return CodexSession.start(open, program, clock);
    },
    async check({ env, signal }) {
      const program = options.locate(env);
      if (program === undefined) {
        return { state: "missing", version: null, message: missingMessage };
      }
      const run = { command: program.command, env, cwd: homeFolder(env), clock, signal };
      const deadline = clock.now() + checkTimeoutMs;
      const version = await readProgramVersion({
        ...run,
        args: program.args,
        timeoutMs: checkTimeoutMs,
      });
      if (version === undefined) {
        return { state: "unknown", version: null, message: unreadableVersionMessage };
      }
      const found = formatVersion(version);
      if (compareVersions(version, minimumVersions.codex) < 0) {
        const minimum = formatVersion(minimumVersions.codex);
        return { state: "outdated", version: found, message: outdatedMessage(found, minimum) };
      }
      const status = await runProgram({
        ...run,
        args: [...program.args, "login", "status"],
        timeoutMs: Math.max(0, deadline - clock.now()),
      });
      if (status === undefined || status.code === null) {
        return { state: "unknown", version: found, message: unreadableStatusMessage };
      }
      return status.code === 0
        ? { state: "ready", version: found }
        : { state: "signed-out", version: found, message: signedOutMessage };
    },
  };
}

interface Turn {
  /** Undefined until Codex has answered `turn/start`. */
  id: string | undefined;
  interrupt: "none" | "asked" | "sent";
}

class CodexSession implements AdapterSession {
  #open: AdapterOpenOptions;
  #rpc: CodexRpc;
  #mapping: CodexMapping;
  #agent: AgentProcess | undefined;
  #thread: string | undefined;
  #initialized = false;
  #turn: Turn | undefined;
  /** Why the adapter ends the process: the failure of the turn that runs when it has ended. */
  #failure: string | undefined;
  #over = false;

  static async start(
    open: AdapterOpenOptions,
    program: CodexProgram,
    clock: SessionClock,
  ): Promise<CodexSession> {
    const session = new CodexSession(open, clock);
    session.#agent = await startAgentProcess({
      command: program.command,
      args: [...program.args, "app-server", "--listen", "stdio://"],
      env: open.env,
      folder: open.folder,
      sessionId: open.sessionId,
      log: open.log,
      rawLog: open.rawLog,
      processes: open.processes,
      onOutput: (text) => session.#rpc.push(text),
      onExit: (exit) => session.#exited(exit),
    });
    return session;
  }

  private constructor(open: AdapterOpenOptions, clock: SessionClock) {
    this.#open = open;
    const drop = (reason: string) => {
      if (!this.#over) open.drop(reason);
    };
    this.#mapping = new CodexMapping({
      report: (event) => {
        if (this.#failure === undefined) this.#report(event);
      },
      drop,
    });
    this.#rpc = new CodexRpc({
      write: (text) => this.#agent?.write(text),
      unreadBytes: () => this.#agent?.stdin.writableLength ?? 0,
      onNotification: (method, params) => this.#mapping.notification(method, params),
      drop,
      rawLog: open.rawLog,
      clock,
    });
  }

  startTurn(text: string): void {
    const turn: Turn = { id: undefined, interrupt: "none" };
    this.#turn = turn;
    this.#run(turn, text).catch((error: unknown) => {
      if (this.#turn === turn) this.#giveUp(this.#failureOf(error));
    });
  }

  steer(): void {}

  compact(): void {}

  answer(): void {}

  interrupt(): void {
    const turn = this.#turn;
    if (turn === undefined || turn.interrupt !== "none") return;
    turn.interrupt = "asked";
    this.#sendInterrupt(turn);
  }

  async setMode(): Promise<ModeSwitch> {
    return this.#over || this.#failure !== undefined
      ? { outcome: "failed", text: "Codex ended before it switched its mode" }
      : { outcome: "switched" };
  }

  async setModel(): Promise<ModelSwitch> {
    return {
      outcome: "refused",
      text: "Codex does not switch its model through Whaleshark yet",
    };
  }

  async close(): Promise<void> {
    this.#over = true;
    this.#turn = undefined;
    this.#rpc.end();
    await this.#agent?.close();
  }

  async #run(turn: Turn, text: string): Promise<void> {
    this.#thread ??= await this.#openThread();
    if (this.#turn !== turn || this.#thread === undefined) return;
    if (turn.interrupt !== "none") {
      return this.#report({ type: "turn-ended", outcome: "interrupted" });
    }
    this.#mapping.turnStarting();
    let result: unknown;
    try {
      result = await this.#request("turn/start", {
        threadId: this.#thread,
        input: [{ type: "text", text, text_elements: [] }],
      });
    } catch (error) {
      if (this.#turn !== turn || !(error instanceof CodexAnswerError)) throw error;
      this.#mapping.turnRefused();
      return this.#report({ type: "turn-ended", outcome: "failed", error: error.message });
    }
    if (this.#turn !== turn) return;
    const started = isFields(result) && isFields(result.turn) ? result.turn.id : undefined;
    if (typeof started !== "string" || started === "" || started.length > maxTurnIdLength) {
      return this.#giveUp(unreadableAnswerText);
    }
    turn.id = started;
    this.#mapping.turnStarted(started);
    this.#sendInterrupt(turn);
  }

  /** Gives undefined when no turn can run, once it has reported why or begun to end the process. */
  async #openThread(): Promise<string | undefined> {
    await this.#rpc.request(
      "initialize",
      {
        clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
        capabilities: null,
      },
      initializeTimeoutMs,
    );
    this.#initialized = true;
    this.#rpc.notify("initialized");
    const { reference } = this.#open;
    let result: unknown;
    try {
      result =
        reference === undefined
          ? await this.#request("thread/start", fullAccess)
          : await this.#request("thread/resume", {
              threadId: reference,
              ...fullAccess,
              excludeTurns: true,
            });
    } catch (error) {
      if (reference === undefined || !isThreadGone(error)) throw error;
      this.#report({ type: "conversation-gone" });
      this.#turn = undefined;
      return undefined;
    }
    const thread = threadIdOf(result);
    if (thread === undefined || (reference !== undefined && thread !== reference)) {
      this.#giveUp(unreadableAnswerText);
      return undefined;
    }
    const otherAccess = accessMismatch(result as Fields);
    if (otherAccess !== undefined) {
      this.#report({ type: "mode-refused", mode: "full-access", text: otherAccess });
      this.#giveUp(otherAccess);
      return undefined;
    }
    this.#mapping.threadOpened(thread, (result as Fields).model);
    this.#report({ type: "reference", reference: thread });
    return thread;
  }

  #request(method: string, params: Fields): Promise<unknown> {
    return this.#rpc.request(method, params, requestTimeoutMs);
  }

  #sendInterrupt(turn: Turn): void {
    if (turn.interrupt !== "asked" || turn.id === undefined || this.#thread === undefined) return;
    turn.interrupt = "sent";
    this.#request("turn/interrupt", { threadId: this.#thread, turnId: turn.id }).catch(
      (error: unknown) => {
        if (this.#turn === turn) this.#giveUp(this.#failureOf(error));
      },
    );
  }

  #failureOf(error: unknown): string {
    if (error instanceof CodexAnswerError) return error.message;
    return this.#initialized ? unansweredText : notStartedText;
  }

  /** Ends the process. The running turn fails with the text once the process has ended. */
  #giveUp(text: string): void {
    if (this.#over || this.#failure !== undefined) return;
    this.#failure = text;
    void this.#agent?.close();
  }

  #exited(exit: ProcessExit): void {
    this.#rpc.end();
    const failure = this.#failure ?? (this.#initialized ? undefined : notStartedText);
    if (this.#turn !== undefined && failure !== undefined) {
      this.#report({ type: "turn-ended", outcome: "failed", error: failure });
    }
    this.#report({ type: "exited", ...exit });
    this.#over = true;
    this.#turn = undefined;
  }

  #report(event: AdapterEvent): void {
    if (this.#over) return;
    if (event.type === "turn-ended") this.#turn = undefined;
    this.#open.report(event);
  }
}

function isThreadGone(error: unknown): boolean {
  return error instanceof CodexAnswerError && error.message.startsWith(threadGoneText);
}

function threadIdOf(result: unknown): string | undefined {
  const id = isFields(result) && isFields(result.thread) ? result.thread.id : undefined;
  return typeof id === "string" && threadIdPattern.test(id) ? id : undefined;
}

/** Why a thread Codex opened does not run in full access, or undefined when it does. */
function accessMismatch(thread: Fields): string | undefined {
  const policy = thread.approvalPolicy;
  const sandbox = isFields(thread.sandbox) ? thread.sandbox.type : undefined;
  if (policy === fullAccess.approvalPolicy && sandbox === "dangerFullAccess") return undefined;
  return `Codex would not run in full access, but with the approval policy ${named(policy)} and the sandbox ${named(sandbox)}, so Whaleshark sent it nothing.`;
}

function named(value: unknown): string {
  if (isFields(value)) return named(Object.keys(value)[0]);
  return typeof value === "string" && value.length <= maxPolicyLength ? `"${value}"` : "unknown";
}

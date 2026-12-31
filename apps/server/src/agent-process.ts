import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { basename } from "node:path";
import type { Duplex, Writable } from "node:stream";
import type { AgentEnvironment } from "./agent-environment.ts";
import { agentVariable, programsOf, signalPrograms } from "./agent-programs.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { handoverOpening } from "./handover.ts";
import { isSystemError, osReason } from "./exit.ts";
import { programs } from "./program.ts";
import { LineSplitter } from "./line-splitter.ts";
import { genAi } from "./record/genai.ts";
import { known, record, type Span } from "./record/index.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export { LineSplitter };

/** How long a closed agent has after `SIGTERM` before its process group gets `SIGKILL`. */
export const killGraceMs = 2000;

/** How long the programs that a failed agent left have after `SIGTERM` before they get `SIGKILL`. */
const programGraceMs = 1000;

const maxStderrLine = 64 * 1024;

/** How an agent's process ended: its exit code, or the signal that ended it. */
export interface ProcessExit {
  code: number | null;
  signal: string | null;
}

/** Words for an exit, such as "exit code 1" or "signal SIGKILL". */
export function describeExit(exit: ProcessExit): string {
  if (exit.code !== null) return `exit code ${exit.code}`;
  return exit.signal === null ? "no exit code" : `signal ${exit.signal}`;
}

/** Sends `SIGKILL` to the process group of a detached child. It does nothing when none is left. */
export function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
}

export interface AgentProcessOptions {
  command: string;
  args: readonly string[];
  env: AgentEnvironment;
  /** The session's folder, where the process runs. */
  folder: string;
  sessionId: string;
  log: (line: string) => void;
  rawLog: (text: string) => void;
  processes: AgentProcessRecorder;
  /** Clock for kill grace waits. Defaults to real time. */
  clock?: SessionClock;
  extraPipe?: boolean;
  onStderr?: (line: string) => void;
  /** Each piece of text the process writes to stdout, in order, decoded as UTF-8. */
  onOutput: (text: string) => void;
  onOutputEnd?: () => void;
  /** Called once, when the process has ended and its output has been read. */
  onExit: (exit: ProcessExit) => void;
}

/** Throws an error with a message for people when the folder is not one that can be worked in. */
export function checkFolder(folder: string): void {
  try {
    if (!statSync(folder).isDirectory()) throw new Error("it is not a folder");
  } catch (error) {
    throw new Error(`Cannot start the agent in ${folder}: ${osReason(error)}`, { cause: error });
  }
}

/**
 * Starts an agent in the session's folder with the supplied environment and pipes for
 * its input and output. On Unix it has its own process group. Standard error goes to the raw log.
 * It rejects with a message for people when the process cannot be started.
 */
export async function startAgentProcess(options: AgentProcessOptions): Promise<AgentProcess> {
  checkFolder(options.folder);
  const agent = spawnAgentProcess(options);
  await agent.started;
  return agent;
}

/**
 * Starts the process without waiting, and without checking the folder, which `checkFolder`
 * does. An invalid Windows command throws before spawn. A spawn failure rejects `started`
 * without calling `onExit`.
 */
export function spawnAgentProcess(
  options: AgentProcessOptions,
  system = programs,
  startChild: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcess = spawn,
): AgentProcess {
  const mark = randomUUID();
  const env = system.environment(options.env, { [agentVariable]: mark });
  const start = system.start(options.command, options.args, env);
  const child = startChild(start.command, start.args, {
    cwd: options.folder,
    detached: true,
    env,
    ...start.options,
    shell: false,
    stdio: options.extraPipe ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
  return new AgentProcess(child, options, mark);
}

export type AgentWriteCallback = (result: "written" | "skipped" | "failed") => void;

export class AgentProcess {
  /** When requested, a duplex channel to file descriptor 3 of the child. */
  readonly extraPipe?: Duplex;
  /** The process's id, or undefined when it could not be started. */
  readonly pid: number | undefined;
  /** Resolves once the process runs, and rejects with a message for people when it cannot start. */
  readonly started: Promise<void>;
  #child: ChildProcess;
  #options: AgentProcessOptions;
  #clock: SessionClock;
  #ended: Promise<void>;
  #hasEnded = false;
  #closing: Promise<void> | undefined;
  readonly #mark: string | undefined;
  #failed = false;

  constructor(child: ChildProcess, options: AgentProcessOptions, mark?: string) {
    this.#mark = mark;
    this.#child = child;
    this.#clock = options.clock ?? systemSessionClock;
    if (options.extraPipe) {
      this.extraPipe = child.stdio[3] as Duplex;
      this.extraPipe.on("error", () => {});
      child.once("exit", () => this.extraPipe?.destroy());
      child.once("error", () => this.extraPipe?.destroy());
    }
    this.#options = options;
    this.pid = child.pid;
    const { log, sessionId } = options;
    const agent = record.inherited(genAi.agent);
    let spawned = false;
    let life: Span | undefined;
    this.started = new Promise<void>((resolve, reject) => {
      child.once("spawn", () => {
        try {
          options.processes.add(this.pid as number, mark);
        } catch (error) {
          killProcessGroup(this.pid as number);
          reject(
            new Error(
              `Cannot start the agent ${basename(options.command)}: its process cannot be recorded: ${osReason(error)}`,
            ),
          );
          return;
        }
        spawned = true;
        life = record.start(
          "agent_process",
          {
            [genAi.agent]: agent,
            [genAi.conversation]: sessionId,
            "process.pid": this.pid,
          },
          { root: true },
        );
        log(`Started the agent process ${this.pid} for session ${sessionId}`);
        resolve();
      });
      // After `spawn`, Node reports a failed kill as `error`, and the process keeps running.
      child.on("error", (error) => {
        if (spawned) {
          log(`The agent process ${this.pid} of session ${sessionId} reported: ${osReason(error)}`);
        } else {
          reject(
            new Error(`Cannot start the agent ${basename(options.command)}: ${osReason(error)}`),
          );
        }
      });
    });
    this.started.catch(() => {});
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8").on("data", (text: string) => options.onOutput(text));
    if (options.onOutputEnd) child.stdout?.once("end", options.onOutputEnd);
    let echoingPrompt = false;
    const stderr = new LineSplitter(
      maxStderrLine,
      (line) => {
        if (line.includes(handoverOpening)) echoingPrompt = true;
        if (echoingPrompt) return;
        options.rawLog(`stderr: ${line}`);
        options.onStderr?.(line);
      },
      () => options.rawLog("stderr: (a line over 64 KiB was left out)"),
    );
    child.stderr?.setEncoding("utf8").on("data", (text: string) => stderr.push(text));
    let destroyTimer: unknown;
    child.once("exit", (code, signal) => {
      if (signal !== null || (!this.#closing && code !== 0)) this.#failed = true;
      void this.close();
      destroyTimer = this.#clock.setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, killGraceMs);
      if (typeof (destroyTimer as NodeJS.Timeout | undefined)?.unref === "function") {
        (destroyTimer as NodeJS.Timeout).unref();
      }
    });
    this.#ended = new Promise((resolve) => {
      child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
        this.#clock.clearTimeout(destroyTimer);
        stderr.end();
        this.#hasEnded = true;
        if (spawned) {
          options.processes.remove(this.pid as number);
          const exit = { code, signal };
          life?.end({
            "process.exit.code": code ?? undefined,
            "process.exit.signal": known("process.exit.signal", signal),
          });
          log(
            `The agent process ${this.pid} of session ${sessionId} ended with ${describeExit(exit)}`,
          );
          options.onExit(exit);
        }
        resolve();
      });
    });
  }

  /** Whether the process has ended, which `onExit` may tell later: its output is read first. */
  get exited(): boolean {
    return this.#child.exitCode !== null || this.#child.signalCode !== null;
  }

  /** The process's input. The caller that writes to it directly also ends it. */
  get stdin(): Writable {
    return this.#child.stdin as Writable;
  }

  /**
   * Holds back what the process writes until `resumeOutput`, so that a slow reader sets the pace.
   * Once the process has ended, Node reads what it left in its pipes whatever is held back.
   */
  pauseOutput(): void {
    this.#child.stdout?.pause();
  }

  resumeOutput(): void {
    this.#child.stdout?.resume();
  }

  /** Reports a skipped write if the process has ended or its input is closed. */
  write(text: string, written?: AgentWriteCallback, beforeWrite?: () => void): void {
    const stdin = this.#child.stdin;
    if (this.#hasEnded || !stdin || stdin.destroyed || stdin.writableEnded)
      return written?.("skipped");
    beforeWrite?.();
    stdin.write(text, written && ((error) => written(error ? "failed" : "written")));
  }

  /**
   * Ends the process group: `SIGTERM`, then `SIGKILL` after 2 seconds to whatever of the group is
   * left. It can be called any number of times, never fails, and resolves once the process ended.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    if (this.pid === undefined) return;
    this.extraPipe?.destroy();
    this.#signalGroup("SIGTERM");
    this.#child.stdin?.end();
    const deadline = this.#clock.now() + killGraceMs;
    await this.#waitForClose(killGraceMs);
    while (this.#groupAlive() && this.#clock.now() < deadline) {
      await this.#wait(Math.min(50, Math.max(1, deadline - this.#clock.now())));
    }
    if (this.#groupAlive()) {
      this.#options.log(
        `The agent process group ${this.pid} of session ${this.#options.sessionId} did not end within ${killGraceMs / 1000} seconds of SIGTERM, so it gets SIGKILL`,
      );
      this.#signalGroup("SIGKILL");
      this.#failed = true;
    }
    if (this.#failed) await this.#endPrograms();
    await this.#ended;
  }

  /** An agent that ends as it should also ends its commands. One that failed could not. */
  async #endPrograms(): Promise<void> {
    if (this.#mark === undefined) return;
    const marks = new Set([this.#mark]);
    const left = () => programsOf(marks).filter(({ group }) => group !== this.pid);
    let programs = left();
    if (programs.length === 0) return;
    this.#options.log(
      `The agent process ${this.pid} of session ${this.#options.sessionId} left programs running (${programs.length}), so they are ended`,
    );
    signalPrograms(programs, "SIGTERM");
    const deadline = this.#clock.now() + programGraceMs;
    while ((programs = left()).length > 0 && this.#clock.now() < deadline) await this.#wait(50);
    signalPrograms(programs, "SIGKILL");
  }

  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.#clock.setTimeout(resolve, ms);
    });
  }

  async #waitForClose(ms: number): Promise<void> {
    let timer: unknown;
    try {
      await Promise.race([
        this.#ended,
        new Promise<void>((resolve) => {
          timer = this.#clock.setTimeout(resolve, ms);
        }),
      ]);
    } finally {
      this.#clock.clearTimeout(timer);
    }
  }

  #signalGroup(signal: NodeJS.Signals): void {
    if (this.pid === undefined) return;
    try {
      process.kill(-this.pid, signal);
    } catch (error) {
      if (isSystemError(error) && error.code === "ESRCH") return;
      this.#options.log(
        `Cannot send ${signal} to the agent process group ${this.pid}: ${osReason(error)}`,
      );
    }
  }

  #groupAlive(): boolean {
    if (this.pid === undefined) return false;
    try {
      process.kill(-this.pid, 0);
      return true;
    } catch (error) {
      return !(isSystemError(error) && error.code === "ESRCH");
    }
  }
}

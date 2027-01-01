import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { basename } from "node:path";
import type { Duplex, Writable } from "node:stream";
import type { AgentEnvironment } from "./agent-environment.ts";
import { agentVariable, programsOf, signalPrograms } from "./agent-programs.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { handoverOpening } from "./handover.ts";
import { osReason } from "./exit.ts";
import { killGraceMs, ProgramTree, startTree } from "./program-tree.ts";
import { programs } from "./program.ts";
import { LineSplitter } from "./line-splitter.ts";
import { genAi } from "./record/genai.ts";
import { known, record, type Span } from "./record/index.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export { LineSplitter, killGraceMs };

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
  controlPipe?: boolean;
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
export async function startAgentProcess(
  options: AgentProcessOptions,
  system = programs,
): Promise<AgentProcess> {
  checkFolder(options.folder);
  const agent = spawnAgentProcess(options, system);
  await agent.started;
  return agent;
}

/** Starts without checking the folder. A launch failure rejects started without calling onExit. */
export function spawnAgentProcess(options: AgentProcessOptions, system = programs): AgentProcess {
  const mark = system.windows ? undefined : randomUUID();
  const env = system.environment(options.env, mark ? { [agentVariable]: mark } : {});
  let tree: ProgramTree;
  try {
    const start = system.start(options.command, options.args, env, options.folder);
    tree = startTree(
      system,
      start,
      {
        cwd: options.folder,
        detached: true,
        env,
        shell: false,
        stdio: options.controlPipe
          ? ["pipe", "pipe", "pipe", options.extraPipe ? "pipe" : "ignore", "pipe"]
          : options.extraPipe
            ? ["pipe", "pipe", "pipe", "pipe"]
            : ["pipe", "pipe", "pipe"],
      },
      { clock: options.clock, log: options.log, onExit: "stop" },
    );
  } catch (error) {
    if (!system.windows) throw error;
    const child = Object.assign(new EventEmitter(), {
      stdin: null,
      stdout: null,
      stderr: null,
      stdio: [],
      exitCode: null,
      signalCode: null,
    });
    queueMicrotask(() => {
      child.emit("error", error);
      child.emit("close", null, null);
    });
    return new AgentProcess(new ProgramTree(child), options);
  }
  return new AgentProcess(tree, options, mark);
}

export type AgentWriteCallback = (result: "written" | "skipped" | "failed") => void;

export class AgentProcess {
  /** When requested, a duplex channel to file descriptor 3 of the child. */
  readonly extraPipe?: Duplex;
  readonly controlPipe?: Duplex;
  /** The process's id, or undefined when it could not be started. */
  readonly pid: number | undefined;
  /** Resolves once the process runs, and rejects with a message for people when it cannot start. */
  readonly started: Promise<void>;
  #tree: ProgramTree;
  #child: ProgramTree["child"];
  #options: AgentProcessOptions;
  #clock: SessionClock;
  #ended: Promise<void>;
  #hasEnded = false;
  #closing: Promise<void> | undefined;
  readonly #mark: string | undefined;
  #failed = false;

  constructor(started: ChildProcess | ProgramTree, options: AgentProcessOptions, mark?: string) {
    this.#tree =
      started instanceof ProgramTree ? started : new ProgramTree(started, {}, { log: options.log });
    const child = this.#tree.child;
    this.#mark = mark;
    this.#child = child;
    this.#clock = options.clock ?? systemSessionClock;
    if (options.extraPipe && child.stdio?.[3]) {
      this.extraPipe = child.stdio[3] as Duplex;
      this.extraPipe.on("error", () => {});
      child.once("exit", () => this.extraPipe?.destroy());
      child.once("error", () => this.extraPipe?.destroy());
    }
    if (options.controlPipe && child.stdio?.[4]) {
      this.controlPipe = child.stdio[4] as Duplex;
      this.controlPipe.on("error", () => this.controlPipe?.destroy());
      child.once("exit", () => this.controlPipe?.destroy());
      child.once("error", () => this.controlPipe?.destroy());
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
          if (this.#tree.windows || options.processes.needsTree)
            options.processes.add(this.pid as number, mark, this.#tree);
          else options.processes.add(this.pid as number, mark);
        } catch (error) {
          this.#tree.force();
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
            new Error(`Cannot start the agent ${basename(options.command)}: ${osReason(error)}`, {
              cause: error,
            }),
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
      if (this.#tree.windows) {
        this.resumeOutput();
        return;
      }
      destroyTimer = this.#clock.setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, killGraceMs);
      if (typeof (destroyTimer as NodeJS.Timeout | undefined)?.unref === "function") {
        (destroyTimer as NodeJS.Timeout).unref();
      }
    });
    this.#ended = new Promise((resolve) => {
      const report = (code: number | null, signal: NodeJS.Signals | null) => {
        this.#clock.clearTimeout(destroyTimer);
        stderr.end();
        this.#hasEnded = true;
        if (spawned) {
          if (this.#tree.windows) options.processes.remove(this.pid as number, this.#tree);
          else options.processes.remove(this.pid as number);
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
      };
      child.once("close", (code, signal) => {
        if (this.#tree.windows) void this.#tree.stop().then(() => report(code, signal));
        else report(code, signal);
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
   * Requests shutdown and forces the remaining tree to end after two seconds.
   * Repeated calls share the same completion, after output has drained.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    if (this.pid === undefined) return;
    this.extraPipe?.destroy();
    this.controlPipe?.destroy();
    if (this.#tree.windows) {
      await this.#tree.stop();
      await this.#ended;
      return;
    }
    this.#tree.requestStop();
    const deadline = this.#clock.now() + killGraceMs;
    await this.#waitForClose(killGraceMs);
    while (this.#tree.alive() && this.#clock.now() < deadline) {
      await this.#wait(Math.min(50, Math.max(1, deadline - this.#clock.now())));
    }
    if (this.#tree.alive()) {
      this.#options.log(
        `The agent process group ${this.pid} of session ${this.#options.sessionId} did not end within ${killGraceMs / 1000} seconds of SIGTERM, so it gets SIGKILL`,
      );
      this.force();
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

  force(): void {
    this.#tree.force();
  }
}

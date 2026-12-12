import { spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { basename } from "node:path";
import type { Duplex, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { handoverOpening } from "./handover.ts";
import { isSystemError, osReason } from "./exit.ts";

/** How long a closed agent has after `SIGTERM` before its process group gets `SIGKILL`. */
export const killGraceMs = 2000;

/** The longest stderr line the raw log takes whole. A longer one is noted, not written. */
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
  /** The program, run without a shell. */
  command: string;
  args: readonly string[];
  env: AgentEnvironment;
  /** The session's folder, where the process runs. */
  folder: string;
  sessionId: string;
  log: (line: string) => void;
  rawLog: (text: string) => void;
  processes: AgentProcessRecorder;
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
 * Starts an agent's process the way the server runs every agent: without a shell, in the
 * session's folder, in a process group of its own, with the environment it is given and pipes for
 * its input and output. What it writes to stderr goes to the raw log. It rejects with a message
 * for people when the process cannot be started.
 */
export async function startAgentProcess(options: AgentProcessOptions): Promise<AgentProcess> {
  checkFolder(options.folder);
  const agent = spawnAgentProcess(options);
  await agent.started;
  return agent;
}

/**
 * Starts the process without waiting, and without checking the folder, which `checkFolder`
 * does. A process that cannot be started only rejects `started`: `onExit` is not called.
 */
export function spawnAgentProcess(options: AgentProcessOptions): AgentProcess {
  const child = spawn(options.command, options.args, {
    cwd: options.folder,
    detached: true,
    env: options.env,
    shell: false,
    stdio: options.extraPipe ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
  return new AgentProcess(child, options);
}

export class AgentProcess {
  /** When requested, a duplex channel to file descriptor 3 of the child. */
  readonly extraPipe?: Duplex;
  /** The process's id, or undefined when it could not be started. */
  readonly pid: number | undefined;
  /** Resolves once the process runs, and rejects with a message for people when it cannot start. */
  readonly started: Promise<void>;
  #child: ChildProcess;
  #options: AgentProcessOptions;
  #ended: Promise<void>;
  #hasEnded = false;
  #closing: Promise<void> | undefined;

  constructor(child: ChildProcess, options: AgentProcessOptions) {
    this.#child = child;
    if (options.extraPipe) {
      this.extraPipe = child.stdio[3] as Duplex;
      this.extraPipe.on("error", () => {});
      child.once("exit", () => this.extraPipe?.destroy());
      child.once("error", () => this.extraPipe?.destroy());
    }
    this.#options = options;
    this.pid = child.pid;
    const { log, sessionId } = options;
    let spawned = false;
    this.started = new Promise<void>((resolve, reject) => {
      child.once("spawn", () => {
        try {
          options.processes.add(this.pid as number);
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
    child.once("exit", () => {
      // When the process exits on its own, what is left of its group ends the way a close ends
      // it, so that nothing the agent started keeps running.
      void this.close();
      // A process the agent started and that kept the pipes open must not hold back the report.
      setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, killGraceMs).unref();
    });
    this.#ended = new Promise((resolve) => {
      child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
        stderr.end();
        this.#hasEnded = true;
        if (spawned) {
          options.processes.remove(this.pid as number);
          const exit = { code, signal };
          log(
            `The agent process ${this.pid} of session ${sessionId} ended with ${describeExit(exit)}`,
          );
          options.onExit(exit);
        }
        resolve();
      });
    });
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

  /** Writes text to the process's input. Nothing happens once it has ended. */
  write(text: string, written?: () => void): void {
    const stdin = this.#child.stdin;
    if (this.#hasEnded || !stdin || stdin.destroyed || stdin.writableEnded) return written?.();
    stdin.write(text, written);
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
    const deadline = Date.now() + killGraceMs;
    await Promise.race([this.#ended, sleep(killGraceMs)]);
    while (this.#groupAlive() && Date.now() < deadline) await sleep(50);
    if (this.#groupAlive()) {
      this.#options.log(
        `The agent process group ${this.pid} of session ${this.#options.sessionId} did not end within ${killGraceMs / 1000} seconds of SIGTERM, so it gets SIGKILL`,
      );
      this.#signalGroup("SIGKILL");
    }
    await this.#ended;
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

/**
 * Splits text into lines at line feeds. A line longer than `max`, in code units unless `measure`
 * says otherwise, is left out whole, and `onOverflow` is called once for it, so that what it holds
 * stays bounded.
 */
export class LineSplitter {
  #max: number;
  #onLine: (line: string) => void;
  #onOverflow: () => void;
  #measure: (piece: string) => number;
  #pieces: string[] = [];
  #length = 0;
  #skipping = false;

  constructor(
    max: number,
    onLine: (line: string) => void,
    onOverflow: () => void,
    measure = (piece: string) => piece.length,
  ) {
    this.#measure = measure;
    this.#max = max;
    this.#onLine = onLine;
    this.#onOverflow = onOverflow;
  }

  push(text: string): void {
    let start = 0;
    for (;;) {
      const end = text.indexOf("\n", start);
      if (end === -1) {
        this.#append(text.slice(start));
        return;
      }
      this.#append(text.slice(start, end));
      if (this.#skipping) this.#skipping = false;
      else this.#onLine(this.#take());
      start = end + 1;
    }
  }

  /** Gives the last line, if the text did not end with a line feed. */
  end(): void {
    if (!this.#skipping && this.#length > 0) this.#onLine(this.#take());
    this.#skipping = false;
  }

  #append(piece: string): void {
    if (this.#skipping || piece === "") return;
    const length = this.#measure(piece);
    if (this.#length + length > this.#max) {
      this.#take();
      this.#skipping = true;
      this.#onOverflow();
      return;
    }
    this.#pieces.push(piece);
    this.#length += length;
  }

  #take(): string {
    const line = this.#pieces.join("");
    this.#pieces = [];
    this.#length = 0;
    return line;
  }
}

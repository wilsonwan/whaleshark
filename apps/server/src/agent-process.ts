import { spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentEnvironment } from "./agent-environment.ts";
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
  /** The environment the process starts with. */
  env: AgentEnvironment;
  /** The session's folder, where the process runs. */
  folder: string;
  sessionId: string;
  log: (line: string) => void;
  rawLog: (text: string) => void;
  /** Each piece of text the process writes to stdout, in order, decoded as UTF-8. */
  onOutput: (text: string) => void;
  /** Called once, when the process has ended and its output has been read. */
  onExit: (exit: ProcessExit) => void;
}

/**
 * Starts an agent's process the way the server runs every agent: without a shell, in the
 * session's folder, in a process group of its own, with the environment it is given and pipes for
 * its input and output. What it writes to stderr goes to the raw log. It rejects with a message
 * for people when the process cannot be started.
 */
export async function startAgentProcess(options: AgentProcessOptions): Promise<AgentProcess> {
  const { folder, command } = options;
  try {
    if (!statSync(folder).isDirectory()) throw new Error("it is not a folder");
  } catch (error) {
    throw new Error(`Cannot start the agent in ${folder}: ${osReason(error)}`, { cause: error });
  }
  const child = spawn(command, options.args, {
    cwd: folder,
    detached: true,
    env: options.env,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error) => {
      child.off("spawn", started);
      reject(new Error(`Cannot start the agent ${basename(command)}: ${osReason(error)}`));
    };
    const started = () => {
      child.off("error", failed);
      resolve();
    };
    child.once("error", failed);
    child.once("spawn", started);
  });
  return new AgentProcess(child, options);
}

/** A running agent's process, from the moment it started. */
export class AgentProcess {
  readonly pid: number;
  #child: ChildProcess;
  #options: AgentProcessOptions;
  #ended: Promise<void>;
  #hasEnded = false;
  #closing: Promise<void> | undefined;

  constructor(child: ChildProcess, options: AgentProcessOptions) {
    this.#child = child;
    this.#options = options;
    this.pid = child.pid as number;
    const { log, sessionId } = options;
    log(`Started the agent process ${this.pid} for session ${sessionId}`);
    // An error after the start, such as a failed signal, ends nothing.
    child.on("error", (error) => {
      log(`The agent process ${this.pid} of session ${sessionId} reported: ${osReason(error)}`);
    });
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8").on("data", (text: string) => options.onOutput(text));
    const stderr = new LineSplitter(
      maxStderrLine,
      (line) => options.rawLog(`stderr: ${line}`),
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
        const exit = { code, signal };
        log(
          `The agent process ${this.pid} of session ${sessionId} ended with ${describeExit(exit)}`,
        );
        options.onExit(exit);
        resolve();
      });
    });
  }

  /** Writes text to the process's input. Nothing happens once it has ended. */
  write(text: string): void {
    const stdin = this.#child.stdin;
    if (this.#hasEnded || !stdin || stdin.destroyed || stdin.writableEnded) return;
    stdin.write(text);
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
    try {
      process.kill(-this.pid, 0);
      return true;
    } catch (error) {
      return !(isSystemError(error) && error.code === "ESRCH");
    }
  }
}

/**
 * Splits text into lines at line feeds. A line longer than `max` code units is left out whole,
 * and `onOverflow` is called once for it, so that what it holds stays bounded.
 */
export class LineSplitter {
  #max: number;
  #onLine: (line: string) => void;
  #onOverflow: () => void;
  #pieces: string[] = [];
  #length = 0;
  #skipping = false;

  constructor(max: number, onLine: (line: string) => void, onOverflow: () => void) {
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
    if (this.#length + piece.length > this.#max) {
      this.#take();
      this.#skipping = true;
      this.#onOverflow();
      return;
    }
    this.#pieces.push(piece);
    this.#length += piece.length;
  }

  #take(): string {
    const line = this.#pieces.join("");
    this.#pieces = [];
    this.#length = 0;
    return line;
  }
}

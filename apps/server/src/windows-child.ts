import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Duplex } from "node:stream";
import type { SessionClock } from "./timeline.ts";

type Pipe = Duplex & { connecting?: boolean };

interface Suspended {
  pid: number;
  process: bigint;
  thread: bigint;
  pipes: (Pipe | null)[];
}

export interface WindowsCalls {
  createJob(): bigint;
  killOnClose(job: bigint): void;
  suspend(
    command: string,
    args: readonly string[],
    options: SpawnOptions,
    jobs: readonly [bigint, bigint],
  ): Suspended;
  resume(thread: bigint): void;
  exitCode(process: bigint): number | undefined;
  /** Undefined asks for a larger buffer. */
  query(job: bigint, capacity: number): number[] | undefined;
  /** Undefined if the process has exited or the PID now belongs to another job. */
  memberStart(job: bigint, pid: number): bigint | undefined;
  terminate(job: bigint): void;
  close(handle: bigint): void;
}

export class WindowsChild extends EventEmitter {
  readonly pid: number;
  readonly stdin: Pipe | null;
  readonly stdout: Pipe | null;
  readonly stderr: Pipe | null;
  readonly stdio: (Pipe | null)[];
  exitCode: number | null = null;
  readonly signalCode = null;
  readonly #calls: WindowsCalls;
  readonly #clock: SessionClock;
  readonly #graceMs: number;
  #process?: bigint;
  #thread?: bigint;
  #connectTimer?: unknown;
  #poll?: unknown;
  #deadline?: unknown;
  #closed = false;
  #started = false;

  constructor(calls: WindowsCalls, child: Suspended, clock: SessionClock, graceMs: number) {
    super();
    this.#calls = calls;
    this.#clock = clock;
    this.#graceMs = graceMs;
    this.#process = child.process;
    this.#thread = child.thread;
    this.pid = child.pid;
    this.stdio = child.pipes;
    [this.stdin, this.stdout, this.stderr] = this.stdio;
    for (const pipe of this.stdio) {
      pipe?.on("error", (error: NodeJS.ErrnoException) => {
        if (!this.#started)
          this.#fail(
            new Error(
              "Connecting a Windows program pipe failed: " + (error.code ?? "unknown error"),
            ),
          );
      });
      pipe?.once("close", () => this.#drained());
      if (pipe?.connecting) pipe.once("connect", () => this.#start());
    }
    if (this.stdio.some((pipe) => pipe?.connecting)) {
      this.#connectTimer = clock.setTimeout(
        () => this.#fail(new Error("Connecting a Windows program pipe timed out.")),
        graceMs,
      );
    }
    this.stdin?.once("finish", () => this.stdin?.destroy());
    queueMicrotask(() => this.#start());
  }

  #start() {
    if (!this.#thread) return;
    if (this.#deadline !== undefined) {
      this.#fail(new Error("The program was stopped before ResumeThread."));
      return;
    }
    if (this.stdio.some((pipe) => pipe?.connecting)) return;
    try {
      this.#calls.resume(this.#thread);
    } catch (error) {
      this.#fail(error);
      return;
    }
    this.#clock.clearTimeout(this.#connectTimer);
    this.#calls.close(this.#thread);
    this.#thread = undefined;
    this.#started = true;
    this.emit("spawn");
    this.#check();
  }

  #check() {
    if (!this.#process) return;
    let code;
    try {
      code = this.#calls.exitCode(this.#process);
    } catch (error) {
      this.#fail(error);
      return;
    }
    if (code === undefined) {
      this.#poll = this.#clock.setTimeout(() => this.#check(), 20);
      return;
    }
    this.#exit(code);
  }

  #fail(error: unknown) {
    if (this.#closed || !this.#process) return;
    this.emit("error", error);
    this.#exit(null);
  }

  #exit(code: number | null) {
    if (!this.#process) return;
    this.#clock.clearTimeout(this.#connectTimer);
    this.#clock.clearTimeout(this.#poll);
    this.#calls.close(this.#process);
    this.#process = undefined;
    if (this.#thread) this.#calls.close(this.#thread);
    this.#thread = undefined;
    this.exitCode = code;
    this.stdin?.destroy();
    this.stdio[3]?.destroy();
    if (this.#started) this.emit("exit", code, null);
    else {
      this.stdout?.destroy();
      this.stderr?.destroy();
    }
    if (this.stdout?.readableFlowing === null) this.stdout.resume();
    if (this.stderr?.readableFlowing === null) this.stderr.resume();
    this.#drained();
  }

  #drained() {
    if (this.#closed || this.#process) return;
    if (this.stdout && !this.stdout.destroyed) return;
    if (this.stderr && !this.stderr.destroyed) return;
    this.#closed = true;
    this.#clock.clearTimeout(this.#deadline);
    this.emit("close", this.exitCode, null);
  }

  /** Bound reaping and draining after job termination, even with a duplicated pipe handle. */
  finish() {
    if (this.#closed || this.#deadline !== undefined) return;
    if (this.#thread) queueMicrotask(() => this.#start());
    this.#deadline = this.#clock.setTimeout(() => {
      this.#exit(null);
      for (const pipe of this.stdio) pipe?.destroy();
      this.#drained();
    }, this.#graceMs);
  }
}

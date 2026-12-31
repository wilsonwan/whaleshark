import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { Program } from "./agent-programs.ts";
import { groupPrograms } from "./agent-programs.ts";
import { isSystemError, osReason } from "./exit.ts";
import type { Programs } from "./program.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { windowsJobs } from "./windows-jobs.ts";
import { WindowsChild, type WindowsCalls } from "./windows-child.ts";

export const killGraceMs = 2000;

interface ChildEvents {
  spawn: [];
  error: [Error];
  exit: [number | null, NodeJS.Signals | null];
  close: [number | null, NodeJS.Signals | null];
}

interface TreeChild extends Pick<
  ChildProcess,
  "pid" | "stdin" | "stdout" | "stderr" | "exitCode" | "signalCode"
> {
  stdio: readonly ChildProcess["stdio"][number][];
  on<E extends keyof ChildEvents>(event: E, listener: (...args: ChildEvents[E]) => void): void;
  once<E extends keyof ChildEvents>(event: E, listener: (...args: ChildEvents[E]) => void): void;
}

export interface TreePlatform {
  jobs?: WindowsCalls;
  spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  signal?: (pid: number, signal: NodeJS.Signals | 0) => void;
  members?: (group: number) => Program[];
  clock?: SessionClock;
}

interface Job {
  calls: WindowsCalls;
  handle: bigint;
}

const owners = new WeakMap<WindowsCalls, bigint>();

function createJob(calls: WindowsCalls) {
  const handle = calls.createJob();
  try {
    calls.killOnClose(handle);
    return handle;
  } catch (error) {
    calls.close(handle);
    throw error;
  }
}

function owner(calls: WindowsCalls) {
  let job = owners.get(calls);
  if (job === undefined) {
    job = createJob(calls);
    owners.set(calls, job);
  }
  return job;
}

interface Settings {
  clock?: SessionClock;
  log?: (message: string) => void;
  onExit?: "stop" | "force";
}

export function startTree(
  system: Programs,
  start: ReturnType<Programs["start"]>,
  options: SpawnOptions,
  settings: Settings = {},
) {
  const platform = system.trees ?? {};
  const prepared = { ...options, ...start.options };
  if (!system.windows) {
    const child = (platform.spawn ?? spawn)(start.command, start.args, prepared);
    return new ProgramTree(child, platform, settings);
  }
  const calls = platform.jobs ?? windowsJobs();
  const outer = owner(calls);
  const handle = createJob(calls);
  let suspended: ReturnType<WindowsCalls["suspend"]> | undefined;
  try {
    suspended = calls.suspend(start.command, start.args, prepared, [outer, handle]);
    const child = new WindowsChild(
      calls,
      suspended,
      settings.clock ?? platform.clock ?? systemSessionClock,
      killGraceMs,
    );
    return new ProgramTree(child, platform, settings, { calls, handle });
  } catch (error) {
    calls.close(handle);
    if (suspended) {
      calls.close(suspended.thread);
      calls.close(suspended.process);
      for (const pipe of suspended.pipes) pipe?.destroy();
    }
    throw error;
  }
}

export class ProgramTree {
  readonly child: TreeChild;
  readonly windows: boolean;
  readonly #platform: TreePlatform;
  readonly #clock: SessionClock;
  readonly #log: (line: string) => void;
  #job?: Job;
  #stopping?: Promise<void>;
  #finish?: () => void;
  #forced = false;
  #inspectionFailed = false;

  constructor(child: TreeChild, platform: TreePlatform = {}, settings: Settings = {}, job?: Job) {
    this.child = child;
    this.#platform = platform;
    this.#job = job;
    this.windows = !!job;
    this.#clock = settings.clock ?? platform.clock ?? systemSessionClock;
    this.#log = settings.log ?? ((line) => process.emitWarning(line));
    if (job) {
      child.once("error", () => this.force());
      child.once("exit", () => {
        if (settings.onExit === "stop") void this.stop();
        if (settings.onExit === "force") this.force();
      });
    }
  }

  #pids() {
    if (!this.#job) return [];
    const { calls, handle } = this.#job;
    for (let capacity = 16; capacity <= 2 ** 24; capacity *= 2) {
      const pids = calls.query(handle, capacity);
      if (pids) return pids;
    }
    throw new Error("QueryInformationJobObject failed: the process list kept growing.");
  }

  members(): Program[] {
    const group = this.child.pid;
    if (group === undefined) return [];
    if (!this.windows) return (this.#platform.members ?? groupPrograms)(group);
    if (!this.#job) return [];
    const { calls, handle } = this.#job;
    return this.#pids().flatMap((pid) => {
      const start = calls.memberStart(handle, pid);
      return start === undefined ? [] : [{ pid, group, start: start.toString() }];
    });
  }

  alive(): boolean {
    if (this.child.pid === undefined) return false;
    try {
      if (this.windows) return this.#pids().length > 0;
      this.#signal(0);
      return true;
    } catch (error) {
      if (!this.windows && isSystemError(error) && error.code === "ESRCH") return false;
      if (!this.#inspectionFailed) this.#log(osReason(error));
      this.#inspectionFailed = true;
      return true;
    }
  }

  #signal(signal: NodeJS.Signals | 0) {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      (this.#platform.signal ?? process.kill)(-pid, signal);
    } catch (error) {
      if (signal === 0) throw error;
      if (!(isSystemError(error) && error.code === "ESRCH"))
        this.#log(`Cannot send ${signal} to the process group ${pid}: ${osReason(error)}`);
    }
  }

  requestStop() {
    if (!this.windows) this.#signal("SIGTERM");
    this.child.stdin?.end();
  }

  stop(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    const clock = this.#clock;
    const deadline = clock.now() + killGraceMs;
    let timer: unknown;
    this.#stopping = new Promise<void>((resolve) => {
      this.#finish = () => {
        clock.clearTimeout(timer);
        this.#finish = undefined;
        this.#release();
        resolve();
      };
    });
    const check = () => {
      if (!this.#finish) return;
      if (this.#forced || !this.alive()) return this.#finish();
      const left = deadline - clock.now();
      if (left <= 0) return this.force();
      timer = clock.setTimeout(check, Math.min(25, left));
    };
    if (!this.#forced) this.requestStop();
    check();
    return this.#stopping;
  }

  force() {
    if (this.#forced) return;
    this.#forced = true;
    if (this.#job) {
      const { calls, handle } = this.#job;
      try {
        calls.terminate(handle);
      } catch (error) {
        this.#log(osReason(error));
      }
      this.#release();
    } else if (!this.windows) this.#signal("SIGKILL");
    this.#finish?.();
  }

  #release() {
    if (!this.#job) return;
    this.#job.calls.close(this.#job.handle);
    this.#job = undefined;
    if (this.child instanceof WindowsChild) this.child.finish();
  }
}

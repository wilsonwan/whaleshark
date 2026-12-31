import type { SpawnOptions } from "node:child_process";
import { PassThrough } from "node:stream";
import { Programs } from "./program.ts";
import type { WindowsCalls } from "./windows-child.ts";
import type { SessionClock } from "./timeline.ts";

export class TestJobs implements WindowsCalls {
  readonly jobs = new Map<bigint, Map<number, bigint>>();
  readonly limited = new Set<bigint>();
  readonly closed: bigint[] = [];
  readonly killed: bigint[] = [];
  readonly starts: {
    command: string;
    args: readonly string[];
    options: SpawnOptions;
    jobs: readonly [bigint, bigint];
    pid: number;
    pipes: (PassThrough | null)[];
  }[] = [];
  readonly exits = new Map<number, number>();
  readonly resumed: number[] = [];
  readonly queries: number[] = [];
  last = 0n;
  onResume?: (pid: number) => void;
  launch?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => {
    stdin?: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    once(event: "close", callback: (code: number) => void): void;
  };

  system(clock?: SessionClock) {
    return new Programs(
      true,
      { isFile: () => true, checkExecute: () => {}, readLauncher: () => undefined },
      { jobs: this, clock },
    );
  }

  createJob() {
    const handle = ++this.last;
    this.jobs.set(handle, new Map());
    return handle;
  }

  killOnClose(job: bigint) {
    this.limited.add(job);
  }

  suspend(
    command: string,
    args: readonly string[],
    options: SpawnOptions,
    jobs: readonly [bigint, bigint],
  ) {
    const pid = 100 + this.starts.length;
    const child = this.launch?.(command, args, options);
    const pipes = child
      ? [child.stdin ?? null, child.stdout, child.stderr]
      : (Array.isArray(options.stdio) ? options.stdio : ["pipe", "pipe", "pipe"]).map((mode) =>
          mode === "ignore" ? null : new PassThrough(),
        );
    this.starts.push({ command, args, options, jobs, pid, pipes });
    child?.once("close", (code) => this.exit(pid, code));
    this.join(pid, pid);
    return { pid, process: BigInt(pid), thread: BigInt(pid + 1000), pipes };
  }

  join(leader: number, pid: number, start = 18446744073709551615n) {
    const { jobs } = this.starts.find((item) => item.pid === leader)!;
    for (const job of jobs) this.jobs.get(job)!.set(pid, start);
  }

  resume(thread: bigint) {
    const pid = Number(thread) - 1000;
    this.resumed.push(pid);
    this.onResume?.(pid);
  }

  exit(pid: number, code = 0) {
    this.exits.set(pid, code);
    for (const job of this.jobs.values()) job.delete(pid);
  }

  exitCode(process: bigint) {
    return this.exits.get(Number(process));
  }

  query(job: bigint, capacity: number) {
    this.queries.push(capacity);
    const pids = [...this.jobs.get(job)!.keys()];
    return pids.length > capacity ? undefined : pids;
  }

  memberStart(job: bigint, pid: number) {
    return this.jobs.get(job)!.get(pid);
  }

  terminate(job: bigint) {
    this.killed.push(job);
    for (const pid of this.jobs.get(job)!.keys()) this.exit(pid, 1);
  }

  close(handle: bigint) {
    this.closed.push(handle);
    if (this.limited.has(handle)) {
      for (const pid of this.jobs.get(handle)!.keys()) this.exit(pid, 1);
      this.jobs.delete(handle);
    }
  }
}

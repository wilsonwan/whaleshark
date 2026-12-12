import { mkdtemp, opendir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { AgentAdapter } from "./adapter.ts";
import type { EnvironmentReader } from "./agent-environment.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { agentTitle, prefix } from "./session-title.ts";
import type { SessionClock } from "./timeline.ts";

const timeoutMs = 120_000;
const deadlineCheckMs = 1000;
const maxRunning = 2;
const maxWaiting = 50;

const folderPrefix = "session-title-";

export async function removeEmptyTitleFolders(dataDir: string): Promise<void> {
  const entries = await opendir(dataDir);
  for await (const entry of entries) {
    if (
      entry.isDirectory() &&
      entry.name.startsWith(folderPrefix) &&
      entry.name.length === folderPrefix.length + 6
    ) {
      await rmdir(join(dataDir, entry.name)).catch(() => {});
    }
  }
}

interface TitleJob {
  result: { session: string } | { resolve: (answer: string | undefined) => void };
  text: string;
  write: NonNullable<AgentAdapter["title"]>;
  deadline: number;
  controller: AbortController;
}

interface TitleQueueOptions {
  clock: SessionClock;
  dataDir: string;
  processes: AgentProcessRecorder;
  environment: EnvironmentReader;
  log: (line: string) => void;
  apply: (session: string, title: string) => void;
  fail: (error: unknown) => void;
}

export class TitleQueue {
  #options: TitleQueueOptions;
  #waiting = new Set<TitleJob>();
  #running = new Map<TitleJob, Promise<void>>();
  #closed = false;
  #timer: unknown;

  constructor(options: TitleQueueOptions) {
    this.#options = options;
  }

  add(session: string, text: string, sent: number, adapter: AgentAdapter): void {
    if (adapter.title)
      this.#enqueue({ session }, prefix(text, 2000), sent, adapter.title.bind(adapter));
  }

  pullRequest(
    text: string,
    startedAt: number,
    write: TitleJob["write"],
  ): Promise<string | undefined> {
    return new Promise((resolve) => this.#enqueue({ resolve }, text, startedAt, write));
  }

  #enqueue(result: TitleJob["result"], text: string, startedAt: number, write: TitleJob["write"]) {
    const controller = new AbortController();
    if ("resolve" in result)
      controller.signal.addEventListener("abort", () => result.resolve(undefined), { once: true });
    if (this.#closed) {
      controller.abort();
      return;
    }
    this.#expireDue();
    if (this.#waiting.size >= maxWaiting) {
      if ("session" in result)
        this.#options.log(
          `Skipped the title of session ${result.session} because 50 titles are waiting`,
        );
      controller.abort();
      return;
    }
    const job: TitleJob = { result, text, write, deadline: startedAt + timeoutMs, controller };
    if (!this.#current(job)) return;
    this.#waiting.add(job);
    this.#startNext();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#options.clock.clearTimeout(this.#timer);
    for (const job of [...this.#waiting, ...this.#running.keys()]) {
      job.controller.abort();
    }
    this.#waiting.clear();
    await Promise.all(this.#running.values());
  }

  #expireDue(): void {
    for (const job of this.#running.keys()) this.#current(job);
    for (const job of this.#waiting) this.#current(job);
  }

  #scheduleCheck(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#timer);
    let next = Infinity;
    for (const job of [...this.#running.keys(), ...this.#waiting]) {
      if (!job.controller.signal.aborted) next = Math.min(next, job.deadline);
    }
    if (next === Infinity) return;
    this.#timer = clock.setTimeout(
      () => {
        this.#expireDue();
        this.#scheduleCheck();
      },
      Math.min(deadlineCheckMs, Math.max(0, next - clock.now())),
    );
  }

  #current(job: TitleJob): boolean {
    if (job.controller.signal.aborted) return false;
    if (this.#options.clock.now() < job.deadline) return true;
    this.#waiting.delete(job);
    job.controller.abort();
    if ("session" in job.result)
      this.#options.log(`The title of session ${job.result.session} timed out`);
    return false;
  }

  #startNext(): void {
    for (const job of this.#waiting) {
      if (this.#running.size >= maxRunning) break;
      this.#waiting.delete(job);
      if (!this.#current(job)) continue;
      const work = this.#run(job)
        .catch(this.#options.fail)
        .finally(() => {
          this.#running.delete(job);
          this.#startNext();
        });
      this.#running.set(job, work);
    }
    this.#scheduleCheck();
  }

  async #run(job: TitleJob): Promise<void> {
    const { log, environment, dataDir, processes, apply } = this.#options;
    const { signal } = job.controller;
    const { result } = job;
    let answer: string;
    try {
      await setImmediate(undefined, { signal });
      const env = await Promise.race([
        environment(),
        new Promise<undefined>((resolve) =>
          signal.addEventListener("abort", () => resolve(undefined), { once: true }),
        ),
      ]);
      if (!env || !this.#current(job)) return;
      const folder = await mkdtemp(join(dataDir, folderPrefix));
      try {
        if (!this.#current(job)) return;
        answer = await job.write({ text: job.text, env, signal, folder, processes });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    } catch {
      if (this.#current(job)) {
        if ("resolve" in result) result.resolve(undefined);
        else log(`The agent could not write the title of session ${result.session}`);
      }
      return;
    }
    if (!this.#current(job)) return;
    if ("resolve" in result) return result.resolve(answer);
    const title = agentTitle(answer);
    if (title === "") log(`The agent gave an empty title for session ${result.session}`);
    else apply(result.session, title);
  }
}

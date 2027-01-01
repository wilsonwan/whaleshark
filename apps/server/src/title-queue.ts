import { mkdtemp, opendir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { AgentAdapter } from "./adapter.ts";
import { MethodError } from "./method-error.ts";
import { plainText } from "./clean-text.ts";
import type { EnvironmentReader } from "./agent-environment.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { agentEnvironment, type AgentVariablesReader } from "./variables.ts";
import { genAi } from "./record/genai.ts";
import { errorType, known, record, type Span } from "./record/index.ts";
import { agentTitle, prefix, sharesScripts } from "./session-title.ts";
import type { SessionClock } from "./timeline.ts";

const timeoutMs = 120_000;
const cleanUpLimitMs = 20_000;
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

export type CleanUpResult = "skipped" | "failed" | { answer: string };

export function cleanUpDeadline(sent: number, finishDeadline = Infinity) {
  return Math.min(sent + cleanUpLimitMs, finishDeadline);
}

interface CleanUpRequest {
  finishDeadline?: number;
  signal: AbortSignal;
  safe: (text: string) => boolean;
  complete: (result: CleanUpResult) => void;
}

interface TitleJob {
  result:
    | { session: string; custom: boolean }
    | {
        resolve: (answer: string | undefined) => void;
        kind: "branch_name" | "commit" | "pull_request";
      }
    | {
        resolve: (answer: string | undefined) => void;
        reject: (error: MethodError) => void;
        kind: "title";
      }
    | CleanUpRequest;
  text: string;
  write: NonNullable<AgentAdapter["title"]>;
  agent: string | undefined;
  deadline: number;
  queued: number;
  controller: AbortController;
}

const urgent = ({ result }: TitleJob) => "kind" in result && result.kind === "branch_name";

interface TitleQueueOptions {
  autoRefresh?: () => boolean;
  clock: SessionClock;
  dataDir: string;
  processes: AgentProcessRecorder;
  environment: EnvironmentReader;
  variables?: AgentVariablesReader;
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

  add(
    session: string,
    text: string,
    sent: number,
    adapter: { id: string | undefined; title?: AgentAdapter["title"]; custom?: boolean },
  ): void {
    if (adapter.title)
      this.#enqueue(
        { session, custom: !!adapter.custom },
        prefix(text, 2000),
        sent,
        adapter.title.bind(adapter),
        adapter.id,
      );
  }

  suggest(
    text: string,
    startedAt: number,
    write: TitleJob["write"],
    agent?: string,
  ): Promise<string | undefined> {
    return new Promise((resolve, reject) =>
      this.#enqueue(
        { resolve, reject, kind: "title" },
        prefix(text, 2000),
        startedAt,
        write,
        agent,
      ),
    );
  }

  gitText(
    kind: "commit" | "pull_request",
    text: string,
    startedAt: number,
    write: TitleJob["write"],
    agent?: string,
  ): Promise<string | undefined> {
    return new Promise((resolve) =>
      this.#enqueue({ resolve, kind }, text, startedAt, write, agent),
    );
  }

  /** Runs at once beside the other jobs, because a start waits for it. */
  branchName(
    text: string,
    startedAt: number,
    write: TitleJob["write"],
    signal: AbortSignal,
    agent?: string,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      const job = this.#enqueue(
        { resolve, kind: "branch_name" },
        prefix(text, 2000),
        startedAt,
        write,
        agent,
      );
      if (signal.aborted) job.abort();
      else signal.addEventListener("abort", () => job.abort(), { once: true });
    });
  }

  cleanUp(
    text: string,
    sent: number,
    write: TitleJob["write"],
    request: CleanUpRequest,
    agent?: string,
  ) {
    if (request.signal.aborted || !request.safe(text)) return request.complete("skipped");
    this.#enqueue(request, text, sent, write, agent);
  }

  /** A job without an agent runs with the inherited environment alone. */
  #enqueue(
    result: TitleJob["result"],
    text: string,
    startedAt: number,
    write: TitleJob["write"],
    agent: string | undefined,
  ) {
    const controller = new AbortController();
    if ("resolve" in result)
      controller.signal.addEventListener("abort", () => result.resolve(undefined), { once: true });
    const deadline =
      "complete" in result
        ? cleanUpDeadline(startedAt, result.finishDeadline)
        : startedAt + timeoutMs;
    const job: TitleJob = {
      result,
      text,
      write,
      agent,
      deadline,
      queued: this.#options.clock.now(),
      controller,
    };
    if ("complete" in result) {
      const cancel = () => {
        this.#waiting.delete(job);
        controller.abort();
      };
      result.signal.addEventListener("abort", cancel, { once: true });
      const skip = () => complete("skipped");
      const complete = (outcome: CleanUpResult) => {
        controller.signal.removeEventListener("abort", skip);
        result.signal.removeEventListener("abort", cancel);
        result.complete(outcome);
      };
      controller.signal.addEventListener("abort", skip, { once: true });
      job.result = { ...result, complete };
    }
    if (this.#closed) {
      controller.abort();
      return controller;
    }
    this.#expireDue();
    if (this.#waiting.size >= maxWaiting && !this.#eligible(job)) {
      if ("session" in result)
        this.#options.log(
          `Skipped the title of session ${result.session} because 50 jobs are waiting`,
        );
      controller.abort();
      return controller;
    }
    if (!this.#current(job)) return controller;
    this.#waiting.add(job);
    this.#startNext();
    return controller;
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

  #eligible(job: TitleJob) {
    if (urgent(job)) return true;
    const running = [...this.#running.keys()].filter((active) => !urgent(active));
    return (
      running.length < maxRunning &&
      (!("complete" in job.result) || !running.some((active) => "complete" in active.result))
    );
  }

  #startNext(): void {
    for (const job of this.#waiting) {
      if (!this.#eligible(job)) continue;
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

  #run(job: TitleJob): Promise<void> {
    const { result } = job;
    return record.time(
      "short_text",
      {
        "whaleshark.short_text":
          "session" in result ? "title" : "complete" in result ? "clean_up" : result.kind,
        [genAi.agent]: known(genAi.agent, job.agent),
        [genAi.conversation]: "session" in result ? result.session : undefined,
        "whaleshark.queued": Math.max(0, this.#options.clock.now() - job.queued) / 1000,
      },
      (span) => this.#write(job, span),
    );
  }

  async #write(job: TitleJob, span: Span): Promise<void> {
    const { log, environment, variables, dataDir, processes } = this.#options;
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
        if ("complete" in result && !result.safe(job.text)) {
          job.controller.abort();
          return;
        }
        const run =
          job.agent === undefined
            ? { env, scrub: (text: string) => text, clean: plainText }
            : agentEnvironment(env, job.agent, variables);
        answer = run.scrub(
          await job.write({
            refreshCatalogue: this.#options.autoRefresh?.(),
            text: job.text,
            env: run.env,
            clean: run.clean,
            signal,
            folder,
            processes,
          }),
        );
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    } catch (error) {
      if (this.#current(job)) {
        span.set({ "whaleshark.outcome": "failed", "error.type": errorType(error) });
        if ("complete" in result) result.complete("failed");
        else if ("reject" in result && job.agent === undefined && error instanceof MethodError)
          result.reject(error);
        else if ("resolve" in result) result.resolve(undefined);
        else log(`The agent could not write the title of session ${result.session}`);
      }
      return;
    }
    if (!this.#current(job)) return;
    span.set({ "whaleshark.outcome": "done" });
    if ("complete" in result) return result.complete({ answer });
    if ("resolve" in result) return result.resolve(answer);
    this.applyGenerated(result.session, job.text, answer, result.custom);
  }

  applyGenerated(session: string, text: string, answer: string, custom = false): void {
    const { log, apply } = this.#options;
    const title = agentTitle(answer, custom);
    if (title === "") log(`The agent gave an empty title for session ${session}`);
    else if (!custom && !sharesScripts(title, text))
      log(`The agent gave a title in another script for session ${session}`);
    else apply(session, title);
  }
}

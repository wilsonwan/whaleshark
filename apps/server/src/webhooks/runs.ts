import { errorCode, type Webhook, type WebhookDelivery } from "@whaleshark/protocol";
import { requireDurableWrite } from "../full-disk.ts";
import { MethodError } from "../method-error.ts";
import {
  deliverPrompt,
  scheduleDelivery,
  type DeliverySessions,
  type Scheduled,
} from "../schedules/delivery.ts";
import { inTransaction } from "../session-store.ts";
import type { ServerParts } from "../methods.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import type { Job, Store, Receipt } from "./store.ts";

export interface RunOptions extends DeliverySessions, Pick<ServerParts, "db" | "log"> {
  now: () => number;
  clock?: SessionClock;
  checkSession: (id: string, hook: Webhook) => boolean;
}

function failure(error: unknown) {
  if (error instanceof MethodError) {
    if (error.code === errorCode.agentUnavailable)
      return "The agent is unavailable. Check that it is installed and signed in.";
    if (error.code === errorCode.modeUnavailable)
      return "The selected permission mode is unavailable.";
    if (error.code === errorCode.conflict)
      return "The webhook or its session changed before the run started.";
    if (error.code === errorCode.projectPaused) return error.message;
    if (error.code === errorCode.notFound) return "The folder or session is no longer available.";
    if (error.code === errorCode.gitFailed || error.code === errorCode.notARepository)
      return "Git could not create the worktree.";
    if (Object.values(errorCode).some((code) => code === error.code))
      return "Could not start the session (" + error.code + ").";
  }
  return "Could not start the session.";
}

export class Runs {
  #stop = new AbortController();
  #active: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #deadline: unknown;
  #clock: SessionClock;
  #waiting = new Map<string, { receipt: Receipt; resolve: (delivery: WebhookDelivery) => void }>();
  #options: RunOptions;
  #store: Store;
  #enabled: (id: string) => Webhook | undefined;
  #changed: () => void;

  constructor(
    options: RunOptions,
    store: Store,
    enabled: (id: string) => Webhook | undefined,
    changed: () => void,
  ) {
    this.#options = options;
    this.#clock = options.clock ?? systemSessionClock;
    this.#store = store;
    this.#enabled = enabled;
    this.#changed = changed;
  }
  async stop() {
    this.#stop.abort();
    clearTimeout(this.#timer);
    this.#clock.clearTimeout(this.#deadline);
    await this.#active;
    this.cancelMissing();
  }
  cancelMissing() {
    for (const [id, { receipt, resolve }] of this.#waiting) {
      if (!this.#stop.signal.aborted && this.#store.pending(id)) continue;
      this.#waiting.delete(id);
      resolve({ ...receipt, outcome: "off" });
    }
  }
  wait(receipt: Receipt) {
    return new Promise<WebhookDelivery>((resolve) =>
      this.#waiting.set(receipt.id, { resolve, receipt }),
    );
  }
  wake() {
    if (this.#active || this.#timer || this.#stop.signal.aborted) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#active = this.#drain()
        .catch((error: unknown) => {
          if (this.#stop.signal.aborted || !this.#options.db.isOpen) return;
          if (!(error instanceof MethodError && error.code === errorCode.storageFull))
            this.#options.log("Could not save a webhook run. Will try again.");
          this.#timer = setTimeout(() => {
            this.#timer = undefined;
            this.wake();
          }, 1000);
        })
        .finally(() => {
          this.#active = undefined;
        });
    }, 0);
  }
  async #drain() {
    while (!this.#stop.signal.aborted) {
      requireDurableWrite(this.#options.db);
      const now = this.#options.now();
      this.#store.release(now);
      const job = this.#store.next();
      if (!job) {
        this.#clock.clearTimeout(this.#deadline);
        const due = this.#store.deadline();
        if (due !== undefined)
          this.#deadline = this.#clock.setTimeout(
            () => this.wake(),
            Math.min(3600000, Math.max(1, due - now)),
          );
        return;
      }
      const result = await this.#run(job);
      if (!result) return;
      this.#waiting.get(result.id)?.resolve(result);
      this.#waiting.delete(result.id);
      this.#changed();
    }
  }
  async #run(job: Job) {
    const { receipt, hook, version, text } = job;
    let session = job.session;
    const { signal } = this.#stop;
    const guard = () => {
      requireDurableWrite(this.#options.db);
      const current = this.#enabled(hook);
      if (
        !current ||
        current.updatedAt !== version ||
        !this.#store.pending(receipt.id) ||
        (session && !this.#options.checkSession(session, current))
      )
        throw new MethodError(errorCode.conflict, "The webhook or session changed.");
    };
    let result: WebhookDelivery | undefined;
    const delivery: Scheduled = {
      signal,
      guard,
      created: (id) => {
        session = id;
        this.#store.created(receipt.id, id);
      },
      accepted: () => {
        guard();
        if (!session) throw new Error("Missing webhook session");
        result = { ...receipt, outcome: "started", session };
        this.#store.started(result, this.#options.now(), text);
      },
    };
    try {
      const current = this.#enabled(hook);
      if (current) {
        guard();
        const { project, agent, mode, name, model, thinkingLevel } = current;
        await deliverPrompt(
          this.#options,
          { [scheduleDelivery]: delivery },
          session ?? {
            project,
            agent,
            mode,
            worktree: { base: { kind: "current" }, hint: name },
            ...(model !== null && { model }),
            ...(thinkingLevel !== null && { thinkingLevel }),
          },
          text,
        );
        if (result || signal.aborted) return result;
        throw new Error("The session did not take the prompt");
      }
      result = { ...receipt, outcome: "off" };
    } catch (error) {
      if (signal.aborted) return;
      if (!this.#store.pending(receipt.id))
        return result ?? { ...receipt, outcome: "off" as const };
      requireDurableWrite(this.#options.db);
      result = this.#enabled(hook)
        ? { ...receipt, outcome: "failed", reason: failure(error) }
        : { ...receipt, outcome: "off" };
    }
    const ended = result;
    inTransaction(this.#options.db, () => this.#store.finish(ended));
    return result;
  }
}

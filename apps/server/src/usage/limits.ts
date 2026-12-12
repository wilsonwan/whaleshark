import {
  errorCode,
  limitWindowSchema,
  limitsSchema,
  maxAgents,
  maxLimitMessage,
  maxLimitText,
  maxLimitWindows,
  type AgentLimits,
  type Limits,
  type LimitWindow,
} from "@whaleshark/protocol";
import type { AgentAdapter, CheckOptions } from "../adapter.ts";
import type { AgentModelsOptions } from "../agent-models.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";

const minute = 60_000;
const unavailable = "The agent could not report its plan limits";

function display(text: string, max: number) {
  return cutString(text, max).replace(/\p{Cc}/gu, " ");
}

function diagnostic(error: unknown) {
  return error instanceof Error && error.message
    ? display(error.message, maxLimitMessage)
    : unavailable;
}

export function normaliseLimits(
  value: Limits,
  log: (line: string) => void,
  scrub: (text: string) => string = (text) => text,
): Limits {
  if (!Array.isArray(value?.windows)) throw new Error(unavailable);
  const windows = new Map<string, LimitWindow>();
  let dropped = 0;
  for (const window of value.windows) {
    if (windows.size === maxLimitWindows) break;
    const percent = window?.percentUsed;
    const parsed = limitWindowSchema.safeParse({
      lengthMs: window?.lengthMs,
      resetsAt: window?.resetsAt,
      id: typeof window?.id === "string" ? scrub(window.id) : undefined,
      label:
        typeof window?.label === "string" ? display(scrub(window.label), maxLimitText) : undefined,
      scope:
        typeof window?.scope === "string"
          ? display(scrub(window.scope), maxLimitText)
          : window?.scope,
      percentUsed:
        typeof percent === "number" && Number.isFinite(percent) && percent >= 0
          ? Math.round(Math.min(percent, 100) * 10) / 10
          : percent,
    });
    if (!parsed.success || windows.has(parsed.data.id)) dropped++;
    else windows.set(parsed.data.id, parsed.data);
  }
  if (dropped) log(`Dropped ${dropped} invalid plan windows`);
  return {
    plan:
      typeof value.plan === "string" && value.plan
        ? display(scrub(value.plan), maxLimitText)
        : null,
    banked: limitsSchema.shape.banked.safeParse(value.banked).data ?? null,
    windows: [...windows.values()],
  };
}

interface Reading {
  value: AgentLimits;
  pending?: Promise<void>;
  retryAt: number;
  delay: number;
  spending: boolean;
}

export class PlanLimits {
  #options: AgentModelsOptions;
  #agents: readonly AgentAdapter[];
  #readings = new Map<string, Reading>();
  #active = 0;
  #queue: (() => void)[] = [];
  #stop = new Set<() => void>();
  #closed = false;

  constructor(options: AgentModelsOptions & { adapters: readonly AgentAdapter[] }) {
    this.#options = options;
    this.#agents = options.adapters.slice(0, maxAgents);
    for (const adapter of this.#agents) {
      this.#readings.set(adapter.id, {
        retryAt: 0,
        delay: 0,
        spending: false,
        value: {
          agent: adapter.id,
          state: adapter.capabilities.limits ? "waiting" : "missing",
          limits: null,
          readAt: null,
          message: null,
          spendReset: adapter.capabilities.spendReset,
        },
      });
    }
  }

  close() {
    this.#closed = true;
    for (const stop of this.#stop) stop();
    for (const next of this.#queue.splice(0)) next();
  }

  latest(agent: string) {
    return this.#readings.get(agent)?.value.limits;
  }

  merge(agent: string, event: Limits, scrub?: (text: string) => string) {
    const reading = this.#readings.get(agent);
    if (!reading || reading.value.state === "missing" || !Array.isArray(event?.windows)) return;
    const incoming = normaliseLimits(event, this.#options.log, scrub);
    const old = reading.value.limits;
    const windows = new Map(old?.windows.map((window) => [window.id, window]));
    for (const window of incoming.windows) windows.set(window.id, window);
    this.#accept(reading, {
      plan: incoming.plan ?? old?.plan ?? null,
      banked: incoming.banked ?? old?.banked ?? null,
      windows: [...windows.values()].slice(0, maxLimitWindows),
    });
  }

  #accept(reading: Reading, limits: Limits) {
    reading.delay = reading.retryAt = 0;
    reading.value = {
      ...reading.value,
      state: "ok",
      limits,
      readAt: this.#options.clock.now(),
      message: null,
    };
  }

  async list(refresh = false) {
    const { clock } = this.#options;
    const work = this.#agents.map((adapter) =>
      this.#request(adapter, refresh ? 30_000 : 5 * minute),
    );
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.#stop.add(finish);
    const timer = clock.setTimeout(finish, 10_000);
    try {
      await Promise.race([Promise.all(work), done]);
      return { agents: [...this.#readings.values()].map(({ value }) => value) };
    } finally {
      this.#stop.delete(finish);
      clock.clearTimeout(timer);
    }
  }

  async #request(adapter: AgentAdapter, maxAge?: number) {
    const reading = this.#readings.get(adapter.id)!;
    if (this.#closed || !adapter.capabilities.limits || !adapter.readLimits) return;
    if (reading.pending) return reading.pending;
    const now = this.#options.clock.now();
    if (
      maxAge !== undefined &&
      (now < reading.retryAt ||
        (reading.value.readAt !== null && now - reading.value.readAt <= maxAge && !reading.delay))
    )
      return;
    reading.value = { ...reading.value, state: "waiting", message: null };
    reading.pending = this.#read(adapter, reading).finally(() => {
      reading.pending = undefined;
    });
    return reading.pending;
  }

  async #read(adapter: AgentAdapter, reading: Reading) {
    if (this.#active >= 4) await new Promise<void>((resolve) => this.#queue.push(resolve));
    else this.#active++;
    if (this.#closed) return;
    try {
      const value = await this.#run(adapter, (options) => adapter.readLimits!(options));
      this.#accept(reading, normaliseLimits(value, this.#options.log));
    } catch (error) {
      reading.delay = Math.min(60 * minute, reading.delay * 2 || 5 * minute);
      reading.retryAt = this.#options.clock.now() + reading.delay;
      reading.value = { ...reading.value, state: "failed", message: diagnostic(error) };
    } finally {
      const next = this.#queue.shift();
      if (next) next();
      else this.#active--;
    }
  }

  async spend(agent: string) {
    const adapter = this.#agents.find((candidate) => candidate.id === agent);
    const reading = this.#readings.get(agent);
    const log = (outcome: string) =>
      this.#options.log(`Spending a banked reset for ${agent}: ${outcome}`);
    let claimed = false;
    try {
      if (!adapter || !reading)
        throw new MethodError(errorCode.unknownAgent, "This agent is unknown");
      if (!adapter.capabilities.spendReset || !adapter.spendReset)
        throw new MethodError(errorCode.unsupported, "This agent cannot spend a banked reset");
      if (reading.spending)
        throw new MethodError(errorCode.sessionBusy, "A reset is already being spent");
      reading.spending = claimed = true;
      await this.#run(adapter, (options) => adapter.spendReset!(options));
      log("spent");
      await reading.pending;
      await this.#request(adapter);
      return reading.value;
    } catch (error) {
      const failure =
        error instanceof MethodError ? error : new MethodError(errorCode.failed, diagnostic(error));
      log(failure.code);
      throw failure;
    } finally {
      if (claimed && reading) reading.spending = false;
    }
  }

  async #run<T>(adapter: AgentAdapter, work: (options: CheckOptions) => Promise<T>) {
    const { check, environment, clock } = this.#options;
    const controller = new AbortController();
    const { signal } = controller;
    let reject!: (reason: MethodError) => void;
    const cancelled = new Promise<never>((_, fail) => {
      reject = fail;
    });
    const abort = (reason: MethodError) => {
      reject(reason);
      controller.abort();
    };
    const stop = () => abort(new MethodError(errorCode.agentUnavailable, "The server is stopping"));
    this.#stop.add(stop);
    const timer = clock.setTimeout(
      () =>
        abort(new MethodError(errorCode.timedOut, "The agent did not respond within 30 seconds")),
      30_000,
    );
    const run = async () => {
      const status = await check(adapter);
      signal.throwIfAborted();
      if (status.state !== "ready")
        throw new MethodError(errorCode.agentUnavailable, display(status.message, maxLimitMessage));
      const env = await environment();
      signal.throwIfAborted();
      return work({ env, signal });
    };
    try {
      return await Promise.race([run(), cancelled]);
    } finally {
      this.#stop.delete(stop);
      clock.clearTimeout(timer);
    }
  }
}

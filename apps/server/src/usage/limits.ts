import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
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
import type { AgentAdapter, CheckOptions, ReportedLimits } from "../adapter.ts";
import type { AgentModelsOptions } from "../agent-models.ts";
import { agentEnvironment, scrubbedError } from "../variables.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { isWithin } from "../timeline.ts";
import type { UsageAnswer } from "./native.ts";

const minute = 60_000;
const unavailable = "The agent could not report its plan limits";
const notAllowed =
  "Whaleshark may not ask this agent for its plan limits. Turn on Usage outside Whaleshark on the page of the agent, in Settings under Agents.";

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
      ...(window?.weeklyShare !== undefined && { weeklyShare: window.weeklyShare }),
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
  const account = limitsSchema.shape.account.safeParse(value.account).data;
  const credits = limitsSchema.shape.credits.safeParse(value.credits).data;
  return {
    ...(account && { account }),
    ...(credits && { credits }),
    plan:
      typeof value.plan === "string" && value.plan
        ? display(scrub(value.plan), maxLimitText)
        : null,
    banked: limitsSchema.shape.banked.safeParse(value.banked).data ?? null,
    windows: [...windows.values()],
  };
}

let observation = 0;

export function nextLimitObservation() {
  return ++observation;
}

export function startsNewWindow(
  previous: LimitWindow | undefined,
  current: LimitWindow,
  now: number,
) {
  return (
    previous?.resetsAt != null &&
    previous.resetsAt <= now &&
    current.resetsAt !== null &&
    current.resetsAt > now
  );
}

/** What running sessions said by themselves, which needs no permission to be shown. */
interface Reported {
  plan: string | null;
  banked: number | null;
  windows: Map<string, { window: LimitWindow; order: number }>;
  at: number;
}

interface Reading {
  refused: AbortController;
  reported?: Reported;
  lastRead: number;
  fullReadAt: number | null;
  updates: Map<string, number>;
  value: AgentLimits;
  pending?: Promise<void>;
  failedAt: number;
  delay: number;
  needsRead: boolean;
}

const spendingAccounts = new Set<string>();

function providerRequestId(limits: Limits) {
  const credits = limits.credits
    ?.map(({ kind, expiresAt, count }) => JSON.stringify([kind, expiresAt, count]))
    .sort();
  const periods = limits.windows.map((w) => w.resetsAt).sort((a, b) => (a ?? 0) - (b ?? 0));
  const balance = JSON.stringify([limits.account?.key, limits.banked, credits, periods]);
  const id = createHash("sha256").update(balance).digest("hex");
  return [
    id.slice(0, 8),
    id.slice(8, 12),
    "8" + id.slice(13, 16),
    "8" + id.slice(17, 20),
    id.slice(20, 32),
  ].join("-");
}

export interface PlanLimitsOptions extends AgentModelsOptions {
  adapters: readonly AgentAdapter[];
  /** Only an agent with `true` is asked for its limits. */
  answer: UsageAnswer;
}

export class PlanLimits {
  #offers = new WeakMap<object, Map<string, string>>();
  #options: PlanLimitsOptions;
  #agents: readonly AgentAdapter[];
  #readings = new Map<string, Reading>();
  #spending = new Set<string>();
  #active = 0;
  #queue: (() => void)[] = [];
  #stop = new Set<() => void>();
  #closed = false;
  #running = new Set<Promise<void>>();

  constructor(options: PlanLimitsOptions) {
    this.#options = options;
    this.#agents = options.adapters.slice(0, maxAgents);
    for (const adapter of this.#agents) this.#reset(adapter);
  }

  forget(agent: string) {
    const adapter = this.#agents.find((item) => item.id === agent);
    if (adapter) this.#reset(adapter, true);
  }

  /** Drops what the agent's program said, and stops asking it. What sessions reported stays. */
  refuse(agent: string) {
    const adapter = this.#agents.find((item) => item.id === agent);
    const reading = this.#readings.get(agent);
    if (!adapter || !reading) return;
    reading.refused.abort();
    this.#reset(adapter);
    const { reported } = reading;
    if (!reported) return;
    const next = this.#readings.get(agent)!;
    const windows = [...reported.windows.values()];
    next.reported = reported;
    next.updates = new Map(windows.map(({ window, order }) => [window.id, order]));
    next.value = {
      ...next.value,
      state: "ok",
      limits: {
        plan: reported.plan,
        banked: reported.banked,
        windows: windows.map(({ window }) => window),
      },
      readAt: reported.at,
    };
  }

  #reset(adapter: AgentAdapter, needsRead = false) {
    this.#readings.set(adapter.id, {
      refused: new AbortController(),
      needsRead,
      lastRead: 0,
      fullReadAt: null,
      updates: new Map(),
      failedAt: 0,
      delay: 0,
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

  async close() {
    this.#closed = true;
    for (const stop of this.#stop) stop();
    for (const next of this.#queue.splice(0)) next();
    await Promise.all(this.#running);
  }

  latest(agent: string) {
    return this.#readings.get(agent)?.value.limits;
  }

  merge(agent: string, event: ReportedLimits, scrub?: (text: string) => string) {
    const reading = this.#readings.get(agent);
    if (!reading || reading.value.state === "missing" || !Array.isArray(event?.windows)) return;
    const incoming = normaliseLimits(event, this.#options.log, scrub);
    const old = reading.value.limits;
    const windows = new Map(old?.windows.map((window) => [window.id, window]));
    const reported: Reported = reading.reported ?? {
      plan: null,
      banked: null,
      windows: new Map(),
      at: 0,
    };
    let changed = false;
    for (const window of incoming.windows) {
      const order = event.observations?.get(window.id) ?? nextLimitObservation();
      if (order <= (reading.updates.get(window.id) ?? reading.lastRead)) continue;
      if (windows.size >= maxLimitWindows && !windows.has(window.id)) continue;
      if (
        window.percentUsed === null &&
        startsNewWindow(windows.get(window.id), window, this.#options.clock.now())
      )
        reading.needsRead = true;
      reading.updates.set(window.id, order);
      windows.set(window.id, window);
      if (reported.windows.size < maxLimitWindows || reported.windows.has(window.id))
        reported.windows.set(window.id, { window, order });
      changed = true;
    }
    if (!changed && incoming.plan === null && incoming.banked === null) return;
    reading.reported = {
      ...reported,
      plan: incoming.plan ?? reported.plan,
      banked: incoming.banked ?? reported.banked,
      at: this.#options.clock.now(),
    };
    if (incoming.banked !== null && incoming.banked !== old?.banked)
      reading.value = { ...reading.value, resetId: undefined };
    this.#accept(reading, {
      ...old,
      plan: incoming.plan ?? old?.plan ?? null,
      banked: incoming.banked ?? old?.banked ?? null,
      windows: [...windows.values()],
    });
  }

  #accept(reading: Reading, limits: Limits, full = false) {
    const readAt = this.#options.clock.now();
    if (full) {
      reading.delay = 0;
      reading.fullReadAt = readAt;
    }
    reading.value = {
      ...reading.value,
      state: !full && reading.pending ? "waiting" : "ok",
      limits,
      readAt,
      message: null,
    };
  }

  #shown({ value }: Reading): AgentLimits {
    const { capabilities } = this.#agents.find(({ id }) => id === value.agent)!;
    const answer = this.#options.answer(value.agent);
    if (answer === true || !capabilities.limits) return value;
    return {
      ...value,
      state: value.limits ? "ok" : "missing",
      message: null,
      spendReset: false,
      resetId: undefined,
      choice: answer === false ? "no" : "open",
    };
  }

  async list(refresh = false, client: object = this) {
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
      const agents = [...this.#readings.values()].map((reading): AgentLimits => {
        const value = this.#shown(reading);
        return !value.choice && this.#spending.has(value.agent)
          ? { ...value, state: "waiting", spendReset: false, resetId: undefined }
          : value;
      });
      const offers = new Map<string, string>();
      for (const entry of agents)
        if (entry.resetId && entry.state === "ok") offers.set(entry.agent, entry.resetId);
      this.#offers.set(client, offers);
      return { agents };
    } finally {
      this.#stop.delete(finish);
      clock.clearTimeout(timer);
    }
  }

  async #request(adapter: AgentAdapter, maxAge?: number) {
    const reading = this.#readings.get(adapter.id)!;
    if (this.#closed || !adapter.capabilities.limits || !adapter.readLimits) return;
    if (this.#options.answer(adapter.id) !== true) return;
    if (reading.pending) return reading.pending;
    const { clock } = this.#options;
    const now = clock.now();
    const { fullReadAt } = reading;
    const reset =
      fullReadAt !== null &&
      reading.value.limits?.windows.some(
        ({ resetsAt }) => resetsAt !== null && resetsAt > fullReadAt && resetsAt <= now,
      );
    if (
      maxAge !== undefined &&
      (reading.delay
        ? isWithin(clock, reading.failedAt, reading.delay)
        : fullReadAt !== null &&
          fullReadAt <= now &&
          now - fullReadAt <= maxAge &&
          !reset &&
          !reading.needsRead)
    )
      return;
    reading.value = { ...reading.value, state: "waiting", message: null };
    reading.needsRead = false;
    reading.pending = this.#read(adapter, reading).finally(() => {
      reading.pending = undefined;
    });
    return reading.pending;
  }

  async #read(adapter: AgentAdapter, reading: Reading) {
    if (this.#active >= 4) await new Promise<void>((resolve) => this.#queue.push(resolve));
    else this.#active++;
    if (this.#closed) return;
    const release = () => {
      const next = this.#queue.shift();
      if (next) next();
      else this.#active--;
    };
    const { signal } = reading.refused;
    if (signal.aborted) {
      release();
      return;
    }
    try {
      const { value, limits } = await this.#run(
        adapter,
        async (options, scrub) => {
          const value = await adapter.readLimits!(options);
          return { value, limits: normaliseLimits(value, this.#options.log, scrub) };
        },
        release,
        signal,
      );
      reading.lastRead = value.observed ?? nextLimitObservation();
      const windows = new Map(limits.windows.map((w) => [w.id, w]));
      const updates = new Map<string, number>();
      for (const window of reading.value.limits?.windows ?? []) {
        const order = reading.updates.get(window.id);
        if (order === undefined || order <= reading.lastRead) continue;
        if (windows.size >= maxLimitWindows && !windows.has(window.id)) continue;
        windows.set(window.id, window);
        updates.set(window.id, order);
      }
      reading.updates = updates;
      const previous = reading.value.limits;
      this.#accept(reading, { ...limits, windows: [...windows.values()] }, true);
      if (
        reading.value.spendReset &&
        limits.account &&
        (!reading.value.resetId ||
          previous?.account?.key !== limits.account.key ||
          previous.banked !== limits.banked ||
          !isDeepStrictEqual(previous.credits, limits.credits))
      )
        reading.value = { ...reading.value, resetId: randomUUID() };
    } catch (error) {
      reading.delay = Math.min(60 * minute, reading.delay * 2 || 5 * minute);
      reading.failedAt = this.#options.clock.now();
      reading.value = { ...reading.value, state: "failed", message: diagnostic(error) };
    }
  }

  async spend(
    agent: string,
    accountKey?: string,
    handle?: string,
    resetId?: string,
    client: object = this,
  ) {
    const adapter = this.#agents.find((candidate) => candidate.id === agent);
    const reading = this.#readings.get(agent);
    const log = (outcome: string) =>
      this.#options.log(`Spending a banked reset for ${agent}: ${outcome}`);
    let claimed = false;
    let account: string | undefined;
    try {
      if (!adapter || !reading)
        throw new MethodError(errorCode.unknownAgent, "This agent is unknown");
      if (!adapter.capabilities.spendReset || !adapter.spendReset)
        throw new MethodError(errorCode.unsupported, "This agent cannot spend a banked reset");
      if (this.#options.answer(agent) !== true)
        throw new MethodError(errorCode.notAllowed, notAllowed);
      if (this.#spending.has(agent))
        throw new MethodError(errorCode.sessionBusy, "A reset is already being spent");
      const limits = reading.value.state === "ok" ? reading.value.limits : null;
      const offer = resetId ?? this.#offers.get(client)?.get(agent);
      const changed = () =>
        new MethodError(errorCode.failed, "The account or reset balance changed. Refresh usage.");
      if (
        (resetId && !accountKey) ||
        ((reading.value.limits?.account || offer) &&
          (!limits?.account || !offer || offer !== reading.value.resetId)) ||
        (handle &&
          !limits?.credits?.some(
            (credit) =>
              credit.handle === handle &&
              (credit.expiresAt === null || credit.expiresAt > this.#options.clock.now()),
          )) ||
        (accountKey && (limits?.account?.key !== accountKey || (!handle && !limits.banked)))
      )
        throw changed();
      account = limits?.account?.key;
      if (account && spendingAccounts.has(account))
        throw new MethodError(errorCode.sessionBusy, "A reset is already being spent");
      this.#spending.add(agent);
      claimed = true;
      if (account) {
        spendingAccounts.add(account);
        await reading.pending;
        await this.#request(adapter);
        const { value } = this.#readings.get(agent)!;
        if (
          value.state !== "ok" ||
          value.resetId !== offer ||
          value.limits?.account?.key !== account
        )
          throw changed();
      }
      const requestId = account && limits ? providerRequestId(limits) : undefined;
      const latest = this.#readings.get(agent)!;
      latest.value = { ...latest.value, resetId: undefined };
      let spent = false;
      try {
        await this.#run(adapter, (options) =>
          adapter.spendReset!(options, accountKey, handle, requestId),
        );
        spent = true;
        log("spent");
      } finally {
        if (spent || account) {
          await this.#readings.get(agent)!.pending;
          await this.#request(adapter);
        }
      }
      return this.#shown(this.#readings.get(agent)!);
    } catch (error) {
      const failure =
        error instanceof MethodError ? error : new MethodError(errorCode.failed, diagnostic(error));
      log(failure.code);
      throw failure;
    } finally {
      if (claimed) {
        this.#spending.delete(agent);
        if (account) spendingAccounts.delete(account);
      }
    }
  }

  async #run<T>(
    adapter: AgentAdapter,
    work: (options: CheckOptions, scrub: (text: string) => string) => Promise<T>,
    release?: () => void,
    refused?: AbortSignal,
  ) {
    const { check, environment, variables, clock } = this.#options;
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
    const refuse = () => abort(new MethodError(errorCode.notAllowed, notAllowed));
    refused?.addEventListener("abort", refuse, { once: true });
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
      const inherited = await environment();
      signal.throwIfAborted();
      let scrub = (text: string) => text;
      try {
        const { env, clean, scrub: hide } = agentEnvironment(inherited, adapter.id, variables);
        scrub = hide;
        return await work({ env, clean, signal }, scrub);
      } catch (error) {
        throw scrubbedError(error, scrub);
      }
    };
    const operation = run();
    const finished = () => {
      this.#running.delete(cleanup);
      release?.();
    };
    const cleanup = operation.then(finished, finished);
    this.#running.add(cleanup);
    try {
      return await Promise.race([operation, cancelled]);
    } finally {
      this.#stop.delete(stop);
      refused?.removeEventListener("abort", refuse);
      clock.clearTimeout(timer);
    }
  }
}

import type { AgentLimits, PriceRow } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { currentAgentList, listAgents } from "../new-session/agents";
import type { Agent, ConnectionStatus, SessionSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { staleReset } from "../sessions/routing";
import type { Failure } from "../sessions/project-actions";

export function connectionId(status: ConnectionStatus) {
  if (status.source === "sample") return 0;
  return ready(status) && status.state.state === "connected" ? status.state.connection : undefined;
}

type Spend =
  | { state: "pending" }
  | { state: "uncertain"; message: string; sentAt: number; previous: number | null }
  | { state: "failed" | "spent"; message: string };

class MachineSpends {
  savingPrices = false;
  spends = new Map<string, Spend>();
  version = 0;
  listeners = new Set<() => void>();
}

const workspaces = new WeakMap<
  NonNullable<SessionSource["forMachine"]>,
  Map<string, MachineSpends>
>();

function machineSpends(source: SessionSource, machine?: string) {
  if (!source.forMachine || !machine) return new MachineSpends();
  let machines = workspaces.get(source.forMachine);
  if (!machines) {
    machines = new Map();
    workspaces.set(source.forMachine, machines);
  }
  let shared = machines.get(machine);
  if (!shared) {
    shared = new MachineSpends();
    machines.set(machine, shared);
  }
  return shared;
}

export type Setting = "continueAfterLimit" | "snoozeUntilLimit";

export function banked(agent: Agent, reading?: AgentLimits) {
  return agent.state === "ready" &&
    agent.capabilities.limits &&
    agent.capabilities.spendReset &&
    reading?.agent === agent.id &&
    reading.state === "ok" &&
    reading.spendReset
    ? (reading.limits?.banked ?? 0)
    : 0;
}

function withPrevious(entry: AgentLimits, last?: AgentLimits): AgentLimits {
  if ((entry.state === "waiting" || entry.state === "failed") && !entry.limits && last?.limits)
    return { ...entry, limits: last.limits, readAt: last.readAt };
  return entry;
}

export class Usage {
  readonly source: SessionSource;
  readonly #machine?: string;
  readonly #shared: MachineSpends;
  constructor(source: SessionSource) {
    this.source = source;
    const status = source.getConnection();
    this.#machine = source
      .getState()
      ?.machines.find(
        (row) => row.connection === status && source.forMachine?.(row.id) === source,
      )?.id;
    this.#shared = machineSpends(source, this.#machine);
  }
  entries = new Map<string, AgentLimits>();
  get spends() {
    return this.#shared.spends;
  }
  writes = new Map<Setting, "pending" | Failure>();
  failure?: Failure;
  loading = false;
  #connection?: number;
  #partial: Set<string> | undefined = new Set();
  currentReading(id: string) {
    return !this.#partial || this.#partial.has(id);
  }
  #request?: { forced: boolean; again: boolean; changed: Set<string>; updated: Set<string> };
  #timer?: ReturnType<typeof setTimeout>;
  #due?: number;
  snapshot = () => this.#shared.version;
  subscribe = (listener: () => void) => {
    this.#shared.listeners.add(listener);
    return () => {
      this.#shared.listeners.delete(listener);
    };
  };
  #notify() {
    this.#shared.version++;
    for (const listener of this.#shared.listeners) listener();
  }

  #current() {
    return (
      this.#connection !== undefined &&
      this.#connection === connectionId(this.source.getConnection())
    );
  }

  show(connection: number) {
    this.#connection = connection;
    this.#partial = new Set();
    listAgents(this.source);
    void this.read();
    return () => {
      clearTimeout(this.#timer);
      this.#connection = undefined;
      this.#request = undefined;
    };
  }

  #schedule() {
    if (!this.#current() || this.#request) return;
    const waiting = [...this.entries.values()].some((entry) => entry.state === "waiting");
    const delay = waiting ? 10_000 : 300_000;
    const due = Date.now() + delay;
    if (this.#due !== undefined && this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => void this.read(), delay);
  }

  async read(forced = false): Promise<void> {
    if (!this.#current()) return;
    if (this.#request) {
      if (forced && !this.#request.forced) this.#request.again = true;
      return;
    }
    clearTimeout(this.#timer);
    this.#due = undefined;
    const changed = new Set<string>();
    for (const [id, spend] of this.spends) if (spend.state === "pending") changed.add(id);
    const request = { forced, again: false, changed, updated: new Set<string>() };
    this.#request = request;
    this.loading = true;
    this.failure = undefined;
    this.#notify();
    const reply = await this.source.usageLimits(forced ? { refresh: true } : {});
    if (this.#request !== request || !this.#current()) return;
    this.#request = undefined;
    this.loading = false;
    if (reply.ok) {
      this.#partial = undefined;
      const next = new Map<string, AgentLimits>();
      for (const entry of reply.value.agents) {
        const id = entry.agent;
        if (changed.has(id)) continue;
        next.set(id, withPrevious(entry, this.entries.get(id)));
        const spend = this.spends.get(id);
        if (
          entry.state === "ok" &&
          entry.limits &&
          spend?.state === "uncertain" &&
          forced &&
          entry.readAt !== null &&
          entry.readAt >= spend.sentAt &&
          (spend.previous === null || entry.readAt > spend.previous)
        )
          this.spends.delete(id);
      }
      for (const id of changed) {
        const held = this.entries.get(id);
        if (held) next.set(id, held);
      }
      this.entries = next;
    } else {
      this.#partial = request.updated;
      this.failure = reply.failure;
    }
    if (request.again) return this.read(true);
    this.#notify();
    this.#schedule();
  }

  offer(agent: Agent) {
    const entry = this.entries.get(agent.id);
    if (
      !this.#current() ||
      !this.currentReading(agent.id) ||
      this.spends.get(agent.id)?.state === "uncertain" ||
      !banked(agent, entry)
    )
      return;
    return entry;
  }

  async spend(
    agent: Agent,
    entry: AgentLimits,
    target?: { name: string; connection: number; session?: string },
  ) {
    const id = agent.id;
    const state = this.source.getState();
    if (!state || (target && target.connection !== this.#connection)) return;
    if (this.source.forMachine) {
      const machine = state.machines.find((row) => row.id === this.#machine);
      if (
        !machine?.active ||
        (state.filter && state.filter !== machine.id) ||
        (target && machine.name !== target.name)
      )
        return;
    }
    if (target?.session) {
      const current = state.sessions.find((row) => row.id === target.session);
      if (!current?.limitWait || current.archivedAt !== null || current.agent !== id) return;
    }
    const list = currentAgentList(this.source);
    if (
      list.status !== "listed" ||
      !list.agents.includes(agent) ||
      this.offer(agent) !== entry ||
      this.spends.get(id)?.state === "pending"
    )
      return;
    const connection = this.#connection;
    this.spends.set(id, { state: "pending" });
    this.#request?.changed.add(id);
    const sentAt = Date.now();
    const pending = this.source.spendReset({ agent: id });
    this.#notify();
    const reply = await pending;
    if (reply === staleReset) {
      this.spends.delete(id);
    } else if (
      reply.ok &&
      reply.value.agent === id &&
      connection === connectionId(this.source.getConnection())
    ) {
      this.entries.set(id, withPrevious(reply.value, entry));
      this.#partial?.add(id);
      this.#request?.updated.add(id);
      this.spends.set(id, {
        state: "spent",
        message:
          reply.value.state === "failed"
            ? "One banked reset was spent, but the new reading failed."
            : "One banked reset was spent.",
      });
    } else if (!reply.ok && reply.failure.code !== undefined) {
      this.spends.set(id, { state: "failed", message: reply.failure.message });
    } else {
      this.spends.set(id, {
        state: "uncertain",
        sentAt,
        previous: entry.readAt,
        message: `${reply.ok ? "" : reply.failure.message + ". "}It is not known whether the reset was spent. Refresh usage before spending again.`,
      });
    }
    this.#notify();
    this.#schedule();
  }

  get savingPrices() {
    return this.#shared.savingPrices;
  }
  async savePrices(priceOverrides: PriceRow[]) {
    if (this.#shared.savingPrices) return;
    this.#shared.savingPrices = true;
    this.#notify();
    try {
      return await this.source.updateSettings({ priceOverrides });
    } finally {
      this.#shared.savingPrices = false;
      this.#notify();
    }
  }

  async write(key: Setting, value: boolean) {
    if (
      !this.#current() ||
      this.writes.get(key) === "pending" ||
      this.source.getState()?.settings?.[key] === undefined
    )
      return;
    this.writes.set(key, "pending");
    this.#notify();
    const result = await this.source.updateSettings(
      key === "continueAfterLimit" ? { continueAfterLimit: value } : { snoozeUntilLimit: value },
    );
    if (result.ok) this.writes.delete(key);
    else this.writes.set(key, result.failure);
    this.#notify();
  }
}

const stores = new WeakMap<SessionSource, Usage>();

export function usageOf(source: SessionSource) {
  let usage = stores.get(source);
  if (!usage) {
    usage = new Usage(source);
    stores.set(source, usage);
  }
  return usage;
}

export function useUsage(usage: Usage) {
  useSyncExternalStore(usage.subscribe, usage.snapshot, usage.snapshot);
}

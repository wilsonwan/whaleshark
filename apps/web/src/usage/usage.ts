import type { AgentLimits } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { currentAgentList, listAgents } from "../new-session/agents";
import type { Agent, ConnectionStatus, SessionSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Failure } from "../sessions/project-actions";

export function connectionId(status: ConnectionStatus) {
  if (status.source === "sample") return 0;
  return ready(status) && status.state.state === "connected" ? status.state.connection : undefined;
}

type Spend = { state: "pending" } | { state: "uncertain" | "failed" | "spent"; message: string };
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
  constructor(source: SessionSource) {
    this.source = source;
  }
  entries = new Map<string, AgentLimits>();
  spends = new Map<string, Spend>();
  writes = new Map<Setting, "pending" | Failure>();
  failure?: Failure;
  loading = false;
  #connection?: number;
  currentReading = false;
  #request?: { forced: boolean; again: boolean; changed: Set<string> };
  #timer?: ReturnType<typeof setTimeout>;
  #version = 0;
  #listeners = new Set<() => void>();
  snapshot = () => this.#version;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  #notify() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  #current() {
    return (
      this.#connection !== undefined &&
      this.#connection === connectionId(this.source.getConnection())
    );
  }

  show(connection: number) {
    this.#connection = connection;
    this.currentReading = false;
    listAgents(this.source);
    void this.read();
    return () => {
      clearTimeout(this.#timer);
      this.#connection = undefined;
      this.#request = undefined;
    };
  }

  #schedule() {
    clearTimeout(this.#timer);
    if (!this.#current() || this.#request) return;
    const waiting = [...this.entries.values()].some((entry) => entry.state === "waiting");
    this.#timer = setTimeout(() => void this.read(), waiting ? 10_000 : 300_000);
  }

  async read(forced = false): Promise<void> {
    if (!this.#current()) return;
    if (this.#request) {
      if (forced && !this.#request.forced) this.#request.again = true;
      return;
    }
    clearTimeout(this.#timer);
    const changed = new Set<string>();
    for (const [id, spend] of this.spends) if (spend.state === "pending") changed.add(id);
    const request = { forced, again: false, changed };
    this.#request = request;
    this.loading = true;
    this.failure = undefined;
    this.#notify();
    const reply = await this.source.usageLimits(forced ? { refresh: true } : {});
    if (this.#request !== request || !this.#current()) return;
    this.#request = undefined;
    this.loading = false;
    if (reply.ok) {
      this.currentReading = true;
      const next = new Map<string, AgentLimits>();
      for (const entry of reply.value.agents) {
        const id = entry.agent;
        if (changed.has(id)) continue;
        next.set(id, withPrevious(entry, this.entries.get(id)));
        if (
          entry.state === "ok" &&
          entry.limits &&
          this.spends.get(id)?.state === "uncertain" &&
          forced
        )
          this.spends.delete(id);
      }
      for (const id of changed) {
        const held = this.entries.get(id);
        if (held) next.set(id, held);
      }
      this.entries = next;
    } else if (!changed.size) {
      this.currentReading = false;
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
      !this.currentReading ||
      this.spends.get(agent.id)?.state === "uncertain" ||
      !banked(agent, entry)
    )
      return;
    return entry;
  }

  async spend(agent: Agent, entry: AgentLimits) {
    const id = agent.id;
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
    this.#notify();
    const reply = await this.source.spendReset({ agent: id });
    if (
      reply.ok &&
      reply.value.agent === id &&
      connection === connectionId(this.source.getConnection())
    ) {
      this.entries.set(id, withPrevious(reply.value, entry));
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
        message: `${reply.ok ? "" : reply.failure.message + ". "}It is not known whether the reset was spent. Refresh usage before spending again.`,
      });
    }
    this.#notify();
    this.#schedule();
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

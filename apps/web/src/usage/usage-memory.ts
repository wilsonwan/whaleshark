import type { AgentLimits } from "@whaleshark/protocol";
import {
  sameEntries,
  type ConnectionStatus,
  type MachineSettings,
  type SessionSource,
} from "../sessions";
import type { Query, Report } from "./report";
import { connectionId, machineSettings } from "./usage";

export interface Machine {
  id: string;
  name: string;
  source: SessionSource;
  connection: number;
  version: string;
}

export type Choices = ReadonlyMap<string, { machine: Machine; answers: Record<string, boolean> }>;

const settingsKeys = new WeakMap<MachineSettings, string>();

function settingsKey(settings: MachineSettings | null) {
  if (!settings) return "";
  let key = settingsKeys.get(settings);
  if (key === undefined) {
    key = JSON.stringify([
      settings.usageSources &&
        Object.entries(settings.usageSources).sort(([a], [b]) => a.localeCompare(b)),
      settings.priceOverrides ?? [],
      settings.modelAliases ?? [],
    ]);
    settingsKeys.set(settings, key);
  }
  return key;
}

export function singleId(connection: ConnectionStatus) {
  return connection.source === "sample" ? "local" : connection.state.machine;
}

export function machineOf(root: SessionSource, id: string, name: string): Machine | undefined {
  const state = root.getState();
  const listed = state?.machines.find((m) => m.id === id);
  const single = state?.filter === undefined;
  const status = single ? root.getConnection() : listed?.connection;
  if (!status || (single ? singleId(status) !== id : !listed?.active)) return;
  const connection = connectionId(status);
  if (connection === undefined) return;
  const source = root.forMachine?.(id) ?? root;
  const server =
    status.source === "server" && status.state.state === "connected"
      ? [status.state.socket, status.state.server]
      : null;
  const version =
    JSON.stringify([connection, listed?.serverId, server]) +
    settingsKey(machineSettings(state, id));
  return { id, name, source, connection, version };
}

export interface Period {
  days: number;
  agent: string;
  by: Query["by"];
}

export type Answer =
  | { report: Report; dates: number[]; truncated?: boolean; previousRows?: boolean }
  | { agents: AgentLimits[] };

const keyOf = (id: string, period: Period | null) =>
  JSON.stringify(period ? [id, period.days, period.agent, period.by] : [id]);

interface Saved {
  machine: Machine;
  answer: Answer;
  size: number;
}

export const usageBudget = { answers: 48, characters: 6_000_000 };

export function sameComputer(before: Machine, now: Machine | undefined) {
  return now?.id === before.id && now.source === before.source && now.version === before.version;
}

export function samePrices(before: Report, now: Report) {
  return before.pricesAsOf === now.pricesAsOf && before.overridden === now.overridden;
}

export class UsageMemory {
  #root: SessionSource;
  #answers = new Map<string, Saved>();
  #unused = new Set<string>();
  #size = 0;
  #stop?: () => void;

  constructor(root: SessionSource) {
    this.#root = root;
  }

  current(machine: Machine) {
    return sameComputer(machine, machineOf(this.#root, machine.id, machine.name));
  }

  has(machine: Machine, period: Period) {
    const saved = this.#answers.get(keyOf(machine.id, period));
    return !!saved && sameComputer(saved.machine, machine);
  }

  read(machine: Machine, period: Period | null) {
    const key = keyOf(machine.id, period);
    const saved = this.#answers.get(key);
    if (!saved || !sameComputer(saved.machine, machine)) return;
    this.#unused.delete(key);
    this.#answers.delete(key);
    this.#answers.set(key, saved);
    return saved.answer;
  }

  keep(machine: Machine, period: Period | null, answer: Answer, ahead = false) {
    if (!this.current(machine)) return;
    if ("report" in answer) {
      for (const saved of this.#answers.values()) {
        if (saved.machine.id !== machine.id || !("report" in saved.answer)) continue;
        if (!samePrices(saved.answer.report, answer.report)) this.forget(machine.id);
        break;
      }
    } else {
      const choices = machineSettings(this.#root.getState(), machine.id)?.usageSources;
      if (answer.agents.some((r) => r.choice === "no" && choices?.[r.agent] !== false))
        this.forget(machine.id);
    }
    const key = keyOf(machine.id, period);
    this.#remove(key);
    const size = key.length + machine.version.length + JSON.stringify(answer).length;
    if (size > usageBudget.characters) return;
    this.#watch();
    this.#answers.set(key, { machine, answer, size });
    if (ahead) this.#unused.add(key);
    this.#size += size;
    while (this.#answers.size > usageBudget.answers || this.#size > usageBudget.characters) {
      this.#remove(this.#unused.values().next().value ?? this.#answers.keys().next().value!);
    }
  }

  forget(id: string) {
    for (const [key, { machine }] of this.#answers) if (machine.id === id) this.#remove(key);
  }

  #remove(key: string) {
    const prior = this.#answers.get(key);
    if (!prior) return;
    this.#size -= prior.size;
    this.#answers.delete(key);
    this.#unused.delete(key);
    if (!this.#answers.size) {
      this.#stop?.();
      this.#stop = undefined;
    }
  }

  #watch() {
    if (this.#stop) return;
    const prune = () => {
      const seen = new Set<string>();
      for (const { machine } of this.#answers.values()) {
        if (seen.has(machine.id)) continue;
        seen.add(machine.id);
        if (!this.current(machine)) this.forget(machine.id);
      }
    };
    let rows = this.#root.getState()?.machines;
    const stopChanges = this.#root.subscribe(({ settings, machines, retired }) => {
      for (const id of retired ?? []) this.forget(id);
      if (settings !== undefined || (machines && (!rows || !sameEntries(rows, machines)))) prune();
      if (machines) rows = machines;
    });
    const stopConnection = this.#root.subscribeConnection(prune);
    this.#stop = () => {
      stopChanges();
      stopConnection();
    };
  }
}

const memories = new WeakMap<SessionSource, UsageMemory>();

export function usageMemory(root: SessionSource) {
  let memory = memories.get(root);
  if (!memory) {
    memory = new UsageMemory(root);
    memories.set(root, memory);
  }
  return memory;
}

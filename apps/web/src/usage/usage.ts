import { ready } from "../sessions";
import type { AgentLimits } from "@whaleshark/protocol";
import type { Agent, ConnectionStatus, SourceState } from "../sessions";

export type Directory = Pick<SourceState, "machines" | "settings" | "filter">;

export function machineSettings(state: Directory | null | undefined, machine: string) {
  if (!state) return null;
  return state.filter === undefined
    ? state.settings
    : (state.machines.find((row) => row.id === machine)?.settings ?? null);
}

export function connectionId(status: ConnectionStatus) {
  if (status.source === "sample") return 0;
  return ready(status) && status.state.state === "connected" ? status.state.connection : undefined;
}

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

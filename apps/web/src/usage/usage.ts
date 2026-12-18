import type { AgentLimits } from "@whaleshark/protocol";
import type { Agent, ConnectionStatus } from "../sessions/data";
import { ready } from "../sessions/merged-source";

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

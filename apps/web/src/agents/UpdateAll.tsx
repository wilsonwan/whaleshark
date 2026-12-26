import { agentUpdatesFeature } from "@whaleshark/protocol";
import { hasFeature, useConnection, type Agent } from "../sessions";
import { Button } from "../ui/Button";
import type { Setups } from "./runs";

export function useUpdateAll(setups: Setups, agents: readonly Agent[]) {
  if (!hasFeature(useConnection(), agentUpdatesFeature)) return null;
  const updates = availableUpdates(setups, agents);
  return updates.length >= 2 ? (
    <Button onClick={() => void setups.updateAll(updates)}>Update all</Button>
  ) : null;
}

export function availableUpdates(setups: Setups, agents: readonly Agent[]) {
  return agents.filter(
    (agent) =>
      agent.state === "outdated" &&
      agent.setup?.install?.command &&
      agent.setup.install.unattended &&
      !setups.reason(agent.id, "install", true),
  );
}

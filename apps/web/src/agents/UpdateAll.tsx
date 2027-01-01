import { agentUpdatesFeature } from "@whaleshark/protocol";
import {
  hasFeature,
  useConnection,
  useSourceState,
  type Agent,
  type MachineSettings,
} from "../sessions";
import { Button } from "../ui/Button";
import { updating } from "./setup";
import { isRemoved } from "./details";
import type { Setups } from "./runs";

export function useUpdateAll(setups: Setups, agents: readonly Agent[]) {
  const settings = useSourceState()?.settings;
  if (!hasFeature(useConnection(), agentUpdatesFeature)) return null;
  const updates = availableUpdates(setups, agents, settings);
  return updates.length >= 2 ? (
    <Button onClick={() => void setups.updateAll(updates)}>Update all</Button>
  ) : null;
}

/** The agents that can be updated together. A removed one is left alone. */
export function availableUpdates(
  setups: Setups,
  agents: readonly Agent[],
  settings: MachineSettings | null | undefined,
) {
  return agents.filter(
    (agent) =>
      updating(agent) &&
      !isRemoved(settings, agent.id) &&
      agent.setup?.install?.command &&
      agent.setup.install.unattended &&
      !setups.reason(agent.id, "install", true),
  );
}

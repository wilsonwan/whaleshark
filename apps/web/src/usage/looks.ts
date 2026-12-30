import { useAgentColours, useAgentLooks } from "../agent-line";
import { agentColor, agentName } from "./dashboard";

export const plansLook = "grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3";

/** The name of an agent in Usage: the person's own, or the usual one. */
export function useAgentNames(): (agent: string) => string {
  const look = useAgentLooks();
  return (agent) => look(agent).name ?? agentName(agent);
}

/** The colour of an agent's line and bars: the person's own, or the usual one. */
export function useLineColours(): (agent: string) => string {
  const own = useAgentColours();
  return (agent) => own(agent) ?? agentColor(agent);
}

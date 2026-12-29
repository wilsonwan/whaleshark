import type { AgentDetails, AgentLook } from "@whaleshark/protocol";
import { ready, useMaybeFromSource, type SourceState } from "../sessions";
import { useMarkColour } from "../theme";

/** The choices of the computer in use, or those of another connected one while it has none. */
function detailsOf(state: SourceState | undefined): AgentDetails | undefined {
  return (
    state?.settings?.agentDetails ??
    state?.machines.find((row) => ready(row.connection) && row.settings?.agentDetails)?.settings
      ?.agentDetails
  );
}

const none: AgentLook = {};

/** The name and the colour a person gave each agent. */
export function useAgentLooks(): (agent: string) => AgentLook {
  const details = useMaybeFromSource(detailsOf);
  return (agent) => details?.[agent] ?? none;
}

/** The colours people gave agents, as marks are drawn in them. Undefined for the usual look. */
export function useAgentColours(): (agent: string) => string | undefined {
  const look = useAgentLooks();
  const drawn = useMarkColour();
  return (agent) => {
    const { colour } = look(agent);
    return colour && drawn(colour);
  };
}

/** The colour a person gave the agent, as a mark is drawn in it. Undefined for its usual look. */
export function useAgentColour(agent: string): string | undefined {
  const colour = useMaybeFromSource((state) => detailsOf(state)?.[agent]?.colour);
  const drawn = useMarkColour();
  return colour && drawn(colour);
}

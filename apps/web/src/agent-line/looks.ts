import type { AgentDetails, AgentLook } from "@whaleshark/protocol";
import { useCallback } from "react";
import { connected, useMaybeFromSource, type SourceState } from "../sessions";
import { useMarkColour } from "../theme";

/**
 * The choices of the computer in use, or of another one while it has none. What a connected
 * computer has comes before what one had that is away.
 */
function detailsOf(state: SourceState | undefined): AgentDetails | undefined {
  if (!state) return undefined;
  const keeping = state.machines.filter(({ settings }) => settings?.agentDetails);
  const inUse = keeping.find(({ settings }) => settings === state.settings);
  const found =
    inUse && connected(inUse) ? inUse : (keeping.find(connected) ?? inUse ?? keeping[0]);
  return (found ?? state).settings?.agentDetails;
}

const none: AgentLook = {};

/** The name and the colour a person gave each agent. */
export function useAgentLooks(): (agent: string) => AgentLook {
  const details = useMaybeFromSource(detailsOf);
  return useCallback((agent: string) => details?.[agent] ?? none, [details]);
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

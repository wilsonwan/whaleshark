import { createContext, useContext } from "react";
import type { AgentMessage } from "./model";

const AgentContext = createContext<{
  id: string;
  name: string;
  replyName?: (item: AgentMessage) => string;
} | null>(null);

export const SessionAgentProvider = AgentContext.Provider;

/** The agent of the session whose timeline this is, or null outside one. */
export function useSessionAgent() {
  return useContext(AgentContext);
}

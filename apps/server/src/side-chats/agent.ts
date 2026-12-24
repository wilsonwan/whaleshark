import type { AgentAdapter } from "../adapter.ts";

export function hasSideChats(adapter: AgentAdapter): boolean {
  return !!adapter.copies && !!adapter.onlyTools && adapter.tools !== undefined;
}

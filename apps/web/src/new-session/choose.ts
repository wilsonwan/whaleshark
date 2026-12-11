import type { Agent } from "../sessions/data";
import type { Project } from "../sessions/model";

/** The project the view starts on: the one remembered while it exists, else the first listed. */
export function startingProject(
  projects: readonly Project[],
  remembered: string | null,
): string | null {
  const kept = projects.find((project) => project.id === remembered);
  return (kept ?? projects[0])?.id ?? null;
}

/** An agent can run only when it is ready. */
export const canRun = (agent: Agent) => agent.state === "ready";

/** The agent the view starts on: the one remembered while it is ready, else the first ready. */
export function startingAgent(agents: readonly Agent[], remembered: string | null): string | null {
  const kept = agents.find((agent) => agent.id === remembered && canRun(agent));
  return (kept ?? agents.find(canRun))?.id ?? null;
}

import type { Agent } from "../sessions/data";
import type { Project } from "../sessions/model";

export function startingProject(
  projects: readonly Project[],
  remembered: string | null,
): string | null {
  const kept = projects.find((project) => project.id === remembered);
  return (kept ?? projects[0])?.id ?? null;
}

export const canRun = (agent: Agent) => agent.state === "ready";

export function startingAgent(agents: readonly Agent[], remembered: string | null): string | null {
  const kept = agents.find((agent) => agent.id === remembered && canRun(agent));
  return (kept ?? agents.find(canRun))?.id ?? null;
}

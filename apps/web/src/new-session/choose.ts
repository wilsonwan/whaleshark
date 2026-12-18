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

/** The agents a picker lists: those installed, and `keep` though it is not, so a choice in use stays. */
export function pickable(agents: readonly Agent[], keep?: string | null): Agent[] {
  return agents.filter((agent) => agent.state !== "missing" || agent.id === keep);
}

/** The remembered agent while it is listed, else the first that can run, else the first listed. */
export function newSessionAgent(
  agents: readonly Agent[],
  remembered: string | null,
): string | null {
  const kept = agents.find((agent) => agent.id === remembered);
  return (kept ?? agents.find(canRun) ?? agents[0])?.id ?? null;
}

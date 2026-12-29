import { chosenModel, findModel, useAgentLooks } from "../../agent-line";
import { knownAgent, useAgentList, useModelLists, useRefreshModelLists } from "../../new-session";
import { useSource } from "../../sessions";
import { agentName } from "../../usage";
import type { ProjectUsage, UsedModel } from "./figures";

const modelsOf = ({ coordinator, threads }: ProjectUsage) =>
  [coordinator, ...threads].flatMap(({ models }) => models);

export function useUsedNames(report: ProjectUsage | undefined, away: boolean) {
  const source = useSource();
  const look = useAgentLooks();
  const listOf = useModelLists(source);
  useAgentList(source);
  const named = report
    ? modelsOf(report).filter(({ agent, model }) => chosenModel(agent, model) !== null)
    : [];
  const agents = [...new Set(named.map(({ agent }) => agent))];
  useRefreshModelLists(source, agents, !away && agents.length > 0);
  return ({ agent, model }: UsedModel) => {
    const id = chosenModel(agent, model);
    const shown = id === null ? "Default model" : (findModel(listOf(agent), id)?.name ?? id);
    const name = look(agent).name ?? knownAgent(source, agent)?.name ?? agentName(agent);
    return `${name}, ${shown}`;
  };
}

import { useState } from "react";
import {
  canRun,
  memoryFor,
  pickedIn,
  startingAgent,
  useAgentList,
  useListAgentsWhenShown,
} from "../new-session";
import { useSource, useSourceState, type Agent } from "../sessions";
import { newSessionAgent } from "../settings";
import { useChoice } from "./choice";

const none: readonly Agent[] = [];

/** The agents of the source's connection, and the one that new sessions start with. */
export function useStartAgent(machine: string) {
  const source = useSource();
  useListAgentsWhenShown(source, "start");
  const { list, reload } = useAgentList(source);
  const [listed, setListed] = useState({ source, agents: none, known: false });
  if (listed.source !== source) setListed({ source, agents: none, known: false });
  else if (list.status === "listed" && list.agents !== listed.agents)
    setListed({ source, agents: list.agents, known: true });
  const { agents, known } = listed;
  const preferences = useSourceState()?.settings?.agentPreferences;
  const ready = agents.filter(
    (agent) => canRun(agent) && !agent.signInUnknown && !preferences?.[agent.id]?.off,
  );
  const setting = useChoice(newSessionAgent);
  const [first, setFirst] = useState<string | null>(null);
  const isReady = (id: string | null | undefined) => ready.some((agent) => agent.id === id);
  const saved = setting.value?.agent;
  const automatic = startingAgent(
    ready,
    isReady(first) ? first : (pickedIn(memoryFor(machine)).model?.agent ?? null),
  );
  if (automatic !== null && automatic !== first) setFirst(automatic);
  const chosen = saved !== undefined && isReady(saved) ? saved : automatic;
  const defaults = (agent: string) => ({
    agent,
    model: preferences?.[agent]?.startWith ?? null,
    thinkingLevel: null,
    fast: false,
  });
  const choose = (agent: string) => {
    setFirst(agent);
    setting.choose(defaults(agent));
  };
  return {
    list,
    reload,
    agents,
    known,
    ready: ready.length > 0,
    chosen: ready.find((agent) => agent.id === chosen) ?? null,
    choice:
      chosen === null ? null : setting.value?.agent === chosen ? setting.value : defaults(chosen),
    problem: setting.problem,
    choose,
    /** Saves the agent that was chosen by itself, unless the server has a choice already. */
    keep() {
      if (chosen !== null && setting.known && setting.value === null) choose(chosen);
    },
  };
}

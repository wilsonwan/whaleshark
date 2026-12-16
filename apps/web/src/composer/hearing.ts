import { chosenModel, defaultModel, findModel } from "../agent-line/choices";
import { useModelList } from "../new-session/models";
import type { AgentCapabilities, Model, SessionSource } from "../sessions/data";

/**
 * Whether the agent, or the model it runs for the session, hears recordings. It reads the listing
 * the model picker keeps and starts none of its own.
 */
export function useHearing(
  source: SessionSource,
  agent: string,
  model: string | null,
  capabilities: AgentCapabilities,
): { hears: boolean; model: Model | undefined } {
  const { list } = useModelList(source, agent, false);
  const chosen = chosenModel(agent, model);
  const running = chosen === null ? defaultModel(list) : findModel(list, chosen);
  return { hears: capabilities.audio || !!running?.audio, model: running };
}

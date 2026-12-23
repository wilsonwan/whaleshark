import type { NewSessionAgent } from "@whaleshark/protocol";
import { permissionModes, type OfferedMode, type PermissionMode } from "../permissions";
import { chosenModel, defaultModel, findModel } from "../agent-line/choices";
import { useKnownAgent } from "./agents";
import { useSourceState, type Agent, type SessionSource } from "../sessions";
import { canRun, newSessionAgent } from "./choose";
import type { NewSessionMemory } from "./memory";
import { useModelList, type ModelList } from "./models";

export type AgentChoice = Pick<NewSessionAgent, "agent" | "model"> & {
  level: string | null;
  fast: boolean;
};

/** Why new sessions do not start with the agent and model that are set. */
export type PresetProblem = "missing" | "cannot-run" | "no-model";

export interface Preset {
  choice: AgentChoice | null;
  /** The agent as it is listed, if it is. */
  agent: Agent | undefined;
  models: ModelList;
  reload: () => void;
  problem: PresetProblem | null;
}

function problemOf(
  { agent: id, model }: AgentChoice,
  agents: readonly Agent[] | null,
  models: ModelList,
): PresetProblem | null {
  if (!agents) return null;
  const agent = agents.find((entry) => entry.id === id);
  if (!agent) return "missing";
  if (!canRun(agent)) return "cannot-run";
  if (model === null) return null;
  return !agent.capabilities.models || (models.status === "listed" && !findModel(models, model))
    ? "no-model"
    : null;
}

/** The agent and model set for new sessions on the source's server. Null agents are not listed yet. */
export function usePreset(source: SessionSource, agents: readonly Agent[] | null): Preset {
  const set = useSourceState()?.settings?.newSessionAgent;
  const agent = agents?.find((entry) => entry.id === set?.agent);
  const { list, reload } = useModelList(
    source,
    set?.agent ?? "",
    !!agent && canRun(agent) && agent.capabilities.models,
  );
  const choice = set
    ? { agent: set.agent, model: set.model, level: set.thinkingLevel, fast: set.fast }
    : null;
  return {
    choice,
    agent,
    models: list,
    reload,
    problem: choice && problemOf(choice, agents, list),
  };
}

/** The models of the agent chosen, listed once when it is the one that is set. */
export function useModelsOf(
  source: SessionSource,
  agent: Agent | undefined,
  preset: Preset,
  wanted = true,
) {
  const same = agent !== undefined && agent.id === preset.agent?.id && canRun(agent);
  const own = useModelList(
    source,
    agent?.id ?? "",
    wanted && !same && !!agent?.capabilities.models,
  );
  return same ? { list: preset.models, reload: preset.reload } : own;
}

/**
  What a new session starts with: the pick for the session being prepared, then what is set while it
  is listed, then the last pick, and at last the first agent that can run with its own default.
*/
export function startingChoice(
  agents: readonly Agent[],
  { agent, pickedModel, prepared }: Pick<NewSessionMemory, "agent" | "pickedModel" | "prepared">,
  { choice, problem }: Pick<Preset, "choice" | "problem">,
): AgentChoice | null {
  const picked = prepared && agents.some((entry) => entry.id === agent);
  const usable = problem === null || problem === "cannot-run";
  if (!picked && choice && usable && agents.some((entry) => entry.id === choice.agent))
    return choice;
  const id = newSessionAgent(agents, agent);
  if (id === null) return null;
  const last = pickedModel?.agent === id ? pickedModel : undefined;
  return {
    agent: id,
    model: last?.model ?? null,
    level: last?.level ?? null,
    fast: last?.fast ?? false,
  };
}

/**
 * Says that a pick brought from another connection could not be kept on this one, and what is used
 * instead. Null while it is kept, or while the models are not listed yet.
 */
export function carriedText(
  pick: NewSessionMemory["pickedModel"],
  choice: AgentChoice | null,
  models: ModelList,
  place: string,
  using: string | undefined,
): string | null {
  if (!pick || !choice || using === undefined) return null;
  if (choice.agent === pick.agent) {
    if (pick.model === null || models.status !== "listed") return null;
    if (findModel(models, pick.model)) return null;
  }
  return `${pick.name ?? pick.model ?? pick.agent} is not on ${place}; using ${using}.`;
}

/**
 * The mode the person picked, while the agent offers it. A pick brought from another connection
 * also applies to the agent used here, falling back to the strictest mode it offers.
 */
export function pickedMode(
  picked: NewSessionMemory["picked"],
  agent: string | null,
  offered: readonly OfferedMode[],
  carried: boolean,
): PermissionMode | null {
  if (!picked) return null;
  const offers = (mode: PermissionMode) => offered.some((entry) => entry.mode === mode);
  if (picked.agent === agent && offers(picked.mode)) return picked.mode;
  if (!carried) return null;
  if (offers(picked.mode)) return picked.mode;
  return permissionModes.find(offers) ?? null;
}

/** The name of an agent, or its id until it has been listed. */
export const useAgentName = (source: SessionSource, agent: string) =>
  useKnownAgent(source, agent)?.name ?? agent;

/**
  The name of a saved choice of model and thinking level, such as "Opus 5.6 · High". Lists the
  agent's models only when they are not listed yet, and gives the id until then.
*/
export function useModelName(
  source: SessionSource,
  agent: string,
  model: string | null,
  level: string | null,
) {
  const id = chosenModel(agent, model);
  const capable = !!useKnownAgent(source, agent)?.capabilities.models;
  const { list } = useModelList(source, agent, false);
  useModelList(source, agent, id !== null && capable && list.status !== "listed");
  const found = id === null ? defaultModel(list) : findModel(list, id);
  const levelName = level && (found?.levels?.find((entry) => entry.id === level)?.name ?? level);
  return [id === null ? "Default model" : (found?.name ?? id), levelName]
    .filter(Boolean)
    .join(" · ");
}

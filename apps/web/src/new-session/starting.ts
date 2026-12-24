import type { NewSessionAgent } from "@whaleshark/protocol";
import { modeName, type OfferedMode, type PermissionMode, startingMode } from "../permissions";
import { chosenModel, defaultModel, findModel } from "../agent-line/choices";
import { useKnownAgent } from "./agents";
import { useSourceState, type Agent, type SessionSource } from "../sessions";
import { automaticAgent, canRun } from "./choose";
import type { PickedModel } from "./kept-choices";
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

/**
  The agent and model that new sessions start with on the source's server: those chosen for the
  project, and those of the computer where it cannot offer them. Null agents are not listed yet.
*/
export function usePreset(
  source: SessionSource,
  agents: readonly Agent[] | null,
  ofProject?: NewSessionAgent,
): Preset {
  const own = usePresetOf(source, agents, ofProject);
  const ofComputer = usePresetOf(source, agents, useSourceState()?.settings?.newSessionAgent);
  return own.choice && isOffered(own) ? own : ofComputer;
}

const isOffered = ({ problem, agent }: Preset) =>
  problem === null || (problem === "cannot-run" && agent?.state !== "missing");

export function usePresetOf(
  source: SessionSource,
  agents: readonly Agent[] | null,
  set: NewSessionAgent | null | undefined,
): Preset {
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
  What a new session starts with: what was picked while its agent is listed, then what is set while
  it is listed, then what was used last while its agent can run, and at last the first agent that
  can run with its own default.
*/
export function startingChoice(
  agents: readonly Agent[],
  picked: PickedModel | undefined,
  { choice, problem }: Pick<Preset, "choice" | "problem">,
  used: AgentChoice | null = null,
): AgentChoice | null {
  const listed = (id: string) => agents.some((entry) => entry.id === id);
  if (picked && listed(picked.agent)) {
    const { agent, model, level, fast = false } = picked;
    return { agent, model, level, fast };
  }
  const usable = problem === null || problem === "cannot-run";
  if (choice && usable && listed(choice.agent)) return choice;
  if (used && agents.some((entry) => entry.id === used.agent && canRun(entry))) return used;
  const id = automaticAgent(agents);
  return id === null ? null : { agent: id, model: null, level: null, fast: false };
}

/**
 * Says that a pick brought from another connection could not be kept on this one, and what is used
 * instead. Null while it is kept, or while the models are not listed yet.
 */
export function carriedText(
  pick: PickedModel | undefined,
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
 * The mode a new session starts in, and a line where that is not the wanted one: the picked mode,
 * or the default where none was picked. No mode while the agent offers none as strict, until the
 * person picks one.
 */
export function modeToStart(
  picked: PermissionMode | undefined,
  preferred: string | null,
  { name, modes }: { name: string; modes: readonly OfferedMode[] | null },
): { mode: PermissionMode | null; note: string | null } {
  const wanted = picked ?? preferred;
  const mode = startingMode(
    (modes ?? []).map((entry) => entry.mode),
    wanted,
  );
  if (!modes?.length || wanted === null || mode === wanted) return { mode, note: null };
  if (mode === null)
    return {
      mode,
      note: `${name} does not offer ${modeName(wanted)}. Choose a permission level to start.`,
    };
  return {
    mode,
    note: picked ? `${name} does not offer ${modeName(picked)}; using ${modeName(mode)}.` : null,
  };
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

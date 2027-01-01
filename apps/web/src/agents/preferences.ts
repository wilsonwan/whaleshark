import {
  maxAddedModels,
  maxModelNameLength,
  maxOnlyModels,
  maxPreferredModels,
  modelIdSchema,
  type AgentDetails,
  type AgentPreference,
  type AgentPreferences,
  type AgentVariable,
  type ChangedEntries,
  type OnlyModels,
} from "@whaleshark/protocol";
import type { AgentList } from "../new-session/agents";
import type { MachineSettings, Model, Project } from "../sessions";
import type { Setting } from "../settings";

export const addedGroup = "Added by you";

/** How the agents of a connection are set up. Without `onlyModels`, its server does not know them. */
export interface AgentChoices {
  agentPreferences: AgentPreferences;
  onlyModels?: OnlyModels;
  /** Absent from an older server. A change carries it only when it changes. */
  agentDetails?: AgentDetails;
  /** What a change made of these choices changes. */
  changed?: ChangedEntries;
}

/**
 * One agent's choices. With a list in `only`, pickers have those models and none the agent adds
 * later. It is null where there is no list, and absent where the server cannot keep one.
 */
export type AgentSetup = AgentPreference & { only?: readonly string[] | null };

const hasChoices = (settings: MachineSettings): settings is MachineSettings & AgentChoices =>
  settings.agentPreferences !== undefined;

/** The settings themselves. Undefined when the server keeps no such choices. */
export function agentChoices(
  settings: MachineSettings | null | undefined,
): AgentChoices | undefined {
  return settings && hasChoices(settings) ? settings : undefined;
}

export const agentPreferences: Setting<AgentChoices> = {
  id: "agentPreferences",
  read: agentChoices,
  change: (value) => value,
  same: (a, b) =>
    JSON.stringify([a.agentPreferences, a.onlyModels]) ===
    JSON.stringify([b.agentPreferences, b.onlyModels]),
};

export function agentSetup(choices: AgentChoices | undefined, agent: string): AgentSetup {
  return {
    ...choices?.agentPreferences[agent],
    ...(choices?.onlyModels && { only: choices.onlyModels[agent] ?? null }),
  };
}

/** Whether pickers list a model, by its id. */
export function visibility({ hidden, only }: AgentSetup): (id: string) => boolean {
  const without = new Set(hidden);
  const within = only && new Set(only);
  return (id) => !without.has(id) && (!within || within.has(id));
}

export function isOff(preferences: AgentPreferences | undefined, agent: string): boolean {
  return preferences?.[agent]?.off === true;
}

export function folderAgentEnabled(
  settings: MachineSettings | null | undefined,
  project: Project | undefined,
  agent: string,
): boolean {
  const off = isOff(settings?.agentPreferences, agent);
  if (off && settings?.agentDetails?.[agent]?.removed) return false;
  const overrides = project?.agentOverrides;
  return overrides && Object.hasOwn(overrides, agent) ? overrides[agent]! : !off;
}

/** The listed agents without those turned off, though `keep` stays. */
export function offeredAgents(
  list: AgentList,
  preferences: AgentPreferences | undefined,
  keep?: string,
): AgentList {
  if (list.status !== "listed" || !preferences) return list;
  const agents = list.agents.filter((agent) => agent.id === keep || !isOff(preferences, agent.id));
  return agents.length === list.agents.length ? list : { ...list, agents };
}

/** The provider a model is grouped under: its own, "Added by you" for an added one, else none. */
export function groupOf(model: Model): string | undefined {
  return model.provider ?? (model.added ? addedGroup : undefined);
}

/**
 * The models with the saved order applied inside each provider group. Groups stay where the agent
 * first lists them, and models the order does not name keep their place after those it does.
 */
export function orderedModels(
  models: readonly Model[],
  order: readonly string[] | undefined,
): Model[] {
  const groups = new Map<string | undefined, number>();
  for (const model of models)
    if (!groups.has(groupOf(model))) groups.set(groupOf(model), groups.size);
  const rank = new Map(order?.map((id, index) => [id, index]));
  const place = (model: Model, index: number) => rank.get(model.id) ?? (order?.length ?? 0) + index;
  return models
    .map((model, index) => ({
      model,
      group: groups.get(groupOf(model))!,
      place: place(model, index),
    }))
    .sort((a, b) => a.group - b.group || a.place - b.place)
    .map(({ model }) => model);
}

/** What the picker lists: the saved order, without hidden models other than `keep`. */
export function pickerModels(
  models: readonly Model[],
  setup: AgentSetup,
  keep: string | null,
): Model[] {
  const visible = visibility(setup);
  return orderedModels(models, setup.order).filter(
    (model) => model.id === keep || visible(model.id),
  );
}

function tidy(preference: AgentPreference): AgentPreference | undefined {
  const kept = Object.entries(preference).filter(
    ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
  );
  return kept.length > 0 ? (Object.fromEntries(kept) as AgentPreference) : undefined;
}

export function withVariables(setup: AgentSetup, env: AgentVariable[]): AgentSetup {
  return { ...setup, env };
}

const differ = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

function changedNames(agent: string, before: AgentPreference, after: AgentPreference): string[] {
  const { env: earlier = [], ...from } = before;
  const { env: later = [], ...to } = after;
  const fields = new Set([...Object.keys(from), ...Object.keys(to)]) as Set<keyof typeof from>;
  const variables = new Set([...earlier, ...later].map(({ name }) => name));
  const variable = (rows: AgentVariable[], name: string) => rows.find((row) => row.name === name);
  return [
    ...[...fields]
      .filter((field) => differ(from[field], to[field]))
      .map((field) => `${agent}/${field}`),
    ...[...variables]
      .filter((name) => differ(variable(earlier, name), variable(later, name)))
      .map((name) => `${agent}/env/${name}`),
  ];
}

/**
 * The choices with one agent's changed, and what that changes. An agent left with no preference is dropped. `onlyModels` is
 * absent when it stays as it is.
 */
export function withSetup(
  choices: AgentChoices | undefined,
  agent: string,
  change: (setup: AgentSetup) => AgentSetup,
): AgentChoices {
  const before = agentSetup(choices, agent);
  const { only, ...preference } = change(before);
  const agentPreferences = { ...choices?.agentPreferences };
  const changed = tidy(preference);
  if (changed) agentPreferences[agent] = changed;
  else delete agentPreferences[agent];
  const names = changedNames(agent, choices?.agentPreferences[agent] ?? {}, changed ?? {});
  if (only === before.only) return { agentPreferences, changed: { agentPreferences: names } };
  const onlyModels = { ...choices?.onlyModels };
  if (only) onlyModels[agent] = [...only];
  else delete onlyModels[agent];
  return {
    agentPreferences,
    onlyModels,
    changed: { agentPreferences: names, onlyModels: [agent] },
  };
}

/** Shows models in the picker, as many as there is room for. */
export function shown(setup: AgentSetup, ids: readonly string[]): AgentSetup {
  const showing = new Set(ids);
  const hidden = setup.hidden?.filter((id) => !showing.has(id));
  if (!setup.only) return { ...setup, hidden };
  const only = [...new Set([...setup.only, ...ids])].slice(0, maxOnlyModels);
  return { ...setup, hidden, only };
}

/** The setup that has all models of the agent, those it adds later too. */
export function shownAll(setup: AgentSetup): AgentSetup {
  return { ...setup, hidden: [], ...(setup.only && { only: null }) };
}

/**
 * Leaves models out of the picker, as many as there is room for. The ids are still named in
 * `hidden` beside a list in `only`, for apps that know only the first.
 */
export function hidden(setup: AgentSetup, ids: readonly string[]): AgentSetup {
  const next = [...new Set([...(setup.hidden ?? []), ...ids])].slice(0, maxPreferredModels);
  const leaving = new Set(ids);
  return {
    ...setup,
    hidden: next,
    ...(setup.only && { only: setup.only.filter((id) => !leaving.has(id)) }),
  };
}

/** The setup with only these models. Null when the server cannot keep a list, or not one as long. */
export function limitedTo(setup: AgentSetup, ids: readonly string[]): AgentSetup | null {
  return setup.only === undefined || ids.length > maxOnlyModels ? null : { ...setup, only: ids };
}

/**
 * Moves a model to a place among those of its provider, counted from 0. Null when it is there
 * already, or when the order would name more models than a server keeps.
 */
export function placed(
  preference: AgentSetup,
  models: readonly Model[],
  id: string,
  place: number,
): AgentSetup | null {
  const model = models.find((entry) => entry.id === id);
  if (!model) return null;
  const group = orderedModels(models, preference.order)
    .filter((entry) => groupOf(entry) === groupOf(model))
    .map((entry) => entry.id);
  const from = group.indexOf(id);
  if (place === from || place < 0 || place >= group.length) return null;
  const named = new Set(preference.order);
  const last = Math.max(
    from,
    place,
    group.findLastIndex((entry) => named.has(entry)),
  );
  group.splice(from, 1);
  group.splice(place, 0, id);
  const inGroup = new Set(group);
  const order = [
    ...(preference.order ?? []).filter((entry) => !inGroup.has(entry)),
    ...group.slice(0, last + 1),
  ];
  return order.length > maxPreferredModels ? null : { ...preference, order };
}

export type Added = { preference: AgentSetup } | { error: string };

/** Adds a model by id, refusing an id already listed or added. */
export function added(
  preference: AgentSetup,
  listed: readonly Model[],
  id: string,
  name: string,
): Added {
  const trimmed = id.trim();
  const named = name.trim();
  if (!trimmed) return { error: "Enter the model's id." };
  if (!modelIdSchema.safeParse(trimmed).success)
    return { error: "Use an id without spaces or quotes, of 200 characters at most." };
  if (named.length > maxModelNameLength)
    return { error: `Use a name of ${maxModelNameLength} characters at most.` };
  const own = preference.added ?? [];
  if (own.some((model) => model.id === trimmed)) return { error: "You already added this model." };
  if (listed.some((model) => model.id === trimmed))
    return { error: "The agent already lists this model." };
  if (own.length >= maxAddedModels)
    return { error: `You can add up to ${maxAddedModels} models to an agent.` };
  return {
    preference: {
      ...preference,
      added: [...own, { id: trimmed, ...(named && { name: named }) }],
      hidden: preference.hidden?.filter((entry) => entry !== trimmed),
      ...(preference.only && { only: [...preference.only, trimmed] }),
    },
  };
}

export function renamed(preference: AgentSetup, id: string, name: string): AgentSetup {
  const named = name.trim().slice(0, maxModelNameLength);
  return {
    ...preference,
    added: preference.added?.map((model) =>
      model.id === id ? { id, ...(named && { name: named }) } : model,
    ),
  };
}

export function removed(preference: AgentSetup, id: string): AgentSetup {
  return {
    ...preference,
    added: preference.added?.filter((model) => model.id !== id),
    hidden: preference.hidden?.filter((entry) => entry !== id),
    ...(preference.only && { only: preference.only.filter((entry) => entry !== id) }),
    order: preference.order?.filter((entry) => entry !== id),
    ...(preference.startWith === id && { startWith: undefined }),
  };
}

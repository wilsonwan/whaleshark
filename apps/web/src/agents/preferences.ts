import {
  maxAddedModels,
  maxModelNameLength,
  maxPreferredModels,
  modelIdSchema,
  type AgentPreference,
  type AgentPreferences,
  type AgentVariable,
} from "@whaleshark/protocol";
import type { AgentList } from "../new-session/agents";
import type { Model } from "../sessions";

export const addedGroup = "Added by you";

export function isOff(preferences: AgentPreferences | undefined, agent: string): boolean {
  return preferences?.[agent]?.off === true;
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
  preference: AgentPreference | undefined,
  keep: string | null,
): Model[] {
  const hidden = new Set(preference?.hidden);
  return orderedModels(models, preference?.order).filter(
    (model) => model.id === keep || !hidden.has(model.id),
  );
}

function tidy(preference: AgentPreference): AgentPreference | undefined {
  const kept = Object.entries(preference).filter(
    ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
  );
  return kept.length > 0 ? (Object.fromEntries(kept) as AgentPreference) : undefined;
}

export function withVariables(preference: AgentPreference, env: AgentVariable[]): AgentPreference {
  return { ...preference, env };
}

/** The preferences with one agent's changed. An agent left with no preference is dropped. */
export function withPreference(
  preferences: AgentPreferences | undefined,
  agent: string,
  change: (preference: AgentPreference) => AgentPreference,
): AgentPreferences {
  const next = { ...preferences };
  const changed = tidy(change(next[agent] ?? {}));
  if (changed) next[agent] = changed;
  else delete next[agent];
  return next;
}

/** Shows models in the picker, or hides those there is room for. Hiding more than fit changes less. */
export function shown(
  preference: AgentPreference,
  ids: readonly string[],
  show: boolean,
): AgentPreference {
  const hidden = new Set(preference.hidden);
  for (const id of ids) {
    if (show) hidden.delete(id);
    else if (hidden.size < maxPreferredModels) hidden.add(id);
  }
  return { ...preference, hidden: [...hidden] };
}

/**
 * Moves a model to a place among those of its provider, counted from 0. Null when it is there
 * already, or when the order would name more models than a server keeps.
 */
export function placed(
  preference: AgentPreference,
  models: readonly Model[],
  id: string,
  place: number,
): AgentPreference | null {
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

export type Added = { preference: AgentPreference } | { error: string };

/** Adds a model by id, refusing an id already listed or added. */
export function added(
  preference: AgentPreference,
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
    preference: { ...preference, added: [...own, { id: trimmed, ...(named && { name: named }) }] },
  };
}

export function renamed(preference: AgentPreference, id: string, name: string): AgentPreference {
  const named = name.trim().slice(0, maxModelNameLength);
  return {
    ...preference,
    added: preference.added?.map((model) =>
      model.id === id ? { id, ...(named && { name: named }) } : model,
    ),
  };
}

export function removed(preference: AgentPreference, id: string): AgentPreference {
  return {
    ...preference,
    added: preference.added?.filter((model) => model.id !== id),
    hidden: preference.hidden?.filter((entry) => entry !== id),
    order: preference.order?.filter((entry) => entry !== id),
    ...(preference.startWith === id && { startWith: undefined }),
  };
}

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
import type { Model } from "../sessions/data";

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

export function shown(
  preference: AgentPreference,
  ids: readonly string[],
  show: boolean,
): AgentPreference {
  const hidden = new Set(preference.hidden);
  for (const id of ids) {
    if (show) hidden.delete(id);
    else hidden.add(id);
  }
  return { ...preference, hidden: [...hidden].slice(0, maxPreferredModels) };
}

/** Moves a model one place up (-1) or down (1) inside its provider group. */
export function moved(
  preference: AgentPreference,
  models: readonly Model[],
  id: string,
  step: -1 | 1,
): AgentPreference {
  const ordered = orderedModels(models, preference.order);
  const at = ordered.findIndex((model) => model.id === id);
  const other = ordered[at + step];
  if (at < 0 || !other || groupOf(other) !== groupOf(ordered[at]!)) return preference;
  [ordered[at], ordered[at + step]] = [other, ordered[at]!];
  return { ...preference, order: ordered.map((model) => model.id).slice(0, maxPreferredModels) };
}

/** Moves a model to the place of another of its provider group, as a drag does. */
export function movedTo(
  preference: AgentPreference,
  models: readonly Model[],
  id: string,
  target: string,
): AgentPreference {
  const ordered = orderedModels(models, preference.order);
  const from = ordered.findIndex((model) => model.id === id);
  const to = ordered.findIndex((model) => model.id === target);
  if (from < 0 || to < 0 || from === to || groupOf(ordered[from]!) !== groupOf(ordered[to]!))
    return preference;
  const [model] = ordered.splice(from, 1);
  ordered.splice(to, 0, model!);
  return { ...preference, order: ordered.map((entry) => entry.id).slice(0, maxPreferredModels) };
}

export function canMove(
  models: readonly Model[],
  preference: AgentPreference | undefined,
  id: string,
  step: -1 | 1,
) {
  const ordered = orderedModels(models, preference?.order);
  const at = ordered.findIndex((model) => model.id === id);
  const other = ordered[at + step];
  return at >= 0 && !!other && groupOf(other) === groupOf(ordered[at]!);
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

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function modelsSummary(models: readonly Model[], hidden: number, favorites: number) {
  return [
    plural(models.length, "model", "models"),
    `${models.length - hidden} shown`,
    plural(favorites, "favorite", "favorites"),
  ].join(", ");
}

import { maxPreferredModels, type AgentPreference } from "@whaleshark/protocol";
import type { Model } from "../sessions";
import { groupOf, shown } from "./preferences";

export interface SearchableModel {
  model: Model;
  group: string | undefined;
  /** What a search looks through, in lower case. */
  text: string;
}

export function searchable(models: readonly Model[]): SearchableModel[] {
  return models.map((model) => ({
    model,
    group: groupOf(model),
    text: [model.name, model.id, model.provider ?? ""].join("\n").toLowerCase(),
  }));
}

/** The models that hold every word of the query in their name, id or provider, in their order. */
export function matching(
  models: readonly SearchableModel[],
  query: string,
  group?: string,
): SearchableModel[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter(
    (entry) =>
      (group === undefined || entry.group === group) &&
      words.every((word) => entry.text.includes(word)),
  );
}

export interface ModelGroup {
  /** Undefined for models that name no provider. */
  title: string | undefined;
  models: Model[];
}

export function inGroups(models: readonly SearchableModel[]): ModelGroup[] {
  const groups = new Map<string | undefined, Model[]>();
  for (const { model, group } of models) {
    const found = groups.get(group);
    if (found) found.push(model);
    else groups.set(group, [model]);
  }
  return Array.from(groups, ([title, rows]) => ({ title, models: rows }));
}

export interface Hiding {
  preference: AgentPreference;
  /** The models this hides, which were on show before. */
  hidden: string[];
  /** The models left on show because something uses them. */
  kept: Model[];
  /** How many stay on show because no more fit in the preferences. */
  over: number;
}

/** Hides the models that nothing uses, as many as fit. `inUse` has the reason by model id. */
export function hiding(
  preference: AgentPreference,
  models: readonly Model[],
  inUse: ReadonlyMap<string, string>,
): Hiding {
  const before = new Set(preference.hidden);
  const visible = models.filter((model) => !before.has(model.id));
  const wanted = visible.filter((model) => !inUse.has(model.id)).map((model) => model.id);
  const next = shown(preference, wanted, false);
  const after = new Set(next.hidden);
  const hidden = wanted.filter((id) => after.has(id));
  return {
    preference: next,
    hidden,
    kept: visible.filter((model) => inUse.has(model.id)),
    over: wanted.length - hidden.length,
  };
}

/** What to say after models were hidden together. */
export function hidingText({ hidden, kept, over }: Hiding, inUse: ReadonlyMap<string, string>) {
  return [
    `${hidden.length} hidden.`,
    ...kept.map((model) => `${model.name} stays: ${inUse.get(model.id)}.`),
    ...(over > 0
      ? [`${over} more stay, because an agent can have ${maxPreferredModels} hidden models.`]
      : []),
  ].join(" ");
}

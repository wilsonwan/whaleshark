import { maxPreferredModels } from "@whaleshark/protocol";
import type { Model } from "../sessions";
import {
  groupOf,
  hidden,
  limitedTo,
  shown,
  shownAll,
  visibility,
  type AgentSetup,
} from "./preferences";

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

/** All models of an agent, or null while it has not listed them. */
type AllModels = readonly Model[] | null;

/**
 * Leaves models out of the picker. With more than `hidden` has room for, or with `rest` when the
 * models left are all in it, the agent gets a list of only those left.
 */
export function hide(
  setup: AgentSetup,
  all: AllModels,
  ids: readonly string[],
  rest?: ReadonlyMap<string, string>,
): AgentSetup {
  if (!all || setup.only) return hidden(setup, ids);
  const visible = visibility(setup);
  const leaving = new Set(ids);
  const left = all.map(({ id }) => id).filter((id) => visible(id) && !leaving.has(id));
  const full = new Set([...(setup.hidden ?? []), ...ids]).size > maxPreferredModels;
  const limited =
    full || (rest && left.every((id) => rest.has(id))) ? limitedTo(setup, left) : null;
  return hidden(limited ?? setup, ids);
}

/**
 * Puts models back in the picker. With `whole`, an agent that then shows all its models also shows
 * those it adds later.
 */
export function show(
  setup: AgentSetup,
  all: AllModels,
  ids: readonly string[],
  whole = false,
): AgentSetup {
  const next = shown(setup, ids);
  if (!all || !next.only) return next;
  const showing = new Set(ids);
  const visible = visibility(setup);
  const left = all.map(({ id }) => id).filter((id) => !visible(id) && !showing.has(id));
  if (whole && left.length === 0) return shownAll(setup);
  const full = new Set([...(setup.only ?? []), ...ids]).size > next.only.length;
  return full && left.length <= maxPreferredModels ? hidden(shownAll(setup), left) : next;
}

export interface Hiding {
  setup: AgentSetup;
  /** The models this hides, which were on show before. */
  hidden: string[];
  /** The models left on show because something uses them. */
  kept: Model[];
  /** How many stay on show because there is no room to hide more. */
  over: number;
}

/** Hides those of the models that nothing uses. `inUse` has the reason by model id. */
export function hiding(
  setup: AgentSetup,
  all: AllModels,
  models: readonly Model[],
  inUse: ReadonlyMap<string, string>,
): Hiding {
  const before = visibility(setup);
  const visible = models.filter((model) => before(model.id));
  const wanted = visible.filter((model) => !inUse.has(model.id)).map((model) => model.id);
  const next = hide(setup, all, wanted, inUse);
  const after = visibility(next);
  const gone = wanted.filter((id) => !after(id));
  return {
    setup: next,
    hidden: gone,
    kept: visible.filter((model) => inUse.has(model.id)),
    over: wanted.length - gone.length,
  };
}

/** What to say after models were hidden together. */
export function hidingText(
  { hidden: gone, kept, over }: Hiding,
  inUse: ReadonlyMap<string, string>,
) {
  return [
    `${gone.length} hidden.`,
    ...kept.map((model) => `${model.name} stays: ${inUse.get(model.id)}.`),
    ...(over > 0
      ? [`${over} more stay, because an agent can have ${maxPreferredModels} hidden models.`]
      : []),
  ].join(" ");
}

import { createElement } from "react";
import { AudioLines } from "lucide-react";
import type { Model } from "../sessions/data";
import type { ModelList } from "../new-session/models";
import { cut } from "../ui/cut";
import { groupOf } from "../agents/preferences";
import type { SelectItem } from "../ui/Select";

export const defaultChoice = "";

export const hearsMark = "Hears recordings";

/** Beside the model or the level that runs when the person has picked none. */
export const defaultMark = "Default";
export const unsetLevel = "Not set";

export const nameLimit = 80;
export const descriptionLimit = 300;

const named = (text: string) => cut(text, nameLimit);

export const toChoice = (value: string) => (value === defaultChoice ? null : value);

export function findModel(list: ModelList, id: string | null): Model | undefined {
  return list.status === "listed" && id !== null
    ? list.models.find((model) => model.id === id)
    : undefined;
}

export function defaultModel(list: ModelList): Model | undefined {
  return list.status === "listed" ? list.models.find((model) => model.isDefault) : undefined;
}

/**
 * Claude Code's id for its own default was once listed as a model, so saved choices can hold it.
 * Such a choice counts as no choice.
 */
export function chosenModel(agent: string, model: string | null): string | null {
  return agent === "claudecode" && model === "default" ? null : model;
}

/** Pi's descriptions hold only the provider's id, for clients that do not read its name. */
function describes({ description, provider }: Model) {
  return !!description && !(provider && /^Provider: \S+$/.test(description));
}

/**
 * The models, after one row for the agent's default when none of them is marked as it. The current
 * model is listed by its id when the listing does not hold it.
 */
export function modelItems(list: ModelList, current: string | null): SelectItem<string>[] {
  const models = list.status === "listed" ? list.models : [];
  const providers = modelProviders(list);
  return [
    ...(defaultModel(list) ? [] : [{ value: defaultChoice, label: "Agent's default" }]),
    ...(current === null || models.some((model) => model.id === current)
      ? []
      : [{ value: current, label: named(current), disabled: true }]),
    ...models.map((model) => ({
      value: model.id,
      label: named(model.name),
      note: providers.get(model.id),
      ...(model.audio && {
        mark: { icon: createElement(AudioLines, { "aria-hidden": true }), label: hearsMark },
      }),
      detail:
        [
          ...(model.isDefault ? [defaultMark] : []),
          ...(describes(model) ? [cut(model.description!, descriptionLimit)] : []),
        ].join(" · ") || undefined,
    })),
  ];
}

/**
 * Each model's provider, or "Added by you" for an added model without one, for an agent whose
 * models come from more than one. Else empty.
 */
export function modelProviders(list: ModelList): ReadonlyMap<string, string> {
  const providers = new Map<string, string>();
  for (const model of list.status === "listed" ? list.models : []) {
    const group = groupOf(model);
    if (group) providers.set(model.id, named(group));
  }
  return new Set(providers.values()).size > 1 ? providers : new Map();
}

/** The levels the model offers, with the one that runs when none is chosen marked. */
export function levelItems(model: Model, current: string | null): SelectItem<string>[] {
  return [
    ...(current === null || model.levels.some((level) => level.id === current)
      ? []
      : [{ value: current, label: named(current), disabled: true }]),
    ...model.levels.map((level) => ({
      value: level.id,
      label: named(level.name),
      ...(level.id === model.defaultLevel && { detail: defaultMark }),
    })),
  ];
}

export function keptLevel(model: Model | undefined, level: string | null): string | null {
  return model && level !== null && model.levels.some((entry) => entry.id === level) ? level : null;
}

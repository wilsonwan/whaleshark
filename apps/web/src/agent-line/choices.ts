import type { Model } from "../sessions/data";
import type { ModelList } from "../new-session/models";
import { cut } from "../ui/cut";
import type { SelectItem } from "../ui/Select";

export const defaultChoice = "";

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

/**
 * The models, after one row for the agent's default when none of them is marked as it. The current
 * model is listed by its id when the listing does not hold it.
 */
export function modelItems(list: ModelList, current: string | null): SelectItem<string>[] {
  const models = list.status === "listed" ? list.models : [];
  return [
    ...(defaultModel(list) ? [] : [{ value: defaultChoice, label: "Agent's default" }]),
    ...(current === null || models.some((model) => model.id === current)
      ? []
      : [{ value: current, label: named(current), disabled: true }]),
    ...models.map((model) => ({
      value: model.id,
      label: named(model.name),
      detail: model.description ? cut(model.description, descriptionLimit) : undefined,
    })),
  ];
}

/** The model's levels, after one row for its default when the default level is not known. */
export function levelItems(model: Model, current: string | null): SelectItem<string>[] {
  return [
    ...(model.defaultLevel ? [] : [{ value: defaultChoice, label: "Default" }]),
    ...(current === null || model.levels.some((level) => level.id === current)
      ? []
      : [{ value: current, label: named(current), disabled: true }]),
    ...model.levels.map((level) => ({ value: level.id, label: named(level.name) })),
  ];
}

export function keptLevel(model: Model | undefined, level: string | null): string | null {
  return model && level !== null && model.levels.some((entry) => entry.id === level) ? level : null;
}

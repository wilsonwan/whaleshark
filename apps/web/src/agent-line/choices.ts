import type { Model } from "../sessions/data";
import type { ModelList } from "../new-session/models";
import { cut } from "../ui/cut";
import type { SelectItem } from "../ui/Select";

/** The option for no chosen model or level. No model has an empty id. */
export const defaultChoice = "";

/** Most of a model's or level's name, id or description that is drawn. */
export const nameLimit = 80;
export const descriptionLimit = 300;

const named = (text: string) => cut(text, nameLimit);

export const toChoice = (value: string) => (value === defaultChoice ? null : value);

/** The model of the listing with this id. */
export function findModel(list: ModelList, id: string | null): Model | undefined {
  return list.status === "listed" && id !== null
    ? list.models.find((model) => model.id === id)
    : undefined;
}

/** "Default", or "Default (Name)" when the listing marks a model as the agent's default. */
function defaultLabel(list: ModelList): string {
  const fallback = list.status === "listed" ? list.models.find((model) => model.isDefault) : null;
  return fallback ? `Default (${named(fallback.name)})` : "Default";
}

/**
  The options of a model picker: Default, then each model with its description. The current
  model is listed by its id when the listing does not hold it, or is not there yet.
*/
export function modelItems(list: ModelList, current: string | null): SelectItem<string>[] {
  const items: SelectItem<string>[] = [{ value: defaultChoice, label: defaultLabel(list) }];
  if (list.status === "listed") {
    for (const model of list.models) {
      items.push({
        value: model.id,
        label: named(model.name),
        detail: model.description ? cut(model.description, descriptionLimit) : undefined,
      });
    }
  }
  if (current !== null && !items.some((item) => item.value === current)) {
    items.splice(1, 0, { value: current, label: named(current), disabled: true });
  }
  return items;
}

/** The options of a thinking picker: Default, then each of the model's levels in order. */
export function levelItems(model: Model, current: string | null): SelectItem<string>[] {
  const items: SelectItem<string>[] = [
    { value: defaultChoice, label: "Default" },
    ...model.levels.map((level) => ({ value: level.id, label: named(level.name) })),
  ];
  if (current !== null && !model.levels.some((level) => level.id === current)) {
    items.splice(1, 0, { value: current, label: named(current), disabled: true });
  }
  return items;
}

/** The level a switch to this model keeps: the current one when the model offers it. */
export function keptLevel(model: Model | undefined, level: string | null): string | null {
  return model && level !== null && model.levels.some((entry) => entry.id === level) ? level : null;
}

import {
  agentModelSchema,
  modelIdSchema,
  thinkingLevelIdSchema,
  maxModels,
  maxThinkingLevels,
  maxModelNameLength,
  maxModelDescriptionLength,
  maxThinkingLevelNameLength,
  type AgentModel,
  type ThinkingLevel,
} from "@whaleshark/protocol";
import { isObject, type Fields } from "./acp-updates.ts";
import type { TextCleaner } from "./clean-text.ts";
import { label } from "./acp-models.ts";

export function catalog(
  rows: unknown,
  current: unknown,
  clean: TextCleaner,
  read: (row: Fields) => {
    id: unknown;
    levels: unknown;
    defaultLevel?: unknown;
    labelled?: boolean;
    metadata?: Partial<AgentModel>;
  },
) {
  const models: AgentModel[] = [];
  if (!Array.isArray(rows)) return models;
  for (const row of rows as unknown[]) {
    if (!isObject(row)) continue;
    const { id: value, levels, defaultLevel, labelled, metadata } = read(row);
    const id = modelIdSchema.safeParse(value).data;
    if (!id || clean.whole(id) !== id || models.some((model) => model.id === id)) continue;
    const thinkingLevels: ThinkingLevel[] = [];
    let preferred: string | null = null;
    if (Array.isArray(levels))
      for (const item of levels as unknown[]) {
        const entry = isObject(item) ? item : undefined;
        const level = thinkingLevelIdSchema.safeParse(labelled ? entry?.value : item).data;
        if (
          !level ||
          clean.whole(level) !== level ||
          thinkingLevels.some((other) => other.id === level)
        )
          continue;
        thinkingLevels.push({
          id: level,
          name: label(entry?.label, maxThinkingLevelNameLength, clean) ?? level,
        });
        if (entry ? entry.default === true : level === defaultLevel) preferred ??= level;
        if (thinkingLevels.length === maxThinkingLevels) break;
      }
    const model = agentModelSchema.safeParse({
      id,
      name: label(row.name, maxModelNameLength, clean) ?? id,
      description: label(row.description, maxModelDescriptionLength, clean),
      ...metadata,
      default: id === current,
      thinkingLevels,
      defaultThinkingLevel: preferred,
    }).data;
    if (model) models.push(model);
    if (models.length === maxModels) break;
  }
  return models;
}

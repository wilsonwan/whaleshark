import { agentModelSchema } from "@whaleshark/protocol";
import type { ReportedModel, TitleOptions } from "./adapter.ts";

export function titleModelChoice(
  models: readonly ReportedModel[],
  { model, thinkingLevel }: Pick<TitleOptions, "model" | "thinkingLevel">,
) {
  const choice = agentModelSchema.safeParse(models.find(({ id }) => id === model)).data;
  if (
    !choice ||
    (thinkingLevel !== undefined && !choice.thinkingLevels.some(({ id }) => id === thinkingLevel))
  )
    throw new Error("The title writer does not offer this model or thinking level.");
  return choice;
}

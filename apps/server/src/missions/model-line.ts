import type { AgentModel } from "@whaleshark/protocol";

export interface ModelChoice {
  model: string | null;
  thinkingLevel: string | null;
}

/**
 * The line for the conversation of a session that got another model or level. `offered` is the model
 * as the list of the agent has it. Undefined when both stayed the same.
 */
export function modelLine(
  before: ModelChoice,
  { model, thinkingLevel }: ModelChoice,
  offered?: AgentModel,
): string | undefined {
  if (model === before.model && thinkingLevel === before.thinkingLevel) return undefined;
  const name = model === null ? "the default model" : (offered?.name ?? model);
  const known = offered?.thinkingLevels.find(({ id }) => id === thinkingLevel)?.name;
  const level = known?.toLowerCase() ?? thinkingLevel;
  return `The model was changed to ${name}${level === null ? "" : `, ${level}`}.`;
}

import { z } from "zod";

/** The longest agent id, in characters. */
export const maxAgentIdLength = 64;
/** The most agents `agents.list` returns. */
export const maxAgents = 64;
/** An agent's id: a lowercase ASCII word of 1 to 64 characters, such as `fake`. */
export const agentIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*$/, "expected a lowercase ASCII word")
  .max(maxAgentIdLength);

/** The longest `name`, `version` or `message` of an agent, in characters. */
export const maxAgentTextLength = 1024;

export const agentText = z
  .string()
  .refine(
    (text) => Array.from(text).length <= maxAgentTextLength,
    `expected at most ${maxAgentTextLength} characters`,
  );

import { z } from "zod";
import { agentIdSchema } from "./directory.ts";

/** The states of an agent this version knows. A later version adds a state by growth. */
export const agentStates = ["ready", "missing", "outdated", "signed-out", "unknown"] as const;
export type AgentState = (typeof agentStates)[number];

/** The most agents `agents.list` returns. */
export const maxAgents = 64;
/** The longest `name`, `version` or `message` of an agent, in characters. */
export const maxAgentTextLength = 1024;

/**
 * An agent's state as a client reads it. A state this version does not know is read as `unknown`,
 * so that an older client meets a newer server's states without failing.
 */
export const agentStateSchema = z
  .string()
  .transform((state): AgentState =>
    (agentStates as readonly string[]).includes(state) ? (state as AgentState) : "unknown",
  );

const agentText = z
  .string()
  .refine(
    (text) => Array.from(text).length <= maxAgentTextLength,
    `expected at most ${maxAgentTextLength} characters`,
  );

/** One agent the server offers, and whether it can start a session now. */
export const agentSchema = z.object({
  id: agentIdSchema,
  /** The agent's display name. */
  name: agentText,
  state: agentStateSchema,
  /** The agent's version as the check read it, or `null`. */
  version: agentText.nullable(),
  /** For any state but `ready`, what is wrong and what the user can do. Otherwise `null`. */
  message: agentText.nullable(),
});

export type Agent = z.output<typeof agentSchema>;

export const agentsListParamsSchema = z.object({});

export const agentsListResultSchema = z.object({
  /** One entry per agent the server offers, in the server's order. */
  agents: z.array(agentSchema).max(maxAgents),
});

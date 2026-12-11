import { z } from "zod";
import { agentIdSchema } from "./directory.ts";
import { offeredModesSchema } from "./permissions.ts";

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

/**
 * What an agent can do beyond what every agent does. A later version adds a key by growth. A
 * client that meets an agent without `capabilities` treats every capability as absent.
 */
export const agentCapabilitiesSchema = z.object({
  steer: z.boolean(),
});

export type AgentCapabilities = z.output<typeof agentCapabilitiesSchema>;

export const agentSchema = z.object({
  id: agentIdSchema,
  name: agentText,
  state: agentStateSchema,
  version: agentText.nullable(),
  /** For any state but `ready`, what is wrong and what the user can do. Otherwise `null`. */
  message: agentText.nullable(),
  /** The modes it offers now, in ladder order. Absent from older servers. */
  permissionModes: offeredModesSchema.optional(),
  /** Absent from older servers. */
  capabilities: agentCapabilitiesSchema.optional(),
  /** Whether the agent is given Whaleshark's tools. Absent from older servers. */
  tools: z.boolean().optional(),
});

export type Agent = z.output<typeof agentSchema>;

export const agentsListParamsSchema = z.object({});

export const agentsListResultSchema = z.object({
  /** One entry per agent the server offers, in the server's order. */
  agents: z.array(agentSchema).max(maxAgents),
});

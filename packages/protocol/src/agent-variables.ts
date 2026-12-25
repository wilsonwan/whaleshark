import { z } from "zod";
import { agentIdSchema } from "./agent-identity.ts";
import { envNameSchema, mcpSecretSchema, plainValueSchema } from "./mcp.ts";

/** The most environment variables one agent's preferences set. */
export const maxAgentVariables = 32;

/**
  An environment variable an agent starts with, over the ones it inherits. A plain one keeps its
  value in the settings. A secret one keeps only its name there: the server keeps its value in a
  private file and never sends it.
*/
export const agentVariableSchema = z.union([
  z.strictObject({ name: envNameSchema, value: plainValueSchema }),
  z.strictObject({ name: envNameSchema, secret: z.literal(true) }),
]);
export type AgentVariable = z.output<typeof agentVariableSchema>;

export const agentVariablesSchema = z
  .array(agentVariableSchema)
  .max(maxAgentVariables)
  .refine(
    (rows) => new Set(rows.map((row) => row.name)).size === rows.length,
    "expected unique names",
  );

export const agentVariableMethods = {
  /**
    Saves the value of one secret environment variable of an agent and lists it as secret in the
    agent's preferences, in place of a plain one of that name. A null value deletes the saved
    value and unlists it. The value is never sent back.
  */
  "agents.setSecret": {
    params: z.object({
      agent: agentIdSchema,
      name: envNameSchema,
      value: mcpSecretSchema.nullable(),
      /** With replace-variable, replace this plain variable instead of adding a new one. */
      replace: envNameSchema.optional(),
    }),
    result: z.object({}),
  },
};

import { z } from "zod";
import { agentIdSchema, modelIdSchema, thinkingLevelIdSchema } from "./directory.ts";
import { boundedText } from "./messages.ts";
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
 * client that meets an agent without `capabilities`, or without a key, treats the capability as
 * absent.
 */
export const agentCapabilitiesSchema = z.object({
  limits: z.boolean().default(false),
  limitStop: z.boolean().default(false),
  spendReset: z.boolean().default(false),
  models: z.boolean().default(false),
  compact: z.boolean().default(false),
  contextUsage: z.boolean().default(false),
  subagents: z.boolean().default(false),
  stopSubagent: z.boolean().default(false),
  relayedServers: z.boolean().default(false),
  commands: z.boolean().default(false),
  steer: z.boolean(),
  images: z.boolean().default(false),
  files: z.boolean().default(false),
});

export type AgentCapabilities = z.output<typeof agentCapabilitiesSchema>;

export function httpsAddress(limit: number) {
  return boundedText(limit).refine(
    (address) => /^https:\/\/[^/\s\\?#"'<>][^\s\\"'<>]*$/iu.test(address) && URL.canParse(address),
  );
}

export const setupCommandSchema = boundedText(500).refine(
  (command) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(command),
);
const docs = httpsAddress(300);
export const agentSetupSchema = z.object({
  install: z.object({ command: setupCommandSchema.nullable(), docs }).nullable(),
  signIn: z
    .object({ command: setupCommandSchema, docs: docs.nullable(), provider: z.boolean() })
    .nullable(),
});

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
  setup: agentSetupSchema.optional(),
});

export type Agent = z.output<typeof agentSchema>;

export const agentsListParamsSchema = z.object({});

export const agentsListResultSchema = z.object({
  /** One entry per agent the server offers, in the server's order. */
  agents: z.array(agentSchema).max(maxAgents),
});

export const agentsModelsParamsSchema = z.object({
  agent: agentIdSchema,
});

export const maxModels = 100;
export const maxModelNameLength = 200;
export const maxModelDescriptionLength = 1000;
export const maxThinkingLevels = 10;
export const maxThinkingLevelNameLength = 100;

export const thinkingLevelSchema = z.object({
  id: thinkingLevelIdSchema,
  name: boundedText(maxThinkingLevelNameLength),
});

export type ThinkingLevel = z.output<typeof thinkingLevelSchema>;

/** Its thinking levels go from the least thinking to the most. */
export const agentModelSchema = z
  .object({
    id: modelIdSchema,
    name: boundedText(maxModelNameLength),
    description: boundedText(maxModelDescriptionLength).nullable(),
    /** Whether the agent runs it when no model is chosen. */
    default: z.boolean(),
    thinkingLevels: z.array(thinkingLevelSchema).max(maxThinkingLevels),
    defaultThinkingLevel: thinkingLevelIdSchema.nullable(),
  })
  .superRefine((model, context) => {
    const ids = model.thinkingLevels.map((level) => level.id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: ["thinkingLevels"],
        message: "expected unique ids",
      });
    }
    if (model.defaultThinkingLevel !== null && !ids.includes(model.defaultThinkingLevel)) {
      context.addIssue({
        code: "custom",
        path: ["defaultThinkingLevel"],
        message: "expected the id of one of the model's levels",
      });
    }
  });

export type AgentModel = z.output<typeof agentModelSchema>;

export const agentModelsSchema = z
  .array(agentModelSchema)
  .max(maxModels)
  .superRefine((models, context) => {
    if (new Set(models.map((model) => model.id)).size !== models.length) {
      context.addIssue({ code: "custom", message: "expected unique ids" });
    }
    if (models.filter((model) => model.default).length > 1) {
      context.addIssue({ code: "custom", message: "expected at most one default model" });
    }
  });

export const agentsModelsResultSchema = z.object({
  /** In the agent's order. */
  models: agentModelsSchema,
});

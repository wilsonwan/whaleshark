import { envNameSchema } from "./mcp.ts";
import { acpAuthentication, acpCommand, acpRegistryInfo } from "./custom-acp.ts";
import { agentText } from "./agent-identity.ts";
import { z } from "zod";
import {
  agentIdSchema,
  copilotAgentIdSchema,
  maxModelNameLength,
  modelIdSchema,
  thinkingLevelIdSchema,
  type AddedModel,
} from "./directory.ts";
import { boundedText } from "./messages.ts";
import { offeredModesSchema } from "./permissions.ts";

export { maxAgentTextLength } from "./agent-identity.ts";

export const agentStates = ["ready", "missing", "outdated", "signed-out", "unknown"] as const;
export type AgentState = (typeof agentStates)[number];

/** The most agents `agents.list` returns. */
export const maxAgents = 64;

/**
 * An agent's state as a client reads it. A state this version does not know is read as `unknown`,
 * so that an older client meets a newer server's states without failing.
 */
export const agentStateSchema = z
  .string()
  .transform((state): AgentState =>
    (agentStates as readonly string[]).includes(state) ? (state as AgentState) : "unknown",
  );

/**
 * A client that meets an agent without `capabilities`, or without a key, treats the capability
 * as absent.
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
  /** Whether it takes recordings with every model. A model may take them where its agent does not. */
  audio: z.boolean().default(false),
  /** Whether a session of it can have a side chat. */
  sideChat: z.boolean().default(false),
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
  install: z
    .object({
      command: setupCommandSchema.nullable(),
      docs,
      /** What is done before the command, for people. Absent when there is nothing, and from older servers. */
      preparation: boundedText(300).optional(),
      /** Whether an install never asks anything. Absent from older servers, where it may. */
      unattended: z.literal(true).optional(),
    })
    .nullable(),
  signIn: z
    .object({
      command: setupCommandSchema,
      docs: docs.nullable(),
      provider: z.boolean(),
      providerMethods: z
        .object({ canAdd: z.boolean(), apiKeyCommand: setupCommandSchema })
        .optional(),
      /** Providers that many people use, for a person to choose from. */
      commonProviders: z
        .array(
          z.object({
            id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
            name: boundedText(64),
            /** Whether it takes an API key and has no account to sign in to. */
            apiKey: z.literal(true).optional(),
          }),
        )
        .max(16)
        .optional(),
      /** Whether the server says what each sign-in needs next. Absent from older servers. */
      steps: z.literal(true).optional(),
    })
    .nullable(),
});

export const agentSchema = z.object({
  acp: z
    .object({
      registry: acpRegistryInfo.optional(),
      auth: z.array(acpAuthentication).max(16),
      program: acpCommand
        .omit({ name: true })
        .extend({ variables: z.array(envNameSchema) })
        .optional(),
    })
    .optional(),
  id: agentIdSchema,
  /** The person's own name for it, if there is one. */
  name: agentText,
  /** Its name without the person's choice. Present only while `name` is their own. */
  usualName: agentText.optional(),
  state: agentStateSchema,
  /**
   * Only with `ready`: the server could not learn whether anyone is signed in. The agent may still
   * start a session. Absent from older servers.
   */
  signInUnknown: z.literal(true).optional(),
  version: agentText.nullable(),
  release: z
    .object({
      latestVersion: agentText.nullable(),
      checkedAt: z.int().nonnegative(),
      newer: z.boolean(),
    })
    .optional(),
  /**
   * For any state but `ready`, what is wrong and what the user can do. With `ready`, what the user
   * should know of its sign-in, or `null`.
   */
  message: agentText.nullable(),
  /** The modes it offers now, in ladder order. Absent from older servers. */
  permissionModes: offeredModesSchema.optional(),
  /** Absent from older servers. */
  capabilities: agentCapabilitiesSchema.optional(),
  /** Whether the agent is given Whaleshark's tools. Absent from older servers. */
  tools: z.boolean().optional(),
  /** Whether the agent can be selected as the title writer. Absent from older servers. */
  canWriteTitles: z.boolean().optional(),
  setup: agentSetupSchema.optional(),
});

export type Agent = z.output<typeof agentSchema>;

export const agentsListParamsSchema = z.object({ checkUpdates: z.literal(true).optional() });

export const agentsListResultSchema = z.object({
  /** One entry per agent the server offers, in the server's order. */
  agents: z.array(agentSchema).max(maxAgents),
  removed: z.record(agentIdSchema, acpCommand.shape.name).optional(),
});

export const agentsModelsParamsSchema = z.object({
  agent: agentIdSchema,
  /**
   * `recent` takes a kept list only when it is at most a minute old, and `now` takes none. Absent
   * takes any list the server keeps. An older server ignores it.
   */
  refresh: z.enum(["recent", "now"]).optional(),
});

export type ModelsRefresh = NonNullable<z.output<typeof agentsModelsParamsSchema>["refresh"]>;

export const maxModels = 100;
export const maxModelDescriptionLength = 1000;
export const maxThinkingLevels = 10;
export const maxThinkingLevelNameLength = 100;

export const thinkingLevelSchema = z.object({
  id: thinkingLevelIdSchema,
  name: boundedText(maxThinkingLevelNameLength),
});

export type ThinkingLevel = z.output<typeof thinkingLevelSchema>;

export const contextTierSchema = z.object({
  id: thinkingLevelIdSchema,
  tokens: z.int().positive(),
  extraCost: z.boolean().nullable(),
  priceNote: boundedText(256).optional(),
});
export type ContextTier = z.output<typeof contextTierSchema>;

export const copilotAgentsResultSchema = z.object({
  agents: z
    .array(
      z.object({
        id: copilotAgentIdSchema,
        name: boundedText(128),
        source: z.enum(["user", "project"]),
        description: boundedText(512).nullable(),
        unavailableReason: boundedText(256).optional(),
      }),
    )
    .max(200),
  message: boundedText(256).optional(),
});
export type CopilotAgents = z.output<typeof copilotAgentsResultSchema>;

/** Its thinking levels go from the least thinking to the most. */
export const agentModelSchema = z
  .object({
    id: modelIdSchema,
    name: boundedText(maxModelNameLength),
    description: boundedText(maxModelDescriptionLength).nullable(),
    /** The name of the API provider the agent runs it through, when the agent reports one. */
    provider: boundedText(maxModelNameLength).optional(),
    /** Whether the agent runs it when no model is chosen. */
    default: z.boolean(),
    fast: z.boolean().optional(),
    /** Whether it takes recordings, attachments of the kind `audio`. Absent means it does not. */
    audio: z.boolean().optional(),
    /** Whether a person added it by id on this connection rather than the agent listing it. */
    added: z.boolean().optional(),
    thinkingLevels: z.array(thinkingLevelSchema).max(maxThinkingLevels),
    defaultThinkingLevel: thinkingLevelIdSchema.nullable(),
    contextTiers: z.array(contextTierSchema).max(32).optional(),
    defaultContextTier: thinkingLevelIdSchema.optional(),
    retirementDate: z.iso.date().optional(),
    retentionNote: boundedText(512).optional(),
  })
  .superRefine((model, context) => {
    const tiers = model.contextTiers?.map((t) => t.id) ?? [];
    if (new Set(tiers).size !== tiers.length)
      context.addIssue({
        code: "custom",
        path: ["contextTiers"],
        message: "expected unique tier ids",
      });
    if (model.defaultContextTier !== undefined && !tiers.includes(model.defaultContextTier))
      context.addIssue({
        code: "custom",
        path: ["defaultContextTier"],
        message: "expected a listed tier",
      });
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

export function preferredContextTier(
  model: Pick<AgentModel, "contextTiers" | "defaultContextTier">,
) {
  const tiers = model.contextTiers ?? [];
  const standard = tiers.filter((t) => t.extraCost === false).sort((a, b) => b.tokens - a.tokens);
  const unknown = tiers.filter((t) => t.extraCost === null).sort((a, b) => a.tokens - b.tokens);
  return standard[0] ?? unknown.find((t) => t.id === model.defaultContextTier) ?? unknown[0];
}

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

/** Why a server refuses to start or switch to an agent turned off on it. */
export const turnedOffText =
  "This agent is turned off on this connection. Turn it on in Settings, Agents.";

/**
 * Appends missing additions, dropping the last listed models as needed to keep the default
 * and all added ids within `maxModels`. An added model takes the
 * provider of the listed models whose ids share its prefix before a slash, when they agree on one.
 */
export function withAddedModels(
  listed: readonly AgentModel[],
  added: readonly AddedModel[],
): AgentModel[] {
  const models = [...listed];
  const addedIds = new Set(added.map((model) => model.id));
  for (const model of added) {
    if (models.some((known) => known.id === model.id)) continue;
    if (models.length >= maxModels) {
      const last = models.findLastIndex((entry) => !entry.default && !addedIds.has(entry.id));
      if (last < 0) break;
      models.splice(last, 1);
    }
    const provider = sharedProvider(listed, model.id);
    models.push({
      id: model.id,
      name: model.name ?? model.id,
      description: null,
      ...(provider !== undefined && { provider }),
      default: false,
      added: true,
      thinkingLevels: [],
      defaultThinkingLevel: null,
    });
  }
  return models;
}

function sharedProvider(listed: readonly AgentModel[], id: string): string | undefined {
  const slash = id.indexOf("/");
  if (slash <= 0) return undefined;
  const prefix = id.slice(0, slash + 1);
  const providers = new Set(
    listed.filter((model) => model.id.startsWith(prefix)).map((model) => model.provider),
  );
  const [only] = providers;
  return providers.size === 1 ? only : undefined;
}

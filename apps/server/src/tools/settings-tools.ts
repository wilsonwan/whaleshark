import {
  branchInstructionsSchema,
  branchNamingSchema,
  branchPrefixSchema,
  displayIconSchema,
  displayNameSchema,
  maxDisplayNameLength,
  maxMachineIconLength,
  errorCode,
  maxBranchInstructionsBytes,
  maxBranchPrefixBytes,
  maxModeIdLength,
  maxModelIdLength,
  maxModelNameLength,
  addedModelSchema,
  agentIdSchema,
  agentPreferenceSchema,
  maxAddedModels,
  maxOnlyModels,
  maxPreferredModels,
  maxPathLength,
  maxThinkingLevelIdLength,
  modelIdSchema,
  newSessionAgentSchema,
  permissionModeSchema,
  priceRowSchema,
  projectTrustSchema,
  settingsUpdateParamsSchema,
  thinkingLevelIdSchema,
  worktreeFolderSchema,
  type SettingsValues,
} from "@whaleshark/protocol";
import { z } from "zod";
import { checkSettingText, SettingsError } from "../settings.ts";
import { sender } from "../sessions.ts";
import { encodedBytes, maxResultBytes } from "./catalogue.ts";
import { pageFrom } from "./session-results.ts";
import { tool } from "./session-tools.ts";

function plain(value: unknown, depth = 0): boolean {
  if (typeof value !== "object" || value === null) return value !== undefined;
  if (depth > 3) return false;
  const array = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
    return false;
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) return false;
  return keys.every((key, index) => {
    if (array && key === "length") return true;
    if (array && key !== String(index)) return false;
    if (
      typeof key !== "string" ||
      key === "__proto__" ||
      key === "prototype" ||
      key === "constructor"
    )
      return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable === true && plain(field.value, depth + 1);
  });
}

const ownInput = (value: unknown) => (plain(value) ? value : null);

const readInput = z.preprocess(
  ownInput,
  z.strictObject({
    names: z
      .array(
        z
          .string()
          .max(64)
          .regex(/^[A-Za-z][A-Za-z0-9]*$/),
      )
      .min(1)
      .max(32)
      .refine((names) => new Set(names).size === names.length)
      .meta({ uniqueItems: true })
      .optional(),
    offset: z.int().min(0).max(256).optional(),
  }),
);

const toolModelId = modelIdSchema.meta({ maxLength: maxModelIdLength });

const toolAgent = z.strictObject({
  ...newSessionAgentSchema.shape,
  model: toolModelId.nullable(),
  thinkingLevel: thinkingLevelIdSchema.meta({ maxLength: maxThinkingLevelIdLength }).nullable(),
});

const {
  quickReplies: _quickReplies,
  usageSources: _usageSources,
  agentDetails: _agentDetails,
  keepRecord: _,
  archiveAfterMerge: _archive,
  ...settingsForAgents
} = settingsUpdateParamsSchema.shape;

const values = z
  .strictObject({
    ...settingsForAgents,
    defaultPermissionMode: permissionModeSchema.meta({ maxLength: maxModeIdLength }).optional(),
    defaultProjectTrust: projectTrustSchema.meta({ maxLength: 9 }).optional(),
    branchPrefix: branchPrefixSchema.meta({ maxLength: maxBranchPrefixBytes }).optional(),
    branchNaming: branchNamingSchema.meta({ maxLength: 8 }).optional(),
    branchInstructions: branchInstructionsSchema
      .meta({ maxLength: maxBranchInstructionsBytes })
      .optional(),
    displayName: displayNameSchema.meta({ maxLength: maxDisplayNameLength }).optional(),
    displayIcon: displayIconSchema.meta({ maxLength: maxMachineIconLength }).optional(),
    newSessionAgent: toolAgent.nullable().optional(),
    titleWriter: toolAgent
      .omit({ fast: true })
      .or(z.literal("api").meta({ maxLength: 3 }))
      .nullable()
      .optional(),
    worktreeFolder: worktreeFolderSchema.meta({ maxLength: maxPathLength }).nullable().optional(),
    priceOverrides: z
      .array(
        priceRowSchema.extend({
          model: modelIdSchema.meta({ maxLength: maxModelIdLength }),
        }),
      )
      .max(200)
      .optional(),
    agentPreferences: z
      .record(
        agentIdSchema,
        agentPreferenceSchema.omit({ env: true }).extend({
          hidden: z.array(toolModelId).max(maxPreferredModels).optional(),
          order: z.array(toolModelId).max(maxPreferredModels).optional(),
          added: z
            .array(
              addedModelSchema.extend({
                id: toolModelId,
                name: addedModelSchema.shape.name
                  .unwrap()
                  .meta({ maxLength: maxModelNameLength })
                  .optional(),
              }),
            )
            .max(maxAddedModels)
            .optional(),
          startWith: toolModelId.nullable().optional(),
        }),
      )
      .optional(),
    onlyModels: z.record(agentIdSchema, z.array(toolModelId).max(maxOnlyModels)).optional(),
    agentSettingsAccess: settingsUpdateParamsSchema.shape.agentSettingsAccess
      .unwrap()
      .meta({ maxLength: 7 })
      .optional(),
    agentAnswerScope: settingsUpdateParamsSchema.shape.agentAnswerScope
      .unwrap()
      .meta({ maxLength: 7 })
      .optional(),
  })
  .omit({
    titleApi: true,
    projectsFolder: true,
    updateByItself: true,
    updateAgents: true,
    scope: true,
    changed: true,
  })
  .refine((input) => Object.keys(input).length <= 8)
  .meta({ minProperties: 1, maxProperties: 8 })
  .pipe(settingsUpdateParamsSchema);
const updateInput = z.preprocess(ownInput, z.strictObject({ values }));

function parts(name: keyof SettingsValues, value: SettingsValues[keyof SettingsValues]) {
  if (Array.isArray(value) && value.length)
    return value.map((row, part) => ({ value: [row], part, parts: value.length }));
  if (name === "worktreeFolder" && typeof value === "string") {
    const points = Array.from(value);
    const parts = Math.ceil(points.length / 1000);
    if (parts > 1)
      return Array.from({ length: parts }, (_, part) => ({
        value: points.slice(part * 1000, part * 1000 + 1000).join(""),
        part,
        parts,
      }));
  }
  return [{ value }];
}

export const settingsTools = [
  tool({
    name: "settings_read",
    area: "settings",
    title: "Read connection settings",
    description:
      "Read all accessible machine settings or select names. Each entry gives name, value and whether a change is direct or needs confirmation. Join folder chunks and concatenate price lists in zero-based part order. Pass next as offset with the same selection until next is null.",
    input: readInput,
    run(server, session, { names, offset = 0 }, signal) {
      const selected = server.readSettings({ [sender]: { session, signal } }, names);
      const entries = selected.flatMap(({ name, value, change }) =>
        parts(name, value).map((piece) => ({ name, change, ...piece })),
      );
      if (offset > entries.length)
        throw new SettingsError(errorCode.invalidParams, "Offset past the settings list");
      const page = pageFrom(
        entries,
        offset,
        (entry) => entry,
        (entries, next) => ({ entries, next }),
      );
      if (page.next === offset || encodedBytes(page) > maxResultBytes)
        throw new SettingsError(errorCode.limitReached, "The settings page is too large");
      checkSettingText((text) => server.scrub(session, text), JSON.stringify(page));
      return page;
    },
  }),
  tool({
    name: "settings_update",
    area: "settings",
    title: "Change connection settings",
    description:
      "Change one to eight machine settings together. Use settings_read to check access first. A person decides the whole proposal if any change needs confirmation. Returns updated names. At most ten changes per session per hour.",
    input: updateInput,
    askFirst: true,
    needsTurn: true,
    run(server, session, { values }, signal) {
      return server.updateSettings({ [sender]: { session, signal } }, values);
    },
  }),
];

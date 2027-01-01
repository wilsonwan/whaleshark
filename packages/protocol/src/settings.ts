import { windowsShellSchema, type WindowsShell } from "./windows-shell.ts";
import { z } from "zod";
import { titleApiSchema, type TitleApi } from "./title-api.ts";
import { titleInstructionsSchema } from "./title-instructions.ts";
import { agentDetailsSchema, type AgentDetails } from "./agent-details.ts";
import {
  archiveAfterMergeSchema,
  type ArchiveAfterMerge,
  agentSettingsAccessSchema,
  agentAnswerScopeSchema,
  agentPreferencesSchema,
  quickRepliesSchema,
  usageSourcesSchema,
  type AgentPreferences,
  onlyModelsSchema,
  type OnlyModels,
  branchNamingSchema,
  type BranchNamingChoice,
  machineIcons,
  maxDisplayNameLength,
  newSessionAgentSchema,
  agentWriterSchema,
  type TitleWriter,
  type ShortTextWriter,
  apiWriterSchema,
  type MachineIcon,
  type NewSessionAgent,
  subagentSettings,
  priceOverridesSchema,
  modelAliasesSchema,
  type ModelAlias,
  type PriceRow,
} from "./directory.ts";
import { gitTextRulesSchema, gitTextStyleSchema, type GitTextStyle } from "./git-text.ts";
import { permissionModeSchema, projectTrustSchema } from "./permissions.ts";
import type { PermissionMode, ProjectTrust } from "./permissions.ts";
import { controlCharacter } from "./projects.ts";
import {
  branchInstructionsSchema,
  branchPrefixSchema,
  codePointsUpTo,
  projectsFolderSchema,
  worktreeFolderSchema,
} from "./worktrees.ts";

export const displayNameSchema = codePointsUpTo(maxDisplayNameLength)
  .refine((name) => !controlCharacter.test(name), "expected no control character")
  .refine((name) => name === name.trim(), "expected no white space at either end");

/** Empty is no choice. */
export const displayIconSchema = z.enum(["", ...machineIcons]);

/** A level or fast mode is of a model, so each needs one. */
export const newSessionAgentUpdateSchema = z
  .strictObject(newSessionAgentSchema.shape)
  .refine(({ model, thinkingLevel, fast }) => model !== null || (thinkingLevel === null && !fast), {
    path: ["model"],
    message: "expected a model with a thinking level or fast mode",
  });

const agentWriterUpdateSchema = z
  .strictObject(agentWriterSchema.shape)
  .refine(({ model, thinkingLevel }) => model !== null || thinkingLevel === null, {
    path: ["model"],
    message: "expected a model with a thinking level",
  });
export const titleWriterUpdateSchema = agentWriterUpdateSchema.or(z.literal("api"));
export const shortTextWriterUpdateSchema = agentWriterUpdateSchema.or(apiWriterSchema);

export type SettingsValues = {
  defaultPermissionMode: PermissionMode;
  defaultProjectTrust: ProjectTrust;
  /** Null while none is set. */
  newSessionAgent?: NewSessionAgent | null;
  titleWriter?: TitleWriter | null;
  gitTextWriter?: ShortTextWriter | null;
  dictationWriter?: ShortTextWriter | null;
  titleInstructions?: string;
  titleApi?: TitleApi | null;
  /** Null for `worktrees` in the data folder. */
  worktreeFolder: string | null;
  prepareWorktrees?: boolean;
  /** The folder for new projects. Absent or null for `newProjectsFolder`. */
  projectsFolder?: string | null;
  branchPrefix: string;
  branchNaming?: BranchNamingChoice;
  branchInstructions?: string;
  gitTextStyle?: GitTextStyle;
  gitTextRules?: string;
  pullRequestTemplate?: boolean;
  dropAgentCredit?: boolean;
  gitAutoPull?: boolean;
  /** Absent or empty while the machine goes by its host name. */
  displayName?: string;
  /** Absent or empty while the machine has its detected icon. */
  displayIcon?: MachineIcon | "";
  subagentDepth?: number;
  subagentsRunning?: number;
  subagentFailures?: number;
  continueAfterLimit?: boolean;
  archiveAfterMerge?: ArchiveAfterMerge;
  archiveInactive?: boolean;
  archiveIdleDays?: number;
  archiveKeepPullRequests?: boolean;
  archiveOnClose?: boolean;
  snoozeUntilLimit?: boolean;
  worktreeSweep?: boolean;
  worktreeIdleDays?: number;
  priceOverrides?: PriceRow[];
  windowsShell?: WindowsShell;
  modelAliases?: ModelAlias[];
  agentBrowserAccess?: boolean;
  allowPortForwardStreams?: boolean;
  discoverSessionPorts?: boolean;
  updateAgents?: boolean;
  checkAgentUpdates?: boolean;
  agentSettingsAccess?: z.output<typeof agentSettingsAccessSchema>;
  agentAnswerScope?: z.output<typeof agentAnswerScopeSchema>;
  agentPreferences?: AgentPreferences;
  onlyModels?: OnlyModels;
  agentDetails?: AgentDetails;
  quickReplies?: Record<string, boolean>;
  usageSources?: Record<string, boolean>;
  promptSuggestions?: boolean;
  keepAwake?: boolean;
  keepRecord?: boolean;
  updateByItself?: boolean;
};

/**
 * Whom a person's change of a setting that follows them is for: every computer, or only the one
 * asked. A computer asked for `everywhere` drops a value it had for itself. Without one, a
 * computer with a value for itself changes that one, and any other the common one.
 */
export const settingsScopeSchema = z.enum(["everywhere", "here"]);
export type SettingsScope = z.output<typeof settingsScopeSchema>;

/** Each setting to change. At least one is required, and a name this version does not know fails. */
const entryNames = z.array(z.string().max(512)).max(500).optional();

/**
 * The entries of its lists that a `settings.update` changes. With them, only those entries are
 * taken from the list, one that the list leaves out is removed, and every other entry stays as the
 * server has it. A list that is not named here is replaced whole. A server that takes it announces
 * `changed-settings`. Entries of `priceOverrides` and `modelAliases` use `priceEntryName`, and those of
 * `onlyModels`, `agentDetails`, `quickReplies` and `usageSources` by the agent. `quickReplies`
 * requires `changed-quick-replies`, `usageSources` requires `usage-choice`, and `agentDetails` a
 * server that gives that setting.
 * An entry of `agentPreferences` is one field of an agent,
 * `<agent>/<field>`, or one of its variables, `<agent>/env/<name>`.
 */
export const changedEntriesSchema = z.strictObject({
  priceOverrides: entryNames,
  modelAliases: entryNames,
  onlyModels: entryNames,
  agentDetails: entryNames,
  quickReplies: entryNames,
  usageSources: entryNames,
  agentPreferences: entryNames,
});
export type ChangedEntries = z.output<typeof changedEntriesSchema>;

export const settingsUpdateParamsSchema = z
  .strictObject({
    defaultPermissionMode: permissionModeSchema.optional(),
    defaultProjectTrust: projectTrustSchema.optional(),
    /** Null clears it. */
    newSessionAgent: newSessionAgentUpdateSchema.nullable().optional(),
    titleWriter: titleWriterUpdateSchema.nullable().optional(),
    gitTextWriter: shortTextWriterUpdateSchema.nullable().optional(),
    dictationWriter: shortTextWriterUpdateSchema.nullable().optional(),
    titleInstructions: titleInstructionsSchema.optional(),
    titleApi: titleApiSchema.nullable().optional(),
    /** Null restores the default. */
    worktreeFolder: worktreeFolderSchema.nullable().optional(),
    prepareWorktrees: z.boolean().optional(),
    /** Null restores the default. */
    projectsFolder: projectsFolderSchema.nullable().optional(),
    branchPrefix: branchPrefixSchema.optional(),
    branchNaming: branchNamingSchema.optional(),
    branchInstructions: branchInstructionsSchema.optional(),
    /** This and the next three require `git-text-rules`. */
    gitTextStyle: gitTextStyleSchema.optional(),
    gitTextRules: gitTextRulesSchema.optional(),
    pullRequestTemplate: z.boolean().optional(),
    dropAgentCredit: z.boolean().optional(),
    gitAutoPull: z.boolean().optional(),
    /** Empty restores the host name. */
    displayName: displayNameSchema.optional(),
    /** Empty restores the detected icon. */
    displayIcon: displayIconSchema.optional(),
    priceOverrides: priceOverridesSchema.optional(),
    modelAliases: modelAliasesSchema.optional(),
    subagentDepth: subagentSettings.subagentDepth.optional(),
    subagentsRunning: subagentSettings.subagentsRunning.optional(),
    subagentFailures: subagentSettings.subagentFailures.optional(),
    continueAfterLimit: z.boolean().optional(),
    archiveAfterMerge: archiveAfterMergeSchema.optional(),
    archiveInactive: z.boolean().optional(),
    archiveIdleDays: z.int().min(1).max(365).optional(),
    archiveKeepPullRequests: z.boolean().optional(),
    archiveOnClose: z.boolean().optional(),
    snoozeUntilLimit: z.boolean().optional(),
    worktreeSweep: z.boolean().optional(),
    worktreeIdleDays: z.int().min(1).max(365).optional(),
    windowsShell: windowsShellSchema.optional(),
    agentBrowserAccess: z.boolean().optional(),
    allowPortForwardStreams: z.boolean().optional(),
    discoverSessionPorts: z.boolean().optional(),
    updateAgents: z.boolean().optional(),
    checkAgentUpdates: z.boolean().optional(),
    agentSettingsAccess: agentSettingsAccessSchema.optional(),
    agentAnswerScope: agentAnswerScopeSchema.optional(),
    /** Replaces the preferences of every agent. */
    agentPreferences: agentPreferencesSchema.optional(),
    /** Replaces the lists of every agent. */
    onlyModels: onlyModelsSchema.optional(),
    /** Replaces the details of every agent. Only for a server that gives this setting. */
    agentDetails: agentDetailsSchema.optional(),
    quickReplies: quickRepliesSchema.optional(),
    /** Replaces the answers of every agent. Requires `usage-choice`. */
    usageSources: usageSourcesSchema.optional(),
    promptSuggestions: z.boolean().optional(),
    keepAwake: z.boolean().optional(),
    keepRecord: z.boolean().optional(),
    updateByItself: z.boolean().optional(),
    scope: settingsScopeSchema.optional(),
    changed: changedEntriesSchema.optional(),
  })
  .refine(
    (params) =>
      params.defaultPermissionMode !== undefined ||
      params.defaultProjectTrust !== undefined ||
      params.newSessionAgent !== undefined ||
      params.titleWriter !== undefined ||
      params.gitTextWriter !== undefined ||
      params.dictationWriter !== undefined ||
      params.titleInstructions !== undefined ||
      params.titleApi !== undefined ||
      params.worktreeFolder !== undefined ||
      params.prepareWorktrees !== undefined ||
      params.projectsFolder !== undefined ||
      params.subagentDepth !== undefined ||
      params.subagentsRunning !== undefined ||
      params.subagentFailures !== undefined ||
      params.continueAfterLimit !== undefined ||
      params.archiveAfterMerge !== undefined ||
      params.archiveInactive !== undefined ||
      params.archiveIdleDays !== undefined ||
      params.archiveKeepPullRequests !== undefined ||
      params.archiveOnClose !== undefined ||
      params.snoozeUntilLimit !== undefined ||
      params.worktreeSweep !== undefined ||
      params.worktreeIdleDays !== undefined ||
      params.priceOverrides !== undefined ||
      params.modelAliases !== undefined ||
      params.branchPrefix !== undefined ||
      params.branchNaming !== undefined ||
      params.branchInstructions !== undefined ||
      params.gitTextStyle !== undefined ||
      params.gitTextRules !== undefined ||
      params.pullRequestTemplate !== undefined ||
      params.dropAgentCredit !== undefined ||
      params.gitAutoPull !== undefined ||
      params.displayName !== undefined ||
      params.displayIcon !== undefined ||
      params.windowsShell !== undefined ||
      params.agentBrowserAccess !== undefined ||
      params.allowPortForwardStreams !== undefined ||
      params.discoverSessionPorts !== undefined ||
      params.updateAgents !== undefined ||
      params.checkAgentUpdates !== undefined ||
      params.agentSettingsAccess !== undefined ||
      params.agentAnswerScope !== undefined ||
      params.agentPreferences !== undefined ||
      params.onlyModels !== undefined ||
      params.agentDetails !== undefined ||
      params.quickReplies !== undefined ||
      params.usageSources !== undefined ||
      params.promptSuggestions !== undefined ||
      params.keepAwake !== undefined ||
      params.keepRecord !== undefined ||
      params.updateByItself !== undefined,
    "expected at least one setting",
  );

export const settingsUpdateResultSchema = z.object({});

/** The settings that a computer has a value for itself for go back to the common value. */
export const settingsFollowParamsSchema = z.object({
  names: z.array(z.string().max(64)).min(1).max(64),
});

import { z } from "zod";
import {
  agentSettingsAccessSchema,
  agentAnswerScopeSchema,
  subagentSettings,
  priceOverridesSchema,
  type PriceRow,
} from "./directory.ts";
import { permissionModeSchema, projectTrustSchema } from "./permissions.ts";
import type { PermissionMode, ProjectTrust } from "./permissions.ts";
import { branchPrefixSchema, worktreeFolderSchema } from "./worktrees.ts";

export type SettingsValues = {
  defaultPermissionMode: PermissionMode;
  defaultProjectTrust: ProjectTrust;
  /** Null for `worktrees` in the data folder. */
  worktreeFolder: string | null;
  branchPrefix: string;
  subagentDepth?: number;
  subagentsRunning?: number;
  subagentFailures?: number;
  continueAfterLimit?: boolean;
  snoozeUntilLimit?: boolean;
  worktreeSweep?: boolean;
  worktreeIdleDays?: number;
  priceOverrides?: PriceRow[];
  allowPortForwardStreams?: boolean;
  agentSettingsAccess?: z.output<typeof agentSettingsAccessSchema>;
  agentAnswerScope?: z.output<typeof agentAnswerScopeSchema>;
};

/** Each setting to change. At least one is required, and a name this version does not know fails. */
export const settingsUpdateParamsSchema = z
  .strictObject({
    defaultPermissionMode: permissionModeSchema.optional(),
    defaultProjectTrust: projectTrustSchema.optional(),
    /** Null restores the default. */
    worktreeFolder: worktreeFolderSchema.nullable().optional(),
    branchPrefix: branchPrefixSchema.optional(),
    priceOverrides: priceOverridesSchema.optional(),
    subagentDepth: subagentSettings.subagentDepth.optional(),
    subagentsRunning: subagentSettings.subagentsRunning.optional(),
    subagentFailures: subagentSettings.subagentFailures.optional(),
    continueAfterLimit: z.boolean().optional(),
    snoozeUntilLimit: z.boolean().optional(),
    worktreeSweep: z.boolean().optional(),
    worktreeIdleDays: z.int().min(1).max(365).optional(),
    allowPortForwardStreams: z.boolean().optional(),
    agentSettingsAccess: agentSettingsAccessSchema.optional(),
    agentAnswerScope: agentAnswerScopeSchema.optional(),
  })
  .refine(
    (params) =>
      params.defaultPermissionMode !== undefined ||
      params.defaultProjectTrust !== undefined ||
      params.worktreeFolder !== undefined ||
      params.subagentDepth !== undefined ||
      params.subagentsRunning !== undefined ||
      params.subagentFailures !== undefined ||
      params.continueAfterLimit !== undefined ||
      params.snoozeUntilLimit !== undefined ||
      params.worktreeSweep !== undefined ||
      params.worktreeIdleDays !== undefined ||
      params.priceOverrides !== undefined ||
      params.branchPrefix !== undefined ||
      params.allowPortForwardStreams !== undefined ||
      params.agentSettingsAccess !== undefined ||
      params.agentAnswerScope !== undefined,
    "expected at least one setting",
  );

export const settingsUpdateResultSchema = z.object({});

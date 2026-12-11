import { z } from "zod";
import { permissionModeSchema, projectTrustSchema } from "./permissions.ts";
import type { PermissionMode, ProjectTrust } from "./permissions.ts";
import { branchPrefixSchema, worktreeFolderSchema } from "./worktrees.ts";

export type SettingsValues = {
  defaultPermissionMode: PermissionMode;
  defaultProjectTrust: ProjectTrust;
  /** Null for `worktrees` in the data folder. */
  worktreeFolder: string | null;
  branchPrefix: string;
};

/** Each setting to change. At least one is required, and a name this version does not know fails. */
export const settingsUpdateParamsSchema = z
  .strictObject({
    defaultPermissionMode: permissionModeSchema.optional(),
    defaultProjectTrust: projectTrustSchema.optional(),
    /** Null restores the default. */
    worktreeFolder: worktreeFolderSchema.nullable().optional(),
    branchPrefix: branchPrefixSchema.optional(),
  })
  .refine(
    (params) =>
      params.defaultPermissionMode !== undefined ||
      params.defaultProjectTrust !== undefined ||
      params.worktreeFolder !== undefined ||
      params.branchPrefix !== undefined,
    "expected at least one setting",
  );

export const settingsUpdateResultSchema = z.object({});

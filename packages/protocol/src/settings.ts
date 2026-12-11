import { z } from "zod";
import { permissionModeSchema, projectTrustSchema } from "./permissions.ts";
import type { PermissionMode, ProjectTrust } from "./permissions.ts";

/** The machine's default settings, as the server holds them. */
export type SettingsValues = {
  defaultPermissionMode: PermissionMode;
  defaultProjectTrust: ProjectTrust;
};

/** Each setting to change. At least one is required, and a name this version does not know fails. */
export const settingsUpdateParamsSchema = z
  .strictObject({
    defaultPermissionMode: permissionModeSchema.optional(),
    defaultProjectTrust: projectTrustSchema.optional(),
  })
  .refine(
    (params) =>
      params.defaultPermissionMode !== undefined || params.defaultProjectTrust !== undefined,
    "expected at least one setting",
  );

export const settingsUpdateResultSchema = z.object({});

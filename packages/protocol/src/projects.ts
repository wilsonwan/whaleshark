import { z } from "zod";
import { entityIdSchema, entityKinds, maxProjectNameLength } from "./directory.ts";
import { clientPathSchema } from "./paths.ts";
import { projectTrustSchema } from "./permissions.ts";
import { agentVariablesSchema } from "./agent-variables.ts";
import { envNameSchema, mcpSecretSchema } from "./mcp.ts";

export const controlCharacter = /\p{Cc}/u;

/**
 * A name a client gives a project. It is trimmed, and must then be 1 to 100 characters with no
 * control character.
 */
export const projectNameSchema = z
  .string()
  .trim()
  .refine((name) => {
    const count = Array.from(name).length;
    return count >= 1 && count <= maxProjectNameLength && !controlCharacter.test(name);
  }, `expected 1 to ${maxProjectNameLength} characters, with no control character, once trimmed`);

export const projectSchema = z.object({
  id: entityIdSchema,
  ...entityKinds.project.data.shape,
});

export type Project = z.output<typeof projectSchema>;

export const projectsAddParamsSchema = z.object({
  path: clientPathSchema,
});

export const projectsAddResultSchema = z.object({
  project: projectSchema,
});

export const projectsRenameParamsSchema = z.object({
  id: entityIdSchema,
  name: projectNameSchema,
});

export const projectsRenameResultSchema = z.object({
  /** The project, after the change. */
  project: projectSchema,
});

export const iconTypes = [
  "image/svg+xml",
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/x-icon",
] as const;

export type IconType = (typeof iconTypes)[number];

/** The largest icon a server gives, in bytes. */
export const maxIconBytes = 512 * 1024;

const iconTypeSchema = z.string().min(1).max(64);
const iconVersionSchema = z.string().min(1).max(64);

export const projectsIconParamsSchema = z.object({
  project: entityIdSchema,
  /** The image types the client can draw. Any when absent. A type the server does not know is ignored. */
  types: z.array(iconTypeSchema).max(16).optional(),
  /** The version the client holds. */
  version: iconVersionSchema.optional(),
});

export const projectsIconResultSchema = z.object({
  /** Null when the project has none the client can draw. */
  icon: z
    .object({
      /** Equal for equal bytes, and opaque. */
      version: iconVersionSchema,
      type: iconTypeSchema,
      /** The image in padded base64. Absent when `version` is the one the client holds. */
      data: z
        .string()
        .max(4 * Math.ceil(maxIconBytes / 3))
        .optional(),
    })
    .nullable(),
});

export type ProjectsIconResult = z.output<typeof projectsIconResultSchema>;

export const projectsSetTrustParamsSchema = z.object({
  project: entityIdSchema,
  trust: projectTrustSchema,
});

export const projectsSetTrustResultSchema = z.object({});

export const projectVariableMethods = {
  /**
    Replaces the list of a project's environment variables. A secret one is listed by name only;
    its value is set with `projects.setSecret`. A saved value no longer listed as secret is deleted.
  */
  "projects.setVariables": {
    params: z.object({ project: entityIdSchema, env: agentVariablesSchema }),
    result: z.object({}),
  },
  /**
    Saves the value of one secret environment variable of a project and lists it as secret, in
    place of a plain one of that name. A null value deletes the saved value and unlists it. The
    value is never sent back.
  */
  "projects.setSecret": {
    params: z.object({
      project: entityIdSchema,
      name: envNameSchema,
      value: mcpSecretSchema.nullable(),
    }),
    result: z.object({}),
  },
};

import { z } from "zod";
import { entityIdSchema, entityKinds, maxProjectNameLength } from "./directory.ts";
import { clientPathSchema } from "./paths.ts";
import { projectTrustSchema } from "./permissions.ts";

/** A control character: Unicode's general category Cc. */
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

export const projectsSetTrustParamsSchema = z.object({
  project: entityIdSchema,
  trust: projectTrustSchema,
});

export const projectsSetTrustResultSchema = z.object({});

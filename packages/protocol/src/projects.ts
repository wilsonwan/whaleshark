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

/** A project as a method returns it: its id, and the same fields as its directory entity. */
export const projectSchema = z.object({
  id: entityIdSchema,
  ...entityKinds.project.data.shape,
});

export type Project = z.output<typeof projectSchema>;

export const projectsAddParamsSchema = z.object({
  /** The folder to add, by the path rules. */
  path: clientPathSchema,
});

export const projectsAddResultSchema = z.object({
  /** The new project. */
  project: projectSchema,
});

export const projectsRenameParamsSchema = z.object({
  /** The project's id. */
  id: entityIdSchema,
  /** The new name. */
  name: projectNameSchema,
});

export const projectsRenameResultSchema = z.object({
  /** The project, after the change. */
  project: projectSchema,
});

export const projectsSetTrustParamsSchema = z.object({
  /** The project's id. */
  project: entityIdSchema,
  /** The new trust. */
  trust: projectTrustSchema,
});

export const projectsSetTrustResultSchema = z.object({});

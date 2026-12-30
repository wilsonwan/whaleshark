import { commandChoicesSchema } from "./folder-commands.ts";
import { projectGitTextSchema } from "./git-text.ts";
import { titleInstructionsSchema } from "./title-instructions.ts";
import { z } from "zod";
import { entityIdSchema, maxProjectIconLength } from "./directory.ts";
import { permissionModeSchema } from "./permissions.ts";
import {
  controlCharacter,
  maxIconBytes,
  projectsIconParamsSchema,
  projectsIconResultSchema,
} from "./projects.ts";
import { newSessionAgentUpdateSchema } from "./settings.ts";

/**
 * A project keeps what its new sessions start with and which icon it has, with
 * `projects.setChoices` and `projects.icons`.
 */
export const projectChoicesFeature = "project-choices";

/** The most pictures `projects.icons` gives. */
export const maxIconChoices = 12;

/** What stands for the project's letter in the place of a picture's path. */
export const letterIcon = "";

/** A picture by its path in the project, with `/` between the names, or `letterIcon`. */
export const projectIconSchema = z
  .string()
  .refine(
    (path) => new TextEncoder().encode(path).length <= maxProjectIconLength,
    "expected less text",
  )
  .refine((path) => !controlCharacter.test(path), "expected no control character")
  .refine(
    (path) =>
      path === letterIcon ||
      path.split("/").every((name) => name !== "" && name !== "." && name !== ".."),
    "expected a path inside the folder",
  );

const icon = projectsIconResultSchema.shape.icon.unwrap().required();

export const projectChoicesMethods = {
  /**
    Changes what was chosen for a project. Null lets it follow its computer again, and what is left
    out stays. The agent, icon, `gitText` and `titleInstructions` count for the same project on
    the person's other computers. The mode never does.
  */
  "projects.setChoices": {
    params: z
      .object({
        project: entityIdSchema,
        commands: commandChoicesSchema.optional(),
        expectedCommands: commandChoicesSchema.optional(),
        startAgent: newSessionAgentUpdateSchema.nullable().optional(),
        startMode: permissionModeSchema.nullable().optional(),
        icon: projectIconSchema.nullable().optional(),
        /** Requires `git-text-rules`. */
        gitText: projectGitTextSchema.optional(),
        titleInstructions: titleInstructionsSchema.optional(),
      })
      .refine(
        ({ startAgent, startMode, icon, commands, gitText, titleInstructions }) =>
          commands !== undefined ||
          startAgent !== undefined ||
          startMode !== undefined ||
          icon !== undefined ||
          gitText !== undefined ||
          titleInstructions !== undefined,
        "expected at least one choice",
      ),
    result: z.object({}),
  },
  /**
    The pictures in a project that may be its icon, the best first and each once. All of them
    together have `maxIconBytes` at most.
  */
  "projects.icons": {
    params: projectsIconParamsSchema.omit({ version: true }),
    result: z.object({
      icons: z
        .array(icon.extend({ path: z.string().max(maxProjectIconLength) }))
        .max(maxIconChoices),
    }),
  },
};

/** The bytes that all pictures of one `projects.icons` have together at most. */
export const maxIconChoicesBytes = maxIconBytes;

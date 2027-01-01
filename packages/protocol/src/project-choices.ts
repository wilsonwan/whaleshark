import {
  commandChoicesSchema,
  repositoryCommandsSchema,
  repositoryCommandSchema,
} from "./folder-commands.ts";
import { folderMarkSchema } from "./folder-marks.ts";
import { projectGitTextSchema } from "./git-text.ts";
import { titleInstructionsSchema } from "./title-instructions.ts";
import { z } from "zod";
import { agentIdSchema, entityIdSchema, maxProjectIconLength } from "./directory.ts";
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
export const folderAgentsFeature = "folder-agents";

/** The most pictures `projects.icons` gives. */
export const maxIconChoices = 12;

/** The bytes that all pictures of one `projects.icons` have together at most. */
export const maxIconChoicesBytes = maxIconBytes;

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

const picture = projectsIconResultSchema.shape.icon.unwrap().extend({
  path: projectIconSchema.min(1),
  data: z
    .base64()
    .min(1)
    .max(4 * Math.ceil(maxIconChoicesBytes / 3)),
});

function decodedBytes(data: string) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export const repositoryFileSchema = z.object({
  icon: projectIconSchema
    .refine((path) => !path.includes("\\") && !/^[a-z]:/i.test(path))
    .optional(),
  worktreeByDefault: z.boolean().optional(),
  commands: repositoryCommandsSchema.default([]),
});

export const projectChoicesMethods = {
  "projects.reviewRepositoryCommand": {
    params: z.object({
      project: entityIdSchema,
      command: repositoryCommandSchema,
      allow: z.boolean(),
    }),
    result: z.object({}),
  },
  /**
    Changes what was chosen for a project. Null lets it follow its computer again, and what is left
    out stays. The agent, icon, `gitText` and `titleInstructions` count for the same project on
    the person's other computers. The mode, automatic updates and agent browser access stay on
    this computer.
  */
  "projects.setChoices": {
    params: z
      .object({
        project: entityIdSchema,
        agentOverride: z
          .object({ agent: agentIdSchema, enabled: z.boolean().nullable() })
          .optional(),
        commands: commandChoicesSchema.optional(),
        expectedCommands: commandChoicesSchema.optional(),
        startAgent: newSessionAgentUpdateSchema.nullable().optional(),
        startMode: permissionModeSchema.nullable().optional(),
        icon: projectIconSchema.nullable().optional(),
        folderMark: folderMarkSchema.nullable().optional(),
        agentBrowserAccess: z.boolean().nullable().optional(),
        /** Requires `git-text-rules`. */
        gitText: projectGitTextSchema.optional(),
        gitAutoPull: z.boolean().nullable().optional(),
        titleInstructions: titleInstructionsSchema.optional(),
      })
      .refine(
        ({
          agentBrowserAccess,
          agentOverride,
          startAgent,
          startMode,
          icon,
          folderMark,
          commands,
          gitText,
          gitAutoPull,
          titleInstructions,
        }) =>
          agentOverride !== undefined ||
          commands !== undefined ||
          startAgent !== undefined ||
          startMode !== undefined ||
          icon !== undefined ||
          folderMark !== undefined ||
          agentBrowserAccess !== undefined ||
          gitText !== undefined ||
          gitAutoPull !== undefined ||
          titleInstructions !== undefined,
        "expected at least one choice",
      )
      .refine(
        ({ icon, folderMark }) => folderMark == null || icon === letterIcon,
        "expected an empty icon path with a folder mark",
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
        .array(picture)
        .max(maxIconChoices)
        .refine(
          (icons) =>
            icons.reduce((total, { data }) => total + decodedBytes(data), 0) <= maxIconChoicesBytes,
          "expected at most 512 KiB of pictures",
        ),
    }),
  },
};

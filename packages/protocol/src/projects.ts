import { z } from "zod";
import {
  entityIdSchema,
  entityKinds,
  maxProjectNameLength,
  worktreeBranchSchema,
} from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { clientPathSchema, realPathSchema } from "./paths.ts";
import { projectTrustSchema } from "./permissions.ts";
import { agentVariablesSchema, maxAgentVariables } from "./agent-variables.ts";
import { envNameSchema, mcpSecretSchema } from "./mcp.ts";

export const folderArchiveFeature = "folder-archive";
export const projectRemovalCountFeature = "project-removal-count";

export const controlCharacter = /\p{Cc}/u;

/** The longest name of a folder the server makes, in UTF-8. */
export const maxNewFolderNameBytes = 255;

const encoder = new TextEncoder();

/** The name of a folder the server makes, by `projects.clone` or `projects.create`. */
export const folderNameSchema = z
  .string()
  .refine(
    (value) =>
      value.length > 0 &&
      value.length <= maxNewFolderNameBytes &&
      !/\p{Cs}/u.test(value) &&
      encoder.encode(value).length <= maxNewFolderNameBytes &&
      !controlCharacter.test(value) &&
      !value.includes("/") &&
      value !== "." &&
      value !== ".." &&
      !value.startsWith("-"),
    "expected one folder name of 1 to 255 bytes without control characters or a leading dash",
  );

const [, projectDataSchema] = entityKinds.project.data.options;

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
  ...projectDataSchema.shape,
});

export type Project = z.output<typeof projectSchema>;

export const projectsAddParamsSchema = z.object({
  path: clientPathSchema,
});

export const projectsAddResultSchema = z.object({
  project: projectSchema,
});

/** Where `projects.create` makes a folder when the client names no parent. */
export const newProjectsFolder = "~/projects";

const noCommitSchema = z.object({
  /**
    `identity`: Git has no name or no email address for commits there. `no-git`: Git is missing, too
    old, or could not start in the folder. `failed`: anything else, also what a client does not know.
  */
  reason: boundedText(32),
  /** With `failed`, Git's own reason. */
  message: boundedText(500).optional(),
});

/** Why a new folder has no first commit. */
export type NoCommit = z.output<typeof noCommitSchema>;

export const projectCreationMethods = {
  /**
    Makes a new folder and adds it as a project. With `first-commit` it holds a README and, when the
    server has a Git that works, one commit with it. Without `parent` the folder goes into the folder
    for new projects, which is made when it is missing. Fails with `already_exists` when the name is
    taken.
  */
  "projects.create": {
    params: z.object({
      name: folderNameSchema,
      parent: clientPathSchema.optional(),
      /** With no-folder, move this session into the folder instead of starting a repository. */
      session: entityIdSchema.optional(),
    }),
    result: projectsAddResultSchema.extend({
      /** Only there when the new folder has no first commit. */
      noCommit: noCommitSchema.optional(),
    }),
  },
  /**
    The first of `name`, `name-2` to `name-99` that nothing has in the folder where
    `projects.create` would make it. It makes nothing. Fails with `already_exists` when all are
    taken, and for a `parent` as `projects.create` does.
  */
  "projects.freeName": {
    params: z.object({ name: folderNameSchema, parent: clientPathSchema.optional() }),
    result: z.object({ name: folderNameSchema }),
  },
};

export const projectsSetArchivedParamsSchema = z.object({
  id: entityIdSchema,
  archived: z.boolean(),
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
    its value is set with `projects.setSecret`. A saved value no longer listed as secret is retired.
    With `changed`, only the variables of those names are taken from `env`, one that `env` leaves
    out is removed, and every other variable stays as the server has it. A server that takes it
    announces `changed-variables`.
  */
  "projects.setVariables": {
    params: z.object({
      project: entityIdSchema,
      env: agentVariablesSchema,
      changed: z
        .array(envNameSchema)
        .max(2 * maxAgentVariables)
        .optional(),
    }),
    result: z.object({}),
  },
  "projects.retiredSecrets": {
    params: z.object({ project: entityIdSchema }),
    result: z.object({ entries: z.array(z.object({ id: z.uuid(), name: envNameSchema })) }),
  },
  "projects.restoreSecret": {
    params: z.object({ project: entityIdSchema, id: z.uuid() }),
    result: z.object({}),
  },
  /**
    Saves the value of one secret environment variable of a project and lists it as secret, in
    place of a plain one of that name. A null value retires the saved value and unlists it. The
    value is never sent back.
  */
  "projects.setSecret": {
    params: z.object({
      project: entityIdSchema,
      name: envNameSchema,
      value: mcpSecretSchema.nullable(),
      onlyIfAbsent: z.literal(true).optional(),
      /** With replace-variable, replace this plain variable instead of adding a new one. */
      replace: envNameSchema.optional(),
    }),
    result: z.object({}),
  },
};

/** The most kept worktrees a removal lists by folder. */
export const maxKeptWorktreesListed = 50;

/** The server's worktrees of a project's sessions that hold work a removal would lose. */
export const keptWorktreesSchema = z.object({
  count: safeCount(),
  /** The first of them, at most 50. */
  listed: z
    .array(z.object({ folder: realPathSchema, branch: worktreeBranchSchema }))
    .max(maxKeptWorktreesListed),
});

export type KeptWorktrees = z.output<typeof keptWorktreesSchema>;

/** What removing a project would stop and delete. The project's own folder is never changed. */
export const projectRemovalSchema = z.object({
  /** Its sessions, archived ones included. */
  sessions: safeCount(),
  /** Its sessions whose turn runs now. */
  running: safeCount(),
  /** The open terminals of the project and of its sessions. */
  terminals: safeCount(),
  /** The automations that start sessions in the project or send to one of its sessions. */
  automations: safeCount(),
  /** Its environment variables, secret ones included. */
  variables: safeCount(),
  /** The server's worktrees of its sessions that the removal deletes from disk. */
  worktrees: safeCount(),
  /** The server's worktrees that hold uncommitted or unpushed work, which stay on disk. */
  kept: keptWorktreesSchema,
});

export type ProjectRemoval = z.output<typeof projectRemovalSchema>;

export const projectRemovalMethods = {
  /** What `projects.remove` would do now. Fails with `not_found` for a project that is gone. */
  "projects.removal": {
    params: z.object({ id: entityIdSchema }),
    result: projectRemovalSchema,
  },
  /**
    Removes a project: stops its sessions, removes its automations and its worktrees that lose
    nothing, and deletes its sessions and variables. Its usage stays. Its folder is not changed.
    With `project-removal-count`, a different session count fails with `changed` before stopping anything.
    Removing a project that was already removed succeeds and changes nothing.
  */
  "projects.remove": {
    params: z.object({ id: entityIdSchema, sessions: safeCount().optional() }),
    result: z.object({ kept: keptWorktreesSchema }),
  },
};

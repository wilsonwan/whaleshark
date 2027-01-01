import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { gitFolderSchema } from "./folders.ts";
import { listedRepositorySchema } from "./github-repositories.ts";
import { realPathSchema } from "./paths.ts";

/**
 * It says where projects may come from with `projects.places`, looks up one repository with
 * `forge.repository`, has the setting `projectsFolder`, and asks about trust only for a folder that
 * holds something an agent reads by itself, which `projects.toTrust` tells.
 */
export const projectPlacesFeature = "project-places";

/** The most folders `projects.places` gives of each kind. */
export const maxPlacesListed = 200;

const folders = z.array(gitFolderSchema).max(maxPlacesListed);

export const projectRelocationFeature = "project-relocation";
export const sessionFolderRecoveryFeature = "session-folder-recovery";
export const sessionFolderMoveFeature = "session-folder-move";
const folderMoveId = entityIdSchema.refine(
  (id) =>
    !/^(?:[a-z]:|~)?[\\/]/i.test(id) &&
    !id.split(/[\\/]/).some((part) => part === "." || part === ".."),
);
export const projectPlacesMethods = {
  "sessions.moveToFolder": {
    params: z.object({ session: folderMoveId, project: folderMoveId, destination: folderMoveId }),
    result: z.object({ project: folderMoveId }),
  },
  "sessions.continueWithoutFolder": {
    /** The project the session still belongs to, whose directory is missing. */
    params: z.object({ session: entityIdSchema, project: entityIdSchema }),
    /** The session's new private project. */
    result: z.object({ project: entityIdSchema }),
  },
  "projects.missing": {
    params: z.object({ project: entityIdSchema }),
    result: z.object({ missing: z.boolean() }),
  },
  "projects.relocate": {
    params: z.object({
      project: entityIdSchema,
      path: realPathSchema,
      confirm: z.string().min(1).optional(),
    }),
    result: z.object({
      warning: z.string(),
      confirm: z.string(),
      missing: z.array(z.object({ folder: realPathSchema })),
    }),
  },
  /**
    The folders on the server's computer that may become projects, without those that are one. It
    looks for a few seconds at most, and changes nothing.
  */
  "projects.places": {
    params: z.object({}),
    result: z.object({
      /** The server's home folder, as a real path. */
      home: realPathSchema,
      /** Folders where agents worked before, also outside Whaleshark, the ones used last first. */
      before: folders,
      /** The folder for new projects as it is set, which may start with `~/` and may be missing. */
      usual: z.string(),
      /** The folders in it that are not in `before`, by name. */
      inUsual: folders,
      /** False while the server still reads where agents worked. Ask again in a moment. */
      complete: z.boolean(),
    }),
  },
  /**
    One repository on GitHub, as the account of the server's computer sees it. Fails with
    `not_found` for one that does not exist or that the account may not see, and with
    `forge_signed_out` or `forge_unavailable` without an account.
  */
  "forge.repository": {
    params: z.object({
      forge: z.literal("github"),
      owner: listedRepositorySchema.shape.owner,
      name: listedRepositorySchema.shape.name,
    }),
    result: z.object({ repository: listedRepositorySchema }),
  },
  /**
    Whether a project's folder holds something that an agent reads by itself when it starts there:
    settings, hooks, MCP servers, commands, skills or instructions. True also when the server
    cannot tell.
  */
  "projects.toTrust": {
    params: z.object({ project: entityIdSchema }),
    result: z.object({ holds: z.boolean() }),
  },
};

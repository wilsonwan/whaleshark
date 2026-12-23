import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { clientPathSchema, maxPathLength, realPathSchema } from "./paths.ts";

export const foldersListParamsSchema = z.object({
  /** The folder to list. The server's home folder when absent. */
  path: clientPathSchema.optional(),
  /** Whether to list folders whose names start with `.`. */
  hidden: z.boolean().optional(),
});

export const folderEntrySchema = z.object({
  name: boundedText(maxPathLength),
  /** The folder holds an entry named `.git`. */
  git: z.boolean(),
  /** The entry is a symbolic link to a folder. */
  link: z.boolean(),
  /** False when the user cannot list the folder. It cannot be opened or added. */
  readable: z.boolean(),
  /** The id of the project whose path is this folder's real path. */
  project: entityIdSchema.optional(),
});

export type FolderEntry = z.output<typeof folderEntrySchema>;

export const foldersListResultSchema = z.object({
  /** The real path of the folder listed. */
  path: realPathSchema,
  /** The real path of its parent folder, or null for `/`. */
  parent: realPathSchema.nullable(),
  /** The server's home folder, as a real path. */
  home: realPathSchema,
  /** The id of the project whose path is this folder. */
  project: entityIdSchema.optional(),
  /** The folders inside it, sorted by name ignoring case, with ties in byte order. */
  entries: z.array(folderEntrySchema),
  /** True when some folders were left out because of the limits. */
  truncated: z.boolean(),
});

export type FoldersListResult = z.output<typeof foldersListResultSchema>;

/**
 * The path of an entry in a listing: the listing's `path`, a `/`, and the entry's `name`, with no
 * doubled `/` after the root.
 */
export function entryPath(folder: string, name: string): string {
  return folder.endsWith("/") ? `${folder}${name}` : `${folder}/${name}`;
}

/**
 * The folder with this path is on a Windows drive, as Linux on Windows (WSL) shows it. Group 1 is
 * the letter of the drive.
 */
export const windowsDrivePath = /^\/mnt\/([a-z])(?=\/|$)/;

/** The most repositories `folders.repositories` gives. */
export const maxGitFolders = 100;

export const gitFolderSchema = z.object({
  /** The folder's real path. */
  path: realPathSchema,
  /** When someone last worked in it, in milliseconds since the epoch. Null when that is not known. */
  used: safeCount().nullable(),
});

export type GitFolder = z.output<typeof gitFolderSchema>;

export const gitFolderMethods = {
  /**
    Looks for a few seconds at most for Git repositories in the usual places of the server's home
    folder, and changes nothing. Leaves out projects and linked worktrees.
  */
  "folders.repositories": {
    params: z.object({
      /** Looks in the home folders of Windows instead, when the server runs in Linux on Windows. */
      place: z.literal("windows").optional(),
    }),
    result: z.object({
      /** The server's home folder, as a real path. */
      home: realPathSchema,
      /** The repositories, the ones used last first. */
      folders: z.array(gitFolderSchema).max(maxGitFolders),
      /** False when the search ended before it had looked everywhere. */
      complete: z.boolean(),
      /** True when the server runs in Linux on Windows, and so takes `place`. */
      windows: z.boolean().optional(),
    }),
  },
};

export type GitFolders = z.output<(typeof gitFolderMethods)["folders.repositories"]["result"]>;

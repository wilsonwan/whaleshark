import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { boundedText } from "./messages.ts";
import { followedLists, serverSettingName, splitServerSettingName } from "./server-settings.ts";
import { folderNameSchema } from "./projects.ts";
import { maxSavedSettingNameBytes, type SavedSetting } from "./settings-sync.ts";

export const folderPinsFeature = "folder-pins";
export const folderOrderFeature = "folder-order";
export const sharedProjectsFeature = "shared-projects";

/** What stands before the folder's name in the `sharedKey` of a project without an address. */
const folderPrefix = "folder:";

export const missingProjectFolderText = (name: string) =>
  `${name} has no address to copy it from. Push it to a Git host first or bring its folder over to this computer.`;

export const folderKey = (folder: string) => folderPrefix + folder;

/** The folder's name in the key of a project without an address, or null for any other key. */
export const folderOfKey = (key: string): string | null =>
  key.startsWith(folderPrefix) ? key.slice(folderPrefix.length) : null;

const projectLists: ReadonlySet<string> = new Set([
  followedLists.projectNames,
  followedLists.projectWorktrees,
  followedLists.projectAgents,
  followedLists.projectIcons,
  followedLists.projectGitText,
  followedLists.projectTitleText,
  followedLists.projectsApart,
]);

export type ProjectList =
  | "projectNames"
  | "projectWorktrees"
  | "projectAgents"
  | "projectIcons"
  | "projectGitText"
  | "projectTitleText"
  | "projectsApart";

/** The key of the project that a shared setting belongs to, or undefined for any other setting. */
export function projectKeyOfSetting(name: string): string | undefined {
  const own = splitServerSettingName(name);
  return own && projectLists.has(own.setting) && own.part !== "" ? own.part : undefined;
}

const encoder = new TextEncoder();

/** Whether every computer keeps a setting under this key. One with a longer name stays here. */
export const canShareKey = (key: string) =>
  [...projectLists].every(
    (list) => encoder.encode(serverSettingName(list, key)).length <= maxSavedSettingNameBytes,
  );

const dayMs = 24 * 60 * 60 * 1000;
const removalKeptMs = 180 * dayMs;
const unusedKeptMs = 30 * dayMs;

/** Whether every device had the time to hear that this setting of a project was removed. */
export const isOldRemoval = (
  { name, value, stamp }: Pick<SavedSetting, "name" | "value" | "stamp">,
  now: number,
) => value === null && stamp.at + removalKeptMs < now && projectKeyOfSetting(name) !== undefined;

/**
 * The shared settings of projects that none of the person's computers has any more, to remove.
 * `keys` holds the keys of the projects of every known computer: with one missing, nobody can tell.
 * A setting changed within the last 30 days stays, for a project that comes back.
 */
export const unusedProjectSettings = (
  settings: Iterable<SavedSetting>,
  keys: ReadonlySet<string>,
  now: number,
): string[] =>
  [...settings].flatMap(({ name, value, stamp }) => {
    const key = projectKeyOfSetting(name);
    return key !== undefined && value !== null && !keys.has(key) && stamp.at + unusedKeptMs < now
      ? [name]
      : [];
  });

export const sharedProjectMethods = {
  /**
    Gives the server's computer a project that another one has, by its `address` or, for one without
    an address, by the name of its `folder`. A project that is here already is given as it is. Else a
    folder with it, in the folder for clones or where agents worked before, becomes a project. Else
    the address is cloned, in the way that works on this computer, and `clone` tells which clone it
    is, also when it ran before. Only `https` and `ssh` addresses are taken; others fail with
    `invalid_url`. A folder that is not here fails with `not_found`.
  */
  "projects.bring": {
    params: z
      .object({ address: boundedText(2048).optional(), folder: folderNameSchema.optional() })
      .refine(
        ({ address, folder }) => (address === undefined) !== (folder === undefined),
        "expected an address or a folder",
      ),
    result: z.union([z.object({ project: entityIdSchema }), z.object({ clone: z.uuid() })]),
  },
  /**
    Keeps a project without an address apart from those with a folder of the same name on the
    person's other computers, or joins it with them again. It counts for all of them. Fails with
    `not_allowed` for a project that has an address.
  */
  "projects.setApart": {
    params: z.object({ project: entityIdSchema, apart: z.boolean() }),
    result: z.object({}),
  },
};

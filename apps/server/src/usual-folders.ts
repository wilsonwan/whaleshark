import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";

const maxEntriesPerFolder = 2000;
const maxFolders = 4000;

/** A folder where a project may be, by its real path. */
export interface UsualFolder {
  path: string;
  name: string;
  /** Whether it is a repository itself, and not a linked worktree or a submodule. */
  isRepository: boolean;
}

export interface UsualPlaces {
  /** Where clones go. What is in it counts, and not the folder itself. */
  clones: string;
  /** Folders where agents worked before. Each counts, and what is in it. */
  before: Iterable<string>;
}

const isOwnFolder = (path: string) =>
  lstat(path).then(
    (stats) => stats.isDirectory() && stats.uid === process.getuid?.(),
    () => false,
  );

/**
 * The folders of this person in the usual places, those of `before` first. It looks one level deep,
 * follows no link, and leaves out hidden folders and what is inside a repository.
 */
export async function usualFolders({ clones, before }: UsualPlaces): Promise<UsualFolder[]> {
  const found = new Map<string, UsualFolder>();

  async function add(path: string) {
    if (found.size >= maxFolders || found.has(path) || !(await isOwnFolder(path)))
      return found.get(path);
    const folder = {
      path,
      name: basename(path),
      isRepository: await isOwnFolder(join(path, ".git")),
    };
    found.set(path, folder);
    return folder;
  }

  async function addInside(path: string) {
    let read = 0;
    for await (const entry of await opendir(path)) {
      if (++read > maxEntriesPerFolder || found.size >= maxFolders) return;
      if (!entry.name.startsWith(".") && !entry.isSymbolicLink() && !entry.isFile())
        await add(join(path, entry.name));
    }
  }

  const places = [];
  for (const path of before) {
    if ((await realpath(path).catch(() => undefined)) !== path) continue;
    const folder = await add(path);
    if (folder && !folder.isRepository) places.push(path);
  }
  const home = await realpath(clones).catch(() => undefined);
  if (home !== undefined) places.push(home);
  for (const path of places) await addInside(path).catch(() => {});
  return [...found.values()];
}

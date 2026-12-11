import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/** The absolute entries of a `PATH` value, in order. */
export function pathFolders(path: string | undefined): string[] {
  return (path ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
}

/**
 * The first folder's executable regular file named `name`, by the path it has in that folder: a
 * symbolic link is not resolved. A folder or a file without execute permission does not count.
 */
export function findProgram(name: string, folders: readonly string[]): string | undefined {
  for (const folder of folders) {
    const candidate = join(folder, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

import { constants } from "node:fs";
import { lstat, open, opendir, readlink, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { isSystemError } from "./exit.ts";

export const maxRemovalDepth = 4096;

const folderFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

// Linux keeps a link to each open file of a process under /proc; following it reaches the folder
// itself, whatever has since happened to the names on its path.
function handlePath(handle: FileHandle): string {
  return `/proc/${process.pid}/fd/${handle.fd}`;
}

/**
 * Removes a folder and, unless asked to keep its contents, everything in it. A link inside is removed, never
 * what it points at. The folder is opened once, its real path must be `folder`, and only what is
 * reached through that open folder is removed. It returns false when nothing is at `folder`, and
 * throws when a link or another kind of file is there, when the folder's real path is not
 * `folder`, or when anything inside cannot be removed.
 */
export async function removeFolderTree(
  folder: string,
  contents: "keep" | "delete" = "delete",
): Promise<boolean> {
  return (await visitFolder(folder, contents === "keep" ? "empty" : "remove")) !== undefined;
}

export async function folderBytes(folder: string): Promise<number> {
  return (await visitFolder(folder, "measure")) ?? 0;
}

async function visitFolder(folder: string, action: "measure" | "remove" | "empty") {
  let root: FileHandle;
  try {
    root = await open(folder, folderFlags);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const rootPath = handlePath(root);
    if ((await readlink(rootPath)) !== folder) {
      throw new Error("The folder to remove is not at its real path");
    }
    if (action === "measure") return await walkFolder(rootPath, 0, new Set());
    if (action === "remove") await walkFolder(rootPath, 0);
    const parent = await open(dirname(folder), folderFlags);
    try {
      const entry = `${handlePath(parent)}/${basename(folder)}`;
      const [found, own] = await Promise.all([
        lstat(entry, { bigint: true }),
        root.stat({ bigint: true }),
      ]);
      if (found.dev !== own.dev || found.ino !== own.ino) {
        throw new Error("The folder to remove was replaced while it was emptied");
      }
      await rmdir(entry);
    } finally {
      await parent.close();
    }
  } finally {
    await root.close();
  }
  return 0;
}

async function walkFolder(path: string, depth: number, measured?: Set<string>): Promise<number> {
  const remove = measured === undefined;
  let bytes = 0;
  if (depth > maxRemovalDepth) throw new Error("The folder to remove is nested too deep");
  const entries = await opendir(path, { encoding: "buffer" as BufferEncoding, bufferSize: 256 });
  for await (const entry of entries) {
    const child = Buffer.concat([Buffer.from(`${path}/`), entry.name as unknown as Buffer]);
    if (!entry.isDirectory()) {
      if (remove) await unlink(child);
      else if (entry.isFile()) {
        const file = await lstat(child, { bigint: true });
        if (!file.isFile()) continue;
        if (file.nlink > 1n) {
          const key = `${file.dev}:${file.ino}`;
          if (measured.has(key)) continue;
          measured.add(key);
        }
        bytes += Number(file.size);
      }
      continue;
    }
    let handle: FileHandle;
    try {
      handle = await open(child, folderFlags);
    } catch (error) {
      if (remove && isSystemError(error) && (error.code === "ELOOP" || error.code === "ENOTDIR")) {
        await unlink(child);
        continue;
      }
      throw error;
    }
    try {
      bytes += await walkFolder(handlePath(handle), depth + 1, measured);
    } finally {
      await handle.close();
    }
    if (remove) await rmdir(child);
  }
  return bytes;
}

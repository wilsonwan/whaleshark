import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";

export type FileKind = "folder" | "file" | "other";
export type EntryKind = FileKind | "link";

export interface FolderEntryName {
  name: Buffer;
  /** Undefined when the folder does not say, and only `lstat` can tell. */
  kind: EntryKind | undefined;
}

export interface OpenFileStat {
  kind: FileKind;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}

export interface OpenFile {
  stat(): Promise<OpenFileStat>;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<number>;
  close(): Promise<void>;
}

/**
 * The file system calls the files methods make, so that tests can give a fake one. Each fails as
 * Node's own calls do, with an error that has a `code` such as `ENOENT`.
 */
export interface FilesSystem {
  realPath(path: Buffer): Promise<Buffer>;
  /** What is at a path, without following a link there. `size` is in bytes. */
  lstat(path: Buffer): Promise<{ kind: EntryKind; size: number }>;
  /** Opening the folder fails on the first read, and leaving the iteration early closes it. */
  entries(path: Buffer): AsyncIterable<FolderEntryName>;
  /**
   * Opens read-only without waiting on a named pipe or a device, and fails with `ELOOP` when the
   * last part of the path is a link.
   */
  open(path: Buffer): Promise<OpenFile>;
}

function kindOf(stats: Pick<Stats, "isDirectory" | "isFile" | "isSymbolicLink">): EntryKind {
  if (stats.isSymbolicLink()) return "link";
  if (stats.isDirectory()) return "folder";
  if (stats.isFile()) return "file";
  return "other";
}

const openFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

export const systemFiles: FilesSystem = {
  realPath: (path) => realpath(path, { encoding: "buffer" }),
  async lstat(path) {
    const stats = await lstat(path);
    return { kind: kindOf(stats), size: stats.size };
  },
  async *entries(path) {
    // Asked as bytes, so that a name that is not UTF-8 can be told apart.
    const folder = await opendir(path, { encoding: "buffer" as BufferEncoding, bufferSize: 256 });
    for await (const entry of folder) {
      const name = entry.name as unknown as Buffer;
      if (entry.isSymbolicLink()) yield { name, kind: "link" };
      else if (entry.isDirectory()) yield { name, kind: "folder" };
      else if (entry.isFile()) yield { name, kind: "file" };
      else if (
        entry.isFIFO() ||
        entry.isSocket() ||
        entry.isBlockDevice() ||
        entry.isCharacterDevice()
      ) {
        yield { name, kind: "other" };
      } else yield { name, kind: undefined };
    }
  },
  async open(path) {
    const handle = await open(path, openFlags);
    return {
      async stat() {
        const stats = await handle.stat({ bigint: true });
        const kind = kindOf(stats);
        return {
          kind: kind === "link" ? "other" : kind,
          dev: stats.dev,
          ino: stats.ino,
          size: stats.size,
          mtimeNs: stats.mtimeNs,
        };
      },
      read: async (buffer, offset, length, position) =>
        (await handle.read(buffer, offset, length, position)).bytesRead,
      close: () => handle.close(),
    };
  },
};

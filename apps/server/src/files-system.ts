import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, readlink, realpath, type FileHandle } from "node:fs/promises";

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
  /** The permission bits, as `stat` gives them in `st_mode & 0o7777`. */
  mode: number;
}

export interface OpenFile {
  /** The real path of the file the handle holds, as the operating system records it. */
  realPath(): Promise<Buffer>;
  stat(): Promise<OpenFileStat>;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<number>;
  close(): Promise<void>;
}

export interface OpenFolder {
  /** A path that reaches the open folder through its handle, never through a name. */
  readonly path: Buffer;
  /** The real path of the folder the handle holds, as the operating system records it. */
  realPath(): Promise<Buffer>;
  /** Leaving the iteration early closes what it opened. */
  entries(): AsyncIterable<FolderEntryName>;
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
  /** Opens a folder without following a link as the last part of the path. */
  openFolder(path: Buffer): Promise<OpenFolder>;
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
const openFolderFlags = openFlags | constants.O_DIRECTORY;

// Linux keeps a link to each open file of a process under /proc; following it reaches the file
// itself, whatever has since happened to the names on its path.
function handlePath(handle: FileHandle): Buffer {
  return Buffer.from(`/proc/${process.pid}/fd/${handle.fd}`);
}

function handleRealPath(handle: FileHandle): Promise<Buffer> {
  return readlink(handlePath(handle), { encoding: "buffer" });
}

export const systemFiles: FilesSystem = {
  realPath: (path) => realpath(path, { encoding: "buffer" }),
  async lstat(path) {
    const stats = await lstat(path);
    return { kind: kindOf(stats), size: stats.size };
  },
  async openFolder(path) {
    const handle = await open(path, openFolderFlags);
    const reached = handlePath(handle);
    return {
      path: reached,
      realPath: () => handleRealPath(handle),
      async *entries() {
        // Asked as bytes, so that a name that is not UTF-8 can be told apart.
        const folder = await opendir(reached, {
          encoding: "buffer" as BufferEncoding,
          bufferSize: 256,
        });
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
      close: () => handle.close(),
    };
  },
  async open(path) {
    const handle = await open(path, openFlags);
    return {
      realPath: () => handleRealPath(handle),
      async stat() {
        const stats = await handle.stat({ bigint: true });
        const kind = kindOf(stats);
        return {
          kind: kind === "link" ? "other" : kind,
          dev: stats.dev,
          ino: stats.ino,
          size: stats.size,
          mtimeNs: stats.mtimeNs,
          mode: Number(stats.mode & 0o7777n),
        };
      },
      read: async (buffer, offset, length, position) =>
        (await handle.read(buffer, offset, length, position)).bytesRead,
      close: () => handle.close(),
    };
  },
};

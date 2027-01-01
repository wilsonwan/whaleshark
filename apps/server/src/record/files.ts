import type { DataDir } from "../data-dir.ts";
import {
  bindPrivateFiles,
  openPrivate,
  openPrivateSync,
  owned,
  tightenHandle,
  tightenFile,
  fileMode,
  folderMode,
} from "../private-files.ts";
import { closeSync, constants, fstatSync, lstatSync, readFileSync, writeSync } from "node:fs";
import { rename, rm, rmdir, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { preparePrivateFolder } from "../backup.ts";
import { bestEffort } from "../best-effort.ts";

export const recordFolderName = "record";
export const tracesFile = "traces.jsonl";
export const eventsFile = "events.jsonl";
export const openFile = "open.json";
export const modelsFile = "models.json";

/** The size at which a file is put aside and a new one starts. */
export const maxPieceBytes = 4 * 1024 * 1024;
/** How many pieces there are of each of the two files, with the one being written. */
export const pieces = 4;
const maxSmallFileBytes = 1024 * 1024;

const written = [tracesFile, eventsFile] as const;
export type WrittenFile = (typeof written)[number];
type SmallFile = typeof openFile | typeof modelsFile;

/** The names of a file's pieces, the newest first. */
export const pieceNames = (name: WrittenFile): string[] => [
  name,
  ...Array.from({ length: pieces - 1 }, (_, index) => `${name}.${index + 1}`),
];

const appendFlags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT;
const replaceFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC;

/** The folder of the record, for this user only. Every method may fail. */
export class RecordFiles {
  readonly folder: string;
  #uid: number | undefined;
  #maxPieceBytes: number;
  #open = new Map<WrittenFile, { handle: FileHandle; size: number; inode: number }>();
  #prepared = false;

  constructor(dataDir: string, owner: number | DataDir["identity"], maxBytes = maxPieceBytes) {
    this.folder = join(dataDir, recordFolderName);
    this.#uid = typeof owner === "number" ? owner : owner.kind === "posix" ? owner.uid : undefined;
    this.#maxPieceBytes = maxBytes;
  }

  exists(): boolean {
    try {
      return lstatSync(this.folder).isDirectory();
    } catch {
      return false;
    }
  }

  readonly append = bindPrivateFiles(async (name: WrittenFile, text: string): Promise<void> => {
    this.#prepare();
    let file = this.#open.get(name);
    if (file && !(await this.#isThere(name, file.inode))) {
      await this.close();
      this.#prepared = false;
      this.#prepare();
      file = undefined;
    }
    if (file === undefined) {
      const handle = await openPrivate(join(this.folder, name), appendFlags);
      try {
        const stats = await handle.stat();
        if (!stats.isFile() || !owned(stats, this.#uid))
          throw new Error("it is not a regular file of this user");
        await tightenHandle(handle);
        file = { handle, size: stats.size, inode: stats.ino };
      } catch (error) {
        await handle.close();
        throw error;
      }
      this.#open.set(name, file);
    }
    await file.handle.appendFile(text);
    file.size += Buffer.byteLength(text);
    if (file.size >= this.#maxPieceBytes) await this.#rotate(name);
  });

  /** Appends at once, for a process that is about to end. */
  readonly appendNow = bindPrivateFiles((name: WrittenFile, text: string): void => {
    this.#prepare();
    this.#writeNow(name, text, appendFlags);
  });

  /** Replaces one of the small files as a whole. */
  readonly replace = bindPrivateFiles(async (name: SmallFile, value: unknown) => {
    this.#prepare();
    const partial = join(this.folder, `${name}.new`);
    const handle = await openPrivate(partial, replaceFlags);
    try {
      await tightenHandle(handle);
      await handle.writeFile(JSON.stringify(value));
    } finally {
      await handle.close();
    }
    fileMode(join(this.folder, name));
    await rename(partial, join(this.folder, name));
  });

  readonly replaceNow = bindPrivateFiles((name: SmallFile, value: unknown): void => {
    this.#prepare();
    this.#writeNow(name, JSON.stringify(value), replaceFlags);
  });

  /** A small file's content, or undefined when there is none that can be read. */
  readonly read = bindPrivateFiles((name: SmallFile): unknown => {
    try {
      const path = join(this.folder, name);
      fileMode(path);
      const stats = lstatSync(path);
      if (!stats.isFile() || !owned(stats, this.#uid) || stats.size > maxSmallFileBytes)
        return undefined;
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return undefined;
    }
  });

  /** When anything was last written here, in milliseconds since 1970. */
  lastWritten(): number | undefined {
    const times = [tracesFile, eventsFile, openFile].flatMap((name) => {
      try {
        return [lstatSync(join(this.folder, name)).mtimeMs];
      } catch {
        return [];
      }
    });
    return times.length ? Math.max(...times) : undefined;
  }

  async close(): Promise<void> {
    const handles = [...this.#open.values()].map(({ handle }) => handle);
    this.#open.clear();
    await Promise.all(handles.map((handle) => handle.close()));
  }

  /** Removes every file of the record, and its folder when nothing else is in it. */
  readonly remove = bindPrivateFiles(async (): Promise<void> => {
    await this.close();
    this.#prepared = false;
    if (!this.exists()) return;
    folderMode(this.folder);
    const small = [openFile, modelsFile].flatMap((name) => [name, `${name}.new`]);
    for (const name of [...written.flatMap(pieceNames), ...small])
      await rm(join(this.folder, name), { force: true });
    await rmdir(this.folder).catch(() => {});
  });

  async #isThere(name: WrittenFile, inode: number): Promise<boolean> {
    fileMode(join(this.folder, name));
    const stats = await stat(join(this.folder, name)).catch(() => undefined);
    return stats?.ino === inode;
  }

  #writeNow(name: string, text: string, flags: number): void {
    const fd = openPrivateSync(join(this.folder, name), flags);
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || !owned(stats, this.#uid))
        throw new Error("it is not a regular file of this user");
      tightenFile(fd);
      writeSync(fd, text);
    } finally {
      bestEffort(() => closeSync(fd));
    }
  }

  #prepare(): void {
    if (this.#prepared) return;
    preparePrivateFolder(this.folder, this.#uid, "record folder");
    this.#prepared = true;
  }

  async #rotate(name: WrittenFile): Promise<void> {
    const file = this.#open.get(name);
    this.#open.delete(name);
    await file?.handle.close();
    const names = pieceNames(name).map((piece) => join(this.folder, piece));
    for (let index = names.length - 1; index > 0; index--) {
      const newer = names[index - 1]!;
      if (await stat(newer).catch(() => undefined)) await rename(newer, names[index]!);
    }
  }
}

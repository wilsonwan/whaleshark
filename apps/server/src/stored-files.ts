import {
  openPrivateSync,
  tightenFile,
  tightenFolder,
  folderMode,
  fileMode,
} from "./private-files.ts";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { preparePrivateFolder, syncDirectory } from "./backup.ts";
import { isSystemError, osReason } from "./exit.ts";
import type { SessionClock } from "./timeline.ts";

const pruneIntervalMs = 60 * 60_000;

export function pruneHourly(
  { clock, fail }: { clock: SessionClock; fail: (error: unknown) => void },
  prune: () => void,
): () => void {
  prune();
  let stopped = false;
  let timer: unknown;
  function next() {
    try {
      prune();
    } catch (error) {
      fail(error);
    }
    if (!stopped) timer = clock.setTimeout(next, pruneIntervalMs);
  }
  timer = clock.setTimeout(next, pruneIntervalMs);
  return () => {
    stopped = true;
    clock.clearTimeout(timer);
  };
}

export function prepareIfPresent(folder: string, uid: number | undefined, what: string): boolean {
  try {
    lstatSync(folder);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return false;
  }
  preparePrivateFolder(folder, uid, what);
  return true;
}

export class StoredFileScan {
  readonly #log: (line: string) => void;
  readonly #what: string;
  complete = true;

  constructor({ log }: { log: (line: string) => void }, what: string) {
    this.#what = what;
    this.#log = log;
  }

  entries(folder: string): string[] {
    return this.inspect(() => readdirSync(folder)) ?? [];
  }

  inspect<T>(read: () => T): T | undefined {
    try {
      return read();
    } catch (error) {
      if (!isSystemError(error)) throw error;
      this.complete = false;
      this.#log(`Cannot inspect stored ${this.#what}: ${osReason(error)}`);
      return undefined;
    }
  }
}

export function removeStored(path: string, failed: (reason: string) => void): boolean {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch (error) {
    failed(osReason(error));
    return false;
  }
}

export function createPartial(path: string): number {
  const fd = openPrivateSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    tightenFile(fd);
    return fd;
  } catch (error) {
    closeSync(fd);
    unlinkSync(path);
    throw error;
  }
}

export function writeBytes(
  fd: number,
  data: Uint8Array,
  write: (fd: number, bytes: Uint8Array) => number = writeSync,
): void {
  for (let offset = 0; offset < data.length;) {
    offset += write(fd, data.subarray(offset));
  }
}

/** Closes the descriptor even if the size check or rename fails. */
export function finishPartial(
  fd: number,
  expected: number,
  partial: string,
  file: string,
  newFolder?: string,
): void {
  try {
    const { size } = fstatSync(fd);
    if (size !== expected) throw new Error(`its file holds ${size} bytes, not ${expected}`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (newFolder !== undefined) {
    mkdirSync(newFolder, { mode: folderMode(newFolder) });
    tightenFolder(newFolder);
  }
  fileMode(file);
  renameSync(partial, file);
  syncDirectory(dirname(file));
  if (newFolder !== undefined) {
    syncDirectory(dirname(newFolder));
    syncDirectory(dirname(dirname(newFolder)));
  }
}

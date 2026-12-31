import { AsyncLocalStorage } from "node:async_hooks";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
  type BigIntStats,
  type Stats,
} from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { isInsideHostFolder } from "@whaleshark/protocol";
import type { DataDir } from "./data-dir.ts";
import { ExitError, exitCode } from "./exit.ts";

const verified = new AsyncLocalStorage<DataDir>();

/** Scope the server's asynchronous work to the folder checked by prepareDataDir. */
export function withPrivateFiles<T>(folder: DataDir, work: () => T): T {
  return verified.run(folder, work);
}

/** Run later file operations in the scope verified when they were registered. */
export function bindPrivateFiles<A extends unknown[], T>(work: (...args: A) => T) {
  const folder = verified.getStore();
  if (!folder) return work;
  return (...args: A) => withPrivateFiles(folder, () => work(...args));
}

export function windowsFiles() {
  const folder = verified.getStore();
  return folder ? folder.identity.kind === "windows" : process.platform === "win32";
}

function refuse(path: string): never {
  throw new ExitError(exitCode.unusable, `Cannot verify private access to ${path}`);
}

function inherited(path: string, directory: boolean) {
  const root = verified.getStore()?.path;
  if (!root || !isAbsolute(path) || path.split(sep).includes("..")) return refuse(path);
  const child = relative(root, path);
  if (isAbsolute(child) || child === ".." || child.startsWith(".." + sep) || child.includes(":"))
    return refuse(path);
  const parts = child ? child.split(sep) : [];
  if (parts.some((part) => /[ .]$/.test(part))) return refuse(path);
  let at = root;
  for (let i = 0; ; i++) {
    const stats = lstatSync(at, { throwIfNoEntry: false, bigint: true });
    if (!stats && i) return;
    const last = i === parts.length;
    if (
      !stats ||
      stats.isSymbolicLink() ||
      (last && !directory ? !stats.isFile() || stats.nlink !== 1n : !stats.isDirectory())
    )
      return refuse(path);
    if (last) return stats;
    at = join(at, parts[i]!);
  }
}

export function fileMode(path: string) {
  if (!windowsFiles()) return 0o600;
  inherited(path, false);
  return undefined;
}

export function folderMode(path: string) {
  if (!windowsFiles()) return 0o700;
  inherited(path, true);
  return undefined;
}

/** Git owns its folders outside the data directory, where Windows uses the parent's permissions. */
export function gitFolderMode(path: string) {
  const root = verified.getStore()?.path;
  if (root && windowsFiles() && !isInsideHostFolder(path, root)) return undefined;
  return folderMode(path);
}

export function tightenFolder(path: string | number) {
  if (typeof path === "number") {
    if (!windowsFiles()) fchmodSync(path, 0o700);
    return;
  }
  const mode = folderMode(path);
  if (mode !== undefined) chmodSync(path, mode);
}

export function tightenFile(file: number | string) {
  if (windowsFiles()) return;
  if (typeof file === "number") fchmodSync(file, 0o600);
  else chmodSync(file, 0o600);
}

export async function tightenHandle(file: FileHandle) {
  if (!windowsFiles()) await file.chmod(0o600);
}

export function owned(stats: Stats, uid: number | undefined) {
  return windowsFiles()
    ? uid === undefined && verified.getStore() !== undefined
    : stats.uid === uid;
}

export function privateFile(stats: Stats, uid: number | undefined) {
  return (
    stats.isFile() &&
    stats.nlink === 1 &&
    owned(stats, uid) &&
    (windowsFiles() || (stats.mode & 0o7777) === 0o600)
  );
}

export function privateFolder(stats: Stats, uid: number | undefined) {
  return (
    stats.isDirectory() && owned(stats, uid) && (windowsFiles() || (stats.mode & 0o7777) === 0o700)
  );
}

export function hasDescriptors() {
  return (
    !windowsFiles() &&
    !!constants.O_NOFOLLOW &&
    !!constants.O_DIRECTORY &&
    existsSync("/proc/self/fd")
  );
}

export function requireDescriptors() {
  if (!hasDescriptors())
    throw new Error("Safe access through directory descriptors is unavailable");
}

export function readPrivateText(path: string) {
  const fd = openPrivateSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function writePrivateText(path: string, text: string) {
  if (!windowsFiles()) return writeFileSync(path, text, { mode: fileMode(path) });
  const fd = openPrivateSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
  try {
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

function opening(path: string, flags: number) {
  if (!windowsFiles()) {
    if (!constants.O_NOFOLLOW) return refuse(path);
    return { flags: flags | constants.O_NOFOLLOW, mode: fileMode(path), check: undefined };
  }
  const before = inherited(path, false);
  return {
    mode: undefined,
    flags:
      (flags & ~constants.O_TRUNC) | (!before && flags & constants.O_CREAT ? constants.O_EXCL : 0),
    check(opened: BigIntStats) {
      const after = inherited(path, false);
      if (
        !opened.isFile() ||
        opened.nlink !== 1n ||
        !after ||
        after.dev !== opened.dev ||
        after.ino !== opened.ino ||
        (before && (before.dev !== opened.dev || before.ino !== opened.ino))
      )
        refuse(path);
    },
  };
}

export function openPrivateSync(path: string, flags: number) {
  const plan = opening(path, flags);
  const fd = openSync(path, plan.flags, plan.mode);
  try {
    if (plan.check) {
      plan.check(fstatSync(fd, { bigint: true }));
      if (flags & constants.O_TRUNC) ftruncateSync(fd);
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export async function openPrivate(path: string, flags: number) {
  const plan = opening(path, flags);
  const file = await open(path, plan.flags, plan.mode);
  try {
    if (plan.check) {
      plan.check(await file.stat({ bigint: true }));
      if (flags & constants.O_TRUNC) await file.truncate();
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

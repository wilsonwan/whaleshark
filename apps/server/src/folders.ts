import { constants } from "node:fs";
import { access, lstat, mkdir, opendir, realpath, rmdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import {
  entryPath,
  maxPathLength,
  maxNewFolderNameBytes,
  controlCharacter,
  errorCode,
  hostPathKind,
  isInsideHostFolder,
  joinHostPath,
  newProjectsFolder,
  type FolderEntry,
  type FoldersListResult,
  type GitFolders,
} from "@whaleshark/protocol";
import { isStagingFolder } from "./clone-staging.ts";
import { systemClock, type Clock } from "./connection.ts";
import { findGitFolders } from "./git-folders.ts";
import { hostPathError, nativePlatform } from "./host-paths.ts";
import { MethodError } from "./method-error.ts";
import { suffixed } from "./worktree-names.ts";

/** The most entries of every type the server reads from one folder. */
export const maxEntriesRead = 20_000;
export const maxFoldersListed = 2000;
/** How long a listing or the checks of an add may take, from the moment the request arrives. */
export const listTimeoutMs = 10_000;
/** The most listings, and checks of an add, that run at a time over all connections. */
export const maxRunningListings = 8;
const examineBatch = 64;

/** What an entry of a folder is, as the folder itself says, without following a link. */
export type EntryType = "folder" | "link" | "other" | "unknown";

/** An entry as a folder gives it: its name as bytes, and its type. */
export interface RawEntry {
  name: Uint8Array;
  type: EntryType;
}

/** A path as the file system takes it: text, or the bytes of a real path that may not be UTF-8. */
export type FsPath = string | Buffer;

/** Each fails as Node's own calls do, with an error that has a `code` such as `ENOENT`. */
export interface FolderReader {
  /** The real path of a path, as bytes, following every link. */
  realPath(path: FsPath): Promise<Buffer>;
  /** What is at a path. A link is followed when `follow` is true, and is then never "link". */
  type(path: FsPath, follow: boolean): Promise<Exclude<EntryType, "unknown">>;
  /** Whether the user can list and enter a folder. It fails when the path cannot be reached. */
  canList(path: FsPath): Promise<boolean>;
  /** Whether anything is at a path, without following a link there. */
  exists(path: FsPath): Promise<boolean>;
  /**
   * The entries of a folder, as the folder gives them. Opening it fails on the first read, and
   * leaving the iteration early closes it.
   */
  entries(path: string): AsyncIterable<RawEntry>;
}

function typeOf(stats: {
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}): Exclude<EntryType, "unknown"> {
  if (stats.isDirectory()) return "folder";
  if (stats.isSymbolicLink()) return "link";
  return "other";
}

/** The file system as Node reaches it. Every call is asynchronous, so a listing never blocks. */
export const systemFolderReader: FolderReader = {
  realPath: (path) => realpath(path, { encoding: "buffer" }),
  type: async (path, follow) => typeOf(follow ? await stat(path) : await lstat(path)),
  async canList(path) {
    try {
      await access(path, constants.R_OK | constants.X_OK);
      return true;
    } catch (error) {
      if (errorCodeOf(error) === "EACCES" || errorCodeOf(error) === "EPERM") return false;
      throw error;
    }
  },
  async exists(path) {
    try {
      await lstat(path);
      return true;
    } catch {
      return false;
    }
  },
  async *entries(path) {
    // Names come as bytes, so that a name that is not UTF-8 can be told apart and left out.
    const dir = await opendir(path, { encoding: "buffer" as BufferEncoding, bufferSize: 256 });
    // Leaving the loop early, as a caller that stops iterating does, closes the folder.
    for await (const entry of dir) {
      const name = entry.name as unknown as Uint8Array;
      let type: EntryType;
      if (entry.isDirectory()) type = "folder";
      else if (entry.isSymbolicLink()) type = "link";
      else if (
        entry.isFile() ||
        entry.isFIFO() ||
        entry.isSocket() ||
        entry.isBlockDevice() ||
        entry.isCharacterDevice()
      ) {
        type = "other";
      } else type = "unknown";
      yield { name, type };
    }
  },
};

function errorCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function decode(bytes: Uint8Array): string | undefined {
  try {
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Whether a path holds a control character that a project's path may not hold: U+0000 to U+001F,
 * or U+007F. Each takes six bytes in JSON, so paths made of them could push the directory's
 * snapshot past the frame limit.
 */
export function holdsControlCharacter(path: string): boolean {
  for (let index = 0; index < path.length; index++) {
    const unit = path.charCodeAt(index);
    if (unit <= 0x1f || unit === 0x7f) return true;
  }
  return false;
}

function orderedUnit(unit: number): number {
  if (unit >= 0xe000) return unit - 0x800;
  if (unit >= 0xd800) return unit + 0x2000;
  return unit;
}

function compareCodePoints(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const x = a.charCodeAt(index);
    const y = b.charCodeAt(index);
    if (x !== y) return orderedUnit(x) - orderedUnit(y);
  }
  return a.length - b.length;
}

/** Names sort ignoring case, with ties in byte order. */
export function compareNames(a: string, b: string): number {
  return compareCodePoints(a.toLowerCase(), b.toLowerCase()) || compareCodePoints(a, b);
}

/** Whether `path` is `folder` or inside it. Both are real paths. */
export const isInside = isInsideHostFolder;

export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (!path.startsWith("~/") && !path.startsWith("~\\")) return path;
  if (hostPathKind(home) === "posix") {
    const suffix = path.slice(1);
    return home + (path.startsWith("~/") ? suffix : suffix.replaceAll("\\", "/"));
  }
  return joinHostPath(home, path.slice(2));
}

/** A folder that an agent named, by its real path. */
export interface NamedFolder {
  path: string;
  git: boolean;
  /** Whether it is the home folder of the person, or a folder above it. */
  holdsHome: boolean;
}

export interface FoldersOptions {
  platform?: NodeJS.Platform | undefined;
  reader?: FolderReader;
  /** The server's home folder, as the operating system gives it. */
  home: string;
  /** The server's data folder, by its real path. */
  dataDir: string;
  /** The id of the project whose path is a real path. */
  projectAt: (realPath: string) => string | undefined;
  clock?: Clock;
  worktreeFolder?: () => string;
  /** The folder for new projects, which may start with `~/`. */
  projectsFolder?: () => string;
  /** The folder with the home folders of Windows, when the server runs in Linux on Windows. */
  windowsHomes?: string | undefined;
}

interface Listing {
  entries: FolderEntry[];
  truncated: boolean;
}

/**
 * Tells work that its request got `timed_out`. The work then starts no further file system call,
 * and closes the folder it had open.
 */
export interface Abandon {
  abandoned: boolean;
}

class Abandoned extends Error {}

function call<T>(abandon: Abandon, run: () => Promise<T>): Promise<T> {
  if (abandon.abandoned) return Promise.reject(new Abandoned("The request timed out"));
  return run();
}

interface Waiting {
  start: () => void;
}

/**
 * Every path a client sends is resolved to its real path before anything else is done with it.
 * At most 8 listings and checks run at a time, over all connections, and the rest wait in the
 * order they arrived. Each request gets `timed_out` 10 seconds after it arrived, whether it
 * waited or ran. One that times out while waiting never starts; one that times out while running
 * starts no further file system call, and keeps its place until the call it was waiting on
 * returns.
 */
export class Folders {
  #reader: FolderReader;
  #platform: NodeJS.Platform;
  #home: string;
  #dataDir: string;
  #projectAt: (realPath: string) => string | undefined;
  #clock: Clock;
  #worktreeFolder: (() => string) | undefined;
  #projectsFolder: () => string;
  #windowsHomes: string | undefined;
  #running = 0;
  #waiting = new Set<Waiting>();

  constructor(options: FoldersOptions) {
    this.#reader = options.reader ?? systemFolderReader;
    this.#home = options.home;
    this.#platform = options.platform ?? nativePlatform;
    this.#dataDir = options.dataDir;
    this.#projectAt = options.projectAt;
    this.#clock = options.clock ?? systemClock;
    this.#worktreeFolder = options.worktreeFolder;
    this.#projectsFolder = options.projectsFolder ?? (() => newProjectsFolder);
    this.#windowsHomes = options.windowsHomes;
  }

  /** The listings and checks running now. */
  get running(): number {
    return this.#running;
  }

  /** The listings and checks waiting for their turn. */
  get waiting(): number {
    return this.#waiting.size;
  }

  /** Lists the folders inside a folder, or inside the home folder when no path is given. */
  list(params: {
    path?: string | undefined;
    hidden?: boolean | undefined;
  }): Promise<FoldersListResult> {
    const path = params.path ?? "~";
    return this.#limited(`Listing ${expandHome(path, this.#home)}`, (abandon) =>
      this.#list(path, params.hidden ?? false, abandon),
    );
  }

  /** The repositories in the usual places, here or in Windows, that are no project yet. */
  repositories({ place }: { place?: "windows" | undefined } = {}): Promise<GitFolders> {
    return this.#limited("Looking for Git folders", async (abandon) => {
      const home = await this.#realHome(abandon);
      const windows = this.#windowsHomes === undefined ? {} : { windows: true };
      const start = place === "windows" ? this.#windowsHomes : home;
      if (start === undefined) return { home, folders: [], complete: true };
      const leaveOut = await this.#leftOut(abandon);
      const found = await findGitFolders({
        reader: this.#reader,
        start,
        platform: place === "windows" ? "windows drive" : this.#platform,
        clock: this.#clock,
        leaveOut,
      });
      return { home, ...found, ...windows };
    });
  }

  /** Runs a search for folders that may become projects, with what tells those that may not. */
  search<T>(
    look: (home: string, leaveOut: (path: string) => boolean, abandon: Abandon) => Promise<T>,
  ): Promise<T> {
    return this.#limited("Looking for folders", async (abandon) =>
      look(await this.#realHome(abandon), await this.#leftOut(abandon), abandon),
    );
  }

  async #leftOut(abandon: Abandon) {
    const worktrees = await this.#realWorktreeFolder(abandon);
    return (path: string) =>
      this.#projectAt(path) !== undefined ||
      holdsControlCharacter(path) ||
      isInside(path, this.#dataDir) ||
      (worktrees !== undefined && isInside(path, worktrees));
  }

  /**
   * Checks a folder a client wants to add as a project, in the order the protocol gives, each on
   * its real path, and returns that real path: it exists, is a folder, can be listed and entered,
   * has a real path that is UTF-8 with no control character, and is not the server's data folder
   * or inside it.
   */
  checkProjectFolder(path: string): Promise<string> {
    return this.#limited(`Checking ${expandHome(path, this.#home)}`, (abandon) =>
      this.#checkProjectFolder(path, abandon),
    );
  }

  /** The same checks for a folder that an agent named. */
  checkNamedFolder(path: string): Promise<NamedFolder> {
    return this.#limited(`Checking ${expandHome(path, this.#home)}`, async (abandon) => {
      const real = await this.#checkProjectFolder(path, abandon);
      const git = await call(abandon, () => this.#reader.exists(entryPath(real, ".git")));
      return { path: real, git, holdsHome: isInside(await this.#realHome(abandon), real) };
    });
  }

  /**
   * Checks where a clone goes. Without a path that is the folder for new projects, which is made
   * when it is missing.
   */
  checkCloneParent(path: string | undefined, name: string, temporary: string) {
    return this.#limited("Checking the clone destination", async (abandon) => {
      const parent = path ?? (await this.#makeProjectsFolder(abandon));
      return this.#checkParent(parent, name, [temporary + "/template"], abandon);
    });
  }

  /**
   * Makes a folder and returns its real path, once it passed the checks of a project's folder.
   * Without a parent it goes into the folder for new projects, which is made when it is missing.
   */
  make(name: string, parentPath?: string): Promise<string> {
    return this.#limited("Making the folder", async (abandon) => {
      const place = parentPath ?? (await this.#makeProjectsFolder(abandon));
      const folder = await this.#untaken(place, name, abandon);
      try {
        await call(abandon, () => mkdir(folder));
      } catch (error) {
        throw makingFailure(error, name);
      }
      try {
        return await this.#checkProjectFolder(folder, abandon);
      } catch (error) {
        await rmdir(folder).catch(() => {});
        throw error;
      }
    });
  }

  /**
   * The first of a name, and the same with `-2` to `-99`, that nothing has where `make` would make
   * the folder. It makes nothing.
   */
  freeName(name: string, parentPath?: string): Promise<string> {
    return this.#limited("Looking for a free name", async (abandon) => {
      const place = parentPath ?? this.#projectsFolder();
      const folder = this.#localFolder(place);
      if (parentPath === undefined && !(await call(abandon, () => this.#reader.exists(folder))))
        return name;
      for (const candidate of suffixed(name, maxNewFolderNameBytes)) {
        try {
          await this.#untaken(place, candidate, abandon);
          return candidate;
        } catch (error) {
          if (!(error instanceof MethodError) || error.code !== errorCode.alreadyExists)
            throw error;
        }
      }
      throw folderExists(name);
    });
  }

  destination(name: string, parentPath?: string): Promise<string> {
    return this.#limited("Checking the folder", async (abandon) => {
      const place = parentPath ?? (await this.#makeProjectsFolder(abandon));
      const { parent } = await this.#checkParent(place, name, [], abandon, true);
      return entryPath(parent, name);
    });
  }

  #localFolder(path: string) {
    const error = hostPathError(path, this.#platform);
    if (error) throw new MethodError(errorCode.invalidParams, error);
    return expandHome(path, this.#home);
  }

  async #makeProjectsFolder(abandon: Abandon): Promise<string> {
    const place = this.#projectsFolder();
    const folder = this.#localFolder(place);
    try {
      await call(abandon, () => mkdir(folder, { recursive: true }));
    } catch (error) {
      if (errorCodeOf(error) !== "EEXIST") throw makingFailure(error, folder);
    }
    return place;
  }

  /** The path for a new folder. No entry has it, and no project, not even one whose folder is gone. */
  async #untaken(place: string, name: string, abandon: Abandon): Promise<string> {
    const { parent } = await this.#checkParent(place, name, [], abandon);
    const folder = entryPath(parent, name);
    if (this.#projectAt(folder) !== undefined)
      throw new MethodError(
        errorCode.alreadyExists,
        `${folder} is still in the list of folders, but the folder is gone.`,
      );
    return folder;
  }

  async #checkParent(
    path: string,
    name: string,
    others: string[],
    abandon: Abandon,
    allowEmpty = false,
  ) {
    const parent = await this.#checkProjectFolder(path, abandon);
    const destination = entryPath(parent, name);
    if (
      controlCharacter.test(parent) ||
      [destination, ...others.map((other) => entryPath(parent, other))].some(
        (value) => Buffer.byteLength(value) >= 4096 || Array.from(value).length > maxPathLength,
      )
    )
      throw new MethodError(
        errorCode.notAllowed,
        "Choose a shorter folder path without control characters.",
      );
    if (destination.split("/").some(isStagingFolder))
      throw new MethodError(
        errorCode.notAllowed,
        "Choose a destination outside temporary clone folders.",
      );
    try {
      await call(abandon, () => access(parent, constants.W_OK));
      const stats = await call(abandon, () => lstat(parent, { bigint: true }));
      if (!stats.isDirectory()) throw notAFolder(parent);
      const type = await call(abandon, () => this.#reader.type(destination, false)).catch(
        (error: unknown) => {
          if (errorCodeOf(error) === "ENOENT") return undefined;
          throw error;
        },
      );
      if (type !== undefined) {
        if (!allowEmpty || type !== "folder") throw folderExists(name);
        for await (const _entry of this.#reader.entries(destination)) throw folderExists(name);
      }
      return { parent, stats };
    } catch (error) {
      if (errorCodeOf(error) === "EACCES" || errorCodeOf(error) === "EPERM")
        throw cannotMakeFolder();
      throw refusal(error, parent);
    }
  }

  #limited<T>(what: string, work: (abandon: Abandon) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const abandon: Abandon = { abandoned: false };
      let started = false;
      const waiting: Waiting = {
        start: () => {
          started = true;
          this.#running++;
          let promise: Promise<T>;
          try {
            promise = work(abandon);
          } catch (error) {
            promise = Promise.reject(error);
          }
          promise
            .then(
              (value) => {
                this.#clock.clearTimeout(timer);
                resolve(value);
              },
              (error: unknown) => {
                this.#clock.clearTimeout(timer);
                reject(error);
              },
            )
            .finally(() => {
              this.#running--;
              this.#startNext();
            });
        },
      };
      const timer = this.#clock.setTimeout(() => {
        abandon.abandoned = true;
        if (!started) this.#waiting.delete(waiting);
        reject(
          new MethodError(
            errorCode.timedOut,
            `${what} took more than ${listTimeoutMs / 1000} seconds`,
          ),
        );
      }, listTimeoutMs);
      if (this.#running < maxRunningListings) waiting.start();
      else this.#waiting.add(waiting);
    });
  }

  #startNext(): void {
    for (const next of this.#waiting) {
      if (this.#running >= maxRunningListings) return;
      this.#waiting.delete(next);
      next.start();
    }
  }

  async #checkProjectFolder(path: string, abandon: Abandon): Promise<string> {
    const expanded = this.#localFolder(path);
    const bytes = await this.#realPath(expanded, abandon);
    const shown = decode(bytes) ?? expanded;
    let type: Exclude<EntryType, "unknown">;
    try {
      type = await call(abandon, () => this.#reader.type(bytes, true));
    } catch (error) {
      throw refusal(error, shown);
    }
    if (type !== "folder") throw notAFolder(shown);
    let listable: boolean;
    try {
      listable = await call(abandon, () => this.#reader.canList(bytes));
    } catch (error) {
      throw refusal(error, shown);
    }
    if (!listable) throw permissionDenied(shown);
    const real = this.#decodeRealPath(bytes, expanded);
    if (holdsControlCharacter(real)) {
      throw new MethodError(
        errorCode.notAllowed,
        `The real path of ${expanded} holds a control character, so it cannot be added`,
      );
    }
    if (isInside(real, this.#dataDir)) {
      throw new MethodError(
        errorCode.notAllowed,
        `${real} is the server's data folder, or inside it, so it cannot be added`,
      );
    }
    const worktrees = await this.#realWorktreeFolder(abandon);
    if (worktrees !== undefined && isInside(real, worktrees)) {
      throw new MethodError(
        errorCode.notAllowed,
        "This folder is a worktree Whaleshark made for a session",
      );
    }
    return real;
  }

  async #realWorktreeFolder(abandon: Abandon): Promise<string | undefined> {
    const worktrees = this.#worktreeFolder?.();
    if (worktrees === undefined) return undefined;
    return call(abandon, () => this.#reader.realPath(worktrees)).then(
      (bytes) => decode(bytes) ?? worktrees,
      (error: unknown) => {
        if (error instanceof Abandoned) throw error;
        return worktrees;
      },
    );
  }

  async #list(path: string, hidden: boolean, abandon: Abandon): Promise<FoldersListResult> {
    const expanded = this.#localFolder(path);
    const real = this.#decodeRealPath(await this.#realPath(expanded, abandon), expanded);
    const home = await this.#realHome(abandon);
    const listing = await listFolder({
      reader: this.#reader,
      path: real,
      hidden,
      projectAt: this.#projectAt,
      abandon,
    });
    const project = this.#projectAt(real);
    return {
      path: real,
      parent: real === "/" ? null : dirname(real),
      home,
      ...(project === undefined ? {} : { project }),
      entries: listing.entries,
      truncated: listing.truncated,
    };
  }

  async #realPath(path: string, abandon: Abandon): Promise<Buffer> {
    try {
      return await call(abandon, () => this.#reader.realPath(path));
    } catch (error) {
      throw refusal(error, path);
    }
  }

  #decodeRealPath(bytes: Uint8Array, path: string): string {
    const real = decode(bytes);
    if (real === undefined) {
      throw new MethodError(errorCode.notAllowed, `The real path of ${path} is not valid UTF-8`);
    }
    return real;
  }

  async #realHome(abandon: Abandon): Promise<string> {
    let bytes: Buffer;
    try {
      bytes = await call(abandon, () => this.#reader.realPath(this.#home));
    } catch (error) {
      if (error instanceof Abandoned) throw error;
      return this.#home;
    }
    return decode(bytes) ?? this.#home;
  }
}

function refusal(error: unknown, path: string): unknown {
  switch (errorCodeOf(error)) {
    case "ENOENT":
    case "ENOTDIR":
    case "ELOOP":
    case "ENAMETOOLONG":
      return new MethodError(errorCode.notFound, `The folder ${path} does not exist`);
    case "EACCES":
    case "EPERM":
      return permissionDenied(path);
    default:
      return error;
  }
}

function notAFolder(path: string): MethodError {
  return new MethodError(errorCode.notAFolder, `${path} is not a folder`);
}

function cannotMakeFolder(): MethodError {
  return new MethodError(errorCode.permissionDenied, "You cannot create a folder here.");
}

function makingFailure(error: unknown, name: string): unknown {
  switch (errorCodeOf(error)) {
    case "EEXIST":
      return folderExists(name);
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return cannotMakeFolder();
    case "ENOSPC":
    case "EDQUOT":
      return new MethodError(errorCode.noSpace, "The disk is full, so no folder was made.");
    case "EINVAL":
    case "ENAMETOOLONG":
      return new MethodError(
        errorCode.notAllowed,
        "This name cannot be used here. Choose another.",
      );
    default:
      return error;
  }
}

function permissionDenied(path: string): MethodError {
  return new MethodError(errorCode.permissionDenied, `You cannot list the folder ${path}`);
}

interface Candidate {
  name: string;
  folded: string;
  type: EntryType;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  return compareCodePoints(a.folded, b.folded) || compareCodePoints(a.name, b.name);
}

export interface ListFolderOptions {
  reader: FolderReader;
  /** The folder's real path. */
  path: string;
  hidden: boolean;
  projectAt: (realPath: string) => string | undefined;
  abandon?: Abandon;
}

/**
 * Lists the folders inside a folder given by its real path. It reads at most 20,000 entries and
 * returns at most 2,000 folders, the first by name among those it read. An entry that disappears
 * or cannot be examined while the folder is read is left out.
 */
export async function listFolder(options: ListFolderOptions): Promise<Listing> {
  const { reader, path, hidden, projectAt } = options;
  const abandon = options.abandon ?? { abandoned: false };
  const candidates: Candidate[] = [];
  let read = 0;
  let truncated = false;
  if (abandon.abandoned) throw new Abandoned("The request timed out");
  try {
    // Leaving this loop early closes the folder.
    for await (const raw of reader.entries(path)) {
      if (abandon.abandoned) throw new Abandoned("The request timed out");
      read++;
      if (raw.type !== "other") {
        const name = decode(raw.name);
        if (name !== undefined && name !== "" && (hidden || !name.startsWith("."))) {
          candidates.push({ name, folded: name.toLowerCase(), type: raw.type });
        }
      }
      if (read === maxEntriesRead) {
        truncated = true;
        break;
      }
    }
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    if (errorCodeOf(error) === "ENOTDIR") throw notAFolder(path);
    throw refusal(error, path);
  }
  candidates.sort(compareCandidates);

  const entries: FolderEntry[] = [];
  for (let start = 0; start < candidates.length; start += examineBatch) {
    if (abandon.abandoned) throw new Abandoned("The request timed out");
    const batch = candidates.slice(start, start + examineBatch);
    const examined = await Promise.all(
      batch.map((candidate) => examine(reader, path, candidate, projectAt, abandon)),
    );
    for (const entry of examined) {
      if (entry === undefined) continue;
      if (entries.length === maxFoldersListed) return { entries, truncated: true };
      entries.push(entry);
    }
  }
  return { entries, truncated };
}

async function examine(
  reader: FolderReader,
  folder: string,
  candidate: Candidate,
  projectAt: (realPath: string) => string | undefined,
  abandon: Abandon,
): Promise<FolderEntry | undefined> {
  const path = entryPath(folder, candidate.name);
  try {
    let type = candidate.type;
    if (type === "unknown") type = await call(abandon, () => reader.type(path, false));
    let real: string | undefined;
    let link = false;
    if (type === "link") {
      if ((await call(abandon, () => reader.type(path, true))) !== "folder") return undefined;
      link = true;
      real = decode(await call(abandon, () => reader.realPath(path)));
    } else if (type === "folder") {
      real = path;
    } else {
      return undefined;
    }
    const readable = await call(abandon, () => reader.canList(path));
    const git = readable && (await call(abandon, () => reader.exists(entryPath(path, ".git"))));
    const project = real === undefined ? undefined : projectAt(real);
    return {
      name: candidate.name,
      git,
      link,
      readable,
      ...(project === undefined ? {} : { project }),
    };
  } catch {
    return undefined;
  }
}

export function folderExists(name: string): MethodError {
  return new MethodError(
    errorCode.alreadyExists,
    `A file or folder named ${name} is already in that folder.`,
  );
}

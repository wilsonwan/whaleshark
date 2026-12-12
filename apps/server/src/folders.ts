import { constants } from "node:fs";
import { access, lstat, opendir, realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import {
  entryPath,
  maxPathLength,
  controlCharacter,
  errorCode,
  type FolderEntry,
  type FoldersListResult,
} from "@whaleshark/protocol";
import { systemClock, type Clock } from "./connection.ts";
import { MethodError } from "./method-error.ts";

/** The most entries of every type the server reads from one folder. */
export const maxEntriesRead = 20_000;
/** The most folders one listing returns. */
export const maxFoldersListed = 2000;
/** How long a listing or the checks of an add may take, from the moment the request arrives. */
export const listTimeoutMs = 10_000;
/**
 * The most listings, and checks of an add, that run at a time over all connections. It bounds
 * the memory and the open folders they use, however many requests arrive.
 */
export const maxRunningListings = 8;
/** How many entries a listing examines at once. */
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

/**
 * The file system calls a listing makes, so that tests can give a fake one. Each fails as Node's
 * own calls do, with an error that has a `code` such as `ENOENT`.
 */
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

/** Bytes as UTF-8 text, or undefined when they are not valid UTF-8. */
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

/**
 * A UTF-16 code unit moved so that comparing units gives the order of code points: a surrogate,
 * which stands for a code point above U+FFFF, goes above every other unit.
 */
function orderedUnit(unit: number): number {
  if (unit >= 0xe000) return unit - 0x800;
  if (unit >= 0xd800) return unit + 0x2000;
  return unit;
}

/** The order of two strings' code points, which is the byte order of their UTF-8. */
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
export function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
}

/**
 * A path a client sent, with a leading `~` replaced by the home folder. The protocol's schema has
 * already checked that it is absolute, `~`, or starts with `~/`.
 */
export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}${path.slice(1)}`;
  return path;
}

export interface FoldersOptions {
  reader?: FolderReader;
  /** The server's home folder, as the operating system gives it. */
  home: string;
  /** The server's data folder, by its real path. */
  dataDir: string;
  /** The id of the project whose path is a real path. */
  projectAt: (realPath: string) => string | undefined;
  clock?: Clock;
  worktreeFolder?: () => string;
}

/** The listing of one folder's folders, before the result is put together. */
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

/** Thrown inside work that was abandoned, in place of the call it would have made. */
class Abandoned extends Error {}

/** Makes a file system call, unless the work was abandoned. */
function call<T>(abandon: Abandon, run: () => Promise<T>): Promise<T> {
  if (abandon.abandoned) return Promise.reject(new Abandoned("The request timed out"));
  return run();
}

/** A request waiting for its turn to run. */
interface Waiting {
  start: () => void;
}

/**
 * The folders of the server's machine, as the folder browser sees them, and the checks a folder
 * passes before it becomes a project. Every path a client sends is resolved to its real path
 * before anything else is done with it.
 *
 * At most 8 listings and checks run at a time, over all connections, and the rest wait in the
 * order they arrived. Each request gets `timed_out` 10 seconds after it arrived, whether it waited
 * or ran. One that times out while waiting never starts; one that times out while running starts
 * no further file system call, and keeps its place until the call it was waiting on returns.
 */
export class Folders {
  #reader: FolderReader;
  #home: string;
  #dataDir: string;
  #projectAt: (realPath: string) => string | undefined;
  #clock: Clock;
  #worktreeFolder: (() => string) | undefined;
  #running = 0;
  /** The requests waiting for their turn, in the order they arrived. */
  #waiting = new Set<Waiting>();

  constructor(options: FoldersOptions) {
    this.#reader = options.reader ?? systemFolderReader;
    this.#home = options.home;
    this.#dataDir = options.dataDir;
    this.#projectAt = options.projectAt;
    this.#clock = options.clock ?? systemClock;
    this.#worktreeFolder = options.worktreeFolder;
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

  checkCloneParent(path: string, name: string, temporary: string) {
    return this.#limited("Checking the clone destination", async (abandon) => {
      const parent = await this.#checkProjectFolder(path, abandon);
      const destination = entryPath(parent, name);
      const template = entryPath(parent, temporary + "/template");
      if (
        controlCharacter.test(parent) ||
        [destination, template].some(
          (value) => Buffer.byteLength(value) >= 4096 || Array.from(value).length > maxPathLength,
        )
      )
        throw new MethodError(
          errorCode.notAllowed,
          "The clone needs a shorter folder path without control characters.",
        );
      try {
        await call(abandon, () => access(parent, constants.W_OK));
        const stats = await call(abandon, () => lstat(parent, { bigint: true }));
        if (!stats.isDirectory()) throw notAFolder(parent);
        const exists = await call(abandon, () => this.#reader.type(destination, false)).then(
          () => true,
          (error: unknown) => {
            if (errorCodeOf(error) === "ENOENT") return false;
            throw error;
          },
        );
        if (exists) throw cloneExists(name);
        return { parent, stats };
      } catch (error) {
        if (errorCodeOf(error) === "EACCES" || errorCodeOf(error) === "EPERM")
          throw new MethodError(errorCode.permissionDenied, "You cannot create a folder here.");
        throw refusal(error, parent);
      }
    });
  }

  /**
   * Runs work in its turn, with the time limit counted from now, which is when the request
   * arrived. Its place is given up when its work settles, whether or not it was abandoned.
   */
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
    const expanded = expandHome(path, this.#home);
    // Every check is made on the real path, which is also the path stored, so that a link that
    // changes meanwhile cannot make the server check one folder and store another.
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
        `The real path of ${expanded} holds a control character, so it cannot be a project`,
      );
    }
    if (isInside(real, this.#dataDir)) {
      throw new MethodError(
        errorCode.notAllowed,
        `${real} is the server's data folder, or inside it, so it cannot be a project`,
      );
    }
    if (this.#worktreeFolder !== undefined) {
      const worktrees = this.#worktreeFolder();
      const realWorktrees = await call(abandon, () => this.#reader.realPath(worktrees)).then(
        (bytes) => decode(bytes) ?? worktrees,
        (error: unknown) => {
          if (error instanceof Abandoned) throw error;
          return worktrees;
        },
      );
      if (isInside(real, realWorktrees)) {
        throw new MethodError(
          errorCode.notAllowed,
          "This folder is a worktree Whaleshark made for a session",
        );
      }
    }
    return real;
  }

  async #list(path: string, hidden: boolean, abandon: Abandon): Promise<FoldersListResult> {
    const expanded = expandHome(path, this.#home);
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

  /** The home folder's real path, or the home folder as given when it cannot be resolved. */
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

/** The refusal for an error the file system gave about a path. Any other error is a failure. */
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

function permissionDenied(path: string): MethodError {
  return new MethodError(errorCode.permissionDenied, `You cannot list the folder ${path}`);
}

interface Candidate {
  name: string;
  /** The name in lower case, for sorting. */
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

/** Examines one entry. It is undefined when the entry is not a folder or cannot be examined. */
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
      // A target whose real path is not UTF-8 is listed, and is no project.
      real = decode(await call(abandon, () => reader.realPath(path)));
    } else if (type === "folder") {
      // The folder listed is a real path, and this entry is no link, so this is its real path.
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

export function cloneExists(name: string): MethodError {
  return new MethodError(
    errorCode.alreadyExists,
    `A file or folder named ${name} is already in that folder.`,
  );
}

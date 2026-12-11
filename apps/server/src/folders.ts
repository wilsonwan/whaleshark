import { constants } from "node:fs";
import { access, lstat, opendir, realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import {
  entryPath,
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
/** How long a listing may take, from the moment its request arrives. */
export const listTimeoutMs = 10_000;
/** How many entries a listing examines at once. */
const examineBatch = 64;

/** What an entry of a folder is, as the folder itself says, without following a link. */
export type EntryType = "folder" | "link" | "other" | "unknown";

/** An entry as a folder gives it: its name as bytes, and its type. */
export interface RawEntry {
  name: Uint8Array;
  type: EntryType;
}

/**
 * The file system calls a listing makes, so that tests can give a fake one. Each fails as Node's
 * own calls do, with an error that has a `code` such as `ENOENT`.
 */
export interface FolderReader {
  /** The real path of a path, as bytes, following every link. */
  realPath(path: string): Promise<Uint8Array>;
  /** What is at a path. A link is followed when `follow` is true, and is then never "link". */
  type(path: string, follow: boolean): Promise<Exclude<EntryType, "unknown">>;
  /** Whether the user can list and enter a folder. It fails when the path cannot be reached. */
  canList(path: string): Promise<boolean>;
  /** Whether anything is at a path, without following a link there. */
  exists(path: string): Promise<boolean>;
  /** The entries of a folder, as the folder gives them. Opening it fails on the first read. */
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
    // Leaving the loop early closes the folder.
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

const encoder = new TextEncoder();

/** Byte order of two names, which is the order of their code points. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = (a[index] as number) - (b[index] as number);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

interface SortKey {
  folded: Uint8Array;
  bytes: Uint8Array;
}

function sortKey(name: string): SortKey {
  return { folded: encoder.encode(name.toLowerCase()), bytes: encoder.encode(name) };
}

/** Names sort ignoring case, with ties in byte order. */
export function compareNames(a: string, b: string): number {
  return compareKeys(sortKey(a), sortKey(b));
}

function compareKeys(a: SortKey, b: SortKey): number {
  return compareBytes(a.folded, b.folded) || compareBytes(a.bytes, b.bytes);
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
}

/** The listing of one folder's folders, before the result is put together. */
interface Listing {
  entries: FolderEntry[];
  truncated: boolean;
}

/** Tells a listing that its result is no longer wanted, so that it starts no more work. */
interface Abandon {
  abandoned: boolean;
}

/**
 * The folders of the server's machine, as the folder browser sees them, and the checks a folder
 * passes before it becomes a project. Every path a client sends is resolved to its real path
 * before anything else is done with it.
 */
export class Folders {
  #reader: FolderReader;
  #home: string;
  #dataDir: string;
  #projectAt: (realPath: string) => string | undefined;
  #clock: Clock;

  constructor(options: FoldersOptions) {
    this.#reader = options.reader ?? systemFolderReader;
    this.#home = options.home;
    this.#dataDir = options.dataDir;
    this.#projectAt = options.projectAt;
    this.#clock = options.clock ?? systemClock;
  }

  /**
   * Lists the folders inside a folder, or inside the home folder when no path is given. A listing
   * not finished 10 seconds after this call gets `timed_out`, and whatever it was still waiting
   * on is discarded when it finishes.
   */
  list(params: {
    path?: string | undefined;
    hidden?: boolean | undefined;
  }): Promise<FoldersListResult> {
    const abandon: Abandon = { abandoned: false };
    const shown = params.path ?? "~";
    const work = this.#list(params.path ?? "~", params.hidden ?? false, abandon);
    return new Promise((resolve, reject) => {
      const timer = this.#clock.setTimeout(() => {
        abandon.abandoned = true;
        reject(
          new MethodError(
            errorCode.timedOut,
            `Listing ${expandHome(shown, this.#home)} took more than ${listTimeoutMs / 1000} seconds`,
          ),
        );
      }, listTimeoutMs);
      work.then(
        (result) => {
          this.#clock.clearTimeout(timer);
          resolve(result);
        },
        (error: unknown) => {
          this.#clock.clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /**
   * Checks a folder a client wants to add as a project, in the order the protocol gives, and
   * returns its real path: it exists, is a folder, can be listed and entered, has a real path
   * that is UTF-8, and is not the server's data folder or inside it.
   */
  async checkProjectFolder(path: string): Promise<string> {
    const expanded = expandHome(path, this.#home);
    const bytes = await this.#realPath(expanded);
    let type: Exclude<EntryType, "unknown">;
    try {
      type = await this.#reader.type(expanded, true);
    } catch (error) {
      throw refusal(error, expanded);
    }
    if (type !== "folder") throw notAFolder(expanded);
    let listable: boolean;
    try {
      listable = await this.#reader.canList(expanded);
    } catch (error) {
      throw refusal(error, expanded);
    }
    if (!listable) throw permissionDenied(expanded);
    const real = this.#decodeRealPath(bytes, expanded);
    if (isInside(real, this.#dataDir)) {
      throw new MethodError(
        errorCode.notAllowed,
        `${real} is the server's data folder, or inside it, so it cannot be a project`,
      );
    }
    return real;
  }

  async #list(path: string, hidden: boolean, abandon: Abandon): Promise<FoldersListResult> {
    const expanded = expandHome(path, this.#home);
    const real = this.#decodeRealPath(await this.#realPath(expanded), expanded);
    const home = await this.#realHome();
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

  async #realPath(path: string): Promise<Uint8Array> {
    try {
      return await this.#reader.realPath(path);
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
  async #realHome(): Promise<string> {
    try {
      return decode(await this.#reader.realPath(this.#home)) ?? this.#home;
    } catch {
      return this.#home;
    }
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
  key: SortKey;
  type: EntryType;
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
  try {
    for await (const raw of reader.entries(path)) {
      if (abandon.abandoned) return { entries: [], truncated: false };
      read++;
      if (raw.type !== "other") {
        const name = decode(raw.name);
        if (name !== undefined && name !== "" && (hidden || !name.startsWith("."))) {
          candidates.push({ name, key: sortKey(name), type: raw.type });
        }
      }
      if (read === maxEntriesRead) {
        truncated = true;
        break;
      }
    }
  } catch (error) {
    if (errorCodeOf(error) === "ENOTDIR") throw notAFolder(path);
    throw refusal(error, path);
  }
  candidates.sort((a, b) => compareKeys(a.key, b.key));

  const entries: FolderEntry[] = [];
  for (let start = 0; start < candidates.length; start += examineBatch) {
    if (abandon.abandoned) return { entries: [], truncated: false };
    const batch = candidates.slice(start, start + examineBatch);
    const examined = await Promise.all(
      batch.map((candidate) => examine(reader, path, candidate, projectAt)),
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
): Promise<FolderEntry | undefined> {
  const path = entryPath(folder, candidate.name);
  try {
    let type = candidate.type;
    if (type === "unknown") type = await reader.type(path, false);
    let real: string | undefined;
    let link = false;
    if (type === "link") {
      if ((await reader.type(path, true)) !== "folder") return undefined;
      link = true;
      // A target whose real path is not UTF-8 is listed, and is no project.
      real = decode(await reader.realPath(path));
    } else if (type === "folder") {
      // The folder listed is a real path, and this entry is no link, so this is its real path.
      real = path;
    } else {
      return undefined;
    }
    const readable = await reader.canList(path);
    const git = readable && (await reader.exists(entryPath(path, ".git")));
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

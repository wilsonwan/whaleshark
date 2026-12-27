import { errorCode, isGitPath, maxPathLength } from "@whaleshark/protocol";
import { Abandoned, gitRecords, pathRefusal, type FileCall } from "./files-call.ts";
import type { EntryKind, OpenFolder } from "./files-system.ts";
import type { GitOutput } from "./git-run.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export const maxListedPaths = 200_000;
/** Counted in UTF-8 bytes: Git's output, or the paths of files and folders a walk read. */
export const maxListedBytes = 32 * 1024 * 1024;
export const maxHeldListings = 8;
/** From when a listing is finished. */
export const listingKeptMs = 10_000;

export interface FileListing {
  readonly paths: readonly string[];
  /** False when the listing stopped at a limit. */
  readonly complete: boolean;
}

const gitlinkMode = "160000";
const outsideWorkTree = /not a git repository|must be run in a work tree/;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

function withinCharacters(text: string, max: number): boolean {
  if (text.length <= max) return true;
  let count = 0;
  for (const _ of text) {
    if (++count > max) return false;
  }
  return true;
}

function isListable(path: string): boolean {
  return isGitPath(path) && withinCharacters(path, maxPathLength);
}

class Collector {
  paths: string[] = [];
  complete = true;
  #read = 0;
  remainingBytes = maxListedBytes;

  countPath(): boolean {
    if (this.#read === maxListedPaths) {
      this.complete = false;
      return false;
    }
    this.#read++;
    return true;
  }

  reserveBytes(bytes: number): boolean {
    if (bytes > this.remainingBytes) {
      this.complete = false;
      return false;
    }
    this.remainingBytes -= bytes;
    return true;
  }

  listing(): FileListing {
    return { paths: this.paths, complete: this.complete };
  }
}

/**
 * Lists the files below the root: the ones Git reports as tracked or as untracked and not ignored
 * when the root is in a Git work tree, otherwise every file and link to a file found by walking the
 * folders, without entering a link or a folder named `node_modules`. A Git that fails, is missing or
 * is busy gives the walk instead, after `fellBack` is told why.
 */
export async function listFiles(
  call: FileCall,
  fellBack: (reason: string) => void,
): Promise<FileListing> {
  let opened: OpenFolder;
  try {
    opened = await call.fs((system) => system.openFolder(call.root));
  } catch (error) {
    throw pathRefusal(error, "folder");
  }
  try {
    await call.checkOpened(opened);
    const fromGit = await gitListing(call, opened.path.toString());
    if (fromGit.kind === "listed") return fromGit.listing;
    if (fromGit.kind === "failed") fellBack(fromGit.reason);
    return await walkListing(call, opened);
  } finally {
    await opened.close().catch(() => {});
  }
}

type GitListing =
  | { kind: "listed"; listing: FileListing }
  | { kind: "outside" }
  | { kind: "failed"; reason: string };

async function runListing(
  call: FileCall,
  cwd: string,
  args: readonly string[],
  collector: Collector,
  each: (record: Buffer) => void,
): Promise<GitListing> {
  let output: GitOutput;
  const write = gitRecords([0], (fields) => {
    if (!collector.countPath()) return "cut";
    each(fields[0]!);
  });
  try {
    output = await call.git(cwd, call.excludingData(args), collector.remainingBytes, {
      overflow: "cut",
      onStdout(chunk) {
        collector.reserveBytes(chunk.length);
        return write(chunk);
      },
    });
  } catch (error) {
    if (
      error instanceof MethodError &&
      (error.code === errorCode.gitUnavailable || error.code === errorCode.gitBusy)
    ) {
      return { kind: "failed", reason: error.code };
    }
    throw error;
  }
  if (output.cut) collector.complete = false;
  if (output.code === 0 || output.cut) return { kind: "listed", listing: collector.listing() };
  if (outsideWorkTree.test(output.stderr)) return { kind: "outside" };
  return { kind: "failed", reason: errorCode.gitFailed };
}

async function gitListing(call: FileCall, cwd: string): Promise<GitListing> {
  const collector = new Collector();
  const deleted = new Set<string>();
  let previous: string | undefined;
  const tracked = await runListing(
    call,
    cwd,
    ["ls-files", "-z", "-t", "--stage", "--cached", "--deleted"],
    collector,
    (record) => {
      const tab = record.indexOf(0x09);
      if (tab === -1 || record.toString("latin1", 2, 8) === gitlinkMode) return;
      const path = decode(record.subarray(tab + 1));
      if (path === undefined || !isListable(path)) return;
      if (record.toString("latin1", 0, 1) === "R") {
        deleted.add(path);
        return;
      }
      if (path === previous) return;
      previous = path;
      collector.paths.push(path);
    },
  );
  if (tracked.kind !== "listed") return tracked;
  if (deleted.size) collector.paths = collector.paths.filter((path) => !deleted.has(path));
  if (!collector.complete) return { kind: "listed", listing: collector.listing() };
  return runListing(
    call,
    cwd,
    ["ls-files", "-z", "--others", "--exclude-standard"],
    collector,
    (record) => {
      const path = decode(record);
      if (path !== undefined && isListable(path)) collector.paths.push(path);
    },
  );
}

async function walkListing(call: FileCall, root: OpenFolder): Promise<FileListing> {
  const collector = new Collector();
  let below: string[];
  try {
    below = await readFolder(call, root, "", collector);
  } catch (error) {
    throw pathRefusal(error, "folder");
  }
  await enterEach(call, root, "", below, collector);
  return collector.listing();
}

async function enterEach(
  call: FileCall,
  parent: OpenFolder,
  folder: string,
  names: readonly string[],
  collector: Collector,
): Promise<void> {
  for (const name of names) {
    if (!collector.complete) return;
    await enter(call, parent, name, folder === "" ? name : `${folder}/${name}`, collector);
  }
}

async function enter(
  call: FileCall,
  parent: OpenFolder,
  name: string,
  path: string,
  collector: Collector,
): Promise<void> {
  let opened: OpenFolder;
  try {
    opened = await call.fs((system) => system.openFolder(call.entryPath(parent.path, name)));
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return;
  }
  try {
    await call.checkOpened(opened);
    const below = await readFolder(call, opened, path, collector);
    await enterEach(call, opened, path, below, collector);
  } catch (error) {
    if (error instanceof Abandoned) throw error;
  } finally {
    await opened.close().catch(() => {});
  }
}

async function readFolder(
  call: FileCall,
  opened: OpenFolder,
  folder: string,
  collector: Collector,
): Promise<string[]> {
  const below: string[] = [];
  for await (const entry of opened.entries()) {
    if (call.abandoned) throw new Abandoned("The call timed out");
    if (!collector.countPath()) break;
    const name = decode(entry.name);
    if (name === undefined) continue;
    const path = folder === "" ? name : `${folder}/${name}`;
    if (!isListable(path) || call.isDataPath(path)) continue;
    const kind = entry.kind ?? (await kindOf(call, opened.path, name));
    const listed =
      kind === "file" || (kind === "link" && (await linksToFile(call, opened.path, name)));
    const entered = kind === "folder" && name !== "node_modules";
    if (!listed && !entered) continue;
    if (!collector.reserveBytes(Buffer.byteLength(path))) break;
    if (listed) collector.paths.push(path);
    else below.push(name);
  }
  return below;
}

async function kindOf(
  call: FileCall,
  folder: Buffer,
  name: string,
): Promise<EntryKind | undefined> {
  try {
    return (await call.fs((system) => system.lstat(call.entryPath(folder, name)))).kind;
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return undefined;
  }
}

async function linksToFile(call: FileCall, folder: Buffer, name: string): Promise<boolean> {
  try {
    const real = await call.fs((system) => system.realPath(call.entryPath(folder, name)));
    return (await call.fs((system) => system.lstat(real))).kind === "file";
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return false;
  }
}

interface Held {
  listing: Promise<FileListing>;
  owner: FileCall;
  timer?: unknown;
}

/**
 * The listings of folders by their real paths: one is shared by the requests for its folder while
 * it is made, and kept for `listingKeptMs` after. When one more is needed while `maxHeldListings`
 * are held, the oldest kept one is let go.
 */
export class FileListings {
  #clock: SessionClock;
  #held = new Map<string, Held>();

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  get size(): number {
    return this.#held.size;
  }

  /**
   * The listing of the call's root, made with the call when none is held. A request that shared a
   * listing whose own call timed out makes a new one with its own call.
   */
  async get(
    call: FileCall,
    refresh: boolean,
    fellBack: (reason: string) => void,
  ): Promise<FileListing> {
    const key = call.root.toString("latin1");
    if (refresh) {
      const held = this.#held.get(key);
      if (held) {
        this.#clock.clearTimeout(held.timer);
        this.#held.delete(key);
      }
    }
    for (;;) {
      const held = this.#held.get(key) ?? this.#start(key, call, fellBack);
      try {
        return await held.listing;
      } catch (error) {
        if (held.owner !== call && held.owner.abandoned && !call.abandoned) continue;
        throw error;
      }
    }
  }

  forget(folder: string): void {
    const key = Buffer.from(folder).toString("latin1");
    for (const [held, listing] of this.#held) {
      if (held !== key && !held.startsWith(`${key}/`)) continue;
      this.#clock.clearTimeout(listing.timer);
      this.#held.delete(held);
    }
  }

  #start(key: string, call: FileCall, fellBack: (reason: string) => void): Held {
    if (this.#held.size >= maxHeldListings) this.#letGoOldestKept();
    const held: Held = { listing: listFiles(call, fellBack), owner: call };
    this.#held.set(key, held);
    held.listing.then(
      () => {
        if (this.#held.get(key) !== held) return;
        held.timer = this.#clock.setTimeout(() => {
          if (this.#held.get(key) === held) this.#held.delete(key);
        }, listingKeptMs);
      },
      () => {
        if (this.#held.get(key) === held) this.#held.delete(key);
      },
    );
    return held;
  }

  #letGoOldestKept(): void {
    for (const [key, held] of this.#held) {
      if (held.timer === undefined) continue;
      this.#clock.clearTimeout(held.timer);
      this.#held.delete(key);
      return;
    }
  }
}

import { stat } from "node:fs/promises";
import { entryPath, maxGitFolders, type GitFolder } from "@whaleshark/protocol";
import type { Clock } from "./connection.ts";
import type { EntryType, FolderReader } from "./folders.ts";

/** How long the search looks before it gives what it found. */
export const searchTimeMs = 1000;
/** The same for the folders of Windows, which Linux reaches much more slowly than its own. */
export const windowsSearchTimeMs = 4000;
/** How many levels below one of the usual places a repository may lie. */
export const searchDepth = 3;
const maxEntriesPerFolder = 2000;
const maxFoldersSearched = 4000;
const atOnce = 16;

/** Where people keep code in their home folder, in lower case. */
const usualPlaces = new Set([
  "code",
  "coding",
  "dev",
  "develop",
  "developer",
  "development",
  "git",
  "github",
  "gitlab",
  "programming",
  "projects",
  "repos",
  "repositories",
  "source",
  "sources",
  "src",
  "work",
  "workspace",
  "workspaces",
]);
/** Where some people keep code too. */
const documents = new Set(["desktop", "documents"]);
/** macOS asks the person before a program may look in some of these, so the search leaves them out. */
const leftOutOnMac = new Set([...documents, "downloads", "library", "movies", "music", "pictures"]);
/** The folders beside the home folders of people in Windows, and the data of programs in one. */
const leftOutInWindows = new Set(["all users", "appdata", "default", "default user", "public"]);
/** Windows moves the documents and the desktop into such a folder: "OneDrive - Contoso". */
const oneDrive = /^onedrive(?: - |$)/i;
const skipped = new Set(["node_modules", "vendor", "target", "build", "dist", "venv"]);

/** What Git writes when someone works in a repository, and leaves alone when it only fetches. */
const workFiles = ["index", "HEAD", "logs/HEAD"];

export interface GitFolderSearch {
  reader: Pick<FolderReader, "entries" | "type">;
  /** The real path of the home folder, or in Windows that of the folder with all home folders. */
  start: string;
  platform: NodeJS.Platform | "windows drive";
  clock: Clock;
  /** Whether to leave out the folder at a real path, and all that is in it. */
  leaveOut: (path: string) => boolean;
  /** When the file at a path changed last, in milliseconds since the epoch. */
  changedAt?: (path: string) => Promise<number>;
}

export const fileChangedAt = async (path: string) => (await stat(path)).mtimeMs;

const utf8 = new TextDecoder("utf-8", { fatal: true });

interface Place {
  path: string;
  holds: "home folders" | "one home" | "code";
  /** How many levels below it are still searched. Only for code. */
  levels: number;
}

/**
 * Finds the repositories in each home folder itself and in the usual places for code there, the ones
 * worked in last first. It never enters a hidden folder, follows a link, or looks inside a
 * repository. A folder it cannot read is left out.
 */
export async function findGitFolders(
  search: GitFolderSearch,
): Promise<{ folders: GitFolder[]; complete: boolean }> {
  const { clock, platform } = search;
  const inWindows = platform === "windows drive";
  const found: GitFolder[] = [];
  let stopped = false;
  let searched = 0;
  let cut = false;
  const leftOut = inWindows ? leftOutInWindows : platform === "darwin" ? leftOutOnMac : undefined;

  async function look(place: Place): Promise<Place[]> {
    const names: string[] = [];
    let read = 0;
    for await (const { name: bytes, type } of search.reader.entries(place.path)) {
      if (stopped) return [];
      if (++read > maxEntriesPerFolder) {
        cut = true;
        break;
      }
      const name = decoded(bytes);
      if (name === undefined) continue;
      if (name === ".git" && place.holds === "code") {
        if ((await known(place.path, name, type)) === "folder") await add(place.path);
        return [];
      }
      if (name.startsWith(".") || skipped.has(name) || type === "other" || type === "link")
        continue;
      if (place.holds !== "code" && leftOut?.has(name.toLowerCase())) continue;
      if ((await known(place.path, name, type)) === "folder") names.push(name);
    }
    if (place.holds === "code" && place.levels === 0) return [];
    return names.flatMap((name) => {
      const path = entryPath(place.path, name);
      if (search.leaveOut(path)) return [];
      return [{ path, ...inside(place, name) }];
    });
  }

  function inside(place: Place, name: string): Omit<Place, "path"> {
    if (place.holds === "code") return { holds: "code", levels: place.levels - 1 };
    if (place.holds === "home folders" || (inWindows && oneDrive.test(name)))
      return { holds: "one home", levels: 0 };
    return { holds: "code", levels: isUsual(name) ? searchDepth : 0 };
  }

  /** A file system may not tell an entry's type while it lists the folder. */
  const known = (path: string, name: string, type: EntryType) =>
    type === "unknown" ? search.reader.type(entryPath(path, name), false) : type;

  async function add(path: string) {
    const used = await lastUse(path);
    if (!stopped) found.push({ path, used });
  }

  async function lastUse(repository: string): Promise<number | null> {
    const changedAt = search.changedAt ?? fileChangedAt;
    const times = await Promise.all(
      workFiles.map((file) => changedAt(`${repository}/.git/${file}`).catch(() => 0)),
    );
    return Math.trunc(Math.max(...times)) || null;
  }

  async function walk() {
    let level: Place[] = [
      { path: search.start, holds: inWindows ? "home folders" : "one home", levels: 0 },
    ];
    while (level.length > 0) {
      const next: Place[] = [];
      for (let start = 0; start < level.length; start += atOnce) {
        if (stopped) return;
        const batch = level.slice(start, start + atOnce);
        searched += batch.length;
        if (searched > maxFoldersSearched) {
          cut = true;
          return;
        }
        const inside = await Promise.all(batch.map((place) => look(place).catch(() => [])));
        next.push(...inside.flat());
      }
      level = next;
    }
  }

  await new Promise<void>((resolve) => {
    const timer = clock.setTimeout(
      () => {
        stopped = true;
        cut = true;
        resolve();
      },
      inWindows ? windowsSearchTimeMs : searchTimeMs,
    );
    void walk().then(() => {
      clock.clearTimeout(timer);
      resolve();
    });
  });
  stopped = true;
  found.sort((a, b) => (b.used ?? 0) - (a.used ?? 0) || (a.path < b.path ? -1 : 1));
  return {
    folders: found.slice(0, maxGitFolders),
    complete: !cut && found.length <= maxGitFolders,
  };
}

function isUsual(name: string) {
  const folded = name.toLowerCase();
  return usualPlaces.has(folded) || documents.has(folded);
}

function decoded(bytes: Uint8Array) {
  try {
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
}

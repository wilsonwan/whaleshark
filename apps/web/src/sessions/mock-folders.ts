import {
  entryPath,
  errorCode,
  maxProjectNameLength,
  type FolderEntry,
  type GitFolders,
  type Result,
} from "@whaleshark/protocol";
import {
  checkPath,
  failed,
  ok,
  type FolderListing,
  type ListFolderParams,
  type Outcome,
} from "./project-actions";

export type TreeEntry = TreeFolder | { kind: "file" } | { kind: "link"; to: string };

export interface TreeFolder {
  kind: "folder";
  entries: Record<string, TreeEntry>;
  /** The user can neither list nor enter it. */
  locked?: boolean;
}

export interface FolderTree {
  home: string;
  root: TreeFolder;
}

export function folder(entries: Record<string, TreeEntry> = {}, locked = false): TreeFolder {
  return locked ? { kind: "folder", entries, locked } : { kind: "folder", entries };
}

export function repo(entries: Record<string, TreeEntry> = {}): TreeFolder {
  return folder({ ".git": folder(), ...entries });
}

export const file = (): TreeEntry => ({ kind: "file" });

/** A link to a path: absolute, or relative to the folder that holds the link. */
export const link = (to: string): TreeEntry => ({ kind: "link", to });

/** The most entries of every type a listing reads from one folder, as on the server. */
const maxEntriesRead = 20_000;
/** The most folders one listing returns, as on the server. */
export const maxFoldersListed = 2000;
export const maxProjects = 1000;
/** The most links followed while one path is resolved, as Linux allows. */
const maxLinks = 40;

type FsError = "ENOENT" | "ENOTDIR" | "EACCES" | "ELOOP";

type Lookup = { node: TreeEntry; real: string } | { error: FsError };

function own(entries: Record<string, TreeEntry>, name: string): TreeEntry | undefined {
  return Object.hasOwn(entries, name) ? entries[name] : undefined;
}

const parts = (path: string) => path.split("/").filter((part) => part !== "");

function lookup(root: TreeFolder, path: string, follow: boolean): Lookup {
  let stack: { name: string; node: TreeEntry }[] = [];
  let pending = parts(path);
  let links = 0;
  while (pending.length > 0) {
    const name = pending.shift()!;
    if (name === ".") continue;
    const current = stack.at(-1)?.node ?? root;
    if (current.kind !== "folder") return { error: "ENOTDIR" };
    if (current.locked) return { error: "EACCES" };
    if (name === "..") {
      stack.pop();
      continue;
    }
    const entry = own(current.entries, name);
    if (!entry) return { error: "ENOENT" };
    if (entry.kind === "link" && (pending.length > 0 || follow)) {
      if (++links > maxLinks) return { error: "ELOOP" };
      if (entry.to.startsWith("/")) stack = [];
      pending = [...parts(entry.to), ...pending];
      continue;
    }
    stack.push({ name, node: entry });
  }
  return {
    node: stack.at(-1)?.node ?? root,
    real: `/${stack.map((entry) => entry.name).join("/")}`,
  };
}

/** A path a client sent, with a leading `~` replaced by the home folder. */
export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}${path.slice(1)}`;
  return path;
}

function parentOf(real: string): string {
  const cut = real.lastIndexOf("/");
  return cut <= 0 ? "/" : real.slice(0, cut);
}

/**
  The order of two strings' code points, which is the byte order of their UTF-8. A surrogate,
  which stands for a code point above U+FFFF, goes above every other code unit.
*/
function compareCodePoints(a: string, b: string): number {
  const rank = (unit: number) => {
    if (unit >= 0xe000) return unit - 0x800;
    if (unit >= 0xd800) return unit + 0x2000;
    return unit;
  };
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const x = a.charCodeAt(index);
    const y = b.charCodeAt(index);
    if (x !== y) return rank(x) - rank(y);
  }
  return a.length - b.length;
}

/** Names sort ignoring case, with ties in byte order. */
function compareNames(a: string, b: string): number {
  return compareCodePoints(a.toLowerCase(), b.toLowerCase()) || compareCodePoints(a, b);
}

function holdsControlCharacter(path: string): boolean {
  for (let index = 0; index < path.length; index++) {
    const unit = path.charCodeAt(index);
    if (unit <= 0x1f || unit === 0x7f) return true;
  }
  return false;
}

/**
  A new project's name, from its folder's real path: the last part, with control characters
  replaced by spaces, trimmed, and cut to 100 characters. The root folder's name is `/`, and a
  name with nothing left is `Project`.
*/
export function projectNameFor(realPath: string): string {
  if (realPath === "/") return "/";
  const last = realPath.slice(realPath.lastIndexOf("/") + 1);
  const trimmed = last.replace(/\p{Cc}/gu, " ").trim();
  const characters = Array.from(trimmed);
  const name =
    characters.length <= maxProjectNameLength
      ? trimmed
      : characters.slice(0, maxProjectNameLength).join("").trimEnd();
  return name === "" ? "Folder" : name;
}

function refusal<T>(error: FsError, path: string): Outcome<T> {
  return error === "EACCES"
    ? failed(`You cannot list the folder ${path}`, errorCode.permissionDenied)
    : failed(`The folder ${path} does not exist`, errorCode.notFound);
}

export interface MockFolders {
  occupied(path: string): boolean;
  checkout(parent: string, name: string): boolean;
  /** False when the parent is no folder or the name is taken. */
  make(parent: string, name: string, made: TreeFolder): boolean;
  list(params: ListFolderParams): Outcome<FolderListing>;
  /**
    Checks a folder before it is added as a project, and returns its real path: it exists, is a
    folder, can be listed, and its real path holds no control character.
  */
  checkProjectFolder(path: string): Outcome<string>;
  /**
    The repositories up to four levels below the home folder, or those of Windows, that are no
    project.
  */
  repositories(now: number, place?: "windows"): Outcome<GitFolders>;
  /** The first of a name, and the same with `-2` to `-99`, that nothing has in the folder. */
  freeName(name: string, parent: string | undefined, usual?: string): Outcome<string>;
  /** The same for a folder that gets a new project: without a path `projects` at home, which it makes. */
  checkParent(path?: string): Outcome<string>;
  /** The folders below home with an agent's folder in them count as worked in before. */
  places(now: number, usual: string): Outcome<Result<"projects.places">>;
  /** Whether the folder holds a `CLAUDE.md` or an `AGENTS.md`. */
  holdsInstructions(path: string): boolean;
}

const windowsHomes = "/mnt/c/Users";
const daysSinceUse = [0, 1, 4, 8, 45];

export function mockFolders(
  tree: FolderTree,
  projectAt: (realPath: string) => string | undefined,
): MockFolders {
  const { root, home } = tree;

  function realHome(): string {
    const found = lookup(root, home, true);
    return "error" in found ? home : found.real;
  }

  function examine(folderPath: string, name: string, entry: TreeEntry): FolderEntry | undefined {
    const path = entryPath(folderPath, name);
    let target: TreeEntry;
    let real: string;
    let isLink = false;
    if (entry.kind === "link") {
      const found = lookup(root, path, true);
      if ("error" in found || found.node.kind !== "folder") return undefined;
      ({ node: target, real } = found);
      isLink = true;
    } else if (entry.kind === "folder") {
      target = entry;
      real = path;
    } else {
      return undefined;
    }
    const readable = target.kind === "folder" && !target.locked;
    const git = readable && !("error" in lookup(root, entryPath(path, ".git"), false));
    const project = projectAt(real);
    return {
      name,
      git,
      link: isLink,
      readable,
      ...(project === undefined ? {} : { project }),
    };
  }

  function childrenOf(path: string): string[] {
    const found = lookup(root, path, true);
    if ("error" in found || found.node.kind !== "folder" || found.node.locked) return [];
    return Object.entries(found.node.entries)
      .filter(([name, entry]) => entry.kind === "folder" && !name.startsWith("."))
      .map(([name]) => entryPath(found.real, name))
      .filter((child) => projectAt(child) === undefined)
      .sort();
  }

  function repositoriesIn(path: string, node: TreeEntry, levels: number): string[] {
    if (node.kind !== "folder" || node.locked || projectAt(path) !== undefined) return [];
    if (own(node.entries, ".git")) return [path];
    if (levels === 0) return [];
    return Object.entries(node.entries)
      .filter(([name]) => !name.startsWith("."))
      .flatMap(([name, entry]) => repositoriesIn(entryPath(path, name), entry, levels - 1));
  }

  return {
    repositories(now, place) {
      const windows = !("error" in lookup(root, windowsHomes, false));
      const [start, levels] = place === "windows" ? [windowsHomes, 5] : [home, 4];
      const found = lookup(root, start, true);
      const paths = "error" in found ? [] : repositoriesIn(found.real, found.node, levels);
      const folders = paths.map((path, index) => ({
        path,
        used: now - daysSinceUse[index % daysSinceUse.length]! * 86_400_000,
      }));
      folders.sort((a, b) => b.used - a.used);
      return ok({ home: realHome(), folders, complete: true, ...(windows ? { windows } : {}) });
    },
    occupied(path) {
      return !("error" in lookup(root, path, false));
    },
    checkout(parent, name) {
      return this.make(parent, name, repo());
    },
    make(parent, name, made) {
      const found = lookup(root, parent, true);
      if ("error" in found || found.node.kind !== "folder" || own(found.node.entries, name))
        return false;
      found.node.entries = { ...found.node.entries, [name]: made };
      return true;
    },
    list({ path = "~", hidden }) {
      const invalid = checkPath(path);
      if (invalid) return { ok: false, failure: invalid };
      const expanded = expandHome(path, home);
      const found = lookup(root, expanded, true);
      if ("error" in found) return refusal(found.error, expanded);
      const { node, real } = found;
      if (node.kind !== "folder") return failed(`${real} is not a folder`, errorCode.notAFolder);
      if (node.locked) return refusal("EACCES", real);

      let read = 0;
      let truncated = false;
      const candidates: { name: string; entry: TreeEntry }[] = [];
      for (const [name, entry] of Object.entries(node.entries)) {
        read++;
        if (entry.kind !== "file" && name !== "" && (hidden || !name.startsWith("."))) {
          candidates.push({ name, entry });
        }
        if (read === maxEntriesRead) {
          truncated = true;
          break;
        }
      }
      candidates.sort((a, b) => compareNames(a.name, b.name));
      const entries: FolderEntry[] = [];
      for (const candidate of candidates) {
        const examined = examine(real, candidate.name, candidate.entry);
        if (examined === undefined) continue;
        if (entries.length === maxFoldersListed) {
          truncated = true;
          break;
        }
        entries.push(examined);
      }
      const project = projectAt(real);
      return ok({
        path: real,
        parent: real === "/" ? null : parentOf(real),
        home: realHome(),
        ...(project === undefined ? {} : { project }),
        entries,
        truncated,
      });
    },

    holdsInstructions(path) {
      const found = lookup(root, path, true);
      if ("error" in found || found.node.kind !== "folder") return false;
      const { entries } = found.node;
      return ["CLAUDE.md", "AGENTS.md"].some((name) => own(entries, name));
    },

    places(now, usual) {
      const inUsual = childrenOf(expandHome(usual, home));
      const before = [home, entryPath(home, "code")]
        .flatMap(childrenOf)
        .filter((path) => !inUsual.includes(path) && this.holdsInstructions(path));
      return ok({
        home: realHome(),
        before: before.map((path, index) => ({
          path,
          used: now - daysSinceUse[index % daysSinceUse.length]! * 86_400_000,
        })),
        usual,
        inUsual: inUsual.map((path) => ({ path, used: null })),
        complete: true,
      });
    },

    freeName(name, parent, usual = "~/projects") {
      const place = expandHome(parent ?? usual, home);
      const found = lookup(root, place, true);
      if ("error" in found) return parent === undefined ? ok(name) : refusal(found.error, place);
      const { node } = found;
      if (node.kind !== "folder") return failed(`${place} is not a folder`, errorCode.notAFolder);
      const numbered = Array.from({ length: 98 }, (_, index) => `${name}-${index + 2}`);
      const free = [name, ...numbered].find((candidate) => !own(node.entries, candidate));
      return free === undefined
        ? failed(
            `A file or folder named ${name} is already in that folder.`,
            errorCode.alreadyExists,
          )
        : ok(free);
    },

    checkParent(path) {
      if (path !== undefined) return this.checkProjectFolder(path);
      this.make(realHome(), "projects", folder());
      return this.checkProjectFolder(entryPath(realHome(), "projects"));
    },

    checkProjectFolder(path) {
      const invalid = checkPath(path);
      if (invalid) return { ok: false, failure: invalid };
      const expanded = expandHome(path, home);
      const found = lookup(root, expanded, true);
      if ("error" in found) return refusal(found.error, expanded);
      const { node, real } = found;
      if (node.kind !== "folder") return failed(`${real} is not a folder`, errorCode.notAFolder);
      if (node.locked) return refusal("EACCES", real);
      if (holdsControlCharacter(real)) {
        return failed(
          `The real path of ${expanded} holds a control character, so it cannot be added`,
          errorCode.notAllowed,
        );
      }
      return ok(real);
    },
  };
}

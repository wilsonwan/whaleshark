import { randomUUID } from "node:crypto";
import { resolve, win32 } from "node:path";
import {
  errorCode,
  hostParent,
  hostPathKey,
  hostPathKind,
  joinHostPath,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { maxRemovalDepth } from "./folder-removal.ts";
import { localFolder } from "./host-paths.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";
import type { WorktreeEntry, WorktreeFiles } from "./windows-worktree-files.ts";

export const maxRecordsRead = 10_000;
export const maxRecordFileBytes = 8192;

export interface RemovalSystem {
  files: WorktreeFiles;
  clock: SessionClock;
  end: number;
  signal?: AbortSignal;
}

export function blocked(folder: string, held = false) {
  const advice = held
    ? " Close the program using it and try again."
    : " Check the folder and try again.";
  return new MethodError(errorCode.gitFailed, "Could not finish removing " + folder + "." + advice);
}

function retryable(error: unknown) {
  return isSystemError(error) && ["EBUSY", "EPERM", "EACCES", "ETXTBSY"].includes(error.code);
}

function pause(clock: SessionClock, ms: number, signal?: AbortSignal) {
  return new Promise<void>((done) => {
    const finish = () => {
      signal?.removeEventListener("abort", finish);
      clock.clearTimeout(timer);
      done();
    };
    const timer = clock.setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
    if (signal?.aborted) finish();
  });
}

export function optionalEntry<T>(open: () => WorktreeEntry, read: (entry: WorktreeEntry) => T) {
  let entry;
  try {
    entry = open();
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    return read(entry);
  } finally {
    entry.close();
  }
}

function text(entry: WorktreeEntry) {
  if (entry.kind !== "file") throw new Error("Expected a Git file");
  const bytes = Buffer.alloc(maxRecordFileBytes);
  const size = entry.read(bytes);
  if (size === bytes.length) throw new Error("Git file too long");
  return bytes.toString("utf8", 0, size);
}

function target(folder: string, named: string) {
  const system = { windows: true };
  localFolder(named, system);
  const path =
    hostPathKind(folder) === "drive" ? win32.resolve(folder, named) : resolve(folder, named);
  return hostPathKey(localFolder(path, system));
}

interface Ownership {
  folder: string | null;
  record: string | null;
  recordId: string | null;
  linked: boolean;
  marked: boolean;
  lock: string | null;
}

export function windowsOwnership(
  files: WorktreeFiles,
  tree: { id: string; folder: string; repository: string },
  creationLock: string | undefined,
  mark: string,
): Ownership {
  localFolder(tree.folder, { windows: true });
  localFolder(tree.repository, { windows: true });
  const records = joinHostPath(tree.repository, "worktrees");
  const link = joinHostPath(tree.folder, ".git");
  const root = optionalEntry(
    () => files.open(tree.folder, "inspect"),
    (entry) => {
      if (entry.kind === "link" || entry.kind === "unknown") throw blocked(tree.folder);
      const forward =
        entry.kind === "directory"
          ? optionalEntry(
              () => entry.open(".git", "read"),
              (file) => {
                if (file.kind === "directory") return null;
                const named = /^gitdir: (.+)\r?\n?$/.exec(text(file))?.[1];
                if (!named) throw blocked(tree.folder);
                return target(tree.folder, named);
              },
            )
          : null;
      return { identity: entry.identity, forward };
    },
  );
  const empty = {
    folder: root?.identity ?? null,
    record: null,
    recordId: null,
    linked: false,
    marked: false,
    lock: null,
  };
  const found = optionalEntry(
    () => files.open(records, "read"),
    (directory) => {
      let count = 0;
      for (const name of directory.names()) {
        if (++count > maxRecordsRead) throw blocked(tree.folder);
        const record = joinHostPath(records, name);
        if (root?.forward && root.forward !== hostPathKey(record)) continue;
        const owned = optionalEntry(
          () => directory.open(name, "inspect"),
          (admin) => {
            if (admin.kind !== "directory") return null;
            const read = (file: string) => optionalEntry(() => admin.open(file, "read"), text);
            const back = read("gitdir")?.trimEnd();
            if (!back || target(record, back) !== hostPathKey(link)) {
              if (root?.forward && read(mark) === tree.id) throw blocked(tree.folder);
              return null;
            }
            for (const file of ["HEAD", "index"]) {
              optionalEntry(
                () => admin.open(file, "inspect"),
                (entry) => {
                  if (entry.kind !== "file") throw blocked(tree.folder);
                },
              );
            }
            const common = read("commondir")?.trimEnd();
            if (common && target(record, common) !== hostPathKey(tree.repository))
              throw blocked(tree.folder);
            const id = read(mark);
            const lock = read("locked")?.trimEnd() ?? null;
            if (id !== tree.id && (id !== null || lock !== creationLock)) {
              if (root?.forward && id === null) throw blocked(tree.folder);
              return null;
            }
            return {
              ...empty,
              record,
              recordId: admin.identity,
              linked: !!root?.forward,
              marked: id === tree.id,
              lock,
            };
          },
        );
        if (owned) return owned;
      }
      return null;
    },
  );
  return found ?? empty;
}

interface Item {
  name: string;
  entry: WorktreeEntry;
  children: Item[];
}

function unchanged(before: Item, after: Item): boolean {
  return (
    before.name === after.name &&
    before.entry.identity === after.entry.identity &&
    before.entry.change === after.entry.change &&
    before.entry.kind === after.entry.kind &&
    before.children.length === after.children.length &&
    before.children.every((child, i) => unchanged(child, after.children[i]))
  );
}

export class WindowsRemoval {
  #system: RemovalSystem;
  #until?: number;
  #delay = 25;
  #moved = 0;
  #folder: string;
  constructor(folder: string, system: RemovalSystem) {
    this.#folder = folder;
    this.#system = system;
  }

  #check() {
    const { clock, end, signal } = this.#system;
    signal?.throwIfAborted();
    if (clock.now() >= end) throw blocked(this.#folder, true);
  }

  async attempt<T>(action: () => T): Promise<T> {
    const { clock, end, signal } = this.#system;
    for (;;) {
      this.#check();
      try {
        return action();
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof MethodError) throw error;
        if (!retryable(error)) throw blocked(this.#folder);
        this.#until ??= Math.min(clock.now() + 1500, end);
        const left = this.#until - clock.now();
        if (left <= 0) throw blocked(this.#folder, true);
        await pause(clock, Math.min(this.#delay, left), signal);
        this.#delay = Math.min(this.#delay * 2, 200);
        if (clock.now() >= this.#until) throw blocked(this.#folder, true);
      }
    }
  }

  async #scan(path: string, identity: string, admin: boolean, handles: WorktreeEntry[]) {
    const walk = async (entry: WorktreeEntry, name: string, depth: number): Promise<Item> => {
      handles.push(entry);
      if (depth > maxRemovalDepth || entry.kind === "unknown") throw blocked(this.#folder);
      if (depth === 0 && (entry.kind !== "directory" || entry.identity !== identity))
        throw blocked(this.#folder);
      const children: Item[] = [];
      if (entry.kind === "directory") {
        const names = await this.attempt(() => [...entry.names()].sort());
        for (const child of names) {
          if (handles.length % 256 === 0) await pause(this.#system.clock, 0, this.#system.signal);
          if (child.toLowerCase() === ".git" && (admin || depth !== 0)) throw blocked(this.#folder);
          if (admin && depth === 0 && child.toLowerCase() === "modules")
            throw blocked(this.#folder);
          const item = await walk(
            await this.attempt(() => entry.open(child, "remove")),
            child,
            depth + 1,
          );
          children.push(item);
        }
      }
      return { entry, name, children };
    };
    const root = await walk(
      await this.attempt(() => this.#system.files.open(path, admin ? "remove" : "checkout")),
      path,
      0,
    );
    if (!admin) {
      const git = root.children.filter((child) => child.name.toLowerCase() === ".git");
      if (git.length !== 1 || git[0].entry.kind !== "file") throw blocked(this.#folder);
      root.children = [...root.children.filter((child) => child !== git[0]), git[0]];
    }
    return root;
  }

  async remove(
    ownership: Ownership,
    confirm: () => Promise<boolean>,
    ready: () => boolean = () => true,
  ) {
    const { record, recordId, linked, folder } = ownership;
    if (!record || !recordId) throw blocked(this.#folder);
    const repository = hostParent(hostParent(record) ?? "");
    const parentFolder = hostParent(this.#folder);
    if (!repository || !parentFolder) throw blocked(this.#folder);
    const handles: WorktreeEntry[] = [];
    const close = () => {
      while (handles.length) handles.pop()!.close();
    };
    const scan = async () => ({
      tree: linked && folder ? await this.#scan(this.#folder, folder, false, handles) : null,
      admin: await this.#scan(record, recordId, true, handles),
    });
    try {
      const before = await scan();
      close();
      if (!(await confirm())) return false;
      const { tree, admin } = await scan();
      if (
        !unchanged(before.admin, admin) ||
        (tree && (!before.tree || !unchanged(before.tree, tree)))
      ) {
        close();
        if (!(await confirm())) return false;
        throw blocked(this.#folder);
      }
      this.#check();
      if (!ready()) return false;
      const recovery = "whaleshark-recovery-" + randomUUID();
      const parent = async (path: string) => {
        const handle = await this.attempt(() => this.#system.files.open(path, "inspect"));
        handles.push(handle);
        if (handle.kind !== "directory") throw blocked(this.#folder);
        return handle;
      };
      const common = await parent(repository);
      if (tree) {
        const outside = await parent(parentFolder);
        const destination = await this.attempt(() => outside.open(recovery, "create"));
        handles.push(destination);
        const contents = await this.attempt(() => destination.open("files", "create"));
        handles.push(contents);
        await this.#empty(tree, contents, destination);
      }
      const release = (item: Item) => {
        for (const child of item.children) release(child);
        item.entry.close();
      };
      for (const child of admin.children) release(child);
      await this.attempt(() => admin.entry.move(common, recovery));
      return true;
    } finally {
      close();
    }
  }

  async #empty(item: Item, destination: WorktreeEntry, root?: WorktreeEntry) {
    const { entry, children } = item;
    for (const child of children) {
      if (++this.#moved % 256 === 0) await pause(this.#system.clock, 0, this.#system.signal);
      if (child.entry.kind === "directory") {
        const kept = await this.attempt(() => destination.open(child.name, "create"));
        try {
          await this.#empty(child, kept);
        } finally {
          kept.close();
        }
      } else {
        if (root && child.name.toLowerCase() === ".git") {
          const remaining = await this.attempt(() => [...entry.names()]);
          if (remaining.length !== 1 || remaining[0] !== child.name) throw blocked(this.#folder);
          await this.attempt(() => child.entry.move(root, "git-link"));
        } else await this.attempt(() => child.entry.move(destination, child.name));
      }
    }
    try {
      await this.attempt(() => entry.removeEmpty());
      entry.close();
    } catch (error) {
      if (root) {
        entry.close();
        let checkout: WorktreeEntry | undefined;
        try {
          checkout = this.#system.files.open(this.#folder, "restore");
          if (checkout.kind !== "directory" || checkout.identity !== entry.identity)
            throw blocked(this.#folder);
          const link = children.at(-1)!;
          link.entry.move(checkout, link.name);
        } catch (failure) {
          throw blocked(this.#folder, retryable(failure));
        } finally {
          checkout?.close();
        }
      }
      throw error;
    }
  }
}

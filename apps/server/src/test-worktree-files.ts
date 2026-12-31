import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { WorktreeEntry, WorktreeFiles } from "./windows-worktree-files.ts";

export function testWorktreeFiles() {
  const removed: string[] = [];
  const opened: string[] = [];
  const destinations = new Map<WorktreeEntry, string>();
  const hooks = {
    probe: (_path: string) => {},
    listing: (_path: string) => {},
    remove: (_path: string) => {},
    unknown: new Set<string>(),
  };
  const open: WorktreeFiles["open"] = (path, access) => {
    if (access === "create") mkdirSync(path);
    if (access === "remove") hooks.probe(path);
    opened.push(path);
    const info = lstatSync(path, { bigint: true });
    const identity = String(info.ino);
    const verify = () => {
      if (String(lstatSync(path, { bigint: true }).ino) !== identity) throw new Error("replaced");
    };
    let offset = 0;
    const result: WorktreeEntry = {
      kind: hooks.unknown.has(path)
        ? "unknown"
        : info.isDirectory()
          ? "directory"
          : info.isSymbolicLink()
            ? "link"
            : "file",
      identity,
      change: String(info.ctimeNs),
      names: () => {
        verify();
        if (!info.isDirectory()) throw new Error("Not a folder");
        const names = readdirSync(path);
        hooks.listing(path);
        return names;
      },
      open: (name, mode) => {
        verify();
        if (!info.isDirectory()) throw new Error("Not a folder");
        return open(join(path, name), mode);
      },
      read: (buffer) => {
        verify();
        if (!info.isFile()) throw new Error("Not a file");
        const count = readFileSync(path).copy(buffer, 0, offset);
        offset += count;
        return count;
      },
      move: (parent, name) => {
        hooks.remove(path);
        verify();
        const target = join(destinations.get(parent)!, name);
        renameSync(path, target);
        removed.push(path);
        path = target;
      },
      removeEmpty: () => {
        hooks.remove(path);
        verify();
        rmdirSync(path);
        removed.push(path);
      },
      close: () => {
        destinations.delete(result);
      },
    };
    destinations.set(result, path);
    return result;
  };
  return { open, removed, opened, hooks, handles: destinations };
}

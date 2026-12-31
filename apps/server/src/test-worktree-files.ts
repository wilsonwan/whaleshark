import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import {
  worktreeAccessMask,
  worktreeShare,
  type WorktreeEntry,
  type WorktreeFiles,
} from "./windows-worktree-files.ts";

export function testWorktreeFiles() {
  const removed: string[] = [];
  const opened: string[] = [];
  const handles = new Map<WorktreeEntry, { path: string; share: number; mask: number }>();
  const hooks = {
    probe: (_path: string) => {},
    listing: (_path: string) => {},
    remove: (_path: string) => {},
    unknown: new Set<string>(),
  };
  const open: WorktreeFiles["open"] = (path, access) => {
    if (access === "create") mkdirSync(path);
    const mask = worktreeAccessMask(access);
    if (mask & 0x10000) hooks.probe(path);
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
        const destination = handles.get(parent)!;
        for (const [entry, handle] of handles) {
          if (entry.identity === parent.identity && (!(handle.share & 2) || handle.mask & 0x10000))
            throw Object.assign(new Error("Incompatible destination handle"), { code: "EBUSY" });
        }
        const target = join(destination.path, name);
        renameSync(path, target);
        removed.push(path);
        handles.get(result)!.path = target;
        path = target;
      },
      removeEmpty: () => {
        hooks.remove(path);
        verify();
        rmdirSync(path);
        removed.push(path);
      },
      close: () => {
        handles.delete(result);
      },
    };
    handles.set(result, { path, share: worktreeShare[access], mask });
    return result;
  };
  return { open, removed, opened, hooks, handles };
}

import type { GitStatusEntry } from "../git/source";
import { validPath } from "./source";

export function workingPath(root: string, folder: string, entry: GitStatusEntry) {
  if (
    entry.submodule ||
    (entry.kind === "changed" && (entry.staged === "deleted" || entry.unstaged === "deleted")) ||
    (entry.kind === "conflicted" && entry.conflict.includes("deleted"))
  )
    return;
  const base = root.endsWith("/") ? root : root + "/";
  const dir = folder.endsWith("/") ? folder : folder + "/";
  if (!dir.startsWith(base)) return;
  const prefix = dir.slice(base.length);
  if (!entry.path.startsWith(prefix)) return;
  const path = entry.path.slice(prefix.length);
  return validPath(path) ? path : undefined;
}

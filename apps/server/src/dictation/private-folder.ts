import { folderMode, tightenFolder } from "../private-files.ts";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Makes the folder and any missing parents, each created one with mode 0700, whatever the umask. */
export function makePrivateFolder(path: string): void {
  const first = mkdirSync(path, { recursive: true, mode: folderMode(path) });
  if (first === undefined) return;
  for (let folder = path; ; folder = dirname(folder)) {
    tightenFolder(folder);
    if (folder === first || folder === dirname(folder)) break;
  }
}

import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Makes the folder and any missing parents, each created one with mode 0700, whatever the umask. */
export function makePrivateFolder(path: string): void {
  const first = mkdirSync(path, { recursive: true, mode: 0o700 });
  if (first === undefined) return;
  for (let folder = path; ; folder = dirname(folder)) {
    chmodSync(folder, 0o700);
    if (folder === first || folder === dirname(folder)) break;
  }
}

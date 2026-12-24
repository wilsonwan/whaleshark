import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { launcherFileName } from "../../bundle/manifest.ts";
import { defaultDataDir, entryPath, serverArgs } from "../../paths.ts";

export const isZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const plainWord = /^[\w@%+=:,./-]+$/;
const quoted = (word: string) =>
  plainWord.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** What a shell on this computer runs to ask this record, up to the question. */
export function recordCommand(dataDir: string | undefined): string {
  const launcher = join(dirname(dirname(dirname(entryPath))), "current", launcherFileName);
  const program = existsSync(launcher) ? [launcher] : [process.execPath, ...serverArgs([])];
  const elsewhere = dataDir !== undefined && resolve(dataDir) !== defaultDataDir();
  return [...program, "record", ...(elsewhere ? ["--data-dir", resolve(dataDir)] : [])]
    .map(quoted)
    .join(" ");
}

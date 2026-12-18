import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { keyName, trustedKey } from "./release-key.ts";

/** Writes the release key into an assets folder, which holds none when there is no key yet. */
export function exportReleaseKey(assets: string, source?: string) {
  const key = trustedKey(source);
  mkdirSync(assets, { recursive: true });
  const path = join(assets, keyName);
  rmSync(path, { force: true });
  if (key) writeFileSync(path, key, { flag: "wx" });
}

type Extract = (
  command: string,
  args: string[],
  options: { cwd: string },
) => { status: number | null };

/** Says whether the APK carries the release key. Throws unless it is exactly the one in `source`. */
export function verifyApkReleaseKey(apk: string, source?: string, run: Extract = spawnSync) {
  const expected = trustedKey(source);
  const folder = mkdtempSync(join(tmpdir(), "apk-key-"));
  try {
    const result = run("jar", ["xf", resolve(apk), "assets/" + keyName], { cwd: folder });
    if (result.status !== 0) throw new Error("Could not read the APK.");
    const carried = trustedKey(join(folder, "assets"));
    if (expected ? !carried?.equals(expected) : carried)
      throw new Error("The APK does not carry the release key of this checkout.");
    return !!carried;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildKey, keyNames, otherKind, trustedKey } from "./release-key.ts";
import type { ReleaseKind } from "./release-manifest.ts";

/** Writes the key of `kind` alone into an assets folder, which holds none when there is no key yet. */
export function exportReleaseKey(assets: string, kind: ReleaseKind, source?: string) {
  const key = buildKey(source, kind);
  mkdirSync(assets, { recursive: true });
  for (const name of Object.values(keyNames)) rmSync(join(assets, name), { force: true });
  if (key) writeFileSync(join(assets, keyNames[kind]), key, { flag: "wx" });
}

type Extract = (
  command: string,
  args: string[],
  options: { cwd: string },
) => { status: number | null };

/**
 * Says whether the APK carries the key of `kind`. Throws unless it is exactly the one in `source`,
 * or when the APK carries the other kind's key.
 */
export function verifyApkReleaseKey(
  apk: string,
  kind: ReleaseKind,
  source?: string,
  run: Extract = spawnSync,
) {
  const expected = buildKey(source, kind);
  const folder = mkdtempSync(join(tmpdir(), "apk-key-"));
  try {
    const names = Object.values(keyNames).map((name) => "assets/" + name);
    const result = run("jar", ["xf", resolve(apk), ...names], { cwd: folder });
    if (result.status !== 0) throw new Error("Could not read the APK.");
    const assets = join(folder, "assets");
    if (existsSync(join(assets, keyNames[otherKind(kind)])))
      throw new Error(`A ${kind} APK must not carry the ${otherKind(kind)} key.`);
    const carried = trustedKey(assets, kind);
    if (expected ? !carried?.equals(expected) : carried)
      throw new Error("The APK does not carry the release key of this checkout.");
    return !!carried;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { keyLimit, parseReleaseKey } from "../apps/desktop/src/update/signature.ts";
import { smallFile } from "./release-files.ts";
import type { ReleaseKind } from "./release-manifest.ts";

export const keyNames: Readonly<Record<ReleaseKind, string>> = {
  stable: "release-key.pub",
  nightly: "nightly-key.pub",
};
export const otherKind = (kind: ReleaseKind) => (kind === "stable" ? "nightly" : "stable");
const keyFolder = join(import.meta.dirname, "../apps/desktop");

/** The key of `kind` in `folder`, or undefined when there is no such file. Throws on a malformed one. */
export function trustedKey(folder = keyFolder, kind: ReleaseKind = "stable") {
  const path = join(folder, keyNames[kind]);
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  const bytes = smallFile(path, keyLimit);
  parseReleaseKey(bytes.toString(), kind);
  return bytes;
}

/** The key a build of `kind` carries. A stable build may have none yet; a nightly build must. */
export function buildKey(folder = keyFolder, kind: ReleaseKind = "stable") {
  const key = trustedKey(folder, kind);
  if (!key && kind === "nightly") throw new Error(`Missing ${keyNames.nightly}.`);
  return key;
}

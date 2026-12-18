import { lstatSync } from "node:fs";
import { join } from "node:path";
import { keyLimit, parseReleaseKey } from "../apps/desktop/src/update/signature.ts";
import { smallFile } from "./release-files.ts";

export const keyName = "release-key.pub";
const keyFolder = join(import.meta.dirname, "../apps/desktop");

/** The release key in `folder`, or undefined when there is no such file. Throws on a malformed one. */
export function trustedKey(folder = keyFolder) {
  const path = join(folder, keyName);
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  const bytes = smallFile(path, keyLimit);
  parseReleaseKey(bytes.toString());
  return bytes;
}

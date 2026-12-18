import { limits } from "../../../../scripts/release-manifest.ts";

/**
 * The digests in a release's `SHA256SUMS`, by file name, whatever files the release holds. Throws
 * when any line is malformed or names a file twice. Check the signature over `bytes` first.
 */
export function readSignedList(bytes: Buffer) {
  if (bytes.length > limits.sums) throw Error("Checksums too large.");
  const lines = bytes.toString("latin1").split("\n");
  if (lines.pop() !== "") throw Error("Checksums cut off.");
  const digests = new Map<string, string>();
  for (const line of lines) {
    const entry = /^([a-f0-9]{64}) {2}([a-zA-Z0-9_][a-zA-Z0-9._-]{0,127})$/.exec(line);
    if (!entry || digests.has(entry[2])) throw Error("Invalid release checksum line.");
    digests.set(entry[2], entry[1]);
  }
  return digests;
}

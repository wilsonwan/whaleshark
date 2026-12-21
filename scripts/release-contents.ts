import { readSums, releaseKind } from "./release-manifest.ts";
import { randomUUID } from "node:crypto";
import { writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { signatureLimit, verify } from "../apps/desktop/src/update/signature.ts";
import {
  bundleArchs,
  maxReleaseListBytes,
  parseServerRelease,
  releaseListFileName,
} from "../packages/server-release/src/release.ts";
import { checkFiles, limits, smallFile, sumsName, signatureName } from "./release-files.ts";
import { releaseKey } from "./release-event.ts";
import { buildVersion, publishedVersion, repositoryVersion } from "./release-version.ts";
import { describeFile } from "./server-release.ts";

function checkServers(folder: string, version: string) {
  const release = parseServerRelease(
    smallFile(join(folder, releaseListFileName), maxReleaseListBytes).toString(),
  );
  if (release.version !== version) throw new Error("Unexpected server release version.");
  for (const arch of bundleArchs) {
    const expected = release.files[`linux-${arch}`];
    const actual = describeFile({ folder, version, name: expected.name });
    if (actual.size !== expected.size || actual.sha256 !== expected.sha256)
      throw new Error(`Incorrect ${arch} server archive.`);
  }
}

export function assemble(folder: string, version: string, bounds = limits) {
  const { sums } = checkFiles(folder, publishedVersion(version), "payload", bounds);
  checkServers(folder, version);
  const path = join(folder, sumsName);
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, sums, { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Checks a downloaded release. A signed one must have the signature of the key that its version's
 * kind calls for; an unsigned draft must have the version that `env` and the checkout build.
 */
export function checkReleaseFolder(
  folder: string,
  unsigned: boolean,
  root = ".",
  env = process.env,
) {
  let version: string;
  let signed: Buffer | undefined;
  if (unsigned) version = buildVersion(repositoryVersion(root), env);
  else {
    signed = smallFile(join(folder, sumsName), limits.sums);
    const sig = smallFile(join(folder, signatureName), signatureLimit);
    version = publishedVersion(readSums(signed).version);
    const kind = releaseKind(version);
    const result = verify(signed, sig.toString(), releaseKey(root, kind), kind);
    if (!result.ok) throw new Error(result.reason);
  }
  const { sums } = checkFiles(folder, version, unsigned ? "draft" : "signed");
  if (signed && !sums.equals(signed)) throw new Error("Signed checksums changed.");
  checkServers(folder, version);
  return version;
}

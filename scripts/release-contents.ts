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
import { releaseVersion, repositoryVersion } from "./release-version.ts";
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
  const { sums } = checkFiles(folder, releaseVersion(version), "payload", bounds);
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

export function checkReleaseFolder(folder: string, unsigned: boolean, root = ".") {
  let version: string;
  let signed: Buffer | undefined;
  if (unsigned) version = repositoryVersion(root);
  else {
    signed = smallFile(join(folder, sumsName), limits.sums);
    const sig = smallFile(join(folder, signatureName), signatureLimit);
    const result = verify(signed, sig.toString(), releaseKey(root));
    if (!result.ok) throw new Error(result.reason);
    const match = /^[a-f0-9]{64}  Whaleshark-([0-9.]{5,11})-x86_64\.AppImage\n/.exec(
      signed.toString(),
    );
    if (!match) throw new Error("Invalid signed release name.");
    version = releaseVersion(match[1]);
  }
  const { sums } = checkFiles(folder, version, unsigned ? "draft" : "signed");
  if (signed && !sums.equals(signed)) throw new Error("Signed checksums changed.");
  checkServers(folder, version);
  return version;
}

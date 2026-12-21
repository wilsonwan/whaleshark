import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftRelease } from "./draft-release.ts";
import { checkReleaseFolder } from "./release-contents.ts";
import { limits, signatureName, smallFile, sumsName } from "./release-files.ts";
import { keyNames } from "./release-key.ts";
import { releaseKind } from "./release-manifest.ts";
import { testSignature } from "./test-release-signature.ts";

function checkSigned(folder: string, version: string) {
  const kind = releaseKind(version);
  const root = mkdtempSync(join(tmpdir(), "rehearsal-"));
  const signature = join(folder, signatureName);
  try {
    const pair = testSignature(smallFile(join(folder, sumsName), limits.sums), kind);
    mkdirSync(join(root, "apps/desktop"), { recursive: true });
    writeFileSync(join(root, "apps/desktop", keyNames[kind]), pair.keyText);
    writeFileSync(signature, pair.armour(), { flag: "wx" });
    if (checkReleaseFolder(folder, false, root) !== version)
      throw new Error("The signed files are of another version.");
  } finally {
    rmSync(signature, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Checks an assembled release as if it were published, signed by a throwaway key of its kind. A
 * stable release also goes through its draft, with the GitHub commands only logged.
 */
export function rehearseRelease(folder: string, version: string, log: (line: string) => void) {
  if (releaseKind(version) === "stable")
    draftRelease(folder, version, (command, args) => {
      log(["Test only", command, ...args].join(" "));
      return { status: 0, stdout: Buffer.from("[]"), stderr: Buffer.alloc(0) };
    });
  checkSigned(folder, version);
  log(`Checked Whaleshark ${version}, signed by a throwaway key.`);
}

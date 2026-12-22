import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { namespaces } from "../apps/desktop/src/update/signature.ts";
import { checkFiles, sumsName } from "./release-files.ts";
import { releaseKind } from "./release-manifest.ts";

/**
 * Signs the checksums of the assembled nightly in `folder` with `key`, the text of an OpenSSH
 * private key without a passphrase. No error repeats any of the key.
 */
export function signNightly(folder: string, version: string, key: string | undefined) {
  if (!key) throw new Error("The secret NIGHTLY_SIGNING_KEY is not set.");
  if (releaseKind(version) !== "nightly") throw new Error("The nightly key signs only a nightly.");
  checkFiles(folder, version, "draft");
  const secrets = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "nightly-key-"));
  try {
    const path = join(secrets, "key");
    // ssh-keygen refuses a key file with carriage returns or without a final newline.
    writeFileSync(path, key.replaceAll("\r", "").trimEnd() + "\n", { flag: "wx", mode: 0o600 });
    const target = join(resolve(folder), sumsName);
    const { status } = spawnSync(
      "ssh-keygen",
      ["-Y", "sign", "-f", path, "-n", namespaces.nightly, target],
      { stdio: "ignore", timeout: 30000, env: { PATH: process.env.PATH } },
    );
    if (status !== 0) throw new Error("Could not sign the checksums with the nightly key.");
  } finally {
    rmSync(secrets, { recursive: true, force: true });
  }
}

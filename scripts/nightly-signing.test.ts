import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { signNightly } from "./nightly-signing.ts";
import { assemble, checkReleaseFolder } from "./release-contents.ts";
import { payload, signatureName } from "./release-files.ts";
import { writeServerRelease } from "./server-release.ts";
import { packageApk } from "./android-signing.ts";
import { appVersion } from "./release-version.ts";

const version = `${appVersion()}-nightly.20261222.1`;
let root: string;
let folder: string;
let runner: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "nightly-signing-"));
  folder = join(root, "files");
  runner = join(root, "runner");
  mkdirSync(folder);
  mkdirSync(runner);
  mkdirSync(join(root, "apps/desktop"), { recursive: true });
  vi.stubEnv("RUNNER_TEMP", runner);
  for (const { name, group } of payload(version))
    if (group !== "android") writeFileSync(join(folder, name), name);
  writeServerRelease([folder]);
  writeFileSync(join(folder, "app.apk"), "apk");
  await packageApk({ WHALESHARK_NIGHTLY_VERSION: version }, join(folder, "app.apk"));
  assemble(folder, version);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function makeKey(passphrase = "") {
  const path = join(root, "key");
  spawnSync("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    passphrase,
    "-C",
    "whaleshark-nightly",
    "-f",
    path,
  ]);
  writeFileSync(join(root, "apps/desktop/nightly-key.pub"), readFileSync(path + ".pub"));
  return readFileSync(path, "utf8");
}

test("a nightly signed with the key passes the release check, and the key file is gone", () => {
  const key = makeKey();
  for (const text of [key, key.trimEnd(), key.replaceAll("\n", "\r\n")]) {
    signNightly(folder, version, text);
    expect(checkReleaseFolder(folder, false, root)).toBe(version);
    expect(readdirSync(runner)).toEqual([]);
    rmSync(join(folder, signatureName));
  }
});

test("a missing, malformed or locked key fails without repeating it", () => {
  expect(() => signNightly(folder, version, undefined)).toThrow("NIGHTLY_SIGNING_KEY is not set");
  expect(() => signNightly(folder, version, "")).toThrow("NIGHTLY_SIGNING_KEY is not set");
  for (const key of ["not a key", makeKey("a passphrase")]) {
    expect(() => signNightly(folder, version, key)).toThrow(
      new Error("Could not sign the checksums with the nightly key."),
    );
    expect(readdirSync(runner)).toEqual([]);
    expect(existsSync(join(folder, signatureName))).toBe(false);
  }
});

test("only an assembled nightly is signed", () => {
  const key = makeKey();
  expect(() => signNightly(folder, appVersion(), key)).toThrow("only a nightly");
  writeFileSync(join(folder, "server-release.json"), "{}");
  expect(() => signNightly(folder, version, key)).toThrow("SHA256SUMS");
});

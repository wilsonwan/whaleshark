import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { exportReleaseKey, verifyApkReleaseKey } from "./android-release-key-export.ts";
import { testSignature } from "./test-release-signature.ts";

const { keyText } = testSignature(Buffer.alloc(0));
let root: string;
let source: string;
let assets: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-android-key-"));
  source = join(root, "desktop");
  assets = join(root, "apk/assets");
  mkdirSync(source);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a build carries exactly the key of the checkout, and none without one", () => {
  const carried = join(assets, "release-key.pub");
  exportReleaseKey(assets, source);
  expect(existsSync(carried)).toBe(false);
  writeFileSync(join(source, "release-key.pub"), keyText);
  exportReleaseKey(assets, source);
  expect(readFileSync(carried, "utf8")).toBe(keyText);
  rmSync(join(source, "release-key.pub"));
  exportReleaseKey(assets, source);
  expect(existsSync(carried)).toBe(false);
});

test("a malformed key stops the build", () => {
  for (const bad of ["bad", keyText.repeat(2), keyText.replace("AAA", "A!AA"), "x".repeat(1025)]) {
    writeFileSync(join(source, "release-key.pub"), bad);
    expect(() => exportReleaseKey(assets, source)).toThrow();
  }
});

test("a finished APK with a missing, other or unexpected key is refused", () => {
  const extract =
    (key?: string) => (_command: string, args: string[], options: { cwd: string }) => {
      expect(args).toEqual(["xf", "/app.apk", "assets/release-key.pub"]);
      if (key !== undefined) {
        mkdirSync(join(options.cwd, "assets"));
        writeFileSync(join(options.cwd, "assets/release-key.pub"), key);
      }
      return { status: 0 };
    };
  const verify = (key?: string) => verifyApkReleaseKey("/app.apk", source, extract(key));
  expect(verify()).toBe(false);
  expect(() => verify(keyText)).toThrow("release key of this checkout");
  writeFileSync(join(source, "release-key.pub"), keyText);
  expect(verify(keyText)).toBe(true);
  expect(() => verify()).toThrow("release key of this checkout");
  expect(() => verify(testSignature(Buffer.alloc(0)).keyText)).toThrow(
    "release key of this checkout",
  );
  expect(() => verify("bad")).toThrow();
  expect(() => verifyApkReleaseKey("/app.apk", source, () => ({ status: 1 }))).toThrow(
    "Could not read the APK.",
  );
});

// Starting the JDK's jar tool five times can take more than 5 seconds on a busy runner.
test("the key is read out of a real archive", () => {
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, "other"), "");
  const apk = join(root, "app.apk");
  const pack = () => execFileSync("jar", ["cfM", apk, "-C", join(root, "apk"), "assets"]);
  pack();
  expect(verifyApkReleaseKey(apk, source)).toBe(false);
  writeFileSync(join(source, "release-key.pub"), keyText);
  expect(() => verifyApkReleaseKey(apk, source)).toThrow("release key of this checkout");
  exportReleaseKey(assets, source);
  pack();
  expect(verifyApkReleaseKey(apk, source)).toBe(true);
}, 60_000);

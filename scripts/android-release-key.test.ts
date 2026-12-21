import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
  exportReleaseKey(assets, "stable", source);
  expect(existsSync(carried)).toBe(false);
  writeFileSync(join(source, "release-key.pub"), keyText);
  exportReleaseKey(assets, "stable", source);
  expect(readFileSync(carried, "utf8")).toBe(keyText);
  rmSync(join(source, "release-key.pub"));
  exportReleaseKey(assets, "stable", source);
  expect(existsSync(carried)).toBe(false);
});

test("a malformed key stops the build", () => {
  for (const bad of ["bad", keyText.repeat(2), keyText.replace("AAA", "A!AA"), "x".repeat(1025)]) {
    writeFileSync(join(source, "release-key.pub"), bad);
    expect(() => exportReleaseKey(assets, "stable", source)).toThrow();
  }
});

test("a finished APK with a missing, other or unexpected key is refused", () => {
  const extract =
    (key?: string) => (_command: string, args: string[], options: { cwd: string }) => {
      expect(args).toEqual(["xf", "/app.apk", "assets/release-key.pub", "assets/nightly-key.pub"]);
      if (key !== undefined) {
        mkdirSync(join(options.cwd, "assets"));
        writeFileSync(join(options.cwd, "assets/release-key.pub"), key);
      }
      return { status: 0 };
    };
  const verify = (key?: string) => verifyApkReleaseKey("/app.apk", "stable", source, extract(key));
  expect(verify()).toBe(false);
  expect(() => verify(keyText)).toThrow("release key of this checkout");
  writeFileSync(join(source, "release-key.pub"), keyText);
  expect(verify(keyText)).toBe(true);
  expect(() => verify()).toThrow("release key of this checkout");
  expect(() => verify(testSignature(Buffer.alloc(0)).keyText)).toThrow(
    "release key of this checkout",
  );
  expect(() => verify("bad")).toThrow();
  expect(() => verifyApkReleaseKey("/app.apk", "stable", source, () => ({ status: 1 }))).toThrow(
    "Could not read the APK.",
  );
});

test("a nightly carries the nightly key alone, and neither kind of APK may carry the other's", () => {
  const nightlyKey = testSignature(Buffer.alloc(0), "nightly").keyText;
  writeFileSync(join(source, "release-key.pub"), keyText);
  expect(() => exportReleaseKey(assets, "nightly", source)).toThrow("Missing nightly-key.pub");
  for (const bad of ["bad", keyText]) {
    writeFileSync(join(source, "nightly-key.pub"), bad);
    expect(() => exportReleaseKey(assets, "nightly", source)).toThrow();
  }
  writeFileSync(join(source, "nightly-key.pub"), nightlyKey);
  exportReleaseKey(assets, "stable", source);
  expect(readdirSync(assets)).toEqual(["release-key.pub"]);
  exportReleaseKey(assets, "nightly", source);
  expect(readdirSync(assets)).toEqual(["nightly-key.pub"]);
  expect(readFileSync(join(assets, "nightly-key.pub"), "utf8")).toBe(nightlyKey);
  const verify = (kind: "stable" | "nightly", carried: Record<string, string>) =>
    verifyApkReleaseKey("/app.apk", kind, source, (_command, _args, { cwd }) => {
      mkdirSync(join(cwd, "assets"));
      for (const [name, key] of Object.entries(carried))
        writeFileSync(join(cwd, "assets", name), key);
      return { status: 0 };
    });
  const both = { "release-key.pub": keyText, "nightly-key.pub": nightlyKey };
  expect(verify("nightly", { "nightly-key.pub": nightlyKey })).toBe(true);
  expect(() => verify("nightly", {})).toThrow("release key of this checkout");
  expect(() => verify("nightly", both)).toThrow("must not carry the stable key");
  expect(() => verify("stable", both)).toThrow("must not carry the nightly key");
});

// Starting the JDK's jar tool five times can take more than 5 seconds on a busy runner.
test("the key is read out of a real archive", () => {
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, "other"), "");
  const apk = join(root, "app.apk");
  const pack = () => execFileSync("jar", ["cfM", apk, "-C", join(root, "apk"), "assets"]);
  pack();
  expect(verifyApkReleaseKey(apk, "stable", source)).toBe(false);
  writeFileSync(join(source, "release-key.pub"), keyText);
  expect(() => verifyApkReleaseKey(apk, "stable", source)).toThrow("release key of this checkout");
  exportReleaseKey(assets, "stable", source);
  pack();
  expect(verifyApkReleaseKey(apk, "stable", source)).toBe(true);
}, 60_000);

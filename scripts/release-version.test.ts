import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import server from "../apps/server/package.json";
import { appVersion, checkVersion } from "./release-version.ts";

test("the Android app and the bundled server have the same version", () => {
  checkVersion(server.version);
});

test("a release must match the app version without a tag prefix", () => {
  checkVersion("1.0.1", "1.0.1");
  expect(() => checkVersion("2.0.1", "1.0.1")).toThrow(
    "The release is 2.0.1, but the app is 1.0.1.",
  );
  expect(() => checkVersion("v1.0.1", "1.0.1")).toThrow(
    "The release is v1.0.1, but the app is 1.0.1.",
  );
});

test("a bad input cannot write extra lines or unbounded text to the log", () => {
  expect(() => checkVersion("\n" + "a".repeat(64), "1.0.1")).toThrow(
    `The release is ?${"a".repeat(63)}, but the app is 1.0.1.`,
  );
});

test("a malformed repository version cannot become an APK filename", () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-version-"));
  try {
    const path = join(folder, "version.txt");
    for (const value of ["1.2", "1.2.1000", "../1.2.3", "1.2.3-beta"]) {
      writeFileSync(path, value);
      expect(() => appVersion(path)).toThrow("Invalid Android app version.");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

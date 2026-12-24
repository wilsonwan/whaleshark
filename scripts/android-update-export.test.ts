import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { updateExamples } from "./android-update-export.ts";

vi.setConfig({ testTimeout: 30_000 });

test("two exports of one tree write identical files", ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), "android-update-examples-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const [first, second] = ["first", "second"].map((name) => {
    const path = join(folder, name, "update-examples.json");
    execFileSync(process.execPath, ["scripts/android-update-examples.ts", path]);
    return readFileSync(path);
  });
  expect(first.length).toBeGreaterThan(0);
  expect(first.equals(second)).toBe(true);
});

test("no build trusts a key of the examples", () => {
  const { lists, signatures, nightlySignatures } = updateExamples();
  const body = (key: string) => key.split(" ")[1];
  const examples = [...lists, ...signatures, ...nightlySignatures].map(({ key }) => body(key));
  const trusted = ["apps/desktop/release-key.pub", "apps/desktop/nightly-key.pub"]
    .filter((path) => existsSync(path))
    .map((path) => body(readFileSync(path, "utf8")));
  expect(trusted.length).toBeGreaterThan(0);
  for (const key of trusted) expect(examples).not.toContain(key);
});

test("the examples hold good and bad cases that the desktop app tells apart", () => {
  const { lists, signatures } = updateExamples();
  expect(signatures.filter(({ ok }) => ok).map(({ name }) => name)).toEqual([
    "good",
    "no final newline",
    "carriage returns",
    "key without a newline",
  ]);
  expect(lists.filter(({ apk }) => apk).map(({ name }) => name)).toEqual([
    "today's files",
    "extra file first",
    "extra file in the middle",
    "extra file last",
    "reversed",
    "only the APK",
    "without Whaleshark-1.2.3-x86_64.AppImage",
    "without Whaleshark-Setup-1.2.3-x64.exe",
    "without server-release.json",
    "without whaleshark-android-1.2.3.apk.sha256",
    "without whaleshark-guest-way-1.2.3-linux-arm64.gz",
    "without whaleshark-guest-way-1.2.3-linux-x64.gz",
    "without whaleshark-server-1.2.3-linux-arm64.tar.gz",
    "without whaleshark-server-1.2.3-linux-x64.tar.gz",
    "names that differ in case",
    "name of 128 characters",
    "every allowed character",
    "both versions",
    "at the size limit",
  ]);
  expect(lists.filter(({ files, apk }) => files && !apk).map(({ name }) => name)).toEqual([
    "everything but the APK",
    "empty",
    "another version",
    "another version's APK",
  ]);
  const size = (wanted: string) => lists.find(({ name }) => name === wanted)!.sums.length;
  expect(size("at the size limit")).toBe(4096);
  expect(size("over the size limit")).toBe(4097);
});

test("the nightly examples hold what a nightly build accepts and refuses", () => {
  const { nightlySignatures, nightlyVersions, nightlyOrder } = updateExamples();
  expect(nightlySignatures.filter(({ ok }) => ok).map(({ name }) => name)).toEqual([
    "nightly",
    "nightly with carriage returns",
  ]);
  expect(nightlySignatures.some(({ kind, ok }) => kind === "stable" && ok)).toBe(false);
  expect(nightlyVersions.filter(({ nightly }) => nightly)).toEqual([
    { version: "1.2.3-nightly.20261222.1", nightly: true, code: 26122201 },
    { version: "0.0.1-nightly.20261222.99", nightly: true, code: 26122299 },
    { version: "999.999.999-nightly.20991231.1", nightly: true, code: 99123101 },
    { version: "0.0.1-nightly.20240229.1", nightly: true, code: 24022901 },
  ]);
  const newer = (version: string, running: string) =>
    nightlyOrder.find((pair) => pair.version === version && pair.running === running)?.newer;
  expect(newer("0.0.1-nightly.20261222.10", "0.0.1-nightly.20261222.2")).toBe(true);
  expect(newer("0.0.2-nightly.20261201.1", "0.0.1-nightly.20270101.1")).toBe(true);
  expect(newer("0.0.1-nightly.20261222.1", "0.0.1-nightly.20261222.1")).toBe(false);
});

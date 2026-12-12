import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  maxReleaseFileBytes,
  serverReleaseFileName,
  serverReleaseUrl,
} from "../packages/server-release/src/release.ts";
import { prefix } from "../packages/server-release/src/setup.ts";
import { exportSetup, input, readRelease } from "./android-setup-export.ts";

function list(version: string) {
  return {
    version,
    files: {
      "linux-x64": { name: serverReleaseFileName(version, "x64"), size: 1, sha256: "0".repeat(64) },
      "linux-arm64": {
        name: serverReleaseFileName(version, "arm64"),
        size: maxReleaseFileBytes,
        sha256: "f".repeat(64),
      },
    },
  };
}

test("the complete UTF-8 input includes the prefix and final newline within 16 KiB", () => {
  const script = "é" + "a".repeat(16384 - Buffer.byteLength(prefix) - 3);
  expect(input(script)).toBe(prefix + script + "\n");
  expect(() => input(script + "a")).toThrow("16 KiB");
});

test("the generated release follows the file, including removal of the property", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "setup-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "list");
  const generated = () => readFileSync(join(root, "CarriedServerRelease.kt"), "utf8");
  exportSetup(root);
  const empty = generated();
  expect(empty).toContain("ServerRelease? = null");
  expect(empty).not.toContain("ReleaseFile(");
  expect(() => exportSetup(root, file)).toThrow();
  for (const version of ["1.0.0+" + "a".repeat(58), "2.3.4"]) {
    const record = list(version);
    const text = JSON.stringify(record).padEnd(4096);
    writeFileSync(file, text);
    expect(readRelease(file)).toEqual(record);
    exportSetup(root, file);
    for (const arch of ["x64", "arm64"] as const) {
      expect(generated()).toContain(serverReleaseUrl(version, arch));
      expect(generated()).toContain(serverReleaseFileName(version, arch));
    }
    writeFileSync(file, text + " ");
    expect(() => exportSetup(root, file)).toThrow("too large");
  }
  expect(generated()).not.toContain("1.0.0+");
  exportSetup(root);
  expect(generated()).toBe(empty);
});

test("a supplied list must pass both platform checks", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "setup-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "list");
  const record = list("1.2.3");
  const x64 = record.files["linux-x64"];
  const bad = [
    { size: 0 },
    { size: 1.2 },
    { size: maxReleaseFileBytes + 1 },
    { sha256: "F".repeat(64) },
    { sha256: "a".repeat(63) },
    { sha256: "a".repeat(65) },
    { name: record.files["linux-arm64"].name },
  ];
  for (const value of [
    null,
    {},
    list("1.0.0+" + "x".repeat(59)),
    list("1.0.0'"),
    list("1.0.0 "),
    ...bad.map((change) => ({
      ...record,
      files: { ...record.files, "linux-x64": { ...x64, ...change } },
    })),
  ]) {
    writeFileSync(file, JSON.stringify(value));
    expect(() => exportSetup(root, file)).toThrow();
  }
  writeFileSync(file, "{");
  expect(() => exportSetup(root, file)).toThrow("JSON");
});

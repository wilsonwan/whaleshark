import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  maxReleaseFileBytes,
  serverReleaseFileName,
  serverReleaseUrl,
} from "../packages/server-release/src/release.ts";
import { prefix, probeScript } from "../packages/server-release/src/setup.ts";
import { unitName } from "../apps/server/src/unit.ts";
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

test.skipIf(process.platform !== "linux")(
  "the probe says whether the server's own service is set up for the user",
  ({ onTestFinished }) => {
    const home = mkdtempSync(join(tmpdir(), "setup-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const env = { HOME: home, PATH: process.env.PATH };
    const probe = (more = {}) =>
      execFileSync("sh", { input: input(probeScript), env: { ...env, ...more }, encoding: "utf8" });
    expect(probe()).toContain("\nservice=no\n");
    const units = join(home, ".config/systemd/user");
    mkdirSync(units, { recursive: true });
    writeFileSync(join(units, unitName), "");
    expect(probe()).toContain("\nservice=yes\n");
    expect(probe({ XDG_CONFIG_HOME: join(home, "other") })).toContain("\nservice=no\n");
  },
);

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
      const { size, sha256 } = record.files[`linux-${arch}`];
      expect(generated()).toContain(`, ${size}, "${sha256}"`);
    }
    writeFileSync(file, text + " ");
    expect(() => exportSetup(root, file)).toThrow("too large");
  }
  expect(generated).toThrow();
  writeFileSync(file, JSON.stringify(list("2.3.4")));
  exportSetup(root, file, "2.3.4");
  expect(generated()).not.toContain("1.0.0+");
  expect(() => exportSetup(root, file, "2.3.5")).toThrow(/version/);
  expect(generated).toThrow();
  exportSetup(root, file, "2.3.4");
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

test("a nightly build carries its own nightly's server archive and checksums", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "setup-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "list");
  const nightly = "0.0.1-nightly.20261222.1";
  writeFileSync(file, JSON.stringify(list(nightly)));
  exportSetup(root, file, nightly);
  const generated = readFileSync(join(root, "CarriedServerRelease.kt"), "utf8");
  for (const arch of ["x64", "arm64"] as const) {
    const url = serverReleaseUrl(nightly, arch);
    expect(url).toBe(
      `https://github.com/wilsonwan/whaleshark/releases/download/v${nightly}/whaleshark-server-${nightly}-linux-${arch}.tar.gz`,
    );
    expect(generated).toContain(url);
  }
  expect(() => exportSetup(root, file, "0.0.1")).toThrow(/version/);
  expect(() => exportSetup(root, file, "0.0.1-nightly.20261222.2")).toThrow(/version/);
});

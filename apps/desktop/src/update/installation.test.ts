import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { testSignature } from "../../../../scripts/test-release-signature";
import { installation, linuxImage, linuxPath, windowsInstalled } from "./installation";

let root: string;
let path: string;
const uid = process.getuid!();
const version = "1.2.3";
const key = testSignature(Buffer.alloc(0)).keyText;
const local = "C:\\Users\\standin\\AppData\\Local";
const exe = "\\Programs\\Whaleshark\\Whaleshark.exe";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "copy-"));
  path = join(root, "example.AppImage");
  writeFileSync(path, "before", { mode: 0o700 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("requires the packaged default x64 release, matching list, mounted image and one carried SSH key", () => {
  const copy = {
    packaged: true,
    smoke: false,
    instance: "default",
    arch: "x64",
    os: "linux",
    version,
    carried: { version },
    resources: root,
    executable: "/mount/whaleshark",
    env: { APPIMAGE: path, APPDIR: "/mount" },
  };
  const read = (change: Partial<typeof copy> = {}) =>
    installation({ ...copy, ...change }, () => true);
  expect(read()).toBeUndefined();
  for (const text of ["invalid", key + key, key.padEnd(1025), "\ufeff" + key]) {
    writeFileSync(join(root, "release-key.pub"), text);
    expect(read()).toBeUndefined();
  }
  writeFileSync(join(root, "release-key.pub"), key);
  expect(read()).toMatchObject({ platform: "linux", key, version });
  for (const change of [
    { packaged: false },
    { smoke: true },
    { instance: "other" },
    { arch: "arm64" },
    { os: "darwin" },
    { version: "1.2.3+test", carried: { version: "1.2.3+test" } },
    { carried: undefined },
    { carried: { version: "1.2.2" } },
    { env: { APPIMAGE: "", APPDIR: "" } },
    { env: { APPIMAGE: path, APPDIR: "" } },
  ])
    expect(read(change)).toBeUndefined();
  expect(installation(copy)).toBeUndefined();
  expect(
    installation(
      { ...copy, os: "win32", env: { LOCALAPPDATA: local }, executable: local + exe },
      undefined,
      () => true,
    ),
  ).toEqual({ platform: "windows", key, version });
});

test("rejects other owners, extra writers, read-only folders, links and unsafe Linux paths", () => {
  expect(linuxImage(path, uid).path).toBe(path);
  expect(() => linuxImage(path, uid + 1)).toThrow();
  for (const mode of [0o600, 0o720, 0o702]) {
    chmodSync(path, mode);
    expect(() => linuxImage(path, uid)).toThrow();
  }
  chmodSync(path, 0o700);
  for (const mode of [0o500, 0o720, 0o702]) {
    chmodSync(root, mode);
    expect(() => linuxImage(path, uid)).toThrow();
  }
  chmodSync(root, 0o700);
  expect(linuxPath("/" + "é".repeat(2047) + "a")).toHaveLength(2049);
  for (const bad of [
    "relative",
    "/file\n",
    "/file\u007f",
    "/" + "é".repeat(2048),
    root,
    join(root, "missing"),
  ])
    expect(() => linuxImage(bad, uid)).toThrow();
  expect(() => linuxPath("/" + "é".repeat(2048))).toThrow();
  const dir = join(root, "dir");
  mkdirSync(dir);
  renameSync(path, join(dir, "file"));
  symlinkSync(join(dir, "file"), path);
  symlinkSync(dir, join(root, "linked"));
  for (const bad of [path, join(root, "linked", "file")])
    expect(() => linuxImage(bad, uid)).toThrow();
});

test("Windows requires the canonical per-user executable and bounds UTF-16 paths", () => {
  const yes = () => true;
  expect(windowsInstalled(local + exe, local, yes)).toBe(true);
  expect(windowsInstalled(local + exe, local, () => false)).toBe(false);
  for (const bad of [
    local + exe + ".link",
    local + "\\win-unpacked\\Whaleshark.exe",
    "D:" + local.slice(2) + exe,
    local + "\\.." + exe,
  ])
    expect(windowsInstalled(bad, local, yes)).toBe(false);
  const largest = local.padEnd(32767 - exe.length, "a");
  expect(windowsInstalled(largest + exe, largest, yes)).toBe(true);
  expect(windowsInstalled(largest + "a" + exe, largest + "a", yes)).toBe(false);
  expect(windowsInstalled("relative" + exe, "relative", yes)).toBe(false);
});

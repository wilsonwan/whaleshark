import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { parseServerRelease } from "../apps/server/src/bundle/release.ts";
import { parseReleaseArgs, writeServerRelease } from "./server-release.ts";

let root: string;
let x64: string;
let arm64: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-sr-"));
  x64 = join(root, "x64");
  arm64 = join(root, "arm64");
  mkdirSync(x64);
  mkdirSync(arm64);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const x64Name = "whaleshark-server-0.0.1+abc-linux-x64.tar.gz";
const arm64Name = "whaleshark-server-0.0.1+abc-linux-arm64.tar.gz";

test("the command line names one or more folders", () => {
  expect(parseReleaseArgs(["a", "b"])).toEqual(["a", "b"]);
  expect(parseReleaseArgs([])).toBe("Name at least one folder");
  expect(parseReleaseArgs(["--other"])).toContain("--other");
});

test("the list of the two release files is written into the first folder", () => {
  writeFileSync(join(x64, x64Name), "the x64 file");
  writeFileSync(join(arm64, arm64Name), "the arm64 file!");
  const { path, release } = writeServerRelease([x64, arm64]);
  expect(path).toBe(join(x64, "server-release.json"));
  expect(release).toEqual({
    version: "0.0.1+abc",
    files: {
      "linux-x64": { name: x64Name, size: 12, sha256: sha("the x64 file") },
      "linux-arm64": { name: arm64Name, size: 15, sha256: sha("the arm64 file!") },
    },
  });
  expect(parseServerRelease(readFileSync(path, "utf8"))).toEqual(release);
  expect(readdirSync(x64).sort()).toEqual(["server-release.json", x64Name]);
  expect(readdirSync(arm64)).toEqual([arm64Name]);
});

test("both files may sit in one folder, and a list written before is replaced", () => {
  writeFileSync(join(x64, x64Name), "x");
  writeFileSync(join(x64, arm64Name), "y");
  writeFileSync(join(x64, "server-release.json"), "old");
  writeFileSync(join(x64, "server-release.json.partial"), "left over");
  writeServerRelease([x64]);
  expect(readdirSync(x64).sort()).toEqual(["server-release.json", arm64Name, x64Name]);
  expect(parseServerRelease(readFileSync(join(x64, "server-release.json"), "utf8")).version).toBe(
    "0.0.1+abc",
  );
});

test.each([
  ["different versions", "whaleshark-server-0.0.2+abc-linux-arm64.tar.gz", "different versions"],
  ["no arm64 file", "other.tar.gz", "There is no release file for linux-arm64"],
])("%s are refused, and nothing is written", (_, armName, message) => {
  writeFileSync(join(x64, x64Name), "x");
  writeFileSync(join(arm64, armName), "y");
  expect(() => writeServerRelease([x64, arm64])).toThrow(message);
  expect(readdirSync(x64)).toEqual([x64Name]);
});

test("two files for one CPU are refused", () => {
  writeFileSync(join(x64, x64Name), "x");
  writeFileSync(join(arm64, arm64Name), "y");
  writeFileSync(join(arm64, "whaleshark-server-0.0.1-linux-x64.tar.gz"), "z");
  expect(() => writeServerRelease([x64, arm64])).toThrow("two release files for linux-x64");
  expect(readdirSync(x64)).toEqual([x64Name]);
});

test("a version that is not one is refused", () => {
  writeFileSync(join(x64, "whaleshark-server-1.2-linux-x64.tar.gz"), "x");
  expect(() => writeServerRelease([x64])).toThrow("is not a version");
});

test("a link in place of a release file is refused", () => {
  writeFileSync(join(x64, x64Name), "x");
  writeFileSync(join(root, "elsewhere"), "y");
  symlinkSync(join(root, "elsewhere"), join(arm64, arm64Name));
  expect(() => writeServerRelease([x64, arm64])).toThrow("ELOOP");
  expect(readdirSync(x64)).toEqual([x64Name]);
});

test("a folder in place of a release file is refused", () => {
  writeFileSync(join(x64, x64Name), "x");
  mkdirSync(join(arm64, arm64Name));
  expect(() => writeServerRelease([x64, arm64])).toThrow(`${arm64Name} is not a regular file`);
});

test("an empty release file is refused by the list's own check", () => {
  writeFileSync(join(x64, x64Name), "");
  writeFileSync(join(arm64, arm64Name), "y");
  expect(() => writeServerRelease([x64, arm64])).toThrow("not a whole number of bytes from 1");
  expect(readdirSync(x64)).toEqual([x64Name]);
});

test("a release file over 160 MiB is refused before it is read", () => {
  mkdirSync("/var/tmp/ws-r80", { recursive: true });
  const large = mkdtempSync("/var/tmp/ws-r80/sr-");
  try {
    writeFileSync(join(large, x64Name), "x");
    writeFileSync(join(large, arm64Name), "");
    truncateSync(join(large, arm64Name), 160 * 1024 * 1024 + 1);
    expect(() => writeServerRelease([large])).toThrow(
      `${arm64Name} has 167772161 bytes, over the limit of 167772160`,
    );
  } finally {
    rmSync(large, { recursive: true, force: true });
  }
});

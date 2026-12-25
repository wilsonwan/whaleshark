import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  ownBuildText,
  releasedWay,
  wayListName,
  waySource,
  type Get,
  type WayList,
} from "./source.ts";

const program = Buffer.from("a program that lets guests in");
const packed = gzipSync(program);
const contents = (bytes: Buffer) => ({
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});
const list: WayList = {
  version: "1.2.3",
  name: "whaleshark-guest-way-1.2.3-linux-x64.gz",
  ...contents(packed),
  program: contents(program),
};
const signal = new AbortController().signal;

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "way-source-"));
  folder = join(root, "guest-way");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const gives =
  (bytes: Buffer, status = 200): Get =>
  async () =>
    new Response(new Uint8Array(bytes), { status });

test("the program comes from the release of this server and is kept for the user alone", async () => {
  const asked: string[] = [];
  const source = releasedWay(folder, list, (url, given) => {
    asked.push(url);
    return gives(packed)(url, given);
  });
  expect(source.path()).toBeUndefined();
  const path = await source.fetch(signal);
  expect(asked).toEqual([
    "https://github.com/wilsonwan/whaleshark/releases/download/v1.2.3/whaleshark-guest-way-1.2.3-linux-x64.gz",
  ]);
  expect(readFileSync(path)).toEqual(program);
  expect(statSync(path).mode & 0o777).toBe(0o500);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(source.path()).toBe(path);
  chmodSync(path, 0o700);
  writeFileSync(path, "another program");
  expect(source.path()).toBeUndefined();
  rmSync(path);
  mkdirSync(path);
  expect(source.path()).toBeUndefined();
});

test.each<[string, Get]>([
  ["another file", gives(gzipSync("another program, of another length"))],
  ["a changed file", gives(Buffer.from(packed).fill(0, 12, 13))],
  ["a longer file", gives(Buffer.concat([packed, Buffer.from("x")]))],
  ["half a file", gives(packed.subarray(0, 10))],
  ["an error", gives(packed, 404)],
  ["nothing", () => Promise.reject(new Error("offline"))],
])("%s is not kept", async (_, get) => {
  const source = releasedWay(folder, list, get);
  await expect(source.fetch(signal)).rejects.toThrow();
  expect(source.path()).toBeUndefined();
});

test("a file that unpacks to something else is not kept", async () => {
  const other = gzipSync("x".repeat(program.length));
  const source = releasedWay(folder, { ...list, ...contents(other) }, gives(other));
  await expect(source.fetch(signal)).rejects.toThrow("not the right one");
  const bomb = gzipSync(Buffer.alloc(1024 * 1024));
  const large = releasedWay(folder, { ...list, ...contents(bomb) }, gives(bomb));
  await expect(large.fetch(signal)).rejects.toThrow();
});

test("the program of another version is removed, and the key beside it stays", async () => {
  mkdirSync(join(folder, "own"), { recursive: true });
  writeFileSync(join(folder, "program-of-before"), "old");
  await releasedWay(folder, list, gives(packed)).fetch(signal);
  expect(readdirSync(folder).sort()).toEqual(["own", `program-${list.program.sha256}`]);
});

test("a bundle names its program beside lib, and one without it says so", () => {
  mkdirSync(join(root, "lib"));
  const main = pathToFileURL(join(root, "lib", "main-abc.js")).href;
  expect(waySource(folder, main).problem()).toBe(ownBuildText);
  writeFileSync(join(root, wayListName), JSON.stringify(list));
  expect(waySource(folder, main).problem()).toBeUndefined();
  writeFileSync(join(root, wayListName), JSON.stringify({ ...list, name: "../other.gz" }));
  expect(() => waySource(folder, main)).toThrow();
});

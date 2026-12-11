import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { maxJsonFileBytes, readJsonFile, writeJsonFile } from "./json-file.ts";

let folder: string;
let umask: number;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-json-"));
  umask = process.umask(0);
});

afterEach(() => {
  process.umask(umask);
  rmSync(folder, { recursive: true, force: true });
});

test("a file that does not exist reads as undefined", () => {
  expect(readJsonFile(join(folder, "none.json"))).toBeUndefined();
});

test("a value written reads back, and the file has mode 0600 and the folders 0700", () => {
  const path = join(folder, "a", "b", "settings.json");
  writeJsonFile(path, { model: "x", list: [1, 2] });
  expect(readJsonFile(path)).toEqual({ model: "x", list: [1, 2] });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(folder, "a")).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder, "a", "b")).mode & 0o777).toBe(0o700);
});

test("the mode is 0600 whatever the umask, also over an old file with another mode", () => {
  const path = join(folder, "settings.json");
  writeFileSync(path, "{}");
  chmodSync(path, 0o644);
  writeFileSync(`${path}.new`, "left over");
  chmodSync(`${path}.new`, 0o666);
  process.umask(0o277);
  writeJsonFile(path, { a: 1 });
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("a write is a new file renamed over the old one, so none is left beside it", () => {
  const path = join(folder, "settings.json");
  writeJsonFile(path, { n: 1 });
  writeJsonFile(path, { n: 2 });
  expect(readdirSync(folder)).toEqual(["settings.json"]);
  expect(readJsonFile(path)).toEqual({ n: 2 });
});

test("a write that fails, here on a rename over a folder, leaves no new file", () => {
  const path = join(folder, "settings.json");
  mkdirSync(path);
  expect(() => writeJsonFile(path, { n: 1 })).toThrow();
  expect(readdirSync(folder)).toEqual(["settings.json"]);
});

test("a file that is not JSON throws an error that says so", () => {
  const path = join(folder, "bad.json");
  writeFileSync(path, "{ not json");
  expect(() => readJsonFile(path)).toThrow(/bad\.json is not valid JSON/);
});

test("a file that cannot be read throws an error that says so", () => {
  expect(() => readJsonFile(folder)).toThrow(/Cannot read .*:/);
});

test("a file of 1 MiB is read, and a file of one byte more is not", () => {
  const path = join(folder, "big.json");
  const json = (bytes: number) => `"${"a".repeat(bytes - 2)}"`;
  writeFileSync(path, json(1024 * 1024));
  expect(readJsonFile(path)).toHaveLength(1024 * 1024 - 2);
  writeFileSync(path, json(1024 * 1024 + 1));
  expect(() => readJsonFile(path)).toThrow(/larger than/);
  expect(maxJsonFileBytes).toBe(1024 * 1024);
});

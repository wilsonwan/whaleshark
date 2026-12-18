import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { readJsonFile } from "./json-file.ts";
import { ModelFiles, hashFile } from "./model-files.ts";
import { randomContent, testFile } from "./test-downloads.ts";

let data: string;
let logs: string[];
let umask: number;
const content = randomContent(4096);
const file = testFile("one", content);
const other = testFile("two", randomContent(2048));

function files(list = [file, other]) {
  return new ModelFiles({ dataDir: data, files: list, log: (line) => logs.push(line) });
}

function place(models: ModelFiles, target = file, bytes = content) {
  models.prepare();
  writeFileSync(models.path(target), bytes);
  utimesSync(models.path(target), 1_700_000_000, 1_700_000_000);
}

function checkedPath(models: ModelFiles) {
  return join(models.directory, "checked.json");
}

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "ws-models-"));
  logs = [];
  umask = process.umask(0);
});

afterEach(() => {
  process.umask(umask);
  rmSync(data, { recursive: true, force: true });
});

test("nothing is written until the first write, and the folders then have mode 0700", () => {
  const models = files();
  expect(existsSync(join(data, "dictation"))).toBe(false);
  expect(models.isPresent(file)).toBe(false);
  models.prepare();
  expect(statSync(join(data, "dictation")).mode & 0o777).toBe(0o700);
  expect(statSync(models.directory).mode & 0o777).toBe(0o700);
});

test("a file is present when it is a regular file of the right size, which is not hashed", () => {
  const models = files();
  place(models, file, randomContent(content.length));
  expect(models.isPresent(file)).toBe(true);
  writeFileSync(models.path(file), content.subarray(1));
  expect(models.isPresent(file)).toBe(false);
  rmSync(models.path(file));
  mkdirSync(models.path(file));
  expect(models.isPresent(file)).toBe(false);
});

test("a good file verifies, is recorded in a file of mode 0600, and a bad one is deleted and logged", async () => {
  const models = files();
  place(models);
  expect(await models.verify(file)).toBe(true);
  expect(statSync(checkedPath(models)).mode & 0o777).toBe(0o600);
  const stats = statSync(models.path(file));
  expect(readJsonFile(checkedPath(models))).toEqual({
    [file.file]: { size: stats.size, mtimeMs: stats.mtimeMs },
  });

  const flipped = Buffer.from(content);
  flipped[0] ^= 1;
  place(models, other, flipped);
  expect(await models.verify({ ...other, bytes: flipped.length })).toBe(false);
  expect(existsSync(models.path(other))).toBe(false);
  expect(logs).toEqual([expect.stringContaining(other.file)]);
});

test("a file whose size changed is checked again, and deleted on a mismatch", async () => {
  const models = files();
  place(models);
  expect(await models.verify(file)).toBe(true);
  writeFileSync(models.path(file), content.subarray(0, 100));
  expect(await models.verify(file)).toBe(false);
  expect(existsSync(models.path(file))).toBe(false);
  expect(readJsonFile(checkedPath(models))).toEqual({});
  expect(logs).toEqual([expect.stringContaining("100 bytes")]);
});

test("a file whose modification time changed is hashed again, and deleted on a mismatch", async () => {
  const models = files();
  place(models);
  expect(await models.verify(file)).toBe(true);
  const flipped = Buffer.from(content);
  flipped[10] ^= 1;
  writeFileSync(models.path(file), flipped);
  utimesSync(models.path(file), 1_700_000_100, 1_700_000_100);
  expect(await models.verify(file)).toBe(false);
  expect(existsSync(models.path(file))).toBe(false);
});

test("a file whose recorded size and time match is not hashed again", async () => {
  const models = files();
  place(models);
  expect(await models.verify(file)).toBe(true);
  const flipped = Buffer.from(content);
  flipped[10] ^= 1;
  writeFileSync(models.path(file), flipped);
  utimesSync(models.path(file), 1_700_000_000, 1_700_000_000);
  expect(await models.verify(file)).toBe(true);
  expect(await files().verify(file)).toBe(true);
  expect(await hashFile(models.path(file))).not.toBe(file.sha256);
});

test("a folder or a link of the right size is not a file: it does not verify and is left alone", async () => {
  const models = files();
  models.prepare();
  mkdirSync(models.path(file));
  expect(await models.verify(file)).toBe(false);
  expect(statSync(models.path(file)).isDirectory()).toBe(true);
  rmSync(models.path(file), { recursive: true });
  const target = join(data, "target");
  writeFileSync(target, content);
  symlinkSync(target, models.path(file));
  expect(models.isPresent(file)).toBe(false);
  expect(await models.verify(file)).toBe(false);
  expect(lstatSync(models.path(file)).isSymbolicLink()).toBe(true);
  expect(logs).toEqual([]);
});

test("a missing file does not verify, and a record of it is dropped", async () => {
  const models = files();
  place(models);
  models.record(file);
  rmSync(models.path(file));
  expect(await models.verify(file)).toBe(false);
  expect(readJsonFile(checkedPath(models))).toEqual({});
});

test("remove deletes the file and its record, and a missing file is fine", () => {
  const models = files();
  place(models);
  models.record(file);
  models.remove(file);
  expect(existsSync(models.path(file))).toBe(false);
  expect(readJsonFile(checkedPath(models))).toEqual({});
  expect(() => models.remove(file)).not.toThrow();
});

test("entries it did not create are left alone, and the record holds only files of the list", async () => {
  const models = files([file]);
  place(models);
  writeFileSync(join(models.directory, "mine.txt"), "keep");
  writeFileSync(join(models.directory, `${other.file}.part`), "keep");
  place(models, other, randomContent(other.bytes));
  writeFileSync(
    checkedPath(models),
    JSON.stringify({
      stranger: { size: 1, mtimeMs: 1 },
      [other.file]: { size: 1, mtimeMs: 1 },
      [file.file]: { size: file.bytes, mtimeMs: 0 },
    }),
  );
  expect(await models.verify(file)).toBe(true);
  models.record(other);
  models.remove(file);
  expect(readJsonFile(checkedPath(models))).toEqual({});
  expect(readFileSync(join(models.directory, "mine.txt"), "utf8")).toBe("keep");
  expect(existsSync(`${models.path(other)}.part`)).toBe(true);
  expect(existsSync(models.path(other))).toBe(true);
});

test("a record that cannot be read is ignored with one log line, and replaced", async () => {
  const models = files();
  place(models);
  writeFileSync(checkedPath(models), "{ not json");
  expect(await models.verify(file)).toBe(true);
  expect(await files().verify(file)).toBe(true);
  expect(logs).toHaveLength(1);
  expect(readJsonFile(checkedPath(models))).toEqual({
    [file.file]: expect.objectContaining({ size: file.bytes }),
  });
});

test("hashing gives the SHA-256 of a file, and stops when the signal aborts", async () => {
  const models = files();
  place(models);
  expect(await hashFile(models.path(file))).toBe(file.sha256);
  const controller = new AbortController();
  controller.abort();
  await expect(hashFile(models.path(file), controller.signal)).rejects.toThrow();
});

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { UpdateStore } from "./store";

vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, fsyncSync: vi.fn(fs.fsyncSync) };
});

let root: string;
let store: UpdateStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "store-"));
  store = new UpdateStore(join(root, "profile"));
  store.save({ automatic: true });
});
afterEach(() => {
  vi.resetAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test("a write of 16 KiB succeeds and one more byte leaves it intact", () => {
  const attempt = {
    version: "1.2.3",
    digest: "0".repeat(64),
    name: ".whaleshark-" + randomUUID() + ".part",
    original: "1:2:3",
    directory: "2:3:4",
    file: "3:4:5",
    pending: false,
  };
  const extra = 16384 - Buffer.byteLength(JSON.stringify({ automatic: true, attempt }));
  attempt.file += "0".repeat(extra);
  store.save({ attempt });
  expect(lstatSync(store.path).size).toBe(16384);
  expect(() => store.save({ automatic: false })).toThrow();
  expect(store.read()).toEqual({ automatic: true, attempt });
});

test("settings are private and never overwrite an existing temporary name", () => {
  expect(lstatSync(store.folder).mode & 0o777).toBe(0o700);
  expect(lstatSync(store.path).mode & 0o777).toBe(0o600);
  const uuid = randomUUID();
  const temp = store.path + "." + uuid;
  writeFileSync(temp, "unrelated");
  vi.mocked(randomUUID).mockReturnValueOnce(uuid);
  expect(() => store.save({ automatic: false })).toThrow();
  expect(readFileSync(temp, "utf8")).toBe("unrelated");
  expect(store.read().automatic).toBe(true);
});

test("a failed flush removes the temporary file and keeps the last saved settings", () => {
  const previous = readFileSync(store.path);
  vi.mocked(fsyncSync).mockImplementationOnce(() => {
    throw Error("flush");
  });
  expect(() => store.save({ automatic: false })).toThrow("flush");
  expect(readdirSync(store.folder)).toEqual(["update.json"]);
  expect(readFileSync(store.path)).toEqual(previous);
});

test.each([
  ['{"automatic":false,"started":1', false],
  ['{"automatic" : false, "attempt": {}}', false],
  ['{"automatic":true,"started":-1}', true],
  ["\0\0\0\0", true],
  ["", true],
])("a damaged file %j is put aside whole, and the choice in it stays", (text, automatic) => {
  writeFileSync(store.path, text);
  expect(() => store.read()).toThrow();
  expect(store.start()).toEqual({ automatic });
  expect(store.read()).toEqual({ automatic });
  expect(readFileSync(store.path + ".damaged", "utf8")).toBe(text);
  expect(store.start()).toEqual({ automatic });
});

test("a damaged file stays where it is when no new one can be written", () => {
  writeFileSync(store.path, '{"automatic":false');
  vi.mocked(fsyncSync).mockImplementationOnce(() => {
    throw Error("flush");
  });
  expect(() => store.start()).toThrow("flush");
  expect(readdirSync(store.folder)).toEqual(["update.json"]);
  expect(readFileSync(store.path, "utf8")).toBe('{"automatic":false');
});

test("a file that cannot be opened is left alone", () => {
  writeFileSync(store.path, '{"automatic":false}');
  chmodSync(store.path, 0o200);
  expect(() => store.start()).toThrow("EACCES");
  expect(readdirSync(store.folder)).toEqual(["update.json"]);
});

test("only a bounded Windows attempt with a newer release and matching identity fields can be read", () => {
  const windows = {
    source: "1.0.0",
    version: "2.0.0",
    token: randomUUID(),
    root: "1:2:3",
    folder: "2:3:4",
    installer: "3:4:5",
    inventory: "a".repeat(64),
  };
  store.save({ windows });
  expect(store.read().windows).toEqual(windows);
  for (const change of [
    { version: "1.0.0" },
    { source: "../other" },
    { token: "../stage" },
    { root: 1 },
    { folder: "other" },
    { installer: undefined },
    { inventory: "a".repeat(65) },
    { extra: true },
    { folder: undefined, installer: undefined },
  ]) {
    writeFileSync(
      store.path,
      JSON.stringify({ automatic: true, windows: { ...windows, ...change } }),
    );
    expect(() => store.read()).toThrow();
  }
});

test("a Windows attempt stays within one kind of release", () => {
  const windows = {
    source: "0.0.1-nightly.20261221.1",
    version: "0.0.1-nightly.20261222.1",
    token: randomUUID(),
    root: "1:2:3",
  };
  store.save({ windows, installed: windows.source });
  expect(store.read()).toMatchObject({ windows, installed: windows.source });
  for (const change of [
    { source: "0.0.1" },
    { version: "0.0.2" },
    { version: "0.0.1-nightly.20261220.1" },
  ]) {
    writeFileSync(
      store.path,
      JSON.stringify({ automatic: true, windows: { ...windows, ...change } }),
    );
    expect(() => store.read()).toThrow();
  }
});

import {
  chmodSync,
  closeSync,
  constants,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { preparePrivateFolder } from "./backup.ts";
import { CloudAccess } from "./dictation/cloud-access.ts";
import { writeJsonFile } from "./dictation/json-file.ts";
import { Secrets } from "./mcp/secrets.ts";
import { lockCommitIndex } from "./git-commit-index.ts";
import { prepareWorktreeFolders } from "./worktrees.ts";
import { RawLog } from "./raw-log.ts";
import { PendingStops } from "./pending-stops.ts";
import {
  fileMode,
  folderMode,
  openPrivateSync,
  openPrivate,
  withPrivateFiles,
} from "./private-files.ts";
import { eventsFile, openFile, RecordFiles } from "./record/files.ts";
import { createPartial, finishPartial, writeBytes } from "./stored-files.ts";
import { prepareDataDir } from "./data-dir.ts";

let root: string;
let path: string;
const identity = { kind: "windows", sid: "S-1-5-21-1001" } as const;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "private-"));
  path = join(root, "data");
  mkdirSync(path);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test.each(["linux", "darwin"] as const)(
  "%s keeps ownership checks and tightens existing files and folders",
  async (platform) => {
    const uid = process.getuid!();
    const verified = await prepareDataDir(path, {
      platform,
      getuid: () => uid,
      windows: { read: async () => "", create: async () => {}, realpath: (value) => value },
    });
    await withPrivateFiles(verified, async () => {
      const folder = join(path, "record");
      mkdirSync(folder);
      chmodSync(folder, 0o777);
      expect(() => preparePrivateFolder(folder, uid + 1, "record")).toThrow(/belongs to/);
      const file = join(folder, eventsFile);
      writeFileSync(file, "old");
      chmodSync(file, 0o666);
      const record = new RecordFiles(path, uid);
      try {
        await record.append(eventsFile, "new");
        expect(statSync(folder).mode & 0o777).toBe(0o700);
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(readFileSync(file, "utf8")).toBe("oldnew");
      } finally {
        await record.close();
      }
    });
  },
);

test("Windows inherits only inside the verified folder, including asynchronous and replacement writes", async () => {
  await withPrivateFiles({ path, identity }, async () => {
    const folder = join(path, "record");
    mkdirSync(folder);
    const events = join(folder, eventsFile);
    writeFileSync(events, "one");
    chmodSync(events, 0o664);
    chmodSync(folder, 0o755);
    expect(fileMode(events)).toBeUndefined();
    expect(folderMode(folder)).toBeUndefined();
    const record = new RecordFiles(path, identity);
    try {
      await record.append(eventsFile, "two");
      record.appendNow(eventsFile, "three");
      await record.replace(openFile, { id: 1 });
      expect(record.read(openFile)).toEqual({ id: 1 });
      record.replaceNow(openFile, {});
      expect(record.read(openFile)).toEqual({});
      expect(readFileSync(events, "utf8")).toBe("onetwothree");
      expect(statSync(events).mode & 0o777).toBe(0o664);
      expect(statSync(folder).mode & 0o777).toBe(0o755);
    } finally {
      await record.close();
    }
    const raw = new RawLog({ dataDir: path, uid: undefined, log: () => {} });
    raw.write("session", "hello");
    raw.close();
    expect(readFileSync(join(path, "logs", "agents.log"), "utf8")).toContain("session hello");
    const settings = join(path, "settings.json");
    writeJsonFile(settings, { value: "first" });
    writeJsonFile(settings, { value: "second" });
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ value: "second" });
    const partial = join(path, "session.part");
    const fd = createPartial(partial);
    writeBytes(fd, Buffer.from("new"));
    const file = join(path, "session");
    finishPartial(fd, 3, partial, file);
    expect(readFileSync(file, "utf8")).toBe("new");
    const stops = new PendingStops(join(path, "pending-stops"), () => {});
    stops.load(2);
    expect(stops.save(["stop"])).toBe(true);
    expect(stops.load(2)).toEqual(new Set(["stop"]));
    stops.clear();
    expect(stops.load(2).size).toBe(0);
  });
  expect(fileMode(path)).toBe(0o600);
});

test("Windows refuses escapes, hard links and linked parents before opening or replacing files", async () => {
  const outside = join(root, "data-other");
  mkdirSync(outside);
  const target = join(outside, "target");
  writeFileSync(target, "keep");
  const linked = join(path, "linked");
  symlinkSync(outside, linked);
  const hard = join(path, "hard");
  linkSync(target, hard);
  const soft = join(path, "soft");
  symlinkSync(target, soft);
  await withPrivateFiles({ path, identity }, async () => {
    for (const file of [target, join(linked, "target"), soft, hard]) {
      const flags = constants.O_WRONLY | constants.O_TRUNC;
      expect(() => closeSync(openPrivateSync(file, flags))).toThrow();
      await expect(openPrivate(file, flags)).rejects.toThrow();
      expect(() => writeJsonFile(file, {})).toThrow();
    }
    expect(() => preparePrivateFolder(linked, undefined, "linked")).toThrow();
    expect(readFileSync(target, "utf8")).toBe("keep");
  });
});

test("Windows cannot read, change or prune descriptor-based credentials", () => {
  withPrivateFiles({ path, identity }, () => {
    const id = "12345678-1234-1234-1234-123456789012";
    const folder = join(path, "mcp", "secrets", id);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "env-key");
    writeFileSync(file, "keep");
    const secrets = new Secrets(path, undefined);
    expect(secrets.value(id, "env", "key")).toBeUndefined();
    expect(() => secrets.set(id, "env", "key", null)).toThrow();
    secrets.prune(new Map());
    secrets.retain(new Map(), () => true);
    expect(readFileSync(file, "utf8")).toBe("keep");
    const keys = join(path, "keys");
    mkdirSync(keys);
    const key = join(keys, "title-api");
    writeFileSync(key, "keep");
    const cloud = new CloudAccess(path, "title API", () => {});
    expect(cloud.readKey("title-api")).toBeUndefined();
    expect(() => cloud.removeKey("title-api")).toThrow();
    expect(readFileSync(key, "utf8")).toBe("keep");
  });
});

test("Windows keeps the commit index in the repository and its recovery record in the data folder", async () => {
  const gitDir = join(root, ".git");
  mkdirSync(gitDir);
  await withPrivateFiles({ path, identity }, async () => {
    const lock = await lockCommitIndex(path, gitDir);
    expect(lock).toBeDefined();
    try {
      expect(readdirSync(path)).toEqual([expect.stringMatching(/^commit-index-/)]);
      expect(statSync(join(gitDir, "index.lock")).isFile()).toBe(true);
      expect(() => fileMode(lock!.temporary)).toThrow();
      expect(await lockCommitIndex(path, gitDir)).toBeUndefined();
    } finally {
      await lock?.release();
    }
    expect(readdirSync(path)).toEqual([]);
    expect(readdirSync(gitDir)).toEqual([]);
  });
});

test("Windows can prepare a chosen worktree folder without treating it as private storage", async () => {
  const base = join(root, "chosen");
  const folder = join(base, "repo");
  await withPrivateFiles({ path, identity }, async () => {
    await prepareWorktreeFolders({ base, folder });
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(() => folderMode(folder)).toThrow();
  });
});

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { CloudAccess } from "./cloud-access.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    fstatSync: vi.fn(fs.fstatSync),
    readSync: vi.fn(fs.readSync),
    renameSync: vi.fn(fs.renameSync),
  };
});

const system = await vi.importActual<typeof import("node:fs")>("node:fs");

function afterStat(change: (stats: Stats) => void): void {
  vi.mocked(fstatSync).mockImplementation((fd) => {
    const stats = system.fstatSync(fd);
    change(stats);
    return stats;
  });
}

let root: string;
let folder: string;
let keys: string;
let path: string;
let consent: string;
let access: CloudAccess;
let logs: string[];
let mask: number;
const at = "2026-12-12T02:45:00.000Z";
const address = "http://127.0.0.1:8080/v1";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-cloud-"));
  folder = join(root, "dictation");
  keys = join(folder, "keys");
  path = join(keys, "groq");
  consent = join(folder, "consent.json");
  logs = [];
  access = new CloudAccess(folder, "dictation", (line) => logs.push(line));
  mask = process.umask(0);
});

afterEach(() => {
  process.umask(mask);
  vi.resetAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test.each([0, 0o777])("private keys and consent survive a restart with umask %i", (umask) => {
  process.umask(umask);
  const secret = randomUUID();
  expect(access.readKey("groq") === undefined).toBe(true);
  access.removeKey("groq");
  expect(existsSync(folder)).toBe(false);
  access.setKey("groq", secret);
  access.consent("groq", null, true, at);
  expect(statSync(keys).mode & 0o7777).toBe(0o700);
  expect(statSync(path).mode & 0o7777).toBe(0o600);
  expect(statSync(consent).mode & 0o7777).toBe(0o600);
  expect(readFileSync(path, "utf8") === secret).toBe(true);
  const reopened = new CloudAccess(folder, "dictation", (line) => logs.push(line));
  expect(reopened.readKey("groq") === secret).toBe(true);
  expect(reopened.consented("groq", null)).toBe(true);
  expect(reopened.readKey("openai") === undefined).toBe(true);
  expect(logs.length).toBe(0);
});

test("a new key replaces the old file by rename and removal leaves other keys alone", () => {
  const secret = randomUUID();
  access.setKey("groq", randomUUID());
  const old = statSync(path).ino;
  access.setKey("groq", secret);
  expect(statSync(path).ino).not.toBe(old);
  expect(readdirSync(keys).join() === "groq").toBe(true);
  expect(access.readKey("groq") === secret).toBe(true);
  access.setKey("openai", randomUUID());
  access.removeKey("groq");
  access.removeKey("groq");
  expect(readdirSync(keys).join() === "openai").toBe(true);
});

test("a failed rename leaves only the old key", () => {
  const old = randomUUID();
  access.setKey("groq", old);
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("Cannot rename");
  });
  expect(() => access.setKey("groq", randomUUID())).toThrow();
  expect(readdirSync(keys).join() === "groq").toBe(true);
  expect(access.readKey("groq") === old).toBe(true);
});

test.each([
  ["groq", "dictation"],
  ["title-api", "title API"],
] as const)("%s errors identify the right key and private storage", (provider, name) => {
  const access = new CloudAccess(folder, name, () => {});
  expect(() => access.setKey(provider, "not valid")).toThrow(`Invalid ${name} key`);
  access.setKey(provider, randomUUID());
  chmodSync(join(keys, provider), 0o644);
  expect(() => access.setKey(provider, randomUUID())).toThrow(
    `A private ${name} file must belong to this user and have mode 0600`,
  );
  chmodSync(keys, 0o755);
  expect(() => access.setKey(provider, randomUUID())).toThrow(
    `The ${name} keys folder must belong to this user and have mode 0700`,
  );
});

test("a bad key cannot replace a working one", () => {
  const good = randomUUID();
  access.setKey("groq", good);
  const pasted = randomUUID();
  expect(() => access.setKey("groq", pasted + "\n")).toThrow(
    expect.objectContaining({ code: "invalid_params" }),
  );
  expect(access.readKey("groq") === good).toBe(true);
  expect(logs.join("").includes(pasted)).toBe(false);
});

test.each([
  "file mode",
  "folder mode",
  "extra file bits",
  "extra folder bits",
  "symbolic link",
  "hard link",
  "folder link",
  "dictation link",
  "directory",
  "pipe without a writer",
])("%s prevents both reading and replacing a key", (fault) => {
  const secret = randomUUID();
  access.setKey("groq", secret);
  const other = join(root, "other");
  switch (fault) {
    case "file mode":
      chmodSync(path, 0o644);
      break;
    case "folder mode":
      chmodSync(keys, 0o755);
      break;
    case "extra file bits":
      chmodSync(path, 0o4600);
      break;
    case "extra folder bits":
      chmodSync(keys, 0o1700);
      break;
    case "hard link":
      linkSync(path, other);
      break;
    case "directory":
      rmSync(path);
      mkdirSync(path, { mode: 0o600 });
      break;
    case "pipe without a writer":
      rmSync(path);
      execFileSync("mkfifo", ["-m", "600", path]);
      break;
    default: {
      const entry = fault === "folder link" ? keys : fault === "dictation link" ? folder : path;
      renameSync(entry, other);
      symlinkSync(other, entry);
    }
  }
  expect(access.readKey("groq") === undefined).toBe(true);
  expect(access.readKey("groq") === undefined).toBe(true);
  expect(logs.length).toBe(1);
  expect(logs[0]?.includes("groq")).toBe(true);
  expect(logs[0]?.includes(secret)).toBe(false);
  expect(() => access.setKey("groq", randomUUID())).toThrow();
  if (fault === "folder link" || fault === "dictation link") {
    expect(() => access.removeKey("groq")).toThrow();
    expect(existsSync(path)).toBe(true);
  }
});

test.each(["folder", "file"])("another user's %s is ignored", (entry) => {
  access.setKey("groq", randomUUID());
  afterStat((stats) => {
    if (stats.ino === statSync(entry === "folder" ? keys : path).ino) stats.uid++;
  });
  expect(access.readKey("groq") === undefined).toBe(true);
  expect(logs.length).toBe(1);
});

test("a file that grows after the size check is never used as a truncated key", () => {
  access.setKey("groq", randomUUID());
  afterStat((stats) => {
    if (stats.isFile()) appendFileSync(path, "x");
  });
  expect(access.readKey("groq") === undefined).toBe(true);
  expect(logs.length).toBe(1);
});

test("replacing the keys directory cannot divert a write once the folder is open", () => {
  access.setKey("groq", randomUUID());
  const moved = join(root, "moved");
  afterStat((stats) => {
    if (stats.ino === statSync(keys).ino) {
      renameSync(keys, moved);
      mkdirSync(keys);
    }
  });
  const secret = randomUUID();
  access.setKey("groq", secret);
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(join(moved, "groq"), "utf8") === secret).toBe(true);
});

test("a key over 4 KiB is rejected before reading its contents", () => {
  access.setKey("groq", randomUUID());
  writeFileSync(path, Buffer.alloc(4097));
  expect(access.readKey("groq") === undefined).toBe(true);
  expect(vi.mocked(readSync).mock.calls.length).toBe(0);
  expect(logs.length).toBe(1);
  writeFileSync(path, Buffer.alloc(4096));
  expect(access.readKey("groq") === undefined).toBe(true);
  expect(vi.mocked(readSync).mock.calls.length).toBeGreaterThan(0);
});

test("a bad file logs once until it is repaired", () => {
  access.setKey("groq", randomUUID());
  for (let i = 0; i < 2; i++) {
    writeFileSync(path, randomUUID() + "\n");
    expect(access.readKey("groq") === undefined).toBe(true);
    expect(access.readKey("groq") === undefined).toBe(true);
    expect(logs.length).toBe(i + 1);
    access.setKey("groq", randomUUID());
    expect(access.readKey("groq") !== undefined).toBe(true);
  }
});

test("only the saved provider and exact custom address have consent on this machine", () => {
  const peer = new CloudAccess(folder, "dictation", () => {});
  expect(peer.consented("groq", null)).toBe(false);
  access.consent("groq", address, true, at);
  access.consent("custom", address, true, at);
  expect(JSON.parse(readFileSync(consent, "utf8"))).toEqual([
    { provider: "groq", at },
    { provider: "custom", address, at },
  ]);
  expect(peer.consented("groq", null)).toBe(true);
  expect(peer.consented("xai", null)).toBe(false);
  expect(peer.consented("custom", null)).toBe(false);
  expect(peer.consented("custom", address)).toBe(true);
  expect(peer.consented("custom", address + "/other")).toBe(false);
  expect(
    new CloudAccess(join(root, "elsewhere"), "dictation", () => {}).consented("groq", null),
  ).toBe(false);
  peer.consent("custom", address + "/other", true, at);
  expect(access.consented("custom", address)).toBe(false);
  expect(access.consented("custom", address + "/other")).toBe(true);
  access.consent("custom", null, false, at);
  expect(peer.consented("custom", address + "/other")).toBe(false);
  expect(peer.consented("groq", null)).toBe(true);
  peer.consent("groq", null, false, at);
  expect(access.consented("groq", null)).toBe(false);
});

test("custom consent requires an address and unreadable records give no consent", () => {
  expect(() => access.consent("custom", null, true, at)).toThrow();
  access.consent("groq", null, true, at);
  chmodSync(consent, 0o644);
  expect(access.consented("groq", null)).toBe(false);
  chmodSync(consent, 0o600);
  for (const text of [
    "[",
    "{}",
    '[{"provider":"groq"}]',
    " ".repeat(1024 * 1024) + JSON.stringify([{ provider: "groq", at }]),
  ]) {
    writeFileSync(consent, text);
    expect(access.consented("groq", null)).toBe(false);
  }
});

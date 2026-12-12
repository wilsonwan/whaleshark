import { randomUUID } from "node:crypto";
import {
  chmodSync,
  fstatSync,
  readSync,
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
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { privateFile, Secrets } from "./secrets.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, fstatSync: vi.fn(fs.fstatSync), readSync: vi.fn(fs.readSync) };
});

let dataDir: string;
let folder: string;
let path: string;
let store: Secrets;
const transport = {
  kind: "http" as const,
  url: "https://example.org/",
  headers: {},
  auth: "oauth" as const,
  secretHeaders: ["Authorization"],
};
const save = () => store.set("id", "header", "Authorization", randomUUID());
const isSet = (secrets = store) => {
  const shown = secrets.list("id", transport);
  return shown.kind === "http" && shown.secretHeaders[0]!.set;
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  store = new Secrets(dataDir, process.getuid!());
  folder = join(dataDir, "mcp", "secrets", "id");
  path = join(folder, "header-Authorization");
});

afterEach(() => rmSync(dataDir, { force: true, recursive: true }));

test.each([0, 0o777])("private folders and atomic replacements under umask %i", (mask) => {
  const previous = process.umask(mask);
  try {
    save();
    const first = statSync(path);
    const old = readFileSync(path);
    save();
    expect(statSync(path).ino).not.toBe(first.ino);
    expect(old.equals(readFileSync(path))).toBe(false);
    expect(readdirSync(folder)).toEqual(["header-Authorization"]);
    for (const part of [join(dataDir, "mcp"), join(dataDir, "mcp", "secrets"), folder])
      expect(statSync(part).mode & 0o7777).toBe(0o700);
    expect(statSync(path).mode & 0o7777).toBe(0o600);
    expect(isSet()).toBe(true);
  } finally {
    process.umask(previous);
  }
});

test("permissions and ownership are required on reads and writes", () => {
  save();
  for (const part of [join(dataDir, "mcp"), join(dataDir, "mcp", "secrets"), folder, path]) {
    chmodSync(part, 0o755);
    expect(isSet()).toBe(false);
    expect(save).toThrow();
    chmodSync(part, part === path ? 0o600 : 0o700);
    expect(isSet()).toBe(true);
  }
  expect(privateFile(statSync(path), process.getuid!() + 1)).toBe(false);
  const foreign = new Secrets(dataDir, process.getuid!() + 1);
  expect(isSet(foreign)).toBe(false);
  expect(() => foreign.set("id", "header", "Authorization", randomUUID())).toThrow();
  writeFileSync(path, "");
  expect(isSet()).toBe(false);
  writeFileSync(path, "a".repeat(16385));
  expect(isSet()).toBe(false);
  save();
  linkSync(path, join(dataDir, "other"));
  expect(isSet()).toBe(false);
  expect(save).toThrow();
});

test("links and directories in a credential's place cannot be used or written through", () => {
  save();
  rmSync(path);
  const other = join(dataDir, "other");
  writeFileSync(other, randomUUID(), { mode: 0o600 });
  symlinkSync(other, path);
  expect(isSet()).toBe(false);
  expect(save).toThrow();
  rmSync(path);
  mkdirSync(path, { mode: 0o600 });
  expect(isSet()).toBe(false);
  expect(save).toThrow();
  rmSync(folder, { recursive: true });
  symlinkSync(dataDir, folder);
  expect(save).toThrow();
  expect(() => store.remove("id")).toThrow();
  expect(readdirSync(dataDir)).toEqual(["mcp", "other"]);
});

test("command reads validate content, size and each folder, and only return declared keys", () => {
  const command = {
    kind: "command" as const,
    command: "notes",
    args: [],
    env: {},
    secretEnv: ["KEY"],
  };
  const value = randomUUID().repeat(456).slice(0, 16384);
  const read = () => store.environment("id", command);
  const listed = () => {
    const shown = store.list("id", command);
    return shown.kind === "command" && shown.secretEnv[0]!.set;
  };
  expect(read()).toBeUndefined();
  store.set("id", "env", "KEY", value);
  store.set("id", "env", "OTHER", randomUUID());
  expect(read()?.KEY === value).toBe(true);
  expect(Object.keys(read()!)).toEqual(["KEY"]);
  expect(listed()).toBe(true);
  const file = join(folder, "env-KEY");
  for (const part of [join(dataDir, "mcp"), join(dataDir, "mcp", "secrets"), folder, file]) {
    chmodSync(part, 0o755);
    expect(read() === undefined).toBe(true);
    chmodSync(part, part === file ? 0o600 : 0o700);
  }
  for (const invalid of [value + "x", "", Buffer.from([255]), "\n", "\0"]) {
    writeFileSync(file, invalid);
    expect(read() === undefined).toBe(true);
    expect(listed()).toBe(false);
  }
  writeFileSync(file, value);
  linkSync(file, join(dataDir, "other"));
  expect(read() === undefined).toBe(true);
  rmSync(file);
  symlinkSync(join(dataDir, "other"), file);
  expect(read() === undefined).toBe(true);
});

test.each(["before", "during"])("the descriptor must stay private %s the read", async (when) => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const command = {
    kind: "command" as const,
    command: "notes",
    args: [],
    env: {},
    secretEnv: ["KEY"],
  };
  store.set("id", "env", "KEY", randomUUID());
  const file = join(folder, "env-KEY");
  let changed = false;
  vi.mocked(readSync).mockClear();
  vi.mocked(fstatSync).mockImplementation((fd) => {
    const stat = fs.fstatSync(fd);
    if (stat.isFile() && !changed) {
      changed = true;
      chmodSync(file, 0o644);
      if (when === "before") return fs.fstatSync(fd);
    }
    return stat;
  });
  try {
    const result = store.environment("id", command);
    expect(changed).toBe(true);
    expect(!!result).toBe(false);
    expect(vi.mocked(readSync).mock.calls.length > 0).toBe(when === "during");
  } finally {
    vi.mocked(fstatSync).mockReset();
    vi.mocked(readSync).mockClear();
  }
});

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  fstatSync,
  fsyncSync,
  readSync,
  renameSync,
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
  return {
    ...fs,
    existsSync: vi.fn(fs.existsSync),
    fstatSync: vi.fn(fs.fstatSync),
    fsyncSync: vi.fn(fs.fsyncSync),
    readSync: vi.fn(fs.readSync),
    renameSync: vi.fn(fs.renameSync),
  };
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

test("cleanup without /proc/self/fd removes only unused credentials", () => {
  const id = randomUUID();
  const orphan = randomUUID();
  const active = randomUUID();
  for (const owner of [id, orphan, active, "variable", "webhook"])
    store.set(owner, "env", "old", "secret");
  store.set("variable", "env", "current", "kept");
  store.set(active, "oauth", "current", "kept");
  const root = join(dataDir, "mcp", "secrets");
  vi.mocked(existsSync).mockReturnValue(false);
  try {
    store.pruneServer(id);
    expect(readdirSync(root)).not.toContain(id);
    store.prune(new Map([[active, { transport }]]));
    expect(readdirSync(root)).not.toContain(orphan);
    expect(readdirSync(join(root, active))).toEqual(["oauth-current"]);
    store.retain(
      new Map([["variable", new Set(["env-current"])]]),
      (name) => name === "variable" || name === "webhook",
    );
    expect(readdirSync(root)).not.toContain("webhook");
    expect(readdirSync(join(root, "variable"))).toEqual(["env-current"]);
  } finally {
    vi.mocked(existsSync).mockReset();
  }
});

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

test("a value is on the disk before it takes the place of the old one", () => {
  save();
  vi.mocked(fsyncSync).mockClear();
  vi.mocked(renameSync).mockClear();
  save();
  expect(fsyncSync).toHaveBeenCalledTimes(1);
  expect(vi.mocked(fsyncSync).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(renameSync).mock.invocationCallOrder[0]!,
  );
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
  const read = () => store.values("id", command);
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
    const result = store.values("id", command);
    expect(changed).toBe(true);
    expect(!!result).toBe(false);
    expect(vi.mocked(readSync).mock.calls.length > 0).toBe(when === "during");
  } finally {
    vi.mocked(fstatSync).mockReset();
    vi.mocked(readSync).mockClear();
  }
});

test("a retained header file binds its origin even when its contents cannot be read", () => {
  save();
  const edit = (url: string) => store.checkChange("id", transport, { ...transport, url });
  for (const content of [Buffer.from([255]), "\n", "x".repeat(16385), "x".repeat(16384)]) {
    writeFileSync(path, content);
    expect(isSet()).toBe(content.length === 16384);
    expect(!!store.values("id", transport)).toBe(isSet());
    edit("https://EXAMPLE.org:443/path?q=2");
    for (const url of ["https://example.org:444/", "https://other.org/", "http://example.org/"])
      expect(() => edit(url)).toThrow("Clear the MCP credentials");
  }
  store.set("id", "header", "Authorization", null);
  edit("https://other.org/");
});

test("an interrupted OAuth publication keeps the previous generation intact", () => {
  const id = randomUUID();
  const target = { ...transport, secretHeaders: [] };
  const client = {
    issuer: "https://issuer.example",
    tokenEndpoint: "https://issuer.example/token",
    clientId: "test",
    dynamic: true,
    auth: "client_secret_post" as const,
    clientSecret: randomUUID(),
    resource: target.url,
  };
  const tokens = { access: randomUUID(), refreshToken: randomUUID(), expires: null };
  const generation = store.publish(id, target, client, tokens, false);
  const dir = join(dataDir, "mcp", "secrets", id);
  const before = readdirSync(dir);
  const write = store.set.bind(store);
  const fail = vi.spyOn(store, "set").mockImplementation((server, kind, name, value) => {
    if (name === "current") throw new Error("interrupted");
    write(server, kind, name, value);
  });
  try {
    expect(() =>
      store.publish(
        id,
        target,
        client,
        { access: randomUUID(), refreshToken: randomUUID(), expires: null },
        true,
      ),
    ).toThrow("interrupted");
  } finally {
    fail.mockRestore();
  }
  expect(readdirSync(dir)).toEqual(before);
  const kept = new Secrets(dataDir, process.getuid!()).current(id, target);
  expect(
    kept?.generation === generation &&
      kept.access === tokens.access &&
      kept.refreshToken === tokens.refreshToken,
  ).toBe(true);
  expect(store.current(id, { ...target, url: target.url + "mcp" }) === undefined).toBe(true);
  expect(store.current(id, { ...target, clientId: "test" }) === undefined).toBe(true);
  expect(store.current(id, { ...target, auth: "none" }) === undefined).toBe(true);
  const backup = join(dataDir, "other");
  for (const name of before) {
    const file = join(dir, name);
    const bytes = readFileSync(file);
    chmodSync(file, 0o644);
    expect(!!store.current(id, target)).toBe(false);
    chmodSync(file, 0o600);
    linkSync(file, backup);
    expect(!!store.current(id, target)).toBe(false);
    rmSync(file);
    symlinkSync(backup, file);
    expect(!!store.current(id, target)).toBe(false);
    rmSync(file);
    rmSync(backup);
    expect(!!store.current(id, target)).toBe(false);
    for (const bad of [Buffer.from([255]), Buffer.alloc(16385, 65), ""]) {
      writeFileSync(file, bad, { mode: 0o600 });
      expect(!!store.current(id, target)).toBe(false);
    }
    writeFileSync(file, bytes);
    expect(!!store.current(id, target)).toBe(true);
  }
  const pointer = join(dir, "oauth-current");
  const record = readFileSync(pointer, "utf8");
  for (const bad of [
    "{}",
    record.replace(generation, "../../other"),
    record.replace(id, randomUUID()),
    record.replace("https://issuer", "http://issuer"),
    record.replace('"refresh":true', '"refresh":true,"refresh":false'),
  ]) {
    writeFileSync(pointer, bad);
    expect(!!store.current(id, target)).toBe(false);
  }
  store.prune(new Map([[id, { transport: target }]]));
  expect(readdirSync(dir)).toEqual([]);
});

test("a manual secret can only be used with the row, destination and client that saved it", () => {
  const id = randomUUID();
  const target = { ...transport, secretHeaders: [], clientId: "private" };
  const dir = join(dataDir, "mcp", "secrets", id);
  const secret = randomUUID();
  store.replaceClient(id, target, secret);
  expect(store.manual(id, target).clientSecret === secret).toBe(true);
  for (const next of [
    { ...target, url: target.url + "other" },
    { ...target, clientId: "other" },
  ]) {
    expect(() => store.manual(id, next)).toThrow();
    expect(store.list(id, next)).toMatchObject({ clientSecretSet: false });
  }
  const binding = join(dir, "oauth-binding");
  writeFileSync(binding, "{}");
  expect(() => store.manual(id, target)).toThrow();
  store.pruneServer(id, target);
  expect(readdirSync(dir)).toEqual([]);
  store.replaceClient(id, target, secret);
  writeFileSync(join(dir, "oauth-clientSecret"), randomUUID());
  expect(() => store.manual(id, target)).toThrow();
  store.pruneServer(id, target);
  expect(readdirSync(dir)).toEqual([]);
});

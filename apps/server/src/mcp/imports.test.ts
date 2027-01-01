import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { encodeMessage, methods, type Result } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { claudeCodeAdapter } from "../claude-code.ts";
import { Directory } from "../directory.ts";
import { fakeAdapter } from "../fake-agent.ts";
import { memoryDatabase } from "../test-connection.ts";
import { ownMcpServers } from "./claude-code.ts";
import { Imports } from "./imports.ts";
import { McpList } from "./list.ts";

let home: string;
let path: string;
const adapter = claudeCodeAdapter({ locate: () => undefined });
const config = (command: string) => JSON.stringify({ mcpServers: { notes: { command } } });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mcp-"));
  path = join(home, ".claude.json");
});
afterEach(() => rmSync(home, { force: true, recursive: true }));

function ids(result: Result<"mcp.scanImports">) {
  return result.found.flatMap((entry) => ("id" in entry ? [entry.id] : []));
}

test("only a complete regular UTF-8 JSON file up to 4 MiB gives candidates", async () => {
  const imports = new Imports(home, [fakeAdapter, adapter], Date.now);
  const rejected = async () => {
    const result = await imports.scan();
    expect(result.found).toHaveLength(1);
    expect(ids(result)).toHaveLength(0);
    expect(JSON.stringify(result).length).toBeLessThan(256);
  };
  await rejected();
  const valid = config("program").padEnd(4 * 1024 * 1024);
  writeFileSync(path, valid);
  expect(ids(await imports.scan())).toHaveLength(1);
  for (const data of [
    valid + " ",
    Buffer.of(255),
    "{",
    "null",
    "[]",
    '{"mcpServers":[]}',
    config("tool\n"),
    config("c".repeat(1025)),
  ]) {
    writeFileSync(path, data);
    await rejected();
  }
  for (const entry of [
    null,
    42,
    { type: "sse" },
    { command: "tool", args: null },
    { command: "tool", env: [] },
    { command: "tool", env: { X: 42 } },
    { command: "tool", env: { X: "a".repeat(16385) } },
    { type: "http", url: "http://remote" },
    { type: "http", url: "https://example.org", headers: { a: "b", A: "c" } },
    { command: "tool", args: Array<string>(17).fill("x".repeat(4096)) },
  ]) {
    writeFileSync(path, JSON.stringify({ mcpServers: { bad: entry } }));
    await rejected();
    expect((await imports.scan()).found).toMatchObject([
      { reason: expect.stringContaining("on this computer") },
    ]);
    writeFileSync(path, JSON.stringify({ mcpServers: { good: { command: "tool" }, bad: entry } }));
    expect((await imports.scan()).found).toMatchObject([{ name: "good", id: expect.any(String) }]);
  }
  rmSync(path);
  writeFileSync(join(home, "file"), config("program"));
  symlinkSync(join(home, "file"), path);
  await rejected();
  rmSync(path);
  writeFileSync(path, "{}");
  expect(await imports.scan()).toEqual({ found: [] });
});

test("200 offers fit in a reply and their IDs expire after ten minutes or eviction", async () => {
  let now = 0;
  const imports = new Imports(home, [adapter], () => now);
  const db = memoryDatabase();
  const directory = new Directory();
  const list = new McpList({ db, directory, dataDir: home, uid: process.getuid!() });
  writeFileSync(path, config("first"));
  const old = ids(await imports.scan());
  const mcpServers = Object.fromEntries(
    Array.from({ length: 201 }, (_, n) => [
      "s" + n,
      { command: "tool", args: Array<string>(4).fill("x".repeat(4096)) },
    ]),
  );
  writeFileSync(path, JSON.stringify({ mcpServers }));
  const result = await imports.scan();
  const found = ids(result);
  expect(found).toHaveLength(200);
  expect(methods["mcp.importServers"].params.safeParse({ found }).success).toBe(true);
  for (const invalid of [[], [...found, "more"], [found[0], found[0]]])
    expect(methods["mcp.importServers"].params.safeParse({ found: invalid }).success).toBe(false);
  expect(encodeMessage({ type: "reply", id: 1, result }).length).toBeLessThan(16 * 1024 * 1024);
  expect((await imports.import(old, list)).servers).toEqual([{ id: old[0], error: "not_found" }]);
  now = 599999;
  const before = directory.seq;
  const imported = await imports.import(found, list);
  expect(imported.servers.filter((entry) => "server" in entry)).toHaveLength(50);
  expect(imported.servers[50]).toEqual({ id: found[50], error: "limit_reached" });
  expect(directory.seq).toBe(before + 1);
  expect(encodeMessage({ type: "reply", id: 2, result: imported }).length).toBeLessThan(
    4 * 1024 * 1024,
  );
  now++;
  expect((await imports.import([found[0]!], list)).servers).toEqual([
    { id: found[0], error: "not_found" },
  ]);
  db.close();
});

test("a changed command or unreadable source imports nothing, and concurrent changes win before the re-read completes", async () => {
  const db = memoryDatabase();
  const directory = new Directory();
  const list = new McpList({ db, directory, dataDir: home, uid: process.getuid!() });
  let reads = 0;
  const imports = new Imports(
    home,
    [
      {
        ...adapter,
        ownMcpServers(home) {
          reads++;
          return ownMcpServers(home);
        },
      },
    ],
    Date.now,
  );
  writeFileSync(path, config("tool"));
  const found = ids(await imports.scan());
  for (const data of [config("different"), "{"]) {
    writeFileSync(path, data);
    expect((await imports.import(found, list)).servers).toEqual([
      { id: found[0], error: "invalid_params" },
    ]);
    expect(directory.get("mcp", "machine")!.data.servers).toHaveLength(0);
  }
  writeFileSync(path, config("tool"));
  const pending = imports.import(found, list);
  const added = list.add({
    name: "notes",
    enabled: true,
    transport: {
      kind: "http",
      url: "https://example.org/",
      headers: {},
      secretHeaders: ["Authorization"],
      auth: "oauth",
    },
  });
  expect((await pending).servers).toEqual([{ id: found[0], error: "conflict" }]);
  expect(reads).toBe(4);
  const id = added.id;
  expect(added.status).toBe("needs-secret");
  list.setSecret({ id, kind: "header", name: "Authorization", value: randomUUID() });
  expect(directory.get("mcp", "machine")!.data.servers[0]?.status).toBe("needs-sign-in");
  list.update({
    id,
    transport: { kind: "command", command: "tool", args: [], env: {}, secretEnv: [] },
  });
  expect(
    list.update({
      id,
      transport: {
        kind: "http",
        url: "https://example.org/",
        headers: {},
        secretHeaders: ["Authorization"],
        auth: "oauth",
      },
    }).status,
  ).toBe("needs-secret");
  db.close();
});

test("an offer and an insert count the same 64 KiB including the id and timestamps", async () => {
  const imports = new Imports(home, [adapter], Date.now);
  const args = Array<string>(15).fill("x".repeat(4096));
  const definition = {
    name: "notes",
    enabled: false,
    transport: { kind: "command", command: "tool", args, env: {}, secretEnv: [] },
  };
  const stored = { ...definition, id: randomUUID(), createdAt: Date.now(), updatedAt: Date.now() };
  const scan = async () => {
    writeFileSync(path, JSON.stringify({ mcpServers: { notes: { command: "tool", args } } }));
    return ids(await imports.scan());
  };
  args.push("x".repeat(65536 - JSON.stringify(stored).length - 3));
  expect(JSON.stringify(stored)).toHaveLength(65536);
  const found = await scan();
  expect(found).toHaveLength(1);
  const db = memoryDatabase();
  const list = new McpList({
    db,
    directory: new Directory(),
    dataDir: home,
    uid: process.getuid!(),
  });
  expect((await imports.import(found, list)).servers[0]).toHaveProperty("server");
  db.close();
  args[15] += "x";
  expect(await scan()).toEqual([]);
  args[15] += "x".repeat(65536 - JSON.stringify(definition).length);
  expect(await scan()).toEqual([]);
});

test("configuration commands pass the input and host rules before preview and import", async () => {
  const imports = new Imports(home, [adapter], Date.now, "win32");
  for (const command of [
    "\\\\server\\share\\tool",
    "\\\\?\\C:\\..\\UNC\\server\\share",
    "\\\\.\\UNC\\server\\share\\tool",
    "//server/share/tool",
  ]) {
    writeFileSync(path, config(command));
    expect(ids(await imports.scan())).toEqual([]);
  }
  writeFileSync(path, config("C:/Tools/notes.exe"));
  expect(ids(await new Imports(home, [adapter], Date.now, "linux").scan())).toEqual([]);
  const scanned = await imports.scan();
  const transport = { command: "C:\\Tools\\notes.exe" };
  expect(scanned.found).toMatchObject([{ transport }]);
  const db = memoryDatabase();
  try {
    const list = new McpList({
      db,
      directory: new Directory(),
      dataDir: home,
      uid: process.getuid!(),
      platform: "win32",
    });
    expect((await imports.import(ids(scanned), list)).servers).toMatchObject([
      { server: { transport } },
    ]);
  } finally {
    db.close();
  }
});

test.each(["win32", "linux", "darwin"] as const)(
  "mixed imports on %s recheck each selected command",
  async (platform) => {
    const imports = new Imports(home, [adapter], Date.now, platform);
    const windows = platform === "win32";
    const local = windows ? "C:/Tools/notes.exe" : "/tools/notes";
    const wrong = windows ? "/tools/notes" : "C:/Tools/notes.exe";
    const transport = { command: windows ? "C:\\Tools\\notes.exe" : local };
    const write = (command: string) =>
      writeFileSync(
        path,
        JSON.stringify({
          mcpServers: {
            first: { command, env: { TOKEN: "private-value" } },
            other: { command: wrong },
            network: { command: "\\\\host\\share\\tool" },
            broken: { command: "notes", args: [42] },
            last: { command: local },
          },
        }),
      );
    write(local);
    const scan = await imports.scan();
    expect(scan.found).toMatchObject([
      { name: "first", transport },
      { name: "last", transport },
    ]);
    expect(JSON.stringify(scan)).not.toContain("private-value");
    const found = ids(scan);
    expect(found).toHaveLength(2);
    write(wrong);
    const db = memoryDatabase();
    try {
      const list = new McpList({
        db,
        directory: new Directory(),
        dataDir: home,
        uid: process.getuid!(),
        platform,
      });
      expect((await imports.import(found, list)).servers).toMatchObject([
        { id: found[0], error: "invalid_params" },
        { id: found[1], server: { name: "last", enabled: false, transport } },
      ]);
    } finally {
      db.close();
    }
  },
);

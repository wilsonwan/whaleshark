import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { McpDefinition, McpSwitch } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { migrations } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { enabledFor, McpList } from "./list.ts";

const definition: McpDefinition = {
  name: "notes",
  enabled: false,
  transport: { kind: "command", command: "tool", args: [], env: {}, secretEnv: [] },
};

test("off wins, then on, then the machine default for all 18 combinations", () => {
  const choices = [false, true, null];
  for (const enabled of [false, true]) {
    for (const project of choices) {
      for (const agent of choices) {
        const switches: McpSwitch[] = [
          { server: "elsewhere", scope: "project", id: "p", on: false },
          { server: "s", scope: "agent", id: "other", on: !enabled },
        ];
        if (project !== null)
          switches.push({ server: "s", scope: "project", id: "p", on: project });
        if (agent !== null) switches.push({ server: "s", scope: "agent", id: "a", on: agent });
        const expected =
          project === false || agent === false ? false : (project ?? agent ?? enabled);
        expect(enabledFor({ id: "s", enabled }, switches, "p", "a")).toBe(expected);
      }
    }
  }
});

test("50 names and 1,000 switches allow changes at capacity and release space on removal", ({
  onTestFinished,
}) => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true, force: true }));
  const db = memoryDatabase();
  const directory = new Directory();
  const list = new McpList({
    directory,
    db,
    dataDir,
    uid: process.getuid!(),
  });
  const first = list.add(definition);
  for (let i = 1; i < 50; i++) list.add({ ...definition, name: "s" + i });
  expect(() => list.add({ ...definition, name: "more" })).toThrow(
    expect.objectContaining({ code: "limit_reached" }),
  );
  expect(() => list.update({ id: first.id, name: "s1" })).toThrow(
    expect.objectContaining({ code: "conflict" }),
  );
  const switchFor = (i: number) => ({
    server: first.id,
    scope: "project" as const,
    id: "p" + i,
    on: true,
  });
  for (let i = 0; i < 1000; i++) list.setSwitch(switchFor(i));
  expect(() => list.setSwitch(switchFor(1000))).toThrow(
    expect.objectContaining({ code: "limit_reached" }),
  );
  list.setSwitch({ ...switchFor(0), on: false });
  list.setSwitch({ ...switchFor(1), on: null });
  list.setSwitch(switchFor(1000));
  const data = directory.get("mcp", "machine")!.data;
  expect(data.switches).toHaveLength(1000);
  expect(data.switches[0]?.on).toBe(false);
  expect(data.servers).toHaveLength(50);
  list.remove(first.id);
  expect(directory.get("mcp", "machine")!.data.switches).toEqual([]);
  expect(list.add(definition).id).not.toBe(first.id);
  db.close();
});

test("a command keeps its startup setting and credentials through older edits and a reload", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  const db = memoryDatabase();
  try {
    const directory = new Directory();
    const parts = { db, dataDir, directory, uid: process.getuid!() };
    const list = new McpList(parts);
    const command = {
      kind: "command" as const,
      command: "watch",
      args: [],
      secretEnv: ["TOKEN"],
      env: {},
    };
    const { id } = list.add({ ...definition, transport: command });
    const value = randomUUID();
    list.setSecret({ id, kind: "env", name: "TOKEN", value });
    const on = { ...command, startWithSession: true };
    const off = { ...command, startWithSession: false };
    list.update({ id, transport: on, ifUnchanged: { transport: off } });
    const older = { ...command, args: ["files"] };
    list.update({ id, transport: older, ifUnchanged: { transport: command } });
    const saved = { ...older, startWithSession: true };
    expect(list.transport(id)).toEqual(saved);
    const again = new McpList(parts);
    expect(again.transport(id)).toEqual(saved);
    expect(directory.get("mcp", "machine")!.data.servers[0]).toMatchObject({
      enabled: false,
      status: "ok",
      transport: { startWithSession: true, secretEnv: [{ name: "TOKEN", set: true }] },
    });
    expect(() => again.update({ id, transport: off, ifUnchanged: { transport: older } })).toThrow(
      expect.objectContaining({ code: "changed" }),
    );
    again.update({ id, transport: off, ifUnchanged: { transport: saved } });
    expect(again.transport(id)).toEqual(off);
    expect(again.values(id)).toEqual({ TOKEN: value });
    expect(() => again.update({ id, transport: on, ifUnchanged: { transport: saved } })).toThrow(
      expect.objectContaining({ code: "changed" }),
    );
  } finally {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("removing a command leaves its choices and private key recoverable outside the active list", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  const db = memoryDatabase();
  try {
    const directory = new Directory();
    const parts = { db, dataDir, directory, uid: process.getuid!() };
    const list = new McpList(parts);
    const transport = {
      kind: "command" as const,
      command: "watch",
      args: [],
      secretEnv: ["TOKEN"],
      env: {},
      startWithSession: true,
    };
    const { id } = list.add({ ...definition, transport });
    const value = randomUUID();
    list.setSecret({ id, kind: "env", name: "TOKEN", value });
    const choice = { server: id, scope: "project" as const, id: "folder", on: true };
    list.setSwitch(choice);
    const previous = process.umask(0o777);
    try {
      list.remove(id);
    } finally {
      process.umask(previous);
    }
    const again = new McpList(parts);
    again.prune();
    expect(again.enabled("folder", "fake")).toEqual([]);
    expect(again.allSecrets()).toEqual([]);
    expect(directory.get("mcp", "machine")!.data).toEqual({ servers: [], switches: [] });
    expect(existsSync(join(dataDir, "mcp", "secrets", id))).toBe(false);
    const root = join(dataDir, "mcp", "removed");
    const path = join(root, readdirSync(root)[0]!);
    const file = join(path, "server.json");
    const key = join(path, "secrets", "env-TOKEN");
    expect(lstatSync(path).mode & 0o777).toBe(0o700);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(lstatSync(key).mode & 0o777).toBe(0o600);
    expect(readFileSync(key, "utf8")).toBe(value);
    const saved = readFileSync(file, "utf8");
    expect(saved.includes(value)).toBe(false);
    expect(JSON.parse(saved)).toMatchObject({
      server: { ...definition, id, transport },
      switches: [choice],
    });
    const replacement = again.add({ ...definition, transport });
    expect(replacement.status).toBe("needs-secret");
    expect(again.enabled("folder", "fake")).toEqual([]);
  } finally {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("the stored JSON can reach 64 KiB exactly, counting UTF-8 bytes and escapes", () => {
  const db = memoryDatabase();
  const directory = new Directory();
  const list = new McpList({ directory, db, dataDir: tmpdir(), uid: process.getuid!() });
  const { id, createdAt, updatedAt } = list.add(definition);
  const args = Array<string>(15).fill("🐋".repeat(1024));
  const transport = {
    kind: "command" as const,
    command: "tool",
    args,
    env: { X: "\t" },
    secretEnv: [],
  };
  const size = () =>
    Buffer.byteLength(JSON.stringify({ ...definition, id, createdAt, updatedAt, transport }));
  args.push("a".repeat(65536 - size() - 3));
  expect(size()).toBe(65536);
  list.update({ id, transport });
  const tooBig = { ...transport, args: [...args.slice(0, -1), args.at(-1) + "b"] };
  expect(() => list.update({ id, transport: tooBig })).toThrow(
    expect.objectContaining({ code: "invalid_params" }),
  );
  expect(() => list.add({ ...definition, name: "other", transport: tooBig })).toThrow(
    expect.objectContaining({ code: "invalid_params" }),
  );
  expect(directory.get("mcp", "machine")?.data.servers[0]?.transport).toEqual(transport);
  db.close();
});

test("migration 14 backs up version 13 and preserves projects and pages", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  const options = { dataDir, uid: process.getuid!(), stopRequested: () => false };
  try {
    const old = await openStorage({ ...options, migrations: migrations.slice(0, 13) });
    old.db.exec("INSERT INTO projects (id,name,path) VALUES ('p','p','/p')");
    old.db.close();
    const current = await openStorage({ ...options, migrations: migrations.slice(0, 14) });
    const [backup] = readdirSync(current.backupsFolder);
    const copy = new DatabaseSync(join(current.backupsFolder, backup!), { readOnly: true });
    expect(copy.prepare("PRAGMA user_version").get()?.user_version).toBe(13);
    expect(() => copy.prepare("SELECT * FROM mcp_servers")).toThrow();
    copy.close();
    const db = current.db;
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(14);
    expect(db.prepare("SELECT id FROM projects").get()?.id).toBe("p");
    for (const table of ["pages", "mcp_servers", "mcp_switches"])
      expect(db.prepare("SELECT * FROM " + table).all()).toEqual([]);
    db.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test.each(["UPDATE", "DELETE"])(
  "a deferred constraint rejecting %s keeps every credential",
  (statement) => {
    const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
    const db = memoryDatabase();
    try {
      const list = new McpList({ db, dataDir, directory: new Directory(), uid: process.getuid!() });
      const transport = {
        kind: "command" as const,
        command: "tool",
        env: {},
        args: [],
        secretEnv: ["TOKEN"],
      };
      const { id } = list.add({ ...definition, transport });
      list.setSecret({ id, kind: "env", name: "TOKEN", value: randomUUID() });
      db.exec(`CREATE TABLE guard (server TEXT REFERENCES mcp_servers(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER refuse AFTER ${statement} ON mcp_servers BEGIN INSERT INTO guard VALUES ('missing'); END;`);
      expect(() =>
        statement === "DELETE"
          ? list.remove(id)
          : list.update({ id, transport: definition.transport }),
      ).toThrow(/FOREIGN KEY/);
      expect(existsSync(join(dataDir, "mcp", "secrets", id, "env-TOKEN"))).toBe(true);
      if (statement === "DELETE") expect(readdirSync(join(dataDir, "mcp", "removed"))).toEqual([]);
      expect(db.prepare("SELECT id FROM mcp_servers").get()?.id).toBe(id);
    } finally {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  },
);

test("a partial cleanup is retried without reusing a retired value", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  const db = memoryDatabase();
  try {
    const directory = new Directory();
    const list = new McpList({ db, dataDir, directory, uid: process.getuid!() });
    const transport = {
      kind: "command" as const,
      command: "tool",
      env: {},
      args: [],
      secretEnv: ["FIRST", "SECOND", "KEEP"],
    };
    const { id } = list.add({ ...definition, transport });
    for (const name of transport.secretEnv)
      list.setSecret({ id, kind: "env", name, value: randomUUID() });
    const folder = join(dataDir, "mcp", "secrets", id);
    const second = join(folder, "env-SECOND");
    const moved = join(dataDir, "moved");
    db.function("interrupt_cleanup", () => {
      renameSync(second, moved);
      mkdirSync(second);
      return 0;
    });
    db.exec(
      "CREATE TRIGGER interrupt AFTER UPDATE ON mcp_servers BEGIN SELECT interrupt_cleanup(); END",
    );
    list.update({ id, transport: { ...transport, secretEnv: ["KEEP"] } });
    db.exec("DROP TRIGGER interrupt");
    expect(directory.get("mcp", "machine")?.data.servers[0]?.transport).toMatchObject({
      secretEnv: [{ name: "KEEP", set: true }],
    });
    expect(existsSync(join(folder, "env-FIRST"))).toBe(false);
    rmSync(second, { recursive: true });
    renameSync(moved, second);
    expect(() => list.update({ id, transport })).toThrow();
    list.prune();
    expect(readdirSync(folder)).toEqual(["env-KEEP"]);
    expect(list.update({ id, transport }).transport).toMatchObject({
      secretEnv: [
        { name: "FIRST", set: false },
        { name: "SECOND", set: false },
        { name: "KEEP", set: true },
      ],
    });
  } finally {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("startup and hourly pruning remove abandoned server folders and refresh missing credentials", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  const db = memoryDatabase();
  try {
    const directory = new Directory();
    const list = new McpList({ db, dataDir, directory, uid: process.getuid!() });
    const { id } = list.add({
      ...definition,
      transport: { kind: "command", command: "tool", args: [], env: {}, secretEnv: ["TOKEN"] },
    });
    list.setSecret({ id, kind: "env", name: "TOKEN", value: randomUUID() });
    const root = join(dataDir, "mcp", "secrets");
    const orphan = join(root, randomUUID());
    const other = join(root, "other");
    mkdirSync(other, { mode: 0o700 });
    const abandon = () => {
      mkdirSync(orphan, { mode: 0o700 });
      writeFileSync(join(orphan, "env-OLD"), randomUUID(), { mode: 0o600 });
    };
    abandon();
    const sessionClock = new TestClock();
    const stop = list.startPruning(sessionClock, (error) => {
      throw error;
    });
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(directory.get("mcp", "machine")?.data.servers[0]?.status).toBe("ok");
    abandon();
    rmSync(join(root, id, "env-TOKEN"));
    sessionClock.advance(60 * 60_000);
    stop();
    expect(sessionClock.pending).toBe(0);
    expect(existsSync(orphan)).toBe(false);
    expect(directory.get("mcp", "machine")?.data.servers[0]?.transport).toMatchObject({
      secretEnv: [{ name: "TOKEN", set: false }],
    });
  } finally {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("only new commands follow the host and Windows commands stay readable after a reload", ({
  onTestFinished,
}) => {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-"));
  const db = memoryDatabase();
  onTestFinished(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const open = (platform: NodeJS.Platform) =>
    new McpList({ directory: new Directory(), db, dataDir, uid: process.getuid!(), platform });
  const program = (command: string) => ({
    kind: "command" as const,
    command,
    args: [],
    env: {},
    secretEnv: [],
  });
  const add = (list: McpList, command: string) =>
    list.add({ ...definition, transport: program(command) });
  for (const platform of ["linux", "darwin"] as const) {
    const list = open(platform);
    expect(() => add(list, "C:/Tools/notes.exe")).toThrow(/POSIX/);
    expect(() => add(list, "D:\\Tools\\notes.exe")).toThrow(/POSIX/);
    expect(list.names()).toEqual([]);
  }
  const list = open("win32");
  expect(() => add(list, "//s/share/tool")).toThrow(/Windows drive/);
  expect(() => add(list, "/\\s\\share\\tool")).toThrow(/Windows drive/);
  const { id, transport } = add(list, "C:/Tools/notes.exe");
  expect(transport).toMatchObject({ command: "C:\\Tools\\notes.exe" });
  expect(open("win32").transport(id)).toEqual(program("C:\\Tools\\notes.exe"));
  expect(() => list.update({ id, transport: program("/bin/tool") })).toThrow(/Windows drive/);
  expect(() => open("linux").update({ id, transport: program("C:/tool") })).toThrow(/POSIX/);
  list.update({ id, transport: program("d:/bin\\tool.exe") });
  expect(open("win32").transport(id)).toEqual(program("d:\\bin\\tool.exe"));
  const legacy = program("\\\\server\\share\\tool");
  db.prepare("UPDATE mcp_servers SET transport=?, enabled=1 WHERE id=?").run(
    JSON.stringify(legacy),
    id,
  );
  const again = open("linux");
  const ifUnchanged = { transport: legacy };
  expect(again.update({ id, enabled: false, ifUnchanged }).enabled).toBe(false);
  again.update({ id, transport: program("tool"), ifUnchanged });
  expect(again.transport(id)).toEqual(program("tool"));
});

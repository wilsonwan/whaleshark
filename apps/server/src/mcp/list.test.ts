import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { McpDefinition, McpSwitch } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { migrations } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import { memoryDatabase } from "../test-connection.ts";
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

test("50 names and 1,000 switches allow changes at capacity and release space on removal", () => {
  const db = memoryDatabase();
  const directory = new Directory();
  const list = new McpList({
    directory,
    db,
    dataDir: join(tmpdir(), "unused"),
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

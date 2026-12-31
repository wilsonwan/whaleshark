import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { encodeMessage, type McpDefinition, type Result } from "@whaleshark/protocol";
import { beforeAll, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  startSession,
  turn,
  waitForOpenRequests,
  waitForState,
  connect,
  dataDir,
  folder,
  home,
  refusal,
  socketPath,
  start,
  stop,
  useSessionServers,
} from "../test-session-server.ts";
import { RawClient, type ProtocolClient, type ServerProcess } from "../test-support.ts";

vi.setConfig({ testTimeout: 30000 });
useSessionServers("all");

const notes = {
  name: "notes",
  enabled: false,
  transport: { kind: "command", command: "tool", args: [], env: {}, secretEnv: ["TOKEN"] },
} satisfies McpDefinition;
const launch = () => start("sessions", { WHALESHARK_TERMINAL_HOST: "detached" });
let running: ServerProcess;
let project: string;

beforeAll(async () => {
  running = await launch();
  project = await addProject(await connect(), "untrusted");
});
async function snapshot(client: ProtocolClient) {
  const { entities } = await client.client.call("directory.subscribe", {});
  return entities.find((e) => e.kind === "mcp")!.data;
}

function ids(result: Result<"mcp.scanImports">) {
  return result.found.map((item) => {
    if (!("id" in item)) throw new Error("Missing import id");
    return item.id;
  });
}

function checkFiles(value: string, only: string) {
  const files = readdirSync(dataDir, { recursive: true, encoding: "utf8" });
  expect(files.includes("server.db")).toBe(true);
  expect(files.includes("server.db-wal")).toBe(true);
  expect(files.includes("server.db-shm")).toBe(true);
  for (const file of files) {
    expect(file.includes(value.slice(0, 36))).toBe(false);
    const path = join(dataDir, file);
    if (lstatSync(path).isFile())
      expect(readFileSync(path).includes(value.slice(0, 36))).toBe(path === only);
  }
  expect(readFileSync(only, "utf8") === value).toBe(true);
}

test("a saved value and the switches reach only their files, including across a restart and invalid calls", async () => {
  const client = await connect();
  const { server } = await client.client.call("mcp.add", notes);
  const id = server.id;
  expect(server.status).toBe("needs-secret");
  const path = join(dataDir, "mcp", "secrets", id, "env-TOKEN");
  const value = randomUUID().padEnd(16384, "z");
  const raw = await RawClient.connect(socketPath);
  raw.hello();
  const call = async (request: number, method: string, params: unknown) => {
    raw.write(encodeMessage({ type: "request", id: request, method, params }));
    const reply = await raw.reply(request);
    if (reply.type !== "reply") throw new Error("No reply");
    return reply;
  };
  await call(1, "directory.subscribe", {});
  const params = { id, kind: "env", name: "TOKEN", value };
  expect((await call(2, "mcp.setSecret", params)).error === undefined).toBe(true);
  for (const [index, change] of [
    { value: value + "x" },
    { name: "OTHER" },
    { kind: "header" },
    { value: "\n" + value.slice(1) },
  ].entries()) {
    const reply = await call(3 + index, "mcp.setSecret", { ...params, ...change });
    expect(reply.error?.code).toBe("invalid_params");
    expect(reply.error!.message.length).toBeLessThan(256);
  }
  const bad = await call(7, "mcp.add", {
    ...notes,
    transport: { ...notes.transport, env: { [value + "\n"]: 123 } },
  });
  expect(bad.error?.message.length).toBeLessThan(256);
  await call(8, "mcp.update", { id, enabled: true });
  const off = { server: id, scope: "project" as const, id: project, on: false };
  const on = { server: id, scope: "agent" as const, id: "fake", on: true };
  await call(9, "mcp.setSwitch", off);
  await call(10, "mcp.setSwitch", on);
  await call(11, "directory.subscribe", {});
  expect(Buffer.concat(raw.bytes).includes(value.slice(0, 36))).toBe(false);
  expect(JSON.stringify(client.events).includes(value.slice(0, 36))).toBe(false);
  expect(
    raw.messages.some(
      (message) => message.type === "event" && message.name === "directory.changed",
    ),
  ).toBe(true);
  checkFiles(value, path);
  raw.destroy();
  await stop(running);
  expect((running.stdout() + running.stderr()).includes(value.slice(0, 36))).toBe(false);
  running = await launch();
  const again = await connect();
  const saved = await snapshot(again);
  expect(saved.servers[0]).toMatchObject({
    id,
    enabled: true,
    status: "ok",
    transport: { secretEnv: [{ name: "TOKEN", set: true }] },
  });
  expect(saved.switches).toEqual([off, on]);
  rmSync(path);
  expect((await snapshot(again)).servers[0]?.status).toBe("needs-secret");
  await again.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value });
  await again.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value: null });
  expect(existsSync(path)).toBe(false);
  await again.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value });
  await again.client.call("mcp.remove", { id });
  expect(existsSync(join(dataDir, "mcp", "secrets", id))).toBe(false);
  expect(await snapshot(again)).toEqual({ servers: [], switches: [] });
});

test("command startup survives edits, older clients and a restart independently of access", async () => {
  const a = await connect();
  const b = await connect();
  const command = {
    kind: "command" as const,
    command: "watch",
    args: [],
    env: {},
    secretEnv: ["TOKEN"],
  };
  const on = { ...command, startWithSession: true };
  const off = { ...command, startWithSession: false };
  const { server } = await a.client.call("mcp.add", { ...notes, transport: on });
  const { id } = server;
  expect(server.transport).toMatchObject({ startWithSession: true });
  await a.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value: randomUUID() });
  const original = { transport: command };
  const replacement = { ...command, args: ["--watch"] };
  const edited = await b.client.call("mcp.update", {
    id,
    transport: replacement,
    ifUnchanged: original,
  });
  expect(edited.server.transport).toMatchObject({ startWithSession: true, args: ["--watch"] });
  expect((await snapshot(a)).servers[0]).toMatchObject({
    id,
    enabled: false,
    status: "ok",
    transport: { startWithSession: true, secretEnv: [{ name: "TOKEN", set: true }] },
  });
  await stop(running);
  running = await launch();
  const again = await connect();
  expect((await snapshot(again)).servers[0]?.transport).toMatchObject({ startWithSession: true });
  const before = { transport: { ...replacement, startWithSession: true } };
  const changed = await again.client.call("mcp.update", {
    id,
    transport: off,
    ifUnchanged: before,
  });
  expect(changed.server).toMatchObject({
    enabled: false,
    status: "ok",
    transport: { startWithSession: false },
  });
  const stale = { id, transport: off, ifUnchanged: { transport: on } };
  expect((await refusal(again.client.call("mcp.update", stale))).code).toBe("changed");
  await again.client.call("mcp.update", { id, transport: on, ifUnchanged: original });
  const other = await connect();
  const outdated = { id, transport: on, ifUnchanged: original };
  expect((await refusal(other.client.call("mcp.update", outdated))).code).toBe("changed");
  await other.client.call("mcp.remove", { id });

  const legacy = await again.client.call("mcp.add", notes);
  const next = await again.client.call("mcp.update", {
    id: legacy.server.id,
    transport: on,
    ifUnchanged: { transport: { ...notes.transport, startWithSession: false } },
  });
  expect(next.server.transport).toMatchObject({ startWithSession: true });
  await other.client.call("mcp.remove", { id: legacy.server.id });
});

test("a delayed rename cannot overwrite a newer name", async () => {
  const a = await connect();
  const b = await connect();
  const {
    server: { id },
  } = await a.client.call("mcp.add", { ...notes, name: "first" });
  await b.client.call("mcp.update", { id, name: "second" });
  await a.client.call("mcp.update", { id, enabled: true, ifUnchanged: { enabled: false } });
  const stale = { id, name: "third", ifUnchanged: { name: "first" } };
  const reply = await refusal(a.client.call("mcp.update", stale));
  expect(reply.code).toBe("changed");
  expect((await snapshot(b)).servers.find((row) => row.id === id)?.name).toBe("second");
  await a.client.call("mcp.remove", { id });
});

test("two clients change, rename and remove the same server without losing a switch or resurrecting it", async () => {
  const a = await connect();
  const b = await connect();
  const {
    server: { id },
  } = await a.client.call("mcp.add", notes);
  expect((await refusal(b.client.call("mcp.add", notes))).code).toBe("conflict");
  const off = { server: id, scope: "project" as const, id: project, on: false };
  const on = { server: id, scope: "agent" as const, id: "fake", on: true };
  await a.client.call("mcp.setSwitch", off);
  await b.client.call("mcp.setSwitch", on);
  await Promise.all([
    a.client.call("mcp.update", { id, name: "renamed" }),
    b.client.call("mcp.update", { id, enabled: true }),
  ]);
  const saved = await snapshot(a);
  expect(saved.servers[0]).toMatchObject({ id, name: "renamed", enabled: true });
  expect(saved.switches).toEqual([off, on]);
  await a.client.call("mcp.setSwitch", { ...on, on: null });
  expect((await snapshot(a)).switches).toEqual([off]);
  for (const change of [
    { ...on, id: "absent" },
    { ...off, id: "missing" },
    { ...on, server: "missing" },
  ]) {
    expect((await refusal(a.client.call("mcp.setSwitch", change))).code).toBe("not_found");
  }
  const [changed, removed] = await Promise.allSettled([
    a.client.call("mcp.update", { id, name: "changed" }),
    b.client.call("mcp.remove", { id }),
  ]);
  expect(removed.status).toBe("fulfilled");
  if (changed.status === "rejected")
    expect(changed.reason).toMatchObject({ failure: { code: "not_found" } });
  expect(await snapshot(a)).toEqual({ servers: [], switches: [] });
  expect((await refusal(a.client.call("mcp.remove", { id }))).code).toBe("not_found");
});

test("Claude Code offers only user entries, hides values and imports the current values independently", async () => {
  const client = await connect();
  const path = join(home, ".claude.json");
  const secret = randomUUID();
  const token = randomUUID();
  const config = (value: string) =>
    JSON.stringify({
      projects: { "/project": { mcpServers: { local: { command: "private" } } } },
      mcpServers: {
        notes: { command: "tool", args: ["a"], env: { TOKEN: value } },
        docs: {
          type: "http",
          url: "HTTPS://EXAMPLE.ORG:443/mcp",
          headers: { Authorization: token },
        },
        taken: { type: "stdio", command: "other" },
      },
    });
  const times = () => {
    const stat = statSync(path, { bigint: true });
    return [stat.atimeNs, stat.mtimeNs, stat.ctimeNs];
  };
  const before = randomUUID();
  writeFileSync(path, config(before));
  const initial = times();
  const result = await client.client.call("mcp.scanImports", {});
  expect(times()).toEqual(initial);
  expect(JSON.stringify(result).includes(before)).toBe(false);
  expect(JSON.stringify(result).includes(token)).toBe(false);
  expect(result.found).toMatchObject([
    {
      agent: "claudecode",
      file: ".claude.json",
      name: "notes",
      transport: {
        kind: "command",
        args: ["a"],
        env: {},
        secretEnv: [{ name: "TOKEN", set: true }],
      },
    },
    {
      name: "docs",
      transport: {
        url: "https://example.org/mcp",
        headers: {},
        secretHeaders: [{ name: "Authorization", set: true }],
      },
    },
    { name: "taken" },
  ]);
  await client.client.call("mcp.add", { ...notes, name: "taken" });
  writeFileSync(path, config(secret));
  const modified = times();
  const imported = await client.client.call("mcp.importServers", { found: ids(result) });
  expect(times()).toEqual(modified);
  expect(readFileSync(path, "utf8") === config(secret)).toBe(true);
  expect(imported.servers).toMatchObject([
    { server: { name: "notes", status: "ok", enabled: false } },
    { server: { name: "docs", status: "ok" } },
    { error: "conflict" },
  ]);
  for (const [name, value, file] of [
    ["notes", secret, "env-TOKEN"],
    ["docs", token, "header-Authorization"],
  ] as const) {
    const server = (await snapshot(client)).servers.find((s) => s.name === name)!;
    checkFiles(value, join(dataDir, "mcp", "secrets", server.id, file));
    expect(JSON.stringify([imported, client.events, running.stderr()]).includes(value)).toBe(false);
  }
});

test("repository files are read-only previews for a person even before trust, with no import id", async () => {
  const client = await connect();
  await client.client.call("projects.setTrust", { project, trust: "ask" });
  const servers = (await snapshot(client)).servers;
  const path = join(folder, ".mcp.json");
  const value = randomUUID();
  const contents = JSON.stringify({
    mcpServers: {
      example: { command: "never-run", args: ["test"], env: { KEY: value } },
      docs: { type: "http", url: "https://example.org", headers: { Authorization: value } },
    },
  }).padEnd(256 * 1024);
  const read = () => client.client.call("mcp.repoFiles", { project });
  expect(await read()).toEqual({ files: [] });
  writeFileSync(path, contents);
  const stat = statSync(path, { bigint: true });
  for (const trust of ["ask", "untrusted", "trusted"] as const) {
    await client.client.call("projects.setTrust", { project, trust });
    const shown = await read();
    expect(JSON.stringify(shown).includes(value)).toBe(false);
    expect(shown).toEqual({
      files: [
        {
          file: ".mcp.json",
          servers: [
            {
              name: "example",
              transport: {
                kind: "command",
                command: "never-run",
                args: ["test"],
                env: {},
                secretEnv: [{ name: "KEY", set: true }],
              },
            },
            {
              name: "docs",
              transport: {
                kind: "http",
                url: "https://example.org/",
                auth: "none",
                headers: {},
                secretHeaders: [{ name: "Authorization", set: true }],
              },
            },
          ],
        },
      ],
    });
  }
  expect(statSync(path, { bigint: true }).mtimeNs).toBe(stat.mtimeNs);
  expect(readFileSync(path, "utf8") === contents).toBe(true);
  for (const broken of [
    contents + " ",
    "{",
    JSON.stringify({ mcpServers: { bad: { command: "x\n" } } }),
    Buffer.of(255),
  ]) {
    writeFileSync(path, broken);
    expect(await read()).toMatchObject({ files: [{ reason: expect.any(String) }] });
  }
  rmSync(path);
  writeFileSync(join(home, "outside"), contents);
  symlinkSync(join(home, "outside"), path);
  expect((await refusal(read())).code).toBe("outside_folder");
  expect((await refusal(client.client.call("mcp.repoFiles", { project: "missing" }))).code).toBe(
    "not_found",
  );
  expect((await snapshot(client)).servers).toEqual(servers);
});

test("a folder server added in a turn keeps its switch and private key across restart and removal", async () => {
  const client = await connect();
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  const session = await startSession(client, "fake", project, "full-access");
  expect(await turn(client, session, "tools-add-notes")).toBe("needs-you");
  const request = (await waitForOpenRequests(client, session))[0]!;
  const value = randomUUID();
  await client.client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, session, "done");
  const before = await snapshot(client);
  const saved = before.servers.find((row) => row.name === "local-notes")!;
  expect(saved).toMatchObject({
    enabled: false,
    status: "ok",
    transport: { kind: "command", secretEnv: [{ name: "KEY", set: true }] },
  });
  const rule = { server: saved.id, scope: "project", id: project, on: true };
  expect(before.switches).toContainEqual(rule);
  await stop(running);
  running = await launch();
  const next = await connect();
  const after = await snapshot(next);
  expect(after.servers).toContainEqual(saved);
  expect(after.switches).toContainEqual(rule);
  await next.client.call("mcp.remove", { id: saved.id });
  expect((await snapshot(next)).servers).not.toContainEqual(saved);
  const removed = join(dataDir, "mcp", "removed");
  const copy = join(
    removed,
    readdirSync(removed).find((file) => file.startsWith(saved.id + "-"))!,
  );
  const settings = readFileSync(join(copy, "server.json"), "utf8");
  expect(JSON.parse(settings)).toMatchObject({
    server: { id: saved.id, enabled: false, transport: { secretEnv: ["KEY"] } },
    switches: [rule],
  });
  expect(settings).not.toContain(value);
  expect(readFileSync(join(copy, "secrets", "env-KEY"), "utf8")).toBe(value);
});

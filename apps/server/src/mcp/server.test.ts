import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { encodeMessage, type McpDefinition, type Result } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  dataDir,
  folder,
  home,
  refusal,
  root,
  socketPath,
  start,
  stop,
  useSessionServers,
} from "../test-session-server.ts";
import { RawClient, type ProtocolClient } from "../test-support.ts";

vi.setConfig({ testTimeout: 30000 });
useSessionServers();

const notes: McpDefinition = {
  name: "notes",
  enabled: false,
  transport: { kind: "command", command: "tool", args: [], env: {}, secretEnv: ["TOKEN"] },
};
const launch = () => start("sessions", { WHALESHARK_TERMINAL_HOST: "detached" });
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

test("a saved value reaches only its file, including across a restart and invalid calls", async () => {
  const running = await launch();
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
  await call(9, "directory.subscribe", {});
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
  await launch();
  const again = await connect();
  expect((await snapshot(again)).servers[0]).toMatchObject({
    id,
    enabled: true,
    status: "ok",
    transport: { secretEnv: [{ name: "TOKEN", set: true }] },
  });
  rmSync(path);
  expect((await snapshot(again)).servers[0]?.status).toBe("needs-secret");
  await again.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value });
  await again.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value: null });
  expect(existsSync(path)).toBe(false);
  await again.client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value });
  await again.client.call("mcp.remove", { id });
  expect(existsSync(join(dataDir, "mcp", "secrets", id))).toBe(false);
  expect((await snapshot(again)).servers).toEqual([]);
});

test("two clients change, rename and remove the same server without losing a switch or resurrecting it", async () => {
  const running = await launch();
  const a = await connect();
  const b = await connect();
  const project = await addProject(a, "untrusted");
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
  await stop(running);
  await launch();
  const c = await connect();
  const d = await connect();
  expect(await snapshot(c)).toEqual(saved);
  await c.client.call("mcp.setSwitch", { ...on, on: null });
  expect((await snapshot(c)).switches).toEqual([off]);
  for (const change of [
    { ...on, id: "absent" },
    { ...off, id: "missing" },
    { ...on, server: "missing" },
  ]) {
    expect((await refusal(c.client.call("mcp.setSwitch", change))).code).toBe("not_found");
  }
  const [changed, removed] = await Promise.allSettled([
    c.client.call("mcp.update", { id, name: "changed" }),
    d.client.call("mcp.remove", { id }),
  ]);
  expect(removed.status).toBe("fulfilled");
  if (changed.status === "rejected")
    expect(changed.reason).toMatchObject({ failure: { code: "not_found" } });
  expect(await snapshot(c)).toEqual({ servers: [], switches: [] });
  expect((await refusal(c.client.call("mcp.remove", { id }))).code).toBe("not_found");
});

test("Claude Code offers only user entries, hides values and imports the current values independently", async () => {
  const running = await launch();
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
  await launch();
  const client = await connect();
  const project = await addProject(client, "ask");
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
  expect((await snapshot(client)).servers).toEqual([]);
});

test("the files methods treat the server's data folder as outside a containing project", async () => {
  await launch();
  const { client } = await connect();
  const {
    project: { id: project },
  } = await client.call("projects.add", { path: root });
  const target = { project };
  const {
    server: { id },
  } = await client.call("mcp.add", notes);
  await client.call("mcp.setSecret", { id, kind: "env", name: "TOKEN", value: randomUUID() });
  const file = "mcp/secrets/" + id + "/env-TOKEN";
  symlinkSync(dataDir, join(root, "alias"));
  symlinkSync(join(dataDir, file), join(root, ".mcp.json"));
  for (const path of ["data", "alias"]) {
    expect(
      (await refusal(client.call("files.read", { target, path: path + "/" + file }))).code,
    ).toBe("outside_folder");
    expect((await refusal(client.call("files.list", { target, path }))).code).toBe(
      "outside_folder",
    );
    expect((await refusal(client.call("files.search", { target, path, query: "test" }))).code).toBe(
      "outside_folder",
    );
  }
  const { entries } = await client.call("files.list", { target });
  expect(entries.some((entry) => entry.name === "data")).toBe(false);
  expect(entries.find((entry) => entry.name === "alias")).toMatchObject({
    link: { to: "outside", target: null },
  });
  expect((await client.call("files.find", { target, query: "env-TOKEN" })).paths).toEqual([]);
  expect((await refusal(client.call("mcp.repoFiles", { project }))).code).toBe("outside_folder");
});

test("a failed change keeps the saved values and a later change drops only the retired name", async () => {
  await launch();
  const peer = await connect();
  const { client } = peer;
  const transport = {
    kind: "command" as const,
    command: "tool",
    args: [],
    env: {},
    secretEnv: ["FIRST", "SECOND"],
  };
  const {
    server: { id },
  } = await client.call("mcp.add", { ...notes, transport });
  const value = randomUUID();
  await client.call("mcp.setSecret", { id, kind: "env", name: "FIRST", value });
  const folder = join(dataDir, "mcp", "secrets", id);
  const first = join(folder, "env-FIRST");
  const second = join(folder, "env-SECOND");
  mkdirSync(second);
  const error = await refusal(
    client.call("mcp.update", { id, transport: { ...transport, secretEnv: [] } }),
  );
  expect(existsSync(first)).toBe(true);
  expect(readFileSync(first, "utf8") === value).toBe(true);
  expect(error.code).toBe("invalid_params");
  expect((await snapshot(peer)).servers[0]?.transport).toMatchObject({
    secretEnv: [
      { name: "FIRST", set: true },
      { name: "SECOND", set: false },
    ],
  });
  rmSync(second, { recursive: true });
  await client.call("mcp.setSecret", { id, kind: "env", name: "SECOND", value: randomUUID() });
  await client.call("mcp.update", { id, transport: { ...transport, secretEnv: ["SECOND"] } });
  expect(existsSync(first)).toBe(false);
  expect(existsSync(second)).toBe(true);
});

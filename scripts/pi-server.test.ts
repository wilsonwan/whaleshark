import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  folder,
  home,
  known,
  kinds,
  root,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
  waitUntilGone,
} from "../apps/server/src/test-session-server.ts";
import { residentBytes, withTimeout } from "../apps/server/src/test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

async function open() {
  const server = await start("pi");
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "pi", project);
  return { server, client, project, session };
}

test.each([
  ["pi", "ready"],
  ["pi-old", "outdated"],
  ["pi-missing", "missing"],
  ["pi-signed-out", "signed-out"],
])("%s reports %s without disclosing sign-in output", async (setup, state) => {
  const dir = join(home, ".pi/agent");
  mkdirSync(dir, { recursive: true });
  const settings = join(dir, "settings.json");
  const original = '{"defaultProvider":"example"}';
  writeFileSync(settings, original);
  const server = await start(setup);
  const client = await connect();
  const reply = await client.client.call("agents.list", {});
  expect(reply.agents).toMatchObject([
    {
      id: "pi",
      name: "Pi",
      state,
      tools: false,
      permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    },
  ]);
  expect(JSON.stringify([reply, client.events, server.stderr()])).not.toContain(
    "synthetic-private-auth-output",
  );
  await stop(server);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    if (file.isFile())
      expect(
        readFileSync(join(file.parentPath, file.name)).includes("synthetic-private-auth-output"),
      ).toBe(false);
  }
  expect(readFileSync(settings, "utf8")).toBe(original);
  expect(readdirSync(home, { recursive: true })).toEqual([
    ".pi",
    ".pi/agent",
    ".pi/agent/settings.json",
  ]);
});

test("the production entry lists Pi and starts an empty session", async () => {
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pi"), '#!/bin/sh\n[ "$1" = "--version" ] || exit 1\necho 1.10.0\n', {
    mode: 0o755,
  });
  const server = await start("production", { PATH: bin, SHELL: "/bin/false" });
  const client = await connect();
  const { agents } = await client.client.call("agents.list", {});
  expect(agents.find((a) => a.id === "pi")).toMatchObject({ state: "ready", version: "1.10.0" });
  expect(await startSession(client, "pi")).toBeTruthy();
  expect(server.stderr()).not.toContain("Started the agent process");
});

test("one Pi serves messages, all built-ins, failed tools and extension UI", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "default")).toBe("done");
  const items = known(await timeline(client, session));
  expect(kinds(items)).toEqual([
    "user",
    "thinking",
    "agent",
    "tool:command",
    "tool:edit",
    "tool:edit",
    "tool:read",
    "tool:search",
    "tool:search",
    "tool:search",
    "agent",
  ]);
  expect(items[1]).toMatchObject({ text: "firstsecondthird", streaming: false });
  expect(items[2]).toMatchObject({
    text: expect.stringContaining("```ts"),
    author: "Pi",
    model: null,
  });
  expect(items[3]).toMatchObject({
    status: "done",
    tool: { command: "pwd", output: "here", exitCode: 0 },
  });
  expect(items[4]).toMatchObject({
    tool: {
      changes: [{ change: "modified", hunks: [{ lines: [{ text: "red" }, { text: "blue" }] }] }],
    },
  });
  expect(items[5]).toMatchObject({ tool: { changes: [{ change: "modified", hunks: [] }] } });
  expect(items[6]).toMatchObject({ tool: { path: "notes.txt", lines: null } });
  expect(items.slice(7, 10)).toMatchObject([
    { tool: { query: "search", path: "notes.txt", output: "match" } },
    { tool: { query: "*.ts", path: null } },
    { tool: { query: "ls" } },
  ]);
  expect(await turn(client, session, "blocks")).toBe("done");
  expect(kinds(await timeline(client, session)).slice(-5)).toEqual([
    "user",
    "agent",
    "agent",
    "tool:read",
    "agent",
  ]);
  expect(await turn(client, session, "errors")).toBe("done");
  expect(known(await timeline(client, session)).slice(-3)).toMatchObject([
    { status: "failed", tool: { exitCode: 1 } },
    { status: "failed", tool: { name: "extension", input: '{"x":1}', output: "error" } },
    { text: "finished" },
  ]);
  expect(await turn(client, session, "ui")).toBe("done");
  expect(known(await timeline(client, session)).slice(-3)).toMatchObject([
    { kind: "notice", text: "Notice" },
    { kind: "notice", text: expect.stringContaining("cannot show") },
    { text: "cancelled" },
  ]);
  expect(agentPids(server, session)).toHaveLength(1);
  expect(readdirSync(home)).toEqual(["pi-sessions"]);
});

test("handled, queued, refused, provider and retry failures settle and allow another turn", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "handled")).toBe("done");
  expect(kinds(await timeline(client, session))).toEqual(["user"]);
  for (const [script, error] of [
    ["queued", "Pi did not start the turn."],
    ["refused", "Prompt refused"],
    ["fail", "Provider has no credentials"],
    ["retry-fail", "Retries exhausted"],
  ]) {
    expect(await turn(client, session, script!)).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      outcome: "failed",
      error,
    });
  }
  expect(await turn(client, session, "extension-error")).toBe("done");
  expect(server.stderr()).toContain('Pi extension "test.ts" failed on "tool_call"');
  expect(server.stderr()).not.toContain("private");
  expect(server.stderr().match(/Pi retry /g)).toHaveLength(2);
});

test("malformed and late output stays off the timeline and does not block another turn", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "malformed")).toBe("done");
  expect(known(await timeline(client, session)).slice(1)).toMatchObject([
    { text: "a\u2028b\u2029c" },
    { text: "recovered" },
  ]);
  expect(server.stderr()).toContain("over 16 MiB");
  expect(readFileSync(join(dataDir, "logs/agents.log"), "utf8")).toContain(
    "17825792 bytes left out",
  );
  expect(await turn(client, session, "late")).toBe("done");
  expect(await turn(client, session, "history")).toBe("done");
  expect(known(await timeline(client, session)).slice(3)).toMatchObject([
    { kind: "user" },
    { kind: "user" },
    { text: "2" },
  ]);
  expect(server.stderr().match(/Dropped 2 Pi records after turn 2 ended/g)).toHaveLength(1);
});

test("trust changes restart Pi with its own store and the same session", async () => {
  const { client, session, server, project } = await open();
  async function environment() {
    expect(await turn(client, session, "env")).toBe("done");
    const item = known(await timeline(client, session)).at(-1);
    if (item?.kind !== "agent") throw Error("Missing environment");
    return JSON.parse(item.text) as { args: string[]; folder: string; names: string[] };
  }
  expect(await environment()).toMatchObject({
    folder,
    args: ["--mode", "rpc", "--approve"],
    names: expect.arrayContaining(["HOME"]),
  });
  const [reference] = readdirSync(join(home, "pi-sessions"));
  mkdirSync(join(folder, ".pi"));
  writeFileSync(join(folder, ".pi/settings.json"), '{"sessionDir":"here"}');
  await client.client.call("projects.setTrust", { project, trust: "untrusted" });
  expect((await environment()).args).toEqual([
    "--mode",
    "rpc",
    "--no-approve",
    "--no-context-files",
    "--session-dir",
    join(home, ".pi/agent/sessions"),
    "--session",
    reference,
  ]);
  expect(agentPids(server, session)).toHaveLength(2);
});

test("a crash and a clean exit both resume, a missing session is forgotten", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "crash")).toBe("error");
  expect(known(await timeline(client, session)).slice(1)).toMatchObject([
    { streaming: false, text: "partial" },
    { status: "cancelled" },
    { outcome: "failed", error: expect.stringContaining("exit code 1") },
  ]);
  expect(await turn(client, session, "history")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({ text: "1" });
  for (const remove of [false, true]) {
    expect(await turn(client, session, "exit")).toBe("done");
    const pid = agentPids(server, session).at(-1)!;
    await server.waitForLog(new RegExp(`process ${pid} .* ended with exit code 0`));
    if (remove) {
      rmSync(join(home, "pi-sessions"), { recursive: true });
      expect(await turn(client, session, "history")).toBe("error");
      expect(server.stderr()).toContain("Cleared the agent's reference");
    }
    expect(await turn(client, session, "history")).toBe("done");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      text: remove ? "0" : "3",
    });
  }
});

test.each(["slow", "queued-abort", "deaf"])(
  "stop %s once, then resume",
  async (script) => {
    const { client, session, server } = await open();
    await client.client.call("sessions.send", { session, text: script });
    await waitForAgentItem(client, session);
    const before = Date.now();
    await client.client.call("sessions.stop", { session });
    expect(Date.now() - before).toBeLessThan(6000);
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items.at(-1)).toMatchObject({ outcome: "stopped" });
    if (script === "queued-abort")
      expect(items[1]).toMatchObject({ text: expect.stringContaining("clear_queue first") });
    if (script === "deaf") {
      expect(server.stderr()).toContain("within 5 seconds of the stop");
      await waitUntilGone(agentPids(server, session)[0]!);
    }
    expect(await turn(client, session, "history")).toBe("done");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({ text: "1" });
    expect(agentPids(server, session)).toHaveLength(script === "deaf" ? 2 : 1);
  },
  20000,
);

test("two Pi conversations survive server restart independently, including an interrupted stream", async () => {
  const { client, session, server, project } = await open();
  const second = await startSession(client, "pi", project);
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
  expect(await turn(client, second, "blocks")).toBe("done");
  const previous = await timeline(client, second);
  expect(states(client, session).at(-1)).toBe("working");
  const before = Date.now();
  await stop(server);
  expect(Date.now() - before).toBeLessThan(5000);
  for (const id of [session, second]) await waitUntilGone(agentPids(server, id)[0]!);
  await start("pi");
  const next = await connect();
  expect(known(await timeline(next, session)).at(-1)).toMatchObject({ outcome: "interrupted" });
  for (const id of [session, second]) {
    expect(await turn(next, id, "history")).toBe("done");
    expect(known(await timeline(next, id)).at(-1)).toMatchObject({ text: "1" });
  }
  expect((await timeline(next, second)).slice(0, -2)).toEqual(previous);
  expect(readdirSync(join(home, "pi-sessions"))).toHaveLength(2);
}, 15000);

test("64 MiB streams under a 96 MiB heap limit while another client can ping", async () => {
  const server = await start("pi", { NODE_OPTIONS: "--max-old-space-size=96" });
  const client = await connect();
  const other = await connect();
  const session = await startSession(client, "pi");
  const pid = server.child.pid!;
  const baseline = residentBytes(pid);
  await client.client.call("sessions.send", { session, text: "flood" });
  await waitForAgentItem(client, session);
  expect(states(client, session).at(-1)).toBe("working");
  await withTimeout(other.client.call("ping", {}), 5000, "a ping during Pi output");
  await waitForState(client, session, "done", 0, 60000);
  expect(residentBytes(pid) - baseline).toBeLessThan(256 * 1024 * 1024);
  const items = known(await timeline(client, session));
  let bytes = 0;
  for (const item of items)
    if (item.kind === "agent") {
      expect(item.streaming).toBe(false);
      bytes += Buffer.byteLength(item.text);
      expect(/^[a]+$/.test(item.text)).toBe(true);
    }
  expect(bytes).toBe(64 * 1024 * 1024);
  const command = items.at(-2);
  expect(command).toMatchObject({
    kind: "tool",
    tool: { outputTruncated: true, output: expect.stringMatching(/end$/) },
  });
  expect(items.at(-1)).toMatchObject({ tool: { changes: [{ hunks: [] }] } });
  expect(server.stderr()).toContain("exceeds 1 MiB");
}, 90000);

test("a crash between turns leaves the completed turn intact and the next send resumes", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "idle-crash")).toBe("done");
  const pid = agentPids(server, session)[0]!;
  await server.waitForLog(new RegExp(`process ${pid} .* ended with exit code 1`));
  await waitUntilGone(-pid);
  expect(await turn(client, session, "history")).toBe("done");
  expect(kinds(await timeline(client, session))).toEqual(["user", "agent", "user", "agent"]);
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({ text: "1" });
  expect(agentPids(server, session)).toHaveLength(2);
}, 15000);

test("a stop during startup sends no prompt and leaves one stopped turn", async () => {
  const { client, session } = await open();
  const sent = client.client.call("sessions.send", { session, text: "slow" });
  const stopped = client.client.call("sessions.stop", { session });
  await Promise.all([sent, stopped]);
  expect(known(await timeline(client, session))).toMatchObject([
    { kind: "user" },
    { kind: "turn-end", outcome: "stopped" },
  ]);
  expect(await turn(client, session, "history")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({ text: "0" });
});

test("closing gives Pi two seconds after EOF before killing an unresponsive group", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "stubborn")).toBe("done");
  const pid = agentPids(server, session)[0]!;
  const before = Date.now();
  await stop(server);
  expect(Date.now() - before).toBeGreaterThanOrEqual(1900);
  expect(server.stderr()).toContain("ended with signal SIGKILL");
  await waitUntilGone(-pid);
}, 12000);

test("an exit immediately after the first settlement resumes the same history", async () => {
  const { client, session, server } = await open();
  expect(await turn(client, session, "fast-exit")).toBe("done");
  const pid = agentPids(server, session)[0]!;
  await server.waitForLog(new RegExp(`process ${pid} .* ended with exit code 0`));
  expect(await turn(client, session, "history")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({ text: "1" });
});

test("a dropped message end keeps both assistant messages on the timeline", async () => {
  const { client, session } = await open();
  expect(await turn(client, session, "missing-end")).toBe("done");
  expect(known(await timeline(client, session)).slice(1)).toMatchObject([
    { text: "first", streaming: false },
    { text: "second", streaming: false },
  ]);
});

test("a settlement without a newline cannot hide an exit failure", async () => {
  const { client, session } = await open();
  expect(await turn(client, session, "unfinished")).toBe("error");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("exit code 1"),
  });
});

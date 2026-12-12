import {
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vite-plus/test";
import { conversationGoneText } from "./sessions.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  isRunning,
  kinds,
  known,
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
} from "./test-session-server.ts";
import { residentBytes, withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const launch = (setup = "opencode", env: Record<string, string> = {}) =>
  start(setup, { WHALESHARK_TERMINAL_HOST: "detached", ...env });

async function conversation() {
  const server = await launch();
  const client = await connect();
  const session = await startSession(client, "opencode");
  return { server, client, session };
}

function reference(session: string) {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    return db.prepare("SELECT agent_reference FROM sessions WHERE id = ?").get(session)
      ?.agent_reference as string | null;
  } finally {
    db.close();
  }
}

function passwordFor(pid: number) {
  const variable = readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .find((name) => name.startsWith("OPENCODE_PASSWORD="));
  const password = variable?.slice("OPENCODE_PASSWORD=".length);
  if (!password || !/^[a-zA-Z0-9_-]{43}$/.test(password))
    throw new Error("Expected a 32-byte base64url password");
  return password;
}

test.each([
  ["opencode", "ready", "2.5.1", null],
  [
    "opencode-old",
    "outdated",
    "1.9.0",
    "OpenCode 1.9.0 is older than 2.5.1, the oldest version Whaleshark supports. Update OpenCode, then check again.",
  ],
  [
    "opencode-missing",
    "missing",
    null,
    "OpenCode is not installed on this machine. Install it, then check again.",
  ],
  [
    "opencode-unknown",
    "unknown",
    null,
    "Whaleshark could not read the version of OpenCode. Check that OpenCode runs, then check again.",
  ],
] as const)(
  "agents.list with %s only checks the version",
  async (setup, state, version, message) => {
    const server = await launch(setup);
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "opencode")).toEqual({
      id: "opencode",
      name: "OpenCode",
      tools: false,
      permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
      capabilities: {
        models: false,
        compact: false,
        contextUsage: false,
        limits: false,
        limitStop: false,
        spendReset: false,
        steer: false,
        images: false,
        files: false,
        commands: false,
      },
      state,
      version,
      message,
    });
    expect(server.stderr()).not.toContain("Started the agent process");
  },
);

test("production lists OpenCode and starts an idle session with only the version available", async () => {
  const shell = join(root, "login-shell");
  writeFileSync(shell, '#!/bin/sh\nexec /bin/sh -c "$3"\n', { mode: 0o700 });
  const bin = join(home, ".opencode", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "opencode"),
    '#!/bin/sh\n[ "$1" = --version ] && echo "opencode v2.5.1"\n',
    { mode: 0o700 },
  );
  const tools = join(root, "tools");
  mkdirSync(tools);
  symlinkSync("/usr/bin/env", join(tools, "env"));
  const server = await launch("production", { SHELL: shell, PATH: tools });
  const client = await connect();
  const { agents } = await client.client.call("agents.list", {});
  expect(agents.find((agent) => agent.id === "opencode")).toMatchObject({
    state: "ready",
    version: "2.5.1",
  });
  const session = await startSession(client, "opencode");
  expect(states(client, session)).toEqual(["idle"]);
  expect(agentPids(server, session)).toEqual([]);
});

test("an untrusted project fails before OpenCode starts", async () => {
  const server = await launch();
  const client = await connect();
  const project = await addProject(client, "untrusted");
  const session = await startSession(client, "opencode", project);
  expect(await turn(client, session, "default")).toBe("error");
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    outcome: "failed",
    error:
      "OpenCode cannot run in a project that is not trusted yet. Trust the project, then send the message again.",
  });
  expect(agentPids(server, session)).toEqual([]);
});

test("deltas and whole parts settle to the same items over one private connection", async () => {
  const { server, client, session } = await conversation();
  expect(agentPids(server, session)).toEqual([]);
  for (const script of ["default", "nodelta"]) {
    const from = (await timeline(client, session)).length;
    expect(await turn(client, session, script)).toBe("done");
    const items = (await timeline(client, session)).slice(from);
    checkOrder(items);
    expect(items).toMatchObject([
      { kind: "user", text: script },
      { kind: "thinking", text: "Thinking", streaming: false },
      { kind: "agent", author: "OpenCode", model: "example", text: "Reading", streaming: false },
      {
        kind: "tool",
        status: "done",
        tool: {
          kind: "command",
          command: "cat notes.txt",
          output: "one\ntwo\n",
          exitCode: 0,
          outputTruncated: false,
        },
      },
      { kind: "agent", author: "OpenCode", text: "Finished", streaming: false },
    ]);
  }
  expect(agentPids(server, session)).toHaveLength(1);
  expect(server.stderr()).not.toMatch(/cat notes|Reading|Finished|Dropped an event/);
  const log = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  expect(log).toContain("/prompt");
  expect(log).toContain("session.text.delta");
  expect(log).not.toContain("Authorization");
});

test("env shows the trusted folder, loopback arguments and allow-all ruleset", async () => {
  await launch("opencode", { WHALESHARK_CANARY: "private-value" });
  const client = await connect();
  const session = await startSession(client, "opencode");
  expect(await turn(client, session, "env")).toBe("done");
  const reply = known(await timeline(client, session)).at(-1);
  if (reply?.kind !== "agent") throw new Error("Missing env reply");
  const data = JSON.parse(reply.text);
  expect(
    JSON.stringify(data.args) ===
      JSON.stringify(["serve", "--hostname", "127.0.0.1", "--port", "0"]),
  ).toBe(true);
  expect(data.location).toEqual({ directory: folder });
  expect(data.folder).toBe(folder);
  expect(data.agent).toBe("build");
  expect(data.permissions).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
  expect(data.names).toEqual(
    expect.arrayContaining(["WHALESHARK_CANARY", "HOME", "OPENCODE_PASSWORD"]),
  );
  expect(reply.text.includes("private-value")).toBe(false);
});

test("the private password stays out of arguments, replies, logs and all stored files", async () => {
  const { server, client, session } = await conversation();
  expect(await turn(client, session, "default")).toBe("done");
  const [pid] = agentPids(server, session);
  const password = passwordFor(pid);
  const credential = Buffer.from("opencode:" + password).toString("base64");
  const escaped = Array.from(
    password,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  ).join("");
  const leaked = (bytes: Buffer | string) =>
    [password, credential, escaped, password.slice(0, 20), password.slice(20)].some((value) =>
      bytes.includes(value),
    );
  expect(leaked(readFileSync(`/proc/${pid}/cmdline`))).toBe(false);
  expect(await turn(client, session, "echoes")).toBe("done");
  const echo = known(await timeline(client, session)).slice(-2);
  expect(echo.some((item) => item.kind === "agent" && item.text === "[hidden]")).toBe(true);
  expect(
    echo.some(
      (item) =>
        item.kind === "tool" &&
        item.tool.kind === "other" &&
        item.tool.input === '{"[hidden]":true}',
    ),
  ).toBe(true);
  expect(await turn(client, session, "secret")).toBe("error");
  const items = await timeline(client, session);
  expect(leaked(JSON.stringify(items))).toBe(false);
  expect(items.at(-1)).toMatchObject({ error: "Rejected [hidden] and [hidden]" });
  await stop(server);
  expect(leaked(server.stderr() + server.stdout())).toBe(false);
  expect(
    readFileSync(join(dataDir, "logs", "agents.log"), "utf8").includes("stderr: key [hidden]"),
  ).toBe(true);
  for (const dir of [dataDir, home]) {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      expect(leaked(entry.name)).toBe(false);
      if (entry.isFile())
        expect(leaked(readFileSync(join(entry.parentPath, entry.name)))).toBe(false);
    }
  }
  expect(
    readFileSync(join(dataDir, "logs", "agents.log"), "utf8").includes(
      "stderr: echo [hidden] and [hidden]",
    ),
  ).toBe(true);
});

test("a tool can fail without failing its turn and a child session contributes only its parent's tool", async () => {
  const { client, session } = await conversation();
  expect(await turn(client, session, "errors")).toBe("done");
  expect(await turn(client, session, "subagent")).toBe("done");
  expect(await turn(client, session, "fail")).toBe("error");
  expect(await timeline(client, session)).toMatchObject([
    { kind: "user" },
    { kind: "tool", status: "failed", tool: { kind: "command", output: "No such file" } },
    { kind: "user" },
    { kind: "tool", status: "done", tool: { kind: "other", name: "task", output: "Result" } },
    { kind: "user" },
    { kind: "turn-end", outcome: "failed", error: "No provider available." },
  ]);
});

test("the adapter rejects a permission request and cancels a form without asking the client", async () => {
  const { server, client, session } = await conversation();
  expect(await turn(client, session, "requests")).toBe("done");
  expect(kinds(await timeline(client, session))).toEqual(["user"]);
  expect(server.stderr().match(/Rejected an OpenCode permission request/g)).toHaveLength(1);
  expect(server.stderr().match(/Cancelled an OpenCode form/g)).toHaveLength(1);
});

test("early, malformed and late events cannot settle a different turn or spoil the next answer", async () => {
  const { server, client, session } = await conversation();
  for (const script of ["early", "malformed", "late", "shape", "idle"]) {
    expect(await turn(client, session, script), script).toBe("done");
    if (script === "late") await server.waitForLog(/OpenCode sent events after the turn ended/);
  }
  const items = known(await timeline(client, session));
  expect(kinds(items)).toEqual(Array(5).fill(["user", "agent"]).flat());
  expect(items.filter((item) => item.kind === "agent").map((item) => item.text)).toEqual([
    "Hello",
    "Still here",
    "Hello",
    "Hello",
    "Hello",
  ]);
  const log = server.stderr();
  expect(log).toContain("an OpenCode event before the turn");
  expect(log).toContain("invalid JSON from OpenCode");
  expect(log).toContain(`OpenCode event over 16 MiB (${17 * 1024 * 1024} bytes)`);
  expect(log).toContain("unexpected OpenCode reply");
  expect(log.match(/OpenCode sent events after the turn ended/g)).toHaveLength(1);
  expect(readFileSync(join(dataDir, "logs", "agents.log"), "utf8")).toContain("Too late");
  expect(await turn(client, session, "idle-only")).toBe("done");
});

test.each(["before", "between", "after", "live"])(
  "a stream loss (%s) rebuilds two pages once in order, including any continuing text",
  async (position) => {
    const { server, client, session } = await conversation();
    expect(await turn(client, session, `drop-stream ${position}`)).toBe("done");
    expect(await timeline(client, session)).toMatchObject([
      { kind: "user" },
      { kind: "agent", text: "First", streaming: false },
      {
        kind: "tool",
        status: "done",
        tool: { kind: "command", command: "cat notes.txt", output: "one\ntwo\n" },
      },
      { kind: "agent", text: "Last", streaming: false },
    ]);
    expect(server.stderr().match(/Reconnecting to OpenCode/g)).toHaveLength(1);
    expect(server.stderr()).not.toContain("Dropped an event");
    expect(await turn(client, session, "idle")).toBe("done");
  },
);

test.each([
  ["loop", "Whaleshark lost touch with OpenCode's server."],
  ["denied", "OpenCode's server refused Whaleshark's password."],
])("%s fails the turn, closes the server and keeps the reference", async (script, error) => {
  const { server, client, session } = await conversation();
  expect(await turn(client, session, script)).toBe("error");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ outcome: "failed", error });
  const [pid] = agentPids(server, session);
  await waitUntilGone(pid);
  if (script === "loop") expect(server.stderr().match(/Reconnecting to OpenCode/g)).toHaveLength(5);
  const saved = reference(session);
  expect(saved).toMatch(/^ses_/);
  expect(await turn(client, session, "history")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ text: `Resumed ${saved}` });
});

test.each(["exit", "crash"])(
  "after %s the next turn resumes without replaying earlier output",
  async (script) => {
    const { server, client, session } = await conversation();
    expect(await turn(client, session, script)).toBe(script === "exit" ? "done" : "error");
    const [pid] = agentPids(server, session);
    await server.waitForLog(new RegExp(`The agent process ${pid} of session ${session} ended`));
    const first = await timeline(client, session);
    if (script === "crash") {
      expect(first).toMatchObject([
        { kind: "user" },
        { kind: "agent", text: "Working", streaming: false },
        { kind: "tool", status: "cancelled" },
        {
          kind: "turn-end",
          outcome: "failed",
          error: "The agent stopped unexpectedly with exit code 1",
        },
      ]);
    }
    const saved = reference(session);
    expect(saved).toMatch(/^ses_/);
    expect(await turn(client, session, "history")).toBe("done");
    expect((await timeline(client, session)).slice(first.length)).toMatchObject([
      { kind: "user" },
      { kind: "agent", text: `Resumed ${saved}` },
    ]);
    expect(agentPids(server, session)).toHaveLength(2);
  },
);

test("a missing conversation clears its reference and the next send starts a new one", async () => {
  const { server, client, session } = await conversation();
  expect(await turn(client, session, "exit")).toBe("done");
  await stop(server);
  const saved = reference(session) as string;
  unlinkSync(join(home, ".opencode-stand-in", saved));
  await launch();
  const again = await connect();
  expect(await turn(again, session, "history")).toBe("error");
  expect((await timeline(again, session)).at(-1)).toMatchObject({
    outcome: "failed",
    error: conversationGoneText,
  });
  expect(reference(session)).toBeNull();
  expect(await turn(again, session, "history")).toBe("done");
  expect((await timeline(again, session)).at(-1)).toMatchObject({ text: "New session" });
  expect(reference(session)).not.toBe(saved);
});

test("SIGTERM interrupts the turn and a restart leaves the conversation stopped until the next send", async () => {
  const { server, client, session } = await conversation();
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
  const [pid] = agentPids(server, session);
  const saved = reference(session);
  await withTimeout(stop(server), 5000, "shutdown during a turn");
  await waitUntilGone(pid);
  const next = await launch();
  const again = await connect();
  expect((await entityData(again, "session", session)).state).toBe("stopped");
  expect((await timeline(again, session)).at(-1)).toMatchObject({ outcome: "interrupted" });
  expect(agentPids(next, session)).toEqual([]);
  expect(await turn(again, session, "history")).toBe("done");
  expect((await timeline(again, session)).at(-1)).toMatchObject({ text: `Resumed ${saved}` });
});

test("two sessions have separate processes, passwords and timelines and stop independently", async () => {
  const { server, client, session } = await conversation();
  const project = (await entityData(client, "session", session)).project;
  const second = await startSession(client, "opencode", project);
  for (const id of [session, second])
    await client.client.call("sessions.send", { session: id, text: "slow " + id });
  await Promise.all([waitForAgentItem(client, session), waitForAgentItem(client, second)]);
  const [firstPid] = agentPids(server, session);
  const [secondPid] = agentPids(server, second);
  expect(firstPid).not.toBe(secondPid);
  expect(passwordFor(firstPid) === passwordFor(secondPid)).toBe(false);
  expect(reference(session)).not.toBe(reference(second));
  await client.client.call("sessions.stop", { session });
  expect(states(client, session).at(-1)).toBe("stopped");
  expect(states(client, second).at(-1)).toBe("working");
  expect(isRunning(secondPid)).toBe(true);
  await client.client.call("sessions.stop", { session: second });
  for (const id of [session, second]) {
    const items = await timeline(client, id);
    checkOrder(items);
    expect(items).toMatchObject([
      { kind: "user", text: "slow " + id },
      { kind: "agent", streaming: false, text: "Working" },
      { kind: "turn-end", outcome: "stopped" },
    ]);
  }
  expect(await turn(client, session, "idle")).toBe("done");
  expect(agentPids(server, session)).toEqual([firstPid]);
});

test("stopping a deaf server ends its process after five seconds", async () => {
  const { server, client, session } = await conversation();
  await client.client.call("sessions.send", { session, text: "deaf" });
  await waitForAgentItem(client, session);
  const [pid] = agentPids(server, session);
  await client.client.call("sessions.stop", { session });
  expect(states(client, session).at(-1)).toBe("stopped");
  expect(server.stderr()).toContain("it did not end its turn within 5 seconds of the stop");
  await waitUntilGone(pid);
});

test("a flood keeps all text and the end of command output while another client gets a reply", async () => {
  const { server, client, session } = await conversation();
  const other = await connect();
  const pid = server.child.pid as number;
  const before = residentBytes(pid);
  await client.client.call("sessions.send", { session, text: "flood" });
  await waitForAgentItem(client, session);
  let peak = before;
  do {
    await withTimeout(other.client.call("ping", {}), 5000, "ping during flood");
    peak = Math.max(peak, residentBytes(pid));
  } while (states(client, session).at(-1) === "working");
  expect(peak - before).toBeLessThan(512 * 1024 * 1024);
  await waitForState(client, session, "done");
  const items = known(await timeline(client, session));
  checkOrder(items);
  const replies = items.filter((item) => item.kind === "agent");
  expect(replies.length).toBeGreaterThan(1);
  expect(replies.every((reply) => !reply.streaming && /^x+$/.test(reply.text))).toBe(true);
  expect(replies.reduce((sum, reply) => sum + reply.text.length, 0)).toBe(9 * 1024 * 1024);
  const last = items.at(-1);
  if (last?.kind !== "tool" || last.tool.kind !== "command") throw new Error("No command");
  expect(last.tool.outputTruncated).toBe(true);
  expect(last.tool.output?.endsWith("yyyend")).toBe(true);
});

test.each(["stop", "shutdown", "deaf"])(
  "%s ends the foreground process even when it ignores EOF and SIGTERM",
  async (action) => {
    const server = await launch(action === "deaf" ? "opencode-foreground" : "opencode-starting");
    const client = await connect();
    const session = await startSession(client, "opencode");
    await client.client.call("sessions.send", { session, text: "deaf" });
    if (action === "deaf") await waitForAgentItem(client, session);
    else
      await vi.waitFor(
        () => expect(Number(readFileSync(join(home, "starting-pid"), "utf8"))).toBeGreaterThan(0),
        { timeout: 10000 },
      );
    const [pid] = agentPids(server, session);
    try {
      if (action === "stop") {
        await client.client.call("sessions.stop", { session });
        expect(states(client, session).at(-1)).toBe("stopped");
      } else await stop(server);
      expect(isRunning(pid)).toBe(false);
      expect(server.stderr()).toContain("agent process group " + pid);
    } finally {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  },
);

test("a send straight after a refused password resumes on a new process", async () => {
  const server = await launch("opencode-foreground");
  const client = await connect();
  const session = await startSession(client, "opencode");
  try {
    expect(await turn(client, session, "denied")).toBe("error");
    const saved = reference(session);
    expect(await turn(client, session, "history")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Resumed " + saved });
    expect(agentPids(server, session)).toHaveLength(2);
  } finally {
    await stop(server);
    for (const pid of agentPids(server, session)) if (isRunning(pid)) process.kill(pid, "SIGKILL");
  }
});

test("a session from a different folder is treated as a missing conversation", async () => {
  const { server, client, session } = await conversation();
  expect(await turn(client, session, "exit")).toBe("done");
  await stop(server);
  const path = join(home, ".opencode-stand-in", reference(session) as string);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  stored.location.directory = home;
  writeFileSync(path, JSON.stringify(stored));
  await launch();
  const again = await connect();
  expect(await turn(again, session, "history")).toBe("error");
  expect(reference(session)).toBeNull();
  expect((await timeline(again, session)).at(-1)).toMatchObject({ error: conversationGoneText });
  expect(
    readFileSync(join(dataDir, "logs", "agents.log"), "utf8").match(/\/prompt /g),
  ).toHaveLength(1);
});

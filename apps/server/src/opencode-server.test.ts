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
import type { Answer, PermissionMode } from "@whaleshark/protocol";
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
  refusal,
  root,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { residentBytes, withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const launch = (setup = "opencode", env: Record<string, string> = {}) =>
  start(setup, { WHALESHARK_TERMINAL_HOST: "detached", ...env });

async function conversation(mode: PermissionMode = "full-access") {
  const server = await launch();
  const client = await connect();
  const session = await startSession(client, "opencode", undefined, mode);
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
      setup: expect.objectContaining({ install: expect.any(Object) }),
      tools: false,
      permissionModes: [
        { mode: "ask", enforcedBy: "agent" },
        { mode: "accept-edits", enforcedBy: "agent" },
        { mode: "full-access", enforcedBy: "agent" },
      ],
      capabilities: {
        models: true,
        compact: true,
        contextUsage: true,
        limits: true,
        limitStop: true,
        spendReset: false,
        subagents: false,
        stopSubagent: false,
        relayedServers: false,
        steer: true,
        images: true,
        files: true,
        commands: true,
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

async function ask(client: ProtocolClient, session: string, text: string, count = 1) {
  await client.client.call("sessions.send", { session, text });
  return vi.waitFor(
    async () => {
      const open = known(await timeline(client, session))
        .filter((item) => item.kind === "request")
        .filter((item) => item.outcome === "open");
      expect(open).toHaveLength(count);
      return open;
    },
    { timeout: 10000 },
  );
}

const allow: Answer = { kind: "approval", choice: "once" };
const deny: Answer = { kind: "approval", choice: "reject" };
const dismiss: Answer = { kind: "question", answers: null };

function answer(client: ProtocolClient, session: string, request: string, answer: Answer) {
  return client.client.call("sessions.answer", { session, request, answer });
}

function replies(session: string) {
  return readFileSync(join(home, ".opencode-stand-in", reference(session) + ".replies"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

const modes = ["ask", "accept-edits", "full-access"] as const;
test.each(modes)(
  "requests in %s reach a person even when the mode would allow the tool",
  async (mode) => {
    const { client, session } = await conversation(mode);
    const [permission, question] = await ask(client, session, "requests", 2);
    expect(permission.details).toEqual({
      kind: "approval",
      title: "shell",
      reason: null,
      subject: { kind: "command", command: "echo test" },
      choices: [
        { id: "once", label: "Allow once", allows: true },
        { id: "reject", label: "Deny", allows: false },
      ],
    });
    expect(question.details.kind).toBe("question");
    await answer(client, session, permission.request, deny);
    await answer(client, session, question.request, dismiss);
    await waitForState(client, session, "done");
    expect(replies(session)).toEqual([
      { id: "per_test", reply: "reject" },
      { id: "frm_test", reply: null },
    ]);
    expect(readdirSync(home)).toEqual([".opencode-stand-in"]);
  },
);

test("two clients racing to answer send one decision and the other gets request_closed", async () => {
  const { client, session } = await conversation("ask");
  const other = await connect();
  const [request] = await ask(client, session, "ask");
  const results = await Promise.all(
    [client, other].map(async (peer) =>
      answer(peer, session, request.request, deny).then(
        () => "answered",
        (error) => error.failure.code,
      ),
    ),
  );
  expect(new Set(results)).toEqual(new Set(["answered", "request_closed"]));
  await waitForState(client, session, "done");
  expect(replies(session)).toEqual([{ id: "per_test", reply: "reject" }]);
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    kind: "tool",
    status: "declined",
  });
});

test("the second of two approvals can run its tool first", async () => {
  const { client, session } = await conversation("ask");
  const [first, second] = await ask(client, session, "ask-twice", 2);
  await answer(client, session, second.request, allow);
  await vi.waitFor(async () =>
    expect((await timeline(client, session)).at(-1)).toMatchObject({
      status: "done",
      tool: { command: "pwd" },
    }),
  );
  await answer(client, session, first.request, allow);
  await waitForState(client, session, "done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    status: "done",
    tool: { command: "cat notes.txt" },
  });
});

test("a live switch leaves the current request open and changes the next action", async () => {
  const { client, session } = await conversation("ask");
  const [request] = await ask(client, session, "mode");
  await client.client.call("sessions.setMode", { session, mode: "full-access" });
  expect(states(client, session).at(-1)).toBe("needs-you");
  await answer(client, session, request.request, allow);
  await waitForState(client, session, "done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "allow" });
  expect(await turn(client, session, "ask")).toBe("done");
  expect(replies(session)).toHaveLength(1);
});

test("a withdrawn request closes without an answer and a failed delivery fails the turn", async () => {
  const { client, session } = await conversation("ask");
  await client.client.call("sessions.send", { session, text: "ask-other-client" });
  await waitForState(client, session, "done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    kind: "request",
    outcome: "cancelled",
  });
  const [request] = await ask(client, session, "ask-fail");
  await answer(client, session, request.request, allow);
  await waitForState(client, session, "error");
});

test("a question sends underlying values and written text and an external form is deleted", async () => {
  const { server, client, session } = await conversation();
  const [question] = await ask(client, session, "question");
  expect(question.details).toMatchObject({
    questions: [
      {
        text: "Which colour?",
        header: "Colour",
        multiple: false,
        written: false,
        options: [{ label: "Blue", description: "The sea" }],
      },
      { text: "Items", header: null, multiple: true, written: true },
      { text: "note", header: null, options: [], written: true },
    ],
  });
  const submit = (written: string) =>
    answer(client, session, question.request, {
      kind: "question",
      answers: [
        { chosen: ["Blue"], written: null },
        { chosen: ["Two", "One"], written: "extra" },
        { chosen: [], written },
      ],
    });
  expect(await refusal(submit("w".repeat(10001)))).toMatchObject({ code: "invalid_params" });
  const note = "w".repeat(10000);
  await submit(note);
  await waitForState(client, session, "done");
  expect(await turn(client, session, "question-other")).toBe("done");
  expect(replies(session)).toEqual([
    { id: "frm_test", reply: { colour: "b", items: ["2", "1", "extra"], note } },
    { id: "frm_test", reply: null },
  ]);
  const text = "OpenCode asked a question Whaleshark cannot show.";
  expect((await timeline(client, session)).at(-1)).toMatchObject({ kind: "notice", text });
  expect(server.stderr().split(text)).toHaveLength(2);
});

test.each(["ask", "accept-edits"] as const)(
  "the next %s turn picks up denials added while running",
  async (mode) => {
    const { client, session } = await conversation(mode);
    const config = join(home, ".config", "opencode");
    mkdirSync(config, { recursive: true });
    const [request] = await ask(client, session, "ask");
    const user = JSON.stringify({
      permissions: [{ action: "shell", resource: "cat notes.txt", effect: "deny" }],
    });
    writeFileSync(join(config, "opencode.json"), user);
    writeFileSync(
      join(folder, "opencode.json"),
      JSON.stringify({ permissions: [{ action: "edit", resource: "notes.txt", effect: "deny" }] }),
    );
    await answer(client, session, request.request, deny);
    await waitForState(client, session, "done");
    for (const script of ["ask", "ask-edit"]) {
      expect(await turn(client, session, script)).toBe("done");
      expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Denied" });
    }
    expect(readFileSync(join(config, "opencode.json"), "utf8")).toBe(user);
    await client.client.call("sessions.setMode", { session, mode: "full-access" });
    expect(await turn(client, session, "ask-edit")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Allowed" });
  },
);

test("inside edits and outside edits differ, and sessions sharing the folder have independent modes", async () => {
  const { client, session } = await conversation("accept-edits");
  const { project } = await entityData(client, "session", session);
  const second = await startSession(client, "opencode", project, "ask");
  expect(await turn(client, session, "ask-edit")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Allowed" });
  for (const [id, path] of [
    [second, "notes.txt"],
    [session, "../other"],
    [session, "/tmp/other"],
  ]) {
    const [request] = await ask(client, id, "ask-edit " + path);
    expect(request.details).toMatchObject({ subject: { kind: "edit", changes: [{ path }] } });
    await answer(client, id, request.request, deny);
    await vi.waitFor(() => expect(states(client, id).at(-1)).toBe("done"));
  }
});

test.each(["stop", "restart"])(
  "%s cancels a pending request and the next send resumes",
  async (action) => {
    const { client, session, server } = await conversation("ask");
    await ask(client, session, "ask");
    const saved = reference(session);
    let next = client;
    if (action === "restart") {
      await stop(server);
      await launch();
      next = await connect();
    } else await client.client.call("sessions.stop", { session });
    expect(
      known(await timeline(next, session)).filter((item) => item.kind === "request"),
    ).toMatchObject([{ outcome: "cancelled" }]);
    await vi.waitFor(() => expect(replies(session)).toEqual([{ id: "per_test", reply: "reject" }]));
    expect(await turn(next, session, "history")).toBe("done");
    expect(reference(session)).toBe(saved);
  },
);

test("trust changes during and between turns take effect on the next send", async () => {
  const { client, session, server } = await conversation("ask");
  const { project } = await entityData(client, "session", session);
  const [request] = await ask(client, session, "ask");
  await client.client.call("projects.setTrust", { project, trust: "untrusted" });
  await answer(client, session, request.request, allow);
  await waitForState(client, session, "done");
  expect(await turn(client, session, "trust")).toBe("error");
  expect(agentPids(server, session)).toHaveLength(1);
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  expect(await turn(client, session, "trust")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    text: JSON.stringify({ folder, skip: null }),
  });
  expect(agentPids(server, session)).toHaveLength(2);
});

test.each(modes)(
  "create in %s, switch while closed and replace the saved rules on resume",
  async (mode) => {
    const { server, client, session } = await conversation(mode);
    const settings = join(folder, "opencode.json");
    const deny = { action: "shell", resource: "pwd", effect: "deny" };
    writeFileSync(settings, JSON.stringify({ permissions: [deny] }));
    expect(await turn(client, session, "env")).toBe("done");
    const file = join(home, ".opencode-stand-in", reference(session) as string);
    const rules = () => JSON.parse(readFileSync(file, "utf8")).permissions;
    const initial = rules();
    expect(initial[0].effect).toBe(mode === "full-access" ? "allow" : "ask");
    expect(initial.some((r: { action: string }) => r.action === "edit")).toBe(
      mode === "accept-edits",
    );
    if (mode !== "full-access") expect(initial.at(-1)).toEqual(deny);
    else expect(initial).toHaveLength(1);
    const updated = { ...deny, resource: "cat notes.txt" };
    writeFileSync(settings, JSON.stringify({ permissions: [updated] }));
    await stop(server);
    await launch();
    const next = await connect();
    const chosen = modes[(modes.indexOf(mode) + 1) % 3];
    await next.client.call("sessions.setMode", { session, mode: chosen });
    expect(rules()).toEqual(initial);
    expect(await turn(next, session, "env")).toBe("done");
    expect(rules()[0].effect).toBe(chosen === "full-access" ? "allow" : "ask");
    expect(rules().some((r: { action: string }) => r.action === "edit")).toBe(
      chosen === "accept-edits",
    );
    if (chosen !== "full-access") expect(rules().at(-1)).toEqual(updated);
    else expect(rules()).toHaveLength(1);
    writeFileSync(settings, JSON.stringify({ permissions: [deny] }));
    await next.client.call("sessions.setMode", { session, mode: "ask" });
    expect(rules().at(-1)).toEqual(deny);
  },
);

test.each(["refuse-mode", "fail-mode"])(
  "%s only narrows modes on explicit refusal",
  async (script) => {
    const { client, session } = await conversation();
    await turn(client, session, script);
    expect(
      await refusal(client.client.call("sessions.setMode", { session, mode: "ask" })),
    ).toMatchObject({ code: script === "refuse-mode" ? "mode_unavailable" : "agent_unavailable" });
    const { agents } = await client.client.call("agents.list", {});
    expect(agents[0].permissionModes?.some((m) => m.mode === "ask")).toBe(script === "fail-mode");
  },
);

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
        { kind: "agent", text: "Working…", streaming: false },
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
      { kind: "agent", streaming: false, text: "Working…" },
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

test("a pending mode switch is busy, times out, and on late success closes the process", async () => {
  const { client, server, session } = await conversation("ask");
  await client.client.call("sessions.send", { session, text: "late-mode" });
  await waitForAgentItem(client, session);
  const [pid] = agentPids(server, session);
  const pending = refusal(client.client.call("sessions.setMode", { session, mode: "full-access" }));
  await vi.waitFor(
    () =>
      expect(readFileSync(join(dataDir, "logs", "agents.log"), "utf8")).toContain(
        "Waiting to switch mode",
      ),
    { timeout: 5000 },
  );
  expect(
    await refusal(client.client.call("sessions.setMode", { session, mode: "accept-edits" })),
  ).toMatchObject({ code: "session_busy" });
  expect(await pending).toMatchObject({ code: "timed_out" });
  await client.client.call("sessions.stop", { session });
  await server.waitForLog(/mode switch finished after the server gave up/);
  await waitUntilGone(pid);
  expect((await entityData(client, "session", session)).mode).toBe("ask");
});

test.each(["ask", "accept-edits"] as const)(
  "the original stream, recovery, failure and stop scripts in %s",
  async (mode) => {
    const { client, session, server } = await conversation(mode);
    for (const script of [
      "default",
      "nodelta",
      "early",
      "errors",
      "subagent",
      "echoes",
      "malformed",
      "late",
      "shape",
      "idle",
      "idle-only",
      "drop-stream before",
      "drop-stream between",
      "drop-stream after",
      "drop-stream live",
      "flood",
    ]) {
      expect(await turn(client, session, script), script).toBe("done");
    }
    for (const script of ["fail", "secret", "denied", "loop", "crash", "exit"]) {
      expect(await turn(client, session, script), script).toBe(
        script === "exit" ? "done" : "error",
      );
      if (["denied", "loop", "crash", "exit"].includes(script))
        await waitUntilGone(agentPids(server, session).at(-1) as number);
    }
    expect(await turn(client, session, "history")).toBe("done");
    for (const text of ["slow", "deaf"]) {
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text });
      await waitForState(client, session, "working", from);
      await vi.waitFor(
        async () =>
          expect((await timeline(client, session)).at(-1)).toMatchObject({
            kind: "agent",
            streaming: true,
            text: "Working…",
          }),
        { timeout: 10000 },
      );
      if (text === "slow")
        await client.client.call("sessions.setMode", { session, mode: "full-access" });
      await client.client.call("sessions.stop", { session });
      expect(states(client, session).at(-1)).toBe("stopped");
      if (text === "slow") await client.client.call("sessions.setMode", { session, mode });
    }
  },
);

test("the server times out a silent OpenCode prompt in each mode", async () => {
  await launch();
  const client = await connect();
  const project = await addProject(client);
  const sessions = [];
  for (const mode of modes) {
    const session = await startSession(client, "opencode", project, mode);
    sessions.push(session);
    await client.client.call("sessions.send", { session, text: "silent" });
  }
  for (const session of sessions) {
    await waitForState(client, session, "error", 0, 50000);
    expect((await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: "OpenCode did not answer within 30 seconds.",
    });
  }
});

test("a large set of denials is applied at creation and on a switch", async () => {
  const { client, session } = await conversation("accept-edits");
  const permissions = Array.from({ length: 10000 }, (_, i) => ({
    action: "edit",
    resource: "note-" + i,
    effect: "deny",
  }));
  writeFileSync(join(folder, "opencode.json"), JSON.stringify({ permissions }));
  expect(await turn(client, session, "ask-edit note-9999")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Denied" });
  await client.client.call("sessions.setMode", { session, mode: "ask" });
  const saved = JSON.parse(
    readFileSync(join(home, ".opencode-stand-in", reference(session) as string), "utf8"),
  );
  expect(saved.permissions).toHaveLength(10001);
  expect(saved.permissions.at(-1)).toEqual(permissions.at(-1));
});

test("a dropped stream after submission restores the pending approval and form", async () => {
  const { client, session } = await conversation("ask");
  const [permission, question] = await ask(client, session, "drop-requests", 2);
  expect(permission.details.kind).toBe("approval");
  expect(question.details.kind).toBe("question");
  await answer(client, session, permission.request, deny);
  await answer(client, session, question.request, dismiss);
  await waitForState(client, session, "done");
  expect(replies(session)).toEqual([
    { id: "per_test", reply: "reject" },
    { id: "frm_test", reply: null },
  ]);
});

test("stopping a turn with sixteen approvals delivers the interrupt and every rejection", async () => {
  const { client, session } = await conversation("ask");
  await ask(client, session, "ask-sixteen", 16);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  await vi.waitFor(
    () => {
      const received = replies(session);
      expect(received).toHaveLength(16);
      expect(received.every((r) => r.reply === "reject")).toBe(true);
      expect(new Set(received.map((r) => r.id)).size).toBe(16);
    },
    { timeout: 5000 },
  );
});

function listing() {
  return readFileSync(join(home, "listing"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { pid: number; folder: string; config: string });
}

test("one private model listing is shared, leaves no history and ends with its folder", async () => {
  await launch();
  const { client } = await connect();
  const list = () => client.call("agents.models", { agent: "opencode" });
  const first = await list();
  expect(await list()).toEqual(first);
  expect(first.models).toMatchObject([
    {
      id: "test/example",
      default: true,
      thinkingLevels: [{ id: "low" }, { id: "high" }, { id: "refused" }],
    },
    { id: "test/plain", default: false, thinkingLevels: [] },
  ]);
  expect(listing()).toHaveLength(1);
  const [record] = listing();
  expect(isRunning(record.pid)).toBe(false);
  expect(() => readdirSync(record.folder)).toThrow();
  expect(JSON.parse(record.config)).toMatchObject({
    plugins: [],
    policies: [{ action: "mcp.use", effect: "deny", resource: "*" }],
  });
  expect(readdirSync(home)).toEqual(["listing"]);
});

test("server shutdown ends an unanswered model listing", async () => {
  const server = await launch("opencode-models-hang");
  const { client } = await connect();
  const running = client.call("agents.models", { agent: "opencode" }).catch(() => {});
  const [record] = await vi.waitFor(listing, { timeout: 15000 });
  expect(isRunning(record.pid)).toBe(true);
  await stop(server);
  await running;
  await waitUntilGone(record.pid);
  expect(() => readdirSync(record.folder)).toThrow();
});

test("a stored model, a refused change, a concurrent mode switch and a reset on resume", async () => {
  const { server, client, session } = await conversation();
  const choose = (model: string | null, thinkingLevel: string | null) =>
    client.client.call("sessions.setModel", { session, model, thinkingLevel });
  await choose("test/example", "high");
  expect(await turn(client, session, "models")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    model: "example",
    text: expect.stringContaining('"variant":"high"'),
  });
  expect(await refusal(choose("test/example", "refused"))).toMatchObject({
    code: "model_unavailable",
  });
  expect(await entityData(client, "session", session)).toMatchObject({
    model: "test/example",
    thinkingLevel: "high",
  });
  await client.client.call("sessions.send", { session, text: "requests" });
  await waitForOpenRequests(client, session, 2);
  await Promise.all([
    choose("test/plain", null),
    client.client.call("sessions.setMode", { session, mode: "ask" }),
  ]);
  expect(await waitForOpenRequests(client, session, 2)).toHaveLength(2);
  await client.client.call("sessions.stop", { session });
  expect(await turn(client, session, "models")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ model: "plain" });
  await stop(server);
  await launch();
  const next = await connect();
  await next.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
  expect(await turn(next, session, "models")).toBe("done");
  expect((await timeline(next, session)).at(-1)).toMatchObject({
    model: "example",
    text: expect.stringContaining('"variant":"default"'),
  });
});

test.each(["compact", "compact-replay", "compact-fail", "compact-hold"])(
  "compaction after %s is a single item without a user message",
  async (script) => {
    const { client, session } = await conversation();
    expect(await turn(client, session, script)).toBe("done");
    const before = await timeline(client, session);
    if (script === "compact")
      expect(before.at(-1)).toMatchObject({ kind: "compaction", trigger: "auto", status: "done" });
    const from = client.events.length;
    await client.client.call("sessions.compact", { session });
    if (script === "compact-hold") {
      await vi.waitFor(
        async () =>
          expect((await timeline(client, session)).at(-1)).toMatchObject({ status: "running" }),
        { timeout: 10000 },
      );
      expect(await refusal(client.client.call("sessions.compact", { session }))).toMatchObject({
        code: "session_busy",
      });
      await client.client.call("sessions.stop", { session });
    }
    const failed = script === "compact-fail";
    const stopped = script === "compact-hold";
    await waitForState(client, session, failed ? "error" : stopped ? "stopped" : "done", from);
    const added = known((await timeline(client, session)).slice(before.length));
    expect(added.filter((i) => i.kind === "user")).toEqual([]);
    expect(added.filter((i) => i.kind === "compaction")).toMatchObject([
      {
        trigger: "manual",
        status: failed ? "failed" : stopped ? "cancelled" : "done",
        ...(failed ? { error: "Could not compact." } : {}),
      },
    ]);
    if (!failed && !stopped)
      expect((await entityData(client, "session", session)).context).toMatchObject({
        used: 321,
        limit: 4096,
      });
  },
);

test("context is flushed at settlement, commands refresh, run with arguments and clear on trust change", async () => {
  const { client, session } = await conversation();
  const commands = () => client.client.call("sessions.commands", { session });
  expect(await turn(client, session, "usage")).toBe("done");
  const state = await entityData(client, "session", session);
  expect(state.context).toMatchObject({ used: 321, limit: 4096 });
  expect(await commands()).toMatchObject({ known: true, commands: [{ name: "review" }] });
  expect(await turn(client, session, "/review one two")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({
    text: '{"name":"review","text":"one two"}',
  });
  expect(await turn(client, session, "commands")).toBe("done");
  await vi.waitFor(async () =>
    expect(await commands()).toMatchObject({ commands: [{ name: "check" }] }),
  );
  expect(await turn(client, session, "/unknown yes")).toBe("done");
  expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Hello" });
  await client.client.call("projects.setTrust", { project: state.project, trust: "untrusted" });
  expect(await commands()).toEqual({ known: false, commands: [] });
});

test("look keeps a mention, a file and an image in order on a prompt and a listed command", async () => {
  const { client, session } = await conversation();
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  for (const text of ["look @notes.txt", "/review @notes.txt"]) {
    const file = await client.client.upload({
      name: "notes.txt",
      bytes: Buffer.from("unique-attachment-sea"),
    });
    const image = await client.client.upload({ name: "red.png", bytes: png });
    const from = client.events.length;
    await client.client.call("sessions.send", {
      session,
      text,
      attachments: [file.attachment.id, image.attachment.id],
    });
    await waitForState(client, session, "done", from);
    const reply = known(await timeline(client, session)).at(-1);
    if (reply?.kind !== "agent") throw new Error("Missing attachment reply");
    expect(JSON.parse(reply.text)).toMatchObject({
      text: text.replace("/review ", ""),
      files: [
        { name: "notes.txt", value: "unique-attachment-sea" },
        { name: "red.png", value: "data:image/png;base64," + png.toString("base64") },
      ],
    });
  }
  const log = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  expect(log).not.toContain("unique-attachment-sea");
  expect(log).not.toContain(png.toString("base64"));
});

test.each(["same", "reconnect"])("steers are taken once by id, including %s", async (text) => {
  const { client, session } = await conversation();
  await client.client.call("sessions.send", { session, text: "steer" });
  await waitForAgentItem(client, session);
  for (const message of ["same", text])
    await client.client.call("sessions.send", { session, text: message, delivery: "steer" });
  await waitForState(client, session, "done");
  expect(
    known(await timeline(client, session))
      .filter((i) => i.kind === "user")
      .map((i) => i.text),
  ).toEqual(["steer", "same", text]);
  const log = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  expect(log.match(/"type":"session.execution.started"/g)).toHaveLength(1);
  expect((await client.client.call("sessions.queue", { session })).entries).toEqual([]);
});

test.each(["steer-keep", "steer", "requests"])(
  "stop during %s clears a pending submission and preserves the follow-up",
  async (script) => {
    const { client, session, server } = await conversation();
    await client.client.call("sessions.send", { session, text: script });
    if (script === "requests") await waitForOpenRequests(client, session, 2);
    else await waitForAgentItem(client, session);
    const text = script === "steer-keep" ? "hold" : "pending";
    await client.client.call("sessions.send", { session, text, delivery: "steer" });
    const file = join(home, ".opencode-stand-in", reference(session)!);
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8")).inbox).toHaveLength(1), {
      timeout: 10000,
    });
    if (script !== "steer") {
      await client.client.call("sessions.stop", { session });
      expect(JSON.parse(readFileSync(file, "utf8")).inbox).toEqual([]);
      if (script === "requests") expect(replies(session)).toHaveLength(2);
    }
    await stop(server);
    await launch();
    const next = await connect();
    const { entries } = await next.client.call("sessions.queue", { session });
    expect(entries).toMatchObject([{ kind: "follow-up", text }]);
    await next.client.call("sessions.unqueue", { session, entry: entries[0].id });
    expect(await turn(next, session, "history")).toBe("done");
    expect(
      known(await timeline(next, session))
        .filter((i) => i.kind === "user")
        .map((i) => i.text),
    ).toEqual([script, "history"]);
  },
);

test("without safe cancellation only follow-ups are offered", async () => {
  await launch("opencode-no-steer");
  const client = await connect();
  const session = await startSession(client, "opencode");
  await client.client.call("sessions.send", { session, text: "steer" });
  expect(
    await refusal(
      client.client.call("sessions.send", { session, text: "next", delivery: "steer" }),
    ),
  ).toMatchObject({ code: "unsupported" });
  await client.client.call("sessions.send", { session, text: "next", delivery: "queue" });
  await client.client.call("sessions.stop", { session });
  expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
    { kind: "follow-up" },
  ]);
});

test.each(["lost-taken", "lost-unknown"])(
  "a lost steer reply never causes automatic resubmission after restart (%s)",
  async (text) => {
    const { client, session, server } = await conversation();
    await client.client.call("sessions.send", { session, text: "steer" });
    await waitForAgentItem(client, session);
    await client.client.call("sessions.send", { session, text, delivery: "steer" });
    await waitForState(client, session, "error");
    const users = (await timeline(client, session))
      .filter((i) => i.kind === "user")
      .map((i) => i.text);
    expect(users).toEqual(text === "lost-taken" ? ["steer", text] : ["steer"]);
    await stop(server);
    await launch();
    const next = await connect();
    expect(await turn(next, session, "history")).toBe("done");
    const { entries } = await next.client.call("sessions.queue", { session });
    if (text === "lost-taken") expect(entries).toEqual([]);
    else {
      expect(entries).toMatchObject([{ kind: "follow-up", text }]);
      await next.client.call("sessions.unqueue", { session, entry: entries[0].id });
    }
    expect(
      (await timeline(next, session)).filter((i) => i.kind === "user").map((i) => i.text),
    ).toEqual([...users, "history"]);
  },
);

test("usage reports only this session's assistant messages across restart and stream replay", async () => {
  const { client, session, server } = await conversation();
  const range = {
    since: Date.now(),
    until: Date.now() + 86400000,
    agent: "opencode",
    by: "model",
  } as const;
  expect(await turn(client, session, "usage")).toBe("done");
  const report = await client.client.call("usage.report", range);
  expect(report.totals).toMatchObject({
    turns: 1,
    input: 30,
    output: 15,
    cacheRead: 12,
    cacheWrite: 3,
    reportedCostMicros: 6,
  });
  expect(report.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        model: "test/example",
        input: 20,
        reportedCostMicros: 6,
        priced: "reported",
      }),
      expect.objectContaining({
        model: "test/plain",
        input: 10,
        reportedCostMicros: 0,
        priced: "reported",
      }),
    ]),
  );
  await stop(server);
  await launch();
  const resumed = await connect();
  expect(await turn(resumed, session, "usage replay")).toBe("done");
  expect((await resumed.client.call("usage.report", range)).totals).toMatchObject({
    turns: 2,
    input: 61,
    output: 25,
    reportedCostMicros: 12,
  });
});

test.each([
  { script: "usage idle", state: "error", input: 20, cost: 6 },
  { script: "usage cost", state: "error", input: 0, cost: 250000 },
])("$script keeps the last figures before settlement", async ({ script, state, input, cost }) => {
  const { client, session } = await conversation();
  expect(await turn(client, session, script)).toBe(state);
  const report = await client.client.call("usage.report", {
    by: "session",
    agent: "opencode",
    since: Date.now() - 86400000,
    until: Date.now() + 1,
  });
  expect(report.rows).toMatchObject([
    { session, input, reportedCostMicros: cost, priced: "reported" },
  ]);
});

test.each(["compact-quota", "compact-quota-replay"])(
  "manual compaction preserves a limit stop during %s",
  async (script) => {
    const { client, session } = await conversation();
    expect(await turn(client, session, script)).toBe("done");
    const from = client.events.length;
    const start = Date.now();
    await client.client.call("sessions.compact", { session });
    await waitForState(client, session, "error", from);
    const end = (await timeline(client, session)).findLast((item) => item.kind === "turn-end");
    const { limitWait } = await entityData(client, "session", session);
    expect(end).toMatchObject({
      outcome: "failed",
      error: "Usage limit reached.",
      limit: { resetsAt: limitWait?.resetsAt },
    });
    expect(limitWait?.resetsAt).toBeGreaterThanOrEqual(start + 600_000);
    expect(limitWait?.resetsAt).toBeLessThanOrEqual(Date.now() + 600_000);
  },
);

test("a stopped turn keeps zero cost and a failed turn without cost stays unpriced", async () => {
  const { client, session } = await conversation();
  const report = () =>
    client.client.call("usage.report", {
      since: Date.now() - 86400000,
      until: Date.now() + 1,
      agent: "opencode",
      by: "session",
    });
  await client.client.call("sessions.send", { session, text: "usage stop" });
  await waitForAgentItem(client, session);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  expect((await report()).totals).toMatchObject({
    turns: 1,
    input: 10,
    priced: "reported",
    reportedCostMicros: 0,
  });
  expect(await turn(client, session, "usage fail")).toBe("error");
  expect((await report()).totals).toMatchObject({ turns: 2, input: 20, unpricedTokens: 20 });
});

test("live and recovered quota failures keep only the structured reset and a scrubbed message", async () => {
  const { client, session } = await conversation();
  for (const arg of ["reset", "unknown", "recover-reset", "recover", "ordinary"]) {
    const start = Date.now();
    expect(await turn(client, session, "limit-stop " + arg)).toBe("error");
    const end = (await timeline(client, session)).findLast((item) => item.kind === "turn-end");
    expect(end).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: "Usage limit reached. [hidden]",
    });
    const { limitWait } = await entityData(client, "session", session);
    if (arg === "ordinary") {
      expect(end).not.toHaveProperty("limit");
      expect(limitWait).toBeNull();
      continue;
    }
    if (arg.endsWith("reset")) {
      expect(limitWait?.resetsAt).toBeGreaterThanOrEqual(start + 600_000);
      expect(limitWait?.resetsAt).toBeLessThanOrEqual(Date.now() + 600_000);
    } else expect(limitWait?.resetsAt).toBeNull();
    expect(end).toMatchObject({ limit: { resetsAt: limitWait?.resetsAt } });
  }
  expect(readFileSync(join(dataDir, "logs", "agents.log"), "utf8")).not.toContain(
    "private quota response",
  );
});

test("an unexpected exit keeps the last reported step", async () => {
  const { client, session } = await conversation();
  const since = Date.now();
  expect(await turn(client, session, "usage crash")).toBe("error");
  const report = await client.client.call("usage.report", {
    since,
    until: Date.now() + 1,
    by: "model",
  });
  expect(report.rows).toMatchObject([
    { model: "test/example", turns: 1, input: 10, reportedCostMicros: 3 },
  ]);
});

import { CallError } from "../packages/protocol/src/index.ts";
import { piExtension } from "../apps/server/src/pi-grant.ts";
import { redPng } from "./claude-code-conversation-check.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  refusal,
  folder,
  home,
  isRunning,
  known,
  kinds,
  root,
  socketPath,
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
  pingDuringLoad,
} from "../apps/server/src/test-session-server.ts";
import { connectProtocolClient, residentBytes } from "../apps/server/src/test-support.ts";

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
      tools: true,
      capabilities: {
        models: true,
        steer: true,
        compact: true,
        contextUsage: true,
        limits: false,
        limitStop: false,
        spendReset: false,
        subagents: false,
        stopSubagent: false,
        relayedServers: true,
        commands: true,
        images: true,
        files: true,
      },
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
  if (state === "signed-out") {
    const trace = JSON.parse(readFileSync(join(home, "pi-listings"), "utf8")) as {
      folder: string;
      pid: number;
    };
    expect(trace).toMatchObject({
      mode: 0o700,
      args: ["--mode", "rpc", "--no-session", "--no-approve", "--no-mcp", "--no-context-files"],
    });
    expect(existsSync(trace.folder)).toBe(false);
    await waitUntilGone(trace.pid);
  }
  expect(readdirSync(home, { recursive: true })).toEqual([
    ".pi",
    ...(state === "signed-out" ? ["pi-listings"] : []),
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
    model: "Vision",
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
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: "ui" });
  const [request] = await waitForOpenRequests(client, session);
  expect(request?.details).toMatchObject({ kind: "question", questions: [{ text: "Continue?" }] });
  await client.client.call("sessions.answer", {
    session,
    request: request!.id,
    answer: { kind: "question", answers: null },
  });
  await waitForState(client, session, "done", from);
  expect(known(await timeline(client, session)).slice(-3)).toMatchObject([
    { kind: "notice", text: "Notice" },
    { kind: "request", outcome: "dismissed" },
    { text: "cancelled" },
  ]);
  expect(agentPids(server, session)).toHaveLength(1);
  await client.waitForEvent(
    (event) =>
      event.name === "directory.changed" &&
      event.data.entities.some(
        (entity) =>
          entity.kind === "session" &&
          entity.id === session &&
          entity.data.title === "Task default",
      ),
    10_000,
  );
  expect(readdirSync(home)).toEqual(["pi-sessions", "title-calls"]);
});

test.each(["answer", "dismiss"])(
  "a reconnected client can %s all four Pi questions",
  async (action) => {
    const { client, session } = await open();
    const bytes: Buffer[] = [];
    const observe = (chunk: Buffer) => bytes.push(chunk);
    client.socket.prependListener("data", observe);
    await client.client.call("timeline.subscribe", { session });
    await client.client.call("sessions.send", { session, text: "ask four questions" });
    const requests = await waitForOpenRequests(client, session, 4);
    expect(requests.map((item) => item.details)).toMatchObject([
      { questions: [{ text: "Colour", options: [{ label: "Blue" }, { label: "Green" }] }] },
      { questions: [{ text: "Continue?\nCheck the colour." }] },
      { questions: [{ text: "Name", written: true }] },
      { questions: [{ text: "Notes\nA first draft", written: true }] },
    ]);
    client.close();
    const next = await connectProtocolClient(socketPath);
    next.socket.prependListener("data", observe);
    try {
      expect((await entityData(next, "session", session)).state).toBe("needs-you");
      const snapshot = await next.client.call("timeline.subscribe", { session });
      expect(snapshot.items.slice(1)).toEqual(requests);
      const answers = [
        { chosen: ["Green"], written: null },
        { chosen: ["Yes"], written: null },
        { chosen: [], written: "Alex" },
        { chosen: [], written: "A second draft" },
      ];
      for (const [i, item] of [...requests.entries()].reverse())
        await next.client.call("sessions.answer", {
          session,
          request: item.id,
          answer: { kind: "question", answers: action === "answer" ? [answers[i]!] : null },
        });
      await waitForState(next, session, "done");
      const items = known(await timeline(next, session));
      expect(items.slice(1, 5).map((item) => item.kind === "request" && item.outcome)).toEqual(
        Array(4).fill(action === "answer" ? "answered" : "dismissed"),
      );
      expect(items.at(-1)).toMatchObject({
        text:
          action === "answer"
            ? "select Green\nconfirm true\ninput Alex\neditor A second draft"
            : "select cancelled\nconfirm cancelled\ninput cancelled\neditor cancelled",
      });
      const wire = Buffer.concat(bytes).toString();
      expect(wire).toContain('"outcome":"open"');
      expect(wire).toContain(
        action === "answer" ? '"outcome":"answered"' : '"outcome":"dismissed"',
      );
      expect(wire).not.toContain("personOnly");
    } finally {
      next.close();
    }
  },
);

test.each(["answer", "expire"])(
  "a timed Pi select can %s and refuses a later answer",
  async (action) => {
    const { client, session } = await open();
    await client.client.call("sessions.send", {
      session,
      text: action === "expire" ? "ask-timeout hold" : "ask-timeout",
    });
    const [request] = await waitForOpenRequests(client, session);
    const answer = () =>
      client.client.call("sessions.answer", {
        session,
        request: request!.id,
        answer: { kind: "question", answers: [{ chosen: ["Blue"], written: null }] },
      });
    if (action === "answer") await answer();
    else {
      await waitForAgentItem(client, session);
      await expect
        .poll(async () => (await entityData(client, "session", session)).state, { timeout: 5000 })
        .toBe("working");
      expect(await refusal(answer())).toMatchObject({ code: "request_closed" });
      await client.client.call("sessions.send", { session, text: "finish", delivery: "steer" });
    }
    await waitForState(client, session, "done");
    expect(await refusal(answer())).toMatchObject({ code: "request_closed" });
    expect(known(await timeline(client, session)).slice(1, 3)).toMatchObject([
      { kind: "request", outcome: action === "answer" ? "answered" : "cancelled" },
      { kind: "agent", text: action === "answer" ? "select Blue" : "unanswered" },
    ]);
  },
);

test("an oversized select gives Pi a cancellation and shows only a notice", async () => {
  const { client, session } = await open();
  expect(await turn(client, session, "ask-many")).toBe("done");
  expect(known(await timeline(client, session)).slice(1)).toMatchObject([
    { kind: "notice", text: expect.stringContaining("cancelled") },
    { kind: "agent", text: "select cancelled" },
  ]);
});

test("the seventeenth question is cancelled and the other sixteen can be answered", async () => {
  const { client, session } = await open();
  await client.client.call("sessions.send", { session, text: "ask-flood" });
  const requests = await waitForOpenRequests(client, session, 16);
  for (const item of requests)
    await client.client.call("sessions.answer", {
      session,
      request: item.id,
      answer: { kind: "question", answers: [{ chosen: [], written: "ok" }] },
    });
  await waitForState(client, session, "done");
  const items = known(await timeline(client, session));
  expect(items.filter((item) => item.kind === "request")).toHaveLength(16);
  expect(items.filter((item) => item.kind === "notice")).toHaveLength(1);
  expect(items.at(-1)).toMatchObject({ text: "input ok\n".repeat(16) + "input cancelled" });
});

test("Stop cancels an open question and the stand-in receives the cancellation", async () => {
  const { client, session } = await open();
  await client.client.call("sessions.send", { session, text: "ui" });
  await waitForOpenRequests(client, session);
  await client.client.call("sessions.stop", { session });
  expect(known(await timeline(client, session)).slice(-3)).toMatchObject([
    { kind: "request", outcome: "cancelled" },
    { kind: "agent", text: "cancelled" },
    { kind: "turn-end", outcome: "stopped" },
  ]);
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
  await server.waitForLog(/Pi extension "test\.ts" failed on "tool_call"/);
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
  await server.waitForLog(/over 16 MiB/);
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
  await server.waitForLog(/Dropped 2 Pi records after turn 2 ended/);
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
    args: ["--mode", "rpc", "--approve", "--extension", piExtension],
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
    "--extension",
    piExtension,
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
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items.at(-1)).toMatchObject({ outcome: "stopped" });
    if (script === "queued-abort")
      expect(items[1]).toMatchObject({ text: expect.stringContaining("clear_queue first") });
    if (script === "deaf") {
      await server.waitForLog(/within 5 seconds of the stop/);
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
  await stop(server);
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
  const server = await start("flood-pi", { NODE_OPTIONS: "--max-old-space-size=96" });
  const client = await connect();
  const other = await connect();
  const session = await startSession(client, "pi");
  const pid = server.child.pid!;
  const baseline = residentBytes(pid);
  const from = client.events.length;
  const ping = await pingDuringLoad(other);
  await client.client.call("sessions.send", { session, text: "flood" });
  do {
    await ping();
  } while (!states(client, session, from).includes("done"));
  expect(await ping()).toBe(64 * 1024 * 1024);
  expect(states(client, session, from)).toContain("working");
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
  await server.waitForLog(/exceeds 1 MiB/);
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

test("closing kills an unresponsive Pi group after EOF", async () => {
  const { client, server, session } = await open();
  expect(await turn(client, session, "stubborn")).toBe("done");
  const pid = agentPids(server, session)[0]!;
  await stop(server);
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

test("listing leaves no session, shares a cache, and restores the chosen model and its defaults", async () => {
  const { client, project, server } = await open();
  const list = () => client.client.call("agents.models", { agent: "pi" });
  const { models } = await list();
  expect(
    models.map((m) => [m.id, m.default, m.thinkingLevels.length, m.defaultThinkingLevel]),
  ).toEqual([
    ["example/vision", true, 5, "medium"],
    ["other/reason/v2", false, 5, null],
    ["example/plain", false, 1, null],
  ]);
  expect((await list()).models).toEqual(models);
  expect(readdirSync(home)).toEqual(["pi-listings"]);
  const listings = readFileSync(join(home, "pi-listings"), "utf8").trim().split("\n");
  expect(listings).toHaveLength(1);
  const listing = JSON.parse(listings[0]!) as { folder: string; pid: number };
  expect(listing).toMatchObject({
    mode: 0o700,
    args: ["--mode", "rpc", "--no-session", "--no-approve", "--no-mcp", "--no-context-files"],
  });
  expect(existsSync(listing.folder)).toBe(false);
  await waitUntilGone(listing.pid);
  const choice = { model: "other/reason/v2", thinkingLevel: "high" };
  const session = (await client.client.call("sessions.start", { project, agent: "pi", ...choice }))
    .session.id;
  const last = async () => known(await timeline(client, session)).at(-1);
  expect(await turn(client, session, "models")).toBe("done");
  expect(await last()).toMatchObject({
    model: "Reason",
    text: `other/reason/v2 high ["--mode","rpc","--approve","--model","other/reason/v2","--thinking","high","--extension","${piExtension}"]`,
  });
  expect(await turn(client, session, "refuse-model")).toBe("done");
  const change = (model: string | null, thinkingLevel: string | null) =>
    client.client.call("sessions.setModel", { session, model, thinkingLevel });
  expect(await refusal(change("example/plain", "off"))).toMatchObject({
    code: "model_unavailable",
    message: expect.stringContaining("Model refused"),
  });
  expect(await entityData(client, "session", session)).toMatchObject(choice);
  expect(await turn(client, session, "models")).toBe("done");
  await change("other/reason/v2", null);
  expect(await turn(client, session, "models")).toBe("done");
  expect(await last()).toMatchObject({ text: expect.stringContaining("other/reason/v2 medium") });
  await change(null, null);
  expect(await turn(client, session, "models")).toBe("done");
  expect(await last()).toMatchObject({
    model: "Vision",
    text: expect.stringContaining("example/vision medium"),
  });
  await change("other/reason/v2", "high");
  expect(await turn(client, session, "models")).toBe("done");
  await stop(server);
  await start("pi");
  const again = await connect();
  await again.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
  expect(await turn(again, session, "models")).toBe("done");
  expect(known(await timeline(again, session)).at(-1)).toMatchObject({
    model: "Vision",
    text: expect.stringContaining("example/vision medium"),
  });
});

test("manual and overflow compactions use one item each, and settlement flushes the latest stats", async () => {
  const { client, session } = await open();
  expect(await turn(client, session, "context")).toBe("done");
  expect((await entityData(client, "session", session)).context).toEqual({
    used: 300,
    limit: 2000,
  });
  const from = client.events.length;
  await client.client.call("sessions.compact", { session });
  await waitForState(client, session, "done", from);
  expect(await turn(client, session, "auto-compact")).toBe("done");
  const items = known(await timeline(client, session));
  expect(items).toMatchObject([
    { kind: "user" },
    { kind: "compaction", trigger: "manual", status: "done", tokensBefore: 3200, tokensAfter: 420 },
    { kind: "user" },
    { kind: "compaction", trigger: "auto", status: "done", tokensBefore: 3200, tokensAfter: 420 },
    { kind: "agent", text: "retried" },
  ]);
  expect(readFileSync(join(dataDir, "logs/agents.log"), "utf8")).not.toContain("omitted summary");
});

const waitForSteers = (expected: string) =>
  vi.waitFor(() => expect(readFileSync(join(home, "steers"), "utf8")).toBe(expected), {
    timeout: 10000,
  });

test("each identical steer reaches a separate tool step while a trust change clears commands", async () => {
  const { server, client, session, project } = await open();
  const commands = () => client.client.call("sessions.commands", { session });
  expect(await turn(client, session, "commands hello")).toBe("done");
  expect(await commands()).toEqual({
    known: true,
    commands: [
      { name: "example", description: null, hint: null },
      { name: "quick", description: "Quick reply", hint: null },
      { name: "skill:demo", description: null, hint: null },
    ],
  });
  expect(await turn(client, session, "/example  as typed")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    text: "/example  as typed",
  });
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: "steer" });
  for (let i = 0; i < 2; i++)
    await client.client.call("sessions.send", { session, text: "same", delivery: "steer" });
  await waitForSteers("s");
  await client.client.call("projects.setTrust", { project, trust: "untrusted" });
  expect(await commands()).toEqual({ known: false, commands: [] });
  const step = () => process.kill(agentPids(server, session)[0]!, "SIGUSR2");
  step();
  await waitForSteers("ss");
  step();
  await vi.waitFor(
    async () =>
      expect((await client.client.call("sessions.queue", { session })).entries).toEqual([]),
    { timeout: 10000 },
  );
  step();
  await waitForState(client, session, "done", from);
  const items = known(await timeline(client, session)).slice(4);
  expect(items.map((i) => (i.kind === "user" ? i.text : i.kind))).toEqual([
    "steer",
    "tool",
    "same",
    "tool",
    "same",
    "tool",
    "tool",
    "agent",
  ]);
  expect(await commands()).toEqual({ known: false, commands: [] });
  expect(await turn(client, session, "/quick hi")).toBe("done");
  expect((await commands()).commands.map((c) => c.name)).toEqual(["quick", "skill:demo"]);
});

test.each(["stop", "restart"])(
  "%s returns the untaken steer once without running it",
  async (action) => {
    const { server, client, session } = await open();
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", { session, text: "pending", delivery: "steer" });
    await waitForSteers("s");
    let current = client;
    if (action === "stop") {
      await client.client.call("sessions.stop", { session });
      await waitForSteers("sc");
    } else {
      await stop(server);
      await start("pi");
      current = await connect();
    }
    expect((await current.client.call("sessions.queue", { session })).entries).toMatchObject([
      { kind: "follow-up", text: "pending" },
    ]);
    expect(known(await timeline(current, session)).filter((i) => i.kind === "user")).toMatchObject([
      { text: "steer" },
    ]);
    expect((await entityData(current, "session", session)).state).not.toBe("working");
  },
);

test("images and file paths reach Pi, and unsupported or oversized messages never reach its history", async () => {
  const { client, session } = await open();
  const upload = async (bytes: Buffer) =>
    (await client.client.upload({ name: "file", bytes })).attachment.id;
  const send = async (text: string, attachments: string[], state: "done" | "error") => {
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text, attachments });
    await waitForState(client, session, state, from);
    return known(await timeline(client, session)).at(-1);
  };
  const image = redPng();
  expect(
    await send(
      "look",
      [await upload(image), await upload(Buffer.from("notes")), await upload(image)],
      "done",
    ),
  ).toMatchObject({
    text: expect.stringContaining(
      `image/png ${image.length}\nimage/png ${image.length}\nAttached file: ${dataDir}/attachments/`,
    ),
  });
  expect(await send("", [await upload(image)], "done")).toMatchObject({
    text: "image/png " + image.length,
  });
  const large = Buffer.alloc(4 * 1024 * 1024 - 1);
  image.copy(large);
  expect(
    await send("look", [await upload(large), await upload(large), await upload(large)], "error"),
  ).toMatchObject({
    error: "These images are too large to send together. Try fewer or smaller images.",
  });
  await client.client.call("sessions.setModel", {
    session,
    model: "example/plain",
    thinkingLevel: "off",
  });
  expect(await send("look", [await upload(image)], "error")).toMatchObject({
    error: "The model this Pi session uses does not take images.",
  });
  expect(await turn(client, session, "history")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    model: "example/plain",
    text: "2",
  });
});

test("a default probe selecting another listed model refuses the switch", async () => {
  const { client, session } = await open();
  expect(await turn(client, session, "models")).toBe("done");
  writeFileSync(join(home, "wrong-default"), "");
  const result = await refusal(
    client.client.call("sessions.setModel", {
      session,
      model: "other/reason/v2",
      thinkingLevel: null,
    }),
  );
  expect(result).toMatchObject({ code: "model_unavailable" });
  expect(await turn(client, session, "models")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({ model: "Vision" });
});

test("server shutdown removes a running listing and its temporary folder even if it ignores EOF", async () => {
  const server = await start("pi");
  const client = await connect();
  writeFileSync(join(home, "hold-listing"), "");
  const listing = client.client.call("agents.models", { agent: "pi" }).catch((error: unknown) => {
    expect(error).toBeInstanceOf(CallError);
  });
  const trace = await vi.waitFor(
    () =>
      JSON.parse(readFileSync(join(home, "pi-listings"), "utf8")) as {
        pid: number;
        folder: string;
      },
    { timeout: 10000 },
  );
  try {
    await stop(server);
    await listing;
    expect(existsSync(trace.folder)).toBe(false);
    await waitUntilGone(trace.pid);
  } finally {
    if (isRunning(trace.pid)) process.kill(trace.pid, "SIGKILL");
    rmSync(trace.folder, { recursive: true, force: true });
  }
});

import { randomUUID } from "node:crypto";
import { mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Reply, Result, SetupRun } from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import { Sessions } from "../sessions.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "../test-connection.ts";
import { isRunning, waitUntilGone } from "../test-session-server.ts";
import { TestClock, testAdapter } from "../test-sessions.ts";
import type { ToolSessions } from "../tools/catalogue.ts";
import { heldRelease, setupAdapter } from "./test-adapter.ts";

type Peer = ReturnType<typeof setupConnection>;
let db: ReturnType<typeof memoryDatabase>;
let home: string;
let clock: TestClock;
let adapters: AgentAdapter[];
let sessions: () => ToolSessions;
let handlers: ReturnType<typeof setupHandlers>;
const peers: Peer[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "install-"));
  clock = new TestClock();
  adapters = ["a", "b", "c"].map((id) => ({
    ...setupAdapter,
    id,
    name: id.toUpperCase(),
    setup: { install: { command: `"$HOME/install-${id}"`, docs: "https://example.org" } },
    check: async () => {
      if (!existsSync(join(home, id))) return { state: "missing", version: null, message: "none" };
      const version = readFileSync(join(home, id), "utf8").trim();
      return version === "old" || version === "2.5.0"
        ? { state: "outdated", version, message: "Update." }
        : { state: "ready", version };
    },
  }));
  db = memoryDatabase();
  startServer();
});

const publisher = vi.fn(async (url: string) => {
  if (url === "https://registry.npmjs.org/@opencode/cli/latest")
    return Response.json({ version: "2.7.0" });
  if (url === "https://registry.npmjs.org/opencode-ai/latest")
    return Response.json({ version: "1.19.6" });
  return Response.json({ version: "2.10.0" });
});
function startServer() {
  handlers = setupHandlers({
    releaseSource: publisher,
    onTools: (tools) => {
      sessions = tools.sessions;
    },
    grant: () => ({
      tools: { url: "http://127.0.0.1:1/mcp", token: "test", preAllowed: [], servers: [] },
      revoke: () => {},
    }),
    db,
    adapters,
    home,
    dataDir: join(home, "data"),
    sessionClock: clock,
    environment: async () => ({ HOME: home, PATH: "/usr/bin:/bin" }),
  });
}

afterEach(() => {
  publisher.mockClear();
  for (const peer of peers.splice(0)) peer.connection.closed();
  clock.advance(40 * 60_000);
  rmSync(home, { recursive: true, force: true });
});

function installer(id: string, body: string) {
  writeFileSync(join(home, `install-${id}`), "#!/bin/bash\n" + body, { mode: 0o700 });
}

function connect() {
  const peer = setupConnection({ handlers });
  peers.push(peer);
  peer.hello();
  return peer;
}

let request = 0;
async function call(peer: Peer, method: string, params: Record<string, unknown> = {}) {
  const id = ++request;
  peer.request(id, method.includes(".") ? method : "agents.setup" + method, params);
  return vi.waitFor(() => {
    const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === id);
    if (!reply) throw new Error("Missing reply");
    return reply;
  });
}

async function listed(peer: Peer) {
  return (await call(peer, "Runs")).result as Result<"agents.setupRuns">;
}

async function press(peer: Peer, agent: string) {
  const reply = await call(peer, "Start", { agent, action: "install" });
  expect(reply.error).toBeUndefined();
  return reply.result!.run as SetupRun;
}

function changes(peer: Peer, id: string) {
  return peer.sent.flatMap((m) =>
    m.type === "event" && m.name === "agents.setupChanged" && (m.data.run as SetupRun).id === id
      ? [m.data.run as SetupRun]
      : [],
  );
}

function output(peer: Peer, id: string) {
  return peer.sent
    .flatMap((m) =>
      m.type === "event" && m.name === "agents.setupOutput" && m.data.run === id
        ? [m.data.text as string]
        : [],
    )
    .join("");
}

async function ended(peer: Peer, id: string, step = 0) {
  return vi.waitFor(
    () => {
      clock.advance(step);
      const last = changes(peer, id).at(-1);
      if (!last || last.state === "running") throw new Error("Still running");
      return last;
    },
    { interval: 10, timeout: 10_000 },
  );
}

test("an installer finds no terminal and the end of its input", async () => {
  installer(
    "a",
    `( : </dev/tty ) 2>/dev/null && exit 2
[[ -t 0 || -t 1 || -t 2 ]] && exit 3
read -r answer && exit 4
echo asked nobody
echo 1.0 > "$HOME/a"`,
  );
  const peer = connect();
  const run = await press(peer, "a");
  expect(await ended(peer, run.id)).toMatchObject({
    state: "succeeded",
    exitCode: 0,
    check: "ready",
  });
  expect(output(peer, run.id)).toBe("asked nobody\n");
  expect((await listed(peer)).runs[0]).not.toHaveProperty("log");
});

test("a downloaded installer cannot read its own text as an answer", async () => {
  const script = join(home, "script");
  writeFileSync(script, 'read -r answer && exit 4\necho 1.0 > "$HOME/a"\n');
  const { createServer } = await import("node:http");
  const server = createServer((_, response) => response.end(readFileSync(script)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as { port: number };
    adapters[0]!.setup!.install!.command = `curl -fsSL http://127.0.0.1:${port}/install | bash`;
    const peer = connect();
    const run = await press(peer, "a");
    expect(await ended(peer, run.id)).toMatchObject({ state: "succeeded" });
  } finally {
    server.close();
  }
});

test("an installer that hangs is ended after three minutes, with everything it started", async () => {
  installer("a", 'setsid /bin/sleep 90 &\necho "$$ $!"\n/bin/sleep 90');
  const peer = connect();
  const run = await press(peer, "a");
  await vi.waitFor(() => expect(output(peer, run.id)).toMatch(/^\d+ \d+\n$/));
  const pids = output(peer, run.id).trim().split(" ").map(Number);
  clock.advance(170_000);
  expect(pids.every(isRunning)).toBe(true);
  expect(changes(peer, run.id).at(-1)!.state).toBe("running");
  clock.advance(25_000);
  const end = await ended(peer, run.id, 100);
  expect(end).toMatchObject({
    state: "timed-out",
    check: "missing",
    reason: "The installer of A did nothing for three minutes, so Whaleshark ended it. Try again.",
  });
  await Promise.all(pids.map((pid) => waitUntilGone(pid)));
  expect((await listed(peer)).runs[0]!.log).toBe(output(peer, run.id));
  installer("a", 'echo 1.0 > "$HOME/a"');
  expect(await ended(peer, (await press(peer, "a")).id)).toMatchObject({ state: "succeeded" });
});

test("a quiet installer that still writes to the disk is left alone", async () => {
  installer(
    "a",
    `while [[ ! -e "$HOME/finish" ]]; do printf x >> "$HOME/download"; /bin/sleep 0.005; done
echo 1.0 > "$HOME/a"`,
  );
  const peer = connect();
  const run = await press(peer, "a");
  for (let step = 0; step < 20; step++) {
    const size = existsSync(join(home, "download"))
      ? readFileSync(join(home, "download")).length
      : 0;
    await vi.waitFor(() =>
      expect(readFileSync(join(home, "download")).length).toBeGreaterThan(size),
    );
    clock.advance(15_000);
  }
  expect(changes(peer, run.id).at(-1)!.state).toBe("running");
  writeFileSync(join(home, "finish"), "");
  expect(await ended(peer, run.id)).toMatchObject({ state: "succeeded" });
});

test.each([
  [
    "needs a password",
    'echo "sudo: a terminal is required to read the password" >&2\nexit 1',
    "A needs administrator rights here, which Whaleshark does not have. Install it on this computer yourself, then check again.",
  ],
  [
    "says it worked but did not",
    "echo Installed.",
    "The installer of A finished, but Whaleshark cannot find A. Open Details to see what it did.",
  ],
  [
    "leaves an old version in use",
    'echo old > "$HOME/a"',
    "The installer of A finished, but this computer still uses version old. Remove that one, then try again.",
  ],
  [
    "has no network",
    'echo "curl: (6) Could not resolve host: example.org" >&2\nexit 6',
    "A could not be downloaded. Check the internet connection of this computer, then try again.",
  ],
  [
    "fails for its own reasons",
    "echo no >&2\nexit 9",
    "The installer of A failed. Open Details to see why, then try again.",
  ],
])("an installer that %s fails with one plain sentence", async (_, body, reason) => {
  installer("a", body);
  const peer = connect();
  const run = await press(peer, "a");
  expect(await ended(peer, run.id)).toMatchObject({ state: "failed", reason });
});

test("a second install waits for the first, and older apps still read the list", async () => {
  installer("a", 'while [[ ! -e "$HOME/go" ]]; do /bin/sleep 0.01; done; echo 1.0 > "$HOME/a"');
  installer("b", 'echo 1.0 > "$HOME/b"');
  installer("c", 'echo 1.0 > "$HOME/c"');
  const peer = connect();
  const first = await press(peer, "a");
  const second = await press(peer, "b");
  const third = await press(peer, "c");
  expect(second.waiting).toBe(true);
  const other = connect();
  const list = await listed(other);
  expect(list.runs.map((run) => run.id)).toEqual([first.id]);
  expect(list.waiting).toEqual([second, third]);
  expect((await press(other, "b")).id).toBe(second.id);
  expect((await call(other, "Stop", { run: third.id })).error).toBeUndefined();
  expect(await ended(peer, third.id)).toMatchObject({ state: "stopped", check: "missing" });
  writeFileSync(join(home, "go"), "");
  expect(await ended(peer, first.id)).toMatchObject({ state: "succeeded" });
  expect(await ended(peer, second.id)).toMatchObject({ state: "succeeded" });
  expect(changes(peer, second.id).map((run) => run.waiting)).toEqual([true, undefined, undefined]);
  expect((await listed(peer)).waiting).toBeUndefined();
});

test("another connection stops an install and what it started", async () => {
  installer(
    "a",
    "setsid /bin/sleep 90 &\ntrap '' TERM\necho \"$$ $!\"\nwhile :; do /bin/sleep 0.1; done",
  );
  const peer = connect();
  const run = await press(peer, "a");
  await vi.waitFor(() => expect(output(peer, run.id)).toMatch(/^\d+ \d+\n$/));
  const [leader, worker] = output(peer, run.id).trim().split(" ").map(Number) as [number, number];
  peer.connection.closed();
  const other = connect();
  expect((await call(other, "Stop", { run: run.id })).error).toBeUndefined();
  await waitUntilGone(worker);
  expect(isRunning(leader)).toBe(true);
  const end = await ended(other, run.id, 1000);
  expect(end).toMatchObject({ state: "stopped" });
  expect(end).not.toHaveProperty("reason");
  await waitUntilGone(leader);
});

test("what an installer leaves running is ended before the next install starts", async () => {
  installer("a", 'setsid /bin/sleep 90 >/dev/null 2>&1 &\necho $!\necho 1.0 > "$HOME/a"');
  const peer = connect();
  const run = await press(peer, "a");
  expect(await ended(peer, run.id, 100)).toMatchObject({ state: "succeeded" });
  await waitUntilGone(Number(output(peer, run.id)));
});

test("a waiting update does not start under a session that began to work meanwhile", async () => {
  installer("a", 'while [[ ! -e "$HOME/go" ]]; do /bin/sleep 0.01; done; echo 1.0 > "$HOME/a"');
  installer("b", 'touch "$HOME/ran"');
  writeFileSync(join(home, "b"), "old");
  const busy = vi.spyOn(Sessions.prototype, "hasRunningTurn").mockReturnValue(false);
  try {
    const peer = connect();
    await press(peer, "a");
    const update = await press(peer, "b");
    busy.mockReturnValue(true);
    writeFileSync(join(home, "go"), "");
    expect(await ended(peer, update.id)).toMatchObject({
      state: "failed",
      reason: "A session of B is working. Wait for it to finish.",
    });
    expect(existsSync(join(home, "ran"))).toBe(false);
  } finally {
    busy.mockRestore();
  }
});

test("an unknown run cannot be stopped", async () => {
  expect((await call(connect(), "Stop", { run: randomUUID() })).error?.code).toBe("not_found");
});

test.each([false, true])(
  "daily updates wait for all turns and the app update, continue after failure and remember its version even with a full disk: %s",
  async (full) => {
    const peer = connect();
    const other = connect();
    const minute = 60_000;
    const day = 1440 * minute;
    for (const id of ["a", "b"]) writeFileSync(join(home, id), "old");
    installer("a", 'echo tried >> "$HOME/tries"; echo unexpected; exit 1');
    installer("b", 'echo new > "$HOME/b"');
    installer("c", 'echo new > "$HOME/c"');
    const busy = vi
      .spyOn(Sessions.prototype, "hasAgentWork")
      .mockImplementation((id) => id === "c");
    const tick = async (ms = minute) => {
      clock.advance(ms);
      await new Promise((resolve) => setImmediate(resolve));
    };
    try {
      await tick(day);
      expect(await listed(peer)).toEqual({ runs: [] });
      peer.request(++request, "settings.update", { updateAgents: true });
      await tick();
      expect(await listed(peer)).toEqual({ runs: [] });
      busy.mockReturnValue(false);
      const job = join(home, ".local/share/whaleshark/server/.update");
      mkdirSync(job, { recursive: true });
      await tick();
      expect(await listed(peer)).toEqual({ runs: [] });
      rmSync(job, { recursive: true });
      if (full)
        db.exec(`CREATE TRIGGER full BEFORE INSERT ON settings
      WHEN NEW.name = 'agentUpdateHistory' AND json_array_length(NEW.value,'$.failures') > 0
      BEGIN SELECT RAISE(ABORT,'disk full'); END`);
      await tick();
      const first = (await listed(other)).runs[0]!;
      expect(await ended(other, first.id)).toMatchObject({
        agent: "a",
        state: "failed",
        reason: expect.any(String),
      });
      busy.mockReturnValue(true);
      await tick();
      expect((await listed(peer)).runs).toHaveLength(1);
      busy.mockReturnValue(false);
      await tick();
      const second = (await listed(peer)).runs.find((run) => run.agent === "b")!;
      expect(await ended(peer, second.id)).toMatchObject({ state: "succeeded" });
      await tick();
      expect(existsSync(join(home, "c"))).toBe(false);
      writeFileSync(join(home, "b"), "old");
      await tick(day - 5 * minute);
      expect((await listed(peer)).runs).toMatchObject([
        { agent: "a", state: "failed", log: "unexpected\n" },
      ]);
      expect(readFileSync(join(home, "b"), "utf8")).toBe("old");
      await tick(2 * minute);
      const next = (await listed(peer)).runs.find((run) => run.agent === "b")!;
      expect(await ended(peer, next.id)).toMatchObject({ state: "succeeded" });
      expect(readFileSync(join(home, "tries"), "utf8")).toBe("tried\n");
      installer("a", 'echo new > "$HOME/a"');
      expect(await ended(peer, (await press(peer, "a")).id)).toMatchObject({ state: "succeeded" });
      await tick(11 * minute);
      expect((await listed(peer)).runs).toEqual([]);
    } finally {
      busy.mockRestore();
    }
  },
);

function optional() {
  Object.assign(adapters[0]!, { id: "codex" });
  writeFileSync(join(home, "a"), "2.9.9");
}

async function agent(peer: Peer, fresh = false) {
  const reply = await call(peer, "agents.list", fresh ? { checkUpdates: true } : {});
  return (reply.result as Result<"agents.list">).agents[0]!;
}

test("a working version stays ready and a successful exit without an update can be retried", async () => {
  optional();
  const peer = connect();
  expect(await agent(peer)).not.toHaveProperty("release");
  expect((await call(peer, "Start", { agent: "codex", action: "install" })).error).toBeDefined();
  expect(await agent(peer, true)).toMatchObject({
    state: "ready",
    message: null,
    version: "2.9.9",
    release: { latestVersion: "2.10.0", checkedAt: clock.now(), newer: true },
  });
  installer("a", "echo already installed");
  const first = await press(peer, "codex");
  expect(await ended(peer, first.id)).toMatchObject({
    state: "failed",
    check: "ready",
    reason: expect.stringContaining("without updating"),
  });
  expect((await listed(peer)).runs[0]?.log).toContain("already installed");
  installer("a", 'echo 2.10.0 > "$HOME/a"');
  expect(await ended(peer, (await press(peer, "codex")).id)).toMatchObject({ state: "succeeded" });
  expect(await agent(peer)).toMatchObject({ version: "2.10.0", release: { newer: false } });
  expect(publisher).toHaveBeenCalledTimes(1);
});

test("installing a newer version than the last check found keeps the check visible", async () => {
  optional();
  const peer = connect();
  const checkedAt = clock.now();
  expect((await agent(peer, true)).release).toEqual({
    latestVersion: "2.10.0",
    checkedAt,
    newer: true,
  });
  clock.advance(1000);
  installer("a", 'echo 2.11.0 > "$HOME/a"');
  expect(await ended(peer, (await press(peer, "codex")).id)).toMatchObject({ state: "succeeded" });
  expect(await agent(peer)).toMatchObject({
    state: "ready",
    version: "2.11.0",
    release: { latestVersion: "2.10.0", checkedAt, newer: false },
  });
  expect((await call(peer, "Start", { agent: "codex", action: "install" })).error).toBeDefined();
  expect(publisher).toHaveBeenCalledTimes(1);
});

test("disabled checks survive reconnect, restart and daily work without changing automatic updates", async () => {
  optional();
  const first = connect();
  const change = await call(first, "settings.update", {
    checkAgentUpdates: false,
    updateAgents: true,
  });
  expect(change.error).toBeUndefined();
  expect(await agent(connect(), true)).not.toHaveProperty("release");
  clock = new TestClock();
  startServer();
  clock.advance(86_400_000);
  const peer = connect();
  expect(await agent(peer, true)).toMatchObject({ version: "2.9.9", state: "ready" });
  expect(await agent(peer)).not.toHaveProperty("release");
  expect(publisher).not.toHaveBeenCalled();
  expect(db.prepare("SELECT value FROM settings WHERE name='updateAgents'").get()?.value).toBe(
    "true",
  );
});

test("a release check runs without a connection and signed-out agents keep their sign-in", async () => {
  optional();
  adapters[0]!.check = async () => ({ state: "signed-out", version: "2.9.9", message: "Sign in." });
  clock.advance(60_000);
  await vi.waitFor(() => expect(publisher).toHaveBeenCalledTimes(1));
  const peer = connect();
  expect(await agent(peer)).toMatchObject({
    state: "signed-out",
    message: "Sign in.",
    release: { newer: true },
  });
  publisher.mockResolvedValueOnce(Response.error());
  expect(await agent(peer, true)).toMatchObject({
    state: "signed-out",
    message: "Sign in.",
    release: { latestVersion: null, newer: false },
  });
});

test("ordinary listings stay usable while two requested checks wait for a publisher", async () => {
  optional();
  adapters[0]!.check = async () => ({
    state: "ready",
    version: "2.9.9",
    message: "Check sign-in.",
    signInUnknown: true,
  });
  const held = heldRelease();
  publisher.mockReturnValueOnce(held.promise);
  const peer = connect();
  const first = agent(peer, true);
  const second = agent(peer, true);
  await vi.waitFor(() => expect(publisher).toHaveBeenCalledTimes(1));
  expect(await agent(peer)).toMatchObject({
    state: "ready",
    signInUnknown: true,
    message: "Check sign-in.",
  });
  held.resolve(Response.json({ version: "2.10.0" }));
  for (const row of await Promise.all([first, second])) {
    expect(row).toMatchObject({
      state: "ready",
      signInUnknown: true,
      message: "Check sign-in.",
      release: { newer: true },
    });
  }
});

test.each([
  { id: "codex", version: "2.9.9", state: "ready", latest: "2.10.0" },
  { id: "opencode", version: "2.5.1", state: "ready", latest: "2.7.0" },
  { id: "opencode", version: "2.5.0", state: "outdated", latest: "2.7.0" },
])(
  "an idle computer updates $id $version from its release line after a full day",
  async ({ id, version, state, latest }) => {
    Object.assign(adapters[0]!, { id });
    writeFileSync(join(home, "a"), version);
    const peer = connect();
    installer("a", `echo ${latest} > "$HOME/a"`);
    expect(await agent(peer, true)).toMatchObject({
      state,
      version,
      release: { latestVersion: latest, newer: true },
    });
    await call(peer, "settings.update", { updateAgents: true });
    const tick = async (ms: number) => {
      clock.advance(ms);
      await new Promise((resolve) => setImmediate(resolve));
    };
    await tick(60_000);
    await tick(86_400_000 - 60_001);
    expect((await listed(peer)).runs).toEqual([]);
    await tick(1);
    const update = (await listed(peer)).runs[0]!;
    expect(await ended(peer, update.id)).toMatchObject({ state: "succeeded", check: "ready" });
    expect(await agent(peer)).toMatchObject({ version: latest, release: { newer: false } });
  },
);

test.each(["2.5.0", "2.5.1"])(
  "daily releases do not keep an idle agent on %s indefinitely",
  async (version) => {
    Object.assign(adapters[0]!, { id: "opencode" });
    writeFileSync(join(home, "a"), version);
    installer("a", 'echo 2.7.0 > "$HOME/a"');
    const peer = connect();
    expect((await agent(peer, true)).release?.latestVersion).toBe("2.7.0");
    await call(peer, "settings.update", { updateAgents: true });
    clock.advance(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(86_400_000 - 60_001);
    expect((await listed(peer)).runs).toEqual([]);
    publisher.mockResolvedValueOnce(Response.json({ version: "2.8.0" }));
    clock.advance(1);
    await new Promise((resolve) => setImmediate(resolve));
    const { runs } = await listed(peer);
    expect(runs).toHaveLength(1);
    expect(await ended(peer, runs[0]!.id)).toMatchObject({ state: "succeeded" });
    expect(await agent(peer)).toMatchObject({
      version: "2.7.0",
      release: { latestVersion: "2.8.0", newer: true },
    });
  },
);

test("a required update ignores a known older release but can run if the lookup fails", async () => {
  Object.assign(adapters[0]!, { id: "opencode" });
  writeFileSync(join(home, "a"), "2.5.0");
  installer("a", 'echo 2.7.0 > "$HOME/a"');
  const peer = connect();
  publisher.mockResolvedValueOnce(Response.json({ version: "2.4.0" }));
  expect((await agent(peer, true)).release?.newer).toBe(false);
  await call(peer, "settings.update", { updateAgents: true });
  clock.advance(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  expect((await listed(peer)).runs).toEqual([]);
  publisher.mockResolvedValueOnce(Response.error());
  clock.advance(86_400_000);
  await new Promise((resolve) => setImmediate(resolve));
  expect((await agent(peer)).release).toMatchObject({ latestVersion: null, newer: false });
  const { runs } = await listed(peer);
  expect(runs).toHaveLength(1);
  expect(await ended(peer, runs[0]!.id)).toMatchObject({ state: "succeeded", check: "ready" });
});

async function betweenTurns(workerId = "b") {
  optional();
  const adapter = adapters.find(({ id }) => id === workerId)!;
  const worker = testAdapter(adapter.id);
  Object.assign(adapter, {
    open: worker.adapter.open.bind(worker.adapter),
    copies: true,
    onlyTools: true,
    title: undefined,
  });
  writeFileSync(join(home, "b"), "1.0");
  const peer = connect();
  await agent(peer, true);
  clock.jump(86_400_000);
  const path = join(home, "work");
  mkdirSync(path);
  const added = await call(peer, "projects.add", { path });
  const project = (added.result as Result<"projects.add">).project.id;
  await call(peer, "projects.setTrust", { project, trust: "trusted" });
  const started = await call(peer, "sessions.start", { project, agent: adapter.id });
  expect(started.error).toBeUndefined();
  const session = (started.result as Result<"sessions.start">).session.id;
  expect((await call(peer, "sessions.send", { session, text: "go" })).error).toBeUndefined();
  await vi.waitFor(() => expect(worker.last().turns).toEqual(["go"]));
  worker.report({ type: "reference", reference: "thread" });
  worker.report({ type: "turn-ended", outcome: "done" });
  await call(peer, "settings.update", { updateAgents: true });
  const tick = async () => {
    clock.advance(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    return (await listed(peer)).runs;
  };
  return { worker, peer, session, tick };
}

test.each(["hold", "command", "subagent", "side chat"] as const)(
  "a daily update waits for another agent's %s between turns, then resumes",
  async (kind) => {
    const { worker, peer, session, tick } = await betweenTurns();
    installer("a", 'echo 2.10.0 > "$HOME/a"');
    if (kind === "hold")
      sessions().setHold(session, { reason: "Waiting", until: clock.now() + 120_000 });
    else if (kind === "side chat") {
      const opened = await call(peer, "sideChats.open", { session });
      expect(opened.error).toBeUndefined();
      const chat = (opened.result as Result<"sideChats.open">).chat.id;
      expect((await call(peer, "sideChats.send", { chat, text: "Why?" })).error).toBeUndefined();
      await vi.waitFor(() => expect(worker.opened[1]?.turns).toHaveLength(1));
    } else {
      worker.report({
        type: "background",
        works: [{ key: "check", kind, text: "build", since: clock.now() }],
      });
    }
    expect(await tick()).toEqual([]);
    if (kind === "hold") sessions().setHold(session, undefined);
    else if (kind === "side chat") worker.report({ type: "turn-ended", outcome: "done" });
    else worker.report({ type: "background", works: [] });
    const [update] = await tick();
    expect(await ended(peer, update!.id)).toMatchObject({ agent: "codex", state: "succeeded" });
  },
);

test("a daily update rechecks a new hold just before launch", async () => {
  const { peer, session, tick } = await betweenTurns();
  installer("a", 'echo 2.10.0 > "$HOME/a"');
  const observer = setupConnection({
    handlers,
    onMessage(message) {
      if (message.type === "event" && message.name === "agents.setupChanged")
        sessions().setHold(session, { reason: "Waiting", until: clock.now() + 120_000 });
    },
  });
  observer.hello();
  const [first] = await tick().finally(() => observer.connection.closed());
  expect(await ended(peer, first!.id)).toMatchObject({ state: "stopped" });
  expect(readFileSync(join(home, "a"), "utf8")).toBe("2.9.9");
  sessions().setHold(session, undefined);
  const retry = (await tick()).find((run) => run.id !== first!.id);
  expect(await ended(peer, retry!.id)).toMatchObject({ state: "succeeded" });
});

test("a daily update leaves background work started during installation running", async () => {
  const { worker, peer, tick } = await betweenTurns("codex");
  installer("a", 'while [[ ! -e "$HOME/go" ]]; do /bin/sleep 0.01; done; echo 2.10.0 > "$HOME/a"');
  const [update] = await tick();
  worker.report({
    type: "background",
    works: [{ key: "build", kind: "command", text: "build", since: clock.now() }],
  });
  writeFileSync(join(home, "go"), "");
  expect(await ended(peer, update!.id)).toMatchObject({ state: "succeeded" });
  expect(worker.last().closes).toBe(0);
  worker.report({ type: "background", works: [] });
});

test("a queued optional update checks local eligibility again before launch", async () => {
  optional();
  const peer = connect();
  await agent(peer, true);
  installer("b", 'while [[ ! -e "$HOME/go" ]]; do /bin/sleep 0.01; done; echo 1.0 > "$HOME/b"');
  installer("a", 'touch "$HOME/ran"');
  const first = await press(peer, "b");
  const update = await press(peer, "codex");
  expect(update.waiting).toBe(true);
  writeFileSync(join(home, "a"), "2.10.0");
  writeFileSync(join(home, "go"), "");
  expect((await ended(peer, first.id)).state).toBe("succeeded");
  expect(await ended(peer, update.id)).toMatchObject({
    state: "failed",
    reason: expect.stringContaining("changed"),
  });
  expect(existsSync(join(home, "ran"))).toBe(false);
});

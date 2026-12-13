import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  sessionsSendParamsSchema,
  encodeMessage,
  terminalsListResultSchema,
  type Terminal,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { Call } from "../methods.ts";
import { Sessions, sender } from "../sessions.ts";
import { memoryDatabase, setupHandlers } from "../test-connection.ts";
import { TestClock, testAdapter } from "../test-sessions.ts";
import { temporaryFolder } from "../test-support.ts";
import { ToolCalls, type ToolCallsOptions } from "../tools/calls.ts";
import { TokenStore } from "../tools/tokens.ts";
import { TerminalHost, idleExitMs } from "./host.ts";
import { encodeHostMessage, parseHostMessage, terminalsSocketName } from "./host-protocol.ts";
import { jobTail, jobMessage } from "./jobs.ts";
import { writeTestShell } from "./test-shell.ts";
import { HostClient, until } from "./test-terminals.ts";

vi.setConfig({ testTimeout: 30000 });
const size = { cols: 80, rows: 24 };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function scene(maxQueued = 1000) {
  const folder = await temporaryFolder();
  const home = join(folder.path, "home");
  const project = join(folder.path, "project");
  const dataDir = join(folder.path, "data");
  for (const path of [home, project, dataDir]) mkdirSync(path, { mode: 0o700 });
  const shell = writeTestShell(join(folder.path, "bin"));
  vi.stubEnv("SHELL", shell);
  const clock = new TestClock();
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects(id,name,path,trust) VALUES('p','Test',?,'trusted')").run(
    project,
  );
  const exits: number[] = [];
  const host = new TerminalHost({ dataDir, clock, log, exit: (code) => exits.push(code) });
  await host.listen();
  const failures: unknown[] = [];
  async function connect() {
    const agent = testAdapter("test", undefined, { limitStop: true, limits: true });
    agent.adapter.readLimits = async () => ({ plan: null, banked: null, windows: [] });
    let tools!: Omit<ToolCallsOptions, "log">;
    const stops: (() => Promise<void>)[] = [];
    const shutdown = () => Promise.all(stops.splice(0).map((close) => close()));
    const handlers = setupHandlers({
      onStop: (close) => stops.push(close),
      db,
      home,
      dataDir,
      sessionClock: clock,
      presenceFiles: {
        isFolder: async (path) => path === project,
        realPath: async (path) => path,
        readStart: async (path) => {
          const record = join(project, "worktrees", "feature");
          if (path === join(project, ".git")) return Buffer.from("gitdir: " + record);
          if (path === join(record, "gitdir")) return Buffer.from(join(project, ".git"));
          if (path === join(record, "whaleshark")) return Buffer.from("w");
          throw new Error("Unexpected worktree file");
        },
      },
      maxQueued,
      log,
      adapters: [agent.adapter],
      environment: async () => ({ HOME: home, PATH: "/usr/bin:/bin", SHELL: shell }),
      onTools: (options) => {
        tools = options;
      },
      fail: (e) => failures.push(e),
    });
    const sessions = tools.sessions();
    if (!(sessions instanceof Sessions)) throw new Error("No sessions");
    const terminals = tools.terminals!();
    await terminals.settled();
    const calls = new ToolCalls({ ...tools, log });
    async function tool(session: string, name: string, args: object) {
      const tokens = new TokenStore();
      const { token } = tokens.issue(session, clock.now());
      const reply = await calls.call(tokens.find(token)!, {
        name,
        args,
        signal: new AbortController().signal,
        load: () => {},
      });
      if (!("text" in reply)) return reply;
      expect(Buffer.byteLength(reply.text)).toBeLessThanOrEqual(8192);
      return JSON.parse(reply.text) as Record<string, unknown>;
    }
    const start = () => sessions.start({ project: "p", agent: "test" }).session.id;
    const create = (session: string, job = "Build") =>
      terminals.create({ session }, size, "agent", undefined, job);
    const items = (session: string) => sessions.fetch({ session }).items;
    const stop = async () => {
      const count = logs.filter((line) => line === "The server disconnected").length;
      await shutdown();
      await until(
        () => logs.filter((line) => line === "The server disconnected").length > count,
        "disconnect",
      );
    };
    return { sessions, terminals, agent, tool, start, create, items, stop, handlers, shutdown };
  }
  let server = await connect();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    server.terminals.jobs!.stop();
    for (const t of server.terminals.list()) await server.terminals.close(t.id);
    await server.shutdown();
    host.end("test finished");
    db.close();
    await folder.remove();
    expect(failures.map((error) => (error instanceof Error ? error.stack : error))).toEqual([]);
  });
  const restart = async () => (server = await connect());
  const row = (id: string) => db.prepare("SELECT * FROM terminal_jobs WHERE id=?").get(id);
  const told = (id: string) => until(() => row(id)?.told === 1, "job delivery");
  return { ...server, clock, db, logs, exits, restart, row, told, dataDir, failures, project };
}

test("a shell exits offline, survives two idle periods and is reported once after adoption", async () => {
  const s = await scene();
  const session = s.start();
  const { id } = await s.create(session);
  await s.stop();
  s.db.prepare("DELETE FROM terminal_jobs WHERE id=?").run(id);
  const client = await HostClient.connect(join(s.dataDir, terminalsSocketName));
  expect(await client.hello()).toMatchObject({ jobs: true, terminals: [{ id, job: "Build" }] });
  s.clock.advance(2500);
  await client.result({ op: "input", terminal: id, data: "lines 100\rexit 9\r", from: "user" });
  const exit = await client.waitForChange((t) => t.state === "exited");
  expect(exit.exitedAt).toBe(s.clock.now());
  client.close();
  await until(
    () => s.logs.filter((line) => line === "The server disconnected").length === 2,
    "offline",
  );
  s.clock.advance(2 * idleExitMs);
  expect(s.exits).toEqual([]);
  const next = await s.restart();
  await s.told(id);
  expect(next.items(session)[0]).toMatchObject({
    kind: "user",
    automatic: "job-ended",
    automaticId: id,
    text: expect.stringContaining("exit code 9 after 2.5s"),
  });
  expect(next.items(session)[0]).not.toHaveProperty("from");
  expect(s.row(id)?.output).toContain("line 100");
  expect(String(s.row(id)?.output).split("\n")).toHaveLength(50);
  await next.stop();
  const again = await s.restart();
  await again.terminals.close(id);
  expect(again.items(session).filter((t) => t.kind === "user")).toHaveLength(1);
  expect(again.agent.opened).toHaveLength(0);
  expect(
    await again.tool(session, "terminal_read", { terminal: id, lines: 2, skip: 1 }),
  ).toMatchObject({ closed: true, state: "exited", exit: { code: 9 }, more: true });
  s.clock.advance(idleExitMs - 1);
  expect(s.exits).toEqual([]);
  s.clock.advance(1);
  expect(s.exits).toEqual([0]);
});

test("concurrent creates, signal exit after reconnect, automatic replacement and owner isolation", async () => {
  const s = await scene();
  const session = s.start();
  const attempts = await Promise.allSettled(Array.from({ length: 5 }, () => s.create(session)));
  expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(4);
  expect(attempts[4]).toMatchObject({
    status: "rejected",
    reason: { code: "too_many_terminals", message: expect.stringContaining("4") },
  });
  const { id } = s.terminals.list()[0]!;
  await s.stop();
  const { terminals, create, tool, start } = await s.restart();
  await terminals.input(id, "signal TERM\r", "agent");
  await s.told(id);
  expect(s.row(id)).toMatchObject({ state: "exited", signal: "SIGTERM" });
  for (let i = 0; i < 4; i++) await terminals.create({ session }, size, "user");
  await expect(create(session)).rejects.toMatchObject({ code: "too_many_terminals" });
  expect(terminals.list()).toHaveLength(8);
  await tool(session, "terminal_create", {});
  expect(terminals.list().some((t) => t.id === id)).toBe(false);
  expect(await tool(session, "terminal_read", { terminal: id })).toMatchObject({
    closed: true,
    exit: { signal: "SIGTERM" },
  });
  const foreign = start();
  for (const owner of [session, foreign]) {
    for (const [name, args] of [
      ["terminal_send", { text: "x" }],
      ["terminal_wait", { for: "exit" }],
      ["terminal_read", {}],
    ] as const) {
      if (owner === session && name === "terminal_read") continue;
      expect(await tool(owner, name, { terminal: id, ...args })).toMatchObject({
        error: expect.stringContaining("not_found"),
      });
    }
  }
  expect(await tool(foreign, "terminal_list", { jobs: true })).toEqual({ jobs: [], omitted: 0 });
});

test.each([1, 20])("a full queue at %i gives one notice and keeps the screen", async (count) => {
  const s = await scene(count === 1 ? 1 : 1000);
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  for (let i = 0; i < count; i++) s.sessions.send({ session, text: "another", delivery: "queue" });
  const { id } = await s.create(session);
  await s.terminals.input(id, "lines 3\rexit 2\r", "agent");
  await s.told(id);
  await s.terminals.close(id);
  expect(s.items(session).filter((i) => i.kind === "notice")).toMatchObject([
    { text: expect.stringContaining("terminal_read") },
  ]);
  expect(await s.tool(session, "terminal_read", { terminal: id })).toMatchObject({
    closed: true,
    text: expect.stringContaining("line 3"),
  });
  await s.stop();
  const next = await s.restart();
  expect(
    next.items(session).filter((i) => i.kind === "notice" && i.text.includes(id)),
  ).toHaveLength(1);
});

test("manual closure, failed reads and secret scrubbing survive queue restart and unqueue", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "start" });
  await tick();
  const value = "private-348";
  const supplied = s.sessions.askForSecret(
    session,
    { label: "Test", reason: null },
    new AbortController().signal,
  );
  const request = s.sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  s.sessions.answer({ session, request, answer: { kind: "secret", value } });
  await supplied;
  const first = await s.tool(session, "terminal_create", { job: value });
  expect(first).toMatchObject({ job: "[secret]", name: "Terminal 1", startedBy: "agent" });
  const id = String("id" in first && first.id);
  const second = await s.create(session);
  await s.terminals.input(id, value + "\r", "agent");
  await s.terminals.waitFor(id, { kind: "text", text: "got " + value, after: 0 }, 10000);
  await s.terminals.close(id);
  await s.told(id);
  vi.spyOn(s.terminals, "read").mockRejectedValueOnce(new Error("read failed"));
  await s.terminals.input(second.id, "exit 5\r", "agent");
  await s.told(second.id);
  expect(s.row(second.id)).toMatchObject({ output: null, code: 5 });
  const queue = s.sessions.queue({ session }).entries;
  expect(queue).toMatchObject([
    { text: expect.stringContaining("was closed") },
    { text: expect.stringContaining("Output unavailable") },
  ]);
  expect(s.row(id)?.output).toContain("got [secret]");
  expect(JSON.stringify([s.logs, queue, s.row(id)])).not.toContain(value);
  s.sessions.unqueue({ session, entry: queue[0]!.id });
  await s.stop();
  const next = await s.restart();
  expect(next.sessions.queue({ session }).entries).toEqual(queue.slice(1));
  next.sessions.send({ session, text: "resume" });
  await tick();
  next.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(next.items(session).at(-1)).toMatchObject({
    kind: "user",
    automatic: "job-ended",
    automaticId: second.id,
  });
});

test("retention, pruning and omission counts leave pending and open jobs alone", async () => {
  const s = await scene();
  const session = s.start();
  const { id } = await s.create(session);
  const insert = s.db.prepare(
    "INSERT INTO terminal_jobs(id,session,name,created,state,ended,closed,told,output) VALUES(?,?,?,1,'closed',?,1,?,?)",
  );
  for (let i = 1; i <= 21; i++)
    insert.run("job-" + i, session, "🐋".repeat(60), i, 1, '"'.repeat(8192));
  insert.run("pending", session, "pending", 0, 0, null);
  s.terminals.jobs!.closed("job-21");
  expect(s.row("job-1")).toBeUndefined();
  expect(s.row("pending")).toBeDefined();
  const result = await s.tool(session, "terminal_list", { jobs: true });
  expect(result).toMatchObject({ omitted: 11 });
  if (!("jobs" in result) || !Array.isArray(result.jobs)) throw new Error("missing jobs");
  expect(result.jobs).toHaveLength(11);
  expect(result.jobs[0]).toMatchObject({ id, closed: false });
  expect(result.jobs[1]).toMatchObject({ id: "job-21" });
  expect(await s.tool(session, "terminal_read", { terminal: "job-21" })).toMatchObject({
    cut: true,
  });
  expect(await s.tool(session, "terminal_read", { terminal: "job-1" })).toMatchObject({
    error: expect.stringContaining("not_found"),
  });
});

test("archive suppresses a pending report, a refused archive leaves jobs alone and removal uses a notice", async () => {
  const s = await scene();
  const session = s.start();
  const { id } = await s.create(session);
  s.sessions.setHold(session, { reason: "working", until: s.clock.now() + 60000 });
  await expect(s.sessions.archive({ session, archived: true })).rejects.toMatchObject({
    code: "session_busy",
  });
  expect(s.row(id)?.state).toBe("running");
  s.sessions.setHold(session, undefined);
  const second = await s.create(session);
  await s.terminals.close(second.id, true);
  await s.told(second.id);
  expect(s.items(session)).toMatchObject([
    { kind: "notice", text: expect.stringContaining("worktree removal") },
  ]);
  await s.sessions.archive({ session, archived: true });
  expect(s.row(id)).toMatchObject({ state: "closed", told: 0, suppressed: 1, closed: 1 });
  expect(s.sessions.isArchived(session)).toBe(true);
  expect(s.items(session)).toHaveLength(1);
});

test("multibyte tails keep their newest whole characters and fences outgrow the output", () => {
  expect(jobTail("🐋" + "x".repeat(8191))).toBe("x".repeat(8191));
  expect(jobTail("a" + "🐋".repeat(2048))).toBe("🐋".repeat(2048));
  const ticks = "`".repeat(8192);
  expect(jobMessage("done", ticks)).toBe(
    "done Its last lines:\n" + ticks + "`text\n" + ticks + "\n" + ticks + "`",
  );
});

test("a full list and host hello with maximum names fit one frame each", () => {
  const terminals = Array.from({ length: 32 }, (_, number): Terminal & { number: number } => ({
    number: number + 1,
    id: String(number).padStart(64, "a"),
    name: "🐋".repeat(32),
    job: "🐋".repeat(60),
    title: "🐋".repeat(200),
    folder: "🐋".repeat(4096),
    target: { session: "s" },
    state: "running",
    startedBy: "agent",
    createdAt: 1,
    agentInputAt: null,
    offset: 0,
    ...size,
  }));
  const hello = { type: "hello", pid: 1, hostProtocol: 1, jobs: true, terminals } as const;
  expect(parseHostMessage(hello)).toEqual(hello);
  expect(encodeHostMessage(hello).byteLength).toBeLessThan(16 * 1024 * 1024);
  const result = terminalsListResultSchema.parse({ terminals });
  expect(encodeMessage({ type: "reply", id: 1, result }).byteLength).toBeLessThan(16 * 1024 * 1024);
});

test.each(["turn", "queue", "notice"])(
  "rollback leaves a pending end before %s acceptance, then two recoveries see one report",
  async (path) => {
    const s = await scene();
    const session = s.start();
    if (path === "queue") {
      s.sessions.send({ session, text: "working" });
      await tick();
    }
    const { id } = await s.create(session);
    s.db.exec(
      "CREATE TRIGGER interrupt_delivery AFTER UPDATE OF told ON terminal_jobs WHEN NEW.told=1 BEGIN SELECT RAISE(ABORT,'test interruption'); END",
    );
    await s.terminals.close(id, path === "notice");
    await until(() => s.failures.length > 0, "transaction interruption");
    expect(s.failures.splice(0).every((error) => String(error).includes("test interruption"))).toBe(
      true,
    );
    expect(s.row(id)).toMatchObject({ state: "closed", told: 0, closed: 1 });
    expect(s.db.prepare("SELECT id FROM queue_entries").all()).toHaveLength(0);
    expect(
      s.db.prepare("SELECT id FROM timeline_items WHERE instr(body,?)>0").all(id),
    ).toHaveLength(0);
    s.db.exec("DROP TRIGGER interrupt_delivery");
    await s.stop();
    const next = await s.restart();
    await s.told(id);
    await next.stop();
    const again = await s.restart();
    expect(
      again.items(session).filter((item) => "text" in item && item.text?.includes(id)),
    ).toMatchObject([{ kind: path === "notice" ? "notice" : "user" }]);
    expect(again.agent.opened).toEqual([]);
  },
);

test("missing host records become lost, sorted with pending ends by time then id", async () => {
  const s = await scene();
  const session = s.start();
  await s.stop();
  for (const id of ["b", "a", "c"])
    s.db
      .prepare("INSERT INTO terminal_jobs(id,session,name,created) VALUES(?,?,?,0)")
      .run(id, session, id);
  s.db.exec("UPDATE terminal_jobs SET state='exited',code=0,ended=1 WHERE id='c'");
  const next = await s.restart();
  await s.told("b");
  expect(next.items(session)[0]).toMatchObject({ automaticId: "c" });
  expect(next.sessions.queue({ session }).entries).toMatchObject([
    { text: expect.stringContaining("terminal a was lost") },
    { text: expect.stringContaining("terminal b was lost") },
  ]);
  expect(await next.tool(session, "terminal_read", { terminal: "a" })).toMatchObject({
    state: "lost",
    closed: true,
    unavailable: true,
  });
  await next.stop();
  const last = await s.restart();
  expect(last.sessions.queue({ session }).entries).toHaveLength(2);
  expect(last.agent.opened).toHaveLength(0);
});

test("archive wins during a delivery wait and refuses pending and later creates", async () => {
  const s = await scene();
  const session = s.start();
  const { id } = await s.create(session);
  let release!: () => void;
  const blocked = new Promise<void>((done) => {
    release = done;
  });
  const send = s.sessions.reportJob.bind(s.sessions);
  const waiting = vi.spyOn(s.sessions, "reportJob").mockImplementation(async (...args) => {
    await blocked;
    return send(...args);
  });
  await s.terminals.input(id, "exit 0\r", "agent");
  await until(() => waiting.mock.calls.length === 1, "delivery guard");
  const pending = s.create(session);
  const archive = s.sessions.archive({ session, archived: true });
  await expect(pending).rejects.toMatchObject({ code: "session_archived" });
  await archive;
  await expect(s.create(session)).rejects.toMatchObject({ code: "session_archived" });
  release();
  await tick();
  expect(s.items(session)).toEqual([]);
  expect(s.row(id)).toMatchObject({ state: "exited", code: 0, closed: 1, told: 0, suppressed: 1 });
  expect(s.terminals.list()).toEqual([]);
});

test("worktree removal closes the job and rejects a competing creation without waiting for itself", async () => {
  const s = await scene();
  const session = s.start();
  await s.stop();
  s.db
    .prepare(
      "INSERT INTO worktrees(id,project_id,session_id,repository,folder,session_folder,branch,base,base_commit,state,created) VALUES('w','p',?,?,?,?, 'feature',?,'abc','ready',1)",
    )
    .run(session, s.project, s.project, s.project, JSON.stringify({ kind: "current" }));
  s.db.prepare("UPDATE sessions SET worktree_id='w' WHERE id=?").run(session);
  const next = await s.restart();
  const { id } = await next.create(session);
  await next.sessions.removeWorktree(session, async (_project, _worktree, close) => {
    const pending = next.create(session);
    const closing = close();
    await expect(pending).rejects.toMatchObject({ code: "session_busy" });
    await closing;
    return { removed: true };
  });
  await s.told(id);
  expect(next.items(session)).toMatchObject([
    { kind: "notice", text: expect.stringContaining("worktree removal") },
  ]);
});

test("a job wakes a held session, preserving read marks, permission mode and its own usage", async () => {
  const s = await scene();
  const session = s.start();
  await s.sessions.setMode({ session, mode: "ask" });
  s.sessions.markUnread({ session });
  const untilTime = s.clock.now() + 60000;
  s.sessions.snooze({ session, until: untilTime });
  s.sessions.setHold(session, { reason: "waiting", until: untilTime });
  const { id } = await s.create(session);
  await s.terminals.input(id, "exit 0\r", "agent");
  await s.told(id);
  await tick();
  expect(s.sessions.read({ sessions: [session] }).sessions[0]?.data).toMatchObject({
    mode: "ask",
    state: "working",
    snoozedUntil: null,
    unread: true,
    hold: { reason: "waiting" },
    queue: { count: 0 },
  });
  s.agent.report({
    type: "usage",
    input: 2,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: null,
    cost: 1,
    model: "m",
  });
  expect(s.db.prepare("SELECT turn_seq FROM usage").get()?.turn_seq).toBe(s.items(session)[0]!.seq);
  expect(
    sessionsSendParamsSchema.parse({
      session,
      text: "forge",
      automatic: "job-ended",
      automaticId: id,
      from: { session },
    }),
  ).toEqual({ session, text: "forge" });
});

test("accepted reports cancel a limit continuation and a real reset still adds its own notice", async () => {
  const s = await scene();
  const session = s.start();
  await s.handlers["settings.update"]({ continueAfterLimit: true }, {} as Call);
  const stopAtLimit = () =>
    s.agent.report({
      type: "turn-ended",
      outcome: "failed",
      error: "Limit",
      limit: { resetsAt: s.clock.now() + 60000 },
    });
  s.sessions.send({ session, text: "start" });
  await tick();
  stopAtLimit();
  const continuation = () => s.db.prepare("SELECT continue_count,continue_at FROM sessions").get();
  expect(continuation()?.continue_at).toBeTypeOf("number");
  const { id } = await s.create(session);
  await s.terminals.close(id);
  await s.told(id);
  await tick();
  expect(continuation()).toEqual({ continue_count: 0, continue_at: null });
  s.clock.advance(120000);
  await tick();
  expect(s.items(session).filter((i) => "automatic" in i)).toMatchObject([
    { automatic: "job-ended" },
  ]);
  stopAtLimit();
  s.clock.advance(120000);
  await tick();
  expect(s.items(session).slice(-2)).toMatchObject([
    { kind: "notice" },
    { automatic: "limit-reset" },
  ]);
  expect(continuation()?.continue_count).toBe(1);
  const second = await s.create(session);
  await s.terminals.close(second.id);
  await s.told(second.id);
  expect(continuation()?.continue_count).toBe(0);
});

test("two competing ends keep order behind a schedule and a held agent message", async () => {
  const s = await scene();
  const session = s.start();
  const caller = s.start();
  await s.sessions.setMode({ session, mode: "ask" });
  await s.sessions.setMode({ session: caller, mode: "ask" });
  s.sessions.send({ session, text: "start" });
  await tick();
  const params = {
    session,
    text: "agent follow-up",
    delivery: "queue" as const,
    [sender]: { session: caller, signal: new AbortController().signal },
  };
  s.sessions.send(params);
  const schedules = s.sessions.schedules!;
  const { schedule } = await schedules.create({
    name: "Check",
    enabled: true,
    prompt: "scheduled",
    target: { kind: "self", session },
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
  });
  schedules.runNow(schedule.id);
  await tick();
  const [a, b] = await Promise.all([s.create(session, "A"), s.create(session, "B")]);
  await Promise.all([s.terminals.close(b.id), s.terminals.close(a.id), s.terminals.close(b.id)]);
  await s.told(a.id);
  expect(
    s.db
      .prepare("SELECT job_id,schedule_id,sender,ceiling,hops FROM queue_entries ORDER BY position")
      .all(),
  ).toMatchObject([
    { sender: caller, ceiling: "ask", hops: 1 },
    { schedule_id: schedule.id, sender: null },
    { job_id: b.id, sender: null, hops: null },
    { job_id: a.id, sender: null, hops: null },
  ]);
  await s.sessions.setMode({ session, mode: "full-access" });
  for (const automaticId of [schedule.id, b.id, a.id]) {
    s.agent.report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(s.items(session).at(-1)).toMatchObject({ automaticId });
  }
  expect(s.db.prepare("SELECT kind,sender,hops,ceiling FROM queue_entries").all()).toEqual([
    { kind: "held", sender: caller, hops: 1, ceiling: "ask" },
  ]);
});

test("cancelling as the host replies closes the shell without waking the session", async () => {
  const s = await scene();
  const session = s.start();
  const abort = new AbortController();
  const jobs = s.terminals.jobs!;
  const track = jobs.track.bind(jobs);
  vi.spyOn(jobs, "track").mockImplementationOnce((terminal) => {
    track(terminal);
    abort.abort(new Error("cancelled"));
  });
  await expect(
    s.terminals.create({ session }, size, "agent", abort.signal, "cancelled"),
  ).rejects.toThrow("cancelled");
  expect(s.terminals.list()).toEqual([]);
  expect(s.db.prepare("SELECT closed,suppressed,told FROM terminal_jobs").get()).toEqual({
    closed: 1,
    suppressed: 1,
    told: 0,
  });
  expect(s.items(session)).toEqual([]);
});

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
import { HostConnection } from "./host-connection.ts";
import { TerminalHost, idleExitMs } from "./host.ts";
import {
  encodeHostMessage,
  parseHostMessage,
  parseServerMessage,
  terminalsSocketName,
} from "./host-protocol.ts";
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
  return {
    ...server,
    host,
    clock,
    db,
    logs,
    exits,
    restart,
    row,
    told,
    dataDir,
    failures,
    project,
  };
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
  const read = vi.spyOn(again.terminals, "read");
  await again.terminals.close(id);
  expect(read).not.toHaveBeenCalled();
  expect(again.items(session).filter((t) => t.kind === "user")).toHaveLength(1);
  expect(again.agent.opened).toHaveLength(0);
  expect(
    await again.tool(session, "terminal_read", { terminal: id, lines: 2, skip: 1 }),
  ).toMatchObject({
    closed: true,
    state: "exited",
    exit: { code: 9 },
    more: true,
    text: String(s.row(id)?.output).split("\n").slice(-3, -1).join("\n"),
  });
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
  await give(s.sessions, session, value);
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
  expect(jobMessage("done", "ok")).toBe("done Its last lines:\n```text\nok\n```");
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
  await tick();
  expect(s.terminals.list()).toEqual([]);
  expect(s.db.prepare("SELECT closed,suppressed,told FROM terminal_jobs").get()).toEqual({
    closed: 1,
    suppressed: 1,
    told: 0,
  });
  expect(s.items(session)).toEqual([]);
});

function gatePromise() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function give(sessions: Sessions, session: string, value: string) {
  const supplied = sessions.askForSecret(
    session,
    { label: "Test", reason: null },
    new AbortController().signal,
  );
  const request = sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  sessions.answer({ session, request, answer: { kind: "secret", value } });
  await supplied;
}

test.each(["adapter", "server"])("a job outlives its %s and keeps its exit", async (end) => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const value = "private-job-value";
  const { id } = await s.create(session);
  await give(s.sessions, session, value);
  const second = await s.create(session);
  s.agent.report({ type: "turn-ended", outcome: "done" });
  s.agent.report({ type: "exited", code: 0, signal: null });
  await tick();
  if (end === "server") await s.stop();
  const next = end === "server" ? await s.restart() : s;
  for (const job of [id, second.id]) {
    await next.terminals.input(job, value + "\rexit 6\r", "agent");
    await s.told(job);
    const result = await next.tool(session, "terminal_read", { terminal: job });
    await next.terminals.close(job);
    const read = await next.tool(session, "terminal_read", { terminal: job });
    expect(s.row(job)).toMatchObject({
      code: 6,
      output: end === "server" ? null : expect.stringContaining("got [secret]"),
    });
    if (end === "server") {
      expect(result).toMatchObject({ unavailable: true });
      expect(read).toMatchObject({ closed: true, unavailable: true, exit: { code: 6 } });
      expect(read).not.toHaveProperty("offset");
      expect(read).not.toHaveProperty("cursor");
    }
    expect(
      JSON.stringify([
        s.row(job),
        next.items(session),
        read,
        result,
        next.sessions.queue({ session }),
        s.logs,
      ]),
    ).not.toContain(value);
  }
  expect(next.sessions.scrubJob(session, value)).toBe(value);
  expect(next.items(session).at(-1)).toMatchObject({
    automaticId: id,
    text: expect.stringContaining(end === "server" ? "Output unavailable" : "got [secret]"),
  });
});

test.each([20, 80])("a job joins wrapped rows at %i columns before scrubbing", async (cols) => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const value = "wrapped-test-value-123456789";
  await give(s.sessions, session, value);
  const { id } = await s.terminals.create(
    { session },
    { ...size, cols },
    "user",
    undefined,
    "wrap",
  );
  const read = vi.spyOn(s.terminals, "read");
  const prefix = "x".repeat(cols - 12);
  await s.terminals.input(id, prefix + value + "\rexit 0\r", "agent");
  await s.told(id);
  expect(read.mock.calls[0]?.[1]).toBe(50);
  await s.terminals.close(id);
  const retained = await s.tool(session, "terminal_read", { terminal: id });
  for (const text of [
    s.row(id)?.output,
    s.sessions.queue({ session }).entries[0]?.text,
    "text" in retained && retained.text,
  ]) {
    expect(String(text).replaceAll("\n", "")).not.toContain(value);
    expect(text).toContain("got " + prefix + "[secret]");
  }
});

test("a later value changes the job name on lists, exit and adoption", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const name = "name-before-answer";
  const { id } = await s.create(session, name);
  const events: unknown[] = [];
  s.terminals.watch((event, data) => {
    if (event === "terminals.changed") events.push(data);
  });
  await give(s.sessions, session, name);
  expect(s.terminals.list()[0]?.job).toBe("[secret]");
  await s.terminals.input(id, "exit 0\r", "agent");
  await s.told(id);
  expect(events.at(-1)).toMatchObject({ terminal: { job: "[secret]", state: "exited" } });
  expect(s.row(id)?.name).toBe("[secret]");
  await s.stop();
  const next = await s.restart();
  expect(next.terminals.list()[0]?.job).toBe("[secret]");
});

test("a report waiting for the worktree uses the latest values", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const value = "during-worktree-wait";
  const { id } = await s.create(session);
  const gate = gatePromise();
  const work = s.sessions.inWorktree.bind(s.sessions);
  const waiting = vi.spyOn(s.sessions, "inWorktree").mockImplementationOnce(async (...args) => {
    await gate.promise;
    return work(...args);
  });
  await s.terminals.input(id, value + "\rexit 0\r", "agent");
  await until(() => waiting.mock.calls.length === 1, "worktree wait");
  await give(s.sessions, session, value);
  gate.resolve();
  await s.told(id);
  expect(s.sessions.queue({ session }).entries[0]?.text).toContain("got [secret]");
  expect(s.row(id)?.output).toContain("got [secret]");
});

test("automatic job fields survive values matching the reason and id", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const { id } = await s.create(session);
  await give(s.sessions, session, "ended");
  await give(s.sessions, session, id.slice(0, 4));
  await s.terminals.close(id);
  await s.told(id);
  s.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(s.items(session).at(-1)).toMatchObject({
    kind: "user",
    automatic: "job-ended",
    automaticId: id,
  });
});

test("a late client job reply is closed even across archive", async () => {
  const s = await scene();
  const session = s.start();
  const requests = vi.spyOn(HostConnection.prototype, "request");
  const sent = gatePromise();
  const timer = s.clock.setTimeout.bind(s.clock);
  vi.spyOn(s.clock, "setTimeout").mockImplementation((fn, ms) => {
    if (ms === 5000 && requests.mock.calls.length) sent.resolve();
    return timer(fn, ms);
  });
  const created = s.terminals.create({ session }, size, "user", undefined, "late");
  await sent.promise;
  expect(requests).toHaveBeenCalled();
  s.clock.advance(5001);
  await expect(created).rejects.toMatchObject({ code: "terminals_unavailable" });
  await s.sessions.archive({ session, archived: true });
  await s.stop();
  const client = await HostClient.connect(join(s.dataDir, terminalsSocketName));
  const hello = await client.hello();
  client.close();
  expect(hello.terminals).toEqual([]);
});

test("host create requests require a valid job name and a session", () => {
  const request = {
    type: "request",
    id: 1,
    op: "create",
    target: { session: "s" },
    name: "Terminal 1",
    folder: "/",
    shell: "sh",
    env: {},
    startedBy: "user",
    ...size,
    job: "Build",
  };
  expect(parseServerMessage(request)).toEqual(request);
  expect(parseServerMessage({ ...request, job: "\n" })).toBeUndefined();
  expect(parseServerMessage({ ...request, target: { project: "p" } })).toBeUndefined();
});

test("a server with 1000 queued messages gives one notice without adding a report", async () => {
  const s = await scene();
  const session = s.start();
  const owners = Array.from({ length: 50 }, () => s.start());
  const { id } = await s.create(session);
  s.sessions.send({ session, text: "begin" });
  await tick();
  await give(s.sessions, session, "offline-value");
  await s.stop();
  const insert = s.db.prepare(
    "INSERT INTO queue_entries(session_id,id,position,kind,text,at) VALUES(?,?,?,'follow-up','queued',1)",
  );
  for (const owner of owners) for (let i = 0; i < 20; i++) insert.run(owner, String(i), i);
  const next = await s.restart();
  next.sessions.send({ session, text: "busy" });
  await tick();
  await next.terminals.input(id, "offline-value\rexit 7\r", "agent");
  await s.told(id);
  expect(s.row(id)).toMatchObject({ code: 7, output: null });
  expect(next.items(session).at(-1)).toMatchObject({
    kind: "notice",
    text: expect.stringContaining("Output unavailable"),
  });
  expect(s.db.prepare("SELECT count(*) AS n FROM queue_entries").get()?.n).toBe(1000);
});

test("closed jobs with equal end times keep the twenty greatest ids", async () => {
  const s = await scene();
  const session = s.start();
  for (let i = 10; i <= 30; i++)
    s.db
      .prepare(
        "INSERT INTO terminal_jobs(id,session,name,created,state,ended,closed,told) VALUES(?,?,'build',0,'closed',1,1,1)",
      )
      .run(String(i), session);
  s.terminals.jobs!.closed("30");
  expect(s.row("10")).toBeUndefined();
  expect(s.row("11")).toBeDefined();
  expect(s.row("30")).toBeDefined();
});

test("a closed read applies later values and pages exactly the retained lines", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const { id } = await s.create(session);
  const value = "retained-before-answer";
  await s.terminals.input(id, value + "\r", "agent");
  await s.terminals.waitFor(id, { kind: "text", text: "got " + value, after: 0 }, 10000);
  await s.terminals.close(id);
  await s.told(id);
  await give(s.sessions, session, value);
  expect(await s.tool(session, "terminal_read", { terminal: id, lines: 1, skip: 1 })).toMatchObject(
    { text: String(s.row(id)?.output).split("\n").at(-2)!.replace(value, "[secret]"), more: true },
  );
  expect(s.sessions.queue({ session }).entries[0]?.text).toContain("got [secret]");
});

test("adoption retries an interrupted close without replacing its captured output", async () => {
  const s = await scene();
  const session = s.start();
  const { id } = await s.create(session);
  await s.stop();
  s.db
    .prepare("UPDATE terminal_jobs SET state='closed',ended=1,output='captured' WHERE id=?")
    .run(id);
  const next = await s.restart();
  await until(() => s.row(id)?.closed === 1, "interrupted close");
  await s.told(id);
  expect(next.terminals.list()).toEqual([]);
  expect(s.row(id)?.output).toBe("captured");
});

test.each([true, false])(
  "a dropped host connection reconciles jobs when readoption succeeds = %s",
  async (found) => {
    const s = await scene();
    const session = s.start();
    const requests = vi.spyOn(HostConnection.prototype, "request");
    const { id } = await s.create(session);
    const connection = requests.mock.contexts[0] as HostConnection;
    if (!found) {
      await connection.request({ op: "close", terminal: id });
      s.host.end("test host gone");
    } else {
      s.db.prepare("UPDATE terminal_jobs SET state='closed',ended=1 WHERE id=?").run(id);
    }
    connection.close();
    await s.told(id);
    if (found) await until(() => s.terminals.list().length === 0, "retried close");
    expect(s.row(id)?.state).toBe(found ? "closed" : "lost");
  },
);

test("a create reply must name the requested job", async () => {
  const s = await scene();
  const session = s.start();
  const created = await s.create(session);
  const prompt = await s.terminals.waitFor(
    created.id,
    { kind: "text", text: "ws$ ", after: 0 },
    10_000,
  );
  expect(prompt.kind).toBe("text");
  const original = { ...created, offset: prompt.offset };
  vi.spyOn(HostConnection.prototype, "request").mockImplementationOnce(async (_request, reply) => {
    const result = { terminal: { ...original, id: "unexpected", number: 42 } };
    reply?.(result);
    return result;
  });
  await expect(s.create(session, "different")).rejects.toMatchObject({
    code: "terminals_unavailable",
  });
  expect(s.terminals.list()).toEqual([original]);
});

test("a cancelled report stops before session checks after a wait", async () => {
  const s = await scene();
  const session = s.start();
  const { id } = await s.create(session);
  const target = vi.spyOn(s.sessions, "scheduleTarget");
  const original = s.sessions.reportJob.bind(s.sessions);
  vi.spyOn(s.sessions, "reportJob").mockImplementationOnce((...args) => {
    s.terminals.jobs!.cancel(id);
    target.mockClear();
    return original(...args);
  });
  await s.terminals.close(id);
  await tick();
  expect(target).not.toHaveBeenCalled();
  expect(s.row(id)).toMatchObject({ suppressed: 1, told: 0 });
  expect(s.items(session)).toEqual([]);
});

test("queue acceptance rechecks the pending report inside the transaction", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const { id } = await s.create(session);
  s.db.exec(
    "CREATE TRIGGER cancel_entry AFTER INSERT ON queue_entries BEGIN UPDATE terminal_jobs SET suppressed=1 WHERE id=NEW.job_id; END",
  );
  await s.terminals.close(id);
  await s.told(id);
  expect(s.sessions.queue({ session }).entries).toEqual([]);
  expect(s.items(session).at(-1)).toMatchObject({ kind: "notice" });
  expect(s.row(id)).toMatchObject({ suppressed: 0, told: 1 });
});

test("a job turn preserves the hop count of an agent message", async () => {
  const s = await scene();
  const session = s.start();
  const caller = s.start();
  const signal = new AbortController().signal;
  const first = { session, text: "from agent", [sender]: { session: caller, signal } };
  s.sessions.send(first);
  await tick();
  const { id } = await s.create(session);
  await s.terminals.close(id);
  await s.told(id);
  s.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(s.items(session).at(-1)).toMatchObject({ automaticId: id });
  s.sessions.send({ session: caller, text: "working" });
  await tick();
  const reply = {
    session: caller,
    text: "reply",
    delivery: "queue" as const,
    [sender]: { session, signal },
  };
  s.sessions.send(reply);
  expect(s.db.prepare("SELECT hops FROM queue_entries WHERE sender=?").get(session)?.hops).toBe(2);
});

test("the host independently refuses a fifth job for the same session", async () => {
  const s = await scene();
  const session = s.start();
  const requests = vi.spyOn(HostConnection.prototype, "request");
  for (let i = 0; i < 4; i++) await s.create(session);
  const connection = requests.mock.contexts[0] as HostConnection;
  await expect(connection.request(requests.mock.calls[0]![0])).rejects.toMatchObject({
    code: "too_many_terminals",
  });
  await s.stop();
  const next = await s.restart();
  expect(next.terminals.list()).toHaveLength(4);
});

test("the first retained line follows scrubbing across the fifty-line boundary", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const { id } = await s.create(session);
  await give(
    s.sessions,
    session,
    Array.from({ length: 22 }, (_, i) => "line " + (39 + i)).join("\n"),
  );
  await s.terminals.input(id, "lines 100\rexit 0\r", "agent");
  await s.told(id);
  const lines = String(s.row(id)?.output).split("\n");
  expect(lines).toHaveLength(50);
  expect(lines).toContain("[secret]");
  expect(lines).not.toContain("line 60");
});

test("a value given as the host read finishes is applied before storing the tail", async () => {
  const s = await scene();
  const session = s.start();
  s.sessions.send({ session, text: "begin" });
  await tick();
  const { id } = await s.create(session);
  const value = "answer-at-read";
  const read = s.terminals.read.bind(s.terminals);
  vi.spyOn(s.terminals, "read").mockImplementationOnce(async (...args) => {
    const screen = await read(...args);
    await give(s.sessions, session, value);
    return screen;
  });
  await s.terminals.input(id, value + "\rexit 0\r", "agent");
  await s.told(id);
  expect(s.row(id)?.output).toContain("got [secret]");
});

import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { KnownItem, SessionEntity } from "@whaleshark/protocol";
import { afterAll, afterEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import type { AdapterEvent, BackgroundWork } from "./adapter.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import { standIn, standInVersion } from "./test-setups.ts";
import { AgentModels } from "./agent-models.ts";
import { AgentModes } from "./agent-modes.ts";
import { PatientDatabase, roomFrom } from "./full-disk.ts";
import { migrations } from "./migrations.ts";
import { batchMs } from "./timeline.ts";
import { Directory } from "./directory.ts";
import { maxProjects, Projects } from "./projects.ts";
import { backgroundLimitMs } from "./session-background.ts";
import { CutOffStore, forgetAfterMs, goOnAfterMs } from "./cut-off.ts";
import {
  idleCloseMs,
  maxQueued,
  maxSessions,
  sender,
  Sessions,
  stopTimeoutMs,
} from "./sessions.ts";
import { commandTool, runningCommand } from "./sessions-test-support.ts";
import { memoryDatabase } from "./test-connection.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "./test-sessions.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const secretValue = "hunter2-hunter2";
const tick = () => new Promise((resolve) => setImmediate(resolve));
const failed: unknown[] = [];
const dataDir = mkdtempSync(join(tmpdir(), "ws-"));
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

afterEach(() => {
  expect(failed.splice(0)).toEqual([]);
});

function addPicture(db: DatabaseSync, since: number) {
  const id = randomUUID();
  const folder = join(dataDir, "attachments", id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "fence.png"), "fence");
  db.prepare(
    `INSERT INTO attachments (id, kind, name, size, media_type, file, state, since)
     VALUES (?, 'image', 'fence.png', 5, 'image/png', 'fence.png', 'pending', ?)`,
  ).run(id, since);
  return id;
}

function setup(db = memoryDatabase(), folder?: { holds: boolean }) {
  db.prepare("INSERT OR IGNORE INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
    projectId,
    "Payments API",
    "/srv/api",
    folder ? "ask" : "trusted",
  );
  const clock = new TestClock();
  const directory = new Directory();
  const agent = testAdapter("test", undefined, { subagents: true, stopSubagent: true });
  const log = () => {};
  const projects = new Projects({
    db,
    directory,
    log,
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const sessions = new Sessions({
    db,
    directory,
    adapters: [agent.adapter],
    limit: maxSessions,
    projects,
    modes: new AgentModes([agent.adapter], log),
    defaultMode: () => "full-access",
    holdsSomethingToTrust: async () => folder?.holds ?? true,
    log,
    rawLog: { write: log },
    environment: () => Promise.resolve({}),
    variables: () => ({ env: { KEY: secretValue }, secrets: [secretValue] }),
    fail: (error) => failed.push(error),
    processes: new MemoryProcesses(),
    idleCloseMs,
    maxQueued,
    attachments: testAttachments(db, clock, { dataDir }),
    pages: testPages,
    models: new AgentModels({
      check: async () => ({ state: "ready", version: null }),
      environment: () => Promise.resolve({}),
      clock,
      log,
    }),
    clock,
  });
  sessions.recover();
  projects.load();
  sessions.load();
  sessions.goOnAfterRestart();
  const { report } = agent;
  const send = async (session: string, text = "go") => {
    sessions.send({ session, text });
    await tick();
  };
  const running = async () => {
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    await send(id);
    return id;
  };
  return {
    db,
    clock,
    sessions,
    agent,
    report,
    send,
    running,
    done: () => report({ type: "turn-ended", outcome: "done" }),
    runs: (...works: Partial<BackgroundWork>[]) =>
      report({
        type: "background",
        works: works.map((work, at) => ({
          key: `work/${at}`,
          kind: "command",
          text: `sleep ${at}`,
          since: clock.now(),
          ...work,
        })),
      }),
    data: (id: string) => (directory.get("session", id) as SessionEntity).data,
    items: (id: string) => sessions.fetch({ session: id }).items as KnownItem[],
    notices: (id: string) =>
      (sessions.fetch({ session: id }).items as KnownItem[]).flatMap((item) =>
        item.kind === "notice" ? [item.text] : [],
      ),
  };
}

const ended = (text: string, how: "done" | "failed" = "done"): AdapterEvent => ({
  type: "turn-started",
  after: { key: "work/0", kind: "command", text, since: 0, end: { at: 1, how } },
});
const says = (key: string, text: string): AdapterEvent => ({
  type: "item-added",
  key,
  content: { kind: "agent", author: "Test agent", model: null, text, streaming: false },
});
const asks = (key: string): AdapterEvent => ({
  type: "request",
  key,
  background: true,
  details: {
    kind: "approval",
    title: "Run a command",
    reason: null,
    subject: { kind: "command", command: "make review" },
    choices: [
      { id: "allow", label: "Allow", allows: true },
      { id: "deny", label: "Deny", allows: false },
    ],
  },
});

test("what runs in the background is listed also between turns, and leaves the session done", async () => {
  const h = setup();
  const id = await h.running();
  expect(h.data(id)).not.toHaveProperty("background");
  h.runs({ text: `KEY=${secretValue} npm run dev` });
  h.done();
  const [entry] = h.data(id).background ?? [];
  expect(entry).toEqual({
    id: entry?.id,
    kind: "command",
    text: "KEY=[secret] npm run dev",
    since: h.clock.now(),
    canStop: true,
  });
  expect(h.data(id).state).toBe("done");
  h.runs({ end: { at: 9, how: "failed" } });
  expect(h.data(id).background).toMatchObject([
    { id: entry?.id, canStop: false, end: { at: 9, how: "failed" } },
  ]);
});

test.each(["before", "after"])(
  "a background subagent leaves the list %s stop confirmation",
  async (when) => {
    const h = setup();
    const id = await h.running();
    h.report({
      type: "item-added",
      key: "subagent/1",
      content: {
        kind: "subagent",
        name: "review",
        description: "Review",
        depth: 1,
        status: "running",
        progress: null,
        result: null,
        resultCut: false,
        duration: null,
      },
    });
    h.runs({ kind: "subagent", text: "Review", subagent: "subagent/1" });
    h.done();
    const item = h.items(id).find(({ kind }) => kind === "subagent");
    expect(item).toMatchObject({ status: "running" });
    expect(h.data(id).background).toMatchObject([{ kind: "subagent", item: item?.id }]);
    const stopping = h.sessions.stopSubagent({ session: id, item: item!.id });
    if (when === "before") h.runs();
    h.agent.stops[0]!.resolve({ outcome: "stopped" });
    await stopping;
    if (when === "after") h.runs();
    await h.sessions.close();
    const next = await restart(h.db);
    expect(next.agent.opened).toHaveLength(0);
    expect(next.notices(id)).toEqual([]);
  },
);

test("a turn the agent begins by itself is a turn that says why it began", async () => {
  const h = setup();
  const id = await h.running();
  h.done();
  h.report(ended("npm test", "failed"));
  expect(h.data(id).state).toBe("working");
  h.report(says("m", "Two tests fail."));
  h.report({
    type: "usage",
    model: null,
    input: 5,
    output: 7,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: null,
    cost: 10,
  });
  h.report({ type: "turn-ended", outcome: "done", own: true });
  expect(h.data(id).state).toBe("done");
  expect(h.items(id).map(({ kind }) => kind)).toEqual(["user", "notice", "agent"]);
  expect(h.notices(id)).toEqual([
    "“npm test” failed in the background, so the agent went on by itself.",
  ]);
  expect(h.agent.last().turns).toEqual(["go"]);
  const [, notice] = h.items(id);
  expect(notice).toMatchObject({ startsTurn: true });
  expect(h.db.prepare("SELECT turn_seq, input, output FROM usage").all()).toMatchObject([
    { turn_seq: notice?.seq, input: 5, output: 7 },
  ]);
});

test("a message sent in the agent's own turn waits for its end and goes next", async () => {
  const h = setup();
  const id = await h.running();
  h.done();
  h.report(ended("npm test"));
  h.sessions.send({ session: id, text: "And now?", delivery: "queue" });
  h.report({ type: "turn-ended", outcome: "done", own: true });
  await tick();
  expect(h.agent.last().turns).toEqual(["go", "And now?"]);
  expect(h.data(id).state).toBe("working");
});

test("a message that meets the agent's own turn keeps its turn when that one ends", async () => {
  const h = setup();
  const id = await h.running();
  h.done();
  h.sessions.send({ session: id, text: "And now?" });
  h.report(ended("npm test"));
  h.report({ type: "turn-ended", outcome: "done", own: true });
  expect(h.data(id).state).toBe("working");
  await tick();
  expect(h.agent.last().turns).toEqual(["go", "And now?"]);
  h.done();
  expect(h.data(id).state).toBe("done");
  expect(h.notices(id)).toEqual([]);
});

test("a request between turns reaches the person, and its answer the agent", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({ kind: "subagent" });
  h.done();
  h.report(asks("a"));
  const { state, request } = h.data(id);
  expect(state).toBe("needs-you");
  h.sessions.answer({
    session: id,
    request: request?.id ?? "",
    answer: { kind: "approval", choice: "allow" },
  });
  await tick();
  expect(h.agent.last().answers).toMatchObject([{ key: "a" }]);
  expect(h.data(id)).toMatchObject({ state: "done", request: null });
});

test("a request of the background stays open over the end and the start of a turn", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({ kind: "subagent" });
  h.report(asks("a"));
  h.done();
  expect(h.data(id)).toMatchObject({ state: "needs-you", request: { kind: "approval" } });
  await h.send(id, "more");
  h.report({
    type: "item-added",
    key: "tests",
    content: { ...runningCommand, tool: { ...commandTool, command: "pnpm test" } },
  });
  h.clock.advance(30_000);
  expect(h.data(id).state).toBe("needs-you");
  expect(h.items(id).find((item) => item.kind === "request")).toMatchObject({
    outcome: "open",
    background: true,
  });
  expect(h.items(id).find((item) => item.kind === "tool")).toMatchObject({ status: "running" });
  h.report({ type: "request-withdrawn", key: "a" });
  expect(h.data(id)).toMatchObject({ state: "working", request: null });
  h.done();
  expect(h.data(id).state).toBe("done");
});

test("a stop closes the requests of the background with the turn", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({ kind: "subagent" });
  h.report(asks("a"));
  const stopped = h.sessions.stop({ session: id });
  expect(h.agent.last().interrupts).toBe(1);
  h.report({ type: "turn-ended", outcome: "interrupted" });
  await stopped;
  expect(h.data(id)).toMatchObject({ state: "stopped", request: null });
});

test("a stop while no turn runs closes the agent, and with it what runs in the background", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({});
  h.done();
  await h.sessions.stop({ session: id });
  expect(h.agent.last().closes).toBe(1);
  expect(h.data(id)).not.toHaveProperty("background");
  expect(h.notices(id)).toEqual([]);
});

test("a stop between turns closes the agent with an unconfirmed command", async () => {
  const h = setup();
  const id = await h.running();
  h.report({ type: "background-files", running: true });
  h.done();
  await h.sessions.stop({ session: id });
  expect(h.agent.last().closes).toBe(1);
});

test("one is stopped alone, and one that ended cannot be", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({}, {});
  h.done();
  const entry = h.data(id).background?.[1]?.id ?? "";
  const stopping = h.sessions.stopBackground({ session: id, id: entry });
  expect(h.agent.stops.map(({ key }) => key)).toEqual(["work/1"]);
  h.runs({}, { end: { at: 3, how: "stopped" } });
  h.agent.stops[0]?.resolve({ outcome: "stopped" });
  await stopping;
  await expect(h.sessions.stopBackground({ session: id, id: entry })).rejects.toMatchObject({
    code: "invalid_params",
  });
  expect(h.agent.last()).toMatchObject({ closes: 0, interrupts: 0 });
  await h.sessions.close();
  const next = await restart(h.db);
  expect(next.notices(id)).toEqual([wentOn("the command “sleep 0”")]);
});

test.each([0, forgetAfterMs])(
  "a thread closes during a stop and the server restarts %i ms later",
  async (delay) => {
    const h = await cutOff({}, {});
    const id = h.data(h.id).background![0]!.id;
    const stopping = h.sessions.stopBackground({ session: h.id, id });
    const stopped = { end: { at: 3, how: "stopped" } } as const;
    h.runs(stopped, {});
    h.runs(stopped, stopped);
    h.agent.stops[0]!.resolve({ outcome: "stopped" });
    await stopping;
    const saved = new CutOffStore(h.db);
    saved.load();
    expect(saved.left(h.id)?.works).toEqual([{ kind: "command", text: "sleep 1" }]);
    h.clock.advance(delay);
    await h.sessions.close();
    const next = await restart(h.db);
    expect(next.notices(h.id)).toEqual(delay ? [] : [wentOn("the command “sleep 1”")]);
  },
);

test("stopping the last command just before a restart leaves the session at rest", async () => {
  const h = await cutOff({});
  const id = h.data(h.id).background![0]!.id;
  const stopping = h.sessions.stopBackground({ session: h.id, id });
  h.runs({ end: { at: 3, how: "stopped" } });
  h.agent.stops[0]!.resolve({ outcome: "stopped" });
  await stopping;
  await h.sessions.close();
  const next = await restart(h.db);
  expect(next.agent.opened).toHaveLength(0);
  expect(next.notices(h.id)).toEqual([]);
});

test("a stop of one that the agent does not confirm fails after 10 seconds", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({});
  const entry = h.data(id).background?.[0]?.id ?? "";
  const stopping = h.sessions.stopBackground({ session: id, id: entry });
  h.clock.advance(10_000);
  await expect(stopping).rejects.toMatchObject({ code: "timed_out" });
});

test("the agent stays open while something runs, until the limit after the last ordinary turn", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({ text: "npm run dev" });
  h.done();
  h.clock.advance(backgroundLimitMs - 1000);
  h.report(ended("npm test"));
  h.report({ type: "turn-ended", outcome: "done", own: true });
  expect(h.agent.last().closes).toBe(0);
  h.clock.advance(1000);
  expect(h.agent.last().closes).toBe(1);
  expect(h.notices(id).at(-1)).toBe(
    "Ended what still ran in the background 4 hours after the last turn: “npm run dev”.",
  );
  expect(h.data(id)).not.toHaveProperty("background");
});

test("once nothing runs, the agent closes for being idle without a word", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({});
  h.done();
  h.clock.advance(idleCloseMs);
  expect(h.agent.last().closes).toBe(0);
  h.runs({ end: { at: 1, how: "done" } });
  h.clock.advance(idleCloseMs);
  expect(h.agent.last().closes).toBe(1);
  expect(h.notices(id)).toEqual([]);
});

test("archiving ends what runs in the background, and an agent that is gone says what ended", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({});
  h.done();
  await h.sessions.archive({ session: id, archived: true });
  expect(h.agent.last().closes).toBe(1);

  const other = await h.running();
  h.done();
  h.runs({ text: "a" }, { text: "b" });
  h.report({ type: "exited", code: 1, signal: null });
  expect(h.notices(other)).toEqual([
    "The agent ended, and with it what ran in the background: “a”, “b”.",
  ]);
  expect(h.data(other)).not.toHaveProperty("background");
});

test("after a restart nothing is shown as running", async () => {
  const h = setup();
  const id = await h.running();
  h.runs({});
  h.done();
  await h.sessions.close();
  expect(h.agent.last().closes).toBe(1);
  const next = setup(h.db);
  expect(next.data(id)).toMatchObject({ state: "done" });
  expect(next.data(id)).not.toHaveProperty("background");
});

test("a turn the agent begins while the session is being stopped is refused", async () => {
  const h = setup();
  const id = await h.running();
  const stopped = h.sessions.stop({ session: id });
  h.report({ type: "turn-ended", outcome: "interrupted" });
  h.report(ended("npm test"));
  expect(h.data(id).state).toBe("stopped");
  expect(h.agent.last().interrupts).toBe(2);
  h.clock.advance(stopTimeoutMs);
  await stopped;
});

const compacting = (trigger: "manual" | "auto" = "manual"): AdapterEvent => ({
  type: "item-added",
  key: "c",
  content: {
    kind: "compaction",
    trigger,
    status: "running",
    tokensBefore: null,
    tokensAfter: null,
  },
});

const wentOn = (what: string) =>
  `Whaleshark restarted, and what still ran in the background ended: ${what}. Start it again if you still need it.`;
const review = { kind: "subagent", text: "Review three pull requests" } as const;

/** A session that rests while something of it runs, on a server that then stops or crashes. */
async function cutOff(...works: Partial<BackgroundWork>[]) {
  const h = setup();
  const id = await h.running();
  h.runs(...works);
  h.done();
  return { ...h, id };
}

async function restart(db: ReturnType<typeof setup>["db"], after = goOnAfterMs) {
  const h = setup(db);
  h.clock.advance(after);
  await tick();
  return h;
}

test.each(["stop", "crash"])(
  "a session goes on by itself after a %s of the server",
  async (how) => {
    const { db, id, sessions } = await cutOff(review);
    if (how === "stop") await sessions.close();
    const h = await restart(db, goOnAfterMs - 1);
    expect(h.data(id).state).toBe("done");
    h.clock.advance(1);
    await tick();
    expect(h.data(id).state).toBe("working");
    const text = wentOn("the subagent “Review three pull requests”");
    expect(h.items(id).at(-1)).toMatchObject({ kind: "notice", text, startsTurn: true });
    expect(h.agent.last().turns).toEqual([`[From Whaleshark, not written by the person] ${text}`]);
    h.done();
    expect(h.data(id).state).toBe("done");
  },
);

test("commands wake the agent as well, and all that ended is in one line each", async () => {
  const { db, id } = await cutOff({ text: "pnpm test" }, { text: "pnpm lint" });
  const h = await restart(db);
  expect(h.data(id).state).toBe("working");
  expect(h.notices(id)).toEqual([
    expect.stringContaining("- the command “pnpm test”\n- the command “pnpm lint”"),
  ]);
});

test("a server that crashes again and again begins one turn, and tells the rest with the next message", async () => {
  const { db, id } = await cutOff(review);
  for (let crash = 0; crash < 3; crash++) await restart(db, goOnAfterMs - 1);
  let h = await restart(db);
  expect(h.data(id).state).toBe("working");
  h.runs({ text: "pnpm test" });
  h.done();
  for (let crash = 0; crash < 3; crash++) {
    h = await restart(db);
    expect(h.data(id).state).toBe("done");
    expect(h.agent.opened).toHaveLength(0);
  }
  await h.send(id, "And now?");
  expect(h.agent.last().turns).toEqual([
    expect.stringMatching(/^\[From Whaleshark.*“pnpm test”[^]*\n\nAnd now\?$/),
  ]);
  expect(h.items(id).slice(-2)).toMatchObject([
    { kind: "notice", text: wentOn("the command “pnpm test”") },
    { kind: "user", text: "And now?" },
  ]);
  h.runs({ text: "pnpm lint" });
  h.done();
  h = await restart(db);
  expect(h.data(id).state).toBe("working");
});

test("a turn that the restart itself began and cut off is not begun again", async () => {
  const { db, id } = await cutOff(review);
  await restart(db);
  const h = await restart(db);
  expect(h.data(id).state).toBe("stopped");
  expect(h.agent.opened).toHaveLength(0);
});

test.each(["before", "after"])(
  "a background approval opened %s a failure cannot restart the turn after a crash",
  async (when) => {
    const h = setup();
    const id = await h.running();
    h.report({ type: "reference", reference: "conversation" });
    h.runs({ kind: "subagent" });
    if (when === "before") h.report(asks("a"));
    h.report({ type: "turn-ended", outcome: "failed", error: "No more today" });
    if (when === "after") h.report(asks("a"));
    expect(h.data(id)).toMatchObject({ state: "needs-you", request: { kind: "approval" } });

    const next = await restart(h.db);
    expect(next.data(id)).toMatchObject({ state: "error", request: null });
    expect(next.agent.opened).toHaveLength(0);
    expect(next.items(id).filter(({ kind }) => kind === "turn-end")).toMatchObject([
      { outcome: "failed" },
    ]);
    expect(next.items(id).find(({ kind }) => kind === "request")).toMatchObject({
      outcome: "cancelled",
    });
  },
);

test("a new turn cut off with an older background approval still goes on", async () => {
  const h = setup();
  const id = await h.running();
  h.report({ type: "reference", reference: "conversation" });
  h.runs({ kind: "subagent" });
  h.report(asks("a"));
  h.report({ type: "turn-ended", outcome: "failed", error: "No more today" });
  await h.send(id, "more");
  const next = await restart(h.db);
  expect(next.data(id)).toMatchObject({ state: "working", request: null });
  expect(next.items(id).filter(({ kind }) => kind === "turn-end")).toMatchObject([
    { outcome: "failed" },
    { outcome: "interrupted" },
  ]);
});

test("nothing goes on that was stopped by the person, archived, or stopped at a limit or by an error", async () => {
  const stopped = setup();
  const id = await stopped.running();
  stopped.runs(review);
  const stop = stopped.sessions.stop({ session: id });
  stopped.report({ type: "turn-ended", outcome: "interrupted" });
  await stop;
  expect((await restart(stopped.db)).data(id).state).toBe("stopped");

  const ended = await cutOff(review);
  await ended.sessions.stop({ session: ended.id });
  const after = await restart(ended.db);
  expect(after.data(ended.id).state).toBe("done");
  expect(after.notices(ended.id)).toEqual([]);

  const archived = await cutOff(review);
  await archived.sessions.archive({ session: archived.id, archived: true });
  expect((await restart(archived.db)).agent.opened).toHaveLength(0);

  const limited = setup();
  const other = await limited.running();
  limited.runs(review);
  limited.report({ type: "turn-ended", outcome: "failed", error: "No more today" });
  expect((await restart(limited.db)).data(other).state).toBe("error");
});

test("what ended before the restart is not told, apart from the moment the stop itself takes", async () => {
  const before = await cutOff(review);
  before.runs({ ...review, end: { at: 1, how: "done" } });
  before.clock.advance(forgetAfterMs);
  expect((await restart(before.db)).data(before.id).state).toBe("done");

  const together = await cutOff(review);
  together.report({ type: "exited", code: null, signal: "SIGTERM" });
  await together.sessions.close();
  expect((await restart(together.db)).data(together.id).state).toBe("working");
});

test("a message sent first tells the agent, and then nothing goes on by itself", async () => {
  const { db, id } = await cutOff(review);
  const h = await restart(db, 1);
  await h.send(id, "Are you there?");
  h.done();
  h.clock.advance(goOnAfterMs);
  await tick();
  expect(h.agent.last().turns).toHaveLength(1);
  expect(h.agent.last().turns[0]).toContain("“Review three pull requests”");
});

const turnCut = "Whaleshark restarted in the middle of the last turn.";

/** A session in the middle of a turn that already did something, on a server that then crashes. */
async function inTurn() {
  const h = setup();
  const id = await h.running();
  h.report({ type: "reference", reference: "conversation" });
  h.report(says("a", "Looking"));
  return { ...h, id };
}

test("a turn that was cut off goes on, and shows as working until it does", async () => {
  const { db, id, runs } = await inTurn();
  runs({ text: "pnpm test" });
  const h = await restart(db, goOnAfterMs - 1);
  expect(h.data(id)).toMatchObject({
    state: "working",
    hold: { reason: "Goes on after a restart" },
  });
  expect(h.agent.opened).toHaveLength(0);
  h.clock.advance(1);
  await tick();
  expect(h.data(id).state).toBe("working");
  expect(h.data(id).hold ?? null).toBeNull();
  expect(h.agent.last().options.reference).toBe("conversation");
  expect(h.agent.last().turns).toEqual([
    expect.stringMatching(/^\[From Whaleshark.*then go on\.\n\n.*too: the command “pnpm test”/),
  ]);
  expect(h.items(id).at(-1)).toMatchObject({
    kind: "notice",
    startsTurn: true,
    text: expect.stringContaining(turnCut),
  });
  h.done();
  expect(h.data(id).state).toBe("done");
});

test("a message that the agent did nothing with yet is given again", async () => {
  const { db, id, done, send } = await inTurn();
  done();
  await send(id, "Paint the fence");
  const h = await restart(db);
  expect(h.agent.last().turns[0]).toMatch(/may not have reached you:\n\nPaint the fence$/);
});

test.each(["message", "steer"])(
  "a restart during Claude's tool input does not repeat the %s or picture",
  { timeout: 30_000 },
  async (delivery) => {
    const { agent, sessions, running, data, db, clock } = setup();
    const receipts: AdapterEvent["type"][] = [];
    const claude = claudeCodeAdapter({ locate: () => standIn(standInVersion) });
    vi.spyOn(agent.adapter, "open").mockImplementation((options) =>
      claude.open({
        ...options,
        report(event) {
          if (event.type === "turn-accepted" || event.type === "message-taken")
            receipts.push(event.type);
          options.report(event);
        },
        folder: dataDir,
        env: { HOME: dataDir, PATH: process.env.PATH ?? "" },
      }),
    );
    onTestFinished(() => sessions.close());
    const id = await running();
    const wait = { timeout: 10_000 };
    await vi.waitFor(() => expect(data(id).state).toBe("done"), wait);
    expect(receipts).toEqual(["turn-accepted"]);
    receipts.length = 0;
    const spy = vi.spyOn(ClaudeCodeMapping.prototype, "message");
    onTestFinished(() => {
      spy.mockRestore();
    });
    const picture = addPicture(db, clock.now());
    if (delivery === "steer") {
      sessions.send({ session: id, text: "steer-before-tool Paint the fence" });
      await vi.waitFor(
        () => expect(spy).toHaveBeenCalledWith(expect.objectContaining({ subtype: "init" })),
        wait,
      );
      sessions.send({ session: id, text: "In green", attachments: [picture], delivery });
    } else {
      sessions.send({ session: id, text: "tool-input Paint the fence", attachments: [picture] });
    }
    await vi.waitFor(
      () =>
        expect(spy).toHaveBeenCalledWith(
          expect.objectContaining({
            event: expect.objectContaining({
              delta: expect.objectContaining({ type: "input_json_delta" }),
            }),
          }),
        ),
      wait,
    );
    expect(receipts).toEqual([delivery === "steer" ? "message-taken" : "turn-accepted"]);
    await sessions.close();
    const next = await restart(db);
    expect(next.agent.last().turns).toEqual([expect.stringMatching(/then go on\.$/)]);
    expect(next.agent.last().turnAttachments).toEqual([[]]);
  },
);

test("a restart continues an accepted turn without repeating its message or picture", async () => {
  const { db, id, done, sessions, clock, report } = await inTurn();
  done();
  const picture = addPicture(db, clock.now());
  sessions.send({ session: id, text: "Paint the fence", attachments: [picture] });
  await tick();
  report({ type: "turn-accepted" });
  await sessions.close();
  const next = await restart(db);
  expect(next.agent.last().turns).toEqual([expect.stringMatching(/then go on\.$/)]);
  expect(next.agent.last().turnAttachments).toEqual([[]]);
});

test("a restart continues without repeating a steer and picture the agent took", async () => {
  const { db, id, done, send, sessions, clock, report, agent } = await inTurn();
  done();
  await send(id, "Paint the fence");
  report({ type: "turn-accepted" });
  const picture = addPicture(db, clock.now());
  sessions.send({ session: id, text: "In green", attachments: [picture], delivery: "steer" });
  const { key } = agent.last().steers[0]!;
  report({ type: "message-taken", key });
  await sessions.close();
  const next = await restart(db);
  expect(next.agent.last().turns).toEqual([expect.stringMatching(/then go on\.$/)]);
  expect(next.agent.last().turnAttachments).toEqual([[]]);
});

test("a server that crashes in the middle of turns again and again begins one turn", async () => {
  const { db, id } = await inTurn();
  await restart(db, goOnAfterMs - 1);
  const first = await restart(db);
  expect(first.agent.opened).toHaveLength(1);
  first.report({ type: "reference", reference: "conversation" });
  for (let crash = 0; crash < 3; crash++) {
    const h = await restart(db);
    expect(h.data(id).state).toBe("stopped");
    expect(h.agent.opened).toHaveLength(0);
  }
  const h = await restart(db);
  await h.send(id, "And now?");
  expect(h.agent.last().turns[0]).toContain(turnCut);
});

test("a turn that waited for the person goes on, and the agent asks again", async () => {
  const waiting = await inTurn();
  waiting.report(asks("ask"));
  const { id } = waiting;
  expect(waiting.data(id).state).toBe("needs-you");
  const h = await restart(waiting.db);
  expect(h.data(id)).toMatchObject({ state: "working", request: null });
  expect(h.items(id).find(({ kind }) => kind === "request")).toMatchObject({
    outcome: "cancelled",
  });
  expect(h.agent.last().answers).toEqual([]);
  expect(h.agent.last().turns).toEqual([
    expect.stringContaining("nothing was allowed or refused. Ask again"),
  ]);
  h.report(asks("ask"));
  expect(h.data(id)).toMatchObject({ state: "needs-you", request: { kind: "approval" } });
});

test("a normal shutdown leaves an exhausted crash retry stopped", async () => {
  const { db, id } = await inTurn();
  expect((await restart(db)).data(id).state).toBe("working");
  const stopped = await restart(db);
  expect(stopped.data(id).state).toBe("stopped");
  await stopped.sessions.close();
  const later = await restart(db);
  expect(later.data(id).state).toBe("stopped");
  expect(later.agent.opened).toEqual([]);
});

test("a turn goes on after each stop that the server was told to make, and once after a crash", async () => {
  const { db, id, sessions } = await inTurn();
  await sessions.close();
  for (let update = 0; update < 3; update++) {
    const h = await restart(db);
    expect(h.data(id).state).toBe("working");
    expect(h.agent.opened).toHaveLength(1);
    await h.sessions.close();
  }
  for (const state of ["working", "working", "stopped"])
    expect((await restart(db)).data(id).state).toBe(state);
});

test("a restart while waiting for folder trust keeps the next message and its file", async () => {
  const folder = { holds: false };
  const first = setup(memoryDatabase(), folder);
  const id = await first.running();
  first.report({ type: "reference", reference: "conversation" });
  first.done();
  folder.holds = true;
  const picture = addPicture(first.db, first.clock.now());
  first.sessions.send({ session: id, text: "Paint it like this", attachments: [picture] });
  await tick();
  expect(first.data(id).request?.kind).toBe("trust");
  const next = await restart(first.db);
  const request = next.data(id).request;
  expect(request?.kind).toBe("trust");
  next.sessions.answer({
    session: id,
    request: request!.id,
    answer: { kind: "trust", trusted: true },
  });
  await tick();
  expect(next.agent.last().options.reference).toBe("conversation");
  expect(next.agent.last().turns).toEqual([
    expect.stringMatching(/may not have reached you:\n\nPaint it like this$/),
  ]);
  expect(next.agent.last().turnAttachments).toMatchObject([[{ name: "fence.png" }]]);
  expect(next.notices(id).join(" ")).not.toContain("without an answer");
});

test("an agent that had not named its conversation starts again with the same message and its attachments", async () => {
  const { db, sessions, clock } = setup();
  const { id } = sessions.start({ project: projectId, agent: "test" }).session;
  const picture = addPicture(db, clock.now());
  sessions.send({ session: id, text: "Paint it like this", attachments: [picture] });
  await tick();
  for (let update = 0; update < 2; update++) {
    const h = await restart(db);
    expect(h.agent.last().options.reference).toBeUndefined();
    expect(h.agent.last().turns).toEqual(["Paint it like this"]);
    expect(h.agent.last().turnAttachments).toMatchObject([[{ name: "fence.png" }]]);
    expect(h.notices(id).at(-1)).toBe(
      "Whaleshark restarted before the agent began, so it gets the last message again.",
    );
    expect(h.items(id).filter(({ kind }) => kind === "user")).toHaveLength(1);
    await h.sessions.close();
  }
});

test("a person who writes before it goes on does not take the message away that the agent never had", async () => {
  const { db, sessions } = setup();
  const { id } = sessions.start({ project: projectId, agent: "test" }).session;
  sessions.send({ session: id, text: "Paint the fence" });
  await tick();
  const h = await restart(db, 0);
  await h.send(id, "In green");
  expect(h.agent.last().turns).toEqual([
    expect.stringMatching(
      /^\[From Whaleshark.*may not have reached you:\n\nPaint the fence\n\nIn green$/s,
    ),
  ]);
});

test.each([false, true])(
  "a second restart keeps both messages and the picture while the agent opens (has reference: %s)",
  async (hasReference) => {
    const { db, sessions, clock, report } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const picture = addPicture(db, clock.now());
    sessions.send({ session: id, text: "Paint the fence", attachments: [picture] });
    await tick();
    if (hasReference) report({ type: "reference", reference: "conversation" });
    await sessions.close();
    const h = await restart(db, 0);
    let release = () => {};
    h.agent.failures.hold = new Promise<void>((resolve) => (release = resolve));
    await h.send(id, "In green");
    expect(h.agent.opens.held).toBe(1);
    const closing = h.sessions.close();
    release();
    await closing;
    expect(h.agent.opened.flatMap(({ turns }) => turns)).toEqual([]);
    const next = await restart(db);
    expect(next.agent.last().turns).toEqual([
      expect.stringContaining("Paint the fence\n\nIn green"),
    ]);
    expect(next.agent.last().turns[0]?.match(/From Whaleshark/g)).toHaveLength(1);
    expect(next.agent.last().turnAttachments).toMatchObject([[{ name: "fence.png" }]]);
    next.report({ type: "reference", reference: "conversation" });
    next.report({ type: "turn-accepted" });
    await next.sessions.close();
    const continued = await restart(db);
    expect(continued.agent.last().turns).toEqual([expect.stringMatching(/then go on\.$/)]);
    expect(continued.agent.last().turnAttachments).toEqual([[]]);
  },
);

test("a message whose attachment is gone is given again without it", async () => {
  const { db, sessions, clock } = setup();
  const { id } = sessions.start({ project: projectId, agent: "test" }).session;
  const picture = addPicture(db, clock.now());
  sessions.send({ session: id, text: "Paint it like this", attachments: [picture] });
  await tick();
  db.prepare("DELETE FROM attachments").run();
  const h = await restart(db);
  expect(h.agent.last().turns).toEqual(["Paint it like this"]);
});

test("a turn that the person was stopping is only told", async () => {
  const { db, id, sessions } = await inTurn();
  void sessions.stop({ session: id });
  const h = await restart(db);
  expect(h.data(id).state).toBe("stopped");
  expect(h.agent.opened).toHaveLength(0);
  await h.send(id, "Go on");
  expect(h.agent.last().turns).toEqual([
    expect.stringMatching(/^\[From Whaleshark.*repeat anything\.\n\nGo on$/),
  ]);
  h.done();
  await h.send(id, "More");
  expect(h.agent.last().turns.at(-1)).toBe("More");
});

test("a turn stopped before the crash is not told of", async () => {
  const { db, id, sessions, report } = await inTurn();
  const stop = sessions.stop({ session: id });
  report({ type: "turn-ended", outcome: "interrupted" });
  await stop;
  const h = await restart(db);
  await h.send(id, "Go on");
  expect(h.agent.last().turns).toEqual(["Go on"]);
});

async function waitingMessage(file = ":memory:") {
  const db = new PatientDatabase(file);
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  for (const migration of migrations) migration.run(db);
  let free = roomFrom;
  db.watchDisk({ free: () => free, log: () => {}, fail: (error) => failed.push(error) });
  const h = setup(db);
  const session = await h.running();
  h.sessions.send({ session, text: "deploy", delivery: "queue" });
  const [queued] = h.sessions.queue({ session }).entries;
  if (!queued) throw new Error("Missing message");
  return {
    ...h,
    params: { session, entry: queued.id },
    space: (bytes: number) => {
      free = bytes;
    },
  };
}

test.each(["sendQueued", "steer"])(
  "a receipt on a full disk prevents replay of %s",
  async (action) => {
    const folder = mkdtempSync(join(dataDir, "receipt-"));
    const file = join(folder, "server.db");
    const h = await waitingMessage(file);
    const { session } = h.params;
    if (action === "sendQueued") h.sessions.sendQueued(h.params);
    else {
      h.sessions.unqueue(h.params);
      h.sessions.send({ session, text: "deploy", delivery: "steer" });
    }
    const key = h.agent.last().steers[0]!.key;
    h.space(0);
    h.report({ type: "message-taken", key });
    h.done();
    const saved = join(folder, "saved.db");
    copyFileSync(file, saved);
    const db = new PatientDatabase(saved);
    onTestFinished(() => db.close());
    db.watchDisk({ free: () => roomFrom, log: () => {}, fail: (error) => failed.push(error) });
    const next = await restart(db);
    next.done();
    await tick();
    expect(next.agent.last().turns).not.toContain("deploy");
    expect(next.sessions.queue({ session }).entries).toMatchObject([
      { text: "deploy", held: true },
    ]);
  },
);

test("a full disk refuses another follow-up before acknowledging it", async () => {
  const h = await waitingMessage();
  h.space(0);
  expect(() =>
    h.sessions.send({ session: h.params.session, text: "later", delivery: "queue" }),
  ).toThrow("disk is full");
  expect(h.sessions.queue(h.params).entries).toHaveLength(1);
});

test.each([false, true])(
  "shutdown remembers a delayed queue and whether it was stopped (%s)",
  async (stop) => {
    const file = join(mkdtempSync(join(dataDir, "retry-")), "server.db");
    const h = await waitingMessage(file);
    h.space(0);
    h.done();
    await tick();
    if (stop) {
      h.space(roomFrom);
      await h.sessions.stop({ session: h.params.session });
    }
    await h.sessions.close();
    h.db.close();
    const db = new PatientDatabase(file);
    onTestFinished(() => db.close());
    db.watchDisk({ free: () => roomFrom, log: () => {}, fail: (error) => failed.push(error) });
    const next = await restart(db);
    expect(next.agent.opened.flatMap((agent) => agent.turns)).toEqual(stop ? [] : ["deploy"]);
  },
);

test("an interrupted background turn cancels delivery waiting for disk space", async () => {
  const h = await waitingMessage();
  h.space(0);
  h.done();
  h.report(ended("npm test"));
  h.report({ type: "turn-ended", outcome: "interrupted", own: true });
  expect(h.data(h.params.session).state).toBe("stopped");
  h.space(roomFrom);
  h.clock.advance(2000);
  await tick();
  expect(h.agent.last().turns).toEqual(["go"]);
});

test("a stop cancels delivery waiting for disk space", async () => {
  const h = await waitingMessage();
  h.space(0);
  h.done();
  await tick();
  h.space(roomFrom);
  await h.sessions.stop({ session: h.params.session });
  h.clock.advance(2000);
  await tick();
  expect(h.agent.last().turns).toEqual(["go"]);
  expect(h.sessions.queue(h.params).entries).toHaveLength(1);
});

test("a full disk delays automatic delivery until the queue can be saved", async () => {
  const h = await waitingMessage();
  h.space(0);
  h.done();
  await tick();
  expect(h.agent.last().turns).toEqual(["go"]);
  expect(h.sessions.queue(h.params).entries).toHaveLength(1);
  h.space(roomFrom);
  h.clock.advance(2000);
  await tick();
  expect(h.agent.last().turns).toEqual(["go", "deploy"]);
  expect(h.sessions.queue(h.params).entries).toEqual([]);
});

test.each(["working", "stopped"])("a full disk refuses sendQueued while %s", async (state) => {
  const h = await waitingMessage();
  if (state === "stopped") h.report({ type: "turn-ended", outcome: "interrupted" });
  h.space(0);
  expect(() => h.sessions.sendQueued(h.params)).toThrow("disk is full");
  expect(h.sessions.queue(h.params).entries).toMatchObject([{ kind: "follow-up" }]);
});

test.each(["editQueued", "moveQueued"] as const)("a full disk refuses %s", async (action) => {
  const { sessions, params, space } = await waitingMessage();
  sessions.send({ session: params.session, text: "later", delivery: "queue" });
  space(0);
  expect(() => sessions[action]({ ...params, before: null, text: "change" })).toThrow(
    "disk is full",
  );
});

test.each(["unqueue", "restoreQueued"] as const)(
  "a full disk refuses %s without changing the queue",
  async (action) => {
    const { sessions, params, space } = await waitingMessage();
    if (action === "restoreQueued") sessions.unqueue(params);
    const before = sessions.queue(params);
    space(0);
    expect(() => sessions[action](params)).toThrow("disk is full");
    expect(sessions.queue(params)).toEqual(before);
    space(roomFrom);
    sessions[action](params);
    expect(sessions.queue(params).entries).toHaveLength(action === "unqueue" ? 0 : 1);
  },
);

test.each(["a hold", "background work", "a running child"])(
  "a full-disk stop of %s survives a crash after the turn ends",
  async (kind) => {
    const folder = mkdtempSync(join(dataDir, "stop-"));
    const file = join(folder, "server.db");
    let free = roomFrom;
    const watch = { free: () => free, log: () => {}, fail: (error: unknown) => failed.push(error) };
    const db = new PatientDatabase(file);
    onTestFinished(() => db.close());
    for (const migration of migrations) migration.run(db);
    db.watchDisk(watch);
    const h = setup(db);
    const id = await h.running();
    h.report({ type: "reference", reference: "conversation" });
    const parent = h.agent.last();
    if (kind === "a running child") {
      const signal = new AbortController().signal;
      const start = {
        project: projectId,
        agent: "test",
        [sender]: { session: id, signal, childStart: { parent: id } },
      };
      await h.send(h.sessions.start(start).session.id);
    } else if (kind === "a hold") {
      h.sessions.setHold(id, { reason: "Waiting", until: h.clock.now() + 60_000 });
      free = 0;
    } else h.runs({});
    parent.options.report({ type: "turn-ended", outcome: "done" });
    expect(h.data(id).state).toBe(kind === "a hold" ? "working" : "done");
    free = 0;
    const stopped = h.sessions.stop({ session: id });
    if (kind === "a running child") {
      expect(h.agent.last().interrupts).toBe(1);
      h.report({ type: "turn-ended", outcome: "interrupted" });
    }
    await stopped;
    if (kind !== "a running child") expect(parent.closes).toBe(1);

    const recovered = join(folder, "recovered.db");
    copyFileSync(file, recovered);
    free = roomFrom;
    const next = new PatientDatabase(recovered);
    onTestFinished(() => next.close());
    next.watchDisk(watch);
    for (let attempt = 0; attempt < 2; attempt++) {
      const after = await restart(next);
      expect(after.agent.opened).toHaveLength(0);
    }
  },
);

test("a stop before it goes on holds, also over another restart", async () => {
  const { db, id } = await inTurn();
  const h = await restart(db, 1);
  await h.sessions.stop({ session: id });
  h.clock.advance(goOnAfterMs);
  await tick();
  for (const next of [h, await restart(db)]) {
    expect(next.data(id).state).toBe("stopped");
    expect(next.agent.opened).toHaveLength(0);
  }
});

test.each(["done", "interrupted"])(
  "manual compaction keeps the warning after stopping automatic resumption when %s",
  async (outcome) => {
    const { db, id } = await inTurn();
    const h = await restart(db, 1);
    await h.sessions.stop({ session: id });
    h.sessions.compact({ session: id });
    await tick();
    expect(h.agent.last().compactions).toBe(1);
    h.report(compacting());
    h.clock.advance(batchMs);
    if (outcome === "done") h.done();
    const next = outcome === "done" ? h : await restart(db);
    if (outcome === "interrupted") {
      expect(next.agent.last()).toMatchObject({ compactions: 1, turns: [] });
      next.done();
      expect(next.items(id).find((item) => item.kind === "compaction")).toMatchObject({
        status: "cancelled",
      });
    }
    await next.send(id, "Go on");
    expect(next.agent.last().turns).toEqual([
      expect.stringMatching(/^\[From Whaleshark.*repeat anything\.\n\nGo on$/),
    ]);
    next.done();
    await next.send(id, "More");
    expect(next.agent.last().turns.at(-1)).toBe("More");
  },
);

test("a cut turn stays as it is when it was archived, or its conversation cannot be taken up", async () => {
  const archived = await inTurn();
  const between = await restart(archived.db, 1);
  await between.sessions.stop({ session: archived.id });
  await between.sessions.archive({ session: archived.id, archived: true });
  expect((await restart(archived.db)).agent.opened).toHaveLength(0);

  const fresh = setup();
  const id = await fresh.running();
  fresh.report(says("a", "Looking"));
  fresh.clock.advance(1000);
  const h = await restart(fresh.db);
  expect(h.data(id).state).toBe("stopped");
  expect(h.agent.opened).toHaveLength(0);
});

test("a message sent before it goes on tells the agent and ends the wait", async () => {
  const { db, id } = await inTurn();
  const h = await restart(db, 1);
  await h.send(id, "Are you there?");
  expect(h.data(id).hold ?? null).toBeNull();
  expect(h.agent.last().turns[0]).toContain(turnCut);
  h.done();
  h.clock.advance(goOnAfterMs);
  await tick();
  expect(h.agent.last().turns).toHaveLength(1);
});

const compactsAgain =
  "Whaleshark restarted before the conversation was compacted, so it is compacted again.";

/** A session whose agent compacts because the person asked, on a server that then crashes. */
async function inCompaction(message?: string) {
  const h = await inTurn();
  h.done();
  if (message === undefined) h.sessions.compact({ session: h.id });
  else h.sessions.send({ session: h.id, text: message });
  await tick();
  h.report(compacting());
  h.clock.advance(batchMs);
  return h;
}

const compactionRows = (db: DatabaseSync) =>
  db.prepare("SELECT value FROM settings WHERE name GLOB 'compact-again:*'").all();

function expectNoCompaction(h: ReturnType<typeof setup>, id: string) {
  expect(h.data(id).state).toBe("stopped");
  expect(h.data(id).hold ?? null).toBeNull();
  expect(h.agent.opened).toHaveLength(0);
  expect(compactionRows(h.db)).toEqual([]);
}

test.each(["stop", "crash"])(
  "a compaction is done again after a %s of the server, and then what waited goes out",
  async (how) => {
    const { db, id, sessions } = await inCompaction();
    for (const text of ["First", "Second"]) sessions.send({ session: id, text, delivery: "queue" });
    if (how === "stop") await sessions.close();
    const h = await restart(db, goOnAfterMs - 1);
    expect(h.data(id)).toMatchObject({
      state: "working",
      hold: { reason: "Goes on after a restart" },
    });
    expect(h.agent.opened).toHaveLength(0);
    h.clock.advance(1);
    await tick();
    expect(h.agent.opened).toHaveLength(1);
    expect(h.agent.last()).toMatchObject({
      options: { reference: "conversation" },
      compactions: 1,
      turns: [],
    });
    expect(h.data(id).state).toBe("working");
    expect(h.data(id).hold ?? null).toBeNull();
    expect(h.items(id).at(-1)).toMatchObject({
      kind: "notice",
      text: compactsAgain,
      startsTurn: true,
    });
    expect(h.items(id).filter(({ kind }) => kind === "compaction")).toMatchObject([
      { status: "cancelled" },
    ]);
    h.done();
    await tick();
    expect(h.agent.last().turns).toEqual(["First"]);
    expect(compactionRows(db)).toEqual([]);
    h.done();
    await tick();
    expect(h.agent.last().turns).toEqual(["First", "Second"]);
    h.done();
    expect(h.data(id).state).toBe("done");
    expect(h.agent.last().compactions).toBe(1);
  },
);

test("a server that crashes again and again compacts once more, and the queue then waits", async () => {
  const { db, id, sessions } = await inCompaction();
  sessions.send({ session: id, text: "Later", delivery: "queue" });
  for (let crash = 0; crash < 3; crash++) await restart(db, goOnAfterMs - 1);
  const repeated = await restart(db);
  expect(repeated.agent.last().compactions).toBe(1);
  repeated.sessions.send({ session: id, text: "Last", delivery: "queue" });
  for (let crash = 0; crash < 2; crash++) {
    const h = await restart(db);
    expectNoCompaction(h, id);
    expect(h.sessions.queue({ session: id }).entries).toMatchObject([
      { text: "Later" },
      { text: "Last" },
    ]);
  }
});

test.each([undefined, "/compact keep the plan"])(
  "a compaction is repeated after each stop that the server was told to make, and once after a crash (%s)",
  async (message) => {
    const { db, id, sessions } = await inCompaction(message);
    const words = message === undefined ? [] : [message];
    await sessions.close();
    for (let update = 0; update < 3; update++) {
      await (await restart(db, 1)).sessions.close();
      const h = await restart(db);
      expect(h.agent.last()).toMatchObject({ compactions: words.length ? 0 : 1, turns: words });
      await h.sessions.close();
    }
    for (const state of ["working", "working", "stopped"])
      expect((await restart(db)).data(id).state).toBe(state);
  },
);

test("a stop before a compaction is done again holds, also over another restart", async () => {
  const { db, id } = await inCompaction();
  const h = await restart(db, 1);
  await h.sessions.stop({ session: id });
  h.clock.advance(goOnAfterMs);
  await tick();
  expectNoCompaction(h, id);
  expectNoCompaction(await restart(db), id);
});

test.each(["crash", "stop"])(
  "a compaction that the person was stopping at a %s of the server is not done again",
  async (how) => {
    for (const isRepeat of [false, true]) {
      const first = await inCompaction();
      const { db, id } = first;
      const h = isRepeat ? await restart(db) : first;
      void h.sessions.stop({ session: id });
      expect(h.agent.last().interrupts).toBe(1);
      if (how === "stop") await h.sessions.close();
      expectNoCompaction(await restart(db), id);
      expectNoCompaction(await restart(db), id);
    }
  },
);

test("stopping a compaction keeps what the agent still has to be told", async () => {
  const { db, id } = await inTurn();
  const h = await restart(db, 1);
  await h.sessions.stop({ session: id });
  h.sessions.compact({ session: id });
  await tick();
  void h.sessions.stop({ session: id });
  const next = await restart(db);
  expectNoCompaction(next, id);
  await next.send(id, "Go on");
  expect(next.agent.last().turns).toEqual([
    expect.stringMatching(/^\[From Whaleshark.*repeat anything\.\n\nGo on$/),
  ]);
});

test("a compaction stopped on a full disk is not done again", async () => {
  const folder = mkdtempSync(join(dataDir, "compaction-"));
  const file = join(folder, "server.db");
  const h = await waitingMessage(file);
  const { session } = h.params;
  h.sessions.unqueue(h.params);
  h.report({ type: "reference", reference: "conversation" });
  h.done();
  h.sessions.compact({ session });
  await tick();
  h.space(0);
  void h.sessions.stop({ session });
  const recovered = join(folder, "recovered.db");
  copyFileSync(file, recovered);
  const db = new PatientDatabase(recovered);
  onTestFinished(() => db.close());
  db.watchDisk({ free: () => roomFrom, log: () => {}, fail: (error) => failed.push(error) });
  expectNoCompaction(await restart(db), session);
  expectNoCompaction(await restart(db), session);
});

test("a message before the compaction is done again goes at once and takes its place", async () => {
  const { db, id } = await inCompaction();
  const h = await restart(db, 1);
  await h.send(id, "Are you there?");
  expect(h.agent.last().turns).toEqual(["Are you there?"]);
  h.report(says("b", "Yes"));
  h.done();
  h.clock.advance(goOnAfterMs);
  await tick();
  expect(h.agent.last()).toMatchObject({ compactions: 0, turns: ["Are you there?"] });
  const next = await restart(db);
  expect(next.data(id).state).toBe("done");
  expect(next.agent.opened).toHaveLength(0);
});

test("a compaction is forgotten once the session was archived", async () => {
  const { db, id } = await inCompaction();
  const h = await restart(db, 1);
  h.sessions.setHold(id, undefined);
  await h.sessions.archive({ session: id, archived: true });
  await h.sessions.archive({ session: id, archived: false });
  h.clock.advance(goOnAfterMs);
  await tick();
  expectNoCompaction(h, id);
  expectNoCompaction(await restart(db), id);
});

test.each([false, true])(
  "a message that asks to compact is given again word for word (accepted: %s)",
  async (accepted) => {
    const message = "/compact keep the plan";
    const { db, id, report } = await inCompaction(message);
    if (accepted) report({ type: "turn-accepted" });
    const h = await restart(db);
    expect(h.agent.last()).toMatchObject({
      options: { reference: "conversation" },
      compactions: 0,
      turns: [message],
      messageStarts: [0],
      turnAttachments: [[]],
    });
    expect(h.notices(id)).toEqual([compactsAgain]);
    expect(h.items(id).flatMap((item) => (item.kind === "user" ? [item.text] : []))).toEqual([
      "go",
      message,
    ]);
    h.done();
    expect(h.data(id).state).toBe("done");
  },
);

test("a message with a picture that asks to compact is not given again", async () => {
  const h = await inTurn();
  h.done();
  const picture = addPicture(h.db, h.clock.now());
  h.sessions.send({ session: h.id, text: "/compact", attachments: [picture] });
  await tick();
  h.report(compacting());
  h.clock.advance(batchMs);
  expectNoCompaction(await restart(h.db), h.id);
});

test("a turn in which the agent compacted on its own goes on as any other", async () => {
  const { db, id, report, clock } = await inTurn();
  report(compacting("auto"));
  clock.advance(batchMs);
  const h = await restart(db);
  expect(h.agent.last()).toMatchObject({
    compactions: 0,
    turns: [expect.stringMatching(/then go on\.$/)],
  });
  expect(h.notices(id)).toEqual([expect.stringContaining(turnCut)]);
});

test("a compaction without the reference of its conversation stays stopped", async () => {
  const first = setup();
  const id = await first.running();
  first.done();
  first.sessions.compact({ session: id });
  await tick();
  expectNoCompaction(await restart(first.db), id);
});

test("a repeated compaction that fails shows its error, and the queue waits", async () => {
  const { db, id, sessions } = await inCompaction();
  sessions.send({ session: id, text: "Later", delivery: "queue" });
  const h = await restart(db);
  h.report({ type: "turn-ended", outcome: "failed", error: "Nothing to compact" });
  await tick();
  expect(h.data(id).state).toBe("error");
  expect(h.agent.last().turns).toEqual([]);
  expect(h.sessions.queue({ session: id }).entries).toMatchObject([{ text: "Later" }]);
  expect(compactionRows(db)).toEqual([]);
});

test("a compaction of before the session did something else is ignored and removed", async () => {
  const { db, id } = await inCompaction();
  await restart(db, 1);
  expect(compactionRows(db)).toHaveLength(1);
  db.prepare("UPDATE sessions SET last_activity = last_activity + 1 WHERE id = ?").run(id);
  expectNoCompaction(await restart(db), id);
});

test("what an older server left of a repeated compaction does not count for a later one", async () => {
  const { db, id } = await inTurn();
  const h = await restart(db);
  h.done();
  h.sessions.compact({ session: id });
  await tick();
  const left = { lastActivity: 0, words: "/compact keep the plan", turn: 0, afterCrash: true };
  db.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run(
    "compact-again:" + id,
    JSON.stringify(left),
  );
  expect((await restart(db)).agent.last()).toMatchObject({ compactions: 1, turns: [] });
});

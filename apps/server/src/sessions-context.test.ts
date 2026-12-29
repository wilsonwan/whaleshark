import { plainText } from "./clean-text.ts";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import { goOnAfterMs } from "./cut-off.ts";
import { contextIntervalMs } from "./sessions.ts";
import { batchMs } from "./timeline.ts";
import {
  setup,
  tick,
  projectId,
  refusalOf,
  sessionChanges,
  message,
} from "./sessions-test-support.ts";

function storedContext(db: DatabaseSync, id: string) {
  return db.prepare("SELECT context_used, context_limit FROM sessions WHERE id = ?").get(id);
}

describe("compacting a session", () => {
  const compaction = (status: string, fields: Record<string, unknown> = {}) => ({
    kind: "compaction",
    trigger: "manual",
    status,
    tokensBefore: null,
    tokensAfter: null,
    ...fields,
  });

  async function done(options: Parameters<typeof setup>[0] = {}) {
    const context = setup(options);
    const id = await context.running();
    context.report({ type: "turn-ended", outcome: "done" });
    return { ...context, id };
  }

  test("on a done session it starts a turn with no user item, and the agent compacts", async () => {
    const { sessions, id, clock, directory, items, last, opened } = await done();
    const before = items(id).length;
    clock.advance(5000);
    expect(sessions.compact({ session: id })).toEqual({});
    expect(directory.get("session", id)?.data).toMatchObject({
      state: "working",
      lastActivity: clock.time,
    });
    expect(items(id)).toHaveLength(before);
    await tick();
    expect(last().compactions).toBe(1);
    expect(last().turns).toEqual(["go"]);
    expect(opened).toHaveLength(1);
  });

  test("it opens the agent when none is open, resuming its conversation", async () => {
    const { sessions, id, report, opened, last } = await done();
    report({ type: "reference", reference: "ref-one" });
    report({ type: "exited", code: 0, signal: null });
    sessions.compact({ session: id });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBe("ref-one");
    expect(last().compactions).toBe(1);
    expect(last().turns).toEqual([]);
  });

  test("on an idle session it is invalid, and starts nothing", () => {
    const { sessions, state } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "invalid_params",
      message: "The session has no conversation to compact yet: send it a message first",
    });
    expect(state(id)).toBe("idle");
  });

  test("while a turn runs it is busy", async () => {
    const { sessions, running, last } = setup();
    const id = await running();
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "session_busy",
      message: "The session is working on a turn, so it cannot compact its conversation",
    });
    expect(last().compactions).toBe(0);
  });

  test("for an agent that cannot compact it is unsupported", async () => {
    const { sessions, id, state } = await done({ capabilities: { compact: false } });
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "unsupported",
      message: 'The agent "test" cannot compact its conversation',
    });
    expect(state(id)).toBe("done");
  });

  test("its compaction item is on the timeline, and its end is logged", async () => {
    const { sessions, id, report, items, logs, clock, state } = await done();
    sessions.compact({ session: id });
    await tick();
    report({ type: "item-added", key: "c", content: compaction("running") });
    report({
      type: "item-changed",
      key: "c",
      content: compaction("done", { tokensBefore: 90_000, tokensAfter: 12_000 }),
    });
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(batchMs);
    expect(state(id)).toBe("done");
    expect(items(id).filter((item) => item.kind === "compaction")).toEqual([
      expect.objectContaining({ status: "done", tokensBefore: 90_000, tokensAfter: 12_000 }),
    ]);
    expect(logs).toContain(`A manual compaction of session ${id} ended as done`);
  });

  test("the settling of a turn cancels a compaction still running, in the same transaction", async () => {
    const { sessions, id, report, items, logs, state } = await done();
    sessions.compact({ session: id });
    await tick();
    report({ type: "item-added", key: "c", content: compaction("running") });
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    expect(items(id).find((item) => item.kind === "compaction")).toMatchObject({
      status: "cancelled",
    });
    expect(logs).toContain(`A manual compaction of session ${id} ended as cancelled`);
  });

  test("a compaction leaves waiting follow-ups as they are, and the queue drains after it ends normally", async () => {
    const { sessions, running, report, last } = setup();
    const id = await running();
    sessions.send({ session: id, text: "one", delivery: "queue" });
    sessions.send({ session: id, text: "two", delivery: "queue" });
    report({ type: "turn-ended", outcome: "interrupted" });
    sessions.compact({ session: id });
    await tick();
    expect(last().turns).toEqual(["go"]);
    expect(sessions.queue({ session: id }).entries.map((entry) => entry.text)).toEqual([
      "one",
      "two",
    ]);
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(last().turns).toEqual(["go", "one"]);
    expect(sessions.queue({ session: id }).entries.map((entry) => entry.text)).toEqual(["two"]);
  });

  test("a steer sent during a compaction is not handed to the agent, and becomes a follow-up", async () => {
    const { sessions, id, report, last } = await done();
    sessions.compact({ session: id });
    await tick();
    sessions.send({ session: id, text: "steer it", delivery: "steer" });
    expect(last().steers).toEqual([]);
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(last().turns).toEqual(["go", "steer it"]);
  });

  test("an agent's own compaction during a message turn is recorded as auto", async () => {
    const { running, report, items, logs } = setup();
    const id = await running();
    report({
      type: "item-added",
      key: "c",
      content: { ...compaction("running"), trigger: "auto" },
    });
    report({ type: "item-changed", key: "c", content: { ...compaction("done"), trigger: "auto" } });
    report({ type: "turn-ended", outcome: "done" });
    expect(items(id).find((item) => item.kind === "compaction")).toMatchObject({
      trigger: "auto",
      status: "done",
    });
    expect(logs).toContain(`A auto compaction of session ${id} ended as done`);
  });

  test("a compaction that a crash cut off before its first item is done again after the restart", async () => {
    const first = await done();
    first.report({ type: "reference", reference: "ref-one" });
    first.sessions.compact({ session: first.id });
    await tick();
    expect(first.last().compactions).toBe(1);
    const next = setup({ db: first.db });
    next.sessions.goOnAfterRestart();
    next.clock.advance(goOnAfterMs);
    await tick();
    expect(next.last()).toMatchObject({ compactions: 1, turns: [] });
    expect(next.state(first.id)).toBe("working");
    next.report({ type: "turn-ended", outcome: "done" });
    next.sessions.send({ session: first.id, text: "More" });
    await tick();
    expect(next.last().turns).toEqual(["More"]);
  });

  test("a compaction cut by a crash is cancelled at the next start, and nothing compacts again", async () => {
    const first = setup();
    const id = await first.running();
    first.report({ type: "item-added", key: "c", content: compaction("running") });
    first.clock.advance(batchMs);
    const next = setup({ db: first.db });
    expect(next.state(id)).toBe("stopped");
    expect(next.items(id).find((item) => item.kind === "compaction")).toMatchObject({
      status: "cancelled",
    });
    expect(next.items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.logs).toContain(`A manual compaction of session ${id} ended as cancelled`);
    await tick();
    expect(next.opened).toHaveLength(0);
  });
});

describe("the plan", () => {
  const plan = (...states: ("todo" | "doing" | "done")[]) => ({
    type: "plan" as const,
    steps: states.map((state, index) => ({ text: `Step ${index + 1}`, state })),
  });

  test("each plan replaces the one before in the directory, and a repeat changes nothing", async () => {
    const { running, report, directory } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    expect(directory.get("session", id)?.data).not.toHaveProperty("plan");
    report(plan("doing", "todo"));
    report(plan("doing", "todo"));
    report(plan("done", "doing"));
    expect(changes.map((change) => change.plan)).toEqual([
      plan("doing", "todo").steps,
      plan("done", "doing").steps,
    ]);
  });

  test("a plan that cannot be read is dropped and logged", async () => {
    const { running, report, directory, dropped } = setup();
    const id = await running();
    report({ type: "plan", steps: [{ text: "", state: "todo" }] } as AdapterEvent);
    expect(directory.get("session", id)?.data).not.toHaveProperty("plan");
    expect(dropped(id)).toEqual([`Dropped an event of session ${id}: a plan that cannot be read`]);
  });

  test("the plan survives a restart", async () => {
    const first = setup();
    const id = await first.running();
    first.report(plan("done", "doing"));
    first.report({ type: "turn-ended", outcome: "done" });
    const next = setup({ db: first.db });
    expect(next.directory.get("session", id)?.data.plan).toEqual(plan("done", "doing").steps);
  });
});

describe("the context figure", () => {
  const figure = (used: number, limit = 200_000) => ({ type: "context" as const, used, limit });

  test("at most one change every 2 seconds, holding the latest figure", async () => {
    const { running, report, directory, clock, db } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    for (const used of [1000, 2000, 3000, 4000, 5000]) {
      report(figure(used));
      clock.advance(200);
    }
    clock.advance(contextIntervalMs - 1001);
    expect(changes).toEqual([]);
    clock.advance(1);
    expect(changes).toEqual([expect.objectContaining({ context: { used: 5000, limit: 200_000 } })]);
    expect(storedContext(db, id)).toEqual({ context_used: 5000, context_limit: 200_000 });
    report(figure(6000));
    clock.advance(contextIntervalMs - 1);
    expect(changes).toHaveLength(1);
    clock.advance(1);
    expect(changes.map((change) => change.context?.used)).toEqual([5000, 6000]);
  });

  test("a missing conversation discards a pending figure", async () => {
    const { running, report, directory, clock, db } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    report(figure(42_000));
    report({ type: "conversation-gone" });
    expect(directory.get("session", id)?.data.context).toBeNull();
    clock.advance(contextIntervalMs);
    expect(storedContext(db, id)).toEqual({ context_used: null, context_limit: null });
  });

  test("a figure reported at a turn's end is committed with the settling", async () => {
    const { running, report, directory, clock, db } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    report(figure(42_000));
    report({ type: "turn-ended", outcome: "done" });
    expect(changes).toEqual([
      expect.objectContaining({ state: "done", context: { used: 42_000, limit: 200_000 } }),
    ]);
    expect(storedContext(db, id)).toEqual({ context_used: 42_000, context_limit: 200_000 });
    clock.advance(contextIntervalMs);
    expect(changes).toHaveLength(1);
  });

  test.each([
    ["a negative figure", -1, 200_000],
    ["a figure that is not a number", "many", 200_000],
  ] as const)("%s is dropped and logged", async (_, used, limit) => {
    const { running, report, directory, clock, dropped } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    report({ type: "context", used, limit } as AdapterEvent);
    clock.advance(contextIntervalMs);
    expect(changes).toEqual([]);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a context figure that is not two whole numbers in bounds`,
    ]);
  });

  test("the last figure survives a restart, and changes only with a new report", async () => {
    const first = setup();
    const id = await first.running();
    first.report(figure(42_000));
    first.report({ type: "turn-ended", outcome: "done" });
    const next = setup({ db: first.db });
    expect(next.directory.get("session", id)?.data.context).toEqual({
      used: 42_000,
      limit: 200_000,
    });
    next.sessions.send({ session: id, text: "again" });
    await tick();
    next.report({ type: "turn-ended", outcome: "done" });
    expect(next.directory.get("session", id)?.data.context).toEqual({
      used: 42_000,
      limit: 200_000,
    });
  });

  test("a figure held when the server stops is written", async () => {
    const { running, report, sessions, db } = setup();
    const id = await running();
    report(figure(7000));
    await sessions.close();
    expect(storedContext(db, id)).toEqual({ context_used: 7000, context_limit: 200_000 });
  });
});

describe("usage recorded in the session's event order", () => {
  const event = {
    type: "usage",
    model: "large",
    input: 3,
    output: 4,
    cacheRead: 1,
    cacheWrite: 2,
    reasoning: 2,
    cost: 7,
  } as const;
  test("events add up before settlement, and late events keep the last turn's time", async () => {
    const { running, report, db, clock, sessions, items, dropped } = setup();
    const session = await running();
    const rows = () => db.prepare("SELECT * FROM usage ORDER BY id").all();
    report(event);
    report(event);
    expect(rows()).toMatchObject([
      {
        session_id: session,
        project_id: projectId,
        agent: "test",
        turn_seq: 1,
        at: null,
        model: "large",
        input: 6,
        output: 8,
        cache_read: 2,
        cache_write: 4,
        reasoning: 4,
        cost_micros: 14,
      },
    ]);
    clock.advance(50);
    report({ type: "turn-ended", outcome: "done" });
    const at = clock.now();
    clock.advance(50);
    report({ ...event, model: "small", cost: null, reasoning: null });
    expect(rows()).toMatchObject([
      { at },
      { at, turn_seq: 1, model: "small", cost_micros: null, reasoning: null },
    ]);
    sessions.compact({ session });
    await tick();
    report({ type: "item-added", key: "c", content: message("Compacted", false) });
    report({ ...event, model: "a".repeat(101) });
    report({ ...event, input: -1 });
    report({ ...event, cost: 1_000_000_000_001 });
    report({ type: "turn-ended", outcome: "done" });
    expect(rows()[2]).toMatchObject({
      model: "a".repeat(100),
      turn_seq: items(session)[1]?.seq,
      at: clock.now(),
    });
    expect(dropped(session)).toHaveLength(2);
  });

  function usageMapping(report: (event: AdapterEvent) => void, refusal?: string) {
    return new ClaudeCodeMapping({
      clean: plainText,
      report,
      init: () => refusal,
      drop: () => {},
      startupFailed: () => {},
      consumed: () => {},
      commands: () => {},
      compactionStarting: () => {},
      compactionEnded: () => {},
    });
  }

  test("a late result for a refused mode keeps its own sequence and settlement time", async () => {
    const { running, sessions, db, report, clock } = setup();
    const session = await running();
    const mapping = usageMapping(report, "refused");
    const at = clock.now();
    mapping.message({ type: "system", subtype: "init", claude_code_version: "1" });
    clock.advance(50);
    sessions.send({ session, text: "next" });
    await tick();
    for (const n of [2, 5])
      mapping.message({
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: n,
        modelUsage: {
          m: {
            inputTokens: n,
            outputTokens: n,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      });
    expect(db.prepare("SELECT turn_seq,at,input FROM usage ORDER BY id").all()).toEqual([
      { turn_seq: 1, at, input: 2 },
      { turn_seq: 3, at: clock.now(), input: 3 },
    ]);
  });

  test("a successful compact with usage and no item keeps a sequence of its own", async () => {
    const { running, sessions, db, report, clock } = setup();
    const session = await running();
    report({ type: "turn-ended", outcome: "done" });
    sessions.compact({ session });
    await tick();
    const at = clock.now();
    report(event);
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(50);
    sessions.send({ session, text: "next" });
    await tick();
    report(event);
    report({ type: "turn-ended", outcome: "done" });
    expect(db.prepare("SELECT turn_seq,at,input FROM usage ORDER BY id").all()).toEqual([
      { turn_seq: 2, at, input: 3 },
      { turn_seq: 3, at: clock.now(), input: 3 },
    ]);
  });

  test("all 32 model names survive until a 33rd arrives", async () => {
    const { running, report, db } = setup();
    await running();
    for (let i = 0; i < 32; i++) report({ ...event, model: String(i) });
    expect(db.prepare("SELECT count(model) AS n FROM usage").get()).toEqual({ n: 32 });
    report({ ...event, model: "32" });
    expect(db.prepare("SELECT count(model) AS n, count(*) AS total FROM usage").get()).toEqual({
      n: 31,
      total: 32,
    });
  });

  test("a result without a billable increment still replaces the saved running totals", async () => {
    const { running, report, db, sessions } = setup();
    const id = await running();
    const mapping = usageMapping(report);
    const message = { type: "result", subtype: "success", is_error: false, modelUsage: {} };
    mapping.message({ ...message, total_cost_usd: 0.0000031 });
    sessions.send({ session: id, text: "next" });
    await tick();
    mapping.message({ ...message, total_cost_usd: 0.0000032 });
    expect(sessions.usage.soFar(id)).toEqual({ cost: "0.0000032", models: [] });
    expect(db.prepare("SELECT cost_micros FROM usage").all()).toEqual([{ cost_micros: 3 }]);
  });

  test("a crash retains usage but does not invent running totals from the events", async () => {
    const { running, report, db, clock } = setup();
    const session = await running();
    report(event);
    report({ ...event, model: null });
    clock.advance(100);
    const next = setup({ db, clock });
    expect(db.prepare("SELECT at FROM usage").all()).toEqual([
      { at: clock.now() },
      { at: clock.now() },
    ]);
    next.sessions.send({ session, text: "go" });
    await tick();
    expect(next.opened[0]?.options.usageSoFar).toBeUndefined();
  });
});

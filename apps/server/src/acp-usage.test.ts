import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { UsageEvent, UsageSoFar } from "./adapter.ts";
import { AcpUsage } from "./acp-usage.ts";
import { begin, chooseStartScript, rawEntries, sentMethods } from "./acp-server-support.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  folder,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitForState,
  waitForAgentItem,
  timeline,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";
import { quotaStop } from "./acp-limits.ts";

useSessionServers("all");

afterEach(() => {
  for (const name of readdirSync(folder))
    if (/^(?:(?:step|answer|take)-\d+|stand-in-script|release)$/u.test(name))
      rmSync(join(folder, name), { force: true });
});

let running: ServerProcess | undefined;
let sharedProject: string | undefined;

async function serve(): Promise<ServerProcess> {
  running ??= await begin("acp-usage");
  return running;
}

async function restart(): Promise<ServerProcess> {
  if (running) await stop(running);
  running = undefined;
  return serve();
}

async function openSession(peer: ProtocolClient): Promise<string> {
  sharedProject ??= await addProject(peer);
  return startSession(peer, agent, sharedProject);
}
vi.setConfig({ testTimeout: 30000 });
const agent = "acptest";
const usd = (amount: unknown) => ({ amount, currency: "USD" });
function tracker(reference?: string, usageSoFar?: UsageSoFar) {
  const events: UsageEvent[] = [];
  const drop = vi.fn();
  const usage = new AcpUsage("session", {
    reference,
    usageSoFar,
    drop,
    report: (event) => {
      if (event.type === "usage") events.push(event);
    },
  });
  function record(...values: unknown[]) {
    usage.start("one");
    for (const value of values) usage.read(value);
    usage.flush();
    usage.flush();
    return events.at(-1)!;
  }
  return { usage, drop, record, events };
}

test("rounds totals before subtraction, retains good readings and counts unsupported units once", () => {
  const { record, drop, events } = tracker();
  expect(record(usd(0))).toMatchObject({
    cost: 0,
    input: 0,
    output: 0,
    reasoning: null,
    cacheRead: 0,
    cacheWrite: 0,
  });
  expect(
    record(
      usd(0.0000025),
      usd(0.0000025),
      usd(0),
      usd(-1),
      usd(Infinity),
      usd(NaN),
      usd("1"),
      false,
      null,
      undefined,
      usd(0.0000026),
    ),
  ).toMatchObject({ cost: 3 });
  expect(drop).toHaveBeenCalledTimes(6);
  expect(record(usd(0.000004), { currency: "credits", amount: 3 })).toMatchObject({ cost: 1 });
  expect(record({ currency: "EUR", amount: 3 })).toMatchObject({
    cost: null,
    totalsOnly: true,
    totals: { models: [{ cost: null }] },
  });
  expect(drop).toHaveBeenCalledTimes(7);
  expect(events.filter((row) => !row.totalsOnly)).toHaveLength(3);
  expect(record(usd(0.000003)).totalsOnly).toBe(true);
  expect(record(usd(3)).totalsOnly).toBe(true);
  expect(record(usd(4)).cost).toBe(1000000);
});

test("resumes only a known aggregate for the same conversation and enforces the per-event bound", () => {
  const { record, drop } = tracker();
  const { totals } = record(usd(1000000));
  expect(tracker().record(usd(1000000), usd(1000000.000001)).totals).toMatchObject({
    cost: "1000000",
    models: [{ cost: null }],
  });
  expect(record(usd(2000000.000001)).totalsOnly).toBe(true);
  expect(totals?.cost).toBe("1000000");
  expect(drop).toHaveBeenCalledOnce();
  expect(tracker("session", totals).record(usd(2000000)).cost).toBe(1e12);
  expect(tracker(undefined, totals).record(usd(2)).cost).toBe(2e6);
  for (const saved of [undefined, { ...totals!, cost: "NaN" }, { ...totals!, models: [] }]) {
    const resumed = tracker("session", saved);
    expect(resumed.record(usd(10), usd(11)).totalsOnly).toBe(true);
    expect(resumed.record(usd(12)).cost).toBe(1e6);
  }
});

test("groups measured intervals, folds excess models and commits the baseline last", () => {
  const { usage, events } = tracker();
  usage.start("a".repeat(100));
  usage.read(usd(1));
  for (let i = 2; i <= 34; i++) {
    usage.change(String(i));
    usage.read(usd(i));
  }
  usage.change("later");
  usage.flush();
  expect(events).toHaveLength(32);
  expect(events[0]).toMatchObject({ model: "a".repeat(100), cost: 1e6 });
  expect(events.slice(0, -1).every((row) => row.more && !row.totals)).toBe(true);
  expect(events.at(-1)).toMatchObject({ model: null, cost: 3e6, totals: { cost: "34" } });
  usage.start("a".repeat(101));
  usage.read(usd(35));
  usage.flush();
  expect(events.at(-1)?.model).toBeNull();
  usage.start("one");
  usage.change("two");
  usage.read(usd(36));
  usage.read(usd(37));
  usage.change("three");
  usage.change("four");
  usage.read(usd(38));
  usage.flush();
  expect(events.slice(-2)).toMatchObject([
    { model: null, cost: 2e6, more: true },
    { model: "two", cost: 1e6 },
  ]);
});

function report(peer: ProtocolClient, by: "session" | "model" = "session") {
  const now = Date.now();
  return peer.client.call("usage.report", {
    agent,
    by,
    since: now - 86400000,
    until: now + 86400000,
  });
}

test("ignores late usage during a deferred steer and flushes once on each turn outcome", async () => {
  await serve();
  const peer = await connect();
  const session = await openSession(peer);
  await peer.client.call("sessions.send", { session, text: "steer late" });
  await waitForAgentItem(peer, session);
  await peer.client.call("sessions.send", { session, text: "add", delivery: "steer" });
  await vi.waitFor(
    () => expect(sentMethods(session).filter((name) => name === "session/prompt")).toHaveLength(2),
    { timeout: 10000, interval: 1 },
  );
  for (const name of ["take-1", "step-1", "step-2", "step-3", "step-4"])
    writeFileSync(join(folder, name), "");
  await vi.waitFor(
    () => expect(rawEntries(session).some((line) => line.includes('"stopReason"'))).toBe(true),
    { timeout: 10000, interval: 1 },
  );
  expect((await report(peer)).rows).toEqual([]);
  writeFileSync(join(folder, "answer-1"), "");
  await waitForState(peer, session, "done");
  expect((await report(peer)).totals.reportedCostMicros).toBe(1e6);
  const from = peer.events.length;
  await peer.client.call("sessions.compact", { session });
  await waitForState(peer, session, "done", from);
  expect(await turn(peer, session, "limit-stop none")).toBe("error");
  expect((await entityData(peer, "session", session)).limitWait).toEqual({
    resetsAt: null,
    action: "none",
  });
  const next = peer.events.length;
  await peer.client.call("sessions.send", { session, text: "usage-cost 4 wait" });
  await vi.waitFor(
    async () =>
      expect(await timeline(peer, session)).toContainEqual(
        expect.objectContaining({ text: "waiting for cancellation" }),
      ),
    { timeout: 10000, interval: 1 },
  );
  await peer.client.call("sessions.stop", { session });
  await waitForState(peer, session, "stopped", next);
  expect(await turn(peer, session, "usage-cost 5 exit")).toBe("error");
  expect((await report(peer)).rows).toMatchObject([{ session, turns: 5, reportedCostMicros: 5e6 }]);
});

test("cost survives a restart, trimming and a missing boundary", async () => {
  await serve();
  let peer = await connect();
  const session = await openSession(peer);
  expect(await turn(peer, session, "usage")).toBe("done");
  expect((await entityData(peer, "session", session)).context).toMatchObject({
    used: 3,
    limit: 2,
  });
  expect(
    (await report(peer)).rows.filter((row) => "session" in row && row.session === session),
  ).toMatchObject([{ session, reportedCostMicros: 300000, turns: 1 }]);
  if (running) await stop(running);
  running = undefined;
  const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
  try {
    db.exec("DELETE FROM usage");
  } finally {
    db.close();
  }
  await serve();
  peer = await connect();
  await turn(peer, session, "usage-cost 1 switch");
  expect((await report(peer, "model")).rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ model: "one", reportedCostMicros: 700000 }),
      expect.objectContaining({ model: "three", reportedCostMicros: 1000000 }),
    ]),
  );
  expect(await turn(peer, session, "look")).toBe("done");
  await restart();
  peer = await connect();
  await turn(peer, session, "usage-cost 4");
  await turn(peer, session, "usage-cost 5");
  expect((await report(peer)).rows).toMatchObject([
    { session, reportedCostMicros: 2700000, turns: 2, input: 0, output: 0 },
  ]);
});

test("only structured quota failures reach the server, including manual compaction", async () => {
  await serve();
  chooseStartScript("limit-compact");
  const peer = await connect();
  const session = await openSession(peer);
  const reset = Date.now() + 3600000;
  const limit = async () => (await entityData(peer, "session", session)).limitWait;
  await turn(peer, session, "limit-stop " + reset);
  expect(await limit()).toEqual({ resetsAt: reset, action: "none" });
  for (const kind of ["rate", "words", "bad", "max_tokens", "max_turn_requests", "cancelled"]) {
    await turn(peer, session, "limit-stop " + kind);
    expect(await limit()).toBeNull();
  }
  const from = peer.events.length;
  await peer.client.call("sessions.compact", { session });
  await waitForState(peer, session, "error", from);
  expect(await limit()).toEqual({ resetsAt: null, action: "none" });
  expect(rawEntries(session).join("")).not.toContain("fixture-private-data");
});

test("only the code and data reach the stop hook and a broken hook is harmless", () => {
  const error = { code: 1, data: {}, message: "private" };
  const hook = vi.fn(() => ({ resetsAt: Number.MAX_SAFE_INTEGER }));
  expect(quotaStop(hook, error)).toEqual({ resetsAt: Number.MAX_SAFE_INTEGER });
  expect(hook).toHaveBeenCalledWith({ code: 1, data: {} });
  for (const resetsAt of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(quotaStop(() => ({ resetsAt }), error)).toBeUndefined();
  expect(
    quotaStop(() => {
      throw new Error();
    }, error),
  ).toBeUndefined();
});

test("a model change without a final cost leaves a gap", () => {
  const { usage, events, record } = tracker();
  usage.start("one");
  usage.read(usd(1));
  usage.change("two");
  usage.flush();
  expect(events.at(-1)).toMatchObject({ model: "one", cost: 1e6 });
  expect(record(usd(2)).totalsOnly).toBe(true);
});

test("an aggregate from a different conversation cannot supply the baseline", () => {
  const saved = tracker().record(usd(1)).totals!;
  saved.models[0].key = "another";
  expect(tracker("session", saved).record(usd(3)).totalsOnly).toBe(true);
});

test("a duplicate total after a switch creates no row for the new model", () => {
  const { usage, events } = tracker();
  usage.start("one");
  usage.read(usd(1));
  usage.change("two");
  usage.read(usd(1));
  usage.flush();
  expect(events).toMatchObject([{ model: "one", cost: 1e6 }]);
});

test("ACP usage can report both dollars and cumulative tokens", () => {
  const events: UsageEvent[] = [];
  const usage = new AcpUsage(
    "s",
    {
      reference: undefined,
      report: (event) => {
        if (event.type === "usage") events.push(event);
      },
      drop: () => {},
    },
    (result, model) => ({
      model,
      input: result === "more" ? 30 : 25,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    }),
    true,
  );
  usage.start("small");
  usage.read(usd(1));
  usage.prompt({});
  usage.flush();
  expect(events.at(-1)).toMatchObject({ model: "small", input: 25, output: 5, cost: 1000000 });
  usage.start("small");
  usage.read(usd(2));
  usage.prompt({});
  usage.flush();
  expect(events.at(-1)).toMatchObject({ model: "small", input: 0, output: 0, cost: 1000000 });
  usage.start("small");
  usage.read(usd(3));
  usage.change("large");
  usage.read(usd(5));
  usage.prompt("more");
  usage.flush();
  expect(events.slice(-2)).toMatchObject([
    { model: "small", cost: 1000000, more: true },
    { model: "large", input: 5, cost: 2000000 },
  ]);
  usage.start("large");
  usage.read(usd(6));
  usage.prompt({});
  usage.flush();
  expect(events.at(-1)).toMatchObject({
    model: "large",
    input: 0,
    cost: 1000000,
    totals: { cost: "6" },
  });
  usage.start("large");
  usage.read(usd(7));
  usage.prompt("more");
  usage.flush();
  expect(events.at(-1)).toMatchObject({ model: "large", input: 5, cost: 1000000 });
});

function cumulative(saved?: UsageSoFar) {
  const events: UsageEvent[] = [];
  const usage = new AcpUsage(
    "s",
    {
      reference: saved ? "s" : undefined,
      usageSoFar: saved,
      report: (event) => {
        if (event.type === "usage") events.push(event);
      },
      drop: () => {},
    },
    (result, model) =>
      typeof result === "number"
        ? { model, input: result, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
        : undefined,
    true,
  );
  return (model: string, input?: number, cost?: number) => {
    usage.start(model);
    if (cost !== undefined) usage.read(usd(cost));
    usage.prompt(input);
    usage.flush();
    return events.at(-1)!;
  };
}
test("token-only totals survive restart", () => {
  const first = cumulative()("one", 10);
  expect(first.totals?.models[0]?.cost).toBeNull();
  expect(cumulative(first.totals)("one", 15)).toMatchObject({ input: 5, cost: null });
});
test("missing token counters leave charges intact and do not bill the next model", () => {
  const record = cumulative();
  record("one", 10, 1);
  const gap = record("one", undefined, 2);
  expect(gap.cost).toBe(1000000);
  for (const next of [record, cumulative(gap.totals)]) {
    expect(next("two", 20, 3)).toMatchObject({ input: 0, cost: 1000000 });
    expect(next("two", 25, 4)).toMatchObject({ input: 5, cost: 1000000 });
  }
});

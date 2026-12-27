import { expect, test } from "vite-plus/test";
import { piArguments } from "./pi-program.ts";
import { fixture } from "./pi-fixture.ts";
import type { Fields } from "./pi-rpc.ts";

const tokens = { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 };
const initial = { provider: "example", id: "one", name: "First" };
const second = { provider: "other", id: "two/b", name: "Second" };

function running(model = initial) {
  const f = fixture();
  f.pi.start("one");
  f.reply(0, { sessionId: "ref", model, thinkingLevel: "medium" });
  f.reply(1, { disposition: "started" });
  f.reply(2);
  function stats(data: Fields, extra?: Fields) {
    f.send({ type: "turn_end" });
    f.reply(f.commands.length - 1, data, extra);
  }
  async function change(model: typeof initial) {
    const i = f.commands.length;
    const switched = f.pi.setModel(model.provider + "/" + model.id, "high");
    f.reply(i, model);
    await Promise.resolve();
    f.reply(i + 1);
    await Promise.resolve();
    f.reply(i + 2, { sessionId: "ref", model, thinkingLevel: "high" });
    expect(await switched).toEqual({ outcome: "switched" });
  }
  function next() {
    f.pi.start("next");
    f.reply(f.commands.length - 1, { disposition: "started" });
  }
  return { ...f, stats, change, next, usage: () => f.events.filter((e) => e.type === "usage") };
}

test("Pi groups differences by the model at work and commits the session totals last", async () => {
  const f = running();
  f.send({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: 0,
      delta: "hello",
      partial: { usage: { input: 500 } },
    },
  });
  f.send({ type: "turn_end" });
  await f.change(second);
  f.reply(3, { tokens: { ...tokens, total: 900 }, cost: 0.0000025 });
  f.stats({ tokens: { ...tokens, input: 12 }, cost: 0.0000031 });
  await f.change(initial);
  const last = { ...tokens, input: 12, output: 7 };
  f.stats({ tokens: last, cost: 0.0000045 });
  f.stats({ tokens: last, cost: 0.0000045 });
  expect(f.usage()).toEqual([]);
  f.settle();
  expect(f.events.slice(-3)).toEqual([
    {
      type: "usage",
      model: "example/one",
      ...tokens,
      output: 7,
      reasoning: null,
      cost: 5,
      more: true,
    },
    {
      type: "usage",
      model: "other/two/b",
      input: 2,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      cost: 0,
      totals: {
        cost: "0.0000045",
        models: [{ key: "session", ...last, reasoning: null, cost: "0.0000045" }],
      },
    },
    { type: "turn-ended", outcome: "done" },
  ]);
  f.next();
  f.stats({ tokens: last, cost: 0.0000045 });
  f.settle();
  expect(f.usage()).toHaveLength(2);
});

test.each([
  { type: "turn_start" },
  { type: "message_start", message: { role: "assistant" } },
  { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } },
  { type: "compaction_start", reason: "threshold" },
])("a switch after $type leaves the work on the original model", async (start) => {
  const f = running();
  f.send(start);
  await f.change(second);
  if (start.type === "compaction_start") {
    f.send({ type: "compaction_end", reason: "threshold", result: {} });
    f.reply(f.commands.length - 1, { tokens, cost: 0 });
  } else f.stats({ tokens, cost: 0 });
  f.settle();
  expect(f.usage().filter((event) => !event.totalsOnly)).toMatchObject([
    { model: "example/one", cost: 0 },
  ]);
});

test.each(["superseded", "refused", "context", "invalid"])(
  "a %s reading across models leaves one unsplit difference",
  async (reason) => {
    const f = running();
    if (reason === "superseded") f.send({ type: "turn_end" });
    else if (reason === "refused")
      f.stats({ tokens, cost: 1 }, { success: false, error: "private" });
    else if (reason === "context") f.stats({ contextUsage: { tokens: 30, contextWindow: 50 } });
    else f.stats({ tokens: null });
    await f.change(second);
    f.send({ type: "turn_end" });
    f.settle();
    f.reply(3, { tokens, cost: 1 });
    expect(f.usage()).toEqual([]);
    f.reply(7, { tokens, cost: 2 });
    f.reply(7, { tokens, cost: 50 });
    expect(f.usage()).toMatchObject([{ ...tokens, model: null, cost: 2000000 }]);
    f.next();
    f.stats({ tokens: { ...tokens, cacheWrite: 3 }, cost: 2 });
    f.settle();
    expect(f.usage()[1]).toMatchObject({ model: "other/two/b", input: 0, cacheWrite: 2, cost: 0 });
  },
);

test("malformed or regressing stats preserve context, settlement and the last good baseline", () => {
  const f = running();
  f.stats({ tokens, cost: 1 });
  const bad = [
    { tokens: null },
    { tokens: [] },
    { tokens: {} },
    { cost: 2 },
    ...Object.keys(tokens).flatMap((key) =>
      [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, "private"].map((value) => ({
        tokens: { ...tokens, [key]: value },
      })),
    ),
    { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0 },
    ...[-1, "private", null, 1_000_002].map((cost) => ({ tokens: { ...tokens, input: 15 }, cost })),
  ];
  for (const data of bad) f.stats({ ...data, contextUsage: { tokens: 33, contextWindow: 40 } });
  f.settle();
  expect(f.events.filter((e) => e.type === "context")).toHaveLength(bad.length);
  expect(f.drops).toHaveLength(bad.length);
  expect(JSON.stringify([f.drops, f.logs, f.raw, f.events])).not.toContain("private");
  expect(f.events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  f.next();
  f.stats({ tokens: { ...tokens, input: 16 }, cost: 1.0000005 });
  f.settle();
  expect(f.usage()).toMatchObject([
    { ...tokens, cost: 1000000 },
    { input: 6, output: 0, cost: 1 },
  ]);
});

test("missing and decreasing dollar totals leave gaps without charging a later interval twice", () => {
  const f = running();
  for (const [i, cost] of [0, undefined, 2, 1, 1.0000005, 1.0000004, 1.000001].entries()) {
    if (i) f.next();
    f.stats({ tokens: { ...tokens, input: 10 + i }, cost });
    f.settle();
  }
  expect(f.usage().map((row) => row.cost)).toEqual([0, null, null, null, 1, null, 1]);
  expect(f.usage()[1]?.totals?.models[0]?.cost).toBeNull();
});

test("a gap makes the whole model row unpriced and a cost-only change can just update the baseline", () => {
  const f = running();
  f.stats({ tokens, cost: 0.1 });
  f.stats({ tokens: { ...tokens, output: 5 } });
  f.settle();
  f.next();
  f.stats({ tokens: { ...tokens, output: 5 }, cost: 0.2 });
  f.settle();
  f.next();
  f.stats({ tokens: { ...tokens, output: 5 }, cost: 0.3 });
  f.settle();
  expect(f.usage()).toMatchObject([
    { ...tokens, output: 5, cost: null },
    { totalsOnly: true, totals: { cost: "0.2" } },
    { input: 0, output: 0, cost: 100000 },
  ]);
});

test("a sum over the event bound is refused without discarding the accepted part", () => {
  const f = running();
  f.stats({ tokens, cost: 999999 });
  f.stats({ tokens: { ...tokens, input: 20 }, cost: 1000001 });
  f.stats({ tokens: { ...tokens, input: Number.MAX_SAFE_INTEGER }, cost: 1000000 });
  f.settle();
  expect(f.drops).toHaveLength(1);
  expect(f.usage()).toMatchObject([{ input: Number.MAX_SAFE_INTEGER, cost: 1000000000000 }]);
});

test("the 33rd model folds the last model and further new ones into unknown", async () => {
  const f = running();
  for (let i = 0; i < 34; i++) {
    if (i) await f.change({ ...initial, id: String(i) });
    f.stats({ tokens: { ...tokens, input: i + 1 }, cost: i + 1 });
  }
  f.settle();
  expect(f.usage()).toHaveLength(32);
  expect(f.usage()[30]).toMatchObject({ model: "example/30", input: 1, more: true });
  expect(f.usage()[31]).toMatchObject({
    model: null,
    input: 3,
    cost: 3000000,
    totals: { cost: "34" },
  });
});

test.each([92, 93])(
  "the model id includes the provider in its 100 character limit (%i)",
  (length) => {
    const id = "m".repeat(length);
    const f = running({ ...initial, id });
    f.stats({ tokens });
    f.settle();
    expect(f.usage()).toMatchObject([{ model: length === 92 ? "example/" + id : null }]);
    expect(f.drops).toEqual(length === 92 ? [] : ["an invalid Pi usage model"]);
  },
);

test("a stop reports only accepted figures and never waits for a late stats reply", () => {
  const f = running();
  f.stats({ tokens, cost: 1 });
  f.send({ type: "turn_end" });
  f.pi.interrupt();
  f.settle(true);
  f.reply(4, { tokens: { ...tokens, input: 20 }, cost: 2 });
  f.clock.advance(30000);
  expect(f.events.slice(-2)).toMatchObject([
    { type: "usage", ...tokens },
    { type: "turn-ended", outcome: "interrupted" },
  ]);
  f.next();
  f.stats({ tokens: { ...tokens, input: 21 }, cost: 3 });
  f.settle();
  expect(f.usage()[1]).toMatchObject({ input: 11, cost: 2000000 });
});

test("accepted work survives an unexpected Pi exit before settlement", () => {
  const f = running();
  f.stats({ tokens, cost: 0.0000005 });
  f.pi.exited({ code: 1, signal: null });
  expect(f.events.slice(-2)).toMatchObject([
    { type: "usage", ...tokens, cost: 1 },
    { type: "exited" },
  ]);
});

test("a zeroed reply cannot erase even a cost-only baseline", () => {
  const f = running();
  const empty = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  f.stats({ tokens: empty, cost: 1 });
  f.stats({ tokens: empty, cost: 0 });
  f.stats({ tokens, cost: 1.25 });
  f.settle();
  expect(f.drops).toHaveLength(1);
  expect(f.usage()).toMatchObject([{ ...tokens, cost: 1250000 }]);
});

test("the ordinary stats deadline applies even when the turn has settled", () => {
  const f = running();
  f.send({ type: "turn_end" });
  f.settle();
  f.clock.advance(29999);
  expect(f.closed()).toBe(0);
  f.clock.advance(1);
  expect(f.closed()).toBe(1);
  f.reply(3, { tokens, cost: 1 });
  expect(f.usage()).toMatchObject([
    { totalsOnly: true, totals: { pendingModel: "example/one", cost: "0" } },
  ]);
});

test("an unpriced row still rejects an excessive difference and non-finite dollars", () => {
  const f = running();
  f.stats({ tokens });
  f.stats({ tokens: { ...tokens, input: 11 }, cost: 1 });
  f.stats({ tokens: { ...tokens, input: 12 }, cost: 1000002 });
  f.send({ type: "turn_end" });
  const id = f.commands.at(-1)!.id;
  f.pi.line(
    JSON.stringify({
      type: "response",
      id,
      command: "get_session_stats",
      success: true,
      data: { tokens: { ...tokens, input: 13 }, cost: "infinite" },
    }).replace('"infinite"', "1e999"),
  );
  f.settle();
  expect(f.drops).toHaveLength(2);
  expect(f.usage()).toMatchObject([{ input: 11, cost: null, totals: { cost: "1" } }]);
});

test.each([undefined, "old"])(
  "a new Pi conversation ignores totals saved with reference %s",
  (reference) => {
    const f = fixture(reference, false, undefined, {
      cost: "1",
      models: [{ key: "session", ...tokens, cost: "1", reasoning: null }],
    });
    f.running();
    expect(f.events).toMatchObject([
      { type: "usage", totalsOnly: true, totals: { cost: "0", models: [{ input: 0, cost: "0" }] } },
      { type: "reference", reference: "ref" },
    ]);
    f.send({ type: "turn_end" });
    f.reply(3, { tokens, cost: 1 });
    f.settle();
    expect(f.events).toContainEqual(
      expect.objectContaining({ type: "usage", ...tokens, cost: 1000000 }),
    );
  },
);

test("a missing dollar reading uses the outer zero without losing the inner gap", () => {
  const f = running();
  f.stats({ tokens });
  f.settle();
  expect(f.usage()).toMatchObject([
    { cost: null, totals: { cost: "0", models: [{ cost: null }] } },
  ]);
});

test("overflow joins an existing unknown model and keeps the last named row", async () => {
  const f = running();
  f.send({ type: "turn_end" });
  for (let i = 1; i <= 33; i++) {
    await f.change({ ...initial, id: String(i) });
    f.stats({ tokens: { ...tokens, input: i }, cost: i });
  }
  f.settle();
  expect(f.usage()).toHaveLength(32);
  expect(f.usage()[0]).toMatchObject({ model: null, input: 2, cost: 2000000 });
  expect(f.usage()[31]).toMatchObject({ model: "example/32", input: 1, cost: 1000000 });
});

test.each(["prompt", "turn_start"])(
  "a stop after %s but before turn_end carries the first model into the next reading",
  async (start) => {
    const f = running();
    if (start === "turn_start") f.send({ type: "turn_start" });
    f.pi.interrupt();
    f.reply(3);
    f.settle(true);
    await f.change(second);
    f.next();
    f.stats({ tokens, cost: 1 });
    f.settle();
    expect(f.usage()).toMatchObject([
      { totalsOnly: true, totals: { pendingModel: "example/one" } },
      { ...tokens, model: null, cost: 1000000 },
    ]);
  },
);

test("a second model starting before settlement keeps the last committed figures for recovery", async () => {
  const f = running();
  f.stats({ tokens, cost: 1 });
  f.settle();
  f.next();
  f.send({ type: "agent_start" });
  f.send({ type: "turn_start" });
  f.stats({ tokens: { ...tokens, input: 12 }, cost: 2 });
  await f.change(second);
  f.send({ type: "turn_start" });
  expect(f.usage()).toMatchObject([
    { ...tokens, cost: 1000000 },
    { totalsOnly: true, totals: { pendingModel: "example/one", cost: "1", models: [tokens] } },
    { totalsOnly: true, totals: { pendingModel: null, cost: "1", models: [tokens] } },
  ]);
  f.stats({ tokens: { ...tokens, input: 14 }, cost: 3 });
  f.settle();
  expect(f.usage().slice(3)).toMatchObject([
    { model: "example/one", input: 2, more: true },
    { model: "other/two/b", input: 2, totals: { cost: "3" } },
  ]);
  expect(f.usage().at(-1)?.totals).not.toHaveProperty("pendingModel");
});

test.each(["duplicate", "bad envelope"])(
  "a %s stats response reveals only its type and command",
  (kind) => {
    const f = running();
    f.send({ type: "turn_end" });
    if (kind === "duplicate") f.reply(3, { tokens, cost: 1 });
    const start = f.raw.length;
    f.reply(
      3,
      { tokens, cost: 2, extra: "private" },
      {
        toolName: "private",
        success: kind === "duplicate" ? true : "private",
      },
    );
    expect(f.raw.slice(start).map((line) => JSON.parse(line))).toEqual([
      { type: "response", command: "get_session_stats" },
      { piDropped: "response", command: "get_session_stats" },
    ]);
    expect(f.drops).toEqual(["a Pi response for get_session_stats"]);
    if (kind !== "duplicate") f.reply(3, { tokens, cost: 1 });
    f.settle();
    expect(f.usage()).toMatchObject([{ ...tokens, cost: 1000000 }]);
  },
);

test("a copied conversation is charged without what its source had used", () => {
  const f = fixture(undefined, false, undefined, undefined, { reference: "source" });
  f.pi.start("aside");
  f.reply(0, { sessionId: "copy", model: initial, thinkingLevel: "medium" });
  expect(f.commands.map((command) => command.type)).toEqual(["get_state", "get_session_stats"]);
  f.reply(1, { tokens, cost: 0.5 });
  f.reply(2, { disposition: "started" });
  f.reply(3, { sessionId: "copy" });
  f.send({ type: "turn_end" });
  f.reply(4, { tokens: { ...tokens, input: 13 }, cost: 0.500002 });
  f.settle();
  expect(f.events.find((event) => event.type === "reference")).toEqual({
    type: "reference",
    reference: "copy",
  });
  const usage = f.events.filter((event) => event.type === "usage");
  expect(usage.filter((event) => !event.totalsOnly)).toMatchObject([
    { input: 3, output: 0, cacheRead: 0, cacheWrite: 0, cost: 2 },
  ]);
  expect(usage[0]).toMatchObject({ totalsOnly: true, totals: { cost: "0.5" } });
});

test("compacting a copy before its first prompt saves the fork and its inherited usage", () => {
  const f = fixture(undefined, false, undefined, undefined, { reference: "source" });
  f.pi.compact();
  f.reply(0, { sessionId: "copy", model: initial, thinkingLevel: "medium" });
  f.reply(1, { tokens, cost: 0.5 });
  f.send({ type: "compaction_start", reason: "manual" });
  const result = { tokensBefore: 10, estimatedTokensAfter: 4 };
  f.send({ type: "compaction_end", reason: "manual", result });
  f.settle();
  f.reply(2, result);
  f.reply(3, { contextUsage: null });
  expect(f.events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  const saved = f.events.find((event) => event.type === "reference");
  expect(saved).toEqual({ type: "reference", reference: "copy" });
  const baseline = f.events.find((event) => event.type === "usage");
  expect(baseline).toMatchObject({ totalsOnly: true, totals: { cost: "0.5", models: [tokens] } });
  f.pi.close();

  const reference = saved!.reference;
  expect(piArguments({ trusted: true, env: {}, reference }).slice(-2)).toEqual([
    "--session",
    "copy",
  ]);
  const resumed = fixture(reference, false, undefined, baseline!.totals);
  resumed.running("copy");
  resumed.send({ type: "turn_end" });
  resumed.reply(3, { tokens: { ...tokens, input: 13 }, cost: 0.500002 });
  resumed.settle();
  expect(
    resumed.events.filter((event) => event.type === "usage" && !event.totalsOnly),
  ).toMatchObject([{ input: 3, cost: 2 }]);
});

test("a copy up to a message is cut there before its first prompt, and says where each turn is", () => {
  const f = fixture(undefined, false, undefined, undefined, {
    reference: "source",
    upTo: { before: "entry3" },
  });
  f.pi.start("aside");
  f.clock.advance(1000);
  expect(f.commands).toMatchObject([{ type: "fork", entryId: "entry3" }]);
  f.reply(0, { text: "three", cancelled: false });
  expect(f.commands[1]).toMatchObject({ type: "get_state" });
  f.reply(1, { sessionId: "copy", model: initial, thinkingLevel: "medium" });
  f.reply(2, { tokens, cost: 0.5 });
  f.reply(3, { disposition: "started" });
  f.reply(4, { sessionId: "copy" });
  f.send({ type: "message_start", message: { role: "assistant" } });
  expect(f.commands.at(-1)).toMatchObject({ type: "get_fork_messages" });
  f.reply(5, { messages: [{ entryId: "entry1" }, { entryId: "entry9", text: "aside" }] });
  f.send({ type: "message_start", message: { role: "assistant" } });
  expect(f.commands).toHaveLength(6);
  expect(f.events).toContainEqual({ type: "point", point: { before: "entry9" } });
  expect(f.raw.join()).not.toContain("entry9");
});

test.each(["missing", "malformed", "cancelled"])(
  "a %s fork reply cannot open the full copy",
  (reply) => {
    const f = fixture(undefined, false, undefined, undefined, {
      reference: "source",
      upTo: { before: "entry3" },
    });
    f.pi.start("aside");
    if (reply === "malformed") f.reply(0, undefined, { success: false, error: null });
    if (reply === "cancelled") f.reply(0, { cancelled: true });
    if (f.commands[1]?.type === "get_state") f.reply(1, { sessionId: "uncut" });
    if (f.commands[2]?.type === "get_session_stats") f.reply(2, { tokens, cost: 0.5 });
    f.clock.advance(31000);
    expect(f.commands.map((command) => command.type)).toEqual(["fork"]);
    expect(f.events.some((event) => event.type === "reference")).toBe(false);
    expect(f.events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
    expect(f.closed()).toBe(1);
  },
);

test("a copy that Pi cannot cut takes no prompt", () => {
  const f = fixture(undefined, false, undefined, undefined, {
    reference: "source",
    upTo: { before: "entry3" },
  });
  f.pi.start("aside");
  f.reply(0, undefined, { success: false, error: "Entry not found" });
  expect(f.events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
  expect(f.commands.map((command) => command.type)).toEqual(["fork"]);
  expect(f.closed()).toBe(1);
});

test("a copy whose inherited totals are unknown takes no prompt", () => {
  const f = fixture(undefined, false, undefined, undefined, { reference: "source" });
  f.pi.start("aside");
  f.reply(0, { sessionId: "copy", model: initial, thinkingLevel: "medium" });
  f.reply(1, {});
  expect(f.events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
  expect(f.commands).toHaveLength(2);
  expect(f.closed()).toBe(1);
});

test.each([0.5, undefined])(
  "import without saved totals counts only new work with starting cost %s",
  (cost) => {
    const f = fixture("ref", false, { imported: true });
    f.pi.start("next");
    f.reply(0, { sessionId: "ref", model: initial, thinkingLevel: "medium" });
    expect(f.commands[1]?.type).toBe("get_session_stats");
    f.reply(1, { tokens, cost });
    expect(f.commands[2]?.type).toBe("prompt");
    f.reply(2, { disposition: "started" });
    f.reply(3);
    f.send({ type: "turn_end" });
    f.reply(4, { tokens: { ...tokens, input: 13 }, cost: 0.500002 });
    f.settle();
    expect(f.events.filter((event) => event.type === "usage" && !event.totalsOnly)).toMatchObject([
      { input: 3, cost: cost === undefined ? null : 2 },
    ]);
  },
);

test("an import with only context usage saves the first token totals without charging them", () => {
  const f = fixture("ref", false, { imported: true });
  f.pi.start("next");
  f.reply(0, { sessionId: "ref", model: initial, thinkingLevel: "medium" });
  f.reply(1, { contextUsage: { tokens: 10 } });
  expect(f.commands[2]?.type).toBe("prompt");
  f.reply(2, { disposition: "started" });
  f.reply(3);
  f.send({ type: "turn_end" });
  f.reply(4, { tokens, cost: 0.5 });
  f.settle();
  expect(f.events.filter((event) => event.type === "usage")).toMatchObject([
    { totalsOnly: true, totals: { models: [tokens] } },
  ]);
});

test("an ordinary resume without saved totals counts the full first reading", () => {
  const f = fixture("ref");
  f.running();
  expect(f.commands[1]?.type).toBe("prompt");
  f.send({ type: "turn_end" });
  f.reply(3, { tokens, cost: 0.5 });
  f.settle();
  expect(f.events.filter((e) => e.type === "usage" && !e.totalsOnly)).toMatchObject([
    { ...tokens, cost: 500000 },
  ]);
});

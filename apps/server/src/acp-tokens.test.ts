import { expect, test, vi } from "vite-plus/test";
import type { UsageEvent, UsageSoFar } from "./adapter.ts";
import { initializeParams } from "./acp.ts";
import { customAcpUsage } from "./acp-tokens.ts";
import { AcpUsage } from "./acp-usage.ts";
import { copilot } from "./copilot.ts";
import { copilotUsage } from "./copilot-usage.ts";
import { acpTest } from "./test-acp-hooks.ts";

const one = { totalTokens: 20, inputTokens: 14, outputTokens: 6 };
const two = { totalTokens: 30, inputTokens: 22, outputTokens: 8 };
const full = { ...one, cachedReadTokens: 3, cachedWriteTokens: 1, thoughtTokens: 2 };
const legacy = { usage: { ...two, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0 } };
const usd = { amount: 1, currency: "USD" };

function track(
  usageSoFar?: UsageSoFar,
  reportsCost = false,
  reference?: string,
  promptUsage = copilotUsage,
) {
  const events: UsageEvent[] = [];
  const drop = vi.fn();
  const usage = new AcpUsage(
    "conversation",
    {
      reference: reference ?? (usageSoFar && "conversation"),
      usageSoFar,
      drop,
      report(event) {
        if (event.type === "usage") events.push(event);
      },
    },
    promptUsage,
    reportsCost,
  );
  usage.start("selected");
  function finish(result?: unknown) {
    usage.prompt(result);
    usage.flush();
    const rows = events.splice(0);
    usage.start("selected");
    events.length = 0;
    return rows;
  }
  return { usage, drop, finish };
}

test("only adapters that already read prompt usage request model calls", () => {
  expect(initializeParams(acpTest).clientCapabilities.session).not.toHaveProperty("tokenUsage");
  expect(initializeParams(copilot, true).clientCapabilities.session).toEqual({
    notices: {},
    compaction: {},
    promptSuggestions: {},
    tokenUsage: {},
  });
});

test("per-call token counts combine by model with one shared session charge", () => {
  const { usage, finish, drop } = track(undefined, true, undefined, customAcpUsage);
  usage.modelCall("selected", full);
  usage.modelCall("second", { totalTokens: 10, outputTokens: 3, thoughtTokens: null });
  usage.modelCall("selected", full);
  usage.read(usd);
  const rows = finish({ usage: full });
  expect(rows).toMatchObject([
    { model: null, input: 0, output: 0, cost: 1_000_000, more: true },
    {
      model: "selected",
      input: 20,
      cacheRead: 6,
      cacheWrite: 2,
      output: 12,
      reasoning: 4,
      cost: 0,
      more: true,
    },
    { model: "second", input: 7, output: 3, reasoning: null, cost: 0, totals: { cost: "1" } },
  ]);
  expect(rows[0]).not.toHaveProperty("totals");
  expect(drop).not.toHaveBeenCalled();
});

test("a delayed call already covered by the reply cannot be charged again", () => {
  const { usage, finish } = track();
  usage.prompt({ usage: full });
  usage.flush();
  usage.update({ sessionUpdate: "token_usage", model: "selected", usage: full }, false);
  expect(finish().filter((row) => !row.totalsOnly)).toMatchObject([
    { model: "selected", input: 10, output: 6, cacheRead: 3, cacheWrite: 1 },
  ]);
  usage.cumulative({ ...two, cachedReadTokens: 3, cachedWriteTokens: 1 });
  expect(finish()).toMatchObject([{ input: 8, output: 2 }]);
});

test("a delayed call matches its whole model count even when cache pricing splits it", () => {
  const { usage, finish } = track();
  const first = { totalTokens: 15, inputTokens: 15 };
  usage.cumulative({
    totalTokens: 20,
    inputTokens: 20,
    cachedReadTokens: 2,
    models: [{ model: "first", usage: first }],
  });
  usage.flush();
  usage.update({ sessionUpdate: "token_usage", model: "first", usage: first }, false);
  expect(finish()).toMatchObject([
    { model: "first", input: 13, cacheRead: 0 },
    { model: null, input: 5, cacheRead: 2 },
  ]);
});

test("a total for one model cannot cover a new call on another model between prompts", () => {
  const { usage, finish } = track();
  usage.cumulative({ ...one, models: [{ model: "first", usage: one }] });
  usage.flush();
  usage.update({ sessionUpdate: "token_usage", model: "second", usage: one }, false);
  expect(finish()).toMatchObject([
    { model: "first", input: 14, output: 6 },
    { model: "second", input: 14, output: 6, late: true },
  ]);
});

test("the last total replaces earlier reports and covers calls on child sessions too", () => {
  const { usage, finish } = track();
  usage.cumulative(one);
  usage.modelCall("local", one);
  usage.cumulative(two);
  usage.cumulative(undefined);
  expect(finish({ usage: full })).toMatchObject([
    { model: null, input: 22, output: 8, reasoning: null },
  ]);
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
  usage.cumulative({ ...two, totalTokens: 32, inputTokens: 24 });
  usage.modelCall("actual", { totalTokens: 2, inputTokens: 2 });
  expect(finish()).toMatchObject([{ model: "actual", input: 2, output: 0 }]);
});

test("a final prompt reply can advance the last running total without repeating it", () => {
  const { usage, finish } = track();
  usage.cumulative(two);
  const latest = { ...legacy.usage, totalTokens: 40, inputTokens: 30, outputTokens: 10 };
  const rows = finish({ usage: latest });
  expect(rows).toMatchObject([{ input: 30, output: 10 }]);
  const next = track(rows[0]!.totals!);
  next.usage.cumulative(two);
  expect(next.finish({ usage: latest }).at(-1)).toMatchObject({ totalsOnly: true });
  next.usage.cumulative({
    totalTokens: 30,
    models: [{ model: "later", usage: { totalTokens: 30 } }],
  });
  expect(next.finish(legacy)).toMatchObject([{ totalsOnly: true }]);
  next.usage.cumulative(latest);
  expect(next.finish().at(-1)).toMatchObject({ totalsOnly: true });
  next.usage.cumulative({ totalTokens: 45, outputTokens: 11 });
  expect(next.finish()).toMatchObject([{ input: 4, output: 1 }]);
});

test("an older prompt reply cannot move the running total backwards", () => {
  const { usage, finish } = track();
  usage.cumulative(two);
  finish();
  expect(finish({ usage: full })).toMatchObject([{ totalsOnly: true }]);
  usage.cumulative({ totalTokens: 40, outputTokens: 10 });
  expect(finish()).toMatchObject([{ input: 8, output: 2 }]);
});

test("a larger reply keeps the reported models and leaves only the extra tokens unnamed", () => {
  const { usage, finish } = track();
  const models = [
    { model: "selected", usage: one },
    { model: "second", usage: { totalTokens: 10, outputTokens: 2 } },
  ];
  usage.cumulative({ ...two, models });
  const reply = { ...legacy.usage, totalTokens: 40, inputTokens: 30, outputTokens: 10 };
  const rows = finish({ usage: reply });
  expect(rows).toMatchObject([
    { model: "selected", input: 14, output: 6 },
    { model: "second", input: 8, output: 2 },
    { model: null, input: 8, output: 2 },
  ]);
  const next = track(rows.at(-1)!.totals!);
  next.usage.cumulative({
    totalTokens: 50,
    outputTokens: 12,
    models: [models[0], { model: "second", usage: { totalTokens: 20, outputTokens: 4 } }],
  });
  expect(next.finish().at(-1)).toMatchObject({ model: "second", input: 8, output: 2 });
});

test("a custom reply without cache counts cannot charge earlier cache reads again", () => {
  const run = track(undefined, true, undefined, customAcpUsage);
  const cached = { cachedReadTokens: 3, cachedWriteTokens: 1 };
  run.usage.cumulative({ totalTokens: 20, inputTokens: 20, ...cached });
  expect(run.finish()).toMatchObject([{ input: 16, cacheRead: 3, cacheWrite: 1 }]);
  const rows = run.finish({ usage: { totalTokens: 30, inputTokens: 30, outputTokens: 0 } });
  expect(rows).toMatchObject([{ input: 10, cacheRead: 0, cacheWrite: 0 }]);
  const next = track(rows[0]!.totals!, true, undefined, customAcpUsage);
  next.usage.cumulative({ totalTokens: 40, inputTokens: 40, ...cached });
  expect(next.finish().at(-1)).toMatchObject({ input: 10, cacheRead: 0, cacheWrite: 0 });
});

test("a matching reply fills in omitted cache and reasoning counts", () => {
  const { usage, finish } = track();
  usage.cumulative(two);
  const reply = { ...full, ...two };
  expect(finish({ usage: reply })).toMatchObject([
    { input: 18, output: 8, cacheRead: 3, cacheWrite: 1, reasoning: 2 },
  ]);
  usage.cumulative({ ...reply, totalTokens: 40, inputTokens: 30, outputTokens: 10 });
  expect(finish()).toMatchObject([
    { input: 8, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  ]);
});

test("a matching reply leaves an explicit zero and a reported model intact", () => {
  const { usage, finish } = track();
  usage.cumulative({ ...two, cachedReadTokens: 0, models: [{ model: "actual", usage: two }] });
  expect(finish({ usage: { ...full, ...two } })).toMatchObject([
    { model: "actual", input: 21, cacheRead: 0, cacheWrite: 1, reasoning: 2 },
  ]);
});

test("a matching reply assigns cache reads to the only model that processed input", () => {
  const { usage, finish } = track();
  const counts = { totalTokens: 30, inputTokens: 20, outputTokens: 10 };
  const models = [
    { model: "first", usage: { totalTokens: 20, inputTokens: 20 } },
    { model: "second", usage: { totalTokens: 10, outputTokens: 10 } },
  ];
  usage.cumulative({ ...counts, models });
  const rows = finish({ usage: { ...legacy.usage, ...counts, cachedReadTokens: 3 } });
  expect(rows).toMatchObject([
    { model: "first", input: 17, cacheRead: 3, cacheWrite: 0, output: 0, more: true },
    { model: "second", input: 0, cacheRead: 0, cacheWrite: 0, output: 10 },
  ]);
  const next = track(rows.at(-1)!.totals!);
  next.usage.cumulative({
    totalTokens: 40,
    models: [
      { model: "first", usage: { totalTokens: 25, inputTokens: 25, cachedReadTokens: 3 } },
      { model: "second", usage: { totalTokens: 15, inputTokens: 5, cachedWriteTokens: 1 } },
    ],
  });
  expect(next.finish().slice(-2)).toMatchObject([
    { model: "first", input: 5, output: 0, cacheRead: 0, cacheWrite: 0 },
    { model: "second", input: 4, output: 0, cacheRead: 0, cacheWrite: 1 },
  ]);
});

test("cache details in a matching reply stay with the call that used the input", () => {
  const { usage, finish } = track();
  usage.modelCall("second", { totalTokens: 8, outputTokens: 8 });
  usage.modelCall("first", { totalTokens: 22, inputTokens: 22 });
  usage.cumulative(two);
  expect(finish({ usage: { ...full, ...two } })).toMatchObject([
    { model: "second", input: 0, output: 8, cacheRead: 0, cacheWrite: 0 },
    { model: "first", input: 18, output: 0, cacheRead: 3, cacheWrite: 1 },
  ]);
});

test.each([undefined, "conversation"])(
  "a new model's reads count once when the earlier one omits its cache on resume from %s",
  (reference) => {
    const { usage, finish } = track(undefined, false, reference);
    const first = { model: "first", usage: { totalTokens: 20, inputTokens: 20 } };
    const second = { model: "second", usage: { totalTokens: 10, outputTokens: 10 } };
    usage.cumulative({ totalTokens: 30, models: [first, second] });
    const reply = { ...legacy.usage, inputTokens: 20, outputTokens: 10, cachedReadTokens: 3 };
    const rows = finish({ usage: reply });
    if (reference) expect(rows).toMatchObject([{ totalsOnly: true }]);
    const next = track(rows.at(-1)!.totals!);
    const more = {
      model: "second",
      usage: { totalTokens: 15, outputTokens: 10, cachedReadTokens: 1 },
    };
    next.usage.cumulative({ totalTokens: 35, models: [first, more] });
    expect(next.finish().at(-1)).toMatchObject({ model: "second", input: 4, cacheRead: 1 });
    next.usage.cumulative({
      totalTokens: 40,
      models: [
        { model: "first", usage: { totalTokens: 25, inputTokens: 25, cachedReadTokens: 3 } },
        more,
      ],
    });
    expect(next.finish()).toMatchObject([{ model: "first", input: 5, cacheRead: 0 }]);
  },
);

test.each(["models", "calls"])(
  "a matching reply fills only the cache fields missing from the %s",
  (source) => {
    const { usage, finish } = track();
    const models = [
      { model: "first", usage: { ...one, cachedReadTokens: 0 } },
      { model: "second", usage: { totalTokens: 10, outputTokens: 2, cachedWriteTokens: 0 } },
    ];
    if (source === "calls") {
      for (const call of models) usage.modelCall(call.model, call.usage);
      usage.cumulative(two);
    } else usage.cumulative({ ...two, models });
    const rows = finish({ usage: { ...full, ...two } });
    expect(rows).toMatchObject([
      { model: "first", input: 13, output: 6, cacheRead: 0, cacheWrite: 1 },
      { model: "second", input: 5, output: 2, cacheRead: 3, cacheWrite: 0 },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/readReported|writeReported/);
  },
);

test("a matching reply accounts for reads already assigned to one model", () => {
  const { usage, finish } = track();
  usage.cumulative({
    ...two,
    models: [
      { model: "first", usage: { ...one, cachedReadTokens: 2 } },
      { model: "second", usage: { totalTokens: 10, outputTokens: 2 } },
    ],
  });
  expect(finish({ usage: { ...legacy.usage, cachedReadTokens: 3 } })).toMatchObject([
    { model: "first", input: 12, output: 6, cacheRead: 2 },
    { model: "second", input: 7, output: 2, cacheRead: 1 },
  ]);
});

test("a corrected model breakdown at the same total replaces the saved cache split", () => {
  const { usage, finish } = track();
  function reading(first: number, second: number) {
    usage.cumulative({
      ...two,
      models: [
        { model: "first", usage: { ...one, cachedReadTokens: first } },
        { model: "second", usage: { totalTokens: 10, inputTokens: 8, cachedReadTokens: second } },
      ],
    });
    return finish();
  }
  reading(3, 0);
  const corrected = reading(1, 2);
  expect(corrected).toMatchObject([{ totalsOnly: true }]);
  const next = track(corrected[0]!.totals!);
  next.usage.cumulative({
    totalTokens: 35,
    models: [
      { model: "first", usage: { totalTokens: 25, outputTokens: 6, cachedReadTokens: 2 } },
      { model: "second", usage: { totalTokens: 10, inputTokens: 8 } },
    ],
  });
  expect(next.finish().at(-1)).toMatchObject({ model: "first", input: 4, cacheRead: 1 });
});

test("a partial model list leaves ambiguous cache reads and input unattributed", () => {
  const { usage, finish } = track();
  usage.cumulative({
    totalTokens: 20,
    inputTokens: 20,
    cachedReadTokens: 5,
    models: [{ model: "first", usage: { totalTokens: 10, inputTokens: 10 } }],
  });
  expect(finish()).toMatchObject([
    { model: "first", input: 5, cacheRead: 0 },
    { model: null, input: 10, cacheRead: 5 },
  ]);
});

test.each(["session", "reply"])(
  "a total-only model accounts for the remaining tokens when the %s gives the split",
  (source) => {
    const { usage, finish } = track();
    const counts = { totalTokens: 30, inputTokens: 20, outputTokens: 10 };
    usage.cumulative({
      ...(source === "session" ? counts : { totalTokens: 30 }),
      models: [
        { model: "first", usage: { totalTokens: 20, inputTokens: 20 } },
        { model: "second", usage: { totalTokens: 10 } },
      ],
    });
    const reply = source === "reply" ? { usage: { ...legacy.usage, ...counts } } : undefined;
    expect(finish(reply)).toMatchObject([
      { model: "first", input: 20, output: 0 },
      { model: "second", input: 0, output: 10 },
    ]);
  },
);

test("an ambiguous total-only model leaves the known model intact", () => {
  const { usage, finish } = track();
  usage.cumulative({
    ...two,
    models: [
      { model: "first", usage: one },
      { model: "second", usage: { totalTokens: 5 } },
    ],
  });
  expect(finish()).toMatchObject([
    { model: "first", input: 14, output: 6 },
    { model: null, input: 8, output: 2 },
  ]);
});

test("a partial model list keeps its cache counts when the other tokens are output", () => {
  const { usage, finish } = track();
  usage.cumulative({
    totalTokens: 30,
    outputTokens: 16,
    models: [{ model: "first", usage: full }],
  });
  expect(finish()).toMatchObject([
    { model: "first", input: 10, output: 6, cacheRead: 3, cacheWrite: 1 },
    { model: null, input: 0, output: 10, cacheRead: 0, cacheWrite: 0 },
  ]);
});

test("an ambiguous cache split leaves only uncertain input unpriced", () => {
  const { usage, finish } = track();
  const models = [
    { model: "first", usage: one },
    { model: "second", usage: { totalTokens: 10, outputTokens: 2 } },
  ];
  usage.cumulative({ ...two, models });
  const rows = finish({ usage: { ...legacy.usage, cachedReadTokens: 3 } });
  expect(rows).toMatchObject([
    { model: "first", input: 11, output: 6, cacheRead: 0 },
    { model: "second", input: 5, output: 2, cacheRead: 0 },
    { model: null, input: 3, output: 0, cacheRead: 3 },
  ]);
  const next = track(rows.at(-1)!.totals!);
  next.usage.cumulative({
    totalTokens: 40,
    models: [
      { model: "first", usage: { totalTokens: 25, outputTokens: 6, cachedReadTokens: 3 } },
      { model: "second", usage: { totalTokens: 15, outputTokens: 2, cachedReadTokens: 0 } },
    ],
  });
  expect(next.finish().slice(-2)).toMatchObject([
    { model: "first", input: 5, cacheRead: 0 },
    { model: "second", input: 5, cacheRead: 0 },
  ]);
});

test("a model that wrote all of its input leaves the reads to the other model", () => {
  const { usage, finish } = track();
  usage.cumulative({
    ...two,
    models: [
      { model: "first", usage: { ...one, cachedWriteTokens: 0 } },
      { model: "second", usage: { totalTokens: 10, outputTokens: 2 } },
    ],
  });
  expect(finish({ usage: { ...full, ...two, cachedWriteTokens: 8 } })).toMatchObject([
    { model: "first", input: 11, output: 6, cacheRead: 3, cacheWrite: 0 },
    { model: "second", input: 0, output: 2, cacheRead: 0, cacheWrite: 8 },
  ]);
});

test("only the new input counts when locating cache writes after a previous turn", () => {
  const { usage, finish } = track();
  const first = { model: "first", usage: { totalTokens: 10, inputTokens: 10 } };
  usage.cumulative({ totalTokens: 10, models: [first] });
  finish();
  usage.cumulative({
    ...two,
    models: [
      { model: "first", usage: { totalTokens: 18, inputTokens: 10 } },
      { model: "second", usage: { totalTokens: 12, inputTokens: 12 } },
    ],
  });
  expect(finish({ usage: { ...legacy.usage, cachedWriteTokens: 4 } })).toMatchObject([
    { model: "first", input: 0, output: 8, cacheWrite: 0 },
    { model: "second", input: 8, output: 0, cacheWrite: 4 },
  ]);
});

test("the next total excludes calls already counted between readings, even after resume", () => {
  const run = track();
  run.usage.cumulative({ ...one, models: [{ model: "actual", usage: one }] });
  expect(run.finish()).toMatchObject([{ model: "actual", input: 14, output: 6 }]);
  run.usage.modelCall("actual", { totalTokens: 10, outputTokens: 2 });
  const calls = run.finish();
  expect(calls).toMatchObject([{ model: "actual", input: 8, output: 2 }]);
  const latest = { totalTokens: 40, outputTokens: 10 };
  for (const next of [run, track(calls[0]!.totals!)]) {
    next.usage.cumulative({ ...latest, models: [{ model: "actual", usage: latest }] });
    expect(next.finish().at(-1)).toMatchObject({ model: "actual", input: 8, output: 2 });
  }
});

test("a repeated total does not count earlier calls twice or mark a reset", () => {
  const { usage, finish } = track();
  usage.cumulative(one);
  finish();
  usage.modelCall("actual", { totalTokens: 10, outputTokens: 2 });
  finish();
  usage.cumulative(one);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
});

function afterThirtyTokens() {
  const run = track();
  run.usage.cumulative(one);
  expect(run.finish()).toMatchObject([{ input: 14, output: 6 }]);
  run.usage.modelCall("first", { totalTokens: 10, outputTokens: 2 });
  expect(run.finish()).toMatchObject([{ model: "first", input: 8, output: 2 }]);
  return run;
}

test.each([one, two])(
  "a reading of $totalTokens after 30 tokens leaves the next call to count once",
  (reading) => {
    const run = afterThirtyTokens();
    run.usage.cumulative(reading);
    run.usage.modelCall("second", { totalTokens: 5, outputTokens: 1 });
    const rows = run.finish();
    expect(rows).toMatchObject([{ model: "second", input: 4, output: 1 }]);
    for (const next of [run, track(rows[0]!.totals!)]) {
      next.usage.cumulative({ totalTokens: 35, outputTokens: 9 });
      expect(next.finish().at(-1)).toMatchObject({ totalsOnly: true });
      next.usage.cumulative({ totalTokens: 40, outputTokens: 10 });
      expect(next.finish()).toMatchObject([{ input: 4, output: 1 }]);
    }
  },
);

test("a legacy reply still at 30 preserves the five tokens counted since then", () => {
  const run = afterThirtyTokens();
  run.usage.cumulative(two);
  run.usage.modelCall("second", { totalTokens: 5, outputTokens: 1 });
  expect(run.finish()).toMatchObject([{ model: "second", input: 4, output: 1 }]);
  const rows = run.finish(legacy);
  expect(rows).toMatchObject([{ totalsOnly: true }]);
  for (const next of [run, track(rows[0]!.totals!)]) {
    next.usage.cumulative({ totalTokens: 40, outputTokens: 10 });
    expect(next.finish().at(-1)).toMatchObject({ input: 4, output: 1 });
  }
  expect(run.drop).not.toHaveBeenCalled();
});

test("a legacy reply that only covers earlier calls leaves the latest one pending", () => {
  const { usage, finish, drop } = afterThirtyTokens();
  usage.modelCall("second", { totalTokens: 5, outputTokens: 1 });
  expect(finish(legacy)).toMatchObject([{ model: "second", input: 4, output: 1 }]);
  usage.cumulative({ totalTokens: 40, outputTokens: 10 });
  expect(finish()).toMatchObject([{ input: 4, output: 1 }]);
  expect(drop).not.toHaveBeenCalled();
});

test("a legacy reply can include more work than the calls reported with it", () => {
  const { usage, finish, drop } = afterThirtyTokens();
  const latest = { ...legacy.usage, totalTokens: 40, inputTokens: 30, outputTokens: 10 };
  usage.modelCall("second", { totalTokens: 5, outputTokens: 1 });
  expect(finish({ usage: latest })).toMatchObject([{ model: null, input: 8, output: 2 }]);
  usage.cumulative(latest);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
  expect(drop).not.toHaveBeenCalled();
});

test("a total between two calls preserves both when the next reply catches up", () => {
  const run = track();
  run.usage.cumulative(one);
  run.finish();
  const call = { totalTokens: 5, outputTokens: 1 };
  run.usage.modelCall("first", call);
  run.usage.cumulative({ totalTokens: 25, outputTokens: 7 });
  run.usage.modelCall("second", call);
  const rows = run.finish();
  expect(rows).toMatchObject([
    { model: "first", input: 4, output: 1 },
    { model: "second", input: 4, output: 1 },
  ]);
  for (const next of [run, track(rows.at(-1)!.totals!)]) {
    next.usage.modelCall("first", call);
    const usage = { ...legacy.usage, totalTokens: 35, inputTokens: 26, outputTokens: 9 };
    expect(next.finish({ usage }).at(-1)).toMatchObject({ model: "first", input: 4, output: 1 });
    next.usage.cumulative({ totalTokens: 40, outputTokens: 10 });
    expect(next.finish()).toMatchObject([{ input: 4, output: 1 }]);
  }
});

test("a drop from the delayed reading is a reset even with a pending call", () => {
  const { usage, finish } = afterThirtyTokens();
  usage.cumulative(two);
  usage.modelCall("second", { totalTokens: 5, outputTokens: 1 });
  finish();
  usage.cumulative({ totalTokens: 25, outputTokens: 7 });
  expect(finish()).toMatchObject([{ input: 18, output: 7 }]);
});

test("a delayed breakdown identifies the next model even after a legacy reply and resume", () => {
  const { usage, finish } = afterThirtyTokens();
  const first = { model: "first", usage: two };
  usage.cumulative({ ...two, models: [first] });
  usage.modelCall("second", { totalTokens: 5, outputTokens: 1 });
  finish();
  const next = track(finish(legacy)[0]!.totals!);
  next.usage.cumulative({
    totalTokens: 40,
    models: [first, { model: "second", usage: { totalTokens: 10, outputTokens: 2 } }],
  });
  expect(next.finish().at(-1)).toMatchObject({ model: "second", input: 4, output: 1 });
});

test.each([one, two])(
  "a delayed total of $totalTokens without optional fields cannot charge earlier cache reads again",
  (reading) => {
    const { usage, finish } = track();
    usage.cumulative(full);
    finish();
    usage.modelCall("first", { totalTokens: 10, outputTokens: 2, thoughtTokens: 1 });
    finish();
    usage.cumulative(reading);
    usage.modelCall("second", { totalTokens: 5, outputTokens: 1, thoughtTokens: 1 });
    finish();
    usage.cumulative({
      ...full,
      totalTokens: 40,
      inputTokens: 30,
      outputTokens: 10,
      thoughtTokens: 4,
    });
    expect(finish()).toMatchObject([
      { input: 4, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    ]);
  },
);

test("a repeated total without optional fields keeps the last cache and reasoning counts", () => {
  const { usage, finish } = track();
  usage.cumulative(full);
  finish();
  usage.cumulative(one);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
  usage.cumulative({ ...full, ...two });
  expect(finish()).toMatchObject([
    { input: 8, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  ]);
});

test("a total can omit a breakdown, reset or be explicitly cleared", () => {
  const { usage, finish } = track();
  usage.cumulative(two);
  finish();
  usage.cumulative(one);
  expect(finish()).toMatchObject([{ input: 14, output: 6 }]);
  usage.cumulative(undefined);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ input: 8, output: 2 }]);
  usage.cumulative(two);
  usage.cumulative(null);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
});

test("a reset is still a reset if the next reading has caught up by the end of the turn", () => {
  const { usage, finish } = track();
  usage.cumulative(one);
  finish();
  usage.cumulative({ totalTokens: 0 });
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ input: 22, output: 8 }]);
});

test("a total without a split records a reset before the next detailed reading", () => {
  const run = track();
  run.usage.cumulative({ totalTokens: 100, outputTokens: 20 });
  run.finish();
  run.usage.cumulative({ totalTokens: 5 });
  const reset = run.finish();
  expect(reset).toMatchObject([{ totalsOnly: true }]);
  for (const next of [run, track(reset[0]!.totals!)]) {
    next.usage.cumulative({ totalTokens: 110, outputTokens: 22, thoughtTokens: 7 });
    expect(next.finish().at(-1)).toMatchObject({ input: 88, output: 22, reasoning: 7 });
  }
  expect(run.drop).not.toHaveBeenCalled();
});

test("an increasing total without a split can reveal a later reset after resume", () => {
  const { usage, finish } = track();
  usage.cumulative(one);
  finish();
  usage.cumulative({ totalTokens: 40 });
  const next = track(finish().at(-1)!.totals!);
  next.usage.cumulative(two);
  expect(next.finish().at(-1)).toMatchObject({ input: 22, output: 8 });
});

test("a complete model split can supply the counts and label for a reported cost", () => {
  const { usage, finish } = track(undefined, true);
  usage.cumulative({ totalTokens: 20, models: [{ model: "actual", usage: full }] });
  usage.read(usd);
  expect(finish()).toMatchObject([
    { model: "actual", input: 10, output: 6, cacheRead: 3, cacheWrite: 1, cost: 1_000_000 },
  ]);
});

test("a delayed charge for a single model keeps that model and its token counts", () => {
  const { usage, finish } = track(undefined, true, undefined, customAcpUsage);
  usage.modelCall("actual", one);
  usage.flush();
  usage.update({ sessionUpdate: "usage_update", cost: usd }, false);
  expect(finish()).toMatchObject([
    { model: "actual", input: 14, output: 6, cost: null },
    { model: "actual", input: 0, output: 0, cost: 1_000_000, late: true },
  ]);
});

test("a complete model breakdown identifies an unnamed call", () => {
  const { usage, finish } = track();
  usage.modelCall(undefined, one);
  usage.cumulative({ ...one, models: [{ model: "actual", usage: one }] });
  expect(finish()).toMatchObject([{ model: "actual", input: 14, output: 6 }]);
});

test("a sole model can identify the new calls after a total without a model breakdown", () => {
  const { usage, finish } = track();
  usage.cumulative(one);
  finish();
  usage.modelCall(null, { totalTokens: 10, outputTokens: 2 });
  usage.cumulative({ ...two, models: [{ model: "actual", usage: two }] });
  expect(finish()).toMatchObject([{ model: "actual", input: 8, output: 2 }]);
});

test("matching model totals can supply reasoning that individual calls omit", () => {
  const { usage, finish } = track();
  const models = ["first", "second"].map((model) => ({
    model,
    usage: { ...one, thoughtTokens: 2 },
  }));
  for (const { model } of models) usage.modelCall(model, one);
  usage.cumulative({ totalTokens: 40, models });
  expect(finish()).toMatchObject([
    { model: "first", reasoning: 2 },
    { model: "second", reasoning: 2 },
  ]);
});

test("a partial breakdown keeps the known reasoning and both model names", () => {
  const { usage, finish } = track();
  usage.modelCall("first", one);
  usage.modelCall("second", one);
  usage.cumulative({
    totalTokens: 40,
    outputTokens: 12,
    thoughtTokens: 4,
    models: [{ model: "first", usage: { ...one, thoughtTokens: 2 } }],
  });
  const rows = finish();
  expect(rows).toMatchObject([
    { model: "first", input: 14, output: 6, reasoning: 2 },
    { model: "second", input: 14, output: 6, reasoning: null },
  ]);
  expect(rows.at(-1)?.totals?.models[0]?.reasoning).toBe(4);
});

test("calls and model totals can supply each other's missing reasoning", () => {
  const { usage, finish } = track();
  usage.modelCall("first", { ...one, thoughtTokens: 1 });
  usage.modelCall("second", one);
  usage.cumulative({
    totalTokens: 40,
    models: [
      { model: "second", usage: { ...one, thoughtTokens: 0 } },
      { model: "first", usage: one },
    ],
  });
  expect(finish()).toMatchObject([
    { model: "first", reasoning: 1 },
    { model: "second", reasoning: 0 },
  ]);
});

test("cache details on a call do not hide reasoning in a matching model total", () => {
  const { usage, finish } = track();
  usage.modelCall("first", { ...one, cachedReadTokens: 3 });
  usage.modelCall("second", one);
  usage.cumulative({
    totalTokens: 40,
    outputTokens: 12,
    thoughtTokens: 4,
    models: [{ model: "first", usage: { ...one, thoughtTokens: 2 } }],
  });
  expect(finish()).toMatchObject([
    { model: "first", input: 11, cacheRead: 3, reasoning: 2 },
    { model: "second", input: 14, cacheRead: 0, reasoning: null },
  ]);
});

test.each([{}, { cachedReadTokens: 3, cachedWriteTokens: 1 }])(
  "a partial model breakdown supplies cache counts once with session details %j",
  (cache) => {
    const { usage, finish } = track();
    usage.modelCall("first", one);
    usage.modelCall("second", one);
    usage.cumulative({
      totalTokens: 40,
      outputTokens: 12,
      thoughtTokens: 4,
      models: [{ model: "first", usage: full }],
      ...cache,
    });
    const rows = finish();
    expect(rows).toMatchObject([
      { model: "first", input: 10, cacheRead: 3, cacheWrite: 1, reasoning: 2 },
      { model: "second", input: 14, cacheRead: 0, cacheWrite: 0, reasoning: null },
    ]);
    const next = track(rows.at(-1)!.totals!);
    next.usage.modelCall("first", one);
    next.usage.modelCall("second", one);
    next.usage.cumulative({
      totalTokens: 80,
      outputTokens: 24,
      thoughtTokens: 7,
      models: [
        {
          model: "first",
          usage: { ...full, totalTokens: 40, inputTokens: 28, outputTokens: 12, thoughtTokens: 3 },
        },
      ],
    });
    expect(next.finish().slice(-2)).toMatchObject([
      { model: "first", input: 14, cacheRead: 0, cacheWrite: 0, reasoning: 1 },
      { model: "second", input: 14, cacheRead: 0, cacheWrite: 0, reasoning: null },
    ]);
  },
);

test.each([
  { totalTokens: 19, outputTokens: 6, thoughtTokens: 1 },
  { totalTokens: 20, outputTokens: 5, thoughtTokens: 1 },
  { totalTokens: 20, outputTokens: 6, thoughtTokens: 3 },
])("a conflicting model breakdown %j cannot move reasoning between calls", (part) => {
  const { usage, finish } = track();
  usage.modelCall("first", one);
  usage.modelCall("second", { ...one, thoughtTokens: 2 });
  usage.cumulative({
    totalTokens: 40,
    outputTokens: 12,
    thoughtTokens: 4,
    models: [{ model: "first", usage: part }],
  });
  expect(finish()).toMatchObject([
    { model: "first", reasoning: null },
    { model: "second", reasoning: 2 },
  ]);
});

test("reasoning reported only for the session keeps both calls under their own models", () => {
  const { usage, finish } = track();
  usage.modelCall("first", one);
  usage.modelCall("second", one);
  usage.cumulative({ totalTokens: 40, outputTokens: 12, thoughtTokens: 4 });
  const rows = finish();
  expect(rows).toMatchObject([
    { model: "first", input: 14, output: 6, reasoning: null },
    { model: "second", input: 14, output: 6, reasoning: null },
  ]);
  expect(rows.at(-1)?.totals?.models[0]?.reasoning).toBe(4);
});

test.each([1, 9])(
  "a reasoning total of %i falls outside the possible range of two to eight",
  (thoughtTokens) => {
    const { usage, finish } = track();
    usage.modelCall("first", { ...one, thoughtTokens: 2 });
    usage.modelCall("second", one);
    usage.cumulative({ totalTokens: 40, outputTokens: 12, thoughtTokens });
    expect(finish()).toMatchObject([
      { model: null, input: 28, output: 12, reasoning: thoughtTokens },
    ]);
  },
);

test("an explicit zero in the session cache counts takes precedence over a call", () => {
  const { usage, finish } = track();
  usage.modelCall("actual", full);
  usage.cumulative({ ...one, cachedReadTokens: 0, cachedWriteTokens: 0 });
  expect(finish()).toMatchObject([{ model: "actual", input: 14, cacheRead: 0, cacheWrite: 0 }]);
});

test.each([
  ["a named call", "actual", full, one],
  ["the session total", "actual", one, full],
  ["an unnamed call", null, full, { ...one, models: [{ model: "actual", usage: one }] }],
  [
    "a total with a model breakdown",
    null,
    one,
    { ...full, models: [{ model: "actual", usage: one }] },
  ],
] as const)(
  "matching reports keep the model and count cache usage from %s once",
  (_, model, call, cumulative) => {
    const { usage, finish } = track();
    usage.modelCall(model, call);
    usage.cumulative(cumulative);
    expect(finish()).toMatchObject([
      { model: "actual", input: 10, output: 6, cacheRead: 3, cacheWrite: 1, reasoning: 2 },
    ]);
    usage.cumulative({ ...full, ...two, cachedReadTokens: 4, thoughtTokens: 3 });
    expect(finish()).toMatchObject([
      { input: 7, output: 2, cacheRead: 1, cacheWrite: 0, reasoning: 1 },
    ]);
  },
);

test("a complete model split keeps cache and reasoning counts omitted from the total", () => {
  const { usage, finish } = track();
  usage.cumulative({ ...one, models: [{ model: "actual", usage: full }] });
  expect(finish()).toMatchObject([
    { model: "actual", input: 10, output: 6, cacheRead: 3, cacheWrite: 1, reasoning: 2 },
  ]);
  usage.cumulative({
    ...two,
    models: [{ model: "actual", usage: { ...full, ...two, thoughtTokens: 3 } }],
  });
  expect(finish()).toMatchObject([
    { model: "actual", input: 8, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 1 },
  ]);
});

test("missing optional counters keep the input and output differences intact", () => {
  const { usage, finish, drop } = track();
  usage.cumulative(full);
  finish();
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ input: 8, output: 2, reasoning: null }]);
  usage.cumulative({ ...full, totalTokens: 34, inputTokens: 24, outputTokens: 10 });
  expect(finish()).toMatchObject([
    { input: 2, output: 2, reasoning: null, cacheRead: 0, cacheWrite: 0 },
  ]);
  expect(drop).not.toHaveBeenCalled();
});

test("a larger reading that omits cache counts keeps them across resume", () => {
  const run = track();
  const cached = { cachedReadTokens: 3, cachedWriteTokens: 1 };
  run.usage.cumulative({ totalTokens: 20, inputTokens: 20, ...cached });
  expect(run.finish()).toMatchObject([{ input: 16, cacheRead: 3, cacheWrite: 1 }]);
  run.usage.cumulative({ totalTokens: 30, inputTokens: 30, cachedWriteTokens: null });
  const middle = run.finish();
  expect(middle).toMatchObject([{ input: 10, cacheRead: 0, cacheWrite: 0 }]);
  for (const next of [run, track(middle[0]!.totals!)]) {
    next.usage.cumulative({ totalTokens: 40, inputTokens: 40, ...cached, cachedWriteTokens: 2 });
    expect(next.finish().at(-1)).toMatchObject({ input: 9, cacheRead: 0, cacheWrite: 1 });
  }
});

test("a larger total cannot charge earlier cache reads from a delayed call twice", () => {
  const { usage, finish } = track();
  usage.modelCall("actual", full);
  finish();
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ input: 8, output: 2 }]);
  usage.cumulative({ ...full, totalTokens: 40, inputTokens: 30, outputTokens: 10 });
  expect(finish()).toMatchObject([{ input: 8, output: 2, cacheRead: 0, cacheWrite: 0 }]);
});

test("a malformed optional update leaves a valid reading intact", () => {
  const { usage, finish, drop } = track();
  usage.cumulative(one);
  usage.cumulative({ totalTokens: -1 });
  expect(finish()).toMatchObject([{ input: 14, output: 6 }]);
  expect(drop).toHaveBeenCalledOnce();
});

test("partial model totals and unknown reasoning survive resume without billing history again", () => {
  const run = track(undefined, true);
  run.usage.cumulative({ ...two, models: [{ model: "actual", usage: one }] });
  const rows = run.finish();
  expect(rows).toMatchObject([
    { model: "actual", input: 14, output: 6, more: true },
    { model: null, input: 8, output: 2, reasoning: null },
  ]);
  const saved = rows.at(-1)!.totals!;
  expect(JSON.stringify(saved)).not.toContain("actual");
  const next = track(saved, true);
  next.usage.cumulative({
    totalTokens: 40,
    outputTokens: 10,
    models: [{ model: "actual", usage: two }],
  });
  expect(next.finish()).toMatchObject([
    { totalsOnly: true, input: 0, output: 0 },
    { model: "actual", input: 8, output: 2 },
  ]);
  const other = track(saved, true, "different");
  other.usage.cumulative(two);
  expect(other.finish()).toMatchObject([{ totalsOnly: true }]);
});

test("calls on a resumed turn can count even without a known session total", () => {
  const { usage, finish } = track(undefined, false, "conversation");
  usage.modelCall(null, one);
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ model: null, input: 14, output: 6 }]);
  usage.modelCall("auto", one);
  expect(finish()).toMatchObject([{ model: null, input: 14, output: 6 }]);
  usage.cumulative({ totalTokens: 50, outputTokens: 14 });
  expect(finish()).toMatchObject([{ totalsOnly: true }]);
});

test("a total-only call can identify a matching session reading", () => {
  const { usage, finish, drop } = track();
  usage.modelCall("actual", { totalTokens: 20 });
  usage.cumulative(one);
  expect(finish()).toMatchObject([{ model: "actual", input: 14, output: 6 }]);
  usage.modelCall("actual", { totalTokens: 5 });
  usage.cumulative(two);
  expect(finish()).toMatchObject([{ model: null, input: 8, output: 2 }]);
  expect(drop).not.toHaveBeenCalled();
});

test("a total-only call and its matching breakdown can both arrive between prompts", () => {
  const { usage, finish } = track();
  usage.flush();
  const usageOnly = { totalTokens: 20 };
  usage.update({ sessionUpdate: "token_usage", model: "actual", usage: usageOnly }, false);
  usage.update({ sessionUpdate: "usage_update", cumulativeUsage: one }, false);
  expect(finish().filter((row) => !row.totalsOnly)).toMatchObject([
    { model: "actual", input: 14, output: 6, late: true },
  ]);
});

test("unsafe counts and impossible splits never turn into charges", () => {
  const { usage, finish, drop } = track();
  for (const value of [
    { ...one, outputTokens: -1 },
    { ...one, totalTokens: 19 },
    { ...one, cachedReadTokens: 15 },
    { ...one, thoughtTokens: 7 },
    { totalTokens: Number.MAX_SAFE_INTEGER + 1, outputTokens: 1 },
    { totalTokens: 9, thoughtTokens: 6, cachedReadTokens: 4 },
  ])
    usage.modelCall("one", value);
  expect(drop).toHaveBeenCalledTimes(6);
  usage.cumulative({ ...one, models: [{ model: "wrong", usage: two }] });
  expect(finish()).toMatchObject([{ model: "selected", input: 14, output: 6 }]);
});

test("model groups are bounded and calls with no valid model remain unattributed", () => {
  const { usage, finish } = track();
  for (let index = 0; index < 34; index++) usage.modelCall(String(index), one);
  usage.modelCall("x".repeat(101), one);
  const rows = finish();
  expect(rows).toHaveLength(32);
  expect(rows.at(-1)).toMatchObject({ model: null, input: 56, output: 24 });
});

test("a legacy prompt reply is still cumulative when there are no usage updates", () => {
  const { finish } = track();
  expect(finish({ usage: full })).toMatchObject([{ input: 10, output: 6, reasoning: 2 }]);
  expect(finish({ usage: full })).toMatchObject([{ totalsOnly: true }]);
  expect(finish({ usage: { ...full, ...two } })).toMatchObject([{ input: 8, output: 2 }]);
});

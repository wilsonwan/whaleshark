import { expect, test, vi } from "vite-plus/test";
import type { UsageEvent, UsageSoFar } from "./adapter.ts";
import { initializeParams } from "./acp.ts";
import { AcpUsage } from "./acp-usage.ts";
import { copilot } from "./copilot.ts";
import { copilotUsage } from "./copilot-usage.ts";
import { acpTest } from "./test-acp-hooks.ts";

const one = { totalTokens: 20, inputTokens: 14, outputTokens: 6 };
const two = { totalTokens: 30, inputTokens: 22, outputTokens: 8 };
const full = { ...one, cachedReadTokens: 3, cachedWriteTokens: 1, thoughtTokens: 2 };
const usd = { amount: 1, currency: "USD" };

function track(usageSoFar?: UsageSoFar, reportsCost = false, reference?: string) {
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
    copilotUsage,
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

test("per-call token counts combine by model, with cost on the matching row", () => {
  const { usage, finish, drop } = track(undefined, true);
  usage.modelCall("selected", full);
  usage.modelCall("second", { totalTokens: 10, outputTokens: 3, thoughtTokens: null });
  usage.modelCall("selected", full);
  usage.read(usd);
  const rows = finish({ usage: full });
  expect(rows).toMatchObject([
    {
      model: "selected",
      input: 20,
      cacheRead: 6,
      cacheWrite: 2,
      output: 12,
      reasoning: 4,
      cost: 1_000_000,
      more: true,
    },
    { model: "second", input: 7, output: 3, reasoning: null, cost: null, totals: { cost: "1" } },
  ]);
  expect(rows[0]).not.toHaveProperty("totals");
  expect(drop).not.toHaveBeenCalled();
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

test.each([one, two])(
  "a reading of $totalTokens after 30 tokens leaves the next call to count once",
  (reading) => {
    const run = track();
    run.usage.cumulative(one);
    run.finish();
    run.usage.modelCall("first", { totalTokens: 10, outputTokens: 2 });
    run.finish();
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

test("a complete model split can supply the counts and label for a reported cost", () => {
  const { usage, finish } = track(undefined, true);
  usage.cumulative({ totalTokens: 20, models: [{ model: "actual", usage: full }] });
  usage.read(usd);
  expect(finish()).toMatchObject([
    { model: "actual", input: 10, output: 6, cacheRead: 3, cacheWrite: 1, cost: 1_000_000 },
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

test("unsafe counts and impossible splits never turn into charges", () => {
  const { usage, finish, drop } = track();
  for (const value of [
    { ...one, outputTokens: -1 },
    { ...one, totalTokens: 19 },
    { ...one, cachedReadTokens: 15 },
    { ...one, thoughtTokens: 7 },
    { totalTokens: Number.MAX_SAFE_INTEGER + 1, outputTokens: 1 },
    { totalTokens: 9 },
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

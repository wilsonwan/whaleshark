import { expect, test, vi } from "vite-plus/test";
import { readOutcome } from "../desktop/server";
import { createMockSource } from "../sessions/mock";
import { ok, failed } from "../sessions/project-actions";
import { liveSource, result } from "../test/server";
import { project, session } from "../test/sessions";
import { blank, draft, validate } from "./prices";
import {
  combine,
  cost,
  counts,
  dollars,
  interval,
  readable,
  tokens,
  type Figures,
  type Report,
  type Query,
} from "./report";
import { append, request } from "./report-requests";

const figures: Figures = {
  input: 1,
  output: 2,
  cacheRead: 3,
  cacheWrite: 4,
  turns: 1,
  priced: "reported",
  reportedCostMicros: 1,
  estimatedCostMicros: 0,
  unpricedTokens: 0,
  cacheHitRate: 0.75,
};
const report: Report = {
  totals: figures,
  rows: [{ ...figures, agent: "a", model: null }],
  pricesAsOf: null,
  overridden: 0,
  next: null,
};
const query: Query = { since: 10, until: 12, offset: 0, by: "model" };
const price = { agent: null, model: "Reef", input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

test("local days include midnight and span calendar changes", () => {
  for (const date of [new Date(2026, 2, 31), new Date(2026, 9, 27), new Date(2027, 0, 1)]) {
    for (const days of [1, 7, 30]) {
      expect(interval(days, +date)).toEqual({
        since: +new Date(date.getFullYear(), date.getMonth(), date.getDate() - days + 1),
        until: +date + 1,
      });
    }
  }
});

test("sum every token and round once in integer millionths", () => {
  const huge = "9".repeat(64);
  const a = { ...figures, input: huge, reportedCostMicros: huge };
  const b = {
    ...figures,
    priced: "estimated" as const,
    reportedCostMicros: 0,
    estimatedCostMicros: 1,
  };
  expect(tokens(combine([a, b]))).toBe(BigInt(huge) + 19n);
  expect(cost(combine([a, b]))).toContain("Mixed " + dollars(10n ** 64n));
  expect(cost(b)).toBe("Est. < $0.01");
  expect(cost({ ...b, estimatedCostMicros: 0 })).toBe("Est. $0.00");
  expect(cost({ ...figures, priced: "unpriced" })).toBe("Unpriced");
  expect(cost({ ...figures, reportedCostMicros: 14999 })).toBe("Reported $0.01");
  expect(dollars(15000n)).toBe("$0.02");
  expect(dollars(9999n)).toBe("< $0.01");
  expect(combine([figures, { ...figures, input: 11, cacheRead: 1 }]).cacheHitRate).toBe(0.25);
  const none = { ...figures, input: 0, cacheRead: 0, cacheHitRate: null };
  expect(combine([none, none]).cacheHitRate).toBeNull();
  expect(combine([none]).cacheHitRate).toBeNull();
  expect(combine([a, a]).priced).toBe("reported");
  for (const key of [...counts, "reportedCostMicros", "estimatedCostMicros", "unpricedTokens"]) {
    expect(readable({ ...report, totals: { ...figures, [key]: huge } }, "model")).toBe(true);
    expect(readable({ ...report, totals: { ...figures, [key]: huge + "1" } }, "model")).toBe(false);
    expect(
      readable(
        { ...report, rows: [{ ...figures, model: null, agent: "a", [key]: huge + "1" }] },
        "model",
      ),
    ).toBe(false);
  }
});

test("bridge checks the last page, row identities and bounded errors", async () => {
  const read = (rows: Report["rows"], next: number | null = null) =>
    readOutcome("usage.report", result({ ...report, rows, next })).outcome;
  const agent = "a".repeat(64),
    model = "x".repeat(100),
    id = "🐋".repeat(200),
    title = "🐋".repeat(100);
  const row = { ...figures, agent, model };
  const full = Array<typeof row>(200).fill(row);
  expect(read(full, 100000)).toBe("result");
  expect(read([...full, row])).toBe("failure");
  expect(read([], 100001)).toBe("failure");
  expect(
    read([
      { ...figures, session: id, title, agent },
      { ...figures, project: id, name: title },
    ]),
  ).toBe("result");
  for (const bad of [
    { ...row, agent: agent + "x" },
    { ...row, model: model + "x" },
    { ...figures, session: id + "x", title, agent },
    { ...figures, session: id, title: title + "x", agent },
    { ...figures, project: id + "x", name: title },
    { ...figures, project: id, name: title + "x" },
  ])
    expect(read([bad])).toBe("failure");
  const last = { ...query, offset: 100000 };
  expect(append({}, last, ok({ ...report, rows: full })).truncated).toBe(true);
  expect(append({}, query, ok({ ...report, rows: full, next: 200 })).truncated).toBe(false);
  expect(append({}, last, ok(report)).truncated).toBe(false);
  expect(append({}, last, ok({ ...report, next: 100000 })).error).toMatch(/unreadable/);
  expect(append({}, { ...query, by: "session" }, ok(report)).error).toMatch(/unreadable/);
  const { source, fake } = await liveSource();
  const pending = source.usageReport(last);
  expect(fake.requests[0]).toMatchObject({ method: "usage.report", params: last });
  fake.reply(
    readOutcome("usage.report", {
      outcome: "error",
      code: "unknown_method",
      message: "🐋".repeat(2001),
    }),
  );
  expect(await pending).toEqual(failed("🐋".repeat(2000), "unknown_method"));
  source.close();
});

test("only a complete valid table converts to prices", () => {
  const valid = draft(price);
  expect(validate([blank]).rows).toBeNull();
  expect(validate([{ ...valid, model: "!".repeat(100), agent: "a".repeat(64) }]).rows).toHaveLength(
    1,
  );
  for (const model of ["", "a b", 'a"b', "a\\b", "🐋", "a".repeat(101), "a\n"])
    expect(validate([{ ...valid, model }]).errors[0]?.model).toBeTruthy();
  expect(validate([{ ...valid, agent: "a".repeat(65) }]).rows).toBeNull();
  for (const field of counts) {
    for (const text of [
      "",
      " ",
      "-1",
      "1e2",
      "0.0000001",
      "10000.000001",
      "10001",
      "000000",
      "1.",
      "1.2.3",
    ])
      expect(validate([valid, { ...valid, model: "second", [field]: text }]).rows).toBeNull();
    for (const text of ["0", "0.000001", "10000.000000", "9999.999999"])
      expect(validate([{ ...valid, [field]: text }]).rows?.[0]?.[field]).toBe(Number(text));
  }
  expect(validate([valid, { ...valid, model: "REEF" }]).rows).toBeNull();
  expect(validate([valid, { ...valid, agent: "old" }]).rows).toHaveLength(2);
  const many = Array.from({ length: 200 }, (_, i) => ({ ...valid, model: String(i) }));
  expect(validate(many).rows).toHaveLength(200);
  expect(validate([...many, valid]).rows).toBeNull();
  expect(validate([]).rows).toEqual([]);
});

test("a week's sample re-prices only estimates, preferring agent prices", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: Array.from({ length: 21 }, (_, i) => session(String(i))),
  });
  async function read(days = 7) {
    const response = await source.usageReport({ ...query, ...interval(days) });
    if (!response.ok) throw Error(response.failure.message);
    return response.value;
  }
  const before = await read();
  expect(before.totals).toMatchObject({ turns: 21, priced: "mixed", unpricedTokens: 938000 });
  expect(before.rows).toHaveLength(3);
  expect((await read(1)).totals.turns).toBe(3);
  await source.updateSettings({
    priceOverrides: [
      price,
      { ...price, agent: "sample-careful", input: 1 },
      { ...price, model: "Atlas" },
    ],
  });
  expect((await read()).totals).toMatchObject({
    reportedCostMicros: before.totals.reportedCostMicros,
    estimatedCostMicros: 560000,
  });
  await source.updateSettings({ priceOverrides: [price] });
  expect((await read()).totals.estimatedCostMicros).toBe(0);
  await source.updateSettings({ priceOverrides: [] });
  expect(await read()).toEqual(before);
});

test("settings writes send just the override list and only directory changes replace it", async () => {
  const defaults = {
    defaultPermissionMode: "ask",
    defaultProjectTrust: "ask",
    continueAfterLimit: true,
  } as const;
  const { source, fake } = await liveSource({
    entities: [{ kind: "settings", id: "machine", seq: 1, data: defaults }],
  });
  for (const priceOverrides of [[price], []]) {
    const change = { priceOverrides };
    const before = source.getState()?.settings;
    const save = source.updateSettings(change);
    expect(fake.requests[0]).toMatchObject({ method: "settings.update", params: change });
    fake.reply(result({}));
    expect(await save).toEqual(ok(undefined));
    expect(source.getState()?.settings).toEqual(before);
    const seq = priceOverrides.length ? 2 : 3;
    fake.changed(1, "e1", seq - 1, seq, [
      { kind: "settings", id: "machine", seq, data: { ...defaults, priceOverrides } },
    ]);
    expect(source.getState()?.settings).toEqual({ ...defaults, priceOverrides });
  }
  source.close();
});

test("combined turns add up and a two-thirds cache rate rounds up", () => {
  const row = { ...figures, input: 1, cacheRead: 2 };
  expect(combine([row, { ...row, turns: 4 }])).toMatchObject({ turns: 5, cacheHitRate: 0.6667 });
});

test("a retired report receiver never sees the outstanding reply", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const receive = vi.fn();
  const stop = request(source, query, receive);
  stop();
  await Promise.resolve();
  expect(receive).not.toHaveBeenCalled();
});

test("duplicate models and invalid decimal prices identify the affected fields", () => {
  const row = draft(price);
  const duplicates = validate([row, { ...row, model: "REEF" }]);
  expect(duplicates.errors.map((e) => e.model)).toEqual([
    expect.stringContaining("already"),
    expect.stringContaining("already"),
  ]);
  for (const field of counts)
    for (const text of ["10001", "0.0000001"]) {
      expect(validate([{ ...row, [field]: text }]).errors[0]?.[field]).toMatch(
        /10,000.*six decimal places/,
      );
    }
});

test("sample estimates round once per agent and model in both totals and groups", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ now: new Date(2026, 5, 8, 12) });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const source = createMockSource({
    projects: [project("p1")],
    sessions: Array.from({ length: 21 }, (_, i) => session(String(i))),
  });
  for (const [input, micros, shown] of [
    [0.026784, 14999, "Est. $0.01"],
    [0.000001, 1, "Est. < $0.01"],
  ] as const) {
    await source.updateSettings({ priceOverrides: [{ ...price, input }] });
    for (const by of ["model", "project"] as const) {
      const reply = await source.usageReport({ ...interval(7), by, agent: "sample-careful" });
      if (!reply.ok) throw Error(reply.failure.message);
      expect(reply.value.totals.estimatedCostMicros).toBe(micros);
      expect(reply.value.rows[0]?.estimatedCostMicros).toBe(micros);
      expect(cost(reply.value.totals)).toBe(shown);
    }
  }
  await source.updateSettings({
    priceOverrides: [
      { ...price, input: 0.000001 },
      { ...price, input: 0.000001, model: "Deep" },
    ],
  });
  const all = await source.usageReport({ ...interval(7), by: "project" });
  expect(all).toMatchObject({
    value: { totals: { estimatedCostMicros: 2 }, rows: [{ estimatedCostMicros: 2 }] },
  });
});

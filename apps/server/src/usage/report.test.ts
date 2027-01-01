import { setImmediate } from "node:timers/promises";
import { expect, test } from "vite-plus/test";
import {
  missionLimits,
  missionMethods,
  usageReportResultSchema,
  type PriceRow,
  type Result,
} from "@whaleshark/protocol";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { UsageHistory } from "./history.ts";
import { missionUsageReport } from "./mission-report.ts";
import { usageReport } from "./report.ts";

const params = { by: "model", since: 10, until: 20, offset: 0 } as const;
const session = { id: "s", project: "p", agent: "fake" };
const rate: PriceRow = {
  agent: null,
  model: "m",
  input: 0.1,
  output: 1,
  cacheRead: 2,
  cacheWrite: 3,
};
const event = {
  type: "usage",
  model: "m",
  input: 1,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: null,
  cost: null,
} as const;

function setup() {
  const db = memoryDatabase();
  db.exec(`INSERT INTO projects (id,name,path) VALUES ('p','Example','/example'), ('q','Other','/other');
    INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq) VALUES
      ('s','p','fake','First','done',1,1,1),('t','q','other','Second','done',1,1,1)`);
  const clock = new TestClock();
  const open = () =>
    new UsageHistory(db, clock, (error) => {
      throw error;
    });
  return { db, clock, history: open(), open };
}

test("half a million turns with identical timestamps are counted and the next row prunes the oldest", async () => {
  const { db, clock, history } = setup();
  db.prepare(`WITH RECURSIVE turns(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM turns WHERE n<500000)
    INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write,cost_micros)
    SELECT 's','p','fake',n,?,'m',1,2,3,4,999999999999 FROM turns`).run(clock.now());
  history.start();
  const range = { ...params, since: clock.now(), until: clock.now() + 1 };
  const result = await usageReport(history, range, [], undefined, () => 0);
  expect(result.totals).toMatchObject({
    turns: 500000,
    input: 500000,
    reportedCostMicros: "499999999999500000",
  });
  history.record(session, { seq: 500001, at: clock.now() + 1 }, event);
  const remaining = () => Number(db.prepare("SELECT count(*) AS n FROM usage").get()?.n);
  expect(remaining()).toBeGreaterThan(450000);
  while (remaining() > 450000) {
    db.exec("BEGIN IMMEDIATE; COMMIT");
    await setImmediate();
  }
  expect(db.prepare("SELECT min(turn_seq) AS first,count(*) AS n FROM usage").get()).toEqual({
    first: 50002,
    n: 450000,
  });
  history.stop();
  db.close();
}, 30000);

test("age pruning releases the writer and yields between batches", async () => {
  const { db, history } = setup();
  db.exec(`WITH RECURSIVE turns(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM turns WHERE n<5000)
    INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write)
    SELECT 's','p','fake',n,1,'m',1,2,3,4 FROM turns`);
  history.start();
  const remaining = () => Number(db.prepare("SELECT count(*) AS n FROM usage").get()?.n);
  const first = remaining();
  expect(first).toBeGreaterThan(0);
  db.exec("BEGIN IMMEDIATE; COMMIT");
  await setImmediate();
  expect(remaining()).toBeLessThan(first);
  while (remaining()) await setImmediate();
  history.stop();
  db.close();
});

test("pruning keeps exactly 400 days and runs at start and daily until stopped", () => {
  const { db, clock, history } = setup();
  const day = 86_400_000;
  for (const [index, age] of [401, 400, 399, 398].entries())
    history.record(session, { seq: index + 1, at: clock.now() - age * day }, event);
  const count = () => db.prepare("SELECT count(*) AS n FROM usage").get()?.n;
  history.start();
  expect(count()).toBe(3);
  clock.advance(day - 1);
  expect(count()).toBe(3);
  clock.advance(1);
  expect(count()).toBe(2);
  clock.advance(day);
  expect(count()).toBe(1);
  history.stop();
  clock.advance(day);
  expect(count()).toBe(1);
});

test("a large clock jump must hold through a daily check before usage expires", () => {
  const { db, clock, history } = setup();
  const day = 86_400_000;
  history.record(session, { seq: 1, at: clock.now() }, event);
  history.start();
  clock.jump(730 * day);
  clock.advance(day);
  const count = () => db.prepare("SELECT count(*) AS n FROM usage").get()?.n;
  expect(count()).toBe(1);
  clock.advance(day);
  expect(count()).toBe(0);
  history.stop();
  db.close();
});

test("a future turn cannot replace the original cleanup time on upgrade", () => {
  const { db, clock, history, open } = setup();
  history.record(session, { seq: 1, at: clock.now() }, event);
  db.exec("DELETE FROM settings WHERE name = 'usage-cleanup-time'");
  clock.jump(730 * 86_400_000);
  const fast = open();
  fast.start();
  fast.record(session, { seq: 2, at: clock.now() }, event);
  fast.stop();
  const restarted = open();
  restarted.start();
  expect(db.prepare("SELECT turn_seq FROM usage WHERE turn_seq = 1").get()).toEqual({
    turn_seq: 1,
  });
  restarted.stop();
  db.close();
});

test("short runs confirm the cleanup time across restarts after a long weekend", () => {
  const { db, clock, history, open } = setup();
  const day = 86_400_000;
  history.record(session, { seq: 1, at: clock.now() - 398 * day }, event);
  clock.advance(4 * day);
  const remaining = () => {
    const restarted = open();
    restarted.start();
    restarted.stop();
    return db.prepare("SELECT count(*) AS n FROM usage").get()?.n;
  };
  expect(remaining()).toBe(1);
  clock.advance(day / 3);
  expect(remaining()).toBe(1);
  clock.advance((2 * day) / 3);
  expect(remaining()).toBe(0);
  db.close();
});

test("weekly restarts confirm two similar gaps before expiring usage", () => {
  const { db, clock, history, open } = setup();
  const day = 86_400_000;
  history.record(session, { seq: 1, at: clock.now() - 390 * day }, event);
  clock.advance(21 * day);
  const week = () => {
    const restarted = open();
    restarted.start();
    clock.advance(day / 3);
    restarted.stop();
    clock.advance(7 * day - day / 3);
    return db.prepare("SELECT count(*) AS n FROM usage").get()?.n;
  };
  expect(week()).toBe(1);
  expect(week()).toBe(1);
  expect(week()).toBe(0);
  db.close();
});

test("the read yields between small steps, includes since, excludes until and rounds once per agent and model", async () => {
  const { db, history } = setup();
  for (let seq = 1; seq <= 106; seq++) history.record(session, { seq, at: 10 + (seq % 10) }, event);
  history.record(session, { seq: 107, at: 20 }, event);
  history.record(session, { seq: 108, at: 9 }, event);
  history.record(session, { seq: 109, at: null }, event);
  history.record(
    { id: "t", project: "q", agent: "other" },
    { seq: 1, at: 10 },
    { ...event, input: 5 },
  );
  let turns = 0;
  const work = usageReport(history, params, [rate], 3);
  const progress = async () => {
    for (let i = 0; i < 5; i++) {
      await setImmediate();
      db.exec("BEGIN IMMEDIATE; COMMIT");
      turns++;
    }
  };
  const writes = progress();
  const result = await work;
  expect(turns).toBe(5);
  await writes;
  expect(result.totals).toMatchObject({
    turns: 107,
    input: 111,
    estimatedCostMicros: 12,
    priced: "estimated",
  });
  expect(result.rows).toMatchObject([
    { agent: "fake", estimatedCostMicros: 11 },
    { agent: "other", estimatedCostMicros: 1 },
  ]);
  expect((await usageReport(history, { ...params, agent: "other" })).totals.input).toBe(5);
  expect((await usageReport(history, { ...params, project: "p" })).totals.input).toBe(106);
  let time = 0;
  const slow = usageReport(history, params, [], 2, () => time);
  time = 5000;
  await expect(slow).rejects.toMatchObject({
    code: "timed_out",
    message: "The usage report didn’t finish within 5 seconds. Try a shorter period.",
  });
});

test("largest tokens at the highest rate and repeated events beyond SQLite's signed integer range stay exact", async () => {
  const { history } = setup();
  const max = Number.MAX_SAFE_INTEGER;
  const price = { ...rate, input: 10000, output: 10000, cacheRead: 10000, cacheWrite: 10000 };
  const usage = {
    ...event,
    input: max,
    output: max,
    cacheRead: max,
    cacheWrite: max,
    reasoning: max,
  };
  for (let i = 0; i < 1025; i++) history.record(session, { seq: 1, at: 11 }, usage);
  const total = BigInt(max) * 1025n;
  const report = await usageReport(history, params, [price]);
  expect(report.totals).toMatchObject({
    turns: 1,
    input: String(total),
    estimatedCostMicros: String(total * 40000n),
    cacheHitRate: 0.5,
  });
  expect(usageReportResultSchema.safeParse(report).success).toBe(true);
  expect(history.db.prepare("SELECT reasoning FROM usage").get()?.reasoning).toBe(String(total));
});

test("models sharing a turn across steps count once in the project and session and once each by model", async () => {
  const { history } = setup();
  const turn = { seq: 1, at: 11 };
  history.record(session, turn, { ...event, input: 0, output: 1, cost: 0 });
  history.record(session, turn, { ...event, model: null, input: 0, output: 3 });
  history.record(session, { seq: 2, at: 11 }, { ...event, model: null, input: 0, output: 2 });
  for (const by of ["project", "session", "model"] as const) {
    const report = await usageReport(history, { ...params, by }, [rate], 1);
    expect(report.totals).toMatchObject({
      turns: 2,
      cacheHitRate: null,
      unpricedTokens: 5,
      reportedCostMicros: 0,
      estimatedCostMicros: 0,
      priced: "mixed",
    });
    if (by === "model")
      expect(report.rows).toMatchObject([
        { model: null, turns: 2, priced: "unpriced" },
        { model: "m", turns: 1, priced: "reported" },
      ]);
    else expect(report.rows).toMatchObject([{ turns: 2, priced: "mixed" }]);
  }
});

test("a late event during a report cannot leave half of a turn at an older value", async () => {
  const { history } = setup();
  const turn = { seq: 1, at: 11 };
  history.record(session, turn, event);
  history.record(session, turn, { ...event, model: "second" });
  const pending = usageReport(history, params, [], 1);
  history.record(session, turn, event);
  history.record(session, turn, { ...event, model: "second" });
  const result = await pending;
  expect(result.totals).toMatchObject({ turns: 1, input: 4 });
  expect(result.rows).toMatchObject([{ input: 2 }, { input: 2 }]);
});

test("one session can cross a page boundary with different agents and their own prices", async () => {
  const { history } = setup();
  for (let index = 1; index <= 201; index++)
    history.record(
      { ...session, agent: "agent" + index },
      { seq: index, at: 12 },
      { ...event, input: index },
    );
  const bySession = { ...params, by: "session" as const };
  const rates = [{ ...rate, agent: "agent201", input: 2 }, rate];
  const first = await usageReport(history, bySession, rates);
  expect(first.sessions).toBe(1);
  expect(first.rows).toHaveLength(200);
  expect(first.rows[0]).toMatchObject({
    title: "First",
    session: "s",
    agent: "agent201",
    turns: 1,
    estimatedCostMicros: 402,
  });
  expect(first.next).toBe(200);
  const last = await usageReport(history, { ...bySession, offset: 200 }, rates);
  expect(last.sessions).toBe(1);
  expect(last.rows).toMatchObject([{ session: "s", title: "First", agent: "agent1", turns: 1 }]);
  expect(last.totals).toEqual(first.totals);
  expect(last.next).toBeNull();
});

test("trend buckets follow the supplied local boundaries and restart with the report", async () => {
  const { db, history } = setup();
  db.exec(
    "INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write,cost_micros) VALUES ('s','p','fake',1,10,'m',1,2,3,4,500),('s','p','fake',2,15,'m',2,3,4,5,600)",
  );
  const result = await usageReport(history, { ...params, buckets: [10, 14, 15] }, [], 1);
  expect(usageReportResultSchema.parse(result).trend).toEqual([
    {
      agent: "fake",
      values: [
        [10, 500],
        [0, 0],
        [14, 600],
      ],
    },
  ]);
  db.close();
});

test("cache savings price cache reads at the input rate less the cache rate, for priced models only, reported costs included", async () => {
  const { db, clock, history } = setup();
  history.start();
  const at = clock.now();
  const read = { ...event, input: 0, cacheRead: 2_000_000 };
  history.record(session, { seq: 1, at }, read);
  history.record(session, { seq: 2, at }, { ...read, model: "reported", cost: 5 });
  history.record(session, { seq: 3, at }, { ...read, model: "dearer-cache" });
  history.record(session, { seq: 4, at }, { ...read, model: "unpriced" });
  const cheap = { ...rate, input: 3, cacheRead: 0.3 };
  const report = await usageReport(history, { ...params, since: at, until: at + 1 }, [
    cheap,
    { ...cheap, model: "reported" },
    { ...rate, model: "dearer-cache" },
  ]);
  expect(report.totals.cacheSavingsMicros).toBe(10_800_000);
  expect(
    Object.fromEntries(
      report.rows.map((row) => ["model" in row && row.model, row.cacheSavingsMicros]),
    ),
  ).toEqual({ m: 5_400_000, reported: 5_400_000, "dearer-cache": 0, unpriced: 0 });
  expect(usageReportResultSchema.safeParse(report).success).toBe(true);
  history.stop();
  db.close();
});

test("the session count covers each session once, whatever the grouping, and follows the agent filter", async () => {
  const { history } = setup();
  history.record(session, { seq: 1, at: 11 }, event);
  history.record(session, { seq: 2, at: 12 }, { ...event, model: "other" });
  history.record({ id: "t", project: "q", agent: "other" }, { seq: 1, at: 12 }, event);
  for (const by of ["project", "session", "model"] as const)
    expect((await usageReport(history, { ...params, by })).sessions).toBe(2);
  expect((await usageReport(history, { ...params, agent: "other" })).sessions).toBe(1);
  expect((await usageReport(history, { ...params, since: 13 })).sessions).toBe(0);
});

const partId = (name: string) => name.padEnd(22, "_");

function missionSetup(names = ["a", "b"]) {
  const { history } = setup();
  const use = (id: string, seq: number, changes: object = {}, at: number | null = 11) =>
    history.record({ id, project: "p", agent: "fake" }, { seq, at }, { ...event, ...changes });
  const question = {
    sessions: [
      { session: "chief", part: null },
      ...names.map((name) => ({ session: name, part: partId(name) })),
    ],
    threads: names.map((name) => ({ id: partId(name), title: "Part " + name, session: name })),
  };
  const checked = (report: Result<"missions.usage">) => {
    expect(missionMethods["missions.usage"].result.parse(report)).toEqual(report);
    const { totals, coordinator, threads, others } = report;
    for (const field of [
      "input",
      "output",
      "cacheRead",
      "cacheWrite",
      "turns",
      "unpricedTokens",
      "reportedCostMicros",
    ] as const)
      expect(
        [coordinator, ...threads, ...(others ? [others] : [])].reduce(
          (sum, figures) => sum + BigInt(figures[field]),
          0n,
        ),
      ).toBe(BigInt(totals[field]));
    return report;
  };
  const read = async (
    changes: Partial<Parameters<typeof missionUsageReport>[1]> = {},
    overrides: PriceRow[] = [],
    step?: number,
  ) => checked(await missionUsageReport(history, { ...question, ...changes }, overrides, step));
  return { history, use, question, checked, read };
}

test("the threads of a project stand from the largest to the smallest, without those that used nothing", async () => {
  const { use, read } = missionSetup(["c", "b", "a", "idle", "largest"]);
  use("chief", 1, { input: 50, cacheRead: 7 });
  for (const name of ["a", "b", "c"]) use(name, 1, { input: 3 });
  use("largest", 1, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 });
  use("elsewhere", 1, { input: 1000 });
  const report = await read();
  expect(report.threads.map(({ id }) => id)).toEqual(["largest", "a", "b", "c"].map(partId));
  expect(report.threads[0]).toMatchObject({
    title: "Part largest",
    session: "largest",
    cacheWrite: 1,
  });
  expect(report.coordinator).toMatchObject({ input: 50, cacheRead: 7, turns: 1 });
  expect(report.totals).toMatchObject({ input: 60, turns: 5 });
  expect(report.others).toBeNull();
});

test("a project that used nothing has a coordinator with zeros and no threads", async () => {
  const report = await missionSetup().read();
  expect(report).toMatchObject({
    totals: { turns: 0, input: 0, cacheHitRate: null, priced: "unpriced" },
    coordinator: { turns: 0, models: [] },
    threads: [],
    others: null,
  });
});

test("the threads after the first 200 are counted together", async () => {
  const names = Array.from({ length: missionLimits.usageThreads + 3 }, (_, at) => "part" + at);
  const { use, read } = missionSetup(names);
  names.forEach((name, at) => use(name, 1, { input: at + 1 }));
  const report = await read();
  expect(report.threads).toHaveLength(200);
  expect(report.threads.at(-1)?.input).toBe(4);
  expect(report.others).toMatchObject({ input: 6, turns: 3 });
  const [smallest] = (await read({ thread: partId("part0") })).threads;
  expect(smallest?.input).toBe(1);
});

test("one thread alone has a row, also when it used nothing, and the rest is counted together", async () => {
  const { use, read } = missionSetup(["a", "b", "idle"]);
  use("chief", 1, { input: 2 });
  use("a", 1, { input: 3 });
  use("b", 1, { input: 4 });
  const one = await read({ thread: partId("a") });
  expect(one.threads).toMatchObject([{ id: partId("a"), input: 3 }]);
  expect(one.others).toMatchObject({ input: 4, turns: 1 });
  expect(one.totals.input).toBe(9);
  const idle = await read({ thread: partId("idle") });
  expect(idle.threads).toMatchObject([{ id: partId("idle"), input: 0, turns: 0, models: [] }]);
  expect(idle.others).toMatchObject({ input: 7, turns: 2 });
});

test("a project counts turns from since on and before until, once they have ended", async () => {
  const { use, read } = missionSetup();
  use("a", 1, { input: 1 }, 9);
  use("a", 2, { input: 2 }, 10);
  use("a", 3, { input: 4 }, 19);
  use("a", 4, { input: 8 }, 20);
  use("a", 5, { input: 16 }, null);
  expect((await read({ since: 10, until: 20 })).totals).toMatchObject({ input: 6, turns: 2 });
  expect((await read({ since: 10 })).totals.input).toBe(14);
  expect((await read({ until: 20 })).totals.input).toBe(7);
  expect((await read()).totals).toMatchObject({ input: 15, turns: 4 });
});

test("a project and a report by session give the same figures, whatever the source of a price is", async () => {
  const { history, use, read } = missionSetup(["a", "b", "c"]);
  for (let seq = 1; seq <= 7; seq++) {
    use("chief", seq, { cacheRead: 5 });
    use("a", seq, { model: "reported", cost: 11, output: seq });
    use("a", seq, { model: "nobody knows it", cacheWrite: 2 });
    use("b", seq, { model: "nobody knows it" });
  }
  use("a", -1, { output: 3 });
  use("c", 1);
  const overrides = [rate, { ...rate, model: "reported", input: 9 }];
  const bySession = await usageReport(history, { ...params, by: "session" }, overrides);
  for (const step of [1, undefined]) {
    const report = await read({}, overrides, step);
    const figures = [
      { session: "chief", ...report.coordinator },
      ...report.threads.map(({ id: _, title: _title, ...row }) => row),
    ].map(({ models: _, ...row }) => row);
    expect(figures).toHaveLength(bySession.rows.length);
    for (const row of bySession.rows)
      if ("session" in row) {
        const { agent: _, title: _title, ...expected } = row;
        expect(figures).toContainEqual(expected);
      }
    expect(report.totals).toEqual(bySession.totals);
    expect(report).toMatchObject({ pricesAsOf: bySession.pricesAsOf, overridden: 2 });
    expect(report.threads.map(({ priced }) => priced)).toEqual(["mixed", "unpriced", "estimated"]);
  }
});

test("a share names up to eight models, the one with the most tokens first", async () => {
  const { history, use, read } = missionSetup();
  for (let at = 1; at <= 10; at++) use("a", 1, { model: "m" + at, input: at });
  history.record(
    { id: "a", project: "p", agent: "other" },
    { seq: 2, at: 12 },
    {
      ...event,
      model: null,
      input: 9,
    },
  );
  const [thread] = (await read()).threads;
  expect(thread?.turns).toBe(2);
  const tokens = (input: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });
  expect(thread?.models).toEqual([
    { agent: "fake", model: "m10", tokens: tokens(10) },
    { agent: "fake", model: "m9", tokens: tokens(9) },
    { agent: "other", model: null, tokens: tokens(9) },
    ...[8, 7, 6, 5, 4].map((at) => ({ agent: "fake", model: "m" + at, tokens: tokens(at) })),
  ]);
  expect(thread?.input).toBe(64);
});

test("the tokens of a thread stand under the model that used them, also after it changed", async () => {
  const { use, read } = missionSetup();
  const first = { model: "small", input: 5, output: 1, cacheRead: 2, cacheWrite: 3 };
  const then = { model: "large", input: 40, output: 10, cacheRead: 20, cacheWrite: 30 };
  use("a", 1, first);
  use("a", 2, first);
  use("a", 3, then);
  use("chief", 1, { model: "large", input: Number.MAX_SAFE_INTEGER });
  use("chief", 2, { model: "large", input: 1 });
  const { coordinator, threads } = await read();
  expect(threads[0]?.models).toEqual([
    {
      agent: "fake",
      model: "large",
      tokens: { input: 40, output: 10, cacheRead: 20, cacheWrite: 30 },
    },
    {
      agent: "fake",
      model: "small",
      tokens: { input: 10, output: 2, cacheRead: 4, cacheWrite: 6 },
    },
  ]);
  expect(threads[0]).toMatchObject({ input: 50, output: 12, cacheRead: 24, cacheWrite: 36 });
  expect(coordinator.models[0]?.tokens?.input).toBe("9007199254740992");
});

test("the usage of a project stays exact beyond the largest safe integer", async () => {
  const { use, read } = missionSetup();
  const max = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < 1025; i++) use("a", 1, { input: max });
  use("b", 1, { input: 5 });
  use("chief", 1, { input: max });
  const report = await read({ thread: partId("b") }, [{ ...rate, input: 2 }]);
  expect(report.others).toMatchObject({
    input: String(BigInt(max) * 1025n),
    estimatedCostMicros: String(BigInt(max) * 2050n),
  });
  expect(report.totals.input).toBe(String(BigInt(max) * 1026n + 5n));
});

test("the sums agree and the report ends while the project goes on using tokens", async () => {
  const { history, use, question, checked } = missionSetup();
  for (const name of ["chief", "a", "b"]) for (let seq = 1; seq <= 5; seq++) use(name, seq);
  const work = missionUsageReport(history, question, [], 2);
  let isDone = false;
  void work.finally(() => (isDone = true));
  let seq = 5;
  while (!isDone) {
    seq++;
    for (const name of ["chief", "a", "b"]) {
      use(name, 1);
      use(name, seq);
      use(name, seq, { model: "second" });
    }
    await setImmediate();
    if (seq > 1000) break;
  }
  const report = checked(await work);
  expect(report.totals.turns).toBeGreaterThanOrEqual(15);
  for (const { turns, input } of [report.coordinator, ...report.threads])
    expect(Number(input) - turns).toBeGreaterThanOrEqual(turns - 5);
});

test("reading the usage of a project ends after five seconds", async () => {
  const { history, use, question } = missionSetup();
  use("a", 1);
  let time = 0;
  const slow = missionUsageReport(history, question, [], undefined, () => time);
  time = 5000;
  await expect(slow).rejects.toMatchObject({
    code: "timed_out",
    message: "The usage of this project could not be read within 5 seconds. Try again.",
  });
});

test("fast rates price all four token kinds and late reported costs stay authoritative", async () => {
  const { history, db, open } = setup();
  const row = {
    ...event,
    model: "claude-opus-5.5",
    input: 100000,
    output: 30000,
    cacheRead: 200000,
    cacheWrite: 10000,
  };
  history.record(session, { seq: 1, at: 10, fast: false }, row);
  expect((await usageReport(history, params)).totals.speed).toBeUndefined();
  const turn = { seq: 2, at: 11, fast: true };
  history.record(session, turn, row);
  const result = await usageReport(open(), params);
  const speed = {
    standardCostMicros: 1090000,
    fastCostMicros: 2180000,
    extraCostMicros: 1090000,
    partial: false,
  };
  expect(result.totals).toMatchObject({
    estimatedCostMicros: 3270000,
    speed,
    cacheSavingsMicros: 2280000,
  });
  expect(result.rows[0]?.speed).toEqual(speed);
  history.record(session, { seq: 3, at: 12, fast: true }, { ...row, model: "unknown" });
  history.record(
    session,
    { seq: 4, at: 13, fast: true },
    { ...row, model: "claude-opus-5-5", cost: 123 },
  );
  const mixed = await usageReport(history, params);
  expect(mixed.totals).toMatchObject({
    reportedCostMicros: 123,
    unpricedTokens: 340000,
    speed: { partial: true, fastCostMicros: 2180123, extraCostMicros: 2180000 },
  });
  expect(mixed.rows.find((r) => "model" in r && r.model === "unknown")).toMatchObject({
    priced: "unpriced",
    speed: { partial: true, extraCostMicros: null },
  });
  db.close();
});

test.each([
  { input: null, estimatedCostMicros: 5_000_000 },
  { input: 7, estimatedCostMicros: 7_000_000 },
  { input: 0, estimatedCostMicros: 0 },
])(
  "fast usage without a fast rate keeps the base estimate and an unknown premium (override $input)",
  async ({ input, estimatedCostMicros }) => {
    const { history, db } = setup();
    const agent = "codex";
    const model = "gpt-5.5";
    history.record(
      { ...session, agent },
      { seq: 1, at: 11, fast: true },
      { ...event, model, input: 1_000_000 },
    );
    const overrides = input === null ? [] : [{ ...rate, agent, model, input }];
    const report = await usageReport(history, params, overrides);
    const figures = {
      priced: "estimated",
      estimatedCostMicros,
      unpricedTokens: 0,
      speed: {
        standardCostMicros: 0,
        fastCostMicros: estimatedCostMicros,
        extraCostMicros: null,
        partial: true,
      },
    };
    expect(report.totals).toMatchObject(figures);
    expect(report.rows).toMatchObject([{ ...figures, agent, model }]);
    if (input === null) expect(report.rows[0]).not.toHaveProperty("customPrice");
    else expect(report.rows[0]).toHaveProperty("customPrice", true);
    db.close();
  },
);

test("two names share one rate until reset, including in mission summaries and trends", async () => {
  const { history, db, open } = setup();
  const prices = [
    { ...rate, input: 1 },
    { ...rate, model: "target", input: 2 },
  ];
  const aliases = [
    { agent: null, model: "M", countAs: "other" },
    { agent: "fake", model: "other", countAs: "target" },
  ];
  for (const [seq, model] of ["m", "TARGET"].entries())
    history.record(session, { seq, at: 11 }, { ...event, model, input: 840000 });
  for (const reader of [history, open()]) {
    const report = await usageReport(
      reader,
      { ...params, buckets: [10] },
      prices,
      1,
      undefined,
      aliases,
    );
    expect(report.rows).toMatchObject([
      {
        model: "target",
        input: 1680000,
        estimatedCostMicros: 3360000,
        customPrice: true,
        turns: 2,
      },
    ]);
    expect(report.trend?.[0]?.values).toEqual([[1680000, 3360000]]);
    expect(report.sessions).toBe(1);
    const mission = await missionUsageReport(
      reader,
      { sessions: [{ session: "s", part: null }], threads: [], aliases },
      prices,
    );
    expect(mission.coordinator.models).toMatchObject([
      { model: "target", tokens: { input: 1680000 } },
    ]);
    expect(mission.totals.estimatedCostMicros).toBe(3360000);
    expect((await usageReport(reader, params, prices)).rows).toMatchObject([
      { model: "m", estimatedCostMicros: 840000 },
      { model: "TARGET", estimatedCostMicros: 1680000 },
    ]);
  }
  db.close();
});

test("names on a single turn count once at the target and stay separate for other agents", async () => {
  const { history, db } = setup();
  for (const model of ["m", "n", "p"])
    history.record(session, { seq: 1, at: 11 }, { ...event, model });
  history.record({ ...session, id: "t", agent: "other" }, { seq: 2, at: 11 }, event);
  const aliases = [
    { agent: null, model: "m", countAs: "p" },
    { agent: "fake", model: "m", countAs: "n" },
  ];
  const report = await usageReport(history, params, [], 1, undefined, aliases);
  expect(report.rows).toMatchObject([
    { agent: "fake", model: "n", turns: 1, input: 2 },
    { agent: "fake", model: "p", turns: 1 },
    { agent: "other", model: "p", turns: 1 },
  ]);
  expect(report.totals.turns).toBe(2);
  db.close();
});

import { setImmediate } from "node:timers/promises";
import { expect, test } from "vite-plus/test";
import { usageReportResultSchema, type PriceRow } from "@whaleshark/protocol";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { UsageHistory } from "./history.ts";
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

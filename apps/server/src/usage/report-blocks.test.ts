import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { memoryDatabase, setupConnection, setupHandlers } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { UsageHistory } from "./history.ts";
import type { NativeUsage } from "./native-log.ts";
import { NativeHistory } from "./native.ts";
import { StoredUsage } from "./report-server.ts";
import { Block, Sums } from "./report-sums.ts";
import { revisedRows } from "./native-blocks.ts";
import { prices } from "./prices.ts";
import { usageReport } from "./report.ts";
import { rowReport } from "./test-row-report.ts";
import { savedPlaces, saveWork } from "./test-saved-work.ts";

const span = 900_000;
const range = { by: "model", since: 0, until: span * 6, offset: 0, scope: "all" } as const;
const session = { id: "s", agent: "pi", project: "p" };
const answer = {
  type: "usage",
  model: "test",
  input: 1,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: null,
  reasoning: null,
} as const;
let history: UsageHistory;
let db: ReturnType<typeof memoryDatabase>;
let native: NativeHistory;
let home: string;
const watched = new Map<NativeUsage, number>();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "reports-"));
  db = memoryDatabase();
  db.exec(`INSERT INTO projects(id,name,path) VALUES ('p','Folder','/folder');
    INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq)
    VALUES ('s','p','pi','Thread','done',1,1,1)`);
  history = new UsageHistory(db, new TestClock(), (error) => {
    throw error;
  });
  native = new NativeHistory(home, {}, undefined, (agent) => agent === "pi" || agent === "grok");
  history.native = native;
});

afterEach(() => {
  watched.clear();
  native.close();
  db.close();
  rmSync(home, { recursive: true, force: true });
});

function watch(row: NativeUsage) {
  const n = row.input;
  Object.defineProperty(row, "input", {
    get() {
      watched.set(row, (watched.get(row) ?? 0) + 1);
      return n;
    },
  });
  return row;
}

function example(at: number): NativeUsage {
  return {
    agent: "pi",
    model: "test",
    at,
    session: "outside",
    cwd: "/folder",
    input: 1,
    output: 0,
    read: 0,
    write: 0,
    cost: null,
  };
}

test("changing the question or a price visits only saved answers at split quarters", async () => {
  const rows = Array.from({ length: 24 }, (_, i) => watch(example((i * span) / 4)));
  native.snapshot = async () => ({ rows, scanning: false });
  await usageReport(history, range);
  expect(watched.size).toBe(rows.length);
  watched.clear();
  const rate = { agent: null, model: "test", input: 0.5, output: 1, cacheRead: 0, cacheWrite: 0 };
  const priced = await usageReport(history, { ...range, by: "session", buckets: [0, 2 * span] }, [
    rate,
  ]);
  expect(priced.totals.estimatedCostMicros).toBe(12);
  expect(watched.size).toBe(0);
  const edges = {
    ...range,
    since: span / 4,
    until: span * 5 + 1,
    buckets: [span / 4, span * 2, span * 3 + 1],
  };
  const sliced = await usageReport(history, edges);
  expect([...watched.keys()].map((row) => rows.indexOf(row))).toEqual([
    1, 2, 3, 12, 13, 14, 15, 20,
  ]);
  expect(sliced).toEqual(await rowReport(history, edges));
  watched.clear();
  await usageReport(history, { ...range, by: "project", project: "p" });
  expect(watched.size).toBe(0);
});

function traceReads() {
  const times: number[] = [];
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, "prepare").mockImplementation((sql, ...options) => {
    const query = prepare(sql, ...options);
    if (sql.startsWith("SELECT at,id,session_id")) {
      const all = query.all.bind(query);
      vi.spyOn(query, "all").mockImplementation((...args) => {
        const rows = all(...args);
        for (const row of rows) times.push(Number(row[0]));
        return rows;
      });
    }
    return query;
  });
  return times;
}

test("writing or settling a turn rereads just its quarter, even when the new event has another time", async () => {
  const times = traceReads();
  for (let i = 0; i < 6; i++) history.record(session, { seq: i, at: i * span }, answer);
  await usageReport(history, range);
  expect(times.splice(0)).toEqual([0, span, span * 2, span * 3, span * 4, span * 5]);
  await usageReport(history, { ...range, by: "project", buckets: [0, span * 2] });
  expect(times.splice(0)).toEqual([]);
  history.record(session, { seq: 3, at: span * 4 }, answer);
  expect((await usageReport(history, range)).totals.input).toBe(7);
  expect(times.splice(0)).toEqual([span * 3]);
  history.record(session, { seq: 20, at: null }, answer);
  expect((await usageReport(history, range)).totals.input).toBe(7);
  expect(times.splice(0)).toEqual([]);
  history.settle("s", span + 1);
  expect((await usageReport(history, range)).totals.input).toBe(8);
  expect(times.splice(0)).toEqual([span, span + 1]);
  db.prepare("UPDATE usage SET at=? WHERE turn_seq=20").run(span * 4 + 1);
  await usageReport(history, { ...range, by: "session" });
  expect(times.splice(0)).toEqual([span, span * 4, span * 4 + 1]);
  await usageReport(history, { ...range, buckets: [0, span * 4 + 1] });
  expect(times.splice(0)).toEqual([span * 4, span * 4 + 1]);
});

test("an append, correction and refusal reuse the other quarters and the other agent", async () => {
  const now = Date.now();
  const since = now - (now % span) - 6 * span;
  const question = { ...range, since, until: since + 6 * span };
  saveWork(home, since + 1, ["pi", "grok"]);
  const append = (at: number, id: string, input: number) =>
    appendFileSync(
      join(home, savedPlaces.pi),
      JSON.stringify({
        type: "message",
        id,
        timestamp: new Date(at).toISOString(),
        message: { role: "assistant", model: "foo", usage: { input } },
      }) + "\n",
    );
  append(since + span, "b", 3);
  await native.refresh();
  const original = native.rows.map(watch);
  await usageReport(history, question);
  expect(watched.size).toBe(3);
  watched.clear();
  append(since + span * 3, "c", 5);
  await native.refresh();
  const after = await usageReport(history, question);
  expect(watched.size).toBe(0);
  expect(after).toEqual(await rowReport(history, question));
  watched.clear();
  append(since + span * 3 + 1, "b", 11);
  await native.refresh();
  const corrected = await usageReport(history, question);
  expect(watched.has(original[0]!)).toBe(false);
  expect(corrected).toEqual(await rowReport(history, question));
  watched.clear();
  native.forget("grok");
  native.snapshot = async () => ({ rows: native.rows, scanning: false });
  expect((await usageReport(history, question)).rows).toMatchObject([{ agent: "pi" }]);
  expect(watched.size).toBe(0);
});

test("an answer changed to no while a report yields is respected before returning it", async () => {
  let rows = Array.from({ length: 10 }, (_, i) => example(i));
  native.snapshot = async () => ({ rows, scanning: false });
  const work = usageReport(history, range, [], 1);
  await setImmediate();
  rows = [];
  native.forget("pi");
  expect((await work).totals.turns).toBe(0);
});

test("a cached result is independent of its caller and follows a changing scan", async () => {
  const rows = [example(span)];
  let scanning = true;
  native.snapshot = async () => ({ rows, scanning });
  const first = await usageReport(history, range);
  expect(first.scanning).toBe(true);
  first.rows.length = 0;
  first.totals.turns = 99;
  expect(await usageReport(history, range)).toEqual(await rowReport(history, range));
  scanning = false;
  expect((await usageReport(history, range)).scanning).toBeUndefined();
});

test("very long folder names exhaust the block budget and fall back to the same figures", async () => {
  const cwd = "/" + "a".repeat(4095);
  const rows = Array.from({ length: 4100 }, (_, i) => ({ ...example(i), session: String(i), cwd }));
  native.snapshot = async () => ({ rows, scanning: false });
  const first = watch(rows[0]!);
  const query = { ...range, by: "session" as const, offset: 200 };
  expect(await usageReport(history, query)).toEqual(await rowReport(history, query));
  watched.clear();
  const other = await usageReport(history, range);
  expect(watched.get(first)).toBe(1);
  expect(other).toEqual(await rowReport(history, range));
});

test("a block too big for the remaining database budget streams its rows without caching part of a turn", async () => {
  const times = traceReads();
  const stored = new StoredUsage(db, 1024);
  history.record(session, { seq: 1, at: 1 }, answer);
  for (let i = 0; i < 7; i++)
    history.record(
      session,
      { seq: 2, at: span },
      { ...answer, model: "m" + i, cost: i % 2 ? null : i },
    );
  history.record(session, { seq: 3, at: 2 * span }, answer);
  const expected = await rowReport(history, range);
  for (let run = 0; run < 2; run++) {
    const sums = new Sums();
    await stored.read(
      range.since,
      range.until,
      undefined,
      (part) => sums.include(part, part.turns),
      2,
      async () => {},
      true,
    );
    expect(sums.figures(prices([])).result()).toEqual(expected.totals);
    expect(times.includes(1)).toBe(run === 0);
    expect(times.splice(0).filter((t) => t === span)).toHaveLength(7);
  }
});

test("a takeover that cuts a quarter only changes the matching history", async () => {
  const rows = [watch(example(1)), watch(example(span + 1)), watch(example(span + 4))];
  native.snapshot = async () => ({ rows, scanning: false });
  await usageReport(history, range);
  watched.clear();
  db.exec("UPDATE sessions SET agent_reference='unrelated' WHERE id='s'");
  history.takeOver("pi", "unrelated", span + 2);
  await usageReport(history, range);
  expect(watched.size).toBe(0);
  db.exec("UPDATE sessions SET agent_reference='outside' WHERE id='s'");
  history.takeOver("pi", "outside", span + 2);
  expect((await usageReport(history, range)).totals.turns).toBe(2);
  expect(watched.has(rows[0]!)).toBe(false);
  watched.clear();
  await usageReport(history, { ...range, by: "project" });
  expect(watched.size).toBe(0);
  history.takeOver("pi", "outside", span + 5);
  expect((await usageReport(history, range)).totals.turns).toBe(3);
});

test("interleaved requests reuse recent pages but a new row changes all affected answers", async () => {
  const times = traceReads();
  history.record(session, { seq: 1, at: 1 }, answer);
  const first = { ...range, since: 1 };
  const second = { ...first, by: "session" as const };
  await usageReport(history, first);
  await usageReport(history, second);
  times.length = 0;
  expect((await usageReport(history, first)).totals.turns).toBe(1);
  expect(times).toEqual([]);
  history.record(session, { seq: 2, at: 1 }, answer);
  for (const question of [first, second])
    expect((await usageReport(history, question)).totals.turns).toBe(2);
});

test("timeline and queue writes leave a session report warm while a rename changes its title", async () => {
  const times = traceReads();
  history.record(session, { seq: 1, at: 1 }, answer);
  const rows = [example(span)];
  native.snapshot = async () => ({ rows, scanning: false });
  const question = { ...range, by: "session" as const, project: "p", since: 1 };
  const first = await usageReport(history, question);
  expect(times.splice(0)).toEqual([1]);
  db.exec(`INSERT INTO timeline_items(session_id,seq,id,rev,open,body) VALUES ('s',2,'item',2,0,'{}');
    UPDATE sessions SET seq=2,last_activity=2,title=title,agent_reference=agent_reference WHERE id='s';
    INSERT INTO queue_entries(session_id,id,position,kind,text,at) VALUES ('s','q',0,'user','Later',2);
    UPDATE sessions SET queue_version=queue_version+1 WHERE id='s'`);
  expect(await usageReport(history, question)).toEqual(first);
  expect(times).toEqual([]);
  db.exec("UPDATE sessions SET title='Renamed' WHERE id='s'");
  expect((await usageReport(history, question)).rows[0]).toMatchObject({ title: "Renamed" });
  expect(times).toEqual([]);
});

test("starting an empty conversation reuses a report until the conversation owns agent history", async () => {
  const times = traceReads();
  history.record(session, { seq: 1, at: 1 }, answer);
  const rows = [example(span)];
  native.snapshot = async () => ({ rows, scanning: false });
  const question = { ...range, since: 1 };
  const first = await usageReport(history, question);
  expect(first.totals.turns).toBe(2);
  expect(times.splice(0)).toEqual([1]);

  db.exec(`INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq)
    VALUES ('new','p','pi','New','done',2,2,0)`);
  expect(await usageReport(history, question)).toEqual(first);
  expect(times).toEqual([]);
  db.exec("UPDATE sessions SET agent_reference='outside' WHERE id='new'");
  expect(await usageReport(history, question)).toEqual(first);
  expect(times).toEqual([]);

  history.takeOver("pi", "outside", span);
  expect((await usageReport(history, question)).totals.turns).toBe(1);
  db.exec("UPDATE sessions SET agent_reference=NULL WHERE id='new'");
  expect(await usageReport(history, question)).toEqual(first);
});

test("a removed conversation only claims agent history while its reference is present", async () => {
  const rows = [example(0), watch(example(1))];
  native.snapshot = async () => ({ rows, scanning: false });
  const question = { ...range, since: 1 };
  const first = await usageReport(history, question);
  expect(first.totals.turns).toBe(1);
  watched.clear();
  const save = db.prepare("INSERT OR REPLACE INTO removed_sessions VALUES ('old','pi',?,'Old')");
  save.run(null);
  expect(await usageReport(history, question)).toEqual(first);
  expect(watched.size).toBe(0);
  save.run("outside");
  expect((await usageReport(history, question)).totals.turns).toBe(0);
  save.run(null);
  expect(await usageReport(history, question)).toEqual(first);
});

test("reading the first 2,000 of 2,100 sessions again reuses all ten pages", async () => {
  const times = traceReads();
  history.record(session, { seq: 1, at: 1 }, answer);
  const rows = Array.from({ length: 2099 }, (_, i) => ({ ...example(i + 1), session: String(i) }));
  native.snapshot = async () => ({ rows, scanning: false });
  const question = { ...range, by: "session" as const, since: 1, buckets: [1, span] };
  async function read() {
    const pages = [];
    let offset = 0;
    for (let i = 0; i < 10; i++) {
      const page = await usageReport(history, { ...question, offset });
      expect(page.rows).toHaveLength(200);
      expect(page.next).toBe(offset + 200);
      expect(!!page.trend).toBe(offset === 0);
      pages.push(page);
      offset = page.next!;
    }
    return pages;
  }
  const first = await read();
  expect(times.splice(0)).toEqual([1]);
  const last = { ...question, offset: 2000 };
  const tail = await usageReport(history, last);
  expect(tail.rows).toHaveLength(100);
  expect(tail).toEqual(await rowReport(history, last));
  times.length = 0;
  expect(await read()).toEqual(first);
  expect(await usageReport(history, last)).toEqual(tail);
  expect(times).toEqual([]);
});

test("replacing a file with one corrected row keeps identical quarters even when all objects are new", async () => {
  let rows = [example(1), example(span), example(2 * span)];
  native.snapshot = async () => ({ rows, scanning: false });
  await usageReport(history, range);
  const previous = rows;
  rows = rows.map((row, i) => ({ ...row, input: i === 1 ? 20 : row.input }));
  revisedRows(previous, rows);
  const build = vi.spyOn(Block.prototype, "group");
  try {
    expect((await usageReport(history, range)).totals.input).toBe(22);
    expect(build.mock.calls.map(([at]) => at)).toEqual([span]);
  } finally {
    build.mockRestore();
  }
});

test("two connected clients see changed prices and consent on the same report", async () => {
  const at = Date.now() - 1000;
  history.record(session, { seq: 1, at }, answer);
  saveWork(home, at, ["grok"]);
  const stops: (() => void | Promise<void>)[] = [];
  const handlers = setupHandlers({
    db,
    home,
    dataDir: mkdtempSync(join(home, "data-")),
    environment: async () => ({}),
    onStop: (stop) => {
      stops.push(stop);
    },
  });
  const owner = setupConnection({ handlers });
  const other = setupConnection({ handlers });
  try {
    owner.hello();
    other.hello();
    const query = { since: at - 1, until: at + 1, by: "model", scope: "all" };
    other.request(1, "usage.report", query);
    expect(await other.reply(1)).toMatchObject({
      result: { totals: { input: 1, turns: 1, estimatedCostMicros: 0 } },
    });
    owner.request(1, "settings.update", {
      usageSources: { grok: true },
      changed: { usageSources: ["grok"] },
      priceOverrides: [
        { agent: "pi", model: "test", input: 3, output: 1, cacheRead: 0, cacheWrite: 0 },
      ],
    });
    expect((await owner.reply(1)).error).toBeUndefined();
    other.request(2, "usage.report", query);
    expect(await other.reply(2)).toMatchObject({
      result: { totals: { input: 9, turns: 2, estimatedCostMicros: 3 } },
    });
    owner.request(2, "settings.update", { usageSources: { grok: false }, priceOverrides: [] });
    expect((await owner.reply(2)).error).toBeUndefined();
    other.request(3, "usage.report", query);
    expect((await other.reply(3)).result).toEqual((await other.reply(1)).result);
  } finally {
    owner.connection.closed();
    other.connection.closed();
    for (const stop of stops) await stop();
  }
});

test("cached local and stored answers keep speed and original models when rules change", async () => {
  const model = "claude-opus-5-5";
  const rows = [watch({ ...example(12), fast: true, input: 840000 })];
  native.snapshot = async () => ({ rows, scanning: false });
  history.record(session, { seq: 1, at: 14 }, { ...answer, model, input: 840000 });
  expect((await usageReport(history, range)).rows).toHaveLength(2);
  watched.clear();
  const aliases = [{ agent: null, model: "test", countAs: model }];
  for (const input of [2, 3]) {
    const rates = [{ agent: null, model, input, output: 1, cacheRead: 1, cacheWrite: 1 }];
    const cached = await usageReport(history, range, rates, 1, undefined, aliases);
    expect(watched.size).toBe(0);
    expect(cached.rows).toMatchObject([
      {
        input: 1680000,
        estimatedCostMicros: 2520000 * input,
        speed: { fastCostMicros: 1680000 * input, extraCostMicros: 840000 * input },
      },
    ]);
    const direct = await usageReport(
      history,
      { ...range, since: 11, until: 15, buckets: [11, 13] },
      rates,
      1,
      undefined,
      aliases,
    );
    expect(direct.rows).toEqual(cached.rows);
    expect(direct.totals).toEqual(cached.totals);
    cached.totals.speed!.partial = true;
    cached.rows[0]!.speed!.extraCostMicros = null;
    const next = await usageReport(history, range, rates, 1, undefined, aliases);
    expect(next.totals).toEqual(direct.totals);
    expect(next.rows).toEqual(direct.rows);
    watched.clear();
  }
  expect((await usageReport(history, range)).rows).toHaveLength(2);
});

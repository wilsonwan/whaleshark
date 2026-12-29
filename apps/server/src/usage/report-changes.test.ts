import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { ParsedParams, PriceRow } from "@whaleshark/protocol";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { UsageHistory } from "./history.ts";
import { mergedRows } from "./native-blocks.ts";
import type { NativeUsage } from "./native-log.ts";
import { NativeHistory } from "./native.ts";
import { usageReport } from "./report.ts";
import { rowReport } from "./test-row-report.ts";

type Question = ParsedParams<"usage.report">;
const minute = 60_000;
const quarter = 15 * minute;
const day = 96 * quarter;
const start = Date.UTC(2026, 2, 27);
const full: Question = {
  since: start,
  until: start + 5 * day,
  by: "session",
  offset: 0,
  scope: "all",
};
const sessions = Array.from({ length: 12 }, (_, i) => ({
  id: "s" + i,
  project: "p" + (i % 4),
  agent: ["pi", "grok", "copilot"][i % 3]!,
}));
const event = {
  type: "usage",
  model: "m",
  input: 7,
  output: 4,
  cacheRead: 1,
  cacheWrite: 0,
  reasoning: null,
  cost: null,
} as const;
const price: PriceRow = {
  agent: null,
  model: "m",
  input: 0.27,
  output: 3.41,
  cacheRead: 0.01,
  cacheWrite: 2.03,
};
const answer: NativeUsage = {
  agent: "pi",
  session: "a",
  cwd: "/p0",
  at: start,
  model: "m",
  input: 7,
  output: 4,
  read: 1,
  write: 0,
  cost: null,
};
let history: UsageHistory;
let db: ReturnType<typeof memoryDatabase>;
let native: NativeHistory;
let rows: NativeUsage[];
let scanning: boolean;
let clock: TestClock;

beforeEach(() => {
  db = memoryDatabase();
  clock = new TestClock();
  clock.time = start + 5 * day;
  history = new UsageHistory(db, clock, (error) => {
    throw error;
  });
  native = new NativeHistory("/example", {});
  rows = [];
  scanning = false;
  native.snapshot = async () => ({ rows, scanning });
  history.native = native;
  for (let i = 0; i < 4; i++)
    db.prepare("INSERT INTO projects(id,name,path) VALUES (?,?,?)").run(
      "p" + i,
      "Folder " + i,
      "/p" + i,
    );
  for (const { id, project, agent } of sessions)
    db.prepare(`INSERT INTO sessions(id,project_id,agent,title,agent_reference,state,created,last_activity,seq)
      VALUES (?,?,?,?,?,'done',1,1,1)`).run(id, project, agent, "Thread " + id, "own-" + id);
});

afterEach(() => {
  history.stop();
  native.close();
  db.close();
});

async function compare(question: Question, rates: PriceRow[] = [price], step?: number) {
  const expected = await rowReport(history, question, rates);
  const actual = await usageReport(history, question, rates, step);
  expect(actual, JSON.stringify(question)).toEqual(expected);
}

test.each([1, 7, 24, 37, 58, 113, 148, 610, 673, 1003, 2039, 2776, 6280, 12898, 30720, 98761])(
  "reports agree across changes and local day boundaries for history %i",
  async (seed) => {
    let state = seed;
    const random = (n: number) => {
      state = (Math.imul(48271, state) + 1) >>> 0;
      return Math.floor((n * state) / 2 ** 32);
    };
    const choose = <T>(items: readonly T[]) => items[random(items.length)]!;
    const model = () => choose(["m", "M", "m", "other", "reported", null]);
    const number = () => (random(100) ? random(250) : Number.MAX_SAFE_INTEGER);
    const cost = () => choose([0, null, null, random(500)]);
    const at = () =>
      start + random(5) * day + random(8) * quarter + choose([0, 1, 15, 100, quarter - 1]);
    const saved = (): NativeUsage => ({
      agent: choose(sessions).agent,
      session: choose(["a", "b", "c", "own-s0", "own-s1", "own-s2"]),
      cwd: choose(["/p0", "/p1", "/p2", "/p3", "", "/with\nspace ", "/else/p0"]),
      at: at(),
      model: model(),
      input: number(),
      output: number(),
      read: number(),
      write: number(),
      cost: cost(),
    });
    function publish(answers: NativeUsage[]) {
      const ordered = answers.sort((a, b) => a.at - b.at);
      if (seed % 2) {
        rows = ordered;
      } else {
        const groups = ["grok", "pi", "copilot"].map((id) =>
          ordered.filter((row) => row.agent === id),
        );
        rows = groups.flat().sort((a, b) => a.at - b.at);
        mergedRows(rows, groups);
      }
    }
    publish(Array.from({ length: 250 }, saved));
    const add = (seq: number, time: number | null) => {
      const session = choose(sessions);
      for (let j = random(4); j >= 0; j--) {
        history.record(
          session,
          { seq, at: time },
          {
            ...event,
            model: model(),
            input: number(),
            output: number(),
            cacheRead: number(),
            cacheWrite: number(),
            cost: cost(),
          },
        );
      }
    };
    for (let i = 0; i < 95; i++) add(i, random(5) ? at() : null);
    await compare(full);
    const offsets = [-210, 0, 60, 330, 345, 525, 765];
    for (let i = 0; i < 36; i++) {
      const offset = choose(offsets);
      const midnight = start + (1 + random(3)) * day - offset * minute;
      const since = i % 3 === 0 ? start : midnight + choose([0, 0, 12345]);
      const until = since + day * 2 + choose([day, 0, quarter, 9045]);
      const boundary = since + day + choose([0, 0, -60, 60]) * minute;
      const buckets = choose([
        undefined,
        [since, boundary],
        [since, since + 1, since + quarter - 1, boundary, until - 1],
      ]);
      const question: Question = {
        since,
        until,
        buckets,
        offset: i % 13 === 1 ? 200 : 0,
        by: choose(["project", "model", "session"] as const),
        scope: random(4) ? "all" : "whaleshark",
        agent: random(3) ? undefined : choose(sessions).agent,
        project: random(3) ? undefined : choose(sessions).project,
      };
      const rates = i % 5 === 1 ? [] : [price, { ...price, agent: "pi", input: i + 0.01 }];
      scanning = i % 4 === 0;
      await compare(question, rates);
      switch (i % 9) {
        case 0:
          add(100 + i, at());
          break;
        case 1:
          history.settle(choose(sessions).id, at());
          break;
        case 2:
          publish([...rows.slice(1), saved()]);
          break;
        case 3:
          history.takeOver("copilot", "own-s2", at());
          break;
        case 4:
          db.prepare("UPDATE projects SET removed_at=? WHERE id='p0'").run(i % 2 ? null : start);
          break;
        case 5:
          db.prepare("UPDATE usage SET at=?,input=input/2 WHERE id=? AND input<1000").run(
            at(),
            1 + random(100),
          );
          break;
        case 6: {
          const refused = choose(sessions).agent;
          publish(rows.filter((row) => row.agent !== refused));
          break;
        }
        case 7:
          db.prepare("UPDATE sessions SET title=?,agent_reference=? WHERE id='s1'").run(
            "Renamed " + i,
            choose(["a", "b", null]),
          );
          break;
        case 8:
          publish([...rows, ...Array.from({ length: 10 }, saved)]);
          break;
      }
      await compare(question, rates);
    }
  },
);

test("turns shared by models count once for each selection, also across batches", async () => {
  const turn = { seq: 1, at: start };
  for (const [index, other] of [
    {},
    { agent: "grok" },
    { project: "p1" },
    { agent: "grok", project: "p1" },
  ].entries())
    history.record({ ...sessions[0]!, ...other }, turn, { ...event, model: "n" + index });
  history.record(sessions[0]!, { seq: 3, at: start }, event);
  history.record(sessions[0]!, turn, event);
  history.record(sessions[0]!, { seq: 2, at: start }, event);
  for (const by of ["model", "project", "session"] as const)
    for (const project of [undefined, "p0", "p1"])
      for (const agent of [undefined, "pi", "grok"])
        await compare({ ...full, by, project, agent }, [], 1);
});

test("a pending answer, a late correction, a different price and daily trimming leave no stale figures", async () => {
  const turn = { seq: 1, at: start };
  const s = sessions[0]!;
  history.record(s, turn, event);
  history.record(s, { seq: 2, at: null }, { ...event, model: "n" });
  history.record(s, { seq: 3, at: start + day }, { ...event, input: Number.MAX_SAFE_INTEGER });
  await compare(full);
  history.settle(s.id, start + 1);
  await compare(full);
  history.record(s, turn, { ...event, cost: 2 });
  await compare(full);
  history.record(s, turn, { ...event, cost: null });
  await compare(full, [{ ...price, cacheRead: 0, input: 0.123456 }]);
  history.start();
  clock.advance(396 * day);
  await compare(full);
  expect((await usageReport(history, full)).totals.turns).toBe(1);
});

test("takeover selects the last shutdown before the cut even outside the chosen dates", async () => {
  rows = [
    answer,
    ...[1, 2, quarter, quarter + 1, day, day + 1].map((delta) => ({
      ...answer,
      session: "own-s2",
      agent: "copilot",
      input: delta,
      at: start + delta,
    })),
  ];
  for (const until of [start + quarter, start + day, start + day + 1, full.until])
    await compare({ ...full, until });
  history.takeOver("copilot", "own-s2", start + quarter + 1);
  await compare({ ...full, until: start + quarter + 1 });
  await compare(full);
  history.takeOver("copilot", "own-s2", start + quarter);
  await compare(full);
  db.exec("INSERT INTO side_chat_copies VALUES ('pi','a')");
  await compare(full);
});

test("a report during a savepoint cannot keep rolled-back rows or names", async () => {
  const s = sessions[0]!;
  history.record(s, { seq: 1, at: start }, event);
  db.exec("SAVEPOINT work");
  await compare(full);
  history.record(s, { seq: 2, at: start }, event);
  db.exec("UPDATE sessions SET title='Inside' WHERE id='s0'");
  await compare(full);
  db.exec("ROLLBACK TO work; RELEASE work");
  await compare(full);
});

test("equal sizes cross pages in the original order, counting sessions across agents and keeping only the first 64 trend lines", async () => {
  for (let i = 0; i < 75; i++)
    history.record({ ...sessions[0]!, agent: "test" + i }, { seq: i, at: start + quarter }, event);
  rows = Array.from({ length: 401 }, (_, i) => ({
    ...answer,
    session: "a" + i,
    at: start + Math.floor(i / 2) * 1000,
    cwd: "/a/" + i,
  }));
  for (const by of ["model", "session", "project"] as const)
    for (const offset of [0, 200, 400])
      await compare({ ...full, by, offset, buckets: [start, start + quarter] });
});

test("a folder can disappear, return with a new id and change names without moving stored answers", async () => {
  history.record(sessions[0]!, { seq: 1, at: start }, event);
  rows = [answer];
  const project = { ...full, by: "project" as const };
  await compare(project);
  db.exec("UPDATE projects SET removed_at=1 WHERE id='p0'");
  await compare(project);
  db.exec("INSERT INTO projects(id,path,name) VALUES ('new','/p0','New')");
  await compare(project);
  await compare({ ...project, project: "p0" });
  await compare({ ...project, project: "new" });
  db.exec("UPDATE projects SET name='Renamed' WHERE id='new'");
  await compare(project);
});

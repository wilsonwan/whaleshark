import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { type DiagnosticsReport, methods, type PartTimes } from "@whaleshark/protocol";
import type { Attributes } from "../attributes.ts";
import { genAi } from "../genai.ts";
import type { OperationName } from "../operations.ts";
import { Record as Recorder } from "../record.ts";
import type { Span } from "../record.ts";
import { answer } from "./command.ts";

const uid = process.getuid!();
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const zone = "America/St_Johns";
const sessions = ["0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11", "1b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11"];
const shell = (kind: Attributes["whaleshark.command.kind"]): Attributes => ({
  [genAi.tool]: "shell",
  "whaleshark.command.kind": kind,
});

let dataDir: string;
let now: number;
let record: Recorder;

function open(version = "0.0.1") {
  record = new Recorder({ now: () => now, steady: () => now });
  record.gather({ "service.name": "whaleshark-server", "service.version": version });
  record.useFolder({ dataDir, uid, log: () => {} });
  record.keep(true);
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ws-report-"));
  now = Date.parse("2026-12-20T08:00:00Z");
  open();
});
afterEach(async () => {
  await record.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function work(operation: OperationName, attributes: Attributes, ms: number, ending?: Attributes) {
  const span = record.start(operation, attributes, { root: true });
  now += ms;
  span.end(ending);
}
const begin = (session: string, parent?: Span) =>
  record.start(
    "invoke_agent",
    { [genAi.agent]: "codex", [genAi.conversation]: session },
    parent ? { parent } : { root: true },
  );

async function report(): Promise<Record<"day" | "week" | "update", DiagnosticsReport>> {
  await record.flushed();
  const { code, out, err } = answer(["report", "--zone", zone, "--data-dir", dataDir], now);
  expect(err).toBeUndefined();
  expect(code).toBe(0);
  const all = JSON.parse(out!) as Record<string, unknown>;
  for (const one of Object.values(all))
    expect(methods["record.report"].result.parse(one)).toEqual(one);
  return all as never;
}
const total = (parts: PartTimes) => Object.values(parts).reduce((sum, ms) => sum + ms, 0);

test("the parts of the time add up to the turns, across tools at once, sleep and midnight", async () => {
  now = Date.parse("2026-12-20T03:20:00Z");
  const started = now;
  const turn = begin(sessions[0]!);
  now += 6000;
  turn.set({ "whaleshark.turn.first_output": 6 });
  const tests = record.start("execute_tool", shell("test"), { parent: turn });
  now += 5 * minute;
  const build = record.start("execute_tool", shell("build"), { parent: turn });
  now += 5 * minute;
  tests.end();
  now += 5 * minute;
  build.end();
  const wait = record.start(
    "wait_for_person",
    { "whaleshark.wait.kind": "approval" },
    { parent: turn },
  );
  now += 2 * hour;
  record.event("clock_gap", { "whaleshark.gap": 3600 });
  now += 10 * minute;
  wait.end();
  now += 4 * minute;
  turn.end({ "whaleshark.outcome": "done" });
  const helper = begin(sessions[1]!);
  now += minute;

  const { week } = await report();
  const awake = now - minute - started - hour;
  expect(week.turns).toEqual([
    {
      session: sessions[0],
      start: started,
      ms: awake,
      running: false,
      parts: {
        first: 6000,
        tests: 10 * minute,
        tools: 5 * minute,
        person: 70 * minute,
        agent: 4 * minute,
      },
      steps: [
        { part: "first", name: "Until the first word", ms: 6000, bars: [[0, 6000]] },
        { part: "tests", name: "Tests", ms: 10 * minute, bars: [[6000, 606_000]] },
        { part: "tools", name: "A build", ms: 5 * minute, bars: [[606_000, 906_000]] },
        { part: "person", name: "Waited for you", ms: 70 * minute, bars: [[906_000, 5_106_000]] },
        { part: "agent", name: "The agent itself", ms: 4 * minute, bars: [[5_106_000, awake]] },
      ],
    },
    expect.objectContaining({ session: sessions[1], running: true, ms: minute }),
  ]);
  helper.end();

  expect(week.columns.map(({ start }) => new Date(start).toISOString())).toEqual(
    [13, 14, 15, 16, 17, 18, 19, 20].slice(1).map((date) => `2026-12-${date}T03:30:00.000Z`),
  );
  const [saturday, sunday] = week.columns.slice(-2);
  expect(total(saturday!.parts)).toBe(10 * minute);
  expect(total(saturday!.parts) + total(sunday!.parts)).toBe(awake + minute);
});

test("the last 24 hours begin at an hour of the person's clock, also in a zone of half hours", async () => {
  now = Date.parse("2026-12-20T08:10:00Z");
  work("git", { "whaleshark.git.command": "push" }, 700);
  const { day: hours } = await report();
  expect(hours.columns).toHaveLength(24);
  expect(new Date(hours.columns.at(-1)!.start).toISOString()).toBe("2026-12-20T07:30:00.000Z");
  expect(hours.from).toBe(hours.columns[0]!.start);
});

test("a day on which the clock changed is one column", async () => {
  now = Date.parse("2026-11-03T12:00:00Z");
  work("git", { "whaleshark.git.command": "push" }, 700);
  const { week } = await report();
  const starts = week.columns.map(({ start }) => start);
  expect(starts.slice(1).map((start, index) => (start - starts[index]!) / hour)).toEqual([
    24, 24, 24, 24, 25, 24,
  ]);
});

test("the update range begins when the server rolls back", async () => {
  work("server_run", {}, minute);
  await record.close();
  open("0.0.2");
  work("server_run", {}, minute);
  await record.close();
  const rollback = now;
  open("0.0.1");
  work("server_run", {}, minute);
  expect((await report()).update.from).toBe(rollback);
});

test("what check finds is told in plain words, and nothing else is called slower", async () => {
  for (let index = 0; index < 12; index++) {
    work("start_session", {}, 1300);
    work("git", { "whaleshark.git.command": "push" }, 900);
  }
  await record.close();
  now += 7 * day - minute;
  open("0.0.2");
  const update = now;
  for (let index = 0; index < 6; index++) {
    work("start_session", {}, 3400);
    work("git", { "whaleshark.git.command": "push" }, 700, { "error.type": "timeout" });
    now += 1000;
  }
  const last = now - 1000;
  work("agent_process", { [genAi.agent]: "codex" }, 10, { "error.type": "usage_limit" });
  now += minute;

  const { update: since, week } = await report();
  expect(since.from).toBe(update);
  expect(since.compared).toBe(true);
  expect(since.findings).toEqual([
    {
      kind: "failed",
      title: "Git push failed 6 times",
      why: "new",
      count: 6,
      before: 0,
      first: update + 4100,
      last,
      cause: "It took too long",
      ask: expect.stringMatching(
        /Git push failed 6 times.*\n.* show [0-9a-f]{16}\n.* check --since 2026-/s,
      ) as unknown,
    },
    expect.objectContaining({
      kind: "slower",
      title: "Starting a session takes 2.6 times as long",
      now: 3400,
      before: 1300,
      since: update,
    }),
  ]);
  const checked = JSON.parse(
    answer(["check", "--since", "update", "--json", "--data-dir", dataDir], now).out!,
  ) as { failures: { why: string | null }[]; slower: unknown[] };
  expect(checked.failures.filter(({ why }) => why !== null)).toHaveLength(1);
  expect(checked.slower).toHaveLength(1);

  expect(week.things.map(({ key, slower }) => [key, slower?.times.toFixed(1)])).toEqual([
    ["start_session", "2.6"],
    ["git", undefined],
  ]);
  const [start] = week.things;
  expect(start).toMatchObject({ usual: 3400, count: 6, before: { usual: 1300 } });
  expect(start!.line.map((one) => one?.ms ?? null)).toEqual([
    null,
    null,
    null,
    null,
    null,
    null,
    3400,
  ]);
});

test("a young record says that there is too little to compare with", async () => {
  work("git", { "whaleshark.git.command": "push" }, 700);
  now += minute;
  const { week, update } = await report();
  expect([week.compared, update.compared]).toEqual([false, false]);
  expect(week.findings).toEqual([]);
  expect(week.things).toMatchObject([{ key: "git", usual: 700, count: 1 }]);
  expect(week.things[0]).not.toHaveProperty("before");
});

test("report takes a time zone that exists, and no times", () => {
  expect(answer(["report", "--zone", "Europe/Atlantis"]).err).toContain("--zone needs");
  expect(answer(["report", "--since", "3h"]).err).toContain("does not take --since");
});

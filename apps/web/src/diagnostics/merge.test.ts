import { expect, test } from "vite-plus/test";
import { lengthBin, type DiagnosticsReport, type Thing } from "@whaleshark/protocol";
import { isEmpty, merge, type Read } from "./merge";
import { totalOf } from "./parts";
import { sampleDiagnostics } from "./sample-report";

const now = new Date(2026, 2, 12, 14, 30).getTime();
const base = sampleDiagnostics("week", [], now);
const read = (name: string, change: Partial<DiagnosticsReport> = {}): Read => ({
  machine: name,
  name,
  report: { ...base, ...change },
});

function git(ms: number, count: number, change: Partial<Thing> = {}): Thing {
  return {
    key: "git",
    name: "Git",
    count,
    usual: ms,
    slow: ms,
    bins: [[lengthBin(ms), count]],
    line: base.columns.map(() => ({ ms, count })),
    before: { usual: ms, bins: [[lengthBin(ms), count]] },
    ...change,
  };
}

test("one computer keeps the numbers that it gave", () => {
  const { things } = merge([read("desk")]);
  expect(things.map(({ key, usual, slow }) => [key, usual, slow])).toEqual(
    base.things.map(({ key, usual, slow }) => [key, usual, slow]),
  );
  expect(things.find(({ key }) => key === "start_session")!.slower).toEqual({
    name: "Starting a session",
    times: 2.6,
    machine: undefined,
  });
});

test("the times of several computers count as often as they were measured", () => {
  const [thing] = merge([
    read("desk", { things: [git(100, 90)] }),
    read("shelf", { things: [git(800, 10)] }),
  ]).things;
  expect(thing!.usual).toBeGreaterThan(95);
  expect(thing!.usual).toBeLessThan(105);
  expect(thing!.slow).toBeGreaterThan(760);
  expect(thing!.slow).toBeLessThan(840);
  expect(thing!.line).toEqual(base.columns.map(() => 100));
});

test("a computer without a time before leaves nothing to compare the sum with", () => {
  const [thing] = merge([
    read("desk", { things: [git(100, 90)] }),
    read("shelf", { things: [git(800, 10, { before: undefined })] }),
  ]).things;
  expect(thing!.before).toBeUndefined();
});

test("the columns of several computers add up, also when one began later", () => {
  const both = merge([read("desk"), read("shelf", { columns: base.columns.slice(-2) })]).columns;
  expect(both).toHaveLength(7);
  both.forEach(({ parts }, index) =>
    expect(totalOf(parts)).toBe(totalOf(base.columns[index]!.parts) * (index >= 5 ? 2 : 1)),
  );
});

test("failures come before what got slower, and those of a server before all", () => {
  const [failed, slower] = base.findings;
  const { findings, young } = merge([
    read("desk", { findings: [slower!] }),
    read("shelf", {
      findings: [failed!, { ...failed!, why: "server", title: "The server crashed" } as never],
      compared: false,
    }),
  ]);
  expect(findings.map(({ name, finding }) => [name, finding.title])).toEqual([
    ["shelf", "The server crashed"],
    ["shelf", "Git push failed 6 times"],
    ["desk", "Starting a session takes 2.6 times as long"],
  ]);
  expect(young).toEqual(["shelf"]);
});

test("the longest turns of all computers are at most five, the longest first", () => {
  const turn = (ms: number) => ({
    session: `s${ms}`,
    start: now,
    ms,
    running: false,
    parts: {},
    steps: [],
  });
  const { turns } = merge([
    read("desk", { turns: [turn(9), turn(5), turn(1)] }),
    read("shelf", { turns: [turn(8), turn(7), turn(2)] }),
  ]);
  expect(turns.map(({ turn: { ms } }) => ms)).toEqual([9, 8, 7, 5, 2]);
});

test("a report without anything in it is empty", () => {
  const nothing = {
    findings: [],
    things: [],
    turns: [],
    columns: base.columns.map(({ start }) => ({ start, parts: {} })),
  };
  expect(isEmpty(merge([read("desk", nothing)]))).toBe(true);
  expect(isEmpty(merge([read("desk", nothing), read("shelf")]))).toBe(false);
});

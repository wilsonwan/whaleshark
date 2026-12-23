import { describe, expect, test } from "vite-plus/test";
import type { TimelineItem, Tool, ToolStatus } from "./model";
import { readerRows } from "./reader";
import { activityOf, failedSteps, groupWork, itemsOf, workWords, type WorkRow } from "./work";

let seq = 0;
const base = () => ({ id: `i${++seq}`, seq, rev: seq, time: seq * 1000 });
const step = (tool: Tool, status: ToolStatus = "done"): TimelineItem => ({
  ...base(),
  kind: "tool",
  tool,
  status,
  duration: null,
});
const run = (command: string, exitCode: number | null = 0, status?: ToolStatus) =>
  step({ kind: "command", command, output: null, exitCode }, status);
const read = (path: string, status?: ToolStatus) =>
  step({ kind: "read", path, lines: null }, status);
const edit = (path: string, status?: ToolStatus) =>
  step({ kind: "edit", changes: [{ change: "modified", path, binary: false, hunks: [] }] }, status);
const use = (name: string) =>
  step({ kind: "other", name, summary: null, input: null, output: null });
const search = (query: string, status?: ToolStatus) =>
  step({ kind: "search", query, path: null, results: 0, output: null }, status);
const thought = (text: string, streaming = false): TimelineItem => ({
  ...base(),
  kind: "thinking",
  text,
  streaming,
});
const said = (): TimelineItem => ({
  ...base(),
  kind: "agent",
  author: "Codex",
  model: null,
  text: "Text",
  streaming: false,
});
const rowsOf = (items: TimelineItem[]) => groupWork(readerRows(items, "Balanced", true));
const stepsOf = (...items: TimelineItem[]) => (rowsOf(items)[0] as WorkRow).steps;

test("the steps between two texts are one row", () => {
  const items = [said(), run("ls"), read("a.ts"), thought("Hm"), said(), edit("a.ts")];
  expect(rowsOf(items).map((row) => row.kind)).toEqual(["entry", "work", "entry", "work"]);
  expect((rowsOf(items)[1] as WorkRow).steps.flatMap(itemsOf)).toEqual(items.slice(1, 4));
});

describe("what the steps did", () => {
  const words = (...items: TimelineItem[]) => workWords(stepsOf(...items));

  test("is said in the order it was first done", () => {
    expect(words(run("a"), run("b"), edit("a.ts"), edit("a.ts"))).toBe(
      "Ran 2 commands, edited a file",
    );
    expect(words(read("a.ts"), read("b.ts"), search("x"), run("a"))).toBe(
      "Read 2 files, searched once, ran a command",
    );
    expect(words(use("Browser"), use("Browser"))).toBe("Used Browser");
    expect(words(use("Browser"), use("Mail"))).toBe("Used 2 tools");
    expect(words(thought("Hm"))).toBe("Thought");
  });

  test("does not claim what failed or was refused", () => {
    expect(words(edit("a.ts", "failed"), run("a", 2, "failed"))).toBe(
      "1 step failed, ran a command",
    );
    expect(words(run("a", null, "declined"), run("b", null, "cancelled"))).toBe(
      "1 step declined, 1 step cancelled",
    );
  });
});

describe("failed steps that matter", () => {
  const failed = (...items: TimelineItem[]) => failedSteps(stepsOf(...items)).flatMap(itemsOf);

  test("are those no later step made good", () => {
    const bad = run("pnpm test", 1);
    expect(failed(bad, edit("a.ts"))).toEqual([bad]);
    expect(failed(bad, edit("a.ts"), run("pnpm test"))).toEqual([]);
    expect(failed(bad, run("pnpm lint"))).toEqual([bad]);
    const badEdit = edit("a.ts", "failed");
    expect(failed(badEdit)).toEqual([badEdit]);
    expect(failed(badEdit, edit("a.ts"))).toEqual([]);
  });

  test("are not looks that found nothing", () => {
    expect(failed(read("gone.ts", "failed"), search("x", "failed"))).toEqual([]);
  });
});

test("the activity is the newest step that runs", () => {
  const first = run("pnpm build", null, "running");
  const next = read("src/deep/a.ts", "running");
  expect(activityOf(stepsOf(run("ls"), first))).toEqual({
    verb: "Running",
    subject: "pnpm build",
    others: 0,
    start: first.time,
  });
  expect(activityOf(stepsOf(first, next))).toMatchObject({
    verb: "Reading",
    subject: "a.ts",
    others: 1,
  });
  expect(activityOf(stepsOf(thought("", true)))).toMatchObject({ verb: "Thinking" });
  expect(activityOf(stepsOf(run("ls"), thought("Hm")))).toBeNull();
});

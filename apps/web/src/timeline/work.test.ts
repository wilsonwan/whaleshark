import { describe, expect, test } from "vite-plus/test";
import type { TimelineItem, Tool, ToolCall, ToolStatus } from "./model";
import { readerRows } from "./reader";
import { approvalChoices, type ApprovalSubject } from "../requests";
import { waitingSteps } from "./waiting";
import { activityOf, failedSteps, groupWork, itemsOf, workWords, type WorkRow } from "./work";

let seq = 0;
const base = () => ({ id: `i${++seq}`, seq, rev: seq, time: seq * 1000 });
const step = (tool: Tool, status: ToolStatus = "done"): ToolCall => ({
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
const use = (name: string, input: string | null = null, status?: ToolStatus) =>
  step({ kind: "other", name, summary: null, input, output: null }, status);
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

describe("a turn that the agent began itself", () => {
  const notice = { ...base(), kind: "notice", text: "Ended", startsTurn: true } as const;
  const shown = (items: TimelineItem[], mode: "Minimal" | "Balanced") =>
    readerRows(items, mode, false).map((row): unknown =>
      row.kind === "entry" ? row.item : row.kind,
    );

  test("keeps the preceding answer and both parts of its own reply in the shortest view", () => {
    const items = [said(), run("ls"), said(), notice, said(), run("pwd"), said(), said()];
    expect(shown(items, "Minimal")).toEqual([items[2], notice, items[6], items[7]]);
  });

  test("comes after the changes of the turn before it", () => {
    const items = [edit("a.ts"), said(), notice, said()];
    expect(shown(items, "Balanced")).toEqual(["files", items[1], "changes", notice, items[3]]);
  });
});

describe("what the steps did", () => {
  const words = (...items: TimelineItem[]) => workWords(stepsOf(...items)).words;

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

  test("counts what failed apart, and does not claim what failed or was refused", () => {
    const told = (...items: TimelineItem[]) => workWords(stepsOf(...items));
    expect(told(run("a"), run("b", 1), edit("a.ts"))).toEqual({
      words: "Ran 2 commands, edited a file",
      failed: "1 failed",
    });
    expect(told(edit("a.ts", "failed"), run("a", 2, "failed"))).toEqual({
      words: "Ran a command",
      failed: "2 failed",
    });
    expect(told(edit("a.ts", "failed"))).toEqual({ words: "", failed: "1 step failed" });
    expect(told(edit("a.ts", "failed"), edit("b.ts", "failed")).failed).toBe("2 steps failed");
    expect(told(run("a")).failed).toBe("");
    expect(words(run("a", null, "declined"), run("b", null, "cancelled"))).toBe(
      "1 step declined, 1 step cancelled",
    );
  });
});

describe("a step that waits for an answer", () => {
  const asks = (
    subject: ApprovalSubject,
    outcome: "open" | "cancelled" = "open",
  ): TimelineItem => ({
    ...base(),
    kind: "request",
    request: "r",
    details: {
      kind: "approval",
      title: "Run a tool",
      reason: null,
      subject,
      choices: approvalChoices([
        { id: "0", label: "Allow once", allows: true },
        { id: "1", label: "Deny", allows: false },
      ]),
    },
    outcome,
  });
  const command = (text: string) => ({ kind: "command", command: text }) as const;
  const words = (request: TimelineItem, ...items: TimelineItem[]) =>
    workWords(stepsOf(...items), waitingSteps([...items, request])).words;

  test("says what the agent wants to do, after what was done", () => {
    expect(words(asks(command("npm test")), run("npm test", null, "running"))).toBe(
      "Wants to run npm test",
    );
    expect(words(asks(command("ls")), read("a.ts"), edit("b.ts"), run("ls", null, "running"))).toBe(
      "Read a file, edited a file, wants to run ls",
    );
    const change = { change: "modified", path: "/x/b.ts", binary: false, hunks: [] } as const;
    expect(words(asks({ kind: "edit", changes: [change] }), edit("/x/b.ts", "running"))).toBe(
      "Wants to edit b.ts",
    );
  });

  test("a background approval leaves the foreground command running", () => {
    const request = { ...asks(command("make review")), background: true };
    for (const text of ["pnpm test", "make review"]) {
      expect(words(request, run(text, null, "running"))).toBe(`Running ${text}`);
    }
  });

  test("is the one the request is about", () => {
    const items = [run("a", null, "running"), run("b", null, "running"), read("c", "running")];
    expect([...waitingSteps([...items, asks(command("a"))])]).toEqual([items[0]!.id]);
    expect([...waitingSteps([...items, asks(command("other"))])]).toEqual([]);
    expect([...waitingSteps([items[0]!, asks(command("cd x && a"))])]).toEqual([items[0]!.id]);
    expect([...waitingSteps([...items, asks(command("a"), "cancelled")])]).toEqual([]);
  });

  test("is not what the agent does now, and a running step is not told as done", () => {
    const waits = run("a", null, "running");
    const waiting = waitingSteps([waits, asks(command("a"))]);
    expect(activityOf(stepsOf(waits), waiting)).toBeNull();
    expect(workWords(stepsOf(run("b", null, "running"))).words).toBe("Running b");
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

  test("stay visible when a different tool succeeds with the same input", () => {
    const bad = use("notes.save", '{"id":1}', "failed");
    expect(failed(bad, use("notes.load", '{"id":1}'))).toEqual([bad]);
  });

  test("stay visible when the same tool succeeds with different input", () => {
    const bad = use("notes.save", '{"id":1}', "failed");
    expect(failed(bad, use("notes.save", '{"id":2}'))).toEqual([bad]);
  });

  test("collapse when the same tool and input succeed with a different summary", () => {
    const tool = { kind: "other", name: "notes.save", input: '{"id":1}', output: null } as const;
    const bad = step({ ...tool, summary: "Save note" }, "failed");
    const retry = step({ ...tool, summary: "Retry saving note" });
    expect(failed(bad, retry)).toEqual([]);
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
  expect(activityOf(stepsOf({ ...first, waited: 5000 }))).toMatchObject({
    start: first.time + 5000,
  });
  expect(activityOf(stepsOf(first, next))).toMatchObject({
    verb: "Reading",
    subject: "a.ts",
    others: 1,
  });
  expect(activityOf(stepsOf(thought("", true)))).toEqual({
    verb: "Thinking",
    subject: "",
    others: 0,
  });
  expect(activityOf(stepsOf(run("ls"), thought("Hm")))).toBeNull();
});

import { subagentSchema } from "@whaleshark/protocol";
import { plainText } from "./clean-text.ts";
import { expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { ClaudeCodeTasks } from "./claude-code-tasks.ts";
import { TestClock } from "./test-sessions.ts";

function setup() {
  const clock = new TestClock();
  const events: AdapterEvent[] = [];
  const tasks = new ClaudeCodeTasks((event) => events.push(event), plainText, clock);
  const send = (subtype: string, fields: Record<string, unknown> = {}, inTurn = true) =>
    tasks.message({ task_id: "test-task", subtype, ...fields }, inTurn, false);
  const start = (fields: Record<string, unknown> = {}, inTurn = true) =>
    send("task_started", { task_type: "local_agent", description: "Check", ...fields }, inTurn);
  const progress = (tokens: number, fields: Record<string, unknown> = {}) =>
    send("task_progress", { usage: { total_tokens: tokens, tool_uses: 1 }, ...fields });
  const notify = (status: string, fields: Record<string, unknown> = {}) =>
    send("task_notification", { status, summary: "Report", ...fields });
  const contents = () =>
    events.flatMap((event) =>
      event.type === "item-added" || event.type === "item-changed" ? [event.content] : [],
    );
  return { tasks, clock, events, send, start, progress, notify, contents };
}

test("progress is independent per run, throttled at exactly two seconds and flushed at the end", () => {
  const { start, progress, clock, contents, notify } = setup();
  start();
  progress(1);
  clock.advance(500);
  progress(2);
  progress(3);
  clock.advance(1499);
  expect(contents()).toMatchObject([{ progress: null }, { progress: { tokens: 1 } }]);
  start({ task_id: "other" });
  progress(8, { task_id: "other" });
  expect(contents().at(-1)).toMatchObject({ progress: { tokens: 8 } });
  clock.advance(1);
  expect(contents().at(-1)).toMatchObject({ progress: { tokens: 3 } });
  progress(4);
  progress(5);
  notify("completed", { duration_ms: 999 });
  expect(contents().at(-1)).toMatchObject({
    progress: { tokens: 5 },
    duration: 2000,
    status: "done",
  });
  progress(6);
  notify("failed");
  clock.advance(2000);
  expect(contents()).toHaveLength(6);
});

test("task, tool and run ids are never truncated, non-agents and malformed figures are ignored", () => {
  const { start, send, progress, notify, contents } = setup();
  const id = "🐋".repeat(128);
  for (const field of ["task_id", "tool_use_id", "run_id"]) {
    for (const bad of ["", id + "x", null, 42]) start({ [field]: bad });
  }
  for (const task_type of ["local_bash", "local_workflow", undefined]) start({ task_type });
  start({ task_type: "local_bash", subagent_type: "review" });
  start({ description: 3 });
  progress(2);
  notify("completed");
  expect(contents()).toEqual([]);
  const ids = { task_id: id, tool_use_id: id, run_id: id };
  start(ids);
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    progress(value, ids);
    progress(1, { ...ids, usage: { total_tokens: 1, tool_uses: value } });
  }
  for (const status of [undefined, "pending", "running", "paused", "unknown"])
    send("task_updated", { ...ids, patch: { status } });
  send("task_updated", { ...ids, patch: null });
  notify("unknown", ids);
  expect(contents()).toHaveLength(1);
  progress(Number.MAX_SAFE_INTEGER, ids);
  expect(contents().at(-1)).toMatchObject({ progress: { tokens: Number.MAX_SAFE_INTEGER } });
});

test("bounded labels, progress, failure and report retain code points and final counts", () => {
  const { start, send, notify, progress, contents } = setup();
  const long = "🐋".repeat(16001);
  const cut = (max: number) => "🐋".repeat(max - 1) + "…";
  start({ task_type: undefined, subagent_type: long, description: long, spawn_depth: 17 });
  progress(1, { last_tool_name: long, summary: long });
  send("task_updated", { patch: { status: "failed", error: long } });
  send("task_updated", { patch: { status: "completed" } });
  notify("completed", { summary: long, usage: { total_tokens: 0, tool_uses: 4, duration_ms: 37 } });
  expect(contents()).toHaveLength(4);
  expect(contents().at(-1)).toEqual({
    kind: "subagent",
    name: cut(100),
    description: cut(1000),
    depth: 16,
    status: "failed",
    error: cut(1000),
    duration: 37,
    result: cut(16000),
    resultCut: true,
    progress: { tokens: 0, toolUses: 4, lastTool: cut(200), summary: cut(400) },
  });
});

test("a background run survives a turn and only a later run id can replace it", async () => {
  const { tasks, start, send, notify, progress, contents, events } = setup();
  start({ run_id: "a" });
  send("task_updated", { patch: { is_backgrounded: true } });
  tasks.endTurn(false);
  expect(contents().map((item) => item.kind === "subagent" && item.awaited)).toEqual([
    true,
    undefined,
  ]);
  notify("completed", { run_id: "a" });
  start({ run_id: "b", is_backgrounded: true }, false);
  expect(events.at(-1)).toMatchObject({
    type: "item-changed",
    key: "subagent/1",
    content: { status: "running" },
  });
  for (const run_id of [undefined, "a", "b"]) start({ run_id });
  progress(3);
  notify("completed", { run_id: "a" });
  notify("failed");
  expect(contents()).toHaveLength(4);
  progress(4, { run_id: "b" });
  notify("failed", { run_id: "b" });
  expect(contents().at(-1)).toMatchObject({
    status: "failed",
    error: "Report",
    progress: { tokens: 4 },
  });
  start({ run_id: "c" });
  expect(events.at(-1)).toMatchObject({ type: "item-added", key: "subagent/2" });
  expect(await tasks.stop("subagent/1", async () => {})).toMatchObject({ outcome: "failed" });
});

test("64 running tasks survive across turns, a finished entry makes space and omissions have one count", () => {
  const { tasks, start, notify, contents } = setup();
  for (let i = 0; i < 70; i++) start({ task_id: String(i), is_backgrounded: true });
  tasks.endTurn(false);
  expect(contents()).toHaveLength(65);
  expect(contents().at(-1)).toMatchObject({ kind: "notice", text: "6 subagents were omitted." });
  start();
  notify("completed", { task_id: "63" });
  start({ task_id: "next" });
  tasks.endTurn(false);
  expect(contents().slice(-4)).toMatchObject([
    { status: "done" },
    { status: "running" },
    { status: "stopped" },
    { text: "1 subagent was omitted." },
  ]);
});

test("the per-turn limit holds even for ended runs and excess calls keep their outcomes", () => {
  const { tasks, start, notify, contents } = setup();
  for (let i = 0; i < 65; i++) {
    start({ task_id: String(i) });
    notify("completed", { task_id: String(i) });
  }
  const shown: string[] = [];
  for (let i = 0; i < 65; i++) {
    const id = String(i);
    expect(tasks.hold(id, () => shown.push(id))).toBe(i < 64);
    tasks.toolResult(id, "ok", false, () => shown.push(id + " done"));
  }
  expect(shown).toEqual(["64 done"]);
  tasks.endTurn(false);
  expect(shown).toHaveLength(129);
  expect(contents().at(-1)).toMatchObject({ text: "1 subagent was omitted." });
  expect(tasks.hold("new", () => {})).toBe(true);
});

test("a held failed call pairs even after its result and supplies the failure", () => {
  const { tasks, start, contents } = setup();
  const shown: string[] = [];
  tasks.hold("a", () => shown.push("call"));
  tasks.toolResult("a", "failure", true, () => shown.push("result"));
  start({ tool_use_id: "a" });
  tasks.endTurn(false);
  expect(shown).toEqual([]);
  expect(contents().at(-1)).toMatchObject({
    status: "failed",
    error: "failure",
    result: "failure",
  });
});

test.each([
  "reply",
  "notification",
  "refusal",
  "different end",
  "exit",
  "missing reply",
  "missing notification",
])("stop race with %s first", async (first) => {
  const { tasks, start, send, notify, clock, contents } = setup();
  start();
  let answer!: () => void;
  let refuse!: () => void;
  const request = new Promise<void>((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  const stop = tasks.stop("subagent/1", (id) => {
    expect(id).toBe("test-task");
    return request;
  });
  let ended = false;
  void stop.then(() => {
    ended = true;
  });
  if (first === "reply" || first === "missing notification") answer();
  if (first === "notification" || first === "missing reply") notify("stopped");
  send("task_updated", { patch: { status: "killed" }, task_id: "unknown" });
  clock.advance(9999);
  await Promise.resolve();
  expect(ended).toBe(false);
  if (first === "reply") {
    send("task_updated", { patch: { status: "killed" } });
    expect(contents().at(-1)).toMatchObject({ status: "stopped" });
    notify("stopped");
  } else if (first === "notification") answer();
  else if (first === "different end") notify("completed");
  else if (first === "refusal") refuse();
  else if (first === "exit") tasks.close();
  else clock.advance(1);
  expect((await stop).outcome).toBe(
    first === "reply" || first === "notification" ? "stopped" : "failed",
  );
  if (first === "different end") expect(contents().at(-1)).toMatchObject({ status: "done" });
});

test("only a distinct current tool can identify a reused task without its run", () => {
  const { start, notify, tasks, contents } = setup();
  start({ run_id: "a", tool_use_id: "shared" });
  notify("completed", { run_id: "a" });
  start({ run_id: "b", tool_use_id: "shared" });
  notify("failed", { tool_use_id: "shared" });
  notify("failed", { run_id: "b", tool_use_id: "other" });
  tasks.toolResult("other", "Wrong report", false, () => {});
  expect(contents()).toHaveLength(3);
  tasks.endTurn(false);
  expect(contents().at(-1)).toMatchObject({ status: "stopped", result: null });
});

test("a task paired on an update keeps its own result and drops controls from each text", () => {
  const { start, send, tasks, contents } = setup();
  start({ description: "Find\rbugs", subagent_type: "Review\ner" });
  send("task_updated", {
    tool_use_id: "later",
    patch: { status: "failed", error: "No\u007ffile" },
  });
  tasks.toolResult("later", "The\tresult", true, () => {});
  tasks.endTurn(false);
  expect(contents().at(-1)).toMatchObject({
    description: "Find bugs",
    name: "Review er",
    error: "No file",
    result: "The result",
  });
});

test("task notices and reports omit identifiers even when repeated in different fields", () => {
  const { start, send, progress, notify, contents } = setup();
  const output_file = "/work/tmp/out.txt";
  start({ description: "Review test-task", subagent_type: "test-task" });
  progress(1, { summary: "test-task at " + output_file, output_file, last_tool_name: "test-task" });
  send("task_updated", { patch: { status: "failed", error: "test-task failed" } });
  notify("failed", { summary: output_file + " test-task " + output_file, output_file });
  expect(JSON.stringify(contents())).not.toMatch(/test-task|out\.txt/);
  expect(contents().at(-1)).toMatchObject({
    status: "failed",
    error: "The subagent failed",
    result: "… … …",
  });
});

test("an idle resume identifies its tool without holding a call for the next turn", () => {
  const { tasks, start, send, contents } = setup();
  start({ run_id: "a" });
  tasks.endTurn(false);
  start({ run_id: "b", tool_use_id: "idle" }, false);
  send("task_notification", { tool_use_id: "idle", status: "completed", summary: "Done" }, false);
  expect(contents().at(-1)).toMatchObject({ status: "done", result: "Done" });
  let shown = false;
  tasks.hold("idle", () => {
    shown = true;
  });
  tasks.endTurn(false);
  expect(shown).toBe(true);
});

test("background steps pair by call through the end of the turn, trim in start order and reset on resume", () => {
  const { tasks, start, contents, notify } = setup();
  const tool = "delegate";
  const file = "/work/private/report";
  tasks.hold(tool, () => {}, "Check test-task and " + file);
  const read = (id: string, path = id + ".txt") =>
    tasks.nested(
      tool,
      [{ type: "tool_use", name: "Read", id: "call-" + id, input: { file_path: path } }],
      true,
    );
  read("early");
  start({ tool_use_id: tool, run_id: "first", is_backgrounded: true, output_file: file });
  tasks.endTurn(false);
  for (let i = 0; i < 64; i++) read(String(i));
  tasks.nested(tool, [{ type: "tool_result", tool_use_id: "call-63", content: "private" }], false);
  tasks.nested(tool, [{ type: "tool_result", tool_use_id: "call-62", is_error: true }], false);
  notify("completed", { run_id: "first", summary: "**Full** report" });
  const last = subagentSchema.parse(contents().at(-1));
  expect(last.task).toBe("Check … and …");
  expect(last.stepsCut).toBe(true);
  expect(last.steps).toHaveLength(64);
  expect(last.steps?.[0]).toEqual({ label: "Read 0.txt", status: "stopped" });
  expect(last.steps?.slice(-2)).toEqual([
    { label: "Read 62.txt", status: "failed" },
    { label: "Read 63.txt", status: "done" },
  ]);
  expect(last.result).toBe("**Full** report");
  start({ tool_use_id: "next", run_id: "second", is_backgrounded: true }, false);
  read("late");
  expect(contents().at(-1)).not.toHaveProperty("steps");
  expect(JSON.stringify(contents())).not.toMatch(/private|call-63|test-task/);
  tasks.close();
});

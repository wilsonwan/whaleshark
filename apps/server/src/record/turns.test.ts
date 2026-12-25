import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "../adapter.ts";
import { gitRunner } from "../git-run.ts";
import { systemSessionClock } from "../timeline.ts";
import { runMigrations } from "../migrate.ts";
import { migrations } from "../migrations.ts";
import { hubChanged } from "./hub.ts";
import { recordHandlers } from "./handlers.ts";
import * as reader from "./reader.ts";
import { RecordReceiver } from "./receiver.ts";
import { record } from "./index.ts";
import { MeasuredDatabase } from "./statements.ts";
import { readEvents, readSpans, recordText } from "./test-reading.ts";
import { toolOf, TurnRecord } from "./turns.ts";

const session = "0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11";
const project = "1b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11";
let dataDir: string;
const folder = () => join(dataDir, "record");

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ws-turns-"));
  record.gather({});
  record.useFolder({ dataDir, uid: process.getuid!(), log: () => {} });
  record.keep(true);
});
afterEach(async () => {
  await record.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const begin = () =>
  new TurnRecord({
    session,
    project,
    parentSession: null,
    agent: "fake",
    model: "our-zebrafish",
    cause: "message",
  });

const usage = { input: 10, output: 5, cacheRead: 100, cacheWrite: 20, reasoning: 3, cost: null };

function tool(
  turn: TurnRecord,
  type: "item-added" | "item-changed",
  key: string,
  content: Record<string, unknown>,
) {
  turn.item({ type, key, content } as unknown as Extract<
    AdapterEvent,
    { type: "item-added" | "item-changed" }
  >);
}

test("waiting for a person is apart from working, and two questions at once count once", async () => {
  const turn = begin();
  const shell = { kind: "tool", tool: { kind: "command", command: "pnpm test zebrafish" } };
  tool(turn, "item-added", "a", { ...shell, status: "running" });
  turn.asks("one", "approval");
  turn.asks("two", "approval");
  await delay(60);
  turn.answered("one", "answered");
  turn.answered("two", "declined" as never);
  tool(turn, "item-changed", "a", { ...shell, status: "done" });
  tool(turn, "item-changed", "a", { ...shell, status: "done" });
  tool(turn, "item-added", "b", { kind: "subagent", status: "running" });
  turn.used({ type: "usage", model: "our-zebrafish", more: true, ...usage });
  turn.used({ type: "usage", model: "our-zebrafish", ...usage });
  turn.end("failed", "agent_exited");
  turn.end("done");
  await record.close();

  const spans = readSpans(folder());
  const turns = spans.filter(({ name }) => name === "invoke_agent fake");
  expect(turns).toHaveLength(1);
  const { attributes, span } = turns[0]!;
  expect(attributes).toMatchObject({
    "gen_ai.request.model": "other-1",
    "gen_ai.usage.input_tokens": 260,
    "gen_ai.usage.output_tokens": 10,
    "gen_ai.usage.cache_read.input_tokens": 200,
    "gen_ai.usage.cache_write.input_tokens": 40,
    "gen_ai.usage.reasoning.output_tokens": 6,
    "whaleshark.turn.tools": 2,
    "whaleshark.outcome": "failed",
    "error.type": "agent_exited",
  });
  const waited = attributes["whaleshark.waited"] as number;
  expect(waited).toBeGreaterThan(0.05);
  expect(waited).toBeLessThan(0.11);
  expect(attributes["whaleshark.turn.first_output"]).toBeLessThan(0.05);
  expect(
    spans
      .filter(({ parent }) => parent === span)
      .map(({ name }) => name)
      .sort(),
  ).toEqual([
    "execute_tool shell",
    "execute_tool subagent",
    "wait_for_person approval",
    "wait_for_person approval",
  ]);
  expect(spans.find(({ name }) => name === "execute_tool shell")!.attributes).toMatchObject({
    "whaleshark.command.kind": "test",
    "whaleshark.outcome": "done",
    "whaleshark.waited": expect.closeTo(waited, 1),
  });
  expect(recordText(folder())).not.toContain("zebrafish");
});

test("what an agent says it used after its turn is told beside the turn", async () => {
  const turn = begin();
  turn.end("done");
  turn.used({ type: "usage", model: "claude-opus-5-6", late: true, ...usage });
  await record.close();
  const [span] = readSpans(folder());
  expect(readEvents(folder()).find(({ name }) => name === "turn_usage")).toMatchObject({
    span: span!.span,
    attributes: { "gen_ai.usage.input_tokens": 130 },
  });
});

test("a slow step is part of its turn", async () => {
  const turn = begin();
  await turn.step("open_agent", () => delay(20));
  turn.end("done");
  await record.close();
  const [step, whole] = readSpans(folder());
  expect(step).toMatchObject({ name: "step open_agent", parent: whole!.span });
});

test.each([
  [{ kind: "tool", tool: { kind: "command", command: "git log zebrafish" } }, "shell"],
  [{ kind: "tool", tool: { kind: "edit", path: "/zebrafish" } }, "edit"],
  [{ kind: "tool", tool: { kind: "read", path: "/zebrafish" } }, "read"],
  [{ kind: "tool", tool: { kind: "other", name: "mcp__zebrafish__find" } }, "mcp"],
  [{ kind: "tool", tool: { kind: "other", name: "zebrafish" } }, "other"],
  [{ kind: "tool", tool: { kind: "zebrafish" } }, "other"],
  [{ kind: "tool" }, "other"],
  [{ kind: "subagent" }, "subagent"],
  [{ kind: "compaction" }, "compact"],
  [{ kind: "agent", text: "zebrafish" }, undefined],
])("the item %j is a tool of the kind %s", (content, kind) => {
  expect(toolOf(content)?.kind).toBe(kind);
});

test("a statement is recorded by its kind and table, never by its text", async () => {
  const db = new MeasuredDatabase(":memory:");
  runMigrations({ db, path: "", pending: migrations, from: 0, backupNote: "" });
  db.prepare("SELECT 'zebrafish' FROM sessions").all();
  expect(() => db.exec("INSERT INTO settings (zebrafish) VALUES (1)")).toThrow("zebrafish");
  expect(() => db.prepare("INSERT INTO settings (name) VALUES (?)").run("zebrafish")).toThrow();
  await record.close();
  const failed = readSpans(folder()).filter((span) => span.failed);
  expect(failed.map(({ name, attributes }) => [name, attributes])).toEqual(
    Array(2).fill([
      "database INSERT",
      {
        "db.operation.name": "INSERT",
        "db.collection.name": "settings",
        "error.type": "sqlite_error",
      },
    ]),
  );
  expect(recordText(folder())).not.toContain("zebrafish");
});

test("the hub is recorded by what it does and how that stands", async () => {
  hubChanged("reach", "open");
  hubChanged("notices", "unreachable");
  await record.close();
  expect(readEvents(folder())).toMatchObject([
    { attributes: { "whaleshark.hub.line": "reach", "whaleshark.hub.state": "open" } },
    { attributes: { "whaleshark.hub.line": "notices", "error.type": "hub_failed" } },
  ]);
});

test("Git that was called off did not fail", async () => {
  const run = gitRunner({
    environment: async () => ({ PATH: process.env.PATH! }),
    clock: systemSessionClock,
  });
  const command = {
    cwd: dataDir,
    args: ["cat-file", "--batch"],
    startedAt: systemSessionClock.now(),
    timeLimitMs: 10_000,
    maxStdout: 100,
    overflow: "fail",
  } as const;
  const stop = new AbortController();
  const running = run({ ...command, signal: stop.signal });
  stop.abort(new Error("zebrafish"));
  await expect(running).rejects.toThrow("zebrafish");
  await expect(run({ ...command, signal: stop.signal })).rejects.toThrow("zebrafish");
  await record.close();
  expect(readSpans(folder()).filter((span) => span.failed)).toEqual([]);
});

test("a deleted turn still runs without recording later steps, tools, waits or usage", async () => {
  const turn = begin();
  record.keep(false);
  await record.flushed();
  record.keep(true);
  expect(
    await turn.step("open_agent", async () => {
      await delay(20);
      return 42;
    }),
  ).toBe(42);
  tool(turn, "item-added", "a", { kind: "subagent", status: "done" });
  turn.asks("one", "approval");
  turn.end("done");
  turn.used({ type: "usage", model: null, ...usage });
  await record.flushed();
  expect(recordText(folder())).not.toContain(session);
});

test("deleting the record while it is being exported discards the answer", async () => {
  const receiver = new RecordReceiver({
    record,
    dataDir,
    log: () => {},
    clock: systemSessionClock,
  });
  const handlers = recordHandlers(dataDir, receiver);
  const read = vi.spyOn(reader, "askRecord").mockImplementationOnce(async () => {
    record.keep(false);
    await record.flushed();
    record.keep(true);
    return { text: "deleted" };
  });
  try {
    await expect(handlers["record.export"]({ hours: 24 }, {} as never)).rejects.toMatchObject({
      code: "not_found",
    });
  } finally {
    read.mockRestore();
  }
});

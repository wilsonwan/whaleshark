import { expect, test, vi } from "vite-plus/test";
import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { readOutcome } from "../desktop/server";
import { deferred } from "../test/agents";
import { connectedState, fakeServer, result as reply } from "../test/server";
import { toolItem } from "../test/timeline";
import { session, T0 } from "../test/sessions";
import { openFeed } from "../timeline/feed";
import { createMockSource } from "./mock";
import { appFailures } from "./project-actions";
import { sampleSet } from "./sample";
import { timelineItem } from "./server-items";
import { createServerSource } from "./server-source";

const method = "sessions.stopSubagent";
const runs = itemExamples
  .map((item) => timelineItemSchema.parse(item))
  .filter((item) => item.kind === "subagent");
const running = runs.find((item) => item.status === "running")!;

function connected() {
  const fake = fakeServer();
  const source = createServerSource(fake.server);
  fake.setState(connectedState(1));
  fake.requests.length = 0;
  return { fake, source };
}

test("an unfamiliar or out-of-bounds run keeps only its timeline position", () => {
  const { id, seq, rev, time } = running;
  const progress = { toolUses: 0, tokens: 0, lastTool: null, summary: null };
  const item = { ...running, status: "failed", error: "", duration: 0, progress };
  const read = (fields: object) => timelineItem(timelineItemSchema.parse({ ...item, ...fields }));
  expect(read({})).toEqual(item);
  const long = (limit: number) => "🐋".repeat(limit + 1);
  for (const fields of [
    { kind: "future-subagent" },
    { status: "paused" },
    { name: long(100) },
    { description: long(1000) },
    { result: long(16000) },
    { error: long(1000) },
    { progress: { ...progress, lastTool: long(200) } },
    { progress: { ...progress, summary: long(400) } },
    { depth: 0 },
    { depth: 17 },
    { depth: 1.5 },
    ...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1].flatMap((value) => [
      { duration: value },
      { progress: { ...progress, tokens: value } },
      { progress: { ...progress, toolUses: value } },
    ]),
  ])
    expect(read(fields)).toEqual({ id, seq, rev, time, kind: "unknown" });
});

test("Stop sends only the two opaque ids, including at their code point limits", async () => {
  const { fake, source } = connected();
  const id = "🐋".repeat(200);
  const item = "🐟".repeat(100);
  const mock = createMockSource({
    projects: [],
    sessions: [session(id)],
    timelines: { [id]: [{ ...running, id: item }] },
  });
  for (const target of [source, mock]) {
    for (const [s, i] of [
      ["", item],
      [id, ""],
      [id + "x", item],
      [id, item + "x"],
    ] as const) {
      const invalid = target.stopSubagent(s, i);
      expect(fake.requests).toHaveLength(0);
      expect(await invalid).toMatchObject({
        ok: false,
        failure: { code: "invalid_params" },
      });
    }
  }
  expect(fake.requests).toHaveLength(0);
  expect(await mock.stopSubagent(id, item)).toEqual({ ok: true, value: undefined });
  const result = source.stopSubagent(id, item);
  expect(fake.requests).toMatchObject([{ method, params: { session: id, item } }]);
  expect(fake.requests[0]!.params).toStrictEqual({ session: id, item });
  fake.replyTo(method, { outcome: "result", connection: 1, result: {} });
  expect(await result).toEqual({ ok: true, value: undefined });
});

test.each([
  "not_found",
  "unsupported",
  "invalid_params",
  "session_busy",
  "timed_out",
  "agent_unavailable",
])("Stop keeps the %s refusal and the bounded bridge message", async (code) => {
  const { fake, source } = connected();
  const result = source.stopSubagent("s", "i");
  const message = "🐋".repeat(2000);
  fake.replyTo(method, readOutcome(method, { outcome: "error", code, message: message + "x" }));
  expect(await result).toEqual({ ok: false, failure: { code, message } });
  expect(fake.requests).toHaveLength(0);
});

test("a lost reply and replies from a different connection never repeat Stop", async () => {
  const { fake, source } = connected();
  for (const reply of [
    { outcome: "failure", reason: "connection_lost" },
    { outcome: "result", connection: 2, result: {} },
    { outcome: "error", code: "not_found", message: "old" },
  ] as const) {
    const result = source.stopSubagent("s", "i");
    if (reply.outcome === "error") fake.setState(connectedState(2));
    fake.replyTo(method, reply);
    expect(await result).toEqual({ ok: false, failure: { message: appFailures.connection_lost } });
    expect(fake.requests.some((request) => request.method === method)).toBe(false);
  }
});

test("a fetched page, live progress and catch-up across a turn end revise the same run", async () => {
  const { fake, source } = connected();
  let frame = deferred<() => void>();
  const feed = openFeed(source, "s", {
    frame: (callback) => {
      frame.resolve(callback);
      return () => {};
    },
  });
  const run = { ...running, seq: 1, rev: 1 };
  const change = new Promise<void>((resolve) => feed.subscribe(resolve));
  fake.replyTo(
    "timeline.subscribe",
    reply({ epoch: "e", seq: 1, reset: false, older: false, items: [] }),
  );
  const updated = {
    ...run,
    rev: 2,
    progress: { toolUses: 0, tokens: 0, lastTool: "", summary: null },
  };
  const end = {
    id: "end",
    kind: "turn-end",
    seq: 3,
    rev: 3,
    time: T0,
    outcome: "stopped",
  } as const;
  fake.emit({
    kind: "event",
    name: "timeline.changed",
    connection: 1,
    data: { session: "s", epoch: "e", previous: 1, seq: 3, items: [updated, end] },
  });
  await vi.waitFor(() => expect(fake.waiting()).toContain("timeline.fetch"));
  fake.replyTo("timeline.fetch", reply({ items: [run], older: false }));
  await change;
  expect(feed.latest(run.id)).toEqual(updated);
  (await frame.promise)();
  frame = deferred<() => void>();
  expect(feed.getView().timeline.items).toEqual([updated, end]);
  fake.setState(connectedState(2));
  expect(fake.requests.find((request) => request.method === "timeline.subscribe")?.params).toEqual({
    session: "s",
    cursor: { epoch: "e", seq: 3 },
  });
  const done = { ...updated, rev: 4, status: "done", duration: 0 } as const;
  fake.replyTo(
    "timeline.subscribe",
    reply({ epoch: "e", seq: 4, reset: false, older: false, items: [done] }, 2),
  );
  (await frame.promise)();
  frame = deferred<() => void>();
  expect(feed.getView().timeline.items).toEqual([done, end]);
  const report = { ...done, rev: 5, result: "" };
  fake.emit({
    kind: "event",
    name: "timeline.changed",
    connection: 2,
    data: { session: "s", epoch: "e", previous: 4, seq: 5, items: [report] },
  });
  (await frame.promise)();
  expect(feed.getView().timeline.items).toEqual([report, end]);
  feed.close();
  source.close();
});

test("the sample has every status and stops just one of two identically named runs", async () => {
  const { projects, sessions, timelines } = sampleSet(T0);
  const mock = createMockSource({ projects, sessions, timelines });
  const id = "s06";
  const items = (await mock.fetchTimeline(id)).items;
  const tasks = items.filter((item) => item.kind === "subagent");
  expect(tasks.map((item) => item.status)).toEqual(["done", "failed", "stopped", "running"]);
  const run = tasks[3]!;
  const sibling = mock.write(id, { ...run, id: "sibling" });
  const state = mock.getState();
  expect(await mock.stopSubagent(id, run.id)).toEqual({ ok: true, value: undefined });
  expect((await mock.fetchTimeline(id)).items).toEqual([
    ...items.map((item) =>
      item === run ? { ...run, status: "stopped", rev: sibling.rev + 1 } : item,
    ),
    sibling,
  ]);
  expect(mock.getState()).toBe(state);
  for (const [s, item, code] of [
    ["missing", run.id, "not_found"],
    ["s05", run.id, "unsupported"],
    [id, run.id, "not_found"],
    [id, "a1", "not_found"],
  ] as const)
    expect(await mock.stopSubagent(s, item)).toMatchObject({ ok: false, failure: { code } });
});

test("the mock refuses to stop a running tool as a subagent", async () => {
  const { projects, sessions, timelines } = sampleSet(T0);
  const mock = createMockSource({ projects, sessions, timelines });
  const tool = mock.write(
    "s06",
    toolItem(1, { kind: "read", path: "file", lines: null }, "running", { id: "reading" }),
  );
  expect(await mock.stopSubagent("s06", tool.id)).toMatchObject({
    ok: false,
    failure: { code: "not_found" },
  });
  expect((await mock.fetchTimeline("s06")).items).toContainEqual(tool);
});

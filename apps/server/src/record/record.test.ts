import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { withPrivateFiles } from "../private-files.ts";
import { MethodError } from "../method-error.ts";
import { maxHeldEntries, Record } from "./record.ts";
import { readEvents, readSpans, recordText } from "./test-reading.ts";

const uid = process.getuid!();
let dataDir: string;
let folder: string;
let now: number;
let logged: string[];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ws-record-"));
  folder = join(dataDir, "record");
  now = 1_800_000_000_000;
  logged = [];
});
afterEach(() => {
  chmodSync(dataDir, 0o700);
  rmSync(dataDir, { recursive: true, force: true });
});

const session = "0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11";

function open(maxPieceBytes?: number): Record {
  const record = new Record({
    now: () => now,
    steady: () => now,
    ...(maxPieceBytes && { maxPieceBytes }),
  });
  record.gather({ "service.name": "whaleshark-server", "service.version": "1.2.3" });
  record.useFolder({ dataDir, uid, log: (line) => logged.push(line) });
  record.keep(true);
  return record;
}

const names = () => readSpans(folder).map(({ name }) => name);

test("Windows records startup and a failed exit after leaving the verified folder scope", async () => {
  const identity = { kind: "windows", sid: "S-1-5-21-1001" } as const;
  const record = new Record();
  record.gather({});
  const run = record.start("server_run");
  await record.run(run, () =>
    record.time("server_start", {}, () =>
      withPrivateFiles({ path: dataDir, identity }, async () => {
        record.useFolder({ dataDir, identity, log: (line) => logged.push(line) });
        record.keep(true);
        await record.flushed();
      }),
    ),
  );
  await record.flushed();
  await record.close();
  expect(logged).toEqual([]);
  expect(names()).toContain("server_start");

  const failing = new Record();
  failing.gather({});
  failing.start("server_run");
  withPrivateFiles({ path: dataDir, identity }, () =>
    failing.useFolder({ dataDir, identity, log: (line) => logged.push(line) }),
  );
  failing.closeNow({ "error.type": "server_exited", "process.exit.code": 4 });
  expect(logged).toEqual([]);
  expect(readSpans(folder).at(-1)).toMatchObject({
    name: "server_run",
    attributes: { "process.exit.code": 4 },
  });
});

test("quick work is counted by length, and slow or failed work is kept", async () => {
  const record = open();
  for (const ms of [0, 1, 3, 3, 100]) {
    const span = record.start("call", { "whaleshark.method": "ping" });
    now += ms;
    span.end();
  }
  const slow = record.start("call", { "whaleshark.method": "ping" });
  now += 200;
  slow.end();
  await expect(
    record.time("call", { "whaleshark.method": "git.status" }, async () => {
      throw new MethodError("git_failed", "zebrafish");
    }),
  ).rejects.toThrow("zebrafish");
  await record.close();

  expect(readSpans(folder)).toMatchObject([
    { name: "call ping", seconds: 0.2, failed: false },
    { name: "call git.status", failed: true, attributes: { "error.type": "git_failed" } },
  ]);
  const [summary] = readEvents(folder).filter(({ name }) => name === "quick_work");
  expect(summary!.attributes).toEqual({
    "whaleshark.quick.operation": "call",
    "whaleshark.method": "ping",
    "whaleshark.quick.lengths": [1, 1, 2, 0, 0, 0, 0, 1],
    "whaleshark.quick.total": 0.107,
  });
});

test("a quick call that holds something kept is kept as its parent", async () => {
  const record = open();
  record.time("call", { "whaleshark.method": "sessions.send" }, () => {
    record.start("short_text", { "whaleshark.short_text": "title" }).end();
  });
  await record.close();
  const [text, call] = readSpans(folder);
  expect([text!.name, call!.name]).toEqual(["short_text title", "call sessions.send"]);
  expect(text).toMatchObject({ trace: call!.trace, parent: call!.span });
});

test("work that starts after its caller ended belongs to nothing", async () => {
  const record = open();
  let late = () => {};
  record.time("call", { "whaleshark.method": "ping" }, () => {
    late = () => record.start("short_text").end();
  });
  late();
  await record.close();
  expect(readSpans(folder)).toMatchObject([{ name: "short_text", parent: undefined }]);
});

test("the files are put aside at their size, and the oldest goes", async () => {
  const record = open(2000);
  for (let index = 0; index < 40; index++) {
    now += 1000;
    record.start("short_text", { "whaleshark.queued": index }).end();
    await record.flushed();
  }
  await record.close();
  expect(
    readdirSync(folder)
      .filter((name) => name.startsWith("traces"))
      .sort(),
  ).toEqual(
    ["traces.jsonl", "traces.jsonl.1", "traces.jsonl.2", "traces.jsonl.3"].slice(
      readdirSync(folder).includes("traces.jsonl") ? 0 : 1,
    ),
  );
  const kept = readSpans(folder).map((span) => span.attributes["whaleshark.queued"] as number);
  expect(kept.at(-1)).toBe(39);
  expect(kept.length).toBeLessThan(40);
  expect(kept).toEqual(kept.toSorted((a, b) => a - b));
  for (const name of readdirSync(folder))
    expect(statSync(join(folder, name)).size).toBeLessThan(3000);
});

test("a failure to write is told once, and the record goes on when it can", async () => {
  chmodSync(dataDir, 0o500);
  const record = open();
  for (let index = 0; index < 3; index++) {
    now += 61_000;
    record.start("short_text").end();
    await record.flushed();
  }
  expect(logged.filter((line) => line.startsWith("Cannot write the record"))).toHaveLength(1);
  chmodSync(dataDir, 0o700);
  now += 61_000;
  record.start("short_text").end();
  await record.flushed();
  await record.close();
  expect(names()).toEqual(["short_text"]);
  expect(readEvents(folder).find(({ name }) => name === "entries_lost")!.attributes).toEqual({
    "whaleshark.lost": 3,
  });
});

test("memory is bounded, and what was left out is counted", async () => {
  const record = open();
  await record.flushed();
  for (let index = 0; index < maxHeldEntries + 5; index++) record.start("short_text").end();
  await record.flushed();
  record.start("short_text").end();
  await record.close();
  expect(names()).toHaveLength(maxHeldEntries + 1);
  expect(readEvents(folder).find(({ name }) => name === "entries_lost")!.attributes).toEqual({
    "whaleshark.lost": 5,
  });
});

test("a turn from a deleted record cannot finish or parent new work in the next record", async () => {
  const record = open();
  const turn = record.start("invoke_agent", { "gen_ai.conversation.id": session });
  const { trace, span } = turn.link!;
  await record.flushed();
  record.keep(false);
  await record.flushed();
  record.keep(true);
  record.run(turn, () => {
    record.start("short_text").end();
    expect(record.inherited("gen_ai.conversation.id")).toBeUndefined();
    expect(record.link).toBeUndefined();
  });
  turn.end();
  await record.close();
  expect(names()).toEqual(["short_text"]);
  const text = recordText(folder);
  expect(text).not.toContain(trace);
  expect(text).not.toContain(span);
  expect(text).not.toContain(session);
  expect(turn.link).toBeUndefined();
});

test("what was open when the process ended is closed at the last thing recorded", async () => {
  const first = open();
  const turn = first.start("invoke_agent", { "gen_ai.conversation.id": session });
  first.start("execute_tool", { "gen_ai.tool.name": "shell" }, { parent: turn });
  await first.flushed();
  await open().close();
  expect(readSpans(folder)).toMatchObject([
    {
      name: "invoke_agent",
      failed: true,
      attributes: { "gen_ai.conversation.id": session, "whaleshark.outcome": "cut_off" },
    },
    { name: "execute_tool shell", attributes: { "whaleshark.outcome": "cut_off" } },
  ]);
  const count = names().length;
  await open().close();
  expect(names()).toHaveLength(count);
});

test("a damaged list of what was open does not stop the next start", async () => {
  await open().close();
  writeFileSync(join(folder, "open.json"), '{"resource":{"zebra');
  writeFileSync(join(folder, "models.json"), "[]");
  const record = open();
  record.start("short_text").end();
  await record.close();
  expect(names()).toEqual(["short_text"]);
});

test("a process that fails writes the rest at once, and only where a record was kept", async () => {
  const never = new Record();
  never.gather({});
  never.useFolder({ dataDir, uid, log: () => {} });
  never.closeNow({ "process.exit.code": 4 });
  expect(readdirSync(dataDir)).toEqual([]);

  await open().close();
  const failing = new Record();
  failing.gather({});
  failing.start("server_run");
  failing.useFolder({ dataDir, uid, log: () => {} });
  failing.closeNow({ "error.type": "server_exited", "process.exit.code": 4 });
  expect(readSpans(folder)).toMatchObject([
    { name: "server_run", attributes: { "process.exit.code": 4 } },
  ]);
  expect(JSON.parse(readFileSync(join(folder, "open.json"), "utf8"))).toMatchObject({ spans: [] });
});

test("a record that is removed by hand starts again", async () => {
  const record = open();
  record.start("short_text").end();
  await record.flushed();
  rmSync(folder, { recursive: true });
  record.start("short_text").end();
  await record.flushed();
  await record.close();
  expect(names()).toHaveLength(1);
});

test("nothing is kept or written while it is off", async () => {
  const record = new Record();
  expect(record.time("call", {}, () => 7)).toBe(7);
  record.start("invoke_agent").end();
  await record.close();
  expect(readdirSync(dataDir)).toEqual([]);
});

test("work that another program measures is a parent, also through a part that was not written", async () => {
  const record = open();
  const theirs = { trace: "4bf92f3577b34da6a3ce929d0e0e4736", span: "00f067aa0ba902b7" };
  const kept = record.start("call", {}, { parent: theirs, keep: true });
  kept.end();
  const quick = record.start("call", {}, { parent: theirs });
  record.run(quick, () => {
    const slow = record.start("git", {});
    expect(record.link).toEqual(quick.link);
    quick.end();
    now += 1000;
    slow.end();
  });
  record.run(theirs, () => {
    expect(record.remote).toEqual(theirs);
    expect(record.link).toBeUndefined();
    const span = record.start("mcp", {});
    now += 2000;
    span.end();
  });
  await record.close();
  expect(readSpans(folder).map(({ name, trace, parent }) => [name, trace, parent])).toEqual([
    ["call", theirs.trace, theirs.span],
    ["git", theirs.trace, theirs.span],
    ["mcp", theirs.trace, theirs.span],
  ]);
});

test("switching straight back on does not recover a deleted turn", async () => {
  const record = open();
  const turn = record.start("invoke_agent", { "gen_ai.conversation.id": session });
  await record.flushed();
  record.keep(false);
  record.keep(true);
  record.start("short_text").end();
  await record.close();
  expect(names()).toEqual(["short_text"]);
  expect(recordText(folder)).not.toContain(session);
  turn.end();
});

test("a write queued before deletion leaves new measurements for the next write", async () => {
  const record = open();
  const writing = record.flushed();
  record.keep(false);
  record.keep(true);
  record.start("short_text").end();
  await writing;
  await record.close();
  expect(names()).toEqual(["short_text"]);
});

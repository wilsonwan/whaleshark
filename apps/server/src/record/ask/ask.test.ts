import { took } from "@whaleshark/protocol";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { exitCode } from "../../exit.ts";
import type { Attributes } from "../attributes.ts";
import { genAi } from "../genai.ts";
import type { OperationName } from "../operations.ts";
import { Record as Recorder } from "../record.ts";
import { answer, help, settleMs } from "./command.ts";
import { Lengths } from "./lengths.ts";
import { readRecording } from "./recording.ts";
import { readShared } from "./share.ts";

const uid = process.getuid!();
const session = "0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11";
const project = "5c1d2e3f-0a1b-4c2d-8e3f-a1b2c3d4e5f6";
const hour = 3_600_000;
const day = 24 * hour;

let dataDir: string;
let now: number;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ws-ask-"));
  now = Date.parse("2026-12-20T08:00:00Z");
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function open(version = "0.0.1", maxPieceBytes?: number): Recorder {
  const record = new Recorder({
    now: () => now,
    steady: () => now,
    ...(maxPieceBytes && { maxPieceBytes }),
  });
  record.gather({ "service.name": "whaleshark-server", "service.version": version });
  record.useFolder({ dataDir, uid, log: () => {} });
  record.keep(true);
  return record;
}

function work(
  record: Recorder,
  operation: OperationName,
  attributes: Attributes,
  ms: number,
  ending: Attributes = {},
) {
  const span = record.start(operation, attributes, { root: true });
  now += ms;
  span.end(ending);
}

const ask = (...args: string[]) => answer([...args, "--data-dir", dataDir], now);
const json = (...args: string[]): Record<string, any> => {
  const { code, out } = ask(...args, "--json");
  return { ...JSON.parse(out!), code };
};
const iso = (time: number) => new Date(time).toISOString();
const push = { "whaleshark.git.command": "push" } as const;

test("lengths are told from single times and from counts of quick work", () => {
  const lengths = new Lengths();
  lengths.addCounts([0, 0, 10]);
  for (const ms of [500, 900]) lengths.add(ms);
  expect(lengths.count).toBe(12);
  expect(lengths.at(0.5)).toBeGreaterThanOrEqual(2);
  expect(lengths.at(0.5)).toBeLessThan(4);
  expect(lengths.at(0.95)).toBe(900);
  expect(new Lengths().at(0.5)).toBe(0);
});

test.each([
  [0.4, "under 1 ms"],
  [120, "120 ms"],
  [3200, "3.2 s"],
  [59_600, "1 min"],
  [250_000, "4 min 10 s"],
  [2 * hour + 5 * 60_000, "2 h 5 min"],
  [2 * hour - 1000, "2 h"],
])("%d ms is told as %s", (ms, words) => expect(took(ms)).toBe(words));

test("a turn's time is told by what it went to, and the parts add up", async () => {
  const record = open();
  const turn = record.start("invoke_agent", {
    [genAi.agent]: "claudecode",
    [genAi.conversation]: session,
  });
  now += 12_000;
  turn.set({ "whaleshark.turn.first_output": 12 });
  const tests = record.start(
    "execute_tool",
    { [genAi.tool]: "shell", "whaleshark.command.kind": "test" },
    { parent: turn },
  );
  now += 90_000;
  tests.end({ "error.type": "tool_failed", "process.exit.code": 1 });
  const wait = record.start(
    "wait_for_person",
    { "whaleshark.wait.kind": "approval" },
    {
      parent: turn,
    },
  );
  now += 120_000;
  wait.end();
  now += 28_000;
  turn.end({ "whaleshark.outcome": "done" });
  await record.close();

  const whole = ask("show", session);
  expect(whole.code).toBe(0);
  expect(whole.out).toContain(`Session ${session}: 1 turn`);
  expect(whole.out).toContain(
    "4 min 10 s: 2 min waited for you, 1 min 30 s the tests, 28 s the agent itself, 12 s until the first word",
  );
  expect(whole.out).toMatch(/tool: the tests +1 min 30 s +FAILED: tool_failed, exit code 1/);

  const told = json("show", session.slice(0, 8));
  expect(told).toMatchObject({ code: 0, format: 1, kind: "session", id: session });
  const [node] = told.work;
  expect(node.seconds).toBe(250);
  expect(node.parts.reduce((sum: number, part: any) => sum + part.seconds, 0)).toBe(250);
  const failed = node.children.find((child: any) => child.error === "tool_failed");
  expect(json("show", failed.id)).toMatchObject({ kind: "work", id: failed.id });
  expect(ask("show", failed.id).out).toContain("<- this");
  expect(json("show", failed.trace).work[0].id).toBe(node.id);
});

test("what still runs is told as so far", async () => {
  const record = open();
  record.start("invoke_agent", { [genAi.agent]: "codex", [genAi.conversation]: session });
  now += 65_000;
  await record.flushed();
  expect(ask("show", session).out).toContain("1 min 5 s so far");
  await record.close();
});

test("an id that is not there has its own exit code", async () => {
  await open().close();
  expect(ask("show", "ffffffffffffffff").code).toBe(exitCode.notFound);
  expect(json("show", "nonsense")).toMatchObject({ code: exitCode.notFound, question: "show" });
});

test("check tells what is new, and not what failed so before", async () => {
  const record = open();
  work(record, "git", push, 10, { "error.type": "git_failed" });
  now += day;
  const since = now;
  work(record, "git", push, 10, { "error.type": "git_failed" });
  now += settleMs + 1;
  await record.flushed();
  expect(json("check", "--since", iso(since))).toMatchObject({
    code: 0,
    found: false,
    slower: [],
    failures: [{ operation: "git", name: "push", error: "git_failed", before: 1, why: null }],
  });

  work(record, "git", push, 10, { "error.type": "timeout" });
  work(record, "git", push, 10, { "error.type": "timeout" });
  now += settleMs + 1;
  await record.close();
  const checked = json("check", "--since", iso(since));
  expect(checked).toMatchObject({
    code: exitCode.found,
    format: 1,
    question: "check",
    found: true,
    complete: true,
    since: iso(since),
    next: iso(now - settleMs),
    until: iso(now - settleMs),
  });
  expect(checked.failures[0]).toMatchObject({
    operation: "git",
    name: "push",
    error: "timeout",
    version: "0.0.1",
    count: 2,
    before: 0,
    why: "new",
    example: { id: expect.stringMatching(/^[0-9a-f]{16}$/), session: null },
  });
  const text = ask("check", "--since", iso(since));
  expect(text.code).toBe(exitCode.found);
  expect(text.out).toMatch(/failed +2 times +git push +timeout +0\.0\.1 +not in the days before/);
  expect(json("check", "--since", checked.next)).toMatchObject({ code: 0, found: false });
});

test("check tells what fails much more often than before", async () => {
  const record = open();
  for (let index = 0; index < 100; index++)
    work(record, "git", push, 600, index < 5 ? { "error.type": "git_failed" } : {});
  now += day;
  const since = now;
  for (let index = 0; index < 10; index++)
    work(record, "git", push, 600, index < 6 ? { "error.type": "git_failed" } : {});
  now += settleMs + 1;
  await record.close();
  expect(json("check", "--since", iso(since)).failures).toMatchObject([
    { count: 6, before: 5, why: "more" },
  ]);
});

test("failures of an agent's own tools and limits of a plan are no reason to look", async () => {
  const record = open();
  const since = now;
  work(record, "execute_tool", { [genAi.tool]: "shell" }, 10, { "error.type": "tool_failed" });
  work(record, "invoke_agent", { [genAi.agent]: "codex" }, 10, { "error.type": "usage_limit" });
  now += settleMs + 1;
  await record.close();
  const checked = json("check", "--since", iso(since));
  expect(checked).toMatchObject({ code: 0, found: false });
  expect(checked.failures.map(({ why }: any) => why)).toEqual([null, null]);
});

test("work that failed because its part failed counts once", async () => {
  const record = open();
  const call = record.start("call", { "whaleshark.method": "git.push" });
  record.start("git", push, { parent: call }).end({ "error.type": "git_failed" });
  call.end({ "error.type": "git_failed" });
  await record.close();
  now += 1;
  expect(json("summary").failures).toMatchObject([{ operation: "git", count: 1 }]);
});

test("check tells what became clearly slower than in the days before", async () => {
  const record = open();
  for (let index = 0; index < 20; index++) work(record, "git", push, 600 + index);
  now += day;
  const since = now;
  for (let index = 0; index < 6; index++) work(record, "git", push, 2000 + index);
  now += settleMs + 1;
  await record.close();
  const checked = json("check", "--since", iso(since));
  expect(checked).toMatchObject({ code: exitCode.found, found: true, failures: [] });
  expect(checked.slower).toMatchObject([
    { operation: "git", name: "push", part: "usual", count: 6, beforeCount: 20 },
  ]);
  expect(checked.slower[0].example.id).toMatch(/^[0-9a-f]{16}$/);
  expect(json("check", "--since", iso(since), "--compare", "1h")).toMatchObject({ code: 0 });
});

test("a server that was killed is told once, when its next start wrote it down", async () => {
  const killed = open();
  killed.start("server_run");
  killed.start("invoke_agent", {
    [genAi.agent]: "codex",
    [genAi.conversation]: session,
  });
  await killed.flushed();
  for (const name of readdirSync(join(dataDir, "record")))
    utimesSync(join(dataDir, "record", name), now / 1000, now / 1000);
  now += hour;
  const mark = json("check").next as string;
  now += hour;
  const next = open("0.0.2");
  next.start("server_run");
  now += settleMs + 1000;
  await next.flushed();
  const checked = json("check", "--since", mark);
  expect(checked).toMatchObject({ code: exitCode.found, found: true });
  expect(checked.failures).toContainEqual(
    expect.objectContaining({ operation: "server_run", error: "cut_off", why: "server" }),
  );
  now += hour;
  expect(json("check", "--since", checked.next)).toMatchObject({ code: 0, failures: [] });
  await Promise.all([killed.close(), next.close()]);
});

test("time that the computer slept is not taken for slowness", async () => {
  const record = open();
  const span = record.start("git", push);
  now += hour;
  record.event("clock_gap", { "whaleshark.gap": 3600 });
  now += 700;
  span.end();
  await record.close();
  now += 1;
  expect(json("summary").slowest).toMatchObject([{ operation: "git", seconds: 0.7 }]);
});

test("since takes a version and the last change of version", async () => {
  const old = open("0.0.1");
  work(old, "git", push, 600);
  await old.close();
  now += day;
  const update = now;
  const record = open("0.0.2");
  work(record, "git", push, 700);
  await record.close();
  now += 1;
  for (const since of ["update", "0.0.2", "v0.0.2"])
    expect(json("summary", "--since", since)).toMatchObject({
      since: iso(update),
      slowest: [{ seconds: 0.7 }],
    });
  expect(json("summary", "--since", "0.0.1").slowest).toHaveLength(2);
  const unknown = ask("summary", "--since", "9.9.9");
  expect(unknown.code).toBe(exitCode.usage);
  expect(unknown.err).toContain("0.0.1, 0.0.2");
});

function uploadConnectionFailure(record: Recorder, start: number) {
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
  record.add(
    "app_connect",
    { "error.type": "timeout" },
    { trace, span: "0000000000000001", start, end: start + 1000 },
  );
}

test("a connection failure uploaded after an update cannot move the update earlier", async () => {
  const old = open("0.0.1");
  work(old, "server_run", {}, 100);
  await old.close();
  const start = now;
  now += hour;
  const update = now;
  const record = open("0.0.2");
  const run = record.start("server_run");
  now += 1000;
  uploadConnectionFailure(record, start);
  run.end();
  await record.close();
  now += 1;
  expect(json("summary", "--since", "0.0.2")).toMatchObject({
    since: iso(start),
    failures: [{ operation: "app_connect" }],
  });
  expect(json("summary", "--since", "update")).toMatchObject({ since: iso(update), failures: [] });
});

test("since update keeps failures recorded after recording resumes before a restart", async () => {
  const record = open();
  record.start("server_run");
  record.keep(false);
  await record.flushed();
  record.keep(true);
  const attempt = now;
  now += hour;
  const first = now;
  work(record, "git", push, 600, { "error.type": "timeout" });
  await record.close();
  now += hour;
  const restart = open();
  const run = restart.start("server_run");
  uploadConnectionFailure(restart, attempt);
  run.end();
  await restart.close();
  now += 1;
  expect(json("summary", "--since", "update")).toMatchObject({
    since: iso(first),
    failures: [{ operation: "git" }],
  });
});

test("since update leaves out failures before a rollback and ignores restarts", async () => {
  const first = now;
  const old = open("0.0.1");
  work(old, "server_run", {}, 100);
  await old.close();
  now += hour;
  const next = open("0.0.2");
  const run = next.start("server_run");
  work(next, "git", push, 600, { "error.type": "timeout" });
  run.end();
  await next.close();
  now += hour;
  const rollback = now;
  for (let index = 0; index < 2; index++) {
    const record = open("0.0.1");
    work(record, "server_run", {}, 100);
    await record.close();
    now += hour;
  }
  expect(json("summary", "--since", "0.0.1")).toMatchObject({
    since: iso(first),
    failures: [{ operation: "git" }],
  });
  expect(json("summary", "--since", "update")).toMatchObject({
    since: iso(rollback),
    failures: [],
  });
});

test("damaged lines are left out and counted, and pieces put aside are read", async () => {
  const record = open("0.0.1", 2000);
  for (let index = 0; index < 10; index++) {
    work(record, "git", push, 600);
    await record.flushed();
  }
  await record.close();
  appendFileSync(join(dataDir, "record", "traces.jsonl"), '{"half": \n[]\n');
  const recording = readRecording(dataDir, uid)!;
  expect(recording.spans.length).toBeGreaterThan(4);
  expect(recording.skipped).toBe(1);
  now += 1;
  expect(ask("summary").out).toContain("Left out 1 entries");
});

test("without a record the answer is an error, also for a script", () => {
  expect(ask("summary")).toMatchObject({ code: exitCode.unusable });
  expect(json("check")).toEqual({
    code: exitCode.unusable,
    format: 1,
    question: "check",
    error: expect.stringContaining("There is no record here"),
  });
});

test("a file to pass on holds no id, and answers the same questions", async () => {
  const record = open();
  record.describe({ "whaleshark.server.id": project });
  const turn = record.start("invoke_agent", {
    [genAi.agent]: "codex",
    [genAi.conversation]: session,
    [genAi.model]: "a-model-of-my-own",
    "whaleshark.project.id": project,
  });
  record.start("execute_tool", { [genAi.tool]: "shell" }, { parent: turn }).end({
    "error.type": "tool_failed",
  });
  now += 5000;
  turn.end({ "whaleshark.outcome": "done" });
  await record.close();
  now += 1;

  const file = join(dataDir, "shared.jsonl");
  expect(ask("export", "--out", file).code).toBe(0);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const text = readFileSync(file, "utf8");
  for (const span of readRecording(dataDir, uid)!.spans) {
    expect(text).not.toContain(span.id);
    expect(text).not.toContain(span.trace);
  }
  for (const id of [session, project, "a-model", "other-1", "service.instance"])
    expect(text).not.toContain(id);
  expect(text).toContain('"gen_ai.conversation.id":"session-1"');
  expect(text).toContain('"gen_ai.request.model":"other"');
  expect(ask("export").out).toBe(text.trimEnd());

  const again = ask("export", "--out", file);
  expect(again.code).toBe(exitCode.unusable);
  expect(readFileSync(file, "utf8")).toBe(text);

  const shown = answer(["show", "session-1", "--file", file], now);
  expect(shown.code).toBe(0);
  expect(shown.out).toContain("5.0 s");
  expect(shown.out).toContain("FAILED: tool_failed");
  expect(
    JSON.parse(answer(["summary", "--json", "--file", file], now).out!).failures,
  ).toMatchObject([{ operation: "execute_tool", error: "tool_failed" }]);
  expect(answer(["show", "1", "--file", file], now).code).toBe(0);
});

test("a file with the records of several computers keeps their sessions apart", () => {
  const one = (session: number, tool: string) => {
    const start = iso(now - 60_000);
    const end = iso(now - 30_000);
    const lines = [
      { whaleshark: "record", format: 1, from: iso(now - 3_600_000) },
      {
        work: 1,
        what: "invoke_agent",
        start,
        end,
        [genAi.conversation]: `session-${session}`,
      },
      { work: 2, in: 1, what: "execute_tool", start, end, [genAi.tool]: tool },
    ];
    return lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  };
  const { spans, from, skipped } = readShared(one(1, "read") + one(1, "shell") + one(3, "edit"))!;
  expect(skipped).toBe(0);
  expect(from).toBe(now - 3_600_000);
  const turns = spans.filter(({ operation }) => operation === "invoke_agent");
  expect(new Set(turns.map(({ attributes }) => attributes[genAi.conversation])).size).toBe(3);
  expect(new Set(spans.map(({ id }) => id)).size).toBe(6);
  expect(
    turns.map(({ id }) => spans.find(({ parent }) => parent === id)!.attributes[genAi.tool]),
  ).toEqual(["read", "shell", "edit"]);
});

test("a file whose work is part of itself is read to its end", () => {
  const file = join(dataDir, "loop.jsonl");
  const start = iso(now);
  const line = (own: number, parent: number) =>
    JSON.stringify({ work: own, in: parent, what: "step", start, end: start });
  writeFileSync(
    file,
    [JSON.stringify({ whaleshark: "record", format: 1, from: start }), line(1, 2), line(2, 1)].join(
      "\n",
    ),
  );
  expect(answer(["show", "1", "--file", file], now).code).toBe(0);
  writeFileSync(file, "something else\n");
  expect(answer(["summary", "--file", file], now).code).toBe(exitCode.unusable);
});

test("help is given on request, and a wrong question is refused", () => {
  expect(answer([])).toEqual({ code: 0, out: help });
  expect(answer(["help"]).out).toBe(help);
  expect(answer(["check", "--help"]).out).toBe(help);
  expect(Math.max(...help.split("\n").map((line) => line.length))).toBeLessThanOrEqual(100);
});

test("an answer that cannot be written is a failure, and a reader that stops early is none", () => {
  const main = join(import.meta.dirname, "../../main.ts");
  const run = (shell: string) =>
    spawnSync("bash", ["-c", shell, "bash", process.execPath, main], { encoding: "utf8" });
  const full = run('"$1" "$2" record help > /dev/full');
  expect(full.status).toBe(exitCode.unusable);
  expect(full.stderr).toContain("Cannot write the answer");
  expect(run('"$1" "$2" record help | true; exit "${PIPESTATUS[0]}"').status).toBe(0);
});

test.each([
  [["why"], "Unknown question: why"],
  [["show"], "Give show an id"],
  [["summary", "more"], "Too much"],
  [["summary", "--out", "file"], "summary does not take --out"],
  [["export", "--json"], "export does not take --json"],
  [["show", "1", "--since", "1h"], "show does not take --since"],
  [["check", "--compare", "long"], "--compare needs a length"],
  [["summary", "--since="], "--since needs a value"],
  [["summary", "--nothing"], "--nothing"],
])("%j is refused with its reason", (args, reason) => {
  const refused = answer(args);
  expect(refused.code).toBe(exitCode.usage);
  expect(refused.err).toContain(reason);
});

test.each(["yesterday", "2026-13-40", "99999d"])("since %s is no time", async (since) => {
  await open().close();
  expect(ask("summary", "--since", since).code).toBe(exitCode.usage);
});

test("what an app led to is shown below it, and a session lists each turn once", async () => {
  const record = open();
  const theirs = { trace: "4bf92f3577b34da6a3ce929d0e0e4736", span: "00f067aa0ba902b7" };
  const start = now;
  now += 20;
  const call = record.start(
    "call",
    { "whaleshark.method": "sessions.send" },
    { parent: theirs, keep: true },
  );
  const turn = record.start(
    "invoke_agent",
    { [genAi.agent]: "fake", [genAi.conversation]: session },
    { parent: call },
  );
  now += 100;
  call.end();
  now += 9000;
  turn.end();
  const mine = { [genAi.conversation]: session };
  record.add("app_send", mine, { ...theirs, start, end: start + 1500 });
  record.add("app_open_session", mine, {
    trace: theirs.trace,
    span: "b7ad6b7169203331",
    start,
    end: start + 50,
  });
  await record.close();
  const shown = ask("show", theirs.trace).out!;
  expect(shown.indexOf("app: send a message")).toBeGreaterThan(-1);
  expect(shown.indexOf("call sessions.send")).toBeGreaterThan(shown.indexOf("app: send a message"));
  expect(shown).toContain("turn of the test agent");
  const { work } = json("show", session);
  expect(work.map((node: { operation: string }) => node.operation)).toEqual([
    "app_send",
    "invoke_agent",
  ]);
  expect(work[0].children[0]).toMatchObject({ name: "sessions.send", children: [] });
});

test("parents that go round in a circle do not hold the answer up", async () => {
  const record = open();
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
  const [one, two] = ["00f067aa0ba902b7", "b7ad6b7169203331"] as const;
  const mine = { [genAi.conversation]: session };
  record.add("app_send", mine, { trace, span: one, parent: two, start: now, end: now + 2000 });
  record.add("app_send", mine, { trace, span: two, parent: one, start: now, end: now + 2000 });
  await record.close();
  now += 5000;
  for (const id of [one, session, trace]) expect(ask("show", id).code).toBe(0);
});

test("a device that cannot reach the server is told, but is no reason to look", async () => {
  const record = open();
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
  for (let count = 1; count <= 20; count++)
    record.add(
      "app_connect",
      { "error.type": "timeout" },
      { trace, span: String(count).padStart(16, "0"), start: now, end: now + 30_000 },
    );
  await record.close();
  now += hour;
  expect(ask("check").code).toBe(0);
  const { failures, slowest, times } = json("summary");
  expect(failures).toMatchObject([{ operation: "app_connect", error: "timeout", count: 20 }]);
  expect(slowest).toEqual([]);
  expect(times).toEqual([]);
});

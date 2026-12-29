import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ItemContent, SessionEntity, SessionLine } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AgentModels } from "./agent-models.ts";
import { AgentModes } from "./agent-modes.ts";
import { Directory } from "./directory.ts";
import { maxProjects, Projects } from "./projects.ts";
import { lastAnswerQuery, stepIntervalMs } from "./session-line.ts";
import { idleCloseMs, maxQueued, maxSessions, Sessions } from "./sessions.ts";
import { memoryDatabase } from "./test-connection.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "./test-sessions.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const secretValue = "hunter2-hunter2";
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(db: DatabaseSync = memoryDatabase()) {
  db.prepare("INSERT OR IGNORE INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
    projectId,
    "Payments API",
    "/srv/api",
    "trusted",
  );
  const clock = new TestClock();
  const directory = new Directory();
  const one = testAdapter("one", undefined, { limitStop: true });
  const two = testAdapter("two");
  const adapters = [one.adapter, two.adapter];
  const log = () => {};
  const check = async () => ({ state: "ready" as const, version: null });
  const projects = new Projects({
    db,
    directory,
    log,
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const sessions = new Sessions({
    db,
    directory,
    adapters,
    limit: maxSessions,
    projects,
    modes: new AgentModes(adapters, log),
    defaultMode: () => "full-access",
    log,
    rawLog: { write: () => {} },
    environment: () => Promise.resolve({}),
    variables: () => ({ env: { KEY: secretValue }, secrets: [secretValue] }),
    fail: (error) => {
      throw error;
    },
    processes: new MemoryProcesses(),
    idleCloseMs,
    maxQueued,
    attachments: testAttachments(db, clock),
    pages: testPages,
    models: new AgentModels({ check, environment: () => Promise.resolve({}), clock, log }),

    clock,
  });
  sessions.recover();
  projects.load();
  sessions.load();
  const lines: (SessionLine | null | undefined)[] = [];
  directory.subscribe(undefined, ({ entities }) => {
    for (const entity of entities) {
      if (entity.kind === "session") lines.push((entity as SessionEntity).data.line);
    }
  });
  const send = async (session: string, text = "go") => {
    sessions.send({ session, text });
    await tick();
  };
  return {
    db,
    check,
    clock,
    sessions,
    lines,
    one,
    two,
    report: one.report,
    send,
    line: (id: string) => directory.get("session", id)?.data.line,
    running: async () => {
      const { id } = sessions.start({ project: projectId, agent: "one" }).session;
      await send(id);
      lines.length = 0;
      return id;
    },
  };
}

const command = (key: string, text: string): AdapterEvent => ({
  type: "item-added",
  key,
  content: {
    kind: "tool",
    tool: { kind: "command", command: text, output: null, outputTruncated: false, exitCode: null },
    status: "running",
    duration: null,
  },
});
const says = (key: string, text: string): AdapterEvent => ({
  type: "item-added",
  key,
  content: { kind: "agent", author: "One", model: null, text, streaming: false } as ItemContent,
});
const asks = (text: string): AdapterEvent => ({
  type: "request",
  key: text,
  details: {
    kind: "approval",
    title: "Run a command",
    reason: null,
    subject: { kind: "command", command: text },
    choices: [
      { id: "yes", label: "Allow", allows: true },
      { id: "no", label: "Deny", allows: false },
    ],
  },
});
const readsFile = (key: string, path: string, more?: string): AdapterEvent => ({
  type: "request",
  key,
  ...(more && { more }),
  details: {
    kind: "approval",
    title: "Read a file",
    reason: null,
    subject: { kind: "tool", name: "Read", input: JSON.stringify({ file_path: path }) },
    choices: [
      { id: "yes", label: "Allow once", allows: true, reach: "once" },
      { id: "no", label: "Deny", allows: false },
    ],
  },
});
const done: AdapterEvent = { type: "turn-ended", outcome: "done" };

describe("a session's line", () => {
  test("goes from nothing to a step, a request, a step and an answer", async () => {
    const { sessions, send, report, line } = setup();
    const { id, data } = sessions.start({ project: projectId, agent: "one" }).session;
    expect([data.line, line(id)]).toEqual([null, null]);
    await send(id);
    expect(line(id)).toEqual({ kind: "step", text: "Getting started" });
    report(asks("git push"));
    report(asks("git tag"));
    expect(line(id)).toEqual({ kind: "request", text: "Run this command? git push" });
    report({ type: "request-withdrawn", key: "git push" });
    expect(line(id)).toEqual({ kind: "request", text: "Run this command? git tag" });
    report({ type: "request-withdrawn", key: "git tag" });
    expect(line(id)).toEqual({ kind: "step", text: "Getting started" });
    report(says("a", "Looking."));
    report(says("b", "**Fixed** it. More."));
    report(done);
    expect(line(id)).toEqual({ kind: "answer", text: "Fixed it." });
    await send(id);
    report({ type: "turn-ended", outcome: "failed", error: "The model is busy. Wait." });
    expect(line(id)).toEqual({ kind: "answer", text: "The model is busy." });
    await send(id);
    report({ type: "turn-ended", outcome: "failed", error: "TypeError: fetch failed" });
    expect(line(id)).toEqual({
      kind: "answer",
      text: "The agent stopped: it could not reach its service.",
    });
    await send(id);
    report({ type: "turn-ended", outcome: "interrupted" });
    expect(line(id)).toEqual({ kind: "answer", text: "Fixed it." });
    await send(id);
    report({
      type: "turn-ended",
      outcome: "failed",
      error: "429",
      limit: { resetsAt: null },
    });
    expect(line(id)).toEqual({ kind: "answer", text: "Reached the usage limit" });
  });

  test("shows a path of the data folder by its last name, and whole in what is asked", async () => {
    const { sessions, running, report, line, clock } = setup();
    const id = await running();
    const path = join(testPages.dataDir, "worktrees", "shop", "total.txt");
    clock.advance(stepIntervalMs);
    report(command("a", `cat ${path}`));
    expect(line(id)).toEqual({ kind: "step", text: "Running cat total.txt" });
    report(asks(`git add ${path}`));
    expect(line(id)).toEqual({ kind: "request", text: `Run this command? git add ${path}` });
    report({ type: "request-withdrawn", key: `git add ${path}` });
    sessions.setHold(id, { reason: `Building ${path}`, until: clock.now() + 60_000 });
    report(says("b", `Counted in \`${path}\`.`));
    report(done);
    clock.advance(stepIntervalMs);
    expect(line(id)).toEqual({ kind: "step", text: "Building total.txt" });
    sessions.setHold(id, undefined);
    expect(line(id)).toEqual({ kind: "answer", text: "Counted in total.txt." });
  });

  test("a step changes at most every 2 seconds, and ends with the latest", async () => {
    const { running, report, clock, lines } = setup();
    await running();
    clock.advance(stepIntervalMs);
    report(command("a", "one"));
    clock.advance(500);
    report(command("b", "two"));
    report(command("c", "three"));
    expect(lines.map((line) => line?.text)).toEqual(["Running one"]);
    clock.advance(stepIntervalMs - 501);
    expect(lines).toHaveLength(1);
    clock.advance(1);
    expect(lines.map((line) => line?.text)).toEqual(["Running one", "Running three"]);
    clock.advance(10 * stepIntervalMs);
    expect(lines).toHaveLength(2);
  });

  test("another change of the session does not bring a held step forward", async () => {
    const { running, report, clock, lines, sessions } = setup();
    const id = await running();
    report(command("a", "one"));
    sessions.rename({ session: id, title: "Cart" });
    expect(lines).toEqual([{ kind: "step", text: "Getting started" }]);
    expect(sessions.read({ sessions: [id] }).sessions[0]?.data.line).toEqual(lines[0]);
    clock.advance(stepIntervalMs);
    expect(lines.at(-1)?.text).toBe("Running one");
  });

  test("files that wait together are named as one, and never with a command", async () => {
    const { send, sessions, report, line } = setup();
    const { id } = sessions.start({ project: projectId, agent: "one" }).session;
    await send(id);
    report(readsFile("a", "/etc/a.ts"));
    const alone = { kind: "request", text: "Read a.ts?" };
    expect(line(id)).toEqual(alone);
    report(asks("git push"));
    report(readsFile("wide", "/etc/w.ts", "and the network"));
    report(readsFile("same", "/etc/a.ts"));
    expect(line(id)).toEqual(alone);
    report(readsFile("b", "/etc/b.ts"));
    expect(line(id)).toEqual({
      kind: "request",
      text: "Read 2 files outside the folder?",
      files: 2,
    });
    report({ type: "request-withdrawn", key: "b" });
    expect(line(id)).toEqual(alone);
  });

  test("a request and the turn's end go out at once, and drop the held step", async () => {
    const { running, report, clock, lines } = setup();
    await running();
    report(command("a", "one"));
    report(asks("git push"));
    expect(lines).toEqual([{ kind: "request", text: "Run this command? git push" }]);
    report({ type: "request-withdrawn", key: "git push" });
    report(says("b", "Done."));
    report(done);
    const count = lines.length;
    expect(lines.at(-1)).toEqual({ kind: "answer", text: "Done." });
    clock.advance(2 * stepIntervalMs);
    expect(lines).toHaveLength(count);
  });

  test("a secret given to the session never shows", async () => {
    const { running, report, line, lines, clock } = setup();
    const id = await running();
    report(command("a", `login ${secretValue}`));
    clock.advance(stepIntervalMs);
    report({ type: "plan", steps: [{ text: `Use ${secretValue}`, state: "doing" }] });
    clock.advance(stepIntervalMs);
    report(asks(`login ${secretValue}`));
    report({ type: "request-withdrawn", key: `login ${secretValue}` });
    report(says("b", `It is ${secretValue}.`));
    report(done);
    expect(new Set(lines.map((shown) => shown?.text))).toEqual(
      new Set([
        "Running login [secret]",
        "Use [secret]",
        "Run this command? login [secret]",
        "It is [secret].",
      ]),
    );
    expect(line(id)?.text).toBe("It is [secret].");
  });

  test("a hold shows its reason until it ends", async () => {
    const { running, report, line, sessions, clock } = setup();
    const id = await running();
    report(says("a", "Started the build."));
    report(done);
    sessions.setHold(id, { reason: "The nightly build", until: clock.now() + 60_000 });
    expect(line(id)).toEqual({ kind: "step", text: "The nightly build" });
    clock.advance(60_000);
    expect(line(id)).toEqual({ kind: "answer", text: "Started the build." });
  });

  test("is there after a restart, for a session that ended, failed, was cut or is archived", async () => {
    const first = setup();
    const ended = await first.running();
    first.report(says("a", "All done."));
    first.report(done);
    const failed = await first.running();
    first.report({ type: "turn-ended", outcome: "failed", error: "It broke." });
    const cut = await first.running();
    first.report(says("a", "Half way."));
    first.clock.advance(1000);
    const archived = await first.running();
    first.report(says("a", "Old news."));
    first.report(done);
    await first.sessions.archive({ session: archived, archived: true });
    const empty = first.sessions.start({ project: projectId, agent: "one" }).session.id;

    const next = setup(first.db);
    expect([ended, failed, cut, empty].map((id) => next.line(id))).toEqual([
      { kind: "answer", text: "All done." },
      { kind: "answer", text: "It broke." },
      { kind: "answer", text: "Half way." },
      null,
    ]);
    const old = { kind: "answer", text: "Old news." };
    expect(next.sessions.read({ sessions: [archived] }).sessions[0]?.data.line).toEqual(old);
    expect(next.sessions.archivedPage({}).sessions[0]?.data.line).toEqual(old);
  });

  test("reads the last answer that has words through its index", async () => {
    const { running, report, db, line } = setup();
    const id = await running();
    report(says("a", "Kept."));
    report(says("b", " \n"));
    report(done);
    expect(line(id)?.text).toBe("Kept.");
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${lastAnswerQuery}`).all(id);
    expect(JSON.stringify(plan)).toContain("last_agent_message");
  });

  test("goes on after the session's agent is switched", async () => {
    const { running, report, line, sessions, send, two, clock, check } = setup();
    const id = await running();
    report(says("a", "From one."));
    report(done);
    await sessions.switchAgent({ session: id, agent: "two" }, { get: check });
    expect(line(id)).toEqual({ kind: "answer", text: "From one." });
    await send(id);
    two.report(command("a", "ls"));
    clock.advance(stepIntervalMs);
    expect(line(id)).toEqual({ kind: "step", text: "Running ls" });
    two.report(says("b", "From two."));
    two.report(done);
    expect(line(id)).toEqual({ kind: "answer", text: "From two." });
  });
});

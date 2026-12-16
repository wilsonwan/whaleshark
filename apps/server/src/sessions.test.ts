import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  encodeMessage,
  maxFrameLength,
  maxMcpServers,
  maxMcpSwitches,
  maxMcpServerBytes,
  mcpDirectorySchema,
  maxHoldReasonLength,
  maxItemBytes,
  permissionModes,
  maxModeIdLength,
  maxModelIdLength,
  maxFavoritesBytes,
  favoritesEntityId,
  maxThinkingLevelIdLength,
  maxArchivedPageSessions,
  maxGetSessions,
  maxPageBytes,
  maxSessionQueue,
  maxSettingsBytes,
  maxTitleLength,
  maxWorktreeBranchBytes,
  maxBranchNameBytes,
  settingsEntityId,
  type AgentCapabilities,
  type Attachment,
  type Entity,
  type KnownItem,
  type OfferedMode,
  type PermissionMode,
  type ProjectTrust,
  type SessionState,
  type TimelineItem,
} from "@whaleshark/protocol";
import { afterAll, describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AgentModels } from "./agent-models.ts";
import { AgentModes, checkAdapterModes } from "./agent-modes.ts";
import type { AttachmentsOptions } from "./attachments/attachments.ts";
import { AttachmentStore } from "./attachments/store.ts";
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import { Directory, maxCatchUpSessions } from "./directory.ts";
import { MethodError } from "./method-error.ts";
import { maxProjects, Projects } from "./projects.ts";
import { isStorageError } from "./database.ts";
import {
  contextIntervalMs,
  conversationGoneText,
  idleCloseMs,
  maxQueued,
  maxSessions,
  modeSwitchMs,
  lateModelSwitchText,
  lateSwitchText,
  loggedDrops,
  noErrorGiven,
  Sessions,
  type SessionsOptions,
  stopTimeoutMs,
  trustWhyText,
} from "./sessions.ts";
import { manyChanges } from "./test-adapters.ts";
import { memoryDatabase } from "./test-connection.ts";
import { batchMs, largeItemIntervalMs } from "./timeline.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "./test-sessions.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const otherProjectId = "7c2d9e1b-0a4f-4b8e-9d3a-5f6e7d8c9b0a";

const agentEnvironment = { PATH: "/usr/bin", LANG: "en_GB.UTF-8" };

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(
  options: {
    db?: DatabaseSync;
    clock?: TestClock;
    limit?: number;
    maxQueued?: number;
    trust?: ProjectTrust;
    offered?: readonly OfferedMode[];
    capabilities?: Partial<AgentCapabilities>;
    defaultMode?: PermissionMode;
    reopenMode?: (mode: PermissionMode) => { mode: PermissionMode; text: string } | undefined;
    turnEnded?: (session: string) => void;
    onEnvironment?: () => void;
    variables?: SessionsOptions["variables"];
    attachments?: Partial<AttachmentsOptions>;
  } = {},
) {
  const db = options.db ?? memoryDatabase();
  if (!options.db) {
    const insert = db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)");
    insert.run(projectId, "api", "/srv/api", options.trust ?? "trusted");
    insert.run(otherProjectId, "web", "/srv/web", options.trust ?? "trusted");
  }
  const clock = options.clock ?? new TestClock();
  const directory = new Directory();
  const logs: string[] = [];
  const raw: string[] = [];
  const failed: unknown[] = [];
  const environmentReads = { count: 0 };
  const defaults = { mode: options.defaultMode ?? ("full-access" as PermissionMode) };
  const test = testAdapter("test", options.offered, options.capabilities);
  const modes = new AgentModes([test.adapter], (line) => logs.push(line));
  const projects = new Projects({
    db,
    directory,
    log: (line) => logs.push(line),
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const attachments = testAttachments(db, clock, options.attachments);
  const sessions = new Sessions({
    ...(options.turnEnded ? { turnEnded: options.turnEnded } : {}),
    ...(options.variables ? { variables: options.variables } : {}),
    db,
    directory,
    adapters: [{ ...test.adapter, reopenMode: options.reopenMode }],
    limit: options.limit ?? maxSessions,
    projects,
    modes,
    defaultMode: () => defaults.mode,
    log: (line) => logs.push(line),
    rawLog: { write: (_, text) => raw.push(text) },
    environment: () => {
      environmentReads.count++;
      options.onEnvironment?.();
      return Promise.resolve(agentEnvironment);
    },
    fail: (error) => failed.push(error),
    processes: new MemoryProcesses(),
    idleCloseMs,
    maxQueued: options.maxQueued ?? maxQueued,
    models: new AgentModels({
      check: async () => ({ state: "ready", version: null }),
      environment: () => Promise.resolve(agentEnvironment),
      clock,
      log: (line) => logs.push(line),
    }),
    clock,
    attachments,
    pages: testPages,
  });
  sessions.recover();
  projects.load();
  sessions.load();
  const items = (id: string): KnownItem[] => sessions.fetch({ session: id }).items as KnownItem[];
  const state = (id: string): SessionState | undefined => directory.get("session", id)?.data.state;
  const running = async (text = "go") => {
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text });
    await tick();
    return id;
  };
  const dropped = (id: string) =>
    logs.filter((line) => line.startsWith(`Dropped an event of session ${id}: `));
  return {
    db,
    clock,
    directory,
    logs,
    raw,
    attachments,
    failed,
    environmentReads,
    defaults,
    modes,
    projects,
    sessions,
    items,
    state,
    running,
    dropped,
    ...test,
  };
}

const message = (text: string, streaming = true) => ({
  kind: "agent",
  author: "Test agent",
  model: null,
  text,
  streaming,
});
const commandTool = {
  kind: "command",
  command: "make",
  output: null,
  outputTruncated: false,
  exitCode: null,
};
const runningCommand = { kind: "tool", tool: commandTool, status: "running", duration: null };

function addOpenItems(report: (event: AdapterEvent) => void): void {
  report({ type: "item-added", key: "m", content: message("Partly") });
  report({
    type: "item-added",
    key: "t",
    content: { kind: "thinking", text: "Hm", streaming: true },
  });
  report({ type: "item-added", key: "c", content: runningCommand });
}

function expectClosed(items: KnownItem[], ran: number | null): void {
  expect(items.find((item) => item.kind === "agent")).toMatchObject({
    text: "Partly",
    streaming: false,
  });
  expect(items.find((item) => item.kind === "thinking")).toMatchObject({ streaming: false });
  expect(items.find((item) => item.kind === "tool")).toMatchObject({
    status: "cancelled",
    duration: ran,
  });
}

function refusalOf(call: () => unknown): { code: string; message: string } {
  try {
    call();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

describe("starting and sending", () => {
  test("a start puts an idle session in the directory, and a send makes it working with the user's message", async () => {
    const { sessions, directory, clock, items, opened } = setup();
    const { session } = sessions.start({ project: projectId, agent: "test" });
    expect(session.data).toEqual({
      startedBy: null,
      parent: null,
      project: projectId,
      agent: "test",
      title: "",
      state: "idle",
      created: clock.time,
      lastActivity: clock.time,
      mode: "full-access",
      model: null,
      thinkingLevel: null,
      context: null,
      request: null,
      queue: { count: 0, version: 0 },
      hold: null,
      unread: false,
      pinnedAt: null,
      limitWait: null,
      snoozedUntil: null,
      archivedAt: null,
      pullRequest: null,
      worktree: null,
    });
    expect(directory.get("session", session.id)?.data).toEqual(session.data);
    expect(opened).toHaveLength(0);
    clock.advance(5000);
    sessions.send({ session: session.id, text: "Fix the build" });
    expect(directory.get("session", session.id)?.data).toMatchObject({
      state: "working",
      lastActivity: clock.time,
    });
    expect(items(session.id)).toEqual([
      expect.objectContaining({
        kind: "user",
        text: "Fix the build",
        seq: 1,
        rev: 1,
        time: clock.time,
      }),
    ]);
    expect(opened).toHaveLength(0);
    await tick();
    expect(opened[0]?.turns).toEqual(["Fix the build"]);
  });

  test("an agent starts with its variables over the inherited ones, and a secret value stays out of the logs", async () => {
    const value = "secret-value-123";
    const asked: string[] = [];
    const { running, opened, last, logs, raw } = setup({
      variables: (agent) => {
        asked.push(agent);
        return {
          env: { PATH: "/opt/bin", SERVICE_TOKEN: value, PLAIN: "shown" },
          secrets: [value],
        };
      },
    });
    await running();
    expect(asked).toEqual(["test"]);
    expect(opened[0]?.options.env).toEqual({
      PATH: "/opt/bin",
      LANG: "en_GB.UTF-8",
      SERVICE_TOKEN: value,
      PLAIN: "shown",
    });
    last().options.log(`printed ${value}`);
    last().options.rawLog(`raw ${value}`);
    expect(logs).toContain("printed [secret]");
    expect(raw).toContain("raw [secret]");
    expect([...logs, ...raw].some((line) => line.includes(value))).toBe(false);
  });

  test("an unknown project, an unknown agent and one session past the limit are refused", () => {
    const { sessions } = setup({ limit: 2 });
    expect(refusalOf(() => sessions.start({ project: "nope", agent: "test" }))).toEqual({
      code: "not_found",
      message: 'No project has the id "nope"',
    });
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "other" }))).toEqual({
      code: "unknown_agent",
      message: 'This server has no agent with the id "other"',
    });
    sessions.start({ project: projectId, agent: "test" });
    sessions.start({ project: projectId, agent: "test" });
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "test" }))).toMatchObject({
      code: "too_many_sessions",
    });
    expect(sessions.size).toBe(2);
  });

  test("the adapter opens with the server's agent environment", async () => {
    const { running, last } = setup();
    await running();
    expect(last().options.env).toEqual(agentEnvironment);
  });

  test("a send while working is refused with session_busy, and adds nothing", async () => {
    const { sessions, running, items } = setup();
    const id = await running();
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    expect(items(id)).toHaveLength(1);
  });

  test("a stored session whose agent the server does not offer gets unknown_agent, and nothing is added", () => {
    const first = setup();
    const { id } = first.sessions.start({ project: projectId, agent: "test" }).session;
    const directory = new Directory();
    const other = new Sessions({
      db: first.db,
      directory,
      adapters: [],
      limit: maxSessions,
      projects: first.projects,
      modes: new AgentModes([], () => {}),
      defaultMode: () => "full-access",
      log: () => {},
      rawLog: { write: () => {} },
      environment: () => Promise.resolve({}),
      fail: (error) => {
        throw error;
      },
      processes: new MemoryProcesses(),
      idleCloseMs,
      maxQueued,
      models: { checkChoice: async () => {} },
      clock: first.clock,
      pages: testPages,
      attachments: testAttachments(first.db, first.clock),
    });
    other.recover();
    other.load();
    expect(refusalOf(() => other.send({ session: id, text: "hi" }))).toMatchObject({
      code: "unknown_agent",
    });
    expect(other.fetch({ session: id }).items).toEqual([]);
    expect(directory.get("session", id)?.data.state).toBe("idle");
  });
});

describe("settling", () => {
  test("a turn that ends normally adds no turn end, closes its open items and is done", async () => {
    const { running, report, clock, items, state } = setup();
    const id = await running();
    addOpenItems(report);
    clock.advance(300);
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    const list = items(id);
    expect(list.map((item) => item.kind)).toEqual(["user", "agent", "thinking", "tool"]);
    expectClosed(list, 300);
  });

  test("a turn the adapter reports failed gets a failed turn end with its error, and the state error", async () => {
    const { running, report, items, state } = setup();
    const id = await running();
    addOpenItems(report);
    report({ type: "turn-ended", outcome: "failed", error: "The model refused" });
    expect(state(id)).toBe("error");
    const list = items(id);
    expectClosed(list, 0);
    expect(list.at(-1)).toEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: "The model refused" }),
    );
  });

  test("a stop asks the adapter to interrupt, and the end it reports settles the turn as stopped", async () => {
    const { running, report, items, state, sessions, last } = setup();
    const id = await running();
    addOpenItems(report);
    let replied = false;
    const stopping = sessions.stop({ session: id }).then(() => (replied = true));
    expect(last().interrupts).toBe(1);
    await tick();
    expect(replied).toBe(false);
    expect(state(id)).toBe("working");
    report({ type: "turn-ended", outcome: "interrupted" });
    expect(state(id)).toBe("stopped");
    await stopping;
    const list = items(id);
    expectClosed(list, 0);
    expect(list.at(-1)).toEqual(expect.objectContaining({ kind: "turn-end", outcome: "stopped" }));
    expect(list.at(-1)).not.toHaveProperty("error");
  });

  test("an agent that does not end its turn within 5 seconds of a stop is closed, and the turn is stopped", async () => {
    const { running, report, items, state, sessions, last, clock, logs } = setup();
    const id = await running();
    addOpenItems(report);
    const stopping = sessions.stop({ session: id });
    clock.advance(stopTimeoutMs - 1);
    expect(state(id)).toBe("working");
    clock.advance(1);
    expect(state(id)).toBe("stopped");
    expect(last().closes).toBe(1);
    await stopping;
    expectClosed(items(id), stopTimeoutMs);
    expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
    expect(logs).toContain(
      `Closed the agent of session ${id}: it did not end its turn within 5 seconds of the stop`,
    );
    report({ type: "exited", code: null, signal: "SIGTERM" });
    expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
  });

  describe("what an agent reports while its close begins", () => {
    const reportOnClose: AdapterEvent[] = [
      { type: "item-added", key: "c", content: runningCommand },
      { type: "exited", code: 1, signal: null },
    ];

    test("after an ignored stop: its items are kept, and the turn ends once, as stopped", async () => {
      const { running, items, state, sessions, failures, opened, clock } = setup();
      const id = await running();
      sessions.send({ session: id, text: "next", delivery: "queue" });
      const stopping = sessions.stop({ session: id });
      failures.reportOnClose = reportOnClose;
      clock.advance(stopTimeoutMs);
      await stopping;
      const list = items(id);
      expect(list.map((item) => item.kind).slice(0, 3)).toEqual(["user", "tool", "turn-end"]);
      expect(list[1]).toMatchObject({ status: "cancelled" });
      expect(list[2]).toMatchObject({ outcome: "stopped" });
      expect(list.filter((item) => item.kind === "turn-end")).toHaveLength(1);
      expect(opened[0]?.closes).toBe(1);
      expect(state(id)).not.toBe("error");
    });

    test("when the server stops: its items are kept, and its exit does not end the turn", async () => {
      const { running, items, state, sessions, failures } = setup();
      const id = await running();
      failures.reportOnClose = reportOnClose;
      await sessions.close();
      expect(items(id).map((item) => item.kind)).toEqual(["user", "tool"]);
      expect(state(id)).toBe("working");
    });
  });

  test("an agent that cannot be opened gives a failed turn end with the reason", async () => {
    const { running, failures, items, state } = setup();
    failures.open = new Error("Cannot start the agent test: no such file or directory (ENOENT)");
    const id = await running();
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "Cannot start the agent test: no such file or directory (ENOENT)",
      }),
    );
  });

  test("a turn that cannot start gives a failed turn end with the reason", async () => {
    const { running, failures, items, state } = setup();
    failures.turn = new Error("The agent refused the message");
    const id = await running();
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ outcome: "failed", error: "The agent refused the message" }),
    );
  });

  test.each([
    [{ code: 1, signal: null }, "The agent stopped unexpectedly with exit code 1"],
    [{ code: null, signal: "SIGKILL" }, "The agent stopped unexpectedly with signal SIGKILL"],
  ])(
    "an agent whose process ends during the turn gives a failed turn end: %j",
    async (exit, error) => {
      const { running, report, items, state, sessions, opened } = setup();
      const id = await running();
      addOpenItems(report);
      report({ type: "exited", ...exit });
      expect(state(id)).toBe("error");
      expectClosed(items(id), 0);
      expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "failed", error }));
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
    },
  );

  test("an agent whose process ends between turns is opened again by the next send, and nothing is recorded", async () => {
    const { running, report, items, sessions, opened } = setup();
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    report({ type: "exited", code: 0, signal: null });
    expect(items(id)).toHaveLength(1);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(opened[1]?.turns).toEqual(["again"]);
  });

  test("a turn cut by a server stop or crash is recorded as interrupted at the next start", async () => {
    const first = setup();
    const id = await first.running();
    first.report({ type: "item-added", key: "m", content: message("Partly") });
    first.report({
      type: "item-added",
      key: "t",
      content: { kind: "thinking", text: "Hm", streaming: true },
    });
    first.report({ type: "item-added", key: "c", content: runningCommand });
    first.report({ type: "item-added", key: "d", content: message("Finished", false) });
    first.clock.advance(batchMs);
    await first.sessions.close();
    expect(first.last().closes).toBe(1);
    expect(first.state(id)).toBe("working");

    const next = setup({ db: first.db, clock: first.clock });
    expect(next.logs).toContain(`Recorded the turn of session ${id} as interrupted`);
    expect(next.state(id)).toBe("stopped");
    const list = next.items(id);
    expect(list.map((item) => item.kind)).toEqual([
      "user",
      "agent",
      "thinking",
      "tool",
      "agent",
      "turn-end",
    ]);
    expectClosed(list, null);
    expect(list[4]).toMatchObject({ text: "Finished", rev: list[4]?.seq });
    expect(list.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
    const revs = list.map((item) => item.rev);
    expect(new Set(revs).size).toBe(revs.length);
    next.sessions.send({ session: id, text: "again" });
    expect(next.items(id).at(-1)).toMatchObject({ kind: "user", seq: Math.max(...revs) + 1 });
  });
});

describe("batching", () => {
  test("many appends within 100 milliseconds give one version", async () => {
    const { running, report, clock, items } = setup();
    const id = await running();
    report({ type: "item-added", key: "m", content: message("") });
    clock.advance(batchMs);
    const first = items(id)[1];
    expect(first).toMatchObject({ text: "", seq: 2, rev: 2 });
    for (let index = 0; index < 50; index++) {
      report({ type: "text-appended", key: "m", text: `${index} ` });
      clock.advance(1);
    }
    expect(items(id)[1]).toEqual(first);
    clock.advance(batchMs);
    const second = items(id)[1];
    expect(second).toMatchObject({ seq: 2, rev: 3 });
    expect((second as KnownItem & { kind: "agent" }).text).toBe(
      Array.from({ length: 50 }, (_, index) => `${index} `).join(""),
    );
  });

  test("an item over 256 KiB gets at most one version a second, except the version that ends it", async () => {
    const { running, report, clock, items } = setup();
    const id = await running();
    report({ type: "item-added", key: "c", content: runningCommand });
    report({ type: "text-appended", key: "c", text: "o".repeat(300 * 1024) });
    clock.advance(batchMs);
    const revs = [items(id)[1]?.rev];
    for (let step = 0; step < 30; step++) {
      report({ type: "text-appended", key: "c", text: "o".repeat(1024) });
      clock.advance(100);
      revs.push(items(id)[1]?.rev);
    }
    const changes = revs.filter((rev, index) => index > 0 && rev !== revs[index - 1]).length;
    expect(changes).toBeGreaterThanOrEqual(2);
    expect(changes).toBeLessThanOrEqual(3);
    report({ type: "text-appended", key: "c", text: "end" });
    clock.advance(10);
    report({
      type: "item-changed",
      key: "c",
      content: {
        ...runningCommand,
        status: "done",
        tool: { ...commandTool, output: "all of it", exitCode: 0 },
      },
    });
    clock.advance(batchMs);
    expect(items(id)[1]).toMatchObject({ status: "done", tool: { output: "all of it" } });
  });

  test("revs follow the order of the reported changes", async () => {
    const { running, report, clock, items } = setup();
    const id = await running();
    report({ type: "item-added", key: "a", content: message("A") });
    report({ type: "item-added", key: "b", content: message("B") });
    report({ type: "text-appended", key: "b", text: "b" });
    report({ type: "text-appended", key: "a", text: "a" });
    clock.advance(batchMs);
    let [, a, b] = items(id);
    expect([a?.seq, a?.rev, b?.seq, b?.rev]).toEqual([2, 2, 3, 3]);
    report({ type: "text-appended", key: "b", text: "b" });
    report({ type: "text-appended", key: "a", text: "a" });
    clock.advance(batchMs);
    [, a, b] = items(id);
    expect([b?.rev, a?.rev]).toEqual([4, 5]);
    expect(a).toMatchObject({ text: "Aaa", seq: 2 });
  });

  test("a message that passes 1 MiB goes on in a new item, and later text goes to it", async () => {
    const { running, report, clock, items, db } = setup();
    const id = await running();
    report({ type: "item-added", key: "m", content: message("") });
    const piece = "x".repeat(64 * 1024);
    for (let index = 0; index < 24; index++)
      report({ type: "text-appended", key: "m", text: piece });
    report({ type: "text-appended", key: "m", text: "tail" });
    clock.advance(largeItemIntervalMs);
    const [, first, second] = items(id) as (KnownItem & { kind: "agent" })[];
    expect(first?.streaming).toBe(false);
    expect(second?.streaming).toBe(true);
    expect((first?.text ?? "") + (second?.text ?? "")).toBe(`${piece.repeat(24)}tail`);
    report({
      type: "item-changed",
      key: "m",
      content: message(`${piece.repeat(24)}tail and the end`, false),
    });
    clock.advance(batchMs);
    const [, , last] = items(id) as (KnownItem & { kind: "agent" })[];
    expect(last).toMatchObject({ streaming: false, seq: second?.seq });
    expect((first?.text ?? "") + (last?.text ?? "")).toBe(`${piece.repeat(24)}tail and the end`);
    for (const row of db.prepare("SELECT body FROM timeline_items").all()) {
      expect(Buffer.byteLength(String(row.body))).toBeLessThanOrEqual(maxItemBytes);
    }
  });

  test("new items that pass 4 MiB together are committed at once", async () => {
    const { running, report, items } = setup();
    const id = await running();
    for (let index = 0; index < 6; index++) {
      report({
        type: "item-added",
        key: `m${index}`,
        content: message("x".repeat(900 * 1024), false),
      });
    }
    expect(items(id).length).toBeGreaterThan(1);
  });
});

describe("dropped events", () => {
  async function prepared() {
    const context = setup();
    const { running, report, clock } = context;
    const id = await running();
    report({
      type: "item-added",
      key: "read",
      content: {
        kind: "tool",
        tool: { kind: "read", path: "a", lines: null },
        status: "running",
        duration: null,
      },
    });
    report({ type: "item-added", key: "done", content: message("Finished", false) });
    report({ type: "item-added", key: "command", content: runningCommand });
    report({
      type: "item-changed",
      key: "command",
      content: { ...runningCommand, status: "done" },
    });
    clock.advance(batchMs);
    return { ...context, id };
  }

  test("each event the server cannot apply is dropped and logged, and nothing is stored", async () => {
    const cases: [AdapterEvent, string][] = [
      [
        { type: "item-added", key: "x", content: { kind: "agent", text: 42 } },
        "an item that fails its schema",
      ],
      [
        { type: "item-added", key: "x", content: { kind: "picture" } },
        "an item that fails its schema",
      ],
      [
        { type: "item-added", key: "x", content: { kind: "user", text: "hi" } },
        "an item of the kind user, which only the server adds",
      ],
      [
        { type: "item-added", key: "x", content: { kind: "turn-end", outcome: "stopped" } },
        "an item of the kind turn-end, which only the server adds",
      ],
      [
        {
          type: "item-added",
          key: "x",
          content: {
            kind: "request",
            request: "r1",
            details: {
              kind: "question",
              questions: [
                { text: "Go?", header: null, options: [], multiple: false, written: true },
              ],
            },
            outcome: "open",
          },
        },
        "an item of the kind request, which only the server adds",
      ],
      [
        { type: "item-added", key: "done", content: message("Again") },
        "an item added with a key already in use",
      ],
      [
        { type: "item-changed", key: "nobody", content: message("Hi") },
        "a change for a key it does not know",
      ],
      [
        { type: "text-appended", key: "nobody", text: "Hi" },
        "text appended for a key it does not know",
      ],
      [
        { type: "item-changed", key: "done", content: message("Rewritten") },
        "a change to an item that is no longer running or streaming",
      ],
      [
        { type: "item-changed", key: "command", content: runningCommand },
        "a change to an item that is no longer running or streaming",
      ],
      [
        { type: "text-appended", key: "done", text: "more" },
        "text appended to an item that is no longer running or streaming",
      ],
      [
        { type: "text-appended", key: "read", text: "more" },
        "text appended to an item with no growing text",
      ],
      [
        { type: "item-changed", key: "read", content: message("Hi") },
        "a change to another kind of item",
      ],
      [
        { type: "item-changed", key: "read", content: { ...runningCommand } },
        "a change to another kind of item",
      ],
    ];
    for (const part of [cases.slice(0, 7), cases.slice(7)]) {
      const { id, report, dropped, clock, items } = await prepared();
      const before = items(id);
      for (const [event, reason] of part) {
        const count = dropped(id).length;
        report(event);
        expect(dropped(id).slice(count), JSON.stringify(event)).toEqual([
          `Dropped an event of session ${id}: ${reason}`,
        ]);
      }
      clock.advance(batchMs);
      expect(items(id)).toEqual(before);
    }
  });

  test("each event while no turn runs is dropped and logged, and nothing is stored", async () => {
    const { id, report, dropped, clock, items } = await prepared();

    report({ type: "turn-ended", outcome: "done" });
    const settled = items(id);
    for (const [event, reason] of [
      [
        { type: "item-added", key: "late", content: message("Late") },
        "an item event while no turn runs",
      ],
      [{ type: "text-appended", key: "read", text: "late" }, "an item event while no turn runs"],
      [{ type: "turn-ended", outcome: "done" }, "a turn end while no turn runs"],
    ] as [AdapterEvent, string][]) {
      const count = dropped(id).length;
      report(event);
      expect(dropped(id).slice(count)).toEqual([`Dropped an event of session ${id}: ${reason}`]);
    }
    clock.advance(batchMs);
    expect(items(id)).toEqual(settled);
  });

  test("1,000 drops in one turn give 10 log lines and one with the count of the other 990", async () => {
    const { running, report, logs } = setup();
    const id = await running();
    for (let index = 0; index < 1000; index++) {
      report({ type: "text-appended", key: "nobody", text: "Hi" });
    }
    const lines = () => logs.filter((line) => line.startsWith("Dropped "));
    expect(lines()).toHaveLength(10);
    report({ type: "turn-ended", outcome: "done" });
    expect(lines()).toHaveLength(11);
    expect(lines().at(-1)).toBe(
      `Dropped 990 more events of session ${id}, past the first 10 it logged`,
    );
  });

  test("drops between two turns are counted apart from the turns, until the next send", async () => {
    const { running, report, logs, sessions } = setup();
    const id = await running();
    report({ type: "item-added", key: "x", content: { kind: "picture" } });
    report({ type: "turn-ended", outcome: "done" });
    const lines = () => logs.filter((line) => line.startsWith("Dropped "));
    expect(lines()).toHaveLength(1);
    for (let index = 0; index < 12; index++) report({ type: "turn-ended", outcome: "done" });
    expect(lines()).toHaveLength(11);
    sessions.send({ session: id, text: "again" });
    expect(lines()).toHaveLength(12);
    expect(lines().at(-1)).toBe(
      `Dropped 2 more events of session ${id}, past the first 10 it logged`,
    );
  });

  test("a line the adapter cannot read counts as a dropped event, within the same limit", async () => {
    const { running, last, logs } = setup();
    const id = await running();
    for (let index = 0; index < 20; index++) last().options.drop("a line that is not an event");
    expect(logs.filter((line) => line.startsWith("Dropped "))).toEqual(
      Array.from(
        { length: 10 },
        () => `Dropped an event of session ${id}: a line that is not an event`,
      ),
    );
  });

  test("no item content and no message text reach the log", async () => {
    const { running, report, logs, clock } = setup();
    await running("A secret message");
    report({ type: "item-added", key: "m", content: message("Secret content") });
    report({
      type: "item-added",
      key: "x",
      content: { kind: "agent", text: "Secret bad content" },
    });
    report({ type: "turn-ended", outcome: "failed", error: "Secret error" });
    clock.advance(batchMs);
    expect(logs.join("\n")).not.toMatch(/Secret/);
  });
});

describe("paging", () => {
  test("a page whose items would pass 8 MiB holds fewer than 50 items, and older is true", async () => {
    const { running, report, clock, sessions } = setup();
    const id = await running();
    for (let index = 0; index < 12; index++) {
      report({
        type: "item-added",
        key: `m${index}`,
        content: message("x".repeat(1000 * 1024), false),
      });
    }
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(batchMs);
    const page = sessions.fetch({ session: id });
    expect(page.items.length).toBeLessThan(50);
    expect(page.items.length).toBeGreaterThan(1);
    expect(page.older).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(page.items))).toBeLessThanOrEqual(maxPageBytes);
    expect(page.items.at(-1)?.seq).toBe(13);
    const rest = sessions.fetch({ session: id, before: page.items[0]?.seq });
    expect(rest.items.length + page.items.length).toBe(13);
    expect(rest.older).toBe(false);
  });

  test("before 1, or a session with no items, gives an empty page", () => {
    const { sessions } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    expect(sessions.fetch({ session: id })).toEqual({ items: [], older: false });
    sessions.send({ session: id, text: "hi" });
    expect(sessions.fetch({ session: id, before: 1 })).toEqual({ items: [], older: false });
    expect(
      (sessions.fetch({ session: id }).items as TimelineItem[]).map((item) => item.seq),
    ).toEqual([1]);
  });
});

test("only the end of a committed turn triggers the pull request refresh", async () => {
  const ends: string[] = [];
  const { running, report, sessions, clock, state, db } = setup({
    turnEnded: (id) => {
      expect(db.isTransaction).toBe(false);
      expect(db.prepare("SELECT state FROM sessions WHERE id=?").get(id)?.state).toBe("done");
      ends.push(id + " " + state(id));
    },
  });
  const id = await running();
  sessions.setHold(id, { reason: "Waiting", until: clock.now() + 100 });
  report({ type: "turn-ended", outcome: "done" });
  expect(ends).toEqual([id + " working"]);
  clock.advance(100);
  expect(state(id)).toBe("done");
  expect(ends).toHaveLength(1);
});

describe("the directory's snapshot", () => {
  function longestPath(character: string): string {
    let path = "";
    while (Buffer.byteLength(path) < 4095) {
      const room = Math.min(4095 - Buffer.byteLength(path) - 1, 255);
      const part = character.repeat(Math.floor(room / Buffer.byteLength(character)));
      if (part === "") break;
      path += `/${part}`;
    }
    return path;
  }

  function largestMcp(uuid: (index: number) => string, max: number) {
    const servers = Array.from({ length: maxMcpServers }, (_, index) => {
      const secretEnv = Array.from({ length: 32 }, (_, i) => "VAR_" + i);
      const args = Array<string>(15).fill("a".repeat(4096));
      args.push("x");
      const server = {
        id: uuid(index),
        name: "server" + index,
        enabled: false,
        createdAt: max,
        updatedAt: max,
        transport: { kind: "command", command: "tool", args, env: {}, secretEnv },
      };
      args[15] = "a".repeat(1 + maxMcpServerBytes - Buffer.byteLength(JSON.stringify(server)));
      expect(Buffer.byteLength(JSON.stringify(server))).toBe(maxMcpServerBytes);
      return {
        ...server,
        status: "needs-secret",
        transport: {
          ...server.transport,
          secretEnv: secretEnv.map((name) => ({ name, set: false })),
        },
      };
    });
    const switches = Array.from({ length: maxMcpSwitches }, (_, i) => ({
      scope: i < 7 * maxMcpServers ? "agent" : "project",
      id: i < 7 * maxMcpServers ? String(Math.floor(i / maxMcpServers)).padStart(64, "a") : uuid(i),
      server: uuid(i % maxMcpServers),
      on: false,
    }));
    return mcpDirectorySchema.parse({ servers, switches });
  }

  const kinds = ["future mode", "ordinary", "subagent", "scheduled"];
  test.each(kinds.flatMap((kind) => ["\\", '"', "🐋"].map((character) => ({ kind, character }))))(
    "the largest frames fit for $kind sessions with $character",
    ({ kind, character }) => {
      const child = kind === "subagent";
      expect(maxSessions).toBe(2000);
      expect(maxCatchUpSessions).toBe(maxSessions);
      const max = Number.MAX_SAFE_INTEGER;
      const uuid = (index: number) => `3b9e1f4a-62c8-4d0e-a7b5-${String(index).padStart(12, "0")}`;
      const mcp = largestMcp(uuid, max);
      const needsUser = {
        state: "needs-you",
        request: { id: uuid(0), kind: "question", at: max, seq: max },
      };
      const waitingForReset = {
        state: "working",
        request: null,
        limitWait: { resetsAt: max, action: "continue" },
      };
      expect(Buffer.byteLength(JSON.stringify(waitingForReset))).toBeLessThan(
        Buffer.byteLength(JSON.stringify(needsUser)),
      );
      const pullRequest = {
        number: max,
        state: "merged",
        checks: "pending",
        failed: 99_999,
        pending: 99_999,
        watch: { state: "paused", reason: "rate-limited", until: max, wakes: 5 },
      };
      expect(Buffer.byteLength(JSON.stringify({ pullRequest })) - 1).toBeLessThanOrEqual(200);
      const settingsData = {
        allowPortForwardStreams: false,
        agentSettingsAccess: "widened",
        agentAnswerScope: "started",
        subagentDepth: 8,
        subagentsRunning: 16,
        subagentFailures: 10,
        defaultPermissionMode: "m".repeat(maxModeIdLength),
        defaultProjectTrust: "untrusted",
      };
      const settingsPadding =
        maxSettingsBytes - Buffer.byteLength(JSON.stringify(settingsData)) - 20;
      const longestMode = permissionModes.reduce((a, b) => (a.length > b.length ? a : b));
      const path = longestPath(character);
      for (const [titleCharacter, holdCharacter, branchBytes] of [
        ["🐋", character, maxWorktreeBranchBytes],
        ['"', character, maxWorktreeBranchBytes],
        ["🐋", "🐋", maxBranchNameBytes],
      ] as const) {
        const session = (index: number, archived: boolean) => ({
          kind: "session",
          id: uuid(index),
          seq: max,
          data: {
            project: uuid(index % maxProjects),
            startedBy: uuid(index + maxSessions),
            ...(child && { parent: uuid(index + maxSessions) }),
            ...(kind === "scheduled" && { schedule: "s".repeat(22) }),
            agent: "a".repeat(64),
            title: titleCharacter.repeat(maxTitleLength),
            ...(archived ? { state: "stopped", request: null } : needsUser),
            created: max,
            lastActivity: max,
            mode: kind === "future mode" ? "m".repeat(maxModeIdLength) : longestMode,
            model: "m".repeat(maxModelIdLength),
            thinkingLevel: "t".repeat(maxThinkingLevelIdLength),
            context: { used: max, limit: max },
            queue: { count: index < maxQueued / 10 ? 10 : 0, version: max },
            hold: archived
              ? null
              : { reason: holdCharacter.repeat(maxHoldReasonLength), until: max },
            unread: true,
            pinnedAt: archived ? null : max,
            snoozedUntil: archived ? null : max,
            ...(archived && { archivedAt: max }),
            pullRequest: {
              ...pullRequest,
              number: 2 ** 31 - 1,
              state: "draft",
              checks: "failed",
              watch: archived
                ? null
                : index < 20
                  ? pullRequest.watch
                  : {
                      state: "stopped",
                      reason: "five-wakes",
                      wakes: 5,
                    },
            },
            worktree: {
              branch: '"'.repeat(branchBytes),
              state: "missing",
            },
          },
        });
        const entities: unknown[] = [
          { kind: "mcp", id: "machine", seq: max, data: mcp },
          {
            kind: "favorites",
            id: favoritesEntityId,
            seq: max,
            data: { models: [], padding: "f".repeat(maxFavoritesBytes) },
          },
          {
            kind: "machine",
            id: uuid(0),
            seq: max,
            data: { name: "🐋".repeat(255), archivedSessions: max },
          },
          {
            kind: "settings",
            id: settingsEntityId,
            seq: max,
            data: { ...settingsData, padding: "s".repeat(settingsPadding) },
          },
        ];
        for (let index = 0; index < maxProjects; index++) {
          entities.push({
            kind: "project",
            id: uuid(index),
            seq: max,
            data: { name: "🐋".repeat(100), path, trust: "untrusted" },
          });
        }
        if (kind !== "future mode")
          for (let i = 0; i < 100; i++) {
            const summary = {
              kind: "schedule",
              id: String(i).padStart(22, "s"),
              seq: max,
              data: {
                enabled: false,
                nextDueAt: max,
                updatedAt: max,
                lastRun: { at: max, outcome: "interrupted" },
              },
            };
            expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(256);
            entities.push(summary);
          }
        const label = `${character} ${titleCharacter}`;
        for (const [reset, archived] of [
          [true, false],
          [false, false],
          [false, true],
        ] as const) {
          const rows = Array.from({ length: maxSessions }, (_, index) => session(index, archived));
          const frame = encodeMessage({
            type: "reply",
            id: max,
            result: { epoch: "e".repeat(100), seq: max, reset, entities: [...entities, ...rows] },
          });
          expect(frame.length, label).toBeLessThan(maxFrameLength);
          if (reset) {
            const change = encodeMessage({
              type: "event",
              name: "directory.changed",
              data: {
                epoch: "e".repeat(100),
                previous: max - 1,
                seq: max,
                entities: [...entities, ...rows],
              },
            });
            expect(change.length, label).toBeLessThan(maxFrameLength);
          }
        }
        const page = encodeMessage({
          type: "reply",
          id: max,
          result: {
            epoch: "e".repeat(100),
            sessions: Array.from({ length: maxArchivedPageSessions }, (_, index) =>
              session(index, true),
            ),
            next: { at: max, id: "i".repeat(200) },
          },
        });
        expect(page.length, label).toBeLessThan(maxFrameLength);
        const read = encodeMessage({
          type: "reply",
          id: max,
          result: {
            epoch: "e".repeat(100),
            sessions: Array.from({ length: maxGetSessions }, (_, index) => session(index, false)),
            missing: [],
          },
        });
        expect(read.length, label).toBeLessThan(maxFrameLength);
      }
    },
  );
});

describe("stopping the server", () => {
  test("close commits what waits, closes every adapter, and ignores what they report after", async () => {
    const { running, report, sessions, last, items, state, clock } = setup();
    const id = await running();
    report({ type: "item-added", key: "m", content: message("Waiting") });
    await sessions.close();
    expect(last().closes).toBe(1);
    expect(items(id)[1]).toMatchObject({ text: "Waiting", streaming: true });
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(largeItemIntervalMs);
    expect(state(id)).toBe("working");
  });
});

describe("sizes of every kind, through the path that stores them", () => {
  const long = "x".repeat(200_000);
  const cut = `${"x".repeat(65_535)}…`;
  const output = "o".repeat(3 * 1024 * 1024);

  function stored(db: DatabaseSync): { item: KnownItem; bytes: number }[] {
    return db
      .prepare("SELECT body FROM timeline_items ORDER BY seq")
      .all()
      .map((row) => ({
        item: JSON.parse(String(row.body)) as KnownItem,
        bytes: Buffer.byteLength(String(row.body)),
      }));
  }

  test("each kind is fitted when it is stored, the turn end among them", async () => {
    const { running, report, db } = setup();
    const userText = "\u0001".repeat(100_000);
    await running(userText);
    const done = (tool: object) => ({ kind: "tool", tool, status: "done", duration: 1 });
    const events: AdapterEvent[] = [
      { type: "item-added", key: "a", content: { ...message("Hi", false), author: long } },
      {
        type: "item-added",
        key: "t",
        content: { kind: "thinking", text: "t".repeat(1_500_000), streaming: false },
      },
      {
        type: "item-added",
        key: "command",
        content: done({
          kind: "command",
          command: long,
          output,
          outputTruncated: false,
          exitCode: 0,
        }),
      },
      { type: "item-added", key: "read", content: done({ kind: "read", path: long, lines: null }) },
      {
        type: "item-added",
        key: "search",
        content: done({
          kind: "search",
          query: long,
          path: long,
          results: 1,
          output,
          outputTruncated: false,
        }),
      },
      {
        type: "item-added",
        key: "fetch",
        content: done({ kind: "fetch", url: long, output, outputTruncated: false }),
      },
      {
        type: "item-added",
        key: "other",
        content: done({
          kind: "other",
          name: long,
          summary: long,
          input: long,
          output,
          outputTruncated: false,
        }),
      },
      {
        type: "item-added",
        key: "edit",
        content: done({
          kind: "edit",
          changes: [{ ...manyChanges(1)[0], path: long }, ...manyChanges(10_000)],
          changesOmitted: 0,
        }),
      },
      { type: "turn-ended", outcome: "failed", error: "e".repeat(5_000_000) },
    ];
    for (const event of events) report(event);
    const items = stored(db);
    for (const { bytes } of items) expect(bytes).toBeLessThanOrEqual(maxItemBytes);
    const [user, agent, thinking, more, command, read, search, fetch, other, edit, turnEnd] =
      items.map(({ item }) => item);
    expect(items).toHaveLength(11);
    expect(user).toMatchObject({ kind: "user", text: userText });
    expect(agent).toMatchObject({ kind: "agent", author: cut, text: "Hi" });
    expect(thinking).toMatchObject({ kind: "thinking", streaming: false });
    expect(more).toMatchObject({ kind: "thinking", streaming: false });
    expect(
      [thinking, more].map((item) => (item as KnownItem & { kind: "thinking" }).text).join(""),
    ).toBe("t".repeat(1_500_000));
    const tail = (item: KnownItem | undefined) => {
      const tool = (item as KnownItem & { kind: "tool" }).tool as { output: string };
      expect(output.endsWith(tool.output)).toBe(true);
      expect(tool.output.length).toBeGreaterThan(700_000);
      return tool;
    };
    expect(command).toMatchObject({ tool: { command: cut, outputTruncated: true } });
    tail(command);
    expect(read).toMatchObject({ tool: { path: cut } });
    expect(search).toMatchObject({ tool: { query: cut, path: cut, outputTruncated: true } });
    tail(search);
    expect(fetch).toMatchObject({ tool: { url: cut, outputTruncated: true } });
    tail(fetch);
    expect(other).toMatchObject({
      tool: { name: cut, summary: cut, input: cut, outputTruncated: true },
    });
    tail(other);
    const changes = (edit as KnownItem & { kind: "tool" }).tool as {
      changes: { path: string; linesOmitted: number }[];
    };
    expect(changes.changes[0]?.path).toBe(cut);
    expect(changes.changes.some((change) => change.linesOmitted > 0)).toBe(true);
    expect(turnEnd).toEqual(
      expect.objectContaining({
        kind: "turn-end",
        outcome: "failed",
        error: `${"e".repeat(65_535)}…`,
      }),
    );
  });

  test("a turn that cannot start, with a very long reason, gets a turn end within the limits", async () => {
    const { running, failures, items } = setup();
    failures.turn = new Error("r".repeat(5_000_000));
    const id = await running();
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ outcome: "failed", error: `${"r".repeat(65_535)}…` }),
    );
  });
});

describe("a failed turn with no error text", () => {
  test.each([undefined, "", "   "])("the turn end says no reason was given: %j", async (error) => {
    const { running, report, items, state } = setup();
    const id = await running();
    report({
      type: "turn-ended",
      outcome: "failed",
      ...(error === undefined ? {} : { error }),
    } as AdapterEvent);
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: noErrorGiven }),
    );
  });
});

describe("database errors", () => {
  const readOnly = (db: DatabaseSync) => db.exec("PRAGMA query_only = ON");

  test("a stop while the agent opens, with a database that cannot be written, is escalated", async () => {
    const { sessions, failures, failed, db, state, directory } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    const stopping = sessions.stop({ session: id });
    readOnly(db);
    const seq = directory.seq;
    release();
    await tick();
    await tick();
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
    expect(state(id)).toBe("working");
    expect(directory.seq).toBe(seq);
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    void stopping;
  });

  test("a batch the timer commits, to a database that cannot be written, is escalated", async () => {
    const { running, report, failed, db, clock } = setup();
    await running();
    report({ type: "item-added", key: "m", content: message("Hi") });
    readOnly(db);
    clock.advance(batchMs);
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
  });

  test("a turn end reported to a database that cannot be written is escalated, not thrown into the adapter", async () => {
    const { running, report, failed, db } = setup();
    await running();
    readOnly(db);
    expect(() => report({ type: "turn-ended", outcome: "done" })).not.toThrow();
    expect(failed).toHaveLength(1);
  });

  test("an agent closed late, with a database that cannot be written, is escalated", async () => {
    const { running, sessions, failed, db, clock } = setup();
    const id = await running();
    void sessions.stop({ session: id });
    readOnly(db);
    clock.advance(stopTimeoutMs);
    expect(failed).toHaveLength(1);
  });

  const refuseItems = (db: DatabaseSync) =>
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON timeline_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );

  test("a message whose transaction fails with any error is escalated as well as thrown, since the timeline's seq went past what was published", () => {
    const { sessions, failed, db } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    refuseItems(db);
    let thrown: unknown;
    try {
      sessions.send({ session: id, text: "go" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(isStorageError(thrown)).toBe(false);
    expect(failed).toEqual([thrown]);
  });

  test("a turn end whose settling fails with any error is escalated once, not thrown into the adapter", async () => {
    const { running, report, failed, db } = setup();
    await running();
    refuseItems(db);
    report({ type: "item-added", key: "m", content: message("Hi") });
    expect(() => report({ type: "turn-ended", outcome: "done" })).not.toThrow();
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(false);
  });

  test("a batch the timer commits that fails with any error is escalated once", async () => {
    const { running, report, failed, db, clock } = setup();
    await running();
    refuseItems(db);
    report({ type: "item-added", key: "m", content: message("Hi") });
    clock.advance(batchMs);
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(false);
  });

  test("what waits at a server stop, to a database that cannot be written, is escalated", async () => {
    const { running, report, sessions, failed, db } = setup();
    await running();
    report({ type: "item-added", key: "m", content: message("Hi") });
    readOnly(db);
    await sessions.close();
    expect(failed).toHaveLength(1);
  });
});

describe("the agent's reference", () => {
  const stored = (db: DatabaseSync, id: string) =>
    (
      db.prepare("SELECT agent_reference AS reference FROM sessions WHERE id = ?").get(id) as {
        reference: string | null;
      }
    ).reference;

  async function withReference(reference = "ref-one") {
    const test = setup();
    const id = await test.running();
    test.report({ type: "reference", reference });
    test.report({ type: "turn-ended", outcome: "done" });
    return { ...test, id };
  }

  test("a reference is stored once, in the database, and logged without its value", async () => {
    const { id, db, logs, report } = await withReference("secret-value");
    expect(stored(db, id)).toBe("secret-value");
    expect(logs).toContain(`Stored the agent's reference for session ${id}`);
    expect(logs.some((line) => line.includes("secret-value"))).toBe(false);
    report({ type: "reference", reference: "another" });
    expect(stored(db, id)).toBe("secret-value");
    expect(logs.filter((line) => line.startsWith("Dropped an event of session"))).toHaveLength(1);
  });

  test("the same reference reported by a later adapter session is ignored without a log line", async () => {
    const { id, sessions, report, logs, failed, db } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    sessions.send({ session: id, text: "again" });
    await tick();
    report({ type: "reference", reference: "ref-one" });
    expect(logs.filter((line) => line.startsWith("Stored the agent's reference"))).toHaveLength(1);
    expect(logs.filter((line) => line.startsWith("Dropped an event"))).toHaveLength(0);
    expect(failed).toEqual([]);
    expect(stored(db, id)).toBe("ref-one");
  });

  test("a new reference from a later adapter session replaces the stored one", async () => {
    const { id, sessions, report, db } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    sessions.send({ session: id, text: "again" });
    await tick();
    report({ type: "reference", reference: "ref-two" });
    expect(stored(db, id)).toBe("ref-two");
  });

  test.each([
    ["over 1,024 characters", "r".repeat(1025)],
    ["over 1,024 code points", "🐋".repeat(1025)],
    ["empty", ""],
    ["not a string", 42],
  ])(
    "a reference that is %s is dropped and logged, and a valid one is still taken",
    async (_, bad) => {
      const { running, report, db, dropped, logs } = setup();
      const id = await running();
      report({ type: "reference", reference: bad as string });
      expect(stored(db, id)).toBeNull();
      expect(dropped(id)).toHaveLength(1);
      report({ type: "reference", reference: "🐋".repeat(1024) });
      expect(stored(db, id)).toBe("🐋".repeat(1024));
      expect(logs).toContain(`Stored the agent's reference for session ${id}`);
    },
  );

  test("open gets no reference at first, and none when the agent reported none", async () => {
    const { last, running } = setup();
    await running();
    expect(last().options.reference).toBeUndefined();
  });

  test("open gets the stored reference after the process exited between turns", async () => {
    const { id, sessions, report, last, state } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    expect(state(id)).toBe("done");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(last().options.reference).toBe("ref-one");
  });

  test("open gets the stored reference after a stop past 5 seconds", async () => {
    const { running, report, sessions, clock, last, state } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    const stopping = sessions.stop({ session: id });
    clock.advance(stopTimeoutMs);
    await stopping;
    expect(state(id)).toBe("stopped");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(last().options.reference).toBe("ref-one");
  });

  test("open gets the stored reference after the process crashed during a turn", async () => {
    const { running, report, sessions, last, state } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    report({ type: "exited", code: 1, signal: null });
    expect(state(id)).toBe("error");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(last().options.reference).toBe("ref-one");
  });

  test("open gets the stored reference after the server stopped and a new one started on the database", async () => {
    const first = await withReference();
    await first.sessions.close();
    const second = setup({ db: first.db, clock: first.clock });
    second.sessions.send({ session: first.id, text: "again" });
    await tick();
    expect(second.last().options.reference).toBe("ref-one");
  });

  test("a conversation that is gone clears the reference, fails the turn, and closes the agent", async () => {
    const { running, report, sessions, db, logs, items, state, last, opened } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    const [adapter] = opened;
    report({ type: "conversation-gone" });
    expect(stored(db, id)).toBeNull();
    expect(logs).toContain(
      `Cleared the agent's reference for session ${id}: the agent could not find its conversation`,
    );
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(adapter?.closes).toBe(1);
    adapter?.options.report({ type: "exited", code: 0, signal: null });
    adapter?.options.report({ type: "turn-ended", outcome: "done" });
    expect(opened).toHaveLength(1);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBeUndefined();
  });

  test("a conversation that is gone while a stop is asked for ends the turn as stopped", async () => {
    const { running, report, sessions, state, items } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    const stopping = sessions.stop({ session: id });
    report({ type: "conversation-gone" });
    await stopping;
    expect(state(id)).toBe("stopped");
    expect(items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
  });

  test("a database error while storing a reference is escalated", async () => {
    const { running, report, failed, db } = setup();
    await running();
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE OF agent_reference ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    report({ type: "reference", reference: "ref-one" });
    expect(failed).toHaveLength(1);
  });

  test("a database error while clearing a reference is escalated", async () => {
    const { running, report, failed, db } = setup();
    await running();
    report({ type: "reference", reference: "ref-one" });
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE OF agent_reference ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    report({ type: "conversation-gone" });
    expect(failed).toHaveLength(1);
  });
});

describe("closing an idle agent", () => {
  const idleLines = (logs: string[]) => logs.filter((line) => line.startsWith("Closed the agent"));

  async function afterTurn() {
    const test = setup();
    const id = await test.running();
    test.report({ type: "reference", reference: "ref-one" });
    test.report({ type: "turn-ended", outcome: "done" });
    return { ...test, id };
  }

  test("the agent is closed once the time has passed after a turn, with no change to the session", async () => {
    const { id, clock, opened, logs, items, state, sessions, last } = await afterTurn();
    const before = items(id);
    clock.advance(idleCloseMs - 1);
    expect(opened[0]?.closes).toBe(0);
    clock.advance(1);
    expect(opened[0]?.closes).toBe(1);
    expect(idleLines(logs)).toEqual([
      `Closed the agent of session ${id}: it was idle after its turn ended`,
    ]);
    expect(items(id)).toEqual(before);
    expect(state(id)).toBe("done");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBe("ref-one");
  });

  test("a new turn cancels the timer, and the turn's end starts it again", async () => {
    const { id, clock, opened, sessions, report, logs } = await afterTurn();
    clock.advance(idleCloseMs - 1);
    sessions.send({ session: id, text: "again" });
    await tick();
    clock.advance(idleCloseMs * 2);
    expect(opened[0]?.closes).toBe(0);
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(idleCloseMs - 1);
    expect(opened[0]?.closes).toBe(0);
    clock.advance(1);
    expect(opened[0]?.closes).toBe(1);
    expect(idleLines(logs)).toHaveLength(1);
  });

  test("nothing from the closed agent counts, and a process that exited earlier is not closed again", async () => {
    const { clock, opened, report, logs } = await afterTurn();
    report({ type: "exited", code: 0, signal: null });
    clock.advance(idleCloseMs);
    expect(idleLines(logs)).toEqual([]);
    expect(opened[0]?.closes).toBe(0);
  });

  test("a stopped server leaves no timer to close the agent again", async () => {
    const { sessions, clock, opened } = await afterTurn();
    await sessions.close();
    clock.advance(idleCloseMs);
    expect(opened[0]?.closes).toBe(1);
  });
});

describe("requests", () => {
  const approval = (fields: Record<string, unknown> = {}) => ({
    kind: "approval",
    title: "Run a command",
    reason: null,
    subject: { kind: "command", command: "make" },
    choices: [
      { id: "yes", label: "Allow", allows: true },
      { id: "no", label: "Deny", allows: false },
    ],
    ...fields,
  });
  const questions = {
    kind: "question",
    questions: [
      {
        text: "Which one?",
        header: null,
        options: [
          { label: "first-option", description: null },
          { label: "second-option", description: null },
        ],
        multiple: false,
        written: true,
      },
      {
        text: "Which ones?",
        header: "Checks",
        options: [
          { label: "lint", description: null },
          { label: "tests", description: "The fast ones" },
        ],
        multiple: true,
        written: false,
      },
    ],
  };
  const allow = { kind: "approval", choice: "yes" } as const;

  async function asking(requests: Record<string, unknown>, options: { db?: DatabaseSync } = {}) {
    const context = setup(options);
    const id = await context.running();
    for (const [key, details] of Object.entries(requests)) {
      context.report({ type: "request", key, details: details as Record<string, unknown> });
    }
    const requestItems = () =>
      context.items(id).filter((item) => item.kind === "request") as Extract<
        KnownItem,
        { kind: "request" }
      >[];
    const requestId = (index = 0) => requestItems()[index]?.request as string;
    const data = () => context.directory.get("session", id)?.data;
    const answer = (request: string, answer: unknown) =>
      context.sessions.answer({ session: id, request, answer } as Parameters<
        Sessions["answer"]
      >[0]);
    return { ...context, id, requestItems, requestId, data, answer };
  }

  test("a request is added open, and makes the session needs-you with its summary", async () => {
    const { id, requestItems, data, sessions, clock, logs, state } = await asking({
      r: approval(),
    });
    const [item] = requestItems();
    expect(item).toMatchObject({ kind: "request", details: approval(), outcome: "open" });
    expect(item?.request).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(item?.request).toHaveLength(36);
    expect(state(id)).toBe("needs-you");
    expect(data()?.request).toEqual({
      id: item?.request,
      kind: "approval",
      at: clock.time,
      seq: item?.seq,
    });
    const page = sessions.fetch({ session: id, before: (item?.seq ?? 0) + 1 });
    expect(page.items.at(-1)).toMatchObject({ kind: "request", request: item?.request });
    expect(logs).toContain(`Opened the approval ${item?.request} in session ${id}`);
  });

  test("an answer closes the request with the choice, sets working, and reaches the adapter after the reply", async () => {
    const { id, requestId, requestItems, answer, last, data, state, logs } = await asking({
      r: approval(),
    });
    const request = requestId();
    expect(answer(request, allow)).toEqual({});
    expect(last().answers).toEqual([]);
    expect(requestItems()[0]).toMatchObject({
      outcome: "answered",
      choice: { label: "Allow", allows: true },
    });
    expect(state(id)).toBe("working");
    expect(data()?.request).toBeNull();
    await tick();
    expect(last().answers).toEqual([{ key: "r", answer: allow }]);
    expect(logs).toContain(`Closed the approval ${request} in session ${id} as answered`);
    expect(logs.join("\n")).not.toMatch(/Allow|make|yes/);
  });

  test("a question is answered with its answers, or dismissed", async () => {
    const answered = await asking({ q: questions });
    const answers = [
      { chosen: ["first-option"], written: "and more" },
      { chosen: ["lint", "tests"], written: null },
    ];
    answered.answer(answered.requestId(), { kind: "question", answers });
    expect(answered.requestItems()[0]).toMatchObject({ outcome: "answered", answers });

    const dismissed = await asking({ q: questions });
    dismissed.answer(dismissed.requestId(), { kind: "question", answers: null });
    const [item] = dismissed.requestItems();
    expect(item).toMatchObject({ outcome: "dismissed" });
    expect(item).not.toHaveProperty("answers");
    expect(dismissed.state(dismissed.id)).toBe("working");
    await tick();
    expect(dismissed.last().answers).toEqual([
      { key: "q", answer: { kind: "question", answers: null } },
    ]);
  });

  test("a withdrawn request is cancelled, the adapter gets no answer, and the session works on", async () => {
    const { id, report, requestItems, requestId, answer, last, state, dropped } = await asking({
      r: approval(),
    });
    report({ type: "request-withdrawn", key: "r" });
    expect(requestItems()[0]).toMatchObject({ outcome: "cancelled" });
    expect(state(id)).toBe("working");
    expect(refusalOf(() => answer(requestId(), allow))).toMatchObject({
      code: "request_closed",
    });
    await tick();
    expect(last().answers).toEqual([]);
    expect(dropped(id)).toEqual([]);
  });

  test("requests answered in any order: the session's request names the oldest still open", async () => {
    const { id, requestId, answer, data, state } = await asking({ a: approval(), b: approval() });
    const [first, second] = [requestId(0), requestId(1)];
    expect(data()?.request?.id).toBe(first);
    answer(second, allow);
    expect(state(id)).toBe("needs-you");
    expect(data()?.request?.id).toBe(first);
    answer(first, allow);
    expect(state(id)).toBe("working");
    expect(data()?.request).toBeNull();
  });

  test.each([
    ["done", { type: "turn-ended", outcome: "done" }, "done"],
    ["failed", { type: "turn-ended", outcome: "failed", error: "Broke" }, "error"],
    ["interrupted", { type: "turn-ended", outcome: "interrupted" }, "stopped"],
    ["exited", { type: "exited", code: 1, signal: null }, "error"],
  ] as const)(
    "a turn that ends %s cancels every open request in the settling's one commit",
    async (_, end, endState) => {
      const { id, report, requestItems, sessions, state, data } = await asking({
        a: approval(),
        b: questions,
      });
      const changes: TimelineItem[][] = [];
      sessions.subscribe({ session: id }, (change) => changes.push(change.items));
      report(end as AdapterEvent);
      expect(requestItems().map((item) => item.outcome)).toEqual(["cancelled", "cancelled"]);
      expect(state(id)).toBe(endState);
      expect(data()?.request).toBeNull();
      expect(changes).toHaveLength(1);
      expect(changes[0]?.filter((item) => item.kind === "request")).toHaveLength(2);
    },
  );

  test("a stop cancels the open requests at once, then interrupts, and a later answer is refused", async () => {
    const { id, sessions, report, requestItems, requestId, answer, last, state, directory } =
      await asking({ r: approval() });
    const states: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) {
        if (entity.kind === "session" && entity.id === id) states.push(entity.data.state);
      }
    });
    const stopping = sessions.stop({ session: id });
    expect(requestItems()[0]).toMatchObject({ outcome: "cancelled" });
    expect(states).toEqual(["working"]);
    expect(last().interrupts).toBe(1);
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(state(id)).toBe("stopped");
    expect(refusalOf(() => answer(requestId(), allow))).toMatchObject({
      code: "request_closed",
    });
    await tick();
    expect(last().answers).toEqual([]);
  });

  test("a request open when the server stops is cancelled at the next start, with an interrupted turn", async () => {
    const first = await asking({ r: approval() });
    const request = first.requestId();
    await first.sessions.close();
    expect(first.state(first.id)).toBe("needs-you");

    const next = setup({ db: first.db, clock: first.clock });
    expect(next.state(first.id)).toBe("stopped");
    expect(next.directory.get("session", first.id)?.data.request).toBeNull();
    const list = next.items(first.id);
    expect(list.find((item) => item.kind === "request")).toMatchObject({ outcome: "cancelled" });
    expect(list.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.logs).toContain(
      `Closed the approval ${request} in session ${first.id} as cancelled`,
    );
  });

  test("a session waiting on a request counts as running: a send is busy, and the idle close waits", async () => {
    const { id, sessions, clock, last } = await asking({ r: approval() });
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    clock.advance(idleCloseMs * 2);
    expect(last().closes).toBe(0);
  });

  describe("checking an answer", () => {
    test.each([
      ["an answer of the other kind", allow],
      ["a choice the approval does not offer", { kind: "approval", choice: "maybe" }],
    ])("an approval refuses %s, and stays open", async (_, given) => {
      const { requestId, requestItems, answer, last } = await asking({ r: approval() });
      const refused = refusalOf(() =>
        answer(requestId(), given === allow ? { kind: "question", answers: null } : given),
      );
      expect(refused.code).toBe("invalid_params");
      expect(refused.message).not.toContain("maybe");
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });

    const fitting = [
      { chosen: ["first-option"], written: null },
      { chosen: ["lint"], written: null },
    ];
    test.each([
      ["an approval's answer", allow],
      ["too few entries", [fitting[0]]],
      ["too many entries", [...fitting, fitting[1]]],
      ["a label not among its options", [{ chosen: ["secret-label"], written: null }, fitting[1]]],
      ["a label twice", [fitting[0], { chosen: ["lint", "lint"], written: null }]],
      [
        "two labels where one is allowed",
        [{ chosen: ["first-option", "second-option"], written: null }, fitting[1]],
      ],
      [
        "a written answer where none is allowed",
        [fitting[0], { chosen: [], written: "secret text" }],
      ],
      ["an empty entry", [{ chosen: [], written: null }, fitting[1]]],
    ])("a question refuses %s, without quoting it, and stays open", async (_, given) => {
      const { requestId, requestItems, answer, last } = await asking({ q: questions });
      const refused = refusalOf(() =>
        answer(requestId(), Array.isArray(given) ? { kind: "question", answers: given } : given),
      );
      expect(refused.code).toBe("invalid_params");
      expect(refused.message).not.toMatch(/secret|first-option|second-option|lint/);
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });

    test.each([
      [
        "one option and a written answer",
        [{ chosen: ["first-option"], written: "also" }, fitting[1]],
      ],
      ["only a written answer", [{ chosen: [], written: "my own" }, fitting[1]]],
      [
        "several options where several are allowed",
        [fitting[0], { chosen: ["lint", "tests"], written: null }],
      ],
    ])("a question takes %s", async (_, given) => {
      const { requestId, requestItems, answer } = await asking({ q: questions });
      answer(requestId(), { kind: "question", answers: given });
      expect(requestItems()[0]).toMatchObject({ outcome: "answered", answers: given });
    });

    test("an unknown request, or one of another session, is not found; a closed one is request_closed", async () => {
      const first = await asking({ r: approval() });
      const other = first.sessions.start({ project: projectId, agent: "test" }).session.id;
      expect(
        refusalOf(() =>
          first.sessions.answer({ session: other, request: first.requestId(), answer: allow }),
        ),
      ).toMatchObject({ code: "not_found" });
      expect(refusalOf(() => first.answer("no-such-request", allow))).toMatchObject({
        code: "not_found",
      });
      const userItem = first.items(first.id)[0]?.id as string;
      expect(refusalOf(() => first.answer(userItem, allow))).toMatchObject({ code: "not_found" });
      first.answer(first.requestId(), allow);
      expect(refusalOf(() => first.answer(first.requestId(), allow))).toEqual({
        code: "request_closed",
        message: "The request is no longer open: it was answered, dismissed or cancelled",
      });
    });

    test("two answers in the same tick: one commits, the other is request_closed, and the adapter is called once", async () => {
      const { requestId, requestItems, answer, last } = await asking({ r: approval() });
      const request = requestId();
      const results = [
        () => answer(request, allow),
        () => answer(request, { kind: "approval", choice: "no" }),
      ].map((call) => {
        try {
          return call();
        } catch (error) {
          return (error as MethodError).code;
        }
      });
      expect(results).toEqual([{}, "request_closed"]);
      expect(requestItems()[0]).toMatchObject({ choice: { label: "Allow", allows: true } });
      await tick();
      expect(last().answers).toEqual([{ key: "r", answer: allow }]);
    });

    test("an answer is not handed to the agent when its process ended before the hand-off, nor to the next one", async () => {
      const { id, requestId, answer, report, opened, sessions } = await asking({ r: approval() });
      const asked = opened[0];
      answer(requestId(), allow);
      report({ type: "exited", code: 1, signal: null });
      await tick();
      expect(asked?.answers).toEqual([]);
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
      expect(opened.map((session) => session.answers)).toEqual([[], []]);
    });
  });

  describe("requests the server drops", () => {
    test.each([
      [
        "details that fail the schema",
        [{ type: "request", key: "r", details: { kind: "secret" } }],
      ],
      [
        "nine choices",
        [
          {
            type: "request",
            key: "r",
            details: approval({
              choices: Array.from({ length: 9 }, (_, index) => ({
                id: `c${index}`,
                label: `Choice ${index}`,
                allows: index === 0,
              })),
            }),
          },
        ],
      ],
      ["no key", [{ type: "request", details: approval() }]],
      [
        "a key of 1,025 characters",
        [{ type: "request", key: "k".repeat(1025), details: approval() }],
      ],
      [
        "a key already used",
        [
          { type: "request", key: "r", details: approval() },
          { type: "request", key: "r", details: approval() },
        ],
      ],
    ])("a request with %s is dropped, logged, and fails the turn", async (_, events) => {
      const { running, report, items, state, last, dropped, logs } = setup();
      const id = await running();
      for (const event of events) report(event as AdapterEvent);
      const requests = items(id).filter((item) => item.kind === "request");
      expect(
        requests.every((item) => item.kind === "request" && item.outcome === "cancelled"),
      ).toBe(true);
      expect(requests.length).toBe(events.length - 1);
      expect(dropped(id)).toHaveLength(1);
      expect(last().interrupts).toBe(1);
      expect(last().closes).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
      expect(logs.join("\n")).not.toContain("Choice");
    });

    test("a key of 1,024 characters is taken", async () => {
      const { requestItems } = await asking({ ["k".repeat(1024)]: approval() });
      expect(requestItems()).toHaveLength(1);
    });

    test("the agent of a failed turn is closed, so what it reports late never reaches the next turn", async () => {
      const { running, report, opened, sessions, state, items } = setup();
      const id = await running();
      report({ type: "request", key: "r", details: { kind: "secret" } });
      expect(state(id)).toBe("error");
      const failed = opened[0];
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
      failed?.options.report({ type: "turn-ended", outcome: "interrupted" });
      expect(state(id)).toBe("working");
      expect(items(id).at(-1)).toMatchObject({ kind: "user", text: "again" });
    });

    test("a request while the turn stops is dropped, and the turn ends stopped", async () => {
      const { running, report, sessions, items, state, dropped, last } = setup();
      const id = await running();
      const stopping = sessions.stop({ session: id });
      report({ type: "request", key: "r", details: approval() });
      report({ type: "request", key: "r2", details: { kind: "secret" } });
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(state(id)).toBe("working");
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a request while the turn stops`,
        `Dropped an event of session ${id}: a request while the turn stops`,
      ]);
      report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      expect(state(id)).toBe("stopped");
      expect(last().closes).toBe(0);
    });

    test("a request while no turn runs is dropped and logged", async () => {
      const { running, report, items, state, dropped } = setup();
      const id = await running();
      report({ type: "turn-ended", outcome: "done" });
      report({ type: "request", key: "r", details: approval() });
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(state(id)).toBe("done");
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a request while no turn runs`,
      ]);
    });

    test("a withdrawal of an unknown key or of a closed request is dropped and logged, and changes nothing else", async () => {
      const { id, report, answer, requestId, state, dropped, last } = await asking({
        a: approval(),
        b: approval(),
      });
      answer(requestId(0), allow);
      report({ type: "request-withdrawn", key: "a" });
      report({ type: "request-withdrawn", key: "never" });
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a withdrawal of a request no longer open`,
        `Dropped an event of session ${id}: a withdrawal of a key it does not know`,
      ]);
      expect(state(id)).toBe("needs-you");
      expect(last().interrupts).toBe(0);
    });

    test("dropped withdrawals are logged within the limit of 10 a turn", async () => {
      const { id, report, logs, dropped } = await asking({ r: approval() });
      for (let index = 0; index < 15; index++) {
        report({ type: "request-withdrawn", key: `never-${index}` });
      }
      expect(dropped(id)).toHaveLength(10);
      report({ type: "turn-ended", outcome: "done" });
      expect(logs).toContain(`Dropped 5 more events of session ${id}, past the first 10 it logged`);
    });

    test("a 17th open request is not shown: the turn fails and its 16 requests are cancelled", async () => {
      const { running, report, items, state, last } = setup();
      const id = await running();
      for (let index = 1; index <= 17; index++) {
        report({ type: "request", key: `r${index}`, details: approval() });
        if (index === 16) expect(state(id)).toBe("needs-you");
      }
      const requests = items(id).filter((item) => item.kind === "request");
      expect(requests).toHaveLength(16);
      expect(
        requests.every((item) => item.kind === "request" && item.outcome === "cancelled"),
      ).toBe(true);
      expect(last().interrupts).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "The agent asked for more than 16 answers at once",
      });
    });
  });

  describe("database errors", () => {
    test("a request whose commit fails is escalated, and the turn fails as for a request nobody can see", async () => {
      const { running, report, items, state, last, failed, db } = setup();
      const id = await running();
      db.exec(
        `CREATE TEMP TRIGGER refuse BEFORE INSERT ON timeline_items WHEN NEW.body LIKE '%"kind":"request"%' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      report({ type: "request", key: "r", details: approval() });
      expect(failed).toHaveLength(1);
      expect(last().interrupts).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(items(id).at(-1)).toMatchObject({
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
    });

    test("an answer whose commit fails is escalated and thrown, the request stays open, and the adapter gets nothing", async () => {
      const { id, requestId, requestItems, answer, failed, db, state, last } = await asking({
        r: approval(),
      });
      db.exec(
        "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON timeline_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );
      expect(() => answer(requestId(), allow)).toThrow("refused");
      expect(failed).toHaveLength(1);
      expect(state(id)).toBe("needs-you");
      db.exec("DROP TRIGGER refuse");
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });
  });
});

async function failureOf(call: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await call;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

const commandApproval = {
  kind: "approval",
  title: "Run a command",
  reason: null,
  subject: { kind: "command", command: "make" },
  choices: [
    { id: "yes", label: "Allow", allows: true },
    { id: "no", label: "Deny", allows: false },
  ],
};

const everyOffer = (modes: readonly PermissionMode[]): OfferedMode[] =>
  modes.map((mode) => ({ mode, enforcedBy: "agent" }));

describe("a session's mode at start", () => {
  const storedMode = (db: DatabaseSync, id: string) =>
    db.prepare("SELECT mode FROM sessions WHERE id = ?").get(id)?.mode;

  test("a session starts in the default mode, which is stored and shown", () => {
    const { sessions, db, directory } = setup({ defaultMode: "accept-edits" });
    const { session } = sessions.start({ project: projectId, agent: "test" });
    expect(session.data.mode).toBe("accept-edits");
    expect(directory.get("session", session.id)?.data.mode).toBe("accept-edits");
    expect(storedMode(db, session.id)).toBe("accept-edits");
  });

  test("the default is read at each start", () => {
    const { sessions, defaults } = setup();
    defaults.mode = "ask";
    const first = sessions.start({ project: projectId, agent: "test" }).session;
    defaults.mode = "auto";
    const second = sessions.start({ project: projectId, agent: "test" }).session;
    expect([first.data.mode, second.data.mode]).toEqual(["ask", "auto"]);
  });

  test.each<[PermissionMode, PermissionMode[], PermissionMode]>([
    ["full-access", ["ask", "accept-edits", "auto", "full-access"], "full-access"],
    ["auto", ["ask", "accept-edits", "auto", "full-access"], "auto"],
    ["auto", ["ask", "accept-edits", "full-access"], "accept-edits"],
    ["auto", ["ask", "full-access"], "ask"],
    ["full-access", ["ask", "accept-edits"], "accept-edits"],
    ["ask", ["accept-edits", "full-access"], "accept-edits"],
    ["accept-edits", ["auto", "full-access"], "auto"],
    ["ask", ["full-access"], "full-access"],
    ["full-access", ["ask"], "ask"],
  ])(
    "with the default %s and an agent that offers %j a session starts in %s",
    (preferred, offered, chosen) => {
      const { sessions } = setup({ defaultMode: preferred, offered: everyOffer(offered) });
      expect(sessions.start({ project: projectId, agent: "test" }).session.data.mode).toBe(chosen);
    },
  );

  test("a mode the client names and the agent offers is used, whatever the default is", () => {
    const { sessions, directory } = setup({ defaultMode: "full-access" });
    const { session } = sessions.start({ project: projectId, agent: "test", mode: "ask" });
    expect(session.data.mode).toBe("ask");
    expect(directory.get("session", session.id)?.data.mode).toBe("ask");
  });

  test("a mode the agent does not offer is refused with mode_unavailable, and no session is made", () => {
    const { sessions, db, directory } = setup({
      offered: everyOffer(["ask", "accept-edits", "full-access"]),
    });
    const seq = directory.seq;
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "auto" })),
    ).toEqual({
      code: "mode_unavailable",
      message: 'The agent "test" does not offer the mode auto',
    });
    expect(sessions.size).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect(directory.seq).toBe(seq);
  });

  test("a mode the client names is never mapped to another, even when the default would do", () => {
    const { sessions } = setup({
      defaultMode: "ask",
      offered: everyOffer(["ask", "full-access"]),
    });
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "accept-edits" }))
        .code,
    ).toBe("mode_unavailable");
  });

  test("the check refuses the mode with the project and the agent, and gives the mode a start would use", () => {
    const { sessions } = setup({
      defaultMode: "auto",
      offered: everyOffer(["ask", "full-access"]),
    });
    expect(sessions.checkStart({ project: projectId, agent: "test" }).mode).toBe("ask");
    expect(
      refusalOf(() => sessions.checkStart({ project: projectId, agent: "test", mode: "auto" }))
        .code,
    ).toBe("mode_unavailable");
    expect(
      refusalOf(() => sessions.checkStart({ project: "nope", agent: "test", mode: "auto" })).code,
    ).toBe("not_found");
    expect(
      refusalOf(() => sessions.checkStart({ project: projectId, agent: "other", mode: "auto" }))
        .code,
    ).toBe("unknown_agent");
  });

  test("an agent that has refused every mode offers none, and a start is refused", async () => {
    const { sessions, modes } = setup({ offered: everyOffer(["full-access"]) });
    modes.narrow("test", "full-access", "No.");
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "test" }))).toEqual({
      code: "mode_unavailable",
      message: 'The agent "test" offers no permission mode now',
    });
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "full-access" }))
        .code,
    ).toBe("mode_unavailable");
  });

  test("saved modes change only as declared by the session adapter", () => {
    const first = setup();
    const { id } = first.sessions.start({ project: projectId, agent: "test", mode: "ask" }).session;
    const plain = setup({ db: first.db });
    expect(plain.directory.get("session", id)?.data.mode).toBe("ask");
    expect(plain.items(id)).toEqual([]);
    const unavailable = setup({
      db: first.db,
      offered: [{ mode: "ask", enforcedBy: "agent" }],
      reopenMode: () => ({ mode: "auto", text: "Use auto." }),
    });
    expect(unavailable.directory.get("session", id)?.data.mode).toBe("ask");
    expect(unavailable.items(id)).toEqual([]);
    const mapped = setup({
      db: first.db,
      offered: [{ mode: "auto", enforcedBy: "agent" }],
      reopenMode: (mode) => (mode === "ask" ? { mode: "auto", text: "Use auto." } : undefined),
    });
    expect(mapped.directory.get("session", id)?.data.mode).toBe("auto");
    expect(mapped.items(id)).toMatchObject([{ kind: "notice", text: "Use auto." }]);
  });

  test("a stored session keeps its mode across a restart, and a mode off the ladder is read as ask", () => {
    const first = setup();
    const a = first.sessions.start({
      project: projectId,
      agent: "test",
      mode: "accept-edits",
    }).session;
    const b = first.sessions.start({ project: projectId, agent: "test" }).session;
    first.db.prepare("UPDATE sessions SET mode = 'plan' WHERE id = ?").run(b.id);
    const next = setup({ db: first.db });
    expect(next.directory.get("session", a.id)?.data.mode).toBe("accept-edits");
    expect(next.directory.get("session", b.id)?.data.mode).toBe("ask");
  });

  test("a session opens its adapter with its mode", async () => {
    const { sessions, last } = setup({ defaultMode: "accept-edits" });
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(last().options.mode).toBe("accept-edits");
  });
});

describe("switching a session's mode", () => {
  const storedMode = (db: DatabaseSync, id: string) =>
    db.prepare("SELECT mode FROM sessions WHERE id = ?").get(id)?.mode;
  const shownMode = (context: ReturnType<typeof setup>, id: string) =>
    context.directory.get("session", id)?.data.mode;

  test("a switch with an adapter session open waits for the adapter, then stores and shows the mode", async () => {
    const context = setup();
    const { sessions, running, last, db, directory, logs } = context;
    const id = await running();
    const seq = directory.seq;
    await expect(sessions.setMode({ session: id, mode: "ask" })).resolves.toEqual({});
    expect(last().switches).toEqual(["ask"]);
    expect(storedMode(db, id)).toBe("ask");
    expect(shownMode(context, id)).toBe("ask");
    expect(directory.seq).toBe(seq + 1);
    expect(logs).toContain(`Set the mode of session ${id} to ask`);
  });

  test("the mode is stored only once the adapter has switched", async () => {
    const context = setup();
    const { sessions, running, manual, pending, db, directory, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    let replied = false;
    const switching = sessions.setMode({ session: id, mode: "ask" }).then(() => (replied = true));
    await tick();
    expect(pending.map((call) => call.mode)).toEqual(["ask"]);
    expect(replied).toBe(false);
    expect(storedMode(db, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    pending[0]?.settle({ outcome: "switched" });
    await switching;
    expect(storedMode(db, id)).toBe("ask");
    expect(logs.filter((line) => line.startsWith("Set the mode"))).toHaveLength(1);
  });

  test("a switch during a turn leaves the turn and its open requests alone", async () => {
    const { sessions, running, report, items, state } = setup();
    const id = await running();
    report({
      type: "request",
      key: "r",
      details: commandApproval,
    });
    await sessions.setMode({ session: id, mode: "accept-edits" });
    expect(state(id)).toBe("needs-you");
    expect(items(id).find((item) => item.kind === "request")).toMatchObject({ outcome: "open" });
  });

  test("a mode the next open uses is the one switched to", async () => {
    const { sessions, running, report, clock, opened } = setup();
    const id = await running();
    await sessions.setMode({ session: id, mode: "ask" });
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(idleCloseMs);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened.map((record) => record.options.mode)).toEqual(["full-access", "ask"]);
  });

  test("a refusal fails with mode_unavailable and the refusal's text, cut, and leaves the stored mode", async () => {
    const context = setup();
    const { sessions, running, manual, pending, db, directory, modes, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    await tick();
    pending[0]?.settle({ outcome: "refused", text: "🐋".repeat(2000) });
    const { code, message } = await failure;
    expect(code).toBe("mode_unavailable");
    expect(Array.from(message)).toHaveLength(1024);
    expect(message.endsWith("…")).toBe(true);
    expect(storedMode(db, id)).toBe("full-access");
    expect(shownMode(context, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    expect(modes.offers("test", "ask")).toBe(false);
    expect(logs.filter((line) => line.startsWith("Stopped offering"))).toHaveLength(1);
    expect(logs.some((line) => line.startsWith("Set the mode"))).toBe(false);
  });

  test("a mode the agent refused leaves the agent's list and the starts, until a new AgentModes", async () => {
    const { sessions, running, manual, pending, modes } = setup({ defaultMode: "ask" });
    manual.switches = true;
    const id = await running();
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    await tick();
    pending[0]?.settle({ outcome: "refused", text: "No." });
    await failure;
    expect(modes.offered("test").map((offer) => offer.mode)).toEqual([
      "accept-edits",
      "auto",
      "full-access",
    ]);
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "ask" })).code,
    ).toBe("mode_unavailable");
    expect(sessions.start({ project: projectId, agent: "test" }).session.data.mode).toBe(
      "accept-edits",
    );
    expect((await failureOf(sessions.setMode({ session: id, mode: "ask" }))).code).toBe(
      "mode_unavailable",
    );
    expect(pending).toHaveLength(1);
  });

  test("an agent that does not switch within 10 seconds fails with timed_out, and the stored mode stays", async () => {
    const context = setup();
    const { sessions, running, manual, clock, db, directory, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    let failed = false;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" })).then((result) => {
      failed = true;
      return result;
    });
    clock.advance(modeSwitchMs - 1);
    await tick();
    expect(failed).toBe(false);
    clock.advance(1);
    expect(await failure).toEqual({
      code: "timed_out",
      message: "The agent did not switch to the mode ask within 10 seconds",
    });
    expect(storedMode(db, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    expect(logs.some((line) => line.startsWith("Set the mode"))).toBe(false);
  });

  describe("a switch that finishes after the call gave up on it", () => {
    const timedOut = async (context: ReturnType<typeof setup>, id: string) => {
      const failure = failureOf(context.sessions.setMode({ session: id, mode: "full-access" }));
      context.clock.advance(modeSwitchMs);
      expect((await failure).code).toBe("timed_out");
    };

    test("one that switched closes the adapter session once, so the next send opens in the stored mode", async () => {
      const context = setup({ defaultMode: "ask" });
      const { sessions, running, manual, pending, db, opened, items, state, logs } = context;
      manual.switches = true;
      const id = await running();
      await timedOut(context, id);
      expect(opened[0]?.closes).toBe(0);
      pending[0]?.settle({ outcome: "switched" });
      await tick();
      expect(opened[0]?.closes).toBe(1);
      expect(storedMode(db, id)).toBe("ask");
      expect(shownMode(context, id)).toBe("ask");
      expect(logs).toContain(
        `Closed the agent of session ${id}: its mode switch finished after the server gave up on it`,
      );
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: lateSwitchText,
      });
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened.map((record) => record.options.mode)).toEqual(["ask", "ask"]);
      expect(opened[0]?.closes).toBe(1);
    });

    test("one that switched an idle adapter session closes it, and the session stays as its turn ended", async () => {
      const context = setup({ defaultMode: "ask" });
      const { running, manual, pending, report, opened, state } = context;
      manual.switches = true;
      const id = await running();
      report({ type: "turn-ended", outcome: "done" });
      await timedOut(context, id);
      pending[0]?.settle({ outcome: "switched" });
      await tick();
      expect(opened[0]?.closes).toBe(1);
      expect(state(id)).toBe("done");
    });

    test("one that switched an adapter session that was replaced closes nothing", async () => {
      const context = setup({ defaultMode: "ask" });
      const { sessions, running, manual, pending, report, opened } = context;
      manual.switches = true;
      const id = await running();
      await timedOut(context, id);
      report({ type: "exited", code: 1, signal: null });
      sessions.send({ session: id, text: "again" });
      await tick();
      pending[0]?.settle({ outcome: "switched" });
      await tick();
      expect(opened.map((record) => record.closes)).toEqual([0, 0]);
    });

    test("a refusal or a failure closes, narrows and stores nothing", async () => {
      for (const result of [
        { outcome: "refused", text: "No." },
        { outcome: "failed", text: "Gone." },
      ] as const) {
        const context = setup({ defaultMode: "ask" });
        const { running, manual, pending, db, opened, modes, directory, state } = context;
        manual.switches = true;
        const id = await running();
        await timedOut(context, id);
        const seq = directory.seq;
        pending[0]?.settle(result);
        await tick();
        expect(opened[0]?.closes).toBe(0);
        expect(modes.offers("test", "full-access")).toBe(true);
        expect(storedMode(db, id)).toBe("ask");
        expect(state(id)).toBe("working");
        expect(directory.seq).toBe(seq);
      }
    });

    test("a rejection closes and stores nothing, and escalates nothing", async () => {
      const context = setup({ defaultMode: "ask" });
      const { running, manual, pending, db, opened, failed, logs } = context;
      manual.switches = true;
      const id = await running();
      await timedOut(context, id);
      pending[0]?.reject(new Error("The pipe broke"));
      await tick();
      expect(opened[0]?.closes).toBe(0);
      expect(storedMode(db, id)).toBe("ask");
      expect(failed).toEqual([]);
      expect(logs).toContain(
        `The late mode switch of session ${id} to full-access failed: "The pipe broke"`,
      );
    });
  });

  test("a timed-out switch does not narrow the agent, and the session can switch again", async () => {
    const { sessions, running, manual, clock, modes, db } = setup();
    manual.switches = true;
    const id = await running();
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    clock.advance(modeSwitchMs);
    await failure;
    expect(modes.offers("test", "ask")).toBe(true);
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a switch the adapter answers cancels the time-out", async () => {
    const { sessions, running, clock, db } = setup();
    const id = await running();
    await sessions.setMode({ session: id, mode: "ask" });
    clock.advance(modeSwitchMs * 2);
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a second switch of one session while one runs fails with session_busy, and the first goes on", async () => {
    const { sessions, running, manual, pending, db } = setup();
    manual.switches = true;
    const id = await running();
    const first = sessions.setMode({ session: id, mode: "ask" });
    expect(await failureOf(sessions.setMode({ session: id, mode: "accept-edits" }))).toMatchObject({
      code: "session_busy",
    });
    expect(pending).toHaveLength(1);
    pending[0]?.settle({ outcome: "switched" });
    await first;
    expect(storedMode(db, id)).toBe("ask");
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "accept-edits" });
    expect(storedMode(db, id)).toBe("accept-edits");
  });

  test("the switch that runs is not counted against another session", async () => {
    const { sessions, running, manual, pending } = setup();
    manual.switches = true;
    const a = await running();
    const b = await running();
    const first = sessions.setMode({ session: a, mode: "ask" });
    const second = sessions.setMode({ session: b, mode: "ask" });
    await tick();
    expect(pending).toHaveLength(2);
    for (const call of pending) call.settle({ outcome: "switched" });
    await Promise.all([first, second]);
  });

  test("a refused or timed-out switch frees the session for the next", async () => {
    const { sessions, running, manual, pending, db } = setup();
    manual.switches = true;
    const id = await running();
    const refused = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    pending[0]?.settle({ outcome: "refused", text: "No." });
    await refused;
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "accept-edits" });
    expect(storedMode(db, id)).toBe("accept-edits");
  });

  test("a mode the agent does not offer is refused with mode_unavailable, and the adapter is not asked", async () => {
    const { sessions, running, last } = setup({ offered: everyOffer(["ask", "full-access"]) });
    const id = await running();
    expect(await failureOf(sessions.setMode({ session: id, mode: "auto" }))).toEqual({
      code: "mode_unavailable",
      message: 'The agent "test" does not offer the mode auto',
    });
    expect(last().switches).toEqual([]);
  });

  test("a session that does not exist is not_found", async () => {
    const { sessions } = setup();
    expect(await failureOf(sessions.setMode({ session: "nope", mode: "ask" }))).toEqual({
      code: "not_found",
      message: 'No session has the id "nope"',
    });
  });

  test("with no adapter session open the mode is stored at once, and the next open gets it", async () => {
    const context = setup();
    const { sessions, db, directory, logs, opened, last } = context;
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const seq = directory.seq;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
    expect(shownMode(context, id)).toBe("ask");
    expect(directory.seq).toBe(seq + 1);
    expect(logs).toContain(`Set the mode of session ${id} to ask`);
    expect(opened).toHaveLength(0);
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(last().options.mode).toBe("ask");
    expect(last().switches).toEqual([]);
  });

  test("an adapter session still being opened is waited for, and then switched", async () => {
    const { sessions, failures, db, opened, last } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    let switched = false;
    const switching = sessions.setMode({ session: id, mode: "ask" }).then(() => (switched = true));
    await tick();
    expect(switched).toBe(false);
    expect(storedMode(db, id)).toBe("full-access");
    release();
    await switching;
    expect(opened).toHaveLength(1);
    expect(last().options.mode).toBe("full-access");
    expect(last().switches).toEqual(["ask"]);
    expect(storedMode(db, id)).toBe("ask");
  });

  test("an adapter session that failed to open leaves the mode stored at once", async () => {
    const { sessions, failures, db } = setup();
    failures.open = new Error("It will not start");
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    await sessions.setMode({ session: id, mode: "accept-edits" });
    expect(storedMode(db, id)).toBe("accept-edits");
  });

  test("a mode that cannot be stored is thrown to the caller, and the next switch can run", async () => {
    const { sessions, db, directory } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const seq = directory.seq;
    db.exec("PRAGMA query_only = ON");
    await expect(sessions.setMode({ session: id, mode: "ask" })).rejects.toSatisfy(isStorageError);
    expect(directory.seq).toBe(seq);
    db.exec("PRAGMA query_only = OFF");
    expect(storedMode(db, id)).toBe("full-access");
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("an adapter that rejects the switch rejects the method, leaves the stored mode, and frees the session", async () => {
    const { sessions, running, failures, db, modes } = setup();
    const id = await running();
    failures.switch = new Error("The adapter broke");
    await expect(sessions.setMode({ session: id, mode: "ask" })).rejects.toThrow(
      "The adapter broke",
    );
    expect(storedMode(db, id)).toBe("full-access");
    expect(modes.offers("test", "ask")).toBe(true);
    failures.switch = undefined;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a switch the adapter reports as failed fails with agent_unavailable and its text, cut, and stores and narrows nothing", async () => {
    const context = setup();
    const { sessions, running, manual, pending, db, directory, modes, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    await tick();
    pending[0]?.settle({ outcome: "failed", text: "🐋".repeat(2000) });
    const { code, message } = await failure;
    expect(code).toBe("agent_unavailable");
    expect(Array.from(message)).toHaveLength(1024);
    expect(message.endsWith("…")).toBe(true);
    expect(storedMode(db, id)).toBe("full-access");
    expect(shownMode(context, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    expect(modes.offers("test", "ask")).toBe(true);
    expect(logs.filter((line) => line.startsWith(`Could not switch session ${id}`))).toHaveLength(
      1,
    );
    expect(logs.some((line) => line.startsWith("Set the mode"))).toBe(false);
    expect(logs.some((line) => line.startsWith("Stopped offering"))).toBe(false);
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a switch that resolves after its adapter session ended stores and narrows nothing, whatever it says", async () => {
    for (const result of [
      { outcome: "switched" },
      { outcome: "refused", text: "No." },
      { outcome: "failed", text: "Gone." },
    ] as const) {
      const context = setup();
      const { sessions, running, manual, pending, report, db, modes } = context;
      manual.switches = true;
      const id = await running();
      const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
      await tick();
      report({ type: "exited", code: 1, signal: null });
      pending[0]?.settle(result);
      expect((await failure).code).toBe("agent_unavailable");
      expect(storedMode(db, id)).toBe("full-access");
      expect(shownMode(context, id)).toBe("full-access");
      expect(modes.offers("test", "ask")).toBe(true);
    }
  });

  test("a switch that resolves after its adapter session was replaced stores nothing", async () => {
    const { sessions, running, manual, pending, report, db } = setup();
    manual.switches = true;
    const id = await running();
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    await tick();
    report({ type: "exited", code: 1, signal: null });
    sessions.send({ session: id, text: "again" });
    await tick();
    pending[0]?.settle({ outcome: "switched" });
    expect((await failure).code).toBe("agent_unavailable");
    expect(storedMode(db, id)).toBe("full-access");
  });

  test("the 10 seconds count from the call and cover the wait for an adapter session being opened", async () => {
    const { sessions, failures, manual, pending, clock, db } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    manual.switches = true;
    let ended = false;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" })).then((result) => {
      ended = true;
      return result;
    });
    clock.advance(modeSwitchMs - 1);
    await tick();
    expect(ended).toBe(false);
    clock.advance(1);
    expect(await failure).toEqual({
      code: "timed_out",
      message: "The agent did not switch to the mode ask within 10 seconds",
    });
    release();
    await tick();
    expect(pending).toHaveLength(0);
    expect(storedMode(db, id)).toBe("full-access");
  });

  test("a wait for an opening adapter session shorter than 10 seconds leaves the rest of them for the switch", async () => {
    const { sessions, failures, manual, pending, clock, db } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    manual.switches = true;
    const switching = sessions.setMode({ session: id, mode: "ask" });
    clock.advance(6000);
    release();
    await tick();
    await tick();
    expect(pending.map((call) => call.mode)).toEqual(["ask"]);
    clock.advance(3999);
    pending[0]?.settle({ outcome: "switched" });
    await switching;
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a switch begun after a wait of 6 seconds for an opening adapter session times out 4 seconds later", async () => {
    const { sessions, failures, manual, pending, clock, db } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    manual.switches = true;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    clock.advance(6000);
    release();
    await tick();
    await tick();
    expect(pending).toHaveLength(1);
    clock.advance(4000);
    expect((await failure).code).toBe("timed_out");
    expect(storedMode(db, id)).toBe("full-access");
  });
});

describe("an agent's refusal of a mode during a session", () => {
  test("it narrows the agent, logs one line, and leaves the list and the starts", async () => {
    const { running, report, modes, logs, sessions } = setup({ defaultMode: "auto" });
    await running();
    report({ type: "mode-refused", mode: "auto", text: "Needs a plan the user lacks." });
    expect(modes.offers("test", "auto")).toBe(false);
    report({ type: "mode-refused", mode: "auto", text: "Still not." });
    const narrowed = logs.filter((line) => line.startsWith("Stopped offering"));
    expect(narrowed).toEqual([
      'Stopped offering the mode auto of the agent test: the agent refused it with "Needs a plan the user lacks."',
    ]);
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "auto" })).code,
    ).toBe("mode_unavailable");
    expect(sessions.start({ project: projectId, agent: "test" }).session.data.mode).toBe(
      "accept-edits",
    );
  });

  test("it is applied between turns too, while the adapter session stays open", async () => {
    const { running, report, modes, last } = setup();
    await running();
    report({ type: "turn-ended", outcome: "done" });
    report({ type: "mode-refused", mode: "ask", text: "No." });
    expect(modes.offers("test", "ask")).toBe(false);
    expect(last().closes).toBe(0);
  });

  test.each([
    ["a mode off the ladder", { mode: "plan", text: "No." }],
    ["a text that is not a string", { mode: "ask", text: 42 }],
    ["no text", { mode: "ask" }],
  ])("%s is dropped and logged, and narrows nothing", async (_, fields) => {
    const { running, report, modes, dropped, logs } = setup();
    const id = await running();
    report({ type: "mode-refused", ...fields } as unknown as AdapterEvent);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a refused mode that cannot be read`,
    ]);
    expect(modes.offered("test")).toHaveLength(4);
    expect(logs.some((line) => line.startsWith("Stopped offering"))).toBe(false);
  });

  test("a mode the agent never offered narrows nothing", async () => {
    const { running, report, logs } = setup({ offered: everyOffer(["ask", "full-access"]) });
    await running();
    report({ type: "mode-refused", mode: "auto", text: "No." });
    expect(logs.some((line) => line.startsWith("Stopped offering"))).toBe(false);
  });
});

describe("the trust request", () => {
  type RequestItem = Extract<KnownItem, { kind: "request" }>;

  async function undecided(options: Parameters<typeof setup>[0] = {}) {
    const context = setup({ trust: "ask", ...options });
    const requestItems = (id: string) =>
      context.items(id).filter((item) => item.kind === "request") as RequestItem[];
    const trustOf = () => context.projects.get(projectId)?.trust;
    const storedTrust = () =>
      context.db.prepare("SELECT trust FROM projects WHERE id = ?").get(projectId)?.trust;
    const answer = (session: string, trusted: boolean) => {
      const [item] = requestItems(session).filter((request) => request.outcome === "open");
      return context.sessions.answer({
        session,
        request: item?.request as string,
        answer: { kind: "trust", trusted },
      });
    };
    const sending = async (project = projectId) => {
      const { id } = context.sessions.start({ project, agent: "test" }).session;
      context.sessions.send({ session: id, text: "go" });
      await tick();
      return id;
    };
    return { ...context, requestItems, trustOf, storedTrust, answer, sending };
  }

  test("the first message in an undecided project adds a trust request, before anything is opened", async () => {
    const { sending, requestItems, state, directory, opened, environmentReads, trustOf, logs } =
      await undecided();
    const id = await sending();
    const [item] = requestItems(id);
    expect(item).toMatchObject({
      kind: "request",
      outcome: "open",
      details: { kind: "trust", folder: "/srv/api", why: trustWhyText },
    });
    expect(item).not.toHaveProperty("trusted");
    expect(state(id)).toBe("needs-you");
    expect(directory.get("session", id)?.data.request).toMatchObject({
      id: item?.request,
      kind: "trust",
    });
    expect(opened).toHaveLength(0);
    expect(environmentReads.count).toBe(0);
    expect(trustOf()).toBe("ask");
    expect(logs).toContain(`Opened the trust ${item?.request} in session ${id}`);
  });

  test("a project set back to ask while the agent's environment is read is asked again before anything opens", async () => {
    const reset = { armed: true };
    const context = await undecided({
      onEnvironment: () => {
        if (!reset.armed) return;
        reset.armed = false;
        context.projects.setTrust(projectId, "ask");
      },
    });
    const { sending, requestItems, answer, opened, state } = context;
    const id = await sending();
    answer(id, true);
    await tick();
    expect(opened).toHaveLength(0);
    expect(state(id)).toBe("needs-you");
    expect(requestItems(id).map((item) => item.outcome)).toEqual(["answered", "open"]);
    answer(id, false);
    await tick();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.options.trusted).toBe(false);
  });

  test("trusting closes the request as answered, trusts the project, and opens the adapter trusted", async () => {
    const context = await undecided();
    const { sending, requestItems, answer, state, directory, trustOf, storedTrust, last, logs } =
      context;
    const id = await sending();
    const [item] = requestItems(id);
    const changes: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) changes.push(entity.kind);
    });
    expect(answer(id, true)).toEqual({});
    expect(requestItems(id)[0]).toMatchObject({ outcome: "answered", trusted: true });
    expect(trustOf()).toBe("trusted");
    expect(storedTrust()).toBe("trusted");
    expect(directory.get("project", projectId)?.data.trust).toBe("trusted");
    expect(state(id)).toBe("working");
    expect(directory.get("session", id)?.data.request).toBeNull();
    expect(changes).toEqual(["project", "session"]);
    expect(logs).toContain(`Set the trust of the project ${projectId} to trusted`);
    expect(logs).toContain(`Closed the trust ${item?.request} in session ${id} as answered`);
    await tick();
    expect(last().options.trusted).toBe(true);
    expect(last().options.mode).toBe("full-access");
    expect(last().turns).toEqual(["go"]);
  });

  test("not trusting sets the project untrusted, records the answer, and opens the adapter untrusted", async () => {
    const { sending, requestItems, answer, trustOf, storedTrust, last, directory } =
      await undecided();
    const id = await sending();
    answer(id, false);
    expect(requestItems(id)[0]).toMatchObject({ outcome: "answered", trusted: false });
    expect(trustOf()).toBe("untrusted");
    expect(storedTrust()).toBe("untrusted");
    expect(directory.get("project", projectId)?.data.trust).toBe("untrusted");
    await tick();
    expect(last().options.trusted).toBe(false);
    expect(last().turns).toEqual(["go"]);
  });

  test("the trust request is the only request, so the turn goes on to settle normally", async () => {
    const { sending, answer, report, state, items } = await undecided();
    const id = await sending();
    answer(id, true);
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    expect(items(id).map((item) => item.kind)).toEqual(["user", "request"]);
  });

  test("a project already trusted or untrusted asks nothing, and opens with that trust", async () => {
    for (const trust of ["trusted", "untrusted"] as const) {
      const { running, requestItems, last, opened } = await undecided({ trust });
      const id = await running();
      expect(requestItems(id)).toEqual([]);
      expect(opened).toHaveLength(1);
      expect(last().options.trusted).toBe(trust === "trusted");
    }
  });

  test("two sessions of one project each ask, and one answer closes both in one transaction", async () => {
    const context = await undecided();
    const { sending, requestItems, answer, state, directory, trustOf, opened, logs } = context;
    const a = await sending();
    const b = await sending();
    const other = await sending(otherProjectId);
    for (const id of [a, b, other]) expect(requestItems(id)).toHaveLength(1);
    expect(opened).toHaveLength(0);
    const changes: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) changes.push(`${entity.kind} ${entity.id}`);
    });
    answer(b, true);
    expect(requestItems(a)[0]).toMatchObject({ outcome: "answered", trusted: true });
    expect(requestItems(b)[0]).toMatchObject({ outcome: "answered", trusted: true });
    expect(state(a)).toBe("working");
    expect(state(b)).toBe("working");
    expect(trustOf()).toBe("trusted");
    expect(changes).toEqual([`project ${projectId}`, `session ${a}`, `session ${b}`]);
    expect(logs.filter((line) => line.startsWith("Set the trust"))).toEqual([
      `Set the trust of the project ${projectId} to trusted`,
    ]);
    await tick();
    expect(opened.map((record) => [record.options.sessionId, record.options.trusted])).toEqual([
      [a, true],
      [b, true],
    ]);
    expect(opened.every((record) => record.turns.length === 1)).toBe(true);
    expect(requestItems(other)[0]).toMatchObject({ outcome: "open" });
    expect(state(other)).toBe("needs-you");
    expect(context.projects.get(otherProjectId)?.trust).toBe("ask");
  });

  test("an answer that cannot be committed is escalated once and thrown, and no request, session or project changes", async () => {
    const {
      sending,
      requestItems,
      answer,
      state,
      trustOf,
      storedTrust,
      failed,
      db,
      directory,
      opened,
    } = await undecided();
    const a = await sending();
    const b = await sending();
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    const seq = directory.seq;
    expect(() => answer(a, true)).toThrow("refused");
    expect(failed).toHaveLength(1);
    for (const id of [a, b]) {
      expect(requestItems(id)[0]).toMatchObject({ outcome: "open" });
      expect(state(id)).toBe("needs-you");
    }
    expect(trustOf()).toBe("ask");
    expect(storedTrust()).toBe("ask");
    expect(directory.seq).toBe(seq);
    db.exec("DROP TRIGGER refuse");
    await tick();
    expect(opened).toHaveLength(0);
  });

  test("a stop cancels the request, leaves the project undecided, opens nothing, and the next message asks again", async () => {
    const {
      sending,
      sessions,
      requestItems,
      state,
      items,
      trustOf,
      opened,
      environmentReads,
      directory,
    } = await undecided();
    const id = await sending();
    await sessions.stop({ session: id });
    expect(requestItems(id)[0]).toMatchObject({ outcome: "cancelled" });
    expect(requestItems(id)[0]).not.toHaveProperty("trusted");
    expect(items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(state(id)).toBe("stopped");
    expect(directory.get("session", id)?.data.request).toBeNull();
    expect(trustOf()).toBe("ask");
    expect(opened).toHaveLength(0);
    expect(environmentReads.count).toBe(0);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(requestItems(id).map((item) => item.outcome)).toEqual(["cancelled", "open"]);
    expect(state(id)).toBe("needs-you");
    expect(opened).toHaveLength(0);
  });

  test("a request a stop cancelled is no longer open to answer", async () => {
    const { sending, sessions, requestItems } = await undecided();
    const id = await sending();
    const [item] = requestItems(id);
    await sessions.stop({ session: id });
    expect(
      refusalOf(() =>
        sessions.answer({
          session: id,
          request: item?.request as string,
          answer: { kind: "trust", trusted: true },
        }),
      ).code,
    ).toBe("request_closed");
  });

  test("a request open when the server stops is cancelled at the next start, and the project stays undecided", async () => {
    const first = await undecided();
    const id = await first.sending();
    const [item] = first.requestItems(id);
    await first.sessions.close();
    const next = setup({ db: first.db, clock: first.clock });
    expect(next.state(id)).toBe("stopped");
    const list = next.items(id);
    expect(list.find((entry) => entry.kind === "request")).toMatchObject({ outcome: "cancelled" });
    expect(list.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.projects.get(projectId)?.trust).toBe("ask");
    expect(next.logs).toContain(`Closed the trust ${item?.request} in session ${id} as cancelled`);
  });

  test("the adapter is never given a trust answer", async () => {
    const { running, report, sessions, last } = setup();
    const id = await running();
    report({
      type: "request",
      key: "r",
      details: commandApproval,
    });
    const request = sessions
      .fetch({ session: id })
      .items.find((entry) => entry.kind === "request") as RequestItem;
    expect(
      refusalOf(() =>
        sessions.answer({
          session: id,
          request: request.request,
          answer: { kind: "trust", trusted: true },
        }),
      ),
    ).toEqual({
      code: "invalid_params",
      message: "The answer is for a trust request, and the request is an approval",
    });
    await tick();
    expect(last().answers).toEqual([]);
  });

  test("an approval's answer to the trust request is refused, and the request stays open", async () => {
    const { sending, sessions, requestItems, opened } = await undecided();
    const id = await sending();
    const [item] = requestItems(id);
    expect(
      refusalOf(() =>
        sessions.answer({
          session: id,
          request: item?.request as string,
          answer: { kind: "approval", choice: "yes" },
        }),
      ),
    ).toEqual({
      code: "invalid_params",
      message: "The answer is for an approval, and the request is a trust request",
    });
    expect(requestItems(id)[0]).toMatchObject({ outcome: "open" });
    expect(opened).toHaveLength(0);
  });

  test("a trust request an adapter reports is dropped, the turn fails, and nothing is asked", async () => {
    const { running, report, dropped, items, state, last } = setup();
    const id = await running();
    report({
      type: "request",
      key: "t",
      details: { kind: "trust", folder: "/srv/api", why: null },
    });
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a trust request, which only the server asks`,
    ]);
    expect(items(id).some((item) => item.kind === "request")).toBe(false);
    expect(items(id).at(-1)).toMatchObject({
      outcome: "failed",
      error: "The agent asked something the server could not show",
    });
    expect(state(id)).toBe("error");
    expect(last().interrupts).toBe(1);
  });

  test("a secret request an adapter reports is dropped, the turn fails, and nothing is asked", async () => {
    const { running, report, dropped, items, state, last } = setup();
    const id = await running();
    report({
      type: "request",
      key: "s",
      details: { kind: "secret", label: "Package registry token", reason: null },
    });
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a secret request, which only the server asks`,
    ]);
    expect(items(id).some((item) => item.kind === "request")).toBe(false);
    expect(items(id).at(-1)).toMatchObject({
      outcome: "failed",
      error: "The agent asked something the server could not show",
    });
    expect(state(id)).toBe("error");
    expect(last().interrupts).toBe(1);
  });

  test("a project's trust set while a request is open leaves it open, and its answer sets the trust again", async () => {
    const { sending, sessions, projects, requestItems, answer, state, trustOf, last, opened } =
      await undecided();
    const id = await sending();
    projects.setTrust(projectId, "trusted");
    sessions.trustChanged(projectId);
    expect(requestItems(id)[0]).toMatchObject({ outcome: "open" });
    expect(state(id)).toBe("needs-you");
    await tick();
    expect(opened).toHaveLength(0);
    answer(id, false);
    expect(trustOf()).toBe("untrusted");
    await tick();
    expect(last().options.trusted).toBe(false);
  });

  test("an answer that changes a trust another session opened with closes that session's adapter session", async () => {
    const { sending, sessions, projects, answer, report, opened, logs } = await undecided();
    const a = await sending();
    projects.setTrust(projectId, "trusted");
    sessions.trustChanged(projectId);
    const b = await sending();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.options.trusted).toBe(true);
    report({ type: "turn-ended", outcome: "done" });
    answer(a, false);
    expect(opened[0]?.closes).toBe(1);
    expect(logs).toContain(`Closed the agent of session ${b}: the trust of its project changed`);
    await tick();
    expect(opened[1]?.options.trusted).toBe(false);
  });

  test("an answer that leaves the project's trust as it was changes nothing in the project", async () => {
    const { sending, projects, answer, directory, logs, last } = await undecided();
    const id = await sending();
    projects.setTrust(projectId, "trusted");
    const seq = directory.seq;
    answer(id, true);
    expect(directory.get("project", projectId)?.seq).toBe(seq);
    expect(directory.seq).toBeGreaterThan(seq);
    expect(logs.filter((line) => line.startsWith("Set the trust"))).toHaveLength(1);
    await tick();
    expect(last().options.trusted).toBe(true);
  });

  test("a database that cannot be written when the request is added is escalated once", async () => {
    const { sessions, failed, db, state, opened } = await undecided();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    db.exec("PRAGMA query_only = ON");
    await tick();
    await tick();
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
    expect(state(id)).toBe("working");
    expect(opened).toHaveLength(0);
  });

  test("a session that has an adapter session open is not asked again", async () => {
    const { running, requestItems, state } = await undecided({ trust: "trusted" });
    const id = await running();
    expect(state(id)).toBe("working");
    expect(requestItems(id)).toEqual([]);
  });
});

describe("a project's trust that changes", () => {
  const closedLine = (id: string) =>
    `Closed the agent of session ${id}: the trust of its project changed`;

  function setTrust(context: ReturnType<typeof setup>, project: string, trust: ProjectTrust) {
    if (context.projects.setTrust(project, trust)) context.sessions.trustChanged(project);
  }

  test("an idle session's adapter session closes at once, with one line, and the next message opens it untrusted", async () => {
    const context = setup();
    const { running, report, opened, logs, clock, sessions } = context;
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    expect(opened[0]?.closes).toBe(0);
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(1);
    expect(logs.filter((line) => line === closedLine(id))).toHaveLength(1);
    clock.advance(idleCloseMs * 2);
    expect(opened[0]?.closes).toBe(1);
    expect(logs.filter((line) => line.includes("it was idle"))).toEqual([]);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(opened[0]?.options.trusted).toBe(true);
    expect(opened[1]?.options.trusted).toBe(false);
    expect(opened[1]?.turns).toEqual(["again"]);
  });

  test("a working session's adapter session closes when its turn ends, and no idle timer starts", async () => {
    const context = setup();
    const { running, report, opened, logs, clock, state } = context;
    const id = await running();
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(0);
    expect(state(id)).toBe("working");
    expect(logs.some((line) => line === closedLine(id))).toBe(false);
    report({ type: "turn-ended", outcome: "done" });
    expect(opened[0]?.closes).toBe(1);
    expect(logs.filter((line) => line === closedLine(id))).toHaveLength(1);
    clock.advance(idleCloseMs * 2);
    expect(logs.filter((line) => line.includes("it was idle"))).toEqual([]);
  });

  test("a session waiting on a request closes its adapter session when its turn ends", async () => {
    const context = setup();
    const { running, report, opened, sessions } = context;
    const id = await running();
    report({
      type: "request",
      key: "r",
      details: commandApproval,
    });
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(0);
    const stopping = sessions.stop({ session: id });
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(opened[0]?.closes).toBe(1);
  });

  test("the change applies to one turn only: the next adapter session is closed by the idle timer as usual", async () => {
    const context = setup();
    const { running, report, opened, sessions, clock } = context;
    const id = await running();
    setTrust(context, projectId, "untrusted");
    report({ type: "turn-ended", outcome: "done" });
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    context.report({ type: "turn-ended", outcome: "done" });
    expect(opened[1]?.closes).toBe(0);
    clock.advance(idleCloseMs);
    expect(opened[1]?.closes).toBe(1);
    expect(opened[0]?.closes).toBe(1);
  });

  test("a session of another project is left alone", async () => {
    const context = setup();
    const { sessions, opened, report } = context;
    const { id } = sessions.start({ project: otherProjectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(0);
  });

  test("a session with no adapter session has nothing to close, and logs nothing", async () => {
    const context = setup();
    const { sessions, logs } = context;
    sessions.start({ project: projectId, agent: "test" });
    const before = logs.length;
    sessions.trustChanged(projectId);
    expect(logs).toHaveLength(before);
  });

  test("a project set to ask is asked about again at the next open", async () => {
    const context = setup();
    const { running, report, sessions, opened, state } = context;
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    setTrust(context, projectId, "ask");
    expect(opened[0]?.closes).toBe(1);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(state(id)).toBe("needs-you");
    expect(opened).toHaveLength(1);
  });

  test("an answer that changes the trust closes the working sessions of the project, not the ones it lets go on", async () => {
    const context = setup({ trust: "ask" });
    const { sessions, opened, state } = context;
    const a = context.sessions.start({ project: projectId, agent: "test" }).session.id;
    sessions.send({ session: a, text: "go" });
    await tick();
    const [request] = sessions
      .fetch({ session: a })
      .items.filter((item) => item.kind === "request") as Extract<KnownItem, { kind: "request" }>[];
    sessions.answer({
      session: a,
      request: request?.request as string,
      answer: { kind: "trust", trusted: true },
    });
    await tick();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.closes).toBe(0);
    expect(state(a)).toBe("working");
  });
});

describe("the follow-up queue", () => {
  type Context = ReturnType<typeof setup>;
  type QueueEnding = (context: Context, id: string) => Promise<void> | void;

  const queueOf = (context: Context, id: string) => context.sessions.queue({ session: id }).entries;
  const summary = (context: Context, id: string) =>
    context.directory.get("session", id)?.data.queue;
  const userTexts = (context: Context, id: string) =>
    context.items(id).flatMap((item) => (item.kind === "user" ? [item.text] : []));
  const queueSend = (context: Context, id: string, text: string) =>
    context.sessions.send({ session: id, text, delivery: "queue" });
  const steerSend = (context: Context, id: string, text: string) =>
    context.sessions.send({ session: id, text, delivery: "steer" });
  const ends = async (context: Context) => {
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
  };
  const sessionChanges = (context: Context, id: string) => {
    const states: (SessionState | undefined)[] = [];
    context.directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) {
        if (entity.kind === "session" && entity.id === id) states.push(entity.data.state);
      }
    });
    return states;
  };
  const ticks = async (count: number) => {
    for (let index = 0; index < count; index++) await tick();
  };

  const otherEndings: [string, QueueEnding, SessionState][] = [
    [
      "failed",
      ({ report }) => report({ type: "turn-ended", outcome: "failed", error: "It broke" }),
      "error",
    ],
    [
      "interrupted",
      ({ report }) => report({ type: "turn-ended", outcome: "interrupted" }),
      "stopped",
    ],
    [
      "stopped",
      async ({ sessions, report }, id) => {
        const stopping = sessions.stop({ session: id });
        report({ type: "turn-ended", outcome: "interrupted" });
        await stopping;
      },
      "stopped",
    ],
    [
      "ended by the agent's exit",
      ({ report }) => report({ type: "exited", code: 1, signal: null }),
      "error",
    ],
    [
      "ended by a lost conversation",
      ({ report }) => report({ type: "conversation-gone" }),
      "error",
    ],
  ];

  describe("sending", () => {
    test.each([
      ["queue", { steer: true }],
      ["steer", { steer: true }],
      ["steer", { steer: false }],
    ] as const)(
      "a %s send while no turn runs starts a turn (steering %o), and the queue stays as it was",
      async (delivery, capabilities) => {
        const context = setup({ capabilities });
        const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
        context.sessions.send({ session: id, text: "now", delivery });
        await tick();
        expect(context.state(id)).toBe("working");
        expect(context.opened[0]?.turns).toEqual(["now"]);
        expect(summary(context, id)).toEqual({ count: 0, version: 0 });
        expect(queueOf(context, id)).toEqual([]);
      },
    );

    test("a queue send while no turn runs starts a turn even when follow-ups wait, and they run after it", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "waiting");
      context.report({ type: "turn-ended", outcome: "interrupted" });
      context.sessions.send({ session: id, text: "now", delivery: "queue" });
      await tick();
      expect(context.last().turns).toEqual(["go", "now"]);
      await ends(context);
      expect(context.last().turns).toEqual(["go", "now", "waiting"]);
    });

    test("a start send while a turn runs is still refused with session_busy", async () => {
      const context = setup();
      const id = await context.running();
      expect(
        refusalOf(() => context.sessions.send({ session: id, text: "again", delivery: "start" })),
      ).toEqual({
        code: "session_busy",
        message: "The session is working on a turn, so it cannot take a message",
      });
      expect(summary(context, id)).toEqual({ count: 0, version: 0 });
    });

    test("a queue send while a turn runs adds a follow-up at the end in one directory change, sets lastActivity, and hands nothing to the agent", async () => {
      const context = setup();
      const { clock, directory, last, logs } = context;
      const id = await context.running();
      const states = sessionChanges(context, id);
      clock.advance(1000);
      const firstAt = clock.time;
      queueSend(context, id, "Then update the changelog");
      expect(states).toEqual(["working"]);
      clock.advance(1000);
      queueSend(context, id, "And bump the version");
      expect(states).toEqual(["working", "working"]);
      const entries = queueOf(context, id);
      expect(entries).toEqual([
        {
          id: expect.stringMatching(/^[A-Za-z0-9-]{1,64}$/),
          kind: "follow-up",
          text: "Then update the changelog",
          at: firstAt,
        },
        {
          id: expect.stringMatching(/^[A-Za-z0-9-]{1,64}$/),
          kind: "follow-up",
          text: "And bump the version",
          at: clock.time,
        },
      ]);
      expect(entries[0]?.id).not.toBe(entries[1]?.id);
      expect(summary(context, id)).toEqual({ count: 2, version: 2 });
      expect(directory.get("session", id)?.data.lastActivity).toBe(clock.time);
      expect(last().turns).toEqual(["go"]);
      expect(last().steers).toEqual([]);
      expect(userTexts(context, id)).toEqual(["go"]);
      expect(logs).toContain(
        `Queued the message ${entries[0]?.id} in session ${id} as a follow-up`,
      );
      expect(logs.join("\n")).not.toContain("changelog");
    });

    test("a steer send while a turn runs adds a steer and hands it to the agent at once", async () => {
      const context = setup();
      const id = await context.running();
      steerSend(context, id, "Look at the tests too");
      const [entry] = queueOf(context, id);
      expect(entry).toMatchObject({ kind: "steer", text: "Look at the tests too" });
      expect(context.last().steers).toEqual([{ key: entry?.id, text: "Look at the tests too" }]);
      expect(summary(context, id)).toEqual({ count: 1, version: 1 });
      expect(context.logs).toContain(
        `Queued the message ${entry?.id} in session ${id} to steer the running turn`,
      );
      expect(context.logs).toContain(
        `Handed the queued message ${entry?.id} of session ${id} to its agent`,
      );
      expect(context.logs.join("\n")).not.toContain("Look at the tests");
    });

    test("a steer send to an agent that does not steer, while a turn runs, fails with unsupported and changes nothing", async () => {
      const context = setup({ capabilities: { steer: false } });
      const id = await context.running();
      const before = context.directory.get("session", id)?.data;
      context.clock.advance(1000);
      expect(refusalOf(() => steerSend(context, id, "Also this"))).toEqual({
        code: "unsupported",
        message: 'The agent "test" cannot take a message during a turn',
      });
      expect(context.directory.get("session", id)?.data).toEqual(before);
      expect(queueOf(context, id)).toEqual([]);
      expect(context.last().steers).toEqual([]);
      queueSend(context, id, "Also this");
      expect(summary(context, id)).toEqual({ count: 1, version: 1 });
    });

    test("a send to an unknown session is not_found", () => {
      const { sessions } = setup();
      expect(
        refusalOf(() => sessions.send({ session: "nope", text: "x", delivery: "queue" })),
      ).toMatchObject({ code: "not_found" });
      expect(refusalOf(() => sessions.queue({ session: "nope" }))).toMatchObject({
        code: "not_found",
      });
    });
  });

  describe("steering", () => {
    test("a steer sent while the adapter session opens waits, and is handed once the turn started", async () => {
      const context = setup();
      const { sessions, failures, opened } = context;
      let release = () => {};
      failures.hold = new Promise<void>((resolve) => (release = resolve));
      const { id } = sessions.start({ project: projectId, agent: "test" }).session;
      sessions.send({ session: id, text: "go" });
      await tick();
      steerSend(context, id, "Also this");
      expect(opened).toHaveLength(0);
      release();
      await ticks(3);
      const [entry] = queueOf(context, id);
      expect(opened[0]?.turns).toEqual(["go"]);
      expect(opened[0]?.steers).toEqual([{ key: entry?.id, text: "Also this" }]);
      steerSend(context, id, "And this");
      expect(opened[0]?.steers).toHaveLength(2);
    });

    test("a steer sent before the turn's start reaches an open agent waits for the start", async () => {
      const context = setup();
      const id = await context.running();
      await ends(context);
      context.sessions.send({ session: id, text: "next" });
      steerSend(context, id, "Also this");
      expect(context.last().steers).toEqual([]);
      await tick();
      expect(context.last().turns).toEqual(["go", "next"]);
      expect(context.last().steers).toHaveLength(1);
    });

    test("a steer sent while the turn is being stopped is not handed, and becomes a follow-up", async () => {
      const context = setup();
      const id = await context.running();
      const stopping = context.sessions.stop({ session: id });
      steerSend(context, id, "Also this");
      expect(context.last().steers).toEqual([]);
      context.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      expect(queueOf(context, id).map(({ kind }) => kind)).toEqual(["follow-up"]);
    });

    test("a turn that ends before its start is acknowledged hands nothing, so the next turn's steer is handed once", async () => {
      const context = setup();
      const { sessions, failures, last } = context;
      let release = () => {};
      failures.holdTurn = new Promise<void>((resolve) => (release = resolve));
      const id = await context.running();
      context.report({ type: "turn-ended", outcome: "interrupted" });
      sessions.send({ session: id, text: "next" });
      await tick();
      steerSend(context, id, "Also this");
      release();
      await ticks(3);
      expect(last().turns).toEqual(["go", "next"]);
      expect(last().steers).toHaveLength(1);
    });

    test("a steer sent while a trust request is open waits, and is handed once the project is trusted and the agent opens", async () => {
      const context = setup({ trust: "ask" });
      const { sessions, opened, state } = context;
      const { id } = sessions.start({ project: projectId, agent: "test" }).session;
      sessions.send({ session: id, text: "go" });
      await tick();
      expect(state(id)).toBe("needs-you");
      steerSend(context, id, "Also this");
      const request = context.items(id).find((item) => item.kind === "request");
      sessions.answer({
        session: id,
        request: request?.kind === "request" ? request.request : "",
        answer: { kind: "trust", trusted: true },
      });
      await ticks(3);
      const [entry] = queueOf(context, id);
      expect(opened[0]?.steers).toEqual([{ key: entry?.id, text: "Also this" }]);
    });

    test("a steer sent while a trust request is open becomes a follow-up when the turn is stopped instead, and the queue waits", async () => {
      const context = setup({ trust: "ask" });
      const { sessions, opened, state } = context;
      const { id } = sessions.start({ project: projectId, agent: "test" }).session;
      sessions.send({ session: id, text: "go" });
      await tick();
      steerSend(context, id, "Also this");
      await sessions.stop({ session: id });
      await ticks(3);
      expect(state(id)).toBe("stopped");
      expect(opened).toHaveLength(0);
      expect(queueOf(context, id)).toEqual([
        expect.objectContaining({ kind: "follow-up", text: "Also this" }),
      ]);
      expect(summary(context, id)).toEqual({ count: 1, version: 2 });
    });

    test("a steer sent while the session needs you on an approval is handed at once", async () => {
      const context = setup();
      const id = await context.running();
      context.report({
        type: "request",
        key: "approve",
        details: {
          kind: "approval",
          title: "Run a command",
          reason: null,
          subject: { kind: "command", command: "make" },
          choices: [
            { id: "yes", label: "Allow", allows: true },
            { id: "no", label: "Deny", allows: false },
          ],
        },
      });
      expect(context.state(id)).toBe("needs-you");
      steerSend(context, id, "Also this");
      expect(context.last().steers).toHaveLength(1);
    });

    test("a taken message removes its entry and adds a user item after what came before it, in one transaction and one directory change", async () => {
      const context = setup();
      const { report, clock, logs } = context;
      const id = await context.running();
      report({ type: "item-added", key: "c", content: runningCommand });
      steerSend(context, id, "Also this");
      const [entry] = queueOf(context, id);
      const states = sessionChanges(context, id);
      clock.advance(500);
      report({ type: "message-taken", key: entry?.id as string });
      expect(context.items(id).map((item) => item.kind)).toEqual(["user", "tool", "user"]);
      expect(context.items(id).at(-1)).toMatchObject({
        kind: "user",
        text: "Also this",
        time: clock.time,
      });
      expect(queueOf(context, id)).toEqual([]);
      expect(summary(context, id)).toEqual({ count: 0, version: 2 });
      expect(states).toEqual(["working"]);
      expect(logs).toContain(`The agent of session ${id} took the queued message ${entry?.id}`);
      report({ type: "item-added", key: "m", content: message("Steered", false) });
      await ends(context);
      expect(context.items(id).map((item) => item.kind)).toEqual(["user", "tool", "user", "agent"]);
      expect(context.last().turns).toEqual(["go"]);
    });

    test("a taken message whose transaction fails leaves the entry queued and adds no item", async () => {
      const context = setup();
      const { report, db, failed } = context;
      const id = await context.running();
      steerSend(context, id, "Also this");
      const [entry] = queueOf(context, id);
      db.exec(
        "CREATE TEMP TRIGGER refuse BEFORE INSERT ON timeline_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );
      expect(() => report({ type: "message-taken", key: entry?.id as string })).not.toThrow();
      expect(failed).toHaveLength(1);
      expect(queueOf(context, id)).toEqual([entry]);
      expect(summary(context, id)).toEqual({ count: 1, version: 1 });
      expect(userTexts(context, id)).toEqual(["go"]);
    });

    test.each(otherEndings)(
      "untaken steers become follow-ups at the front, in the order sent, when the turn is %s, and nothing runs",
      async (_, ending, settled) => {
        const context = setup();
        const id = await context.running();
        queueSend(context, id, "follow-up");
        steerSend(context, id, "first steer");
        steerSend(context, id, "second steer");
        const sent = queueOf(context, id);
        await ending(context, id);
        await tick();
        expect(context.state(id)).toBe(settled);
        expect(queueOf(context, id).map(({ kind, text }) => ({ kind, text }))).toEqual([
          { kind: "follow-up", text: "first steer" },
          { kind: "follow-up", text: "second steer" },
          { kind: "follow-up", text: "follow-up" },
        ]);
        expect(summary(context, id)).toEqual({ count: 3, version: 4 });
        expect(context.opened.flatMap((record) => record.turns)).toEqual(["go"]);
        expect(userTexts(context, id)).toEqual(["go"]);
        for (const entry of sent.slice(1)) {
          expect(context.logs).toContain(
            `Turned the queued message ${entry.id} of session ${id} back into a follow-up: the agent did not take it`,
          );
        }
      },
    );

    test("an untaken steer of a turn that ends normally becomes a follow-up at the front, and starts the next turn at once", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "follow-up");
      steerSend(context, id, "steer");
      await ends(context);
      expect(context.last().turns).toEqual(["go", "steer"]);
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["follow-up"]);
      expect(userTexts(context, id)).toEqual(["go", "steer"]);
    });

    test("a steer handed before a late mode switch closed the agent is a follow-up afterwards, never handed again, and runs once at the next normal end", async () => {
      const context = setup({ defaultMode: "ask" });
      const { sessions, manual, pending, opened, clock, state } = context;
      manual.switches = true;
      const id = await context.running();
      steerSend(context, id, "steer");
      const failure = failureOf(sessions.setMode({ session: id, mode: "full-access" }));
      clock.advance(modeSwitchMs);
      expect((await failure).code).toBe("timed_out");
      pending[0]?.settle({ outcome: "switched" });
      await tick();
      expect(state(id)).toBe("error");
      expect(opened[0]?.closes).toBe(1);
      expect(queueOf(context, id).map(({ kind, text }) => ({ kind, text }))).toEqual([
        { kind: "follow-up", text: "steer" },
      ]);
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened[1]?.steers).toEqual([]);
      await ends(context);
      expect(opened[1]?.turns).toEqual(["again", "steer"]);
      expect(opened[0]?.steers).toHaveLength(1);
      expect(queueOf(context, id)).toEqual([]);
    });
  });

  describe("draining", () => {
    test("after each normal end the oldest follow-up starts the next turn, one per turn, until the queue is empty", async () => {
      const context = setup();
      const { clock, directory, last, logs } = context;
      const id = await context.running();
      clock.advance(1000);
      queueSend(context, id, "one");
      clock.advance(1000);
      queueSend(context, id, "two");
      const queuedAt = clock.time;
      const [first, second] = queueOf(context, id);
      clock.advance(1000);
      const states = sessionChanges(context, id);
      await ends(context);
      expect(states).toEqual(["done", "working"]);
      expect(last().turns).toEqual(["go", "one"]);
      expect(context.items(id).at(-1)).toMatchObject({
        kind: "user",
        text: "one",
        time: clock.time,
      });
      expect(directory.get("session", id)?.data.lastActivity).toBe(queuedAt);
      expect(queueOf(context, id)).toEqual([second]);
      expect(summary(context, id)).toEqual({ count: 1, version: 3 });
      expect(logs).toContain(`Sent the queued message ${first?.id} of session ${id} as a new turn`);
      await ends(context);
      expect(last().turns).toEqual(["go", "one", "two"]);
      await ends(context);
      expect(context.state(id)).toBe("done");
      expect(last().turns).toEqual(["go", "one", "two"]);
      expect(userTexts(context, id)).toEqual(["go", "one", "two"]);
      expect(summary(context, id)).toEqual({ count: 0, version: 4 });
    });

    test.each(otherEndings)(
      "after a turn %s the queue waits, and the next normal end drains it",
      async (_, ending) => {
        const context = setup();
        const id = await context.running();
        queueSend(context, id, "one");
        queueSend(context, id, "two");
        await ending(context, id);
        await tick();
        expect(context.opened.flatMap((record) => record.turns)).toEqual(["go"]);
        expect(queueOf(context, id).map(({ text }) => text)).toEqual(["one", "two"]);
        context.sessions.send({ session: id, text: "again" });
        await tick();
        await ends(context);
        await ends(context);
        expect(context.opened.flatMap((record) => record.turns)).toEqual([
          "go",
          "again",
          "one",
          "two",
        ]);
      },
    );

    test("a drained turn that cannot start fails, and the rest of the queue waits", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      context.failures.turn = new Error("The agent cannot start");
      await ends(context);
      await tick();
      expect(context.state(id)).toBe("error");
      expect(userTexts(context, id)).toEqual(["go", "one"]);
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["two"]);
    });

    test("a project's trust change during a turn closes the agent at its end, and the queue drains into an agent opened with the new trust", async () => {
      const context = setup();
      const { projects, sessions, opened } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      if (projects.setTrust(projectId, "untrusted")) sessions.trustChanged(projectId);
      await ends(context);
      await tick();
      expect(opened[0]?.closes).toBe(1);
      expect(opened[0]?.turns).toEqual(["go"]);
      expect(opened[1]?.options.trusted).toBe(false);
      expect(opened[1]?.turns).toEqual(["one"]);
    });

    test("a server that stops drains nothing", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "one");
      const report = context.last().options.report;
      await context.sessions.close();
      report({ type: "turn-ended", outcome: "done" });
      expect(context.last().turns).toEqual(["go"]);
      expect(queueOf(context, id)).toHaveLength(1);
    });
  });

  describe("removing", () => {
    test("unqueue removes a follow-up in one directory change; an unknown id is not_found and a steer already_sent", async () => {
      const context = setup();
      const { sessions, logs } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      steerSend(context, id, "steer");
      const [first, second, steer] = queueOf(context, id);
      const states = sessionChanges(context, id);
      expect(sessions.unqueue({ session: id, entry: first?.id as string })).toEqual({});
      expect(states).toEqual(["working"]);
      expect(queueOf(context, id)).toEqual([second, steer]);
      expect(summary(context, id)).toEqual({ count: 2, version: 4 });
      expect(logs).toContain(`Removed the queued message ${first?.id} from session ${id}`);
      expect(
        refusalOf(() => sessions.unqueue({ session: id, entry: first?.id as string })),
      ).toEqual({
        code: "not_found",
        message: `The session has no queued message with the id "${first?.id}"`,
      });
      expect(
        refusalOf(() => sessions.unqueue({ session: id, entry: steer?.id as string })),
      ).toEqual({
        code: "already_sent",
        message:
          "The message was already handed to the agent, so it cannot be removed from the queue",
      });
      expect(summary(context, id)).toEqual({ count: 2, version: 4 });
    });

    test("an entry that drained into a turn is not_found, and one removed never runs", async () => {
      const context = setup();
      const { sessions } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      const [first, second] = queueOf(context, id);
      await ends(context);
      expect(
        refusalOf(() => sessions.unqueue({ session: id, entry: first?.id as string })),
      ).toMatchObject({ code: "not_found" });
      sessions.unqueue({ session: id, entry: second?.id as string });
      await ends(context);
      expect(context.last().turns).toEqual(["go", "one"]);
      expect(context.state(id)).toBe("done");
    });
  });

  describe("limits", () => {
    test("a session holds at most 20 entries: the 21st queue or steer is queue_full, and nothing changes", async () => {
      expect(maxSessionQueue).toBe(20);
      const context = setup();
      const { sessions, clock, directory } = context;
      const id = await context.running();
      for (let index = 0; index < 20; index++) {
        if (index % 2 === 0) queueSend(context, id, `follow-up ${index}`);
        else steerSend(context, id, `steer ${index}`);
      }
      const before = directory.get("session", id)?.data;
      clock.advance(1000);
      for (const send of [queueSend, steerSend]) {
        expect(refusalOf(() => send(context, id, "one more"))).toEqual({
          code: "queue_full",
          message:
            "The session's queue already holds 20 messages, its most, so it cannot take another",
        });
      }
      expect(directory.get("session", id)?.data).toEqual(before);
      expect(queueOf(context, id)).toHaveLength(20);
      const [first] = queueOf(context, id);
      sessions.unqueue({ session: id, entry: first?.id as string });
      queueSend(context, id, "one more");
      expect(summary(context, id)?.count).toBe(20);
    });

    test("the server holds at most 1,000 entries across every session: the 1,001st is queue_full", async () => {
      expect(maxQueued).toBe(1000);
      const context = setup();
      const full = 1000 / maxSessionQueue;
      const ids: string[] = [];
      for (let index = 0; index <= full; index++) ids.push(await context.running());
      for (const id of ids.slice(0, full)) {
        for (let index = 0; index < maxSessionQueue; index++) queueSend(context, id, "later");
      }
      const last = ids[full] as string;
      expect(refusalOf(() => queueSend(context, last, "one more"))).toEqual({
        code: "queue_full",
        message:
          "The server already holds 1000 queued messages, its most, so it cannot take another",
      });
      expect(refusalOf(() => steerSend(context, last, "one more"))).toMatchObject({
        code: "queue_full",
      });
      expect(queueOf(context, last)).toEqual([]);
      const [entry] = queueOf(context, ids[0] as string);
      context.sessions.unqueue({ session: ids[0] as string, entry: entry?.id as string });
      queueSend(context, last, "one more");
      expect(summary(context, last)?.count).toBe(1);
    });

    test("the server's limit comes from its options, and entries freed by draining make room", async () => {
      const context = setup({ maxQueued: 2 });
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      expect(refusalOf(() => queueSend(context, id, "three"))).toMatchObject({
        code: "queue_full",
      });
      await ends(context);
      queueSend(context, id, "three");
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["two", "three"]);
    });

    test("the count of entries across sessions is read again at a restart", async () => {
      const first = setup({ maxQueued: 2 });
      const id = await first.running();
      queueSend(first, id, "one");
      queueSend(first, id, "two");
      await first.sessions.close();
      const next = setup({ db: first.db, clock: first.clock, maxQueued: 2 });
      const other = await next.running();
      expect(refusalOf(() => queueSend(next, other, "three"))).toMatchObject({
        code: "queue_full",
      });
    });
  });

  describe("dropped events", () => {
    test("a taken message for a key it does not know, for one taken already, or while no turn runs is dropped and logged", async () => {
      const context = setup();
      const { report, dropped } = context;
      const id = await context.running();
      steerSend(context, id, "steer");
      queueSend(context, id, "follow-up");
      const [steer, followUp] = queueOf(context, id);
      report({ type: "message-taken", key: "never-handed" });
      report({ type: "message-taken", key: followUp?.id as string });
      report({ type: "message-taken", key: steer?.id as string });
      report({ type: "message-taken", key: steer?.id as string });
      report({ type: "turn-ended", outcome: "interrupted" });
      report({ type: "message-taken", key: followUp?.id as string });
      const unknown = `Dropped an event of session ${id}: a taken message whose key is not a steer waiting in the queue`;
      expect(dropped(id)).toEqual([
        unknown,
        unknown,
        unknown,
        `Dropped an event of session ${id}: a taken message while no turn runs`,
      ]);
      expect(userTexts(context, id)).toEqual(["go", "steer"]);
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["follow-up"]);
    });

    test("taken messages past the first ten dropped in a turn are counted, not logged one by one", async () => {
      const context = setup();
      const id = await context.running();
      for (let index = 0; index < loggedDrops + 3; index++) {
        context.report({ type: "message-taken", key: `unknown-${index}` });
      }
      expect(context.dropped(id)).toHaveLength(loggedDrops);
      await ends(context);
      expect(context.logs).toContain(
        `Dropped 3 more events of session ${id}, past the first ${loggedDrops} it logged`,
      );
    });
  });

  describe("restarts", () => {
    test("a turn cut by a server stop with an untaken steer: at the next start the steer is a follow-up at the front, and nothing runs", async () => {
      const first = setup();
      const id = await first.running();
      queueSend(first, id, "one");
      steerSend(first, id, "steer");
      queueSend(first, id, "two");
      await first.sessions.close();
      const next = setup({ db: first.db, clock: first.clock });
      await tick();
      expect(next.state(id)).toBe("stopped");
      expect(queueOf(next, id).map(({ kind, text }) => ({ kind, text }))).toEqual([
        { kind: "follow-up", text: "steer" },
        { kind: "follow-up", text: "one" },
        { kind: "follow-up", text: "two" },
      ]);
      expect(summary(next, id)).toEqual({ count: 3, version: 4 });
      expect(next.opened).toHaveLength(0);
      const [steer] = queueOf(next, id);
      expect(next.logs).toContain(
        `Turned the queued message ${steer?.id} of session ${id} back into a follow-up: the agent did not take it`,
      );
      next.sessions.send({ session: id, text: "again" });
      await tick();
      await ends(next);
      expect(next.last().turns).toEqual(["again", "steer"]);
    });

    test("a turn that ended normally before the next one started is not settled again at the next start, and nothing is sent", async () => {
      const first = setup();
      const id = await first.running();
      queueSend(first, id, "one");
      const stopping = first.sessions.stop({ session: id });
      first.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      await first.sessions.close();
      first.db.prepare("UPDATE sessions SET state = 'done' WHERE id = ?").run(id);
      const items = first.items(id).length;
      const next = setup({ db: first.db, clock: first.clock });
      await tick();
      expect(next.state(id)).toBe("done");
      expect(next.items(id)).toHaveLength(items);
      expect(next.logs.filter((line) => line.startsWith("Recorded the turn"))).toEqual([]);
      expect(next.opened).toHaveLength(0);
      expect(queueOf(next, id).map(({ text }) => text)).toEqual(["one"]);
      expect(summary(next, id)).toEqual({ count: 1, version: 1 });
    });
  });
});

async function refusalOfAsync(
  call: () => Promise<unknown>,
): Promise<{ code: string; message: string }> {
  try {
    await call();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

function storedModel(db: DatabaseSync, id: string) {
  return db.prepare("SELECT model, thinking_level FROM sessions WHERE id = ?").get(id);
}

function storedContext(db: DatabaseSync, id: string) {
  return db.prepare("SELECT context_used, context_limit FROM sessions WHERE id = ?").get(id);
}

function sessionChanges(directory: Directory, id: string) {
  const changes: Extract<Entity, { kind: "session" }>["data"][] = [];
  directory.subscribe(undefined, (change) => {
    for (const entity of change.entities) {
      if (entity.kind === "session" && entity.id === id) changes.push(entity.data);
    }
  });
  return changes;
}

describe("choosing a model", () => {
  test("a start with a model and a level stores both, and the agent opens with them", async () => {
    const { sessions, db, opened } = setup();
    const { session } = sessions.start({
      project: projectId,
      agent: "test",
      model: "large",
      thinkingLevel: "high",
    });
    expect(session.data).toMatchObject({ model: "large", thinkingLevel: "high", context: null });
    expect(storedModel(db, session.id)).toEqual({ model: "large", thinking_level: "high" });
    sessions.send({ session: session.id, text: "go" });
    await tick();
    expect(opened[0]?.options).toMatchObject({ model: "large", thinkingLevel: "high" });
  });

  test("a start without a model opens the agent with its defaults", async () => {
    const { running, opened } = setup();
    await running();
    expect(opened[0]?.options).toMatchObject({ model: null, thinkingLevel: null });
  });

  test("a level without a model is invalid, and makes no session", () => {
    const { sessions } = setup();
    expect(
      refusalOf(() =>
        sessions.checkStart({ project: projectId, agent: "test", thinkingLevel: "high" }),
      ),
    ).toEqual({ code: "invalid_params", message: "A thinking level needs a model" });
    expect(sessions.size).toBe(0);
  });

  test("a model for an agent that offers no choice of model is unsupported", () => {
    const { sessions } = setup({ capabilities: { models: false } });
    expect(
      refusalOf(() => sessions.checkStart({ project: projectId, agent: "test", model: "large" })),
    ).toEqual({ code: "unsupported", message: 'The agent "test" offers no choice of model' });
  });
});

describe("switching a session's model", () => {
  async function afterTurn(options: Parameters<typeof setup>[0] = {}) {
    const context = setup(options);
    const id = await context.running();
    context.report({ type: "turn-ended", outcome: "done" });
    return { ...context, id };
  }

  test("with no adapter session open, it is stored at once, and the next open uses it", async () => {
    const { sessions, db, directory, opened, logs } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const changes = sessionChanges(directory, id);
    await sessions.setModel({ session: id, model: "large", thinkingLevel: "low" });
    expect(changes).toEqual([expect.objectContaining({ model: "large", thinkingLevel: "low" })]);
    expect(storedModel(db, id)).toEqual({ model: "large", thinking_level: "low" });
    expect(logs).toContain(`Set the model of session ${id} to large and its thinking level to low`);
    expect(opened).toHaveLength(0);
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(opened[0]?.options).toMatchObject({ model: "large", thinkingLevel: "low" });
  });

  test("with an adapter session open, the agent switches first and then both are stored", async () => {
    const { sessions, db, directory, id, last, logs } = await afterTurn();
    await sessions.setModel({ session: id, model: "small", thinkingLevel: null });
    expect(last().modelSwitches).toEqual([{ model: "small", thinkingLevel: null }]);
    expect(directory.get("session", id)?.data).toMatchObject({
      model: "small",
      thinkingLevel: null,
    });
    expect(storedModel(db, id)).toEqual({ model: "small", thinking_level: null });
    expect(logs).toContain(
      `Set the model of session ${id} to small and its thinking level to the model's default`,
    );
  });

  test("a switch during a turn goes to the running agent, and the turn goes on", async () => {
    const { sessions, running, last, state, directory } = setup();
    const id = await running();
    await sessions.setModel({ session: id, model: "large", thinkingLevel: "high" });
    expect(last().modelSwitches).toEqual([{ model: "large", thinkingLevel: "high" }]);
    expect(last().interrupts).toBe(0);
    expect(state(id)).toBe("working");
    expect(directory.get("session", id)?.data.model).toBe("large");
  });

  test("back to the agent's defaults", async () => {
    const { sessions, db, id, last } = await afterTurn();
    await sessions.setModel({ session: id, model: "large", thinkingLevel: "high" });
    await sessions.setModel({ session: id, model: null, thinkingLevel: null });
    expect(last().modelSwitches.at(-1)).toEqual({ model: null, thinkingLevel: null });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
  });

  test.each([
    [
      "a model not in the agent's list",
      "huge",
      null,
      'The agent "test" does not offer the model "huge"',
    ],
    [
      "a level the model does not offer",
      "small",
      "high",
      'The model "small" does not offer the thinking level "high"',
    ],
  ] as const)(
    "%s is unavailable, and nothing is switched or stored",
    async (_, model, level, text) => {
      const { sessions, db, id, last } = await afterTurn();
      expect(
        await refusalOfAsync(() => sessions.setModel({ session: id, model, thinkingLevel: level })),
      ).toEqual({ code: "model_unavailable", message: text });
      expect(last().modelSwitches).toEqual([]);
      expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    },
  );

  test("an agent that offers no choice of model is unsupported, even for its defaults", async () => {
    const { sessions, id, last } = await afterTurn({ capabilities: { models: false } });
    expect(
      await refusalOfAsync(() =>
        sessions.setModel({ session: id, model: null, thinkingLevel: null }),
      ),
    ).toEqual({ code: "unsupported", message: 'The agent "test" offers no choice of model' });
    expect(last().modelSwitches).toEqual([]);
  });

  test("a refusal fails with model_unavailable and the agent's text, cut, and stores nothing", async () => {
    const { sessions, db, directory, id, manual, pendingModels } = await afterTurn();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    );
    await tick();
    pendingModels[0]?.settle({ outcome: "refused", text: "x".repeat(2000) });
    expect(await switching).toEqual({
      code: "model_unavailable",
      message: `${"x".repeat(1023)}…`,
    });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    expect(directory.get("session", id)?.data.model).toBeNull();
  });

  test("a failure fails with agent_unavailable and its text, and stores nothing", async () => {
    const { sessions, db, id, manual, pendingModels, logs } = await afterTurn();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: "low" }),
    );
    await tick();
    pendingModels[0]?.settle({ outcome: "failed", text: "The agent ended" });
    expect(await switching).toEqual({ code: "agent_unavailable", message: "The agent ended" });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    expect(logs).toContain(
      `Could not switch session ${id} to the model large at the thinking level low: "The agent ended"`,
    );
  });

  test("an agent that ends before it answers fails the switch with agent_unavailable", async () => {
    const { sessions, db, id, manual, pendingModels, report } = await afterTurn();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    );
    await tick();
    report({ type: "exited", code: 1, signal: null });
    pendingModels[0]?.settle({ outcome: "switched" });
    expect(await switching).toEqual({
      code: "agent_unavailable",
      message: "The agent ended before it switched",
    });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
  });

  test("a switch the agent does not answer within 10 seconds times out and stores nothing; a late success closes the agent", async () => {
    const { sessions, db, id, manual, pendingModels, clock, last, logs } = await afterTurn();
    manual.modelSwitches = true;
    let settled = false;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    ).finally(() => (settled = true));
    await tick();
    clock.advance(modeSwitchMs - 1);
    await tick();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await switching).toEqual({
      code: "timed_out",
      message: "The agent did not switch to the model large within 10 seconds",
    });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    expect(last().closes).toBe(0);
    pendingModels[0]?.settle({ outcome: "switched" });
    await tick();
    expect(last().closes).toBe(1);
    expect(logs).toContain(
      `Closed the agent of session ${id}: its model switch finished after the server gave up on it`,
    );
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
  });

  test("a late success during a turn fails the turn with its own text", async () => {
    const { sessions, running, manual, pendingModels, clock, items, state } = setup();
    const id = await running();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    );
    await tick();
    clock.advance(modeSwitchMs);
    await switching;
    pendingModels[0]?.settle({ outcome: "switched" });
    await tick();
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: lateModelSwitchText }),
    );
  });

  test("a second model switch while one runs is busy, and a mode switch beside it succeeds", async () => {
    const { sessions, db, id, manual, pendingModels } = await afterTurn();
    manual.modelSwitches = true;
    const first = sessions.setModel({ session: id, model: "large", thinkingLevel: null });
    expect(
      await refusalOfAsync(() =>
        sessions.setModel({ session: id, model: "small", thinkingLevel: null }),
      ),
    ).toEqual({
      code: "session_busy",
      message: "The session is switching its model, so it cannot switch it again yet",
    });
    await sessions.setMode({ session: id, mode: "ask" });
    await tick();
    pendingModels[0]?.settle({ outcome: "switched" });
    await first;
    expect(storedModel(db, id)).toEqual({ model: "large", thinking_level: null });
    expect(db.prepare("SELECT mode FROM sessions WHERE id = ?").get(id)).toEqual({ mode: "ask" });
    manual.modelSwitches = false;
    await sessions.setModel({ session: id, model: "small", thinkingLevel: null });
    expect(storedModel(db, id)).toEqual({ model: "small", thinking_level: null });
  });

  test("the stored model survives a restart", async () => {
    const first = setup();
    const { id } = first.sessions.start({ project: projectId, agent: "test" }).session;
    await first.sessions.setModel({ session: id, model: "large", thinkingLevel: "high" });
    const next = setup({ db: first.db });
    expect(next.directory.get("session", id)?.data).toMatchObject({
      model: "large",
      thinkingLevel: "high",
    });
  });
});

describe("compacting a session", () => {
  const compaction = (status: string, fields: Record<string, unknown> = {}) => ({
    kind: "compaction",
    trigger: "manual",
    status,
    tokensBefore: null,
    tokensAfter: null,
    ...fields,
  });

  async function done(options: Parameters<typeof setup>[0] = {}) {
    const context = setup(options);
    const id = await context.running();
    context.report({ type: "turn-ended", outcome: "done" });
    return { ...context, id };
  }

  test("on a done session it starts a turn with no user item, and the agent compacts", async () => {
    const { sessions, id, clock, directory, items, last, opened } = await done();
    const before = items(id).length;
    clock.advance(5000);
    expect(sessions.compact({ session: id })).toEqual({});
    expect(directory.get("session", id)?.data).toMatchObject({
      state: "working",
      lastActivity: clock.time,
    });
    expect(items(id)).toHaveLength(before);
    await tick();
    expect(last().compactions).toBe(1);
    expect(last().turns).toEqual(["go"]);
    expect(opened).toHaveLength(1);
  });

  test("it opens the agent when none is open, resuming its conversation", async () => {
    const { sessions, id, report, opened, last } = await done();
    report({ type: "reference", reference: "ref-one" });
    report({ type: "exited", code: 0, signal: null });
    sessions.compact({ session: id });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBe("ref-one");
    expect(last().compactions).toBe(1);
    expect(last().turns).toEqual([]);
  });

  test("on an idle session it is invalid, and starts nothing", () => {
    const { sessions, state } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "invalid_params",
      message: "The session has no conversation to compact yet: send it a message first",
    });
    expect(state(id)).toBe("idle");
  });

  test("while a turn runs it is busy", async () => {
    const { sessions, running, last } = setup();
    const id = await running();
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "session_busy",
      message: "The session is working on a turn, so it cannot compact its conversation",
    });
    expect(last().compactions).toBe(0);
  });

  test("for an agent that cannot compact it is unsupported", async () => {
    const { sessions, id, state } = await done({ capabilities: { compact: false } });
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "unsupported",
      message: 'The agent "test" cannot compact its conversation',
    });
    expect(state(id)).toBe("done");
  });

  test("an unknown session is not found", () => {
    const { sessions } = setup();
    expect(refusalOf(() => sessions.compact({ session: "nope" }))).toMatchObject({
      code: "not_found",
    });
  });

  test("its compaction item is on the timeline, and its end is logged", async () => {
    const { sessions, id, report, items, logs, clock, state } = await done();
    sessions.compact({ session: id });
    await tick();
    report({ type: "item-added", key: "c", content: compaction("running") });
    report({
      type: "item-changed",
      key: "c",
      content: compaction("done", { tokensBefore: 90_000, tokensAfter: 12_000 }),
    });
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(batchMs);
    expect(state(id)).toBe("done");
    expect(items(id).filter((item) => item.kind === "compaction")).toEqual([
      expect.objectContaining({ status: "done", tokensBefore: 90_000, tokensAfter: 12_000 }),
    ]);
    expect(logs).toContain(`A manual compaction of session ${id} ended as done`);
  });

  test("the settling of a turn cancels a compaction still running, in the same transaction", async () => {
    const { sessions, id, report, items, logs, state } = await done();
    sessions.compact({ session: id });
    await tick();
    report({ type: "item-added", key: "c", content: compaction("running") });
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    expect(items(id).find((item) => item.kind === "compaction")).toMatchObject({
      status: "cancelled",
    });
    expect(logs).toContain(`A manual compaction of session ${id} ended as cancelled`);
  });

  test("a stop cancels the compaction, and the queue waits", async () => {
    const { sessions, id, report, items, state } = await done();
    sessions.compact({ session: id });
    await tick();
    report({ type: "item-added", key: "c", content: compaction("running") });
    sessions.send({ session: id, text: "afterwards", delivery: "queue" });
    const stopping = sessions.stop({ session: id });
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(state(id)).toBe("stopped");
    expect(items(id).find((item) => item.kind === "compaction")).toMatchObject({
      status: "cancelled",
    });
    expect(sessions.queue({ session: id }).entries.map((entry) => entry.text)).toEqual([
      "afterwards",
    ]);
  });

  test("a compaction leaves waiting follow-ups as they are, and the queue drains after it ends normally", async () => {
    const { sessions, running, report, last } = setup();
    const id = await running();
    sessions.send({ session: id, text: "one", delivery: "queue" });
    sessions.send({ session: id, text: "two", delivery: "queue" });
    report({ type: "turn-ended", outcome: "interrupted" });
    sessions.compact({ session: id });
    await tick();
    expect(last().turns).toEqual(["go"]);
    expect(sessions.queue({ session: id }).entries.map((entry) => entry.text)).toEqual([
      "one",
      "two",
    ]);
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(last().turns).toEqual(["go", "one"]);
    expect(sessions.queue({ session: id }).entries.map((entry) => entry.text)).toEqual(["two"]);
  });

  test("a steer sent during a compaction is not handed to the agent, and becomes a follow-up", async () => {
    const { sessions, id, report, last } = await done();
    sessions.compact({ session: id });
    await tick();
    sessions.send({ session: id, text: "steer it", delivery: "steer" });
    expect(last().steers).toEqual([]);
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(last().turns).toEqual(["go", "steer it"]);
  });

  test("an agent's own compaction during a message turn is recorded as auto", async () => {
    const { running, report, items, logs } = setup();
    const id = await running();
    report({
      type: "item-added",
      key: "c",
      content: { ...compaction("running"), trigger: "auto" },
    });
    report({ type: "item-changed", key: "c", content: { ...compaction("done"), trigger: "auto" } });
    report({ type: "turn-ended", outcome: "done" });
    expect(items(id).find((item) => item.kind === "compaction")).toMatchObject({
      trigger: "auto",
      status: "done",
    });
    expect(logs).toContain(`A auto compaction of session ${id} ended as done`);
  });

  test("a compaction cut by a crash is cancelled at the next start, and nothing compacts again", async () => {
    const first = setup();
    const id = await first.running();
    first.report({ type: "item-added", key: "c", content: compaction("running") });
    first.clock.advance(batchMs);
    const next = setup({ db: first.db });
    expect(next.state(id)).toBe("stopped");
    expect(next.items(id).find((item) => item.kind === "compaction")).toMatchObject({
      status: "cancelled",
    });
    expect(next.items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.logs).toContain(`A manual compaction of session ${id} ended as cancelled`);
    await tick();
    expect(next.opened).toHaveLength(0);
  });
});

describe("the plan", () => {
  const plan = (...states: ("todo" | "doing" | "done")[]) => ({
    type: "plan" as const,
    steps: states.map((state, index) => ({ text: `Step ${index + 1}`, state })),
  });

  test("each plan replaces the one before in the directory, and a repeat changes nothing", async () => {
    const { running, report, directory } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    expect(directory.get("session", id)?.data).not.toHaveProperty("plan");
    report(plan("doing", "todo"));
    report(plan("doing", "todo"));
    report(plan("done", "doing"));
    expect(changes.map((change) => change.plan)).toEqual([
      plan("doing", "todo").steps,
      plan("done", "doing").steps,
    ]);
  });

  test("a plan that cannot be read is dropped and logged", async () => {
    const { running, report, directory, dropped } = setup();
    const id = await running();
    report({ type: "plan", steps: [{ text: "", state: "todo" }] } as AdapterEvent);
    expect(directory.get("session", id)?.data).not.toHaveProperty("plan");
    expect(dropped(id)).toEqual([`Dropped an event of session ${id}: a plan that cannot be read`]);
  });

  test("the plan survives a restart", async () => {
    const first = setup();
    const id = await first.running();
    first.report(plan("done", "doing"));
    first.report({ type: "turn-ended", outcome: "done" });
    const next = setup({ db: first.db });
    expect(next.directory.get("session", id)?.data.plan).toEqual(plan("done", "doing").steps);
  });
});

describe("the context figure", () => {
  const figure = (used: number, limit = 200_000) => ({ type: "context" as const, used, limit });

  test("at most one change every 2 seconds, holding the latest figure", async () => {
    const { running, report, directory, clock, db } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    for (const used of [1000, 2000, 3000, 4000, 5000]) {
      report(figure(used));
      clock.advance(200);
    }
    clock.advance(contextIntervalMs - 1001);
    expect(changes).toEqual([]);
    clock.advance(1);
    expect(changes).toEqual([expect.objectContaining({ context: { used: 5000, limit: 200_000 } })]);
    expect(storedContext(db, id)).toEqual({ context_used: 5000, context_limit: 200_000 });
    report(figure(6000));
    clock.advance(contextIntervalMs - 1);
    expect(changes).toHaveLength(1);
    clock.advance(1);
    expect(changes.map((change) => change.context?.used)).toEqual([5000, 6000]);
  });

  test("a figure reported at a turn's end is committed with the settling", async () => {
    const { running, report, directory, clock, db } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    report(figure(42_000));
    report({ type: "turn-ended", outcome: "done" });
    expect(changes).toEqual([
      expect.objectContaining({ state: "done", context: { used: 42_000, limit: 200_000 } }),
    ]);
    expect(storedContext(db, id)).toEqual({ context_used: 42_000, context_limit: 200_000 });
    clock.advance(contextIntervalMs);
    expect(changes).toHaveLength(1);
  });

  test("a settling that fails to commit writes no figure", async () => {
    const { running, report, db, failed, directory } = setup();
    const id = await running();
    report(figure(42_000));
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE OF state ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    report({ type: "turn-ended", outcome: "done" });
    expect(failed).toHaveLength(1);
    expect(storedContext(db, id)).toEqual({ context_used: null, context_limit: null });
    expect(directory.get("session", id)?.data.context).toBeNull();
  });

  test.each([
    ["a negative figure", -1, 200_000],
    ["a limit of 0", 0, 0],
    ["a figure that is not whole", 1.5, 200_000],
    ["a figure past the safe integers", Number.MAX_SAFE_INTEGER + 1, 200_000],
    ["a figure that is not a number", "many", 200_000],
  ] as const)("%s is dropped and logged", async (_, used, limit) => {
    const { running, report, directory, clock, dropped } = setup();
    const id = await running();
    const changes = sessionChanges(directory, id);
    report({ type: "context", used, limit } as AdapterEvent);
    clock.advance(contextIntervalMs);
    expect(changes).toEqual([]);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a context figure that is not two whole numbers in bounds`,
    ]);
  });

  test("the last figure survives a restart, and changes only with a new report", async () => {
    const first = setup();
    const id = await first.running();
    first.report(figure(42_000));
    first.report({ type: "turn-ended", outcome: "done" });
    const next = setup({ db: first.db });
    expect(next.directory.get("session", id)?.data.context).toEqual({
      used: 42_000,
      limit: 200_000,
    });
    next.sessions.send({ session: id, text: "again" });
    await tick();
    next.report({ type: "turn-ended", outcome: "done" });
    expect(next.directory.get("session", id)?.data.context).toEqual({
      used: 42_000,
      limit: 200_000,
    });
  });

  test("a figure held when the server stops is written", async () => {
    const { running, report, sessions, db } = setup();
    const id = await running();
    report(figure(7000));
    await sessions.close();
    expect(storedContext(db, id)).toEqual({ context_used: 7000, context_limit: 200_000 });
  });
});

describe("attachments on messages", () => {
  const mebibyte = 1024 * 1024;
  const day = 24 * 60 * 60_000;
  const folders: string[] = [];
  afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  const attached = (options: Parameters<typeof setup>[0] = {}) => {
    const dataDir = mkdtempSync(join(tmpdir(), "ws-sess-"));
    folders.push(dataDir);
    const context = setup({ ...options, attachments: { dataDir } });
    const store = new AttachmentStore(context.db);
    let count = 0;
    const pending = (kind: "image" | "file" = "file", size = 10): Attachment => {
      const id = `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`;
      const attachment: Attachment = {
        id,
        kind,
        name: `${kind}-${count}`,
        size,
        mediaType: kind === "image" ? "image/png" : null,
      };
      store.insert({ ...attachment, file: attachment.name, since: context.clock.now() });
      mkdirSync(join(dataDir, "attachments", id), { recursive: true });
      writeFileSync(join(dataDir, "attachments", id, attachment.name), "x");
      return attachment;
    };
    const stateOf = (attachment: Attachment) => store.get(attachment.id)?.state;
    const path = (attachment: Attachment) =>
      join(dataDir, "attachments", attachment.id, attachment.name);
    const handed = (attachment: Attachment) => ({
      kind: attachment.kind,
      name: attachment.name,
      mediaType: attachment.mediaType,
      size: attachment.size,
      path: path(attachment),
    });
    return { ...context, store, pending, stateOf, path, handed };
  };

  test("a message with attachments and no text starts a turn: they become sent with its user item, and the agent gets each with its path", async () => {
    const context = attached();
    const image = context.pending("image");
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: " ", attachments: [image.id, file.id] });
    await tick();
    expect(context.items(id)[0]).toMatchObject({
      kind: "user",
      text: " ",
      attachments: [image, file],
    });
    expect(context.last().turnAttachments).toEqual([[context.handed(image), context.handed(file)]]);
    expect([context.stateOf(image), context.stateOf(file)]).toEqual(["sent", "sent"]);
  });

  test("a message without attachments has a user item without the field", async () => {
    const context = attached();
    const id = await context.running("hello");
    expect(context.items(id)[0]).toEqual(
      expect.not.objectContaining({ attachments: expect.anything() }),
    );
    expect(context.last().turnAttachments).toEqual([[]]);
  });

  const refusals: [string, (context: ReturnType<typeof attached>) => string[], string, string][] = [
    [
      "an id no attachment has",
      () => ["00000000-0000-4000-8000-00000000ffff"],
      "not_found",
      'No attachment has the id "00000000-0000-4000-8000-00000000ffff"',
    ],
    [
      "an attachment already sent",
      (context) => {
        const sent = context.pending();
        context.store.send([sent.id], 0);
        return [sent.id];
      },
      "already_sent",
      'The attachment "00000000-0000-4000-8000-000000000001" is already on a message',
    ],
    [
      "the same attachment twice",
      (context) => {
        const one = context.pending();
        return [one.id, one.id];
      },
      "invalid_params",
      'The message names the attachment "00000000-0000-4000-8000-000000000001" twice',
    ],
    [
      "attachments of more than 50 MiB together",
      (context) => [
        context.pending("file", 20 * mebibyte).id,
        context.pending("file", 20 * mebibyte).id,
        context.pending("file", 10 * mebibyte + 1).id,
      ],
      "invalid_params",
      "The attachments of a message are at most 50 MiB together",
    ],
  ];

  test.each(refusals)("%s fails before anything changes", async (_, attachments, code, message) => {
    const context = attached();
    const ids = attachments(context);
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    expect(
      refusalOf(() => context.sessions.send({ session: id, text: "x", attachments: ids })),
    ).toEqual({ code, message });
    await tick();
    expect(context.items(id)).toEqual([]);
    expect(context.state(id)).toBe("idle");
    expect(context.opened).toEqual([]);
  });

  test("attachments of exactly 50 MiB together are sent", async () => {
    const context = attached();
    const ids = [20, 20, 10].map((size) => context.pending("file", size * mebibyte).id);
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: "x", attachments: ids });
    await tick();
    expect(context.last().turnAttachments[0]).toHaveLength(3);
  });

  test.each([
    ["images", { images: false }, "image", 'The agent "test" does not take images'],
    ["files", { files: false }, "file", 'The agent "test" does not take files'],
  ] as const)(
    "a %s attachment for an agent that does not take them fails with unsupported, and the other kind is sent",
    async (_, capabilities, kind, message) => {
      const context = attached({ capabilities });
      const refusedOne = context.pending(kind);
      const other = context.pending(kind === "image" ? "file" : "image");
      const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
      expect(
        refusalOf(() =>
          context.sessions.send({ session: id, text: "x", attachments: [other.id, refusedOne.id] }),
        ),
      ).toEqual({ code: "unsupported", message });
      expect(context.stateOf(refusedOne)).toBe("pending");
      expect(context.stateOf(other)).toBe("pending");
      context.sessions.send({ session: id, text: "x", attachments: [other.id] });
      expect(context.stateOf(other)).toBe("sent");
    },
  );

  test("a queued message keeps its attachments queued, lists them, and sends them when it drains", async () => {
    const context = attached();
    const first = context.pending();
    const second = context.pending("image");
    const id = await context.running();
    context.sessions.send({
      session: id,
      text: "then this",
      delivery: "queue",
      attachments: [first.id, second.id],
    });
    expect([context.stateOf(first), context.stateOf(second)]).toEqual(["queued", "queued"]);
    expect(context.sessions.queue({ session: id }).entries).toEqual([
      expect.objectContaining({ text: "then this", attachments: [first, second] }),
    ]);
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(context.last().turnAttachments.at(-1)).toEqual([
      context.handed(first),
      context.handed(second),
    ]);
    expect([context.stateOf(first), context.stateOf(second)]).toEqual(["sent", "sent"]);
    expect(
      context
        .items(id)
        .filter((item) => item.kind === "user")
        .at(-1),
    ).toMatchObject({
      text: "then this",
      attachments: [first, second],
    });
  });

  test("a queued message removed from the queue makes its attachments pending again, with a new hour, so they can be sent again", async () => {
    const context = attached();
    const first = context.pending();
    const second = context.pending();
    const id = await context.running();
    context.sessions.send({
      session: id,
      text: "later",
      delivery: "queue",
      attachments: [first.id, second.id],
    });
    context.clock.advance(50 * 60_000);
    const [entry] = context.sessions.queue({ session: id }).entries;
    context.sessions.unqueue({ session: id, entry: entry!.id });
    expect(context.store.get(first.id)).toMatchObject({
      state: "pending",
      since: context.clock.now(),
    });
    expect(context.stateOf(second)).toBe("pending");
    context.sessions.send({
      session: id,
      text: "again",
      delivery: "queue",
      attachments: [second.id, first.id],
    });
    expect(context.sessions.queue({ session: id }).entries[0]?.attachments).toEqual([
      second,
      first,
    ]);
  });

  test("a steered message hands its attachments to the agent, and they become sent when it is taken", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({ session: id, text: "look", delivery: "steer", attachments: [file.id] });
    const [steer] = context.last().steers;
    expect(context.last().steerAttachments.get(steer!.key)).toEqual([context.handed(file)]);
    expect(context.stateOf(file)).toBe("queued");
    context.report({ type: "message-taken", key: steer!.key });
    expect(context.stateOf(file)).toBe("sent");
    expect(context.items(id).at(-1)).toMatchObject({
      kind: "user",
      text: "look",
      attachments: [file],
    });
  });

  test("a steered message the agent did not take turns back into a follow-up, and its attachments stay queued", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({ session: id, text: "look", delivery: "steer", attachments: [file.id] });
    context.report({ type: "turn-ended", outcome: "interrupted" });
    await tick();
    expect(context.sessions.queue({ session: id }).entries).toEqual([
      expect.objectContaining({ kind: "follow-up", attachments: [file] }),
    ]);
    expect(context.stateOf(file)).toBe("queued");
  });

  test("an attachment of a running turn is kept by pruning past its 30 days until the turn ends", async () => {
    const context = attached();
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: "x", attachments: [file.id] });
    await tick();
    context.clock.advance(31 * day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBe("sent");
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    context.attachments.prune();
    expect(context.stateOf(file)).toBeUndefined();
  });

  test("thirty-one days after a send the file is gone, and the user item still lists the attachment", async () => {
    const context = attached();
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: "x", attachments: [file.id] });
    await tick();
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    context.clock.advance(30 * day);
    context.attachments.prune();
    expect(existsSync(context.path(file))).toBe(true);
    context.clock.advance(day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBeUndefined();
    expect(existsSync(context.path(file))).toBe(false);
    expect(context.items(id)[0]).toMatchObject({ kind: "user", attachments: [file] });
  });

  test("a queued attachment of an archived session is kept by pruning while its entry waits", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({
      session: id,
      text: "later",
      delivery: "queue",
      attachments: [file.id],
    });
    context.report({ type: "turn-ended", outcome: "interrupted" });
    await tick();
    await context.sessions.archive({ session: id, archived: true });
    context.clock.advance(31 * day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBe("queued");
    expect(existsSync(context.path(file))).toBe(true);
    const [entry] = context.sessions.queue({ session: id }).entries;
    context.sessions.unqueue({ session: id, entry: entry?.id as string });
    expect(context.stateOf(file)).toBe("pending");
  });

  test("an attachment steered into a running turn is kept after it is taken, until the turn ends", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({ session: id, text: "look", delivery: "steer", attachments: [file.id] });
    context.report({ type: "message-taken", key: context.last().steers[0]!.key });
    context.clock.advance(31 * day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBe("sent");
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    context.attachments.prune();
    expect(context.stateOf(file)).toBeUndefined();
  });
});

describe("slash commands", () => {
  const withCommands = { capabilities: { commands: true } };
  const command = (name: string) => ({ name, description: null, hint: null });
  const list = (...names: string[]) => ({
    type: "commands" as const,
    commands: names.map(command),
  });

  test("an agent that does not declare commands is unsupported, naming the agent", async () => {
    const { running, sessions } = setup();
    const id = await running();
    expect(refusalOf(() => sessions.commands({ session: id }))).toEqual({
      code: "unsupported",
      message: 'The agent "test" does not list slash commands',
    });
  });

  test("a session that does not exist is not found", () => {
    const { sessions } = setup(withCommands);
    expect(refusalOf(() => sessions.commands({ session: projectId }))).toMatchObject({
      code: "not_found",
    });
  });

  test("a session whose agent has reported nothing has no commands and is not known", () => {
    const { sessions } = setup(withCommands);
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    expect(sessions.commands({ session: id })).toEqual({ commands: [], known: false });
  });

  test.each(["running", "idle", "exited", "archived"])(
    "a trust change clears commands until a new adapter reports (%s)",
    async (state) => {
      const { sessions, projects, running, report, last } = setup({
        capabilities: { commands: true, steer: true },
      });
      const session = await running();
      report(list("example"));
      if (state !== "running") report({ type: "turn-ended", outcome: "done" });
      if (state === "exited") report({ type: "exited", code: 0, signal: null });
      if (state === "archived") await sessions.archive({ session, archived: true });
      projects.setTrust(projectId, "untrusted");
      sessions.trustChanged(projectId);
      expect(sessions.commands({ session }).commands).toEqual([]);
      if (state === "archived") await sessions.archive({ session, archived: false });
      last().options.report(list("old"));
      expect(sessions.commands({ session }).commands).toEqual([]);
      if (state === "running") {
        sessions.send({ session, text: "/example", delivery: "steer" });
        expect(last().steers[0]?.text).toBe("/example");
        report({ type: "message-taken", key: last().steers[0]!.key });
        report({ type: "turn-ended", outcome: "done" });
      }
      sessions.send({ session, text: "again" });
      await tick();
      expect(last().options.trusted).toBe(false);
      expect(sessions.commands({ session }).commands).toEqual([]);
      report(list("new"));
      expect(sessions.commands({ session }).commands).toEqual([command("new")]);
    },
  );

  test("a list reported while a turn runs is returned, and each report replaces the one before", async () => {
    const { running, report, sessions } = setup(withCommands);
    const id = await running();
    report(list("one", "two"));
    expect(sessions.commands({ session: id })).toEqual({
      commands: [command("one"), command("two")],
      known: true,
    });
    report(list("three"));
    expect(sessions.commands({ session: id }).commands).toEqual([command("three")]);
  });

  test("a list reported with no turn running is kept the same way", async () => {
    const { running, report, sessions, state } = setup(withCommands);
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    report(list("between"));
    expect(sessions.commands({ session: id })).toEqual({
      commands: [command("between")],
      known: true,
    });
  });

  test("a list is kept when the agent's process ends", async () => {
    const { running, report, sessions } = setup(withCommands);
    const id = await running();
    report(list("kept"));
    report({ type: "turn-ended", outcome: "done" });
    report({ type: "exited", code: 0, signal: null });
    expect(sessions.commands({ session: id })).toEqual({
      commands: [command("kept")],
      known: true,
    });
  });

  test("a list reported by an agent that does not declare commands is dropped and logged", async () => {
    const { running, report, dropped, failed } = setup();
    const id = await running();
    report(list("one"));
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a list of commands from an agent that lists none`,
    ]);
    expect(failed).toEqual([]);
  });

  test("a bad command is dropped and logged without its text, and the rest are kept", async () => {
    const { running, report, sessions, dropped } = setup(withCommands);
    const id = await running();
    report({
      type: "commands",
      commands: [command("good"), { name: "has space", description: "secret", hint: null }],
    });
    expect(sessions.commands({ session: id }).commands).toEqual([command("good")]);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a command that breaks the rules for a command`,
    ]);
  });

  test("drops between two turns count in their own window: ten are logged, the rest counted when it ends", async () => {
    const { running, report, dropped, logs, sessions } = setup(withCommands);
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    report({
      type: "commands",
      commands: Array.from({ length: loggedDrops + 3 }, () => ({ name: "has space" })),
    });
    expect(dropped(id)).toHaveLength(loggedDrops);
    await sessions.close();
    expect(logs).toContain(
      `Dropped 3 more events of session ${id}, past the first ${loggedDrops} it logged`,
    );
  });

  test("a value that is not an array is one dropped event and keeps the list before it", async () => {
    const { running, report, sessions, dropped } = setup(withCommands);
    const id = await running();
    report(list("kept"));
    report({ type: "commands", commands: "none" } as unknown as AdapterEvent);
    expect(sessions.commands({ session: id }).commands).toEqual([command("kept")]);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a list of commands that is not an array`,
    ]);
  });
});

describe("usage recorded in the session's event order", () => {
  const event = {
    type: "usage",
    model: "large",
    input: 3,
    output: 4,
    cacheRead: 1,
    cacheWrite: 2,
    reasoning: 2,
    cost: 7,
  } as const;
  test("events add up before settlement, and late events keep the last turn's time", async () => {
    const { running, report, db, clock, sessions, items, dropped } = setup();
    const session = await running();
    const rows = () => db.prepare("SELECT * FROM usage ORDER BY id").all();
    report(event);
    report(event);
    expect(rows()).toMatchObject([
      {
        session_id: session,
        project_id: projectId,
        agent: "test",
        turn_seq: 1,
        at: null,
        model: "large",
        input: 6,
        output: 8,
        cache_read: 2,
        cache_write: 4,
        reasoning: 4,
        cost_micros: 14,
      },
    ]);
    clock.advance(50);
    report({ type: "turn-ended", outcome: "done" });
    const at = clock.now();
    clock.advance(50);
    report({ ...event, model: "small", cost: null, reasoning: null });
    expect(rows()).toMatchObject([
      { at },
      { at, turn_seq: 1, model: "small", cost_micros: null, reasoning: null },
    ]);
    sessions.compact({ session });
    await tick();
    report({ type: "item-added", key: "c", content: message("Compacted", false) });
    report({ ...event, model: "a".repeat(101) });
    report({ ...event, input: -1 });
    report({ ...event, cost: 1_000_000_000_001 });
    report({ type: "turn-ended", outcome: "done" });
    expect(rows()[2]).toMatchObject({
      model: "a".repeat(100),
      turn_seq: items(session)[1]?.seq,
      at: clock.now(),
    });
    expect(dropped(session)).toHaveLength(2);
  });

  function usageMapping(report: (event: AdapterEvent) => void, refusal?: string) {
    return new ClaudeCodeMapping({
      report,
      init: () => refusal,
      drop: () => {},
      startupFailed: () => {},
      consumed: () => {},
      commands: () => {},
      compactionStarting: () => {},
      compactionEnded: () => {},
    });
  }

  test("a late result for a refused mode keeps its own sequence and settlement time", async () => {
    const { running, sessions, db, report, clock } = setup();
    const session = await running();
    const mapping = usageMapping(report, "refused");
    const at = clock.now();
    mapping.message({ type: "system", subtype: "init", claude_code_version: "1" });
    clock.advance(50);
    sessions.send({ session, text: "next" });
    await tick();
    for (const n of [2, 5])
      mapping.message({
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: n,
        modelUsage: {
          m: {
            inputTokens: n,
            outputTokens: n,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      });
    expect(db.prepare("SELECT turn_seq,at,input FROM usage ORDER BY id").all()).toEqual([
      { turn_seq: 1, at, input: 2 },
      { turn_seq: 3, at: clock.now(), input: 3 },
    ]);
  });

  test("a successful compact with usage and no item keeps a sequence of its own", async () => {
    const { running, sessions, db, report, clock } = setup();
    const session = await running();
    report({ type: "turn-ended", outcome: "done" });
    sessions.compact({ session });
    await tick();
    const at = clock.now();
    report(event);
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(50);
    sessions.send({ session, text: "next" });
    await tick();
    report(event);
    report({ type: "turn-ended", outcome: "done" });
    expect(db.prepare("SELECT turn_seq,at,input FROM usage ORDER BY id").all()).toEqual([
      { turn_seq: 2, at, input: 3 },
      { turn_seq: 3, at: clock.now(), input: 3 },
    ]);
  });

  test("failure to settle rolls the timestamp back with the state", async () => {
    const { running, report, db, failed } = setup();
    await running();
    report(event);
    db.exec(`CREATE TRIGGER refuse_settle BEFORE UPDATE OF state ON sessions WHEN NEW.state = 'done' BEGIN
      SELECT RAISE(ABORT,'missing stamp') WHERE EXISTS (SELECT 1 FROM usage WHERE at IS NULL);
      SELECT RAISE(ABORT,'cannot settle');
    END`);
    report({ type: "turn-ended", outcome: "done" });
    expect(String(failed[0])).toContain("cannot settle");
    expect(db.prepare("SELECT at FROM usage").get()).toEqual({ at: null });
  });

  test("all 32 model names survive until a 33rd arrives", async () => {
    const { running, report, db } = setup();
    await running();
    for (let i = 0; i < 32; i++) report({ ...event, model: String(i) });
    expect(db.prepare("SELECT count(model) AS n FROM usage").get()).toEqual({ n: 32 });
    report({ ...event, model: "32" });
    expect(db.prepare("SELECT count(model) AS n, count(*) AS total FROM usage").get()).toEqual({
      n: 31,
      total: 32,
    });
  });

  test("a failed totals write rolls back every model in the result", async () => {
    const { running, report, db, failed, sessions } = setup();
    const id = await running();
    const previous = { cost: "0.000007", models: [] };
    report({ ...event, model: null, totals: previous });
    db.exec(`CREATE TEMP TRIGGER refuse_totals BEFORE UPDATE OF usage_so_far ON sessions BEGIN
      SELECT RAISE(ABORT,'cannot save totals');
    END`);
    report({ ...event, more: true });
    report({ ...event, model: "small", totals: { cost: "0.000021", models: [] } });
    expect(String(failed[0])).toContain("cannot save totals");
    expect(sessions.usage.soFar(id)).toEqual(previous);
    expect(db.prepare("SELECT model FROM usage").all()).toEqual([{ model: null }]);
  });

  test("a result without a billable increment still replaces the saved running totals", async () => {
    const { running, report, db, sessions } = setup();
    const id = await running();
    const mapping = usageMapping(report);
    const message = { type: "result", subtype: "success", is_error: false, modelUsage: {} };
    mapping.message({ ...message, total_cost_usd: 0.0000031 });
    sessions.send({ session: id, text: "next" });
    await tick();
    mapping.message({ ...message, total_cost_usd: 0.0000032 });
    expect(sessions.usage.soFar(id)).toEqual({ cost: "0.0000032", models: [] });
    expect(db.prepare("SELECT cost_micros FROM usage").all()).toEqual([{ cost_micros: 3 }]);
  });

  test("a crash retains usage but does not invent running totals from the events", async () => {
    const { running, report, db, clock } = setup();
    const session = await running();
    report(event);
    report({ ...event, model: null });
    clock.advance(100);
    const next = setup({ db, clock });
    expect(db.prepare("SELECT at FROM usage").all()).toEqual([
      { at: clock.now() },
      { at: clock.now() },
    ]);
    next.sessions.send({ session, text: "go" });
    await tick();
    expect(next.opened[0]?.options.usageSoFar).toBeUndefined();
  });
});

test("a setup update is blocked only by a running turn of the same agent", async () => {
  const { sessions, running, report } = setup();
  expect(sessions.hasRunningTurn("test")).toBe(false);
  await running();
  expect(sessions.hasRunningTurn("test")).toBe(true);
  expect(sessions.hasRunningTurn("other")).toBe(false);
  report({ type: "turn-ended", outcome: "done" });
  expect(sessions.hasRunningTurn("test")).toBe(false);
});

describe("subagents of the open adapter session", () => {
  const capabilities = { subagents: true, stopSubagent: true };
  const content = {
    kind: "subagent",
    name: null,
    description: "Check",
    depth: 1,
    status: "running",
    progress: null,
    duration: null,
    result: null,
    resultCut: false,
  };
  const added = { type: "item-added", key: "private", content } as const;
  const changed = (fields: Record<string, unknown>) =>
    ({ ...added, type: "item-changed", content: { ...content, ...fields } }) as const;
  const done = { type: "turn-ended", outcome: "done" } as const;
  test("a stop capability requires reporting", () => {
    expect(() =>
      checkAdapterModes([testAdapter("test", undefined, { stopSubagent: true }).adapter]),
    ).toThrow(/without reporting/);
  });

  test("idle updates and another run keep their envelope and reach live and returning readers", async () => {
    const { sessions, running, report, items, directory, clock, stops, last } = setup({
      capabilities,
    });
    const session = await running();
    report(added);
    report(done);
    const first = items(session)[1]!;
    expect(first).toMatchObject({ kind: "subagent", status: "running" });
    const { id, seq, time, rev } = first;
    const events: TimelineItem[] = [];
    sessions.subscribe({ session }, (event) => events.push(...event.items));
    clock.advance(500);
    report(changed({ status: "done", duration: 500 }));
    report(changed({ status: "done", duration: 500, result: "Report" }));
    report(changed({ description: "Second run" }));
    const after = items(session)[1]!;
    expect(after).toMatchObject({
      id,
      seq,
      time,
      rev: rev + 3,
      status: "running",
      description: "Second run",
    });
    expect(events.map((item) => item.rev)).toEqual([rev + 1, rev + 2, rev + 3]);
    expect(
      sessions.subscribe({ session, cursor: { epoch: directory.epoch, seq: rev } }, () => {}).result
        .items,
    ).toEqual([after]);
    report({ ...added, key: "unseen" });
    report({ ...changed({}), content: message("ignored") });
    expect(items(session)).toEqual([expect.objectContaining({ kind: "user" }), after]);
    const stopping = sessions.stopSubagent({ session, item: id });
    expect(stops.map((stop) => stop.key)).toEqual(["private"]);
    report(changed({ status: "stopped", duration: 10 }));
    await expect(sessions.stopSubagent({ session, item: id })).rejects.toMatchObject({
      code: "invalid_params",
    });
    stops[0]!.resolve({ outcome: "stopped" });
    expect(await stopping).toEqual({});
    expect(last().interrupts).toBe(0);
    expect(items(session)[1]).toMatchObject({ id, status: "stopped" });
  });

  test("missing, wrong-session and wrong-kind items come before the capability and state checks", async () => {
    const { running, report, items, sessions } = setup({ capabilities: { subagents: true } });
    const session = await running();
    report(added);
    report(changed({ status: "done", duration: 1 }));
    report(done);
    const item = items(session)[1]!.id;
    for (const params of [
      { session: "missing", item },
      { session, item: "missing" },
      { session: await running(), item },
      { session, item: items(session)[0]!.id },
    ]) {
      await expect(sessions.stopSubagent(params)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(sessions.stopSubagent({ session, item })).rejects.toMatchObject({
      code: "unsupported",
    });
  });

  test("one ten-second deadline, concurrent stops, late answers and bounded refusals", async () => {
    const { running, report, items, sessions, clock, stops } = setup({ capabilities });
    const session = await running();
    report(added);
    report({ ...added, key: "another" });
    clock.advance(batchMs);
    const stop = () => sessions.stopSubagent({ session, item: items(session)[1]!.id });
    const first = stop();
    const second = sessions.stopSubagent({ session, item: items(session)[2]!.id });
    stops[1]!.resolve({ outcome: "failed", text: "a\n" + "🐋".repeat(1024) });
    await expect(second).rejects.toMatchObject({
      code: "agent_unavailable",
      message: "a " + "🐋".repeat(1021) + "…",
    });
    clock.advance(9999);
    await expect(stop()).rejects.toMatchObject({ code: "session_busy" });
    clock.advance(1);
    await expect(first).rejects.toMatchObject({ code: "timed_out" });
    const retry = stop();
    stops[0]!.resolve({ outcome: "stopped" });
    await expect(stop()).rejects.toMatchObject({ code: "session_busy" });
    stops[2]!.resolve({ outcome: "stopped" });
    expect(await retry).toEqual({});
    expect(items(session)[1]).toMatchObject({ status: "running" });
    const interrupt = sessions.stop({ session });
    report(done);
    await interrupt;
    expect(items(session).slice(1, 3)).toMatchObject([
      { status: "stopped" },
      { status: "stopped" },
    ]);
  });

  test("idle release keeps synchronous reports and discards events and stop replies after replacement", async () => {
    const { running, report, items, sessions, clock, last, stops, failures } = setup({
      capabilities,
    });
    const session = await running();
    const old = last().options.report;
    report(added);
    report({ ...added, key: "second" });
    report(done);
    clock.advance(idleCloseMs - 1);
    const stopping = sessions.stopSubagent({ session, item: items(session)[1]!.id });
    failures.reportOnClose = [changed({ status: "done", result: "Last", duration: 7 })];
    clock.advance(1);
    await expect(stopping).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(items(session).slice(1)).toMatchObject([
      { status: "done", result: "Last" },
      { status: "stopped" },
    ]);
    sessions.send({ session, text: "again" });
    await tick();
    report(added);
    report(done);
    old(changed({ status: "failed", error: "Late" }));
    stops[0]!.resolve({ outcome: "stopped" });
    expect(items(session).at(-1)).toMatchObject({ status: "running" });
    report({ type: "exited", code: 0, signal: null });
    expect(items(session).at(-1)).toMatchObject({ status: "stopped" });
  });

  test.each([true, false])("crash recovery settles an open item once, idle = %s", async (idle) => {
    const { running, report, db, clock, items } = setup({ capabilities });
    const session = await running();
    report(added);
    if (idle) report(done);
    clock.advance(batchMs);
    const first = items(session)[1]!;
    const next = setup({ db, capabilities });
    next.sessions.recover();
    expect(next.state(session)).toBe(idle ? "done" : "stopped");
    expect(next.items(session)[1]).toMatchObject({
      id: first.id,
      status: "stopped",
      duration: null,
      rev: first.rev + 1,
    });
    expect(next.items(session).filter((item) => item.kind === "turn-end")).toMatchObject(
      idle ? [] : [{ outcome: "interrupted" }],
    );
    expect(next.opened).toHaveLength(0);
  });

  test("server shutdown flushes pending items and closes runs even between turns", async () => {
    const { running, report, sessions, db } = setup({ capabilities });
    const session = await running();
    report(added);
    report(done);
    await sessions.close();
    expect(setup({ db }).items(session)[1]).toMatchObject({ status: "stopped", duration: 0 });
  });
});

import type { DatabaseSync } from "node:sqlite";
import {
  maxArchivedReads,
  maxSnoozeMs,
  type DirectoryChanged,
  type Entity,
  type SessionEntity,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { Settings } from "./settings.ts";
import { ClaudeLimits } from "./claude-code-limits.ts";
import { PlanLimits } from "./usage/limits.ts";
import { AgentModels } from "./agent-models.ts";
import { AgentModes } from "./agent-modes.ts";
import { isStorageError } from "./database.ts";
import { Directory, maxCatchUpSessions, maxDirectoryArchived } from "./directory.ts";
import { Machine } from "./machine.ts";
import { MethodError } from "./method-error.ts";
import { maxProjects, Projects } from "./projects.ts";
import { archivedSessionCount } from "./session-store.ts";
import {
  idleCloseMs,
  maxHeldArchived,
  maxQueued,
  maxSessions,
  Sessions,
  wakeCheckMs,
} from "./sessions.ts";
import { memoryDatabase } from "./test-connection.ts";
import { temporaryFolder } from "./test-support.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "./test-sessions.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const minute = 60_000;
const day = 24 * 60 * minute;

const tick = () => new Promise((resolve) => setImmediate(resolve));

const approval = {
  type: "request",
  key: "k",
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
} as const;

function setup(
  options: {
    db?: DatabaseSync;
    dataDir?: string;
    clock?: TestClock;
    limit?: number;
    maxQueued?: number;
    presence?: { present: () => Promise<boolean> };
  } = {},
) {
  const db = options.db ?? memoryDatabase();
  if (!options.db) {
    db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
      projectId,
      "Payments API",
      "/srv/api",
      "trusted",
    );
  }
  const clock = options.clock ?? new TestClock();
  const directory = new Directory();
  const changes: DirectoryChanged[] = [];
  directory.subscribe(undefined, (change) => changes.push(change));
  const logs: string[] = [];
  const failed: unknown[] = [];
  const closedTerminals: string[] = [];
  const log = (line: string) => logs.push(line);
  const machine = new Machine({ directory, readHostName: () => "forge", log, id: "machine" });
  machine.start(archivedSessionCount(db));
  const test = testAdapter("test", undefined, { limitStop: true, limits: true });
  test.adapter.readLimits = async () => ({ plan: null, banked: null, windows: [] });
  const settings = new Settings({ db, directory, log, containsToken: () => false });
  settings.load();
  const limits = new PlanLimits({
    adapters: [test.adapter],
    check: async () => ({ state: "ready", version: null }),
    environment: async () => ({}),
    clock,
    log,
  });
  const projects = new Projects({
    db,
    directory,
    log,
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const sessions = new Sessions({
    limits,
    limitSettings: () => settings.values,
    db,
    directory,
    adapters: [test.adapter],
    limit: options.limit ?? maxSessions,
    projects,
    modes: new AgentModes([test.adapter], log),
    defaultMode: () => "full-access",
    log,
    rawLog: { write: () => {} },
    environment: () => Promise.resolve({}),
    fail: (error) => failed.push(error),
    processes: new MemoryProcesses(),
    idleCloseMs,
    maxQueued: options.maxQueued ?? maxQueued,
    attachments: testAttachments(db, clock),
    pages: { ...testPages, dataDir: options.dataDir ?? testPages.dataDir },
    models: new AgentModels({
      check: async () => ({ state: "ready", version: null }),
      environment: () => Promise.resolve({}),
      clock,
      log,
    }),
    clock,
    ...(options.presence && { presence: options.presence }),
    archivedCount: (count) => machine.setArchivedSessions(count),
    closeTerminals: (id) => {
      closedTerminals.push(id);
      return Promise.resolve();
    },
  });
  sessions.recover();
  projects.load();
  sessions.load();
  const data = (id: string): SessionEntity["data"] => {
    const entity = sessions.read({ sessions: [id] }).sessions[0];
    if (entity === undefined) throw new Error(`No session ${id}`);
    return entity.data;
  };
  const start = () => sessions.start({ project: projectId, agent: "test" }).session.id;
  const startAndRunTurn = async () => {
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    test.report({ type: "turn-ended", outcome: "done" });
    return id;
  };
  const changed = (from: number) =>
    changes.slice(from).flatMap((change) => change.entities as Entity[]);
  const sessionSeq = (id: string) =>
    Number(db.prepare("SELECT seq FROM sessions WHERE id = ?").get(id)?.seq);
  return {
    db,
    clock,
    directory,
    changes,
    changed,
    logs,
    failed,
    closedTerminals,
    settings,
    sessions,
    data,
    start,
    startAndRunTurn,
    sessionSeq,
    ...test,
  };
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

async function asyncRefusalOf(call: () => Promise<unknown>) {
  try {
    await call();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

const readOnly = (db: DatabaseSync) => db.exec("PRAGMA query_only = ON");

describe("read marks", () => {
  test("a settled turn makes the session unread by activity at its seq, whatever its outcome", async () => {
    const ends: AdapterEvent[] = [
      { type: "turn-ended", outcome: "done" },
      { type: "turn-ended", outcome: "failed", error: "It broke" },
      { type: "turn-ended", outcome: "interrupted" },
    ];
    for (const end of ends) {
      const { sessions, start, report, data, db, sessionSeq } = setup();
      const id = start();
      sessions.send({ session: id, text: "go" });
      await tick();
      expect(data(id).unread).toBe(false);
      report(end);
      expect(data(id).unread).toBe(true);
      expect(db.prepare("SELECT unread_by, unread_seq FROM sessions").get()).toEqual({
        unread_by: "activity",
        unread_seq: sessionSeq(id),
      });
    }
  });

  test("a stopped turn makes the session unread", async () => {
    const { sessions, start, data, report } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    const stopping = sessions.stop({ session: id });
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(data(id)).toMatchObject({ state: "stopped", unread: true });
  });

  test("a turn the server records as interrupted at start makes the session unread", async () => {
    const first = setup();
    const id = first.start();
    first.sessions.send({ session: id, text: "go" });
    await tick();
    const next = setup({ db: first.db });
    expect(next.data(id)).toMatchObject({ state: "stopped", unread: true });
    const seq = next.sessionSeq(id);
    next.sessions.markRead({ session: id, seq: seq - 1 });
    expect(next.data(id).unread).toBe(true);
    next.sessions.markRead({ session: id, seq });
    expect(next.data(id).unread).toBe(false);
  });

  test("becoming needs-you makes the session unread, in the change that makes it needs-you", async () => {
    const { sessions, start, report, changed, changes } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    const from = changes.length;
    report(approval);
    const [change] = changed(from) as SessionEntity[];
    expect(change?.data).toMatchObject({ state: "needs-you", unread: true });
  });

  test("a second request while the session needs the user does not make it unread again", async () => {
    const { sessions, start, report, data, sessionSeq } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    report(approval);
    sessions.markRead({ session: id, seq: sessionSeq(id) });
    report({ ...approval, key: "k2" });
    expect(data(id)).toMatchObject({ state: "needs-you", unread: false });
  });

  test("starting a session does not make it unread, and archiving, pinning, snoozing and renaming leave the mark", async () => {
    const { sessions, start, startAndRunTurn, data, clock } = setup();
    expect(data(start()).unread).toBe(false);
    const id = await startAndRunTurn();
    sessions.pin({ session: id, pinned: true });
    sessions.snooze({ session: id, until: clock.now() + minute });
    sessions.rename({ session: id, title: "Fix the build" });
    await sessions.archive({ session: id, archived: true });
    expect(data(id).unread).toBe(true);
    await sessions.archive({ session: id, archived: false });
    expect(data(id).unread).toBe(true);
    const read = start();
    sessions.pin({ session: read, pinned: true });
    await sessions.archive({ session: read, archived: true });
    expect(data(read).unread).toBe(false);
  });

  test("markRead without seq clears activity and the user's own mark", async () => {
    const { sessions, startAndRunTurn, start, data } = setup();
    const byActivity = await startAndRunTurn();
    sessions.markRead({ session: byActivity });
    expect(data(byActivity).unread).toBe(false);
    const byUser = start();
    sessions.markUnread({ session: byUser });
    expect(data(byUser).unread).toBe(true);
    sessions.markRead({ session: byUser });
    expect(data(byUser).unread).toBe(false);
  });

  test("markRead with seq clears activity at or below it, and leaves later activity and the user's mark", async () => {
    const { sessions, startAndRunTurn, start, data, sessionSeq } = setup();
    const id = await startAndRunTurn();
    const seq = sessionSeq(id);
    sessions.markRead({ session: id, seq: seq - 1 });
    expect(data(id).unread).toBe(true);
    sessions.markRead({ session: id, seq });
    expect(data(id).unread).toBe(false);
    const marked = await startAndRunTurn();
    sessions.markUnread({ session: marked });
    sessions.markRead({ session: marked, seq: Number.MAX_SAFE_INTEGER });
    expect(data(marked).unread).toBe(true);
    const other = start();
    sessions.markUnread({ session: other });
    sessions.markRead({ session: other, seq: 0 });
    expect(data(other).unread).toBe(true);
  });

  test("activity on a session the user marked unread keeps the user's mark", async () => {
    const { sessions, start, report, data, sessionSeq } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    sessions.markUnread({ session: id });
    report({ type: "turn-ended", outcome: "done" });
    sessions.markRead({ session: id, seq: sessionSeq(id) });
    expect(data(id).unread).toBe(true);
  });

  test("a send makes the session read, whether it starts a turn, queues or steers", async () => {
    const { sessions, startAndRunTurn, start, data } = setup();
    const id = await startAndRunTurn();
    sessions.send({ session: id, text: "again" });
    expect(data(id).unread).toBe(false);
    for (const delivery of ["queue", "steer"] as const) {
      sessions.markUnread({ session: id });
      sessions.send({ session: id, text: "more", delivery });
      expect(data(id).unread, delivery).toBe(false);
    }
    const marked = start();
    sessions.markUnread({ session: marked });
    sessions.send({ session: marked, text: "go" });
    expect(data(marked).unread).toBe(false);
  });

  test("a turn the queue starts with no one at the keyboard leaves the mark of the turn before it", async () => {
    const { sessions, start, report, data } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    sessions.send({ session: id, text: "next", delivery: "queue" });
    report({ type: "turn-ended", outcome: "done" });
    expect(data(id)).toMatchObject({ state: "working", unread: true });
  });

  test("a call that changes nothing makes no directory change", async () => {
    const { sessions, startAndRunTurn, start, changes, sessionSeq } = setup();
    const read = start();
    let from = changes.length;
    sessions.markRead({ session: read });
    sessions.markRead({ session: read, seq: 3 });
    expect(changes.length).toBe(from);
    const marked = start();
    sessions.markUnread({ session: marked });
    from = changes.length;
    sessions.markUnread({ session: marked });
    expect(changes.length).toBe(from);
    const id = await startAndRunTurn();
    sessions.markRead({ session: id, seq: sessionSeq(id) });
    from = changes.length;
    sessions.markRead({ session: id, seq: sessionSeq(id) });
    expect(changes.length).toBe(from);
  });

  test("a turn's unread mark that cannot be written is escalated", async () => {
    const { sessions, start, report, failed, db, data } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    readOnly(db);
    report({ type: "turn-ended", outcome: "done" });
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
    expect(data(id)).toMatchObject({ state: "working", unread: false });
  });
});

describe("pins", () => {
  test("pinning sets the time once, and unpinning clears it; a change of nothing makes none", () => {
    const { sessions, start, data, clock, changes } = setup();
    const id = start();
    sessions.pin({ session: id, pinned: true });
    const pinnedAt = clock.now();
    expect(data(id).pinnedAt).toBe(pinnedAt);
    clock.advance(minute);
    const from = changes.length;
    sessions.pin({ session: id, pinned: true });
    expect(changes.length).toBe(from);
    expect(data(id).pinnedAt).toBe(pinnedAt);
    sessions.pin({ session: id, pinned: false });
    expect(data(id).pinnedAt).toBeNull();
    const after = changes.length;
    sessions.pin({ session: id, pinned: false });
    expect(changes.length).toBe(after);
  });

  test("pinning an archived session fails with session_archived, and unpinning it succeeds", async () => {
    const { sessions, start, changes } = setup();
    const id = start();
    await sessions.archive({ session: id, archived: true });
    expect(refusalOf(() => sessions.pin({ session: id, pinned: true }))).toEqual({
      code: "session_archived",
      message: "The session is archived, so it cannot be pinned",
    });
    const from = changes.length;
    expect(sessions.pin({ session: id, pinned: false })).toEqual({});
    expect(changes.length).toBe(from);
  });
});

describe("renaming", () => {
  test("a rename stores the title as the user's own, in any state and archived", async () => {
    const { sessions, start, data, db, changed, changes } = setup();
    const id = start();
    sessions.rename({ session: id, title: "Fix the build" });
    expect(data(id).title).toBe("Fix the build");
    expect(db.prepare("SELECT title, title_by_user FROM sessions").get()).toEqual({
      title: "Fix the build",
      title_by_user: 1,
    });
    sessions.send({ session: id, text: "go" });
    sessions.rename({ session: id, title: "While working" });
    expect(data(id)).toMatchObject({ title: "While working", state: "working" });
    const other = start();
    await sessions.archive({ session: other, archived: true });
    const from = changes.length;
    sessions.rename({ session: other, title: "Old spike" });
    expect(changed(from)).toEqual([
      expect.objectContaining({
        id: other,
        data: expect.objectContaining({ title: "Old spike", archivedAt: expect.any(Number) }),
      }),
    ]);
  });

  test("a rename to the same title makes no directory change", () => {
    const { sessions, start, changes } = setup();
    const id = start();
    sessions.rename({ session: id, title: "Same" });
    const from = changes.length;
    sessions.rename({ session: id, title: "Same" });
    expect(changes.length).toBe(from);
  });
});

describe("snoozing", () => {
  test("a time in the past, now, or past 366 days is refused; 366 days is taken", () => {
    const { sessions, start, clock, data } = setup();
    const id = start();
    const now = clock.now();
    for (const until of [now - 1, now, now + maxSnoozeMs + 1, now + 367 * day]) {
      expect(refusalOf(() => sessions.snooze({ session: id, until }))).toEqual({
        code: "invalid_params",
        message: "A session is snoozed until a time after now and at most 366 days after now",
      });
    }
    expect(data(id).snoozedUntil).toBeNull();
    sessions.snooze({ session: id, until: now + maxSnoozeMs });
    expect(data(id).snoozedUntil).toBe(now + maxSnoozeMs);
    sessions.snooze({ session: id, until: now + 1 });
    expect(data(id).snoozedUntil).toBe(now + 1);
  });

  test("snoozing an archived session fails with session_archived, and waking it changes nothing", async () => {
    const { sessions, start, clock, changes } = setup();
    const id = start();
    await sessions.archive({ session: id, archived: true });
    expect(refusalOf(() => sessions.snooze({ session: id, until: clock.now() + minute }))).toEqual({
      code: "session_archived",
      message: "The session is archived, so it cannot be snoozed",
    });
    const from = changes.length;
    sessions.snooze({ session: id, until: null });
    expect(changes.length).toBe(from);
  });

  test("a session wakes at its time, in one change, and stays pinned", () => {
    const { sessions, start, clock, data, changed, changes, logs } = setup();
    const id = start();
    sessions.pin({ session: id, pinned: true });
    sessions.snooze({ session: id, until: clock.now() + 10 * minute });
    clock.advance(10 * minute - 1);
    expect(data(id).snoozedUntil).not.toBeNull();
    const from = changes.length;
    clock.advance(1);
    expect(changed(from)).toEqual([
      expect.objectContaining({
        id,
        data: expect.objectContaining({ snoozedUntil: null, pinnedAt: expect.any(Number) }),
      }),
    ]);
    expect(logs).toContain(`Woke session ${id}: its snooze ended`);
  });

  test("a turn's end wakes the session and marks it unread in one change", async () => {
    const { sessions, start, report, clock, changed, changes } = setup();
    const id = start();
    sessions.send({ session: id, text: "go" });
    await tick();
    sessions.snooze({ session: id, until: clock.now() + day });
    const from = changes.length;
    report({ type: "turn-ended", outcome: "failed", error: "It broke" });
    expect(changed(from)).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ state: "error", unread: true, snoozedUntil: null }),
      }),
    ]);
  });

  test("needing the user and starting a turn do not wake it; writing to it and waking it do", async () => {
    const { sessions, startAndRunTurn, start, report, clock, data } = setup();
    const id = await startAndRunTurn();
    sessions.snooze({ session: id, until: clock.now() + day });
    sessions.compact({ session: id });
    expect(data(id).state).toBe("working");
    expect(data(id).snoozedUntil).not.toBeNull();
    const asked = start();
    sessions.send({ session: asked, text: "go" });
    await tick();
    sessions.snooze({ session: asked, until: clock.now() + day });
    report(approval);
    expect(data(asked).state).toBe("needs-you");
    expect(data(asked).snoozedUntil).not.toBeNull();
    sessions.send({ session: asked, text: "more", delivery: "queue" });
    expect(data(asked).snoozedUntil).toBeNull();
    sessions.snooze({ session: asked, until: clock.now() + day });
    sessions.snooze({ session: asked, until: null });
    expect(data(asked).snoozedUntil).toBeNull();
  });

  test("a send that starts a turn wakes the session", () => {
    const { sessions, start, clock, data } = setup();
    const id = start();
    sessions.snooze({ session: id, until: clock.now() + day });
    sessions.send({ session: id, text: "go" });
    expect(data(id)).toMatchObject({ state: "working", snoozedUntil: null });
  });

  test("a check at least once a minute wakes a session whose timer the sleep of the machine delayed", () => {
    const { sessions, start, clock, data } = setup();
    const id = start();
    sessions.snooze({ session: id, until: clock.now() + day });
    clock.jump(2 * day);
    clock.advance(wakeCheckMs - 1);
    expect(data(id).snoozedUntil).not.toBeNull();
    clock.advance(1);
    expect(data(id).snoozedUntil).toBeNull();
  });

  test("one timer serves every snooze, and no timer is set further than a minute ahead", () => {
    const clock = new TestClock();
    const delays: number[] = [];
    const setTimeout = clock.setTimeout.bind(clock);
    clock.setTimeout = (callback, ms) => {
      delays.push(ms);
      return setTimeout(callback, ms);
    };
    const { sessions, start, data } = setup({ clock });
    const ids = Array.from({ length: 30 }, () => start());
    const before = clock.pending;
    ids.forEach((id, index) =>
      sessions.snooze({ session: id, until: clock.now() + maxSnoozeMs - index }),
    );
    expect(clock.pending).toBe(before + 1);
    expect(Math.max(...delays)).toBeLessThanOrEqual(wakeCheckMs);
    clock.advance(10 * wakeCheckMs);
    expect(ids.every((id) => data(id).snoozedUntil !== null)).toBe(true);
    expect(clock.pending).toBe(before + 1);
  });

  test("at load, every passed snooze is woken in one transaction with no change after the load, and a future one is kept", () => {
    const first = setup();
    const passed = first.start();
    const future = first.start();
    first.sessions.snooze({ session: passed, until: first.clock.now() + minute });
    first.sessions.snooze({ session: future, until: first.clock.now() + day });
    const clock = new TestClock();
    clock.time = first.clock.now() + 2 * minute;
    const next = setup({ db: first.db, clock });
    expect(next.data(passed).snoozedUntil).toBeNull();
    expect(next.data(future).snoozedUntil).toBe(first.clock.now() + day);
    expect(next.logs).toContain(`Woke session ${passed}: its snooze ended`);
    const sessionChanges = next.changes.filter((change) =>
      change.entities.some((entity) => entity.id === passed),
    );
    expect(sessionChanges).toHaveLength(1);
    clock.advance(day);
    expect(next.data(future).snoozedUntil).toBeNull();
  });

  test("a wake that cannot be written is escalated", () => {
    const { sessions, start, clock, db, failed } = setup();
    const id = start();
    sessions.snooze({ session: id, until: clock.now() + minute });
    readOnly(db);
    clock.advance(minute);
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
  });
});

describe("archiving", () => {
  test("archiving sets the time and clears the pin and the snooze, then the machine's count follows", async () => {
    const { sessions, start, clock, data, changed, changes, logs } = setup();
    const id = start();
    sessions.pin({ session: id, pinned: true });
    sessions.snooze({ session: id, until: clock.now() + day });
    const from = changes.length;
    await sessions.archive({ session: id, archived: true });
    expect(changed(from)).toEqual([
      expect.objectContaining({
        kind: "session",
        data: expect.objectContaining({
          archivedAt: clock.now(),
          pinnedAt: null,
          snoozedUntil: null,
        }),
      }),
      expect.objectContaining({
        kind: "machine",
        data: { name: "forge", hostName: "forge", icon: "", archivedSessions: 1 },
      }),
    ]);
    expect(data(id).archivedAt).toBe(clock.now());
    expect(logs).toContain(`Archived session ${id}`);
    const again = changes.length;
    await sessions.archive({ session: id, archived: true });
    expect(changes.length).toBe(again);
  });

  test("unarchiving clears the time and lowers the count", async () => {
    const { sessions, start, data, changed, changes, logs } = setup();
    const id = start();
    await sessions.archive({ session: id, archived: true });
    const from = changes.length;
    await sessions.archive({ session: id, archived: false });
    expect(changed(from).map((entity) => [entity.kind, entity.data])).toEqual([
      ["session", expect.objectContaining({ archivedAt: null })],
      ["machine", { name: "forge", hostName: "forge", icon: "", archivedSessions: 0 }],
    ]);
    expect(data(id).archivedAt).toBeNull();
    expect(logs).toContain(`Unarchived session ${id}`);
    const again = changes.length;
    await sessions.archive({ session: id, archived: false });
    expect(changes.length).toBe(again);
  });

  test("a session whose turn runs, or that needs the user, or that a tool holds working, cannot be archived", async () => {
    const { sessions, start, report, clock, data } = setup();
    const busy = {
      code: "session_busy",
      message: "The session is working on a turn, so it cannot be archived until the turn ends",
    };
    const id = start();
    sessions.send({ session: id, text: "go" });
    expect(await asyncRefusalOf(() => sessions.archive({ session: id, archived: true }))).toEqual(
      busy,
    );
    await tick();
    report(approval);
    expect(data(id).state).toBe("needs-you");
    expect(await asyncRefusalOf(() => sessions.archive({ session: id, archived: true }))).toEqual(
      busy,
    );
    expect(data(id).archivedAt).toBeNull();
    report({ type: "turn-ended", outcome: "done" });
    sessions.setHold(id, { reason: "a build", until: clock.now() + minute });
    expect(data(id).state).toBe("working");
    expect(await asyncRefusalOf(() => sessions.archive({ session: id, archived: true }))).toEqual(
      busy,
    );
    clock.advance(minute);
    expect(data(id).state).toBe("done");
    await sessions.archive({ session: id, archived: true });
    expect(data(id).archivedAt).toBe(clock.now());
  });

  test("an open agent process is closed with nothing added to the timeline, and the next send resumes it", async () => {
    const { sessions, startAndRunTurn, opened, data, last } = setup();
    const id = await startAndRunTurn();
    last().options.report({ type: "reference", reference: "conversation-1" });
    const items = sessions.fetch({ session: id }).items.length;
    await sessions.archive({ session: id, archived: true });
    expect(last().closes).toBe(1);
    expect(sessions.fetch({ session: id }).items).toHaveLength(items);
    sessions.send({ session: id, text: "again" });
    expect(data(id)).toMatchObject({ state: "working", archivedAt: null });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBe("conversation-1");
  });

  test("archiving closes the terminals of that session only", async () => {
    const { sessions, start, closedTerminals } = setup();
    const id = start();
    start();
    await sessions.archive({ session: id, archived: true });
    expect(closedTerminals).toEqual([id]);
  });

  test("a send to an archived session unarchives it in the same change as the message, then the count follows", async () => {
    const { sessions, start, changed, changes, data } = setup();
    const id = start();
    await sessions.archive({ session: id, archived: true });
    const from = changes.length;
    sessions.send({ session: id, text: "go" });
    expect(changed(from).map((entity) => [entity.kind, entity.data])).toEqual([
      ["session", expect.objectContaining({ state: "working", archivedAt: null })],
      ["machine", { name: "forge", hostName: "forge", icon: "", archivedSessions: 0 }],
    ]);
    expect(sessions.fetch({ session: id }).items).toHaveLength(1);
    expect(data(id).archivedAt).toBeNull();
  });

  test("an archived session cannot compact its conversation", async () => {
    const { sessions, startAndRunTurn } = setup();
    const id = await startAndRunTurn();
    await sessions.archive({ session: id, archived: true });
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual({
      code: "session_archived",
      message: "The session is archived, so it cannot compact its conversation",
    });
  });

  test("archived sessions are not held in memory, beyond the most recently used 100", async () => {
    const first = setup();
    const ids = Array.from({ length: 150 }, () => first.start());
    for (const id of ids) await first.sessions.archive({ session: id, archived: true });
    expect(first.sessions.size).toBe(0);
    expect(first.sessions.held).toBe(maxHeldArchived);
    const next = setup({ db: first.db });
    expect(next.sessions.held).toBe(0);
    for (const id of ids) next.sessions.rename({ session: id, title: "Read again" });
    expect(next.sessions.held).toBe(maxHeldArchived);
    expect(next.data(ids[0] ?? "").title).toBe("Read again");
  });

  test("an archived session a timeline subscriber follows stays held, and follows the session after a send", async () => {
    const { sessions, start, report } = setup();
    const id = start();
    await sessions.archive({ session: id, archived: true });
    const seen: number[] = [];
    sessions.subscribe({ session: id }, (change) => seen.push(change.items.length));
    for (let index = 0; index < maxHeldArchived; index++) {
      await sessions.archive({ session: start(), archived: true });
    }
    sessions.send({ session: id, text: "go" });
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    expect(seen.length).toBeGreaterThan(0);
  });

  test("an archive that cannot be written is thrown, and nothing changes", async () => {
    const { sessions, start, db, changes, data } = setup();
    const id = start();
    readOnly(db);
    const from = changes.length;
    await expect(sessions.archive({ session: id, archived: true })).rejects.toSatisfy(
      isStorageError,
    );
    expect(changes.length).toBe(from);
    expect(data(id).archivedAt).toBeNull();
    expect(sessions.size).toBe(1);
  });
});

describe("queued messages of archived sessions", () => {
  test("count towards the server's most after a restart", async () => {
    const first = setup({ maxQueued: 2 });
    const archived = first.start();
    first.sessions.send({ session: archived, text: "go" });
    await tick();
    first.sessions.send({ session: archived, text: "one", delivery: "queue" });
    first.sessions.send({ session: archived, text: "two", delivery: "queue" });
    first.report({ type: "turn-ended", outcome: "failed", error: "It broke" });
    await first.sessions.archive({ session: archived, archived: true });
    const next = setup({ db: first.db, maxQueued: 2 });
    const id = next.start();
    next.sessions.send({ session: id, text: "go" });
    expect(
      refusalOf(() => next.sessions.send({ session: id, text: "more", delivery: "queue" })),
    ).toMatchObject({ code: "queue_full" });
  });
});

describe("the cap on sessions that are not archived", () => {
  const capMessage =
    "This connection already has 3 sessions that are not archived, its most. Archive some to make room.";

  test("a start past the cap is refused, and archiving one makes room", async () => {
    const { sessions, start } = setup({ limit: 3 });
    const [first] = [start(), start(), start()];
    expect(refusalOf(start)).toEqual({ code: "too_many_sessions", message: capMessage });
    await sessions.archive({ session: first ?? "", archived: true });
    start();
    expect(sessions.size).toBe(3);
  });

  test("the production cap refuses the 2,001st session, and counts it as 2,000", () => {
    const { start } = setup({ limit: maxSessions });
    for (let index = 0; index < maxSessions; index++) start();
    expect(refusalOf(start)).toEqual({
      code: "too_many_sessions",
      message:
        "This connection already has 2,000 sessions that are not archived, its most. Archive some to make room.",
    });
  });

  test("an unarchive past the cap is refused, and taken below it", async () => {
    const { sessions, start, data } = setup({ limit: 3 });
    const archived = start();
    await sessions.archive({ session: archived, archived: true });
    start();
    start();
    const other = start();
    expect(
      await asyncRefusalOf(() => sessions.archive({ session: archived, archived: false })),
    ).toEqual({ code: "too_many_sessions", message: capMessage });
    expect(data(archived).archivedAt).not.toBeNull();
    await sessions.archive({ session: other, archived: true });
    await sessions.archive({ session: archived, archived: false });
    expect(data(archived).archivedAt).toBeNull();
  });

  test("a send to an archived session past the cap is refused, and the session stays archived with no message", async () => {
    const { sessions, start, data } = setup({ limit: 3 });
    const archived = start();
    await sessions.archive({ session: archived, archived: true });
    start();
    start();
    const other = start();
    expect(refusalOf(() => sessions.send({ session: archived, text: "go" }))).toEqual({
      code: "too_many_sessions",
      message: capMessage,
    });
    expect(data(archived).archivedAt).not.toBeNull();
    expect(sessions.fetch({ session: archived }).items).toEqual([]);
    await sessions.archive({ session: other, archived: true });
    sessions.send({ session: archived, text: "go" });
    expect(data(archived).archivedAt).toBeNull();
  });

  test("a database past the cap loads every session and logs one line", () => {
    const first = setup();
    for (let index = 0; index < 4; index++) first.start();
    const next = setup({ db: first.db, limit: 3 });
    expect(next.sessions.size).toBe(4);
    expect(
      next.logs.filter((line) => line.includes("sessions that are not archived, more than")),
    ).toEqual([
      "The server holds 4 sessions that are not archived, more than its most of 3: no session can be started or unarchived until some are archived",
    ]);
  });
});

describe("the directory and archived sessions", () => {
  test("a reset leaves out archived sessions, and the machine counts them after a restart", async () => {
    const first = setup();
    const kept = first.start();
    const archived = first.start();
    await first.sessions.archive({ session: archived, archived: true });
    const reset = first.directory.subscribe(undefined, () => {}).result;
    expect(reset.entities.map((entity) => entity.id)).not.toContain(archived);
    expect(reset.entities.map((entity) => entity.id)).toContain(kept);
    const next = setup({ db: first.db });
    const { entities } = next.directory.subscribe(undefined, () => {}).result;
    expect(entities[0]).toMatchObject({ kind: "machine", seq: 1 });
    expect(
      entities.filter((entity) => entity.kind === "session").map((entity) => entity.id),
    ).toEqual([kept]);
    expect(entities.find((entity) => entity.kind === "machine")?.data).toEqual({
      name: "forge",
      hostName: "forge",
      icon: "",
      archivedSessions: 1,
    });
  });

  test("a catch-up holds the sessions archived after the cursor", async () => {
    const { sessions, start, directory } = setup();
    const id = start();
    const cursor = { epoch: directory.epoch, seq: directory.seq };
    await sessions.archive({ session: id, archived: true });
    const { reset, entities } = directory.subscribe(cursor, () => {}).result;
    expect(reset).toBe(false);
    expect(entities.map((entity) => [entity.kind, entity.id])).toEqual([
      ["session", id],
      ["machine", "machine"],
    ]);
  });

  const archivedSession = (index: number): Omit<SessionEntity, "seq"> => ({
    kind: "session",
    id: `s${index}`,
    data: {
      project: projectId,
      agent: "test",
      title: "",
      state: "done",
      created: 1,
      lastActivity: 1,
      archivedAt: 1,
    },
  });

  test("a catch-up of 2,000 sessions is sent, and one of 2,001 is a reset", () => {
    const directory = new Directory();
    const cursor = { epoch: directory.epoch, seq: 0 };
    for (let index = 0; index < maxCatchUpSessions; index++) {
      directory.put({
        ...archivedSession(index),
        data: { ...archivedSession(index).data, archivedAt: null },
      });
    }
    expect(directory.subscribe(cursor, () => {}).result.reset).toBe(false);
    directory.put({
      ...archivedSession(-1),
      data: { ...archivedSession(-1).data, archivedAt: null },
    });
    expect(directory.subscribe(cursor, () => {}).result.reset).toBe(true);
  });

  test("the directory holds the 2,000 archived sessions changed last, and a cursor from before one it let go of gets a reset", () => {
    const directory = new Directory();
    directory.put(archivedSession(0));
    const before = { epoch: directory.epoch, seq: directory.seq - 1 };
    const after = { epoch: directory.epoch, seq: directory.seq };
    for (let index = 1; index < maxDirectoryArchived; index++)
      directory.put(archivedSession(index));
    expect(directory.get("session", "s0")).toBeDefined();
    expect(directory.subscribe(before, () => {}).result.reset).toBe(false);
    directory.put(archivedSession(maxDirectoryArchived));
    expect(directory.get("session", "s0")).toBeUndefined();
    expect(directory.get("session", "s1")).toBeDefined();
    expect(directory.subscribe(before, () => {}).result.reset).toBe(true);
    const caughtUp = directory.subscribe(after, () => {}).result;
    expect(caughtUp.reset).toBe(false);
    expect(caughtUp.entities).toHaveLength(maxDirectoryArchived);
  });

  test("a machine counts its archived sessions only once started", () => {
    const machine = new Machine({
      directory: new Directory(),
      readHostName: () => "forge",
      log: () => {},
    });
    expect(() => machine.setArchivedSessions(1)).toThrow("Start the machine");
  });

  test("an unarchived session is held as any other", () => {
    const directory = new Directory();
    directory.put(archivedSession(0));
    directory.put({
      ...archivedSession(0),
      data: { ...archivedSession(0).data, archivedAt: null },
    });
    for (let index = 1; index <= maxDirectoryArchived; index++)
      directory.put(archivedSession(index));
    expect(directory.get("session", "s0")).toBeDefined();
  });
});

describe("sessions.archived", () => {
  function archive(
    db: DatabaseSync,
    rows: readonly { id: string; at: number; title?: string; project?: string }[],
  ) {
    const insert = db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq, archived_at) VALUES (?, ?, 'test', ?, 'done', 1, 1, 0, ?)",
    );
    db.exec("BEGIN");
    for (const row of rows) insert.run(row.id, row.project ?? projectId, row.title ?? "", row.at);
    db.exec("COMMIT");
  }

  const pad = (index: number) => `s${String(index).padStart(6, "0")}`;

  test("no archived sessions give an empty page with no next", () => {
    const { sessions, directory } = setup();
    expect(sessions.archivedPage({})).toEqual({
      epoch: directory.epoch,
      sessions: [],
      next: null,
    });
  });

  test("a full page with nothing after it has no next", () => {
    const db = memoryDatabase();
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'api', '/srv/api', 'trusted')",
    ).run(projectId);
    archive(
      db,
      Array.from({ length: 50 }, (_, index) => ({ id: pad(index), at: 1000 + index })),
    );
    const { sessions } = setup({ db });
    expect(sessions.archivedPage({})).toMatchObject({ next: null });
    expect(sessions.archivedPage({}).sessions).toHaveLength(50);
  });

  test("120 sessions come in pages of 50, 50 and 20, newest archived first and then by id, descending", () => {
    const db = memoryDatabase();
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'api', '/srv/api', 'trusted')",
    ).run(projectId);
    archive(
      db,
      Array.from({ length: 120 }, (_, index) => ({
        id: pad(index),
        at: 1000 + Math.floor(index / 2),
      })),
    );
    const { sessions } = setup({ db });
    const seen: string[] = [];
    let before: { at: number; id: string } | undefined;
    const sizes: number[] = [];
    for (;;) {
      const page = sessions.archivedPage(before === undefined ? {} : { before });
      sizes.push(page.sessions.length);
      seen.push(...page.sessions.map((entity) => entity.id));
      if (page.next === null) break;
      before = page.next;
    }
    expect(sizes).toEqual([50, 50, 20]);
    const expected = Array.from({ length: 120 }, (_, index) => pad(index)).sort((a, b) => {
      const at = (id: string) => Math.floor(Number(id.slice(1)) / 2);
      return at(b) - at(a) || (a < b ? 1 : -1);
    });
    expect(seen).toEqual(expected);
  });

  test("a query matches every word in the title or the project's name, in any order and any case, and only the first 10 words count", () => {
    const db = memoryDatabase();
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'Payments API', '/srv/api', 'trusted')",
    ).run(projectId);
    archive(db, [
      { id: "a", at: 5, title: "Fix the BUILD" },
      { id: "b", at: 4, title: "Fix the docs" },
      { id: "c", at: 3, title: "100% done_ok" },
      { id: "d", at: 2, title: "Ünïcode Straße" },
    ]);
    const { sessions } = setup({ db });
    const ids = (query: string) =>
      sessions.archivedPage({ query }).sessions.map((entity) => entity.id);
    expect(ids("build fix")).toEqual(["a"]);
    expect(ids("payments FIX")).toEqual(["a", "b"]);
    expect(ids("api build")).toEqual(["a"]);
    expect(ids("nothing")).toEqual([]);
    expect(ids("100%")).toEqual(["c"]);
    expect(ids("%")).toEqual(["c"]);
    expect(ids("_")).toEqual(["c"]);
    expect(ids("ÜNÏCODE straße")).toEqual(["d"]);
    const tenWords = "fix fix fix fix fix fix fix fix fix fix";
    expect(ids(`${tenWords} nothing`)).toEqual(["a", "b"]);
    expect(ids(`${tenWords.split(" ").slice(1).join(" ")} nothing`)).toEqual([]);
  });

  test("one call reads at most 20,000 rows, and says where it stopped", () => {
    const db = memoryDatabase();
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'api', '/srv/api', 'trusted')",
    ).run(projectId);
    const count = maxArchivedReads + 5;
    archive(
      db,
      Array.from({ length: count }, (_, index) => ({ id: pad(index), at: count - index })),
    );
    const { sessions } = setup({ db });
    const first = sessions.archivedPage({ query: "nothing" });
    expect(first.sessions).toEqual([]);
    expect(first.next).toEqual({ at: 5 + 1, id: pad(maxArchivedReads - 1) });
    const second = sessions.archivedPage({ query: "nothing", before: first.next ?? undefined });
    expect(second).toMatchObject({ sessions: [], next: null });
    archive(db, [{ id: "found", at: 1, title: "nothing here" }]);
    const third = sessions.archivedPage({ query: "nothing", before: first.next ?? undefined });
    expect(third.sessions.map((entity) => entity.id)).toEqual(["found"]);
  });

  test("a reply's sessions carry the directory's seq when it was built", async () => {
    const { sessions, start, directory } = setup();
    const id = start();
    await sessions.archive({ session: id, archived: true });
    start();
    const page = sessions.archivedPage({});
    expect(page.sessions).toEqual([
      expect.objectContaining({ kind: "session", id, seq: directory.seq }),
    ]);
  });
});

describe("sessions.get", () => {
  test("reads sessions archived or not, with the directory's seq, and lists the missing", async () => {
    const first = setup();
    const kept = first.start();
    const archived = first.start();
    await first.sessions.archive({ session: archived, archived: true });
    const { sessions, directory } = setup({ db: first.db });
    const result = sessions.read({ sessions: [archived, "nope", kept] });
    expect(result).toEqual({
      epoch: directory.epoch,
      sessions: [
        expect.objectContaining({
          id: archived,
          seq: directory.seq,
          data: expect.objectContaining({ archivedAt: expect.any(Number) }),
        }),
        expect.objectContaining({
          id: kept,
          seq: directory.seq,
          data: expect.objectContaining({ archivedAt: null }),
        }),
      ],
      missing: ["nope"],
    });
    expect(sessions.held).toBe(1);
  });
});

describe("database errors in the methods", () => {
  test("a rename, pin, snooze, mark or unarchive that cannot be written is thrown, and nothing changes", async () => {
    const { sessions, start, db, changes, clock, startAndRunTurn } = setup();
    const id = start();
    const marked = await startAndRunTurn();
    const archived = start();
    await sessions.archive({ session: archived, archived: true });
    readOnly(db);
    const from = changes.length;
    const calls: (() => unknown)[] = [
      () => sessions.rename({ session: id, title: "New" }),
      () => sessions.pin({ session: id, pinned: true }),
      () => sessions.snooze({ session: id, until: clock.now() + minute }),
      () => sessions.markUnread({ session: id }),
      () => sessions.markRead({ session: marked }),
      () => sessions.archive({ session: archived, archived: false }),
    ];
    for (const call of calls) {
      await expect(Promise.resolve().then(call)).rejects.toSatisfy(isStorageError);
    }
    expect(changes.length).toBe(from);
  });
});

describe("the worktree of a session", () => {
  const worktree = {
    id: "5e0c1a2b-3d4e-4f60-8a1b-2c3d4e5f6a7b",
    branch: "ws/held",
    state: "ready",
    folder: "/nonexistent/worktrees/held",
    sessionFolder: "/nonexistent/worktrees/held",
    repository: "/nonexistent/repo/.git",
  } as const;

  function inWorktree(scene: ReturnType<typeof setup>): string {
    scene.db
      .prepare(
        "INSERT INTO worktrees (id, project_id, session_id, repository, folder, session_folder, branch, base, base_commit, state, created, removed) VALUES (?, ?, NULL, ?, ?, ?, ?, '{\"kind\":\"current\"}', ?, 'creating', 0, NULL)",
      )
      .run(
        worktree.id,
        projectId,
        worktree.repository,
        worktree.folder,
        worktree.sessionFolder,
        worktree.branch,
        "0".repeat(40),
      );
    return scene.sessions.start({ project: projectId, agent: "test" }, worktree).session.id;
  }

  test.each(["send", "setting", "shutdown", "clock"] as const)(
    "the reset rechecks a %s during the worktree wait",
    async (action) => {
      let release!: (present: boolean) => void;
      let checking = false;
      const scene = setup({
        presence: {
          present: async () =>
            checking
              ? new Promise((resolve) => {
                  release = resolve;
                })
              : true,
        },
      });
      const session = await waiting(scene, inWorktree(scene));
      checking = true;
      scene.clock.advance(2 * minute);
      await tick();
      if (action === "send") scene.sessions.send({ session, text: "mine" });
      if (action === "setting") {
        scene.settings.update("person", { continueAfterLimit: false });
        scene.sessions.cancelContinues();
      }
      if (action === "shutdown") await scene.sessions.close();
      if (action === "clock") scene.clock.jump(-minute);
      release(true);
      await tick();
      expect(continued(scene, session)).toHaveLength(0);
      if (action === "clock") {
        scene.clock.advance(minute);
        await tick();
        release(true);
        await tick();
        expect(continued(scene, session)).toHaveLength(1);
      }
      expect(scene.failed).toEqual([]);
      if (action !== "clock")
        expect(scene.sessions.fetch({ session }).items.some((item) => item.kind === "notice")).toBe(
          false,
        );
    },
  );

  test("a missing worktree drops only its own continue", async () => {
    let present = true;
    const scene = setup({ presence: { present: async () => present } });
    const missing = await waiting(scene, inWorktree(scene));
    const other = await waiting(scene);
    present = false;
    scene.clock.advance(2 * minute);
    await tick();
    expect(continued(scene, other)).toHaveLength(1);
    expect(scene.sessions.fetch({ session: missing }).items.at(-1)).toMatchObject({
      kind: "notice",
      text: expect.stringContaining("worktree"),
    });
    expect(scene.data(missing).limitWait?.action).toBe("none");
  });

  test("a send waiting for its worktree starts no title during shutdown", async ({
    onTestFinished,
  }) => {
    const folder = await temporaryFolder();
    onTestFinished(folder.remove);
    let release!: (present: boolean) => void;
    const scene = setup({
      dataDir: folder.path,
      presence: { present: () => new Promise((resolve) => (release = resolve)) },
    });
    await scene.startAndRunTurn();
    let finish!: () => void;
    scene.failures.holdClose = new Promise((resolve) => (finish = resolve));
    const session = inWorktree(scene);
    const { sessions, clock, logs } = scene;
    scene.adapter.title = async () => "Late title";
    const sending = sessions.inWorktree(session, () => sessions.send({ session, text: "First" }));
    await tick();
    expect(release).toBeDefined();
    const stopping = sessions.close();
    try {
      expect(scene.last().closes).toBe(1);
      release(true);
      await sending;
      expect(scene.data(session).title).toBe("First");
      clock.advance(120_000);
      await tick();
      expect(logs.filter((line) => line.includes("title"))).toEqual([]);
    } finally {
      finish();
      await stopping;
    }
  });

  test("a session held working, working on a turn or asking the user keeps its worktree", async () => {
    const scene = setup({ presence: { present: async () => true } });
    const { sessions, clock, report } = scene;
    const id = inWorktree(scene);
    const removals: string[] = [];
    const remove = async () => {
      removals.push(id);
      return { removed: true };
    };
    const busy = {
      code: "session_busy",
      message:
        "The session is working on a turn, so its worktree cannot be removed until the turn ends",
    };
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(await asyncRefusalOf(() => sessions.removeWorktree(id, remove))).toEqual(busy);
    report(approval);
    expect(scene.data(id).state).toBe("needs-you");
    expect(await asyncRefusalOf(() => sessions.removeWorktree(id, remove))).toEqual(busy);
    report({ type: "turn-ended", outcome: "done" });
    sessions.setHold(id, { reason: "a build", until: clock.now() + minute });
    expect(await asyncRefusalOf(() => sessions.removeWorktree(id, remove))).toEqual(busy);
    expect(removals).toEqual([]);
    expect(scene.last().closes).toBe(0);
    clock.advance(minute);
    const seen: { closes: number; terminals: readonly string[] }[] = [];
    const look = () =>
      seen.push({ closes: scene.last().closes, terminals: [...scene.closedTerminals] });
    await sessions.removeWorktree(id, async (_project, _worktree, close) => {
      look();
      await close();
      look();
      return { removed: true };
    });
    expect(seen).toEqual([
      { closes: 0, terminals: [] },
      { closes: 1, terminals: [id] },
    ]);
    expect(scene.closedTerminals).toEqual([id, id]);
    expect(scene.data(id).worktree).toEqual({ branch: "ws/held", state: "removed" });
  });

  test("a session whose worktree is missing or removed takes no message and no compaction", async () => {
    const scene = setup();
    const { sessions } = scene;
    const id = inWorktree(scene);
    await sessions.checkWorktrees();
    expect(scene.data(id).worktree).toEqual({ branch: "ws/held", state: "missing" });
    expect(scene.logs).toContain(`The worktree of session ${id} is gone`);
    const missing = {
      code: "worktree_missing",
      message: `This session's worktree is gone: ${worktree.folder}. Remove it to clear Git's record of it, or start a new session`,
    };
    expect(refusalOf(() => sessions.send({ session: id, text: "go" }))).toEqual(missing);
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual(missing);
    await sessions.removeWorktree(id, async () => ({ removed: true }));
    const removed = {
      code: "worktree_removed",
      message: "This session's worktree was removed. Start a new session to keep working",
    };
    expect(refusalOf(() => sessions.send({ session: id, text: "go" }))).toEqual(removed);
    expect(refusalOf(() => sessions.compact({ session: id }))).toEqual(removed);
    expect(scene.opened).toEqual([]);
  });

  test("a removal that fails changes nothing", async () => {
    const scene = setup();
    const id = inWorktree(scene);
    await expect(
      scene.sessions.removeWorktree(id, () => Promise.reject(new MethodError("git_failed", "no"))),
    ).rejects.toThrow("no");
    expect(scene.data(id).worktree).toEqual({ branch: "ws/held", state: "ready" });
    expect(scene.db.prepare("SELECT state, removed FROM worktrees").get()).toEqual({
      state: "ready",
      removed: null,
    });
    expect(await scene.sessions.removeWorktree(id, async () => ({ removed: false }))).toEqual({
      removed: false,
    });
    expect(scene.data(id).worktree?.state).toBe("ready");
    expect(scene.closedTerminals).toEqual([]);
  });

  test("the terminals close once the agent's process has ended", async () => {
    const scene = setup({ presence: { present: async () => true } });
    const id = inWorktree(scene);
    scene.sessions.send({ session: id, text: "go" });
    await tick();
    scene.report({ type: "turn-ended", outcome: "done" });
    let ended = () => {};
    scene.failures.holdClose = new Promise((settle) => (ended = settle));
    const removing = scene.sessions.removeWorktree(id, async (_project, _worktree, close) => {
      await close();
      return { removed: false };
    });
    await tick();
    expect(scene.last().closes).toBe(1);
    expect(scene.closedTerminals).toEqual([]);
    ended();
    await removing;
    expect(scene.closedTerminals).toEqual([id]);
  });
});

function limitStop(resetsAt: number | null) {
  return {
    type: "turn-ended",
    outcome: "failed",
    error: "Plan limit",
    limit: { resetsAt },
  } as const;
}

const automaticText =
  "Continue where you stopped. The usage limit that stopped your last turn has reset.";
const continued = (scene: ReturnType<typeof setup>, session: string) =>
  scene.sessions
    .fetch({ session })
    .items.filter((item) => item.kind === "user" && "automatic" in item);

async function waiting(scene: ReturnType<typeof setup>, session = scene.start(), delay = minute) {
  scene.settings.update("person", { continueAfterLimit: true });
  scene.sessions.send({ session, text: "go" });
  await tick();
  scene.report(limitStop(scene.clock.now() + delay));
  return session;
}

describe("a turn stopped by a plan limit", () => {
  test("a delayed reset from another session cannot bring a third session's continue forward", async () => {
    const scene = setup();
    const { sessions, clock, settings, start, last, report } = scene;
    settings.update("person", { continueAfterLimit: true });
    async function open() {
      sessions.send({ session: start(), text: "go" });
      await tick();
      const { options } = last();
      return new ClaudeLimits(
        clock,
        (limits) => options.report({ type: "limits", limits }),
        options.latestLimits,
      );
    }
    const a = await open();
    report({
      type: "limits",
      limits: {
        plan: null,
        banked: null,
        windows: [
          {
            id: "five-hour",
            label: "Five hours",
            scope: null,
            percentUsed: 100,
            resetsAt: null,
            lengthMs: 18000000,
          },
        ],
      },
    });
    const b = await open();
    const now = clock.now();
    const event = (seconds: number, rateLimitType = "five_hour") => ({
      type: "rate_limit_event",
      rate_limit_info: { status: "allowed", rateLimitType, resetsAt: now / 1000 + seconds },
    });
    a.message(event(3600));
    a.message(event(3700));
    a.message(event(9000, "seven_day"));
    b.message(event(7200));
    clock.advance(10000);
    const session = start();
    sessions.send({ session, text: "go" });
    await tick();
    expect(
      last()
        .options.latestLimits?.()
        ?.windows.find((w) => w.id === "weekly")?.resetsAt,
    ).toBe(now + 9000000);
    report(limitStop(null));
    clock.advance(3760000 - 10000);
    expect(continued(scene, session)).toHaveLength(0);
    expect(scene.data(session).limitWait).toEqual({ resetsAt: now + 7200000, action: "continue" });
    clock.advance(3500000);
    expect(continued(scene, session)).toHaveLength(1);
  });

  test("an undeclared limit stop is an ordinary failure", async () => {
    const scene = setup();
    scene.adapter.capabilities.limitStop = false;
    const session = await waiting(scene);
    expect(scene.data(session).limitWait).toBeNull();
    expect(scene.sessions.fetch({ session }).items.at(-1)).not.toHaveProperty("limit");
    scene.clock.advance(2 * minute);
    expect(continued(scene, session)).toEqual([]);
  });

  test("a clock jump past the continue time is noticed within one minute", async () => {
    const scene = setup();
    const session = await waiting(scene, undefined, day);
    scene.clock.jump(day + minute);
    scene.clock.advance(minute);
    expect(continued(scene, session)).toHaveLength(1);
  });

  test.each([-1, 0, 8 * day + 1, 10 * day, 0.5])(
    "an unusable reset %i ms away never acts",
    async (delay) => {
      const scene = setup();
      scene.settings.update("person", { snoozeUntilLimit: true });
      const session = await waiting(scene, undefined, delay);
      expect(scene.data(session)).toMatchObject({
        state: "error",
        limitWait: { resetsAt: null, action: "none" },
        snoozedUntil: null,
      });
      expect(scene.sessions.fetch({ session }).items.slice(-2)).toMatchObject([
        { kind: "turn-end", limit: { resetsAt: null } },
        { kind: "notice", text: expect.stringContaining("does not know") },
      ]);
      expect(scene.db.prepare("SELECT continue_at FROM sessions").get()?.continue_at).toBeNull();
    },
  );

  test("the fullest valid window above 95 percent supplies an unknown reset, and a valid reported reset wins", async () => {
    const { sessions, start, clock, report, data } = setup();
    const session = start();
    for (const [figures, reported, expected] of [
      [[95], null, null],
      [[95.1, 99.9, 96], null, 2],
      [[98, 99, 100], null, 3],
      [[100], 8 * day, 8 * day],
      [[99], 1, 1],
    ] as const) {
      sessions.send({ session, text: "go" });
      await tick();
      const now = clock.now();
      report({
        type: "limits",
        limits: {
          plan: null,
          banked: null,
          windows: [...figures, 100, 100].map((percentUsed, i) => ({
            id: "w" + i,
            label: "Test",
            scope: null,
            lengthMs: null,
            percentUsed,
            resetsAt: now + (i < figures.length ? i + 1 : i === figures.length ? 0 : 9 * day),
          })),
        },
      });
      report(limitStop(reported === null ? null : now + reported));
      expect(data(session).limitWait).toEqual({
        resetsAt: expected === null ? null : now + expected,
        action: "none",
      });
    }
  });

  test("a held session shows working while the stored error replaces its earlier snooze, and a manual wake sticks", async () => {
    const { sessions, start, settings, clock, report, data, db, directory } = setup();
    const session = start();
    settings.update("person", { snoozeUntilLimit: true });
    sessions.send({ session, text: "go" });
    await tick();
    const resetsAt = clock.now() + day;
    sessions.snooze({ session, until: resetsAt + day });
    sessions.setHold(session, { reason: "Waiting", until: clock.now() + minute });
    report(limitStop(resetsAt));
    expect(db.prepare("SELECT state,snoozed_until FROM sessions").get()).toEqual({
      state: "error",
      snoozed_until: resetsAt,
    });
    expect(directory.get("session", session)?.data).toMatchObject({
      state: "working",
      snoozedUntil: resetsAt,
      limitWait: { resetsAt, action: "snooze" },
    });
    clock.advance(minute);
    expect(data(session).state).toBe("error");
    sessions.snooze({ session, until: null });
    expect(data(session).limitWait?.action).toBe("none");
    await sessions.close();
    const next = setup({ db, clock });
    expect(next.data(session)).toMatchObject({
      snoozedUntil: null,
      limitWait: { resetsAt, action: "none" },
    });
    next.sessions.send({ session, text: "another" });
    expect(next.data(session).limitWait).toBeNull();
  });

  test("both settings wake at reset then continue a minute later with the read mark intact and follow-ups still waiting", async () => {
    const scene = setup();
    const { settings, sessions, start, clock, report, data, last, db } = scene;
    settings.update("person", { continueAfterLimit: true, snoozeUntilLimit: true });
    const session = start();
    sessions.send({ session, text: "go" });
    await tick();
    sessions.send({ session, text: "queued", delivery: "queue" });
    const resetsAt = clock.now() + 2 * 60 * minute;
    report(limitStop(resetsAt));
    expect(data(session)).toMatchObject({
      snoozedUntil: resetsAt,
      limitWait: { resetsAt, action: "continue" },
    });
    clock.advance(2 * 60 * minute - 1);
    expect(data(session).snoozedUntil).toBe(resetsAt);
    clock.advance(1);
    expect(data(session)).toMatchObject({ snoozedUntil: null, limitWait: { action: "continue" } });
    clock.advance(minute - 1);
    expect(continued(scene, session)).toEqual([]);
    clock.advance(1);
    await tick();
    expect(data(session)).toMatchObject({
      unread: true,
      limitWait: null,
      queue: { count: 1 },
      state: "working",
    });
    expect(last().turns).toEqual([automaticText]);
    expect(sessions.fetch({ session }).items.slice(-2)).toMatchObject([
      { kind: "notice", text: expect.stringContaining("limit reset") },
      { kind: "user", automatic: "limit-reset", text: automaticText },
    ]);
    expect(db.prepare("SELECT continue_count,continue_at FROM sessions").get()).toEqual({
      continue_count: 1,
      continue_at: null,
    });
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(last().turns).toEqual([automaticText, "queued"]);
    expect(data(session).queue?.count).toBe(0);
  });

  test("the late result belongs to the failed turn and the automatic turn starts accounting on the user item", async () => {
    const scene = setup();
    const { sessions, start, settings, clock, report, db } = scene;
    settings.update("person", { continueAfterLimit: true });
    const session = start();
    sessions.send({ session, text: "go" });
    await tick();
    const usage = {
      type: "usage",
      input: 4,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      cost: 3,
      model: "m",
    } as const;
    report(usage);
    const end = clock.now();
    report({ ...limitStop(end + minute), usagePending: true });
    clock.advance(2 * minute);
    await tick();
    const totals = { cost: "0.000009", models: [] };
    report({ ...usage, late: true });
    report({ ...usage, totals });
    report({ type: "turn-ended", outcome: "done" });
    expect(db.prepare("SELECT input,turn_seq,at FROM usage ORDER BY id").all()).toEqual([
      { input: 8, turn_seq: 1, at: end },
      { input: 4, turn_seq: 4, at: clock.now() },
    ]);
    expect(continued(scene, session)[0]?.seq).toBe(4);
    await sessions.close();
    const next = setup({ db, clock });
    next.sessions.send({ session, text: "reopen" });
    await tick();
    expect(next.last().options.usageSoFar).toEqual(totals);
  });

  test("an interruption or user stop wins over a possible limit", async () => {
    const { sessions, settings, start, clock, report, data } = setup();
    settings.update("person", { continueAfterLimit: true });
    const session = start();
    sessions.send({ session, text: "go" });
    await tick();
    const stopped = sessions.stop({ session });
    report(limitStop(clock.now() + minute));
    await stopped;
    expect(data(session)).toMatchObject({ state: "stopped", limitWait: null });
    sessions.send({ session, text: "again" });
    await tick();
    report({ type: "turn-ended", outcome: "interrupted" });
    clock.advance(2 * minute);
    expect(data(session)).toMatchObject({ state: "stopped", limitWait: null });
  });

  test.each([3 * 60 * minute, 12 * 60 * minute, 12 * 60 * minute + 1, 13 * 60 * minute])(
    "restart %i ms after the due time",
    async (late) => {
      const scene = setup();
      const session = await waiting(scene);
      const { db, clock } = scene;
      await scene.sessions.close();
      expect(clock.pending).toBe(0);
      clock.advance(2 * minute + late);
      const next = setup({ db, clock });
      expect(next.data(session).limitWait?.action).toBe("continue");
      clock.advance(0);
      await tick();
      if (late <= 12 * 60 * minute) expect(next.last().turns).toEqual([automaticText]);
      else {
        expect(continued(next, session)).toHaveLength(0);
        expect(next.sessions.fetch({ session }).items.at(-1)).toMatchObject({
          kind: "notice",
          text: expect.stringContaining("12 hours"),
        });
        expect(next.data(session).limitWait?.action).toBe("none");
      }
    },
  );

  test("turning off continuation rolls back all cancellations on a failed settings update, then clears all waits on success", async () => {
    const scene = setup();
    const { sessions, clock, db, settings } = scene;
    const ids = [await waiting(scene), await waiting(scene)];
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT,'full'); END",
    );
    expect(() => settings.update("person", { continueAfterLimit: false })).toThrow("full");
    const count = () => db.prepare("SELECT count(continue_at) AS n FROM sessions").get()?.n;
    expect(count()).toBe(2);
    db.exec("DROP TRIGGER refuse");
    settings.update("person", { continueAfterLimit: false });
    sessions.cancelContinues();
    for (const session of ids) {
      sessions.markRead({ session });
      expect(scene.directory.get("session", session)?.data.limitWait?.action).toBe("none");
    }
    expect(count()).toBe(0);
    clock.advance(2 * minute);
    for (const session of ids)
      expect(sessions.fetch({ session }).items.at(-1)?.kind).toBe("turn-end");
  });

  test("a crash after claiming a continue interrupts it without starting another", async () => {
    const scene = setup();
    const session = await waiting(scene);
    const { db, clock } = scene;
    clock.advance(2 * minute);
    expect(continued(scene, session)).toHaveLength(1);
    await scene.sessions.close();
    const next = setup({ db, clock });
    clock.advance(day);
    await tick();
    expect(continued(next, session)).toHaveLength(1);
    expect(next.opened).toHaveLength(0);
    expect(next.sessions.fetch({ session }).items.at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "interrupted",
    });
  });

  test("the count survives every restart, stops at three and resets with a person's next send", async () => {
    let scene = setup();
    const session = await waiting(scene);
    for (let i = 1; i <= 3; i++) {
      const { db, clock } = scene;
      await scene.sessions.close();
      scene = setup({ db, clock });
      clock.advance(2 * minute);
      await tick();
      expect(continued(scene, session)).toHaveLength(i);
      scene.report(limitStop(clock.now() + minute));
    }
    scene.clock.advance(2 * minute);
    expect(continued(scene, session)).toHaveLength(3);
    expect(scene.sessions.fetch({ session }).items.at(-1)).toMatchObject({
      kind: "notice",
      text: expect.stringContaining("three times"),
    });
    await waiting(scene, session);
    expect(scene.data(session).limitWait?.action).toBe("continue");
  });

  test.each(["archive", "running", "ended"] as const)(
    "the pending continue is dropped with a reason after %s",
    async (reason) => {
      const scene = setup();
      const session = await waiting(scene);
      const { sessions, clock, report, data } = scene;
      if (reason === "archive") await sessions.archive({ session, archived: true });
      else {
        sessions.compact({ session });
        await tick();
        if (reason === "ended") report({ type: "turn-ended", outcome: "done" });
      }
      clock.advance(2 * minute);
      expect(continued(scene, session)).toHaveLength(0);
      expect(sessions.fetch({ session }).items.at(-1)).toMatchObject({
        kind: "notice",
        text: expect.stringContaining(reason),
      });
      if (reason === "archive") expect(data(session).archivedAt).not.toBeNull();
    },
  );

  test.each(["queue", "steer", "start"] as const)(
    "a successful %s cancels and a refusal changes nothing",
    async (delivery) => {
      const scene = setup();
      const session = await waiting(scene);
      const { sessions, clock, db } = scene;
      if (delivery !== "start") sessions.compact({ session });
      expect(() => sessions.send({ session, text: "refused", attachments: ["absent"] })).toThrow();
      expect(db.prepare("SELECT continue_at FROM sessions").get()?.continue_at).toBe(
        clock.now() + 2 * minute,
      );
      sessions.send({ session, text: "mine", delivery });
      clock.advance(2 * minute);
      await tick();
      expect(db.prepare("SELECT continue_at,continue_count FROM sessions").get()).toEqual({
        continue_at: null,
        continue_count: 0,
      });
      expect(sessions.fetch({ session }).items.some((item) => item.kind === "notice")).toBe(false);
    },
  );
});

describe("automatic titles", () => {
  async function pendingTitles() {
    const folder = await temporaryFolder();
    const scene = setup({ dataDir: folder.path });
    const calls: { text: string; signal: AbortSignal; answer: (value: string) => void }[] = [];
    scene.adapter.title = ({ text, signal }) =>
      new Promise((answer) => {
        calls.push({ text, signal, answer });
        signal.addEventListener("abort", () => answer("Too late"));
      });
    const close = async () => {
      await scene.sessions.close();
      await folder.remove();
    };
    return { ...scene, calls, close };
  }

  test.each(["start", "queue", "steer"] as const)(
    "a first %s without a title operation keeps its title across a restart",
    async (delivery) => {
      const { sessions, start, data, db, report } = setup();
      const session = start();
      sessions.send({ session, text: " Fix\n  this ", delivery });
      expect(data(session)).toMatchObject({ title: "Fix this", state: "working" });
      await tick();
      report({ type: "turn-ended", outcome: "done" });
      await sessions.close();
      const next = setup({ db });
      next.sessions.send({ session, text: "Change it" });
      expect(next.data(session).title).toBe("Fix this");
      await next.sessions.close();
    },
  );

  test("a rename before the send prevents a call and a rename during it wins even with the same text", async ({
    onTestFinished,
  }) => {
    const { sessions, start, data, calls, logs, close } = await pendingTitles();
    onTestFinished(close);
    const named = start();
    sessions.rename({ session: named, title: "Mine" });
    sessions.send({ session: named, text: "Not mine" });
    const session = start();
    const text = "🐋".repeat(2000);
    sessions.send({ session, text: text + "hidden" });
    expect(calls).toHaveLength(0);
    await expect.poll(() => calls.map((call) => call.text)).toEqual([text]);
    const title = data(session).title;
    sessions.rename({ session, title });
    calls[0].answer("Lost answer");
    await expect
      .poll(() => logs.filter((line) => line.includes("renamed")))
      .toEqual([`Dropped the agent's title for session ${session} because the user renamed it`]);
    expect(data(session).title).toBe(title);
    expect(data(named).title).toBe("Mine");
    expect(logs.join(" ")).not.toMatch(/🐋|Lost answer|Mine/);
  });

  test("an archived session gets the answer even when its first title was empty", async ({
    onTestFinished,
  }) => {
    const { sessions, start, data, calls, report, close } = await pendingTitles();
    onTestFinished(close);
    const session = start();
    sessions.send({ session, text: "\u0001" });
    await expect.poll(() => calls.length).toBe(1);
    report({ type: "turn-ended", outcome: "done" });
    await sessions.archive({ session, archived: true });
    expect(data(session).title).toBe("");
    calls[0].answer("Title: Fix the build.");
    await expect
      .poll(() => data(session))
      .toMatchObject({
        title: "Fix the build",
        archivedAt: expect.any(Number),
        state: "done",
      });
  });

  test("an unchanged answer makes no write and a failed write escalates", async ({
    onTestFinished,
  }) => {
    const { sessions, start, data, db, calls, failed, changes, close } = await pendingTitles();
    onTestFinished(close);
    const session = start();
    sessions.send({ session, text: "First" });
    sessions.send({ session: start(), text: "Same" });
    await expect.poll(() => calls.length).toBe(2);
    const from = changes.length;
    readOnly(db);
    for (const call of calls) call.answer(call.text === "Same" ? "Same" : "Replacement");
    await expect.poll(() => failed.length).toBe(1);
    expect(failed[0]).toSatisfy(isStorageError);
    expect(changes.length).toBe(from);
    expect(data(session).title).toBe("First");
  });

  test("two run and fifty wait in order, with a deadline from each send", async ({
    onTestFinished,
  }) => {
    const { sessions, start, data, clock, logs, calls, close } = await pendingTitles();
    onTestFinished(close);
    const ids = Array.from({ length: 60 }, (_, i) => {
      const session = start();
      sessions.send({ session, text: String(i) });
      return session;
    });
    expect(logs.filter((line) => line.includes("50 jobs"))).toEqual(
      ids.slice(52).map((id) => `Skipped the title of session ${id} because 50 jobs are waiting`),
    );
    await expect.poll(() => calls.map((call) => call.text).sort()).toEqual(["0", "1"]);
    clock.advance(119_999);
    calls[0].answer("The first answer");
    await expect.poll(() => calls[2]?.text).toBe("2");
    expect(calls).toHaveLength(3);
    expect(calls[1].signal.aborted).toBe(false);
    clock.advance(1);
    expect(calls[1].signal.aborted).toBe(true);
    expect(calls[2].signal.aborted).toBe(true);
    await sessions.close();
    expect(calls).toHaveLength(3);
    expect(logs.filter((line) => line.includes("timed out"))).toHaveLength(51);
    expect(data(ids[3]).title).toBe("3");
    expect(data(ids[52]).title).toBe("52");
  });

  test("the first send after sleep can use a full queue of expired titles", async ({
    onTestFinished,
  }) => {
    const { sessions, start, clock, calls, logs, close } = await pendingTitles();
    onTestFinished(close);
    for (let i = 0; i < 52; i++) sessions.send({ session: start(), text: "Old" });
    await expect.poll(() => calls.length).toBe(2);
    clock.jump(125_000);
    sessions.send({ session: start(), text: "New" });
    expect(logs.filter((line) => line.includes("50 jobs"))).toEqual([]);
    expect(logs.filter((line) => line.includes("timed out"))).toHaveLength(52);
    await expect.poll(() => calls[2]?.text).toBe("New");
    expect(calls).toHaveLength(3);
  });

  test("time spent publishing the send counts towards the title deadline", async ({
    onTestFinished,
  }) => {
    const { sessions, start, clock, calls, directory, close } = await pendingTitles();
    onTestFinished(close);
    const session = start();
    const { unsubscribe } = directory.subscribe(undefined, () => clock.advance(40_000));
    sessions.send({ session, text: "First" });
    unsubscribe();
    await expect.poll(() => calls.length).toBe(1);
    clock.advance(79_999);
    expect(calls[0].signal.aborted).toBe(false);
    clock.advance(1);
    expect(calls[0].signal.aborted).toBe(true);
  });

  test("a failed title logs only the fixed failure line", async ({ onTestFinished }) => {
    const { sessions, start, adapter, logs, close } = await pendingTitles();
    onTestFinished(close);
    const session = start();
    adapter.title = async () => {
      throw new Error("private error");
    };
    sessions.send({ session, text: "private prompt" });
    await expect
      .poll(() => logs.filter((line) => line.includes("title") || line.includes("private")))
      .toEqual([`The agent could not write the title of session ${session}`]);
  });

  test("an answer for a session that no longer exists is discarded", async ({ onTestFinished }) => {
    const { sessions, start, calls, report, db, failed, clock, close } = await pendingTitles();
    onTestFinished(close);
    const session = start();
    sessions.send({ session, text: "First" });
    await expect.poll(() => calls.length).toBe(1);
    report({ type: "turn-ended", outcome: "done" });
    await sessions.archive({ session, archived: true });
    for (let i = 0; i < maxHeldArchived; i++)
      await sessions.archive({ session: start(), archived: true });
    db.prepare("DELETE FROM timeline_items WHERE session_id = ?").run(session);
    db.prepare("DELETE FROM sessions WHERE id = ?").run(session);
    expect(sessions.read({ sessions: [session] }).missing).toEqual([session]);
    calls[0].answer("Late");
    await expect.poll(() => clock.pending).toBe(0);
    expect(failed).toEqual([]);
  });

  test("a late answer after sleep cannot start an overdue request", async ({ onTestFinished }) => {
    const { sessions, start, clock, calls, logs, close } = await pendingTitles();
    onTestFinished(close);
    for (let i = 0; i < 3; i++) sessions.send({ session: start(), text: "One" });
    await expect.poll(() => calls.length).toBe(2);
    clock.jump(120_000);
    calls[0].answer("Late");
    await expect.poll(() => logs.filter((line) => line.includes("timed out")).length).toBe(2);
    await sessions.close();
    expect(calls).toHaveLength(2);
    expect(calls[1].signal.aborted).toBe(true);
  });
});

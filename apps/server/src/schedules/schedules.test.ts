import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  directoryChangedSchema,
  directorySubscribeResultSchema,
  encodeMessage,
  preamble,
  type ParsedParams,
  type PermissionMode,
  maxSessionQueue,
} from "@whaleshark/protocol";
import { clientHello } from "../test-support.ts";
import { Worktrees } from "../worktrees.ts";
import { ScheduleStore } from "./store.ts";
import { Directory } from "../directory.ts";
import { Sessions } from "../sessions.ts";
import {
  memoryDatabase,
  setupConnection,
  setupHandlers,
  type HandlerSetupOptions,
} from "../test-connection.ts";
import { fullAccessOnly, TestClock, testAdapter } from "../test-sessions.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
function pause() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const minute = 60_000;
const hour = 60 * minute;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const project = "p";
const fresh = { kind: "new", project, agent: "test" } as const;
const once = (at: number) => ({ kind: "time", time: { kind: "once", at } }) as const;
const every = (minutes = 15) => ({ kind: "time", time: { kind: "every", minutes } }) as const;
const task = {
  name: "Morning review",
  enabled: true,
  trigger: every(),
  prompt: "Review the changes",
  target: fresh,
};
const self = (session: string) => ({ ...task, target: { kind: "self", session } as const });

function setup(
  db = memoryDatabase(),
  clock = new TestClock(),
  limits: Pick<
    HandlerSetupOptions,
    "maxQueued" | "maxSessions" | "environment" | "home" | "dataDir"
  > = {},
) {
  if (!db.prepare("SELECT 1 FROM projects").get())
    db.exec(
      "INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted'),('other','Web','/srv/web','trusted')",
    );
  const directory = new Directory();
  const logs: string[] = [];
  const agent = testAdapter("test", undefined, { limitStop: true, limits: true });
  agent.adapter.readLimits = async () => ({ plan: null, banked: null, windows: [] });
  const high = testAdapter("high", fullAccessOnly);
  let access!: () => unknown;
  const handlers = setupHandlers({
    db,
    directory,
    sessionClock: clock,
    environment: async () => ({}),
    ...limits,
    adapters: [agent.adapter, high.adapter],
    log: (line) => logs.push(line),
    onTools: (tools) => {
      access = tools.sessions;
    },
  });
  const sessions = access();
  if (!(sessions instanceof Sessions)) throw new Error("No sessions");
  const schedules = sessions.schedules!;
  const start = (mode?: PermissionMode) =>
    sessions.start({ project, agent: "test", mode }).session.id;
  const create = async (params: ParsedParams<"schedules.create"> = task, session?: string) =>
    (await schedules.create(params, session ? { kind: "agent", session } : undefined)).schedule.id;
  const rows = (id: string) => schedules.runs({ id, limit: 200 }).runs;
  const latest = (id: string) => rows(id)[0]!;
  const read = (id: string) => schedules.get(id).schedule;
  const run = async (id: string) => {
    schedules.runNow(id);
    await tick();
    return latest(id);
  };
  const items = (session: string) => sessions.fetch({ session }).items;
  const settings = (continueAfterLimit: boolean, snoozeUntilLimit = false) =>
    handlers["settings.update"]({ continueAfterLimit, snoozeUntilLimit }, {} as Call);
  const limit = async (session: string) => {
    await settings(true);
    sessions.send({ session, text: "Start" });
    await tick();
    agent.report({
      type: "turn-ended",
      outcome: "failed",
      error: "Plan limit",
      limit: { resetsAt: clock.now() + minute },
    });
  };
  return {
    handlers,
    sessions,
    schedules,
    clock,
    db,
    start,
    create,
    rows,
    latest,
    read,
    run,
    items,
    settings,
    limit,
    directory,
    logs,
    agent,
    high,
  };
}

test("one timer, no drift, no early delivery or replay across changes in the clock", async () => {
  const { clock, create, read, rows, sessions, schedules } = setup();
  const initial = clock.pending;
  const now = clock.now();
  const far = await create({ ...task, trigger: once(now + 30 * 24 * hour) });
  const id = await create();
  expect(clock.pending).toBe(initial + 1);
  clock.jump(3 * hour);
  clock.advance(minute - 1);
  expect(rows(id)).toHaveLength(0);
  clock.advance(1);
  await tick();
  expect(rows(id)).toMatchObject([{ dueAt: now + 15 * minute, manual: false, outcome: "started" }]);
  expect(read(id).nextDueAt).toBe(now + 195 * minute);
  clock.jump(-hour);
  clock.advance(74 * minute - 1);
  expect(rows(id)).toHaveLength(1);
  clock.advance(1);
  await tick();
  expect(rows(id)).toHaveLength(2);
  expect(rows(far)).toHaveLength(0);
  await schedules.update({ id, enabled: false });
  clock.jump(30 * 24 * hour + now - clock.now() - minute);
  clock.advance(minute);
  await tick();
  expect(rows(far)).toHaveLength(1);
  expect(read(far).nextDueAt).toBeNull();
  await sessions.close();
  expect(rows(id)).toHaveLength(2);
});

test.each([11, 12, 13, 9.75])(
  "restart after %s hours claims at most one late run",
  async (hours) => {
    const { clock, db, create, sessions } = setup();
    const id = await create();
    await sessions.close();
    clock.jump(hours * hour + 15 * minute);
    const next = setup(db, clock);
    clock.advance(0);
    await tick();
    expect(next.rows(id)).toMatchObject([{ outcome: hours > 12 ? "missed" : "started" }]);
    expect(next.read(id).nextDueAt).toBe(clock.now() + 15 * minute);
    expect(next.directory.get("schedule", id)?.data).toMatchObject({
      lastRun: { outcome: next.latest(id).outcome },
    });
  },
);

test("a crash after the claim interrupts the run and a restored old due time cannot replay it", async () => {
  const { clock, db, create, sessions, latest, read } = setup();
  const id = await create();
  clock.advance(15 * minute);
  expect(latest(id)).toMatchObject({ outcome: "starting", endedAt: null });
  expect(read(id).nextDueAt).toBe(clock.now() + 15 * minute);
  await sessions.close();
  const next = setup(db, clock);
  expect(next.rows(id)).toMatchObject([{ outcome: "interrupted", endedAt: clock.now() }]);
  db.prepare("UPDATE schedules SET next_due_at=?").run(clock.now());
  next.schedules.wake();
  await tick();
  expect(next.rows(id)).toHaveLength(1);
  expect(next.sessions.size).toBe(0);
  expect(next.read(id).nextDueAt).toBe(clock.now() + 15 * minute);
});

test("an insert error rolls the claim and due time back together", async () => {
  const { clock, db, create, schedules, read, latest } = setup();
  const id = await create();
  clock.jump(15 * minute);
  db.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON schedule_runs BEGIN SELECT RAISE(ABORT,'full'); END",
  );
  expect(() => schedules.wake()).toThrow("full");
  expect(read(id).nextDueAt).toBe(clock.now());
  db.exec("DROP TRIGGER refuse");
  schedules.wake();
  await tick();
  expect(latest(id)).toMatchObject({ dueAt: clock.now(), outcome: "started" });
  schedules.delete(id);
  expect(db.prepare("SELECT count(*) n FROM schedule_claims").get()?.n).toBe(0);
});

test("four occupied places leave two starting, edits apply to the next run and resets still fire", async () => {
  const { clock, create, read, latest, start, limit, items, sessions, schedules, rows } = setup();
  const session = start();
  const ids = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      create({ ...task, prompt: "Task " + i, trigger: once(clock.now() + minute) }),
    ),
  );
  await limit(session);
  const blocked = pause();
  const spy = vi.spyOn(sessions, "start");
  const send = sessions.inWorktree.bind(sessions);
  vi.spyOn(sessions, "inWorktree").mockImplementation((id, work, params) =>
    id === session ? send(id, work, params) : blocked.promise.then(work),
  );
  clock.advance(minute);
  await tick();
  expect(spy).toHaveBeenCalledTimes(4);
  for (const id of ids) {
    expect(latest(id).outcome).toBe("starting");
    expect(() => schedules.runNow(id)).toThrow(expect.objectContaining({ code: "busy" }));
  }
  const waiting = ids.filter((id) => !latest(id).session);
  expect(waiting).toHaveLength(2);
  const id = waiting[0]!;
  const old = read(id);
  await schedules.update({ id, prompt: "New text", trigger: every(20) });
  expect(read(id).nextDueAt).toBe(clock.now() + 20 * minute);
  await schedules.update({ id: waiting[1]!, enabled: false });
  clock.advance(minute);
  await tick();
  expect(items(session)).toContainEqual(expect.objectContaining({ automatic: "limit-reset" }));
  blocked.resolve();
  await tick();
  expect(spy).toHaveBeenCalledTimes(6);
  for (const key of ids) expect(rows(key)).toMatchObject([{ outcome: "started" }]);
  expect(items(latest(id).session!)[0]).toMatchObject({
    text: old.prompt,
    automatic: "schedule",
    automaticId: id,
  });
});

test("a switch refuses a delivery waiting for a slot or starting in a new or existing session", async () => {
  const { sessions, schedules, create, start, latest } = setup();
  const session = start();
  const ids = await Promise.all(Array.from({ length: 4 }, () => create()));
  const id = await create(self(session));
  const blocked = pause();
  const sending = pause();
  vi.spyOn(sessions, "inWorktree").mockImplementation((target, work, _params, active) =>
    active ? work() : (target === session ? sending : blocked).promise.then(work),
  );
  for (const key of [...ids, id]) schedules.runNow(key);
  await tick();
  const change = (session: string) =>
    sessions.switchAgent(
      { session, agent: "high" },
      { get: async () => ({ state: "ready", version: null }) },
    );
  expect(latest(id)).toMatchObject({ outcome: "starting", session: null });
  await expect(change(session)).rejects.toMatchObject({ code: "session_busy" });
  await expect(change(latest(ids[0]!).session!)).rejects.toMatchObject({ code: "session_busy" });
  blocked.resolve();
  await tick();
  expect(latest(id).outcome).toBe("starting");
  await expect(change(session)).rejects.toMatchObject({ code: "session_busy" });
  sending.resolve();
  await tick();
  expect(latest(id)).toMatchObject({ outcome: "sent", session });
});

test("a due run fails during a switch and the next scheduled send delivers the handover once", async () => {
  const { sessions, create, start, latest, clock, items, run, agent, high } = setup();
  const session = start("full-access");
  sessions.send({ session, text: "First" });
  await tick();
  agent.report({ type: "turn-ended", outcome: "done" });
  const id = await create({ ...self(session), trigger: once(clock.now() + minute) });
  clock.advance(minute - 1000);
  const blocked = pause();
  const change = sessions.switchAgent(
    { session, agent: "high" },
    {
      get: async () => {
        await blocked.promise;
        return { state: "ready", version: null };
      },
    },
  );
  await tick();
  clock.advance(1000);
  await tick();
  expect(latest(id)).toMatchObject({ outcome: "failed", reason: "session_busy" });
  blocked.resolve();
  await change;
  const item = items(session).at(-1);
  if (item?.kind !== "agent-switch") throw new Error("Missing agent switch");
  expect((await run(id)).outcome).toBe("sent");
  expect(items(session).at(-1)).toMatchObject({
    kind: "user",
    automatic: "schedule",
    automaticId: id,
    text: task.prompt,
  });
  high.report({ type: "turn-ended", outcome: "done" });
  expect((await run(id)).outcome).toBe("sent");
  expect(high.last().turns).toEqual([item.handover + "\n\n" + task.prompt, task.prompt]);
  expect(agent.last().turns).toEqual(["First"]);
});

test("deleting a waiting run drops it, an active one finishes without restoring its history", async () => {
  const { sessions, create, schedules, db, items } = setup();
  const ids = await Promise.all(Array.from({ length: 5 }, () => create()));
  const blocked = pause();
  vi.spyOn(sessions, "inWorktree").mockImplementation((_, work) => blocked.promise.then(work));
  for (const id of ids) schedules.runNow(id);
  await tick();
  const active = schedules.runs({ id: ids[0]! }).runs[0]!.session!;
  schedules.delete(ids[0]!);
  schedules.delete(ids[4]!);
  blocked.resolve();
  await tick();
  expect(sessions.size).toBe(4);
  expect(items(active)[0]).toMatchObject({ automaticId: ids[0] });
  expect(db.prepare("SELECT count(*) n FROM schedule_runs").get()?.n).toBe(3);
});

test("manual and timed runs coexist at the same millisecond and history paginates by insertion", async () => {
  const { schedules, clock, create, rows, read, run, start, sessions } = setup();
  const session = start();
  const id = await create(self(session));
  await sessions.archive({ session, archived: true });
  clock.jump(15 * minute);
  const first = schedules.runNow(id).run;
  expect(read(id).nextDueAt).toBe(clock.now());
  schedules.wake();
  await tick();
  expect(rows(id)).toMatchObject([
    { manual: false, dueAt: first.dueAt },
    { manual: true, id: first.id },
  ]);
  await schedules.update({ id, enabled: false });
  for (let i = 0; i < 199; i++) await run(id);
  expect(read(id).nextDueAt).toBeNull();
  const all = rows(id);
  expect(all).toHaveLength(200);
  expect(all.some((row) => row.id === first.id)).toBe(false);
  expect(schedules.runs({ id })).toEqual({ runs: all.slice(0, 50), more: true });
  expect(schedules.runs({ id, before: all[49]!.id, limit: 150 })).toEqual({
    runs: all.slice(50),
    more: false,
  });
  expect(() => schedules.runs({ id, before: first.id })).toThrow(
    expect.objectContaining({ code: "not_found" }),
  );
});

test("the directory retains only summaries and resets older cursors across a deletion", async () => {
  const { directory, schedules, create, run, logs } = setup();
  const id = await create();
  const { dueAt } = await run(id);
  const summary = directory.get("schedule", id)!;
  expect(Object.keys(summary.data).sort()).toEqual([
    "enabled",
    "lastRun",
    "nextDueAt",
    "updatedAt",
  ]);
  const cursor = { epoch: directory.epoch, seq: directory.seq };
  const changed = vi.fn();
  directory.subscribe(cursor, changed);
  schedules.delete(id);
  expect(changed).toHaveBeenCalledWith(
    expect.objectContaining({
      entities: [{ kind: "schedule", id, seq: cursor.seq + 1, data: { removed: true } }],
    }),
  );
  expect(directory.get("schedule", id)).toBeUndefined();
  const result = directory.subscribe(cursor, vi.fn()).result;
  expect(result.reset).toBe(true);
  expect(result.entities.some((entity) => entity.kind === "schedule")).toBe(false);
  expect(directory.subscribe({ ...cursor, seq: directory.seq }, vi.fn()).result).toMatchObject({
    reset: false,
    entities: [],
  });
  expect(logs.join("\n")).not.toContain(task.prompt);
  expect(logs.join("\n")).not.toContain(task.name);
  const lines = logs.filter((line) => line.startsWith("Schedule "));
  expect(lines).toEqual([`Schedule ${id} started due at ${dueAt}`]);
});

test("agent-created starts retain the cap through edits, use the lower live mode and preserve both origins", async () => {
  const { sessions, create, start, read, run, items, schedules, directory } = setup();
  const creator = start("accept-edits");
  const id = await create(
    { ...task, target: { ...fresh, mode: "full-access", model: "large", thinkingLevel: "high" } },
    creator,
  );
  await sessions.setMode({ session: creator, mode: "full-access" });
  await schedules.update({ id, enabled: false });
  await schedules.update({ id, name: "Edited", enabled: true });
  expect(read(id).modeCap).toBe("accept-edits");
  for (const mode of ["accept-edits", "ask"] as const) {
    if (mode === "ask") await sessions.setMode({ session: creator, mode });
    const { session, outcome } = await run(id);
    expect(outcome).toBe("started");
    expect(directory.get("session", session!)?.data).toMatchObject({
      mode,
      model: "large",
      thinkingLevel: "high",
      startedBy: creator,
      parent: null,
      schedule: id,
    });
    expect(items(session!)[0]).toMatchObject({
      kind: "user",
      automatic: "schedule",
      automaticId: id,
      from: { session: creator },
      text: task.prompt,
    });
  }
  const unavailable = await create({ ...task, target: { ...fresh, agent: "high" } }, creator);
  expect(await run(unavailable)).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "no permission mode at or below the one that made it",
  });
});

test("one agent's targets are local to that session and project, and no schedule can target a child", async () => {
  const { create, start, db } = setup();
  const parent = start();
  const another = start();
  await expect(create(self(another), parent)).rejects.toMatchObject({ code: "invalid_params" });
  await expect(
    create({ ...task, target: { ...fresh, project: "other" } }, parent),
  ).rejects.toMatchObject({ code: "invalid_params" });
  await expect(create({ ...task, target: { ...fresh, project: "other" } })).resolves.toBeTruthy();
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(parent, another);
  await expect(create(self(another))).rejects.toMatchObject({ code: "invalid_params" });
  await expect(create(self("absent"))).rejects.toMatchObject({ code: "not_found" });
  await expect(create({ ...task, target: { ...fresh, project: "absent" } })).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(create({ ...task, target: { ...fresh, model: "absent" } })).rejects.toMatchObject({
    code: "model_unavailable",
  });
});

test("first delivery failure keeps the created session, a removed project fails before starting", async () => {
  const { sessions, create, run, db, clock, read } = setup();
  const id = await create();
  vi.spyOn(sessions, "send").mockImplementationOnce(() => {
    throw new MethodError("worktree_missing", task.prompt);
  });
  const failed = await run(id);
  expect(failed).toMatchObject({
    outcome: "failed",
    reason: "worktree_missing",
    session: expect.any(String),
  });
  expect(sessions.size).toBe(1);
  expect(read(id).enabled).toBe(true);
  await sessions.close();
  db.prepare("DELETE FROM sessions WHERE id=?").run(failed.session);
  db.exec("DELETE FROM projects WHERE id='p'");
  const next = setup(db, clock);
  expect(await next.run(id)).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "not_found",
  });
  expect(next.read(id).enabled).toBe(true);
});

test("limits of 5 per creator, 20 by agents and 100 total include disabled schedules", async () => {
  const { create, start } = setup();
  for (let i = 0; i < 4; i++) {
    const creator = start();
    for (let n = 0; n < 5; n++) await create({ ...self(creator), enabled: false }, creator);
    if (i === 0)
      await expect(create(self(creator), creator)).rejects.toMatchObject({
        code: "limit_reached",
        message: expect.stringContaining("5"),
      });
  }
  const next = start();
  await expect(create(self(next), next)).rejects.toMatchObject({
    code: "limit_reached",
    message: expect.stringContaining("20"),
  });
  for (let i = 0; i < 80; i++) await create(self(next));
  await expect(create(self(next))).rejects.toMatchObject({
    code: "limit_reached",
    message: expect.stringContaining("100"),
  });
});

test("archiving disables the creator's schedules atomically, a person can re-enable them", async () => {
  const { db, sessions, agent, start, create, read, run, schedules, clock, directory } = setup();
  const session = start();
  const id = await create(self(session), session);
  const personal = await create(self(session));
  sessions.send({ session, text: "hello" });
  await tick();
  await expect(sessions.archive({ session, archived: true })).rejects.toMatchObject({
    code: "session_busy",
  });
  expect(read(id).enabled).toBe(true);
  agent.report({ type: "turn-ended", outcome: "done" });
  db.exec("CREATE TRIGGER refuse BEFORE UPDATE ON schedules BEGIN SELECT RAISE(ABORT,'full'); END");
  await expect(sessions.archive({ session, archived: true })).rejects.toThrow("full");
  expect(db.prepare("SELECT archived_at FROM sessions").get()?.archived_at).toBeNull();
  db.exec("DROP TRIGGER refuse");
  await sessions.archive({ session, archived: true });
  expect(read(id)).toMatchObject({
    enabled: false,
    disabledReason: "the session that made it was archived",
    nextDueAt: null,
  });
  expect(directory.get("schedule", id)?.data).toMatchObject({ enabled: false, nextDueAt: null });
  expect(await run(personal)).toMatchObject({
    outcome: "skipped",
    reason: "the session is archived",
  });
  expect(read(personal).enabled).toBe(true);
  await expect(create(self(session), session)).rejects.toMatchObject({ code: "session_archived" });
  await sessions.archive({ session, archived: false });
  expect(read(id).enabled).toBe(false);
  await schedules.update({ id, enabled: true });
  expect(read(id)).toMatchObject({
    enabled: true,
    disabledReason: null,
    nextDueAt: clock.now() + 15 * minute,
  });
});

test("archived sessions outside the directory are skipped, gone ones switch off", async () => {
  const { sessions, db, clock, start, create } = setup();
  const session = start();
  const gone = start();
  const id = await create(self(session));
  const other = await create(self(gone));
  await sessions.archive({ session, archived: true });
  await sessions.close();
  db.prepare("DELETE FROM sessions WHERE id=?").run(gone);
  const next = setup(db, clock);
  expect(next.directory.get("session", session)).toBeUndefined();
  expect(await next.run(id)).toMatchObject({
    outcome: "skipped",
    reason: "the session is archived",
  });
  expect(await next.run(other)).toMatchObject({
    outcome: "failed",
    reason: "its session no longer exists",
  });
  expect(next.read(other)).toMatchObject({
    enabled: false,
    disabledReason: "its session no longer exists",
    nextDueAt: null,
  });
});

test.each([false, true])(
  "a held or idle session wakes without clearing the read mark, held %s",
  async (held) => {
    const { clock, sessions, start, create, run, directory, items, agent, db } = setup();
    const session = start();
    sessions.markUnread({ session });
    sessions.snooze({ session, until: clock.now() + hour });
    if (held) sessions.setHold(session, { reason: "Waiting", until: clock.now() + hour });
    const id = await create(self(session));
    expect(await run(id)).toMatchObject({ outcome: "sent", session });
    expect(directory.get("session", session)?.data).toMatchObject({
      snoozedUntil: null,
      unread: true,
      state: "working",
      queue: { count: 0 },
    });
    expect(items(session)).toMatchObject([
      { kind: "user", text: task.prompt, automatic: "schedule", automaticId: id },
    ]);
    expect(items(session)[0]).not.toHaveProperty("from");
    agent.report({
      type: "usage",
      input: 4,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      cost: 3,
      model: "m",
    });
    expect(db.prepare("SELECT turn_seq FROM usage").get()?.turn_seq).toBe(items(session)[0]!.seq);
  },
);

test("a queued origin survives deletion and recovery until drained or explicitly removed", async () => {
  const { sessions, start, create, run, schedules, clock, db } = setup();
  const session = start();
  const id = await create(self(session), session);
  sessions.send({ session, text: "First" });
  await tick();
  for (let i = 0; i < 2; i++) expect(await run(id)).toMatchObject({ outcome: "sent" });
  schedules.delete(id);
  await sessions.close();
  const next = setup(db, clock);
  const { entries } = next.sessions.queue({ session });
  expect(entries).toHaveLength(2);
  next.sessions.unqueue({ session, entry: entries[0]!.id });
  expect(db.prepare("SELECT schedule_id FROM queue_entries").all()).toMatchObject([
    { schedule_id: id },
  ]);
  next.sessions.send({ session, text: "Finish" });
  await tick();
  next.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(next.items(session).filter((item) => "automaticId" in item)).toMatchObject([
    { kind: "user", automatic: "schedule", automaticId: id, from: { session } },
  ]);
  expect(next.sessions.queue({ session }).entries).toEqual([]);
});

test.each([maxSessionQueue, 2])("a full queue refuses the run at %i entries", async (count) => {
  const { sessions, start, create, run } = setup(
    undefined,
    undefined,
    count === 2 ? { maxQueued: count } : {},
  );
  const session = start();
  const id = await create(self(session));
  sessions.send({ session, text: "First" });
  for (let i = 0; i < count - 1; i++) sessions.send({ session, text: "Follow", delivery: "queue" });
  expect((await run(id)).outcome).toBe("sent");
  expect(await run(id)).toMatchObject({ outcome: "failed", reason: "the session's queue is full" });
  expect(sessions.queue({ session }).entries).toHaveLength(count);
});

test("a scheduled prompt can cancel a simultaneous reset, a reset already started gets one follow-up", async () => {
  const { db, clock, create, limit, start, items, agent, run, sessions } = setup();
  const session = start();
  await limit(session);
  const id = await create({ ...self(session), trigger: once(clock.now() + 2 * minute) });
  clock.advance(2 * minute);
  await tick();
  expect(items(session).filter((item) => "automatic" in item)).toMatchObject([
    { automatic: "schedule", automaticId: id },
  ]);
  expect(db.prepare("SELECT continue_count,continue_at FROM sessions").get()).toEqual({
    continue_count: 0,
    continue_at: null,
  });
  agent.report({
    type: "turn-ended",
    outcome: "failed",
    error: "Limit",
    limit: { resetsAt: clock.now() + minute },
  });
  clock.advance(2 * minute);
  await tick();
  expect(items(session).slice(-2)).toMatchObject([
    { kind: "notice" },
    { automatic: "limit-reset" },
  ]);
  expect(db.prepare("SELECT continue_count FROM sessions").get()?.continue_count).toBe(1);
  await run(id);
  expect(sessions.queue({ session }).entries).toHaveLength(1);
  expect(db.prepare("SELECT continue_count FROM sessions").get()?.continue_count).toBe(0);
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(items(session).filter((item) => "automaticId" in item)).toHaveLength(2);
});

test("settings do not move schedules and a refused send leaves the reset intact", async () => {
  const { sessions, clock, start, limit, read, db, settings, create, run } = setup();
  const session = start("ask");
  const id = await create(self(session), session);
  await sessions.setMode({ session, mode: "full-access" });
  await limit(session);
  await settings(true, true);
  expect((await run(id)).outcome).toBe("failed");
  expect(db.prepare("SELECT continue_at FROM sessions").get()?.continue_at).toBe(
    clock.now() + 2 * minute,
  );
  await settings(false, false);
  expect(db.prepare("SELECT continue_at FROM sessions").get()?.continue_at).toBeNull();
  expect(read(id).nextDueAt).toBe(clock.now() + 15 * minute);
});

test("enabling counts from now, editing another field preserves the due time and expired one-offs stay off", async () => {
  const { create, start, clock, schedules, read } = setup();
  const id = await create({ ...self(start()), enabled: false });
  clock.jump(hour);
  await schedules.update({ id, enabled: true });
  const due = clock.now() + 15 * minute;
  clock.jump(minute);
  await schedules.update({ id, prompt: "Second prompt", trigger: every() });
  expect(read(id).nextDueAt).toBe(due);
  await schedules.update({ id, trigger: once(clock.now() + minute), enabled: false });
  clock.jump(minute);
  await expect(schedules.update({ id, enabled: true })).rejects.toMatchObject({
    message: "its time has passed",
    code: "invalid_params",
  });
  expect(read(id).enabled).toBe(false);
});

test("the same single timer serves either earliest source and closes before a future schedule", async () => {
  const { clock, start, limit, items, create, rows, sessions, schedules } = setup();
  const session = start();
  await limit(session);
  const pending = clock.pending;
  const far = await create({ ...task, trigger: once(clock.now() + 30 * 24 * hour) });
  const early = await create({ ...task, trigger: once(clock.now() + minute) });
  expect(clock.pending).toBe(pending);
  clock.advance(minute - 1);
  expect(rows(early)).toHaveLength(0);
  clock.advance(1);
  await tick();
  expect(rows(early)).toMatchObject([{ outcome: "started" }]);
  expect(items(session).some((item) => "automatic" in item)).toBe(false);
  await schedules.update({ id: early, trigger: every() });
  clock.advance(minute);
  await tick();
  expect(items(session).at(-1)).toMatchObject({ automatic: "limit-reset" });
  await sessions.close();
  clock.jump(31 * 24 * hour);
  clock.advance(minute);
  expect(rows(far)).toHaveLength(0);
  expect(rows(early)).toHaveLength(1);
});

test("a missing creator, model or agent fails at launch without replacing it or disabling the schedule", async () => {
  const { agent, db, clock, create, run, start, read, sessions } = setup();
  const creator = start();
  const id = await create(task, creator);
  db.prepare("DELETE FROM sessions WHERE id=?").run(creator);
  expect(await run(id)).toMatchObject({ outcome: "failed", reason: "not_found" });
  const noModel = await create();
  const model = await create({ ...task, target: { ...fresh, model: "large" } });
  agent.listing.models = [];
  clock.jump(11 * minute);
  expect(await run(model)).toMatchObject({ outcome: "failed", reason: "model_unavailable" });
  agent.adapter.check = async () => ({ state: "missing", message: task.prompt, version: null });
  clock.jump(minute);
  expect(await run(model)).toMatchObject({ outcome: "failed", reason: "agent_unavailable" });
  agent.adapter.check = async () => ({ state: "signed-out", message: "Sign in", version: null });
  clock.jump(minute);
  expect(await run(noModel)).toMatchObject({
    outcome: "failed",
    reason: "agent_unavailable",
    session: null,
  });
  expect(read(model).enabled).toBe(true);
  expect(sessions.size).toBe(1);
});

test("a higher mode after queue acceptance holds the prompt even after schedule deletion", async () => {
  const { sessions, create, start, run, schedules, items, agent, db } = setup();
  const session = start("ask");
  const id = await create(self(session), session);
  sessions.send({ session, text: "Begin" });
  await tick();
  expect((await run(id)).outcome).toBe("sent");
  schedules.delete(id);
  await sessions.setMode({ session, mode: "full-access" });
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(db.prepare("SELECT kind,schedule_id FROM queue_entries").get()).toEqual({
    kind: "held",
    schedule_id: id,
  });
  expect(items(session).at(-1)).toMatchObject({
    kind: "notice",
    text: expect.stringContaining("held"),
  });
  await sessions.setMode({ session, mode: "ask" });
  sessions.send({ session, text: "Resume" });
  await tick();
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(sessions.queue({ session }).entries).toHaveLength(1);
  expect(items(session).some((item) => "automaticId" in item)).toBe(false);
});

test("a lower explicit mode is kept and a delayed first send rechecks the sender ceiling", async () => {
  const { sessions, create, start, schedules, latest, items, directory } = setup();
  const creator = start();
  const id = await create({ ...task, target: { ...fresh, mode: "accept-edits" } }, creator);
  const blocked = pause();
  vi.spyOn(sessions, "inWorktree").mockImplementationOnce((_, work) => blocked.promise.then(work));
  schedules.runNow(id);
  await tick();
  const session = latest(id).session!;
  expect(directory.get("session", session)?.data.mode).toBe("accept-edits");
  await sessions.setMode({ session: creator, mode: "ask" });
  blocked.resolve();
  await tick();
  expect(latest(id)).toMatchObject({ session, outcome: "failed", reason: "not_allowed" });
  expect(items(session)).toHaveLength(0);
});

test.each(["self", "new"] as const)(
  "a pruned timed claim cannot repeat for a %s target",
  async (kind) => {
    const { start, sessions, create, clock, schedules, rows, latest, agent, db } = setup();
    const session = start();
    const target = kind === "self" ? self(session).target : fresh;
    const id = await create({ ...task, target });
    clock.advance(15 * minute);
    await tick();
    const first = latest(id);
    expect(first.outcome).toBe(kind === "self" ? "sent" : "started");
    agent.report({ type: "turn-ended", outcome: "done" });
    await schedules.update({ id, enabled: false, target: self(session).target });
    await sessions.archive({ session, archived: true });
    for (let i = 0; i < 200; i++) {
      schedules.runNow(id);
      await tick();
    }
    expect(rows(id)).toHaveLength(200);
    expect(rows(id).every((run) => run.manual && run.outcome === "skipped")).toBe(true);
    await sessions.archive({ session, archived: false });
    await sessions.close();
    clock.jump(-15 * minute);
    const next = setup(db, clock);
    await next.schedules.update({ id, enabled: true, target });
    clock.advance(15 * minute);
    await tick();
    expect(next.read(id).nextDueAt).toBe(first.dueAt + 15 * minute);
    expect(next.rows(id).every((run) => run.manual)).toBe(true);
    expect(next.sessions.size).toBe(kind === "self" ? 1 : 2);
    expect(next.items(first.session!).filter((item) => "automaticId" in item)).toHaveLength(1);
    clock.advance(15 * minute);
    await tick();
    expect(next.latest(id)).toMatchObject({
      manual: false,
      dueAt: first.dueAt + 15 * minute,
      outcome: first.outcome,
    });
  },
);

test.each(["unchanged", "expired", "edited"])(
  "enabling after an agent check uses the current clock and %s trigger",
  async (change) => {
    const { agent, clock, create, schedules, read, rows } = setup();
    const id = await create({ ...task, enabled: false });
    clock.jump(minute);
    const blocked = pause();
    agent.adapter.check = async () => {
      await blocked.promise;
      return { state: "ready", version: null };
    };
    const pending = schedules.update({ id, enabled: true });
    await tick();
    if (change !== "unchanged") {
      await schedules.update({
        id,
        trigger: change === "expired" ? once(clock.now() + minute) : every(30),
        name: "Edited",
      });
    }
    clock.jump(change === "unchanged" ? 2000 : 3 * hour);
    blocked.resolve();
    if (change === "expired") {
      await expect(pending).rejects.toMatchObject({
        code: "invalid_params",
        message: "its time has passed",
      });
      expect(read(id)).toMatchObject({ enabled: false, nextDueAt: null });
    } else {
      await pending;
      expect(read(id)).toMatchObject({
        name: change === "edited" ? "Edited" : task.name,
        enabled: true,
        updatedAt: clock.now(),
        nextDueAt: clock.now() + (change === "edited" ? 30 : 15) * minute,
      });
    }
    clock.advance(0);
    expect(rows(id)).toEqual([]);
  },
);

test("200 unfinished runs defer the 201st until a finished row can be pruned", async () => {
  const { sessions, start, schedules, clock, create, read, rows, logs } = setup();
  const session = start();
  const id = await create(self(session));
  const held = pause();
  const second = pause();
  let count = 0;
  vi.spyOn(sessions, "inWorktree").mockImplementation(async () => {
    count++;
    await (count === 2 ? second : held).promise;
    throw new MethodError("worktree_missing", "Missing");
  });
  for (let i = 0; i < 200; i++) {
    clock.jump(15 * minute);
    schedules.wake();
  }
  const full = rows(id);
  expect(full).toHaveLength(200);
  expect(full.every((run) => run.outcome === "starting")).toBe(true);
  expect(count).toBe(4);
  const due = clock.now() + 15 * minute;
  clock.jump(15 * minute);
  schedules.wake();
  expect(schedules.runs({ id, limit: 200 })).toEqual({ runs: full, more: false });
  expect(read(id).nextDueAt).toBe(due);
  expect(schedules.earliest()).toBeUndefined();
  clock.advance(hour);
  second.resolve();
  await tick();
  clock.advance(0);
  const after = rows(id);
  expect(after).toHaveLength(200);
  expect(after[0]).toMatchObject({ dueAt: due, outcome: "starting" });
  expect(after.slice(1)).toEqual(full.filter((run) => run !== full.at(-2)));
  expect(read(id).nextDueAt).toBe(clock.now() + 15 * minute);
  held.resolve();
  await tick();
  expect(count).toBe(201);
  expect(new Set(logs.filter((line) => line.startsWith("Schedule " + id))).size).toBe(201);
  expect(rows(id).every((run) => run.outcome === "failed")).toBe(true);
});

test("creation rechecks the last available place and the agent's project after waiting", async () => {
  const { create, start, db } = setup();
  const creator = start();
  const pending = create(task, creator);
  db.prepare("UPDATE sessions SET project_id='other' WHERE id=?").run(creator);
  await expect(pending).rejects.toMatchObject({ code: "invalid_params" });
  for (let n = 0; n < 99; n++) await create(self(creator));
  const last = create();
  await create(self(creator));
  await expect(last).rejects.toMatchObject({ code: "limit_reached" });
  expect(db.prepare("SELECT count(*) n FROM schedules").get()?.n).toBe(100);
});

test("edits check the target, including a replacement made while enabling", async () => {
  const { create, start, schedules, clock, agent, high, read } = setup();
  const session = start();
  const id = await create({ ...task, enabled: false }, session);
  await expect(schedules.update({ id, target: self(start()).target })).rejects.toMatchObject({
    code: "invalid_params",
  });
  await expect(
    schedules.update({ id, target: { ...fresh, project: "other" } }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  await expect(
    schedules.update({ id, target: { ...fresh, model: "missing" } }),
  ).rejects.toMatchObject({ code: "model_unavailable" });
  expect(read(id).target).toEqual(fresh);
  clock.jump(minute);
  const blocked = pause();
  agent.adapter.check = async () => {
    await blocked.promise;
    return { state: "ready", version: null };
  };
  const enable = schedules.update({ id, enabled: true });
  await tick();
  const target = { ...fresh, agent: "high" };
  await schedules.update({ id, target });
  high.adapter.check = async () => ({ state: "signed-out", message: "Sign in", version: null });
  clock.jump(minute);
  blocked.resolve();
  await expect(enable).rejects.toMatchObject({ code: "agent_unavailable" });
  expect(read(id)).toMatchObject({ enabled: false, target });
});

test("an agent's scheduled message wakes the session and preserves its unread mark", async () => {
  const { create, start, clock, sessions, run, directory, items } = setup();
  const session = start();
  sessions.markUnread({ session });
  sessions.snooze({ session, until: clock.now() + hour });
  const id = await create(self(session), session);
  expect((await run(id)).outcome).toBe("sent");
  expect(directory.get("session", session)?.data).toMatchObject({
    unread: true,
    snoozedUntil: null,
  });
  expect(items(session)[0]).toMatchObject({ automaticId: id, from: { session } });
});

test("waiting deliveries use due order and recheck session capacity and archive state", async () => {
  const { create, start, sessions, schedules, latest, clock, items } = setup(undefined, undefined, {
    maxSessions: 7,
  });
  const earlier = start();
  const later = start();
  const archived = start();
  const blockers = await Promise.all(Array.from({ length: 4 }, () => create()));
  const more = await create();
  const skip = await create(self(archived));
  const first = await create(self(earlier));
  const last = await create(self(later));
  const held = pause();
  const order: string[] = [];
  vi.spyOn(sessions, "inWorktree").mockImplementation((session, work) => {
    order.push(session);
    return held.promise.then(work);
  });
  for (const id of blockers) schedules.runNow(id);
  await tick();
  expect(order).toHaveLength(4);
  schedules.runNow(last);
  clock.jump(-minute);
  for (const id of [first, more, skip]) schedules.runNow(id);
  await sessions.archive({ session: archived, archived: true });
  start();
  held.resolve();
  await tick();
  expect(order.slice(4)).toEqual([earlier, later]);
  expect(latest(more)).toMatchObject({ outcome: "failed", reason: "too_many_sessions" });
  expect(latest(skip).outcome).toBe("skipped");
  expect(items(archived)).toEqual([]);
  expect([latest(first).outcome, latest(last).outcome]).toEqual(["sent", "sent"]);
});

test.each([110, 130])(
  "the shared timer picks the earlier of a 120s reset and a %ss schedule inside its last minute",
  async (seconds) => {
    const { start, clock, limit, items, create, schedules, rows } = setup();
    const session = start();
    await limit(session);
    const id = await create({ ...task, trigger: once(clock.now() + seconds * 1000) });
    clock.jump(100_000);
    await schedules.update({ id, name: "Rearm" });
    clock.advance((Math.min(seconds, 120) - 100) * 1000);
    await tick();
    expect(rows(id)).toHaveLength(seconds < 120 ? 1 : 0);
    expect(
      items(session).some((item) => "automatic" in item && item.automatic === "limit-reset"),
    ).toBe(seconds > 120);
    clock.advance(10_000);
    await tick();
    expect(rows(id)).toHaveLength(1);
    expect(items(session).at(-1)).toMatchObject({ automatic: "limit-reset" });
  },
);

test.each(["clock", "trigger"])(
  "a wake rechecks the %s after selecting due rows",
  async (change) => {
    const { create, clock, schedules, rows, read, directory } = setup();
    const ids = (await Promise.all([create(), create()])).sort();
    const first = ids[0]!;
    const second = ids[1]!;
    clock.jump(15 * minute);
    const due = clock.now();
    const cursor = { epoch: directory.epoch, seq: directory.seq };
    let edit: Promise<unknown> | undefined;
    const subscription = directory.subscribe(cursor, () => {
      subscription.unsubscribe();
      if (change === "clock") clock.jump(-minute);
      else edit = schedules.update({ id: second, trigger: every(30) });
    });
    schedules.wake();
    await edit;
    await tick();
    expect(rows(first)).toHaveLength(1);
    expect(rows(second)).toHaveLength(0);
    expect(read(second).nextDueAt).toBe(change === "clock" ? due : due + 30 * minute);
    clock.advance(minute);
    await tick();
    expect(rows(second)).toHaveLength(change === "clock" ? 1 : 0);
  },
);

test("shutdown cancels the pending wake and a stale callback cannot claim a due time", async () => {
  const { sessions, clock, schedules, create, rows } = setup();
  const timer = vi.spyOn(clock, "setTimeout");
  const id = await create();
  const callback = timer.mock.calls.at(-1)![0];
  const handle = timer.mock.results.at(-1)!.value;
  const clear = vi.spyOn(clock, "clearTimeout");
  const wake = vi.spyOn(schedules, "wake");
  await sessions.close();
  expect(clear).toHaveBeenCalledWith(handle);
  clock.jump(15 * minute);
  callback();
  expect(wake).not.toHaveBeenCalled();
  schedules.wake();
  expect(rows(id)).toHaveLength(0);
});

test("switching a scheduled session preserves its launcher and schedule without making it a child", async () => {
  const { sessions, create, start, run, agent, directory } = setup();
  const creator = start("full-access");
  const id = await create({ ...task, target: { ...fresh, mode: "full-access" } }, creator);
  const session = (await run(id)).session!;
  agent.report({ type: "turn-ended", outcome: "done" });
  await sessions.switchAgent(
    { session, agent: "high" },
    { get: async () => ({ state: "ready", version: null }) },
  );
  expect(directory.get("session", session)?.data).toMatchObject({
    agent: "high",
    startedBy: creator,
    parent: null,
    schedule: id,
  });
});

test("creation uses the clock after target validation and rejects a time that expired during the check", async () => {
  const { clock, create, agent, read } = setup();
  const blocked = pause();
  agent.adapter.check = async () => {
    await blocked.promise;
    return { state: "ready", version: null };
  };
  const recurring = create();
  const onceOnly = create({ ...task, trigger: once(clock.now() + minute) });
  clock.jump(minute);
  blocked.resolve();
  await expect(onceOnly).rejects.toMatchObject({
    code: "invalid_params",
    message: "its time has passed",
  });
  expect(read(await recurring)).toMatchObject({
    createdAt: clock.now(),
    nextDueAt: clock.now() + 15 * minute,
  });
});

test("a move refuses waiting and active deliveries without losing or duplicating their claims", async () => {
  const { sessions, schedules, create, start, latest, rows, items, clock } = setup();
  const session = start();
  const ids = await Promise.all(Array.from({ length: 4 }, () => create()));
  const id = await create(self(session));
  const blocked = pause();
  const sending = pause();
  vi.spyOn(sessions, "inWorktree").mockImplementation((target, work, _params, active) =>
    active ? work() : (target === session ? sending : blocked).promise.then(work),
  );
  clock.advance(15 * minute);
  await tick();
  const refuse = (target: string) =>
    expect(() => sessions.claimMove(target)).toThrow(
      expect.objectContaining({ code: "session_busy" }),
    );
  expect(latest(id)).toMatchObject({ outcome: "starting", session: null });
  refuse(session);
  refuse(latest(ids[0]!).session!);
  expect(schedules.hasDelivery(session)).toBe(true);
  await expect(
    sessions.protectSource(
      "/srv/api",
      async () => true,
      async () => {},
    ),
  ).rejects.toMatchObject({ code: "session_busy" });
  blocked.resolve();
  await tick();
  expect(latest(id).outcome).toBe("starting");
  refuse(session);
  sending.resolve();
  await tick();
  for (const key of [...ids, id]) {
    expect(rows(key)).toMatchObject([{ outcome: key === id ? "sent" : "started", manual: false }]);
    expect(items(latest(key).session!).filter((item) => item.kind === "user")).toHaveLength(1);
  }
  expect(schedules.hasDelivery(session)).toBe(false);
});

test("an automatic send cannot enter a claimed move before it takes the repository turn", async () => {
  const { sessions, create, start, rows, items, clock } = setup();
  const session = start();
  const id = await create(self(session));
  const release = sessions.claimMove(session);
  clock.advance(15 * minute);
  await tick();
  expect(rows(id)).toMatchObject([{ outcome: "starting", manual: false }]);
  expect(items(session)).toHaveLength(0);
  release();
  await tick();
  expect(rows(id)).toMatchObject([{ outcome: "sent", session, manual: false }]);
  expect(items(session).filter((item) => item.kind === "user")).toHaveLength(1);
});

test("a scheduled start that meets a move during its agent check waits before creating a session", async () => {
  const { schedules, sessions, create, latest, items, db } = setup();
  const id = await create();
  const { run } = schedules.runNow(id);
  await sessions.protectSource(
    "/srv/api",
    async () => true,
    async () => {
      await tick();
      expect(latest(id)).toMatchObject({ id: run.id, outcome: "starting", session: null });
      expect(db.prepare("SELECT id FROM sessions").all()).toEqual([]);
    },
  );
  await tick();
  expect(latest(id)).toMatchObject({ id: run.id, outcome: "started" });
  expect(items(latest(id).session!).filter((item) => item.kind === "user")).toHaveLength(1);
});

test("waiting for moves leaves all four schedule slots free and deletion drops a held run", async () => {
  const { sessions, schedules, create, latest, start, items, db } = setup();
  const session = start();
  const release = sessions.claimMove(session);
  const held = await Promise.all(Array.from({ length: 4 }, () => create(self(session))));
  const freshIds = await Promise.all(Array.from({ length: 4 }, () => create()));
  const pauseSend = pause();
  vi.spyOn(sessions, "inWorktree").mockImplementation((_, work) => pauseSend.promise.then(work));
  for (const id of [...held, ...freshIds]) schedules.runNow(id);
  await tick();
  for (const id of freshIds) expect(latest(id).session).toBeTruthy();
  expect(() => schedules.runNow(held[0]!)).toThrow(expect.objectContaining({ code: "busy" }));
  schedules.delete(held[0]!);
  expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toHaveLength(3);
  release();
  pauseSend.resolve();
  await tick();
  expect(items(session).filter((item) => item.kind === "user")).toHaveLength(1);
  expect(sessions.queue({ session }).entries).toHaveLength(2);
  expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toHaveLength(0);
});

const waitForGo = `
  import {writeFileSync,watch} from "node:fs";
  const watcher=watch(".",(_,name)=>{if(name==="go")watcher.close()});
  writeFileSync("ready","");
`;

function checks(fallback = false) {
  const home = mkdtempSync(join(tmpdir(), "schedule-"));
  const folder = join(home, "project");
  const dataDir = join(home, "data");
  mkdirSync(folder);
  mkdirSync(dataDir);
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects(id,name,path,trust) VALUES('p','API',?,'trusted')").run(folder);
  vi.stubEnv("SHELL", "/bin/sh");
  vi.stubEnv("HOME", home);
  const env = { HOME: home, PATH: folder, NODE: process.execPath };
  const environment = vi.fn(async () => {
    if (fallback) throw new Error("no profile");
    return env;
  });
  const scene = setup(db, new TestClock(), { home, dataDir, environment });
  onTestFinished(async () => {
    await scene.sessions.close();
    db.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  function script(text: string) {
    const file = join(home, "check");
    writeFileSync(file, text);
    return readFileSync(file, "utf8");
  }
  async function finished(id: string) {
    return vi.waitFor(
      () => {
        const run = scene.latest(id);
        expect(run.endedAt).not.toBeNull();
        return run;
      },
      { timeout: 10000 },
    );
  }
  async function run(id: string) {
    scene.schedules.runNow(id);
    return finished(id);
  }
  return { ...scene, home, folder, script, run, finished, env, environment };
}

test("approval is per script and schedule, and edits publish even in the same millisecond", async () => {
  const { start, create, read, script, schedules, items, rows, clock, directory, folder, run } =
    checks();
  const session = start();
  const text = script("echo ran > marker\nprintf report\n# 🐋\r\n");
  const id = await create({ ...self(session), script: text }, session);
  const sha256 = createHash("sha256").update(text).digest("hex");
  expect(read(id).check).toEqual({ script: text, approved: false, sha256 });
  expect(items(session)).toMatchObject([
    {
      kind: "notice",
      text: 'The check script of the automation "Morning review" waits for your approval in Automations.',
    },
  ]);
  expect(() => schedules.runNow(id)).toThrow(
    expect.objectContaining({ code: "not_allowed", message: "its check script is not approved" }),
  );
  expect(rows(id)).toHaveLength(0);
  clock.advance(15 * minute);
  expect(rows(id)).toMatchObject([
    { outcome: "skipped", reason: "its check script is not approved" },
  ]);
  const seq = directory.seq;
  await schedules.update({ id, name: "Revised" });
  await schedules.update({ id, script: text });
  expect(read(id).check?.approved).toBe(false);
  expect(existsSync(join(folder, "marker"))).toBe(false);
  const approve = () => schedules.update({ id, approveScript: true, scriptSha256: sha256 });
  await expect(
    schedules.update({ id, approveScript: true, scriptSha256: "f".repeat(64) }),
  ).rejects.toMatchObject({ code: "conflict" });
  await approve();
  expect(directory.get("schedule", id)?.seq).toBe(seq + 3);
  expect(read(id).check?.approved).toBe(true);
  await approve();
  expect(rows(id)).toMatchObject([{ outcome: "skipped" }]);
  expect(await run(id)).toMatchObject({ outcome: "sent", output: "report" });
  expect(existsSync(join(folder, "marker"))).toBe(true);
  const other = await create({ ...self(session), script: text }, session);
  expect(read(other).check?.approved).toBe(false);
  const replacement = script(text.replace("\r\n", "\n"));
  await schedules.update({ id, script: replacement });
  expect(read(id).check?.approved).toBe(true);
  expect(read(id).check?.sha256).not.toBe(sha256);
  await expect(approve()).rejects.toMatchObject({ code: "conflict" });
  await schedules.update({ id, script: null });
  expect(read(id).check).toBeNull();
  await expect(approve()).rejects.toMatchObject({ code: "conflict" });
});

test("the person's shell gets one script, no input, the shared environment and the due instant", async () => {
  const { create, script, read, items, clock, folder, home, finished, logs, env, environment } =
    checks();
  const shell = join(home, "shell");
  writeFileSync(
    shell,
    '#!/bin/sh\n[ "$#" = 2 ] && [ "$1" = -c ] || exit 99\nprintf "%s" "$2" > "$HOME/received"\nprintf wrapper; exec /bin/sh -c "$2"',
    { mode: 0o700 },
  );
  vi.stubEnv("SHELL", shell);
  writeFileSync(
    join(folder, "inspect.ts"),
    'process.stdout.write(Object.keys(process.env).filter(key=>key.startsWith("WHALESHARK_")||key.includes("TOKEN")).sort().join(","))',
  );
  const text = script(
    '  if read -r line; then exit 2; fi\nprintf "%s" "$PWD $PATH $HOME $WHALESHARK_SCHEDULE $WHALESHARK_DUE_AT "\nexec "$NODE" inspect.ts\n  ',
  );
  const id = await create({ ...task, script: text });
  expect(read(id).check?.approved).toBe(true);
  const due = clock.now() + 15 * minute;
  clock.jump(16 * minute);
  clock.advance(minute);
  const result = await finished(id);
  expect(readFileSync(join(home, "received"), "utf8")).toBe(text);
  const output = `wrapper${folder} ${folder} ${home} ${id} ${due} WHALESHARK_DUE_AT,WHALESHARK_SCHEDULE`;
  expect(result).toMatchObject({
    outcome: "started",
    dueAt: due,
    checkExit: 0,
    checkMs: 0,
    output,
    outputCut: false,
  });
  expect(items(result.session!)[0]).toMatchObject({
    automatic: "schedule",
    automaticId: id,
    text: task.prompt + "\n\nThe automation's check script reported:\n```text\n" + output + "\n```",
  });
  expect(items(result.session!)[0]).not.toHaveProperty("from");
  expect(environment).toHaveBeenCalledTimes(1);
  expect(env).not.toHaveProperty("WHALESHARK_SCHEDULE");
  expect(logs.filter((line) => line.includes(" check exit "))).toEqual([
    `Schedule ${id} check exit 0 in 0 ms`,
  ]);
  for (const hidden of [text, output, task.prompt, "wrapper"])
    expect(logs.join("\n")).not.toContain(hidden);
});

test("the server fallback still runs an empty positive check", async () => {
  const { create, script, home, run, items } = checks(true);
  vi.stubEnv("INVOCATION_ID", "service");
  vi.stubEnv("TEST_TOKEN", "made-up");
  const id = await create({
    ...task,
    enabled: false,
    script: script(`[ "$HOME" = "${home}" ] && [ -z "$INVOCATION_ID$TEST_TOKEN" ] || exit 2`),
  });
  const result = await run(id);
  expect(result).toMatchObject({ outcome: "started", output: "", outputCut: false });
  expect(items(result.session!)[0]).toMatchObject({
    text: task.prompt + "\n\nThe automation's check script reported:\n```text\n\n```",
  });
});

test.each([1, 2])(
  "exit %i creates no worktree, turn or timeline item and keeps a pending reset",
  async (code) => {
    const { create, script, run, start, limit, items, db, agent, sessions, directory, logs } =
      checks();
    const text = script(`printf hidden; printf diagnostic >&2; exit ${code}`);
    const id = await create({
      ...task,
      script: text,
      target: { ...fresh, worktree: { base: { kind: "current" } } },
    });
    const outcome = code === 1 ? "no-work" : "failed";
    const result = await run(id);
    expect(result).toMatchObject({ outcome, checkExit: code, checkMs: 0, session: null });
    expect(result).not.toHaveProperty("output");
    if (code === 2)
      expect(result).toMatchObject({ stage: "check", reason: "exit code 2: diagnostic" });
    else expect(result.reason).toBeNull();
    expect(directory.get("schedule", id)?.data).toMatchObject({ lastRun: { outcome } });
    expect(sessions.size).toBe(0);
    expect(agent.opened).toHaveLength(0);
    expect(db.prepare("SELECT * FROM worktrees").get()).toBeUndefined();
    const session = start();
    await limit(session);
    const before = items(session);
    const reset = () => db.prepare("SELECT continue_at FROM sessions").get()?.continue_at;
    const at = reset();
    expect(at).toBeTypeOf("number");
    expect((await run(await create({ ...self(session), script: text }))).outcome).toBe(outcome);
    expect(reset()).toBe(at);
    expect(items(session)).toEqual(before);
    for (const hidden of ["hidden", "diagnostic", task.prompt])
      expect(logs.join("\n")).not.toContain(hidden);
  },
);

test("maximal reports keep the creator and schedule through immediate and queued sends", async () => {
  const { create, script, start, schedules, read, run, items, sessions, agent, folder } = checks();
  const session = start();
  const prompt = "x".repeat(8000);
  writeFileSync(
    join(folder, "report.ts"),
    "process.stdout.write(String.fromCharCode(96).repeat(16385))",
  );
  const id = await create(
    { ...self(session), prompt, script: script('exec "$NODE" report.ts') },
    session,
  );
  await schedules.update({ id, approveScript: true, scriptSha256: read(id).check!.sha256 });
  const fence = "`".repeat(16385);
  const text =
    prompt +
    "\n\nThe automation's check script reported:\n" +
    fence +
    "text\n" +
    "`".repeat(16384) +
    "\n" +
    fence;
  for (let i = 0; i < 2; i++) {
    expect(await run(id)).toMatchObject({
      outcome: "sent",
      output: "`".repeat(2048),
      outputCut: true,
    });
  }
  const origin = { kind: "user", automatic: "schedule", automaticId: id, from: { session }, text };
  expect(items(session)).toContainEqual(expect.objectContaining(origin));
  expect(sessions.queue({ session }).entries).toMatchObject([{ from: { session }, text }]);
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(items(session).filter((item) => "automaticId" in item)).toMatchObject([origin, origin]);
});

test("four checks share places with launches while a limit reset and snapshot edits proceed", async () => {
  const {
    create,
    script,
    start,
    schedules,
    read,
    items,
    latest,
    sessions,
    clock,
    limit,
    folder,
    finished,
  } = checks();
  const session = start();
  await limit(session);
  clock.advance(90_000);
  writeFileSync(
    join(folder, "hold.ts"),
    'import {writeFileSync} from "node:fs"; writeFileSync(process.env.WHALESHARK_SCHEDULE,"ready");setInterval(()=>{},60000);',
  );
  const hold = script('exec "$NODE" hold.ts');
  const active = await Promise.all(
    Array.from({ length: 4 }, () => create({ ...task, script: hold })),
  );
  for (const id of active) schedules.runNow(id);
  await vi.waitFor(() => expect(active.every((id) => existsSync(join(folder, id)))).toBe(true), {
    timeout: 10000,
  });
  const next = await create({ ...task, script: script("printf original") });
  const deleted = await create({ ...task, script: script("echo wrong > deleted") });
  for (const id of [next, deleted]) schedules.runNow(id);
  schedules.delete(deleted);
  expect(() => schedules.runNow(next)).toThrow(expect.objectContaining({ code: "busy" }));
  await schedules.update({ id: next, script: script("printf replacement"), prompt: "Replaced" });
  clock.advance(30_000);
  await tick();
  expect(items(session)).toContainEqual(expect.objectContaining({ automatic: "limit-reset" }));
  expect(latest(next).outcome).toBe("starting");
  expect(sessions.size).toBe(1);
  clock.advance(30_000);
  const result = await finished(next);
  expect(result).toMatchObject({ outcome: "started", checkMs: 0, output: "original" });
  expect(items(result.session!)[0]).toMatchObject({ text: expect.stringContaining(task.prompt) });
  expect(read(next).check?.script).toBe("printf replacement");
  for (const id of active)
    expect(latest(id)).toMatchObject({
      outcome: "failed",
      stage: "check",
      checkMs: 60000,
      reason: expect.stringContaining("timed out"),
    });
  expect(existsSync(join(folder, "deleted"))).toBe(false);
});

test("shutdown interrupts a claimed check without accepting its result", async () => {
  const { db, create, script, schedules, sessions, clock, folder, latest } = checks();
  writeFileSync(join(folder, "hang.ts"), "setInterval(()=>{},60000)");
  const id = await create({ ...task, script: script('echo ready > ready; exec "$NODE" hang.ts') });
  schedules.runNow(id);
  await vi.waitFor(() => expect(existsSync(join(folder, "ready"))).toBe(true));
  await sessions.close();
  expect(latest(id)).toMatchObject({ outcome: "starting", endedAt: null });
  const recovered = setup(db, clock);
  expect(recovered.latest(id)).toMatchObject({ outcome: "interrupted", session: null });
  expect(recovered.sessions.size).toBe(0);
  await recovered.sessions.close();
});

test("the creator's lower live mode wins after a check", async () => {
  const { start, create, script, schedules, read, folder, sessions, directory, finished, items } =
    checks();
  const creator = start("full-access");
  writeFileSync(join(folder, "ready.ts"), waitForGo);
  const id = await create({ ...task, script: script('exec "$NODE" ready.ts') }, creator);
  await schedules.update({ id, approveScript: true, scriptSha256: read(id).check!.sha256 });
  schedules.runNow(id);
  await vi.waitFor(() => expect(existsSync(join(folder, "ready"))).toBe(true), { timeout: 10000 });
  await sessions.setMode({ session: creator, mode: "ask" });
  writeFileSync(join(folder, "go"), "");
  const result = await finished(id);
  expect(result.outcome).toBe("started");
  expect(directory.get("session", result.session!)?.data).toMatchObject({
    mode: "ask",
    startedBy: creator,
  });
  expect(items(result.session!)[0]).toMatchObject({ automaticId: id, from: { session: creator } });
});

test("missing folders, archived and deleted sessions cannot run checks", async () => {
  const { start, create, script, db, sessions, read, run, folder } = checks();
  const session = start();
  const text = script("echo wrong > marker");
  const id = await create({ ...self(session), script: text });
  await sessions.archive({ session, archived: true });
  expect(await run(id)).toMatchObject({ outcome: "skipped", reason: "the session is archived" });
  db.prepare("DELETE FROM sessions WHERE id=?").run(session);
  expect(await run(id)).toMatchObject({
    outcome: "failed",
    reason: "its session no longer exists",
  });
  expect(read(id).enabled).toBe(false);
  expect(existsSync(join(folder, "marker"))).toBe(false);
  rmSync(folder, { recursive: true });
  expect(await run(await create({ ...task, script: text }))).toMatchObject({
    outcome: "failed",
    stage: "check",
    reason: "its folder does not exist",
  });
});

test("a self check uses its worktree, never the project, and rechecks removal at delivery", async () => {
  const { create, script, sessions, db, folder, home, run, items, finished, schedules } = checks();
  const tree = join(home, "tree");
  mkdirSync(tree);
  const record = join(folder, "worktrees", "tree");
  mkdirSync(record, { recursive: true });
  writeFileSync(join(tree, ".git"), "gitdir: " + record);
  writeFileSync(join(record, "gitdir"), join(tree, ".git"));
  writeFileSync(join(record, "whaleshark"), "tree");
  db.prepare(
    "INSERT INTO worktrees (id,project_id,repository,folder,session_folder,branch,base,base_commit,state,created) VALUES ('tree','p',?,?,?,'topic','{}','head','creating',0)",
  ).run(folder, tree, tree);
  const session = sessions.start(
    { project, agent: "test" },
    {
      id: "tree",
      branch: "topic",
      state: "ready",
      folder: tree,
      sessionFolder: tree,
      repository: folder,
    },
  ).session.id;
  const id = await create({ ...self(session), script: script("pwd > here; exit 1") });
  rmSync(join(record, "whaleshark"));
  expect(await run(id)).toMatchObject({
    outcome: "failed",
    stage: "check",
    reason: "worktree_missing",
  });
  expect(existsSync(join(tree, "here"))).toBe(false);
  writeFileSync(join(record, "whaleshark"), "tree");
  expect(await run(id)).toMatchObject({ outcome: "no-work" });
  expect(readFileSync(join(tree, "here"), "utf8").trim()).toBe(tree);
  writeFileSync(join(tree, "wait.ts"), waitForGo);
  await schedules.update({ id, script: script('exec "$NODE" wait.ts') });
  schedules.runNow(id);
  await vi.waitFor(() => expect(existsSync(join(tree, "ready"))).toBe(true), { timeout: 10000 });
  await sessions.removeWorktree(session, async () => ({ removed: true }), "preserve");
  writeFileSync(join(tree, "go"), "");
  expect(await finished(id)).toMatchObject({
    outcome: "failed",
    checkExit: 0,
    reason: "worktree_removed",
  });
  await schedules.update({ id, script: script("echo wrong > marker") });
  expect(await run(id)).toMatchObject({ outcome: "failed", reason: "worktree_removed" });
  for (const path of [tree, folder]) expect(existsSync(join(path, "marker"))).toBe(false);
  expect(items(session)).toHaveLength(0);
});

test("given secrets are scrubbed before history, queued text and diagnostics", async () => {
  const { start, create, script, run, sessions, folder, logs, db } = checks();
  const session = start();
  sessions.send({ session, text: "Start" });
  await tick();
  const supplied = sessions.askForSecret(
    session,
    { label: "Test", reason: null },
    new AbortController().signal,
  );
  const request = sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  const value = "private-test-value";
  sessions.answer({ session, request, answer: { kind: "secret", value } });
  await supplied;
  writeFileSync(join(folder, "value"), value + "\n");
  const send = await create({
    ...self(session),
    script: script('read -r data < value; printf "%s" "$data"'),
  });
  expect(await run(send)).toMatchObject({ output: "[secret]" });
  expect(sessions.queue({ session }).entries).toMatchObject([
    { text: expect.stringContaining("[secret]") },
  ]);
  const fail = await create({
    ...self(session),
    script: script('read -r data < value; printf "%s" "$data" >&2; exit 2'),
  });
  expect(await run(fail)).toMatchObject({ reason: "exit code 2: [secret]" });
  expect(
    JSON.stringify([
      logs,
      db.prepare("SELECT * FROM schedule_runs").all(),
      db.prepare("SELECT * FROM queue_entries").all(),
    ]),
  ).not.toContain(value);
});

test("deleting during environment lookup prevents a late spawn", async () => {
  const { create, script, environment, env, schedules, folder, sessions, start } = checks();
  const session = start();
  const pending = pause();
  environment.mockImplementationOnce(async () => {
    await pending.promise;
    return env;
  });
  const id = await create({ ...self(session), script: script("printf ran > marker") });
  schedules.runNow(id);
  expect(environment).toHaveBeenCalledTimes(1);
  schedules.delete(id);
  pending.resolve();
  await vi.waitFor(() => expect(schedules.hasDelivery(session)).toBe(false));
  expect(existsSync(join(folder, "marker"))).toBe(false);
  expect(sessions.size).toBe(1);
});

test("archiving a target while the check runs prevents delivery", async () => {
  const { create, script, start, folder, sessions, items, schedules, finished } = checks();
  const session = start();
  writeFileSync(join(folder, "wait.ts"), waitForGo);
  const id = await create({ ...self(session), script: script('exec "$NODE" wait.ts') });
  schedules.runNow(id);
  await vi.waitFor(() => expect(existsSync(join(folder, "ready"))).toBe(true), { timeout: 10000 });
  await sessions.archive({ session, archived: true });
  writeFileSync(join(folder, "go"), "");
  expect(await finished(id)).toMatchObject({
    outcome: "skipped",
    reason: "the session is archived",
    checkExit: 0,
  });
  expect(items(session)).toHaveLength(0);
});

test("peers negotiate no-work for live changes, resets, catch-up and history", async () => {
  const { handlers, create, run, script, directory } = checks();
  const id = await create({ ...task, script: script("exit 1") });
  const cursor = { epoch: directory.epoch, seq: directory.seq };
  function peer(features: string[]) {
    const client = setupConnection({ handlers, directory });
    client.connection.receive(
      Buffer.concat([preamble, encodeMessage({ ...clientHello(), features })]),
    );
    client.request(1, "directory.subscribe", {});
    return client;
  }
  const old = peer([]);
  const current = peer(["schedule-checks"]);
  expect(await run(id)).toMatchObject({ outcome: "no-work" });
  for (const [client, outcome] of [
    [old, "skipped"],
    [current, "no-work"],
  ] as const) {
    const expected =
      client === old
        ? expect.stringMatching(/^(starting|started|sent|skipped|missed|failed|interrupted)$/)
        : "no-work";
    const entity = { kind: "schedule", id, data: { lastRun: { outcome: expected } } };
    const event = client.sent.at(-1)!;
    if (event.type !== "event" || event.name !== "directory.changed") throw new Error("No change");
    const change = directoryChangedSchema.parse(event.data);
    expect(change.entities).toMatchObject([entity]);
    expect(change.entities[0]).toMatchObject({ data: { lastRun: { outcome } } });
    for (const reset of [true, false]) {
      client.request(2, "directory.subscribe", reset ? {} : { cursor });
      const reply = client.sent.at(-1)!;
      if (reply.type !== "reply") throw new Error("No directory");
      const result = directorySubscribeResultSchema.parse(reply.result);
      expect(result.reset).toBe(reset);
      const entry = result.entities.find((entry) => entry.kind === "schedule");
      expect(entry).toMatchObject(entity);
      expect(entry).toMatchObject({ data: { lastRun: { outcome } } });
    }
    client.request(3, "schedules.runs", { id });
    expect(client.sent.at(-1)).toMatchObject({ result: { runs: [{ outcome }] } });
  }
});

function holdLookup(agent: ReturnType<typeof testAdapter>, clock: TestClock) {
  const entered = pause();
  const hold = pause();
  agent.adapter.check = async () => {
    entered.resolve();
    await hold.promise;
    return { state: "ready", version: null };
  };
  clock.jump(minute);
  return { entered, hold };
}

test.each(["deletion", "folder removal", "creator archive"])(
  "a checked launch revalidates after %s during agent lookup",
  async (change) => {
    const {
      start,
      create,
      schedules,
      script,
      clock,
      sessions,
      agent,
      folder,
      logs,
      finished,
      items,
    } = checks();
    const creator = start();
    const id = await create({ ...task, script: script("printf work") }, creator);
    await schedules.update({
      id,
      approveScript: true,
      scriptSha256: schedules.get(id).schedule.check!.sha256,
    });
    const { entered, hold } = holdLookup(agent, clock);
    schedules.runNow(id);
    try {
      await entered.promise;
      if (change === "deletion") schedules.delete(id);
      if (change === "folder removal") rmSync(folder, { recursive: true });
      if (change === "creator archive")
        await sessions.archive({ session: creator, archived: true });
    } finally {
      hold.resolve();
    }
    if (change === "deletion") {
      await vi.waitFor(() =>
        expect(
          logs.some((line) => line.startsWith(`Schedule ${id} `) && line.includes("due at")),
        ).toBe(true),
      );
    } else {
      expect(await finished(id)).toMatchObject({
        checkExit: 0,
        session: null,
        ...(change === "folder removal"
          ? { outcome: "failed", reason: "its folder does not exist" }
          : { outcome: "skipped", reason: "the session is archived" }),
      });
    }
    expect(sessions.size).toBe(change === "creator archive" ? 0 : 1);
    expect(items(creator).some((item) => "automaticId" in item)).toBe(false);
    expect(agent.opened).toHaveLength(0);
  },
);

async function holding(value: string) {
  const scene = checks();
  const { start, sessions } = scene;
  const session = start();
  sessions.send({ session, text: "Begin" });
  await tick();
  await give(sessions, session, value);
  return { ...scene, session };
}

async function give(sessions: Sessions, session: string, value: string) {
  const supplied = sessions.askForSecret(
    session,
    { label: "Test", reason: null },
    new AbortController().signal,
  );
  const request = sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  sessions.answer({ session, request, answer: { kind: "secret", value } });
  await supplied;
}

test("a report cut through a given value does not deliver its prefix", async () => {
  const value = "sample-private-value";
  const { session, run, script, create, folder, sessions } = await holding(value);
  writeFileSync(join(folder, "data"), value + "\n");
  const id = await create({
    ...self(session),
    script: script('read -r data < data; printf "%016370d%s" 0 "$data"'),
  });
  expect(await run(id)).toMatchObject({ outcome: "sent", outputCut: true });
  const text = sessions.queue({ session }).entries[0]!.text;
  expect(text.includes(value.slice(0, 14))).toBe(false);
  expect(text).toContain("0".repeat(16370));
});

test("the stored diagnostic scrubs the final single line", async () => {
  const value = "this is private";
  const { session, run, script, create, folder } = await holding(value);
  writeFileSync(join(folder, "data"), "  this\nis private\t\n");
  const id = await create({
    ...self(session),
    script: script('while read -r data; do printf "%s\\n" "$data" >&2; done < data; exit 2'),
  });
  const result = await run(id);
  expect(result.reason === "exit code 2: [secret]").toBe(true);
});

test("a checked message stays fenced after forwarding and queue drain", async () => {
  const { session, create, sessions, items, run, script, agent, schedules, read } =
    await holding("```text");
  const id = await create({ ...self(session), script: script("printf work") }, session);
  await schedules.update({ id, approveScript: true, scriptSha256: read(id).check!.sha256 });
  expect(await run(id)).toMatchObject({ outcome: "sent" });
  const text = sessions.queue({ session }).entries[0]!.text;
  expect(text).toMatch(/\n(`{3,})[ ]+text\nwork\n\1$/);
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(items(session)).toContainEqual(expect.objectContaining({ automaticId: id, text }));
  expect(agent.last().turns.at(-1)).toBe(text);
});

test("approval reads and writes together and only the first approval updates the time", async () => {
  const { start, create, schedules, script, db, clock, read } = checks();
  const session = start();
  const id = await create({ ...self(session), script: script("exit 1") }, session);
  const approve = { id, approveScript: true, scriptSha256: read(id).check!.sha256 } as const;
  const store = new ScheduleStore(db);
  const get = store.get.bind(store);
  const save = store.save.bind(store);
  const reading = vi.spyOn(ScheduleStore.prototype, "get").mockImplementationOnce((key) => {
    expect(db.isTransaction).toBe(true);
    return get(key);
  });
  const writing = vi.spyOn(ScheduleStore.prototype, "save").mockImplementation((schedule) => {
    expect(db.isTransaction).toBe(true);
    save(schedule);
  });
  onTestFinished(() => {
    reading.mockRestore();
    writing.mockRestore();
  });
  clock.advance(1);
  const approvedAt = clock.now();
  expect((await schedules.update(approve)).schedule.updatedAt).toBe(approvedAt);
  expect(reading).toHaveBeenCalledWith(id);
  clock.advance(1);
  await schedules.update(approve);
  expect(read(id).updatedAt).toBe(approvedAt);
  expect(writing).toHaveBeenCalledTimes(1);
});

test("manual runs of disabled schedules still require approval of the exact bytes", async () => {
  const { start, create, schedules, script, rows, read } = checks();
  const session = start();
  const original = script("exit 1\n# café");
  const id = await create({ ...self(session), enabled: false, script: original }, session);
  expect(() => schedules.runNow(id)).toThrow(expect.objectContaining({ code: "not_allowed" }));
  expect(rows(id)).toEqual([]);
  const replacement = script(original.normalize("NFD"));
  const hash = read(id).check!.sha256;
  await schedules.update({ id, script: replacement });
  expect(read(id).check).toMatchObject({
    script: replacement,
    approved: true,
    sha256: expect.not.stringMatching(hash),
  });
});

test("a self check revalidates the folder before sending", async () => {
  const { start, create, script, folder, run, items } = checks();
  const session = start();
  writeFileSync(
    join(folder, "remove.ts"),
    `import {rmdirSync,unlinkSync} from "node:fs";
    unlinkSync("remove.ts"); process.chdir(".."); rmdirSync("project");`,
  );
  const id = await create({ ...self(session), script: script('exec "$NODE" remove.ts') });
  expect(await run(id)).toMatchObject({
    checkExit: 0,
    outcome: "failed",
    reason: "its folder does not exist",
  });
  expect(items(session)).toEqual([]);
});

test("a checked launch rolls back the worktree if its project folder disappears during creation", async () => {
  const { create, script, run, folder, home, sessions, db } = checks();
  const tree = join(home, "tree");
  const creation = vi
    .spyOn(Worktrees.prototype, "create")
    .mockImplementation(async ({ id, planned }) => {
      const plan = {
        id,
        branch: "topic",
        repository: folder,
        sessionFolder: tree,
        folder: tree,
        commit: "head",
      };
      await planned!(plan);
      rmSync(folder, { recursive: true });
      return { ...plan, copy: { files: 0, bytes: 0, skipped: [], skippedCount: 0, limit: null } };
    });
  const rollback = vi.spyOn(Worktrees.prototype, "rollBack").mockResolvedValue(undefined);
  onTestFinished(() => {
    creation.mockRestore();
    rollback.mockRestore();
  });
  const id = await create({
    ...task,
    target: { ...fresh, worktree: { base: { kind: "current" } } },
    script: script("exit 0"),
  });
  expect(await run(id)).toMatchObject({
    checkExit: 0,
    outcome: "failed",
    session: null,
    reason: "its folder does not exist",
  });
  expect(rollback).toHaveBeenCalledTimes(1);
  expect(sessions.size).toBe(0);
  expect(db.prepare("SELECT * FROM worktrees").get()).toBeUndefined();
});

test.each(["successful", "failed"])(
  "a value given during a %s launch is scrubbed before the final report and history limits",
  async (outcome) => {
    const {
      start,
      sessions,
      create,
      schedules,
      agent,
      script,
      read,
      folder,
      finished,
      items,
      clock,
    } = checks();
    const creator = start();
    sessions.send({ session: creator, text: "Begin" });
    await tick();
    const value = "z!";
    writeFileSync(join(folder, "data"), value.repeat(4096) + "\n");
    const id = await create(
      { ...task, script: script('read -r data < data; printf "%s" "$data"') },
      creator,
    );
    await schedules.update({ id, approveScript: true, scriptSha256: read(id).check!.sha256 });
    const { entered, hold } = holdLookup(agent, clock);
    schedules.runNow(id);
    try {
      await entered.promise;
      await give(sessions, creator, value);
      if (outcome === "failed") rmSync(folder, { recursive: true });
    } finally {
      hold.resolve();
    }
    const run = await finished(id);
    expect(run.output === "[secret]".repeat(256)).toBe(true);
    expect(run.outputCut).toBe(true);
    if (outcome === "failed") {
      expect(run.outcome).toBe("failed");
      expect(run.session).toBeNull();
      return;
    }
    expect(items(run.session!)[0]).toMatchObject({
      text: expect.stringContaining("\n" + "[secret]".repeat(2048) + "\n"),
    });
  },
);

test("a move holds only approved checks and runs the claimed script after release", async () => {
  const { sessions, schedules, clock, create, start, script, db, folder, rows, finished } =
    checks();
  const session = start();
  const original = script("printf ran >> marker; exit 1");
  const pending = await create({ ...self(session), script: original }, session);
  const approved = await create({ ...self(session), script: original });
  const release = sessions.claimMove(session);
  clock.advance(15 * minute);
  await tick();
  expect(rows(pending)).toMatchObject([
    { outcome: "skipped", reason: "its check script is not approved" },
  ]);
  expect(rows(approved)).toMatchObject([{ outcome: "starting" }]);
  expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toEqual([
    { run: rows(approved)[0]!.id },
  ]);
  expect(existsSync(join(folder, "marker"))).toBe(false);
  await schedules.update({ id: approved, script: script("exit 2") });
  release();
  expect(await finished(approved)).toMatchObject({ outcome: "no-work", checkExit: 1 });
  expect(readFileSync(join(folder, "marker"), "utf8")).toBe("ran");
  expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toEqual([]);
});

test.each(["release", "restart"])(
  "a move after a positive check delivers its original report once on %s",
  async (kind) => {
    const scene = checks();
    const { sessions, schedules, create, script, db, folder, clock, agent, home, environment } =
      scene;
    const id = await create({ ...task, script: script("printf ran >> marker; printf work") });
    const { entered, hold } = holdLookup(agent, clock);
    const { run } = schedules.runNow(id);
    await entered.promise;
    await sessions.protectSource(
      folder,
      async () => true,
      async () => {
        hold.resolve();
        await vi.waitFor(() =>
          expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toEqual([
            { run: run.id },
          ]),
        );
        expect(sessions.size).toBe(0);
        await schedules.update({ id, script: script("exit 2"), prompt: "changed" });
        if (kind === "restart") await sessions.close();
      },
    );
    const active =
      kind === "restart"
        ? setup(db, clock, { home, environment, dataDir: join(home, "data") })
        : scene;
    try {
      await vi.waitFor(() => expect(active.latest(id).endedAt).not.toBeNull());
      const result = active.latest(id);
      expect(result).toMatchObject({
        id: run.id,
        outcome: "started",
        checkExit: 0,
        checkMs: 0,
        output: "work",
        outputCut: false,
      });
      expect(readFileSync(join(folder, "marker"), "utf8")).toBe("ran");
      expect(active.items(result.session!)).toMatchObject([
        {
          automaticId: id,
          text: expect.stringContaining(
            task.prompt + "\n\nThe automation's check script reported:\n```text\nwork\n```",
          ),
        },
      ]);
      expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toEqual([]);
    } finally {
      if (kind === "restart") await active.sessions.close();
    }
  },
);

test("shutdown interrupts a check that already started after a move", async () => {
  const { sessions, schedules, create, script, db, folder, clock, start } = checks();
  const session = start();
  const id = await create({ ...self(session), script: script('exec "$NODE" wait.ts') });
  writeFileSync(join(folder, "wait.ts"), waitForGo);
  const release = sessions.claimMove(session);
  schedules.runNow(id);
  release();
  await vi.waitFor(() => expect(existsSync(join(folder, "ready"))).toBe(true), { timeout: 10000 });
  await sessions.close();
  const next = setup(db, clock);
  try {
    expect(next.latest(id)).toMatchObject({ outcome: "interrupted" });
  } finally {
    await next.sessions.close();
  }
});

test("a move during check preparation holds the script before it starts", async () => {
  const { create, script, schedules, folder, sessions, finished, db, logs } = checks();
  const id = await create({ ...task, script: script("printf ran >> marker; exit 1") });
  const { run } = schedules.runNow(id);
  await sessions.protectSource(
    folder,
    async () => true,
    async () => {
      await vi.waitFor(() =>
        expect(db.prepare("SELECT run FROM worktree_move_deliveries").all()).toEqual([
          { run: run.id },
        ]),
      );
      expect(existsSync(join(folder, "marker"))).toBe(false);
    },
  );
  expect(await finished(id)).toMatchObject({ id: run.id, outcome: "no-work", checkExit: 1 });
  expect(readFileSync(join(folder, "marker"), "utf8")).toBe("ran");
  expect(logs.filter((line) => line.includes(" check exit "))).toHaveLength(1);
});

test("a held report survives at 16 KiB and rejects one extra byte on recovery", async () => {
  const { start, create, sessions, schedules, db, read, script } = checks();
  const session = start();
  const id = await create({ ...self(session), script: script("exit 0") });
  const release = sessions.claimMove(session);
  const { run } = schedules.runNow(id);
  const store = new ScheduleStore(db);
  const schedule = read(id);
  const report = { kind: "work", checkMs: 1, output: "🐋".repeat(4096), outputCut: true } as const;
  store.holdForMove(run.id, schedule, report);
  expect(store.heldForMoves()).toMatchObject([{ report }]);
  store.holdForMove(run.id, schedule, { ...report, output: report.output + "x" });
  expect(() => store.heldForMoves()).toThrow();
  schedules.delete(id);
  release();
});

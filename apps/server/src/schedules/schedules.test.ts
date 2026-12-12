import { expect, test, vi } from "vite-plus/test";
import { type ParsedParams, type PermissionMode, maxSessionQueue } from "@whaleshark/protocol";
import { Directory } from "../directory.ts";
import { Sessions } from "../sessions.ts";
import { memoryDatabase, setupHandlers } from "../test-connection.ts";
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

function setup(db = memoryDatabase(), clock = new TestClock(), maxQueued?: number) {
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
    maxQueued,
    environment: async () => ({}),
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

test("an insert error rolls the due time back", async () => {
  const { clock, db, create, schedules, read } = setup();
  const id = await create();
  clock.jump(15 * minute);
  db.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON schedule_runs BEGIN SELECT RAISE(ABORT,'full'); END",
  );
  expect(() => schedules.wake()).toThrow("full");
  expect(read(id).nextDueAt).toBe(clock.now());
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
    count === 2 ? count : undefined,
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
  const model = await create({ ...task, target: { ...fresh, model: "large" } });
  agent.listing.models = [];
  clock.jump(11 * minute);
  expect(await run(model)).toMatchObject({ outcome: "failed", reason: "model_unavailable" });
  agent.adapter.check = async () => ({ state: "missing", message: task.prompt, version: null });
  clock.jump(minute);
  expect(await run(model)).toMatchObject({ outcome: "failed", reason: "agent_unavailable" });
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

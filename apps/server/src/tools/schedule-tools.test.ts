import { Worktrees } from "../worktrees.ts";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { SessionStore } from "../session-store.ts";
import { agentClosedText, cancelledText, endCalls } from "./calls.ts";
import { encodedBytes, listed } from "./catalogue.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { scheduleTools } from "./schedule-tools.ts";
import { setup, project } from "./test-session-tools.ts";
import { tick } from "./test-secrets.ts";

const task = {
  name: "Review",
  prompt: "Private prompt",
  target: "self",
  when: { everyMinutes: 15 },
};
const fresh = { ...task, target: { new: {} } };
const daily = { times: ["07:00"], days: ["mon"], zone: "Europe/London" };
function pause() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const minute = 60_000;
const refusal = (code: string) => ({ error: expect.stringMatching(new RegExp("^" + code + ":")) });
type Created = { id: string; nextDueAt: number };
type Page = { schedules: { id: string }[]; next: number | null };
const catalogue = catalogueOf(firstTools());

test("only listing project schedules is pre-allowed and all four load on demand", () => {
  expect(scheduleTools).toHaveLength(4);
  for (const entry of scheduleTools) {
    const read = entry.name === "schedule_list";
    expect(entry).toMatchObject({
      core: false,
      needsTurn: false,
      area: "schedules",
      askFirst: !read,
    });
    expect(catalogue.preAllowed.includes(entry.name)).toBe(read);
    expect(encodedBytes(listed(entry).inputSchema)).toBeLessThanOrEqual(4096);
    expect(entry.input.safeParse({ session: "forged" }).success).toBe(false);
  }
});

test("strict nested shapes, bounded choices, Unicode lengths and offset dates", () => {
  const valid = (name: string, args: unknown) =>
    catalogue.entries.get(name)!.input.safeParse(args).success;
  const create = (change: object) => valid("schedule_create", { ...task, ...change });
  const repeat = (n: number) => "🐋".repeat(n);
  expect(create({ name: repeat(60), prompt: repeat(8000), check: repeat(16384) })).toBe(true);
  for (const change of [
    { name: "" },
    { name: "\n" },
    { name: repeat(61) },
    { prompt: " " },
    { prompt: repeat(8001) },
    { check: "" },
    { check: "\0" },
    { check: "\ud800" },
    { check: repeat(16385) },
  ])
    expect(create(change)).toBe(false);
  for (const key of [
    "project",
    "session",
    "createdBy",
    "mode",
    "modeCap",
    "sender",
    "hops",
    "script",
    "enabled",
  ])
    expect(create({ [key]: "fake" })).toBe(false);
  const choices = {
    agent: "a".repeat(64),
    model: "m".repeat(100),
    thinkingLevel: "l".repeat(32),
    worktree: true,
    baseBranch: repeat(63) + "abc",
  };
  expect(create({ target: { new: choices } })).toBe(true);
  for (const key of ["agent", "model", "thinkingLevel", "baseBranch"] as const)
    expect(create({ target: { new: { ...choices, [key]: choices[key] + "x" } } })).toBe(false);
  for (const key of ["mode", "branch", "project", "session", "createdBy"])
    expect(create({ target: { new: { [key]: "other" } } })).toBe(false);
  for (const when of [
    { everyMinutes: 14 },
    { everyMinutes: 15.5 },
    { everyMinutes: 10081 },
    { everyMinutes: 15, at: "2026-01-01T00:00:00Z" },
    ...[
      "2026-02-29T01:00:00Z",
      "2026-01-01T01:02",
      "2026-01-01T01:02:03",
      "2026-01-01T01:02:03.1234+00:00",
      "2026-01-01T01:02:03+25:00",
    ].map((at) => ({ at })),
  ])
    expect(create({ when })).toBe(false);
  expect(create({ when: { at: "2026-01-01T01:02:03.123+01:30" } })).toBe(true);
  const max = {
    times: Array.from({ length: 24 }, (_, n) => String(n).padStart(2, "0") + ":00"),
    days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    zone: "z".repeat(64),
  };
  expect(create({ when: { daily: max } })).toBe(true);
  for (const change of [
    { times: [] },
    { days: [] },
    { zone: "" },
    { times: [...max.times, "23:30"] },
    { days: [...max.days, "mon"] },
    { times: ["24:00"] },
    { days: ["saturn"] },
    { zone: "z".repeat(65) },
    { mode: "ask" },
  ])
    expect(create({ when: { daily: { ...daily, ...change } } })).toBe(false);
  for (const offset of [-1, 0.1, 101]) expect(valid("schedule_list", { offset })).toBe(false);
  expect(valid("schedule_list", { offset: 100 })).toBe(true);
  for (const name of ["schedule_delete", "schedule_run_now"]) {
    for (const id of ["a".repeat(21), "a".repeat(23), "!".repeat(22)])
      expect(valid(name, { id })).toBe(false);
    expect(valid(name, { id: "a_-".repeat(7) + "0" })).toBe(true);
  }
});

test("time and start validation reuse server rules and freeze the project's worktree choice", async () => {
  const { call, result, clock, db, sessions } = setup();
  for (const ms of [minute - 1, 366 * 86400000 + 1])
    expect(
      await call("schedule_create", {
        ...task,
        when: { at: new Date(clock.now() + ms).toISOString() },
      }),
    ).toEqual(refusal("invalid_input"));
  for (const ms of [minute, 366 * 86400000])
    expect(
      await result("schedule_create", {
        ...task,
        when: { at: new Date(clock.now() + ms).toISOString().replace("Z", "+00:00") },
      }),
    ).toMatchObject({ nextDueAt: clock.now() + ms });
  for (const change of [
    { zone: "No/Zone" },
    { times: ["07:00", "07:00"] },
    { days: ["mon", "mon"] },
    { days: ["mon", "sun"], times: ["23:50", "00:04"] },
  ])
    expect(
      await call("schedule_create", { ...task, when: { daily: { ...daily, ...change } } }),
    ).toEqual(refusal("invalid_input"));
  expect(await result("schedule_create", { ...task, when: { daily } })).toMatchObject({
    localTime: expect.stringContaining("07:00:00 (Europe/London)"),
  });
  for (const [input, code] of [
    [{ agent: "unknown" }, "unknown_agent"],
    [{ agent: "missing" }, "agent_unavailable"],
    [{ model: "unlisted" }, "model_unavailable"],
    [{ thinkingLevel: "high" }, "invalid_input"],
    [{ baseBranch: "x" }, "invalid_input"],
    [{ worktree: true, baseBranch: "bad..name" }, "invalid_input"],
  ] as const)
    expect(await call("schedule_create", { ...task, target: { new: input } })).toEqual(
      refusal(code),
    );
  db.prepare("UPDATE projects SET worktree_by_default=1,default_base=? WHERE id=?").run(
    JSON.stringify({ kind: "local", branch: "stable" }),
    project,
  );
  const { id } = await result<Created>("schedule_create", fresh);
  db.exec("UPDATE projects SET worktree_by_default=0,default_base=NULL");
  expect(sessions.schedules!.get(id).schedule.target).toEqual({
    kind: "new",
    project,
    agent: "test",
    worktree: { base: { kind: "local", branch: "stable" } },
  });
  expect(sessions.conversation().starts.size).toBe(0);
});

test("permission to see a schedule does not grant permission to run or delete it", async () => {
  const { caller, call, result, start, sessions } = setup();
  const other = start();
  const foreign = sessions.start({ project: "other", agent: "test" }).session.id;
  const own = await result<Created>("schedule_create", task);
  const hidden = await result<Created>("schedule_create", task, foreign);
  const { name, prompt, trigger, target, enabled } = sessions.schedules!.get(own.id).schedule;
  const person = await sessions.schedules!.create({ name, prompt, trigger, target, enabled });
  for (const name of ["schedule_delete", "schedule_run_now"]) {
    for (const id of [own.id, person.schedule.id])
      expect(await call(name, { id }, other)).toEqual(refusal("not_allowed"));
    expect(await call(name, { id: hidden.id }, other)).toEqual(
      await call(name, { id: "x".repeat(22) }, other),
    );
    expect(await call(name, { id: hidden.id }, other)).toEqual(refusal("not_found"));
  }
  await sessions.archive({ session: caller, archived: true });
  expect((await result<Page>("schedule_list", {}, other)).schedules).toContainEqual(
    expect.objectContaining({ id: own.id, enabled: false, madeByThisSession: false }),
  );
});

test("pages filter first, include every visible id once and never show the definition or report", async () => {
  const { sessions, result, caller } = setup();
  const ids: string[] = [];
  for (let n = 0; n < 100; n++) {
    const hidden = n % 9 === 0;
    const { schedule } = await sessions.schedules!.create({
      name: '"\\🐋'.repeat(20),
      prompt: "private",
      script: "private",
      enabled: false,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: hidden
        ? { kind: "new", project: "other", agent: "test" }
        : { kind: "self", session: caller },
    });
    if (!hidden) ids.push(schedule.id);
  }
  const seen: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: Page = await result<Page>("schedule_list", { offset });
    expect(page.schedules.length).toBeGreaterThan(0);
    expect(page.schedules.length).toBeLessThanOrEqual(25);
    expect(JSON.stringify(page)).not.toMatch(/private|sha256|script|prompt|reason|output/);
    seen.push(...page.schedules.map((row) => row.id));
    offset = page.next;
    if (offset !== null) expect(offset).toBe(seen.length);
  }
  expect(seen).toEqual(ids.sort());
  expect(await result("schedule_list", { offset: 100 })).toEqual({ schedules: [], next: null });
});

test("simultaneous schedule saves compete for the fifth place, then the twentieth agent place", async () => {
  const h = setup();
  for (let i = 0; i < 4; i++) {
    const caller = i === 0 ? h.caller : h.start();
    for (let j = 0; j < 4; j++) await h.result("schedule_create", task, caller);
    const results = await Promise.all([
      h.call("schedule_create", fresh, caller),
      h.call("schedule_create", fresh, caller),
    ]);
    expect(results.filter((r) => "text" in r)).toHaveLength(1);
    expect(results).toContainEqual({
      error: expect.stringMatching(
        i === 3
          ? /^limit_reached: .*20 schedules.*delete/i
          : /^limit_reached: .*5 schedules.*delete/i,
      ),
    });
  }
  expect(await h.call("schedule_create", task, h.start())).toEqual({
    error: expect.stringMatching(/^limit_reached: .*20 schedules/),
  });
  expect(h.logs.at(-1)).toContain("20 schedules");
});

test("a subagent cannot save and a fourth launcher can only continue itself", async () => {
  const h = setup();
  const child = await h.result<{ session: { id: string } }>("subagent_start", { text: "go" });
  expect(await h.call("schedule_create", task, child.session.id)).toEqual(refusal("not_allowed"));
  let caller = h.caller;
  for (let i = 0; i < 4; i++) caller = (await h.launch({}, caller)).session.id;
  expect(await h.call("schedule_create", fresh, caller)).toEqual(refusal("limit_reached"));
  await h.result("schedule_create", task, caller);
});

test("a check stays unapproved even in full access and is skipped until approved by a person", async () => {
  const { sessions, caller, result, call, clock } = setup({ mode: "full-access" });
  const created = await result<Created & { note: string }>("schedule_create", {
    ...task,
    check: "exit 1",
  });
  const { id } = created;
  expect(created.note).toBe("Its check script runs only after the user approves it in Schedules.");
  const schedules = sessions.schedules!;
  expect(schedules.get(id).schedule.check).toMatchObject({ script: "exit 1", approved: false });
  expect(sessions.fetch({ session: caller }).items).toMatchObject([
    { kind: "notice", text: expect.stringContaining("approval") },
    { kind: "notice", text: expect.stringContaining("Set") },
  ]);
  expect(await call("schedule_run_now", { id })).toEqual(refusal("not_allowed"));
  clock.advance(15 * minute);
  expect(schedules.runs({ id }).runs).toMatchObject([{ outcome: "skipped" }]);
  expect(await result("schedule_list", {})).toMatchObject({
    schedules: [{ id, lastRun: { at: clock.now(), outcome: "skipped" } }],
  });
});

test("manual schedule claims are atomic across calls and restart, without advancing timed work", async () => {
  const h = setup();
  const { id, nextDueAt } = await h.result<Created>("schedule_create", task);
  const results = await Promise.all([
    h.call("schedule_run_now", { id }),
    h.call("schedule_run_now", { id }),
  ]);
  expect(results).toContainEqual(refusal("busy"));
  expect(h.sessions.schedules!.runs({ id }).runs).toHaveLength(1);
  expect(h.sessions.schedules!.get(id).schedule.nextDueAt).toBe(nextDueAt);
  await h.sessions.close();
  const after = setup({ db: h.db });
  after.clock.advance(minute - 1);
  expect(await after.call("schedule_run_now", { id }, h.caller)).toEqual(refusal("busy"));
  after.clock.advance(1);
  await after.result("schedule_run_now", { id }, h.caller);
  after.clock.advance(14 * minute);
  await tick();
  await after.result("schedule_run_now", { id }, h.caller);
  const schedules = after.sessions.schedules!;
  expect(schedules.runs({ id }).runs.map((row) => row.manual)).toEqual([true, false, true, true]);
  expect(schedules.get(id).schedule.nextDueAt).toBe(nextDueAt + 15 * minute);
  await schedules.update({ id, enabled: false });
  after.clock.advance(minute);
  await after.result("schedule_run_now", { id }, h.caller);
  expect(schedules.get(id).schedule.nextDueAt).toBeNull();
});

test("an accepted schedule run outlives the grant and stays busy throughout an agent check", async () => {
  const h = setup({ mode: "ask" });
  const { id } = await h.result<Created>("schedule_create", fresh);
  const wait = pause();
  await h.sessions.schedules!.update({ id, enabled: false });
  const check = pause();
  h.agent.adapter.check = async () => {
    check.resolve();
    await wait.promise;
    return { state: "ready", version: "1", message: "ok" };
  };
  h.clock.advance(10 * minute);
  await h.result("schedule_run_now", { id });
  await check.promise;
  const grant = h.grant(h.caller);
  h.tokens.remove(grant);
  endCalls(grant, agentClosedText);
  h.clock.jump(minute);
  expect(await h.call("schedule_run_now", { id })).toEqual(refusal("busy"));
  wait.resolve();
  await tick();
  const run = h.sessions.schedules!.runs({ id }).runs[0]!;
  expect(run.outcome).toBe("started");
  expect(h.data(run.session!)).toMatchObject({ startedBy: h.caller, mode: "ask", schedule: id });
  expect(h.sessions.fetch({ session: run.session! }).items[0]).toMatchObject({
    automatic: "schedule",
    automaticId: id,
    from: { session: h.caller },
  });
});

test.each(["cancel", "revoke", "secret"])(
  "schedule save rechecks %s during model lookup",
  async (action) => {
    const h = setup();
    const wait = pause();
    h.agent.listing.hold = wait.promise;
    const controller = new AbortController();
    const value = "temporary-private-value";
    const pending = h.call(
      "schedule_create",
      { ...task, check: value, target: { new: { model: "large" } } },
      h.caller,
      controller.signal,
    );
    await tick();
    expect(h.agent.listings).toHaveLength(1);
    if (action === "cancel") controller.abort();
    else if (action === "revoke") endCalls(h.grant(h.caller), agentClosedText);
    else await give(h, value);
    wait.resolve();
    expect(await pending).toEqual(
      action === "secret"
        ? refusal("invalid_input")
        : { error: action === "cancel" ? cancelledText : agentClosedText },
    );
    await tick();
    expect(h.sessions.schedules!.visible(project)).toEqual([]);
    expect(h.logs.filter((line) => line.includes("schedule_create"))).toHaveLength(1);
    expect(h.logs.join("")).not.toContain(value);
  },
);

async function give(h: ReturnType<typeof setup>, value: string) {
  const session = h.caller;
  h.sessions.send({ session, text: "begin" });
  await tick();
  const pending = h.sessions.askForSecret(
    session,
    { label: "Example", reason: null },
    new AbortController().signal,
  );
  h.sessions.answer({
    session,
    request: h.data(session).request!.id,
    answer: { kind: "secret", value },
  });
  await pending;
}

test("schedule free text is scrubbed before storage, display and sizing and choices are refused", async () => {
  const h = setup();
  const value = "fakeprivate";
  await give(h, value);
  const { id } = await h.result<Created>("schedule_create", {
    ...task,
    name: value,
    prompt: value,
  });
  expect(h.sessions.schedules!.get(id).schedule).toMatchObject({
    name: "[secret]",
    prompt: "[secret]",
  });
  for (const change of [
    { check: value },
    { target: { new: { agent: value } } },
    { target: { new: { model: value } } },
    { target: { new: { baseBranch: value, worktree: true } } },
  ])
    expect(await h.call("schedule_create", { ...task, ...change })).toEqual(
      refusal("invalid_input"),
    );
  await h.sessions.schedules!.update({ id, name: value });
  expect(await h.result("schedule_list", {})).toMatchObject({ schedules: [{ name: "[secret]" }] });
  await h.result("schedule_delete", { id });
  expect(JSON.stringify([h.sessions.fetch({ session: h.caller }), h.logs])).not.toContain(value);
});

test("the tenth start can come from a schedule, failed attempts count and self sends cost nothing", async () => {
  const h = setup();
  const schedules = h.sessions.schedules!;
  const { id } = await h.result<Created>("schedule_create", fresh);
  const self = await h.result<Created>("schedule_create", task);
  for (let i = 0; i < 9; i++)
    expect(await h.call("session_start", { text: "go", agent: "missing" })).toEqual(
      refusal("agent_unavailable"),
    );
  schedules.runNow(self.id);
  schedules.runNow(id);
  await tick();
  expect(schedules.runs({ id }).runs[0]?.outcome).toBe("started");
  expect(h.sessions.conversation().starts.get(h.caller)).toHaveLength(10);
  schedules.runNow(id);
  await tick();
  expect(schedules.runs({ id }).runs[0]).toMatchObject({
    outcome: "failed",
    reason: "limit_reached",
  });
  h.clock.jump(3600000);
  schedules.runNow(id);
  await tick();
  expect(schedules.runs({ id }).runs[0]?.outcome).toBe("started");
});

test("scheduled self keeps hop eight through queueing, deletion and restart and cannot send nine", async () => {
  const h = setup();
  let from = h.caller;
  for (let n = 1; n <= 7; n++) {
    const session = h.sessions.start({ agent: "test", project, mode: "accept-edits" }).session.id;
    await h.result("session_send", { session, text: "next" }, from);
    from = session;
  }
  const { id } = await h.result<Created>("schedule_create", fresh, from);
  h.sessions.schedules!.runNow(id);
  await tick();
  const session = h.sessions.schedules!.runs({ id }).runs[0]!.session!;
  const self = await h.result<Created>("schedule_create", task, session);
  await h.result("schedule_run_now", { id: self.id }, session);
  await h.result("schedule_delete", { id: self.id }, session);
  const store = new SessionStore(h.db);
  expect(store.queue(session)).toMatchObject([
    { schedule: self.id, origin: { session, ceiling: "accept-edits", hops: 8 } },
  ]);
  await h.sessions.close();
  const after = setup({ db: h.db });
  after.sessions.send({ session, text: "resume" });
  await tick();
  after.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(after.sessions.fetch({ session }).items).toContainEqual(
    expect.objectContaining({ automaticId: self.id, from: { session } }),
  );
  const ninth = await after.result<Created>("schedule_create", fresh, session);
  after.sessions.schedules!.runNow(ninth.id);
  await tick();
  expect(after.sessions.schedules!.runs({ id: ninth.id }).runs[0]).toMatchObject({
    session: null,
    outcome: "failed",
    reason: "limit_reached",
  });
});

test("only the agent's own scheduled queue entry can be removed", async () => {
  const h = setup();
  const session = h.caller;
  h.sessions.send({ session, text: "working" });
  const { id } = await h.result<Created>("schedule_create", task);
  const schedules = h.sessions.schedules!;
  const { schedule } = await schedules.create({
    name: "Personal",
    prompt: "person",
    enabled: false,
    target: { kind: "self", session },
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
  });
  schedules.runNow(schedule.id);
  schedules.runNow(id);
  const entries = h.sessions.queue({ session }).entries;
  expect(entries[0]).not.toHaveProperty("from");
  expect(entries[1]).toMatchObject({ from: { session } });
  expect(JSON.stringify(entries)).not.toMatch(/hops|ceiling/);
  expect(await h.call("session_unqueue", { session, entry: entries[0]!.id })).toEqual(
    refusal("not_allowed"),
  );
  expect(await h.result("session_unqueue", { session, entry: entries[1]!.id })).toEqual({});
  expect(new SessionStore(h.db).queue(session)).toMatchObject([{ schedule: schedule.id }]);
});

test.each(["mode", "base"])(
  "a scheduled worktree rechecks the creator's %s after waiting",
  async (change) => {
    let mark = "";
    const h = setup({ mode: "full-access", worktreeMark: () => mark });
    const baseBranch = "examplebranch";
    const { id } = await h.result<Created>("schedule_create", {
      ...task,
      target: { new: { worktree: true, baseBranch } },
    });
    const entered = pause();
    const wait = pause();
    const create = vi
      .spyOn(Worktrees.prototype, "create")
      .mockImplementation(async ({ id, planned }) => {
        mark = id;
        const plan = {
          id,
          branch: "topic",
          repository: "/repo",
          folder: "/tree",
          sessionFolder: "/tree",
          commit: "head",
        };
        await planned!(plan);
        entered.resolve();
        await wait.promise;
        return { ...plan, copy: { files: 0, bytes: 0, skipped: [], skippedCount: 0, limit: null } };
      });
    const rollback = vi.spyOn(Worktrees.prototype, "rollBack").mockResolvedValue(undefined);
    onTestFinished(() => {
      create.mockRestore();
      rollback.mockRestore();
    });
    await h.result("schedule_run_now", { id });
    await entered.promise;
    if (change === "mode") await h.sessions.setMode({ session: h.caller, mode: "ask" });
    else await give(h, baseBranch);
    wait.resolve();
    await tick();
    const run = h.sessions.schedules!.runs({ id }).runs[0]!;
    if (change === "mode") {
      expect(run.reason).toBeNull();
      expect(run.outcome).toBe("started");
      expect(h.data(run.session!).mode).toBe("ask");
    } else {
      expect(run).toMatchObject({ outcome: "failed", session: null });
      expect(rollback).toHaveBeenCalledOnce();
    }
    expect(h.sessions.conversation().starts.get(h.caller)).toHaveLength(1);
  },
);

test("a queued self continuation keeps a higher hop count reached before drain", async () => {
  const h = setup();
  const session = h.caller;
  h.sessions.send({ session, text: "begin" });
  await tick();
  const { id } = await h.result<Created>("schedule_create", task);
  await h.result("schedule_run_now", { id });
  const other = h.sessions.start({ project, agent: "test", mode: "accept-edits" }).session.id;
  await h.result("session_send", { session, text: "steer", delivery: "steer" }, other);
  h.agent.report({ type: "message-taken", key: h.agent.last().steers[0]!.key });
  expect(h.sessions.conversation().checkMessage(session, { mode: "ask" }).hops).toBe(2);
  h.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(h.sessions.fetch({ session }).items).toContainEqual(
    expect.objectContaining({ automaticId: id }),
  );
  expect(h.sessions.conversation().checkMessage(session, { mode: "ask" }).hops).toBe(2);
});

test("a timed start counts a failed attempt and still attributes the next launch to its creator after edits", async () => {
  const h = setup({ mode: "ask" });
  const { id } = await h.result<Created>("schedule_create", fresh);
  const schedules = h.sessions.schedules!;
  await schedules.update({
    id,
    prompt: "edited",
    target: { kind: "new", project, agent: "high", mode: "full-access" },
  });
  h.clock.advance(15 * minute);
  await tick();
  expect(schedules.runs({ id }).runs[0]).toMatchObject({
    manual: false,
    session: null,
    outcome: "failed",
  });
  expect(h.sessions.conversation().starts.get(h.caller)).toHaveLength(1);
  await h.sessions.setMode({ session: h.caller, mode: "full-access" });
  await schedules.update({
    id,
    target: { kind: "new", project, agent: "test", mode: "full-access" },
  });
  h.clock.advance(15 * minute);
  await tick();
  const run = schedules.runs({ id }).runs[0]!;
  expect(run.outcome).toBe("started");
  expect(h.data(run.session!)).toMatchObject({ startedBy: h.caller, mode: "ask", schedule: id });
  expect(h.sessions.fetch({ session: run.session! }).items[0]).toMatchObject({
    text: "edited",
    automatic: "schedule",
    automaticId: id,
    from: { session: h.caller },
  });
  expect(h.sessions.conversation().starts.get(h.caller)).toHaveLength(2);
});

test("a secret given during lookup is removed from the final schedule definition and notices", async () => {
  const h = setup();
  const wait = pause();
  h.agent.listing.hold = wait.promise;
  const value = "privateexample";
  const pending = h.result<Created>("schedule_create", {
    ...task,
    name: value,
    prompt: value,
    target: { new: { model: "large" } },
  });
  await tick();
  expect(h.agent.listings).toHaveLength(1);
  await give(h, value);
  wait.resolve();
  const { id } = await pending;
  expect(h.sessions.schedules!.get(id).schedule).toMatchObject({
    name: "[secret]",
    prompt: "[secret]",
  });
  expect(
    JSON.stringify([
      h.db.prepare("SELECT * FROM schedules").all(),
      h.sessions.fetch({ session: h.caller }),
      h.logs,
    ]),
  ).not.toContain(value);
});

import { maxEntityIdLength } from "@whaleshark/protocol";
import { sender } from "../sessions.ts";
import { MethodError } from "../method-error.ts";
import {
  addParts,
  begin as beginProject,
  launchPart,
  settle,
  setup as projectSetup,
} from "../missions/test-missions.ts";
import { Worktrees } from "../worktrees.ts";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { SessionStore } from "../session-store.ts";
import { agentClosedText, cancelledText, endCalls } from "./calls.ts";
import { encodedBytes, listed } from "./catalogue.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { scheduleTools } from "./schedule-tools.ts";
import { setup as sessionSetup, project } from "./test-session-tools.ts";
import { tick } from "./test-secrets.ts";

const setup = (options: Parameters<typeof sessionSetup>[0] = {}) =>
  sessionSetup({ mode: "full-access", ...options });
type Harness = ReturnType<typeof setup>;

async function begin(h: Harness, session = h.caller) {
  h.sessions.send({ session, text: "begin" });
  await tick();
}

function openQuestion(h: Harness, session = h.caller) {
  const items = h.sessions.fetch({ session }).items;
  const item = items.findLast((item) => item.kind === "request" && item.outcome === "open");
  if (item?.kind !== "request" || item.details.kind !== "approval") return undefined;
  const { subject } = item.details;
  if (subject.kind !== "tool") throw new Error("Not a tool");
  return { request: item.request, details: item.details, name: subject.name, text: subject.input! };
}

async function answered<T>(h: Harness, pending: Promise<T>, choice: "allow" | "deny" = "allow") {
  await tick();
  const { request, ...question } = openQuestion(h)!;
  h.sessions.answer({
    session: h.caller,
    request,
    answer: { kind: "approval", choice },
  });
  return { question, result: await pending };
}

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

test("only listing project schedules is pre-allowed and all five load on demand", () => {
  expect(scheduleTools).toHaveLength(5);
  for (const entry of scheduleTools) {
    const read = entry.name === "schedule_list";
    expect(entry).toMatchObject({
      core: false,
      needsTurn: false,
      area: "schedules",
      askFirst: !read,
    });
    expect(catalogue.preAllowed.includes(entry.name)).toBe(read);
    expect(catalogue.asksPerson.includes(entry.name)).toBe(!read);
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
    { check: "echo safe\rrm -r work" },
    { check: "\u001b[8mhidden" },
    { check: "\ud800" },
    { check: repeat(16385) },
    { target: { new: { folder: "" } } },
    { target: { new: { folder: "f".repeat(maxEntityIdLength + 1) } } },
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
    expect(
      h.logs
        .filter((line) => line.includes("schedule_create") && line.includes("limit_reached"))
        .at(-1),
    ).toMatch(i === 3 ? /20 automations/ : /5 automations/);
    expect(results.filter((r) => "text" in r)).toHaveLength(1);
    expect(results).toContainEqual({
      error: expect.stringMatching(
        i === 3
          ? /^limit_reached: .*20 automations.*delete/i
          : /^limit_reached: .*5 automations.*delete/i,
      ),
    });
  }
  expect(await h.call("schedule_create", task, h.start())).toEqual({
    error: expect.stringMatching(/^limit_reached: .*20 automations/),
  });
  expect(h.logs.at(-1)).toContain("20 automations");
});

test("a subagent cannot save and a fourth launcher can only continue itself", async () => {
  const h = setup();
  const child = await h.result<{ session: { id: string } }>("subagent_start", { text: "go" });
  expect(await h.call("schedule_create", task, child.session.id)).toEqual(refusal("not_allowed"));
  let caller = h.caller;
  for (let i = 0; i < 4; i++) caller = (await h.launch({}, caller)).session.id;
  expect(await h.call("schedule_create", fresh, caller)).toEqual(refusal("limit_reached"));
  expect(h.logs.at(-1)).toMatch(/limit_reached.*4 levels/);
  await h.result("schedule_create", task, caller);
});

const script =
  "# only on Mondays\nset -e\n[ -f work ] || exit 1\ncat work\n" + "# end\n".repeat(2500);
const scripted = { ...task, name: "Watch work", check: script };

test.each(["ask", "accept-edits", "auto"] as const)(
  "in %s the person sees the whole script and when it runs, and a refusal makes nothing",
  async (mode) => {
    const h = setup({ mode });
    await begin(h);
    const refused = await answered(h, h.call("schedule_create", scripted), "deny");
    expect(refused.question).toMatchObject({
      name: "schedule_create",
      details: { title: "Make the automation “Watch work”?" },
    });
    expect(refused.question.text).toContain("When: every 15 minutes, next ");
    expect(refused.question.text).toContain("Where: this session");
    expect(refused.question.text).toContain(":\n" + script + "\n");
    expect(refused.question.text).toContain("Private prompt");
    expect(refused.result).toEqual({ error: "not_allowed: The person did not allow this" });
    expect(h.sessions.schedules!.visible(project)).toEqual([]);

    const { result } = await answered(h, h.result<Created>("schedule_create", scripted));
    expect(h.sessions.schedules!.get(result.id).schedule).toMatchObject({
      enabled: true,
      check: { script, approved: true },
    });
  },
);

test("the question, the notice and the list name the agent of a new session as people know it", async () => {
  const h = setup({ mode: "ask" });
  await begin(h);
  Object.assign(h.agent.adapter, { name: "Known Agent" });
  const { question } = await answered(h, h.call("schedule_create", fresh));
  const where = "a new Known Agent session in this project";
  expect(question.text).toContain(`Where: ${where}`);
  const notices = h.sessions.fetch({ session: h.caller }).items.filter((i) => i.kind === "notice");
  expect(JSON.stringify(notices)).toContain(`every 15 minutes, ${where}.`);
  expect(await h.result("schedule_list", {})).toMatchObject({ schedules: [{ target: where }] });
});

test("in full access a script runs from the start, without a question", async () => {
  const h = setup();
  const created = await h.result<Created>("schedule_create", { ...task, check: "exit 1" });
  expect(created).toEqual({ id: created.id, nextDueAt: created.nextDueAt });
  h.clock.advance(15 * minute);
  expect(h.sessions.schedules!.runs({ id: created.id }).runs).toMatchObject([
    { outcome: "starting" },
  ]);
  expect(h.sessions.fetch({ session: h.caller }).items.map((item) => item.kind)).toEqual([
    "notice",
  ]);
});

test("without a script only the modes that ask ask, and auto leaves it to the agent", async () => {
  for (const mode of ["ask", "accept-edits"] as const) {
    const h = setup({ mode });
    await begin(h);
    const { question } = await answered(h, h.result("schedule_create", task));
    expect(question.text).not.toContain("Script");
    expect(question.details.reason).toBeNull();
  }
  const h = setup({ mode: "auto" });
  await h.result("schedule_create", task);
  expect(openQuestion(h)).toBeUndefined();
});

test("nothing is made when nobody can be asked", async () => {
  const h = setup({ mode: "ask" });
  expect(await h.call("schedule_create", scripted)).toEqual(refusal("session_busy"));
  await begin(h);
  const controller = new AbortController();
  const pending = h.call("schedule_create", scripted, h.caller, controller.signal);
  await tick();
  expect(openQuestion(h)).toBeDefined();
  controller.abort();
  expect(await pending).toEqual({ error: cancelledText });
  await tick();
  expect(openQuestion(h)).toBeUndefined();
  expect(h.sessions.schedules!.visible(project)).toEqual([]);
});

test("a secret given while the question is open keeps the script from being saved", async () => {
  const h = setup({ mode: "ask" });
  await begin(h);
  const value = "temporary-private-value";
  const pending = h.call("schedule_create", { ...task, check: "echo " + value });
  await tick();
  const { request } = openQuestion(h)!;
  const asked = h.sessions.askForSecret(
    h.caller,
    { label: "Example", reason: null },
    new AbortController().signal,
  );
  const secret = h.sessions
    .fetch({ session: h.caller })
    .items.find((item) => item.kind === "request" && item.details.kind === "secret");
  if (secret?.kind !== "request") throw new Error("No secret request");
  h.sessions.answer({
    session: h.caller,
    request: secret.request,
    answer: { kind: "secret", value },
  });
  await asked;
  h.sessions.answer({
    session: h.caller,
    request,
    answer: { kind: "approval", choice: "allow" },
  });
  expect(await pending).toEqual(refusal("invalid_input"));
  expect(h.sessions.schedules!.visible(project)).toEqual([]);
});

test("a change keeps the history, and sets only what was given", async () => {
  const h = setup();
  const { id } = await h.result<Created>("schedule_create", task);
  await h.result("schedule_run_now", { id });
  await tick();
  const schedules = h.sessions.schedules!;
  const before = schedules.get(id).schedule;
  const moved = await h.result<object>("schedule_update", {
    id,
    when: { daily: { times: ["09:00"], days: ["mon"], zone: "Europe/London" } },
  });
  const after = schedules.get(id).schedule;
  expect(moved).toEqual({
    id,
    enabled: true,
    nextDueAt: after.nextDueAt,
    localTime: expect.stringMatching(/09:00:00 \(Europe\/London\)$/),
  });
  expect(after).toMatchObject({ name: before.name, prompt: before.prompt, check: null });
  expect(schedules.runs({ id }).runs).toHaveLength(1);

  await h.result("schedule_update", { id, name: "New", prompt: "Other", check: "exit 1" });
  expect(schedules.get(id).schedule).toMatchObject({
    name: "New",
    prompt: "Other",
    check: { script: "exit 1" },
    trigger: after.trigger,
  });
  expect(await h.result("schedule_update", { id, check: null, enabled: false })).toEqual({
    id,
    enabled: false,
    nextDueAt: null,
  });
  expect(schedules.get(id).schedule).toMatchObject({ check: null, enabled: false });
  expect(h.sessions.fetch({ session: h.caller }).items).toContainEqual(
    expect.objectContaining({ text: expect.stringContaining("Turned off the automation") }),
  );
});

test("a change is refused for another's automation, an empty change and bad values", async () => {
  const h = setup();
  const { id } = await h.result<Created>("schedule_create", task);
  expect(await h.call("schedule_update", { id, enabled: false }, h.start())).toEqual(
    refusal("not_allowed"),
  );
  for (const change of [{}, { when: { everyMinutes: 1 } }, { check: "" }, { target: "self" }])
    expect(await h.call("schedule_update", { id, ...change })).toHaveProperty("error");
  expect(await h.call("schedule_update", { id: "x".repeat(22), enabled: true })).toEqual(
    refusal("not_found"),
  );
});

test("in auto a changed script, a new time for a script and turning one on ask, the rest does not", async () => {
  const h = setup({ mode: "auto" });
  await begin(h);
  const create = answered(h, h.result<Created>("schedule_create", { ...task, check: "exit 1" }));
  const { id } = (await create).result;
  await h.result("schedule_update", { id, name: "Other" });
  await h.result("schedule_update", { id, enabled: false });
  for (const change of [
    { enabled: true },
    { when: { everyMinutes: 60 } },
    { check: "exit 2" },
  ] as const) {
    const { question } = await answered(h, h.result("schedule_update", { id, ...change }));
    expect(question.details.title).toBe("Change the automation “Other”?");
    expect(question.text).toContain("Script that runs first, on this computer:\nexit ");
  }
  const { question } = await answered(h, h.result("schedule_run_now", { id }));
  expect(question.text).toContain("exit 2");
});

test("a change that a person made while the question was open wins", async () => {
  const h = setup({ mode: "ask" });
  await begin(h);
  const { id } = (await answered(h, h.result<Created>("schedule_create", task))).result;
  const schedules = h.sessions.schedules!;
  const pending = h.call("schedule_update", { id, name: "Theirs" });
  await tick();
  expect(openQuestion(h)?.text).toContain("New name: Theirs");
  await schedules.update({ id, prompt: "Edited by hand" });
  expect((await answered(h, pending)).result).toEqual(refusal("conflict"));
  expect(schedules.get(id).schedule).toMatchObject({ name: "Review", prompt: "Edited by hand" });
});

test("in a mode that asks, deleting and running now ask as well", async () => {
  const h = setup({ mode: "accept-edits" });
  await begin(h);
  const { id } = (await answered(h, h.result<Created>("schedule_create", task))).result;
  const run = await answered(h, h.call("schedule_run_now", { id }), "deny");
  expect(run.question.details.title).toBe("Run the automation “Review” now?");
  expect(run.result).toEqual(refusal("not_allowed"));
  expect(h.sessions.schedules!.runs({ id }).runs).toEqual([]);
  const { question } = await answered(h, h.result("schedule_delete", { id }));
  expect(question.details.title).toBe("Delete the automation “Review”?");
  expect(h.sessions.schedules!.visible(project)).toEqual([]);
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
  await begin(h);
  const { id } = (await answered(h, h.result<Created>("schedule_create", fresh))).result;
  const wait = pause();
  await h.sessions.schedules!.update({ id, enabled: false });
  const check = pause();
  h.agent.adapter.check = async () => {
    check.resolve();
    await wait.promise;
    return { state: "ready", version: "1", message: "ok" };
  };
  h.clock.advance(10 * minute);
  await answered(h, h.result("schedule_run_now", { id }));
  await check.promise;
  const grant = h.grant(h.caller);
  h.tokens.remove(grant);
  endCalls(grant, agentClosedText);
  h.clock.jump(minute);
  expect((await answered(h, h.call("schedule_run_now", { id }))).result).toEqual(refusal("busy"));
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
  expect(h.logs.filter((line) => line.startsWith("Schedule " + id + " failed"))).toEqual([
    expect.stringMatching(/limit_reached.*10 sessions.*hour/),
  ]);
  h.clock.jump(3600000);
  schedules.runNow(id);
  await tick();
  expect(schedules.runs({ id }).runs[0]?.outcome).toBe("started");
});

async function scheduledEighthHop() {
  const h = setup();
  let from = h.caller;
  for (let n = 1; n <= 7; n++) {
    const session = h.sessions.start({ agent: "test", project, mode: "full-access" }).session.id;
    await h.result("session_send", { session, text: "next" }, from);
    from = session;
  }
  const { id } = await h.result<Created>("schedule_create", fresh, from);
  h.sessions.schedules!.runNow(id);
  await tick();
  const session = h.sessions.schedules!.runs({ id }).runs[0]!.session!;
  return { h, session };
}

test("scheduled self keeps hop eight through queueing, deletion and restart and cannot send nine", async () => {
  const { h, session } = await scheduledEighthHop();
  const self = await h.result<Created>("schedule_create", task, session);
  await h.result("schedule_run_now", { id: self.id }, session);
  await h.result("schedule_delete", { id: self.id }, session);
  const store = new SessionStore(h.db);
  expect(store.queue(session)).toMatchObject([
    { schedule: self.id, origin: { session, ceiling: "full-access", hops: 8 } },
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
  expect(after.logs.filter((line) => line.startsWith("Schedule " + ninth.id + " failed"))).toEqual([
    expect.stringMatching(/limit_reached.*8 messages/),
  ]);
  expect(after.sessions.schedules!.runs({ id: ninth.id }).runs[0]).toMatchObject({
    session: null,
    outcome: "failed",
    reason: "limit_reached",
  });
});

test("a ninth hop is refused before worktree preparation", async () => {
  const { h, session } = await scheduledEighthHop();
  const prepare = vi
    .spyOn(Worktrees.prototype, "create")
    .mockRejectedValue(new MethodError("git_failed", "Unexpected worktree"));
  onTestFinished(() => {
    prepare.mockRestore();
  });
  const ninth = await h.result<Created>(
    "schedule_create",
    { ...task, target: { new: { worktree: true } } },
    session,
  );
  h.sessions.schedules!.runNow(ninth.id);
  await tick();
  expect(prepare).not.toHaveBeenCalled();
  expect(h.sessions.schedules!.runs({ id: ninth.id }).runs).toMatchObject([
    { session: null, outcome: "failed", reason: "limit_reached" },
  ]);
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
        await planned!(plan, "1/2");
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
  const other = h.sessions.start({ project, agent: "test", mode: "full-access" }).session.id;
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
  await begin(h);
  const { id } = (await answered(h, h.result<Created>("schedule_create", fresh))).result;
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

test("schedule refusal logs give the time limits once and omit input", async () => {
  const h = setup();
  const { id } = await h.result<Created>("schedule_create", task);
  await h.result("schedule_run_now", { id });
  h.clock.advance(minute - 1);
  const early = new Date(h.clock.now() + minute - 1).toISOString();
  const before = h.logs.length;
  expect(await h.call("schedule_run_now", { id })).toEqual(refusal("busy"));
  expect(await h.call("schedule_create", { ...task, when: { at: early } })).toEqual(
    refusal("invalid_input"),
  );
  expect(
    await h.call("schedule_create", {
      ...task,
      when: { daily: { ...daily, days: ["sun", "mon"], times: ["23:50", "00:04"] } },
    }),
  ).toEqual(refusal("invalid_input"));
  const calls = h.logs.slice(before).filter((line) => line.startsWith("Tool call"));
  expect(calls).toHaveLength(3);
  for (const value of [id, early, task.name, task.prompt, "23:50", "00:04", daily.zone])
    expect(calls.join("")).not.toContain(value);
  expect.soft(calls[0]).toMatch(/busy.*60 seconds/);
  expect.soft(calls[1]).toMatch(/invalid_params.*60 seconds.*366 days/);
  expect.soft(calls[2]).toMatch(/invalid_params.*15 minutes/);
});

test("schedule capacity refusals log the machine and reserved session limits", async () => {
  const h = setup();
  const releases = Array.from({ length: 1999 }, () => h.sessions.reserve());
  expect(await h.call("schedule_create", fresh)).toEqual(refusal("too_many_sessions"));
  expect(h.logs.at(-1)).toMatch(/too_many_sessions.*2,000 sessions/);
  for (const release of releases) release();
  for (let i = 0; i < 100; i++)
    await h.sessions.schedules!.create({
      name: "Personal",
      prompt: "private",
      enabled: false,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "self", session: h.caller },
    });
  expect(await h.call("schedule_create", task)).toEqual(refusal("limit_reached"));
  expect(h.logs.at(-1)).toMatch(/limit_reached.*100 automations/);
});

const internalSchedule = {
  name: task.name,
  prompt: task.prompt,
  enabled: true,
  trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
  target: { kind: "new", project, agent: "test" },
} as const;

test("an internal subagent cannot create a new-session schedule", async () => {
  const h = setup();
  const child = await h.result<{ session: { id: string } }>("subagent_start", { text: "go" });
  const schedules = h.sessions.schedules!;
  await expect(
    schedules.create(internalSchedule, { kind: "agent", session: child.session.id }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect(schedules.visible(project)).toEqual([]);
});

test("cancellation after start validation prevents the schedule save", async () => {
  const h = setup();
  const controller = new AbortController();
  const schedules = h.sessions.schedules!;
  await expect(
    schedules.create(
      internalSchedule,
      { kind: "agent", session: h.caller },
      {
        [sender]: {
          session: h.caller,
          signal: controller.signal,
          check: () => queueMicrotask(() => controller.abort()),
        },
      },
    ),
  ).rejects.toMatchObject({ code: "cancelled" });
  expect(schedules.visible(project)).toEqual([]);
});

test("delivery checks the creator's project again before starting", async () => {
  const h = setup();
  const { id } = await h.result<Created>("schedule_create", fresh);
  h.db.prepare("UPDATE sessions SET project_id='other' WHERE id=?").run(h.caller);
  h.sessions.schedules!.runNow(id);
  await tick();
  expect(h.sessions.schedules!.runs({ id }).runs[0]).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "invalid_params",
  });
  expect(h.sessions.size).toBe(1);
});

test("a move retry charges the scheduled start only once", async () => {
  const h = setup();
  const { id } = await h.result<Created>("schedule_create", fresh);
  const schedules = h.sessions.schedules!;
  schedules.runNow(id);
  await h.sessions.protectSource(
    "/srv/api",
    async () => true,
    async () => {
      await tick();
      expect(schedules.runs({ id }).runs[0]).toMatchObject({ outcome: "starting", session: null });
      expect(h.sessions.conversation().starts.get(h.caller)).toHaveLength(1);
    },
  );
  await tick();
  expect(schedules.runs({ id }).runs).toMatchObject([{ outcome: "started" }]);
  expect(h.sessions.conversation().starts.get(h.caller)).toHaveLength(1);
});

test("a schedule id containing a given secret cannot be run or deleted", async () => {
  const h = setup();
  const { id } = await h.result<Created>("schedule_create", task);
  await give(h, id.slice(0, 12));
  for (const name of ["schedule_run_now", "schedule_delete"])
    expect(await h.call(name, { id })).toEqual(refusal("invalid_input"));
  expect(h.sessions.schedules!.runs({ id }).runs).toEqual([]);
  expect(h.logs.join("")).not.toContain(id);
});

test("a daily zone containing a given secret cannot be saved", async () => {
  const h = setup();
  await give(h, "London");
  expect(await h.call("schedule_create", { ...task, when: { daily } })).toEqual(
    refusal("invalid_input"),
  );
  expect(h.sessions.schedules!.visible(project)).toEqual([]);
  expect(h.logs.join("")).not.toContain("London");
});

test.each(["cancel", "revoke"])(
  "%s during the adapter check prevents model lookup",
  async (action) => {
    const h = setup();
    const entered = pause();
    const wait = pause();
    const controller = new AbortController();
    h.agent.adapter.check = async () => {
      entered.resolve();
      await wait.promise;
      return { state: "ready", version: "1", message: "ok" };
    };
    const pending = h.call(
      "schedule_create",
      { ...task, target: { new: { model: "large" } } },
      h.caller,
      controller.signal,
    );
    await entered.promise;
    if (action === "cancel") controller.abort();
    else {
      const grant = h.grant(h.caller);
      h.tokens.remove(grant);
      endCalls(grant, agentClosedText);
    }
    wait.resolve();
    expect(await pending).toEqual({ error: action === "cancel" ? cancelledText : agentClosedText });
    await tick();
    expect(h.agent.listings).toHaveLength(0);
    expect(h.sessions.schedules!.visible(project)).toEqual([]);
  },
);

test("four occupied run places queue a fifth schedule and a retry logs the bound", async () => {
  const h = setup();
  const schedules = h.sessions.schedules!;
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await h.result<Created>("schedule_create", fresh)).id);
  const wait = pause();
  const deliver = vi
    .spyOn(h.sessions, "inWorktree")
    .mockImplementation((_, work) => wait.promise.then(work));
  try {
    for (const id of ids) await h.result("schedule_run_now", { id });
    await tick();
    expect(deliver).toHaveBeenCalledTimes(4);
    const id = ids[4]!;
    expect(schedules.runs({ id }).runs).toMatchObject([{ outcome: "starting", session: null }]);
    expect(await h.call("schedule_run_now", { id })).toEqual(refusal("busy"));
    expect(h.logs.at(-1)).toMatch(/busy.*4 run places/);
  } finally {
    deliver.mockRestore();
    wait.resolve();
    await tick();
  }
  for (const id of ids) expect(schedules.runs({ id }).runs).toMatchObject([{ outcome: "started" }]);
});

test("a schedule launch refused at the session cap logs the configured limit", async () => {
  const h = setup({ limit: 2 });
  const { id } = await h.result<Created>("schedule_create", fresh);
  h.start();
  await h.result("schedule_run_now", { id });
  await tick();
  expect(h.sessions.schedules!.runs({ id }).runs).toMatchObject([
    { outcome: "failed", reason: "too_many_sessions" },
  ]);
  expect(h.logs.filter((line) => line.startsWith("Schedule " + id + " failed"))).toEqual([
    expect.stringMatching(/too_many_sessions.*2 sessions/),
  ]);
});

test("schedule logs name the bound when secret removal expands the name or prompt", async () => {
  const h = setup();
  await give(h, "qzx");
  for (const [field, size, limit] of [
    ["name", 60, "60"],
    ["prompt", 8000, "8,000"],
  ] as const) {
    const value = "a".repeat(size - 3) + "qzx";
    expect(await h.call("schedule_create", { ...task, [field]: value })).toEqual(
      refusal("invalid_input"),
    );
    expect(h.logs.at(-1)).toContain(
      "invalid_params (1 to " + limit + " characters for the " + field + ")",
    );
  }
  expect(h.logs.join("")).not.toContain("qzx");
});

test("a one-off time before the epoch logs the same allowed range", async () => {
  const h = setup();
  expect(
    await h.call("schedule_create", { ...task, when: { at: "1969-12-31T23:59:59Z" } }),
  ).toEqual(refusal("invalid_input"));
  expect(h.logs.at(-1)).toMatch(/invalid_params.*60 seconds.*366 days/);
});

const threadOf = "a new thread of this project, with Known Agent";

test("the coordinator of a project makes an automation whose runs are threads", async () => {
  const h = projectSetup();
  Object.assign(h.agent.adapter, { name: "Known Agent" });
  const { chief } = await beginProject(h, { mode: "ask" });
  const asked = async (args: object) => {
    const pending = h.result<Created>("schedule_create", { ...fresh, ...args }, chief);
    await settle();
    const { request, text } = openQuestion(h, chief)!;
    h.sessions.answer({ session: chief, request, answer: { kind: "approval", choice: "allow" } });
    return { text, id: (await pending).id };
  };
  const plain = await asked({});
  expect(plain.text).toContain(`Where: ${threadOf}\n`);
  const branch = await asked({ target: { new: { worktree: true } } });
  expect(branch.text).toContain(`Where: ${threadOf}, in a new worktree\n`);
  expect(plain.text + branch.text).not.toMatch(/\bparts?\b|mission/);
  const notices = h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));
  expect(notices).toContain(
    `Set the automation "Review": every 15 minutes, ${threadOf}, in a new worktree.`,
  );
  const { schedules } = await h.result<{ schedules: { target: string }[] }>(
    "schedule_list",
    {},
    chief,
  );
  expect(schedules.map(({ target }) => target).toSorted()).toEqual([
    threadOf,
    `${threadOf}, in a new worktree`,
  ]);
  const outside = await h.result<{ schedules: { target: string }[] }>("schedule_list", {});
  expect(outside.schedules[0]!.target).toMatch(/^a new thread of another project/);
  expect(h.sessions.schedules!.get(plain.id).schedule).toMatchObject({
    target: { kind: "new", project, agent: "test" },
    createdBy: { kind: "agent", session: chief },
    modeCap: "ask",
  });
});

test("the coordinator reaches its automations in every folder of the project", async () => {
  const h = projectSetup();
  Object.assign(h.agent.adapter, { name: "Known Agent" });
  const { chief } = await beginProject(h, { folders: [project, "other"] });
  const { id } = await h.result<Created>(
    "schedule_create",
    { ...task, target: { new: { folder: "other" } } },
    chief,
  );
  expect(h.sessions.schedules!.get(id).schedule.target).toMatchObject({ project: "other" });
  expect(await h.result("schedule_list", {}, chief)).toMatchObject({
    schedules: [{ id, madeByThisSession: true, target: `${threadOf}, in the folder Another` }],
  });
  await h.result("schedule_update", { id, name: "Look again" }, chief);
  expect(h.sessions.schedules!.get(id).schedule.name).toBe("Look again");
  await h.result("schedule_run_now", { id }, chief);
  await settle();
  const [run] = h.sessions.schedules!.runs({ id }).runs;
  expect(h.data(run!.session!)).toMatchObject({ project: "other", title: "Look again" });
  await h.result("schedule_delete", { id }, chief);
  expect(h.sessions.schedules!.visible("other")).toEqual([]);
});

test("a folder is refused outside the project and for sessions that coordinate none", async () => {
  const h = projectSetup();
  const { chief } = await beginProject(h);
  const [part] = await addParts(h, chief, "Shop");
  const thread = await launchPart(h, chief, part!);
  const inOther = { ...task, target: { new: { folder: "other" } } };
  const inOwn = { ...task, target: { new: { folder: project } } };
  expect(await h.call("schedule_create", inOther, chief)).toEqual(refusal("invalid_input"));
  for (const args of [inOther, inOwn])
    expect(await h.call("schedule_create", args)).toEqual(refusal("invalid_input"));
  for (const args of [task, fresh, inOwn])
    expect(await h.call("schedule_create", args, thread)).toEqual(refusal("not_allowed"));
  expect(h.sessions.schedules!.visible(project)).toEqual([]);
  expect(await h.result("schedule_create", inOwn, chief)).toBeDefined();
});

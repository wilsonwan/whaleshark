import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { errorCode, missionLimits, type ScheduleRun } from "@whaleshark/protocol";
import { goOnAfterMs } from "../cut-off.ts";
import { MethodError } from "../method-error.ts";
import { fullPlan } from "./old-parts.ts";
import { MissionStore } from "./store.ts";
import {
  addParts,
  agent,
  begin,
  type Harness,
  holdNextSession,
  launchPart,
  settle,
  setup,
  writeParts,
} from "./test-missions.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const prompt = "Look for dependencies that are out of date, and list them.";

/** An automation of the coordinator that starts threads, once a day unless told otherwise. */
async function automate(h: Harness, chief: string, more: object = {}, start: object = {}) {
  const { id } = await h.result<{ id: string }>(
    "schedule_create",
    {
      name: "Check the dependencies",
      prompt,
      when: { everyMinutes: day / minute },
      target: { new: start },
      ...more,
    },
    chief,
  );
  return id;
}

/** A project whose coordinator made one automation and rests. */
async function automated(h: Harness, changes: object = {}, more: object = {}, start: object = {}) {
  const { id, chief } = await begin(h, changes);
  const schedule = await automate(h, chief, more, start);
  await h.end(chief);
  return { id, chief, schedule };
}

const runsOf = (h: Harness, id: string) => h.sessions.schedules!.runs({ id, limit: 200 }).runs;
const latest = (h: Harness, id: string): ScheduleRun => runsOf(h, id)[0]!;
const threadsOf = async (h: Harness, id: string) =>
  (await h.ask("missions.threads", { id })).threads.toReversed();
const partsOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).parts;
const turns = (h: Harness, session: string) =>
  h.agent.opened.flatMap(({ options, turns }) => (options.sessionId === session ? turns : []));
const linesOf = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) =>
      item.kind === "threads" ? item.threads.map(({ title }) => `${item.act} ${title}`) : [],
    );
const heldRows = (h: Harness) =>
  h.db.prepare("SELECT run FROM worktree_move_deliveries").all().length;
const runNow = async (h: Harness, id: string) => {
  h.sessions.schedules!.runNow(id);
  await settle();
  return latest(h, id);
};
const changeWorker = (h: Harness, id: string, worker: object) =>
  h.ask("missions.update", { id, worker: { ...agent, ...worker } });

test("each run is a new thread, and the coordinator runs only when it ends", async () => {
  const h = setup();
  const { id, chief, schedule } = await automated(h);
  const before = turns(h, chief).length;
  await h.wake(day);
  const run = latest(h, schedule);
  expect(run).toMatchObject({ outcome: "started", manual: false, reason: null });
  const session = run.session!;
  const [thread, ...others] = await threadsOf(h, id);
  expect(others).toEqual([]);
  expect(thread).toMatchObject({
    title: "Check the dependencies",
    state: "working",
    origin: "schedule",
    session,
  });
  expect(await partsOf(h, id)).toMatchObject([
    { title: "Check the dependencies", detail: prompt, state: "working", session },
  ]);
  expect(h.data(session)).toMatchObject({
    title: "Check the dependencies",
    startedBy: chief,
    schedule,
    model: "small",
    mode: "auto",
    mission: { id, part: thread!.id },
  });
  expect(h.chat(session)).toMatchObject([
    { text: prompt, automatic: "schedule", automaticId: schedule, from: { session: chief } },
  ]);
  const [first] = turns(h, session);
  for (const words of [
    "You work in a thread of a project in Whaleshark: “The new shop”",
    "People can order in the new shop.",
    "--- rules, written by the person ---",
    "--- memory, ",
    "use mission_tell",
    `--- your subject ---\nCheck the dependencies\n\n${prompt}`,
  ])
    expect(first).toContain(words);
  expect(linesOf(h, chief)).toEqual(["started Check the dependencies"]);
  await h.wake(hour);
  expect(turns(h, chief)).toHaveLength(before);

  await h.end(session, "Two are out of date.");
  await h.wake();
  expect(turns(h, chief)).toHaveLength(before + 1);
  const told = turns(h, chief).at(-1)!;
  expect(told).toContain("Two are out of date.");
  expect(told).toContain(`- An automation started: “Check the dependencies” (part ${thread!.id}).`);
  expect(told).not.toContain("The person started");
  await h.end(chief);

  await h.wake(day - hour);
  expect((await threadsOf(h, id)).map(({ title, state }) => [title, state])).toEqual([
    ["Check the dependencies", "idle"],
    ["Check the dependencies", "working"],
  ]);
  expect(turns(h, chief)).toHaveLength(before + 1);
});

test("the thread of a run is in the list while its folder is being made", async () => {
  const h = setup();
  const { id, schedule } = await automated(h);
  const held = holdNextSession(h);
  await runNow(h, schedule);
  const at = h.clock.now();
  const [part] = await partsOf(h, id);
  expect(part).toMatchObject({
    title: "Check the dependencies",
    state: "working",
    note: "Getting started",
    session: null,
  });
  const { entities } = await h.ask("directory.subscribe", {});
  expect(entities.find((entity) => entity.id === part!.id)).toMatchObject({
    kind: "mission-thread",
    data: { state: "working", session: null, origin: "schedule", about: "", createdAt: at },
  });
  h.clock.advance(5000);
  held.resolve();
  await settle();
  expect(await threadsOf(h, id)).toMatchObject([
    { id: part!.id, state: "working", origin: "schedule", createdAt: at },
  ]);
});

test("a long task is cut in the plan and whole in the message", async () => {
  const h = setup();
  const long = "x".repeat(missionLimits.detail + 500);
  const { id, schedule } = await automated(h, {}, { prompt: long });
  const { session } = await runNow(h, schedule);
  expect((await partsOf(h, id))[0]!.detail).toHaveLength(missionLimits.detail);
  expect(h.chat(session!)[0]!.text).toBe(long);
});

test("a daily automation goes on while no person writes, also behind a long chain of messages", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 16 });
  const schedule = await automate(h, chief);
  const from = h.sessions.start({ project: "p", agent: "test", mode: "auto" }).session.id;
  h.sessions.send({ session: from, text: "Go" });
  await settle();
  await h.end(chief);
  let sender = from;
  let target = chief;
  for (let hops = 1; hops <= 8; hops++) {
    await h.result("session_send", { session: target, text: "And you?" }, sender);
    await settle();
    await h.end(sender);
    [sender, target] = [target, sender];
  }
  expect(await h.call("session_send", { session: target, text: "Once more" }, sender)).toEqual({
    error: expect.stringContaining("8 messages with no person in it"),
  });
  for (const session of [chief, from])
    if (h.data(session).state === "working") await h.end(session);
  for (let run = 1; run <= 10; run++) {
    await h.wake(h.sessions.schedules!.get(schedule).schedule.nextDueAt! - h.clock.now());
    const { outcome, session } = latest(h, schedule);
    expect(outcome).toBe("started");
    await h.end(session!, "All is well.");
    await h.wake();
    await h.end(chief);
  }
  expect(await threadsOf(h, id)).toHaveLength(10);
});

test("more than ten runs in an hour are no starts of the coordinator", async () => {
  const h = setup();
  const { chief } = await begin(h, { maxSessions: 16 });
  const ids: string[] = [];
  for (let n = 0; n < 5; n++) ids.push(await automate(h, chief));
  for (let round = 0; round < 3; round++) {
    for (const id of ids) {
      const { outcome, session } = await runNow(h, id);
      expect(outcome).toBe("started");
      await h.end(session!);
    }
    await h.wake(2 * minute);
  }
});

test("a model left out follows the project, and what is named stays", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 16, folders: ["p", "other"] });
  const open = await automate(h, chief);
  const model = await automate(h, chief, {}, { model: "large", thinkingLevel: "low" });
  const other = await automate(h, chief, {}, { agent: "limited", folder: "other" });
  await h.end(chief);
  const target = (key: string) => h.sessions.schedules!.get(key).schedule.target;
  expect(target(open)).toEqual({ kind: "new", project: "p", agent: "test" });
  expect(target(other)).toEqual({ kind: "new", project: "other", agent: "limited" });
  const started = async (key: string) => h.data((await runNow(h, key)).session!);
  expect(await started(open)).toMatchObject({ agent: "test", model: "small", project: "p" });
  await changeWorker(h, id, { model: "large", thinkingLevel: "high" });
  await h.wake(2 * minute);
  expect(await started(open)).toMatchObject({ model: "large", thinkingLevel: "high" });
  expect(await started(model)).toMatchObject({ model: "large", thinkingLevel: "low" });
  expect(await started(other)).toMatchObject({ agent: "limited", model: null, project: "other" });
  await changeWorker(h, id, { agent: "limited", model: "small" });
  await h.wake(2 * minute);
  expect(await started(open)).toMatchObject({ agent: "test", model: null });
});

test("a run has the lower permission mode of the coordinator now and then", async () => {
  const h = setup();
  const { chief, schedule } = await automated(h, { maxSessions: 16 });
  const modeOf = async () => h.data((await runNow(h, schedule)).session!).mode;
  await h.ask("sessions.setMode", { session: chief, mode: "full-access" });
  expect(await modeOf()).toBe("auto");
  await h.ask("sessions.setMode", { session: chief, mode: "ask" });
  await h.wake(2 * minute);
  expect(await modeOf()).toBe("ask");
});

const full = async (h: Harness, changes: object = {}, more: object = {}, start: object = {}) => {
  const { id, chief } = await begin(h, { maxSessions: 1, ...changes });
  const schedule = await automate(h, chief, more, start);
  const [part] = await addParts(h, chief, "Shop");
  const busy = await launchPart(h, chief, part!);
  await h.end(chief);
  return { id, chief, schedule, busy };
};

test("without room a run waits, and starts when a thread ends", async () => {
  const h = setup();
  const { id, schedule, busy, chief } = await full(h);
  await h.wake(day);
  expect(latest(h, schedule)).toMatchObject({ outcome: "starting", session: null, endedAt: null });
  expect(heldRows(h)).toBe(1);
  expect(h.sessions.schedules!.busy).toBe(false);
  expect(await threadsOf(h, id)).toHaveLength(1);
  expect(() => h.sessions.schedules!.runNow(schedule)).toThrow("A run is starting");
  const outside = await Promise.all(
    Array.from({ length: 5 }, () =>
      h.sessions.schedules!.create({
        name: "Outside",
        prompt: "Look",
        enabled: true,
        trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
        target: { kind: "new", project: "p", agent: "test" },
      }),
    ),
  );
  for (const one of outside) expect((await runNow(h, one.schedule.id)).outcome).toBe("started");
  expect(latest(h, schedule).outcome).toBe("starting");
  await h.end(busy);
  expect(latest(h, schedule).outcome).toBe("started");
  expect(runsOf(h, schedule)).toHaveLength(1);
  expect(heldRows(h)).toBe(0);
  expect(linesOf(h, chief)).toEqual(["started Shop", "started Check the dependencies"]);
});

test("a run that waits starts when the person raises the limit or stops a thread", async () => {
  const h = setup();
  const { id, chief, schedule, busy } = await full(h);
  const second = await automate(h, chief, { name: "Read the reports" });
  await runNow(h, schedule);
  await runNow(h, second);
  await h.ask("missions.update", { id, maxSessions: 2 });
  expect([latest(h, schedule), latest(h, second)].map(({ outcome }) => outcome)).toEqual([
    "started",
    "starting",
  ]);
  const stopping = h.sessions.stop({ session: busy });
  h.report(busy, { type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await settle();
  expect(latest(h, second).outcome).toBe("started");
});

test("threads that the person started go first, then the earliest due time, and the coordinator does not wait", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const early = await automate(h, chief, { name: "Early", when: { everyMinutes: 60 } });
  const late = await automate(h, chief, { name: "Late", when: { everyMinutes: 61 } });
  const [shop, till] = await addParts(h, chief, "Shop", "Till");
  const busy = await launchPart(h, chief, shop!);
  const { threads } = await h.result<{ threads: { id: string }[] }>(
    "mission_suggest",
    { threads: [{ title: "Basket", about: "A basket", text: "Build it" }] },
    chief,
  );
  await h.end(chief);
  await h.wake(62 * minute);
  await h.ask("missions.startThreads", { id, threads: [threads.at(-1)!.id] });
  const outcomes = () => [early, late].map((key) => latest(h, key).outcome);
  await h.end(busy);
  expect(outcomes()).toEqual(["starting", "starting"]);
  const working = async () => {
    const found = (await threadsOf(h, id)).filter(({ state }) => state === "working");
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  expect((await working()).title).toBe("Basket");
  await h.ask("missions.update", { id, maxSessions: 2 });
  expect(outcomes()).toEqual(["started", "starting"]);
  await h.ask("missions.update", { id, maxSessions: 1 });
  await h.end(latest(h, early).session!);
  expect(outcomes()).toEqual(["started", "starting"]);
  h.sessions.schedules!.delete(late);
  await h.end((await working()).session!);

  const again = await automate(h, chief, { name: "Again" });
  const first = await launchPart(h, chief, till!);
  await runNow(h, again);
  expect(latest(h, again).outcome).toBe("starting");
  await h.end(first);
  expect(latest(h, again).outcome).toBe("started");
});

test("a waiting run starts once after a restart, and an older server can read it", async () => {
  const h = setup();
  const { id, chief, schedule, busy } = await full(h);
  h.report(busy, { type: "reference", reference: "busy" });
  await h.wake(day);
  expect(latest(h, schedule).outcome).toBe("starting");
  const row = h.db.prepare("SELECT definition FROM worktree_move_deliveries").get()!;
  expect(JSON.parse(String(row.definition))).toMatchObject({
    id: schedule,
    target: { kind: "new", project: "p", agent: "test" },
  });
  const after = setup({ db: h.db });
  await settle();
  const own = async () =>
    (await threadsOf(after, id)).filter(({ origin }) => origin === "schedule");
  expect(latest(after, schedule).outcome).toBe("starting");
  expect(await own()).toEqual([]);
  await after.wake(goOnAfterMs);
  await after.end(busy);
  expect(latest(after, schedule).outcome).toBe("started");
  expect(await own()).toHaveLength(1);
  expect(heldRows(after)).toBe(0);
  const last = setup({ db: h.db });
  await settle();
  expect((await threadsOf(last, id)).filter(({ origin }) => origin === "schedule")).toHaveLength(1);
  expect(linesOf(last, chief).filter((line) => line.includes("dependencies"))).toHaveLength(1);
});

test("while one run waits the next is skipped, and a wait of 12 hours ends as missed", async () => {
  const h = setup();
  const { schedule, busy } = await full(h, {}, { when: { everyMinutes: 300 } });
  await h.wake(600 * minute);
  expect(runsOf(h, schedule)).toMatchObject([
    {
      outcome: "skipped",
      reason: "the run before it still waits for a place in the project",
      session: null,
    },
    { outcome: "starting" },
  ]);
  await h.wake(300 * minute);
  expect(latest(h, schedule).outcome).toBe("skipped");
  await h.wake(300 * minute);
  expect(runsOf(h, schedule).map(({ outcome }) => outcome)).toEqual([
    "starting",
    "skipped",
    "skipped",
    "missed",
  ]);
  expect(runsOf(h, schedule).at(-1)!.reason).toBe("more than 12 hours late");
  expect(heldRows(h)).toBe(1);
  await h.end(busy);
  expect(latest(h, schedule).outcome).toBe("started");
});

test("a run by hand that waited for more than 12 hours is missed when it gets its turn", async () => {
  const h = setup();
  const { id, schedule, busy } = await full(h, {}, { when: { everyMinutes: 10_000 } });
  await runNow(h, schedule);
  await h.wake(13 * hour);
  expect(latest(h, schedule).outcome).toBe("starting");
  await h.end(busy);
  expect(latest(h, schedule)).toMatchObject({
    outcome: "missed",
    manual: true,
    reason: "more than 12 hours late",
  });
  expect(await threadsOf(h, id)).toHaveLength(1);
  expect((await runNow(h, schedule)).outcome).toBe("started");
});

test("a waiting run goes with its automation, and stays when that is only turned off", async () => {
  const h = setup();
  const { id, chief, schedule, busy } = await full(h);
  const off = await automate(h, chief, { name: "Read the reports" });
  await runNow(h, schedule);
  await runNow(h, off);
  h.sessions.schedules!.delete(schedule);
  await h.sessions.schedules!.update({ id: off, enabled: false });
  expect(heldRows(h)).toBe(1);
  await h.end(busy);
  expect(latest(h, off).outcome).toBe("started");
  expect((await threadsOf(h, id)).map(({ title }) => title)).toEqual(["Shop", "Read the reports"]);
});

/** A folder with a script that says that it ran, and goes on once it is told to. */
function scripted() {
  const folder = mkdtempSync(join(tmpdir(), "ws-scheduled-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const ran = join(folder, "ran");
  const go = join(folder, "go");
  return {
    folder,
    work: `echo x >> '${ran}'; while [ ! -e '${go}' ]; do sleep 0.01; done; echo "3 are old"`,
    go: () => writeFileSync(go, ""),
    count: () => (existsSync(ran) ? readFileSync(ran, "utf8").length / 2 : 0),
  };
}
const waitFor = (check: () => void) => vi.waitFor(check, { interval: 5, timeout: 10_000 });

test("no work means no thread", async () => {
  const { folder } = scripted();
  const h = setup({ folder });
  const { id, chief } = await begin(h, { mode: "full-access" });
  const schedule = await automate(h, chief, { check: "exit 1" });
  h.sessions.schedules!.runNow(schedule);
  await waitFor(() => expect(latest(h, schedule).outcome).toBe("no-work"));
  await settle();
  expect(await threadsOf(h, id)).toEqual([]);
  expect(linesOf(h, chief)).toEqual([]);
});

test("a script does not run without room, and runs once when the last place goes meanwhile", async () => {
  const script = scripted();
  const h = setup({ folder: script.folder });
  const { id, chief, schedule, busy } = await full(
    h,
    { mode: "full-access" },
    { check: script.work },
  );
  await runNow(h, schedule);
  expect(latest(h, schedule).outcome).toBe("starting");
  expect(script.count()).toBe(0);
  await h.end(busy);
  await waitFor(() => expect(script.count()).toBe(1));
  const [till] = await addParts(h, chief, "Till");
  const second = await launchPart(h, chief, till!);
  script.go();
  await waitFor(() => expect(heldRows(h)).toBe(1));
  await settle();
  expect(latest(h, schedule)).toMatchObject({ outcome: "starting", session: null });
  expect(await threadsOf(h, id)).toHaveLength(2);
  await h.end(second);
  await waitFor(() => expect(latest(h, schedule).outcome).toBe("started"));
  const run = latest(h, schedule);
  expect(run).toMatchObject({ output: "3 are old\n", checkExit: 0 });
  expect(script.count()).toBe(1);
  const [message] = h.chat(run.session!);
  expect(message!.text).toContain(prompt);
  expect(message!.text).toContain("3 are old");
  expect((await partsOf(h, id)).at(-1)!.detail).toBe(prompt);
});

test("a run that waits lets no later one run its script before it", async () => {
  const script = scripted();
  const h = setup({ folder: script.folder });
  const { id, chief } = await begin(h, { mode: "full-access", maxSessions: 1 });
  const first = await automate(h, chief, { check: script.work });
  const second = await automate(h, chief, { name: "Second" });
  h.sessions.schedules!.runNow(first);
  await waitFor(() => expect(script.count()).toBe(1));
  await runNow(h, second);
  expect(latest(h, second).outcome).toBe("starting");
  script.go();
  await waitFor(() => expect(latest(h, first).outcome).toBe("started"));
  await settle();
  expect(latest(h, second).outcome).toBe("starting");
  await h.end(latest(h, first).session!);
  expect(latest(h, second).outcome).toBe("started");
  expect(await threadsOf(h, id)).toHaveLength(2);
});

const pause = async (h: Harness, id: string, ...working: string[]) =>
  h.request("missions.pause", { id, paused: true }, async () => {
    for (const session of working)
      h.report(session, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  });

test("a pause skips the run that waits and those that fall due, and going on starts the next", async () => {
  const h = setup();
  const { id, schedule, busy } = await full(h);
  await h.wake(day);
  await pause(h, id, busy);
  const skipped = { outcome: "skipped", reason: "the project is paused", session: null };
  expect(runsOf(h, schedule)).toMatchObject([skipped]);
  expect(heldRows(h)).toBe(0);
  await h.wake(day);
  expect(runsOf(h, schedule)).toMatchObject([skipped, skipped]);
  await h.ask("missions.pause", { id, paused: false });
  await h.wake(hour);
  expect(await threadsOf(h, id)).toHaveLength(1);
  await h.wake(day - hour);
  expect(latest(h, schedule).outcome).toBe("started");
});

test("archiving ends the run that waits, and bringing back turns the automation on", async () => {
  const h = setup();
  const { id, schedule, busy } = await full(h);
  await h.wake(day);
  await h.request("missions.archive", { id, archived: true }, async () => {
    h.report(busy, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  });
  expect(latest(h, schedule)).toMatchObject({
    outcome: "skipped",
    reason: "the project is archived",
    session: null,
  });
  const read = () => h.sessions.schedules!.get(schedule).schedule;
  expect(read().enabled).toBe(false);
  await h.wake(2 * day);
  expect(runsOf(h, schedule)).toHaveLength(1);
  expect(await runNow(h, schedule)).toMatchObject({
    outcome: "skipped",
    reason: "the project is archived",
  });
  await h.ask("missions.archive", { id, archived: false });
  expect(read().enabled).toBe(true);
  await h.wake(day);
  expect(latest(h, schedule).outcome).toBe("started");
});

test("a run fails without a thread when its folder left the project", async () => {
  const h = setup();
  const { id, schedule } = await automated(
    h,
    { folders: ["p", "other"], maxSessions: 1 },
    {},
    {
      folder: "other",
    },
  );
  await h.ask("missions.update", { id, folders: ["p"] });
  expect(await runNow(h, schedule)).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "Its folder no longer belongs to the project.",
  });
  expect(await threadsOf(h, id)).toEqual([]);
  expect(h.sessions.schedules!.get(schedule).schedule.enabled).toBe(true);
  await h.ask("missions.update", { id, folders: ["p", "other"] });
  await h.wake(2 * minute);
  expect((await runNow(h, schedule)).outcome).toBe("started");
});

test("a run fails when the project has as many open threads as it can have", async () => {
  const h = setup();
  const { id, chief, schedule } = await automated(h);
  const open = writeParts(h, id, fullPlan, { state: "next" });
  expect(await runNow(h, schedule)).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "the project has as many threads as it can have",
  });
  expect((await partsOf(h, id)).map((part) => part.id)).toEqual(open);
  expect(linesOf(h, chief)).toEqual([]);
});

test("a run in a full plan makes room by the thread that was finished first", async () => {
  const h = setup();
  const { id, chief, schedule } = await automated(h);
  const [, ...later] = writeParts(h, id, fullPlan);
  const run = await runNow(h, schedule);
  expect(run).toMatchObject({ outcome: "started", reason: null });
  const parts = await partsOf(h, id);
  expect(parts.slice(0, -1).map((part) => part.id)).toEqual(later);
  expect(parts.at(-1)).toMatchObject({ session: run.session, state: "working" });
  expect(new MissionStore(h.db).thread(id, parts.at(-1)!.id)).toMatchObject({ origin: "schedule" });
  expect(linesOf(h, chief)).toEqual(["started Check the dependencies"]);
});

test("a session that cannot be made leaves no part, and the place is free", async () => {
  const h = setup();
  const { id, chief, schedule } = await automated(h, { maxSessions: 1 });
  const sessions = () => Number(h.db.prepare("SELECT count(*) AS n FROM sessions").get()!.n);
  const before = sessions();
  const keep = vi.spyOn(MissionStore.prototype, "keepThread").mockImplementation(() => {
    throw new MethodError(errorCode.storageFull, "The disk is full.");
  });
  expect(await runNow(h, schedule)).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "The disk is full.",
  });
  keep.mockRestore();
  expect(sessions()).toBe(before);
  expect(await partsOf(h, id)).toEqual([]);

  const check = vi
    .spyOn(h.agent.adapter, "check")
    .mockResolvedValue({ state: "missing", version: null, message: "Install the agent." });
  await h.wake(12 * minute);
  expect(await runNow(h, schedule)).toMatchObject({
    outcome: "failed",
    session: null,
    reason: "Install the agent.",
  });
  check.mockRestore();
  expect(await partsOf(h, id)).toEqual([]);
  expect(linesOf(h, chief)).toEqual([]);
  await h.wake(12 * minute);
  expect((await runNow(h, schedule)).outcome).toBe("started");
});

test("a first message that fails keeps the thread, says so, and frees the place", async () => {
  const h = setup();
  const { id, schedule } = await automated(h, { maxSessions: 1 });
  const send = vi.spyOn(h.sessions, "send").mockImplementationOnce(() => {
    throw new MethodError(errorCode.storageFull, "The disk is full.");
  });
  const run = await runNow(h, schedule);
  send.mockRestore();
  expect(run).toMatchObject({ outcome: "failed", reason: "The disk is full." });
  expect(await threadsOf(h, id)).toMatchObject([{ session: run.session, state: "idle" }]);
  await h.wake(2 * minute);
  expect((await runNow(h, schedule)).outcome).toBe("started");
});

test("an automation of the person in the same folder starts an ordinary session", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const { schedule } = await h.sessions.schedules!.create({
    name: "Mine",
    prompt,
    enabled: true,
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    target: { kind: "new", project: "p", agent: "test" },
  });
  const { outcome, session } = await runNow(h, schedule.id);
  expect(outcome).toBe("started");
  expect(h.data(session!).mission).toBeUndefined();
  expect(h.data(session!).model).toBeNull();
  expect(await threadsOf(h, id)).toEqual([]);
  expect(linesOf(h, chief)).toEqual([]);
});

test("an automation that wakes the chat stays as it was", async () => {
  const h = setup();
  const { id, chief } = await full(h);
  const self = await automate(h, chief, { target: "self" });
  expect(await runNow(h, self)).toMatchObject({ outcome: "sent", session: chief });
  expect(h.chat(chief).at(-1)).toMatchObject({ text: prompt, automatic: "schedule" });
  expect(await threadsOf(h, id)).toHaveLength(1);
});

test("a worktree that cannot be made leaves no part, and the place is free", async () => {
  const h = setup();
  const { id, chief, schedule } = await automated(h, { maxSessions: 1 }, {}, { worktree: true });
  await runNow(h, schedule);
  await waitFor(() => expect(latest(h, schedule).outcome).toBe("failed"));
  const { session, reason } = latest(h, schedule);
  expect(session).toBeNull();
  expect(reason).toMatch(/\w/);
  expect(await partsOf(h, id)).toEqual([]);
  const open = await automate(h, chief);
  expect((await runNow(h, open)).outcome).toBe("started");
});

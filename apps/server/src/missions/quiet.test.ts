import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { PatientDatabase } from "../full-disk.ts";
import { migrations } from "../migrations.ts";
import { longestNewsQuietMs } from "./hold.ts";
import { isQuiet, quietLookMs, quietNotice, quietWeekMs, type QuietFacts } from "./quiet.ts";
import { MissionStore } from "./store.ts";
import {
  addParts,
  begin,
  type Harness,
  launchPart,
  savePull,
  settle,
  setup,
  watchThreads,
} from "./test-missions.ts";

const hour = 60 * 60_000;
const day = 24 * hour;

const now = 100 * day;
const mission = { endless: true, archivedAt: null, pausedAt: null, quietFrom: 1 };
const quiet: QuietFacts = {
  mission,
  isBeingArchived: false,
  state: "idle",
  isBusy: false,
  changes: [now - quietWeekMs, 5],
  isPinned: false,
  hasDraft: false,
  isCutOff: false,
  hasQueuedMessage: false,
  hasAutomation: false,
  isOutOfReach: false,
};

test("an idle thread is quiet a week after its last change", () => {
  expect(isQuiet(quiet, now)).toBe(true);
  expect(isQuiet(quiet, now - 1)).toBe(false);
  expect(isQuiet({ ...quiet, changes: [] }, now)).toBe(true);
});

test.each<[string, Partial<QuietFacts>]>([
  ["the project has an end", { mission: { ...mission, endless: false } }],
  ["the project is archived", { mission: { ...mission, archivedAt: 1 } }],
  ["the project is being archived", { isBeingArchived: true }],
  ["the project is paused", { mission: { ...mission, pausedAt: 1 } }],
  ["no week has begun", { mission: { endless: true, archivedAt: null, pausedAt: null } }],
  ["the week began anew", { mission: { ...mission, quietFrom: now - quietWeekMs + 1 } }],
  ["it works", { state: "working" }],
  ["it waits", { state: "waiting" }],
  ["it stands for review", { state: "review" }],
  ["it lands", { state: "landing" }],
  ["it was only suggested", { state: "suggested" }],
  ["it is resolved", { state: "resolved" }],
  ["another session of it runs", { isBusy: true }],
  ["one of its times is newer", { changes: [1, now - quietWeekMs + 1, 2] }],
  ["it is pinned", { isPinned: true }],
  ["it has a draft", { hasDraft: true }],
  ["a pause cut it off", { isCutOff: true }],
  ["a message waits in a queue", { hasQueuedMessage: true }],
  ["an automation writes into it", { hasAutomation: true }],
  ["its computer cannot be reached", { isOutOfReach: true }],
])("it stays open while %s", (_, facts) => {
  expect(isQuiet({ ...quiet, ...facts }, now)).toBe(false);
});

/** A project without an end in which these threads were done some minutes ago. */
async function idle(h: Harness, titles = ["Shop"], changes: object = {}) {
  const { id, chief } = await begin(h, { endless: true, ...changes });
  const parts = await addParts(h, chief, ...titles);
  const threads = [];
  for (const part of parts) {
    const session = await launchPart(h, chief, part);
    await h.end(session, "It is there.");
    threads.push({ part, session });
  }
  await h.end(chief, "They are done.");
  await h.wake(longestNewsQuietMs);
  await h.end(chief, "They are all there.");
  for (const { part } of threads) expect(await stateOf(h, id, part)).toBe("idle");
  return { id, chief, threads, ...threads[0]! };
}

const threadOf = async (h: Harness, id: string, part: string) =>
  (await h.ask("missions.threads", { id })).threads.find((one) => one.id === part)!;
const stateOf = async (h: Harness, id: string, part: string) => (await threadOf(h, id, part)).state;
const change = (h: Harness, id: string, thread: string, to: object) =>
  h.ask("missions.changeThread", { id, thread, ...to });
const lastOf = (h: Harness, session: string) => h.sessions.fetch({ session }).items.at(-1);

test("a week after its last word a thread is resolved everywhere, without a turn", async () => {
  const h = setup();
  const { id, chief, part, session } = await idle(h);
  const threads = await watchThreads(h);
  const turns = [chief, session].map((one) => h.agentOf(one).turns.length);
  const { lastActivity } = h.data(session);
  await h.wake(quietWeekMs - hour);
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.wake(2 * hour);
  expect(threads.of(part)).toMatchObject({
    state: "resolved",
    resolvedBy: "quiet",
    session,
  });
  expect(lastOf(h, session)).toMatchObject({ kind: "notice", text: quietNotice });
  expect(h.data(session)).toMatchObject({ lastActivity, archivedAt: null });
  const [resolved, sent] = [await threadOf(h, id, part), threads.of(part)];
  expect({ id: part, ...sent }).toEqual(resolved);
  expect([chief, session].map((one) => h.agentOf(one).turns.length)).toEqual(turns);
  expect(h.db.prepare("SELECT * FROM mission_news").all()).toEqual([]);
  expect(
    h.sessions
      .fetch({ session: chief })
      .items.filter((one) => one.kind === "threads" && one.act === "resolved"),
  ).toEqual([]);
});

test("an unread thread is resolved and stays unread, and nobody is notified", async () => {
  const h = setup();
  const { id, part, session } = await idle(h);
  const { unread } = h.data(session);
  const before = h.peer.sent.length;
  await h.wake(quietWeekMs + hour);
  expect(await stateOf(h, id, part)).toBe("resolved");
  expect(h.data(session).unread).toEqual(unread);
  const events = h.peer.sent.slice(before).flatMap((one) => (one.type === "event" ? one.name : []));
  expect(events.filter((name) => name.startsWith("notifications."))).toEqual([]);
});

test("the coordinator hears of all of them in one line of its next turn", async () => {
  const h = setup();
  const { id, chief, threads } = await idle(h, ["Shop", "Hats"]);
  const other = await idle(h, ["Elsewhere"]);
  await h.wake(quietWeekMs + hour);
  for (const { part } of threads) expect(await stateOf(h, id, part)).toBe("resolved");
  expect(await stateOf(h, other.id, other.part)).toBe("resolved");
  const { parts } = await h.result<{ parts: object[] }>("mission_read", { view: "parts" }, chief);
  expect(parts).toMatchObject([{ resolvedBy: "quiet" }, { resolvedBy: "quiet" }]);
  await h.ask("sessions.send", { session: chief, text: "What is next?" });
  const text = h.agentOf(chief).turns.at(-1)!;
  expect(text).toContain(
    `- Resolved because nothing happened in them for a week: “Shop” (part ${threads[0]!.part}), “Hats” (part ${threads[1]!.part}).`,
  );
  expect(text).not.toContain("Elsewhere");
  await h.end(chief);
  await h.ask("sessions.send", { session: chief, text: "And now?" });
  expect(h.agentOf(chief).turns.at(-1)).not.toContain("nothing happened");
});

/** A server that starts on the database of another one, at a time after it. */
const restarted = (before: Harness, after = 0) =>
  setup({ db: before.db, now: before.clock.now() + after });

test("a restart does not begin the week anew, and one after two weeks resolves at once", async () => {
  const before = setup();
  const { id, part, session } = await idle(before);
  await before.wake(3 * day);
  const between = restarted(before);
  await between.wake(4 * day - hour);
  expect(await stateOf(between, id, part)).toBe("idle");
  const after = restarted(between, 14 * day);
  await settle();
  expect(await stateOf(after, id, part)).toBe("resolved");
  expect(lastOf(after, session)).toMatchObject({ text: quietNotice });
});

const beginnings: Record<string, (h: Harness, id: string) => Promise<unknown>> = {
  "a pause ends": async (h, id) => {
    await h.ask("missions.pause", { id, paused: true });
    await h.wake(2 * quietWeekMs);
    await h.ask("missions.pause", { id, paused: false });
  },
  "the project is brought back": async (h, id) => {
    await h.ask("missions.archive", { id, archived: true });
    await h.wake(2 * quietWeekMs);
    await h.ask("missions.archive", { id, archived: false });
  },
  "the project loses its end": async (h, id) => {
    await h.ask("missions.update", { id, goal: "One order", endless: false });
    await h.wake(2 * quietWeekMs);
    await h.ask("missions.update", { id, endless: true });
  },
  "a server that knows of it comes": async (h, id) => {
    const store = new MissionStore(h.db);
    await h.wake(quietWeekMs - hour);
    const { quietFrom: _, ...older } = store.get(id);
    store.save(older);
    await h.wake(hour);
    expect(store.get(id)).toEqual({ ...older, quietFrom: expect.any(Number) });
  },
};

test.each(Object.entries(beginnings))("the week begins anew when %s", async (_, happen) => {
  const h = setup();
  const { id, part } = await idle(h);
  await happen(h, id);
  await settle();
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.wake(quietWeekMs - 2 * hour);
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.wake(3 * hour);
  expect(await stateOf(h, id, part)).toBe("resolved");
});

test("the time is kept from the apps", async () => {
  const h = setup();
  const { id } = await idle(h);
  expect((await h.ask("missions.get", { id })).mission).not.toHaveProperty("quietFrom");
});

test("opened again without a message it has another week", async () => {
  const h = setup();
  const { id, part } = await idle(h);
  await h.wake(quietWeekMs + hour);
  await change(h, id, part, { resolved: false });
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.wake(quietWeekMs - 2 * hour);
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.wake(3 * hour);
  expect(await stateOf(h, id, part)).toBe("resolved");
});

/** Makes an automation that writes to the session once, so long from now. */
async function automate(h: Harness, session: string, after: number) {
  const { schedule } = await h.ask("schedules.create", {
    name: "Look again",
    prompt: "Look",
    enabled: true,
    trigger: { kind: "time", time: { kind: "once", at: h.clock.now() + after } },
    target: { kind: "self", session },
  });
  return schedule.id;
}

const keeps: Record<
  string,
  (h: Harness, session: string) => (() => unknown) | Promise<() => unknown>
> = {
  "a pin": async (h, session) => {
    await h.ask("sessions.pin", { session, pinned: true });
    return () => h.ask("sessions.pin", { session, pinned: false });
  },
  "a draft": (h, session) => {
    const save = savePull(h, session);
    save("draft");
    return () => save("closed");
  },
  "a message in the queue": (h, session) => {
    h.db
      .prepare(
        "INSERT INTO queue_entries(session_id,id,position,kind,text,at) VALUES(?,?,1,'message','Later',1)",
      )
      .run(session, "queued");
    return () => h.db.exec("DELETE FROM queue_entries");
  },
  "a one-time automation that is still to come": async (h, session) => {
    const id = await automate(h, session, 300 * day);
    return () => h.ask("schedules.update", { id, enabled: false });
  },
  "the last run of an automation": async (h, session) => {
    const id = await automate(h, session, 300 * day);
    h.db.prepare("UPDATE schedules SET next_due_at=NULL WHERE id=?").run(id);
    h.db
      .prepare(
        "INSERT INTO schedule_runs(id,schedule,due_at,started_at,outcome,manual) VALUES('run',?,1,1,'starting',0)",
      )
      .run(id);
    return () => h.db.exec("UPDATE schedule_runs SET ended_at=2, outcome='skipped'");
  },
};

test.each(Object.entries(keeps))("%s keeps it open until it is gone", async (_, keep) => {
  const h = setup();
  const { id, part, session } = await idle(h);
  await h.wake(quietWeekMs - 2 * hour);
  const end = await keep(h, session);
  await h.wake(4 * hour);
  expect(await stateOf(h, id, part)).toBe("idle");
  await end();
  await h.wake(quietLookMs);
  expect(await stateOf(h, id, part)).toBe("resolved");
});

test("a one-time automation that ran does not keep it open", async () => {
  const h = setup();
  const { id, part, session } = await idle(h);
  const automation = await automate(h, session, hour);
  await h.wake(hour);
  expect(h.agentOf(session).turns.at(-1)).toContain("Look");
  await h.end(session, "Nothing new.");
  const schedules = h.sessions.schedules!;
  expect(schedules.runs({ id: automation }).runs).toMatchObject([{ outcome: "sent" }]);
  expect(schedules.get(automation).schedule).toMatchObject({ enabled: true, nextDueAt: null });
  await h.wake(quietWeekMs - 2 * hour);
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.wake(3 * hour);
  expect(await stateOf(h, id, part)).toBe("resolved");
});

test("one that a pause stopped stays open until it went on", async () => {
  const h = setup();
  const { id, part, session } = await idle(h);
  await h.ask("sessions.send", { session, text: "One more" });
  await h.request("missions.pause", { id, paused: true }, async () => {
    h.report(session, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  });
  await h.ask("missions.pause", { id, paused: false });
  await h.wake(2 * quietWeekMs);
  expect(await stateOf(h, id, part)).toBe("idle");
  await h.ask("sessions.send", { session, text: "Go on" });
  await h.end(session, "Done.");
  await h.wake(quietWeekMs + hour);
  expect(await stateOf(h, id, part)).toBe("resolved");
});

test("a thread that begins to work in the moment of the look goes on", async () => {
  const h = setup();
  const { id, threads } = await idle(h, ["Shop", "Hats"]);
  const [shop, hats] = threads as [(typeof threads)[0], (typeof threads)[0]];
  h.clock.setTimeout(() => {
    void h.ask("sessions.send", { session: shop.session, text: "One more" });
  }, quietWeekMs - hour);
  await h.wake(quietWeekMs + hour);
  expect(await stateOf(h, id, shop.part)).toBe("working");
  expect(await stateOf(h, id, hats.part)).toBe("resolved");
});

test("a project that fails is tried again an hour later and holds up no other", async () => {
  const h = setup();
  const one = await idle(h);
  const other = await idle(h);
  await h.wake(quietWeekMs - 2 * day);
  h.db.exec(`CREATE TRIGGER fails BEFORE UPDATE ON mission_parts WHEN OLD.mission='${one.id}'
    BEGIN SELECT RAISE(ABORT, 'broken'); END`);
  await h.wake(2 * day + hour);
  expect(await stateOf(h, one.id, one.part)).toBe("idle");
  expect(await stateOf(h, other.id, other.part)).toBe("resolved");
  expect(lastOf(h, one.session)).not.toMatchObject({ text: quietNotice });
  expect(h.logs.filter((line) => line.includes(one.id)).length).toBeGreaterThan(0);
  h.db.exec("DROP TRIGGER fails");
  await h.wake(quietLookMs);
  expect(await stateOf(h, one.id, one.part)).toBe("resolved");
});

test("a full disk puts it off for an hour", async () => {
  const db = new PatientDatabase(":memory:");
  for (const migration of migrations) migration.run(db);
  db.exec("INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted')");
  const h = setup({ db });
  onTestFinished(async () => {
    await h.sessions.close();
    db.close();
  });
  let free = Infinity;
  db.watchDisk({ free: () => free, log: () => {}, fail: vi.fn() });
  const { id, part } = await idle(h);
  await h.wake(quietWeekMs - 2 * hour);
  free = 0;
  await h.wake(2 * hour);
  expect(await stateOf(h, id, part)).toBe("idle");
  expect(h.logs.join("\n")).toContain("Could not resolve the quiet threads");
  free = Infinity;
  await h.wake(quietLookMs);
  expect(await stateOf(h, id, part)).toBe("resolved");
});

test("a project with an end is left alone", async () => {
  const h = setup();
  const { id, part } = await idle(h, ["Shop"], { goal: "One order", endless: false });
  await h.wake(3 * quietWeekMs);
  expect(await stateOf(h, id, part)).toBe("idle");
});

test("once the project has an end, what a quiet week resolved is looked at first", async () => {
  const h = setup();
  const { id, chief, part } = await idle(h);
  await h.wake(quietWeekMs + hour);
  await h.ask("missions.update", { id, goal: "One order", endless: false });
  await h.ask("sessions.send", { session: chief, text: "Are we there?" });
  const how = "One order";
  const answer = await h.call("mission_reached", { how }, chief);
  expect(answer).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
  expect(answer).toMatchObject({ error: expect.stringContaining(`“Shop” (part ${part})`) });
  await h.result("mission_reached", { how, checked: [part] }, chief);
  expect((await h.ask("missions.get", { id })).mission.state).toBe("reached");
});

test("nothing is looked at once the server closes", async () => {
  const h = setup();
  const { id, part } = await idle(h);
  await h.stop();
  h.clock.advance(quietWeekMs + hour);
  expect(new MissionStore(h.db).part(id, part)?.state).not.toBe("done");
});

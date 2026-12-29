import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { Schedule } from "@whaleshark/protocol";
import { goOnAfterMs } from "../cut-off.ts";
import { PatientDatabase, refuseWhenFull } from "../full-disk.ts";
import { MethodError } from "../method-error.ts";
import { migrations } from "../migrations.ts";
import { goOnText } from "./pause.ts";
import { MissionStore, newId } from "./store.ts";
import { settle } from "./test-missions.ts";
import { question, setup, sharedDatabase, type Harness } from "./test-pauses.ts";

const minute = 60_000;
const hour = 60 * minute;

const lastTurn = (h: Harness, session: string) => h.agentOf(session).turns.at(-1) ?? "";
const turns = (h: Harness, session: string) => h.agentOf(session).turns.length;
const cutThreads = "The pause cut off these threads:";

test("queued messages that the pause held go out, and those it cut off stay", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment", "Search"]);
  const [basket, payment, search] = threads as [string, string, string];
  h.report(basket, question);
  await h.ask("sessions.send", { session: basket, text: "Then the total", delivery: "queue" });
  await h.ask("sessions.send", { session: payment, text: "Then cards", delivery: "queue" });
  await h.end(search);
  await h.pauseAll(id, chief, payment);
  await h.end(basket);
  await h.wake(hour);
  expect([basket, payment].map((session) => h.data(session).queue?.count)).toEqual([1, 1]);

  await h.resume(id);
  expect(h.messages(basket).at(-1)).toBe("Then the total");
  expect(h.data(payment)).toMatchObject({ state: "stopped", queue: { count: 1 } });
  expect(h.data(search).state).toBe("done");
  expect(h.project(id).cutOff).toEqual([chief, payment]);
  await h.ask("missions.goOn", { id, sessions: [payment] });
  expect(h.messages(payment).at(-1)).toBe(goOnText);
  await h.end(payment);
  expect(h.messages(payment).at(-1)).toBe("Then cards");
});

test("a message that was about to go out stays queued, and goes out once the person says so", async () => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief, threads } = await before.begin(["Basket"]);
  const [basket] = threads as [string];
  await before.end(chief);
  before.report(basket, question);
  await before.ask("sessions.send", { session: basket, text: "The total", delivery: "queue" });
  await before.pauseAll(id);
  await before.end(basket);
  db.prepare(
    "INSERT INTO worktrees VALUES ('tree', 'p', ?, '/repo', '/tree', '/tree', 'tree', '{}', 'head', 'ready', 0, NULL, NULL)",
  ).run(basket);
  db.prepare("UPDATE sessions SET worktree_id='tree' WHERE id=?").run(basket);
  db.exec("UPDATE missions SET definition=json_remove(definition, '$.pausedAt')");

  let look = () => {};
  const looked = new Promise<boolean>((resolve) => (look = () => resolve(true)));
  const h = await setup({ db, isFolder: () => looked });
  h.clock.advance(1);
  await h.pauseAll(id);
  expect(await cutOffOf(h, id)).toEqual([basket]);
  look();
  await h.resume(id);
  await h.wake(1);
  expect(h.data(basket)).toMatchObject({ state: "done", queue: { count: 1 } });
  await h.ask("missions.goOn", { id });
  await vi.waitFor(() => expect(h.messages(basket).at(-1)).toBe("The total"));
  expect(h.messages(basket)).not.toContain(goOnText);
  expect(h.data(basket).queue?.count ?? 0).toBe(0);
  expect(h.project(id).cutOff).toEqual([]);
});

test("the coordinator is told the news as always, also when the pause cut it off", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.result("mission_reports", { each: true }, chief);
  await h.end(chief);
  await h.end(basket, "The basket works.");
  await h.wake();
  expect(lastTurn(h, chief)).toContain("The basket works.");
  await h.pauseAll(id, chief, payment);
  expect(h.project(id)).toMatchObject({ cutOff: [chief, payment], newsWaiting: 1 });

  await h.resume(id);
  expect(h.project(id)).toMatchObject({ cutOff: [chief, payment], newsWaiting: 0 });
  await h.wake(1);
  const told = lastTurn(h, chief);
  expect(told).toContain("The basket works.");
  expect(told).not.toContain("was stopped");
  expect(told).toContain(cutThreads);
  expect(told).toContain(`- “Payment” (session ${payment})`);
  expect(told).not.toContain(`- “Basket” (session ${basket})`);
  expect(h.project(id).cutOff).toEqual([payment]);
  await h.end(chief);
  expect(new MissionStore(h.db).news(id)).toEqual([]);
});

test("after a pause a thread that ended is still told together with those that work", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.end(basket, "The basket works.");
  await h.pauseAll(id, chief, payment);
  expect(h.project(id)).toMatchObject({ cutOff: [chief, payment], newsWaiting: 1 });
  await h.resume(id);
  await h.ask("missions.goOn", { id, sessions: [payment] });
  const before = turns(h, chief);
  await h.wake(minute);
  expect(turns(h, chief)).toBe(before);
  expect(h.project(id)).toMatchObject({ cutOff: [chief], newsWaiting: 0 });

  await h.end(payment, "Paying works.");
  await h.wake();
  expect(turns(h, chief)).toBe(before + 1);
  expect(lastTurn(h, chief)).toMatch(/The basket works\.[^]*Paying works\./);
});

test("rules that change in a pause reach a thread that waits for an answer after it", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const [basket] = threads as [string];
  h.report(basket, question);
  await settle();
  await h.pauseAll(id, chief);
  await h.ask("missions.update", { id, rules: "Use tabs." });
  expect(h.agentOf(basket).steers).toEqual([]);
  await h.resume(id);
  expect(h.agentOf(basket).steers).toMatchObject([{ text: expect.stringContaining("Use tabs.") }]);
});

test("a coordinator that the person stopped before the pause sleeps on", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const stopping = h.sessions.stop({ session: chief });
  await h.interrupted(chief);
  await stopping;
  await h.end(threads[0]!, "The basket works.");
  expect(h.project(id).newsWaiting).toBe(1);
  await h.pauseAll(id);
  await h.resume(id);
  const before = turns(h, chief);
  await h.wake(hour);
  expect(turns(h, chief)).toBe(before);
  expect(h.project(id)).toMatchObject({ cutOff: [], newsWaiting: 1 });
});

test("a failure before the pause does not delay the news after it", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  await h.end(threads[0]!, "The basket works.");
  await h.fail(chief);
  await h.pauseAll(id);
  await h.resume(id);
  await h.wake();
  expect(lastTurn(h, chief)).toContain("The basket works.");
});

test("a pause keeps the news that the person reopened the project", async () => {
  const h = await setup();
  const { id, chief, threads, parts } = await h.begin(["Basket"]);
  await h.end(threads[0]!);
  await h.result("mission_part", { parts: [{ part: parts[0], state: "done" }] }, chief);
  await h.result("mission_reached", { how: "It sells.", next: [] }, chief);
  await h.ask("missions.update", { id, goal: "People can also return things." });
  await h.pauseAll(id, chief);
  await h.resume(id);
  await h.wake();
  expect(lastTurn(h, chief)).toContain("The person reopened the project.");
});

test("pausing and resuming twice at once changes nothing twice", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const replies = [await h.pause(id), await h.pause(id)];
  const { pausedAt, updatedAt } = h.project(id);
  h.clock.advance(1000);
  await h.interrupted(chief, ...threads);
  for (const reply of replies) expect((await reply()).result?.mission.pausedAt).toBe(pausedAt);
  expect(h.project(id)).toMatchObject({ cutOff: [chief, ...threads], updatedAt });
  await h.ask("missions.pause", { id, paused: true });
  expect(h.project(id)).toMatchObject({ pausedAt, updatedAt });
  expect((await h.resume(id)).pausedAt).toBeNull();
  const resumed = h.project(id);
  h.clock.advance(1000);
  expect((await h.resume(id)).updatedAt).toBe(resumed.updatedAt);
  expect(h.project(id)).toEqual(resumed);
});

test("the coordinator learns of the cut off threads once its turn ends well", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.pauseAll(id, chief, basket, payment);
  await h.resume(id);
  await h.ask("sessions.send", { session: chief, text: "What is there?" });
  expect(lastTurn(h, chief)).toContain(basket);
  expect(lastTurn(h, chief)).toContain(payment);
  expect(lastTurn(h, chief)).toContain("Do not start them again");
  await h.fail(chief);
  await h.ask("missions.goOn", { id, sessions: [payment] });
  await h.ask("sessions.send", { session: chief, text: "And now?" });
  expect(lastTurn(h, chief)).toContain(basket);
  expect(lastTurn(h, chief)).not.toContain(`(session ${payment})`);
  await h.end(chief);
  await h.ask("sessions.send", { session: chief, text: "Fine" });
  expect(lastTurn(h, chief)).toBe("Fine");
  await h.end(chief);

  h.report(chief, { type: "conversation-gone" });
  await settle();
  await h.ask("sessions.send", { session: chief, text: "Again" });
  expect(lastTurn(h, chief)).toContain("You run the chat of a project");
  expect(lastTurn(h, chief)).toContain(`- “Basket” (session ${basket})`);
});

test("going on takes all, or some, and each once", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment", "Search"], { maxSessions: 3 });
  const [basket, payment, search] = threads as [string, string, string];
  await h.pauseAll(id, chief, ...threads);
  await h.resume(id);
  await h.ask("missions.update", { id, maxSessions: 1 });
  await h.ask("missions.goOn", { id, sessions: [payment, payment, "unknown"] });
  expect(h.messages(payment).filter((text) => text === goOnText)).toHaveLength(1);
  expect(h.itemsOf(payment).findLast(({ kind }) => kind === "user")).not.toHaveProperty("from");
  expect(h.project(id).cutOff).toEqual([chief, basket, search]);

  const all = [await h.send("missions.goOn", { id }), await h.send("missions.goOn", { id })];
  for (const reply of all) expect((await reply()).result).toEqual({});
  await h.ask("missions.goOn", { id, sessions: [basket] });
  for (const session of [chief, ...threads]) {
    expect(h.data(session).state).toBe("working");
    expect(h.messages(session).filter((text) => text === goOnText)).toHaveLength(1);
  }
  expect(lastTurn(h, chief)).not.toContain(cutThreads);
  expect(h.project(id).cutOff).toEqual([]);
});

test("one that is refused stays cut off, and the others go on", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.pauseAll(id, chief, basket, payment);
  await h.resume(id);
  const send = h.sessions.send.bind(h.sessions);
  const refusal = vi.spyOn(h.sessions, "send").mockImplementation((params) => {
    if (params.session !== basket) return send(params);
    throw new MethodError("agent_unavailable", "It is not there");
  });
  expect(await h.refused("missions.goOn", { id })).toBe("agent_unavailable");
  refusal.mockRestore();
  expect([chief, payment].map((session) => h.data(session).state)).toEqual(["working", "working"]);
  expect(h.project(id).cutOff).toEqual([basket]);
  expect(lastTurn(h, chief)).toContain(`- “Basket” (session ${basket})`);
  await h.ask("missions.goOn", { id });
  expect(h.data(basket).state).toBe("working");
});

test("news is counted while the coordinator sleeps, and told on the word of the person", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.end(basket, "The basket works.");
  expect(h.project(id).newsWaiting).toBe(0);
  const { updatedAt } = h.project(id);
  const stopping = h.sessions.stop({ session: chief });
  await h.interrupted(chief);
  await stopping;
  expect(h.project(id)).toMatchObject({ newsWaiting: 1, updatedAt });
  await h.result("mission_tell", { text: "Cards are next." }, payment);
  await h.result("mission_tell", { text: "Then cash." }, payment);
  expect(h.project(id)).toMatchObject({ newsWaiting: 2, updatedAt });

  const before = turns(h, chief);
  const both = [
    await h.send("missions.tellNews", { id }),
    await h.send("missions.tellNews", { id }),
  ];
  for (const reply of both) expect((await reply()).result).toEqual({});
  expect(turns(h, chief)).toBe(before + 1);
  expect(lastTurn(h, chief)).toMatch(/The basket works\.[^]*Cards are next\.[^]*Then cash\./);
  expect(h.project(id).newsWaiting).toBe(0);
  await h.ask("missions.tellNews", { id });
  await h.end(chief);
  await h.ask("missions.tellNews", { id });
  await h.wake(hour);
  expect(turns(h, chief)).toBe(before + 1);
  await h.end(payment, "Paying works.");
  await h.wake();
  expect(lastTurn(h, chief)).toContain("Paying works.");
});

test("the news can be told right after a failure, and a refused start keeps it", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  await h.end(threads[0]!, "The basket works.");
  await h.fail(chief);
  const refusal = vi.spyOn(h.sessions, "send").mockImplementationOnce(() => {
    throw new MethodError("agent_unavailable", "It is not there");
  });
  expect(await h.refused("missions.tellNews", { id })).toBe("agent_unavailable");
  refusal.mockRestore();
  expect(new MissionStore(h.db).news(id)).toHaveLength(1);
  const before = turns(h, chief);
  await h.ask("missions.tellNews", { id });
  expect(turns(h, chief)).toBe(before + 1);
  expect(lastTurn(h, chief)).toContain("The basket works.");
});

test.each([
  ["with an open question", true],
  ["in the middle of pausing", false],
])("a restart of a paused project %s starts nothing, also after resuming", async (_, asks) => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief, threads } = await before.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  for (const session of [chief, basket])
    before.report(session, { type: "reference", reference: session });
  await before.end(payment, "Paying works.");
  before.clock.advance(1000);
  if (asks) {
    for (const session of [chief, basket]) before.report(session, question);
    await settle();
    await before.pauseAll(id);
    expect(before.project(id).cutOff).toEqual([]);
  } else await before.pause(id);

  const shown = [];
  for (let i = 0; i < 2; i++) {
    const after = await setup({ db });
    after.clock.advance(2000 + i);
    await after.wake(goOnAfterMs * 3);
    expect(after.agent.opened).toEqual([]);
    expect(after.data(basket).state).toBe("stopped");
    const { mission } = await after.ask("missions.get", { id });
    expect(mission.pausedAt).not.toBeNull();
    shown.push(new MissionStore(db).news(id), await cutOffOf(after, id));
  }
  expect(shown.slice(2)).toEqual(shown.slice(0, 2));
  expect(shown[0]).toMatchObject([{ kind: "done", session: payment }]);
  expect(shown[1]).toEqual([chief, basket]);

  const resumed = await setup({ db });
  resumed.clock.advance(minute);
  await resumed.resume(id);
  expect(resumed.data(basket).state).toBe("stopped");
  const later = await setup({ db });
  later.clock.advance(minute);
  await later.wake(goOnAfterMs * 3);
  expect(later.data(basket).state).toBe("stopped");
  expect(lastTurn(later, chief)).toContain("Paying works.");
  await later.ask("missions.goOn", { id });
  expect(later.data(basket).state).toBe("working");
  expect(await cutOffOf(later, id)).toEqual([]);
});

/** Makes the server publish the project once more, as a client that comes later reads it. */
async function cutOffOf(h: Harness, id: string) {
  await h.ask("missions.seen", { id, at: h.clock.now() });
  return h.project(id).cutOff;
}

test("a project paused at rest is found at rest after a restart", async () => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief, threads } = await before.begin(["Basket"]);
  for (const session of [chief, ...threads]) await before.end(session);
  await before.pauseAll(id);
  const after = await setup({ db });
  after.clock.advance(minute);
  await after.wake(hour);
  expect(after.agent.opened).toEqual([]);
  expect(await cutOffOf(after, id)).toEqual([]);
  expect(after.project(id).newsWaiting).toBe(1);
  await after.resume(id);
  await after.wake(1);
  expect(turns(after, chief)).toBe(1);
});

test("what the restart ended stays stopped when it cannot be marked", async () => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief } = await before.begin([]);
  before.report(chief, question);
  await before.pauseAll(id);
  db.exec(`CREATE TRIGGER broken BEFORE INSERT ON mission_cut_off
    BEGIN SELECT RAISE(ABORT, 'The disk is broken'); END`);

  const after = await setup({ db });
  after.clock.advance(minute);
  await after.wake(goOnAfterMs * 3);
  expect(after.logs).toContainEqual(expect.stringContaining("The disk is broken"));
  expect(after.data(chief).state).toBe("stopped");
  expect(after.agent.opened).toEqual([]);
  expect(await after.refused("sessions.send", { session: chief, text: "Go" })).toBe(
    "project_paused",
  );
});

test("marks of sessions that worked under an older server are dropped, and what runs is stopped", async () => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief, threads } = await before.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await before.pauseAll(id, chief, basket, payment);
  const worked = db.prepare(
    "UPDATE sessions SET last_activity=last_activity+1000, state=? WHERE id=?",
  );
  worked.run("done", basket);
  worked.run("working", payment);
  const after = await setup({ db });
  after.clock.advance(minute);
  expect(after.data(payment).state).toBe("stopped");
  expect(await cutOffOf(after, id)).toEqual([chief, payment]);
});

test("a paused project can be archived, and comes back paused", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  h.report(threads[0]!, question);
  await settle();
  await h.pauseAll(id, chief);
  const archiving = await h.send("missions.archive", { id, archived: true });
  await h.interrupted(threads[0]!);
  expect((await archiving()).error).toBeUndefined();
  expect(h.project(id)).toMatchObject({ cutOff: [], newsWaiting: 0 });
  for (const [method, params] of [
    ["missions.pause", { id, paused: false }],
    ["missions.goOn", { id }],
    ["missions.tellNews", { id }],
  ] as const) {
    expect(await h.refused(method, params)).toBe("session_archived");
    expect(await h.refused(method, { ...params, id: newId() })).toBe("not_found");
  }
  await h.ask("missions.archive", { id, archived: false });
  expect(h.project(id)).toMatchObject({ cutOff: [chief], pausedAt: expect.any(Number) });
  expect(await h.refused("sessions.send", { session: chief, text: "Go" })).toBe("project_paused");
});

test("a full disk refuses a pause and changes nothing", async () => {
  const db = new PatientDatabase(":memory:");
  for (const migration of migrations) migration.run(db);
  db.exec("INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted')");
  const h = await setup({ db });
  onTestFinished(async () => {
    await h.sessions.close();
    db.close();
  });
  let free = Infinity;
  db.watchDisk({ free: () => free, log: () => {}, fail: vi.fn() });
  const { id, chief } = await h.begin([]);
  const before = h.project(id);
  free = 0;
  for (const [method, params] of [
    ["missions.pause", { id, paused: true }],
    ["missions.goOn", { id }],
    ["missions.tellNews", { id }],
  ] as const) {
    expect(await h.refused(method, params)).toBe("storage_full");
    const handlers = refuseWhenFull({ [method]: vi.fn() }, () => db.isFull());
    expect(() => handlers[method]!()).toThrow(/disk is full/);
  }
  expect(h.project(id)).toEqual(before);
  expect(h.agentOf(chief).interrupts).toBe(0);
});

test("a report that comes in the pause waits in the queue and is never lost", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  const job = () => ({
    id: "job",
    message: () => "The build ended.",
    check: () => {},
    accepted: vi.fn(),
  });
  await h.end(basket);
  await h.pauseAll(id, chief, payment);
  for (const session of [basket, payment]) await h.sessions.reportJob(session, job());
  await h.wake(hour);
  for (const session of [basket, payment])
    expect(h.sessions.queue({ session }).entries).toMatchObject([{ text: "The build ended." }]);
  await h.resume(id);
  expect(h.messages(basket).at(-1)).toBe("The build ended.");
  expect(h.data(payment).state).toBe("stopped");
  await h.sessions.reportJob(payment, job());
  expect(h.data(payment)).toMatchObject({ state: "stopped", queue: { count: 2 } });
});

test("a thread that waits for an answer can be resolved in the pause", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const [basket] = threads as [string];
  h.report(basket, question);
  await settle();
  await h.pauseAll(id, chief);
  const [part] = (await h.ask("missions.get", { id })).parts;
  const resolved = h.ask("missions.changeThread", { id, thread: part!.id, resolved: true });
  await h.interrupted(basket);
  await resolved;
  expect(h.data(basket)).toMatchObject({ state: "stopped", request: null });
  expect(h.project(id)).toMatchObject({ cutOff: [chief], needsYou: 0 });
  expect(h.messages(basket)).toHaveLength(1);
});

test("a thread that is resolved in the pause is no longer cut off, and one opened again is", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.pauseAll(id, chief, basket, payment);
  const [part] = (await h.ask("missions.get", { id })).parts;
  const resolve = (resolved: boolean) =>
    h.ask("missions.changeThread", { id, thread: part!.id, resolved });
  await resolve(true);
  expect(h.project(id).cutOff).toEqual([chief, payment]);
  await h.resume(id);
  await h.ask("missions.goOn", { id });
  expect(h.data(basket).state).toBe("stopped");
  await resolve(false);
  expect(h.project(id).cutOff).toEqual([basket]);
  expect(h.messages(chief).at(-1)).not.toContain(basket);
});

const limited = async () => {
  const h = await setup({ limitStop: true });
  const project = await h.begin(["Basket"]);
  const [basket] = project.threads as [string];
  await h.end(project.chief);
  return { h, ...project, basket };
};
const reach = (h: Harness, session: string) => h.fail(session, { resetsAt: h.clock.now() + hour });
const automatic = (h: Harness, session: string) =>
  h.itemsOf(session).filter((item) => item.kind === "user" && item.automatic === "limit-reset");

test("a thread that reaches a limit goes on once after it, whatever the computer is set to", async () => {
  const { h, id, basket } = await limited();
  await h.ask("settings.update", { continueAfterLimit: true });
  await reach(h, basket);
  await h.ask("settings.update", { continueAfterLimit: false });
  expect(h.data(basket).limitWait?.action).toBe("continue");
  expect((await h.ask("missions.get", { id })).mission.continueAfterLimit).toBe(true);
  await h.wake(hour + minute);
  expect(h.data(basket).state).toBe("working");
  await h.end(basket);
  await h.wake(hour);
  expect(automatic(h, basket)).toHaveLength(1);
});

test("a wait for a limit survives a restart", async () => {
  const { h, basket } = await limited();
  await reach(h, basket);
  const after = await setup({ db: h.db, limitStop: true });
  await after.wake(hour + minute);
  expect(automatic(after, basket)).toHaveLength(1);
});

test("a project that has it turned off stands still at a limit", async () => {
  const { h, id, basket } = await limited();
  await h.ask("settings.update", { continueAfterLimit: true });
  const outside = await h.running();
  await reach(h, basket);
  await reach(h, outside);
  const changed = { id, continueAfterLimit: false, ifUnchanged: { continueAfterLimit: true } };
  expect((await h.ask("missions.update", changed)).mission.continueAfterLimit).toBe(false);
  expect(await h.refused("missions.update", changed)).toBe("conflict");
  expect(h.data(basket).limitWait?.action).toBe("none");
  expect(h.data(outside).limitWait?.action).toBe("continue");
  await h.ask("sessions.send", { session: basket, text: "Try again" });
  await reach(h, basket);
  expect(h.data(basket).limitWait?.action).toBe("none");
  await h.wake(2 * hour);
  expect(automatic(h, basket)).toEqual([]);
  expect(automatic(h, outside)).toHaveLength(1);
});

test("a pause takes back a wait for a limit, and going on waits again or begins", async () => {
  const { h, id, basket } = await limited();
  await reach(h, basket);
  await h.pauseAll(id);
  expect(h.project(id).cutOff).toEqual([basket]);
  expect(h.data(basket).limitWait?.action).toBe("none");
  await h.resume(id);
  await h.ask("missions.goOn", { id });
  expect(h.data(basket).limitWait?.action).toBe("continue");
  expect(h.project(id).cutOff).toEqual([]);
  await h.pauseAll(id);
  await h.wake(2 * hour);
  expect(automatic(h, basket)).toEqual([]);
  await h.resume(id);
  await h.ask("missions.goOn", { id });
  expect(h.messages(basket).at(-1)).toBe(goOnText);
});

const automation = async (
  h: Harness,
  session: string,
  time: Schedule["trigger"]["time"] = { kind: "every", minutes: 15 },
) => {
  const { schedule } = await h.sessions.schedules!.create({
    name: "Check",
    prompt: "Look at the shop",
    enabled: true,
    trigger: { kind: "time", time },
    target: { kind: "self", session },
  });
  return schedule.id;
};

test("automations of a paused project are skipped, and go on at their next time", async () => {
  const h = await setup();
  const schedules = h.sessions.schedules!;
  const { id, chief } = await h.begin([]);
  await h.end(chief);
  const outside = h.start();
  const own = await automation(h, chief);
  const once = await automation(h, chief, { kind: "once", at: h.clock.now() + minute });
  const other = await automation(h, outside);
  const made = await schedules.create(
    {
      name: "Made by the project",
      prompt: "Look",
      enabled: true,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "new", project: "p", agent: "test" },
    },
    { kind: "agent", session: chief },
  );
  await h.pauseAll(id);
  expect(() => schedules.runNow(own)).toThrow("This project is paused.");
  expect(schedules.runs({ id: own }).runs).toEqual([]);
  await h.wake(16 * minute);
  for (const key of [own, once, made.schedule.id])
    expect(schedules.runs({ id: key }).runs).toMatchObject([
      { outcome: "skipped", reason: "the project is paused", session: null },
    ]);
  expect(schedules.runs({ id: other }).runs).toMatchObject([{ outcome: "sent" }]);
  expect(schedules.get(once).schedule).toMatchObject({
    enabled: false,
    disabledReason: "its time passed while the project was paused",
  });
  const { nextDueAt, enabled } = schedules.get(own).schedule;
  expect(enabled).toBe(true);
  await h.resume(id);
  const before = h.messages(chief).length;
  await h.wake(nextDueAt! - h.clock.now() - 1);
  expect(h.messages(chief).length).toBe(before);
  await h.wake(1);
  expect(h.messages(chief).length).toBe(before + 1);
});

test("a check script does not run in a pause, and one that ran into it delivers nothing", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-pause-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const db = sharedDatabase();
  db.prepare("UPDATE projects SET path=? WHERE id='p'").run(folder);
  const h = await setup({ db });
  const schedules = h.sessions.schedules!;
  const { id, chief } = await h.begin([]);
  await h.end(chief);
  const script = `echo x >> '${folder}/ran'; while [ ! -e '${folder}/go' ]; do sleep 0.01; done; echo work`;
  const { schedule } = await schedules.create({
    name: "Check",
    prompt: "Look at the shop",
    enabled: true,
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    target: { kind: "self", session: chief },
    script,
  });
  const ran = () =>
    existsSync(join(folder, "ran")) ? readFileSync(join(folder, "ran"), "utf8") : "";
  const latest = () => schedules.runs({ id: schedule.id }).runs[0];
  await h.wake(15 * minute);
  await vi.waitFor(() => expect(ran()).toBe("x\n"));
  await h.pauseAll(id);
  writeFileSync(join(folder, "go"), "");
  await vi.waitFor(() => expect(latest()?.outcome).toBe("skipped"));
  expect(latest()?.reason).toBe("the project is paused");
  await h.wake(15 * minute);
  expect(latest()).toMatchObject({ outcome: "skipped", reason: "the project is paused" });
  expect(schedules.runs({ id: schedule.id }).runs).toHaveLength(2);
  expect(ran()).toBe("x\n");
  expect(h.messages(chief)).toHaveLength(1);
});

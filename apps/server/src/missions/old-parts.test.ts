import { expect, test } from "vite-plus/test";
import { missionLimits } from "@whaleshark/protocol";
import { activeWatches, saveWatch } from "../watch-state.ts";
import { newsQuietMs } from "./hold.ts";
import { MissionStore, newId } from "./store.ts";
import { fullPlan, leaving, type Resting } from "./old-parts.ts";
import {
  begin,
  type Harness,
  launchPart,
  savePull,
  settle,
  setup,
  watchThreads,
  writeParts,
  addParts,
} from "./test-missions.ts";

const rest = (id: string, since: number, isNeeded = false): Resting => ({ id, since, isNeeded });
const names = (count: number) => Array.from({ length: count }, (_, at) => `p${at}`);
const facts = {
  plan: names(fullPlan),
  adds: 1,
  back: 0,
  starts: 0,
  resting: [] as Resting[],
  held: new Set<string>(),
};

test("the one at rest longest goes first, then the one made first", () => {
  const resting = [rest("p1", 5), rest("p2", 3), rest("p3", 3), rest("p4", 9)];
  expect(leaving({ ...facts, adds: 3, resting })).toEqual(["p2", "p3", "p1"]);
});

test("one that is still needed goes when no other is left", () => {
  const resting = [rest("p1", 1, true), rest("p2", 9), rest("p3", 2, true)];
  expect(leaving({ ...facts, resting })).toEqual(["p2"]);
  expect(leaving({ ...facts, adds: 2, resting })).toEqual(["p2", "p1"]);
});

test("no more go than the change needs", () => {
  const resting = names(fullPlan).map((id, at) => rest(id, at));
  expect(leaving({ ...facts, plan: names(fullPlan - 1), resting })).toEqual([]);
  expect(leaving({ ...facts, plan: names(fullPlan - 1), adds: 2, resting })).toEqual(["p0"]);
  expect(leaving({ ...facts, plan: names(300), resting })).toHaveLength(121);
  expect(leaving({ ...facts, plan: names(300), adds: 0, resting })).toEqual([]);
});

test("the last of the plan goes only for one behind it, after all others", () => {
  const last = `p${fullPlan - 1}`;
  const resting = [rest("p1", 9, true), rest(last, 1)];
  expect(leaving({ ...facts, adds: 2, resting })).toEqual(["p1", last]);
  expect(leaving({ ...facts, adds: 0, back: 1, resting: [rest(last, 1)] })).toEqual([]);
});

test("what is held stays, and a thread that is being started needs a place", () => {
  const resting = [rest("p1", 1), rest("p2", 2)];
  expect(leaving({ ...facts, resting, held: new Set(["p1"]) })).toEqual(["p2"]);
  expect(() => leaving({ ...facts, resting: [rest("p1", 1)], starts: 1 })).toThrow(
    /^180 threads of this project are open/,
  );
});

test("what comes back may fill the plan to 200, and what is added only to 180", () => {
  const full = { ...facts, plan: names(missionLimits.parts - 1), adds: 0 };
  expect(leaving({ ...full, back: 1 })).toEqual([]);
  expect(() => leaving({ ...full, back: 2 })).toThrow(/too many open threads/);
  expect(() => leaving({ ...full, adds: 1 })).toThrow(/^199 threads of this project are open/);
});

interface Started {
  thread: string;
  session: { id: string };
}

const startThread = async (h: Harness, chief: string, title: string) => {
  const input = { title, text: `Do ${title}` };
  const { thread, session } = await h.result<Started>("mission_start_session", input, chief);
  await settle();
  return { id: thread, session: session.id };
};
const refused = async (h: Harness, chief: string, tool: string, input: object) => {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};
const change = (h: Harness, id: string, thread: string, to: object) =>
  h.ask("missions.changeThread", { id, thread, ...to });
const planOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).parts;
const idsOf = async (h: Harness, id: string) => (await planOf(h, id)).map((part) => part.id);
const tableOf = (h: Harness, table: string) =>
  h.db.prepare(`SELECT * FROM ${table} ORDER BY mission, position`).all();
const oldIds = (h: Harness) => tableOf(h, "mission_old_parts").map(({ id }) => id);
const send = (h: Harness, session: string, text: string) =>
  h.ask("sessions.send", { session, text });

async function allThreads(h: Harness, id: string) {
  const pages = [];
  let before: number | undefined;
  do {
    const page = await h.ask("missions.threads", { id, ...(before !== undefined && { before }) });
    pages.push(page.threads);
    before = page.next ?? undefined;
  } while (before !== undefined);
  return pages;
}

const suggestion = (title: string, more: object = {}) => ({
  title,
  about: `About ${title}`,
  text: `Do ${title}`,
  ...more,
});

/** A project whose plan is full, with a first thread that has a session and is at rest longest. */
async function full(h: Harness, changes: object = {}, state: "done" | "next" = "done") {
  const { id, chief } = await begin(h, changes);
  const first = await startThread(h, chief, "First");
  await h.end(first.session, "It is there.");
  await h.end(chief);
  await change(h, id, first.id, { resolved: true });
  h.clock.advance(1000);
  const others = writeParts(h, id, fullPlan - 1, { state });
  return { id, chief, first, others };
}

/** The same project after the first thread made room for another. */
async function grown(h: Harness, changes: object = {}, state: "done" | "next" = "done") {
  const project = await full(h, changes, state);
  const [added] = await addParts(h, project.chief, "New");
  expect(oldIds(h)).toEqual([project.first.id]);
  return { ...project, added: added! };
}

test("a project of 300 threads is read as a whole and goes on as if it were new", async () => {
  const before = setup();
  const { id, chief } = await begin(before);
  await before.end(chief);
  const done = writeParts(before, id, 290);
  const open = writeParts(before, id, 10, { state: "next", title: "Open" });
  new MissionStore(before.db).old.leave(id, done.slice(0, 120), before.clock.now());

  const h = setup({ db: before.db });
  const threads = await watchThreads(h);
  expect(await idsOf(h, id)).toEqual([...done.slice(120), ...open]);
  const pages = await allThreads(h, id);
  expect(pages.map((page) => page.length)).toEqual([100, 100, 100]);
  expect(pages.flat().map((thread) => thread.id)).toEqual([...done, ...open].reverse());
  expect(threads.first.size).toBe(60);
  const { id: thread, session } = await startThread(h, chief, "Another");
  expect(h.data(session).mission).toEqual({ id, part: thread });
  expect((await idsOf(h, id)).at(-1)).toBe(thread);
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
  expect((await allThreads(h, id)).map((page) => page.length)).toEqual([100, 100, 100, 1]);
});

const waysToAdd: Record<string, (h: Harness, chief: string) => Promise<unknown>> = {
  "a start with a title": (h, chief) => startThread(h, chief, "Added"),
  mission_part: (h, chief) => addParts(h, chief, "Added"),
  mission_suggest: (h, chief) =>
    h.result("mission_suggest", { threads: [suggestion("Added")] }, chief),
};

test.each(Object.entries(waysToAdd))("%s moves one thread and no more", async (_, add) => {
  const h = setup();
  const { id, chief, first, others } = await full(h);
  const position = h.db.prepare("SELECT * FROM mission_parts WHERE id=?").get(first.id);
  const threads = await watchThreads(h);
  const { updatedAt } = (await h.ask("missions.get", { id })).mission;
  h.clock.advance(5);
  await add(h, chief);
  await settle();
  const parts = await planOf(h, id);
  expect(parts.map((part) => part.id).slice(0, -1)).toEqual(others);
  expect(parts.at(-1)?.title).toBe("Added");
  expect(tableOf(h, "mission_old_parts")).toEqual([{ ...position, moved_at: h.clock.now() }]);
  expect(threads.sent().filter((sent) => sent.id !== parts.at(-1)!.id)).toEqual([]);
  expect((await h.ask("missions.get", { id })).mission.updatedAt).toBeGreaterThan(updatedAt);
});

test("a move does not change the time of the project a second time", async () => {
  const h = setup();
  const { chief } = await full(h);
  const { missions } = await watchThreads(h);
  const before = missions().length;
  h.clock.advance(5);
  await addParts(h, chief, "Added");
  const times = missions()
    .slice(before)
    .map((one) => one.data.updatedAt);
  expect(new Set(times)).toEqual(new Set([h.clock.now()]));
});

test("a thread that waits in line because nothing more may work makes room too", async () => {
  const h = setup();
  const { id, chief, first } = await full(h, { maxSessions: 1 });
  const [other] = await addParts(h, chief, "Works");
  await launchPart(h, chief, other!);
  const input = { title: "Kept", text: "Go" };
  expect(await h.result("mission_start_session", input, chief)).toMatchObject({ waits: true });
  const parts = await planOf(h, id);
  expect(parts).toHaveLength(fullPlan);
  expect(parts.at(-1)).toMatchObject({ title: "Kept", detail: "Go" });
  expect(oldIds(h)).toHaveLength(2);
  expect(oldIds(h)[0]).toBe(first.id);
});

test("a call that adds and drops counts as a whole", async () => {
  const h = setup();
  const { id, chief, others } = await full(h);
  const drop = { part: others[5], state: "dropped" };
  await h.result("mission_part", { parts: [{ title: "Added" }, drop] }, chief);
  expect(oldIds(h)).toEqual([]);
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
  await h.result(
    "mission_part",
    { parts: [{ title: "One" }, { title: "Two" }, { part: others[6], state: "dropped" }] },
    chief,
  );
  expect(oldIds(h)).toHaveLength(1);
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
});

test("a thread that is not done stays, also when its session is archived, and so does a named one", async () => {
  const h = setup();
  const { id, chief, first } = await full(h, {}, "next");
  const store = new MissionStore(h.db);
  expect(oldIds(h)).toEqual([]);
  await h.ask("missions.changeThread", { id, thread: first.id, resolved: false });
  await h.ask("sessions.archive", { session: first.session, archived: true });
  expect(await refused(h, chief, "mission_part", { parts: [{ title: "More" }] })).toMatch(
    /^limit_reached: 180 threads/,
  );
  store.savePart(id, { ...store.part(id, first.id)!, state: "done" });
  expect(
    await refused(h, chief, "mission_part", {
      parts: [{ title: "More" }, { part: first.id, note: "Named" }],
    }),
  ).toMatch(/^limit_reached: 180 threads/);
  await addParts(h, chief, "More");
  expect(oldIds(h)).toEqual([first.id]);
});

test.each(["working", "checking"])(
  "a %s thread makes room after its conversation is deleted and keeps its history",
  async (state) => {
    const h = setup();
    const { id, chief, first } = await full(h, {}, "next");
    await change(h, id, first.id, { resolved: false });
    const note = "The prices are ready";
    await h.result("mission_part", { parts: [{ part: first.id, state, note }] }, chief);
    await h.ask("sessions.archive", { session: first.session, archived: true });
    h.sessions.deleteArchived(first.session);
    await settle();
    expect((await planOf(h, id))[0]).toMatchObject({ id: first.id, state, session: null });
    const read = async () => (await allThreads(h, id)).flat().find((one) => one.id === first.id);
    const before = await read();
    expect(before).toMatchObject({
      state: "resolved",
      session: null,
      about: note,
      resolvedBy: null,
    });
    await addParts(h, chief, "New");
    expect(oldIds(h)).toEqual([first.id]);
    expect(await idsOf(h, id)).toHaveLength(fullPlan);
    expect(await read()).toEqual(before);
    expect(await progress(h, id)).toEqual({ done: 1, total: fullPlan + 1 });
  },
);

test("a resolved thread in which something runs again stays", async () => {
  const h = setup();
  const { id, chief, first } = await full(h, {}, "next");
  await change(h, id, first.id, { resolved: false });
  await send(h, first.session, "Go on");
  const store = new MissionStore(h.db);
  store.savePart(id, { ...store.part(id, first.id)!, state: "done" });
  expect(await refused(h, chief, "mission_start_session", { title: "More", text: "Go" })).toMatch(
    /^limit_reached/,
  );
  await h.end(first.session);
  await startThread(h, chief, "More");
  expect(oldIds(h)).toEqual([first.id]);
});

test("one with an open pull request, and one that an ask names, go after the others", async () => {
  const h = setup();
  const { chief, first, others } = await full(h);
  savePull(h, first.session)("open");
  await h.result("mission_ask", { text: "Keep it?", part: others[0] }, chief);
  await addParts(h, chief, "One");
  expect(oldIds(h)).toEqual([others[1]]);
});

test("a suggestion that was turned down leaves like a resolved thread and is not in the count", async () => {
  const h = setup();
  const { id, chief, first, others } = await full(h, {}, "next");
  await addParts(h, chief, "One");
  await change(h, id, others[3]!, { dismissed: true });
  await addParts(h, chief, "Two");
  expect(oldIds(h)).toEqual([first.id, others[3]]);
  const mission = h.sessions.read({ sessions: [chief] }).sessions[0]!.data.mission;
  expect(mission).toMatchObject({ id });
  expect(await progress(h, id)).toEqual({ done: 1, total: fullPlan + 1 });
  await change(h, id, others[3]!, { dismissed: false });
  expect(await progress(h, id)).toEqual({ done: 1, total: fullPlan + 2 });
  expect((await idsOf(h, id)).indexOf(others[3]!)).toBe(3);
});

async function progress(h: Harness, id: string) {
  const { missions } = await watchThreads(h);
  const { done, total } = missions().findLast((one) => one.id === id)!.data;
  return { done, total };
}

test("180 open ones refuse another in plain words, and one that is resolved makes room", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  writeParts(h, id, fullPlan - 1, { state: "next" });
  const last = await startThread(h, chief, "Last");
  await h.end(last.session);
  const opened = h.agent.opened.length;
  const sessions = () => h.db.prepare("SELECT id FROM sessions").all().length;
  const count = sessions();
  const before = tableOf(h, "mission_parts");
  for (const [tool, input] of [
    ["mission_start_session", { title: "More", text: "Go" }],
    ["mission_part", { parts: [{ title: "More" }] }],
    ["mission_suggest", { threads: [suggestion("More")] }],
  ] as const)
    expect(await refused(h, chief, tool, input)).toMatch(
      /^limit_reached: 180 threads of this project are open/,
    );
  expect(h.agent.opened).toHaveLength(opened);
  expect(sessions()).toBe(count);
  expect(tableOf(h, "mission_parts")).toEqual(before);
  await h.result("mission_resolve", { threads: [last.id], resolved: true }, chief);
  const more = await startThread(h, chief, "More");
  expect((await idsOf(h, id)).at(-1)).toBe(more.id);
  expect(oldIds(h)).toEqual([last.id]);
});

test("a refused call and a start that fails move nothing", async () => {
  const h = setup();
  const { chief, others } = await full(h);
  const before = tableOf(h, "mission_parts");
  await refused(h, chief, "mission_part", {
    parts: [{ title: "Added" }, { part: newId(), note: "Nobody" }],
  });
  await refused(h, chief, "mission_start_session", {
    title: "Added",
    text: "Go",
    model: "no-such-model",
  });
  await refused(h, chief, "mission_suggest", {
    threads: [suggestion("Added"), suggestion("Bad", { thread: others[0] })],
  });
  h.db.exec(`CREATE TRIGGER fails BEFORE INSERT ON mission_sessions
    BEGIN SELECT RAISE(ABORT, 'broken'); END`);
  await refused(h, chief, "mission_start_session", { title: "Added", text: "Go" });
  h.db.exec("DROP TRIGGER fails");
  expect(tableOf(h, "mission_parts")).toEqual(before);
  expect(oldIds(h)).toEqual([]);
});

test("a project that begins with 195 open ones takes everything that adds nothing", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const open = writeParts(h, id, 195, { state: "next" });
  await h.result("mission_part", { parts: [{ part: open[0], note: "Soon" }] }, chief);
  const session = await launchPart(h, chief, open[1]!);
  await h.end(session);
  expect(await refused(h, chief, "mission_part", { parts: [{ title: "More" }] })).toMatch(
    /^limit_reached: 195 threads/,
  );
  const drops = (parts: string[]) => parts.map((part) => ({ part, state: "dropped" }));
  expect(
    await refused(h, chief, "mission_part", {
      parts: [{ title: "More" }, ...drops(open.slice(2, 17))],
    }),
  ).toMatch(/^limit_reached: 180 threads/);
  await h.result(
    "mission_part",
    { parts: [{ title: "More" }, ...drops(open.slice(2, 18))] },
    chief,
  );
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
});

test("a thread is the same before and after it left the plan", async () => {
  const h = setup();
  const { id, chief, first } = await full(h);
  savePull(h, first.session)("merged");
  const session = h.data(first.session);
  const [before] = (await allThreads(h, id)).flat().filter((one) => one.id === first.id);
  const { threads: used } = await h.ask("missions.usage", { id, thread: first.id });
  await addParts(h, chief, "New");
  expect(await idsOf(h, id)).not.toContain(first.id);
  const [after, ...twice] = (await allThreads(h, id)).flat().filter((one) => one.id === first.id);
  expect(after).toEqual(before);
  expect(twice).toEqual([]);
  expect(h.data(first.session)).toEqual(session);
  expect((await h.ask("missions.usage", { id, thread: first.id })).threads).toEqual(used);
  expect((await h.ask("missions.usage", { id })).others).toBeNull();
  expect(await progress(h, id)).toEqual({ done: fullPlan, total: fullPlan + 1 });
});

test("at the start the 50 that came to rest last are sent, from the plan or not", async () => {
  const before = setup();
  const { id, chief } = await begin(before);
  await before.end(chief);
  const early = writeParts(before, id, 60, { from: before.clock.now() - 10_000 });
  const late = writeParts(before, id, 60);
  new MissionStore(before.db).old.leave(id, late.slice(20), before.clock.now());
  const h = setup({ db: before.db });
  const { first } = await watchThreads(h);
  expect([...first.keys()].sort()).toEqual(late.slice(10).sort());
  await h.ask("missions.archive", { id, archived: true });
  await h.ask("missions.archive", { id, archived: false });
  const threads = await watchThreads(h);
  expect([...threads.first.keys()].sort()).toEqual(late.slice(10).sort());
  expect(early).toHaveLength(60);
});

test("what is already so stays so, and another title is kept where the thread stands", async () => {
  const h = setup();
  const { id, first } = await grown(h);
  const threads = await watchThreads(h);
  const before = tableOf(h, "mission_old_parts");
  await change(h, id, first.id, { resolved: true });
  await change(h, id, first.id, { dismissed: false });
  expect(tableOf(h, "mission_old_parts")).toEqual(before);
  expect(threads.sent()).toEqual([]);
  await h.ask("sessions.rename", { session: first.session, title: "The first" });
  expect(tableOf(h, "mission_old_parts")).toMatchObject([{ id: first.id, title: "The first" }]);
  expect(threads.of(first.id)).toMatchObject({ title: "The first", state: "resolved" });
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
});

test("its name in the chat means it, unless a thread of the plan fits", async () => {
  const h = setup();
  const { chief, first } = await grown(h);
  const read = () => h.agentOf(chief).turns.at(-1)!;
  await send(h, chief, "What about @First ?");
  expect(read()).toContain(first.id);
  await h.end(chief);
  const [other] = await addParts(h, chief, "First");
  await send(h, chief, "And @First ?");
  expect(read()).toContain(other!);
  expect(read()).not.toContain(first.id);
});

test("asks, decisions and follow-ups find it, and a message brings it back", async () => {
  const h = setup();
  const { id, chief, first } = await grown(h);
  await h.result("mission_ask", { text: "Keep it?", part: first.id }, chief);
  await h.result("mission_decide", { what: "Keep it", differs: false, part: first.id }, chief);
  expect(await refused(h, chief, "mission_ask", { text: "Keep it?", part: newId() })).toMatch(
    /^not_found/,
  );
  expect(oldIds(h)).toEqual([first.id]);
  const input = { thread: first.id, text: "Make it blue" };
  expect(await h.result("mission_follow_up", input, chief)).toMatchObject({
    session: first.session,
  });
  await settle();
  expect((await idsOf(h, id))[0]).toBe(first.id);
});

test.each([
  { marks: "as this version writes them", missing: false },
  { marks: "missing, as after an older version", missing: true },
])("what is to be looked at rests on after the thread left, marks $marks", async ({ missing }) => {
  const h = setup();
  const { id, chief, first } = await full(h);
  await change(h, id, first.id, { resolved: false });
  await h.result("mission_ask", { kind: "look", text: "Fine?", part: first.id }, chief);
  const [look] = (await h.ask("missions.get", { id })).asks;
  h.clock.advance(1);
  await change(h, id, first.id, { resolved: true });
  h.clock.advance(1000);
  h.db.prepare("UPDATE mission_parts SET updated=? WHERE id<>?").run(h.clock.now(), first.id);
  h.db
    .prepare("UPDATE mission_threads SET resolved_at=? WHERE part<>?")
    .run(h.clock.now(), first.id);
  if (missing) h.db.prepare("DELETE FROM mission_threads WHERE part=?").run(first.id);
  await addParts(h, chief, "New");
  expect(oldIds(h)).toEqual([first.id]);
  expect((await h.ask("missions.get", { id })).asks).toEqual([]);

  await change(h, id, first.id, { resolved: false });
  expect((await h.ask("missions.get", { id })).asks).toEqual([look]);
  expect(await idsOf(h, id)).toContain(first.id);
});

test("what the person did is told after the thread left", async () => {
  const h = setup();
  const { chief } = await grown(h);
  await send(h, chief, "What is next?");
  expect(h.agentOf(chief).turns.at(-1)).toContain("The person resolved: “First”");
});

const waysBack: Record<
  string,
  (h: Harness, one: { id: string; chief: string; part: string; session: string }) => unknown
> = {
  "the person opens it": (h, { id, part }) => change(h, id, part, { resolved: false }),
  mission_resolve: (h, { chief, part }) =>
    h.result("mission_resolve", { threads: [part], resolved: false }, chief),
  "a message": (h, { session }) => send(h, session, "Go on"),
  mission_start_session: (h, { chief, part }) => launchPart(h, chief, part),
  mission_part: (h, { chief, part }) =>
    h.result("mission_part", { parts: [{ part, state: "next" }] }, chief),
};

test.each(Object.entries(waysBack))("it comes back to its place: %s", async (_, bring) => {
  const h = setup();
  const { id, chief, first, others, added } = await grown(h);
  const threads = await watchThreads(h);
  await bring(h, { id, chief, part: first.id, session: first.session });
  await settle();
  expect(await idsOf(h, id)).toEqual([first.id, ...others.slice(1), added]);
  expect(oldIds(h)).toEqual([others[0]]);
  expect(threads.of(first.id)).not.toHaveProperty("removed");
  expect(threads.of(first.id)).toMatchObject({ resolvedAt: null });
  expect(threads.sent().map((sent) => sent.id)).not.toContain(others[0]);
});

test("with none at rest it fills one of the places above 180", async () => {
  const h = setup();
  const { id, first, others, added } = await grown(h, {}, "next");
  await send(h, first.session, "Go on");
  expect(await idsOf(h, id)).toEqual([first.id, ...others, added]);
  expect(h.agentOf(first.session).turns.at(-1)).toContain("Go on");
});

const tooMany = /too many open threads. Resolve some of them first/;

test("at 200 open ones it stays, but a message to it is taken", async () => {
  const h = setup();
  const { id, chief, first } = await grown(h, {}, "next");
  writeParts(h, id, 20, { state: "next", title: "More" });
  const reopen = { id, thread: first.id, resolved: false };
  expect((await h.request("missions.changeThread", reopen)).error).toMatchObject({
    code: "limit_reached",
    message: expect.stringMatching(tooMany),
  });
  for (const [tool, input] of [
    ["mission_resolve", { threads: [first.id], resolved: false }],
    ["mission_start_session", { part: first.id, text: "Go" }],
    ["mission_part", { parts: [{ part: first.id, state: "next" }] }],
  ] as const)
    expect(await refused(h, chief, tool, input)).toMatch(tooMany);
  await send(h, first.session, "Go on all the same");
  expect(h.agentOf(first.session).turns.at(-1)).toContain("Go on all the same");
  expect(oldIds(h)).toEqual([first.id]);
  expect(await idsOf(h, id)).toHaveLength(missionLimits.parts);
  const thread = (await allThreads(h, id)).flat().find((one) => one.id === first.id);
  expect(thread).toMatchObject({ session: first.session, resolvedAt: expect.any(Number) });
  await h.end(first.session, "Done again.");
  await h.wake(newsQuietMs);
  expect(h.agentOf(chief).turns.at(-1)).toContain("First");
  expect(h.agentOf(chief).turns.at(-1)).toContain("Done again.");
  expect(oldIds(h)).toEqual([first.id]);
});

test("a suggestion that was turned down is started or suggested again from outside the plan", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const { threads } = await h.result<{ threads: { id: string }[] }>(
    "mission_suggest",
    { threads: [suggestion("Started"), suggestion("Again")] },
    chief,
  );
  const [started, again] = threads.map((thread) => thread.id) as [string, string];
  await h.end(chief);
  for (const thread of [started, again]) await change(h, id, thread, { dismissed: true });
  h.clock.advance(1000);
  writeParts(h, id, fullPlan - 2);
  await addParts(h, chief, "One", "Two");
  expect(oldIds(h)).toEqual([started, again]);
  await h.ask("missions.startThreads", { id, threads: [started] });
  await settle();
  await h.result("mission_suggest", { threads: [suggestion("Anew", { thread: again })] }, chief);
  const parts = await planOf(h, id);
  expect(parts).toHaveLength(fullPlan);
  expect(parts.slice(0, 2)).toMatchObject([
    { id: started, session: expect.any(String) },
    { id: again, title: "Anew", session: null },
  ]);
});

test("mission_part drops one that left as any other", async () => {
  const h = setup();
  const { id, chief, first } = await grown(h);
  const threads = await watchThreads(h);
  await h.result("mission_part", { parts: [{ part: first.id, state: "dropped" }] }, chief);
  expect(oldIds(h)).toEqual([]);
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
  expect((await allThreads(h, id)).flat().map((one) => one.id)).not.toContain(first.id);
  expect(threads.of(first.id)).toEqual({ removed: true });
});

interface View {
  parts: { id: string; title: string; resolvedBy?: string }[];
  next: number | null;
}

test("the coordinator reads those that left in a view of their own", async () => {
  const h = setup();
  const { chief, first, others } = await full(h);
  expect(JSON.stringify(await h.result("mission_read", {}, chief))).not.toContain("earlier");
  await addParts(h, chief, "One", "Two", "Three");
  expect(JSON.stringify(await h.result("mission_read", {}, chief))).toContain('"earlier":3');
  const { parts } = await h.result<View>("mission_read", { view: "earlier" }, chief);
  expect(parts.map((part) => part.id)).toEqual([others[1], others[0], first.id]);
  expect(parts[2]).toMatchObject({ title: "First", resolvedBy: "person" });
});

test("the goal is reached only after what the person resolved was looked at", async () => {
  const h = setup();
  const { id, chief } = await grown(h, { endless: false });
  const store = new MissionStore(h.db);
  const [last] = store.parts(id).slice(-1);
  store.savePart(id, { ...last!, state: "done" });
  await send(h, chief, "Are we there?");
  const how = "One order";
  const error = await refused(h, chief, "mission_reached", { how });
  expect(error).toMatch(/^not_allowed/);
  expect(error).toContain("1 of them left the plan");
  expect(error).toContain("the view earlier");
  await h.result("mission_reached", { how, checked: [] }, chief);
  expect((await h.ask("missions.get", { id })).mission.state).toBe("reached");
});

test("after a restart it is all the same", async () => {
  const before = setup();
  const { id, chief, first, others } = await grown(before);
  const pages = await allThreads(before, id);
  const h = setup({ db: before.db });
  h.clock.advance(before.clock.now() - h.clock.now());
  expect(await allThreads(h, id)).toEqual(pages);
  expect(await progress(h, id)).toEqual({ done: fullPlan, total: fullPlan + 1 });
  await send(h, first.session, "Go on");
  expect((await idsOf(h, id))[0]).toBe(first.id);
  expect(oldIds(h)).toEqual([others[0]]);
  await addParts(h, chief, "Next");
  expect(await idsOf(h, id)).toHaveLength(fullPlan);
});

test("a restart leaves a watch on its pull request on", async () => {
  const before = setup();
  const { first } = await grown(before);
  savePull(before, first.session)("open");
  const { id: link } = before.db.prepare("SELECT id FROM session_pull_requests").get()!;
  saveWatch(before.db, Number(link), {
    since: 1,
    offset: 0,
    wakes: 0,
    failed: [],
    cursor: null,
    events: [],
    dropped: 0,
    more: false,
    missing: false,
    retries: 0,
  });
  const h = setup({ db: before.db });
  expect(h.data(first.session).mission).toMatchObject({ part: first.id });
  expect(activeWatches(h.db)).toHaveLength(1);
});

test("an id in both tables is the one of the plan", async () => {
  const before = setup();
  const { id, chief, first } = await grown(before);
  before.db.exec(`INSERT INTO mission_parts
    SELECT mission,id,position,'From the older server',detail,'next',note,updated FROM mission_old_parts`);
  const h = setup({ db: before.db });
  const threads = (await allThreads(h, id)).flat();
  expect(threads).toHaveLength(fullPlan + 1);
  expect(threads.at(-1)).toMatchObject({ id: first.id, title: "From the older server" });
  const { parts } = await h.result<View>("mission_read", { view: "earlier" }, chief);
  expect(parts).toEqual([]);
  await change(h, id, first.id, { resolved: true });
  await addParts(h, chief, "One");
  await h.result("mission_part", { parts: [{ part: first.id, state: "dropped" }] }, chief);
  expect((await allThreads(h, id)).flat().map((one) => one.id)).not.toContain(first.id);
});

test("two that an older server gave one position are both listed after a restart", async () => {
  const before = setup();
  const { id, chief } = await begin(before);
  await before.end(chief);
  const [one, two, three] = writeParts(before, id, 3) as [string, string, string];
  new MissionStore(before.db).old.leave(id, [three], before.clock.now());
  const [four, five] = writeParts(before, id, 2) as [string, string];
  before.db.exec("UPDATE mission_parts SET position=position-1 WHERE position>3");
  const h = setup({ db: before.db });
  const listed = [];
  let next: number | null | undefined;
  do {
    const page = await h.ask("missions.threads", { id, limit: 1, ...(next && { before: next }) });
    listed.push(...page.threads.map((thread) => thread.id));
    next = page.next;
  } while (next !== null);
  expect(listed).toEqual([five, four, three, two, one]);
});

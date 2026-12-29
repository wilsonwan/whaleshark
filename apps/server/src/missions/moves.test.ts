import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  awaySessionId,
  missionNamesFeature,
  type Entity,
  type MissionThread,
  type PermissionMode,
  type SessionEntity,
} from "@whaleshark/protocol";
import { goOnAfterMs } from "../cut-off.ts";
import { PatientDatabase } from "../full-disk.ts";
import { migrations } from "../migrations.ts";
import { memoryDatabase } from "../test-connection.ts";
import { project } from "../tools/test-session-tools.ts";
import { quietMs } from "./missions.ts";
import { fullPlan } from "./old-parts.ts";
import { beforeTheFirstMessage, firstTurn } from "./opening.ts";
import { MissionStore } from "./store.ts";
import {
  addParts,
  approval,
  begin,
  definition,
  followUp,
  type Harness,
  launchPart,
  question,
  settle,
  setup as plainSetup,
  start,
  writeParts,
} from "./test-missions.ts";

const minute = 60_000;
const hour = 60 * minute;
const failed = { type: "turn-ended", outcome: "failed", error: "No connection" } as const;

async function setup(options: Parameters<typeof plainSetup>[0] = {}) {
  const h = plainSetup(options);
  await h.ask("directory.subscribe", {});
  return h;
}

/** A server with a project whose coordinator rests. */
async function scene(
  changes: Parameters<typeof begin>[1] = {},
  options: Parameters<typeof plainSetup>[0] = {},
) {
  const h = await setup(options);
  const { id, chief } = await begin(h, changes);
  if (h.data(chief).state === "working") await h.end(chief, "Hello.");
  return { h, id, chief };
}

/** A database that outlives one server. */
function sharedDatabase() {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const add = db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)");
  add.run(project, "API", "/srv/api", "trusted");
  add.run("other", "Another", "/srv/other", "ask");
  return db;
}

function folder() {
  const path = mkdtempSync(join(tmpdir(), "ws-moves-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

/** A session of the person that worked once. */
async function own(
  h: Harness,
  {
    title = "Basket",
    mode = "ask",
    works = false,
    agent = "test",
  }: { title?: string; mode?: PermissionMode; works?: boolean; agent?: string } = {},
) {
  const { id } = h.sessions.start({ project, agent, mode }).session;
  await h.ask("sessions.rename", { session: id, title });
  h.sessions.send({ session: id, text: "Make a basket" });
  await settle();
  if (!works) await h.end(id, "The basket is there.");
  return id;
}

const ask = (h: Harness, session: string, details: object = question) =>
  h.report(session, { type: "request", key: "request", details } as Parameters<
    Harness["report"]
  >[1]);
const add = async (h: Harness, id: string, session: string, lowerMode?: boolean) =>
  (await h.ask("missions.addSession", { id, session, ...(lowerMode && { lowerMode }) })).thread;
const takeOut = (h: Harness, id: string, thread: string) =>
  h.ask("missions.takeOut", { id, thread });
const write = (h: Harness, session: string, text: string, more: object = {}) =>
  h.ask("sessions.send", { session, text, ...more });

/** Sends messages that the person can go back to later, and gives what the agent read. */
const talkIn =
  (h: Harness, session: string) =>
  async (text: string, more: object = {}) => {
    h.clock.advance(1);
    await write(h, session, text, more);
    h.report(session, { type: "reference", reference: `after ${text}` });
    h.report(session, { type: "point", point: { before: text } });
    const heard = turns(h, session).at(-1)!;
    await h.end(session);
    h.clock.advance(1);
    return heard;
  };

const shown = (h: Harness) =>
  h.peer.sent.flatMap((message) =>
    message.type === "event" && message.name === "directory.changed"
      ? (message.data as { entities: Entity[] }).entities
      : [],
  );
const entity = (h: Harness, kind: string, id: string) =>
  shown(h).findLast((one) => one.kind === kind && one.id === id)?.data;
const threadOf = (h: Harness, part: string) =>
  entity(h, "mission-thread", part) as MissionThread | { removed: true };
const sessionOf = (h: Harness, session: string) =>
  entity(h, "session", session) as SessionEntity["data"];

const itemsOf = (h: Harness, session: string) => h.sessions.fetch({ session }).items;
const notices = (h: Harness, session: string) =>
  itemsOf(h, session).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
const lines = (h: Harness, session: string) =>
  itemsOf(h, session).flatMap((item) =>
    item.kind === "threads" ? [{ act: item.act, threads: item.threads }] : [],
  );
const turns = (h: Harness, session: string) => h.agentOf(session).turns;
const partsOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).parts;
const newsOf = (h: Harness, id: string) => new MissionStore(h.db).news(id);
const refusal = async (h: Harness, method: "missions.addSession" | "missions.takeOut", p: object) =>
  (await h.request(method, p)).error;

/** Everything that a refusal must leave as it is. */
const stored = (h: Harness) =>
  ["missions", "mission_sessions", "mission_parts", "mission_threads", "mission_moves"].map(
    (table) => h.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
  );

async function refused(
  h: Harness,
  method: "missions.addSession" | "missions.takeOut",
  params: object,
) {
  const before = stored(h);
  const error = await refusal(h, method, params);
  expect(error?.message).toMatch(/^[A-Z“].*\.$/su);
  expect(stored(h)).toEqual(before);
  return error!;
}

const noMission = "AAAAAAAAAAAAAAAAAAAAAA";
const noSession = "11111111-1111-4111-8111-111111111111";
const joined = "This session is now a thread of the project “The new shop”.";
const left = "This session left the project “The new shop”.";

test("a session at rest becomes the last thread of the project", async () => {
  const { h, id, chief } = await scene();
  await addParts(h, chief, "Payment");
  const session = await own(h);
  const before = h.data(session);
  const asked = turns(h, chief).length;
  h.clock.advance(5000);
  const at = h.clock.now();
  const { lastActivity } = h.data(chief);

  const part = await add(h, id, session);
  expect((await partsOf(h, id)).map(({ title }) => title)).toEqual(["Payment", "Basket"]);
  expect((await partsOf(h, id))[1]).toMatchObject({
    id: part,
    session,
    state: "working",
    detail: "",
    note: "",
  });
  expect(threadOf(h, part)).toMatchObject({
    mission: id,
    origin: "moved",
    createdAt: at,
    title: "Basket",
    session,
    state: "idle",
  });
  expect(h.db.prepare("SELECT * FROM mission_sessions WHERE session=?").get(session)).toMatchObject(
    { mission: id, part, state: "done" },
  );
  expect(h.db.prepare("SELECT * FROM mission_moves").all()).toEqual([
    {
      session,
      mission: id,
      part,
      title: "Basket",
      moved_at: at,
      left_at: null,
      coordinator_knows: 0,
      session_told: 1,
    },
  ]);
  expect((await h.ask("missions.get", { id })).mission.updatedAt).toBe(at);
  expect(sessionOf(h, session)).toMatchObject({ mission: { id, part } });
  const { mission: _, seq: _seq, ...rest } = h.data(session) as Record<string, unknown>;
  expect(rest).toMatchObject({
    title: before.title,
    agent: before.agent,
    model: before.model,
    mode: before.mode,
    project: before.project,
    state: before.state,
  });

  expect(notices(h, session)).toEqual([joined]);
  expect(itemsOf(h, session).at(-1)?.kind).toBe("notice");
  expect(lines(h, chief).at(-1)).toEqual({
    act: "moved",
    threads: [{ id: part, session, title: "Basket" }],
  });
  await h.wake(hour);
  expect(turns(h, chief)).toHaveLength(asked);
  expect(h.data(chief).lastActivity).toBe(lastActivity);
  expect((await h.ask("missions.get", { id })).mission.folders).toEqual([project]);
  expect(newsOf(h, id)).toEqual([]);
});

test("a session that works goes on, with its queue and its subagents", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h, { works: true });
  await write(h, session, "Then the total", { delivery: "queue" });
  const { session: child } = await h.result<{ session: { id: string } }>(
    "subagent_start",
    { text: "Look" },
    session,
  );
  await settle();
  const part = await add(h, id, session);
  expect(h.data(session)).toMatchObject({ state: "working", queue: { count: 1 } });
  expect(h.agentOf(session).interrupts).toBe(0);
  expect(turns(h, session)).toHaveLength(1);
  expect(h.agentOf(session).steers).toEqual([]);
  expect(threadOf(h, part)).toMatchObject({ state: "working" });
  for (const one of [session, child.id])
    expect(sessionOf(h, one)).toMatchObject({ mission: { id, part } });

  await h.end(child.id, "I looked.");
  await h.end(session, "The basket is done.");
  expect(turns(h, session).at(-1)).toContain("Then the total");
  await h.end(session);
  while (h.data(session).state === "working") await h.end(session, "The total too.");
  await h.wake(hour);
  expect(turns(h, chief).at(-1)).toContain("The total too.");

  await takeOut(h, id, part);
  for (const one of [session, child.id]) expect(sessionOf(h, one)).not.toHaveProperty("mission");
});

test.each(["question", "approval", "failed"] as const)(
  "what was so before the move is no news: %s",
  async (what) => {
    const { h, id, chief } = await scene();
    const asked = turns(h, chief).length;
    const session = await own(h, { works: true });
    if (what === "failed") h.report(session, failed);
    else ask(h, session, what === "question" ? question : approval);
    await settle();
    const notified = h.peer.sent.length;
    const part = await add(h, id, session);
    expect(threadOf(h, part)).toMatchObject({ state: "waiting" });
    expect(h.data(session).state).toBe(what === "failed" ? "error" : "needs-you");
    await h.wake(hour);
    expect(turns(h, chief)).toHaveLength(asked);
    expect(newsOf(h, id)).toEqual([]);
    expect(
      h.peer.sent
        .slice(notified)
        .filter((message) => message.type === "event" && message.name === "notification"),
    ).toEqual([]);

    if (what === "failed") await write(h, session, "Again");
    else {
      const request = h.data(session).request!.id;
      const answer =
        what === "question"
          ? { kind: "question", answers: [{ chosen: [], written: "Blue" }] }
          : { kind: "approval", choice: "allow" };
      await h.ask("sessions.answer", { session, request, answer });
    }
    await h.end(session, "Now it is blue.");
    await h.wake(hour);
    expect(turns(h, chief).at(-1)).toContain("Now it is blue.");
  },
);

function savePull(h: Harness, session: string, state: "open" | "merged") {
  const checks = {
    summary: "passed" as const,
    held: 0,
    counts: { failed: 0, passed: 1, pending: 0, skipped: 0 },
    items: [],
    truncated: false,
  };
  const pullRequest = {
    number: 7,
    state,
    title: "Basket",
    url: null,
    head: "basket",
    base: "main",
    checks,
    linkedBy: "tool" as const,
    checkedAt: 1,
    headCommit: "a".repeat(40),
  };
  const repository = { host: "github.com", owner: "acme", name: "widget" };
  const pull = { forge: "github", repository, linkedAt: 1, pullRequest } as const;
  h.sessions.saveLinks(session, { pulls: [pull] }, "named");
}

test("a pull request from before the move stands with its thread, and only a later merge is news", async () => {
  const { h, id, chief } = await scene();
  const before = await own(h, { title: "Before" });
  const after = await own(h);
  savePull(h, before, "merged");
  savePull(h, after, "open");
  await add(h, id, before);
  const part = await add(h, id, after);
  expect(threadOf(h, part)).toMatchObject({ state: "review" });
  const asked = turns(h, chief).length;
  await h.wake(hour);
  expect(turns(h, chief)).toHaveLength(asked);
  savePull(h, after, "merged");
  await h.wake(hour);
  expect(turns(h, chief).at(-1)).toContain("merged");
});

test("a session that waits for a usage limit goes on by itself, unless the project has it off", async () => {
  const { h, id } = await scene({}, { limitStop: true });
  await h.ask("settings.update", { continueAfterLimit: true });
  const sessions = [await own(h, { works: true }), await own(h, { works: true })] as const;
  for (const session of sessions)
    h.report(session, { ...failed, limit: { resetsAt: h.clock.now() + hour } });
  await settle();
  const other = await begin(h, { title: "The old shop" });
  await h.ask("missions.update", { id: other.id, continueAfterLimit: false });
  await add(h, id, sessions[0]);
  await add(h, other.id, sessions[1]);
  expect(h.data(sessions[0]).limitWait?.action).toBe("continue");
  expect(h.data(sessions[1]).limitWait?.action).toBe("none");
  await h.wake(hour + minute);
  expect(sessions.map((session) => h.data(session).state)).toEqual(["working", "error"]);
});

test("a full number of running sessions does not refuse one that works", async () => {
  const { h, id, chief } = await scene({ maxSessions: 1 });
  const [payment] = await addParts(h, chief, "Payment");
  await launchPart(h, chief, payment!);
  const session = await own(h, { works: true });
  const part = await add(h, id, session);
  expect(threadOf(h, part)).toMatchObject({ state: "working" });
  expect(h.data(session).state).toBe("working");
});

test("a project that had reached its goal is at work again", async () => {
  const { h, id, chief } = await scene();
  const [payment] = await addParts(h, chief, "Payment");
  await h.result("mission_part", { parts: [{ part: payment, state: "done" }] }, chief);
  await h.result("mission_reached", { how: "I ordered a hat." }, chief);
  await h.wake(hour);
  expect((await h.ask("missions.get", { id })).mission.state).toBe("reached");
  await add(h, id, await own(h));
  expect((await h.ask("missions.get", { id })).mission.state).toBe("working");
});

test("a moved thread does not count as a word of the person in a new project", async () => {
  const home = folder();
  const dataDir = join(home, ".whaleshark");
  const h = await setup({ features: [missionNamesFeature], home, dataDir });
  const { title, icon, coordinator, worker } = definition;
  const { mission } = await h.ask("missions.create", { title, icon, coordinator, worker });
  const chief = mission.session!;
  await settle();
  await add(h, mission.id, await own(h));
  const answer = await h.call("mission_start_session", { title: "Pay", text: "Build it" }, chief);
  expect(answer).toMatchObject({ error: `not_allowed: ${beforeTheFirstMessage}` });
});

test.each([
  ["came", false],
  ["came and went", true],
])(
  "the first project of a computer still gets its first turn after a session %s",
  async (_, goes) => {
    const home = folder();
    const dataDir = join(home, ".whaleshark");
    const h = await setup({ features: [missionNamesFeature], home, dataDir });
    const session = await own(h);
    const { mission } = await h.ask("missions.create", definition);
    const chief = mission.session!;
    expect(mission.opening).toBe("begins");
    const thread = await add(h, mission.id, session, true);
    if (goes) await takeOut(h, mission.id, thread);
    await h.wake(quietMs - 1);
    expect(h.chat(chief)).toEqual([]);
    await h.wake(1);
    expect(turns(h, chief)).toHaveLength(1);
    expect(turns(h, chief)[0]).toContain(firstTurn);
    expect(turns(h, chief)[0]!.includes(`(session ${session})`)).toBe(!goes);
    await h.end(chief, "I suggest a basket.");
    await h.wake(hour);
    expect(turns(h, chief)).toHaveLength(1);
  },
);

test("a message of the person that was taken back leaves no first turn behind", async () => {
  const home = folder();
  const dataDir = join(home, ".whaleshark");
  const h = await setup({ features: [missionNamesFeature], home, dataDir });
  Object.assign(h.agent.adapter, { copies: true });
  const session = await own(h);
  const { mission } = await h.ask("missions.create", definition);
  const chief = mission.session!;
  await add(h, mission.id, session, true);
  await talkIn(h, chief)("Hello");
  await h.ask("sessions.goBack", { session: chief, item: h.chat(chief).at(-1)!.id });
  await h.wake(hour);
  expect(h.chat(chief)).toEqual([]);
});

test("a session without a title becomes a thread with one", async () => {
  const { h, id } = await scene();
  await add(h, id, h.sessions.start({ project, agent: "test", mode: "ask" }).session.id);
  expect((await partsOf(h, id)).map(({ title }) => title)).toEqual(["Untitled session"]);
});

test("each reason to refuse a session has its code, and changes nothing", async () => {
  const { h, id, chief } = await scene();
  const other = await begin(h, { title: "The old shop" });
  const session = await own(h);
  const code = async (params: object) =>
    (await refused(h, "missions.addSession", { id, session, ...params })).code;
  expect(await code({ id: noMission })).toBe("not_found");
  expect(await code({ session: noSession })).toBe("not_found");
  expect(await code({ session: chief })).toBe("not_allowed");
  expect(await code({ session: other.chief })).toBe("not_allowed");

  const { session: child } = await h.result<{ session: { id: string } }>("subagent_start", {
    text: "Look",
  });
  await settle();
  expect(await code({ session: child.id })).toBe("not_allowed");

  const [payment] = await addParts(h, other.chief, "Payment");
  const started = await launchPart(h, other.chief, payment!);
  const stays = await refused(h, "missions.addSession", { id, session: started });
  expect(stays).toMatchObject({ code: "not_allowed" });
  expect(stays.message).toContain("“The old shop”");
  expect(stays.message).toContain("stays there");
  const thread = await add(h, other.id, session);
  const elsewhere = await refused(h, "missions.addSession", { id, session });
  expect(elsewhere).toMatchObject({ code: "not_allowed" });
  expect(elsewhere.message).toContain("“The old shop”. Take it out there first.");
  await takeOut(h, other.id, thread);

  await h.ask("sessions.archive", { session, archived: true });
  expect(await code({})).toBe("session_archived");
  await h.ask("sessions.archive", { session, archived: false });

  await h.ask("missions.pause", { id, paused: true });
  expect(await code({})).toBe("project_paused");
  await h.ask("missions.pause", { id, paused: false });
  await h.ask("missions.archive", { id, archived: true });
  expect(await code({})).toBe("session_archived");
});

test("a session that works for the one that started it joins once its turn ended", async () => {
  const { h, id } = await scene();
  const { session } = await h.launch({ mode: "ask" });
  await settle();
  expect(await refused(h, "missions.addSession", { id, session: session.id })).toMatchObject({
    code: "session_busy",
  });
  await h.end(session.id, "Done.");
  await add(h, id, session.id);
});

test("a session that another computer asked for does not join", async () => {
  const db = sharedDatabase();
  const first = await scene({}, { db });
  const session = await own(first.h);
  db.prepare("UPDATE sessions SET started_away=? WHERE id=?").run(
    awaySessionId({ role: "from", computer: noSession, session: noSession }),
    session,
  );
  const h = await setup({ db });
  const error = await refused(h, "missions.addSession", { id: first.id, session });
  expect(error).toMatchObject({ code: "not_allowed" });
  expect(error.message).toContain("Another computer");
});

test("a session that is on its way to another computer does not join", async () => {
  const { h, id } = await scene();
  const session = await own(h);
  const { claimComputerMove } = h.sessions as unknown as {
    claimComputerMove: (id: string) => unknown;
  };
  claimComputerMove.call(h.sessions, session);
  expect(await refused(h, "missions.addSession", { id, session })).toMatchObject({
    code: "session_busy",
  });
});

test("a project with the most threads takes no other one, and is not asked about the mode first", async () => {
  const { h, id } = await scene();
  writeParts(h, id, fullPlan, { state: "next" });
  const session = await own(h, { mode: "full-access" });
  const error = await refused(h, "missions.addSession", { id, session, lowerMode: true });
  expect(error.code).toBe("limit_reached");
  expect(h.data(session).mode).toBe("full-access");
});

test("a resolved thread leaves a full plan for the session, and can be taken out from there", async () => {
  const db = sharedDatabase();
  const { h, id } = await scene({}, { db });
  const first = await own(h, { title: "Till" });
  const thread = await add(h, id, first);
  await h.ask("missions.changeThread", { id, thread, resolved: true });
  writeParts(h, id, fullPlan - 1);
  await h.wake(1);
  const next = await add(h, id, await own(h));
  const planOf = async () => (await h.ask("missions.get", { id })).parts.map((part) => part.id);
  const plan = await planOf();
  expect(plan).toHaveLength(fullPlan);
  expect(plan.at(-1)).toBe(next);
  expect(plan).not.toContain(thread);
  expect(await add(h, id, first)).toBe(thread);

  const after = await setup({ db });
  expect(after.data(first).mission).toEqual({ id, part: thread });
  await takeOut(after, id, thread);
  await takeOut(after, id, thread);
  expect(after.data(first).mission).toBeUndefined();
  const { threads } = await after.ask("missions.threads", { id });
  expect(threads.map((one) => one.id)).not.toContain(thread);
  expect((await after.ask("missions.get", { id })).parts).toHaveLength(fullPlan);
});

test("a full disk refuses both and changes nothing", async () => {
  const db = new PatientDatabase(":memory:");
  for (const migration of migrations) migration.run(db);
  db.exec("INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted')");
  const { h, id } = await scene({}, { db });
  onTestFinished(async () => {
    await h.sessions.close();
    db.close();
  });
  let free = Infinity;
  db.watchDisk({ free: () => free, log: () => {}, fail: vi.fn() });
  const thread = await add(h, id, await own(h));
  const session = await own(h, { mode: "full-access" });
  free = 0;
  const code = async (method: "missions.addSession" | "missions.takeOut", params: object) =>
    (await refused(h, method, { id, ...params })).code;
  expect(await code("missions.addSession", { session, lowerMode: true })).toBe("storage_full");
  expect(await code("missions.takeOut", { thread })).toBe("storage_full");
  expect(h.data(session).mode).toBe("full-access");
});

test("a session that may do more joins only with a lower mode", async () => {
  const { h, id } = await scene();
  const session = await own(h, { mode: "full-access", works: true });
  const error = await refused(h, "missions.addSession", { id, session });
  expect(error.code).toBe("mode_too_high");
  expect(error.message).toContain("can join with a lower permission mode");
  expect(h.data(session).mode).toBe("full-access");

  h.agent.manual.switches = true;
  const reply = h.request("missions.addSession", { id, session, lowerMode: true });
  await settle();
  expect(h.agent.pending.map(({ mode }) => mode)).toEqual(["auto"]);
  expect(sessionOf(h, session)).not.toHaveProperty("mission");
  h.agent.pending[0]!.settle({ outcome: "switched" });
  expect((await reply).error).toBeUndefined();
  expect(sessionOf(h, session)).toMatchObject({ mission: { id }, mode: "auto" });
  for (const one of shown(h))
    if (one.kind === "session" && one.id === session && "mission" in one.data)
      expect(one.data).toMatchObject({ mode: "auto" });
});

test("a lower mode stays as it is, also with lowerMode", async () => {
  const { h, id } = await scene();
  const session = await own(h, { mode: "ask" });
  await add(h, id, session, true);
  expect(h.data(session).mode).toBe("ask");
});

test("a mode that cannot be lowered keeps the session out", async () => {
  const { h, id } = await scene();
  const session = await own(h, { mode: "full-access", works: true });
  h.agent.manual.switches = true;
  const reply = h.request("missions.addSession", { id, session, lowerMode: true });
  await settle();
  h.agent.pending[0]!.settle({ outcome: "refused", text: "Not now" });
  expect((await reply).error).toMatchObject({
    code: "mode_unavailable",
    message: expect.stringContaining("Not now"),
  });
  expect(h.data(session).mode).toBe("full-access");
  expect(sessionOf(h, session)).not.toHaveProperty("mission");

  const high = h.sessions.start({ project, agent: "high", mode: "full-access" }).session.id;
  for (const lowerMode of [false, true])
    expect(await refused(h, "missions.addSession", { id, session: high, lowerMode })).toMatchObject(
      { code: "not_allowed" },
    );
});

const meanwhile: Record<string, [(h: Harness, id: string, chief: string) => unknown, string]> = {
  "the project is archived": [
    (h, id) => h.ask("missions.archive", { id, archived: true }),
    "session_archived",
  ],
  "the project is paused": [
    (h, id) => h.ask("missions.pause", { id, paused: true }),
    "project_paused",
  ],
  "the coordinator is lowered": [
    (h, _, chief) => h.ask("sessions.setMode", { session: chief, mode: "ask" }),
    "mode_too_high",
  ],
};

test.each(Object.keys(meanwhile))(
  "the call is refused when meanwhile %s, and the mode may stay low",
  async (name) => {
    const [change, code] = meanwhile[name]!;
    const { h, id, chief } = await scene();
    const session = await own(h, { mode: "full-access", works: true });
    const open = h.agentOf(session);
    h.agent.manual.switches = true;
    const reply = h.request("missions.addSession", { id, session, lowerMode: true });
    await settle();
    h.agent.manual.switches = false;
    await change(h, id, chief);
    h.agent.pending.at(-1)!.settle({ outcome: "switched" });
    expect((await reply).error?.code).toBe(code);
    expect(open.interrupts).toBe(0);
    expect(sessionOf(h, session)).not.toHaveProperty("mission");
    expect(h.data(session).mode).toBe("auto");
    expect(h.db.prepare("SELECT * FROM mission_moves").all()).toEqual([]);
  },
);

test("the call is refused when the session is archived while its mode is lowered", async () => {
  const { h, id } = await scene();
  const session = await own(h, { mode: "full-access" });
  const setMode = h.sessions.setMode.bind(h.sessions);
  vi.spyOn(h.sessions, "setMode").mockImplementation(async (params) => {
    const result = await setMode(params);
    await h.sessions.archive({ session, archived: true });
    return result;
  });
  const error = await refusal(h, "missions.addSession", { id, session, lowerMode: true });
  expect(error?.code).toBe("session_archived");
  expect(await partsOf(h, id)).toEqual([]);
});

test("the same session twice at once is one thread, and of two projects one gets it", async () => {
  const { h, id, chief } = await scene();
  const other = await begin(h, { title: "The old shop" });
  const session = await own(h, { mode: "full-access" });
  const both = await Promise.all(
    [1, 2].map(() => h.request("missions.addSession", { id, session, lowerMode: true })),
  );
  expect(both[0]!.result).toEqual(both[1]!.result);
  expect(both[0]!.result).toBeDefined();
  expect(await partsOf(h, id)).toHaveLength(1);
  expect(notices(h, session)).toHaveLength(1);
  expect(lines(h, chief)).toHaveLength(1);
  expect(await add(h, id, session)).toBe(both[0]!.result!.thread);

  const second = await own(h, { mode: "full-access" });
  const answers = await Promise.all(
    [id, other.id].map((mission) =>
      h.request("missions.addSession", { id: mission, session: second, lowerMode: true }),
    ),
  );
  expect(answers.map(({ error }) => error?.code)).toEqual([undefined, "not_allowed"]);
  expect(await partsOf(h, other.id)).toEqual([]);
});

test("each reason to refuse to take a thread out has its code, and changes nothing", async () => {
  const { h, id, chief } = await scene();
  const [payment] = await addParts(h, chief, "Payment");
  await h.end(await launchPart(h, chief, payment!));
  const session = await own(h);
  const thread = await add(h, id, session);
  const code = async (params: object) =>
    (await refused(h, "missions.takeOut", { id, thread, ...params })).code;
  expect(await code({ id: noMission })).toBe("not_found");
  expect(await code({ thread: noMission })).toBe("not_found");
  const began = await refused(h, "missions.takeOut", { id, thread: payment });
  expect(began.code).toBe("not_allowed");
  expect(began.message).toMatch(/began in this project.*stays there/);

  await write(h, session, "Go on");
  ask(h, session);
  const resolving = h.request("missions.changeThread", { id, thread, resolved: true });
  await settle();
  expect(await code({})).toBe("session_busy");
  h.report(session, { type: "turn-ended", outcome: "interrupted" });
  await resolving;
  await h.ask("missions.archive", { id, archived: true });
  expect(await code({})).toBe("session_archived");
});

test("a thread that a new session is being started for cannot be taken out", async () => {
  let release = () => {};
  let held = Promise.resolve();
  const asked = vi.fn();
  const runGit = async () => {
    asked();
    await held;
    throw new Error("No Git");
  };
  const { h, id, chief } = await scene({}, { runGit, folder: folder() });
  const thread = await add(h, id, await own(h));
  await write(h, chief, "Go on");
  asked.mockClear();
  held = new Promise((resolve) => (release = resolve));
  const input = { part: thread, text: "More", worktree: true };
  const starting = h.call("mission_start_session", input, chief);
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  expect(await refused(h, "missions.takeOut", { id, thread })).toMatchObject({
    code: "session_busy",
  });
  release();
  expect(await starting).toHaveProperty("error");
  await takeOut(h, id, thread);
});

const states: Record<string, (h: Harness, session: string, id: string, part: string) => unknown> = {
  "at rest": () => {},
  "at work": (h, session) => write(h, session, "Go on"),
  "with an open question": async (h, session) => {
    await write(h, session, "Go on");
    ask(h, session);
    await settle();
  },
  resolved: (h, _, id, thread) => h.ask("missions.changeThread", { id, thread, resolved: true }),
  "archived alone": (h, session) => h.ask("sessions.archive", { session, archived: true }),
};

test.each(Object.keys(states))("a thread is taken out %s", async (name) => {
  const { h, id, chief } = await scene();
  const session = await own(h, { mode: "full-access" });
  const part = await add(h, id, session, true);
  await states[name]!(h, session, id, part);
  const before = h.data(session);
  const asked = turns(h, chief).length;
  expect(await takeOut(h, id, part)).toEqual({});
  expect(threadOf(h, part)).toEqual({ removed: true });
  const after = h.data(session);
  expect(after.mission).toBeUndefined();
  expect(after).toMatchObject({ state: before.state, mode: "auto" });
  expect(after.request?.id).toBe(before.request?.id);
  expect(after.archivedAt).toBe(before.archivedAt);
  expect(await partsOf(h, id)).toEqual([]);
  expect(notices(h, session)).toEqual([joined, left]);
  expect(lines(h, chief).map(({ act }) => act)).toEqual(["moved", "left"]);
  expect(lines(h, chief)[1]!.threads).toEqual([{ id: part, session, title: "Basket" }]);
  if (name === "at work") {
    await h.end(session, "Went on.");
    expect(h.data(session).state).toBe("done");
  }
  if (name === "archived alone") await h.ask("sessions.archive", { session, archived: false });
  await h.ask("sessions.setMode", { session, mode: "full-access" });
  expect(h.data(session).mode).toBe("full-access");
  expect(await takeOut(h, id, part)).toEqual({});
  expect(notices(h, session)).toHaveLength(2);
  await h.wake(hour);
  expect(turns(h, chief)).toHaveLength(asked);
  expect(newsOf(h, id)).toEqual([]);
});

test("a second session of the thread leaves with it", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h);
  const part = await add(h, id, session);
  await write(h, chief, "Go on");
  const second = await launchPart(h, chief, part);
  await h.ask("sessions.archive", { session, archived: true });
  await takeOut(h, id, part);
  for (const one of [session, second]) {
    expect(h.data(one).mission).toBeUndefined();
    expect(notices(h, one).at(-1)).toBe(left);
  }
  expect(h.data(session).archivedAt).not.toBeNull();
  expect(h.data(second).state).toBe("working");
  expect(
    h.db.prepare("SELECT moved_at IS NULL AS ours FROM mission_moves WHERE session=?").get(second),
  ).toEqual({ ours: 1 });
  await h.end(chief);
  await write(h, chief, "What now?");
  expect(turns(h, chief).at(-1)).toContain(second);
  await h.end(second);
  await write(h, second, "Go on");
  expect(turns(h, second).at(-1)).toContain("took this session out of the project “The new shop”");
});

test("out of a paused project what only the pause held goes on", async () => {
  const { h, id } = await scene();
  const asks = await own(h, { title: "Asks", works: true });
  ask(h, asks);
  const stops = await own(h, { title: "Stops", works: true });
  for (const session of [asks, stops]) await write(h, session, "Then more", { delivery: "queue" });
  const parts = [await add(h, id, asks), await add(h, id, stops)] as const;
  await h.request("missions.pause", { id, paused: true }, async () =>
    h.report(stops, { type: "turn-ended", outcome: "interrupted" }),
  );
  await settle();
  expect(h.data(stops).state).toBe("stopped");
  for (const part of parts) await takeOut(h, id, part);
  expect(h.data(stops).state).toBe("stopped");
  expect(entity(h, "mission", id)).toMatchObject({ cutOff: [] });
  const request = h.data(asks).request!.id;
  const answer = { kind: "question", answers: [{ chosen: [], written: "Blue" }] };
  await h.ask("sessions.answer", { session: asks, request, answer });
  await h.end(asks, "It is blue.");
  expect(turns(h, asks).at(-1)).toContain("Then more");
  await write(h, stops, "Go on");
  expect(h.data(stops).state).toBe("working");
});

test("a message that waited because of the pause goes out when its session leaves", async () => {
  const { h, id } = await scene();
  const session = await own(h, { works: true });
  ask(h, session);
  await write(h, session, "Then more", { delivery: "queue" });
  const part = await add(h, id, session);
  await h.ask("missions.pause", { id, paused: true });
  await h.end(session);
  expect(turns(h, session)).toHaveLength(1);
  await takeOut(h, id, part);
  expect(turns(h, session).at(-1)).toContain("Then more");
});

test("news of a thread that left is not told, and that of a running turn stays until it ends", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h);
  const part = await add(h, id, session);
  await write(h, session, "Go on");
  await h.end(session, "News that nobody hears.");
  expect(newsOf(h, id)).toHaveLength(1);
  await takeOut(h, id, part);
  expect(newsOf(h, id)).toEqual([]);
  await h.wake(hour);
  expect(turns(h, chief).join()).not.toContain("nobody hears");

  const again = await add(h, id, session);
  await write(h, session, "Go on");
  await h.end(session, "News on its way.");
  await h.wake(hour);
  expect(turns(h, chief).at(-1)).toContain("News on its way.");
  await takeOut(h, id, again);
  expect(newsOf(h, id)).toHaveLength(1);
  h.report(chief, failed);
  await settle();
  expect(newsOf(h, id)).toEqual([]);
});

test("a question in plain words waits for the person only while its session is a thread", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h, { works: true });
  const asksOf = async () => (await h.ask("missions.get", { id })).asks;
  await h.end(session, "The basket is there. Which colour should it have?");
  const thread = await add(h, id, session);
  expect(await asksOf()).toEqual([]);
  await write(h, session, "Go on");
  await h.end(session, "It is green. Should the button be green too?");
  expect(await asksOf()).toMatchObject([{ kind: "question", session, part: thread }]);
  await takeOut(h, id, thread);
  expect(await asksOf()).toEqual([]);
  await h.wake();
  expect(h.agent.opened.flatMap(({ turns }) => turns).join()).not.toContain("green too");
  expect(h.data(chief).state).toBe("done");
});

test("the place of a session that left is free for a thread that waits for room", async () => {
  const { h, id, chief } = await scene({ maxSessions: 1 });
  const session = await own(h, { works: true });
  const part = await add(h, id, session);
  await write(h, chief, "Suggest something");
  const { threads } = await h.result<{ threads: { id: string }[] }>(
    "mission_suggest",
    { threads: [{ title: "Payment", about: "People can pay.", text: "Build it" }] },
    chief,
  );
  await h.end(chief);
  await h.ask("missions.startThreads", { id, threads: [threads[0]!.id] });
  await settle();
  const payment = async () => (await partsOf(h, id)).find(({ title }) => title === "Payment")!;
  expect((await payment()).session).toBeNull();
  await takeOut(h, id, part);
  await h.wake(1000);
  expect((await payment()).session).not.toBeNull();
  expect(h.data(session).state).toBe("working");
});

test("a session that comes back has its old id, open and at the end", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h);
  const part = await add(h, id, session);
  await h.ask("missions.changeThread", { id, thread: part, resolved: true });
  await takeOut(h, id, part);
  await addParts(h, chief, "Payment");
  await h.ask("sessions.rename", { session, title: "Cart" });
  h.clock.advance(1000);
  expect(await add(h, id, session)).toBe(part);
  expect((await partsOf(h, id)).map(({ title, state }) => [title, state])).toEqual([
    ["Payment", "next"],
    ["Cart", "working"],
  ]);
  expect(threadOf(h, part)).toMatchObject({
    origin: "moved",
    state: "idle",
    createdAt: h.clock.now(),
  });
  expect(notices(h, session)).toEqual([joined, left, joined]);

  await takeOut(h, id, part);
  const at = h.clock.now();
  new MissionStore(h.db).savePart(id, {
    id: part,
    title: "Another",
    detail: "",
    state: "next",
    note: "",
    updatedAt: at,
  });
  const fresh = await add(h, id, session);
  expect(fresh).not.toBe(part);
  await takeOut(h, id, fresh);
  const other = await begin(h, { title: "The old shop" });
  expect([part, fresh]).not.toContain(await add(h, other.id, session));
});

const ofMoves = /This comes from Whaleshark.*(?:moved these|took these)/s;

test("the coordinator hears of who came and who left with its next turn, once it ended well", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h);
  const brief = await own(h, { title: "Came and went" });
  const part = await add(h, id, session);
  await takeOut(h, id, await add(h, id, brief));

  await write(h, chief, "How is it going?");
  const told = () => turns(h, chief).at(-1)!;
  expect(told()).toContain(`[Basket](thread:${part}) (session ${session}), idle, in /srv/api`);
  expect(told()).toContain("session_read");
  expect(told()).not.toContain("Came and went");
  h.report(chief, failed);
  await settle();
  await write(h, chief, "Again");
  expect(told()).toContain(`[Basket](thread:${part})`);
  await h.end(chief, "Good.");
  await write(h, chief, "Thanks");
  expect(told()).toBe("Thanks");
  await h.end(chief);

  await takeOut(h, id, part);
  await add(h, id, session);
  await write(h, chief, "And now?");
  expect(told()).toBe("And now?");
  await h.end(chief);
  await takeOut(h, id, part);
  await write(h, chief, "And now?");
  expect(told()).toContain(`“Basket” (session ${session})`);
  expect(told()).toContain("ordinary session of the person now");
  await h.end(chief);
  await write(h, chief, "Thanks");
  expect(told()).toBe("Thanks");
});

test("a move in the middle of a turn is told with the next one", async () => {
  const { h, id, chief } = await scene();
  await write(h, chief, "Look around");
  const part = await add(h, id, await own(h));
  expect(turns(h, chief).at(-1)).toBe("Look around");
  await h.end(chief);
  await write(h, chief, "Thanks");
  expect(turns(h, chief).at(-1)).toContain(`thread:${part}`);
});

test("of many threads twenty are named", async () => {
  const { h, id, chief } = await scene();
  for (let index = 0; index < 23; index++) await add(h, id, await own(h, { title: `No ${index}` }));
  await write(h, chief, "Look");
  const told = turns(h, chief).at(-1)!;
  expect(told.match(/thread:/g)).toHaveLength(20);
  expect(told).toContain("- and 3 more");
  await h.end(chief);
  await write(h, chief, "Thanks");
  expect(turns(h, chief).at(-1)).toBe("Thanks");
});

test("a restart keeps what both agents were not told", async () => {
  const db = sharedDatabase();
  const first = await scene({}, { db });
  const { id, chief } = first;
  const stays = await own(first.h);
  const leaves = await own(first.h, { title: "Search" });
  await add(first.h, id, stays);
  await takeOut(first.h, id, await add(first.h, id, leaves));

  db.prepare(
    "INSERT INTO worktrees VALUES ('tree', 'p', ?, '/repo', '/tree', '/tree', 'tree', '{}', 'head', 'ready', 0, NULL, NULL)",
  ).run(stays);
  db.prepare("UPDATE sessions SET worktree_id='tree' WHERE id=?").run(stays);

  const h = await setup({ db });
  await h.wake(goOnAfterMs);
  await write(h, chief, "Look");
  expect(turns(h, chief).at(-1)).toContain(`(session ${stays}), idle, in /tree`);
  expect(turns(h, chief).at(-1)).toMatch(ofMoves);
  expect(turns(h, chief).at(-1)).toContain(stays);
  await write(h, stays, "Go on");
  expect(turns(h, stays).at(-1)).toContain("moved this session into a project");
  await write(h, leaves, "Go on");
  expect(turns(h, leaves).at(-1)).toContain("took this session out of the project");
});

test("the agent hears what holds from now on, and that the conversation still counts", async () => {
  const { h, id } = await scene();
  const session = await own(h);
  const part = await add(h, id, session);
  await write(h, session, "Go on");
  const told = () => turns(h, session).at(-1)!;
  expect(told()).toMatch(/^This comes from Whaleshark.*The person moved this session into/s);
  expect(told()).toContain(definition.goal);
  expect(told()).toContain("still count");
  expect(told()).toMatch(/The new message follows\.\n+Go on$/);
  expect(told()).not.toContain("gave you its subject");
  await h.end(session);
  await write(h, session, "Thanks");
  expect(told()).toBe("Thanks");
  await h.end(session);

  await takeOut(h, id, part);
  await write(h, session, "Go on");
  expect(told()).toContain("took this session out of the project “The new shop”");
  expect(told()).toContain("ordinary session");
  expect(told()).not.toContain(definition.goal);
  h.report(session, failed);
  await settle();
  await write(h, session, "Again");
  expect(told()).toContain("took this session out");
  await h.end(session);
  await write(h, session, "Thanks");
  expect(told()).toBe("Thanks");
});

test("a session that went on to another project hears of both in one text", async () => {
  const { h, id } = await scene();
  const other = await begin(h, { title: "The old shop", goal: "Close it." });
  const session = await own(h);
  await takeOut(h, id, await add(h, id, session));
  await add(h, other.id, session);
  await write(h, session, "Go on");
  const told = turns(h, session).at(-1)!;
  expect(told.indexOf("out of the project “The new shop”")).toBeGreaterThan(-1);
  expect(told.indexOf("“The old shop”")).toBeGreaterThan(told.indexOf("“The new shop”"));
  expect(told).toContain("Close it.");
  expect(told).not.toContain("Go on as an ordinary session");
});

test("no message goes into a turn that ran when the session came or the rules changed", async () => {
  const { h, id } = await scene();
  const session = await own(h, { works: true });
  await add(h, id, session);
  await h.ask("missions.update", { id, rules: "Only blue." });
  await settle();
  expect(h.agentOf(session).steers).toEqual([]);
  await h.end(session);
  await write(h, session, "Go on");
  expect(turns(h, session).at(-1)).toContain("Only blue.");
  expect(turns(h, session).at(-1)).toContain("moved this session into");
});

test("going back in the chat tells again what only its lost turns told", async () => {
  const { h, id, chief } = await scene();
  Object.assign(h.agent.adapter, { copies: true });
  const session = await own(h);
  h.report(chief, { type: "reference", reference: "chief" });
  const lastItem = () => h.chat(chief).at(-1)!.id;
  const talk = talkIn(h, chief);
  await talk("Hello");
  const part = await add(h, id, session);
  await talk("Look");
  expect(await talk("Look again", { replaces: lastItem() })).toContain(
    `[Basket](thread:${part}) (session ${session})`,
  );

  await talk("Wait");
  const wait = lastItem();
  const moved = await add(h, id, await own(h, { title: "Search" }));
  await talk("Fine");
  const heard = await talk("Wait a bit", { replaces: wait });
  expect(heard).toContain(`[Search](thread:${moved}), idle, was moved in there`);
  expect(heard).not.toContain("was written to there");
  expect(heard).not.toContain("[Basket]");
  expect(heard.match(/\[Search\]/g)).toHaveLength(1);
});

test("a changed message does not go on in a session that was moved in after it", async () => {
  const { h, id, chief } = await scene();
  Object.assign(h.agent.adapter, { copies: true });
  h.report(chief, { type: "reference", reference: "chief" });
  const talk = talkIn(h, chief);
  await talk("Wait");
  const wait = h.chat(chief).at(-1)!.id;
  const part = await add(h, id, await own(h));
  await write(h, chief, "Tell it that the basket is red");
  await followUp(h, chief, { thread: part, text: "Red" });
  await h.end(chief);

  await write(h, chief, "Start a thread about a lamp", { replaces: wait });
  expect(turns(h, chief).at(-1)).toContain("was moved in and written to there");
  h.report(chief, { type: "reference", reference: "lamp" });
  await start(h, chief, "Lamp");
  await h.end(chief);

  await write(h, chief, "Tell the basket that it is blue");
  h.report(chief, { type: "reference", reference: "blue" });
  h.report(chief, { type: "point", point: { before: "blue" } });
  await followUp(h, chief, { thread: part, text: "Blue" });
  await h.end(chief);
  await write(h, chief, "Start a thread about a chair", {
    replaces: h.chat(chief).findLast(({ kind }) => kind === "user")!.id,
  });
  expect(turns(h, chief).at(-1)).toContain("was written to there");
  await start(h, chief, "Chair");
});

test.each(["an edit", "a step back"])(
  "%s before the message that told the agent that its session left tells it again",
  async (way) => {
    const { h, id } = await scene();
    Object.assign(h.agent.adapter, { copies: true });
    const session = await own(h);
    h.report(session, { type: "reference", reference: "own" });
    const talk = talkIn(h, session);
    const replace = async (item: string, text: string) => {
      if (way === "an edit") return talk(text, { replaces: item });
      await h.ask("sessions.goBack", { session, item });
      return talk(text);
    };
    const left = "took this session out of the project “The new shop”";
    const lastItem = () => h.chat(session).at(-1)!.id;
    await takeOut(h, id, await add(h, id, session));
    expect(await talk("One")).toContain(left);
    const one = lastItem();
    expect(await talk("Two")).toBe("Two");
    expect(await replace(lastItem(), "Two again")).toBe("Two again");
    expect(await replace(one, "One again")).toContain(left);
    expect(await talk("Three")).toBe("Three");
  },
);

test("a step back that is undone tells the agent nothing again", async () => {
  const { h, id } = await scene();
  Object.assign(h.agent.adapter, { copies: true });
  const session = await own(h);
  h.report(session, { type: "reference", reference: "own" });
  const talk = talkIn(h, session);
  await takeOut(h, id, await add(h, id, session));
  await talk("One");
  await h.ask("sessions.goBack", { session, item: h.chat(session).at(-1)!.id });
  await h.sessions.undoGoBack({ session });
  expect(await talk("Two")).toBe("Two");
});

test("a fresh coordinator and mission_read mark a thread that was moved in", async () => {
  const { h, id, chief } = await scene();
  const part = await add(h, id, await own(h));
  const read = await h.result<{ parts: Record<string, unknown>[] }>(
    "mission_read",
    { view: "parts" },
    chief,
  );
  expect(read.parts).toMatchObject([{ id: part, movedInByThePerson: true }]);
});

test("the coordinator can follow up in it, and cannot drop it", async () => {
  const { h, id, chief } = await scene();
  const session = await own(h);
  const part = await add(h, id, session);
  await write(h, chief, "Tell them");
  const drop = await h.call("mission_part", { parts: [{ part, state: "dropped" }] }, chief);
  expect(drop).toHaveProperty("error");
  expect(JSON.stringify(drop)).toContain("ask the person to take it out");
  await h.result("mission_follow_up", { thread: part, text: "Make it blue" }, chief);
  await settle();
  expect(turns(h, session).at(-1)).toContain("Make it blue");
  expect(turns(h, session).at(-1)).toContain(definition.goal);
});

test("a session whose part an older server dropped leaves at the start and can run", async () => {
  const db = sharedDatabase();
  const first = await scene({}, { db });
  const { id, chief } = first;
  const session = await own(first.h);
  const part = await add(first.h, id, session);
  new MissionStore(db).removePart(id, part);

  const h = await setup({ db });
  await h.wake(goOnAfterMs);
  expect(h.data(session).mission).toBeUndefined();
  expect(notices(h, session)).toEqual([joined, left]);
  await write(h, session, "Go on");
  expect(h.data(session).state).toBe("working");
  expect(turns(h, session).at(-1)).toContain("took this session out");
  await write(h, chief, "Look");
  expect(turns(h, chief).at(-1)).not.toMatch(ofMoves);
});

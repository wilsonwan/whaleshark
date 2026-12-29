import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  defaultMissionRules,
  defaultMissionSessions,
  missionLimits,
  missionNamesFeature,
  missionSchema,
  privateFilesFeature,
  type MethodName,
  type Mission,
  type Result,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "../adapter.ts";
import { PatientDatabase } from "../full-disk.ts";
import { migrations } from "../migrations.ts";
import { memoryDatabase } from "../test-connection.ts";
import { tick } from "../tools/test-secrets.ts";
import { project, setup as sessionSetup } from "../tools/test-session-tools.ts";
import { longestNewsQuietMs } from "./hold.ts";
import { quietMs } from "./missions.ts";
import {
  beforeTheFirstMessage,
  beginning as opened,
  changed,
  firstTurn,
  givenGoal,
  noGoal,
} from "./opening.ts";
import { MissionStore, type StoredMission } from "./store.ts";
import { beginText } from "./words.ts";

const agent = { agent: "test", model: null, thinkingLevel: null };
const name = { title: "Kites", icon: "", coordinator: agent, worker: agent };
const goal = "People can buy kites.";
const whole = { ...name, goal, folders: [project] };
const isNew = "This project is new.";
const day = 86_400_000;

const settle = async () => {
  for (let i = 0; i < 12; i++) await tick();
};

function folder() {
  const path = mkdtempSync(join(tmpdir(), "whaleshark-opening-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function setup(options: Parameters<typeof sessionSetup>[0] = {}) {
  const home = options.home ?? folder();
  const dataDir = join(home, ".whaleshark");
  const h = sessionSetup({ features: [missionNamesFeature], ...options, home, dataDir });
  let last = 0;
  const request = async <M extends MethodName>(method: M, params: unknown) => {
    const id = ++last;
    h.peer.request(id, method, params);
    await settle();
    return (await h.peer.reply(id)) as {
      result?: Result<M>;
      error?: { code: string; message: string };
    };
  };
  const ask = async <M extends MethodName>(method: M, params: unknown) => {
    const { result, error } = await request(method, params);
    if (error) throw new Error(`${error.code}: ${error.message}`);
    return result!;
  };
  const refused = async (method: MethodName, params: unknown) =>
    (await request(method, params)).error?.code;
  const create = async (params: object = name) => {
    const { mission } = await ask("missions.create", params);
    return { mission, id: mission.id, chief: mission.session! };
  };
  const mission = async (id: string) => (await ask("missions.get", { id })).mission;
  const openedFor = (session: string) =>
    h.agent.opened.filter(({ options }) => options.sessionId === session);
  const turns = (session: string) => openedFor(session).flatMap((one) => one.turns);
  const report = (session: string, event: AdapterEvent) =>
    openedFor(session).at(-1)!.options.report(event);
  const end = async (session: string, text?: string) => {
    if (text !== undefined)
      report(session, {
        type: "item-added",
        key: `said ${++last}`,
        content: { kind: "agent", author: "Tester", model: null, streaming: false, text },
      });
    report(session, { type: "turn-ended", outcome: "done" });
    await settle();
  };
  const wait = async (ms: number) => {
    h.clock.advance(ms);
    await settle();
  };
  /** A folder on disk is looked at before its agent opens. */
  const got = (session: string, count: number) =>
    vi.waitFor(() => expect(turns(session)).toHaveLength(count));
  const say = async (session: string, text: string) => {
    const before = turns(session).length;
    await ask("sessions.send", { session, text });
    await got(session, before + 1);
  };
  const items = (session: string) => h.sessions.fetch({ session }).items;
  const addPart = async (chief: string, title = "Sails") => {
    const { parts } = await h.result<{ parts: { id: string }[] }>(
      "mission_part",
      { parts: [{ title }] },
      chief,
    );
    return parts[0]!.id;
  };
  const startPart = async (chief: string, part: string, more: object = {}) => {
    const answer = await h.call(
      "mission_start_session",
      { part, text: "Sew them", ...more },
      chief,
    );
    if (!("text" in answer)) return answer;
    const { session } = JSON.parse(answer.text) as { session: { id: string } };
    await got(session.id, 1);
    return session.id;
  };
  const folders = () =>
    h.db.prepare("SELECT id, path FROM projects WHERE removed_at IS NULL").all();
  const privateFolders = () => {
    const root = join(dataDir, "without-folder");
    return existsSync(root) ? readdirSync(root) : [];
  };
  return {
    ...h,
    home,
    dataDir,
    request,
    ask,
    refused,
    create,
    mission,
    openedFor,
    turns,
    report,
    end,
    wait,
    say,
    items,
    addPart,
    startPart,
    folders,
    privateFolders,
    again: (features?: string[]) => setup({ db: h.db, home, ...(features && { features }) }),
  };
}

test("a name is enough, and the project costs nothing until the person writes", async () => {
  const h = setup();
  const { mission, id, chief } = await h.create();
  const own = mission.folders[0]!;
  expect(missionSchema.parse(mission)).toEqual(mission);
  expect(mission).toMatchObject({
    title: "Kites",
    goal: "Kites",
    endless: true,
    maxSessions: defaultMissionSessions,
    rules: defaultMissionRules,
    standIn: ["goal", "folder"],
    opening: "waits",
  });
  expect(mission.folders).toHaveLength(1);
  expect(h.data(chief)).toMatchObject({
    project: own,
    state: "idle",
    unread: false,
    title: "Kites",
  });
  const path = join(h.dataDir, "without-folder", own);
  expect(statSync(path).mode & 0o777).toBe(0o700);
  h.peer.request(901, "directory.subscribe", {});
  const { result } = await h.peer.reply(901);
  const { entities } = result as { entities: { kind: string; id: string; data: object }[] };
  expect(entities.find((entity) => entity.id === own)?.data).toMatchObject({
    path,
    withoutFolder: true,
  });
  expect(entities.find((entity) => entity.kind === "mission")?.data).not.toHaveProperty("opening");

  await h.wait(longestNewsQuietMs);
  const after = h.again();
  await after.wait(longestNewsQuietMs);
  for (const server of [h, after]) {
    expect(server.agent.opened).toEqual([]);
    expect(server.items(chief)).toEqual([]);
  }
  expect(await after.mission(id)).toEqual(mission);
  expect(h.failed).toEqual([]);
});

test.each([
  { given: { goal }, standIn: ["folder"], opening: "begins", endless: false },
  { given: { folders: [project] }, standIn: ["goal"], opening: "begins", endless: true },
  { given: { goal, folders: [project] }, standIn: undefined, opening: "begins", endless: false },
  { given: { goal, endless: true }, standIn: ["folder"], opening: "begins", endless: true },
])("the first project has what was given: $given", async ({ given, endless, ...rest }) => {
  const h = setup();
  const { mission } = await h.create({ ...name, ...given });
  expect({ standIn: mission.standIn, opening: mission.opening }).toEqual(rest);
  expect(mission.endless).toBe(endless);
});

test("what is refused leaves nothing behind", async () => {
  const h = setup();
  const before = h.folders();
  const cases: [object, string][] = [
    [{ ...name, endless: false }, "invalid_params"],
    [{ ...name, title: " " }, "invalid_params"],
    [{ ...name, goal: " " }, "invalid_params"],
    [{ ...name, folders: [] }, "invalid_params"],
    [{ ...name, folders: ["gone"] }, "not_found"],
    [{ ...name, coordinator: { ...agent, agent: "missing" } }, "agent_unavailable"],
    [{ ...name, coordinator: { ...agent, agent: "nobody" } }, "unknown_agent"],
    [{ ...name, worker: { ...agent, agent: "missing" } }, "agent_unavailable"],
    [{ ...name, coordinator: { ...agent, agent: "high" }, mode: "ask" }, "mode_unavailable"],
  ];
  const sessions = h.db.prepare("SELECT count(*) AS n FROM sessions").get();
  for (const [params, code] of cases)
    expect([params, await h.refused("missions.create", params)]).toEqual([params, code]);
  expect(h.folders()).toEqual(before);
  expect(h.privateFolders()).toEqual([]);
  expect(new MissionStore(h.db).all()).toEqual([]);
  expect(h.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual(sessions);
});

test("a disk that fills up while the project is made leaves no folder and no project", async () => {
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
  const before = h.folders();
  free = 0;
  expect(await h.refused("missions.create", name)).toBe("storage_full");
  expect(h.folders()).toEqual(before);
  expect(h.privateFolders()).toEqual([]);
  expect(new MissionStore(db).all()).toEqual([]);
  h.peer.request(901, "directory.subscribe", {});
  const { result } = await h.peer.reply(901);
  expect(JSON.stringify(result)).not.toContain("withoutFolder");
});

test("only the first project of a computer gets a turn, five seconds after it was made", async () => {
  const h = setup();
  const first = await h.create(whole);
  const second = await h.create({ ...whole, title: "Boats", goal: "Boats float." });
  expect(first.mission.opening).toBe("begins");
  expect(second.mission.opening).toBe("waits");
  await h.wait(quietMs - 1);
  expect(h.agent.opened).toEqual([]);
  await h.wait(1);
  const [turn] = h.turns(first.chief);
  expect(turn).toContain(goal);
  expect(turn).toContain(isNew);
  expect(turn).toMatch(new RegExp(`The new message follows\\.\\n\\n${firstTurn.slice(0, 40)}`));
  expect(turn).not.toContain("in the same answer");
  expect(h.items(first.chief)).toEqual([
    expect.objectContaining({ kind: "user", news: { reported: 0, merged: 0, decided: 0 } }),
  ]);
  await h.end(first.chief, "I suggest three pieces of work.");
  await h.wait(longestNewsQuietMs);
  await h.again().wait(longestNewsQuietMs);
  expect(h.turns(first.chief)).toHaveLength(1);
  expect(h.turns(second.chief)).toEqual([]);
  expect((await h.mission(first.id)).opening).toBe("begins");
});

test("a project with only a name is the first one too, also when it is archived", async () => {
  const h = setup();
  const { id } = await h.create();
  await h.ask("missions.archive", { id, archived: true });
  const { mission, chief } = await h.create(whole);
  expect(mission.opening).toBe("waits");
  await h.wait(longestNewsQuietMs);
  expect(h.turns(chief)).toEqual([]);
});

test("of two projects made at once only one is the first", async () => {
  const h = setup();
  h.peer.request(801, "missions.create", whole);
  h.peer.request(802, "missions.create", whole);
  await settle();
  const made = (await Promise.all([h.peer.reply(801), h.peer.reply(802)])).map(
    ({ result }) => (result as { mission: Mission }).mission.opening,
  );
  expect(made.toSorted((a, b) => a!.localeCompare(b!))).toEqual(["begins", "waits"]);
});

test("an app without the word sees what it saw before, and its project counts as the first", async () => {
  const h = setup({ features: [] });
  const { mission, chief } = await h.create(whole);
  expect(mission).not.toHaveProperty("opening");
  expect(mission).not.toHaveProperty("standIn");
  expect(mission.endless).toBe(false);
  expect(h.turns(chief)).toHaveLength(1);
  expect(h.turns(chief)[0]).toContain(beginText);
  expect(h.turns(chief)[0]).not.toContain(isNew);
  expect(await h.startPart(chief, await h.addPart(chief))).toEqual(expect.any(String));
  const later = await h.create({ ...name, goal });
  expect(later.mission).toMatchObject({ standIn: ["folder"], opening: "waits" });
  await h.wait(longestNewsQuietMs);
  expect(h.turns(later.chief)).toEqual([]);
});

test("the turn that was still due comes once after a restart", async () => {
  const h = setup();
  const { chief } = await h.create(whole);
  const after = h.again();
  await after.wait(quietMs);
  expect(after.turns(chief)).toHaveLength(1);
  await after.end(chief, "I suggest two.");
  const last = after.again();
  await last.wait(longestNewsQuietMs);
  expect(last.turns(chief)).toEqual([]);
});

test.each([0, quietMs - 1, quietMs])(
  "a message after %i ms and the turn by itself are never two turns",
  async (ms) => {
    const h = setup();
    const { chief } = await h.create(whole);
    if (ms) h.clock.advance(ms);
    h.peer.request(801, "sessions.send", { session: chief, text: "Hello", delivery: "steer" });
    await settle();
    await h.wait(longestNewsQuietMs);
    expect(h.turns(chief)).toHaveLength(1);
    if (ms === quietMs) return;
    const [turn] = h.turns(chief);
    expect(turn).toContain(goal);
    expect(turn).toMatch(/Hello$/);
    expect(turn).toContain("in the same answer");
    expect(turn).not.toContain(firstTurn);
    await h.end(chief, "Shall I begin?");
    await h.wait(longestNewsQuietMs);
    expect(h.turns(chief)).toHaveLength(1);
  },
);

test("the transaction of the turn sees a message that came just before it", async () => {
  const h = setup();
  const { id, chief } = await h.create(whole);
  const { session } = h.sessions.start({ project, agent: "test" });
  const write = h.sessions.beforeStop.bind(h.sessions);
  let isWritten = false;
  vi.spyOn(h.sessions, "beforeStop").mockImplementation((target, deliver) => {
    if (target === chief && !isWritten) {
      isWritten = true;
      h.db.prepare("UPDATE sessions SET seq=1 WHERE id=?").run(chief);
    }
    return write(target, deliver);
  });
  await h.wait(quietMs);
  expect(isWritten).toBe(true);
  expect(h.turns(chief)).toEqual([]);
  expect(h.logs.join()).not.toContain(`Could not wake the coordinator of the project ${id}`);
  expect(session.data.state).toBe("idle");
});

test("an archived project starts nothing until it is back", async () => {
  const h = setup();
  const { id, chief } = await h.create(whole);
  await h.ask("missions.archive", { id, archived: true });
  await h.wait(longestNewsQuietMs);
  expect(h.agent.opened).toEqual([]);
  await h.ask("missions.archive", { id, archived: false });
  await h.wait(quietMs);
  expect(h.turns(chief)).toHaveLength(1);
});

test("a turn that cannot be started is tried again, and one that failed is not", async () => {
  const h = setup();
  const { chief } = await h.create(whole);
  const release = h.sessions.claimMove(chief);
  await h.wait(quietMs);
  release();
  await h.wait(quietMs);
  expect(h.turns(chief)).toEqual([]);
  await h.wait(5 * 60_000);
  expect(h.turns(chief)).toHaveLength(1);
  h.report(chief, { type: "turn-ended", outcome: "failed", error: "Offline" });
  await settle();
  await h.wait(day);
  expect(h.turns(chief)).toHaveLength(1);
  expect(h.items(chief).at(-1)).toMatchObject({ kind: "turn-end", outcome: "failed" });
  await h.say(chief, "Hello");
  expect(h.turns(chief)).toHaveLength(2);
});

test("a session that takes the place of the first coordinator gets no turn by itself", async () => {
  const h = setup();
  const { id, chief } = await h.create(whole);
  await h.ask("missions.archive", { id, archived: true });
  await h.wait(1);
  await h.ask("sessions.delete", { session: chief });
  await h.ask("missions.archive", { id, archived: false });
  await h.wait(quietMs);
  const { session } = await h.mission(id);
  expect(session).not.toBe(chief);
  await h.wait(longestNewsQuietMs);
  expect(h.turns(session!)).toEqual([]);
});

test("the first message of a later project brings the goal, the folders and how to begin", async () => {
  const h = setup();
  await h.create();
  const { chief } = await h.create(whole);
  await h.say(chief, "Hello");
  await h.ask("sessions.send", { session: chief, text: "Make it red", delivery: "steer" });
  const [turn, ...others] = h.turns(chief);
  expect(others).toEqual([]);
  expect(turn).toContain(goal);
  expect(turn).toContain("- API: /srv/api (id p)");
  expect(turn).toContain(isNew);
  expect(turn).not.toContain("in the same answer");
  const [steered] = h.openedFor(chief)[0]!.steers;
  expect(steered?.text).toBe("Make it red");
  h.report(chief, { type: "message-taken", key: steered!.key });
  await h.end(chief, "Shall I begin?");
  await h.wait(longestNewsQuietMs);
  expect(h.turns(chief)).toHaveLength(1);

  expect(await h.sessions.startAfresh(chief)).toBe(true);
  await h.say(chief, "Yes");
  const fresh = h.turns(chief).at(-1)!;
  expect(fresh).toContain("How it works:");
  expect(fresh).not.toContain(isNew);
});

test("a coordinator that wrote nothing yet is told again how to begin", async () => {
  const h = setup();
  await h.create();
  const { chief } = await h.create(whole);
  await h.say(chief, "Hello");
  h.report(chief, { type: "turn-ended", outcome: "failed", error: "Offline" });
  await settle();
  await h.sessions.startAfresh(chief);
  await h.say(chief, "Hello again");
  expect(h.turns(chief).at(-1)).toContain(isNew);
});

test("the coordinator starts no session before the person has written", async () => {
  const h = setup();
  const { id, chief } = await h.create({ ...whole, mode: "accept-edits" });
  await h.wait(quietMs);
  const part = await h.addPart(chief);
  const refusal = { error: expect.stringMatching(/^not_allowed.*Suggest the work/) };
  expect(await h.startPart(chief, part)).toMatchObject(refusal);
  const automation = { name: "a", prompt: "b", when: { everyMinutes: 15 }, target: { new: {} } };
  expect(await h.call("schedule_create", automation, chief)).toMatchObject(refusal);
  expect((await h.ask("missions.get", { id })).parts).toMatchObject([
    { state: "next", session: null },
  ]);
  h.report(chief, { type: "reference", reference: "chief" });
  await h.end(chief, "I suggest sails.");

  const after = h.again();
  await after.result("session_send", { session: chief, text: "Start it" });
  await settle();
  expect(after.items(chief).at(-1)).toMatchObject({
    kind: "user",
    from: { session: after.caller },
  });
  expect(await after.startPart(chief, part)).toMatchObject(refusal);
  await after.end(chief, "The person decides.");
  await after.say(chief, "Do it");
  const session = await after.startPart(chief, part);
  expect(session).toEqual(expect.any(String));
  expect((await after.ask("missions.get", { id })).parts).toMatchObject([{ session }]);
});

test("before the person has written the coordinator suggests, and every text says how", async () => {
  const h = setup();
  const { id, chief } = await h.create(whole);
  const { threads } = await h.result<{ threads: { id: string }[] }>(
    "mission_suggest",
    { threads: [{ title: "Sails", about: "Red ones", text: "Sew red sails" }] },
    chief,
  );
  expect(await h.ask("missions.threads", { id })).toMatchObject({
    threads: [{ id: threads[0]!.id, state: "suggested", about: "Red ones", session: null }],
  });
  for (const text of [firstTurn, beforeTheFirstMessage, opened(true)]) {
    expect(text).toContain("mission_suggest");
    expect(text).not.toContain("mission_part");
  }
  for (const text of [firstTurn, opened(true), opened(false)])
    expect(text).toContain("the project keeps");
});

test("an answer counts as a word of the person, closing a question does not", async () => {
  const h = setup();
  const { id, chief } = await h.create(whole);
  await h.wait(quietMs);
  const part = await h.addPart(chief);
  const ask = async () =>
    (await h.result<{ ask: string }>("mission_ask", { text: "Red or blue?" }, chief)).ask;
  await h.ask("missions.answer", { id, ask: await ask() });
  expect(await h.startPart(chief, part)).toHaveProperty("error");
  const open = await ask();
  await h.end(chief, "Which colour?");
  await h.ask("missions.answer", { id, ask: open, text: "Red" });
  expect(await h.startPart(chief, part)).toEqual(expect.any(String));
});

test("a thread that has a session opens the way for others", async () => {
  const h = setup();
  const { id, chief } = await h.create(whole);
  await h.wait(quietMs);
  const [first, second] = [await h.addPart(chief), await h.addPart(chief, "Strings")];
  const started = h.sessions.start({ project, agent: "test" }).session.id;
  new MissionStore(h.db).addMember({ session: started, mission: id, part: first, state: "done" });
  const after = h.again();
  expect(await after.startPart(chief, second)).toEqual(expect.any(String));
});

test("the goal follows the name until the person gives one, which wakes nobody", async () => {
  const h = setup();
  await h.create();
  const { id, chief } = await h.create();
  await h.say(chief, "Hello");
  h.report(chief, { type: "reference", reference: "chief" });
  await h.end(chief, "Hello!");
  const turns = () => h.turns(chief);
  expect(turns()[0]).toContain(noGoal);
  expect(turns()[0]).not.toContain("goal, written by the person");
  expect(await h.result("mission_read", { view: "goal" }, chief)).toMatchObject({ text: noGoal });

  const renamed = await h.ask("missions.update", { id, title: "Boats" });
  expect(renamed.mission).toMatchObject({ goal: "Boats", standIn: ["goal", "folder"] });
  await h.say(chief, "What is new?");
  expect(turns().at(-1)).toBe("What is new?");
  await h.end(chief);

  expect(await h.refused("missions.update", { id, title: " " })).toBe("invalid_params");
  expect(await h.refused("missions.update", { id, endless: false })).toBe("not_allowed");
  expect(await h.refused("missions.update", { id, endless: false, title: "Rafts" })).toBe(
    "not_allowed",
  );
  const given = await h.ask("missions.update", { id, goal });
  expect(given.mission).toMatchObject({ goal, endless: true, standIn: ["folder"] });
  await h.wait(longestNewsQuietMs);
  expect(turns()).toHaveLength(2);
  await h.say(chief, "Go on");
  expect(turns().at(-1)).toContain(`--- goal, written by the person ---\n${goal}`);
  const kept = await h.ask("missions.update", { id, title: "Rafts", endless: false });
  expect(kept.mission).toMatchObject({ title: "Rafts", goal, endless: false });
});

test("a goal can come with its end, and one that is the old name is real afterwards", async () => {
  const h = setup();
  const { id } = await h.create();
  const { mission } = await h.ask("missions.update", { id, goal, endless: false });
  expect(mission).toMatchObject({ goal, endless: false, standIn: ["folder"] });
  const back = await h.ask("missions.update", { id, goal: "Kites" });
  expect(back.mission).toMatchObject({ goal: "Kites", standIn: ["folder"] });
});

test("a goal that an older server stored is real", () => {
  const stored = { title: "Kites", goal: "Kites", standIn: { goal: "Kites" }, endless: true };
  const mission = stored as StoredMission;
  expect(givenGoal(mission)).toBeUndefined();
  const older = { ...mission, goal };
  expect(givenGoal(older)).toBe(goal);
  expect(changed(older, { title: "Boats" })).toEqual({ title: "Boats", goal, endless: true });
  const renamed = { ...mission, title: "Boats" };
  expect(givenGoal(renamed)).toBeUndefined();
  expect(changed(renamed, { rules: "" })).toMatchObject({
    goal: "Kites",
    standIn: { goal: "Kites" },
  });
});

test("no text for an agent shows the name as the goal", async () => {
  const h = setup();
  const { id, chief } = await h.create();
  await h.say(chief, "Sew the sails");
  const worker = (await h.startPart(chief, await h.addPart(chief))) as string;
  await h.end(worker, "Sewn.");
  await h.ask("missions.update", { id, rules: "Ask first." });
  await h.say(worker, "Once more");
  await h.end(chief, "They sew.");
  await h.say(chief, "Go on");
  const texts = [...h.turns(chief), ...h.turns(worker)];
  expect(texts).toHaveLength(4);
  for (const text of texts) {
    expect(text).toContain(noGoal);
    expect(text).not.toMatch(/goal[^\n]*written by the person/);
  }
  expect(texts[2]).toContain("Other sessions may work in this folder now.");
  expect(texts[0]).toContain("Never let two of them write the same files");
});

test("folders that come later go behind the private one, and reach the next turn and thread", async () => {
  const h = setup({ projects: 20 });
  const { id, chief, mission } = await h.create();
  const own = mission.folders[0]!;
  await h.say(chief, "Hello");
  const [brief] = h.turns(chief);
  expect(brief).toContain(`${join(h.dataDir, "without-folder", own)} (id ${own}): it belongs to`);
  await h.end(chief, "Hello!");

  const added = await h.ask("missions.update", {
    id,
    folders: [project],
    ifUnchanged: { folders: [own] },
  });
  expect(added.mission).toMatchObject({ folders: [own, project], standIn: ["goal", "folder"] });
  for (const before of [[project], [own, project]]) {
    const folders = ["other", project];
    const { mission } = await h.ask("missions.update", {
      id,
      folders,
      ifUnchanged: { folders: before },
    });
    expect(mission.folders).toEqual([own, ...folders]);
    await h.ask("missions.update", { id, folders: [own, project] });
  }
  expect(
    await h.refused("missions.update", {
      id,
      folders: ["other"],
      ifUnchanged: { folders: ["other"] },
    }),
  ).toBe("conflict");
  expect(await h.refused("missions.update", { id, folders: [project, own] })).toBe("not_allowed");

  await h.say(chief, "Go on");
  expect(h.turns(chief).at(-1)).toContain("- API: /srv/api (id p)");
  await h.end(chief);
  await h.say(chief, "And on");
  expect(h.turns(chief).at(-1)).toBe("And on");
  const named = (await h.startPart(chief, await h.addPart(chief), { folder: own })) as string;
  const unnamed = (await h.startPart(chief, await h.addPart(chief))) as string;
  expect(h.data(named).project).toBe(own);
  expect(h.data(unnamed).project).toBe(project);

  const many = Array.from({ length: missionLimits.folders }, (_, index) => String(index));
  expect(await h.refused("missions.update", { id, folders: many })).toBe("limit_reached");
  const { mission: full } = await h.ask("missions.update", { id, folders: many.slice(1) });
  expect(full.folders).toEqual([own, ...many.slice(1)]);
});

test("a thread starts in the private folder when there is no other", async () => {
  const h = setup();
  const { chief, mission } = await h.create();
  await h.say(chief, "Go");
  const session = (await h.startPart(chief, await h.addPart(chief))) as string;
  expect(h.data(session).project).toBe(mission.folders[0]);
});

test("the private folder stays as long as a project has it", async () => {
  const h = setup({ features: [missionNamesFeature, privateFilesFeature] });
  const { id, chief, mission } = await h.create();
  const own = mission.folders[0]!;
  const path = join(h.dataDir, "without-folder", own);
  await h.say(chief, "Go");
  const session = (await h.startPart(chief, await h.addPart(chief))) as string;
  await h.end(session, "Sewn.");
  await h.end(chief, "Done.");
  await h.ask("sessions.archive", { session, archived: true });
  expect(await h.ask("sessions.privateFiles", { session })).toMatchObject({
    folder: { path, shared: true },
  });
  expect(await h.refused("sessions.delete", { session, deleteFiles: true })).toBe("not_allowed");
  expect(await h.ask("sessions.delete", { session })).toEqual({ keptPath: path });

  await h.ask("missions.archive", { id, archived: true });
  await h.wait(40 * day);
  expect(existsSync(path)).toBe(true);
  expect(await h.refused("sessions.delete", { session: chief, deleteFiles: true })).toBe(
    "not_allowed",
  );
  expect(await h.ask("sessions.privateFiles", { session: chief })).toMatchObject({
    folder: { shared: true },
  });
  expect(await h.refused("projects.remove", { id: own })).toBe("not_allowed");
  expect(await h.ask("sessions.delete", { session: chief })).toEqual({ keptPath: path });
  expect(h.folders()).toContainEqual({ id: own, path });

  await h.ask("missions.archive", { id, archived: false });
  await h.wait(quietMs);
  const back = await h.mission(id);
  expect(back).toMatchObject({ folders: [own], standIn: ["goal", "folder"] });
  expect(h.data(back.session!).project).toBe(own);
});

test("a private folder that is missing on disk is made again for the next session", async () => {
  const h = setup();
  const { chief, mission } = await h.create();
  const path = join(h.dataDir, "without-folder", mission.folders[0]!);
  rmSync(path, { recursive: true });
  await h.say(chief, "Go");
  expect(statSync(path).mode & 0o777).toBe(0o700);
  rmSync(path, { recursive: true });
  const session = (await h.startPart(chief, await h.addPart(chief))) as string;
  expect(h.openedFor(session)[0]!.options.folder).toBe(path);
  expect(existsSync(path)).toBe(true);
});

test("the private folder can become a real one, and the project says so", async () => {
  const h = setup();
  const { id, chief, mission } = await h.create();
  const own = mission.folders[0]!;
  await h.say(chief, "Go");
  await h.end(chief, "Shall I begin?");
  writeFileSync(join(h.dataDir, "without-folder", own, "notes.md"), "Red");
  const before = await h.mission(id);
  const parent = h.home;
  await h.ask("projects.create", { session: chief, name: "Kites", parent });
  const after = await h.mission(id);
  expect(after).toMatchObject({ folders: [own], standIn: ["goal"] });
  expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
  expect(existsSync(join(parent, "Kites", "notes.md"))).toBe(true);
  await h.say(chief, "Go on");
  expect(h.turns(chief).at(-1)).toContain(`- Kites: ${join(parent, "Kites")} (id ${own})`);
  const session = (await h.startPart(chief, await h.addPart(chief))) as string;
  expect(h.openedFor(session)[0]!.options.folder).toBe(join(parent, "Kites"));
  const { mission: more } = await h.ask("missions.update", { id, folders: [own, project] });
  expect(more).toMatchObject({ folders: [own, project], standIn: ["goal"] });
  expect(await h.refused("missions.update", { id, folders: [project] })).toBe("not_allowed");
});

test("a project of today keeps its folders and their order for threads", async () => {
  const h = setup({ features: [], projects: 1 });
  const { mission, chief } = await h.create({ ...whole, folders: ["0", project] });
  expect(mission.folders).toEqual(["0", project]);
  expect(h.turns(chief)).toHaveLength(1);
  const session = (await h.startPart(chief, await h.addPart(chief))) as string;
  expect(h.data(session).project).toBe("0");
});

test("a missing first folder keeps the coordinator from starting in the second", async () => {
  const path = join(folder(), "shop");
  const h = setup({ features: [], folder: path, projects: 1 });
  const { chief } = await h.create({ ...whole, folders: [project, "0"] });
  expect(h.openedFor(chief)).toEqual([]);
  expect(h.items(chief).at(-1)).toMatchObject({
    kind: "turn-end",
    outcome: "failed",
    why: expect.stringContaining("folder is missing"),
  });

  mkdirSync(path);
  await h.say(chief, "Go on");
  expect(h.openedFor(chief)[0]!.options.folder).toBe(path);
});

test("the fields need no new number, column or table", async () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const shape = () => [
    db.prepare("PRAGMA user_version").get(),
    db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all(),
  ];
  db.exec("INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted')");
  new MissionStore(db);
  const h = setup({ db });
  const before = shape();
  const { id } = await h.create();
  expect(shape()).toEqual(before);
  const row = db.prepare("SELECT definition FROM missions WHERE id=?").get(id);
  expect(JSON.parse(String(row?.definition))).toMatchObject({
    goal: "Kites",
    standIn: { goal: "Kites" },
    opening: "waits",
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { errorCode, missionLimits } from "@whaleshark/protocol";
import type { Attachments } from "../attachments/attachments.ts";
import { goOnAfterMs } from "../cut-off.ts";
import { MethodError } from "../method-error.ts";
import { newsQuietMs } from "./hold.ts";
import { fullPlan } from "./old-parts.ts";
import { newId } from "./store.ts";
import { roomRetryMs } from "./suggestions.ts";
import { addParts, begin, type Harness, launchPart, settle, setup } from "./test-missions.ts";

interface Answer {
  thread: string;
  waits?: true;
  note?: string;
  passedOn?: string;
  session?: { id: string };
}

async function start(h: Harness, chief: string, input: object) {
  const answer = await h.result<Answer>("mission_start_session", input, chief);
  await settle();
  return answer;
}
const titled = (title: string, more: object = {}) => ({ title, text: `Do ${title}`, ...more });

const refused = async (h: Harness, chief: string, tool: string, input: object) => {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};

const threadsOf = async (h: Harness, id: string) =>
  (await h.ask("missions.threads", { id })).threads.toReversed();
const statesOf = async (h: Harness, id: string) =>
  (await threadsOf(h, id)).map(({ title, state }) => `${title} ${state}`);
const threadOf = async (h: Harness, id: string, thread: string) =>
  (await threadsOf(h, id)).find((one) => one.id === thread)!;
const lines = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) => (item.kind === "threads" ? [item] : []));
const toldOf = (h: Harness, chief: string) =>
  h
    .chat(chief)
    .flatMap(({ news }) => (news?.threads ? [news.threads.map(({ title }) => title)] : []));
const turns = (h: Harness, session: string) => h.agentOf(session).turns;
const sessionsOf = (h: Harness) =>
  Number(h.db.prepare("SELECT count(*) AS n FROM sessions").get()!.n);

const waits = { waits: true, note: expect.stringContaining("do not start it again") };

/** A project with room for one thread, which works. */
async function busy(h: Harness, changes: object = {}) {
  const { id, chief } = await begin(h, { maxSessions: 1, ...changes });
  const first = await start(h, chief, titled("First"));
  return { id, chief, first: first.session!.id };
}

/** The same data with a new server, once what a restart cut off goes on. */
async function restarted(h: Harness, ...sessions: string[]) {
  for (const session of sessions) h.report(session, { type: "reference", reference: session });
  const after = setup({ db: h.db });
  await after.wake(goOnAfterMs);
  return after;
}

for (const restarts of [false, true])
  test(`five threads with room for two start one after the other (restart: ${restarts})`, async () => {
    let h = setup();
    const { id, chief } = await begin(h, { maxSessions: 2 });
    const titles = ["1", "2", "3", "4", "5"];
    const answers: Answer[] = [];
    for (const title of titles)
      answers.push(await start(h, chief, titled(title, { wakeMe: false })));
    for (const answer of answers.slice(0, 2)) expect(answer).toHaveProperty("session");
    for (const { thread, ...answer } of answers.slice(2)) {
      expect(answer).toEqual(waits);
      expect(await threadOf(h, id, thread)).toMatchObject({ state: "queued", session: null });
    }
    const written = lines(h, chief);
    expect(written.map(({ act, threads }) => [act, ...threads.map(({ id }) => id)])).toEqual(
      answers.map(({ thread }) => ["started", thread]),
    );
    expect(written.at(-1)!.threads[0]).toMatchObject({ title: "5", session: null });
    await h.end(chief, "They work.");
    const works = async () =>
      (await threadsOf(h, id)).filter(({ state }) => state === "working").map((one) => one);
    if (restarts) h = await restarted(h, ...(await works()).map(({ session }) => session!), chief);

    const order: string[] = [];
    for (let left = titles.length; left; left--) {
      const [next, ...others] = await works();
      expect(others).toHaveLength(Math.min(1, left - 1));
      order.push(next!.title);
      expect(turns(h, next!.session!)[0]).toContain(restarts ? "" : `Do ${next!.title}`);
      await h.end(next!.session!, `Number ${next!.title}`);
      if (left > 1) {
        await h.wake(60_000);
        expect(toldOf(h, chief)).toEqual([]);
      }
    }
    expect(order).toEqual(titles);
    expect(lines(h, chief)).toEqual(written);
    expect(
      h.db.prepare("SELECT 1 FROM mission_sessions WHERE part IS NOT NULL").all(),
    ).toHaveLength(titles.length);
    await h.wake(newsQuietMs);
    expect(toldOf(h, chief)).toEqual([titles]);
  });

function withFiles() {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-waiting-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const h = setup({ dataDir });
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const image = () =>
    (h.attachments as Attachments).importImages([bytes.toString("base64")])[0]!.attachment;
  return { h, dataDir, image };
}

const long = "Paint the shop. ".repeat(600);
const note = "It is in shop.css.";

for (const restarts of [false, true]) {
  const after = (h: Harness, dataDir?: string) =>
    restarts ? setup({ db: h.db, ...(dataDir && { dataDir }) }) : h;

  test(`a thread from the line is what the coordinator asked for (restart: ${restarts})`, async () => {
    const { db } = setup();
    db.exec("UPDATE projects SET trust='trusted'");
    const before = setup({ db });
    const { id, chief, first } = await busy(before, { folders: ["p", "other"] });
    const choices = { folder: "other", agent: "test", model: "large", thinkingLevel: "high" };
    const { thread } = await start(before, chief, { title: "Paint", text: long, ...choices });
    const second = await start(before, chief, titled("Usual"));
    expect((await before.ask("missions.get", { id })).parts[1]!.detail.length).toBeLessThanOrEqual(
      missionLimits.detail,
    );
    const h = after(before);
    if (restarts) await h.ask("missions.update", { id, maxSessions: 3 });
    else await h.end(first);
    await settle();
    const { session } = await threadOf(h, id, thread);
    expect(h.data(session!)).toMatchObject({
      title: "Paint",
      project: "other",
      model: "large",
      thinkingLevel: "high",
      startedBy: chief,
      mission: { id, part: thread },
    });
    const [message, ...more] = h.chat(session!);
    expect(more).toEqual([]);
    expect(message).toMatchObject({ text: long, from: { session: chief } });
    expect(message).not.toHaveProperty("suggestion");
    expect(turns(h, session!)[0]).not.toContain("the person started it");
    if (!restarts) await h.end(session!);
    const usual = await threadOf(h, id, second.thread);
    expect(h.data(usual.session!)).toMatchObject({ project: "p", model: "small" });
    expect(h.db.prepare("SELECT start FROM mission_threads WHERE part=?").get(thread)).toEqual({
      start: null,
    });
  });

  test.each([
    { what: "words with a picture and a note", words: "  Make it blue\n\nlike **this** ", note },
    { what: "picture without words, with a note", words: "", note },
    { what: "picture without words or a note", words: "", note: undefined },
  ])(`the person's $what waits (restart: ${restarts})`, async ({ words, note }) => {
    const { h: before, dataDir, image } = withFiles();
    const { id, chief, first } = await busy(before);
    await before.end(chief);
    const picture = image();
    await before.ask("sessions.send", {
      session: chief,
      text: words,
      attachments: [picture.id],
    });
    const { thread, ...answer } = await start(before, chief, {
      title: "Blue",
      personsWords: true,
      text: note,
    });
    expect(answer).toEqual({ ...waits, passedOn: words });
    await before.end(chief);
    await before.ask("sessions.send", { session: chief, text: "Something else" });
    const h = after(before, dataDir);
    if (restarts) await h.ask("missions.update", { id, maxSessions: 2 });
    else await h.end(first);
    await settle();
    const { session } = await threadOf(h, id, thread);
    const chat = h.chat(session!);
    expect(chat).toMatchObject([{ text: words, from: { session: chief }, attachments: [picture] }]);
    expect(chat[0]!.forwarded).toEqual(note === undefined ? {} : { note });
    expect(h.agentOf(session!).turnAttachments[0]).toMatchObject([{ name: picture.name }]);
  });

  test(`wakeMe holds for a thread that waited (restart: ${restarts})`, async () => {
    const before = setup();
    const { id, chief, first } = await busy(before);
    const { thread } = await start(before, chief, titled("Second", { wakeMe: true }));
    await start(before, chief, titled("Third"));
    await start(before, chief, titled("Fourth"));
    await before.end(chief);
    const h = restarts ? await restarted(before, first, chief) : before;
    await h.end(first);
    await h.wake(60_000);
    expect(toldOf(h, chief)).toEqual([]);
    await h.end((await threadOf(h, id, thread)).session!);
    await h.wake(newsQuietMs);
    expect(toldOf(h, chief)).toEqual([["Second"]]);
  });
}

test("a suggestion that the person said yes to in the chat keeps its mark in the line", async () => {
  const h = setup();
  const { id, chief, first } = await busy(h);
  const suggestion = { title: "Till", about: "A till", text: "Build a till", model: "large" };
  const { threads } = await h.result<{ threads: { id: string }[] }>(
    "mission_suggest",
    { threads: [suggestion] },
    chief,
  );
  const thread = threads[0]!.id;
  await h.ask("missions.changeTask", { id, thread, task: "Build a red till" });
  expect(await start(h, chief, { part: thread })).toMatchObject({ thread, waits: true });
  expect(await threadOf(h, id, thread)).toMatchObject({ state: "queued", about: "A till" });
  await h.end(first);
  const { session } = await threadOf(h, id, thread);
  expect(h.data(session!).model).toBe("large");
  expect(h.chat(session!)).toMatchObject([
    { text: "Build a red till", suggestion: { changed: true } },
  ]);
  expect(lines(h, chief).filter(({ act }) => act === "started")).toHaveLength(2);
});

test("a second start of a thread in the line changes nothing, whoever put it there", async () => {
  const h = setup();
  const { id, chief, first } = await busy(h);
  const { thread } = await start(h, chief, titled("Mine"));
  const [planned] = await addParts(h, chief, "Theirs");
  await h.ask("missions.startThreads", { id, threads: [planned] });
  const before = [h.db.prepare("SELECT * FROM mission_threads").all(), lines(h, chief)];
  for (const part of [thread, planned!])
    expect(await start(h, chief, { part, text: "Other", model: "large" })).toEqual({
      thread: part,
      ...waits,
    });
  expect([h.db.prepare("SELECT * FROM mission_threads").all(), lines(h, chief)]).toEqual(before);
  const words = await refused(h, chief, "mission_follow_up", { thread, text: "More" });
  expect(words).toMatch(/^not_allowed.*waits in line/);
  expect(words).not.toContain("person");
  await h.end(first);
  expect(h.chat((await threadOf(h, id, thread)).session!)).toMatchObject([{ text: "Do Mine" }]);
});

test("a planned part waits with the text that it was started with, and one with a session does not", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const [old, planned] = await addParts(h, chief, "Old", "Planned");
  await h.result("mission_part", { parts: [{ part: planned, detail: "It is blue" }] }, chief);
  await h.end(await launchPart(h, chief, old!));
  const session = (await start(h, chief, titled("Now"))).session!.id;
  const again = { part: old, text: "Again" };
  expect(await refused(h, chief, "mission_start_session", again)).toMatch(/^limit_reached/);
  expect(await start(h, chief, { part: planned, text: "Paint it" })).toMatchObject(waits);
  await h.end(session);
  const thread = await threadOf(h, id, planned!);
  expect(h.chat(thread.session!)).toMatchObject([{ text: "Paint it" }]);
  expect((await h.ask("missions.get", { id })).parts[1]).toMatchObject({ detail: "It is blue" });
});

test("a new text of the coordinator takes the place of the one that was kept", async () => {
  const h = setup();
  const { id, chief, first } = await busy(h);
  await h.end(chief);
  await h.ask("sessions.send", { session: chief, text: "Hello" });
  const { thread } = await start(h, chief, { title: "Paint", personsWords: true });
  const part = { part: thread, title: "Paint it red", detail: "Use the red paint" };
  await h.result("mission_part", { parts: [{ part: thread, note: "Soon" }] }, chief);
  await h.result("mission_part", { parts: [part] }, chief);
  await h.end(first);
  const { session, title } = await threadOf(h, id, thread);
  expect(title).toBe("Paint it red");
  const [message] = h.chat(session!);
  expect(message!.text).toBe("Use the red paint");
  expect(message).not.toHaveProperty("forwarded");
});

test("one that is dropped or turned down while it waits does not start", async () => {
  const h = setup();
  const { id, chief, first } = await busy(h);
  const dropped = await start(h, chief, titled("Dropped"));
  const down = await start(h, chief, titled("Down"));
  await start(h, chief, titled("Last"));
  await h.result("mission_part", { parts: [{ part: dropped.thread, state: "dropped" }] }, chief);
  await h.ask("missions.changeThread", { id, thread: down.thread, dismissed: true });
  await h.end(first);
  expect(await statesOf(h, id)).toEqual(["First idle", "Down archived", "Last working"]);
  expect(await refused(h, chief, "mission_start_session", { part: dropped.thread })).toMatch(
    /^not_found/,
  );
});

test("a pause holds the line, and it goes on after it", async () => {
  const h = setup();
  const { id, chief, first } = await busy(h);
  const { thread } = await start(h, chief, titled("Second"));
  await h.end(chief);
  await h.request("missions.pause", { id, paused: true }, async () => {
    h.report(first, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  });
  await h.wake(2 * roomRetryMs);
  expect((await threadOf(h, id, thread)).state).toBe("queued");
  await h.ask("missions.pause", { id, paused: false });
  await settle();
  const { state, session } = await threadOf(h, id, thread);
  expect(state).toBe("working");
  expect(h.chat(session!)).toMatchObject([{ text: "Do Second" }]);
});

test("a start that fails for good is told at once and once, with its name and reason", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 2 });
  const [one, two] = [await start(h, chief, titled("1")), await start(h, chief, titled("2"))];
  const third = await start(h, chief, titled("3"));
  await start(h, chief, titled("4"));
  await h.end(chief);
  const before = sessionsOf(h);
  const send = h.sessions.send.bind(h.sessions);
  const spy = vi.spyOn(h.sessions, "send").mockImplementation((params) => {
    if (params.text !== "Do 3") return send(params);
    throw new MethodError(errorCode.agentUnavailable, "The agent is signed out\nat Object.send");
  });
  await h.end(one.session!.id, "One is there.");
  await settle();
  expect(await statesOf(h, id)).toEqual(["1 idle", "2 working", "3 suggested", "4 working"]);
  expect(await threadOf(h, id, third.thread)).toMatchObject({
    about: "The agent is signed out.",
    suggestion: { failed: true },
  });
  expect(sessionsOf(h)).toBe(before + 1);
  await h.wake(newsQuietMs);
  const told = turns(h, chief).at(-1)!;
  expect(told).toContain(
    `The thread [3](thread:${third.thread}) could not start and left the line: The agent is signed out.`,
  );
  expect(told).not.toContain("One is there.");
  await h.end(chief);
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(2);

  spy.mockRestore();
  await h.end(two.session!.id);
  await h.ask("missions.startThreads", { id, threads: [third.thread] });
  await settle();
  const { session } = await threadOf(h, id, third.thread);
  expect(h.chat(session!)).toMatchObject([{ text: "Do 3", suggestion: {} }]);
  expect(lines(h, chief).at(-1)).toMatchObject({ threads: [{ id: third.thread, session }] });
});

test("the last thread of the line fails, and the ends that waited for it are told", async () => {
  const h = setup();
  const { chief, first } = await busy(h);
  await start(h, chief, titled("Second"));
  await h.end(chief);
  vi.spyOn(h.sessions, "start").mockImplementationOnce(() => {
    throw new MethodError(errorCode.agentUnavailable, "The agent is signed out");
  });
  await h.end(first, "The first is there.");
  await h.wake(newsQuietMs);
  expect(turns(h, chief)).toHaveLength(2);
  expect(turns(h, chief)[1]).toMatch(/The first is there\.[^]*signed out/);
});

test("one that finds no room on the computer keeps its place and is tried again", async () => {
  const h = setup();
  const { id, chief, first } = await busy(h);
  const { thread } = await start(h, chief, titled("Second"));
  await h.end(chief);
  const full = vi.spyOn(h.sessions, "start").mockImplementation(() => {
    throw new MethodError(errorCode.tooManySessions, "This computer has the most sessions");
  });
  await h.end(first);
  expect(full).toHaveBeenCalledTimes(1);
  expect((await threadOf(h, id, thread)).state).toBe("queued");
  full.mockRestore();
  await h.wake(roomRetryMs);
  expect((await threadOf(h, id, thread)).state).toBe("working");
  expect(turns(h, chief)).toHaveLength(1);
});

test("what could never start is refused and leaves nothing behind", async () => {
  const { h, image } = withFiles();
  const { id, chief, first } = await busy(h);
  const [planned] = await addParts(h, chief, "Planned");
  await h.end(chief);
  await h.ask("sessions.send", { session: chief, text: "Like this", attachments: [image().id] });
  const state = async () => [
    (await h.ask("missions.get", { id })).parts,
    h.db.prepare("SELECT * FROM mission_threads").all(),
    lines(h, chief),
  ];
  const before = await state();
  for (const [bad, reason] of [
    [{ folder: "elsewhere" }, /no folder with that name/],
    [{ model: "no-such-model" }, /model/],
    [{ agent: "nobody" }, /agent/],
    [{ agent: "missing" }, /agent/],
    [{ worktree: true, branch: "bad..name" }, /branch/],
    [{ branch: "fine" }, /needs a new worktree/],
  ] as const)
    for (const what of [{ title: "New" }, { part: planned }])
      expect(
        await refused(h, chief, "mission_start_session", { ...what, text: "Go", ...bad }),
      ).toMatch(reason);
  expect(await refused(h, chief, "mission_start_session", { part: newId(), text: "Go" })).toMatch(
    /^not_found/,
  );
  h.agent.adapter.capabilities.images = false;
  const words = { title: "New", personsWords: true };
  expect(await refused(h, chief, "mission_start_session", words)).toMatch(/does not take files/);
  expect(await state()).toEqual(before);

  for (let left = fullPlan - 2; left > 0; left -= 18)
    await addParts(
      h,
      chief,
      ...Array.from({ length: Math.min(18, left) }, (_, i) => `${left} ${i}`),
    );
  const full = await state();
  expect(await refused(h, chief, "mission_start_session", titled("More"))).toMatch(
    /^limit_reached.*180 is the most/,
  );
  expect(await state()).toEqual(full);
  await h.request("missions.pause", { id, paused: true }, async () => {
    for (const session of [first, chief])
      h.report(session, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  });
  const paused = await state();
  expect(await refused(h, chief, "mission_start_session", { part: planned, text: "Go" })).toMatch(
    /paused/i,
  );
  expect(await state()).toEqual(paused);
});

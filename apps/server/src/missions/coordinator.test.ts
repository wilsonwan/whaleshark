import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { maxMessageLength, missionLimits } from "@whaleshark/protocol";
import type { Attachments } from "../attachments/attachments.ts";
import { goOnAfterMs } from "../cut-off.ts";
import { migrations } from "../migrations.ts";
import { longestNewsQuietMs, newsQuietMs } from "./hold.ts";
import { instructions, instructionsVersion } from "./instructions.ts";
import { resolvedItselfNotice } from "./missions.ts";
import { MissionStore } from "./store.ts";
import {
  addParts,
  approval,
  begin,
  type Harness,
  launchPart,
  question,
  settle,
  setup,
} from "./test-missions.ts";

interface Started {
  thread: string;
  session: { id: string; title: string; agent: string; model: string | null };
  passedOn?: string;
}

/** Starts a thread with a title, the way the coordinator does. */
async function start(h: Harness, chief: string, title: string, input: object = {}) {
  const result = await h.result<Started>(
    "mission_start_session",
    { title, text: `Do ${title}`, ...input },
    chief,
  );
  await settle();
  return { ...result, id: result.thread, session: result.session.id };
}

/** A project with some threads that work, and a coordinator that rests. */
async function working(h: Harness, ...titles: string[]) {
  const { id, chief } = await begin(h);
  const threads = [];
  for (const title of titles) threads.push(await start(h, chief, title));
  await h.end(chief, "They work.");
  return { id, chief, threads };
}

const followUp = (h: Harness, chief: string, input: object) =>
  h.result<{ thread: string; session: string; delivery: string; passedOn?: string }>(
    "mission_follow_up",
    input,
    chief,
  );
const isUnfit = /^The input does not fit/;
const refused = async (h: Harness, chief: string, tool: string, input: object) => {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};
const lines = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) =>
      item.kind === "threads" ? item.threads.map(({ id }) => `${item.act} ${id}`) : [],
    );
const partsOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).parts;
const turns = (h: Harness, session: string) => h.agentOf(session).turns;
const failed = { type: "turn-ended", outcome: "failed", error: "No connection" } as const;
const fail = async (h: Harness, session: string) => {
  h.report(session, failed);
  await settle();
};
const queueOf = (h: Harness, session: string) => h.sessions.queue({ session }).entries;

function withFiles() {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-coordinator-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const h = setup({ dataDir });
  const attachments = h.attachments as Attachments;
  const image = () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    return attachments.importImages([bytes.toString("base64")])[0]!.attachment;
  };
  return { h, attachments, image, dataDir };
}

test("a title starts a thread of its own", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const { thread, session } = await start(h, chief, "Basket", { text: "Build the basket" });
  expect(await partsOf(h, id)).toMatchObject([
    { id: thread, title: "Basket", detail: "", state: "working", session },
  ]);
  expect(h.data(session)).toMatchObject({ title: "Basket", mission: { id, part: thread } });
  expect(turns(h, session)[0]).toMatch(/\n\nBuild the basket$/);
  expect(lines(h, chief)).toEqual([`started ${thread}`]);
  const rows = h.db.prepare("SELECT session, part FROM mission_sessions").all();
  expect(rows.filter(({ part }) => part === null)).toEqual([{ session: chief, part: null }]);
});

test("a start needs either a part or a title, and a text", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [part] = await addParts(h, chief, "One");
  for (const input of [
    { text: "Go" },
    { part, title: "Two", text: "Go" },
    { title: "Two" },
    { title: "Two", text: "Go", begins: "Build" },
    { title: "Two\nlines", text: "Go" },
  ])
    expect(await refused(h, chief, "mission_start_session", input)).toMatch(isUnfit);
  expect(await partsOf(h, id)).toHaveLength(1);
});

test("a start that fails before there is a session leaves nothing behind", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  for (const input of [
    { agent: "nobody" },
    { model: "no-such-model" },
    { folder: "elsewhere" },
    { branch: "x" },
  ])
    await refused(h, chief, "mission_start_session", { title: "Two", text: "Go", ...input });
  expect(await partsOf(h, id)).toEqual([]);
  expect(lines(h, chief)).toEqual([]);
});

test("without room the task stays in the plan and starts later by its id", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const first = await start(h, chief, "One");
  const task = "Paint the shop. ".repeat(400);
  const error = await refused(h, chief, "mission_start_session", { title: "Two", text: task });
  const kept = (await partsOf(h, id)).find(({ title }) => title === "Two")!;
  expect(error).toMatch(/^limit_reached/);
  expect(error).toContain(kept.id);
  expect(kept).toMatchObject({ state: "next", session: null });
  expect(task.startsWith(kept.detail.replace(/…$/u, ""))).toBe(true);
  expect(kept.detail.length).toBeGreaterThan(1000);
  expect(lines(h, chief)).toEqual([`started ${first.id}`]);
  await h.end(chief);
  await h.end(first.session);
  await h.wake(newsQuietMs);
  expect(turns(h, chief)).toHaveLength(2);
  const session = await launchPart(h, chief, kept.id);
  expect(h.data(session).mission).toEqual({ id, part: kept.id });
});

test("a project with the most threads refuses another one before anything is made", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  for (let at = 0; at < missionLimits.parts; at += 20)
    await addParts(h, chief, ...Array.from({ length: 20 }, (_, i) => `Part ${at + i}`));
  const sessions = h.agent.opened.length;
  const error = await refused(h, chief, "mission_start_session", { title: "More", text: "Go" });
  expect(error).toMatch(/^limit_reached/);
  expect(h.agent.opened).toHaveLength(sessions);
  expect(await partsOf(h, id)).toHaveLength(missionLimits.parts);
});

test("another agent or model is for one thread only", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 8 });
  const threads = [
    await start(h, chief, "Model", { model: "large", thinkingLevel: "high" }),
    await start(h, chief, "Agent", { agent: "limited" }),
    await start(h, chief, "Usual"),
  ];
  expect(threads.map(({ session }) => h.data(session))).toMatchObject([
    { agent: "test", model: "large", thinkingLevel: "high" },
    { agent: "limited", model: null },
    { agent: "test", model: "small" },
  ]);
  expect((await h.ask("missions.get", { id })).mission.worker).toMatchObject({ model: "small" });
});

test("a follow-up goes on in a thread at rest, one that works and one that is resolved", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  expect(await followUp(h, chief, { thread, text: "Faster" })).toMatchObject({
    thread,
    session,
    delivery: "queued",
  });
  expect(await followUp(h, chief, { thread, text: "Now", now: true })).toMatchObject({
    delivery: "steered",
  });
  expect(h.agentOf(session).steers).toMatchObject([{ text: "Now" }]);
  h.report(session, { type: "message-taken", key: h.agentOf(session).steers[0]!.key });
  await h.end(session);
  expect(turns(h, session).at(-1)).toBe("Faster");
  await h.end(session);
  await h.result("mission_resolve", { threads: [thread], resolved: true }, chief);
  expect(await followUp(h, chief, { thread, text: "Again" })).toMatchObject({
    delivery: "started",
  });
  expect(turns(h, session).at(-1)).toBe("Again");
  const sent = lines(h, chief).filter((line) => line.startsWith("sent"));
  expect(sent).toEqual(Array(3).fill(`sent ${thread}`));
});

test("an agent that takes nothing during a turn gets it after it", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket");
  Object.assign(h.agent.adapter.capabilities, { steer: false });
  const { id: thread, session } = threads[0]!;
  expect(await followUp(h, chief, { thread, text: "Now", now: true })).toMatchObject({
    delivery: "queued",
  });
  await h.end(session);
  expect(turns(h, session).at(-1)).toBe("Now");
});

test("a follow-up brings an archived session back, and takes the session that runs", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  await h.end(session);
  const later = await launchPart(h, chief, thread);
  expect(await followUp(h, chief, { thread, text: "Go on" })).toMatchObject({ session: later });
  await h.end(later);
  await h.end(later);
  await h.ask("sessions.send", { session, text: "I look at the first one" });
  expect(await followUp(h, chief, { thread, text: "Go on" })).toMatchObject({ session });
  await h.end(session);
  await h.end(session);
  await h.ask("sessions.archive", { session: later, archived: true });
  expect(await followUp(h, chief, { thread, text: "Go on" })).toMatchObject({
    session: later,
    delivery: "started",
  });
  expect(h.data(later).archivedAt ?? null).toBe(null);
});

test("a follow-up is refused where there is nothing to go on with", async () => {
  const h = setup({ reportsChildren: true });
  const { id, chief, threads } = await working(h, "Basket", "Till");
  const [planned] = await addParts(h, chief, "Later");
  const before = lines(h, chief);
  const [basket, till] = threads;
  const send = (input: object, session = chief) =>
    refused(h, session, "mission_follow_up", { text: "Go on", ...input });
  expect(await send({ thread: planned })).toMatch(/^not_allowed.*mission_start_session/);
  expect(await send({ thread: "A".repeat(22) })).toMatch(/^not_found/);
  expect(await send({ thread: till!.id }, basket!.session)).toMatch(/^not_allowed/);
  expect(await send({ thread: till!.id }, h.caller)).toMatch(/^not_allowed/);
  await h.end(basket!.session);
  await h.ask("missions.update", { id, maxSessions: 1 });
  expect(await send({ thread: basket!.id })).toMatch(/^limit_reached/);
  expect(lines(h, chief)).toEqual(before);
});

test("a follow-up answers the one question of a thread, once and for everybody", async () => {
  const { h, image } = withFiles();
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  h.report(session, { type: "request", key: "q", details: question });
  const picture = image();
  await h.ask("sessions.send", { session: chief, text: "Blue ", attachments: [picture.id] });
  await settle();
  expect(
    await refused(h, chief, "mission_follow_up", { thread, personsWords: true, text: "Note" }),
  ).toMatch(/^invalid_input/);
  expect(await followUp(h, chief, { thread, personsWords: true })).toMatchObject({
    delivery: "answered",
    passedOn: "Blue ",
  });
  await settle();
  expect(h.data(session).request ?? null).toBe(null);
  const { answers } = h.agentOf(session);
  expect(answers).toHaveLength(1);
  expect(answers[0]!.answer).toMatchObject({
    kind: "question",
    answers: [{ chosen: [], written: expect.stringMatching(/^Blue \nAttached file: /) }],
  });
  const asked = h.sessions.fetch({ session }).items.find(({ kind }) => kind === "request");
  expect(asked).toMatchObject({
    outcome: "answered",
    answeredBy: { session: chief },
    answers: [{ attachments: [{ name: picture.name }] }],
  });
  expect(lines(h, chief).at(-1)).toBe(`sent ${thread}`);
  expect(await followUp(h, chief, { thread, text: "Green" })).toMatchObject({ delivery: "queued" });
});

test("what a follow-up cannot answer is left open", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  const [one] = question.questions;
  const choices = { ...one, written: false, options: [{ label: "Red", description: null }] };
  let asked = 0;
  const ask = async (details: object) => {
    const key = `q${++asked}`;
    h.report(session, { type: "request", key, details } as Parameters<Harness["report"]>[1]);
    await settle();
    return h.data(session).request!.id;
  };
  for (const questions of [[one, one], [choices]]) {
    const request = await ask({ kind: "question", questions });
    const error = await refused(h, chief, "mission_follow_up", { thread, text: "Red" });
    expect(error).toMatch(/^not_allowed/);
    for (const named of [session, request, "session_answer"]) expect(error).toContain(named);
    h.sessions.answer({ session, request, answer: { kind: "question", answers: null } });
    await settle();
  }
  const request = await ask(approval);
  expect(await followUp(h, chief, { thread, text: "Allow it" })).toMatchObject({
    delivery: "queued",
  });
  expect(h.data(session).request?.id).toBe(request);
});

const letter =
  "  First line\r\n\n\t- **Bold** `code` [link](https://example.com)\n /not a command 🐋\n\n ";

test.each([
  { name: "a letter", words: letter },
  { name: "the longest message", words: "a".repeat(maxMessageLength) },
])("the person's words reach a thread to the letter: $name", async ({ words }) => {
  const { h, image } = withFiles();
  const { id, chief } = await begin(h);
  await h.end(chief);
  const picture = image();
  await h.ask("sessions.send", { session: chief, text: words, attachments: [picture.id] });
  const { thread, session, passedOn } = await start(h, chief, "Letter", {
    text: undefined,
    personsWords: true,
  });
  expect(passedOn).toBe(Array.from(words).slice(0, 100).join(""));
  expect(h.chat(session)).toMatchObject([
    { text: words, forwarded: {}, from: { session: chief }, attachments: [picture] },
  ]);
  const [turn] = turns(h, session);
  expect(turn!.endsWith("\n\n" + words)).toBe(true);
  expect(turn).toContain("The coordinator of the project passes on what the person wrote");
  expect(h.agentOf(session).turnAttachments[0]).toMatchObject([{ name: picture.name }]);
  expect(h.chat(chief).at(-1)?.attachments).toEqual([picture]);
  expect((await partsOf(h, id))[0]).toMatchObject({ id: thread, detail: "" });
});

test("a note stands before the words, and session_read shows both", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  await h.end(session);
  await h.ask("sessions.send", { session: chief, text: "Make the heading blue" });
  await followUp(h, chief, { thread, personsWords: true, text: "It is in shop.css." });
  expect(h.chat(session).at(-1)).toMatchObject({
    text: "Make the heading blue",
    forwarded: { note: "It is in shop.css." },
  });
  const turn = turns(h, session).at(-1)!;
  expect(turn.indexOf("It is in shop.css.")).toBeLessThan(turn.indexOf("Make the heading blue"));
  expect(h.agentOf(session).messageStarts.at(-1)).toBe(0);
  const read = await h.result<{ items: object[] }>("session_read", { session }, chief);
  expect(read.items).toContainEqual(
    expect.objectContaining({
      text: "Make the heading blue",
      passedOn: expect.any(String),
      coordinatorAdded: "It is in shop.css.",
    }),
  );
});

test("begins finds an earlier message of the person, and only one of the person", async () => {
  const { h, chief, threads } = await going("Basket", "Till");
  const { id: thread, session } = threads[0]!;
  const say = async (text: string) => {
    await h.ask("sessions.send", { session: chief, text });
    await h.end(chief);
  };
  await say("Make  the\nHeading blue");
  await say("make the button red");
  await say("/compact everything");
  await say("Thanks");
  await write(h, chief, "Make nothing");
  await h.end(chief);
  await h.ask("sessions.goBack", { session: chief, item: lastItem(h, chief), keepFiles: true });
  await h.result("mission_tell", { text: "Make the news" }, threads[1]!.session);
  await h.wake(newsQuietMs);
  await h.ask("sessions.send", { session: chief, text: "Make it wait", delivery: "queue" });
  const pass = async (begins?: string) =>
    (await followUp(h, chief, { thread, personsWords: true, begins })).passedOn;
  expect(await pass("make the heading")).toBe("Make  the\nHeading blue");
  expect(await pass("MAKE the")).toBe("make the button red");
  expect(await pass()).toBe("Thanks");
  for (const begins of ["Make it wait", "/compact", "Make the news", "Make nothing", "Paint"])
    expect(
      await refused(h, chief, "mission_follow_up", { thread, personsWords: true, begins }),
    ).toMatch(/^invalid_input/);
  expect(queueOf(h, session)).toHaveLength(3);
});

test("a chat without a message of the person has nothing to pass on", async () => {
  const h = setup();
  const { chief } = await begin(h);
  const input = { title: "One", personsWords: true };
  expect(await refused(h, chief, "mission_start_session", input)).toMatch(/^invalid_input/);
});

test("a file that is gone, or that the agent does not take, sends nothing", async () => {
  const { h, image, attachments } = withFiles();
  const { id, chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  const picture = image();
  await h.ask("sessions.send", { session: chief, text: "Like this", attachments: [picture.id] });
  const before = lines(h, chief);
  h.agent.adapter.capabilities.images = false;
  const pass = () => refused(h, chief, "mission_follow_up", { thread, personsWords: true });
  expect(await pass()).toMatch(/^unsupported/);
  expect(await pass()).toContain(picture.name);
  h.agent.adapter.capabilities.images = true;
  attachments.removeFiles([picture.id]);
  expect(await pass()).toContain(picture.name);
  await refused(h, chief, "mission_start_session", { title: "Two", personsWords: true });
  expect(await partsOf(h, id)).toHaveLength(1);
  expect(lines(h, chief)).toEqual(before);
  expect(queueOf(h, session)).toEqual([]);
});

test("words that wait keep their mark, files and note, until the person changes them", async () => {
  const { h, image } = withFiles();
  const { chief, threads } = await working(h, "Basket", "Till");
  const { id: thread, session } = threads[0]!;
  const picture = image();
  await h.ask("sessions.send", { session: chief, text: "Blue", attachments: [picture.id] });
  const pass = (thread: string, text: string) =>
    followUp(h, chief, { thread, personsWords: true, text });
  await pass(thread, "One");
  await pass(threads[1]!.id, "Two");
  const [entry] = queueOf(h, session);
  expect(entry).toMatchObject({ text: "Blue", attachments: [{ name: picture.name }] });
  const [other] = queueOf(h, threads[1]!.session);
  expect(other!.attachments![0]!.id).not.toBe(entry!.attachments![0]!.id);
  await h.end(session);
  await h.end(threads[1]!.session);
  expect(h.chat(session).at(-1)).toMatchObject({ text: "Blue", forwarded: { note: "One" } });
  expect(h.chat(threads[1]!.session).at(-1)).toMatchObject({ forwarded: { note: "Two" } });
  expect(turns(h, session).at(-1)).toContain("One");

  await pass(thread, "Three");
  const [again] = queueOf(h, session);
  await h.ask("sessions.editQueued", { session, entry: again!.id, text: "Green" });
  await h.end(session);
  const last = h.chat(session).at(-1)!;
  expect(last).toMatchObject({ text: "Green" });
  expect(last).not.toHaveProperty("forwarded");
  expect(last).not.toHaveProperty("from");
  const rows = h.db.prepare("SELECT name FROM settings WHERE name LIKE 'queue-forwarded:%'").all();
  expect(rows).toEqual([]);
});

test("the person can change a message whose file waits in a thread", async () => {
  const { h, image } = withFiles();
  Object.assign(h.agent.adapter, { copies: true });
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  h.report(chief, { type: "reference", reference: "chief" });
  const attachments = [image().id];
  await write(h, chief, "Like this", { attachments });
  for (const now of [false, true]) await followUp(h, chief, { thread, personsWords: true, now });
  await h.end(chief);
  const replaces = lastItem(h, chief);
  await write(h, chief, "Like this, but red", { replaces, attachments, again: true });
  expect(h.chat(chief).at(-1)).toMatchObject({
    text: "Like this, but red",
    attachments: [{ id: attachments[0] }],
  });
  expect(queueOf(h, session)).toHaveLength(2);
  h.report(session, { type: "message-taken", key: h.agentOf(session).steers[0]!.key });
  await h.end(session);
  for (const { text, attachments } of h.chat(session).slice(-2)) {
    expect(text).toBe("Like this");
    expect(attachments).toHaveLength(1);
  }
});

test("a steer keeps the mark too, and its agent reads the lead", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  await h.ask("sessions.send", { session: chief, text: " /blue please" });
  await followUp(h, chief, { thread, personsWords: true, now: true });
  const [steer] = h.agentOf(session).steers;
  expect(steer!.text).toMatch(/^The coordinator of the project passes on .*\n\n \/blue please$/s);
  h.report(session, { type: "message-taken", key: steer!.key });
  expect(h.chat(session).at(-1)).toMatchObject({ text: " /blue please", forwarded: {} });
});

test("a restart keeps words that wait, and a turn that is taken up again", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Basket", "Till");
  const [basket, till] = threads;
  await h.end(basket!.session);
  await h.ask("sessions.send", { session: chief, text: "Make it blue" });
  const pass = { personsWords: true, text: "The till too" };
  await followUp(h, chief, { thread: basket!.id, ...pass });
  await followUp(h, chief, { thread: till!.id, ...pass });
  h.report(till!.session, { type: "reference", reference: "till" });

  const after = setup({ db: h.db });
  await after.wake(goOnAfterMs);
  const [turn] = after.agentOf(basket!.session).turns;
  expect(turn).toMatch(/The till too.*Make it blue/s);
  expect(after.chat(basket!.session).at(-1)).toMatchObject({ forwarded: { note: "The till too" } });
  await after.end(till!.session);
  expect(after.chat(till!.session).at(-1)).toMatchObject({
    text: "Make it blue",
    forwarded: { note: "The till too" },
  });
});

const newsOf = (h: Harness, chief: string) =>
  h
    .chat(chief)
    .flatMap(({ news }) => (news?.threads ? [news.threads.map(({ title }) => title)] : []));

test("three threads that end one after the other are told once, after the last", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Short", "Middle", "Long");
  const minute = 60_000;
  for (const [index, wait] of [minute / 3, 2 * minute, 10 * minute].entries()) {
    await h.wake(wait);
    expect(turns(h, chief)).toHaveLength(1);
    await h.end(threads[index]!.session, `Number ${index} is there.`);
  }
  await h.wake(newsQuietMs - 1);
  expect(turns(h, chief)).toHaveLength(1);
  await h.wake(1);
  expect(turns(h, chief)).toHaveLength(2);
  const text = turns(h, chief)[1]!;
  for (const [index, { id, session }] of threads.entries()) {
    expect(text).toContain(`(thread:${id}) (session ${session}) ended its turn.`);
    expect(text).toContain(`Number ${index} is there.`);
  }
  expect(text.split("\n\n").at(-1)).toMatch(/^No thread works now\. Tell the person in one/);
  expect(newsOf(h, chief)).toEqual([["Short", "Middle", "Long"]]);
  await h.end(chief);
  await h.wake(minute);
  expect(turns(h, chief)).toHaveLength(2);
});

test("an end during the turn about another one follows as soon as the coordinator rests", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "One");
  await h.end(threads[0]!.session);
  await h.wake(newsQuietMs);
  const two = await start(h, chief, "Two");
  await h.end(two.session);
  await h.wake(newsQuietMs);
  expect(turns(h, chief)).toHaveLength(2);
  await h.end(chief);
  await h.wake(1);
  expect(turns(h, chief)).toHaveLength(3);
  expect(newsOf(h, chief)).toEqual([["One"], ["Two"]]);
});

test("a question, a failure and a word are told while others work, without the ends", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Done", "Asks", "Fails", "Works");
  const [done, asks, fails, works] = threads;
  await h.end(done!.session);
  h.report(asks!.session, { type: "request", key: "q", details: question });
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["Asks"]]);
  const text = turns(h, chief).at(-1)!;
  expect(text.split("\n\n").at(-1)).toContain(`Still at work: `);
  expect(text.split("\n\n").at(-1)).toContain(`[Works](thread:${works!.id})`);
  expect(text.split("\n\n").at(-1)).toContain("Write nothing to the person about threads");
  await h.end(chief);
  await fail(h, fails!.session);
  await h.wake(newsQuietMs);
  await h.end(chief);
  await h.result("mission_tell", { text: "The key is missing" }, works!.session);
  await h.wake(newsQuietMs);
  await h.end(chief);
  expect(newsOf(h, chief)).toEqual([["Asks"], ["Fails"], ["Works"]]);
  await h.end(works!.session);
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief).at(-1)).toEqual(["Done", "Works"]);
});

type Ends = (h: Harness, thread: { id: string; session: string }) => Promise<unknown>;
const leaves: Record<string, Ends> = {
  asks: async (h, { session }) =>
    h.report(session, { type: "request", key: "r", details: approval }),
  fails: (h, { session }) => fail(h, session),
  "is stopped": (h, { session }) => h.sessions.stop({ session }),
  "reaches a limit": async (h, { session }) =>
    h.report(session, { ...failed, limit: { resetsAt: h.clock.now() + 3_600_000 } }),
};

test.each(Object.keys(leaves))("the held ends go out when the last thread %s", async (name) => {
  const h = setup({ limitStop: true });
  const { chief, threads } = await working(h, "Done", "Last");
  await h.end(threads[0]!.session);
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(1);
  const leaving = leaves[name]!(h, threads[1]!);
  await settle();
  h.report(threads[1]!.session, { type: "turn-ended", outcome: "interrupted" });
  await leaving;
  await h.wake();
  expect(newsOf(h, chief).flat()).toContain("Done");
});

test("a message that waits keeps a thread at work", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "One", "Two");
  await followUp(h, chief, { thread: threads[1]!.id, text: "And then paint it" });
  await h.end(threads[0]!.session);
  await h.end(threads[1]!.session);
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(1);
  await h.end(threads[1]!.session);
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["One", "Two"]]);
});

test("an end is told at once when the plan has work that can begin", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One", "Two");
  const [planned] = await addParts(h, chief, "Next");
  await h.ask("missions.changeThread", { id, thread: planned, dismissed: true });
  await h.end(threads[0]!.session);
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(1);
  await h.ask("missions.changeThread", { id, thread: planned, dismissed: false });
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["One"]]);
});

test("after a refusal for lack of room the next news comes at once, and then ends wait again", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One", "Two");
  await h.ask("missions.update", { id, maxSessions: 2 });
  const resting = await refused(h, chief, "mission_start_session", { title: "Three", text: "Go" });
  expect(resting).toMatch(/^limit_reached/);
  const three = (await partsOf(h, id)).find(({ title }) => title === "Three")!;
  await h.end(threads[0]!.session);
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["One"]]);
  const session = await launchPart(h, chief, three.id);
  await h.end(chief);
  await h.end(session);
  await h.wake(60_000);
  expect(newsOf(h, chief)).toEqual([["One"]]);
});

test("wakeMe tells the next end of its thread at once, also after a restart", async () => {
  const h = setup();
  const { chief } = await begin(h);
  const one = await start(h, chief, "One", { wakeMe: true });
  const two = await start(h, chief, "Two");
  await start(h, chief, "Three");
  h.report(chief, { type: "reference", reference: "chief" });
  await h.end(chief);
  await h.end(two.session);
  await h.end(one.session);
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["One"]]);
  await h.end(chief);
  await followUp(h, chief, { thread: one.id, text: "More" });
  await h.end(one.session);
  await h.wake(60_000);
  expect(newsOf(h, chief)).toEqual([["One"]]);
  await followUp(h, chief, { thread: one.id, text: "More", wakeMe: true });
  await h.end(one.session);
  const after = setup({ db: h.db });
  await after.wake(longestNewsQuietMs);
  expect(newsOf(after, chief)[1]).toEqual(["One"]);
});

test("mission_reports tells what is held at once, and holds until it is set back", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One", "Two", "Three", "Four");
  await h.end(threads[0]!.session);
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(1);
  await h.result("mission_reports", { each: true }, chief);
  await h.wake(newsQuietMs);
  expect(turns(h, chief).at(-1)!.split("\n\n").at(-1)).toContain("as soon as it is done");
  await h.end(chief);
  await h.end(threads[1]!.session);
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["One"], ["Two"]]);
  await h.end(chief);
  expect(new MissionStore(h.db).get(id).reports).toBe("each");
  expect((await h.ask("missions.get", { id })).mission).not.toHaveProperty("reports");
  await h.result("mission_reports", { each: false }, chief);
  expect(new MissionStore(h.db).get(id)).not.toHaveProperty("reports");
  await h.end(threads[2]!.session);
  await h.wake(60_000);
  expect(newsOf(h, chief)).toHaveLength(2);
  const { session } = threads[3]!;
  expect(await refused(h, session, "mission_reports", { each: true })).toMatch(/^not_allowed/);
});

test("ends that are held survive a restart", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "One", "Two");
  h.report(chief, { type: "reference", reference: "chief" });
  h.report(threads[1]!.session, { type: "reference", reference: "two" });
  await h.end(threads[0]!.session);
  const after = setup({ db: h.db });
  await after.wake(goOnAfterMs);
  await after.wake(60_000);
  expect(newsOf(after, chief)).toEqual([]);
  await after.end(threads[1]!.session);
  await after.wake(newsQuietMs);
  expect(newsOf(after, chief)).toEqual([["One", "Two"]]);
});

test("after a failed turn exactly its own news is told again", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "Held", "Tells", "Works");
  await h.end(threads[0]!.session);
  await h.result("mission_tell", { text: "Look here" }, threads[1]!.session);
  await h.wake(newsQuietMs);
  const row = h.db.prepare("SELECT value FROM settings WHERE name=?").get("mission-news:" + chief);
  const [held] = h.db.prepare("SELECT id FROM mission_news ORDER BY id").all();
  expect(JSON.parse(String(row!.value)).last).toBe(Number(held!.id) - 1);
  await fail(h, chief);
  await h.wake(5 * 60_000);
  expect(newsOf(h, chief)).toEqual([["Tells"], ["Tells"]]);
  await h.end(chief);
  expect(h.db.prepare("SELECT session FROM mission_news").all()).toEqual([
    { session: threads[0]!.session },
  ]);
});

test("a message of the person carries no held news", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "One", "Two");
  await h.end(threads[0]!.session, "The secret word is marzipan.");
  await h.ask("sessions.send", { session: chief, text: "How many files?" });
  expect(turns(h, chief).at(-1)).not.toContain("marzipan");
  await h.end(chief);
  await h.wake(60_000);
  await h.end(threads[1]!.session);
  await h.wake(newsQuietMs);
  expect(newsOf(h, chief)).toEqual([["One", "Two"]]);
});

test("of a held thread that is written to again only the new end is told", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "One", "Two");
  const [one, two] = threads;
  await h.end(one!.session, "The old end.");
  await followUp(h, chief, { thread: one!.id, text: "Again" });
  await h.end(one!.session, "The new end.");
  await h.end(two!.session);
  await h.wake(newsQuietMs);
  expect(turns(h, chief).at(-1)).toContain("The new end.");
  expect(turns(h, chief).at(-1)).not.toContain("The old end.");
});

const closed = (h: Harness, session: string) =>
  h.sessions
    .fetch({ session })
    .items.filter((item) => item.kind === "notice" && item.text === resolvedItselfNotice).length;

test("a thread that has nothing left resolves itself when its turn ends well", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One");
  const { id: thread, session } = threads[0]!;
  await h.result("mission_close", {}, session);
  expect((await partsOf(h, id))[0]!.state).toBe("working");
  await h.end(session, "All there.");
  expect((await partsOf(h, id))[0]!.state).toBe("done");
  expect(new MissionStore(h.db).threads(id).get(thread)?.resolvedBy).toBe("thread");
  expect(closed(h, session)).toBe(1);
  await h.wake(newsQuietMs);
  expect(turns(h, chief).at(-1)).toContain("ended its turn and resolved itself");
  expect(turns(h, chief).at(-1)).not.toContain("resolved by the person");
  await h.end(chief);
  await followUp(h, chief, { thread, text: "One more" });
  await h.end(session);
  expect((await partsOf(h, id))[0]!.state).not.toBe("done");
  expect(closed(h, session)).toBe(1);
});

const forgets: Record<string, Ends> = {
  "the turn fails": (h, { session }) => fail(h, session),
  "the turn is stopped": async (h, { session }) => {
    const stopped = h.sessions.stop({ session });
    await settle();
    h.report(session, { type: "turn-ended", outcome: "interrupted" });
    await stopped;
  },
  "a message came in between": async (h, { session }) => {
    await h.ask("sessions.send", { session, text: "Wait", delivery: "queue" });
    await h.end(session);
    await h.end(session);
  },
  "something still runs in the background": async (h, { session }) => {
    const work = { key: "b", kind: "command", text: "pnpm dev", since: 0 };
    h.report(session, { type: "background", works: [work] } as Parameters<Harness["report"]>[1]);
    await h.end(session);
  },
};

test.each(Object.keys(forgets))("a thread stays open when %s", async (name) => {
  const h = setup();
  const { id, threads } = await working(h, "One", "Two");
  await h.result("mission_close", {}, threads[0]!.session);
  await forgets[name]!(h, threads[0]!);
  await settle();
  expect((await partsOf(h, id))[0]!.state).not.toBe("done");
  expect(closed(h, threads[0]!.session)).toBe(0);
});

test("only a thread can resolve itself, and a restart forgets it", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One");
  const { session } = threads[0]!;
  expect(await refused(h, chief, "mission_close", {})).toMatch(/^not_allowed/);
  expect(await refused(h, h.caller, "mission_close", {})).toMatch(/^not_allowed/);
  h.report(session, { type: "reference", reference: "one" });
  await h.result("mission_close", {}, session);
  const after = setup({ db: h.db });
  await after.wake(goOnAfterMs);
  await after.end(session);
  expect((await partsOf(after, id))[0]!.state).not.toBe("done");
});

test("the instructions are short, and a title stays whole in a link", async () => {
  const title = "x".repeat(200);
  for (const endless of [true, false])
    expect(instructions({ title, maxSessions: 32, endless }).length).toBeLessThanOrEqual(4420);
  const h = setup();
  const { chief, threads } = await working(h, "A [b] \\ c](d");
  await h.end(threads[0]!.session);
  await h.wake(newsQuietMs);
  expect(turns(h, chief).at(-1)).toContain(
    `[A \\[b\\] \\\\ c\\](d](thread:${threads[0]!.id}) (session`,
  );
});

test("what the coordinator writes for the person names a thread by its title alone", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "Basket");
  const { id: thread, session } = threads[0]!;
  const link = `[A \\[b\\] \\\\ c](thread:${thread})`;
  const words = "Look at A [b] \\ c, [docs](https://example.com)";
  const text = `Look at ${link}, [docs](https://example.com)`;
  await h.result("mission_ask", { text, choices: [`See ${link}`] }, chief);
  await h.result("mission_decide", { what: text, instead: text, undo: text, differs: true }, chief);
  const part = { part: thread, title: text, detail: text, note: `See ${link}` };
  await h.result("mission_part", { parts: [part] }, chief);
  await followUp(h, chief, { thread, text });
  await h.ask("sessions.send", { session: chief, text });
  await followUp(h, chief, { thread, personsWords: true, text });
  expect(await h.ask("missions.get", { id })).toMatchObject({
    asks: [{ text: words, choices: ["See A [b] \\ c"] }],
    decisions: [{ what: words, instead: words, undo: words }],
    parts: [{ title: words, detail: words, note: "See A [b] \\ c" }],
  });
  await h.end(session);
  expect(h.chat(session).at(-1)).toMatchObject({ text: words });
  await h.end(session);
  expect(h.chat(session).at(-1)).toMatchObject({ text, forwarded: { note: words } });
  await h.end(session);
  await h.result("mission_resolve", { threads: [thread], resolved: true }, chief);
  await h.result("mission_reached", { how: text, next: [text] }, chief);
  expect((await h.ask("missions.get", { id })).mission.reached).toMatchObject({
    how: words,
    next: [words],
  });
});

test("mission_read gives the state word of each thread", async () => {
  const h = setup();
  const { chief, threads } = await working(h, "One", "Two");
  await addParts(h, chief, "Three");
  await h.end(threads[0]!.session);
  const { parts } = await h.result<{ parts: object[] }>("mission_read", { view: "parts" }, chief);
  expect(parts).toMatchObject([
    { state: "working", thread: "idle" },
    { state: "working", thread: "working" },
    { state: "next", thread: "suggested" },
  ]);
  expect(await h.result("mission_read", {}, chief)).toMatchObject({
    parts: { working: 2, next: 1 },
    threads: { idle: 1, working: 1, suggested: 1 },
  });
});

test("the instructions say how to propose, and that a wish to say yes first stays", () => {
  const text = instructions({ title: "Shop", maxSessions: 4, endless: true });
  for (const words of [
    "use mission_suggest and start nothing",
    "holds for all work from then on, until they say otherwise: write it into the memory",
    "Never start a suggestion without a yes",
  ])
    expect(text).toContain(words);
});

test("the instructions say how to do work that comes again", () => {
  const text = instructions({ title: "Shop", maxSessions: 4, endless: true });
  for (const words of [
    "at a later time becomes an automation: schedule_create with target new",
    "Each run is a new thread, so its prompt says all that a fresh thread must know",
    "Make none that nobody asked for",
  ])
    expect(text).toContain(words);
});

const newWay = "How this project works from now on";

test("a coordinator with older instructions gets the new ones once, with its next message", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  await h.end(chief);
  const store = new MissionStore(h.db);
  const { taught, ...older } = store.get(id);
  expect(taught).toBe(instructionsVersion);
  await h.ask("sessions.send", { session: chief, text: "Hello" });
  expect(turns(h, chief).at(-1)).toBe("Hello");
  await h.end(chief);

  store.save(older);
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(2);
  await h.ask("sessions.send", { session: chief, text: "/status" });
  expect(turns(h, chief).at(-1)).toBe("/status");
  await h.end(chief);
  for (const outcome of ["failed", "done"]) {
    await h.ask("sessions.send", { session: chief, text: "Go on" });
    expect(turns(h, chief).at(-1)).toContain(newWay);
    expect(turns(h, chief).at(-1)).toMatch(/\n\nGo on$/);
    if (outcome === "failed") await fail(h, chief);
    else await h.end(chief);
  }
  await h.ask("sessions.send", { session: chief, text: "And now?" });
  expect(turns(h, chief).at(-1)).toBe("And now?");
  expect(store.get(id).taught).toBe(instructionsVersion);
  expect((await h.ask("missions.get", { id })).mission).not.toHaveProperty("taught");
});

test("new instructions that leave the chat with their message come again, unless they come back", async () => {
  const { h, id, chief } = await going();
  const store = new MissionStore(h.db);
  const { taught: _, ...older } = store.get(id);
  store.save(older);
  const told = () => turns(h, chief).at(-1)!;
  await write(h, chief, "Make a till");
  expect(told()).toContain(newWay);
  await h.end(chief);
  const back = () =>
    h.ask("sessions.goBack", { session: chief, item: lastItem(h, chief), keepFiles: true });
  await back();
  await h.sessions.undoGoBack({ session: chief });
  await write(h, chief, "Thanks");
  expect(told()).not.toContain(newWay);
  await h.end(chief);
  await back();
  await write(h, chief, "Make a till", { replaces: lastItem(h, chief) });
  expect(told()).toContain(newWay);
  await h.end(chief);
  await write(h, chief, "Make a red till", { replaces: lastItem(h, chief) });
  expect(told()).toContain(newWay);
  await h.end(chief);
  await write(h, chief, "And a bell");
  expect(told()).toBe("And a bell");
  expect((await h.ask("missions.get", { id })).mission).not.toHaveProperty("taughtIn");
});

test("changed rules reach a thread that works, once", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One", "Two", "Rests");
  const [one, two, rests] = threads;
  await h.end(rests!.session);
  const before = lines(h, chief);
  await h.ask("missions.update", { id, rules: "Use tabs." });
  for (const { session } of [one!, two!]) {
    const [steer, ...more] = h.agentOf(session).steers;
    expect(more).toEqual([]);
    expect(steer!.text).toMatch(/^The person changed the goal or the rules of the project\./);
    expect(steer!.text).toContain("Use tabs.");
    h.report(session, { type: "message-taken", key: steer!.key });
    expect(h.chat(session).at(-1)).toMatchObject({ from: { session: chief }, text: steer!.text });
    expect(h.data(session).unread).toBe(false);
  }
  expect(h.agentOf(rests!.session).steers).toEqual([]);
  expect(lines(h, chief)).toEqual(before);
  await h.end(one!.session);
  expect(turns(h, one!.session)).toHaveLength(1);
  for (const { id: thread } of [one!, rests!]) await followUp(h, chief, { thread, text: "Go on" });
  expect(turns(h, one!.session).at(-1)).toBe("Go on");
  expect(turns(h, rests!.session).at(-1)).toContain("Use tabs.");
  await h.ask("missions.update", { id, title: "Another name" });
  expect(h.agentOf(two!.session).steers).toHaveLength(1);
});

test("changed rules that a turn did not take come with the next one", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One");
  const { id: thread, session } = threads[0]!;
  await h.ask("missions.update", { id, rules: "Use tabs." });
  await h.end(session);
  expect(turns(h, session)).toHaveLength(1);
  expect(queueOf(h, session)).toEqual([]);
  await followUp(h, chief, { thread, text: "Go on" });
  expect(turns(h, session).at(-1)).toContain("Use tabs.");

  Object.assign(h.agent.adapter.capabilities, { steer: false });
  await h.ask("missions.update", { id, rules: "Use spaces." });
  expect(queueOf(h, session)).toEqual([]);
  expect(h.agentOf(session).steers).toHaveLength(1);
  await h.end(session);
  await followUp(h, chief, { thread, text: "Go on" });
  expect(turns(h, session).at(-1)).toContain("Use spaces.");
});

test("of two changes in a row the thread goes on with the latest", async () => {
  const h = setup();
  const { id, chief, threads } = await working(h, "One");
  const { id: thread, session } = threads[0]!;
  await h.ask("missions.update", { id, rules: "Use tabs." });
  await h.ask("missions.update", { id, rules: "Use spaces." });
  const { steers } = h.agentOf(session);
  expect(steers.at(-1)!.text).toContain("Use spaces.");
  for (const { key } of steers) h.report(session, { type: "message-taken", key });
  await h.end(session);
  await followUp(h, chief, { thread, text: "Go on" });
  expect(turns(h, session).at(-1)).toBe("Go on");
});

test("a restart forgets changed rules that wait for a turn", async () => {
  const h = setup();
  const { id, threads } = await working(h, "One");
  const { session } = threads[0]!;
  await h.ask("missions.update", { id, rules: "Use tabs." });
  const after = setup({ db: h.db });
  await after.wake(1);
  expect(queueOf(after, session)).toEqual([]);
});

/** The person writes to a chat that can go back to before this message. */
async function write(h: Harness, session: string, text: string, more: object = {}) {
  await h.ask("sessions.send", { session, text, ...more });
  await settle();
  h.report(session, { type: "reference", reference: `after ${text}` });
  h.report(session, { type: "point", point: { before: text } });
}
const lastItem = (h: Harness, session: string) => h.chat(session).at(-1)!.id;

/** A project whose agents can go back. */
async function going(...titles: string[]) {
  const h = setup();
  Object.assign(h.agent.adapter, { copies: true });
  const { id, chief } = await begin(h);
  h.report(chief, { type: "reference", reference: "chief" });
  const threads = [];
  for (const title of titles) threads.push(await start(h, chief, title));
  await h.end(chief);
  return { h, id, chief, threads };
}

test("a replaced message names the threads that the coordinator no longer knows", async () => {
  const { h, chief, threads } = await going("Before");
  await write(h, chief, "Make a till");
  const till = await start(h, chief, "Till");
  await followUp(h, chief, { thread: threads[0]!.id, text: "A till comes" });
  const shop = await start(h, chief, "Shop");
  await h.end(chief);
  await h.end(shop.session);
  await h.result("mission_resolve", { threads: [shop.id], resolved: true }, chief);
  const item = lastItem(h, chief);
  await write(h, chief, "Make a red till", { replaces: item });
  const told = () => turns(h, chief).at(-1)!;
  expect(told()).toContain(`[Till](thread:${till.id}), working, was started there`);
  expect(told()).toContain(`[Before](thread:${threads[0]!.id}), working, was written to there`);
  expect(told()).toContain(`[Shop](thread:${shop.id}), resolved, was started there`);
  expect(h.data(till.session).state).toBe("working");
  await fail(h, chief);
  await h.ask("sessions.send", { session: chief, text: "Go on" });
  expect(told()).toContain("[Till]");
  await h.end(chief);
  await h.ask("sessions.send", { session: chief, text: "Thanks" });
  expect(told()).toBe("Thanks");
});

test("undoing the step back takes it away, and a restart keeps it", async () => {
  const { h, chief } = await going();
  await write(h, chief, "Make a till");
  const till = await start(h, chief, "Till");
  const gone = await start(h, chief, "Gone");
  await h.end(chief);
  const back = () =>
    h.ask("sessions.goBack", { session: chief, item: lastItem(h, chief), keepFiles: true });
  await back();
  await h.sessions.undoGoBack({ session: chief });
  await write(h, chief, "Thanks");
  expect(turns(h, chief).at(-1)).not.toContain("went back");
  await h.end(chief);
  await back();
  await back();
  await h.end(gone.session);
  await h.result("mission_part", { parts: [{ part: gone.id, state: "dropped" }] }, chief);
  const after = setup({ db: h.db });
  Object.assign(after.agent.adapter, { copies: true });
  await after.wake(goOnAfterMs);
  await after.ask("sessions.send", { session: chief, text: "Make a red till" });
  const text = after.agentOf(chief).turns.at(-1)!;
  expect(text).toContain(`[Till](thread:${till.id})`);
  expect(text).not.toContain("[Gone]");
});

test("the database keeps its number and its tables", async () => {
  const h = setup();
  const version = () => h.db.prepare("PRAGMA user_version").get()!.user_version;
  const tables = () => h.db.prepare("SELECT sql FROM sqlite_schema ORDER BY name").all();
  const before = [version(), tables()];
  const { chief, threads } = await working(h, "One", "Two");
  await h.result("mission_reports", { each: true }, chief);
  await followUp(h, chief, { thread: threads[0]!.id, text: "Go", wakeMe: true });
  await h.end(threads[1]!.session);
  await h.wake();
  expect([version(), tables()]).toEqual(before);
  expect(migrations).toHaveLength(57);
});

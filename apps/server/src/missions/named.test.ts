import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { weekdays } from "@whaleshark/protocol";
import { goOnAfterMs } from "../cut-off.ts";
import { scheduleDelivery } from "../schedules/delivery.ts";
import { libraryLimits } from "./library.ts";
import { namedNote } from "./named.ts";
import {
  addParts,
  approval,
  begin,
  type Harness,
  launchPart,
  settle,
  setup,
} from "./test-missions.ts";

interface Started {
  thread: string;
  session: { id: string };
}

const start = async (h: Harness, chief: string, title: string, input: object = {}) => {
  const { thread, session } = await h.result<Started>(
    "mission_start_session",
    { title, text: `Do ${title}`, ...input },
    chief,
  );
  await settle();
  return { id: thread, session: session.id };
};

/** A project whose threads rest, and so does its coordinator. */
async function resting(h: Harness, ...titles: string[]) {
  const { id, chief } = await begin(h);
  const threads = [];
  for (const title of titles) threads.push(await start(h, chief, title));
  await h.end(chief);
  for (const { session } of threads) await h.end(session, "Done.");
  await h.wake();
  await h.end(chief);
  return { id, chief, threads };
}

const write = async (h: Harness, session: string, text: string, more: object = {}) => {
  await h.ask("sessions.send", { session, text, ...more });
  await settle();
};
const resolve = (h: Harness, chief: string, ...threads: string[]) =>
  h.result("mission_resolve", { threads, resolved: true }, chief);
const followUp = (h: Harness, chief: string, thread: string, more: object = {}) =>
  h.result<{ delivery: string; session: string }>(
    "mission_follow_up",
    { thread, personsWords: true, ...more },
    chief,
  );
const refused = async (h: Harness, chief: string, tool: string, input: object) => {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};
const partsOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).parts;
const threadOf = async (h: Harness, id: string, thread: string) =>
  (await h.ask("missions.threads", { id })).threads.find((one) => one.id === thread)!;
const last = (h: Harness, session: string) => h.chat(session).at(-1)!;
const lastTurn = (h: Harness, session: string) => h.agentOf(session).turns.at(-1)!;
const rename = (h: Harness, thread: string, title: string) =>
  h.db.prepare("UPDATE mission_parts SET title = ? WHERE id = ?").run(title, thread);
const lead = "This comes from Whaleshark, not from the person.";
const link = (title: string, id: string) => `[${title}](thread:${id})`;
/** What stands before the words of a message in the text for the agent, without the words. */
const before = (turn: string, words: string) => {
  expect(turn.endsWith(`\n\n${words}`)).toBe(true);
  return turn.slice(turn.indexOf(lead), -words.length);
};

test("a resolved thread that is named gets the words to the letter and opens again", async () => {
  const h = setup();
  const { id, chief, threads } = await resting(h, "Cups page", "Tea poem");
  const [cups, poem] = threads;
  await resolve(h, chief, poem!.id);
  expect(await threadOf(h, id, poem!.id)).toMatchObject({ state: "resolved" });
  const words = "@Tea poem say hi in one word";
  await write(h, chief, words);

  expect(last(h, chief)).toMatchObject({
    text: words,
    names: [{ id: poem!.id, name: "Tea poem" }],
  });
  const note = before(lastTurn(h, chief), words);
  expect(note).toContain(`- “@Tea poem” is ${link("Tea poem", poem!.id)}, resolved`);
  expect(note).toContain("mission_follow_up with personsWords");
  expect(note).not.toContain("Cups page");
  const { messageStarts, turns } = h.agentOf(chief);
  expect(turns.at(-1)!.slice(messageStarts.at(-1))).toBe(words);

  expect(await followUp(h, chief, poem!.id)).toMatchObject({ delivery: "started" });
  expect(last(h, poem!.session)).toMatchObject({ text: words, forwarded: {} });
  expect(last(h, poem!.session)).not.toHaveProperty("names");
  const opened = await threadOf(h, id, poem!.id);
  expect(opened).toMatchObject({ state: "working", resolvedAt: null, resolvedBy: null });
  expect(await partsOf(h, id)).toHaveLength(2);
  expect(h.chat(cups!.session)).toHaveLength(1);
});

test("a message that waited, and one for a running turn, name threads too", async () => {
  const h = setup();
  const { chief, threads } = await resting(h, "Cups page");
  const [{ id }] = threads as [(typeof threads)[number]];
  const names = [{ id, name: "Cups page" }];
  await write(h, chief, "Hello");
  await write(h, chief, "@Cups page later", { delivery: "queue" });
  expect(h.sessions.queue({ session: chief }).entries[0]).toMatchObject({
    text: "@Cups page later",
  });
  await write(h, chief, "@Cups page now", { delivery: "steer" });
  const [steer] = h.agentOf(chief).steers;
  expect(before(steer!.text, "@Cups page now")).toContain(link("Cups page", id));

  rename(h, id, "Mugs");
  h.report(chief, { type: "message-taken", key: steer!.key });
  expect(last(h, chief)).toMatchObject({ text: "@Cups page now", names });
  await h.end(chief);
  expect(last(h, chief)).toMatchObject({ text: "@Cups page later" });
  expect(last(h, chief)).not.toHaveProperty("names");
  expect(lastTurn(h, chief)).not.toContain(lead);
  await h.end(chief);
  await write(h, chief, "@Mugs again");
  expect(last(h, chief)).toMatchObject({ names: [{ id, name: "Mugs" }] });
  expect(h.chat(chief).filter(({ names }) => names)).toHaveLength(2);
});

test("each thread of the plan can be named, however it stands", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [idea, old, busy] = await addParts(h, chief, "An idea", "Old one", "Busy one");
  const oldSession = await launchPart(h, chief, old!);
  await launchPart(h, chief, busy!);
  await h.end(oldSession, "Done.");
  await h.end(chief);
  await h.ask("sessions.archive", { session: oldSession, archived: true });
  const words = "@An idea, @Old one and @Busy one: use blue";
  await write(h, chief, words);
  expect(last(h, chief).names).toEqual([
    { id: idea, name: "An idea" },
    { id: old, name: "Old one" },
    { id: busy, name: "Busy one" },
  ]);
  const note = before(lastTurn(h, chief), words);
  expect(note).toContain(`${link("An idea", idea!)}, suggested, not started yet`);
  expect(note).toContain(`${link("Old one", old!)}, archived`);
  expect(note).toContain(`${link("Busy one", busy!)}, working`);
  expect(note).toContain("mission_start_session and its id as part");

  expect(await followUp(h, chief, old!)).toMatchObject({ session: oldSession });
  expect(await followUp(h, chief, busy!)).toMatchObject({ delivery: "queued" });
  await h.result("mission_start_session", { part: idea, personsWords: true }, chief);
  await settle();
  const parts = await partsOf(h, id);
  expect(parts).toHaveLength(3);
  expect(last(h, parts.find((part) => part.id === idea)!.session!)).toMatchObject({ text: words });
});

test("a suggestion that is named alone starts with the words of the person", async () => {
  const h = setup();
  const { chief } = await begin(h);
  const [idea] = await addParts(h, chief, "An idea");
  await h.end(chief);
  await write(h, chief, "@An idea go");
  const note = before(lastTurn(h, chief), "@An idea go");
  expect(note).toContain("mission_start_session and its id as part");
  expect(note).not.toContain("mission_follow_up");
  const input = { part: idea, personsWords: true };
  expect(await h.result("mission_start_session", input, chief)).toMatchObject({ thread: idea });
});

test("a named thread whose conversation was deleted gets no delivery instructions", async () => {
  const h = setup();
  const { id, chief, threads } = await resting(h, "Tea poem");
  const poem = threads[0]!;
  await h.ask("sessions.archive", { session: poem.session, archived: true });
  h.sessions.deleteArchived(poem.session);
  await settle();
  expect(await threadOf(h, id, poem.id)).toMatchObject({ state: "resolved", session: null });
  const words = "@Tea poem add a verse";
  await write(h, chief, words);
  const note = before(lastTurn(h, chief), words);
  expect(note).toContain(`${link("Tea poem", poem.id)}, resolved (its conversation was deleted`);
  expect(note).toContain("cannot receive messages or be started");
  expect(note).not.toMatch(/not started yet|mission_follow_up|mission_start_session/);
  for (const input of [
    { title: "Another verse", personsWords: true },
    { part: poem.id, personsWords: true },
    { part: poem.id },
  ]) {
    const refusedStart = await refused(h, chief, "mission_start_session", input);
    expect(refusedStart).toContain("conversation was deleted");
    expect(refusedStart).not.toContain("mission_follow_up");
  }
  expect(await threadOf(h, id, poem.id)).toMatchObject({ state: "resolved", session: null });
});

test("only a live thread and a suggestion get instructions beside a deleted one", () => {
  const threads = [
    { id: "poem", title: "Tea poem", state: "resolved", session: null },
    { id: "cups", title: "Cups", state: "working", session: "s" },
    { id: "shelf", title: "Shelf", state: "suggested", session: null },
  ];
  const names = threads.map(({ id, title }) => ({ id, name: title }));
  const note = namedNote({ text: "@Tea poem @Cups @Shelf use blue", names }, threads, [])!;
  expect(note).toContain(`${link("Tea poem", "poem")}, resolved (its conversation was deleted`);
  expect(note).toContain(`${link("Cups", "cups")}, working`);
  expect(note).toContain(`${link("Shelf", "shelf")}, suggested, not started yet`);
  expect(note).toContain("that still has a conversation, use mission_follow_up with personsWords");
  expect(note).toContain("a named suggestion with mission_start_session and its id as part");
});

test("an ambiguous name says which conversation was deleted before asking", () => {
  const threads = [
    { id: "gone", title: "Cups", state: "resolved", session: null },
    { id: "here", title: "Cups", state: "resolved", session: "s" },
  ];
  const note = namedNote({ text: "@Cups make it blue" }, threads, [])!;
  expect(note).toContain(`${link("Cups", "gone")}, resolved (its conversation was deleted`);
  expect(note).toContain("cannot receive messages or be started");
  expect(note).toContain(`${link("Cups", "here")}, resolved`);
  expect(note).toContain("ask the person");
  expect(note).not.toMatch(/not started yet|mission_follow_up|mission_start_session/);
});

test("a title that several threads have is told as open, and one with the id is not", async () => {
  const h = setup();
  const { chief, threads } = await resting(h, "Cups page", "Cups page", "Tea poem");
  const [one, two, poem] = threads.map(({ id }) => id) as [string, string, string];
  await resolve(h, chief, one);
  await write(h, chief, "@Cups page and @Tea poem say hi");
  expect(last(h, chief).names).toEqual([{ id: poem, name: "Tea poem" }]);
  const note = lastTurn(h, chief);
  expect(note).toContain(
    `- “@Cups page” can be ${link("Cups page", one)}, resolved; or ${link("Cups page", two)}, idle`,
  );
  expect(note).toContain("ask the person");
  await h.end(chief);

  const name = `Cups page (${one.slice(0, 4)})`;
  await write(h, chief, `@${name} say hi`);
  expect(last(h, chief).names).toEqual([{ id: one, name }]);
  expect(lastTurn(h, chief)).not.toContain("ask the person");
  await followUp(h, chief, one);
  expect(h.chat(threads[0]!.session).at(-1)!.text).toBe(`@${name} say hi`);
  expect(h.chat(threads[1]!.session)).toHaveLength(1);
});

test("names that no thread has, and a chat without any, change nothing", async () => {
  const h = setup();
  const { chief } = await resting(h, "Cups page");
  for (const text of ["@Mugs hi", "me@Cups page", "`@Cups page`", "Cups page"]) {
    await write(h, chief, text);
    expect(last(h, chief)).not.toHaveProperty("names");
    expect(lastTurn(h, chief)).toBe(text);
    await h.end(chief);
  }
});

test("of many names twenty stand in the message and the others are still told", () => {
  const threads = Array.from({ length: 25 }, (_, at) => ({
    id: `${at}`.padEnd(22, "x"),
    title: `Thread ${at + 100}`,
    state: "idle",
    hasStarted: true,
  }));
  const text = threads.map(({ title }) => `@${title}`).join(" ");
  const names = threads.slice(0, 20).map(({ id, title }) => ({ id, name: title }));
  const note = namedNote({ text, names }, threads, [])!;
  for (const thread of threads) expect(note).toContain(link(thread.title, thread.id));
});

test("without the names what is told has at most 1,000 characters", () => {
  const threads = ["a", "b", "b"].map((title, at) => ({
    id: `${at}`.repeat(22),
    title,
    state: "",
    hasStarted: false,
  }));
  const names = [{ id: threads[0]!.id, name: "a" }];
  const note = namedNote({ text: "@a @b @f", names }, threads, ["f"])!;
  const lines = note.split("\n").filter((line) => !line.startsWith("- "));
  expect(lines.join("\n").length).toBeLessThanOrEqual(1000);
});

test("the twenty first names of a message are stored", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const titles = Array.from({ length: 25 }, (_, at) => `Thread ${at + 100}`);
  await addParts(h, chief, ...titles.slice(0, 13));
  await addParts(h, chief, ...titles.slice(13));
  await h.end(chief);
  await write(h, chief, titles.map((title) => `@${title}`).join(" "));
  expect(last(h, chief).names!.map(({ name }) => name)).toEqual(titles.slice(0, 20));
  expect(await partsOf(h, id)).toHaveLength(25);
});

test("a file of the project is told as one, also to the thread it is passed on to", async () => {
  const [dataDir, folder] = ["data", "folder"].map((name) =>
    mkdtempSync(join(tmpdir(), `ws-named-${name}-`)),
  ) as [string, string];
  onTestFinished(() => {
    for (const path of [dataDir, folder]) rmSync(path, { recursive: true });
  });
  const h = setup({ dataDir, folder, library: { free: () => Infinity, limits: libraryLimits } });
  const { chief, threads } = await resting(h, "Cups page");
  const [{ id, session }] = threads as [(typeof threads)[number]];
  writeFileSync(join(folder, "made"), "tea");
  for (const path of ["menu.pdf", "Drinks/menu card.pdf", "other.pdf"])
    await h.result("mission_file", { action: "add", from: "made", path }, chief);
  const words = '@Cups page use @menu.pdf and @"Drinks/menu card.pdf", not @src/other.pdf';
  const files = "- “menu.pdf”\n- “Drinks/menu card.pdf”\n";
  await write(h, chief, words);
  expect(last(h, chief).names).toEqual([{ id, name: "Cups page" }]);
  const note = before(lastTurn(h, chief), words);
  expect(note).toContain(files);
  expect(note).toContain("mission_file reads them");
  expect(note.split("The message names files")[1]).not.toContain("other.pdf");

  await followUp(h, chief, id, { text: "Quickly" });
  const passed = lastTurn(h, session);
  expect(passed.endsWith(`\n\n${words}`)).toBe(true);
  expect(passed).toContain(files);
  expect(passed).not.toContain("With “@”");
  await h.end(session);
  await followUp(h, chief, id);
  await h.end(session);
  await write(h, chief, "@Cups page `@menu.pdf`", { delivery: "queue" });
  await h.end(chief);
  expect(lastTurn(h, chief)).not.toContain("- “menu.pdf”");
});

test("only what the person writes in the chat of the project names threads", async () => {
  const h = setup();
  const { chief, threads } = await resting(h, "Cups page");
  const [{ session }] = threads as [(typeof threads)[number]];
  const text = "@Cups page hi";
  const nothing = (id: string, words = text) => {
    expect(last(h, id).text).toBe(words);
    expect(last(h, id)).not.toHaveProperty("names");
    expect(lastTurn(h, id)).not.toContain("With “@”");
  };
  await write(h, session, text);
  nothing(session);
  await h.end(session);
  await write(h, h.caller, text);
  nothing(h.caller);
  await write(h, chief, "/compact @Cups page");
  nothing(chief, "/compact @Cups page");
  expect(lastTurn(h, chief)).toBe("/compact @Cups page");
  await h.end(chief);

  const schedules = h.sessions.schedules!;
  const time = { kind: "daily" as const, days: [...weekdays], times: ["09:00"], zone: "UTC" };
  const { schedule } = await schedules.create(
    {
      name: "Check",
      prompt: text,
      enabled: true,
      trigger: { kind: "time", time },
      target: { kind: "self", session: chief },
    },
    { kind: "agent", session: chief },
  );
  const { prompt, id } = schedules.get(schedule.id).schedule;
  expect(prompt).toBe(text);
  h.sessions.send({
    session: chief,
    text,
    [scheduleDelivery]: {
      id,
      signal: new AbortController().signal,
      created: () => {},
      accepted: () => {},
    },
  } as Parameters<typeof h.sessions.send>[0]);
  await settle();
  nothing(chief);
  await h.end(chief);
  await h.sessions.setMode({ session: h.caller, mode: "auto" });
  await h.result("session_send", { session: chief, text }, h.caller);
  await settle();
  expect(last(h, chief)).toMatchObject({ from: { session: h.caller } });
  nothing(chief);
});

test("a message that names a thread goes to no other one and to no new one", async () => {
  const h = setup();
  const { id, chief, threads } = await resting(h, "Cups page", "Tea poem", "Till");
  const [cups, poem, till] = threads;
  const seen = async () => [
    await partsOf(h, id),
    threads.map(({ session }) => h.chat(session).length),
    h.sessions.fetch({ session: chief }).items.length,
    h.db.prepare("SELECT count(*) AS sessions FROM sessions").get(),
  ];
  await write(h, chief, "@Cups page make them blue");
  let was = await seen();
  const wrong = { thread: till!.id, personsWords: true };
  const other = await refused(h, chief, "mission_follow_up", wrong);
  expect(other).toMatch(/^not_allowed/);
  expect(other).toContain(link("Cups page", cups!.id));
  const again = { title: "Blue cups", personsWords: true };
  const added = await refused(h, chief, "mission_start_session", again);
  expect(added).toMatch(/^not_allowed/);
  expect(added).toContain(link("Cups page", cups!.id));
  expect(await seen()).toEqual(was);
  await followUp(h, chief, till!.id, { personsWords: undefined, text: "The cups get blue" });
  expect(last(h, till!.session).text).toBe("The cups get blue");
  await followUp(h, chief, cups!.id);
  await h.end(chief);

  await write(h, chief, "Ask @Cups page and @Tea poem for a word");
  was = await seen();
  expect(await refused(h, chief, "mission_follow_up", wrong)).toContain(
    `${link("Cups page", cups!.id)}, ${link("Tea poem", poem!.id)}`,
  );
  expect(await seen()).toEqual(was);
  for (const { id } of [cups!, poem!]) await followUp(h, chief, id);
  expect(last(h, poem!.session)).toMatchObject({ text: "Ask @Cups page and @Tea poem for a word" });
  await h.end(chief);

  await write(h, chief, "A new thread like @Cups page, for mugs");
  expect(await start(h, chief, "Mugs", { text: undefined, personsWords: true })).toBeTruthy();
});

test("begins takes the names of the message that it finds", async () => {
  const h = setup();
  const { chief, threads } = await resting(h, "Cups page", "Till");
  const [cups, till] = threads;
  await write(h, chief, "@Cups page make them blue");
  await h.end(chief);
  await write(h, chief, "Thanks");
  await followUp(h, chief, till!.id);
  const early = { personsWords: true, begins: "@cups page make" };
  expect(await refused(h, chief, "mission_follow_up", { thread: till!.id, ...early })).toMatch(
    /^not_allowed/,
  );
  expect(await followUp(h, chief, cups!.id, early)).toMatchObject({ delivery: "started" });
});

test("a turn that a restart takes up again has the names, and the state of then", async () => {
  const h = setup();
  const { id, chief, threads } = await resting(h, "Cups page");
  const [{ id: thread }] = threads as [(typeof threads)[number]];
  const words = "@Cups page say hi";
  await write(h, chief, words);
  rename(h, thread, "Mugs");

  const after = setup({ db: h.db });
  await after.wake(goOnAfterMs);
  const note = before(lastTurn(after, chief), words);
  expect(note).toContain(`- “@Cups page” is ${link("Mugs", thread)}, idle`);
  expect(last(after, chief)).toMatchObject({ names: [{ id: thread, name: "Cups page" }] });
  expect(await partsOf(after, id)).toHaveLength(1);
});

test("a secret in a title never reaches the agent", async () => {
  const h = setup();
  const { chief, threads } = await resting(h, "Key 7aX9-qLm2");
  await write(h, threads[0]!.session, "Go");
  const pending = h.sessions.askForSecret(
    threads[0]!.session,
    { label: "Key", reason: null },
    new AbortController().signal,
  );
  const request = h.data(threads[0]!.session).request!.id;
  h.sessions.answer({
    session: threads[0]!.session,
    request,
    answer: { kind: "secret", value: "7aX9-qLm2" },
  });
  await pending;
  await write(h, chief, "@Key 7aX9-qLm2 say hi");
  const turn = lastTurn(h, chief);
  expect(before(turn, "@Key 7aX9-qLm2 say hi")).not.toContain("7aX9-qLm2");
  expect(turn).toContain(threads[0]!.id);
});

test("a thread that waits for a permission gets a named message after it", async () => {
  const h = setup();
  const { chief, threads } = await resting(h, "Cups page");
  const [{ id, session }] = threads as [(typeof threads)[number]];
  await write(h, session, "Go");
  h.report(session, { type: "request", key: "q", details: approval } as Parameters<
    Harness["report"]
  >[1]);
  await settle();
  await write(h, chief, "@Cups page also green");
  expect(lastTurn(h, chief)).toContain(`${link("Cups page", id)}, waiting`);
  expect(await followUp(h, chief, id)).toMatchObject({ delivery: "queued" });
});

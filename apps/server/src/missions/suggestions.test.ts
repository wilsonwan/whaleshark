import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { errorCode, maxThreadMentions, missionLimits } from "@whaleshark/protocol";
import { goOnAfterMs } from "../cut-off.ts";
import { PatientDatabase, refuseWhenFull } from "../full-disk.ts";
import { MethodError } from "../method-error.ts";
import { migrations } from "../migrations.ts";
import { findMatches } from "../tools/find-tools.ts";
import { newsQuietMs } from "./hold.ts";
import { fullPlan } from "./old-parts.ts";
import { newId } from "./store.ts";
import { problemWords, roomRetryMs } from "./suggestions.ts";
import {
  addParts,
  begin,
  type Harness,
  launchPart,
  settle,
  setup,
  withFolders,
  writeParts,
} from "./test-missions.ts";

interface Row {
  id: string;
  title: string;
  state: string;
  takenOver?: true;
}

const work = (title: string, more: object = {}) => ({
  title,
  about: `About ${title}`,
  text: `Do ${title}`,
  ...more,
});

async function suggest(h: Harness, chief: string, ...titles: (string | object)[]) {
  const threads = titles.map((one) => (typeof one === "string" ? work(one) : one));
  const result = await h.result<{ threads: Row[] }>("mission_suggest", { threads }, chief);
  await settle();
  return result.threads;
}
const idsOf = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);
const own = (rows: readonly Row[]) => idsOf(rows.filter(({ takenOver }) => !takenOver));

const refused = async (h: Harness, chief: string, tool: string, input: object) => {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};
const refusedSuggestion = (h: Harness, chief: string, ...threads: object[]) =>
  refused(h, chief, "mission_suggest", { threads });

const start = (h: Harness, id: string, ...threads: string[]) =>
  h.ask("missions.startThreads", { id, threads });
const threadOf = async (h: Harness, id: string, thread: string) =>
  (await h.ask("missions.threads", { id })).threads.find((one) => one.id === thread)!;
const threadsOf = async (h: Harness, id: string) =>
  new Map(
    (await h.ask("missions.threads", { id })).threads.map(({ id, ...data }) => [id, data] as const),
  );
const statesOf = async (h: Harness, id: string, ...threads: string[]) => {
  const all = await threadsOf(h, id);
  return threads.map((thread) => all.get(thread)?.state);
};
const cardsOf = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) => (item.kind === "threads" && item.act === "suggested" ? [item] : []));
const lines = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) =>
      item.kind === "threads" ? item.threads.map(({ title }) => `${item.act} ${title}`) : [],
    );
const membersOf = (h: Harness) =>
  Number(
    h.db.prepare("SELECT count(*) AS n FROM mission_sessions WHERE part IS NOT NULL").get()!.n,
  );
const sessionsOf = (h: Harness) =>
  Number(h.db.prepare("SELECT count(*) AS n FROM sessions").get()!.n);
const turns = (h: Harness, session: string) => h.agentOf(session).turns;

/** A project whose coordinator suggested these threads and rests. */
async function suggested(h: Harness, changes: object, ...titles: string[]) {
  const { id, chief } = await begin(h, changes);
  const threads: string[] = [];
  for (let from = 0; from < titles.length; from += 4)
    threads.push(...own(await suggest(h, chief, ...titles.slice(from, from + 4))));
  await h.end(chief);
  return { id, chief, threads };
}

test("a coordinator that knows only the line of the search suggests at its first call", async () => {
  const h = setup();
  const { chief } = await begin(h);
  const entries = [...h.optionsForTools.catalogue.entries.values()];
  const line = findMatches("mission_suggest", entries).text.split("\n")[0];
  expect(line).toMatch(/^mission_suggest: /);
  for (const field of ["threads", "title", "about", "text"])
    expect(line).toMatch(new RegExp(`\\b${field}\\b`));
  const threads = JSON.stringify([work("One"), work("Two")]);
  expect(await h.result("mission_suggest", { threads }, chief)).toMatchObject({
    threads: [
      { title: "One", state: "suggested" },
      { title: "Two", state: "suggested" },
    ],
  });
});

test("suggestions stand on one card in the chat, and nothing starts", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const rows = await suggest(h, chief, "One", "Two", "Three");
  expect(rows).toEqual(
    ["One", "Two", "Three"].map((title) => ({
      id: expect.any(String),
      title,
      state: "suggested",
    })),
  );
  const [card, ...others] = cardsOf(h, chief);
  expect(others).toEqual([]);
  expect(card!.threads).toEqual(
    rows.map(({ id, title }) => ({ id, title, session: null, about: `About ${title}` })),
  );
  for (const { id: thread, title } of rows)
    expect(await threadOf(h, id, thread)).toMatchObject({
      title,
      state: "suggested",
      session: null,
      about: `About ${title}`,
      suggestion: { card: card!.id },
    });
  expect((await h.ask("missions.get", { id })).parts).toMatchObject([
    { title: "One", detail: "Do One", state: "next", session: null },
    { title: "Two" },
    { title: "Three" },
  ]);
  await h.end(chief);
  await h.wake(60_000);
  expect(membersOf(h)).toBe(0);
  expect(turns(h, chief)).toHaveLength(1);
});

test("a press starts a thread by the coordinator’s steps, without a turn of it", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(h, {}, "One", "Two");
  const [one, two] = threads as [string, string];
  expect(await start(h, id, one)).toEqual({ threads: [{ id: one, state: "queued" }] });
  await settle();
  const thread = await threadOf(h, id, one);
  expect(thread).toMatchObject({ state: "working", about: "" });
  expect(thread).not.toHaveProperty("suggestion");
  const session = thread.session!;
  expect(h.data(session)).toMatchObject({
    title: "One",
    startedBy: chief,
    mode: "auto",
    model: "small",
    mission: { id, part: one },
  });
  expect(h.chat(session)).toMatchObject([
    { text: "Do One", from: { session: chief }, suggestion: {} },
  ]);
  expect(h.chat(session)[0]!.suggestion).toEqual({});
  expect(turns(h, session)[0]).toMatch(
    /The coordinator of the project suggested this work, and the person started it\.\n\nDo One$/,
  );
  expect(lines(h, chief)).toEqual(["suggested One", "suggested Two", "started One"]);
  expect((await h.ask("missions.get", { id })).parts[0]).toMatchObject({
    state: "working",
    session,
  });
  expect(
    h.db.prepare("SELECT start, waits_since FROM mission_threads WHERE part=?").get(one),
  ).toEqual({ start: null, waits_since: null });
  expect(turns(h, chief)).toHaveLength(1);
  expect(await start(h, id, one, two)).toEqual({
    threads: [
      { id: one, state: "working" },
      { id: two, state: "queued" },
    ],
  });
  await settle();
  expect(membersOf(h)).toBe(2);

  await h.ask("sessions.send", { session: chief, text: "How is it?" });
  const told = turns(h, chief).at(-1)!;
  expect(told).toContain(`The person started: “One” (part ${one}), “Two” (part ${two})`);
  await h.end(chief);
  await h.ask("sessions.send", { session: chief, text: "And now?" });
  expect(turns(h, chief).at(-1)).toBe("And now?");
});

for (const restarts of [false, true])
  test(`what has no room waits and starts by itself (restart: ${restarts})`, async () => {
    let h = setup();
    const titles = ["1", "2", "3", "4", "5", "6"];
    const { id, chief, threads } = await suggested(h, { maxSessions: 4 }, ...titles);
    const { threads: reply } = await start(h, id, ...threads);
    expect(reply.map(({ state }) => state)).toEqual(titles.map(() => "queued"));
    await settle();
    const queued = { state: "queued", session: null, suggestion: { card: expect.any(String) } };
    expect(await statesOf(h, id, ...threads)).toEqual([
      ...Array.from({ length: 4 }, () => "working"),
      "queued",
      "queued",
    ]);
    const fifth = await threadOf(h, id, threads[4]!);
    expect(fifth).toMatchObject(queued);
    expect(fifth.suggestion).not.toHaveProperty("starting");
    if (restarts) {
      h = setup({ db: h.db });
      await h.wake(goOnAfterMs);
      expect((await statesOf(h, id, ...threads)).slice(4)).toEqual(["queued", "queued"]);
    }
    const running = [...(await threadsOf(h, id)).values()].flatMap(({ session }) => session ?? []);
    for (const session of running.slice(0, 2)) await h.end(session);
    await settle();
    expect((await statesOf(h, id, ...threads)).slice(4)).toEqual(["working", "working"]);
    expect(membersOf(h)).toBe(6);
    expect(lines(h, chief).filter((line) => line.startsWith("started"))).toHaveLength(6);
  });

test("the line keeps the order of the call and starts nothing twice", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, { maxSessions: 1 }, "1", "2", "3");
  const [a, b, c] = threads as [string, string, string];
  await start(h, id, c, a);
  await start(h, id, b);
  await settle();
  const order: string[] = [];
  for (let i = 0; i < 3; i++) {
    const working = [...(await threadsOf(h, id)).values()].filter(
      ({ state }) => state === "working",
    );
    expect(working).toHaveLength(1);
    order.push(working[0]!.title);
    await h.end(working[0]!.session!);
  }
  expect(order).toEqual(["3", "1", "2"]);
  expect(membersOf(h)).toBe(3);
});

test("two devices that press at once start one session", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, {}, "One");
  const [first, second] = await Promise.all([
    h.request("missions.startThreads", { id, threads }),
    h.request("missions.startThreads", { id, threads }),
  ]);
  expect([first.error, second.error]).toEqual([undefined, undefined]);
  await settle();
  expect(membersOf(h)).toBe(1);
  expect((await start(h, id, ...threads)).threads).toEqual([{ id: threads[0], state: "working" }]);
});

test("a newer card takes over what still waits", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [one, two] = idsOf(await suggest(h, chief, "One", "Two"));
  await start(h, id, one!);
  await settle();
  const rows = await suggest(h, chief, "Three");
  expect(rows).toEqual([
    { id: two, title: "Two", state: "suggested", takenOver: true },
    { id: expect.any(String), title: "Three", state: "suggested" },
  ]);
  const [older, newer] = cardsOf(h, chief);
  expect(newer!.threads.map(({ title }) => title)).toEqual(["Two", "Three"]);
  expect(newer!.threads[0]).toMatchObject({ about: "About Two" });
  expect(older!.threads.map(({ id }) => id)).toEqual([one, two]);
  for (const row of rows)
    expect((await threadOf(h, id, row.id)).suggestion).toEqual({ card: newer!.id });
  await start(h, id, ...idsOf(rows));
  await start(h, id, ...idsOf(rows));
  await settle();
  expect(membersOf(h)).toBe(3);
});

test("a week later, after a restart, the other one still starts", async () => {
  const before = setup();
  const { id, chief, threads } = await suggested(before, {}, "One", "Two");
  await start(before, id, threads[0]!);
  await settle();
  const h = setup({ db: before.db });
  h.clock.advance(7 * 24 * 60 * 60_000);
  await settle();
  const [card] = cardsOf(h, chief);
  expect(await threadOf(h, id, threads[1]!)).toMatchObject({
    state: "suggested",
    suggestion: { card: card!.id },
  });
  await start(h, id, threads[1]!);
  await settle();
  expect((await threadOf(h, id, threads[1]!)).state).toBe("working");
});

test("one bad folder, model or branch writes none of them", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  for (const [bad, reason] of [
    [{ folder: "elsewhere" }, /no folder with that name, path or id/],
    [{ model: "no-such-model" }, /model/],
    [{ agent: "nobody" }, /agent/],
    [{ agent: "missing" }, /Install it/],
    [{ worktree: true, branch: "bad..name" }, /not a valid branch name/],
    [{ worktree: true, baseBranch: "bad name" }, /not a valid branch name/],
    [{ branch: "fine" }, /needs a new worktree/],
    [{ thread: newId() }, /no thread/],
  ] as const)
    expect(await refusedSuggestion(h, chief, work("Good"), work("Bad", bad))).toMatch(reason);
  for (const bad of [
    { about: "Two\nlines" },
    { about: "x".repeat(201) },
    { text: "x".repeat(missionLimits.detail + 1) },
    { text: " " },
  ])
    expect(await refusedSuggestion(h, chief, work("Bad", bad))).toMatch(/does not fit/);
  expect(
    await refusedSuggestion(h, chief, ...["1", "2", "3", "4", "5"].map((t) => work(t))),
  ).toMatch(/does not fit/);
  expect((await h.ask("missions.get", { id })).parts).toEqual([]);
  expect(lines(h, chief)).toEqual([]);
});

test("only the coordinator suggests, and at most 180 open ones fit", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  writeParts(h, id, fullPlan - 1, { state: "next" });
  expect(await refusedSuggestion(h, chief, work("One"), work("Two"))).toMatch(/^limit_reached/);
  expect(cardsOf(h, chief)).toEqual([]);
  const [last] = await suggest(h, chief, "Last");
  expect(await refusedSuggestion(h, chief, work("More"))).toMatch(/^limit_reached/);
  await suggest(h, chief, { ...work("Last one"), thread: last!.id });
  await start(h, id, last!.id);
  await settle();
  const { session } = await threadOf(h, id, last!.id);
  expect(await refusedSuggestion(h, session!, work("Mine"))).toMatch(/Only the coordinator/);
});

test("a card has at most twenty rows, and the oldest stay where they were", async () => {
  const h = setup();
  const titles = Array.from({ length: 23 }, (_, i) => `Work ${i}`);
  const { id, chief, threads } = await suggested(h, {}, ...titles);
  const cards = cardsOf(h, chief);
  const last = cards.at(-1)!;
  expect(last.threads).toHaveLength(maxThreadMentions);
  expect(last.threads.map(({ id }) => id)).toEqual(threads.slice(3));
  const oldest = (await threadOf(h, id, threads[0]!)).suggestion!.card;
  expect(oldest).not.toBe(last.id);
  expect(cards.map((card) => card.id)).toContain(oldest);
  await start(h, id, threads[0]!);
  await settle();
  expect((await threadOf(h, id, threads[0]!)).state).toBe("working");
});

test("thread changes a suggestion, a planned part or one turned down, and nothing that started", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [planned, idle] = await addParts(h, chief, "Planned", "Idle");
  const rows = await suggest(
    h,
    chief,
    work("One", { model: "large", thinkingLevel: "high", worktree: true, branch: "shop/one" }),
    "Two",
    "Three",
  );
  const [one, two, three] = own(rows) as [string, string, string];
  expect(rows).toHaveLength(3);
  await h.ask("missions.changeThread", { id, thread: two, dismissed: true });
  await start(h, id, three);
  await settle();
  const changed = await suggest(
    h,
    chief,
    { ...work("Planned now"), thread: planned },
    { ...work("Two again"), thread: two },
    { ...work("One again"), thread: one },
  );
  expect(changed.map(({ title }) => title)).toEqual(["Planned now", "Two again", "One again"]);
  expect(await statesOf(h, id, planned!, two, one, idle!)).toEqual(
    Array.from({ length: 4 }, () => "suggested"),
  );
  expect(await threadOf(h, id, idle!)).not.toHaveProperty("suggestion");
  const stored = h.db.prepare("SELECT start FROM mission_threads WHERE part=?").get(one)!;
  expect(JSON.parse(String(stored.start))).toEqual({
    about: "About One again",
    model: "large",
    thinkingLevel: "high",
    worktree: true,
    branch: "shop/one",
  });
  expect(await refusedSuggestion(h, chief, { ...work("X"), thread: three })).toMatch(
    /has started or is resolved/,
  );
  expect(
    await refusedSuggestion(h, chief, { ...work("X"), thread: one }, { ...work("Y"), thread: one }),
  ).toMatch(/each thread once/);
});

test("the card follows the chat back, and forth again", async () => {
  const h = setup();
  Object.assign(h.agent.adapter, { copies: true });
  const { id, chief } = await begin(h);
  h.report(chief, { type: "reference", reference: "chief" });
  const write = async (text: string) => {
    await h.ask("sessions.send", { session: chief, text });
    h.report(chief, { type: "reference", reference: `after ${text}` });
    h.report(chief, { type: "point", point: { before: text } });
  };
  const back = () =>
    h.ask("sessions.goBack", { session: chief, item: h.chat(chief).at(-1)!.id, keepFiles: true });
  const [one] = idsOf(await suggest(h, chief, "One"));
  await h.end(chief);
  await write("More");
  const rows = await suggest(h, chief, "Two");
  await h.end(chief);
  const two = rows.at(-1)!.id;
  const [older, newer] = cardsOf(h, chief);
  const cards = async () => {
    await settle();
    const threads = await threadsOf(h, id);
    return [one!, two].map((thread) => threads.get(thread)!.suggestion!.card);
  };
  expect(await cards()).toEqual([newer!.id, newer!.id]);
  await back();
  expect(await cards()).toEqual([older!.id, null]);
  await h.sessions.undoGoBack({ session: chief });
  expect(await cards()).toEqual([newer!.id, newer!.id]);
  await back();
  expect(await cards()).toEqual([older!.id, null]);

  await write("Again");
  const told = turns(h, chief).at(-1)!;
  expect(told).toContain(`[Two](thread:${two}), suggested, was suggested there`);
  expect(told).toContain("mission_suggest");
  expect(idsOf(await suggest(h, chief, "Three"))).not.toContain(two);
  await h.end(chief);
  await start(h, id, two);
  await settle();
  expect((await threadOf(h, id, two)).state).toBe("working");

  const after = setup({ db: h.db });
  const threads = await threadsOf(after, id);
  expect(threads.get(one!)!.suggestion).toEqual({ card: cardsOf(after, chief).at(-1)!.id });
});

test("an unknown project or thread starts none", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, {}, "One");
  const code = async (params: object) =>
    (await h.request("missions.startThreads", params)).error?.code;
  expect(await code({ id, threads: [threads[0], newId()] })).toBe("not_found");
  expect(await code({ id: newId(), threads })).toBe("not_found");
  expect(await code({ id, threads: [threads[0], threads[0]] })).toBe("invalid_params");
  expect(await code({ id, threads: [] })).toBe("invalid_params");
  expect(await code({ id, threads: Array.from({ length: missionLimits.starts + 1 }, newId) })).toBe(
    "invalid_params",
  );
  await settle();
  expect(await statesOf(h, id, ...threads)).toEqual(["suggested"]);
});

test("a press starts a planned part without a task, and one that was turned down", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [planned] = await addParts(h, chief, "Planned");
  const [down] = idsOf(await suggest(h, chief, "Down"));
  await h.ask("missions.changeThread", { id, thread: down, dismissed: true });
  expect(await threadOf(h, id, down!)).toMatchObject({ state: "archived" });
  expect(await threadOf(h, id, down!)).not.toHaveProperty("suggestion");
  await start(h, id, planned!, down!);
  await settle();
  const all = await threadsOf(h, id);
  expect(h.chat(all.get(planned!)!.session!)).toMatchObject([{ text: "Planned", suggestion: {} }]);
  expect(h.chat(all.get(down!)!.session!)).toMatchObject([{ text: "Do Down" }]);
  expect((await h.ask("missions.get", { id })).parts).toHaveLength(2);
});

test("a queued one is turned down or dropped, and one being started is neither", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(h, { maxSessions: 1 }, "1", "2", "3", "4");
  const [a, b, c, d] = threads as [string, string, string, string];
  await start(h, id, a, b, c, d);
  await settle();
  expect(await statesOf(h, id, a, b, c, d)).toEqual(["working", "queued", "queued", "queued"]);
  await h.ask("missions.changeThread", { id, thread: b, dismissed: true });
  await h.ask("sessions.send", { session: chief, text: "Drop it" });
  await h.result("mission_part", { parts: [{ part: c, state: "dropped" }] }, chief);
  await h.end(chief);
  await h.end((await threadOf(h, id, a)).session!);
  expect(await statesOf(h, id, a, b, c, d)).toEqual(["idle", "archived", undefined, "working"]);
});

test("while its session is made a thread is queued, starting, and cannot be taken back", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(h, {}, "One");
  const [thread] = threads as [string];
  let go = () => {};
  const wait = new Promise<void>((resolve) => (go = resolve));
  const missions = h.optionsForTools.conversation!().missions;
  const standing = new Promise<unknown[]>((resolve) => {
    vi.spyOn(h.sessions, "rename").mockImplementationOnce(() => {
      resolve([]);
      return {};
    });
  });
  const send = h.sessions.send.bind(h.sessions);
  vi.spyOn(h.sessions, "send").mockImplementationOnce((params) => ({
    pending: wait.then(() => send(params).pending ?? {}),
  }));
  await start(h, id, thread);
  await standing;
  const code = async (method: "missions.changeThread" | "missions.changeTask", params: object) =>
    (await h.request(method, { id, thread, ...params })).error?.code;
  expect(await code("missions.changeThread", { dismissed: true })).toBe("not_allowed");
  expect(await code("missions.changeTask", { task: "Other" })).toBe("not_allowed");
  expect(() =>
    missions.changeParts(id, (parts) => {
      parts.delete(thread);
    }),
  ).toThrow(/works on this part/);
  expect(await h.result("mission_start_session", { part: thread }, chief)).toMatchObject({
    thread,
    waits: true,
  });
  go();
  await settle();
  expect((await threadOf(h, id, thread)).state).toBe("working");
  expect(membersOf(h)).toBe(1);
});

test("a start that fails leaves nothing half made, says why, and is pressed again", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(h, { maxSessions: 1 }, "One", "Two");
  const [one, two] = threads as [string, string];
  const before = sessionsOf(h);
  vi.spyOn(h.sessions, "send").mockImplementationOnce(() => {
    throw new MethodError(errorCode.agentUnavailable, "The agent is signed out\nat Object.send");
  });
  await start(h, id, one, two);
  await settle();
  await settle();
  const failed = await threadOf(h, id, one);
  expect(failed).toMatchObject({
    state: "suggested",
    session: null,
    about: "The agent is signed out.",
    suggestion: { card: expect.any(String), failed: true },
  });
  expect(sessionsOf(h)).toBe(before + 1);
  expect((await h.ask("missions.get", { id })).parts[0]).toMatchObject({ detail: "Do One" });
  expect((await threadOf(h, id, two)).state).toBe("working");
  expect(lines(h, chief)).toEqual(["suggested One", "suggested Two", "started Two"]);
  await h.end((await threadOf(h, id, two)).session!);
  await start(h, id, one);
  await settle();
  expect(await threadOf(h, id, one)).toMatchObject({ state: "working" });
  expect(h.failed).toEqual([]);
});

test("why a thread could not start is in words for a person", () => {
  const words = (code: string, message: string) => problemWords(new MethodError(code, message));
  expect(words("git_failed", "Git could not make the worktree")).toBe(
    "Git could not make the worktree.",
  );
  const generic = "Whaleshark could not start it. Try again.";
  expect(problemWords(new Error("x is undefined"))).toBe(generic);
  expect(words("internal", "x")).toBe(generic);
  expect(words("not_found", "No folder has the id 4c1f0e7a-93d2-4b68-a5c7-2e8f6d1b0a94")).toBe(
    generic,
  );
  expect(words("not_allowed", "The agent offers no permission mode at or below yours (ask)")).toBe(
    "Its agent has no permission mode that the coordinator allows.",
  );
});

test("a start that finds no room on the computer stays in the line and tries again", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, {}, "One");
  const busy = vi.spyOn(h.sessions, "start").mockImplementation(() => {
    throw new MethodError(errorCode.gitBusy, "Four worktrees are being made already.");
  });
  await start(h, id, ...threads);
  await settle();
  expect((await threadOf(h, id, threads[0]!)).state).toBe("queued");
  expect(busy).toHaveBeenCalledTimes(1);
  await h.wake(roomRetryMs - 1);
  expect(busy).toHaveBeenCalledTimes(1);
  busy.mockRestore();
  await h.wake(1);
  expect((await threadOf(h, id, threads[0]!)).state).toBe("working");
});

test("a raised limit moves the line, and the coordinator waits behind it", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  const [rested] = await addParts(h, chief, "Rested");
  const old = await launchPart(h, chief, rested!);
  await h.end(old);
  const [one, two] = own(await suggest(h, chief, "One", "Two")) as [string, string];
  await start(h, id, one, two);
  await settle();
  const missions = h.optionsForTools.conversation!().missions;
  const free = vi.spyOn(missions.suggestions, "next").mockImplementation(() => {});
  await h.ask("missions.update", { id, maxSessions: 2 });
  const input = { title: "Mine", text: "Go" };
  const mine = await h.result<{ thread: string }>("mission_start_session", input, chief);
  expect(mine).toMatchObject({ waits: true });
  expect(await refused(h, chief, "mission_follow_up", { thread: rested, text: "Go on" })).toMatch(
    /Other threads wait for room/,
  );
  free.mockRestore();
  await h.ask("missions.update", { id, maxSessions: 3 });
  await settle();
  expect(await statesOf(h, id, one, two, mine.thread)).toEqual(["working", "working", "working"]);
  await h.ask("missions.update", { id, maxSessions: 4 });
  await h.result("mission_follow_up", { thread: rested, text: "Go on" }, chief);
  await settle();
  expect(h.data(old).state).toBe("working");
});

test("a press while the coordinator starts the same thread gives one session", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [one] = idsOf(await suggest(h, chief, "One"));
  const missions = h.optionsForTools.conversation!().missions;
  const place = missions.reserve(chief, { part: one!, task: "" });
  expect((await start(h, id, one!)).threads).toEqual([{ id: one, state: "queued" }]);
  expect((await threadOf(h, id, one!)).suggestion).toMatchObject({ starting: true });
  expect(membersOf(h)).toBe(0);
  place.release(false);
  await settle();
  expect((await threadOf(h, id, one!)).state).toBe("working");
  expect(membersOf(h)).toBe(1);

  const [two] = own(await suggest(h, chief, "Two"));
  const rename = h.sessions.rename.bind(h.sessions);
  const pressed: Promise<unknown>[] = [];
  vi.spyOn(h.sessions, "rename").mockImplementationOnce((params) => {
    pressed.push(start(h, id, two!));
    return rename(params);
  });
  const session = await launchPart(h, chief, two!);
  expect(await Promise.all(pressed)).toHaveLength(1);
  expect(await threadOf(h, id, two!)).toMatchObject({ state: "working", session });
  expect(membersOf(h)).toBe(2);
});

test("a press counts before the person has written, and wakes nobody", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { goal: undefined });
  const [one] = idsOf(await suggest(h, chief, "One"));
  expect(await refused(h, chief, "mission_start_session", { title: "Two", text: "Go" })).toContain(
    "has not written yet",
  );
  await start(h, id, one!);
  await settle();
  expect((await threadOf(h, id, one!)).state).toBe("working");
  expect(h.sessions.fetch({ session: chief }).items.filter(({ kind }) => kind === "user")).toEqual(
    [],
  );
});

test.each(["stopped", "error"])("a coordinator that is %s is not needed", async (state) => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [one] = idsOf(await suggest(h, chief, "One"));
  const stopping = state === "stopped" && h.sessions.stop({ session: chief });
  h.report(
    chief,
    stopping
      ? { type: "turn-ended", outcome: "interrupted" }
      : { type: "turn-ended", outcome: "failed", error: "No connection" },
  );
  await stopping;
  await settle();
  expect(h.data(chief).state).toBe(state);
  await start(h, id, one!);
  await settle();
  expect((await threadOf(h, id, one!)).state).toBe("working");
  expect(h.data(chief).state).toBe(state);
});

test("a thread has at most the mode that the coordinator has when it starts", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(
    h,
    { mode: "full-access", maxSessions: 1 },
    "1",
    "2",
  );
  await start(h, id, ...threads);
  await settle();
  const first = (await threadOf(h, id, threads[0]!)).session!;
  expect(h.data(first).mode).toBe("full-access");
  await h.ask("sessions.setMode", { session: chief, mode: "ask" });
  await h.end(first);
  await settle();
  expect(h.data((await threadOf(h, id, threads[1]!)).session!).mode).toBe("ask");
});

test("the end of a thread is held while one is queued, and suggestions do not end the wait", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(h, { maxSessions: 2 }, "1", "2", "3", "4");
  const [a, b, c] = threads as [string, string, string];
  await start(h, id, a, b);
  await settle();
  const all = await threadsOf(h, id);
  await h.end(all.get(a)!.session!, "Done one");
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(1);
  const missions = h.optionsForTools.conversation!().missions;
  const line = vi.spyOn(missions.suggestions, "next").mockImplementation(() => {});
  await start(h, id, c);
  await h.end(all.get(b)!.session!, "Done two");
  await h.wake(60_000);
  expect(turns(h, chief)).toHaveLength(1);
  line.mockRestore();
  await h.ask("missions.update", { id, maxSessions: 3 });
  await settle();
  await h.end((await threadOf(h, id, c)).session!, "Done three");
  await h.wake(newsQuietMs);
  expect(turns(h, chief)).toHaveLength(2);
  expect(turns(h, chief).at(-1)).toMatch(/Done one[^]*Done two[^]*Done three/);
});

for (const restarts of [false, true])
  test(`press, pause, resume: the line stands still in between (restart: ${restarts})`, async () => {
    let h = setup();
    const { id, threads } = await suggested(h, { maxSessions: 1 }, "One", "Two", "Three");
    const [one, two, three] = threads as [string, string, string];
    await start(h, id, one, two);
    await settle();
    const { session } = await threadOf(h, id, one);
    await h.request("missions.pause", { id, paused: true }, async () => {
      h.report(session!, { type: "turn-ended", outcome: "interrupted" });
      await settle();
    });
    for (const [method, params] of [
      ["missions.startThreads", { id, threads: [three] }],
      ["missions.changeTask", { id, thread: three, task: "Other" }],
    ] as const)
      expect((await h.request(method, params)).error?.code).toBe(errorCode.projectPaused);
    if (restarts) h = setup({ db: h.db });
    await h.wake(roomRetryMs * 2);
    expect(await statesOf(h, id, two, three)).toEqual(["queued", "suggested"]);
    expect(membersOf(h)).toBe(1);
    await h.ask("missions.pause", { id, paused: false });
    await settle();
    expect(await statesOf(h, id, two, three)).toEqual(["working", "suggested"]);
    expect(membersOf(h)).toBe(2);
  });

for (const isQuick of [false, true])
  test(`a pause during a start puts the thread back in line (resumed at once: ${isQuick})`, async () => {
    const h = setup();
    const { id, threads } = await suggested(h, {}, "One");
    const before = sessionsOf(h);
    let go!: () => void;
    const wait = new Promise<void>((resolve) => (go = resolve));
    const send = h.sessions.send.bind(h.sessions);
    let code: string | undefined;
    vi.spyOn(h.sessions, "send").mockImplementationOnce((params) => ({
      pending: (async () => {
        await h.ask("missions.pause", { id, paused: true });
        try {
          return send(params).pending ?? {};
        } catch (error) {
          code = (error as MethodError).code;
          await wait;
          throw error;
        }
      })(),
    }));
    const resume = () => h.ask("missions.pause", { id, paused: false });
    await start(h, id, ...threads);
    await settle();
    if (isQuick) await resume();
    go();
    await settle();
    if (!isQuick) {
      expect((await threadOf(h, id, threads[0]!)).state).toBe("queued");
      expect(sessionsOf(h)).toBe(before);
      await resume();
      await settle();
    }
    expect(code).toBe(errorCode.projectPaused);
    const thread = await threadOf(h, id, threads[0]!);
    expect(thread.state).toBe("working");
    expect(turns(h, thread.session!)).toHaveLength(1);
    expect(sessionsOf(h)).toBe(before + 1);
  });

test("archiving takes the line apart, and nothing starts when the project comes back", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, { maxSessions: 1 }, "One", "Two");
  await start(h, id, ...threads);
  await settle();
  const { session } = await threadOf(h, id, threads[0]!);
  await h.request("missions.archive", { id, archived: true }, async () => {
    h.report(session!, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  });
  for (const [method, params] of [
    ["missions.startThreads", { id, threads }],
    ["missions.changeTask", { id, thread: threads[1], task: "Other" }],
  ] as const)
    expect((await h.request(method, params)).error?.code).toBe("session_archived");
  await h.ask("missions.archive", { id, archived: false });
  await h.wake(60_000);
  expect((await threadOf(h, id, threads[1]!)).state).toBe("suggested");
  expect(membersOf(h)).toBe(1);
  await start(h, id, threads[1]!);
  await settle();
  expect((await threadOf(h, id, threads[1]!)).state).toBe("working");
});

test("archiving ends a start that runs, and leaves no session of it", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, {}, "One");
  const before = sessionsOf(h);
  let end = () => {};
  const ended = new Promise<void>((resolve) => (end = resolve));
  vi.spyOn(h.sessions, "send").mockImplementationOnce(() => ({
    pending: ended.then(() => {
      throw new MethodError("cancelled", "Cancelled");
    }),
  }));
  await start(h, id, ...threads);
  await settle();
  const archived = h.request("missions.archive", { id, archived: true });
  end();
  expect((await archived).error).toBeUndefined();
  expect(sessionsOf(h)).toBe(before);
  expect(membersOf(h)).toBe(0);
  const row = h.db.prepare("SELECT waits_since, problem FROM mission_threads").get();
  expect(row).toEqual({ waits_since: null, problem: null });
});

test("one that was being started when the server went down starts again", async () => {
  const h = setup();
  const { id, threads } = await suggested(h, {}, "One");
  vi.spyOn(h.sessions, "send").mockImplementationOnce(() => ({
    pending: new Promise<never>(() => {}),
  }));
  await start(h, id, ...threads);
  await settle();
  expect(membersOf(h)).toBe(1);
  const after = setup({ db: h.db });
  await settle();
  await settle();
  const thread = await threadOf(after, id, threads[0]!);
  expect(thread.state).toBe("working");
  expect(membersOf(after)).toBe(1);
  expect(after.chat(thread.session!)).toHaveLength(1);
});

test("a full disk refuses a press and a changed task, and keeps what waits", async () => {
  const db = new PatientDatabase(":memory:", { enableForeignKeyConstraints: true });
  for (const migration of migrations) migration.run(db);
  db.exec("INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted')");
  let free = Infinity;
  db.watchDisk({ free: () => free, log: () => {}, fail: vi.fn() });
  const h = setup({ db });
  onTestFinished(async () => {
    await h.sessions.close();
    db.close();
  });
  const { id, chief, threads } = await suggested(h, { maxSessions: 1 }, "One", "Two");
  await start(h, id, threads[0]!);
  await settle();
  await h.ask("sessions.send", { session: chief, text: "Go on" });
  const stored = db.prepare("SELECT * FROM mission_threads").all();
  free = 0;
  const code = async (method: "missions.startThreads" | "missions.changeTask", params: object) =>
    (await h.request(method, { id, ...params })).error?.code;
  expect(await code("missions.startThreads", { threads: [threads[1]] })).toBe("storage_full");
  expect(await code("missions.changeTask", { thread: threads[1], task: "Other" })).toBe(
    "storage_full",
  );
  expect(await refusedSuggestion(h, chief, work("Three"))).toMatch(/disk is full/);
  expect(db.prepare("SELECT * FROM mission_threads").all()).toEqual(stored);
  expect(cardsOf(h, chief)).toHaveLength(1);
  for (const method of ["missions.startThreads", "missions.changeTask"]) {
    const handlers = refuseWhenFull({ [method]: vi.fn() }, () => true);
    expect(() => handlers[method]!()).toThrow(/disk is full/);
  }
});

test("a changed task is what the agent gets, and the thread says so", async () => {
  const h = setup();
  const { id, chief, threads } = await suggested(h, {}, "One", "Two");
  const [one, two] = threads as [string, string];
  const change = (thread: string, task: string, ifUnchanged?: string) =>
    h.request("missions.changeTask", { id, thread, task, ...(ifUnchanged && { ifUnchanged }) });
  expect((await change(one, "Do One well", "Something else")).error?.code).toBe("conflict");
  expect((await change(one, "Do One well", "Do One")).result).toEqual({});
  expect((await change(one, "Do One well", "Do One")).result).toEqual({});
  expect((await change(two, "Do Two better")).result).toEqual({});
  expect((await change(newId(), "X")).error?.code).toBe("not_found");
  expect((await change(one, " \n")).error?.code).toBe("invalid_params");
  expect((await threadOf(h, id, one)).suggestion).toEqual({ card: expect.any(String) });
  await start(h, id, one);
  await settle();
  const session = (await threadOf(h, id, one)).session!;
  expect(h.chat(session)).toMatchObject([{ text: "Do One well", suggestion: { changed: true } }]);
  const refusal = (await change(one, "Later")).error!;
  expect(refusal).toMatchObject({ code: "not_allowed" });
  expect(refusal.message).toContain("has started");
  expect(turns(h, chief)).toHaveLength(1);
  await h.ask("sessions.send", { session: chief, text: "Go on" });
  const told = turns(h, chief).at(-1)!;
  expect(told).toContain(
    `The person changed the task of these and started them: “One” (part ${one})`,
  );
  expect(told).toContain(`which still wait for them: “Two” (part ${two})`);
  expect(told).not.toContain("The person started:");
});

test("a yes in the chat starts a suggestion with what it was suggested with", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [planned] = await addParts(h, chief, "Planned");
  const [one, two, three] = own(
    await suggest(
      h,
      chief,
      work("One", { model: "large", thinkingLevel: "high" }),
      work("Two", { model: "large" }),
      "Three",
    ),
  ) as [string, string, string];
  await h.ask("missions.changeTask", { id, thread: one, task: "Do One well" });
  expect(await refused(h, chief, "mission_start_session", { part: planned })).toMatch(/Give text/);
  await h.result("mission_start_session", { part: one }, chief);
  await h.result("mission_start_session", { part: two, text: "Do Two now", model: "small" }, chief);
  await settle();
  const all = await threadsOf(h, id);
  const first = all.get(one)!.session!;
  const second = all.get(two)!.session!;
  expect(h.data(first)).toMatchObject({ model: "large", thinkingLevel: "high" });
  expect(h.chat(first)).toMatchObject([{ text: "Do One well", suggestion: { changed: true } }]);
  expect(h.data(second).model).toBe("small");
  expect(h.chat(second)[0]).toMatchObject({ text: "Do Two now" });
  expect(h.chat(second)[0]!.suggestion).toEqual({});
  await h.ask("missions.update", { id, maxSessions: 2 });
  await start(h, id, three);
  expect(await h.result("mission_start_session", { part: three }, chief)).toMatchObject({
    thread: three,
    waits: true,
  });
  expect(await refused(h, chief, "mission_follow_up", { thread: three, text: "Go" })).toMatch(
    /begins when there is room/,
  );
});

test("the plan says which threads wait for a yes, and which for room", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { maxSessions: 1 });
  await addParts(h, chief, "Planned");
  const [one, two] = own(await suggest(h, chief, "One", "Two")) as [string, string];
  await start(h, id, one, two);
  await settle();
  await suggest(h, chief, "Three");
  const { parts } = await h.result<{ parts: object[] }>("mission_read", { view: "parts" }, chief);
  expect(parts).toMatchObject([
    { title: "Planned", thread: "suggested" },
    { title: "One", thread: "working" },
    { title: "Two", thread: "queued", detail: "Do Two" },
    { title: "Three", thread: "suggested", waitsForThePerson: true, detail: "Do Three" },
  ]);
  expect(parts[0]).not.toHaveProperty("waitsForThePerson");
});

test("a dropped suggestion is gone, and secrets and links stay out of a card", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const [one] = idsOf(await suggest(h, chief, "One"));
  const link = `[One](thread:${one})`;
  const [two] = own(
    await suggest(h, chief, { title: `After ${link}`, about: `See ${link}`, text: `Like ${link}` }),
  );
  expect(cardsOf(h, chief).at(-1)!.threads.at(-1)).toMatchObject({
    title: "After One",
    about: "See One",
  });
  expect((await h.ask("missions.get", { id })).parts.at(-1)).toMatchObject({ detail: "Like One" });
  await h.result("mission_part", { parts: [{ part: one, state: "dropped" }] }, chief);
  expect(await threadOf(h, id, one!)).toBeUndefined();
  expect(idsOf(await suggest(h, chief, "Three"))).toEqual([two, expect.any(String)]);
});

function gitFolder() {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-suggestions-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true, force: true }));
  const folder = join(dataDir, "shop");
  mkdirSync(folder);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
      cwd: folder,
      encoding: "utf8",
    });
  git("init", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-m", "One");
  return { dataDir, folder, git };
}

test("a start that fails after its worktree was made takes the worktree away", async () => {
  const { dataDir, folder, git } = gitFolder();
  const h = setup({ dataDir, folder });
  const { id, chief } = await begin(h);
  const rows = await suggest(h, chief, work("One", { worktree: true, branch: "shop/one" }));
  const thread = rows[0]!.id;
  const made: (string | undefined)[] = [];
  const real = h.sessions.send.bind(h.sessions);
  vi.spyOn(h.sessions, "send").mockImplementation((params) => {
    if (params.session === chief) return real(params);
    made.push(h.data(params.session).worktree?.branch, git("branch", "--list", "shop/one").trim());
    throw new MethodError(errorCode.agentUnavailable, "The agent is signed out.");
  });
  await start(h, id, thread);
  await vi.waitFor(
    async () =>
      expect(await threadOf(h, id, thread)).toMatchObject({
        state: "suggested",
        about: "The agent is signed out.",
      }),
    4000,
  );
  expect(made).toEqual(["shop/one", "+ shop/one"]);
  expect(git("branch", "--list", "shop/one")).toBe("");
  expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  expect(membersOf(h)).toBe(0);
});

test("a suggestion keeps the id of a folder that is named, and its branch when it starts", async () => {
  const { dataDir, folder, git } = gitFolder();
  const h = withFolders({ dataDir }, ["shop", "Shop", folder]);
  const { chief } = await begin(h, { folders: ["p", "shop"] });
  const kept = work("Till", { folder: "shop ", branch: "till", worktree: true });
  const [till] = await suggest(h, chief, kept);
  const starts = () =>
    h.db
      .prepare("SELECT start FROM mission_threads")
      .all()
      .map(({ start }) => JSON.parse(String(start)) as object);
  expect(starts()).toMatchObject([{ folder: "shop", branch: "till", worktree: true }]);
  expect(await refusedSuggestion(h, chief, work("Bad", { folder: "Another" }))).toMatch(
    /^not_found: .*“Shop”, .*, id shop/,
  );
  await suggest(h, chief, { ...work("Till"), thread: till!.id, folder: "Shop" });
  expect(starts()).toMatchObject([{ folder: "shop", branch: "till", worktree: true }]);
  const { session } = await h.result<{ session: { id: string } }>(
    "mission_start_session",
    { part: till!.id, folder: "SHOP" },
    chief,
  );
  expect(h.data(session.id)).toMatchObject({ project: "shop", worktree: { branch: "till" } });
  expect(git("branch", "--list", "till")).toContain("till");
});

import { expect, test } from "vite-plus/test";
import { goOnAfterMs } from "../cut-off.ts";
import {
  fail,
  followUp,
  going,
  type Harness,
  lastItem,
  launchPart,
  lines,
  refused,
  settle,
  setup,
  start,
  turns,
  write,
} from "./test-missions.ts";

const told = (h: Harness, chief: string) => turns(h, chief).at(-1)!;
const refusedStart = (h: Harness, chief: string, title: string, more: object = {}) =>
  refused(h, chief, "mission_start_session", { title, text: `Do ${title}`, ...more });
const countOf = (h: Harness, table: "sessions" | "mission_parts") =>
  Number(h.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
const madeBy = (h: Harness, chief: string) => ({
  sessions: countOf(h, "sessions"),
  threads: countOf(h, "mission_parts"),
  lines: lines(h, chief),
});

/** Changes the last message of the person, and sends it again. */
const change = (h: Harness, chief: string, text: string) =>
  write(h, chief, text, { replaces: lastItem(h, chief) });

/** A project where a message started these threads, and the coordinator rests. */
async function startedBy(message: string, ...titles: string[]) {
  const { h, id, chief } = await going();
  await write(h, chief, message);
  const threads = [];
  for (const title of titles) threads.push(await start(h, chief, title));
  await h.end(chief);
  return { h, id, chief, threads };
}

async function resolve(
  h: Harness,
  chief: string,
  { id, session }: { id: string; session: string },
) {
  await h.end(session);
  await h.result("mission_resolve", { threads: [id], resolved: true }, chief);
}

test("a changed message goes on in the resolved thread that it had started", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a blue fern", "Blue fern");
  const [fern] = threads;
  await resolve(h, chief, fern!);
  await change(h, chief, "Start a thread about a red fern");
  expect(told(h, chief)).toContain(`[Blue fern](thread:${fern!.id}), resolved, was started there`);
  expect(told(h, chief)).toContain("the person means this one");

  const before = madeBy(h, chief);
  expect(before.lines).toEqual([]);
  const refusal = await refusedStart(h, chief, "Red fern");
  expect(refusal).toMatch(/^not_allowed: /);
  expect(refusal).toContain(`[Blue fern](thread:${fern!.id})`);
  expect(refusal).toContain("mission_follow_up");
  expect(madeBy(h, chief)).toEqual(before);

  expect(await followUp(h, chief, { thread: fern!.id, text: "Red, not blue" })).toMatchObject({
    session: fern!.session,
    delivery: "started",
  });
  expect(turns(h, fern!.session).at(-1)).toBe("Red, not blue");
  const moss = await start(h, chief, "Moss");
  expect(lines(h, chief)).toEqual([`sent ${fern!.id}`, `started ${moss.id}`]);
});

test("the same start for the second time goes through, and so does any after one refusal", async () => {
  for (const second of ["Letter", "Another letter"]) {
    const { h, chief } = await startedBy("Start a thread about a fern", "Fern");
    await change(h, chief, "Start a thread that writes a letter");
    await refusedStart(h, chief, "Letter");
    const letter = await start(h, chief, second);
    expect(lines(h, chief)).toEqual([`started ${letter.id}`]);
    await start(h, chief, "A third one");
  }
});

test("each of two threads can hold back one start, until one of them is written to", async () => {
  const both = () => startedBy("Two threads: a fern and a moss", "Fern", "Moss");
  const { h, chief, threads } = await both();
  await change(h, chief, "Two threads: a red fern and a red moss");
  for (const title of ["Red fern", "Red moss"]) {
    const refusal = await refusedStart(h, chief, title);
    for (const { id, title: old } of [
      { ...threads[0]!, title: "Fern" },
      { ...threads[1]!, title: "Moss" },
    ])
      expect(refusal).toContain(`[${old}](thread:${id})`);
  }
  await start(h, chief, "Red fern");

  const other = await both();
  await change(other.h, other.chief, "Two threads: a red fern and a letter");
  await followUp(other.h, other.chief, { thread: other.threads[1]!.id, text: "Red" });
  await start(other.h, other.chief, "Letter");
});

test("the refusal names twenty threads and still says what to do", async () => {
  const titles = Array.from({ length: 21 }, (_, i) => `${"A long title ".repeat(12)}${i + 1}`);
  const { h, chief } = await going();
  await write(h, chief, "Many threads");
  for (const title of titles) {
    const { session } = await start(h, chief, title);
    await h.end(session);
  }
  await h.end(chief);
  await change(h, chief, "Many red threads");
  const refusal = await refusedStart(h, chief, "Red");
  expect(refusal.match(/\]\(thread:/g)).toHaveLength(20);
  expect(refusal).toMatch(/call this again in the same way\.$/);
});

test("a thread that works is told the new words during its turn", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a blue fern", "Blue fern");
  const { id: thread, session } = threads[0]!;
  await change(h, chief, "Start a thread about a red fern");
  expect(told(h, chief)).toContain(`[Blue fern](thread:${thread}), working, was started there`);
  await refusedStart(h, chief, "Red fern");
  expect(await followUp(h, chief, { thread, text: "Red", now: true })).toMatchObject({
    delivery: "steered",
  });
  expect(h.agentOf(session).steers).toMatchObject([{ text: "Red" }]);
});

test("beginning the resolved thread anew is held back once", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a blue fern", "Blue fern");
  const [fern] = threads;
  await resolve(h, chief, fern!);
  await change(h, chief, "Start a thread about a red fern");
  const input = { part: fern!.id, text: "Write about a red fern" };
  const before = madeBy(h, chief);
  expect(await refused(h, chief, "mission_start_session", input)).toContain(fern!.id);
  expect(madeBy(h, chief)).toEqual(before);
  expect(await launchPart(h, chief, fern!.id, { text: input.text })).not.toBe(fern!.session);
});

test("a message that is changed twice still goes on in its thread", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a blue fern", "Fern");
  const [fern] = threads;
  await change(h, chief, "Start a thread about a red fern");
  await followUp(h, chief, { thread: fern!.id, text: "Red" });
  await h.end(chief);
  await change(h, chief, "Start a thread about a green fern");
  expect(told(h, chief)).toMatch(new RegExp(`${fern!.id}\\), working, was started .*there`));
  await refusedStart(h, chief, "Green fern");
  await followUp(h, chief, { thread: fern!.id, text: "Green" });
  await start(h, chief, "Moss");
});

test("an ordinary message starts threads at once, also after a turn that ended well", async () => {
  const { h, chief } = await startedBy("Start a thread about a fern", "Fern");
  await write(h, chief, "Start a thread about a moss");
  await start(h, chief, "Moss");
  await h.end(chief);
  await change(h, chief, "How are you?");
  await h.end(chief);
  await write(h, chief, "Start a thread about a moss");
  expect(told(h, chief)).toBe("Start a thread about a moss");
  await start(h, chief, "Red moss");
});

test("a changed message that had started no thread starts one at once", async () => {
  const { h, chief, threads } = await going("Fern");
  await write(h, chief, "How are you?");
  await h.end(chief);
  await change(h, chief, "Start a thread about a moss");
  await start(h, chief, "Moss");
  await h.end(chief);

  await write(h, chief, "The fern is red");
  await followUp(h, chief, { thread: threads[0]!.id, text: "Red" });
  await h.end(chief);
  await change(h, chief, "Start a thread about a letter");
  expect(told(h, chief)).toContain(`${threads[0]!.id}), working, was written to there`);
  await start(h, chief, "Letter");
});

test("what was only suggested holds back no start, and starts with its id", async () => {
  const { h, chief } = await going();
  const suggest = async (title: string) => {
    const threads = [{ title, about: `About ${title}`, text: `Do ${title}` }];
    const result = await h.result<{ threads: { id: string }[] }>(
      "mission_suggest",
      { threads },
      chief,
    );
    await settle();
    return result.threads[0]!.id;
  };
  await write(h, chief, "Suggest something");
  await suggest("Moss");
  await h.end(chief);
  await change(h, chief, "Start a thread about a fern");
  await start(h, chief, "Fern");
  const letter = await suggest("Letter");
  await h.end(chief);
  await change(h, chief, "Start the letter");
  expect(told(h, chief)).toContain(`[Letter](thread:${letter}), suggested, was suggested there`);
  await launchPart(h, chief, letter);
});

test("a thread that still waits in line gets the new words before it begins", async () => {
  const { h, id, chief } = await going();
  await h.ask("missions.update", { id, maxSessions: 1 });
  await write(h, chief, "Two threads: a fern and a moss");
  const fern = await start(h, chief, "Fern");
  const input = { title: "Moss", text: "A green moss" };
  const { thread: moss } = await h.result<{ thread: string }>(
    "mission_start_session",
    input,
    chief,
  );
  await h.end(chief);
  await change(h, chief, "Two threads: a fern and a red moss");
  expect(told(h, chief)).toContain(`[Moss](thread:${moss}), queued, was started there`);
  expect(told(h, chief)).toContain("as its detail with mission_part");
  const again = await refused(h, chief, "mission_start_session", { part: moss });
  expect(again).toContain("as its detail with mission_part");
  await h.result(
    "mission_part",
    { parts: [{ part: moss, title: "Red moss", detail: "A red moss" }] },
    chief,
  );
  await h.end(fern.session);
  await settle();
  const { threads } = await h.ask("missions.threads", { id });
  const begun = threads.find((one) => one.id === moss)!;
  expect(begun).toMatchObject({ title: "Red moss", state: "working" });
  expect(turns(h, begun.session!).at(-1)).toContain("A red moss");
});

test("a step back that was undone holds back no start", async () => {
  const { h, chief } = await startedBy("Start a thread about a fern", "Fern");
  await h.ask("sessions.goBack", { session: chief, item: lastItem(h, chief), keepFiles: true });
  await h.sessions.undoGoBack({ session: chief });
  await write(h, chief, "Start a thread about a moss");
  await start(h, chief, "Moss");
});

test("after a turn that failed the next one is held back anew, unless it wrote to the thread", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a blue fern", "Fern");
  await change(h, chief, "Start a thread about a red fern");
  await refusedStart(h, chief, "Red fern");
  await fail(h, chief);
  await write(h, chief, "Go on");
  await refusedStart(h, chief, "Red fern");
  await followUp(h, chief, { thread: threads[0]!.id, text: "Red" });
  await fail(h, chief);
  await write(h, chief, "Go on, and start one about a moss");
  await start(h, chief, "Moss");
});

test("a thread that the coordinator dropped holds back no start", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a fern", "Fern");
  await h.end(threads[0]!.session);
  await change(h, chief, "Start a thread about a moss");
  const drop = { parts: [{ part: threads[0]!.id, state: "dropped" }] };
  await h.result("mission_part", drop, chief);
  await start(h, chief, "Moss");
});

test("a restart after the step back keeps what goes on", async () => {
  const { h, chief, threads } = await startedBy("Start a thread about a blue fern", "Fern");
  await h.ask("sessions.goBack", { session: chief, item: lastItem(h, chief), keepFiles: true });
  const after = setup({ db: h.db });
  Object.assign(after.agent.adapter, { copies: true });
  await after.wake(goOnAfterMs);
  await after.ask("sessions.send", { session: chief, text: "Start a thread about a red fern" });
  expect(await refusedStart(after, chief, "Red fern")).toContain(`(thread:${threads[0]!.id})`);
  await followUp(after, chief, { thread: threads[0]!.id, text: "Red" });
  await start(after, chief, "Moss");
});

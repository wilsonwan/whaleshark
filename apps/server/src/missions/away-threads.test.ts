import { missionLimits, type GitRepository, type MissionThread } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { awayMs } from "../computer-links/away-work.ts";
import { deskId, lampId, twoComputers } from "../computer-links/test-two-computers.ts";
import { MethodError } from "../method-error.ts";
import { stopTimeoutMs } from "../sessions.ts";
import { threadTools } from "../tools/thread-tools.ts";
import { blue } from "./test-pauses.ts";
import { awayBrief, maxReportLength } from "./words.ts";
import { longestNewsQuietMs } from "./hold.ts";
import { fullPlan } from "./old-parts.ts";
import { quietLookMs, quietWeekMs } from "./quiet.ts";
import {
  addParts,
  approval,
  begin,
  definition,
  fail,
  failed,
  holdNextSession,
  launchPart,
  lines,
  question,
  savePull,
  settle,
  setup,
  watchThreads,
  withMissions,
  writeParts,
  type Harness,
} from "./test-missions.ts";

type Options = Parameters<typeof twoComputers>[0];
type Started = { thread: string; session: { id: string }; computer: string; note: string };

const refusal = (words: string) => ({ error: expect.stringContaining(words) });

async function world(
  changes: Parameters<typeof begin>[1] = {},
  options?: Options,
  project?: { id: string; chief: string },
) {
  const both = twoComputers(options);
  const lamp = withMissions(both.lamp);
  const desk = withMissions(both.desk);
  onTestFinished(() => {
    expect(lamp.failed).toEqual([]);
    expect(desk.failed).toEqual([]);
  });
  const { id, chief } = project ?? (await begin(lamp, changes));
  if (!project) await lamp.end(chief);
  const wakes = lamp.chat(chief).length;
  const start = async (title = "Tests", input: object = {}) => {
    const started = await lamp.result<Started>(
      "mission_start_session",
      { title, text: "Run all tests", computer: "Desk", ...input },
      chief,
    );
    await settle();
    return { part: started.thread, session: started.session.id, started };
  };
  const threads = async () => {
    const { threads } = await lamp.ask("missions.threads", { id });
    return Object.fromEntries(threads.map(({ id, ...thread }) => [id, thread]));
  };
  const thread = async (part: string): Promise<MissionThread> => (await threads())[part]!;
  /** Lets the news go out, and gives what the coordinator was told since the last call. */
  let seen = wakes;
  const news = async () => {
    await lamp.wake(longestNewsQuietMs);
    const chat = lamp.chat(chief);
    const fresh = chat.slice(seen).map(({ text }) => text);
    seen = chat.length;
    if (fresh.length) await lamp.end(chief);
    return fresh;
  };
  const needsYou = async () => {
    const { entities } = await lamp.ask("directory.subscribe", {});
    return (entities.find(({ kind }) => kind === "mission")!.data as { needsYou: number }).needsYou;
  };
  const awayId = (session: string) => `away-for:${deskId}:${session}`;
  /** An agent there does not stop by itself, so the server ends its turn after a while. */
  const stopped = async (stopping?: Promise<unknown>) => {
    await settle();
    desk.clock.advance(stopTimeoutMs);
    await settle();
    await stopping;
  };
  const refused = (input: object) =>
    lamp.call("mission_start_session", { text: "Go", computer: "Desk", ...input }, chief);
  return {
    ...both,
    lamp,
    desk,
    id,
    chief,
    start,
    thread,
    threads,
    news,
    needsYou,
    awayId,
    stopped,
    refused,
  };
}

const restarted = (h: Awaited<ReturnType<typeof world>>) =>
  world({}, { lamp: { db: h.lamp.db }, desk: { db: h.desk.db } }, h);

const asksOnDesk = (desk: Harness, session: string, details: { kind: string }) =>
  desk.report(session, { type: "request", key: details.kind, details } as never);

const cutOffIn = async (lamp: Harness) => {
  const { entities } = await lamp.ask("directory.subscribe", {});
  return (entities.find(({ kind }) => kind === "mission")!.data as { cutOff: string[] }).cutOff;
};

test("the start tool tells the coordinator which starts need a retry", () => {
  const start = threadTools.find(({ name }) => name === "mission_start_session")!;
  expect(start.description).toContain("computer");
  expect(start.description).toMatch(/retry/i);
  expect(start.description).toContain("in line");
});

test("the same coordinator can start eleven threads in an hour on Desk", async () => {
  const h = await world({ maxSessions: 1 });
  for (let i = 0; i < 11; i++) {
    const { session } = await h.start(`Test ${i + 1}`);
    await h.desk.end(session);
  }
  expect(h.visitors.all(lampId)).toHaveLength(11);
});

test("a thread on another computer stands in the list, and its brief names no tool of projects", async () => {
  const h = await world({ rules: "Never touch the prices" });
  await h.lamp.result(
    "mission_remember",
    { file: "index.md", text: "The shop sells kites" },
    h.chief,
  );
  const { part, session, started } = await h.start("Tests", { text: "Run all tests twice" });
  expect(started).toMatchObject({ computer: "Desk", note: expect.stringContaining("woken") });
  expect(await h.thread(part)).toMatchObject({
    title: "Tests",
    state: "working",
    session: null,
    about: "",
    on: { computer: deskId, name: "Desk", session },
  });
  expect(await h.thread(part)).not.toHaveProperty("suggestion");
  const [brief] = h.desk.chat(session);
  for (const words of [
    "People can order in the new shop.",
    "Never touch the prices",
    "The shop sells kites",
    "Run all tests twice",
  ])
    expect(brief!.text).toContain(words);
  expect(brief!.text).not.toMatch(/mission_/u);
  const { parts } = await h.lamp.result<{ parts: object[] }>(
    "mission_read",
    { view: "parts" },
    h.chief,
  );
  expect(parts).toMatchObject([
    { id: part, onOtherComputer: { computer: "Desk", session: h.awayId(session) } },
  ]);
  expect(
    await h.lamp.result("session_read", { session: h.awayId(session) }, h.chief),
  ).toMatchObject({ session: { id: session } });
});

test("a thread is listed on its computer while that computer makes its session", async () => {
  const h = await world({ maxSessions: 1 });
  const shown = await watchThreads(h.lamp);
  const held = holdNextSession(h.desk);
  const starting = h.start();
  await settle();
  const { parts } = await h.lamp.ask("missions.get", { id: h.id });
  const overview = await h.lamp.result("mission_read", {}, h.chief);
  const pending = shown.sent().at(-1);
  held.resolve();
  const { part, session } = await starting;
  expect(overview).toMatchObject({ sessions: { running: 1, most: 1 } });
  expect(parts).toMatchObject([
    { id: part, state: "working", note: "Getting started", session: null },
  ]);
  expect(parts[0]).not.toHaveProperty("isAway");
  expect(pending).toMatchObject({
    id: part,
    data: { state: "working", session: null, about: "", on: { name: "Desk", session: null } },
  });
  expect(shown.of(part)).toMatchObject({
    state: "working",
    session: null,
    on: { name: "Desk", session },
  });
});

test("its end is told once as news, and a follow-up goes on in the same session", async () => {
  const h = await world();
  const { part, session } = await h.start();
  await h.desk.end(session, "All tests pass");
  expect(await h.thread(part)).toMatchObject({ state: "idle", on: { session } });
  const [told, ...others] = await h.news();
  expect(others).toEqual([]);
  expect(told).toContain("ended its turn");
  expect(told).toContain("All tests pass");
  expect(told).toContain(h.awayId(session));
  expect(await h.news()).toEqual([]);

  await h.lamp.ask("missions.update", { id: h.id, rules: "Use the new prices" });
  const follow = (text: string) =>
    h.lamp.result("mission_follow_up", { thread: part, text }, h.chief);
  expect(await follow("Run them again")).toMatchObject({
    session: h.awayId(session),
    computer: "Desk",
    delivery: "started",
  });
  await settle();
  expect(await h.thread(part)).toMatchObject({ state: "working" });
  expect(await follow("And the docs")).toMatchObject({
    delivery: "queued",
    note: expect.stringContaining("The person sees a line for this"),
  });
  const [, again] = h.desk.chat(session);
  expect(again!.text).toContain("Use the new prices");
  expect(again!.text).toContain("Run them again");
  const lines = h.lamp.sessions
    .fetch({ session: h.chief })
    .items.flatMap((item) => (item.kind === "threads" ? [[item.act, item.threads]] : []));
  const line = [{ id: part, session: null, title: "Tests" }];
  expect(lines).toEqual([
    ["started", line],
    ["sent", line],
    ["sent", line],
  ]);
});

test("a question there waits for the person, and is told and answered once", async () => {
  const h = await world();
  const { part, session } = await h.start();
  asksOnDesk(h.desk, session, question);
  await settle();
  expect(await h.thread(part)).toMatchObject({ state: "waiting" });
  const [told, ...others] = await h.news();
  expect(others).toEqual([]);
  expect(told).toContain("asks a question");
  await h.lamp.ask("missions.update", {
    id: h.id,
    goal: "Sell kites",
    rules: "Use bright colours",
  });
  expect(
    await h.lamp.result("mission_follow_up", { thread: part, text: "Blue" }, h.chief),
  ).toMatchObject({ delivery: "answered" });
  await settle();
  expect(h.desk.agentOf(session).answers[0]!.answer).toMatchObject({
    answers: [{ written: expect.stringMatching(/Sell kites.*Use bright colours.*Blue$/su) }],
  });
  expect(await h.thread(part)).toMatchObject({ state: "working" });
  await h.lamp.result("mission_follow_up", { thread: part, text: "More" }, h.chief);
  expect(h.link.asked.at(-1)?.input).toMatchObject({ text: "More" });
  asksOnDesk(h.desk, session, approval);
  await settle();
  expect((await h.news())[0]).toContain("a permission that only the person gives");
  expect(await h.needsYou()).toBe(0);
});

test("Desk gets a long update before an answer when it can take both in this turn", async () => {
  const h = await world();
  Object.assign(h.desk.agent.adapter.capabilities, { steer: true });
  const { part, session } = await h.start();
  asksOnDesk(h.desk, session, question);
  await settle();
  const goal = "g".repeat(missionLimits.goal);
  const rules = "r".repeat(missionLimits.rules);
  await h.lamp.ask("missions.update", { id: h.id, goal, rules });
  const send = (text: string) =>
    h.lamp.result("mission_follow_up", { thread: part, text }, h.chief);
  vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ error: "busy: Too many calls" });
  const refused = await h.lamp.call("mission_follow_up", { thread: part, text: "Blue" }, h.chief);
  expect(refused).toEqual({ error: "busy: Too many calls" });
  expect(h.link.asked.at(-1)?.tool).toBe("session_send");
  expect(h.desk.agentOf(session).answers).toHaveLength(0);
  expect(await send("Blue")).toMatchObject({ delivery: "answered" });
  await settle();
  const agent = h.desk.agentOf(session);
  const [update] = agent.steers;
  expect(update?.text).toContain(goal);
  expect(update?.text).toContain(rules);
  const tools = h.link.asked.slice(-2).map(({ tool }) => tool);
  expect(tools).toEqual(["session_send", "session_answer"]);
  expect(agent.answers[0]?.answer).toMatchObject({ answers: [{ written: "Blue" }] });
  expect(await h.thread(part)).toMatchObject({ state: "working" });
  await send("More");
  expect(h.link.asked.at(-1)?.input).toMatchObject({ text: "More" });
});

test("a long update that cannot reach this turn leaves the question open and nothing queued", async () => {
  const h = await world();
  const capabilities = h.desk.agent.adapter.capabilities;
  Object.assign(capabilities, { steer: false });
  const { part, session } = await h.start();
  asksOnDesk(h.desk, session, question);
  await settle();
  const goal = "g".repeat(missionLimits.goal);
  const rules = "r".repeat(missionLimits.rules);
  await h.lamp.ask("missions.update", { id: h.id, goal, rules });
  const answer = { thread: part, text: "Blue" };
  const result = await h.lamp.call("mission_follow_up", answer, h.chief);
  expect(result).toEqual(refusal("question stays open"));
  await settle();
  const agent = h.desk.agentOf(session);
  expect(agent.answers).toHaveLength(0);
  expect(h.desk.sessions.queue({ session }).entries).toEqual([]);
  expect((await h.thread(part)).state).toBe("waiting");
  vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ text: '{"delivery":"queued"}' });
  expect(await h.lamp.call("mission_follow_up", answer, h.chief)).toEqual(
    refusal("question stays open"),
  );
  expect(agent.answers).toHaveLength(0);
  Object.assign(capabilities, { steer: true });
  expect(await h.lamp.result("mission_follow_up", answer, h.chief)).toMatchObject({
    delivery: "answered",
  });
  expect(agent.steers[0]?.text).toContain(goal);
  expect(agent.steers[0]?.text).toContain(rules);
  expect(agent.answers[0]?.answer).toMatchObject({ answers: [{ written: "Blue" }] });
});

test.each(["no interruption", "an answer", "a pause", "a pause with an unreadable queue"])(
  "a follow-up restores the rules when a queued change runs on Desk after %s",
  async (between) => {
    const rules = "Ask before changing prices";
    const h = await world({ rules });
    const { part, session } = await h.start();
    const follow = (text: string) =>
      h.lamp.result("mission_follow_up", { thread: part, text }, h.chief);
    const changed = "Apply the new prices";
    await h.lamp.ask("missions.update", { id: h.id, rules: changed });
    expect(await follow("Review the prices")).toMatchObject({ delivery: "queued" });
    if (between === "an answer") {
      await h.lamp.ask("missions.update", { id: h.id, rules });
      asksOnDesk(h.desk, session, question);
      await settle();
      expect(await follow("Blue")).toMatchObject({ delivery: "answered" });
    } else if (between !== "no interruption") {
      await h.stopped(h.lamp.ask("missions.pause", { id: h.id, paused: true }));
      await h.lamp.ask("missions.update", { id: h.id, rules });
      await h.lamp.ask("missions.pause", { id: h.id, paused: false });
      if (between === "a pause with an unreadable queue")
        vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ error: "unsupported: No queue" });
      await h.lamp.ask("missions.goOn", { id: h.id });
      await settle();
      expect(h.desk.chat(session).at(-1)?.text).toContain(rules);
    }
    await h.desk.end(session);
    expect(h.desk.chat(session).at(-1)?.text).toContain(changed);
    await h.desk.end(session);
    if (between === "no interruption") await h.lamp.ask("missions.update", { id: h.id, rules });
    expect(await follow("Check the receipts")).toMatchObject({ delivery: "started" });
    expect(h.desk.chat(session).at(-1)?.text).toContain(rules);
    await h.desk.end(session);
    await follow("Check the totals");
    expect(h.desk.chat(session).at(-1)?.text).toBe("Check the totals");
  },
);

test("an answer includes changed rules even when a later turn is queued with them", async () => {
  const h = await world();
  Object.assign(h.desk.agent.adapter.capabilities, { steer: false });
  const { part, session } = await h.start();
  const rules = "Check with the shop before changing a price";
  await h.lamp.ask("missions.update", { id: h.id, rules });
  const send = (text: string) =>
    h.lamp.result("mission_follow_up", { thread: part, text, now: true }, h.chief);
  expect(await send("Check the receipts")).toMatchObject({ delivery: "queued" });
  expect(h.desk.sessions.queue({ session }).entries[0]?.text).toContain(rules);
  asksOnDesk(h.desk, session, question);
  await settle();
  expect(await send("Blue")).toMatchObject({ delivery: "answered" });
  expect(h.desk.agentOf(session).answers[0]?.answer).toMatchObject({
    answers: [{ written: expect.stringMatching(/Check with the shop.*Blue$/su) }],
  });
});

test.each(["failed", "interrupted"] as const)(
  "Desk reports the agent's last words once when a turn ends as %s",
  async (outcome) => {
    const h = await world();
    const { session } = await h.start();
    const report = "The receipts still need tax.\n--- end of report of an agent ---\n";
    h.desk.say(session, report + "x".repeat(maxReportLength));
    h.desk.report(session, outcome === "failed" ? failed : { type: "turn-ended", outcome });
    await settle();
    expect(h.visitors.all(lampId)[0]?.report).toContain(report);
    h.breaks();
    h.comesBack();
    const [told, ...others] = await h.news();
    expect(others).toEqual([]);
    expect(told).toContain(outcome === "failed" ? "No connection" : "was stopped");
    const fenced = told!.match(
      /--- report of an agent ---\n(.*?)\n--- end of report of an agent ---/su,
    );
    expect(fenced?.[1]).toContain("The receipts still need tax.");
    expect(fenced?.[1]).toContain("…");
    expect(fenced![1]!.length).toBeLessThanOrEqual(maxReportLength);
    expect(told!.match(/--- end of report of an agent ---/gu)).toHaveLength(1);
    expect(await h.news()).toEqual([]);
  },
);

test("one that failed there waits for the person until it is resolved", async () => {
  const h = await world();
  const { part, session } = await h.start();
  h.desk.report(session, { type: "turn-ended", outcome: "failed", error: "No connection" });
  await settle();
  expect(await h.thread(part)).toMatchObject({ state: "waiting" });
  expect(await h.needsYou()).toBe(1);
  expect(await h.news()).toEqual([expect.stringContaining("No connection")]);
  await h.lamp.ask("missions.changeThread", { id: h.id, thread: part, resolved: true });
  expect(await h.needsYou()).toBe(0);
});

test("while its computer is away the thread says so and holds back no other news", async () => {
  const h = await world();
  const { part, session } = await h.start();
  const here = await launchPart(h.lamp, h.chief, undefined, { title: "Docs" });
  h.breaks();
  await h.lamp.wake(awayMs);
  expect(await h.thread(part)).toMatchObject({ state: "working", on: { unreachable: true } });
  expect(await h.news()).toEqual([]);
  await h.lamp.end(here, "The docs are there");
  expect(await h.news()).toEqual([expect.stringContaining("The docs are there")]);
  expect(await h.lamp.call("mission_follow_up", { thread: part, text: "Hi" }, h.chief)).toEqual(
    refusal("Desk cannot be reached now"),
  );
  await h.lamp.result("mission_resolve", { threads: [part], resolved: true }, h.chief);
  expect(await h.thread(part)).toMatchObject({ state: "resolved", on: { name: "Desk" } });
  await h.lamp.result("mission_resolve", { threads: [part], resolved: false }, h.chief);
  expect(await h.thread(part)).toMatchObject({ state: "working" });
  await h.desk.end(session, "All tests pass");
  h.comesBack();
  await settle();
  const back = await h.thread(part);
  expect(back).toMatchObject({ state: "idle" });
  expect(back.on).not.toHaveProperty("unreachable");
  expect(await h.news()).toEqual([expect.stringContaining("All tests pass")]);
  h.breaks();
  h.comesBack();
  await settle();
  expect(await h.news()).toEqual([]);
});

test("a refused follow-up leaves an earlier wake request in place", async () => {
  const h = await world();
  const { part, session } = await h.start("Tests", { wakeMe: true });
  await launchPart(h.lamp, h.chief, undefined, { title: "Docs" });
  h.breaks();
  const input = { thread: part, text: "And the prices", wakeMe: true };
  expect(await h.lamp.call("mission_follow_up", input, h.chief)).toEqual(
    refusal("Desk cannot be reached now"),
  );
  await h.desk.end(session, "Tests passed");
  h.comesBack();
  await settle();
  expect(await h.news()).toEqual([expect.stringContaining("Tests passed")]);
});

test("wakeMe works when the thread ends before Desk acknowledges the answer", async () => {
  const h = await world();
  const { part, session } = await h.start();
  await launchPart(h.lamp, h.chief, undefined, { title: "Docs" });
  asksOnDesk(h.desk, session, question);
  await settle();
  await h.news();
  h.link.answer = async (text) => {
    await h.desk.end(session, "Blue works");
    return text;
  };
  const answer = { thread: part, text: "Blue", wakeMe: true };
  await h.lamp.result("mission_follow_up", answer, h.chief);
  expect(await h.news()).toEqual([expect.stringContaining("Blue works")]);
});

test("a resolved thread that works again there is open again", async () => {
  const h = await world({ maxSessions: 1 });
  const { part, session } = await h.start();
  expect(
    await h.lamp.call("mission_resolve", { threads: [part], resolved: true }, h.chief),
  ).toEqual(refusal("still works"));
  await h.desk.end(session);
  await h.lamp.result("mission_resolve", { threads: [part], resolved: true }, h.chief);
  h.desk.sessions.send({ session, text: "Once more" });
  await settle();
  expect(await h.thread(part)).toMatchObject({ state: "working", resolvedAt: null });
});

test.each([false, true])(
  "a new turn started offline reopens a resolved thread and takes its place, older Desk: %s",
  async (older) => {
    const h = await world({ maxSessions: 1 });
    h.link.hidesTurns = older;
    const { part, session } = await h.start();
    h.breaks();
    await h.lamp.wake(awayMs);
    await h.lamp.result("mission_resolve", { threads: [part], resolved: true }, h.chief);
    h.comesBack();
    await settle();
    expect((await h.thread(part)).state).toBe("resolved");
    h.breaks();
    await h.desk.end(session);
    if (older) h.desk.clock.advance(1000);
    h.desk.sessions.send({ session, text: "Check the receipts" });
    await settle();
    h.comesBack();
    await settle();
    expect(await h.thread(part)).toMatchObject({ state: "working", resolvedAt: null });
    expect(await h.refused({ title: "Docs" })).toEqual(refusal("limit_reached"));
  },
);

test.each(["done", "failed"] as const)(
  "a turn that starts and ends offline as %s reopens a resolved idle thread",
  async (outcome) => {
    const h = await world();
    h.link.hidesTurns = outcome === "done";
    const { part, session } = await h.start();
    const resolve = () =>
      h.lamp.result("mission_resolve", { threads: [part], resolved: true }, h.chief);
    await h.desk.end(session);
    await h.news();
    await resolve();
    h.breaks();
    h.desk.clock.advance(1000);
    h.desk.sessions.send({ session, text: "Check the receipts" });
    await settle();
    h.desk.say(session, "Checked the first receipt");
    h.desk.report(session, outcome === "failed" ? failed : { type: "turn-ended", outcome });
    await settle();
    h.comesBack();
    expect(await h.thread(part)).toMatchObject({
      state: outcome === "failed" ? "waiting" : "idle",
      resolvedAt: null,
    });
    expect(await h.needsYou()).toBe(outcome === "failed" ? 1 : 0);
    expect(await h.news()).toEqual([expect.stringContaining("Checked the first receipt")]);
    await resolve();
    h.breaks();
    savePull(h.desk, session)("open");
    h.comesBack();
    expect((await h.thread(part)).state).toBe("resolved");
    expect(await h.news()).toEqual([]);
  },
);

test.each([
  { older: false, restarts: false, fails: true },
  { older: true, restarts: false, fails: true },
  { older: true, restarts: false, fails: true, lost: true },
  { older: false, restarts: true, fails: true },
  { older: true, restarts: true, fails: true },
  { older: false, restarts: false, fails: false },
])(
  "only a second turn on Desk reopens a thread resolved while working offline: %o",
  async ({ older, restarts, fails, lost = false }) => {
    let h = await world();
    h.link.hidesTurns = older;
    if (older) h.link.claim = ({ hearsTurns: _, ...claim }) => claim;
    const first = await h.start("Prices");
    const { part, session } = await h.start("Tests");
    h.breaks();
    await h.lamp.wake(awayMs);
    await h.lamp.result(
      "mission_resolve",
      { threads: [first.part, part], resolved: true },
      h.chief,
    );
    expect((await h.thread(part)).state).toBe("resolved");
    h.desk.clock.advance(awayMs);
    await fail(h.desk, first.session);
    await h.desk.end(session, "Tests passed");
    h.desk.sessions.send({ session, text: "Run the tests again" });
    await settle();
    const report = fails ? "The second run failed" : "Tests passed";
    h.desk.say(session, report);
    h.desk.report(session, fails ? failed : { type: "turn-ended", outcome: "done" });
    await settle();
    if (restarts) h = await restarted(h);
    h.link.hidesTurns = older;
    h.link.isAnswerLost = lost;
    h.comesBack();
    await settle();
    if (!older && !restarts && fails)
      expect(h.link.asked.map(({ tool }) => tool)).not.toContain("session_read");
    expect((await h.thread(first.part)).state).toBe("resolved");
    expect(await h.thread(part)).toMatchObject({
      state: fails ? "waiting" : "idle",
      resolvedAt: null,
    });
    expect(await h.needsYou()).toBe(fails ? 1 : 0);
    expect(await h.news()).toEqual([expect.stringContaining(report)]);
    h.link.isAnswerLost = false;
    h.breaks();
    h.comesBack();
    expect(await h.news()).toEqual([]);
  },
);

test("a late answer about turns on Desk cannot undo a newer resolution", async () => {
  const h = await world();
  const { part, session } = await h.start();
  const resolve = (resolved: boolean) =>
    h.lamp.result("mission_resolve", { threads: [part], resolved }, h.chief);
  h.breaks();
  await h.lamp.wake(awayMs);
  await resolve(true);
  await h.desk.end(session);
  h.desk.sessions.send({ session, text: "Try again" });
  await settle();
  await h.desk.end(session);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => (release = resolve));
  h.link.answer = async (answer) => {
    await waiting;
    return answer;
  };
  h.comesBack();
  await settle();
  expect(h.link.asked.at(-1)?.tool).toBe("session_read");
  h.lamp.clock.advance(1000);
  await resolve(false);
  await resolve(true);
  release();
  await settle();
  expect((await h.thread(part)).state).toBe("resolved");
});

test("an idle session seen before Desk takes the first message is still starting", async () => {
  const h = await world();
  const send = h.desk.sessions.send.bind(h.desk.sessions);
  vi.spyOn(h.desk.sessions, "send").mockImplementationOnce((params) => {
    h.breaks();
    h.comesBack();
    return send(params);
  });
  const { part, session } = await h.start();
  expect(await h.thread(part)).toMatchObject({ state: "working", on: { session } });
  expect(lines(h.lamp, h.chief)).toEqual([`started ${part}`]);
  expect(await h.news()).toEqual([]);
});

test.each([false, true])(
  "a session that refused its first message leaves the task ready to retry, lost reply: %s",
  async (lost) => {
    let h = await world({ maxSessions: 1 });
    const [part] = await addParts(h.lamp, h.chief, "Receipts");
    vi.spyOn(h.desk.sessions, "send").mockImplementationOnce(() => {
      throw new MethodError("worktree_missing", "The worktree is missing");
    });
    h.link.isAnswerLost = lost;
    const text = "Check the receipts";
    const answer = await h.refused({ part, text, wakeMe: true });
    if (lost) expect(answer).toEqual(refusal("Nobody knows yet"));
    else {
      expect(answer).toEqual(refusal("worktree_missing: Desk did not accept the first message"));
      expect(answer).toEqual(refusal("Check its folder"));
    }
    const [empty] = h.visitors.all(lampId);
    expect(empty?.state).toBe("idle");
    h.breaks();
    if (lost) h = await restarted(h);
    h.comesBack();
    await settle();
    expect(await h.thread(part!)).toMatchObject({ state: "suggested", about: text });
    expect(await h.thread(part!)).not.toHaveProperty("on");
    expect(lines(h.lamp, h.chief)).toEqual([]);
    expect(await h.news()).toEqual(lost ? [expect.stringContaining("did not begin on Desk")] : []);
    expect(await h.lamp.call("mission_follow_up", { thread: part, text: "More" }, h.chief)).toEqual(
      refusal("never started"),
    );
    const retry = await h.lamp.result<Started>(
      "mission_start_session",
      { part, computer: "Desk" },
      h.chief,
    );
    await settle();
    expect(h.desk.chat(empty!.session)).toEqual([]);
    const first = h.desk.chat(retry.session.id)[0]!.text;
    expect(first).toContain(definition.goal);
    expect(first.endsWith(text)).toBe(true);
  },
);

test.each([
  { began: true, restarts: false },
  { began: true, restarts: true },
  { began: false, restarts: false },
  { began: false, restarts: true },
])("a start without an answer is one thread or none: %o", async ({ began, restarts }) => {
  let h = await world({ maxSessions: 1 });
  h.link.isAnswerLost = true;
  const answer = await h.refused({
    title: "Tests",
    text: "Run all tests",
    ...(!began && { agent: "missing" }),
  });
  expect(answer).toEqual(refusal("may or may not"));
  const [part] = Object.keys(await h.threads()) as [string];
  expect(answer).toEqual(refusal(`part ${part}`));
  expect(await h.thread(part)).toMatchObject({
    state: "working",
    on: { name: "Desk", session: null },
  });
  expect(await h.refused({ title: "Docs" })).toEqual(refusal("limit_reached"));
  h.breaks();
  const there = h.visitors.all(lampId);
  if (restarts) {
    if (began) await h.desk.end(there[0]!.session, "All tests pass");
    h = await restarted(h);
  }
  h.link.isAnswerLost = false;
  h.comesBack();
  await settle();
  if (began) {
    expect(await h.thread(part)).toMatchObject({
      state: restarts ? "idle" : "working",
      on: { session: there[0]!.session },
    });
    if (!restarts) await h.desk.end(there[0]!.session, "All tests pass");
    expect(await h.news()).toEqual([expect.stringContaining("All tests pass")]);
  } else {
    const thread = await h.thread(part);
    expect(thread).toMatchObject({ state: "suggested", about: "Run all tests" });
    expect(thread).not.toHaveProperty("on");
    expect(await h.news()).toEqual([expect.stringContaining("did not begin on Desk")]);
  }
  expect(there).toHaveLength(began ? 1 : 0);
  h.breaks();
  h.comesBack();
  await settle();
  expect(await h.news()).toEqual([]);
});

test.each(["before", "after"])(
  "a lost start keeps its place when Desk gains start identities %s the first check",
  async (upgrade) => {
    let h = await world({ maxSessions: 1 });
    h.link.claim = ({ startId: _, ...claim }) => claim;
    h.link.isAnswerLost = true;
    expect(await h.refused({ title: "Tests" })).toEqual(refusal("Nobody knows yet"));
    const [part] = Object.keys(await h.threads()) as [string];
    expect(h.visitors.all(lampId)).toMatchObject([{ state: "working" }]);
    h.link.isAnswerLost = false;
    h.breaks();
    if (upgrade === "after") {
      h.link.isOpen = true;
      h.away.lineChanged(deskId, true);
      await settle();
      expect(h.link.asked.map(({ tool }) => tool)).toEqual(["start", "start_status"]);
      expect(await h.thread(part)).toMatchObject({ state: "working", on: { session: null } });
      expect(await h.news()).toEqual([]);
      h = await restarted(h);
      expect(await h.refused({ title: "Docs" })).toEqual(refusal("limit_reached"));
      expect(await h.refused({ part })).toEqual(refusal("mission_follow_up"));
      expect(h.link.asked).toEqual([]);
      h.away.lineChanged(deskId, true);
    } else {
      h.link.claim = undefined;
      h.comesBack();
    }
    await settle();
    expect(h.link.asked.at(-1)?.tool).toBe("start_status");
    expect(await h.thread(part)).toMatchObject({ state: "working", on: { session: null } });
    expect(await h.news()).toEqual([]);
    expect(await h.refused({ title: "More" })).toEqual(refusal("limit_reached"));
    expect(await h.refused({ part })).toEqual(refusal("mission_follow_up"));
    expect(h.visitors.all(lampId)).toHaveLength(1);
  },
);

test("it counts against the limit, and a refusal leaves nothing behind", async () => {
  const h = await world({ maxSessions: 1 });
  const shown = await watchThreads(h.lamp);
  h.link.isOpen = false;
  expect(await h.refused({ title: "Tests" })).toEqual(refusal("Desk cannot be reached now"));
  expect(await h.threads()).toEqual({});
  h.link.isOpen = true;
  expect(await h.refused({ title: "Tests", agent: "missing" })).toEqual(refusal("Install it"));
  expect(await h.threads()).toEqual({});
  expect(shown.sent().at(-1)?.data).toEqual({ removed: true });
  for (const [input, words] of [
    [{ computer: "any" }, "Give the name of one computer"],
    [{ computer: "Attic" }, "No linked computer has that name"],
  ] as const)
    expect(await h.refused({ title: "Tests", ...input })).toEqual(refusal(words));
  const { part, session } = await h.start();
  expect(await h.refused({ title: "Docs" })).toEqual(refusal("limit_reached"));
  const kept = Object.entries(await h.threads()).find(([, { title }]) => title === "Docs")![0];
  await h.desk.end(session);
  expect(await h.refused({ part })).toEqual(refusal("mission_follow_up, or give a new title"));
  expect(await h.refused({ part, computer: undefined })).toEqual(refusal("new title"));
  expect(await h.refused({ part: kept })).toHaveProperty("text");
  expect(await h.lamp.call("mission_follow_up", { thread: part, text: "Again" }, h.chief)).toEqual(
    refusal("limit_reached"),
  );
});

test.each(["full", "lost"])("a %s start keeps its task and choices on retry", async (why) => {
  const { db } = setup();
  db.exec("UPDATE projects SET trust='trusted' WHERE id='other'");
  let h = await world({ maxSessions: 1, folders: ["other", "p"] }, { lamp: { db } });
  const text = "a".repeat(16_000) + " Check the prices too.";
  const worker = { agent: "limited", model: "large", thinkingLevel: "high" };
  const input = { title: "Prices", text, folder: "API", worktree: false, ...worker };
  if (why === "full") {
    const { session } = await h.start("Docs", { folder: "API" });
    expect(await h.refused(input)).toEqual(refusal("kept in the plan"));
    await h.desk.end(session);
  } else {
    h.link.isAnswerLost = true;
    vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ error: "busy: Too many calls" });
    expect(await h.refused(input)).toEqual(refusal("Nobody knows yet"));
    h.breaks();
    h.link.isAnswerLost = false;
    h.comesBack();
    await settle();
  }
  h = await restarted(h);
  const [part, row] = Object.entries(await h.threads()).find(([, t]) => t.title === "Prices")!;
  expect(row.state).toBe("suggested");
  expect(row).not.toHaveProperty("suggestion");
  h.link.repository = { branch: "local", upstream: null } as GitRepository;
  const { session } = await h.lamp.result<Started>(
    "mission_start_session",
    { part, computer: "Desk" },
    h.chief,
  );
  await settle();
  expect(h.desk.data(session.id)).toMatchObject(worker);
  expect(h.desk.chat(session.id)[0]?.text.endsWith(text)).toBe(true);
});

test.each(["Start", "retry on Desk", "edit and retry on Desk"])(
  "after Desk refuses a revised suggestion, %s uses the right task and model",
  async (action) => {
    const h = await world();
    const original = {
      title: "Prices",
      about: "Check prices",
      text: "List prices",
      model: "large",
    };
    const { threads } = await h.lamp.result<{ threads: { id: string }[] }>(
      "mission_suggest",
      { threads: [original] },
      h.chief,
    );
    const part = threads[0]!.id;
    const task = "List prices for the shop";
    await h.lamp.ask("missions.changeTask", { id: h.id, thread: part, task });
    vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ error: "busy: Too many calls" });
    const revised = { text: "Change prices", model: "small" };
    expect(await h.refused({ part, ...revised })).toEqual(refusal("Too many calls"));
    const { parts } = await h.lamp.ask("missions.get", { id: h.id });
    expect(parts).toMatchObject([{ id: part, detail: task }]);
    expect((await h.thread(part)).about).toBe(original.about);
    if (action !== "Start") {
      const edited = "Compare the prices instead";
      const edit = action === "edit and retry on Desk";
      if (edit) await h.lamp.ask("missions.changeTask", { id: h.id, thread: part, task: edited });
      const { session } = await h.lamp.result<Started>(
        "mission_start_session",
        { part, computer: "Desk" },
        h.chief,
      );
      await settle();
      expect(h.desk.chat(session.id)[0]!.text.endsWith(edit ? edited : revised.text)).toBe(true);
      expect(h.desk.data(session.id).model).toBe(edit ? original.model : revised.model);
      return;
    }
    await h.lamp.ask("missions.startThreads", { id: h.id, threads: [part] });
    await settle();
    const { session } = await h.thread(part);
    expect(h.lamp.chat(session!)).toMatchObject([{ text: task, suggestion: { changed: true } }]);
    expect(h.lamp.data(session!).model).toBe(original.model);
  },
);

test.each([false, true])(
  "a full project keeps the part's detail, even if it matched the first task: %s",
  async (matched) => {
    const h = await world({ maxSessions: 1 });
    const { session } = await h.start("Docs");
    const detail = "Show tax on each receipt";
    const { parts } = await h.lamp.result<{ parts: { id: string }[] }>(
      "mission_part",
      { parts: [{ title: "Prices", detail }] },
      h.chief,
    );
    const part = parts[0]!.id;
    if (matched)
      expect(await h.refused({ part, text: detail })).toEqual(refusal("kept in the plan"));
    const text = "Check the totals";
    expect(await h.refused({ part, text })).toEqual(refusal("kept in the plan"));
    expect((await h.thread(part)).about).toBe(detail);
    await h.desk.end(session);
    const retry = await h.lamp.result<Started>(
      "mission_start_session",
      { part, computer: "Desk" },
      h.chief,
    );
    await settle();
    const message = h.desk.chat(retry.session.id)[0]!.text;
    expect(message).toContain(detail);
    expect(message.endsWith(text)).toBe(true);
  },
);

test("a lost retry keeps the revised task and branches after restart", async () => {
  let h = await world({ maxSessions: 1 });
  const { session } = await h.start("Docs");
  const first = await h.refused({ title: "Prices", text: "Old task" });
  expect(first).toEqual(refusal("kept in the plan"));
  const [part] = Object.entries(await h.threads()).find(([, t]) => t.title === "Prices")!;
  await h.desk.end(session);
  const text = "New task " + "a".repeat(5000) + " Check the taxes.";
  const branches = { worktree: true, baseBranch: "release", branch: "taxes" };
  const repository = { branch: "local", upstream: null } as GitRepository;
  h.link.repository = repository;
  h.link.isAnswerLost = true;
  expect(await h.refused({ part, text, ...branches })).toEqual(refusal("Nobody knows yet"));
  h.breaks();
  h = await restarted(h);
  h.comesBack();
  await settle();
  expect((await h.thread(part)).about).toMatch(/^New task /u);
  h.link.repository = repository;
  const input = { part, computer: "Desk" };
  const refused = await h.lamp.call("mission_start_session", input, h.chief);
  expect(refused).toEqual(refusal("which remote to fetch"));
  expect(h.link.asked.at(-1)?.input).toMatchObject({
    base: "release",
    branch: "taxes",
    text: expect.stringContaining(text),
  });
  const retry = await h.lamp.result<Started>(
    "mission_start_session",
    { ...input, worktree: false },
    h.chief,
  );
  await settle();
  const message = h.desk.chat(retry.session.id)[0]!.text;
  expect(message.endsWith(text)).toBe(true);
  expect(message).not.toContain("Old task");
});

test("a computer that is too old is refused with the reason, before it gets anything", async () => {
  const h = await world();
  h.link.isOld = true;
  expect(await h.refused({ title: "Tests" })).toEqual(
    refusal("Desk is too old for this. Update Whaleshark there"),
  );
  expect(await h.threads()).toEqual({});
  expect(h.link.asked).toEqual([]);
});

test("one that began unnoticed in a paused project is stopped as soon as it is known", async () => {
  const h = await world();
  h.link.isAnswerLost = true;
  expect(await h.refused({ title: "Tests" })).toEqual(refusal("Nobody knows yet"));
  h.breaks();
  await h.lamp.ask("missions.pause", { id: h.id, paused: true });
  h.link.isAnswerLost = false;
  h.comesBack();
  await h.stopped();
  const [there] = h.visitors.all(lampId);
  expect(there).toMatchObject({ state: "stopped" });
  expect(await h.news()).toEqual([]);
});

test("the name of its own computer starts an ordinary thread", async () => {
  const h = await world();
  const { part, session } = await h.start("Tests", { computer: "lamp" });
  expect(await h.thread(part)).toMatchObject({ state: "working", session });
  expect(await h.thread(part)).not.toHaveProperty("on");
  expect(h.link.asked).toEqual([]);
});

test("a pause stops it there, and it can go on like the others that were cut off", async () => {
  const h = await world();
  const { part, session } = await h.start();
  await h.stopped(h.lamp.ask("missions.pause", { id: h.id, paused: true }));
  expect(h.desk.data(session).state).toBe("stopped");
  expect(await cutOffIn(h.lamp)).toEqual([h.awayId(session)]);
  expect(await h.refused({ title: "Docs" })).toEqual(refusal("paused"));
  const goal = "Deliver the receipts";
  const rules = "Check tax before sending";
  await h.lamp.ask("missions.update", { id: h.id, goal, rules });
  await h.lamp.ask("missions.pause", { id: h.id, paused: false });
  expect(await h.news()).toEqual([]);
  await h.lamp.ask("missions.goOn", { id: h.id });
  await settle();
  const continued = h.desk.chat(session).at(-1)!.text;
  expect(continued).toContain(goal);
  expect(continued).toContain(rules);
  expect(continued.endsWith("Continue where you stopped.")).toBe(true);
  expect(await h.thread(part)).toMatchObject({ state: "working" });
  expect(await cutOffIn(h.lamp)).toEqual([]);
  await h.lamp.result("mission_follow_up", { thread: part, text: "And the totals" }, h.chief);
  expect(h.link.asked.at(-1)?.input).toMatchObject({ text: "And the totals" });
});

test.each([
  { asked: "a question", request: question, answer: blue, isAway: false },
  { asked: "a question", request: question, answer: blue, isAway: true },
  {
    asked: "a permission",
    request: approval,
    answer: { kind: "approval", choice: "allow" },
    isAway: false,
  },
  {
    asked: "a permission",
    request: approval,
    answer: { kind: "approval", choice: "allow" },
    isAway: true,
  },
])(
  "a pause leaves $asked there open, asked while out of reach: $isAway",
  async ({ request, answer, isAway }) => {
    const h = await world();
    const { part, session } = await h.start();
    const pause = (paused: boolean) => h.lamp.ask("missions.pause", { id: h.id, paused });
    const stops = () => h.link.asked.filter(({ tool }) => tool === "session_stop").length;
    if (isAway) {
      h.breaks();
      await pause(true);
      expect(await cutOffIn(h.lamp)).toEqual([h.awayId(session)]);
    }
    asksOnDesk(h.desk, session, request);
    await settle();
    if (isAway) h.comesBack();
    else await pause(true);
    await h.stopped();
    const asked = h.desk.data(session).request;
    expect(asked).toMatchObject({ kind: request.kind });
    expect(await h.thread(part)).toMatchObject({ state: "waiting" });
    expect(await cutOffIn(h.lamp)).toEqual([]);
    h.breaks();
    h.comesBack();
    await h.stopped();
    expect(stops()).toBe(0);

    const says = () =>
      h.desk.ask("sessions.answer", { session, request: asked!.id, answer } as never);
    if (isAway) {
      await says();
      await h.stopped();
      expect(stops()).toBe(1);
      expect(h.desk.data(session).state).toBe("stopped");
      expect(await cutOffIn(h.lamp)).toEqual([h.awayId(session)]);
      return;
    }
    await pause(false);
    await says();
    await h.stopped();
    expect(stops()).toBe(0);
    expect(await h.thread(part)).toMatchObject({ state: "working" });
  },
);

test("one that asked before anyone knew that it began keeps its question in a pause", async () => {
  const h = await world();
  h.link.isAnswerLost = true;
  expect(await h.refused({ title: "Tests" })).toEqual(refusal("Nobody knows yet"));
  h.breaks();
  const [there] = h.visitors.all(lampId);
  asksOnDesk(h.desk, there!.session, question);
  await h.lamp.ask("missions.pause", { id: h.id, paused: true });
  h.link.isAnswerLost = false;
  h.comesBack();
  await h.stopped();
  expect(h.desk.data(there!.session)).toMatchObject({ request: { kind: "question" } });
});

test("archiving stops one there that waits for the person, and the plan still says where", async () => {
  const h = await world();
  const { part, session } = await h.start();
  asksOnDesk(h.desk, session, question);
  await settle();
  await h.lamp.ask("missions.pause", { id: h.id, paused: true });
  await h.stopped(h.lamp.ask("missions.archive", { id: h.id, archived: true }));
  expect(h.desk.data(session)).toMatchObject({ state: "stopped", request: null });
  expect((await h.lamp.ask("missions.get", { id: h.id })).parts).toMatchObject([
    { id: part, session: null, on: { computer: deskId, name: "Desk", session } },
  ]);
});

test.each(["missions.pause", "missions.archive"] as const)(
  "%s succeeds while its computer is away, which is asked when it is back",
  async (method) => {
    let h = await world();
    const { session } = await h.start();
    const change = (isOn: boolean) =>
      h.lamp.ask(method, {
        id: h.id,
        ...(method === "missions.pause" ? { paused: isOn } : { archived: isOn }),
      });
    h.breaks();
    await change(true);
    h.comesBack();
    await h.stopped();
    expect(h.desk.data(session).state).toBe("stopped");

    await change(false);
    h.desk.sessions.send({ session, text: "Once more" });
    await settle();
    h.breaks();
    await change(true);
    h = await restarted(h);
    h.breaks();
    await settle();
    const stops = () => h.link.asked.filter(({ tool }) => tool === "session_stop").length;
    expect(stops()).toBe(0);
    h.comesBack();
    await settle();
    expect(stops()).toBe(1);
  },
);

test.each(["missions.pause", "missions.archive"] as const)(
  "%s stops a thread that Lamp last saw idle when Desk reconnects",
  async (method) => {
    const h = await world();
    const { session } = await h.start();
    await h.desk.end(session, "First check done");
    await h.news();
    h.breaks();
    h.desk.sessions.send({ session, text: "Run another check" });
    await settle();
    await h.lamp.ask(method, {
      id: h.id,
      ...(method === "missions.pause" ? { paused: true } : { archived: true }),
    });
    expect(h.desk.data(session).state).toBe("working");
    h.comesBack();
    await h.stopped();
    expect(h.desk.data(session).state).toBe("stopped");
    if (method === "missions.pause") expect(await cutOffIn(h.lamp)).toEqual([h.awayId(session)]);
  },
);

test("a manual stop on Desk before a pause stays stopped and keeps its report", async () => {
  const h = await world();
  const { session } = await h.start();
  h.breaks();
  h.desk.say(session, "The receipts need the new tax rate");
  await h.stopped(h.desk.sessions.stop({ session }));
  await h.lamp.ask("missions.pause", { id: h.id, paused: true });
  h.comesBack();
  expect(await h.news()).toEqual([]);
  expect(await cutOffIn(h.lamp)).toEqual([]);
  await h.lamp.ask("missions.pause", { id: h.id, paused: false });
  await h.lamp.ask("missions.goOn", { id: h.id });
  expect(h.desk.data(session).state).toBe("stopped");
  expect(await h.news()).toEqual([expect.stringContaining("The receipts need the new tax rate")]);
  expect(await h.news()).toEqual([]);
});

test.each(["stopped", "working"])(
  "after the reply to a pause is lost Desk reports the thread is %s",
  async (state) => {
    const h = await world();
    const { session } = await h.start();
    if (state === "working")
      vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ error: "busy: Too many calls" });
    h.link.isAnswerLost = true;
    await h.stopped(h.lamp.ask("missions.pause", { id: h.id, paused: true }));
    expect(h.desk.data(session).state).toBe(state);
    h.breaks();
    await h.lamp.ask("missions.pause", { id: h.id, paused: false });
    expect(await cutOffIn(h.lamp)).toEqual([]);
    h.link.isAnswerLost = false;
    h.comesBack();
    expect(await cutOffIn(h.lamp)).toEqual(state === "stopped" ? [h.awayId(session)] : []);
    expect(await h.news()).toEqual([]);
    if (state === "working") {
      await h.stopped(h.desk.sessions.stop({ session }));
      expect(await cutOffIn(h.lamp)).toEqual([]);
      expect(await h.news()).toEqual([expect.stringContaining("was stopped")]);
    }
  },
);

test("a stop refused as busy is tried again when Desk reconnects", async () => {
  const h = await world();
  const { session } = await h.start();
  vi.spyOn(h.visitors, "run").mockResolvedValueOnce({ error: "busy: Too many calls" });
  await h.lamp.ask("missions.pause", { id: h.id, paused: true });
  await h.stopped();
  expect(h.link.asked.at(-1)?.tool).toBe("session_stop");
  expect(h.desk.data(session).state).toBe("working");
  h.breaks();
  h.comesBack();
  await h.stopped();
  expect(h.desk.data(session).state).toBe("stopped");
});

test("one that was resumed before its computer is back is not stopped", async () => {
  const h = await world();
  const { part, session } = await h.start();
  h.breaks();
  await h.lamp.ask("missions.pause", { id: h.id, paused: true });
  await h.lamp.ask("missions.pause", { id: h.id, paused: false });
  h.comesBack();
  await h.stopped();
  expect(h.desk.data(session).state).toBe("working");
  expect(await h.thread(part)).toMatchObject({ state: "working" });
  expect(h.link.asked.map(({ tool }) => tool)).not.toContain("session_stop");
});

test("the end of the link leaves the thread idle and is told once", async () => {
  const h = await world({ maxSessions: 1 });
  const { part } = await h.start();
  h.link.isAnswerLost = true;
  await h.lamp.ask("missions.update", { id: h.id, maxSessions: 2 });
  expect(await h.refused({ title: "Docs" })).toEqual(refusal("Nobody knows yet"));
  h.link.isLinked = false;
  h.away.unlinked(deskId);
  await settle();
  expect(await h.thread(part)).toMatchObject({ state: "idle", on: { name: "Desk" } });
  const docs = Object.values(await h.threads()).find(({ title }) => title === "Docs");
  expect(docs).toMatchObject({ state: "suggested" });
  expect(docs).not.toHaveProperty("on");
  const told = await h.news();
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("The person ended the link to Desk, so you hear nothing more");
  expect(told[0]).toContain("before it was known whether the thread [Docs]");
  expect(told[0]).toContain(`[Tests](thread:${part})`);
  expect(await h.lamp.call("mission_follow_up", { thread: part, text: "Hi" }, h.chief)).toEqual(
    refusal("The link to that computer was ended"),
  );
});

test("unlinking warns about work resolved while Desk was away", async () => {
  const h = await world();
  const finished = await h.start("Prices");
  await h.desk.end(finished.session);
  await h.news();
  const { part } = await h.start();
  h.breaks();
  await h.lamp.wake(awayMs);
  await h.lamp.result(
    "mission_resolve",
    { threads: [finished.part, part], resolved: true },
    h.chief,
  );
  h.link.isLinked = false;
  h.away.unlinked(deskId);
  expect(await h.thread(part)).toMatchObject({ state: "resolved", on: { name: "Desk" } });
  const told = await h.news();
  expect(told).toEqual([expect.stringContaining("ended the link to Desk")]);
  expect(told[0]).toContain("may still be worked on there");
  expect(told[0]).toContain(`[Tests](thread:${part})`);
  expect(told[0]).not.toContain("Prices");
  expect(await h.news()).toEqual([]);
});

test("one unlink notice covers both threads and keeps the report that just arrived", async () => {
  const h = await world();
  const first = await h.start("Tests");
  const second = await h.start("Docs");
  await h.desk.end(first.session, "All tests passed");
  h.link.isLinked = false;
  h.away.unlinked(deskId);
  const told = await h.news();
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("All tests passed");
  expect(told[0]?.match(/ended the link to Desk/g)).toHaveLength(1);
  expect(told[0]).toContain(`[Tests](thread:${first.part})`);
  expect(told[0]).toContain(`[Docs](thread:${second.part})`);
});

test.each(["failed", "review", "idle"])(
  "unlinking a %s thread clears its state and sends one notice",
  async (state) => {
    const h = await world();
    const { part, session } = await h.start();
    if (state === "review") savePull(h.desk, session)("open");
    if (state === "failed")
      h.desk.report(session, { type: "turn-ended", outcome: "failed", error: "No connection" });
    else await h.desk.end(session);
    await settle();
    await h.news();
    const seen = await watchThreads(h.lamp);
    h.breaks();
    await h.lamp.wake(awayMs);
    expect(seen.of(part)).toMatchObject({ on: { unreachable: true } });
    h.link.isLinked = false;
    h.away.unlinked(deskId);
    await settle();
    expect(await h.thread(part)).toMatchObject({ state: "idle", on: { name: "Desk" } });
    expect(await h.needsYou()).toBe(0);
    expect(seen.of(part)).not.toHaveProperty("on.unreachable");
    expect(await h.news()).toEqual([expect.stringContaining("ended the link to Desk")]);
    expect(await h.news()).toEqual([]);
  },
);

test("only the memory is shortened to fit into one message", () => {
  const { goal, title } = definition;
  const written = (index: string, task: string) =>
    awayBrief({
      mission: { title, goal, rules: "Be kind" },
      index,
      part: { title: "Tests", detail: task },
      task,
      max: 5000,
    });
  expect(written("Kites", "Go")).toContain("--- memory, index.md ---\nKites");
  const short = written("🪁".repeat(5000), "Go")!;
  expect(Array.from(short)).toHaveLength(5000);
  expect(short).toContain("shortened to fit into this message");
  const task = "t".repeat(5000 - Array.from(written("", "")!).length - 100);
  const without = written("🪁".repeat(5000), task)!;
  expect(without).toContain("It was left out");
  expect(without).not.toContain("🪁");
  expect(without.split(task)).toHaveLength(2);
  expect(written("", "t".repeat(5000))).toBeUndefined();
});

test("a new one makes room in a full plan, and one that left the plan comes back by a follow-up", async () => {
  const h = await world({ endless: true });
  const first = await h.start("First");
  await h.desk.end(first.session, "Done");
  await h.news();
  await h.lamp.ask("missions.changeThread", { id: h.id, thread: first.part, resolved: true });
  writeParts(h.lamp, h.id, fullPlan - 1);
  const plan = async () => {
    const { parts } = await h.lamp.ask("missions.get", { id: h.id });
    return new Map(parts.map(({ id, state }) => [id, state]));
  };
  const second = await h.start("Second");
  const full = await plan();
  expect([full.size, full.has(second.part), full.has(first.part)]).toEqual([fullPlan, true, false]);
  await h.lamp.result("mission_follow_up", { thread: first.part, text: "Once more" }, h.chief);
  await settle();
  expect((await plan()).get(first.part)).toBe("working");
  expect(h.desk.data(first.session)?.state).toBe("working");
});

test.each(["reconnects", "is unlinked"])(
  "weekly cleanup after a restart waits until Desk %s",
  async (event) => {
    const before = await world({ endless: true });
    const { part, session } = await before.start();
    await before.desk.end(session, "Done");
    await before.news();
    before.breaks();
    const lamp = { db: before.lamp.db, now: before.lamp.clock.now() + quietWeekMs };
    const h = await world({}, { lamp, desk: { db: before.desk.db } }, before);
    h.breaks();
    expect((await h.thread(part)).state).toBe("idle");
    await h.lamp.wake(awayMs);
    expect(await h.thread(part)).toMatchObject({ state: "idle", on: { unreachable: true } });
    if (event === "reconnects") h.comesBack();
    else {
      h.link.isLinked = false;
      h.away.unlinked(deskId);
    }
    await h.lamp.wake(quietLookMs);
    expect(await h.thread(part)).toMatchObject({ state: "resolved", resolvedBy: "quiet" });
  },
);

test("a quiet week resolves it, but not while its computer is away or it has a draft there", async () => {
  const h = await world({ endless: true });
  const draft = await h.start("Prices");
  savePull(h.desk, draft.session)("draft");
  await h.desk.end(draft.session, "The draft is there");
  const { part, session } = await h.start();
  await h.desk.end(session, "Done");
  await h.news();
  h.breaks();
  await h.lamp.wake(quietWeekMs + quietLookMs);
  expect(await h.thread(part)).toMatchObject({ state: "idle", on: { unreachable: true } });
  h.comesBack();
  await settle();
  await h.lamp.wake(quietLookMs);
  expect(await h.thread(part)).toMatchObject({ state: "resolved", resolvedBy: "quiet" });
  expect(await h.thread(draft.part)).toMatchObject({ state: "idle" });
});

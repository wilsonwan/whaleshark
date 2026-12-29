import { expect, test, vi } from "vite-plus/test";
import { errorCode, missionNamesFeature } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { stopTimeoutMs } from "../sessions.ts";
import { longestNewsQuietMs } from "./hold.ts";
import { fullContext } from "./missions.ts";
import { firstTurn } from "./opening.ts";
import { goOnText } from "./pause.ts";
import { MissionStore } from "./store.ts";
import { settle } from "./test-missions.ts";
import { approval, blue, question, setup, type Harness } from "./test-pauses.ts";

const minute = 60_000;

const atWork = (h: Harness, ...sessions: string[]) =>
  sessions.filter((session) => ["working", "needs-you"].includes(h.data(session).state));

const requestOf = (h: Harness, session: string) => h.data(session).request!.id;

test("one call ends the coordinator and both threads, and nothing starts until it is resumed", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  h.say(basket, "Half of an ans", true);
  const before = h.project(id);
  h.clock.advance(1000);

  const reply = await h.pause(id);
  expect(h.project(id)).toMatchObject({
    pausedAt: h.clock.now(),
    cutOff: [chief, basket, payment],
    newsWaiting: 0,
  });
  expect(h.project(id).updatedAt).toBeGreaterThan(before.updatedAt);
  for (const session of [chief, basket, payment]) {
    expect(h.agentOf(session).interrupts).toBe(1);
    expect(h.data(session).state).toBe("working");
  }
  await h.interrupted(payment, chief, basket);
  const { result } = await reply();
  expect(result!.mission.pausedAt).toBe(h.clock.now());

  for (const session of [chief, basket, payment]) {
    expect(h.data(session).state).toBe("stopped");
    expect(h.turnEnd(session)).toMatchObject({ outcome: "stopped", stoppedBy: "pause" });
    expect(h.itemsOf(session).some(({ kind }) => kind === "notice")).toBe(false);
  }
  expect(h.itemsOf(basket).find(({ kind }) => kind === "agent")).toMatchObject({
    text: "Half of an ans",
    streaming: false,
  });
  expect(new MissionStore(h.db).news(id)).toEqual([]);
  await h.wake(longestNewsQuietMs * 100);
  expect(atWork(h, chief, basket, payment)).toEqual([]);
  expect(h.project(id)).toMatchObject({ cutOff: [chief, basket, payment], newsWaiting: 0 });
});

test("an agent that does not react is closed after 5 seconds and holds up no other", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const reply = await h.pause(id);
  await h.interrupted(chief);
  expect(h.data(chief).state).toBe("stopped");
  h.clock.advance(stopTimeoutMs - 1);
  expect(h.data(threads[0]!).state).toBe("working");
  await h.wake(1);
  expect((await reply()).error).toBeUndefined();
  expect(h.turnEnd(threads[0]!)).toMatchObject({ outcome: "stopped", stoppedBy: "pause" });
  expect(h.agentOf(threads[0]!).closes).toBe(1);
});

test("a session that settled goes on while another is still being stopped", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const reply = await h.pause(id);
  await h.interrupted(chief);
  await h.resume(id);
  await h.ask("sessions.send", { session: chief, text: "Go on" });
  expect(h.data(chief).state).toBe("working");
  expect(h.project(id).cutOff).toEqual(threads);
  await h.interrupted(...threads);
  expect((await reply()).error).toBeUndefined();
  expect(h.project(id).cutOff).toEqual(threads);
});

test("one that cannot be stopped fails the call, and a second call stops it", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  const stop = h.sessions.stopByPause.bind(h.sessions);
  const broken = vi.spyOn(h.sessions, "stopByPause").mockImplementation(async (session, what) => {
    if (session === basket) throw new MethodError(errorCode.sessionBusy, "It is being moved");
    return stop(session, what);
  });
  const reply = await h.pause(id);
  broken.mockRestore();
  await h.interrupted(chief, payment);
  expect((await reply()).error?.code).toBe(errorCode.sessionBusy);
  const { pausedAt } = h.project(id);
  expect(pausedAt).not.toBeNull();
  expect(atWork(h, chief, basket, payment)).toEqual([basket]);
  expect(h.project(id).cutOff).toEqual([chief, payment]);

  h.clock.advance(1000);
  await h.pauseAll(id, basket);
  expect(h.data(basket).state).toBe("stopped");
  expect(h.project(id)).toMatchObject({ pausedAt, cutOff: [chief, basket, payment] });
});

test("a turn that ends well or fails in the moment of the pause is not cut off", async () => {
  const h = await setup({ limitStop: true });
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  const reply = await h.pause(id);
  await h.end(basket, "The basket works.");
  await h.fail(payment, { resetsAt: h.clock.now() + minute });
  await h.interrupted(chief);
  expect((await reply()).error).toBeUndefined();
  expect(h.data(basket).state).toBe("done");
  expect(h.data(payment)).toMatchObject({ state: "error", limitWait: { action: "none" } });
  expect(h.project(id)).toMatchObject({ cutOff: [chief], newsWaiting: 2 });
  await h.resume(id);
  await h.wake();
  expect(h.agentOf(chief).turns.at(-1)).toMatch(
    /\[Basket\]\(\S+ \(session \S+ ended its turn[^]*\[Payment\]\(\S+ \(session \S+ failed/,
  );
});

test("one at rest, and one that the person was stopping, are not cut off", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.end(basket);
  h.sessions.stop({ session: payment }).catch(() => {});
  await settle();
  const reply = await h.pause(id);
  await h.interrupted(payment, chief);
  expect((await reply()).error).toBeUndefined();
  expect(h.turnEnd(payment)).not.toHaveProperty("stoppedBy");
  expect(h.project(id)).toMatchObject({ cutOff: [chief], newsWaiting: 2 });
});

test("a hold and work in the background are cut off too", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.result("keep_working", { reason: "A build", minutes: 30 }, basket).catch(() => {});
  h.report(payment, {
    type: "background",
    works: [{ key: "work", kind: "command", text: "sleep 9", since: h.clock.now() }],
  });
  for (const session of [chief, basket, payment]) await h.end(session);
  expect(h.data(basket).state).toBe("working");
  await h.pauseAll(id);
  expect(h.project(id).cutOff).toEqual([basket, payment]);
  expect(h.data(basket).state).toBe("stopped");
  expect(h.data(payment)).toMatchObject({ state: "done" });
  expect(h.data(payment).background).toBeUndefined();
  await h.resume(id);
  await h.ask("missions.goOn", { id });
  expect(h.messages(payment).at(-1)).toBe(goOnText);
  expect(h.messages(basket).at(-1)).toBe(goOnText);
  expect(h.project(id).cutOff).toEqual([]);
});

test("a subagent is stopped with its session, and has the pause at the end of its turn too", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const [basket] = threads as [string];
  const child = await h.subagent(basket);
  await h.end(basket);
  await h.pauseAll(id, chief, child);
  expect(h.turnEnd(child)).toMatchObject({ outcome: "stopped", stoppedBy: "pause" });
  expect(h.project(id).cutOff).toEqual([chief, basket]);
  expect(h.sessions.queue({ session: basket }).entries).toEqual([]);
});

test.each([
  ["a question", question, blue, blue],
  ["a permission", approval, { kind: "approval", choice: "allow" }, undefined],
])("%s asked before the pause is refused an answer in it and takes one after", async (...row) => {
  const [, request, answer] = row;
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const [basket] = threads as [string];
  for (const session of [chief, basket]) h.report(session, request);
  await settle();
  const { needsYou } = h.project(id);
  expect(needsYou).toBe(2);
  await h.pauseAll(id);
  expect(h.project(id)).toMatchObject({ needsYou, cutOff: [] });

  for (const session of [chief, basket]) {
    const params = { session, request: requestOf(h, session), answer };
    expect((await h.request("sessions.answer", params)).error).toEqual({
      code: errorCode.projectPaused,
      message: "This project is paused. Resume it to go on.",
    });
    expect(h.data(session).state).toBe("needs-you");
    expect(h.agentOf(session).answers).toEqual([]);
  }
  await h.resume(id);
  for (const session of [chief, basket]) {
    const params = { session, request: requestOf(h, session), answer };
    await h.ask("sessions.answer", params);
    await settle();
    expect(h.agentOf(session).answers).toHaveLength(1);
    expect(h.data(session).state).toBe("working");
  }
  expect(h.project(id).needsYou).toBe(0);
});

test("a subagent that asks stays with its session while another beside it is stopped", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  const [basket] = threads as [string];
  const [asks, works] = [await h.subagent(basket), await h.subagent(basket)];
  h.report(asks, question);
  await settle();
  await h.end(chief);
  await h.pauseAll(id, works);
  expect(h.data(asks).state).toBe("needs-you");
  expect(h.data(basket).state).toBe("working");
  expect(h.turnEnd(works)).toMatchObject({ stoppedBy: "pause" });
  expect(h.project(id)).toMatchObject({ cutOff: [], needsYou: 1 });
  expect(h.sessions.queue({ session: basket }).entries).toMatchObject([
    { text: expect.stringContaining("is waiting for an answer"), from: { session: asks } },
    { text: expect.stringContaining("ended its turn: stopped"), from: { session: works } },
  ]);
  await h.end(basket);
  expect(h.data(basket).state).toBe("done");
  await h.resume(id);
  expect(h.agentOf(basket).turns.at(-1)).toContain("is waiting for an answer");
  await h.ask("sessions.answer", { session: asks, request: requestOf(h, asks), answer: blue });
  expect(h.agentOf(asks).answers).toHaveLength(1);
});

test("a turn that only waits for trust in its folder is stopped, and an answer elsewhere starts nothing", async () => {
  const h = await setup();
  h.db.exec("UPDATE projects SET trust='ask' WHERE id='other'");
  const { id, chief } = await h.begin([], { folders: ["other"] });
  const outside = h.sessions.start({ project: "other", agent: "test" }).session.id;
  await h.ask("sessions.send", { session: outside, text: "Look" });
  await settle();
  expect(h.data(chief).request?.kind).toBe("trust");
  await h.pauseAll(id);
  expect(h.data(chief).state).toBe("stopped");
  expect(h.project(id)).toMatchObject({ cutOff: [chief], needsYou: 0 });
  await h.ask("sessions.answer", {
    session: outside,
    request: requestOf(h, outside),
    answer: { kind: "trust", trusted: true },
  });
  await settle();
  expect(h.data(outside).state).toBe("working");
  expect(h.data(chief).state).toBe("stopped");
  expect(h.agent.opened.map(({ options }) => options.sessionId)).toEqual([outside]);
});

test("an ask of the coordinator stays open in the pause, with or without words", async () => {
  const h = await setup();
  const { id, chief } = await h.begin([]);
  const { ask } = await h.result<{ ask: string }>("mission_ask", { text: "Release now?" }, chief);
  await h.pauseAll(id, chief);
  expect(await h.refused("missions.answer", { id, ask, text: "Yes" })).toBe("project_paused");
  expect(await h.refused("missions.answer", { id, ask })).toBe("project_paused");
  expect(h.project(id).needsYou).toBe(1);
  expect((await h.ask("missions.get", { id })).asks).toMatchObject([{ id: ask }]);
  await h.resume(id);
  await h.ask("missions.answer", { id, ask, text: "Yes" });
  expect(h.agentOf(chief).turns.at(-1)).toContain("Yes");
  expect(h.project(id).needsYou).toBe(0);
});

test("all that would start or say something is refused with nothing changed", async () => {
  const h = await setup();
  const { id, chief, threads, parts } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  const child = await h.subagent(basket);
  await h.end(child);
  h.report(payment, question);
  await h.ask("sessions.send", { session: payment, text: "Later", delivery: "queue" });
  const [entry] = h.sessions.queue({ session: payment }).entries;
  await h.pauseAll(id, chief, basket);
  const counts = () => [chief, basket, payment, child].map((session) => h.itemsOf(session).length);
  const before = counts();
  const item = h.itemsOf(basket).find(({ kind }) => kind === "user")!.id;

  for (const session of [chief, basket, payment, child])
    for (const more of [{}, { delivery: "queue" }, { delivery: "steer" }])
      expect(await h.refused("sessions.send", { session, text: "Go on", ...more })).toBe(
        "project_paused",
      );
  for (const [method, params] of [
    ["sessions.send", { session: basket, text: "Better", replaces: item }],
    ["sessions.sendQueued", { session: payment, entry: entry!.id }],
    ["sessions.compact", { session: basket }],
    ["sessions.goOn", { session: basket, on: true }],
    ["missions.goOn", { id }],
    ["missions.tellNews", { id }],
  ] as const)
    expect([method, await h.refused(method, params)]).toEqual([method, "project_paused"]);
  for (const [tool, args] of [
    ["mission_start_session", { part: parts[0], text: "Again" }],
    ["session_send", { session: basket, text: "Again" }],
    ["session_answer", { session: payment, request: requestOf(h, payment), answers: blue.answers }],
  ] as const)
    expect([tool, await h.call(tool, args, chief)]).toEqual([
      tool,
      expect.objectContaining({ error: expect.stringContaining("This project is paused.") }),
    ]);
  expect(counts()).toEqual(before);
  expect(h.sessions.queue({ session: payment }).entries).toHaveLength(1);
  expect(h.sessions.watchReady(basket)).toBe(false);

  await h.ask("sessions.unqueue", { session: payment, entry: entry!.id });
  await h.ask("sessions.rename", { session: basket, title: "The basket" });
  await h.ask("missions.update", { id, title: "Shop" });
  await h.ask("missions.libraryFolder", { id, path: "pictures" });
  const stopping = await h.send("sessions.stop", { session: payment });
  await h.interrupted(payment);
  expect((await stopping()).error).toBeUndefined();
  await h.resume(id);
  expect(h.sessions.watchReady(chief)).toBe(false);
});

test("a thread that is on its way when the pause comes gets no message", async () => {
  const h = await setup();
  const { id, chief, parts } = await h.begin([]);
  expect(parts).toEqual([]);
  const { parts: made } = await h.result<{ parts: { id: string }[] }>(
    "mission_part",
    { parts: [{ title: "Basket" }] },
    chief,
  );
  const starting = h.call("mission_start_session", { part: made[0]!.id, text: "Go" }, chief);
  const reply = await h.pause(id);
  await h.interrupted(chief);
  await reply();
  await starting;
  await h.wake(longestNewsQuietMs);
  const { parts: now } = await h.ask("missions.get", { id });
  expect(now.map(({ session }) => session && h.data(session).state)).not.toContain("working");
  expect(h.project(id).cutOff?.slice(0, 1)).toEqual([chief]);
});

test("a failed thread waits for the person while the project is paused", async () => {
  const h = await setup();
  const { id, chief, threads, parts } = await h.begin(["Basket"]);
  await h.fail(threads[0]!);
  expect(h.thread(parts[0]!).state).toBe("working");
  await h.pauseAll(id, chief);
  expect(h.thread(parts[0]!).state).toBe("waiting");
  await h.resume(id);
  expect(h.thread(parts[0]!).state).toBe("working");
  await h.wake();
  expect(h.thread(parts[0]!).state).toBe("working");
});

test.each([
  ["at work", false],
  ["that the person had stopped", true],
])("a pause sends no notice, with a coordinator %s", async (_, wasStopped) => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.ask("notifications.subscribe", {});
  const told = () =>
    h.peer.sent.flatMap((message) =>
      message.type === "event" && message.name === "notifications.sent"
        ? (message.data as { notification: { session: string } }).notification.session
        : [],
    );
  if (wasStopped) {
    const stopped = h.sessions.stop({ session: chief });
    await h.interrupted(chief);
    await stopped;
  } else {
    h.report(basket, question);
    await h.fail(payment);
  }
  const reply = await h.send("missions.pause", { id, paused: true });
  if (wasStopped) await h.fail(payment);
  await h.interrupted(...(wasStopped ? [basket] : [chief]));
  await reply();
  expect(told()).toEqual([]);
  await h.resume(id);
  expect(told()).toEqual(wasStopped ? [payment] : []);
  await h.wake();
  await h.end(chief);
  expect(told()).toContain(payment);
});

test("a pause while the coordinator is woken, made or renewed keeps the news", async () => {
  const h = await setup();
  const { id, chief, threads } = await h.begin(["Basket"]);
  await h.end(chief);
  await h.end(threads[0]!, "The basket works.");
  await h.pauseAll(id);
  await h.wake(longestNewsQuietMs);
  expect(h.data(chief).state).toBe("done");
  expect(h.project(id).newsWaiting).toBe(1);
  await h.resume(id);
  expect(h.project(id).newsWaiting).toBe(0);
  await h.wake();
  expect(h.agentOf(chief).turns.at(-1)).toContain("The basket works.");

  h.report(chief, { type: "context", used: fullContext * 1000, limit: 1000 });
  await h.end(chief);
  await h.pauseAll(id);
  await h.wake(longestNewsQuietMs);
  expect(h.agentOf(chief).closes).toBe(0);

  h.db.prepare("DELETE FROM mission_sessions WHERE session=?").run(chief);
  const after = await setup({ db: h.db });
  await after.wake(longestNewsQuietMs * 10);
  expect((await after.ask("missions.get", { id })).mission.session).toBeNull();
  await after.resume(id);
  await after.wake();
  expect((await after.ask("missions.get", { id })).mission.session).not.toBeNull();
});

test("a pause before the first turn of the first project keeps it for after the pause", async () => {
  const h = await setup({ features: [missionNamesFeature] });
  const { id, chief } = await h.begin([]);
  await h.pauseAll(id);
  await h.wake(longestNewsQuietMs);
  expect(h.itemsOf(chief)).toEqual([]);
  expect(h.project(id)).toMatchObject({ cutOff: [], newsWaiting: 0 });
  await h.resume(id);
  await h.wake();
  expect(h.messages(chief)).toEqual([firstTurn]);
});

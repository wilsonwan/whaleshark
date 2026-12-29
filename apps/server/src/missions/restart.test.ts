import { expect, test, vi } from "vite-plus/test";
import { maxHandoverLength, maxMessageLength, runningBackground } from "@whaleshark/protocol";
import { acpInput } from "../acp-input.ts";
import type { AdapterEvent } from "../adapter.ts";
import { goOnAfterMs, restartedNotice } from "../cut-off.ts";
import { refuseWhenFull } from "../full-disk.ts";
import { openCodeInput } from "../opencode-input.ts";
import { piInput } from "../pi-input.ts";
import { stopTimeoutMs } from "../sessions.ts";
import { conversationHooks } from "../test-acp-hooks.ts";
import { characters } from "../tools/catalogue.ts";
import { silentAfterMs } from "./silence.ts";
import { MissionStore, newId } from "./store.ts";
import { togetherNote } from "./together.ts";
import { settle } from "./test-missions.ts";
import { approval, question, setup, sharedDatabase, type Harness } from "./test-pauses.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const cutWords = "The person restarted you in the middle of the last turn.";

const compacting = (trigger: "manual" | "auto"): AdapterEvent => ({
  type: "item-added",
  key: "compaction",
  content: {
    kind: "compaction",
    trigger,
    status: "running",
    tokensBefore: null,
    tokensAfter: null,
  },
});

const openings = (h: Harness, session: string) =>
  h.agent.opened.filter(({ options }) => options.sessionId === session);
const lastTurn = (h: Harness, session: string) => h.agentOf(session).turns.at(-1) ?? "";
const kinds = (h: Harness, session: string) => h.itemsOf(session).map(({ kind }) => kind);
const beginRestart = (h: Harness, id: string) => h.send("missions.restartCoordinator", { id });

/** Restarts the coordinator while its agent ends the turn as asked. */
async function restart(h: Harness, id: string, chief: string) {
  const reply = await beginRestart(h, id);
  await h.interrupted(chief);
  expect((await reply()).error).toBeUndefined();
}

/** A project whose coordinator has a conversation at its agent and works on a message of the person. */
async function atWork(titles: readonly string[] = []) {
  const h = await setup();
  const project = await h.begin(titles);
  const { chief } = project;
  h.report(chief, { type: "reference", reference: "conversation" });
  await h.end(chief, "The plan is made.");
  await h.ask("sessions.send", { session: chief, text: "Look at the basket" });
  await settle();
  return { h, ...project };
}

test.each([
  ["ends its turn when asked", true],
  ["does not react", false],
])("the coordinator goes on with the same conversation when its agent %s", async (_, reacts) => {
  const { h, id, chief, threads } = await atWork(["Basket", "Payment"]);
  h.say(chief, "I read the basket", true);
  await h.ask("sessions.pin", { session: chief, pinned: true });
  const before = h.data(chief);
  const old = h.agentOf(chief);
  const seen = h.itemsOf(chief).length;

  const reply = await beginRestart(h, id);
  expect(old.interrupts).toBe(1);
  if (reacts) await h.interrupted(chief);
  else await h.wake(stopTimeoutMs);
  expect((await reply()).result).toEqual({});

  expect(old.closes).toBe(1);
  expect(openings(h, chief)).toHaveLength(2);
  expect(h.agentOf(chief).options.reference).toBe("conversation");
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(lastTurn(h, chief)).toContain(cutWords);
  expect(lastTurn(h, chief)).toContain("Look at what is already done");
  expect(lastTurn(h, chief)).not.toContain("Look at the basket");
  expect(h.itemsOf(chief).slice(seen)).toEqual([
    expect.objectContaining({ text: "I read the basket", streaming: false }),
    expect.objectContaining({ kind: "turn-end", outcome: "stopped", stoppedBy: "restart" }),
    expect.objectContaining({ kind: "notice", text: restartedNotice, startsTurn: true }),
  ]);
  const { state, model, mode, pinnedAt } = h.data(chief);
  expect(state).toBe("working");
  expect({ model, mode, pinnedAt }).toEqual({
    model: before.model,
    mode: before.mode,
    pinnedAt: before.pinnedAt,
  });
  for (const thread of threads) {
    expect(h.data(thread).state).toBe("working");
    expect(h.agentOf(thread)).toMatchObject({ interrupts: 0, closes: 0 });
  }
});

test("a message that the agent never took is given again with the turn", async () => {
  const { h, id, chief } = await atWork();
  await restart(h, id, chief);
  expect(lastTurn(h, chief)).toContain(cutWords);
  expect(lastTurn(h, chief)).toContain("Look at the basket");
  expect(h.messages(chief).filter((text) => text === "Look at the basket")).toHaveLength(1);

  await restart(h, id, chief);
  expect(lastTurn(h, chief)).toContain("Look at the basket");
  await h.end(chief, "Done.");
  await h.ask("sessions.send", { session: chief, text: "Thanks" });
  expect(lastTurn(h, chief)).toBe("Thanks");
});

/** Several messages went to an agent together, and it has shown nothing since. */
async function sentTogether(more = ["And which file?"]) {
  const { h, id, chief } = await atWork();
  await h.end(chief, "I looked.");
  h.report(chief, { type: "exited", code: 0, signal: null });
  await settle();
  let open = () => {};
  h.agent.failures.hold = new Promise((resolve) => (open = resolve));
  await h.ask("sessions.send", { session: chief, text: "How many days?" });
  for (const text of more)
    await h.ask("sessions.send", { session: chief, text, delivery: "steer" });
  h.agent.failures.hold = undefined;
  open();
  await settle();
  const both = `How many days?\n\n${togetherNote}\n\n${more.join("\n\n")}`;
  expect(lastTurn(h, chief)).toContain(both);
  return { h, id, chief, both };
}

test("messages that went together are given again together", async () => {
  const { h, id, chief, both } = await sentTogether();
  for (let time = 0; time < 2; time++) {
    await restart(h, id, chief);
    expect(lastTurn(h, chief)).toContain(cutWords);
    expect(lastTurn(h, chief)).toContain("Look at what is already done");
    expect(lastTurn(h, chief)).toContain(both);
  }
  expect(h.messages(chief).slice(-2)).toEqual(["How many days?", "And which file?"]);
  await h.end(chief, "Three, and plan.md.");
  await h.ask("sessions.send", { session: chief, text: "Thanks" });
  expect(lastTurn(h, chief)).toBe("Thanks");
});

test("messages that went together go before the next one when the agent does not start", async () => {
  const { h, id, chief, both } = await sentTogether();
  h.agent.failures.open = new Error("Its program is not there.");
  const reply = await beginRestart(h, id);
  await h.interrupted(chief);
  expect((await reply()).error).toBeDefined();
  h.agent.failures.open = undefined;
  await h.ask("sessions.send", { session: chief, text: "Are you there?" });
  await settle();
  expect(lastTurn(h, chief)).toContain(both);
  expect(lastTurn(h, chief)).toContain("Are you there?");
});

test("an agent that has no conversation yet gets the same first message once more", async () => {
  const h = await setup();
  const { id, chief } = await h.begin([]);
  const first = h.messages(chief)[0]!;
  expect(lastTurn(h, chief)).toContain(first);
  await restart(h, id, chief);
  expect(openings(h, chief)).toHaveLength(2);
  expect(lastTurn(h, chief)).toContain(cutWords);
  expect(lastTurn(h, chief)).toContain("Look at what is already done");
  expect(lastTurn(h, chief).split(first)).toHaveLength(2);
  const notices = h.itemsOf(chief).filter(({ kind }) => kind === "notice");
  expect(notices).toEqual([expect.objectContaining({ text: restartedNotice })]);
});

test("a restart without a reference keeps the last word of the longest message", async () => {
  const h = await setup();
  const { id, chief } = await h.begin([]);
  await h.end(chief);
  const text = "a".repeat(maxMessageLength - 4) + " End";
  await h.ask("sessions.send", { session: chief, text });
  await restart(h, id, chief);
  const prompt = lastTurn(h, chief);
  expect(prompt).toContain(cutWords);
  expect(prompt.endsWith(text)).toBe(true);
  expect(h.agentOf(chief).messageStarts[0]).toBe(prompt.length - text.length);
  expect(h.agentOf(chief).restartContext).toEqual({
    handover: 0,
    notes: prompt.length - maxMessageLength,
  });
});

test("the restart explanation leaves room for every joined message at the limit", async () => {
  const text = "b".repeat(maxMessageLength - "How many days?".length - 3);
  const { h, id, chief, both } = await sentTogether([text, "End"]);
  await restart(h, id, chief);
  const prompt = lastTurn(h, chief);
  expect(prompt).toContain(cutWords);
  expect(prompt.endsWith(both)).toBe(true);
  expect(h.agentOf(chief).messageStarts[0]).toBe(prompt.length - both.length);
  expect(h.agentOf(chief).restartContext).toEqual({
    handover: 0,
    notes: prompt.length - maxMessageLength,
  });
});

test.each(["short", "full-length"])(
  "a long handover leaves room for the brief and a %s unanswered message",
  async (size) => {
    const h = await setup();
    const { id, chief } = await h.begin([]);
    for (let i = 0; i < 15; i++) h.say(chief, "🐋".repeat(3900));
    await h.end(chief);
    await h.ask("sessions.switchAgent", { session: chief, agent: "limited" });
    const handover = h.itemsOf(chief).findLast((item) => item.kind === "agent-switch")!.handover;
    const text =
      size === "short" ? "How many are left?" : "🐋".repeat(maxMessageLength - 3) + "End";
    await h.ask("sessions.send", { session: chief, text });
    const reply = await beginRestart(h, id);
    h.limited.opened.at(-1)!.options.report({ type: "turn-ended", outcome: "interrupted" });
    expect((await reply()).result).toEqual({});

    const { turns, restartContext } = h.limited.opened.at(-1)!;
    const prompt = turns[0]!;
    const added = characters(prompt) - characters(text);
    expect(added).toBeGreaterThan(maxHandoverLength);
    expect(restartContext).toEqual({
      handover: characters(handover),
      notes: added - characters(handover),
    });
    expect(prompt).toContain("People can order in the new shop.");
    expect(prompt).toContain(handover);
    expect(prompt).toContain(cutWords);
    expect(prompt.endsWith(text)).toBe(true);
    expect(piInput("id", "prompt", prompt, [], false, restartContext).message).toBe(prompt);
    expect(openCodeInput("id", prompt, [], undefined, false, restartContext).text).toBe(prompt);
    const acp = await acpInput(
      conversationHooks,
      { image: false },
      "id",
      () => 1,
      prompt,
      [],
      undefined,
      restartContext,
    );
    expect(acp.prompt).toEqual([{ type: "text", text: prompt }]);
    if (size === "full-length")
      expect(() => piInput("id", "prompt", prompt + "!", [], false, restartContext)).toThrow();
  },
);

test("a turn that news had begun does not go on, and the news is told once more", async () => {
  const { h, id, chief, threads } = await atWork(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  await h.end(chief, "I looked.");
  await h.result("mission_tell", { text: "Cards are next." }, payment);
  await h.wake();
  expect(lastTurn(h, chief)).toContain("Cards are next.");
  await h.end(basket, "The basket works.");

  await restart(h, id, chief);
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(lastTurn(h, chief)).toMatch(/Cards are next\.[^]*The basket works\./);
  expect(lastTurn(h, chief)).not.toContain(cutWords);
  expect(h.itemsOf(chief).some(({ kind }) => kind === "notice")).toBe(false);
  await h.end(chief, "Good.");
  await h.wake(hour);
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(new MissionStore(h.db).news(id)).toEqual([]);
});

test("a message in the queue goes out when no turn was cut off, and stays behind one that goes on", async () => {
  const { h, id, chief } = await atWork();
  await h.ask("sessions.send", { session: chief, text: "Then the total", delivery: "queue" });
  await restart(h, id, chief);
  expect(lastTurn(h, chief)).toContain(cutWords);
  expect(h.data(chief).queue?.count).toBe(1);

  const stopping = await h.send("sessions.stop", { session: chief });
  await h.interrupted(chief);
  await stopping();
  expect(h.data(chief)).toMatchObject({ state: "stopped", queue: { count: 1 } });
  await h.ask("missions.restartCoordinator", { id });
  expect(h.agentOf(chief).turns).toEqual([expect.stringContaining("Then the total")]);
  expect(h.data(chief).queue?.count ?? 0).toBe(0);
});

test("at rest only the agent is closed, and the next message starts it", async () => {
  const { h, id, chief } = await atWork();
  await h.end(chief, "I looked.");
  h.report(chief, {
    type: "background",
    works: [{ key: "dev", kind: "command", text: "pnpm dev", since: h.clock.time }],
  });
  await settle();
  const before = h.itemsOf(chief);
  const { updatedAt } = h.project(id);
  await h.ask("missions.restartCoordinator", { id });
  expect(h.agentOf(chief).closes).toBe(1);
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.itemsOf(chief)).toEqual(before);
  expect(h.data(chief).state).toBe("done");
  expect(runningBackground(h.data(chief))).toEqual([]);
  expect(h.project(id).updatedAt).toBe(updatedAt);

  await h.ask("sessions.send", { session: chief, text: "And the total?" });
  expect(openings(h, chief)).toHaveLength(2);
  expect(h.agentOf(chief).options.reference).toBe("conversation");
  expect(h.agentOf(chief).turns).toEqual(["And the total?"]);
});

test("a coordinator that the person had stopped reads the reports that wait, and is awake again", async () => {
  const { h, id, chief, threads } = await atWork(["Basket", "Payment", "Search"]);
  const [basket, payment, search] = threads as [string, string, string];
  h.report(chief, { type: "context", used: 70, limit: 100 });
  const stopping = await h.send("sessions.stop", { session: chief });
  await h.interrupted(chief);
  await stopping();
  await h.end(basket, "The basket works.");
  await h.end(payment, "Paying works.");
  await h.wake(hour);
  expect(h.project(id).newsWaiting).toBe(2);

  await h.ask("missions.restartCoordinator", { id });
  expect(h.project(id).newsWaiting).toBe(0);
  expect(h.agentOf(chief).options.reference).toBe("conversation");
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(lastTurn(h, chief)).toMatch(/The basket works\.[^]*Paying works\./);
  await h.end(chief, "Good.");
  await h.end(search, "Search works.");
  await h.wake();
  expect(lastTurn(h, chief)).toContain("Search works.");
});

test.each(["message", "report"])("idle restart keeps a full chat for the next %s", async (next) => {
  const { h, id, chief, threads } = await atWork(["Basket"]);
  h.report(chief, { type: "context", used: 70, limit: 100 });
  const stopping = await h.send("sessions.stop", { session: chief });
  await h.interrupted(chief);
  await stopping();
  await h.ask("missions.restartCoordinator", { id });
  await h.wake(hour);
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).state).toBe("done");
  if (next === "message") {
    await h.ask("sessions.send", { session: chief, text: "And the total?" });
    expect(lastTurn(h, chief)).toContain("And the total?");
  } else {
    await h.end(threads[0]!, "The basket works.");
    await h.wake();
    expect(lastTurn(h, chief)).toContain("The basket works.");
  }
  expect(h.agentOf(chief).options.reference).toBe("conversation");
  await h.end(chief, "The total is twelve.");
  await h.wake();
  await h.ask("sessions.send", { session: chief, text: "Thanks" });
  expect(h.agentOf(chief).options.reference).toBeUndefined();
});

test.each(["stopped", "done"])(
  "the server keeps the full chat for one turn after restarting a coordinator that was %s",
  async (state) => {
    const db = sharedDatabase();
    const before = await setup({ db });
    const { id, chief } = await before.begin([]);
    before.report(chief, { type: "reference", reference: "conversation" });
    before.report(chief, { type: "context", used: 70, limit: 100 });
    if (state === "stopped") {
      const stopping = await before.send("sessions.stop", { session: chief });
      await before.interrupted(chief);
      await stopping();
    } else await before.end(chief, "The plan is made.");
    expect(before.data(chief).state).toBe(state);
    await before.ask("missions.restartCoordinator", { id });

    const after = await setup({ db });
    await after.wake();
    expect(after.agent.opened).toEqual([]);
    expect(after.data(chief)).toMatchObject({ state: "done", context: { used: 70, limit: 100 } });
    await after.ask("sessions.send", { session: chief, text: "And the total?" });
    expect(after.agentOf(chief).options.reference).toBe("conversation");
    await after.end(chief, "The total is twelve.");

    const later = await setup({ db });
    await later.wake();
    await later.ask("sessions.send", { session: chief, text: "Thanks" });
    expect(later.agentOf(chief).options.reference).toBeUndefined();
  },
);

test("the news is told at once after a restart, also in the wait after a failure", async () => {
  const { h, id, chief, threads } = await atWork(["Basket"]);
  await h.end(threads[0]!, "The basket works.");
  await h.fail(chief);
  await h.ask("missions.restartCoordinator", { id });
  expect(lastTurn(h, chief)).toContain("The basket works.");
});

test.each([
  ["question", question],
  ["permission", approval],
])("an open %s closes, and the agent hears that it may ask again", async (_, request) => {
  const { h, id, chief } = await atWork();
  const { ask } = await h.result<{ ask: string }>("mission_ask", { text: "Release now?" }, chief);
  h.report(chief, request);
  await settle();
  expect(h.data(chief).state).toBe("needs-you");
  await restart(h, id, chief);
  expect(h.itemsOf(chief).find(({ kind }) => kind === "request")).toMatchObject({
    outcome: "cancelled",
  });
  expect(lastTurn(h, chief)).toContain("Ask again if you still need it.");
  expect(h.data(chief)).toMatchObject({ state: "working", request: null });
  await h.ask("missions.answer", { id, ask, text: "Yes" });
});

test.each<[string, AdapterEvent, string]>([
  ["well", { type: "turn-ended", outcome: "done" }, "done"],
  ["with a failure", { type: "turn-ended", outcome: "failed", error: "It broke" }, "error"],
])("a turn that ended %s just before is not cut off", async (_, end, state) => {
  const { h, id, chief } = await atWork();
  const reply = await beginRestart(h, id);
  h.say(chief, "I looked.");
  h.report(chief, end);
  await settle();
  expect((await reply()).error).toBeUndefined();
  expect(h.data(chief).state).toBe(state);
  expect(JSON.stringify(h.itemsOf(chief))).not.toContain('"stopped');
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.agentOf(chief).closes).toBe(1);
});

test("a compaction that was cut off does not go on", async () => {
  const { h, id, chief } = await atWork();
  await h.end(chief, "I looked.");
  await h.ask("sessions.compact", { session: chief });
  await settle();
  await restart(h, id, chief);
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).state).toBe("done");
});

test.each([
  ["manual", 1],
  ["auto", 2],
] as const)(
  "a turn with a %s compaction in it opens the agent %i times",
  async (trigger, times) => {
    const { h, id, chief } = await atWork();
    h.report(chief, compacting(trigger));
    await restart(h, id, chief);
    expect(openings(h, chief)).toHaveLength(times);
  },
);

test("a wait for a usage limit stays", async () => {
  const h = await setup({ limitStop: true });
  const { id, chief, threads } = await h.begin(["Basket"]);
  h.report(chief, { type: "reference", reference: "conversation" });
  await h.ask("settings.update", { continueAfterLimit: true });
  await h.fail(chief, { resetsAt: h.clock.time + hour });
  const { limitWait } = h.data(chief);
  expect(limitWait?.action).toBe("continue");
  await h.end(threads[0]!, "The basket works.");
  await h.ask("missions.restartCoordinator", { id });
  expect(h.data(chief)).toMatchObject({ state: "error", limitWait });
  expect(openings(h, chief)).toHaveLength(1);
  await h.wake(2 * hour);
  expect(openings(h, chief)).toHaveLength(2);
});

test.each([
  ["none", false],
  ["snooze", true],
] as const)("a limit wait with action %s holds back news and messages", async (action, queued) => {
  const h = await setup({ limitStop: true });
  const { id, chief, threads } = await h.begin(["Basket"]);
  await h.ask("missions.update", { id, continueAfterLimit: false });
  await h.ask("settings.update", { snoozeUntilLimit: action === "snooze" });
  if (queued) await h.ask("sessions.send", { session: chief, text: "Next", delivery: "queue" });
  const resetsAt = h.clock.time + hour;
  await h.fail(chief, { resetsAt });
  await h.end(threads[0]!, "The basket works.");
  const { limitWait, snoozedUntil } = h.data(chief);
  expect(limitWait).toEqual({ action, resetsAt });

  await h.ask("missions.restartCoordinator", { id });
  await h.wake(minute);
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.agentOf(chief).closes).toBe(1);
  expect(h.data(chief)).toMatchObject({ state: "error", limitWait, snoozedUntil });
  if (queued) expect(h.data(chief).queue?.count).toBe(1);
});

test("the subagents of the coordinator end with it, and it is told which", async () => {
  const { h, id, chief, threads } = await atWork(["Basket"]);
  const own = await h.subagent(chief);
  const other = await h.subagent(threads[0]!);
  const reply = await beginRestart(h, id);
  await h.interrupted(chief, own);
  expect((await reply()).error).toBeUndefined();
  expect(h.data(own).state).toBe("stopped");
  expect(h.turnEnd(own)).toMatchObject({ outcome: "stopped", stoppedBy: "restart" });
  expect(h.data(other).state).toBe("working");
  expect(lastTurn(h, chief)).toContain(own);
  await h.wake(minute);
  expect(kinds(h, chief).filter((kind) => kind === "turn-end")).toHaveLength(1);
});

test("in between nothing is left to the person, and nothing is announced", async () => {
  const { h, id, chief, threads } = await atWork(["Basket", "Payment"]);
  const [basket, payment] = threads as [string, string];
  const part = (session: string) => h.data(session).mission!.part!;
  await h.fail(basket);
  h.report(payment, question);
  await settle();
  const { needsYou, updatedAt } = h.project(id);
  const shown = () => ({
    states: [h.thread(part(basket)).state, h.thread(part(payment)).state],
    waiting: h.project(id).newsWaiting,
  });
  const before = shown();
  const from = h.peer.sent.length;

  const reply = await beginRestart(h, id);
  await h.interrupted(chief);
  await reply();
  expect(shown()).toEqual(before);
  expect(h.project(id)).toMatchObject({ needsYou, updatedAt });
  const changes = h.peer.sent
    .slice(from)
    .flatMap((message) =>
      message.type === "event" && message.name === "directory.changed"
        ? (message.data as { entities: { kind: string; data: object }[] }).entities
        : [],
    );
  expect(changes.filter(({ kind }) => kind === "mission-thread")).toEqual([]);
  for (const { kind, data } of changes)
    if (kind === "mission") expect(data).toMatchObject({ needsYou, newsWaiting: before.waiting });
});

test("two restarts at the same time are one", async () => {
  const { h, id, chief } = await atWork();
  const replies = [await beginRestart(h, id), await beginRestart(h, id)];
  await h.interrupted(chief);
  for (const reply of replies) expect((await reply()).result).toEqual({});
  expect(openings(h, chief)).toHaveLength(2);
  expect(kinds(h, chief).filter((kind) => kind === "turn-end")).toHaveLength(1);
});

test("a stop of the person during a restart wins", async () => {
  const { h, id, chief, threads } = await atWork(["Basket"]);
  await h.end(threads[0]!, "The basket works.");
  const replies = [
    await beginRestart(h, id),
    await h.send("sessions.stop", { session: chief }),
  ] as const;
  await h.interrupted(chief);
  for (const reply of replies) expect((await reply()).result).toEqual({});
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).state).toBe("stopped");
  expect(h.turnEnd(chief)).not.toHaveProperty("stoppedBy");
  await h.wake(hour);
  expect(h.project(id).newsWaiting).toBe(1);
  expect(openings(h, chief)).toHaveLength(1);
});

test("a stop that comes while the old agent closes wins too", async () => {
  const { h, id, chief } = await atWork();
  let closed = () => {};
  h.agent.failures.holdClose = new Promise((resolve) => (closed = resolve));
  const restarting = await beginRestart(h, id);
  await h.interrupted(chief);
  const stopping = await h.send("sessions.stop", { session: chief });
  h.agent.failures.holdClose = undefined;
  closed();
  for (const reply of [restarting, stopping]) expect((await reply()).result).toEqual({});
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).state).toBe("stopped");
});

test("a pause during a restart wins, and the coordinator goes on after it", async () => {
  const { h, id, chief } = await atWork();
  const restarting = await beginRestart(h, id);
  await h.pauseAll(id, chief);
  expect((await restarting()).result).toEqual({});
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).state).toBe("stopped");
  await h.resume(id);
  expect(h.project(id).cutOff).toEqual([chief]);
});

test("archiving during a restart wins", async () => {
  const { h, id, chief } = await atWork();
  const restarting = await beginRestart(h, id);
  const archiving = await h.send("missions.archive", { id, archived: true });
  await h.interrupted(chief);
  for (const reply of [restarting, archiving]) expect((await reply()).error).toBeUndefined();
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).archivedAt).toEqual(expect.any(Number));
});

test("a restart is refused where nothing may start", async () => {
  const h = await setup();
  const { id, chief } = await h.begin([]);
  const refusal = async (mission: string) => {
    const { error } = await h.request("missions.restartCoordinator", { id: mission });
    return error;
  };
  expect(await refusal(newId())).toMatchObject({ code: "not_found" });

  await h.pauseAll(id, chief);
  expect(await refusal(id)).toMatchObject({ code: "project_paused" });
  await h.resume(id);

  const { release } = h.sessions.claimComputerMove(chief);
  expect(await refusal(id)).toMatchObject({ code: "session_busy" });
  release();
  const stopping = await h.send("sessions.stop", { session: chief });
  await h.interrupted(chief);
  await stopping();

  await h.ask("missions.archive", { id, archived: true });
  expect(await refusal(id)).toMatchObject({ code: "session_archived" });
  expect(openings(h, chief)).toHaveLength(1);
});

test("a project without a coordinator has none to restart", async () => {
  const db = sharedDatabase();
  const { id, chief } = await (await setup({ db })).begin([]);
  db.prepare("DELETE FROM mission_sessions WHERE session=?").run(chief);
  const h = await setup({ db });
  expect((await h.request("missions.restartCoordinator", { id })).error).toEqual({
    code: "not_found",
    message:
      "The project has no coordinator. Make sure it has a folder and try again when the coordinator starts.",
  });
});

test("a full disk refuses a restart", () => {
  const handler = vi.fn();
  const handlers = refuseWhenFull({ "missions.restartCoordinator": handler }, () => true);
  expect(() => handlers["missions.restartCoordinator"]({ id: "one" })).toThrow(
    expect.objectContaining({ code: "storage_full" }),
  );
  expect(handler).not.toHaveBeenCalled();
});

test("when the agent does not start again the chat stands as after a stop, and a second try goes on", async () => {
  const { h, id, chief } = await atWork();
  const told = h.logs.length;
  h.agent.failures.open = new Error("The program is gone");
  const reply = await beginRestart(h, id);
  await h.interrupted(chief);
  expect((await reply()).error).toMatchObject({
    code: "agent_unavailable",
    message: expect.stringContaining("The program is gone"),
  });
  expect(h.data(chief)).toMatchObject({ state: "stopped" });
  expect(h.turnEnd(chief)).toMatchObject({ outcome: "stopped", stoppedBy: "restart" });
  expect(h.logs.slice(told)).toContainEqual(
    `Session ${chief} did not start again: agent_unavailable`,
  );
  await h.wake(hour);
  expect(openings(h, chief)).toHaveLength(1);

  h.agent.failures.open = undefined;
  await h.ask("missions.restartCoordinator", { id });
  expect(lastTurn(h, chief)).toContain(cutWords);
  expect(lastTurn(h, chief)).toContain("Look at the basket");
});

test("the next message tries again after a restart that failed", async () => {
  const { h, id, chief } = await atWork();
  h.agent.failures.turn = new Error("It does not listen");
  const reply = await beginRestart(h, id);
  await h.interrupted(chief);
  expect((await reply()).error?.code).toBe("agent_unavailable");
  h.agent.failures.turn = undefined;
  await h.ask("sessions.send", { session: chief, text: "Are you there?" });
  expect(lastTurn(h, chief)).toContain("Are you there?");
  expect(h.data(chief).state).toBe("working");
});

function holdStart(h: Harness) {
  const open = h.agent.adapter.open.bind(h.agent.adapter);
  let started = () => {};
  vi.spyOn(h.agent.adapter, "open").mockImplementationOnce(async (options) => ({
    ...(await open(options)),
    whenTurnStarts: (confirm: () => void) => {
      started = confirm;
    },
  }));
  return () => started();
}

test.each(["starts", "fails", "hangs"])("restart waits while a turn %s", async (how) => {
  const { h, id, chief } = await atWork();
  const started = holdStart(h);
  const pending = (await beginRestart(h, id))();
  await h.interrupted(chief);
  expect(lastTurn(h, chief)).toContain(cutWords);
  h.report(chief, { type: "reference", reference: "conversation" });
  await h.wake(10 * second - 1);
  expect(await Promise.race([pending, Promise.resolve(undefined)])).toBeUndefined();
  if (how === "starts") {
    started();
    expect((await pending).result).toEqual({});
    await h.wake(second);
    expect(h.data(chief).state).toBe("working");
    return;
  }
  if (how === "fails") {
    await h.fail(chief);
    expect((await pending).error).toMatchObject({ code: "agent_unavailable", message: "It broke" });
  } else {
    await h.wake(1);
    expect((await pending).error?.code).toBe("timed_out");
    expect(h.agentOf(chief).closes).toBe(1);
    started();
  }
  expect(h.data(chief).state).toBe("stopped");
  await h.ask("missions.restartCoordinator", { id });
  expect(lastTurn(h, chief)).toContain("Look at the basket");
});

async function stoppedWithQueue(text: string) {
  const { h, id, chief } = await atWork();
  await h.ask("sessions.send", { session: chief, text, delivery: "queue" });
  const stopping = await h.send("sessions.stop", { session: chief });
  await h.interrupted(chief);
  await stopping();
  return { h, id, chief };
}

test("a queued message is not lost when the agent does not start again", async () => {
  const { h, id, chief } = await stoppedWithQueue("Then the total");
  h.agent.failures.open = new Error("The program is gone");
  expect(await h.refused("missions.restartCoordinator", { id })).toBe("agent_unavailable");
  h.agent.failures.open = undefined;
  await h.ask("missions.restartCoordinator", { id });
  expect(lastTurn(h, chief)).toContain("Then the total");
});

async function queuedSkill() {
  const text = "/count baskets";
  const { h, id, chief } = await stoppedWithQueue(text);
  const agent = { ...h.agent.adapter, id: "codex" };
  vi.spyOn(h.sessions, "adapter").mockReturnValue(agent);
  const refuse = () =>
    h.report(chief, {
      type: "turn-ended",
      outcome: "failed",
      error: "The skill /count is unavailable.",
      unavailableSkill: true,
    });
  const queue = () => h.sessions.queue({ session: chief }).entries;
  return { h, id, chief, agent, text, refuse, queue };
}

test("retrying a queued skill refused during restart leaves no second copy in the queue", async () => {
  const { h, id, chief, agent, text, refuse, queue } = await queuedSkill();
  vi.spyOn(agent, "open").mockImplementationOnce(async (options) => ({
    ...(await h.agent.adapter.open(options)),
    whenTurnStarts: () => {},
  }));
  const reply = await beginRestart(h, id);
  expect(lastTurn(h, chief)).toContain(text);
  refuse();
  expect((await reply()).error?.code).toBe("agent_unavailable");
  expect(h.data(chief).state).toBe("stopped");
  await h.ask("missions.restartCoordinator", { id });
  expect(lastTurn(h, chief).split(text)).toHaveLength(2);
  expect(h.messages(chief).filter((message) => message === text)).toHaveLength(1);
  expect(queue()).toEqual([]);
});

test("outside restart a refused queued skill stays held for editing", async () => {
  const { h, chief, text, refuse, queue } = await queuedSkill();
  await h.ask("sessions.sendQueued", { session: chief, entry: queue()[0]!.id });
  refuse();
  await settle();
  expect(queue()).toMatchObject([{ text, held: true }]);
});

test.each([
  ["open", "hold"],
  ["begin the turn", "holdTurn"],
] as const)("a restart can time out waiting for the agent to %s and be retried", async (_, at) => {
  const { h, id, chief } = await atWork();
  let start = () => {};
  h.agent.failures[at] = new Promise((resolve) => (start = resolve));
  const pending = (await beginRestart(h, id))();
  await h.wake(stopTimeoutMs);
  await h.wake(10 * second - stopTimeoutMs - 1);
  expect(await Promise.race([pending, Promise.resolve(undefined)])).toBeUndefined();
  await h.wake(1);
  expect((await pending).error?.code).toBe("timed_out");
  expect(h.data(chief).state).toBe("stopped");
  h.agent.failures[at] = undefined;
  start();
  await settle();
  expect(h.data(chief).state).toBe("stopped");
  expect(h.agentOf(chief).closes).toBe(1);
  await h.ask("missions.restartCoordinator", { id });
  expect(lastTurn(h, chief)).toContain(cutWords);
  expect(lastTurn(h, chief)).toContain("Look at the basket");
  expect(h.messages(chief).filter((text) => text === "Look at the basket")).toHaveLength(1);
});

test.each(["turn", "background command"])("restart times out while closing a %s", async (work) => {
  const { h, id, chief } = await atWork();
  if (work === "background command") {
    await h.end(chief, "I looked.");
    h.report(chief, {
      type: "background",
      works: [{ key: "dev", kind: "command", text: "pnpm dev", since: h.clock.time }],
    });
    await settle();
  }
  let close = () => {};
  h.agent.failures.holdClose = new Promise((resolve) => (close = resolve));
  const pending = (await beginRestart(h, id))();
  if (work === "turn") await h.interrupted(chief);
  await h.wake(10 * second);
  const reply = await Promise.race([pending, Promise.resolve(undefined)]);
  h.agent.failures.holdClose = undefined;
  close();
  await settle();
  expect(reply?.error?.code).toBe("timed_out");
  expect(openings(h, chief)).toHaveLength(1);
  expect(h.data(chief).state).toBe("stopped");
  await h.ask("missions.restartCoordinator", { id });
  if (work === "turn") expect(lastTurn(h, chief)).toContain("Look at the basket");
  else expect(h.data(chief).state).toBe("done");
});

const restartStages = ["stopping", "opening", "starting", "started"];

test.each(restartStages)("the server crashes with the coordinator %s", async (phase) => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief } = await before.begin([]);
  before.report(chief, { type: "reference", reference: "conversation" });
  await before.end(chief, "The plan is made.");
  await before.ask("sessions.send", { session: chief, text: "Look at the basket" });
  if (phase === "opening") before.agent.failures.hold = new Promise(() => {});
  const started = holdStart(before);
  const reply = await beginRestart(before, id);
  if (phase !== "stopping") {
    await before.interrupted(chief);
    expect(before.data(chief).state).toBe("working");
    if (phase === "started") {
      before.report(chief, {
        type: "background",
        works: [{ key: "dev", kind: "command", text: "pnpm dev", since: before.clock.time }],
      });
      started();
      expect((await reply()).result).toEqual({});
    }
  }

  const after = await setup({ db });
  await after.wake(goOnAfterMs * 3);
  expect(after.messages(chief).filter((message) => message === "Look at the basket")).toHaveLength(
    1,
  );
  if (phase === "started") {
    expect(after.data(chief).state).toBe("working");
    expect(after.agentOf(chief).options.reference).toBe("conversation");
    expect(lastTurn(after, chief)).toContain("pnpm dev");
    return;
  }
  expect(after.agent.opened).toEqual([]);
  expect(after.data(chief).state).toBe("stopped");
  await after.ask("missions.restartCoordinator", { id });
  await after.ask("sessions.send", { session: chief, text: "Are you there?" });
  expect(lastTurn(after, chief)).toContain("Are you there?");
  expect(after.agentOf(chief).options.reference).toBe("conversation");
});

test("a compaction that waits to be done again after a restart of the server is not done", async () => {
  const db = sharedDatabase();
  const before = await setup({ db });
  const { id, chief } = await before.begin([]);
  before.report(chief, { type: "reference", reference: "conversation" });
  await before.end(chief, "The plan is made.");
  await before.ask("sessions.compact", { session: chief });
  await settle();

  const after = await setup({ db });
  expect(after.data(chief).hold).toBeTruthy();
  await after.ask("missions.restartCoordinator", { id });
  await after.wake(goOnAfterMs * 3);
  expect(after.agent.opened).toEqual([]);
  expect(after.data(chief).state).toBe("done");
});

/** A project whose coordinator works, and what the directory last said of its silence. */
async function watched() {
  const { h, id, chief } = await atWork();
  const since = () => h.project(id).silentSince;
  return { h, id, chief, since };
}
const { soon, later } = silentAfterMs;
const usage: AdapterEvent = {
  type: "usage",
  model: null,
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: null,
  cost: null,
};
const command = (status: "running" | "done"): AdapterEvent => ({
  type: status === "running" ? "item-added" : "item-changed",
  key: "build",
  content: {
    kind: "tool",
    status,
    duration: null,
    tool: {
      kind: "command",
      command: "pnpm build",
      output: "",
      outputTruncated: false,
      exitCode: null,
    },
  },
});

test("a coordinator whose agent reports nothing is silent after 5 minutes", async () => {
  const { h, id, since } = await watched();
  const began = h.clock.time;
  const { updatedAt } = h.project(id);
  expect(since()).toBeNull();
  await h.wake(soon - second);
  expect(since()).toBeNull();
  await h.wake(second);
  expect(since()).toBe(began);
  const sent = h.peer.sent.length;
  await h.wake(hour);
  expect(since()).toBe(began);
  expect(h.peer.sent.slice(sent).filter(({ type }) => type === "event")).toEqual([]);
  expect(h.project(id).updatedAt).toBe(updatedAt);
});

test.each<[string, AdapterEvent, boolean]>([
  ["text", { type: "item-added", key: "a", content: agentText("Hm") }, true],
  ["a step", command("done"), true],
  ["usage", usage, true],
  ["usage of an earlier turn", { ...usage, late: true }, false],
  ["a plan", { type: "plan", steps: [] }, true],
  ["its commands", { type: "commands", commands: [] }, false],
  ["the size of the conversation", { type: "context", used: 1, limit: 2 }, false],
])("%s is a sign: %s", async (_, event, isSign) => {
  const { h, chief, since } = await watched();
  const began = h.clock.time;
  await h.wake(4 * minute);
  h.report(chief, event);
  await settle();
  const signed = h.clock.time;
  await h.wake(4 * minute);
  expect(since()).toBe(isSign ? null : began);
  if (isSign) {
    await h.wake(minute);
    expect(since()).toBe(signed);
  }
  h.report(chief, event);
  await settle();
  expect(since()).toBe(isSign ? null : began);
});

test("a command may run for 30 minutes, and its output counts as a sign", async () => {
  const { h, chief, since } = await watched();
  h.report(chief, command("running"));
  await settle();
  await h.wake(later - second);
  expect(since()).toBeNull();
  h.report(chief, command("running"));
  await h.wake(later - second);
  expect(since()).toBeNull();
  await h.wake(second);
  expect(since()).toEqual(expect.any(Number));
  h.report(chief, command("done"));
  await settle();
  expect(since()).toBeNull();
  await h.wake(soon);
  expect(since()).toEqual(expect.any(Number));
});

test("a compaction may take 30 minutes", async () => {
  const { h, chief, since } = await watched();
  await h.end(chief, "I looked.");
  await h.ask("sessions.compact", { session: chief });
  await h.wake(later - second);
  expect(since()).toBeNull();
  await h.wake(second);
  expect(since()).toEqual(expect.any(Number));
});

test("an agent stuck opening is noticed and can be replaced before it opens", async () => {
  const { h, id, chief, since } = await watched();
  await h.end(chief, "I looked.");
  h.agentOf(chief).options.report({ type: "exited", code: 0, signal: null });
  await settle();
  let open = () => {};
  h.agent.failures.hold = new Promise((resolve) => (open = resolve));
  await h.send("sessions.send", { session: chief, text: "And the total?" });
  await h.wake(soon);
  expect(since()).toEqual(expect.any(Number));
  h.agent.failures.hold = undefined;
  const reply = await beginRestart(h, id);
  await h.wake(stopTimeoutMs);
  const replacement = h.agentOf(chief);
  open();
  await settle();
  expect(replacement.turns).toEqual([expect.stringContaining("And the total?")]);
  expect((await reply()).result).toEqual({});
  expect(since()).toBeNull();
  const abandoned = h.agentOf(chief);
  expect(abandoned).toMatchObject({ closes: 1, turns: [] });
  expect(abandoned.options.openingSignal?.aborted).toBe(true);
  abandoned.options.report({ type: "turn-ended", outcome: "done" });
  expect(h.data(chief).state).toBe("working");
  replacement.options.report({ type: "turn-ended", outcome: "done" });
  expect(h.data(chief).state).toBe("done");
});

test("time does not count while the turn waits for the person or for a subagent", async () => {
  const { h, chief, since } = await watched();
  h.report(chief, question);
  await settle();
  await h.wake(hour);
  expect(since()).toBeNull();
  const { id: request } = h.data(chief).request!;
  await h.ask("sessions.answer", {
    session: chief,
    request,
    answer: { kind: "question", answers: [{ chosen: [], written: "Blue" }] },
  });
  await h.wake(soon - minute);
  expect(since()).toBeNull();
  await h.wake(minute + 15 * second);
  expect(since()).toEqual(expect.any(Number));

  h.say(chief, "I ask another.");
  const own = await h.subagent(chief);
  await h.wake(hour);
  expect(since()).toBeNull();
  await h.end(own, "Nothing found.");
  await h.wake(hour);
  expect(since()).toEqual(expect.any(Number));
});

test("the wait begins anew after the computer slept", async () => {
  const { h, since } = await watched();
  await h.wake(4 * minute);
  h.clock.jump(8 * hour);
  await h.wake(4 * minute);
  expect(since()).toBeNull();
  await h.wake(minute + 15 * second);
  expect(since()).toEqual(expect.any(Number));
});

test("the silence ends with the turn and with a restart", async () => {
  const { h, id, chief, since } = await watched();
  await h.wake(soon);
  expect(since()).toEqual(expect.any(Number));
  await restart(h, id, chief);
  expect(since()).toBeNull();
  await h.wake(soon);
  expect(since()).toEqual(expect.any(Number));
  await h.end(chief, "I looked.");
  expect(since()).toBeNull();
  await h.wake(hour);
  expect(since()).toBeNull();
});

test("a thread is not watched, and nothing restarts by itself", async () => {
  const { h, id, chief } = await atWork(["Basket"]);
  await h.end(chief, "I looked.");
  await h.wake(hour);
  expect(h.project(id).silentSince).toBeNull();
  await h.ask("sessions.send", { session: chief, text: "And the total?" });
  const before = openings(h, chief).length;
  await h.wake(5 * hour);
  expect(h.project(id).silentSince).toEqual(expect.any(Number));
  expect(openings(h, chief)).toHaveLength(before);
  expect(h.agentOf(chief)).toMatchObject({ interrupts: 0, closes: 0 });
});

function agentText(text: string) {
  return { kind: "agent", author: "Tester", model: null, streaming: false, text } as const;
}

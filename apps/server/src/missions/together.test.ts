import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { maxMessageLength } from "@whaleshark/protocol";
import type { Attachments } from "../attachments/attachments.ts";
import type { AdapterEvent } from "../adapter.ts";
import { goOnAfterMs } from "../cut-off.ts";
import { tick } from "../tools/test-secrets.ts";
import { addParts, begin, launchPart, settle, setup, type Harness } from "./test-missions.ts";
import { gatherMs, togetherNote } from "./together.ts";

const first = "How many days should it have?";
const second = "And what is the file called?";
const secondId = "7d0c2f5e-3f0e-4c1b-9a51-0f6f4f2c9b11";

async function project(options: Parameters<typeof setup>[0] = {}) {
  const h = setup(options);
  const { id, chief } = await begin(h);
  await h.end(chief);
  return { h, id, chief };
}

/** A project whose agent has ended, so that the next message opens another one. */
async function closed(options: Parameters<typeof setup>[0] = {}) {
  const made = await project(options);
  made.h.report(made.chief, { type: "exited", code: 0, signal: null });
  await settle();
  return made;
}

/** Keeps the next agent from opening until it is called. */
function heldOpening(h: Harness) {
  let open = () => {};
  h.agent.failures.hold = new Promise((resolve) => (open = resolve));
  onTestFinished(() => open());
  return async () => {
    h.agent.failures.hold = undefined;
    open();
    await settle();
  };
}

const send = async (h: Harness, session: string, text: string, more: object = {}) => {
  await h.ask("sessions.send", { session, text, delivery: "steer", ...more });
  await settle();
};
const start = (h: Harness, session: string, text = first, more: object = {}) =>
  send(h, session, text, { delivery: "start", ...more });
const wait = async (h: Harness, ms: number) => {
  h.clock.advance(ms);
  await settle();
};
const turnsOf = (h: Harness, session: string) =>
  h.agent.opened
    .filter(({ options }) => options.sessionId === session)
    .flatMap(({ turns }) => turns);
const queueOf = (h: Harness, session: string) =>
  h.sessions.queue({ session }).entries.map(({ text, kind }) => ({ text, kind }));
const said = (h: Harness, session: string) => h.chat(session).map(({ text }) => text);
const aside = "This comes from Whaleshark, not from the person.";
const both = `${first}\n\n${togetherNote}\n\n${second}`;

test("a message that comes while the agent opens goes to it with the first", async () => {
  const { h, chief } = await closed();
  const open = heldOpening(h);
  await start(h, chief);
  await send(h, chief, second, { key: secondId });
  expect(queueOf(h, chief)).toEqual([{ text: second, kind: "steer" }]);
  await open();
  const agent = h.agentOf(chief);
  expect(agent.turns).toHaveLength(1);
  expect(agent.turns[0]!.slice(agent.messageStarts[0])).toBe(both);
  expect(agent.steers).toEqual([]);
  expect(queueOf(h, chief)).toEqual([]);
  expect(h.chat(chief).slice(-2)).toMatchObject([{ text: first }, { id: secondId, text: second }]);
  await h.end(chief, "Three, and plan.md.");
  expect(turnsOf(h, chief)).toHaveLength(2);
  expect(h.failed).toEqual([]);
});

test("both go together 900 ms after the first, and nothing before", async () => {
  const { h, chief } = await project({ gatherMs });
  await start(h, chief);
  await wait(h, 700);
  await send(h, chief, second);
  await wait(h, 199);
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(h.agentOf(chief).steers).toEqual([]);
  await wait(h, 1);
  expect(h.agentOf(chief).turns).toHaveLength(2);
  expect(h.agentOf(chief).turns.at(-1)).toContain(both);
  expect(said(h, chief).slice(-2)).toEqual([first, second]);
  await wait(h, 10 * gatherMs);
  expect(h.agentOf(chief).turns).toHaveLength(2);
  expect(h.agentOf(chief).steers).toEqual([]);
});

test("one message alone goes after 900 ms, as it is", async () => {
  const { h, chief } = await project({ gatherMs });
  await start(h, chief);
  await wait(h, gatherMs - 1);
  expect(h.agentOf(chief).turns).toHaveLength(1);
  await wait(h, 1);
  const agent = h.agentOf(chief);
  expect(agent.turns.at(-1)!.slice(agent.messageStarts.at(-1))).toBe(first);
});

test("the time that the agent takes to open counts", async () => {
  const { h, chief } = await closed({ gatherMs });
  const slow = heldOpening(h);
  await start(h, chief);
  await wait(h, gatherMs + 100);
  await send(h, chief, second);
  await slow();
  expect(turnsOf(h, chief).at(-1)).toContain(both);
  await h.end(chief);
  h.report(chief, { type: "exited", code: 0, signal: null });

  const quick = heldOpening(h);
  await start(h, chief, "One more");
  await wait(h, 300);
  await quick();
  await send(h, chief, "And another");
  await wait(h, 599);
  expect(turnsOf(h, chief)).toHaveLength(2);
  await wait(h, 1);
  expect(turnsOf(h, chief).at(-1)).toContain(`One more\n\n${togetherNote}\n\nAnd another`);
});

test("an agent that ends during the wait gives way to one that gets both", async () => {
  const { h, chief } = await project({ gatherMs });
  await start(h, chief);
  await send(h, chief, second);
  h.report(chief, { type: "exited", code: 1, signal: null });
  await wait(h, gatherMs);
  expect(turnsOf(h, chief)).toHaveLength(2);
  expect(turnsOf(h, chief).at(-1)).toContain(both);
});

test.each(["an open agent", "an agent that just opened"])(
  "a stop during the wait hands nothing over: %s",
  async (name) => {
    const { h, chief } = await (name === "an open agent" ? project : closed)({ gatherMs });
    const before = turnsOf(h, chief).length;
    await start(h, chief);
    await send(h, chief, second);
    await h.sessions.stop({ session: chief });
    expect(h.data(chief).state).toBe("stopped");
    expect(queueOf(h, chief)).toEqual([{ text: second, kind: "follow-up" }]);
    await wait(h, gatherMs);
    expect(turnsOf(h, chief)).toHaveLength(before);
    expect(said(h, chief).at(-1)).toBe(first);
    expect(h.failed).toEqual([]);
  },
);

test("a pause and the end of the server end the wait too", async () => {
  const { h, id, chief } = await project({ gatherMs });
  await start(h, chief);
  await send(h, chief, second);
  await h.ask("missions.pause", { id, paused: true });
  expect(h.data(chief).state).toBe("stopped");
  await wait(h, gatherMs);
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(queueOf(h, chief)).toMatchObject([{ text: second }]);

  const other = await project({ gatherMs });
  await start(other.h, other.chief);
  await other.h.sessions.close();
  await wait(other.h, gatherMs);
  expect(other.h.agentOf(other.chief).turns).toHaveLength(1);
  expect(other.h.failed).toEqual([]);
});

const files = (h: Harness, count: number) =>
  Array.from({ length: count }, (_, index) => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, index]);
    return (h.attachments as Attachments).importImages([bytes.toString("base64")])[0]!.attachment
      .id;
  });

function withFiles() {
  const dataDir = mkdtempSync(join(tmpdir(), "whaleshark-together-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  return closed({ dataDir });
}

test("files, quotes and named threads of both stay with their message", async () => {
  const { h, chief } = await withFiles();
  const [thread] = await addParts(h, chief, "Cups page");
  const [one, two, three] = files(h, 3);
  const open = heldOpening(h);
  const words = "@Cups page is late";
  await send(h, chief, first, { delivery: "start", attachments: [one] });
  await send(h, chief, words, { attachments: [two] });
  await send(h, chief, "", { attachments: [three] });
  await open();
  const agent = h.agentOf(chief);
  const read = agent.turns[0]!;
  expect(agent.turnAttachments[0]).toHaveLength(3);
  const [before, after] = read.split(togetherNote) as [string, string];
  expect(before.endsWith(`${first}\n\n`)).toBe(true);
  expect(before).not.toContain(aside);
  expect(after.trimStart().startsWith(aside)).toBe(true);
  expect(after).toContain(`The message follows.\n\n${words}\n\n(only files, no words)`);
  expect(h.chat(chief).slice(-3)).toMatchObject([
    { text: first, attachments: [{ id: one }] },
    { text: words, attachments: [{ id: two }], names: [{ id: thread, name: "Cups page" }] },
    { text: "", attachments: [{ id: three }] },
  ]);
  expect(h.chat(chief).at(-3)).not.toHaveProperty("names");
});

test("a command, a message that is to wait and all after them stay behind", async () => {
  for (const [text, more] of [
    ["/compact now", {}],
    [second, { delivery: "queue" }],
  ] as const) {
    const { h, chief } = await closed();
    const open = heldOpening(h);
    await start(h, chief);
    await send(h, chief, "With it");
    await send(h, chief, text, more);
    await send(h, chief, "Last");
    await open();
    const { turns, steers } = h.agentOf(chief);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.endsWith(`${first}\n\n${togetherNote}\n\nWith it`)).toBe(true);
    const later = "delivery" in more ? ["Last"] : [text, "Last"];
    expect(steers.map(({ text }) => text)).toEqual(later);
    expect(queueOf(h, chief).map(({ text }) => text)).toEqual([text, "Last"]);
  }
});

test("more than a hundred files, or more words than a message has, do not go together", async () => {
  const { h, chief } = await withFiles();
  const open = heldOpening(h);
  const given = files(h, 110);
  await send(h, chief, first, { delivery: "start", attachments: given.slice(0, 10) });
  for (let at = 10; at < 110; at += 10)
    await send(h, chief, second, { attachments: given.slice(at, at + 10) });
  await open();
  const agent = h.agentOf(chief);
  expect(agent.turnAttachments[0]).toHaveLength(100);
  expect(agent.steers).toHaveLength(1);
  expect(agent.steerAttachments.get(agent.steers[0]!.key)).toHaveLength(10);

  for (const [length, together] of [
    [maxMessageLength - first.length, true],
    [maxMessageLength - first.length + 1, false],
  ] as const) {
    const { h, chief } = await closed();
    const open = heldOpening(h);
    await start(h, chief);
    await send(h, chief, "a".repeat(length));
    await open();
    expect(h.agentOf(chief).turns[0]!.includes(togetherNote)).toBe(together);
    expect(h.agentOf(chief).steers).toHaveLength(together ? 0 : 1);
  }
});

test("a message of another session stays where it is between two of the person", async () => {
  const { h, chief } = await closed({ mode: "auto" });
  const open = heldOpening(h);
  await start(h, chief);
  const words = { session: chief, text: "From elsewhere", delivery: "steer" };
  await h.result("session_send", words, h.caller);
  await send(h, chief, second);
  await open();
  const { turns, steers } = h.agentOf(chief);
  expect(turns[0]).toContain(both);
  expect(turns[0]).not.toContain("From elsewhere");
  expect(steers).toMatchObject([{ text: expect.stringContaining("From elsewhere") }]);
  expect(queueOf(h, chief)).toMatchObject([{ text: "From elsewhere" }]);
});

test("a message after the hand-over goes into the running turn", async () => {
  const { h, chief } = await project({ gatherMs });
  await start(h, chief);
  await wait(h, gatherMs);
  await send(h, chief, second);
  expect(h.agentOf(chief).steers.map(({ text }) => text)).toEqual([second]);
  expect(h.agentOf(chief).turns.at(-1)).not.toContain(togetherNote);
});

test("what waited since an earlier turn neither goes along nor stands in the way", async () => {
  const { h, chief } = await project();
  await start(h, chief, "Hello");
  await send(h, chief, "Old", { delivery: "queue" });
  const stopping = h.sessions.stop({ session: chief });
  h.report(chief, { type: "exited", code: 0, signal: null });
  await stopping;
  const open = heldOpening(h);
  await start(h, chief);
  await send(h, chief, second);
  await open();
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(h.agentOf(chief).turns[0]).toContain(both);
  expect(queueOf(h, chief)).toEqual([{ text: "Old", kind: "follow-up" }]);
});

test("a thread and an ordinary session neither wait nor join", async () => {
  const { h, chief } = await project({ gatherMs });
  const [part] = await addParts(h, chief, "One");
  const thread = await launchPart(h, chief, part!);
  await h.end(thread);
  for (const session of [thread, h.start()]) {
    h.agent.failures.hold = undefined;
    if (session === thread) h.report(thread, { type: "exited", code: 0, signal: null });
    const open = heldOpening(h);
    await start(h, session);
    await send(h, session, second);
    await open();
    expect(h.agentOf(session).turns.at(-1)).toContain(first);
    expect(h.agentOf(session).turns.at(-1)).not.toContain(second);
    expect(h.agentOf(session).steers.map(({ text }) => text)).toEqual([second]);
    await h.end(session);
  }
});

test("a turn that began with news takes a message as a running one does", async () => {
  const { h, chief } = await project({ gatherMs });
  const [part] = await addParts(h, chief, "One");
  const thread = await launchPart(h, chief, part!);
  h.report(chief, { type: "exited", code: 0, signal: null });
  const before = h.chat(chief).length;
  const open = heldOpening(h);
  await h.end(thread, "Done.");
  await h.wake();
  expect(h.chat(chief)).toHaveLength(before + 1);
  await send(h, chief, second);
  await open();
  const { turns, steers } = h.agentOf(chief);
  expect(turns).toHaveLength(1);
  expect(turns[0]).not.toContain(second);
  expect(steers.map(({ text }) => text)).toEqual([second]);
});

test("a command, and a message that waited, go at once", async () => {
  const { h, chief } = await project({ gatherMs });
  await start(h, chief, "/plan it");
  expect(h.agentOf(chief).turns).toHaveLength(2);
  await send(h, chief, "Later", { delivery: "queue" });
  await h.end(chief);
  expect(h.agentOf(chief).turns).toHaveLength(3);
  expect(h.agentOf(chief).turns.at(-1)).toContain("Later");
});

test("an agent that takes nothing during a turn gets both too", async () => {
  const { h, chief } = await closed();
  Object.assign(h.agent.adapter.capabilities, { steer: false });
  const open = heldOpening(h);
  await start(h, chief);
  await send(h, chief, second, { delivery: "queue" });
  await open();
  expect(h.agentOf(chief).turns[0]).toContain(both);
  expect(queueOf(h, chief)).toEqual([]);
  await send(h, chief, "Later", { delivery: "queue" });
  expect(queueOf(h, chief)).toMatchObject([{ text: "Later" }]);
});

test("an agent that ends before it took the turn is followed by one that gets all", async () => {
  const { h, chief } = await project({ gatherMs });
  await start(h, chief);
  await send(h, chief, second);
  await wait(h, gatherMs);
  expect(h.agentOf(chief).turns.at(-1)).toContain(both);
  await send(h, chief, "And who tests it?");
  expect(h.agentOf(chief).steers).toHaveLength(1);
  h.report(chief, { type: "exited", code: 1, signal: null });
  await settle();
  const { turns, steers } = h.agentOf(chief);
  expect(turns).toHaveLength(1);
  expect(turns[0]).toContain(`${both}\n\nAnd who tests it?`);
  expect(steers).toEqual([]);
  expect(said(h, chief).slice(-3)).toEqual([first, second, "And who tests it?"]);
  expect(queueOf(h, chief)).toEqual([]);
});

test.each([
  { accepted: false, three: false },
  { accepted: false, three: true },
  { accepted: true, three: true },
])("a server that ends after the hand-over: %o", async ({ accepted, three }) => {
  const { h, chief } = await closed();
  const open = heldOpening(h);
  await start(h, chief);
  await send(h, chief, second);
  if (three) await send(h, chief, "And who tests it?");
  await open();
  h.report(chief, { type: "reference", reference: "chat" });
  const all = three ? `${both}\n\nAnd who tests it?` : both;
  expect(h.agentOf(chief).turns[0]!.endsWith(all)).toBe(true);
  if (accepted) h.report(chief, { type: "turn-accepted" });
  await tick();

  const after = setup({ db: h.db, gatherMs });
  await after.wake(goOnAfterMs);
  const { turns, steers } = after.agentOf(chief);
  expect(turns).toHaveLength(1);
  const times = (text: string) => turns[0]!.split(text).length - 1;
  expect([times(first), times(second)]).toEqual(accepted ? [0, 0] : [1, 1]);
  if (!accepted) expect(turns[0]!.endsWith(all)).toBe(true);
  expect(steers).toEqual([]);
  expect(queueOf(after, chief)).toEqual([]);
  expect(said(after, chief).filter((text) => text === second)).toHaveLength(1);
});

test("a joined message has no quick reply, and one for the running turn has", async () => {
  const { h, chief } = await project({ gatherMs, features: ["quick-replies"] });
  await h.ask("settings.update", { quickReplies: { test: true } });
  Object.assign(h.agent.adapter, { tools: "http", copies: true, onlyTools: true });
  const quick = { quickReply: true };
  const opened = h.agent.opened.length;
  await start(h, chief);
  await send(h, chief, second, quick);
  await wait(h, gatherMs);
  expect(h.agentOf(chief).turns.at(-1)).toContain(both);
  await wait(h, gatherMs);
  expect(h.agent.opened).toHaveLength(opened);
  await send(h, chief, "How is it going?", quick);
  expect(h.agentOf(chief).steers[0]!.text).toContain("short reply");
});

test("a turn that cannot start keeps what had joined in the chat and the rest in the queue", async () => {
  const { h, chief } = await closed();
  h.agent.failures.open = new Error("No connection");
  const open = heldOpening(h);
  await start(h, chief);
  await send(h, chief, second);
  await open();
  expect(h.data(chief).state).toBe("error");
  expect(queueOf(h, chief)).toEqual([{ text: second, kind: "follow-up" }]);
  expect(said(h, chief).at(-1)).toBe(first);
});

/** Sends a message to an agent that refuses it. */
async function refuse(h: Harness, session: string, text: string, more: object = {}) {
  h.agent.failures.turn = new Error("Sign in first");
  await send(h, session, text, { delivery: "start", ...more });
  h.agent.failures.turn = undefined;
  expect(h.data(session).state).toBe("error");
}

/** Sends two messages together to a new agent. */
async function sendBoth(h: Harness, session: string, more: object = {}) {
  const open = heldOpening(h);
  await start(h, session);
  await send(h, session, second, more);
  await open();
  expect(said(h, session).slice(-2)).toEqual([first, second]);
  expect(queueOf(h, session)).toEqual([]);
}

async function refuseBoth(h: Harness, session: string, more?: object) {
  h.agent.failures.turn = new Error("Sign in first");
  await sendBoth(h, session, more);
  h.agent.failures.turn = undefined;
  expect(h.data(session).state).toBe("error");
}

test("after an agent refused both, the last one sent again brings the first, once", async () => {
  const { h, chief } = await closed();
  await refuseBoth(h, chief);
  await refuse(h, chief, second);
  await start(h, chief, second);
  const { turns, messageStarts } = h.agentOf(chief);
  expect(turns).toHaveLength(1);
  expect(turns[0]!.endsWith(both)).toBe(true);
  expect(turns[0]!.slice(messageStarts[0])).toBe(second);
  expect(turns[0]!.split(first)).toHaveLength(2);
  await h.end(chief, "Three, and plan.md.");
  await start(h, chief, "Thanks");
  expect(turns.at(-1)).not.toContain(first);
  expect(h.failed).toEqual([]);
});

test("after an agent refused both, any other message brings them too", async () => {
  const { h, chief } = await closed();
  await refuseBoth(h, chief);
  await refuse(h, chief, "Are you there?");
  await start(h, chief, "Hello?");
  expect(h.agentOf(chief).turns).toHaveLength(1);
  expect(h.agentOf(chief).turns[0]!.endsWith(`${both}\n\nAre you there?\n\nHello?`)).toBe(true);
});

test("a command and a server that starts again leave what was refused for the next", async () => {
  const { h, chief } = await closed();
  await refuseBoth(h, chief);
  await start(h, chief, "/plan it");
  expect(h.agentOf(chief).turns).toEqual([expect.not.stringContaining(first)]);
  await h.end(chief, "Planned.");
  await h.sessions.close();

  const after = setup({ db: h.db });
  await start(after, chief, second);
  expect(after.agentOf(chief).turns[0]!.endsWith(both)).toBe(true);
});

test("a server that ended before the agent refused both hands them over once", async () => {
  const { h, chief } = await closed();
  await sendBoth(h, chief);

  const after = setup({ db: h.db });
  after.agent.failures.turn = new Error("Sign in first");
  await after.wake(goOnAfterMs);
  after.agent.failures.turn = undefined;
  expect(after.data(chief).state).toBe("error");
  await start(after, chief, second);
  const { turns } = after.agentOf(chief);
  expect(turns).toHaveLength(1);
  expect(turns[0]!.endsWith(both)).toBe(true);
  expect(turns[0]!.split(first)).toHaveLength(2);
});

test("an agent that ends as soon as it opened has not taken them", async () => {
  const { h, chief } = await closed();
  await sendBoth(h, chief);
  h.report(chief, { type: "exited", code: 1, signal: null });
  await settle();
  expect(h.data(chief).state).toBe("error");
  await start(h, chief, second);
  expect(h.agentOf(chief).turns[0]!.endsWith(both)).toBe(true);
});

test.each<[string, AdapterEvent]>([
  ["it said so", { type: "turn-accepted" }],
  [
    "it began to work",
    {
      type: "item-added",
      key: "thought",
      content: { kind: "thinking", text: "Days", streaming: false },
    },
  ],
])("what an agent took does not come again after it failed: %s", async (_, event) => {
  const { h, chief } = await closed();
  await sendBoth(h, chief);
  h.report(chief, event);
  h.report(chief, { type: "turn-ended", outcome: "failed", error: "Overloaded" });
  await start(h, chief, second);
  expect(h.agentOf(chief).turns).toHaveLength(2);
  expect(h.agentOf(chief).turns[1]).not.toContain(first);
});

test("news that is refused too leaves both, with their files, for the next message", async () => {
  const { h, chief } = await withFiles();
  const [part] = await addParts(h, chief, "One");
  const thread = await launchPart(h, chief, part!);
  await refuseBoth(h, chief, { attachments: files(h, 1) });
  h.agent.failures.turn = new Error("Sign in first");
  await h.end(thread, "The page is done.");
  await h.wake(5 * 60_000);
  h.agent.failures.turn = undefined;
  expect(h.chat(chief).at(-1)).toHaveProperty("news");
  await start(h, chief, "Hello?");
  const { turns, turnAttachments } = h.agentOf(chief);
  expect(turns).toHaveLength(1);
  expect(turns[0]).toContain(both);
  expect(turns[0]!.split(first)).toHaveLength(2);
  expect(turnAttachments[0]).toHaveLength(1);
});

test("a message that the person takes back does not come again, and those before it do", async () => {
  const h = setup();
  Object.assign(h.agent.adapter, { copies: true });
  const { chief } = await begin(h);
  h.report(chief, { type: "reference", reference: "chief" });
  h.report(chief, { type: "point", point: { after: "beginning" } });
  await h.end(chief);
  h.report(chief, { type: "exited", code: 0, signal: null });
  await refuseBoth(h, chief);
  await refuse(h, chief, "Never mind");
  const [one, , three] = h.chat(chief).slice(-3);
  await refuse(h, chief, "Go on", { replaces: three!.id });
  await start(h, chief, "Go on");
  const { turns } = h.agentOf(chief);
  expect(turns).toHaveLength(1);
  expect(turns[0]!.endsWith(`${both}\n\nGo on`)).toBe(true);
  h.report(chief, { type: "turn-ended", outcome: "failed", error: "Overloaded" });
  await start(h, chief, "Only this", { replaces: one!.id });
  expect(h.agentOf(chief).turns.at(-1)).toContain("Only this");
  expect(h.agentOf(chief).turns.at(-1)).not.toContain(first);
  expect(h.agentOf(chief).turns.at(-1)).not.toContain(second);
});

test.each([true, false])("a stop before the agent took them: %s", async (before) => {
  const { h, chief } = await closed();
  if (before) h.agent.failures.holdTurn = new Promise(() => {});
  await sendBoth(h, chief);
  h.agent.failures.holdTurn = undefined;
  const stopping = h.sessions.stop({ session: chief });
  h.report(chief, { type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await start(h, chief, "Go on");
  expect(h.agentOf(chief).turns.at(-1)!.includes(both)).toBe(before);
});

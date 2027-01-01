import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { AttachmentStore } from "../attachments/store.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import type { EventData, KnownItem, MethodName, Result, SideChat } from "@whaleshark/protocol";
import { OnlyToolsError, type AdapterEvent, type AgentAdapter } from "../adapter.ts";
import { CodexMapping, type MappingSink } from "../codex-mapping.ts";
import { scheduleDelivery } from "../schedules/delivery.ts";
import { sender } from "../sessions.ts";
import { missionNews } from "../missions/link.ts";
import { commandApproval } from "../sessions-test-support.ts";
import type { Handlers } from "../methods.ts";
import { memoryDatabase, setupHandlers } from "../test-connection.ts";
import { TestClock, testAdapter } from "../test-sessions.ts";
import type { ToolSessions } from "../tools/catalogue.ts";
import {
  brokeOutText,
  chatGoneText,
  nothingToCopyText,
  restoreMs,
  unwatchedCloseMs,
} from "./side-chats.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const project = "7f0c1c1e-2f64-4f0e-9d0b-6f1f3c5f4a11";
const stops: (() => Promise<void>)[] = [];

async function shutdown() {
  for (const stop of stops.splice(0)) await stop();
}

afterEach(shutdown);

function setup({
  db = memoryDatabase(),
  agent = testAdapter(),
  adapter = {},
  clock = new TestClock(),
  dataDir,
  log,
  multiple = false,
}: {
  multiple?: boolean;
  db?: ReturnType<typeof memoryDatabase>;
  agent?: ReturnType<typeof testAdapter>;
  adapter?: Partial<AgentAdapter>;
  clock?: TestClock;
  dataDir?: string;
  log?: (line: string) => void;
} = {}) {
  db.prepare(
    "INSERT OR IGNORE INTO projects (id, name, path, trust) VALUES (?, 'api', '/srv/api', 'trusted')",
  ).run(project);
  const grants: { session: string; revoked: boolean }[] = [];
  let readTools!: () => ToolSessions;
  const handlers = setupHandlers({
    virtualFolders: ["/srv/api"],
    db,
    dataDir,
    log,
    sessionClock: clock,
    onTools: (options) => {
      readTools = options.sessions;
    },
    environment: async () => ({ PATH: "/usr/bin" }),
    adapters: [
      {
        ...agent.adapter,
        tools: "http",
        copies: true,
        onlyTools: true,
        ...adapter,
      } as AgentAdapter,
    ],
    grant: (session) => {
      const grant = { session, revoked: false };
      grants.push(grant);
      return {
        tools: {
          url: "http://127.0.0.1:1/mcp",
          token: "t",
          preAllowed: ["read_file"],
          servers: [],
        },
        revoke: () => (grant.revoked = true),
      };
    },
    onStop: (stop) => stops.push(stop),
  });
  function device(capable: boolean) {
    const events: { name: string; data: unknown }[] = [];
    const subscriptions = new Map<string, () => void>();
    const call = {
      features: ["quick-replies", ...(capable ? ["side-chat-list"] : [])],
      sendEvent: (name: string, data: unknown) => events.push({ name, data }),
      subscriptions: () => [...subscriptions.keys()],
      subscribe: (name: string, end: () => void) => subscriptions.set(name, end),
      unsubscribe: (name: string) => {
        subscriptions.get(name)?.();
        subscriptions.delete(name);
      },
    } as unknown as Parameters<Handlers["timeline.subscribe"]>[1];
    const ask = async <N extends MethodName>(name: N, params: object) => {
      const handler = handlers[name] as (params: object, from: typeof call) => unknown;
      return (await handler(params, call)) as Result<N>;
    };
    return { ask, call, events };
  }
  const { ask, call, events } = device(multiple);
  const open = async (session: string, replace?: string) => {
    const { chat } = await ask("sideChats.open", {
      session,
      ...(replace && { fresh: true, replace }),
    });
    await tick();
    return chat;
  };
  const send = async (chat: string, text = "Why?") => {
    await ask("sideChats.send", { chat, text });
    await tick();
  };
  const items = async (session: string) =>
    (await ask("timeline.fetch", { session })).items as KnownItem[];
  const states = () =>
    events
      .filter(({ name }) => name === "sideChats.changed")
      .map(({ data }) => data as EventData<"sideChats.changed">);
  const session = async () => {
    const { id } = (await ask("sessions.start", { project, agent: agent.adapter.id })).session;
    await ask("sessions.send", { session: id, text: "Build it" });
    await tick();
    agent.report({ type: "reference", reference: "conversation-1" });
    agent.report({ type: "turn-ended", outcome: "done" });
    await tick();
    return id;
  };
  return {
    events,
    call,
    device,
    db,
    clock,
    agent,
    grants,
    tools: readTools(),
    handlers,
    ask,
    open,
    send,
    items,
    states,
    session,
  };
}

const says = (text: string): AdapterEvent => ({
  type: "item-added",
  key: "a",
  content: { kind: "agent", author: "Test agent", model: null, text, streaming: false },
});
const uses = (name: string, status = "done", input = '{"path":"src/a.ts"}'): AdapterEvent => ({
  type: "item-added",
  key: name + status,
  content: {
    kind: "tool",
    status,
    duration: 1,
    tool: { kind: "other", name, summary: null, input, output: null, outputTruncated: false },
  },
});
const command: AdapterEvent = {
  type: "item-added",
  key: "c",
  content: {
    kind: "tool",
    status: "done",
    duration: 1,
    tool: { kind: "command", command: "rm x", output: null, outputTruncated: false, exitCode: 0 },
  },
};
const done: AdapterEvent = { type: "turn-ended", outcome: "done" };

function codexReply(sink: MappingSink, activity: "mark" | "call", title = "Read the map") {
  const mapping = new CodexMapping(sink);
  mapping.threadOpened("thread", "model");
  mapping.turnStarting();
  mapping.turnStarted("turn");
  const completed = (item: object) =>
    mapping.notification("item/completed", { threadId: "thread", turnId: "turn", item });
  if (activity === "mark")
    completed({
      type: "agentMessage",
      id: "m",
      text: `::browser-complete{title=${JSON.stringify(title)}}`,
    });
  else
    completed({
      type: "dynamicToolCall",
      id: "m",
      tool: "Browser",
      status: "completed",
      fromMark: true,
    });
  completed({ type: "agentMessage", id: "a", text: "Go north." });
  mapping.notification("turn/completed", {
    threadId: "thread",
    turn: { id: "turn", status: "completed" },
  });
}

test.each(["mark", "call"] as const)("a Codex browser %s in a side chat", async (activity) => {
  const { agent, open, send, items, session } = setup();
  const chat = await open(await session());
  await send(chat.id);
  codexReply(agent.last().options, activity);
  if (activity === "call") {
    expect(agent.last().closes).toBe(1);
    expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "turn-end", error: brokeOutText });
  } else {
    expect(agent.last().closes).toBe(0);
    expect(await items(chat.id)).toMatchObject([
      { kind: "user" },
      { kind: "tool", status: "done", tool: { name: "Browser", summary: "Read the map" } },
      { kind: "agent", text: "Go north." },
    ]);
  }
});

test.each([
  { action: "trimming", value: "night-ferry-42\n" },
  { action: "shortening", value: "night-ferry-42".repeat(20) },
])("a side chat cleans the original's secrets from a title before $action", async ({ value }) => {
  const { agent, ask, id, items, open, send, tools } = await working();
  const chat = await open(id);
  await send(chat.id);
  const supplied = tools.askForSecret(
    id,
    { label: "Token", reason: null },
    new AbortController().signal,
  );
  const request = (await items(id)).at(-1)!.id;
  await ask("sessions.answer", { session: id, request, answer: { kind: "secret", value } });
  await supplied;
  codexReply(agent.last().options, "mark", `Checked ${value}`);
  expect((await items(chat.id))[1]).toMatchObject({
    kind: "tool",
    tool: { name: "Browser", summary: "Checked [secret]" },
  });
});

test("a question in a side chat links only to answers in that chat", async () => {
  const { session, agent, ask, open, items, send } = setup();
  const chat = await open(await session());
  await send(chat.id);
  agent.report(says("Because."));
  agent.report(done);
  await tick();
  const answer = (await items(chat.id)).at(-1)!;
  const link = { item: answer.id, seq: answer.seq, start: 0, end: 9 };
  const text = "> Because\n\n> A\n\nWhen?";
  await ask("sideChats.send", {
    chat: chat.id,
    text,
    quotes: [link, { item: "gone", seq: 1, start: 11, end: 14 }],
  });
  await tick();
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "user", text, quotes: [link] });
  expect(agent.last().turns.at(-1)?.endsWith(text)).toBe(true);
});

test("a copy without saved usage inherits the imported reference baseline", async () => {
  const { agent, db, session, open } = setup();
  const id = await session();
  db.prepare("INSERT INTO cli_usage VALUES (?,?,?)").run(agent.adapter.id, "conversation-1", 1);
  await open(id);
  expect(agent.last().options).toMatchObject({
    copyOf: { reference: "conversation-1" },
    imported: true,
  });
});

test("a side chat is a copy held to the reading tools, and the session never sees it", async () => {
  const { agent, ask, open, send, items, session, grants } = setup();
  const id = await session();
  const before = await items(id);
  await ask("sessions.setMode", { session: id, mode: "full-access" });
  const chat = await open(id);
  expect(chat).toMatchObject({ session: id, working: false, empty: true, deleted: false });
  expect(agent.last().options).toMatchObject({
    sessionId: chat.id,
    folder: "/srv/api",
    onlyTools: true,
    copyOf: { reference: "conversation-1" },
    tools: { preAllowed: ["read_file"] },
  });
  expect(agent.last().options.reference).toBeUndefined();
  expect(grants.at(-1)).toMatchObject({ session: chat.id });
  await send(chat.id, "/compact this?");
  expect(agent.last().turns).toEqual([
    expect.stringMatching(/^\[Side chat\].*\n\n\/compact this\?$/s),
  ]);
  agent.report(uses("mcp__whaleshark__read_file"));
  agent.report(says("Because."));
  agent.report(done);
  expect(await items(chat.id)).toMatchObject([
    { kind: "user", text: "/compact this?" },
    { kind: "tool", tool: { kind: "read", path: "src/a.ts" } },
    { kind: "agent", text: "Because." },
  ]);
  expect((await items(id)).slice(0, before.length)).toEqual(before);
  expect(JSON.stringify(await items(id))).not.toContain("Because.");
});

test("it works while the session works, and neither stops the other", async () => {
  const { agent, ask, open, send, items, session } = setup();
  const id = await session();
  await ask("sessions.send", { session: id, text: "More" });
  await tick();
  const work = agent.last();
  const chat = await open(id);
  await send(chat.id);
  const aside = agent.last();
  expect(aside).not.toBe(work);
  expect(aside.turns[0]).toContain("The session is at work now");
  aside.options.report(says("Aside"));
  aside.options.report(done);
  expect(work).toMatchObject({ interrupts: 0, closes: 0 });
  work.options.report(says("Work"));
  expect((await items(id)).at(-1)).toMatchObject({ kind: "user", text: "More" });
  work.options.report(done);
  expect((await items(id)).at(-1)).toMatchObject({ kind: "agent", text: "Work" });
});

test.each([
  ["a command", command],
  ["a tool of another server", uses("mcp__mail__send")],
  ["a tool of ours that a side chat does not have", uses("mcp__whaleshark__session_send")],
  ["a request", { type: "request", key: "r", details: {} } as AdapterEvent],
])("%s stops the agent and fails the answer", async (_, event) => {
  const { agent, open, send, items, session, grants } = setup();
  const chat = await open(await session());
  await send(chat.id);
  agent.report(event);
  expect(agent.last().closes).toBe(1);
  expect(grants.at(-1)!.revoked).toBe(true);
  expect(await items(chat.id)).toMatchObject([
    { kind: "user" },
    { kind: "turn-end", outcome: "failed", error: brokeOutText },
  ]);
});

test("a call that was refused does no harm", async () => {
  const { agent, open, send, items, session } = setup();
  const chat = await open(await session());
  await send(chat.id);
  agent.report(uses("Write", "declined"));
  agent.report(done);
  expect(agent.last().closes).toBe(0);
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "tool", status: "declined" });
});

test("an agent that cannot show that it only reads does not answer", async () => {
  const { agent, open, send, items, session } = setup();
  const id = await session();
  agent.failures.open = new Error("It kept a tool of its own.");
  const chat = await open(id);
  await send(chat.id);
  expect(await items(chat.id)).toMatchObject([
    { kind: "user" },
    { kind: "turn-end", outcome: "failed", error: "It kept a tool of its own." },
  ]);
});

test("a chat is kept when it closes, and goes on in its own conversation", async () => {
  const { agent, clock, ask, open, send, session, db } = setup();
  const id = await session();
  const chat = await open(id);
  await ask("timeline.subscribe", { session: chat.id });
  await send(chat.id);
  agent.report({ type: "reference", reference: "copy-1" });
  agent.report(says("One"));
  agent.report(done);
  clock.advance(unwatchedCloseMs);
  expect(agent.last().closes).toBe(0);
  await ask("timeline.unsubscribe", { session: chat.id });
  clock.advance(unwatchedCloseMs);
  expect(agent.last().closes).toBe(1);
  const count = agent.opened.length;
  expect(await open(id)).toMatchObject({ id: chat.id, empty: false });
  expect(agent.opened).toHaveLength(count + 1);
  expect(agent.last().options).toMatchObject({ reference: "copy-1", onlyTools: true });
  expect(agent.last().options.copyOf).toBeUndefined();
  await send(chat.id, "And?");
  expect(agent.last().turns[0]).toMatch(/^\[Side chat, read only\..*\]\n\nAnd\?$/);
  const again = setup({ db });
  expect(await again.open(id)).toMatchObject({ id: chat.id, working: false });
  expect((await again.items(chat.id)).at(-1)).toMatchObject({
    kind: "turn-end",
    outcome: "interrupted",
  });
});

test.each(["before", "after"])(
  "a restart during the first answer resumes the copy reported %s sending",
  async (when) => {
    const { agent, open, send, session, db } = setup();
    const id = await session();
    const chat = await open(id);
    const copy = { type: "reference", reference: "copy-1" } as const;
    if (when === "before") agent.report(copy);
    await send(chat.id);
    if (when === "after") agent.report(copy);
    agent.report(says("So far"));
    await shutdown();

    const again = setup({ db });
    expect(await again.open(id)).toMatchObject({ id: chat.id, working: false });
    expect(await again.items(chat.id)).toMatchObject([
      { kind: "user", text: "Why?" },
      { kind: "agent", text: "So far" },
      { kind: "turn-end", outcome: "interrupted" },
    ]);
    expect(again.agent.last().options.reference).toBe("copy-1");
    expect(again.agent.last().options.copyOf).toBeUndefined();
  },
);

test.each([true, false])(
  "a side chat on an unused session copy keeps its cutoff (asks first: %s)",
  async (first) => {
    const { session, ask, open, send, items, agent } = setup();
    const original = await session();
    const source = agent.last();
    const { session: copy } = await ask("sessions.copy", {
      session: original,
      item: (await items(original))[0]!.id,
    });
    const chat = await open(copy);
    if (first) await send(chat.id);
    await ask("sessions.send", { session: original, text: "More" });
    await tick();
    if (first) {
      expect(source.turns).toHaveLength(1);
      agent.report({ type: "reference", reference: "side" });
      await tick();
      expect(source.turns.at(-1)).toBe("More");
      return;
    }
    await send(chat.id);
    source.options.report({ type: "point", point: { before: "more" } });
    await tick();
    expect(agent.last().options.copyOf).toEqual({
      reference: "conversation-1",
      upTo: { before: "more" },
    });
  },
);

test.each([true, false])(
  "the first question skips a slow copy made before the latest answer (refresh %s)",
  async (refresh) => {
    const { agent, ask, open, send, session } = setup();
    const id = await session();
    await ask("sessions.send", { session: id, text: "More" });
    await tick();
    const main = agent.last();
    let release = () => {};
    agent.failures.hold = new Promise((resolve) => (release = resolve));
    const chat = await open(id);
    main.options.report(says("The build passed"));
    main.options.report({ type: "turn-ended", outcome: "done" });
    await tick();
    if (refresh) await open(id);
    const held = agent.opens.held;
    const before = agent.opened.length;
    await send(chat.id);
    release();
    await tick();
    expect(held).toBe(refresh ? 2 : 1);
    const copies = agent.opened.slice(before);
    expect(copies[0]).toMatchObject({ closes: 1, turns: [] });
    expect(copies[1]?.turns).toEqual([expect.stringContaining("Why?")]);
  },
);

test("an unused copy is made anew when the session went on", async () => {
  const { agent, ask, open, session } = setup();
  const id = await session();
  const chat = await open(id);
  const copy = agent.last();
  await open(id);
  expect(agent.last()).toBe(copy);
  await ask("sessions.rename", { session: id, title: "Other" });
  await ask("sessions.send", { session: id, text: "More" });
  await tick();
  expect(await open(id)).toMatchObject({ id: chat.id });
  expect(copy.closes).toBe(1);
  expect(agent.last()).not.toBe(copy);
});

test("stop ends the answer, also while the agent starts", async () => {
  const { agent, clock, ask, open, send, items, session } = setup();
  const id = await session();
  const chat = await open(id);
  await send(chat.id);
  await ask("sideChats.stop", { chat: chat.id });
  expect(agent.last().interrupts).toBe(1);
  agent.report({ type: "turn-ended", outcome: "interrupted" });
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
  await send(chat.id);
  await ask("sideChats.stop", { chat: chat.id });
  clock.advance(5000);
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
  expect(agent.last().closes).toBe(1);
  let release = () => {};
  agent.failures.hold = new Promise((resolve) => (release = resolve));
  await send(chat.id);
  await ask("sideChats.stop", { chat: chat.id });
  release();
  await tick();
  await tick();
  expect(agent.last()).toMatchObject({ turns: [], closes: 1 });
});

test("a second question waits for the answer", async () => {
  const { ask, open, send, session } = setup();
  const chat = await open(await session());
  await send(chat.id);
  await expect(ask("sideChats.send", { chat: chat.id, text: "Now?" })).rejects.toMatchObject({
    code: "session_busy",
  });
});

test("deleting can be undone, and a new chat takes the place of the old one", async () => {
  const { agent, clock, ask, open, send, items, session } = setup();
  const id = await session();
  const first = await open(id);
  await send(first.id);
  agent.report(done);
  const second = await open(id, first.id);
  expect(second.id).not.toBe(first.id);
  await expect(ask("sideChats.send", { chat: first.id, text: "?" })).rejects.toMatchObject({
    code: "not_found",
  });
  clock.advance(restoreMs);
  const restored = (await ask("sideChats.restore", { chat: first.id })).chat;
  expect(restored).toMatchObject({ id: first.id, deleted: false, empty: false });
  expect((await open(id)).id).toBe(first.id);
  expect(await items(first.id)).toContainEqual(expect.objectContaining({ text: "Why?" }));
  await expect(ask("sideChats.restore", { chat: second.id })).rejects.toMatchObject({
    code: "not_found",
  });
  await ask("sideChats.delete", { chat: first.id });
  clock.advance(restoreMs + 1);
  const third = await open(id);
  await send(third.id);
  await ask("sideChats.delete", { chat: third.id });
  expect(await items(first.id)).toMatchObject([{ kind: "user", text: "Why?" }]);
});

test("a stale replacement leaves another device's question running", async () => {
  const { agent, ask, open, send, items, session } = setup();
  const id = await session();
  const phone = await open(id);
  const desktop = await open(id);
  const next = { session: id, fresh: true };
  const { chat } = await ask("sideChats.open", { ...next, replace: desktop.id });
  await send(chat.id);
  await expect(ask("sideChats.open", { ...next, replace: phone.id })).rejects.toMatchObject({
    code: "conflict",
  });
  expect(await open(id)).toMatchObject({ id: chat.id, working: true });
  agent.report(says("Still here."));
  agent.report(done);
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "agent", text: "Still here." });
  const { chat: fromOldApp } = await ask("sideChats.open", next);
  expect(fromOldApp.id).not.toBe(chat.id);
});

test("expired undo leaves the newer empty chat in place", async () => {
  const { agent, clock, ask, open, send, items, session } = setup();
  const id = await session();
  const first = await open(id);
  await send(first.id);
  agent.report(done);
  await ask("sideChats.delete", { chat: first.id });
  const second = await open(id);
  clock.advance(restoreMs + 1);
  await expect(ask("sideChats.restore", { chat: first.id })).rejects.toMatchObject({
    code: "not_found",
  });
  expect((await open(id)).id).toBe(second.id);
  expect(await items(second.id)).toEqual([]);
});

test("undo leaves a newer chat answering its question", async () => {
  const { agent, ask, open, send, items, session } = setup();
  const id = await session();
  const first = await open(id);
  await send(first.id);
  agent.report(done);
  await ask("sideChats.delete", { chat: first.id });
  const second = await open(id);
  await send(second.id);
  const undo = () => ask("sideChats.restore", { chat: first.id });
  await expect(undo()).rejects.toMatchObject({ code: "conflict" });
  expect(await open(id)).toMatchObject({ id: second.id, working: true });
  agent.report(says("Still here."));
  agent.report(done);
  expect((await items(second.id)).at(-1)).toMatchObject({ kind: "agent", text: "Still here." });
  await expect(undo()).rejects.toMatchObject({ code: "conflict" });
});

test("a follower sees an answer finish between opening and subscribing", async () => {
  const { agent, ask, open, send, session, states } = setup();
  const id = await session();
  const chat = await open(id);
  await send(chat.id);
  expect(await open(id)).toMatchObject({ id: chat.id, working: true });
  agent.report(says("Done."));
  agent.report(done);
  await ask("timeline.subscribe", { session: chat.id });
  expect(states()).toEqual([{ ...chat, empty: false, working: false }]);
});

test("a follower is told of each change of the chat", async () => {
  const { agent, ask, open, send, session, states } = setup();
  const chat = await open(await session());
  await ask("timeline.subscribe", { session: chat.id });
  await send(chat.id);
  agent.report(done);
  await ask("sideChats.delete", { chat: chat.id });
  await ask("sideChats.restore", { chat: chat.id });
  const seen = states().map(({ working, empty, deleted }: SideChat) => ({
    working,
    empty,
    deleted,
  }));
  expect(seen).toEqual([
    { working: false, empty: true, deleted: false },
    { working: true, empty: false, deleted: false },
    { working: false, empty: false, deleted: false },
    { working: false, empty: false, deleted: true },
    { working: false, empty: false, deleted: false },
  ]);
});

test("its cost counts for the session, once, and not against the session's own count", async () => {
  const { agent, db, open, send, session } = setup();
  const id = await session();
  const chat = await open(id);
  const usage = {
    type: "usage",
    model: "small",
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: null,
    cost: 7,
  } as const;
  agent.report({ type: "reference", reference: "copy-1" });
  for (const text of ["One", "Two"]) {
    await send(chat.id, text);
    agent.report({ ...usage, totals: { small: usage } } as unknown as AdapterEvent);
    agent.report(done);
  }
  const rows = db.prepare("SELECT session_id, turn_seq, cost_micros, at FROM usage").all();
  expect(rows).toMatchObject([
    { session_id: id, turn_seq: -1, cost_micros: 7 },
    { session_id: id, turn_seq: -2, cost_micros: 7 },
  ]);
  expect(rows.every((row) => row.at !== null)).toBe(true);
  expect(db.prepare("SELECT usage_so_far FROM sessions").get()!.usage_so_far).toBeNull();
  expect(db.prepare("SELECT * FROM side_chat_copies").all()).toEqual([
    { agent: "test", agent_reference: "copy-1" },
  ]);
});

test("it ends with its session", async () => {
  const { agent, ask, open, send, items, session, db } = setup();
  const id = await session();
  const chat = await open(id);
  await send(chat.id);
  await ask("sessions.archive", { session: id, archived: true });
  expect(agent.last().closes).toBe(1);
  await expect(ask("sideChats.open", { session: id })).rejects.toMatchObject({
    code: "session_archived",
  });
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
  await ask("sessions.archive", { session: id, archived: false });
  expect((await open(id)).id).toBe(chat.id);
  await ask("projects.remove", { id: project });
  await expect(items(chat.id)).rejects.toMatchObject({ code: "not_found" });
  expect(db.prepare("SELECT count(*) AS n FROM side_chat_items").get()!.n).toBe(0);
});

test("a session with nothing to copy, and an agent that cannot be held, have none", async () => {
  const { ask } = setup();
  const start = async (from: typeof ask) =>
    (await from("sessions.start", { project, agent: "test" })).session.id;
  await expect(ask("sideChats.open", { session: await start(ask) })).rejects.toThrow(
    nothingToCopyText,
  );
  const other = setup({ adapter: { onlyTools: undefined } });
  const { agents } = await other.ask("agents.list", {});
  expect(agents[0]!.capabilities).toMatchObject({ sideChat: false });
  await expect(other.open(await other.session())).rejects.toMatchObject({ code: "not_allowed" });
  expect((await ask("agents.list", {})).agents[0]!.capabilities).toMatchObject({ sideChat: true });
});

const killed: AdapterEvent = { type: "exited", code: null, signal: "SIGTERM" };

test("an agent that did not start says why, and not that it was stopped", async () => {
  const reason = new OnlyToolsError("Test agent", "it has other MCP servers");
  let starts = false;
  const agent = testAdapter();
  const { open, send, items, session } = setup({
    agent,
    adapter: {
      open: async (options) => {
        if (starts || !options.onlyTools) return agent.adapter.open(options);
        options.report(killed);
        throw reason;
      },
    },
  });
  const chat = await open(await session());
  await send(chat.id);
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "turn-end", error: reason.message });
  starts = true;
  await send(chat.id);
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "user" });
});

test("why an agent did not start names no secret of the person", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "whaleshark-side-chats-"));
  stops.push(async () => rmSync(dataDir, { recursive: true }));
  const agent = testAdapter();
  const log: string[] = [];
  const { ask, open, send, items, session } = setup({
    agent,
    dataDir,
    log: (line) => log.push(line),
    adapter: {
      open: async (options) => {
        if (!options.onlyTools) return agent.adapter.open(options);
        options.report(killed);
        throw new Error(`refused ${options.env.LOOKUP_KEY}`);
      },
    },
  });
  await ask("agents.setSecret", { agent: "test", name: "LOOKUP_KEY", value: "zebra-crossing-41" });
  const chat = await open(await session());
  await send(chat.id);
  expect((await items(chat.id)).at(-1)).toMatchObject({ error: "refused [secret]" });
  expect(log).toContainEqual(expect.stringMatching(/did not start: refused \[secret\]$/));
  expect(log.join()).not.toContain("zebra");
});

test("an agent that ended just before it was open fails the question", async () => {
  const agent = testAdapter();
  const { open, send, items, session } = setup({
    agent,
    adapter: {
      open: async (options) => {
        if (options.onlyTools) options.report(killed);
        return agent.adapter.open(options);
      },
    },
  });
  const chat = await open(await session());
  await send(chat.id);
  expect((await items(chat.id)).at(-1)).toMatchObject({
    kind: "turn-end",
    error: expect.stringContaining("SIGTERM"),
  });
});

test("a copy that is gone is made anew by the next question", async () => {
  const { agent, open, send, items, session } = setup();
  const chat = await open(await session());
  await send(chat.id);
  agent.report({ type: "reference", reference: "copy-1" });
  agent.report(done);
  await send(chat.id);
  agent.report({ type: "conversation-gone" });
  expect((await items(chat.id)).at(-1)).toMatchObject({ kind: "turn-end", error: chatGoneText });
  await send(chat.id);
  expect(agent.last().options).toMatchObject({ copyOf: { reference: "conversation-1" } });
  expect(agent.last().turns[0]).toMatch(/^\[Side chat\]/);
});

test("a long conversation is said to cost more only where the copy reads it anew", async () => {
  const cost = async (copiesStartCold?: true, used = 60_000) => {
    const { agent, ask, open, session } = setup({ adapter: { copiesStartCold } });
    const id = await session();
    await ask("sessions.send", {
      session: id,
      text: "More",
    } satisfies { session: string; text: string });
    await tick();
    agent.report({ type: "context", used, limit: 200_000 });
    agent.report(done);
    return (await open(id)).costsMore;
  };
  expect(await cost(true)).toBe(true);
  expect(await cost(true, 20_000)).toBe(false);
  expect(await cost()).toBe(false);
});

test("a side chat's process counts for the session it came from", async () => {
  const { agent, ask, open, session } = setup();
  const id = await session();
  await open(id);
  const recorder = agent.last().options.processes;
  recorder.add(process.pid);
  expect((await ask("computer.use", {})).sessions).toMatchObject([{ session: id }]);
  recorder.remove(process.pid);
});
test.each(["now", "day"])(
  "a working side chat protects the session and starts the wait again (%s)",
  async (when) => {
    const { db, agent, session, open, send, ask, clock } = setup();
    const id = await session();
    const day = 86400000;
    db.prepare(`INSERT INTO session_pull_requests (session_id,forge,host,owner,name,number,url,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
 VALUES (?,'github','github.com','team','app',42,NULL,'Fix','merged','topic','main',?,'{"summary":"none","counts":{"passed":0,"failed":0,"pending":0,"skipped":0},"items":[],"truncated":false}','branch',?,?)`).run(
      id,
      "a".repeat(40),
      clock.time,
      clock.time,
    );
    clock.jump(3 * day);
    await send((await open(id)).id);
    const archived = () =>
      db.prepare("SELECT archived_at FROM sessions WHERE id=?").get(id)?.archived_at;
    await ask("settings.update", { archiveAfterMerge: when });
    clock.advance(0);
    expect(archived()).toBeNull();
    agent.report(done);
    await tick();
    if (when === "day") {
      clock.jump(day - 60001);
      clock.advance(60000);
      expect(archived()).toBeNull();
    }
    clock.advance(60000);
    expect(archived()).not.toBeNull();
  },
);

async function working(enabled = true, adapter: Partial<AgentAdapter> = {}, dataDir?: string) {
  const context = setup({ adapter, dataDir });
  const { ask, session, agent } = context;
  const id = await session();
  await ask("settings.update", { quickReplies: { test: enabled } });
  await ask("sessions.send", { session: id, text: "Continue" });
  await tick();
  const work = agent.last();
  await ask("timeline.subscribe", { session: id });
  const steer = async (text = "Why?", delivery = "steer") => {
    await ask("sessions.send", { session: id, text, delivery, quickReply: true });
    await tick();
  };
  const replies = () =>
    context.events.filter((e) => e.name === "quickReplies.changed").map((e) => e.data);
  return { ...context, id, work, steer, replies };
}

test.each(["mark", "call"] as const)("a Codex browser %s in a quick reply", async (activity) => {
  const { agent, steer, replies } = await working();
  await steer();
  codexReply(agent.last().options, activity);
  if (activity === "call") expect(replies()).toEqual([]);
  else
    expect(replies()).toMatchObject([
      { text: "Go north.", complete: false },
      { text: "Go north.", complete: true },
    ]);
});

test("a quick reply keeps skill mentions in progress outside the question", async () => {
  const { agent, work, steer, clock } = await working();
  work.options.report(says("I cannot use /review here."));
  clock.advance(1000);
  await steer("How is it going?");
  const copy = agent.last();
  const prompt = copy.turns[0]!;
  expect(prompt).toContain("I cannot use /review here.");
  expect(prompt.slice(copy.messageStarts[0])).toBe("How is it going?");
});

test("a quick reply follows the steer, streams beside it, accounts for usage and survives reopening without entering the transcript", async () => {
  const { id, agent, work, steer, replies, items, db, clock, ask } = await working();
  work.options.report({ type: "plan", steps: [{ text: "Run checks", state: "doing" }] });
  work.options.report(uses("tests", "running"));
  work.options.report(says("Checking now"));
  clock.advance(1000);
  await steer();
  const copy = agent.last();
  expect(copy).not.toBe(work);
  expect(work.steers[0]?.text).toMatch(/short reply.*next words.*\nWhy\?/);
  expect(copy.options).toMatchObject({
    copyOf: { reference: "conversation-1" },
    onlyTools: true,
    tools: { preAllowed: [], servers: [] },
  });
  for (const part of [
    "already passed on",
    "three short sentences",
    "person's language",
    "Never promise",
    "working agent will answer",
    "Run checks",
    "tests",
    "Checking now",
    "Why?",
  ])
    expect(copy.turns[0]).toContain(part);
  const message = work.steers[0]!.key;
  work.options.report({ type: "message-taken", key: message });
  copy.options.report(says("Because"));
  copy.options.report({ type: "text-appended", key: "a", text: " it works." });
  copy.options.report({
    type: "usage",
    model: "small",
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: null,
    cost: 7,
  });
  copy.options.report(done);
  expect(copy.closes).toBe(1);
  expect(work).toMatchObject({ interrupts: 0, closes: 0 });
  expect(replies()).toMatchObject([
    { text: "Because", complete: false },
    { text: "Because it works.", complete: false },
    { message, text: "Because it works.", complete: true },
  ]);
  expect(
    db.prepare("SELECT cost_micros FROM usage WHERE session_id=? AND turn_seq<0").get(id)
      ?.cost_micros,
  ).toBe(7);
  work.options.report(done);
  const history = await items(id);
  expect(history.find((item) => item.id === message)).toMatchObject({ kind: "user", text: "Why?" });
  expect(JSON.stringify(history)).not.toMatch(/short reply|Because/);
  const { session: copyId } = await ask("sessions.copy", {
    session: id,
    item: history.find((item) => item.kind === "user" && item.text === "Continue")!.id,
  });
  await ask("timeline.subscribe", { session: copyId });
  expect(replies().at(-1)).toMatchObject({
    session: copyId,
    message,
    text: "Because it works.",
    complete: true,
  });
  await shutdown();
  const again = setup({ db });
  await again.ask("timeline.subscribe", { session: id });
  expect(again.events).toContainEqual({
    name: "quickReplies.changed",
    data: { session: id, message, text: "Because it works.", complete: true },
  });
});

test("only one copy runs and the next answers all the intervening messages under the last", async () => {
  const { agent, work, steer, replies } = await working();
  await steer();
  const first = agent.last();
  await steer("Second");
  await steer("Third");
  expect(agent.last()).toBe(first);
  first.options.report(says("First"));
  first.options.report(done);
  await tick();
  expect(first.closes).toBe(1);
  expect(agent.last().turns[0]).toContain("Second\n\nThird");
  agent.report(says("Together"));
  work.options.report(done);
  agent.report(done);
  expect(replies().at(-1)).toMatchObject({
    text: "Together",
    complete: true,
    message: work.steers[2]?.key,
  });
});

test.each(["timeout", "stop", "end", "failure", "tool"])(
  "a copy closes quietly on %s",
  async (reason) => {
    const { agent, work, steer, replies, clock, ask, id } = await working();
    await steer();
    const copy = agent.last();
    if (reason === "timeout") {
      clock.advance(44999);
      expect(copy.closes).toBe(0);
      clock.advance(1);
    }
    if (reason === "stop") {
      const stopping = ask("sessions.stop", { session: id });
      await tick();
      expect(copy.closes).toBe(1);
      work.options.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
    }
    if (reason === "end") work.options.report(done);
    if (reason === "failure")
      copy.options.report({ type: "turn-ended", outcome: "failed", error: "Oops" });
    if (reason === "tool") copy.options.report(uses("read_file"));
    expect(copy.closes).toBe(1);
    copy.options.report(says("Late"));
    expect(replies()).toEqual([]);
    expect(work.steers).toHaveLength(1);
  },
);

test.each(["off", "unsupported", "command", "queue", "approval", "question", "old app"])(
  "no copy or hidden line for %s",
  async (reason) => {
    const { agent, work, steer, call } = await working(
      reason !== "off",
      reason === "unsupported" ? { onlyTools: undefined } : {},
    );
    if (reason === "old app") call.features = [];
    if (reason === "approval" || reason === "question")
      work.options.report({
        type: "request",
        key: "r",
        details:
          reason === "approval"
            ? commandApproval
            : {
                kind: "question",
                questions: [
                  { text: "Which?", header: null, options: [], multiple: false, written: true },
                ],
              },
      });
    const text = reason === "command" ? "/compact" : "Hello";
    await steer(text, reason === "queue" ? "queue" : "steer");
    expect(agent.last()).toBe(work);
    expect(work.steers.map((row) => row.text)).toEqual(reason === "queue" ? [] : [text]);
  },
);

test.each(["claudecode", "opencode", "pi", "codex"])(
  "%s uses its default until the person changes it",
  async (name) => {
    const { session, ask, agent } = setup({ agent: testAdapter(name) });
    const id = await session();
    await ask("sessions.send", { session: id, text: "Continue" });
    await tick();
    const work = agent.last();
    await ask("sessions.send", { session: id, text: "Why?", delivery: "steer", quickReply: true });
    await tick();
    expect(agent.last() !== work).toBe(name === "claudecode" || name === "opencode");
  },
);

test.each(["automation", "coordinator", "agent"])(
  "a message from an %s gets no reply",
  async (kind) => {
    const { work, ask, id, agent } = await working();
    const signal = new AbortController().signal;
    const extra =
      kind === "automation"
        ? { [scheduleDelivery]: { id: "first", signal, accepted: () => {} } }
        : kind === "coordinator"
          ? { [missionNews]: { news: { reported: 1, merged: 0, decided: 0 }, accepted: () => {} } }
          : {
              [sender]: {
                session: (await ask("sessions.start", { project, agent: "test" })).session.id,
                signal,
              },
            };
    await ask("sessions.send", {
      session: id,
      text: "News",
      delivery: "steer",
      quickReply: true,
      ...extra,
    });
    await tick();
    expect(agent.last()).toBe(work);
    expect(work.steers).toHaveLength(1);
    expect(work.steers[0]!.text).not.toContain("short reply");
  },
);

test("Send now on a queued message starts a copy only once it has been steered", async () => {
  const { agent, work, steer, id, ask } = await working();
  await steer("Later", "queue");
  const entry = (await ask("sessions.queue", { session: id })).entries[0]!.id;
  expect(agent.last()).toBe(work);
  await ask("sessions.sendQueued", { session: id, entry, quickReply: true });
  await tick();
  expect(work.steers[0]?.text).toContain("short reply");
  expect(agent.last().turns[0]).toContain("Later");
});

test("a copy that fails to open leaves the steer intact without an error in the conversation", async () => {
  const { agent, work, steer, id, items, replies } = await working();
  agent.failures.open = new Error("copy failed");
  await steer();
  work.options.report({ type: "message-taken", key: work.steers[0]!.key });
  work.options.report(done);
  expect((await items(id)).at(-1)).toMatchObject({ kind: "user", text: "Why?" });
  expect(replies()).toEqual([]);
});

test("a permission request before the next batch keeps that copy from starting", async () => {
  const { agent, work, steer } = await working();
  await steer();
  const first = agent.last();
  await steer("What now?");
  work.options.report({ type: "request", key: "approval", details: commandApproval });
  first.options.report(done);
  await tick();
  expect(work.steers).toHaveLength(2);
  expect(agent.last()).toBe(first);
});

test.each([true, false])(
  "editing clears the old reply even when completed is %s",
  async (complete) => {
    const { ask, id, work, agent, steer, replies, db } = await working();
    await steer("What colour?");
    const copy = agent.last();
    copy.options.report(says("Blue."));
    if (complete) copy.options.report(done);
    const stopping = ask("sessions.stop", { session: id });
    await tick();
    work.options.report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    const entry = work.steers[0]!.key;
    await ask("sessions.editQueued", { session: id, entry, text: "What is two plus two?" });
    copy.options.report(done);
    expect(replies().at(-1)).toMatchObject({ message: entry, text: "", complete: true });
    expect(db.prepare("SELECT text FROM quick_replies WHERE message=?").get(entry)).toBeUndefined();
  },
);

test("a quick reply waits for the first conversation reference after steering", async () => {
  const { agent, ask } = setup();
  const id = (await ask("sessions.start", { project, agent: "test" })).session.id;
  await ask("settings.update", { quickReplies: { test: true } });
  await ask("sessions.send", { session: id, text: "Begin" });
  await tick();
  const work = agent.last();
  await ask("sessions.send", {
    session: id,
    text: "/src/main.ts is the wrong file",
    delivery: "steer",
    quickReply: true,
  });
  await tick();
  expect(work.steers[0]?.text).toContain("short reply");
  expect(agent.last()).toBe(work);
  work.options.report({ type: "reference", reference: "early" });
  await tick();
  expect(agent.last().options.copyOf).toEqual({ reference: "early" });
  expect(agent.last().turns[0]).toContain("/src/main.ts");
});

test("a timed out open is aborted and keeps the next copy waiting until it closes", async () => {
  const { steer, clock, agent: base } = await working();
  let release = () => {};
  base.failures.hold = new Promise((resolve) => (release = resolve));
  try {
    await steer();
    clock.advance(45000);
    await steer("Next");
    expect(base.opens.held).toBe(1);
  } finally {
    release();
  }
  await tick();
  expect(base.opened.at(-2)?.options.openingSignal?.aborted).toBe(true);
  expect(base.opened.at(-2)?.closes).toBe(1);
  expect(base.last().turns[0]).toContain("Next");
});

test.each(["What does this error mean?", ""])(
  "a quick reply receives the same screenshot with text '%s'",
  async (text) => {
    const dataDir = mkdtempSync(join(tmpdir(), "whaleshark-quick-"));
    const { agent, work, db, clock, id, ask } = await working(true, {}, dataDir);
    stops.push(async () => rmSync(dataDir, { recursive: true }));
    const attachment = "00000000-0000-4000-8000-000000000001";
    const name = "error.png";
    new AttachmentStore(db).insert({
      id: attachment,
      name,
      file: name,
      kind: "image",
      mediaType: "image/png",
      size: 1,
      since: clock.now(),
    });
    const folder = join(dataDir, "attachments", attachment);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), "x");
    await ask("sessions.send", {
      session: id,
      text,
      attachments: [attachment],
      delivery: "steer",
      quickReply: true,
    });
    await tick();
    const files = work.steerAttachments.get(work.steers[0]!.key);
    expect(files).toHaveLength(1);
    expect(agent.last()).not.toBe(work);
    expect(agent.last().turnAttachments[0]).toEqual(files);
  },
);

test("supporting quick replies alone leaves an ordinary steer unchanged", async () => {
  const { agent, work, ask, id } = await working();
  await ask("sessions.send", { session: id, text: "Keep this exact", delivery: "steer" });
  await tick();
  expect(work.steers[0]?.text).toBe("Keep this exact");
  expect(agent.last()).toBe(work);
});

test("a retry during and after the answer records one side question", async () => {
  const { session, agent, ask, open, items } = setup();
  const id = await session();
  const { id: chat } = await open(id);
  const key = crypto.randomUUID();
  const question = { chat, text: "Why?", key };
  await ask("sideChats.send", question);
  await tick();
  await ask("sideChats.send", question);
  agent.report(says("Because."));
  agent.report(done);
  await tick();
  await ask("sideChats.send", question);
  expect(await ask("sideChats.open", { session: id, check: key })).toMatchObject({
    chat: { accepted: true },
  });
  expect(await ask("sideChats.open", { session: id, check: crypto.randomUUID() })).toMatchObject({
    chat: { accepted: false },
  });
  await ask("sideChats.send", { ...question, key: crypto.randomUUID() });
  expect((await items(chat)).filter((item) => item.kind === "user")).toHaveLength(2);
});

test("a replaced side chat acknowledges only a question it already received", async () => {
  const { session, agent, ask, open, items } = setup();
  const id = await session();
  const { id: chat } = await open(id);
  const question = { chat, text: "Why?", key: crypto.randomUUID() };
  await ask("sideChats.send", question);
  await tick();
  agent.report(done);
  const replacement = await open(id, chat);
  await expect(ask("sideChats.send", question)).resolves.toEqual({});
  await expect(
    ask("sideChats.send", { ...question, key: crypto.randomUUID() }),
  ).rejects.toMatchObject({
    code: "not_found",
  });
  expect((await items(chat)).filter((item) => item.kind === "user")).toHaveLength(1);
  expect(await items(replacement.id)).toEqual([]);
});

test("checking a receipt leaves a deleted chat closed", async () => {
  const { session, agent, ask, open, db } = setup();
  const id = await session();
  const { id: chat } = await open(id);
  const key = crypto.randomUUID();
  await ask("sideChats.send", { chat, key, text: "Why?" });
  await tick();
  agent.report(done);
  await ask("sideChats.delete", { chat });
  const before = agent.opened.length;
  expect(await ask("sideChats.received", { session: id, key })).toEqual({ accepted: true });
  expect(await ask("sideChats.received", { session: id, key: crypto.randomUUID() })).toEqual({
    accepted: false,
  });
  await tick();
  expect(agent.opened).toHaveLength(before);
  expect(db.prepare("SELECT id FROM side_chats WHERE deleted_at IS NULL").get()).toBeUndefined();
});

test("independent questions survive a restart and a legacy replacement", async () => {
  const { session, ask, send, clock, agent, events, db } = setup({ multiple: true });
  const id = await session();
  await ask("timeline.subscribe", { session: id });
  await ask("sessions.send", { session: id, text: "Continue" });
  await tick();
  const main = agent.last();
  const create = async () => {
    clock.advance(1);
    const { chat } = await ask("sideChats.open", { session: id, create: true });
    await tick();
    return chat.id;
  };
  const first = await create();
  const second = await create();
  const third = await create();
  expect(await ask("sideChats.list", { session: id })).toEqual({ chats: [] });
  const key = crypto.randomUUID();
  await ask("sideChats.send", { chat: first, key, text: "First  \n " + "🐋".repeat(90) });
  await tick();
  const one = agent.opened[1]!;
  one.options.report({ type: "reference", reference: "first-copy" });
  await send(second, "Second");
  await send(third, "Third");
  await ask("sideChats.stop", { chat: second });
  agent.opened[2]!.options.report(done);
  expect(main.interrupts).toBe(0);
  expect(one.interrupts).toBe(0);
  one.options.report(says("Only here"));
  one.options.report(done);
  main.options.report(done);
  expect(events.filter((event) => event.name === "sideChats.listChanged")).toHaveLength(5);
  const legacy = await ask("sideChats.open", { session: id });
  await expect(
    ask("sideChats.open", { session: id, fresh: true, replace: first }),
  ).rejects.toMatchObject({ code: "conflict" });
  await ask("sideChats.open", { session: id, fresh: true, replace: legacy.chat.id });
  await ask("sideChats.delete", { chat: second });
  await shutdown();
  clock.advance(restoreMs * 10);
  expect(db.prepare("SELECT id FROM side_chats WHERE deleted_at < ?").all(clock.now())).toEqual([]);
  const again = setup({ db, clock, multiple: true });
  const list = async (archived = false) =>
    (await again.ask("sideChats.list", { session: id, ...(archived && { archived }) })).chats;
  expect(await list()).toMatchObject([
    { id: third, title: "Third", state: "interrupted" },
    { id: first, title: "First " + "🐋".repeat(74), state: "done" },
  ]);
  expect(await list(true)).toMatchObject([{ id: second, state: "stopped" }]);
  expect(again.agent.opened).toHaveLength(0);
  expect(await again.ask("sideChats.open", { session: id, chat: second })).toMatchObject({
    chat: { id: second, deleted: true, working: false, empty: false },
  });
  await tick();
  expect(again.agent.opened).toHaveLength(0);
  expect(await list(true)).toMatchObject([{ id: second }]);
  await expect(again.send(second, "Still archived")).rejects.toMatchObject({ code: "not_found" });
  await again.ask("sideChats.restore", { chat: second });
  expect((await list()).map((chat) => chat.id)).toEqual([third, second, first]);
  expect(await again.ask("sideChats.open", { session: id, chat: first, check: key })).toMatchObject(
    { chat: { id: first, accepted: true } },
  );
  await again.send(first, "Follow up");
  expect(again.agent.last().options.reference).toBe("first-copy");
  expect(await again.items(first)).toMatchObject([
    { kind: "user" },
    { text: "Only here" },
    { text: "Follow up" },
  ]);
  expect((await again.items(id)).map((item) => item.kind)).toEqual(["user", "user"]);
});

test("an exact open cannot cross sessions or combine with replacement", async () => {
  const { ask, session, open } = setup();
  const id = await session();
  const { id: chat } = await open(id);
  await expect(ask("sideChats.open", { session: await session(), chat })).rejects.toMatchObject({
    code: "not_found",
  });
  for (const other of [{ create: true }, { fresh: true }, { replace: chat }])
    await expect(ask("sideChats.open", { session: id, chat, ...other })).rejects.toMatchObject({
      code: "invalid_params",
    });
});

test("two subscribers create chats concurrently while the single-chat app sees only its own", async () => {
  const { session, device, ask, events, agent } = setup();
  const id = await session();
  const phone = device(true);
  const desktop = device(true);
  for (const subscribe of [phone.ask, desktop.ask, ask])
    await subscribe("timeline.subscribe", { session: id });
  const [{ chat: first }, { chat: second }] = await Promise.all([
    phone.ask("sideChats.open", { session: id, create: true }),
    desktop.ask("sideChats.open", { session: id, create: true }),
  ]);
  await tick();
  await phone.ask("sideChats.send", { chat: first.id, text: "Phone" });
  await desktop.ask("sideChats.send", { chat: second.id, text: "Desktop" });
  await tick();
  const copies = agent.opened.slice(1);
  copies[0]!.options.report({ type: "turn-ended", outcome: "failed", error: "Try again" });
  const changed = (messages: typeof events) =>
    messages.filter((e) => e.name === "sideChats.listChanged");
  expect(changed(phone.events)).toEqual(changed(desktop.events));
  expect(changed(phone.events)).toHaveLength(3);
  expect(changed(events)).toEqual([]);
  const rows = (await phone.ask("sideChats.list", { session: id })).chats;
  expect(rows.map((row) => row.id)).toEqual([first.id, second.id].sort());
  expect(rows.find((row) => row.id === first.id)?.state).toBe("failed");
  const { chat: legacy } = await ask("sideChats.open", { session: id });
  await ask("sideChats.open", { session: id, replace: legacy.id, fresh: true });
  expect((await desktop.ask("sideChats.list", { session: id })).chats).toEqual(rows);
  await ask("sessions.archive", { session: id, archived: true });
  expect(copies.every((copy) => copy.closes === 1)).toBe(true);
  await ask("sessions.archive", { session: id, archived: false });
  expect(
    (await desktop.ask("sideChats.list", { session: id })).chats.find((row) => row.id === second.id)
      ?.state,
  ).toBe("stopped");
});

test("finds the first question without opening a chat or including empty or deleted chats", async () => {
  const { session, ask, open, send, agent, grants } = setup();
  const parent = await session();
  const find = () => ask("sideChats.find", { query: "WHY" });
  expect(await find()).toEqual({ chats: [] });
  const { id } = await open(parent);
  expect(await find()).toEqual({ chats: [] });
  await send(id, "Why\n  now?");
  agent.report(done);
  const count = grants.length;
  expect(await find()).toEqual({ chats: [{ id, session: parent, title: "Why now?" }] });
  expect(grants).toHaveLength(count);
  await ask("sideChats.delete", { chat: id });
  expect(await find()).toEqual({ chats: [] });
});

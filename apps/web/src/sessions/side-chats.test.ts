import type { SideChat } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { forgeId } from "../test/machines";
import { connectedState, fakeServer, result } from "../test/server";
import { session } from "../test/sessions";
import { createMockSource } from "./mock";
import { appFailures, failed, ok } from "./project-actions";
import { routed } from "./routing";
import { createServerSource } from "./server-source";
import { translated } from "./whole-id";

const chat: SideChat = {
  id: "c1",
  session: "s1",
  working: false,
  empty: true,
  costsMore: false,
  deleted: false,
};

function connected() {
  const fake = fakeServer();
  const source = createServerSource(fake.server);
  fake.setState(connectedState(1, undefined, ["replace-side-chat"]));
  fake.requests.length = 0;
  return { fake, source };
}

test.each([true, false])(
  "side chat sends only include supported keys and quote places (%s)",
  (supported) => {
    const { fake, source } = connected();
    fake.setState(connectedState(2, "1", supported ? ["quote-places", "side-chat-keys"] : []));
    const quotes = [{ item: "a", seq: 1, start: 0, end: 3 }];
    const text = "> A\n\nWhy?";
    const key = crypto.randomUUID();
    void source.askSideChat("c1", text, quotes, key);
    void source.openSideChat("s1", undefined, key);
    expect(fake.requests.find((request) => request.method === "sideChats.open")?.params).toEqual({
      session: "s1",
      ...(supported && { check: key }),
    });
    expect(fake.requests.find((request) => request.method === "sideChats.send")?.params).toEqual({
      chat: "c1",
      text,
      ...(supported && { quotes, key }),
    });
  },
);

test("a lost side chat reply leaves delivery uncertain", async () => {
  const { fake, source } = connected();
  fake.setState(connectedState(2, "1", ["side-chat-keys"]));
  fake.requests.length = 0;
  const asked = source.askSideChat("c1", "Why?", undefined, crypto.randomUUID());
  fake.reply({ outcome: "failure", reason: "connection_lost" });
  expect(await asked).toEqual(failed(appFailures.connection_lost));
});

test("each side chat call reaches the server with the chat's id", async () => {
  const { fake, source } = connected();
  const opened = source.openSideChat("s1");
  void source.openSideChat("s1", "c1");
  void source.askSideChat("c1", "Why?");
  void source.stopSideChat("c1");
  void source.deleteSideChat("c1");
  void source.restoreSideChat("c1");
  expect(fake.requests.map(({ method, params }) => [method, params])).toEqual([
    ["sideChats.open", { session: "s1" }],
    ["sideChats.open", { session: "s1", fresh: true, replace: "c1" }],
    ["sideChats.send", { chat: "c1", text: "Why?" }],
    ["sideChats.stop", { chat: "c1" }],
    ["sideChats.delete", { chat: "c1" }],
    ["sideChats.restore", { chat: "c1" }],
  ]);
  fake.reply(result({ chat }));
  expect(await opened).toEqual(ok(chat));
});

test("an older server never gets an unchecked replacement", async () => {
  const { fake, source } = connected();
  fake.setState(connectedState(2));
  fake.requests.length = 0;
  expect(await source.openSideChat("s1", "c1")).toMatchObject({ ok: false });
  expect(fake.requests).toEqual([]);
});

test("a chat's new state reaches only those who watch that chat", () => {
  const { fake, source } = connected();
  const seen = vi.fn();
  const other = vi.fn();
  const stop = source.watchSideChat("c1", seen);
  source.watchSideChat("c2", other);
  const change = (working: boolean) =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "sideChats.changed",
      data: { ...chat, working },
    });
  change(true);
  stop();
  change(false);
  expect(seen.mock.calls).toEqual([[{ ...chat, working: true }]]);
  expect(other).not.toHaveBeenCalled();
});

test("a side chat of one of several machines keeps that machine in its ids", async () => {
  const mock = createMockSource({ projects: [], sessions: [session("s1")] });
  const part = {
    source: mock,
    translate: translated(forgeId),
    name: "Forge",
    ready: () => true,
    retired: new AbortController().signal,
  };
  const source = routed(
    mock,
    (machine) => (machine === forgeId ? part : undefined),
    () => true,
    () => {},
  );
  const opened = await source.openSideChat(`${forgeId}/s1`);
  if (!opened.ok) throw new Error(opened.failure.message);
  expect(opened.value.session).toBe(`${forgeId}/s1`);
  const { id } = opened.value;
  expect(id.startsWith(`${forgeId}/`)).toBe(true);
  const seen = vi.fn();
  source.watchSideChat(id, seen);
  source.subscribeTimeline(id, { item: () => {}, reload: () => {} });
  await source.askSideChat(id, "Why?");
  expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ id, working: true }));
  const page = await source.fetchTimeline(id);
  expect(page.items).toMatchObject([{ kind: "user", text: "Why?" }]);
  await source.stopSideChat(id);
  await source.deleteSideChat(id);
  expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ id, deleted: true }));
  expect(await source.restoreSideChat(id)).toMatchObject({ ok: true, value: { id } });
  expect(await source.openSideChat(opened.value.session, id)).toMatchObject({
    ok: true,
    value: { empty: true },
  });
});

test("undo in a sample session leaves a newer question alone", async () => {
  const source = createMockSource({ projects: [], sessions: [session("s1")] });
  const first = await source.openSideChat("s1");
  if (!first.ok) throw new Error(first.failure.message);
  await source.askSideChat(first.value.id, "Why?");
  const second = await source.openSideChat("s1", first.value.id);
  if (!second.ok) throw new Error(second.failure.message);
  await source.askSideChat(second.value.id, "When?");
  expect(await source.findChats("WH")).toEqual(
    ok({ chats: [{ id: second.value.id, session: "s1", title: "When?" }] }),
  );
  expect(await source.openSideChat("s1", first.value.id)).toMatchObject({
    ok: false,
    failure: { code: "conflict" },
  });
  expect(await source.restoreSideChat(first.value.id)).toMatchObject({
    ok: false,
    failure: { code: "conflict" },
  });
  expect(await source.openSideChat("s1")).toMatchObject({
    value: { id: second.value.id, working: true },
  });
  await source.stopSideChat(second.value.id);
});

test("a list and exact open stay on their computer and older servers get no new calls", async () => {
  const { source, fake } = connected();
  expect(await source.listSideChats("s1")).toMatchObject({ ok: false });
  expect(await source.openSideChat("s1", undefined, undefined, { create: true })).toMatchObject({
    ok: false,
  });
  expect(fake.requests).toHaveLength(0);
  fake.setState(connectedState(2, "1", ["side-chat-list", "side-chat-keys"]));
  fake.requests.length = 0;
  const part = {
    source,
    translate: translated(forgeId),
    name: "Forge",
    ready: () => true,
    retired: new AbortController().signal,
  };
  const route = routed(
    source,
    () => part,
    () => true,
    () => {},
  );
  const session = forgeId + "/s1";
  const seen = vi.fn();
  const leave = route.watchSideChatList(session, seen);
  fake.emit({
    kind: "event",
    connection: 2,
    name: "sideChats.listChanged",
    data: { session: "s1" },
  });
  leave();
  expect(seen).toHaveBeenCalledOnce();
  const list = route.listSideChats(session, true);
  const row = { id: "c1", session: "s1", title: "Question", state: "done", created: 42 };
  expect(fake.requests[0]?.params).toEqual({ session: "s1", archived: true });
  fake.reply(result({ chats: [row] }));
  const id = forgeId + "/c1";
  expect(await list).toEqual(ok([{ ...row, session, id }]));
  const key = crypto.randomUUID();
  void route.openSideChat(session, undefined, key, { chat: id });
  expect(fake.requests.at(-1)?.params).toEqual({ session: "s1", chat: "c1", check: key });
});

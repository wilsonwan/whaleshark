import type { SideChat } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { forgeId } from "../test/machines";
import { connectedState, fakeServer, result } from "../test/server";
import { session } from "../test/sessions";
import { createMockSource } from "./mock";
import { sideReply, sideReplyDelay } from "./mock-side-chats";
import { ok } from "./project-actions";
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
  fake.setState(connectedState(1));
  fake.requests.length = 0;
  return { fake, source };
}

test("each side chat call reaches the server with the chat's id", async () => {
  const { fake, source } = connected();
  const opened = source.openSideChat("s1");
  void source.openSideChat("s1", true);
  void source.askSideChat("c1", "Why?");
  void source.stopSideChat("c1");
  void source.deleteSideChat("c1");
  void source.restoreSideChat("c1");
  expect(fake.requests.map(({ method, params }) => [method, params])).toEqual([
    ["sideChats.open", { session: "s1" }],
    ["sideChats.open", { session: "s1", fresh: true }],
    ["sideChats.send", { chat: "c1", text: "Why?" }],
    ["sideChats.stop", { chat: "c1" }],
    ["sideChats.delete", { chat: "c1" }],
    ["sideChats.restore", { chat: "c1" }],
  ]);
  fake.reply(result({ chat }));
  expect(await opened).toEqual(ok(chat));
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
});

test("the mock's side chat answers, and a new one takes its place", async () => {
  vi.useFakeTimers();
  const mock = createMockSource({ projects: [], sessions: [session("s1")] });
  const first = await mock.openSideChat("s1");
  if (!first.ok) throw new Error(first.failure.message);
  await mock.askSideChat(first.value.id, "Why?");
  vi.advanceTimersByTime(sideReplyDelay);
  expect((await mock.fetchTimeline(first.value.id)).items.at(-1)).toMatchObject({
    text: sideReply,
  });
  const second = await mock.openSideChat("s1", true);
  expect(second.ok && second.value.id).not.toBe(first.value.id);
  expect(await mock.askSideChat(first.value.id, "Again?")).toMatchObject({ ok: false });
  vi.useRealTimers();
});

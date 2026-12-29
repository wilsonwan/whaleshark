import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { QueueEntry, TimelineListener } from "../sessions";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { createMockSource, type ItemDraft, minute, session } from "../test/sessions";

beforeEach(useFastClock);

const idOf = (name: string) => name.padEnd(22, "_");
const chat = { kind: "mission", machine: "local", id: missionId } as const;
const asked = (id: string): ItemDraft & { id: string } => ({
  id,
  kind: "user",
  text: "How is it?",
  time: Date.now() - 5 * minute,
  turn: { model: null, effort: null },
});

function openWith(waiting: QueueEntry[] = []) {
  const { sample, mission } = friends();
  const timelines = { ...sample.timelines, chat: [asked("u1")], mine: [asked("u2")] };
  const sessions = sample.sessions.map((each) =>
    each.id === "chat" && waiting.length > 0
      ? session("chat", {
          title: each.title,
          mission: each.mission,
          state: "working",
          queue: { count: waiting.length, version: 1 },
        })
      : each,
  );
  const source = createMockSource(
    { ...sample, sessions, timelines, queues: { chat: waiting } },
    { missions: [mission] },
  );
  const listeners = new Map<string, Set<TimelineListener>>();
  const subscribe = source.subscribeTimeline;
  vi.spyOn(source, "subscribeTimeline").mockImplementation((id, listener) => {
    const those = listeners.get(id) ?? new Set();
    listeners.set(id, those.add(listener));
    const stop = subscribe(id, listener);
    return () => {
      those.delete(listener);
      stop();
    };
  });
  const reply = (id: string, message: string, text: string) =>
    act(() =>
      listeners
        .get(id)!
        .forEach((one) => one.quickReply?.({ session: id, message, text, complete: true })),
    );
  return { ...renderApp({ source }), reply };
}

const text = `[Price list](thread:${idOf("laptop")}) is done, [An old one](thread:${idOf("unknown")}) is not`;
const replyIn = async (id: string) => {
  const shown = () =>
    within(document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!).getByText(
      "Quick reply",
    ).parentElement!;
  await waitFor(shown);
  return shown();
};

test("a name in a quick reply opens its thread from the chat of the project", async () => {
  const { user, reply } = openWith();
  act(() => showView(chat));
  await screen.findByText("How is it?");
  reply("chat", "u1", text);
  const line = await replyIn("chat");
  const name = await waitFor(() => within(line).getByRole("button", { name: "Price list" }));
  expect(line.textContent).toBe("Quick reply · Price list is done, An old one is not");
  expect(within(line).getAllByRole("button")).toEqual([name]);
  expect(name.querySelector("svg")).toBeTruthy();
  await user.click(name);
  expect(currentView(getHistory())).toEqual({ ...chat, thread: idOf("laptop") });
});

test("a quick reply has only names in a session without a project", async () => {
  const { reply } = openWith();
  act(() => showView({ kind: "session", id: "mine" }));
  await screen.findByText("How is it?");
  reply("mine", "u2", text);
  const line = await replyIn("mine");
  expect(line.textContent).toBe("Quick reply · Price list is done, An old one is not");
  expect(line.querySelector("button, a")).toBeNull();
});

test("a quick reply has only names below a message that waits in the chat of the project", async () => {
  const { reply } = openWith([{ id: "w1", kind: "follow-up", text: "And now?", at: Date.now() }]);
  act(() => showView(chat));
  await screen.findAllByText("And now?");
  reply("chat", "w1", text);
  const line = await replyIn("chat");
  expect(line.textContent).toBe("Quick reply · Price list is done, An old one is not");
  expect(line.querySelector("button, a")).toBeNull();
});

import { expect, test, vi } from "vite-plus/test";
import type { SessionSource } from "../sessions";
import { needing, session } from "../test/sessions";
import { agentItem, compactionItem, turnEndItem, userItem } from "../test/timeline";
import { follow } from "./VoiceConversation";

async function followLateAnswer(next: ReturnType<typeof session>) {
  let state = session("a", { state: "working" });
  const listeners = new Set<() => void>();
  let fetched: (() => void) | undefined;
  const source = {
    getState: () => ({ sessions: [state] }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    timelinePosition: () => undefined,
    fetchTimeline: () =>
      new Promise((resolve) => {
        fetched = () => resolve({ items: [] });
      }),
    requestDetails: async () => ({ ok: true, value: { id: "a-r" } }),
  } as unknown as SessionSource;
  const calls: string[] = [];
  const conversation = {
    end: () => calls.push("end"),
    turnStarted: () => calls.push("started"),
    turnEnded: () => calls.push("ended"),
    requestOpened: () => calls.push("opened"),
    requestClosed: () => calls.push("closed"),
  };
  const set = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const stop = follow(conversation, source, "a");
  set(session("a", { state: "done" }));
  set(next);
  await Promise.resolve();
  fetched!();
  await Promise.resolve();
  await Promise.resolve();
  stop();
  return calls;
}

test("a turn that starts while the last one's answer is still being fetched is told after its end", async () => {
  const calls = await followLateAnswer(session("a", { state: "working" }));
  expect(calls).toEqual(["started", "ended", "started"]);
});

test("a late answer cannot end a newer turn waiting for a reply", async () => {
  expect(await followLateAnswer(needing("a"))).toEqual(["started", "opened"]);
});

test("a turn that was over before the conversation came to the session it started is told", async () => {
  const done = session("a", { state: "done" });
  const calls: string[] = [];
  const conversation = {
    end: () => calls.push("end"),
    turnStarted: () => calls.push("started"),
    turnEnded: () => calls.push("ended"),
    requestOpened: () => calls.push("opened"),
    requestClosed: () => calls.push("closed"),
  };
  const source = {
    getState: () => ({ sessions: [done] }),
    subscribe: () => () => {},
    fetchTimeline: async () => ({ items: [] }),
  } as unknown as SessionSource;
  follow(conversation, source, "a", true)();
  follow(conversation, source, "a", true);
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual(["ended"]);
});

test.each([
  {
    name: "the answer of a turn too long for one page of the timeline is told",
    items: [agentItem(9, "All green.", { id: "a9" })],
    answer: { text: "All green.", item: "a9" },
    outcome: "done",
  },
  {
    name: "joining a background turn that stops before answering skips the previous reply",
    items: [
      userItem(1),
      agentItem(2),
      { kind: "notice", seq: 3, text: "Background work finished", startsTurn: true },
      turnEndItem(4, "stopped"),
    ],
    answer: null,
    outcome: "stopped",
  },
])("$name", async ({ items, answer, outcome }) => {
  let state = session("a", { state: "working" });
  let changed = () => {};
  const turnEnded = vi.fn();
  const source = {
    getState: () => ({ sessions: [state] }),
    subscribe: (listener: () => void) => {
      changed = listener;
      return () => {};
    },
    fetchTimeline: async () => ({
      items,
      hasOlder: true,
    }),
  } as unknown as SessionSource;
  const conversation = {
    end() {},
    turnStarted() {},
    turnEnded,
    requestOpened() {},
    requestClosed() {},
  };
  follow(conversation, source, "a");
  state = session("a", { state: "done" });
  changed();
  await Promise.resolve();
  await Promise.resolve();
  expect(turnEnded).toHaveBeenCalledExactlyOnceWith({ answer, outcome });
});

test.each([
  { name: "manual compaction", position: 2, added: [compactionItem(3, { status: "done" })] },
  {
    name: "compaction before catch-up",
    position: undefined,
    added: [compactionItem(3, { status: "done" })],
  },
  { name: "a turn without new items", position: 2, added: [] },
])("$name does not read the preceding answer again", async ({ position, added }) => {
  let state = session("a", { state: "done" });
  let changed = () => {};
  const turnEnded = vi.fn();
  const items = [userItem(1, "Ready?"), agentItem(2, "Yes.")];
  const source = {
    getState: () => ({ sessions: [state] }),
    subscribe: (listener: () => void) => {
      changed = listener;
      return () => {};
    },
    timelinePosition: () => position,
    fetchTimeline: async () => ({
      items: [...items, ...added],
    }),
  } as unknown as SessionSource;
  const stop = follow(
    { end() {}, turnStarted() {}, turnEnded, requestOpened() {}, requestClosed() {} },
    source,
    "a",
  );
  state = session("a", { state: "working" });
  changed();
  state = session("a", { state: "done" });
  changed();
  await Promise.resolve();
  stop();
  expect(turnEnded).toHaveBeenCalledExactlyOnceWith({ answer: null, outcome: "done" });
});

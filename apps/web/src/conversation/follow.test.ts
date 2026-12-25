import { expect, test, vi } from "vite-plus/test";
import type { SessionSource } from "../sessions";
import { needing, session } from "../test/sessions";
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

test("the answer of a turn too long for one page of the timeline is told", async () => {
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
      items: [{ kind: "agent", id: "a9", text: "All green." }],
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
  expect(turnEnded).toHaveBeenCalledExactlyOnceWith({
    answer: { text: "All green.", item: "a9" },
    outcome: "done",
  });
});

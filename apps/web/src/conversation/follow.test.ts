import { expect, test } from "vite-plus/test";
import type { SessionSource } from "../sessions/data";
import { session } from "../test/sessions";
import { follow } from "./VoiceConversation";

test("a turn that starts while the last one's answer is still being fetched is told after its end", async () => {
  let state = session("a", { state: "working" });
  const listeners = new Set<() => void>();
  let fetched: (() => void) | undefined;
  const source = {
    getState: () => ({ sessions: [state] }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeConnection: () => () => {},
    getConnection: () => ({ source: "mock" }),
    fetchTimeline: () =>
      new Promise((resolve) => {
        fetched = () => resolve({ items: [] });
      }),
    requestDetails: async () => ({ ok: false }),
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
  const stop = follow(conversation, source, "a", undefined);
  set(session("a", { state: "done" }));
  set(session("a", { state: "working" }));
  fetched!();
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual(["started", "ended", "started"]);
  stop();
});

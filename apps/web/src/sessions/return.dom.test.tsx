import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory, showView, type View } from "../history";
import { createMockSource, newSessionView, renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { openPlaceKey, returnLimitMs, returnToOpenPlace } from "./return";

const data = () => ({
  projects: [project("p1", "whaleshark")],
  sessions: [session("a", { title: "Alpha" }), session("b", { title: "Beta" })],
});
const start = () => renderApp({ source: createMockSource(data()) });
const title = () =>
  screen.getByRole("main", { name: "Main" }).querySelector("[data-page-title]")?.textContent;

afterEach(() => {
  restoreRealTimers();
});

test("the open session is there again after the page was loaded again", async () => {
  const { user } = start();
  await user.click(screen.getByRole("button", { name: /^Beta,/ }));
  const saved = sessionStorage.getItem(openPlaceKey)!;
  cleanup();
  sessionStorage.setItem(openPlaceKey, saved);
  start();
  expect(title()).toBe("Beta");
});

test("a new window starts on New session", () => {
  start();
  expect(newSessionView()).toBeTruthy();
});

test.each(["{", "null", '{"kind":"session"}', '{"kind":"elsewhere"}', '{"kind":"toString"}'])(
  "a place that cannot be read, %s, is left out",
  (saved) => {
    sessionStorage.setItem(openPlaceKey, saved);
    start();
    expect(newSessionView()).toBeTruthy();
  },
);

function waiting() {
  sessionStorage.clear();
  start();
  cleanup();
  vi.useFakeTimers();
  sessionStorage.setItem(openPlaceKey, JSON.stringify({ kind: "session", id: "b" }));
  const full = createMockSource(data());
  let known = false;
  const listeners = new Set<() => void>();
  const stop = returnToOpenPlace({
    ...full,
    getState: () => (known ? full.getState() : undefined),
    subscribe: (listener) => {
      const call = () => listener({ sessions: [], removed: [] } as never);
      listeners.add(call);
      return () => listeners.delete(call);
    },
  });
  const arrive = () =>
    act(() => {
      known = true;
      for (const listener of listeners) listener();
    });
  return { arrive, stop };
}
const shown = (): View => currentView(getHistory());

test("it waits until the session has arrived", () => {
  const { arrive, stop } = waiting();
  expect(shown()).toEqual({ kind: "new" });
  arrive();
  expect(shown()).toEqual({ kind: "session", id: "b" });
  stop();
});

test("it does not take the person away from what they opened meanwhile, or after a while", () => {
  const first = waiting();
  showView({ kind: "usage" });
  first.arrive();
  expect(shown()).toEqual({ kind: "usage" });
  first.stop();
  const second = waiting();
  vi.advanceTimersByTime(returnLimitMs);
  second.arrive();
  expect(shown()).toEqual({ kind: "new" });
  second.stop();
});

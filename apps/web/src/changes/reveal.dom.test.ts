import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { showToolsTab } from "../shell/tools-tab";
import { revealWaitMs, showInChanges, useReveal } from "./reveal";

beforeEach(() => {
  vi.useFakeTimers();
  act(() => showView({ kind: "session", id: "s1" }));
});

afterEach(() => {
  vi.useRealTimers();
});

test("a request to show a file belongs to the session it was made in", () => {
  const { result } = renderHook(() => useReveal());
  act(() => showInChanges("a.ts", "session"));
  expect(result.current).toMatchObject({ session: "s1", path: "a.ts", range: "session" });
});

test("a request ends after a short wait", () => {
  const { result } = renderHook(() => useReveal());
  act(() => showInChanges("a.ts", "session"));
  act(() => {
    vi.advanceTimersByTime(revealWaitMs);
  });
  expect(result.current).toBeNull();
});

test("a request ends when the person goes to another view or tools tab", () => {
  const { result } = renderHook(() => useReveal());
  act(() => showInChanges("a.ts", "session"));
  act(() => showView({ kind: "session", id: "s2" }));
  expect(result.current).toBeNull();
  act(() => showView({ kind: "session", id: "s1" }));
  act(() => showInChanges("b.ts", "uncommitted"));
  act(() => showToolsTab("git"));
  expect(result.current).toBeNull();
});

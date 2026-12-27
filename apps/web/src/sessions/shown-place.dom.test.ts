import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { blockViewChange, currentView, getHistory, showView } from "../history";
import { openedSessions } from "../palette";
import { session } from "../test/sessions";
import { createMockSource } from "./mock";
import { openSession } from "./open";
import { arrivedAt, openSessionAt, useShownPlace } from "./shown-place";

test("only an approved search jump changes recents and the conversation position", () => {
  const target = session("target", { unread: true });
  const source = createMockSource({ projects: [], sessions: [target] });
  const read = vi.spyOn(source, "markRead");
  const { result } = renderHook(() => useShownPlace(target.id));
  const ask = vi.fn<(proceed: () => void) => void>();
  const remove = blockViewChange(ask);
  try {
    act(() => openSessionAt(source, target, 12));
    expect.soft(result.current).toBeNull();
    expect.soft(openedSessions()).toEqual([]);
    act(() => openSession(source, target));
    expect(read).not.toHaveBeenCalled();
    act(() => ask.mock.calls[1]![0]());
    expect(result.current).toBeNull();
    expect(read).toHaveBeenCalledWith(target.id);
    expect(openedSessions()[0]?.id).toBe(target.id);
    act(() => showView({ kind: "new" }));
    act(() => ask.mock.calls[2]![0]());
    act(() => openSessionAt(source, target, 23));
    expect(result.current).toBeNull();
    act(() => ask.mock.calls[3]![0]());
    expect(result.current?.seq).toBe(23);
    expect(read).toHaveBeenCalledTimes(1);
    act(() => openSessionAt(source, target, 34));
    expect(result.current?.seq).toBe(34);
    act(() => arrivedAt(result.current!));
  } finally {
    remove();
  }
});

test("a coordinator search opens the project at the matching message", () => {
  const target = session("chat", { mission: { id: "m" } });
  const source = createMockSource({ projects: [], sessions: [target] });
  const { result } = renderHook(() => useShownPlace(target.id));
  act(() => openSessionAt(source, target, 42));
  expect(currentView(getHistory())).toMatchObject({ kind: "mission", id: "m" });
  expect(result.current?.seq).toBe(42);
  act(() => arrivedAt(result.current!));
});

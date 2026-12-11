import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

let focused = true;

beforeEach(() => {
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function start(sessions: Session[]) {
  const source = createMockSource({ projects: [project("p1", "whaleshark")], sessions });
  const markRead = vi.spyOn(source, "markRead");
  const markSeen = vi.spyOn(source, "markSeen");
  return { ...renderApp({ source }), source, markRead, markSeen };
}

const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title},`) });
const unread = (title: string) => row(title).querySelector("[data-unread]") !== null;

describe("read marks while a session is shown", () => {
  test("opening an unread session marks it read", async () => {
    const { user, markRead } = start([session("a", { title: "Open", unread: true })]);
    await user.click(row("Open"));
    expect(markRead).toHaveBeenCalledWith("a");
    await waitFor(() => expect(unread("Open")).toBe(false));
  });

  test("a shown session that becomes unread while the window has focus is marked seen", async () => {
    const { user, source, markSeen } = start([session("a", { title: "Shown" }), session("b")]);
    await user.click(row("Shown"));
    expect(markSeen).not.toHaveBeenCalled();
    act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
    expect(markSeen).toHaveBeenCalledWith("a");
    await waitFor(() => expect(unread("Shown")).toBe(false));
  });

  test("without focus it stays unread until the window gains focus", async () => {
    const { user, source, markSeen } = start([session("a", { title: "Shown" })]);
    await user.click(row("Shown"));
    focused = false;
    act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
    expect(markSeen).not.toHaveBeenCalled();
    expect(unread("Shown")).toBe(true);
    focused = true;
    act(() => {
      fireEvent.focus(window);
    });
    expect(markSeen).toHaveBeenCalledWith("a");
    await waitFor(() => expect(unread("Shown")).toBe(false));
  });

  test("an item that arrives while the shown session is unread and focused marks it seen", async () => {
    const { user, source, markSeen } = start([session("a", { title: "Shown" })]);
    await user.click(row("Shown"));
    focused = false;
    act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
    focused = true;
    expect(markSeen).not.toHaveBeenCalled();
    act(() => void source.write("a", { id: "u", kind: "user", text: "Hello", time: Date.now() }));
    expect(markSeen).toHaveBeenCalledWith("a");
  });

  test("a session that is not shown is never marked", async () => {
    const { user, source, markSeen } = start([
      session("a", { title: "Shown" }),
      session("b", { title: "Other" }),
    ]);
    await user.click(row("Shown"));
    act(() => source.put({ sessions: [session("b", { title: "Other", unread: true })] }));
    act(() => void source.write("b", { id: "u", kind: "user", text: "Hello", time: Date.now() }));
    act(() => {
      fireEvent.focus(window);
    });
    expect(markSeen).not.toHaveBeenCalled();
    expect(unread("Other")).toBe(true);
  });

  test("a mark the user made stays while the session is shown", async () => {
    const { user, source } = start([session("a", { title: "Shown" })]);
    await user.click(row("Shown"));
    await act(async () => {
      await source.markUnread("a");
    });
    act(() => {
      fireEvent.focus(window);
    });
    await act(async () => {});
    expect(unread("Shown")).toBe(true);
  });
});

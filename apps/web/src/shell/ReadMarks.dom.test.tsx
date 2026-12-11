import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { goBack } from "../history/history";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { flush, liveSource, restart, result, sessionEntity, type FakeServer } from "../test/server";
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

  test("an item that arrives while the window has no focus does not mark the session seen", async () => {
    const { user, source, markSeen } = start([session("a", { title: "Shown" })]);
    await user.click(row("Shown"));
    focused = false;
    act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
    act(() => void source.write("a", { id: "u", kind: "user", text: "Hello", time: Date.now() }));
    expect(markSeen).not.toHaveBeenCalled();
    expect(unread("Shown")).toBe(true);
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

describe("read marks on the server's data", () => {
  const marks = (fake: FakeServer) =>
    fake.requests.flatMap((r) => (r.method === "sessions.markRead" ? [r.params] : []));

  async function startLive(sessions: Array<[id: string, title: string, data?: object]>) {
    const { fake, source } = await liveSource({
      entities: sessions.map(([id, title, data]) => sessionEntity(id, 1, { title, ...data })),
    });
    return { ...renderApp({ source }), source, fake };
  }

  const startOver = (fake: FakeServer, connection: number, seq: number, epoch = "t1") =>
    act(async () => {
      fake.replyTo(
        "timeline.subscribe",
        result({ epoch, seq, reset: true, older: false, items: [] }, connection),
      );
      await flush();
    });

  test("a session watched while the server restarts is marked up to where its timeline starts over", async () => {
    const { user, fake } = await startLive([["a", "Shown", { state: "working" }]]);
    await user.click(row("Shown"));
    await startOver(fake, 1, 10);
    await act(() =>
      restart(fake, [sessionEntity("a", 1, { title: "Shown", state: "stopped", unread: true })]),
    );
    expect(unread("Shown")).toBe(true);
    await startOver(fake, 2, 11, "t2");
    expect(marks(fake)).toEqual([{ session: "a", seq: 10 }]);
    await act(async () => {
      fake.replyTo("sessions.markRead", result({}, 2));
      await flush();
    });
    expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
  });

  test("going back to a session that became unread marks it once its timeline has loaded", async () => {
    const { user, fake } = await startLive([
      ["a", "First"],
      ["b", "Second"],
    ]);
    await user.click(row("First"));
    await startOver(fake, 1, 10);
    await user.click(row("Second"));
    await startOver(fake, 1, 20);
    act(() =>
      fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { title: "First", unread: true })]),
    );
    expect(marks(fake)).toEqual([]);
    act(() => goBack());
    expect(marks(fake)).toEqual([]);
    await startOver(fake, 1, 11);
    expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
  });

  test("a session's timeline is no longer followed once another view is shown", async () => {
    const { user, fake } = await startLive([["a", "Shown"]]);
    await user.click(row("Shown"));
    await startOver(fake, 1, 10);
    expect(fake.waiting()).not.toContain("timeline.unsubscribe");
    act(() => goBack());
    expect(fake.waiting()).toContain("timeline.unsubscribe");
  });
});

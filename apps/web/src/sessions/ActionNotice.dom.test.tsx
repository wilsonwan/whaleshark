import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { hour, project, session, T0, useFakeClock } from "../test/sessions";
import { noticeTime } from "./ActionNotice";
import type { RowAction } from "./data";
import { createMockSource, type MockOptions } from "./mock";
import type { Session } from "./model";
import type { Failure } from "./project-actions";

const projects = [project("p1", "whaleshark")];

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
});

type Gate = NonNullable<MockOptions["gate"]>;

function start(sessions: Session[], gate: Gate) {
  const source = createMockSource({ projects, sessions }, { gate });
  return { ...renderApp({ source }), source };
}

function failing(message: string, ...actions: RowAction[]): Gate {
  return (action) => (actions.includes(action as RowAction) ? { message } : undefined);
}

const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title},`) });
const notice = () => document.querySelector<HTMLElement>("[data-notice]");
const announced = () =>
  [...document.querySelectorAll("[aria-live=polite]")].map((region) => region.textContent ?? "");

async function choose(title: string, item: string, user: ReturnType<typeof renderApp>["user"]) {
  fireEvent.contextMenu(row(title), { clientX: 40, clientY: 80 });
  await screen.findByRole("menu");
  await user.click(screen.getByRole("menuitem", { name: item }));
}

async function renameByKeys(title: string, text: string) {
  fireEvent.keyDown(row(title), { key: "F2" });
  const field = screen.getByRole("textbox", { name: "Session title" });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
  await act(async () => {});
}

describe("the notice of a failed row action", () => {
  test.each([
    ["pin", "Pin", session("a", { title: "Row" })],
    ["unpin", "Unpin", session("a", { title: "Row", pinnedAt: T0 })],
    ["mark as read", "Mark as read", session("a", { title: "Row", unread: true })],
    ["mark as unread", "Mark as unread", session("a", { title: "Row" })],
    ["archive", "Archive", session("a", { title: "Row" })],
  ] as const)(
    "a failed %s says so, with the message, and is announced",
    async (action, item, entry) => {
      const { user } = start([entry], failing("The server said no", action));
      await choose("Row", item, user);
      await waitFor(() => expect(notice()).toBeTruthy());
      expect(notice()!.textContent).toContain(`Could not ${action} "Row"`);
      const message = within(notice()!).getByText("The server said no");
      expect(message.className).toContain("text-small");
      expect(message.className).toContain("text-muted");
      expect(notice()!.querySelector("svg.text-error")).toBeTruthy();
      expect(announced()).toContain("Could not " + action + ' "Row". The server said no');
      expect(row("Row")).toBeTruthy();
    },
  );

  test("a failed snooze, wake, unarchive and rename say so", async () => {
    const { user } = start(
      [
        session("a", { title: "Listed" }),
        session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
        session("x", { title: "Gone", archivedAt: T0 }),
      ],
      failing("No", "snooze", "wake", "unarchive", "rename"),
    );
    fireEvent.contextMenu(row("Listed"), { clientX: 40, clientY: 80 });
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitem", { name: "Snooze" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
    await waitFor(() => expect(notice()?.textContent).toContain('Could not snooze "Listed"'));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    await choose("Asleep", "Wake now", user);
    await waitFor(() => expect(notice()?.textContent).toContain('Could not wake "Asleep"'));
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await screen.findByRole("button", { name: /^Gone,/ });
    await choose("Gone", "Unarchive", user);
    await waitFor(() => expect(notice()?.textContent).toContain('Could not unarchive "Gone"'));
    await renameByKeys("Listed", "Better");
    expect(notice()?.textContent).toContain('Could not rename "Listed"');
    expect(row("Listed")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
  });

  test("a long title is cut with an ellipsis", async () => {
    const title = "A".repeat(90);
    const { user } = start([session("a", { title })], failing("No", "pin"));
    await choose("A+", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(notice()!.querySelector("bdi")!.textContent).toBe(`${"A".repeat(60)}…`);
  });

  test("a long message is cut where it is shown and where it is announced", async () => {
    const { user } = start([session("a", { title: "Row" })], failing("m".repeat(301), "pin"));
    await choose("Row", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    const cutMessage = `${"m".repeat(300)}…`;
    expect(within(notice()!).getByText(cutMessage)).toBeTruthy();
    expect(announced()).toContain(`Could not pin "Row". ${cutMessage}`);
  });

  test("a newer failure replaces it and is announced", async () => {
    const { user } = start(
      [session("a", { title: "One" }), session("b", { title: "Two" })],
      failing("First", "pin"),
    );
    await choose("One", "Pin", user);
    await waitFor(() => expect(notice()?.textContent).toContain('Could not pin "One"'));
    await choose("Two", "Pin", user);
    await waitFor(() => expect(notice()?.textContent).toContain('Could not pin "Two"'));
    expect(document.querySelectorAll("[data-notice]")).toHaveLength(1);
    expect(announced()).toContain('Could not pin "Two". First');
    expect(announced().join("")).not.toContain('"One"');
  });

  test("Dismiss removes it and puts focus on the rows' tab stop", async () => {
    const { user } = start([session("a", { title: "Row" })], failing("No", "pin"));
    await choose("Row", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    await user.click(within(notice()!).getByRole("button", { name: "Dismiss" }));
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(row("Row"));
  });

  test("a later action that succeeds removes it, one that fails keeps one", async () => {
    const { user } = start(
      [session("a", { title: "Row" }), session("b", { title: "Other" })],
      failing("No", "pin"),
    );
    await choose("Row", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    await choose("Other", "Mark as unread", user);
    await waitFor(() => expect(notice()).toBeNull());
    await choose("Row", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
  });

  test("a reply to an action asked before the notice's own neither replaces nor clears it", async () => {
    let release: (failure: Failure | undefined) => void = () => {};
    const { user } = start(
      [session("a", { title: "Slow" }), session("b", { title: "Fast" })],
      (action, id) =>
        id === "a" && action === "pin"
          ? new Promise<Failure | undefined>((resolve) => (release = resolve))
          : action === "pin"
            ? { message: "Fast failed" }
            : undefined,
    );
    await choose("Slow", "Pin", user);
    await choose("Fast", "Pin", user);
    await waitFor(() => expect(notice()?.textContent).toContain('"Fast"'));
    await act(async () => release(undefined));
    expect(notice()?.textContent).toContain('"Fast"');
  });

  test("while an action is on its way, the row's menu items are disabled, and come back on the reply", async () => {
    let release: (failure: Failure | undefined) => void = () => {};
    const { user } = start([session("a", { title: "Row" })], (action) =>
      action === "pin"
        ? new Promise<Failure | undefined>((resolve) => (release = resolve))
        : undefined,
    );
    await choose("Row", "Pin", user);
    fireEvent.contextMenu(row("Row"), { clientX: 40, clientY: 80 });
    await screen.findByRole("menu");
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent?.replace(/F2$/, ""))).toEqual([
      "Pin",
      "Rename",
      "Mark as unread",
      "Move to worktree…",
      "Continue in…",
      "Snooze",
      "Archive",
    ]);
    for (const item of items) expect(item.getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.keyDown(row("Row"), { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
    fireEvent.contextMenu(row("Row"), { clientX: 40, clientY: 80 });
    await screen.findByRole("menu");
    await act(async () => release({ message: "No" }));
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "Pin" }).getAttribute("aria-disabled"),
      ).toBeNull(),
    );
  });

  test("mark seen and the mark read sent on opening show nothing when they fail", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { user, source } = start([session("a", { title: "Row", unread: true })], (action) =>
      action === "mark as read" || action === "mark seen" ? { message: "No" } : undefined,
    );
    const markRead = vi.spyOn(source, "markRead");
    const markSeen = vi.spyOn(source, "markSeen");
    await user.click(row("Row"));
    await waitFor(() => expect(markSeen).toHaveBeenCalledWith("a"));
    expect(markRead).toHaveBeenCalledWith("a");
    await act(async () => {});
    expect(notice()).toBeNull();
  });
});

describe("the notice's time", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
      now: T0,
    });
  });

  test("it goes after 15 seconds with neither pointer nor focus inside", async () => {
    start([session("a", { title: "Row" })], failing("No", "rename"));
    await renameByKeys("Row", "Next");
    expect(notice()).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(noticeTime - 1);
    });
    expect(notice()).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(notice()).toBeNull();
  });

  test("it stays while hovered, and the time starts again when the pointer leaves", async () => {
    start([session("a", { title: "Row" })], failing("No", "rename"));
    await renameByKeys("Row", "Next");
    act(() => {
      vi.advanceTimersByTime(noticeTime - 1000);
    });
    fireEvent.pointerEnter(notice()!);
    act(() => {
      vi.advanceTimersByTime(noticeTime * 2);
    });
    expect(notice()).toBeTruthy();
    fireEvent.pointerLeave(notice()!);
    act(() => {
      vi.advanceTimersByTime(noticeTime - 1);
    });
    expect(notice()).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(notice()).toBeNull();
  });

  test("it stays while the focus is inside", async () => {
    start([session("a", { title: "Row" })], failing("No", "rename"));
    await renameByKeys("Row", "Next");
    act(() => within(notice()!).getByRole("button", { name: "Dismiss" }).focus());
    act(() => {
      vi.advanceTimersByTime(noticeTime * 2);
    });
    expect(notice()).toBeTruthy();
    act(() => row("Row").focus());
    act(() => {
      vi.advanceTimersByTime(noticeTime);
    });
    expect(notice()).toBeNull();
  });
});

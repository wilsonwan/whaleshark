import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { newSessionView, renderApp } from "../test/app";
import { hour, minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import { noticeTime } from "./ActionNotice";
import type { RowAction } from "./data";
import { createMockSource, type MockOptions } from "./mock";
import type { Failure } from "./project-actions";
import { maxTitleLength } from "@whaleshark/protocol";
import type { Session } from "./model";

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
});

function start(sessions: Session[]) {
  const source = createMockSource({ projects, sessions });
  return { ...renderApp({ source }), source };
}

function row(title: string) {
  return screen.getByRole("button", { name: new RegExp(`^${title},`) });
}

function queryRow(title: string) {
  return screen.queryByRole("button", { name: new RegExp(`^${title},`) });
}

function titles(name: string) {
  return within(screen.getByRole("list", { name }))
    .getAllByRole("button", { name: /, / })
    .map((element) => element.getAttribute("aria-label")!.split(", ")[0]);
}

function main() {
  return screen.getByRole("main", { name: "Main" });
}

async function openMenu(title: string) {
  fireEvent.contextMenu(row(title), { clientX: 40, clientY: 80 });
  return screen.findByRole("menu");
}

function menuItems() {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.replace(/F2$/, "").trim());
}

async function closeMenu(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

describe("opening a session", () => {
  test("a click opens the session view, marks it read and sets aria-current", async () => {
    const { user, source } = start([
      session("a", { title: "Fix the build", project: "p2", unread: true }),
    ]);
    const markRead = vi.spyOn(source, "markRead");
    expect(newSessionView()).toBeTruthy();
    await user.click(row("Fix the build"));
    expect(markRead).toHaveBeenCalledWith("a");
    expect(row("Fix the build").getAttribute("aria-current")).toBe("page");
    expect(row("Fix the build").getAttribute("aria-label")).not.toContain("unread");
    expect(newSessionView()).toBeNull();
    expect(within(main()).getByText("api-gateway")).toBeTruthy();
    expect(within(main()).getByText("Fix the build")).toBeTruthy();
  });

  test("Enter and Space on a focused row open it, and a read session is not marked again", async () => {
    const { user, source } = start([
      session("a", { title: "One", lastActivity: T0 }),
      session("b", { title: "Two", lastActivity: T0 - minute }),
    ]);
    const markRead = vi.spyOn(source, "markRead");
    row("One").focus();
    await user.keyboard("{Enter}");
    expect(row("One").getAttribute("aria-current")).toBe("page");
    row("Two").focus();
    await user.keyboard(" ");
    expect(row("Two").getAttribute("aria-current")).toBe("page");
    expect(row("One").getAttribute("aria-current")).toBeNull();
    expect(markRead).not.toHaveBeenCalled();
  });

  test("the top bar follows a rename at once, and shows New session for an empty title", async () => {
    const { user, source } = start([session("a", { title: "" })]);
    await user.click(row("New session"));
    expect(within(main()).getByText("New session")).toBeTruthy();
    act(() => source.put({ sessions: [session("a", { title: "Named" })] }));
    expect(within(main()).getByText("Named")).toBeTruthy();
  });

  test("the open session stays open when it is archived, its row moves, and when it is removed the New session view shows", async () => {
    const { user, source } = start([session("a", { title: "Keep" }), session("b")]);
    await user.click(row("Keep"));
    await act(() => source.archive("a"));
    expect(within(main()).getByText("Keep")).toBeTruthy();
    expect(queryRow("Keep")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    expect(row("Keep").getAttribute("aria-current")).toBe("page");
    act(() => source.remove({ sessions: ["a"] }));
    expect(newSessionView()).toBeTruthy();
  });
});

describe("row menu", () => {
  test("right-click, Shift+F10 and the Menu key open it", async () => {
    const { user } = start([session("a", { title: "One" })]);
    await openMenu("One");
    await closeMenu(user);
    expect(document.activeElement).toBe(row("One"));
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(await screen.findByRole("menu")).toBeTruthy();
    await closeMenu(user);
    expect(document.activeElement).toBe(row("One"));
    fireEvent.keyDown(row("One"), { key: "ContextMenu" });
    expect(await screen.findByRole("menu")).toBeTruthy();
  });

  test("its items depend on where the row is", async () => {
    const { user } = start([
      needing("n", "approval", T0, { title: "Asking" }),
      session("s", { title: "Listed", unread: true }),
      session("p", { title: "Held", pinnedAt: T0 }),
      session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
      session("x", { title: "Gone", archivedAt: T0 }),
    ]);
    await openMenu("Asking");
    expect(menuItems()).toEqual([
      "Pin",
      "Rename",
      "Mark as unread",
      "Move to worktree…",
      "Continue in…",
    ]);
    await closeMenu(user);
    await openMenu("Listed");
    expect(menuItems()).toEqual([
      "Pin",
      "Rename",
      "Mark as read",
      "Move to worktree…",
      "Continue in…",
      "Snooze",
      "Archive",
    ]);
    await closeMenu(user);
    await openMenu("Held");
    expect(menuItems()[0]).toBe("Unpin");
    await closeMenu(user);
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    await openMenu("Asleep");
    expect(menuItems()).toEqual([
      "Rename",
      "Mark as unread",
      "Move to worktree…",
      "Continue in…",
      "Wake now",
      "Archive",
    ]);
    await closeMenu(user);
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await openMenu("Gone");
    expect(menuItems()).toEqual(["Rename", "Mark as unread", "Unarchive"]);
  });

  test("Pin, Unpin, Mark as unread, Mark as read and Archive call their actions", async () => {
    const { user, source } = start([
      session("a", { title: "Plain" }),
      session("p", { title: "Held", pinnedAt: T0 }),
      session("u", { title: "New", unread: true }),
    ]);
    for (const [title, item, action, id] of [
      ["Plain", "Pin", "pin", "a"],
      ["Held", "Unpin", "unpin", "p"],
      ["Plain", "Mark as unread", "markUnread", "a"],
      ["New", "Mark as read", "markRead", "u"],
      ["Plain", "Archive", "archive", "a"],
    ] as const) {
      const spy = vi.spyOn(source, action);
      await openMenu(title);
      await user.click(screen.getByRole("menuitem", { name: item }));
      expect(spy).toHaveBeenCalledWith(id);
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  test("Wake now and Unarchive call their actions", async () => {
    const { user, source } = start([
      session("z", { title: "Asleep", snoozedUntil: T0 + hour, lastActivity: T0 }),
      session("x", { title: "Gone", archivedAt: T0 }),
    ]);
    const wake = vi.spyOn(source, "wake");
    const unarchive = vi.spyOn(source, "unarchive");
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    await openMenu("Asleep");
    await user.click(screen.getByRole("menuitem", { name: "Wake now" }));
    expect(wake).toHaveBeenCalledWith("z");
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await openMenu("Gone");
    await user.click(screen.getByRole("menuitem", { name: "Unarchive" }));
    expect(unarchive).toHaveBeenCalledWith("x");
    expect(titles("Sessions")).toEqual(["Asleep", "Gone"]);
  });

  const at = (...parts: [number, number, number, number]) =>
    new Date(parts[0], parts[1], parts[2], parts[3]).getTime();

  test.each([
    ["Until tomorrow at 09:00", at(2026, 2, 18, 23) + 59 * minute, at(2026, 2, 19, 9)],
    ["Until Monday at 09:00", at(2026, 2, 23, 10), at(2026, 2, 30, 9)],
  ])("Snooze %s, chosen at %i, wakes at %i", async (item, now, until) => {
    vi.setSystemTime(now);
    const { user, source } = start([session("a", { title: "Row", lastActivity: now })]);
    const snooze = vi.spyOn(source, "snooze");
    await openMenu("Row");
    await user.click(screen.getByRole("menuitem", { name: "Snooze" }));
    // A plain click: jsdom has no layout, so moving the pointer would leave the submenu.
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
    expect(snooze).toHaveBeenCalledWith("a", until);
  });

  test("it closes when its session moves or is removed", async () => {
    const { source } = start([session("a", { title: "One" }), session("b", { title: "Two" })]);
    await openMenu("One");
    act(() => source.put({ sessions: [needing("a", "approval", T0, { title: "One" })] }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await openMenu("Two");
    act(() => source.remove({ sessions: ["b"] }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  test("after an action that moves the row, focus follows it", async () => {
    const { user } = start([
      session("a", { title: "One", lastActivity: T0 }),
      session("b", { title: "Two", lastActivity: T0 - minute }),
    ]);
    row("Two").focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu");
    await user.click(screen.getByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(titles("Sessions")).toEqual(["Two", "One"]);
    await waitFor(() => expect(document.activeElement).toBe(row("Two")));
  });
});

describe("rename", () => {
  test("F2 starts it with the title selected, and Enter saves the trimmed text", async () => {
    const { user, source } = start([session("a", { title: "Old name" })]);
    const rename = vi.spyOn(source, "rename");
    row("Old name").focus();
    await user.keyboard("{F2}");
    const field = screen.getByRole("textbox", { name: "Session title" }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Old name");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 8]);
    await user.keyboard("  New name  {Enter}");
    expect(rename).toHaveBeenCalledWith("a", "New name");
    expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
    expect(document.activeElement).toBe(row("New name"));
  });

  test("the field takes no more than the longest title a session can have", async () => {
    const { user, source } = start([session("a", { title: "Old name" })]);
    const rename = vi.spyOn(source, "rename");
    row("Old name").focus();
    await user.keyboard("{F2}");
    await user.paste("x".repeat(maxTitleLength + 20));
    await user.keyboard("{Enter}");
    expect(rename).toHaveBeenCalledWith("a", "x".repeat(maxTitleLength));
  });

  test("moving focus away saves", async () => {
    const { user, source } = start([session("a", { title: "Old" })]);
    const rename = vi.spyOn(source, "rename");
    row("Old").focus();
    await user.keyboard("{F2}Blurred");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(rename).toHaveBeenCalledWith("a", "Blurred");
    expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
  });

  test("Escape, empty or unchanged text call no action, and the row keeps focus", async () => {
    const { user, source } = start([session("a", { title: "Same" })]);
    const rename = vi.spyOn(source, "rename");
    row("Same").focus();
    await user.keyboard("{F2}Other{Escape}");
    expect(document.activeElement).toBe(row("Same"));
    await user.keyboard("{F2}{Enter}");
    await user.keyboard("{F2}  Same {Enter}");
    await user.keyboard("{F2}{Backspace}   {Enter}");
    expect(rename).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(row("Same"));
  });

  test("a row that moves to another list cancels the rename, and focus follows the row", async () => {
    const { user, source } = start([
      session("a", { title: "Moving" }),
      session("b", { snoozedUntil: T0 + hour }),
    ]);
    const rename = vi.spyOn(source, "rename");
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    row("Moving").focus();
    await user.keyboard("{F2}Typed");
    act(() =>
      source.put({ sessions: [session("a", { title: "Moving", snoozedUntil: T0 + hour })] }),
    );
    expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
    expect(rename).not.toHaveBeenCalled();
    expect(titles("Snoozed")).toContain("Moving");
    await waitFor(() => expect(document.activeElement).toBe(row("Moving")));
  });

  test("a rename goes on when the session starts to need the user", async () => {
    const { user, source } = start([session("a", { title: "Asking" })]);
    const rename = vi.spyOn(source, "rename");
    row("Asking").focus();
    await user.keyboard("{F2}Typed");
    act(() => source.put({ sessions: [needing("a", "question", T0, { title: "Asking" })] }));
    await user.keyboard(" on{Enter}");
    expect(rename).toHaveBeenCalledExactlyOnceWith("a", "Typed on");
  });
});

test("a row reached by keyboard keeps its quick actions shown while focus moves into them", async () => {
  const style = document.createElement("style");
  style.textContent =
    ".quick-actions { display: none } [data-actions] .quick-actions { display: flex }";
  document.head.append(style);
  try {
    const { user } = start([session("a", { title: "First" })]);
    screen.getByRole("button", { name: "Automations" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(row("First"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Snooze" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Archive" }));
  } finally {
    style.remove();
  }
});

describe("keyboard, with the quick actions hidden", () => {
  beforeEach(() => {
    const style = document.createElement("style");
    style.textContent = ".quick-actions { display: none }";
    document.head.append(style);
    return () => style.remove();
  });

  const sessions = () => [
    needing("n", "approval", T0, { title: "Asking", lastActivity: T0 + minute }),
    session("a", { title: "First", lastActivity: T0 }),
    session("b", { title: "Second", lastActivity: T0 - minute }),
    session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
  ];

  const moved = needing("b", "secret", T0, { title: "Second", lastActivity: T0 + hour });

  test("the rows are one tab stop, entered at the first row or the open session's row", async () => {
    const { user } = start(sessions());
    screen.getByRole("button", { name: "Automations" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(row("Asking"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Snoozed/ }));
    await user.click(row("Second"));
    screen.getByRole("button", { name: "Automations" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(row("Second"));
  });

  test("after the arrows, Tab and Shift+Tab leave the lists, and coming back lands on the open session", async () => {
    const { user } = start([
      session("a", { title: "First", lastActivity: T0 }),
      session("b", { title: "Second", lastActivity: T0 - minute }),
      session("c", { title: "Third", lastActivity: T0 - 2 * minute }),
    ]);
    await user.click(row("Third"));
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(row("First"));
    expect(row("First").tabIndex).toBe(0);
    expect(row("Third").tabIndex).toBe(-1);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Settings" }));
    expect(row("Third").tabIndex).toBe(0);
    expect(row("First").tabIndex).toBe(-1);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(row("Third"));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(row("Second"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Automations" }));
  });

  test("Up, Down, Home and End move across the lists and the open drawer, with no wrap", async () => {
    const { user } = start(sessions());
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    row("Asking").focus();
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(row("Asking"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row("First"));
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(row("Asleep"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row("Asleep"));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(row("Asking"));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(row("Asleep"));
  });

  test("focus follows a row that moves", async () => {
    const { source } = start(sessions());
    row("Second").focus();
    act(() => source.put({ sessions: [moved] }));
    expect(titles("Sessions")).toEqual(["Second", "Asking", "First"]);
    await waitFor(() => expect(document.activeElement).toBe(row("Second")));
  });

  test("a row that leaves the visible rows hands focus to the row in its place, or the one before", async () => {
    const { source } = start(sessions());
    row("First").focus();
    await act(() => source.archive("a"));
    await waitFor(() => expect(document.activeElement).toBe(row("Second")));
    await act(() => source.archive("b"));
    await waitFor(() => expect(document.activeElement).toBe(row("Asking")));
  });

  test("a row that no longer has focus does not pull focus back when it moves", async () => {
    const { source } = start(sessions());
    row("Second").focus();
    act(() => row("Second").blur());
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(document.body);
    act(() => source.put({ sessions: [moved] }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(document.body);
  });

  test("with no rows left, focus goes to the Search button", async () => {
    const { source } = start([session("a", { title: "Only" })]);
    row("Only").focus();
    await act(() => source.archive("a"));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Search" })),
    );
  });
});

describe("the notice of a failed row action", () => {
  type Gate = NonNullable<MockOptions["gate"]>;

  function startGated(sessions: Session[], gate: Gate) {
    const source = createMockSource({ projects, sessions }, { gate });
    return { ...renderApp({ source }), source };
  }

  function failing(message: string, ...actions: RowAction[]): Gate {
    return (action) => (actions.includes(action as RowAction) ? { message } : undefined);
  }

  const notice = () => document.querySelector<HTMLElement>("[data-notice]");
  const announced = () =>
    [...document.querySelectorAll("[aria-live=polite]")].map((region) => region.textContent ?? "");

  async function choose(title: string, item: string, user: ReturnType<typeof renderApp>["user"]) {
    await openMenu(title);
    await user.click(screen.getByRole("menuitem", { name: item }));
  }

  async function renameByKeys(title: string, text: string) {
    fireEvent.keyDown(row(title), { key: "F2" });
    const field = screen.getByRole("textbox", { name: "Session title" });
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => {});
  }

  test("a failed pin says so, with the message, and is announced", async () => {
    const { user } = startGated(
      [session("a", { title: "Row" })],
      failing("The server said no", "pin"),
    );
    await choose("Row", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    expect(notice()!.textContent).toContain('Could not pin "Row"');
    expect(within(notice()!).getByText("The server said no")).toBeTruthy();
    expect(announced()).toContain('Could not pin "Row". The server said no');
    expect(row("Row")).toBeTruthy();
  });

  test("a failed archive of a working session, snooze, wake, unarchive and rename say so", async () => {
    const { user } = startGated(
      [
        session("a", { title: "Listed" }),
        session("w", { title: "Busy", state: "working" }),
        session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
        session("x", { title: "Gone", archivedAt: T0 }),
      ],
      failing("No", "archive", "snooze", "wake", "unarchive", "rename"),
    );
    await openMenu("Busy");
    const archive = screen.getByRole("menuitem", { name: "Archive" });
    expect(archive.getAttribute("aria-disabled")).toBeNull();
    await user.click(archive);
    await waitFor(() => expect(notice()?.textContent).toContain('Could not archive "Busy"'));
    expect(row("Busy")).toBeTruthy();
    await openMenu("Listed");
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

  test("a long title and a long message are cut where they are shown and where they are announced", async () => {
    const title = "A".repeat(90);
    const { user } = startGated([session("a", { title })], failing("m".repeat(301), "pin"));
    await choose("A+", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    const cutTitle = `${"A".repeat(60)}…`;
    const cutMessage = `${"m".repeat(300)}…`;
    expect(notice()!.querySelector("bdi")!.textContent).toBe(cutTitle);
    expect(within(notice()!).getByText(cutMessage)).toBeTruthy();
    expect(announced()).toContain(`Could not pin "${cutTitle}". ${cutMessage}`);
  });

  test("a newer failure replaces it and is announced", async () => {
    const { user } = startGated(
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
    const { user } = startGated([session("a", { title: "Row" })], failing("No", "pin"));
    await choose("Row", "Pin", user);
    await waitFor(() => expect(notice()).toBeTruthy());
    await user.click(within(notice()!).getByRole("button", { name: "Dismiss" }));
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(row("Row"));
  });

  test("a later action that succeeds removes it, one that fails keeps one", async () => {
    const { user } = startGated(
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
    const { user } = startGated(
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
    const { user } = startGated([session("a", { title: "Row" })], (action) =>
      action === "pin"
        ? new Promise<Failure | undefined>((resolve) => (release = resolve))
        : undefined,
    );
    await choose("Row", "Pin", user);
    await openMenu("Row");
    const items = screen.getAllByRole("menuitem");
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.getAttribute("aria-disabled")).toBe("true");
    await closeMenu(user);
    fireEvent.keyDown(row("Row"), { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
    await openMenu("Row");
    await act(async () => release({ message: "No" }));
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "Pin" }).getAttribute("aria-disabled"),
      ).toBeNull(),
    );
  });

  test("mark seen and the mark read sent on opening show nothing when they fail", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { user, source } = startGated([session("a", { title: "Row", unread: true })], (action) =>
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

  describe("its time", () => {
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
        now: T0,
      });
    });

    test("it goes after 15 seconds with neither pointer nor focus inside", async () => {
      startGated([session("a", { title: "Row" })], failing("No", "rename"));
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

    test("it stays while hovered or while the focus is inside, and the time starts again when they leave", async () => {
      startGated([session("a", { title: "Row" })], failing("No", "rename"));
      await renameByKeys("Row", "Next");
      act(() => {
        vi.advanceTimersByTime(noticeTime - 1000);
      });
      fireEvent.pointerEnter(notice()!);
      act(() => {
        vi.advanceTimersByTime(noticeTime * 2);
      });
      expect(notice()).toBeTruthy();
      act(() => within(notice()!).getByRole("button", { name: "Dismiss" }).focus());
      fireEvent.pointerLeave(notice()!);
      act(() => {
        vi.advanceTimersByTime(noticeTime * 2);
      });
      expect(notice()).toBeTruthy();
      act(() => row("Row").focus());
      act(() => {
        vi.advanceTimersByTime(noticeTime - 1);
      });
      expect(notice()).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(notice()).toBeNull();
    });
  });
});

describe("choosing several rows", () => {
  const four = ["a", "b", "c", "d"].map((id, index) =>
    session(id, { lastActivity: T0 - index * minute }),
  );
  const pick = (id: string) => row(`Session ${id}`);
  const selected = () =>
    within(screen.getByRole("list", { name: "Sessions" }))
      .getAllByRole("button", { name: /, selected$/ })
      .map((element) => element.getAttribute("aria-label")!.split(",")[0]);
  const bar = () => screen.queryByRole("toolbar", { name: "Selected sessions" });
  const barButton = (name: string) => within(bar()!).getByRole("button", { name });

  async function ctrlClick(user: ReturnType<typeof renderApp>["user"], ...ids: string[]) {
    await user.keyboard("{Control>}");
    for (const id of ids) await user.click(pick(id));
    await user.keyboard("{/Control}");
  }

  test("Ctrl click adds and takes away a row, Shift click takes the rows from the open one, and a plain click clears and opens", async () => {
    const { user } = start(four);
    await ctrlClick(user, "a", "c");
    expect(selected()).toEqual(["Session a", "Session c"]);
    expect(within(bar()!).getByRole("status").textContent).toBe("2 selected");
    expect(pick("a").getAttribute("aria-current")).toBeNull();
    await ctrlClick(user, "a");
    expect(selected()).toEqual(["Session c"]);
    await user.click(pick("b"));
    expect(bar()).toBeNull();
    expect(pick("b").getAttribute("aria-current")).toBe("page");
    await user.keyboard("{Shift>}");
    await user.click(pick("d"));
    await user.keyboard("{/Shift}");
    expect(selected()).toEqual(["Session b", "Session c", "Session d"]);
  });

  test("the keyboard chooses, extends, takes all and clears", async () => {
    const { user } = start(four);
    pick("a").focus();
    await user.keyboard("{Control>} {/Control}");
    expect(selected()).toEqual(["Session a"]);
    expect(pick("a").getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
    expect(selected()).toEqual(["Session a", "Session b", "Session c"]);
    expect(document.activeElement).toBe(pick("c"));
    await user.keyboard("{Shift>}{ArrowUp}{/Shift}");
    expect(selected()).toEqual(["Session a", "Session b"]);
    await user.keyboard("{Control>}a{/Control}");
    expect(selected()).toEqual(["Session a", "Session b", "Session c", "Session d"]);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(selected()).toEqual(["Session a", "Session c", "Session d"]);
    await user.keyboard("{Escape}");
    expect(bar()).toBeNull();
  });

  test("Ctrl clicks in quick succession all count", () => {
    start(four);
    act(() => {
      for (const id of ["a", "b", "c"])
        pick(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    });
    expect(selected()).toEqual(["Session a", "Session b", "Session c"]);
  });

  test("archives them together and one Undo brings them all back", async () => {
    const { user, source } = start([...four, session("w", { state: "working" })]);
    const archive = vi.spyOn(source, "archive");
    await ctrlClick(user, "a", "c", "w");
    await user.click(barButton("Archive"));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
    expect(archive.mock.calls.map(([id]) => id)).toEqual(["a", "c"]);
    expect(bar()).toBeNull();
    const notice = await screen.findByText("2 sessions archived, 1 left as it was");
    expect(queryRow("Session a")).toBeNull();
    await user.click(within(notice.parentElement!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(pick("a")).toBeTruthy());
    expect(pick("c")).toBeTruthy();
  });

  test("pins them in their order, offers Unpin when all are pinned, marks read only the unread ones, and snoozes from the bar's menu", async () => {
    const { user, source } = start([
      session("a", { unread: true, lastActivity: T0 }),
      session("b", { lastActivity: T0 - minute }),
    ]);
    const pin = vi.spyOn(source, "pin");
    const markRead = vi.spyOn(source, "markRead");
    const snooze = vi.spyOn(source, "snooze");
    await ctrlClick(user, "a", "b");
    await user.click(barButton("Mark as read"));
    await waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
    expect(markRead).toHaveBeenCalledWith("a");
    await ctrlClick(user, "a", "b");
    await user.click(barButton("Pin"));
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
    expect(pin.mock.calls.map(([id]) => id)).toEqual(["b", "a"]);
    await ctrlClick(user, "a", "b");
    expect(barButton("Unpin")).toBeTruthy();
    barButton("Snooze").focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
    await waitFor(() => expect(snooze).toHaveBeenCalledTimes(2));
    expect(snooze.mock.calls[0]![1]).toBe(T0 + hour);
    expect(await screen.findByText("2 sessions snoozed")).toBeTruthy();
  });

  test("right click on a chosen row opens a menu for all of them, on another one its own menu", async () => {
    const { user } = start(four);
    await ctrlClick(user, "a", "b");
    fireEvent.contextMenu(pick("a"), { clientX: 40, clientY: 80 });
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: /Rename/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Archive" })).toBeTruthy();
    await closeMenu(user);
    fireEvent.contextMenu(pick("c"), { clientX: 40, clientY: 80 });
    expect(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: /Rename/ }),
    ).toBeTruthy();
    expect(bar()).toBeNull();
  });

  test("asks once before archiving sessions that take subagents along", async () => {
    const { user, source } = start([
      session("a"),
      session("b"),
      session("k", { parent: "a", lastActivity: T0 - 10 * minute }),
    ]);
    const archive = vi.spyOn(source, "archive");
    await ctrlClick(user, "a", "b");
    await user.click(barButton("Archive"));
    const dialog = await screen.findByRole("dialog", {
      name: "Archive these sessions and their subagents?",
    });
    expect(dialog.textContent).toContain("Known unarchived subagents: 1");
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
  });
});

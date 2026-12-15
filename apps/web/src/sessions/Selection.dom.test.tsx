import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { hour, minute, project, session, T0, useFakeClock } from "../test/sessions";
import { createMockSource } from "./mock";
import type { Session } from "./model";

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
});

const rows = ["a", "b", "c", "d"].map((id, index) =>
  session(id, { lastActivity: T0 - index * minute }),
);

function start(sessions: Session[] = rows) {
  const source = createMockSource({ projects: [project("p1")], sessions });
  return { ...renderApp({ source }), source };
}

const row = (id: string) => screen.getByRole("button", { name: new RegExp(`^Session ${id},`) });
const selected = () =>
  within(screen.getByRole("list", { name: "Sessions" }))
    .getAllByRole("button", { name: /, selected$/ })
    .map((element) => element.getAttribute("aria-label")!.split(",")[0]);
const bar = () => screen.queryByRole("toolbar", { name: "Selected sessions" });
const barButton = (name: string) => within(bar()!).getByRole("button", { name });

describe("choosing rows", () => {
  test("Ctrl click adds and takes away a row, and a plain click clears and opens", async () => {
    const { user } = start();
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("c"));
    await user.keyboard("{/Control}");
    expect(selected()).toEqual(["Session a", "Session c"]);
    expect(within(bar()!).getByRole("status").textContent).toBe("2 selected");
    expect(row("a").getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.keyboard("{/Control}");
    expect(selected()).toEqual(["Session c"]);
    await user.click(row("b"));
    expect(bar()).toBeNull();
    expect(row("b").getAttribute("aria-current")).toBe("page");
  });

  test("Shift click takes the rows from the open one", async () => {
    const { user } = start();
    await user.click(row("b"));
    await user.keyboard("{Shift>}");
    await user.click(row("d"));
    await user.keyboard("{/Shift}");
    expect(selected()).toEqual(["Session b", "Session c", "Session d"]);
  });

  test("the keyboard chooses, extends, takes all and clears", async () => {
    const { user } = start();
    row("a").focus();
    await user.keyboard("{Control>} {/Control}");
    expect(selected()).toEqual(["Session a"]);
    expect(row("a").getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
    expect(selected()).toEqual(["Session a", "Session b", "Session c"]);
    expect(document.activeElement).toBe(row("c"));
    await user.keyboard("{Shift>}{ArrowUp}{/Shift}");
    expect(selected()).toEqual(["Session a", "Session b"]);
    await user.keyboard("{Control>}a{/Control}");
    expect(selected()).toEqual(["Session a", "Session b", "Session c", "Session d"]);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(selected()).toEqual(["Session a", "Session c", "Session d"]);
    await user.keyboard("{Escape}");
    expect(bar()).toBeNull();
  });
});

describe("acting on the chosen rows", () => {
  test("archives them together and one Undo brings them all back", async () => {
    const { user, source } = start([...rows, session("w", { state: "working" })]);
    const archive = vi.spyOn(source, "archive");
    await user.keyboard("{Control>}");
    for (const id of ["a", "c", "w"]) await user.click(row(id));
    await user.keyboard("{/Control}");
    await user.click(barButton("Archive"));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
    expect(archive.mock.calls.map(([id]) => id)).toEqual(["a", "c"]);
    expect(bar()).toBeNull();
    const notice = await screen.findByText("2 sessions archived, 1 left as it was");
    expect(screen.queryByRole("button", { name: /^Session a,/ })).toBeNull();
    await user.click(within(notice.parentElement!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(row("a")).toBeTruthy());
    expect(row("c")).toBeTruthy();
  });

  test("pins them in their order, and offers Unpin when all are pinned", async () => {
    const { user, source } = start();
    const pin = vi.spyOn(source, "pin");
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("b"));
    await user.keyboard("{/Control}");
    await user.click(barButton("Pin"));
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
    expect(pin.mock.calls.map(([id]) => id)).toEqual(["b", "a"]);
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("b"));
    await user.keyboard("{/Control}");
    expect(barButton("Unpin")).toBeTruthy();
  });

  test("marks read only the unread ones, and snoozes from the bar's menu", async () => {
    const { user, source } = start([
      session("a", { unread: true }),
      session("b", { snoozedUntil: null }),
    ]);
    const markRead = vi.spyOn(source, "markRead");
    const snooze = vi.spyOn(source, "snooze");
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("b"));
    await user.keyboard("{/Control}");
    await user.click(barButton("Mark as read"));
    await waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
    expect(markRead).toHaveBeenCalledWith("a");
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("b"));
    await user.keyboard("{/Control}");
    barButton("Snooze").focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
    await waitFor(() => expect(snooze).toHaveBeenCalledTimes(2));
    expect(snooze.mock.calls[0]![1]).toBe(T0 + hour);
    expect(await screen.findByText("2 sessions snoozed")).toBeTruthy();
  });

  test("right click on a chosen row opens a menu for all of them, on another one its own menu", async () => {
    const { user } = start();
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("b"));
    await user.keyboard("{/Control}");
    fireEvent.contextMenu(row("a"), { clientX: 40, clientY: 80 });
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: /Rename/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Archive" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.contextMenu(row("c"), { clientX: 40, clientY: 80 });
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
    await user.keyboard("{Control>}");
    await user.click(row("a"));
    await user.click(row("b"));
    await user.keyboard("{/Control}");
    await user.click(barButton("Archive"));
    const dialog = await screen.findByRole("dialog", {
      name: "Archive these sessions and their subagents?",
    });
    expect(dialog.textContent).toContain("Known unarchived subagents: 1");
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
  });
});

test("the row menu's Snooze offers Undo", async () => {
  const { user } = start();
  fireEvent.contextMenu(row("a"), { clientX: 40, clientY: 80 });
  await user.click(await screen.findByRole("menuitem", { name: "Snooze" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
  await screen.findByText("Session snoozed");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(row("a")).toBeTruthy());
});

test("Ctrl clicks in quick succession all count", () => {
  start();
  act(() => {
    for (const id of ["a", "b", "c"])
      row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  });
  expect(selected()).toEqual(["Session a", "Session b", "Session c"]);
});

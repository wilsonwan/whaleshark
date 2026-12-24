import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history";
import { renderApp, toggleSidebar } from "../test/app";
import { hour, project, session, T0, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { createMockSource } from "./mock";

beforeEach(() => useFakeClock());
afterEach(() => {
  restoreRealTimers();
  vi.restoreAllMocks();
});

async function start() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("a", { title: "Fix the build" }),
      session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
    ],
  });
  const app = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  return { ...app, source };
}

const menuButton = () => screen.getByRole("button", { name: "Session menu" });
const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const main = () => within(screen.getByRole("main"));

async function choose(user: Awaited<ReturnType<typeof start>>["user"], name: string) {
  await user.click(menuButton());
  await user.click(await screen.findByRole("menuitem", { name }));
}

test("the header offers what the row in the sidebar offers, and the items of its page", async () => {
  const { user } = await start();
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Fix the build,/ }));
  await screen.findByRole("menu");
  const row = items().map((name) => name?.replace("F2", ""));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).toEqual([
    "Changes",
    "Files",
    "Terminal",
    "Browser",
    "Linked PRs and issues",
    "Subagents",
    "Pin",
    "Rename",
    "Mark as unread",
    "Snooze",
    "Archive",
    "What to show",
    "Your messages",
    "Side chatCtrl+Shift+S",
    "Move to worktree…",
    "Details",
  ]);
  expect(items().filter((name) => row.includes(name!))).toEqual(row);
});

test("Rename turns the title in the header into a field, and focus returns to the menu", async () => {
  const { user, source } = await start();
  const rename = vi.spyOn(source, "rename");
  await choose(user, "Rename");
  const field = await main().findByRole("textbox", { name: "Session title" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  await user.keyboard("Other{Escape}");
  expect(rename).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(menuButton());

  await choose(user, "Rename");
  await waitFor(() =>
    expect(document.activeElement).toBe(main().getByRole("textbox", { name: "Session title" })),
  );
  await user.keyboard("Repair the build{Enter}");
  expect(rename).toHaveBeenCalledWith("a", "Repair the build");
  expect(await main().findByText("Repair the build")).toBeTruthy();
});

test("Pin acts at once, Archive offers Undo in the sidebar, and a failure is said there", async () => {
  const { user, source } = await start();
  await choose(user, "Pin");
  await user.click(menuButton());
  expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  vi.spyOn(source, "markUnread").mockResolvedValue({
    ok: false,
    failure: { code: "unavailable", message: "The computer is away." },
  } as never);
  act(() => toggleSidebar());
  expect(screen.queryByRole("complementary", { name: "Sidebar" })).toBeNull();
  await choose(user, "Mark as unread");
  const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
  expect(await within(sidebar).findAllByText(/The computer is away/)).toBeTruthy();

  await choose(user, "Archive");
  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
});

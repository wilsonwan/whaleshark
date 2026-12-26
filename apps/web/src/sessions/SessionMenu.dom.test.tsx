import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history";
import { connectedState } from "../test/server";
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
    "Your messages",
    "Start the agent anew",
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

test.each([false, true])(
  "start anew offers a summary, off at first, and marks the conversation (%s)",
  async (summary) => {
    const { user, source } = await start();
    const change = vi.spyOn(source, "switchAgent");
    await choose(user, "Start the agent anew");
    const box = await screen.findByRole("checkbox", { name: "Give it a summary" });
    expect(box.getAttribute("aria-checked")).toBe("false");
    if (summary) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Start anew" }));
    expect(change).toHaveBeenCalledWith("a", "sample-ready", summary);
    expect(
      await screen.findByText(
        summary ? "Started the agent anew with a summary" : "Started the agent anew",
      ),
    ).toBeTruthy();
  },
);

test("a running session cannot start anew", async () => {
  const { user, source } = await start();
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).not.toContain("Start the agent anew");
});

test("the menu leaves out starting anew on an older server", async () => {
  const { user, source } = await start();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1, undefined, []),
    machine: "studio",
    live: true,
    tooOld: false,
  });
  await act(async () => {
    source.put({ sessions: [session("a")] });
  });
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).not.toContain("Start the agent anew");
});

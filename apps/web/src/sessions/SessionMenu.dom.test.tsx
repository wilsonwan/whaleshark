import { writeSavedSetting } from "../saved-settings";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history";
import { connectedState } from "../test/server";
import { renderApp, toggleSidebar } from "../test/app";
import { hour, project, session, T0, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { createMockSource, sampleSettings } from "./mock";

beforeEach(() => useFakeClock());
afterEach(() => {
  restoreRealTimers();
  vi.restoreAllMocks();
});

async function start(settings = sampleSettings) {
  const source = createMockSource({
    settings,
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
    "Suggest a new name",
    "Mark as unread",
    "Snooze",
    "Archive",
    "Your messages",
    "Start the agent anew",
    "Side chatCtrl+Shift+S",
    "Move to worktree…",
    "Move into a project…",
    "Details",
  ]);
  expect(items().filter((name) => row.includes(name!))).toEqual(row);
});

test("a suggestion replaces the name once and Undo puts it back without asking again", async () => {
  const { user, source } = await start();
  const suggest = vi.spyOn(source, "suggestName");
  await choose(user, "Suggest a new name");
  expect(await main().findByText("Update the tests")).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await main().findByText("Fix the build")).toBeTruthy();
  expect(suggest).toHaveBeenCalledExactlyOnceWith("a", "Fix the build");
  suggest.mockResolvedValue({ ok: false, failure: { message: "Writer timed out." } });
  await choose(user, "Suggest a new name");
  expect(await screen.findByText("Writer timed out.")).toBeTruthy();
  expect(main().getByText("Fix the build")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test.each(["openai", "anthropic"] as const)(
  "an API writer needs a usable connection for %s",
  async (kind) => {
    const { user, source } = await start({
      ...sampleSettings,
      titleWriter: "api",
      titleApi: { kind, address: "https://example.com", model: "small" },
    });
    const state = vi.spyOn(source, "titleApiState");
    const suggest = vi.spyOn(source, "suggestName");
    await user.click(menuButton());
    await screen.findByRole("menu");
    await waitFor(() => expect(state).toHaveBeenCalled());
    if (kind === "openai")
      expect(await screen.findByRole("menuitem", { name: "Suggest a new name" })).toBeTruthy();
    else expect(items()).not.toContain("Suggest a new name");
    expect(suggest).not.toHaveBeenCalled();
  },
);

test("an older server offers Rename alone", async () => {
  const { user, source } = await start();
  const status = {
    source: "server" as const,
    state: connectedState(1),
    machine: "local",
    live: true,
    tooOld: false,
  };
  source.getConnection = () => status;
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).toContain("Rename");
  expect(items()).not.toContain("Suggest a new name");
});

test("the session menu hides suggestions without a writer", async () => {
  const { user, source } = await start();
  source.canWriteTitles = () => false;
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).not.toContain("Suggest a new name");
});

test("the session menu follows a changed shortcut and leaves out a removed one", async () => {
  const { user } = await start();
  await user.click(menuButton());
  await screen.findByRole("menu");
  act(() => writeSavedSetting("keyboard.shortcuts", { "session.sideChat": "Alt+J" }));
  expect(items()).toContain("Side chatAlt+J");
  act(() => writeSavedSetting("keyboard.shortcuts", { "session.sideChat": null }));
  expect(items()).toContain("Side chat");
});

test("leaving the header title alone preserves a rename from another device", async () => {
  const { user, source } = await start();
  await choose(user, "Rename");
  await main().findByRole("textbox", { name: "Session title" });
  await act(async () => {
    await source.rename("a", "New");
  });
  const rename = vi.spyOn(source, "rename");
  await user.tab();
  expect(rename).not.toHaveBeenCalled();
  expect(await main().findByText("New")).toBeTruthy();
});

test("a conflicting rename survives leaving the header", async () => {
  const { user, source } = await start();
  act(() => source.put({ sessions: [session("b")] }));
  await choose(user, "Rename");
  await main().findByRole("textbox", { name: "Session title" });
  await user.keyboard("Mine");
  act(() => source.put({ sessions: [session("a", { title: "Theirs" })] }));
  await user.click(screen.getByRole("button", { name: /^Session b,/ }));
  await user.click(screen.getByRole("button", { name: /^Theirs,/ }));
  await choose(user, "Rename");
  expect(
    ((await main().findByRole("textbox", { name: "Session title" })) as HTMLInputElement).value,
  ).toBe("Mine");
  await user.tab();
  expect(main().getByText("Theirs")).toBeTruthy();
});

test("a conflicting rename keeps the typed title in the header", async () => {
  const { user, source } = await start();
  await choose(user, "Rename");
  await main().findByRole("textbox", { name: "Session title" });
  await user.keyboard("Mine");
  act(() => source.put({ sessions: [session("a", { title: "Theirs" })] }));
  await user.keyboard("{Enter}");
  expect(main().getByDisplayValue("Mine")).toBeTruthy();
  expect(main().getByText("Now “Theirs”")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(main().getByText("Theirs")).toBeTruthy();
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
  expect(rename).toHaveBeenCalledWith("a", "Repair the build", "Fix the build");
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

test("the header snoozes until a time of one's own, and the focus returns to its button", async () => {
  const { user, source } = await start();
  const snooze = vi.spyOn(source, "snooze");
  const open = async () => {
    await user.click(menuButton());
    await user.click(await screen.findByRole("menuitem", { name: "Snooze" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a time…" }));
    return within(await screen.findByRole("dialog", { name: "Snooze until" }));
  };
  act(() => toggleSidebar());
  await open();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(menuButton()));
  expect(snooze).not.toHaveBeenCalled();
  const dialog = await open();
  await user.click(dialog.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(snooze).toHaveBeenCalledExactlyOnceWith("a", T0 + hour));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
});

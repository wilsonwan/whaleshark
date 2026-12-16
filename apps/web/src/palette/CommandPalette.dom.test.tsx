import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { getLayout } from "../layout/layout";
import { renderApp } from "../test/app";
import { getAppearance, setAppearance, storageKey } from "../theme/appearance";

async function openPalette(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  return dialog;
}

function titles() {
  return screen
    .queryAllByRole("option")
    .map((option) => option.querySelector(".truncate")?.textContent);
}

function highlighted() {
  return document.querySelector("[role=option][data-highlighted]")?.querySelector(".truncate")
    ?.textContent;
}

describe("command palette", () => {
  test("Ctrl+K opens it with focus in the empty field and the first command highlighted", async () => {
    const { user } = renderApp();
    const dialog = await openPalette(user);
    const field = within(dialog).getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute("placeholder")).toBe("Search, or > for commands");
    expect((field as HTMLInputElement).value).toBe("");
    expect(within(dialog).getByText("Commands")).toBeTruthy();
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
  });

  test("the sidebar's Search button opens it", async () => {
    const { user } = renderApp();
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
  });

  test.each(["automation", "schedule", "schedules"])("%s finds Automations", async (query) => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard(query);
    await waitFor(() => expect(titles()[0]).toBe("Open automations"));
  });

  test("lists every available command in registry order before any has run, with its shortcut", async () => {
    const { user } = renderApp();
    await openPalette(user);
    expect(titles()).toEqual([
      "Open settings",
      "Open keyboard shortcuts in Settings",
      "Open projects",
      "Open worktree settings",
      "Open about",
      "Show keyboard shortcuts",
      "What's new",
      "Report a problem",
      "Add project",
      "Open automations",
      "Open bots",
      "New session",
      "Open connections",
      "Toggle sidebar",
      "Toggle tools pane",
      "Toggle bottom pane",
      "Use light mode",
      "Use dark mode",
      "Open dictation settings",
      "Open word list",
      "Open agent settings",
      "Open MCP servers",
      "Open agent tools",
      "Go to file",
      "Clean up worktrees…",
      "Forge: Open",
      "Forge: Pull requests",
      "Forge: Issues",
      "Forge: Runs",
      "Colour mode…",
      "Open automation…",
    ]);
    const option = screen.getByRole("option", { name: /Toggle tools pane/ });
    expect(within(option).getByText("Ctrl+Alt+B").closest("kbd")).toBeTruthy();
  });

  test("leaves out the mode in use", async () => {
    localStorage.setItem(storageKey, JSON.stringify({ mode: "dark" }));
    const { user } = renderApp();
    await openPalette(user);
    expect(titles()).toContain("Use the system colour scheme");
    expect(titles()).toContain("Use light mode");
    expect(titles()).not.toContain("Use dark mode");
  });

  test("typing filters by every word, in any order, keeping the order", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("pane toggle");
    await waitFor(() => expect(titles()).toHaveLength(2));
    expect(titles()).toEqual(["Toggle tools pane", "Toggle bottom pane"]);
    await user.clear(screen.getByRole("combobox"));
    await user.keyboard("MODE");
    expect(titles()).toEqual([
      "Use light mode",
      "Use dark mode",
      "Colour mode…",
      "Colour mode",
      "Agent and model",
      "Default permission mode",
    ]);
  });

  test("a command named for what was typed comes before one that only relates to it", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("cleanup");
    expect(titles()).toEqual(["Clean up worktrees…", "Open worktree settings", "Worktree cleanup"]);
    expect(highlighted()).toBe("Clean up worktrees…");
  });

  test("shows a message when nothing matches", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("nothing like this");
    expect(titles()).toEqual([]);
    expect(screen.getByText("No matches for “nothing like this”")).toBeTruthy();
  });

  test("the arrows move the highlight and Enter runs the command and closes the palette", async () => {
    const { user } = renderApp();
    const trigger = screen.getByRole("button", { name: "Search" });
    trigger.focus();
    await openPalette(user);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.keyboard("{ArrowDown}".repeat(14));
    expect(highlighted()).toBe("Toggle tools pane");
    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("Toggle sidebar");
    await user.keyboard("{Enter}");
    expect(getLayout().state.sidebar).toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a click runs a command and closes the palette", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.click(screen.getByRole("option", { name: /Use dark mode/ }));
    expect(getAppearance().mode).toBe("dark");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a command no longer available when Enter is pressed does not run, and the palette closes", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("dark");
    await waitFor(() => expect(highlighted()).toBe("Use dark mode"));
    act(() => setAppearance({ mode: "dark" }));
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(setItem.mock.calls.filter(([key]) => key === storageKey)).toEqual([]);
    expect(getAppearance().mode).toBe("dark");
    setItem.mockRestore();
  });

  test("Escape closes it without running anything and returns focus", async () => {
    const { user } = renderApp();
    const trigger = screen.getByRole("button", { name: "Search" });
    await user.click(trigger);
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("{ArrowDown}{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(getLayout().state).toMatchObject({ sidebar: true, tools: false, bottom: false });
    expect(document.activeElement).toBe(trigger);
  });

  test("opens empty every time", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("tools");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openPalette(user);
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
  });

  test("a command that opens settings closes the palette first", async () => {
    const { user } = renderApp();
    const trigger = screen.getByRole("button", { name: "Search" });
    await user.click(trigger);
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("open keyboard{Enter}");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull(),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe("highlighting never feeds back into itself", () => {
  function loops(errors: { mock: { calls: unknown[][] } }) {
    return errors.mock.calls.flat().join(" ").includes("Maximum update depth");
  }

  test("the pointer and the arrows take turns moving one highlight", async () => {
    const errors = vi.spyOn(console, "error");
    const { user } = renderApp();
    await openPalette(user);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.hover(screen.getByRole("option", { name: /Open projects/ }));
    expect(highlighted()).toBe("Open projects");
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("Open worktree settings");
    await user.hover(screen.getByRole("option", { name: /Open about/ }));
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(highlighted()).toBe("Open projects");
    await user.keyboard("op");
    await waitFor(() => expect(highlighted()).toBe(titles()[0]));
    expect(document.querySelectorAll("[role=option][data-highlighted]")).toHaveLength(1);
    expect(loops(errors)).toBe(false);
    errors.mockRestore();
  });

  test("opening and closing it quickly leaves it working", async () => {
    const errors = vi.spyOn(console, "error");
    const { user } = renderApp();
    for (let round = 0; round < 5; round++) {
      await user.keyboard("{Control>}k{/Control}{ArrowDown}{Escape}");
    }
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openPalette(user);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    expect(loops(errors)).toBe(false);
    errors.mockRestore();
  });
});

test("what is typed right after Ctrl+K goes into the palette, not the field below", () => {
  renderApp();
  const below = document.createElement("input");
  document.body.append(below);
  below.focus();
  act(() => {
    below.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
  });
  expect(document.activeElement).toBe(
    within(screen.getByRole("dialog", { name: "Command palette" })).getByRole("combobox"),
  );
  below.remove();
});

import { act, render, screen, waitFor, within } from "@testing-library/react";
import { useLayoutEffect, useRef, useState } from "react";
import { describe, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory, showView } from "../history/history";
import { getLayout, toggleSidebar } from "../layout/layout";
import { createWorkspace } from "../machines/workspace";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { archivedEntity, flush, liveSource, restart, result, sessionEntity } from "../test/server";
import { hour, minute, project, session } from "../test/sessions";
import { getAppearance, setAppearance, storageKey } from "../theme/appearance";
import { useKeptHighlight } from "./kept-highlight";
import { byUse, noteCommand, noteSession, openedSessions, recentSessions } from "./recent";

// Base UI's dialog does not move focus while a fake Date stands still, so these run on the
// real clock.
const T0 = Date.now();

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

function start(sessions: Session[] = [], options: MockOptions = {}) {
  const source = createMockSource({ projects, sessions }, options);
  return { ...renderApp({ source }), source };
}

async function openPalette(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  return dialog;
}

const titleOf = (option: Element) => option.querySelector(".truncate")?.textContent;

function titles() {
  return screen.queryAllByRole("option").map(titleOf);
}

function highlighted() {
  const option = document.querySelector("[role=option][data-highlighted]");
  return option ? titleOf(option) : undefined;
}

function options(dialog: HTMLElement, group: string) {
  const found = within(dialog).queryByRole("group", { name: group });
  return found ? within(found).getAllByRole("option").map(titleOf) : [];
}

function groupLabels(dialog: HTMLElement) {
  return within(dialog)
    .queryAllByRole("group")
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent);
}

const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("command palette", () => {
  test("the Search button opens it empty with the first command highlighted, and Escape closes it without running anything", async () => {
    const { user } = renderApp();
    const trigger = screen.getByRole("button", { name: "Search" });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    const field = within(dialog).getByRole<HTMLInputElement>("combobox");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.placeholder).toBe("Search, or > for commands");
    expect(within(dialog).getByText("Commands")).toBeTruthy();
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.keyboard("tools{ArrowDown}{Escape}");
    await closed();
    expect(getLayout().state).toMatchObject({ sidebar: true, tools: false, bottom: false });
    expect(document.activeElement).toBe(trigger);
    await openPalette(user);
    expect(screen.getByRole<HTMLInputElement>("combobox").value).toBe("");
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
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

  test("typing filters by every word, in any order, keeping the order, and says when nothing matches", async () => {
    const { user } = renderApp();
    const dialog = await openPalette(user);
    const field = within(dialog).getByRole("combobox");
    await user.keyboard("pane toggle");
    await waitFor(() => expect(titles()).toEqual(["Toggle tools pane", "Toggle bottom pane"]));
    await user.clear(field);
    await user.keyboard("MODE");
    expect(titles()).toEqual([
      "Use light mode",
      "Use dark mode",
      "Colour mode…",
      "Colour mode",
      "Agent and model",
      "Default permission mode",
    ]);
    await user.clear(field);
    await user.keyboard("schedules");
    await waitFor(() => expect(titles()[0]).toBe("Open automations"));
    await user.clear(field);
    await user.keyboard("nothing like this");
    expect(titles()).toEqual([]);
    expect(screen.getByText("No matches for “nothing like this”")).toBeTruthy();
  });

  test("a command named for what was typed comes before one that only relates to it", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("cleanup");
    expect(titles()).toEqual(["Clean up worktrees…", "Open worktree settings", "Worktree cleanup"]);
    expect(highlighted()).toBe("Clean up worktrees…");
  });

  test("the arrows move the highlight and Enter runs the command and closes the palette", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.keyboard("{ArrowDown}".repeat(14));
    expect(highlighted()).toBe("Toggle tools pane");
    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("Toggle sidebar");
    await user.keyboard("{Enter}");
    expect(getLayout().state.sidebar).toBe(false);
    await closed();
  });

  test("a click runs a command and closes the palette, which then leaves out the mode in use", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.click(screen.getByRole("option", { name: /Use dark mode/ }));
    expect(getAppearance().mode).toBe("dark");
    await closed();
    await openPalette(user);
    expect(titles()).toContain("Use the system colour scheme");
    expect(titles()).toContain("Use light mode");
    expect(titles()).not.toContain("Use dark mode");
  });

  test("a command no longer available when Enter is pressed does not run, and the palette closes", async () => {
    const { user } = renderApp();
    await openPalette(user);
    await user.keyboard("dark");
    await waitFor(() => expect(highlighted()).toBe("Use dark mode"));
    act(() => setAppearance({ mode: "dark" }));
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await user.keyboard("{Enter}");
    await closed();
    expect(setItem.mock.calls.filter(([key]) => key === storageKey)).toEqual([]);
    expect(getAppearance().mode).toBe("dark");
    setItem.mockRestore();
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
    await closed();
    expect(document.activeElement).toBe(trigger);
  });

  test("the pointer and the arrows take turns moving one highlight, with no update loop", async () => {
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
    expect(errors.mock.calls.flat().join(" ")).not.toContain("Maximum update depth");
    errors.mockRestore();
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
});

describe("the palette before anything is typed", () => {
  test("shows the open session's commands, the sessions opened before it and then the rest", async () => {
    const { user } = start([
      session("a", { title: "First task" }),
      session("b", { title: "Second task" }),
      session("c", { title: "Third task" }),
    ]);
    await user.click(screen.getByRole("button", { name: /^First task,/ }));
    await user.click(screen.getByRole("button", { name: /^Third task,/ }));
    await user.click(screen.getByRole("button", { name: /^Second task,/ }));
    const dialog = await openPalette(user);
    expect(groupLabels(dialog)).toEqual(["This session", "Recent sessions", "Commands"]);
    expect(options(dialog, "Recent sessions")).toEqual(["Third task", "First task"]);
    expect(options(dialog, "This session")).not.toContain("Open settings");
    const recent = within(
      within(dialog).getByRole("group", { name: "Recent sessions" }),
    ).getAllByRole("option")[0]!;
    expect(recent.textContent).toContain("just now");
    await user.click(recent);
    await closed();
    expect(screen.getByRole("button", { name: /^Third task,/ }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  test("never preselects Stop the agent, which comes last in This session", async () => {
    const { user } = start([session("a", { title: "Busy task", state: "working" })]);
    await user.click(screen.getByRole("button", { name: /^Busy task,/ }));
    const dialog = await openPalette(user);
    expect(options(dialog, "This session").at(-1)).toBe("Stop the agent");
    await waitFor(() => expect(highlighted()).toBeTruthy());
    expect(highlighted()).not.toBe("Stop the agent");
  });

  test("puts the commands run most often first", async () => {
    const { user } = start();
    let dialog = await openPalette(user);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    for (let time = 0; time < 2; time++) {
      await user.keyboard("toggle sidebar{Enter}");
      await closed();
      dialog = await openPalette(user);
    }
    expect(getLayout().state.sidebar).toBe(true);
    expect(options(dialog, "Commands")[0]).toBe("Toggle sidebar");
  });
});

describe("the palette while typing", () => {
  test("sessions show only while the field has text, below the commands, and > limits it to commands", async () => {
    const { user } = start([session("a", { title: "Settings copy" })]);
    const dialog = await openPalette(user);
    const field = within(dialog).getByRole("combobox");
    expect(within(dialog).queryByRole("group", { name: "Sessions" })).toBeNull();
    await user.keyboard("settings");
    expect(options(dialog, "Sessions")).toEqual(["Settings copy"]);
    expect(groupLabels(dialog)).toEqual(["Commands", "Sessions", "Settings"]);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.clear(field);
    expect(groupLabels(dialog)).toEqual(["Commands"]);
    await user.keyboard(">settings");
    expect(groupLabels(dialog)).toEqual(["Commands"]);
    await user.keyboard("zzz");
    expect(within(dialog).getByText("No command matches")).toBeTruthy();
  });

  test("sessions match every word in the title or the project's name, in any order, ignoring case", async () => {
    const { user } = start([
      session("a", { title: "Fix retry headers", project: "p2", lastActivity: T0 }),
      session("b", { title: "Fix the sidebar", project: "p1", lastActivity: T0 - minute }),
      session("c", { title: "", project: "p2", lastActivity: T0 - hour }),
    ]);
    const dialog = await openPalette(user);
    await user.keyboard("GATEWAY fix");
    expect(options(dialog, "Sessions")).toEqual(["Fix retry headers"]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("gateway");
    expect(options(dialog, "Sessions")).toEqual(["Fix retry headers", "New session"]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("new session");
    expect(options(dialog, "Sessions")).toEqual([]);
  });

  test("sessions include snoozed and archived ones with their badge, newest first, five until all 10 are asked for", async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      session(`s${index}`, { title: `Task ${index}`, lastActivity: T0 - index * minute }),
    );
    many[0] = session("s0", { title: "Task 0", lastActivity: T0, snoozedUntil: T0 + hour });
    many[1] = session("s1", { title: "Task 1", lastActivity: T0 - minute, archivedAt: T0 });
    const { user } = start(many);
    const dialog = await openPalette(user);
    await user.keyboard("task");
    expect(options(dialog, "Sessions")).toEqual([
      ...Array.from({ length: 5 }, (_, i) => `Task ${i}`),
      "Show all 10",
    ]);
    await user.click(within(dialog).getByRole("option", { name: "Show all 10" }));
    expect(options(dialog, "Sessions")).toEqual(Array.from({ length: 10 }, (_, i) => `Task ${i}`));
    const found = within(within(dialog).getByRole("group", { name: "Sessions" })).getAllByRole(
      "option",
    );
    expect(found[0]!.textContent).toContain("Snoozed");
    expect(found[0]!.textContent).toContain("whaleshark");
    expect(found[1]!.textContent).toContain("Archived");
    expect(found[2]!.textContent).not.toMatch(/Snoozed|Archived/);
  });

  test("Enter opens the highlighted session, marks it read and closes the palette", async () => {
    const { user } = start([session("a", { title: "Zebra notes", unread: true })]);
    await openPalette(user);
    await user.keyboard("zebra");
    await waitFor(() => expect(highlighted()).toBe("Zebra notes"));
    await user.keyboard("{Enter}");
    await closed();
    expect(
      within(screen.getByRole("main", { name: "Main" })).getByText("Zebra notes"),
    ).toBeTruthy();
    const row = screen.getByRole("button", { name: /^Zebra notes,/ });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(row.getAttribute("aria-label")).not.toContain("unread");
  });

  test("a session's connection shows by name, with its state only while it is not connected", async () => {
    const { user } = renderApp({ workspace: createWorkspace({}) });
    const dialog = await openPalette(user);
    await user.keyboard("OpenAPI");
    const option = await within(dialog).findByRole("option", { name: /Update OpenAPI spec/ });
    expect(option.textContent).toContain("api-gateway · build-linux, On build-linux, connected");
  });

  test("finds projects, and choosing one starts a new session there", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.keyboard("gateway");
    expect(options(dialog, "Projects")).toEqual(["api-gateway"]);
    await user.click(within(dialog).getByRole("option", { name: /api-gateway/ }));
    await closed();
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("api-gateway");
  });

  test("finds automations by name and opens one", async () => {
    const { user } = start();
    act(() => showView({ kind: "schedules", machine: "local" }));
    await user.click(await screen.findByRole("button", { name: /^Morning briefing/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Morning briefing" })).toBeTruthy();
    const dialog = await openPalette(user);
    await user.keyboard("briefing");
    await waitFor(() => expect(options(dialog, "Automations")).toEqual(["Morning briefing"]));
    await user.click(within(dialog).getByRole("option", { name: /Morning briefing/ }));
    await closed();
    expect(currentView(getHistory())).toMatchObject({
      kind: "schedules",
      machine: "local",
      id: expect.any(String),
    });
  });
});

describe("archived sessions from the server in the palette", () => {
  function reconnect() {
    const listed = [0, 1, 2].map((index) =>
      session(`n${index}`, { title: `Reconnect n${index}`, lastActivity: T0 - 2 * index * minute }),
    );
    const archived = Array.from({ length: 12 }, (_, index) =>
      session(`a${index}`, {
        title: `Reconnect a${index}`,
        lastActivity: T0 - (2 * index + 1) * minute,
        archivedAt: T0 - index * minute,
      }),
    );
    return [...listed, ...archived];
  }

  function heldSearches() {
    let release: (failure?: { message: string }) => void = () => {};
    const opened = new Promise<{ message: string } | undefined>((resolve) => {
      release = (failure) => resolve(failure);
    });
    const gate: MockOptions["gate"] = (action) =>
      action === "search archived" ? opened : undefined;
    return { gate, release: (failure?: { message: string }) => release(failure) };
  }

  test("the sessions not archived show at once, and the archived matches fill the group in order to 10", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    expect(options(dialog, "Sessions")).toEqual(["Reconnect n0", "Reconnect n1", "Reconnect n2"]);
    await act(async () => held.release());
    await waitFor(() => expect(options(dialog, "Sessions")).toHaveLength(6));
    await user.click(within(dialog).getByRole("option", { name: "Show all 10" }));
    expect(options(dialog, "Sessions")).toEqual([
      "Reconnect n0",
      "Reconnect a0",
      "Reconnect n1",
      "Reconnect a1",
      "Reconnect n2",
      "Reconnect a2",
      "Reconnect a3",
      "Reconnect a4",
      "Reconnect a5",
      "Reconnect a6",
    ]);
    const found = within(within(dialog).getByRole("group", { name: "Sessions" })).getAllByRole(
      "option",
    );
    expect(found[1]!.textContent).toContain("Archived");
    expect(found[0]!.textContent).not.toContain("Archived");
  });

  test("results that arrive later do not move the highlight", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    await openPalette(user);
    await user.keyboard("reconnect");
    await waitFor(() => expect(highlighted()).toBe("Reconnect n0"));
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("Reconnect n1");
    await act(async () => held.release());
    await waitFor(() => expect(screen.getByRole("option", { name: "Show all 10" })).toBeTruthy());
    expect(highlighted()).toBe("Reconnect n1");
    await user.keyboard("{Enter}");
    await closed();
    expect(
      screen.getByRole("button", { name: /^Reconnect n1,/ }).getAttribute("aria-current"),
    ).toBe("page");
  });

  test("with nothing held, the first result to arrive is highlighted, and opening it opens its session", async () => {
    const held = heldSearches();
    const { user } = start(
      [session("a", { title: "Gone", archivedAt: T0, lastActivity: T0 }), session("b")],
      { gate: held.gate },
    );
    const dialog = await openPalette(user);
    await user.keyboard("gone");
    expect(options(dialog, "Sessions")).toEqual([]);
    await act(async () => held.release());
    await waitFor(() => expect(options(dialog, "Sessions")).toEqual(["Gone"]));
    await waitFor(() => expect(highlighted()).toBe("Gone"));
    await user.click(within(dialog).getByRole("option", { name: /Gone/ }));
    await closed();
    expect(within(screen.getByRole("main", { name: "Main" })).getByText("Gone")).toBeTruthy();
  });

  test("a failed search adds nothing and shows nothing", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    await act(async () => held.release({ message: "The server did not answer in time" }));
    expect(options(dialog, "Sessions")).toEqual(["Reconnect n0", "Reconnect n1", "Reconnect n2"]);
    expect(within(dialog).queryByText(/did not answer/)).toBeNull();
  });

  test("a result for a text that is no longer the field's is not shown", async () => {
    let release: () => void = () => {};
    const { user, source } = start(reconnect());
    const search = source.searchArchived;
    vi.spyOn(source, "searchArchived").mockImplementation(
      (text) => new Promise((resolve) => (release = () => void search(text).then(resolve))),
    );
    const dialog = await openPalette(user);
    await user.keyboard("reconnect");
    const stale = release;
    await user.clear(within(dialog).getByRole("combobox"));
    await user.keyboard("n1");
    await act(async () => stale());
    expect(options(dialog, "Sessions")).toEqual(["Reconnect n1"]);
  });

  test("one listed when the server restarts stays, and leaves the list when the server no longer has it", async () => {
    const { fake, source } = await liveSource({ entities: [sessionEntity("b", 1)] });
    const { user } = renderApp({ source });
    const dialog = await openPalette(user);
    await user.click(within(dialog).getByRole("combobox"));
    await user.paste("old work");
    await act(async () => {
      fake.replyTo(
        "sessions.archived",
        result({
          epoch: "e1",
          sessions: [archivedEntity("a", 1, 100, { title: "Old work" })],
          next: null,
        }),
      );
      await flush();
    });
    expect(options(dialog, "Sessions")).toEqual(["Old work"]);
    await act(() => restart(fake, [sessionEntity("b", 1)]));
    expect(options(dialog, "Sessions")).toEqual(["Old work"]);
    await act(async () => {
      fake.replyTo("sessions.get", result({ epoch: "e2", sessions: [], missing: ["a"] }, 2));
      await flush();
    });
    expect(options(dialog, "Sessions")).toEqual([]);
  });
});

describe("session commands", () => {
  function startWith(sessions: Session[]) {
    const started = start(sessions);
    return {
      ...started,
      archive: vi.spyOn(started.source, "archive"),
      unarchive: vi.spyOn(started.source, "unarchive"),
      snooze: vi.spyOn(started.source, "snooze"),
    };
  }

  test("the command menu archives the open session, never preselected, with Undo in the sidebar", async () => {
    const { user, archive, unarchive } = startWith([session("a", { title: "Finished task" })]);
    await user.click(screen.getByRole("button", { name: /^Finished task,/ }));
    const dialog = await openPalette(user);
    expect(options(dialog, "This session")).toContain("Archive this session");
    await waitFor(() => expect(highlighted()).toBeTruthy());
    expect(highlighted()).not.toBe("Archive this session");
    act(() => toggleSidebar());
    expect(getLayout().state.sidebar).toBe(false);
    await user.keyboard("archive this");
    await waitFor(() => expect(highlighted()).toBe("Archive this session"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(archive).toHaveBeenCalledWith("a"));
    expect(getLayout().state.sidebar).toBe(true);
    expect(await screen.findByText("Session archived")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(unarchive).toHaveBeenCalledWith("a"));
  });

  test("the command menu asks before archiving a session with subagents, as the row menu does", async () => {
    const { user, archive } = startWith([
      session("a", { title: "Parent task" }),
      session("b", { title: "Child task", parent: "a" }),
    ]);
    await user.click(screen.getByRole("button", { name: /^Parent task,/ }));
    await openPalette(user);
    await user.keyboard("archive this{Enter}");
    const ask = await screen.findByRole("dialog", {
      name: "Archive this session and its subagents?",
    });
    expect(archive).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("a"));
  });

  test("the command menu snoozes the open session for a chosen time, with Undo", async () => {
    const { user, snooze } = startWith([session("a", { title: "Later task" })]);
    await user.click(screen.getByRole("button", { name: /^Later task,/ }));
    await openPalette(user);
    await user.keyboard("snooze this{Enter}");
    await screen.findByRole("option", { name: /For 1 hour/ });
    const before = Date.now();
    await user.keyboard("1 hour{Enter}");
    await waitFor(() => expect(snooze).toHaveBeenCalledOnce());
    const [id, until] = snooze.mock.lastCall!;
    expect(id).toBe("a");
    expect(until).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(until).toBeLessThan(before + 3_660_000);
    expect(await screen.findByText("Session snoozed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });
});

describe("second steps", () => {
  test("New session in… lists projects, Backspace and Esc step back, and choosing one starts there", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.keyboard("new session in{Enter}");
    const field = within(dialog).getByRole("combobox", { name: "New session in…" });
    expect(document.activeElement).toBe(field);
    expect(options(dialog, "Projects")).toEqual(["whaleshark", "api-gateway"]);
    await user.keyboard("{Backspace}");
    expect(
      within(dialog).getByRole("combobox", { name: "Search commands and sessions" }),
    ).toBeTruthy();
    expect(groupLabels(dialog)).toContain("Commands");
    await user.keyboard("new session in{Enter}");
    await user.keyboard("api");
    expect(options(dialog, "Projects")).toEqual(["api-gateway"]);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
    expect(
      within(dialog).getByRole("combobox", { name: "Search commands and sessions" }),
    ).toBeTruthy();
    await user.keyboard("new session in{Enter}{ArrowDown}{Enter}");
    await closed();
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("api-gateway");
  });

  test("Colour mode… marks the mode in use and sets the one chosen", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.keyboard(">colour mode{Enter}");
    expect(options(dialog, "Colour mode")).toEqual(["System", "Light", "Dark"]);
    expect(within(dialog).getByText("In use")).toBeTruthy();
    await user.keyboard("dark{Enter}");
    await closed();
    expect(getAppearance().mode).toBe("dark");
  });
});

describe("a kept highlight", () => {
  interface ListControls {
    moveOnItsOwn: (index: number) => void;
  }

  type Announce = (key: string | null, reason: string) => void;

  function Announcer({ announce }: { announce: () => void }) {
    useLayoutEffect(announce);
    return null;
  }

  function FakeList({
    keys,
    takesPointer,
    announcesFirst,
    controls,
    noted,
  }: {
    keys: string[];
    takesPointer: boolean;
    announcesFirst: boolean;
    controls: ListControls;
    noted: Announce;
  }) {
    const list = useRef<HTMLDivElement>(null);
    const [active, setActive] = useState(0);
    const highlight = useKeptHighlight(list, "query");
    controls.moveOnItsOwn = setActive;
    const announce = () => {
      noted(keys[active] ?? null, "none");
      highlight(keys[active] ?? null, "none");
    };
    useLayoutEffect(() => {
      if (!announcesFirst) announce();
    });
    return (
      <div ref={list}>
        {announcesFirst ? <Announcer announce={announce} /> : null}
        {keys.map((key, index) => (
          <div
            key={key}
            data-key={key}
            data-highlighted={index === active ? "" : undefined}
            onMouseMove={() => {
              if (!takesPointer) return;
              setActive(index);
              highlight(key, "pointer");
            }}
          />
        ))}
      </div>
    );
  }

  function shown(container: HTMLElement) {
    return container.querySelector<HTMLElement>("[data-highlighted]")?.dataset.key;
  }

  test.each([true, false])(
    "a list that announces its own highlight on every render, and will not take the kept one back, settles on its own highlight (announced before the palette looks: %s)",
    (announcesFirst) => {
      const controls: ListControls = { moveOnItsOwn: () => {} };
      const noted = vi.fn<Announce>();
      const { container } = render(
        <FakeList
          keys={["a", "b", "c"]}
          takesPointer={false}
          announcesFirst={announcesFirst}
          controls={controls}
          noted={noted}
        />,
      );
      noted.mockClear();
      act(() => controls.moveOnItsOwn(1));
      expect(shown(container)).toBe("b");
      expect(noted.mock.calls.length).toBeLessThan(5);
    },
  );

  test.each([true, false])(
    "a list that moves its highlight on its own is moved back to the kept item (announced before the palette looks: %s)",
    (announcesFirst) => {
      const controls: ListControls = { moveOnItsOwn: () => {} };
      const { container } = render(
        <FakeList
          keys={["a", "b", "c"]}
          takesPointer
          announcesFirst={announcesFirst}
          controls={controls}
          noted={() => {}}
        />,
      );
      act(() => controls.moveOnItsOwn(2));
      expect(shown(container)).toBe("a");
    },
  );
});

describe("what was used recently", () => {
  test("sessions are kept most recent first without repeats, and unreadable storage reads as nothing", () => {
    noteSession("a", 1);
    noteSession("b", 2);
    noteSession("a", 3);
    expect(openedSessions()).toEqual([
      { id: "a", at: 3 },
      { id: "b", at: 2 },
    ]);
    localStorage.setItem("whaleshark.palette.sessions", "{not json");
    expect(openedSessions()).toEqual([]);
  });

  test("commands run most often come first, the rest keep their order", () => {
    noteCommand("c");
    noteCommand("c");
    noteCommand("b");
    expect(byUse([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]).map((c) => c.id)).toEqual([
      "c",
      "b",
      "a",
      "d",
    ]);
  });

  test("recent sessions leave out the open one and the ones no longer known", () => {
    const opened = [
      { id: "c", at: 4 },
      { id: "gone", at: 3 },
      { id: "a", at: 2 },
      { id: "b", at: 1 },
    ];
    const sessions = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(
      recentSessions(sessions, opened, "c").map(({ session, at }) => [session.id, at]),
    ).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    expect(recentSessions(sessions, opened, undefined, 1).map(({ session }) => session.id)).toEqual(
      ["c"],
    );
  });
});

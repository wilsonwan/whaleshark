import { showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Entity, Schedule } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { Draft, hiddenKeyText } from "../composer";
import { chooseTarget, newSessionKey, selectTarget } from "../new-session";
import { useFastClock } from "../test/fast-clock";
import { getLayout, toggleSidebar } from "../layout/layout";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session, StartOutcome } from "../sessions";
import { renderApp } from "../test/app";
import { deferred } from "../test/agents";
import { openApp } from "../test/hub-app";
import { machinesConnected } from "../test/connections";
import { agent, connectedState, liveSource, machine, onLocal, result } from "../test/server";
import { minute, project, session } from "../test/sessions";
import { getAppearance } from "../theme";
import { FoundLine } from "./inside";
import { useKeptHighlight } from "./kept-highlight";
import { projectGroups } from "./steps";
import { byUse, noteCommand, noteSession, openedSessions } from "./recent";

beforeEach(useFastClock);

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
  async function openFromButton() {
    const { user } = renderApp();
    const trigger = screen.getByRole("button", { name: "Search" });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    const field = within(dialog).getByRole<HTMLInputElement>("combobox");
    await waitFor(() => expect(document.activeElement).toBe(field));
    return { user, trigger, field };
  }

  test("the Search button opens it with a few commands and the first highlighted, and Show all commands lists every available one in registry order", async () => {
    const { user, field } = await openFromButton();
    expect(field.placeholder).toBe("Search sessions and commands");
    await waitFor(() => expect(highlighted()).toBe("Add folder"));
    expect(titles()).toEqual([
      "Add folder",
      "Go to file",
      "Terminal",
      "Hide or show the sidebar",
      "Switch between light and dark",
      "Forge",
      "Open settings",
      "Show all commands",
    ]);
    await user.click(screen.getByRole("option", { name: "Show all commands" }));
    expect(document.activeElement).toBe(field);
    expect(titles()).toEqual([
      "Open settings",
      "Open keyboard shortcuts in Settings",
      "Open folder settings",
      "Open worktree settings",
      "Open commit and pull request settings",
      "Open about",
      "Show keyboard shortcuts",
      "What's new",
      "Report a problem",
      "Add folder",
      "Add repository from GitHub",
      "New project",
      "Open projects",
      "Open webhooks",
      "Open automations",
      "Open bots",
      "Continue from the command line",
      "New session",
      "Open connections",
      "Hide or show the sidebar",
      "Side panel",
      "Terminal",
      "Choose a colour theme",
      "Cycle dark, system and light modes",
      "Switch between light and dark",
      "Use light mode",
      "Use dark mode",
      "Agent and model…",
      "Effort and speed…",
      "Permission mode…",
      "Open dictation settings",
      "Open word list",
      "Open agent settings",
      "Open MCP servers",
      "Open agent tools",
      "Go to file",
      "Clean up worktrees…",
      "Forge",
      "Forge: PRs",
      "Forge: Issues",
      "Forge: Runs",
      "Colour mode…",
      "Open automation…",
    ]);
    const option = screen.getByRole("option", { name: /Side panel/ });
    expect(within(option).getByText("Ctrl+Alt+B").closest("kbd")).toBeTruthy();
    act(() => writeSavedSetting("keyboard.shortcuts", { "layout.tools": "Ctrl+J" }));
    expect(within(option).getByText("Ctrl+J").closest("kbd")).toBeTruthy();
  });

  test("the permission command opens only the composer permissions after the palette closes", async () => {
    const { user } = await openFromButton();
    await user.paste(">permission mode");
    await user.click(screen.getByRole("option", { name: /Permission mode…/ }));
    await screen.findByRole("dialog", { name: "Permissions" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  test("Escape closes it without running anything, and it is empty when it opens again", async () => {
    const { user, trigger } = await openFromButton();
    await user.keyboard("tools{ArrowDown}{Escape}");
    await closed();
    expect(getLayout().state).toMatchObject({ sidebar: true, tools: false, bottom: false });
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    const again = await screen.findByRole("dialog", { name: "Command palette" });
    const search = within(again).getByRole<HTMLInputElement>("combobox");
    expect(search.value).toBe("");
    await waitFor(() => expect(highlighted()).toBe("Add folder"));
  });

  test("typing filters by every word in any order and keeps the order, and says when nothing matches", async () => {
    const { user, field: search } = await openFromButton();
    await user.paste("pane toggle");
    await waitFor(() => expect(titles()).toEqual(["Side panel", "Terminal"]));
    await user.clear(search);
    await user.paste("MODE");
    const matches = [
      "Cycle dark, system and light modes",
      "Use light mode",
      "Use dark mode",
      "Agent and model…",
      "Permission mode…",
      "Show all 7",
      "Colours",
      "What to show",
      "Agent and model",
      "Permissions",
      "Written by",
    ];
    expect(titles()).toEqual([...matches, "Show all 6"]);
    await user.click(
      within(screen.getByRole("group", { name: "Settings" })).getByRole("option", {
        name: "Show all 6",
      }),
    );
    expect(titles()).toEqual([...matches, "Model by API key"]);
    await user.click(screen.getByRole("option", { name: "Show all 7" }));
    expect(titles()).toContain("Colour mode…");
    await user.clear(search);
    await user.paste("nothing like this");
    expect(titles()).toEqual([]);
    expect(await screen.findByText("No matches for “nothing like this”")).toBeTruthy();
  });

  test("Enter on a command that opens the settings closes the palette first", async () => {
    const { user, trigger } = await openFromButton();
    await user.paste("open keyboard");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("group", { name: "Keyboard shortcuts" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull(),
    );
    await user.keyboard("{Escape}");
    await closed();
    expect(document.activeElement).toBe(trigger);
  });

  test("the pointer and the arrows take turns moving one highlight, with no update loop, and a click runs a command, after which the palette and Colour mode… show the mode in use", async () => {
    const errors = vi.spyOn(console, "error");
    const { user } = renderApp();
    const dialog = await openPalette(user);
    await user.paste(">");
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.hover(screen.getByRole("option", { name: /Open folder settings/ }));
    expect(highlighted()).toBe("Open folder settings");
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("Open worktree settings");
    await user.hover(screen.getByRole("option", { name: /Open about/ }));
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(highlighted()).toBe("Open folder settings");
    await user.clear(within(dialog).getByRole("combobox"));
    await user.paste("op");
    await waitFor(() => expect(highlighted()).toBe(titles()[0]));
    expect(document.querySelectorAll("[role=option][data-highlighted]")).toHaveLength(1);
    expect(errors.mock.calls.flat().join(" ")).not.toContain("Maximum update depth");
    errors.mockRestore();

    await user.clear(within(dialog).getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /Switch between light and dark/ }));
    expect(getAppearance().mode).toBe("dark");
    await closed();
    const again = await openPalette(user);
    await user.paste(">");
    expect(titles()).toContain("Use the system colour scheme");
    expect(titles()).toContain("Use light mode");
    expect(titles()).not.toContain("Use dark mode");
    await user.paste("colour mode");
    await user.keyboard("{Enter}");
    expect(options(again, "Colour mode")).toEqual(["System", "Light", "Dark"]);
    expect(within(again).getByText("In use").closest("[role=option]")?.textContent).toContain(
      "Dark",
    );
    await user.paste("light");
    await user.keyboard("{Enter}");
    await closed();
    expect(getAppearance().mode).toBe("light");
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
  test("shows the sessions opened last, then the others by their last activity, and then the commands that fit an open session", async () => {
    const { user } = start([
      session("a", { title: "First task" }),
      session("b", { title: "Second task" }),
      session("c", { title: "Third task" }),
      session("d", { title: "Older task", lastActivity: T0 - 5 * minute }),
      session("e", { title: "Newer task", lastActivity: T0 - 2 * minute }),
      session("f", { title: "Archived task", archivedAt: T0 }),
      session("g", { title: "Subagent", parent: "a" }),
    ]);
    await user.click(screen.getByRole("button", { name: /^First task,/ }));
    await user.click(screen.getByRole("button", { name: /^Third task,/ }));
    await user.click(screen.getByRole("button", { name: /^Second task,/ }));
    const dialog = await openPalette(user);
    expect(groupLabels(dialog)).toEqual(["Sessions", "Commands"]);
    expect(options(dialog, "Sessions")).toEqual([
      "Third task",
      "First task",
      "Newer task",
      "Older task",
    ]);
    expect(options(dialog, "Commands")).toEqual([
      "New session",
      "Side panel",
      "Terminal",
      "Show changes",
      "Switch agent…",
      "Restart agent",
      "Snooze this session…",
      "Archive this session",
      "Hide or show the sidebar",
      "Switch between light and dark",
      "Forge",
      "Open settings",
      "Show all commands",
    ]);
    const recent = within(within(dialog).getByRole("group", { name: "Sessions" })).getAllByRole(
      "option",
    )[0]!;
    expect(recent.querySelector("[data-project-icon]")).toBeTruthy();
    expect(recent.textContent).toMatch(/\dm$/);
    await user.click(recent);
    await closed();
    expect(screen.getByRole("button", { name: /^Third task,/ }).getAttribute("aria-current")).toBe(
      "page",
    );
  });
});

describe("the palette while typing", () => {
  test("has the ways to the session beside and to the last one, and not those to a place in the list", async () => {
    const { user } = start([session("a"), session("b")]);
    const dialog = await openPalette(user);
    await user.paste(">go to session");
    expect(within(dialog).queryAllByRole("option")).toEqual([]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.paste(">switch session");
    await waitFor(() =>
      expect(options(dialog, "Commands")).toEqual([
        "Next session",
        "Previous session",
        "Last visited session",
      ]),
    );
  });

  test("sessions match every word in the title or the project's name ignoring case, > limits it to commands, and Enter opens the highlighted session, marks it read and closes the palette", async () => {
    const { user } = start([
      session("a", { title: "Settings copy" }),
      session("b", { title: "Fix retry headers", project: "p2", unread: true }),
      session("c", { title: "Fix the sidebar", project: "p1" }),
    ]);
    const dialog = await openPalette(user);
    const field = within(dialog).getByRole("combobox");
    await user.paste("settings");
    expect(options(dialog, "Sessions")).toEqual(["Settings copy"]);
    expect(groupLabels(dialog)).toEqual(["Commands", "Sessions", "Settings"]);
    await waitFor(() => expect(highlighted()).toBe("Open settings"));
    await user.clear(field);
    await user.paste("GATEWAY fix");
    expect(options(dialog, "Sessions")).toEqual(["Fix retry headers"]);
    await user.clear(field);
    await user.paste(">settings");
    expect(groupLabels(dialog)).toEqual(["Commands"]);
    await user.paste("zzz");
    expect(within(dialog).getByText("No command matches")).toBeTruthy();

    await user.clear(field);
    await user.paste("retry headers");
    await waitFor(() => expect(highlighted()).toBe("Fix retry headers"));
    await user.keyboard("{Enter}");
    await closed();
    expect(
      within(screen.getByRole("main", { name: "Main" })).getByText("Fix retry headers"),
    ).toBeTruthy();
    const row = screen.getByRole("button", { name: /^Fix retry headers,/ });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(row.getAttribute("aria-label")).not.toContain("unread");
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

  test("waits for the archive before saying there are no matches", async () => {
    const held = heldSearches();
    const { user, source } = start([session("a", { title: "Moonstone", archivedAt: T0 })], {
      gate: held.gate,
    });
    const search = vi.spyOn(source, "searchArchived");
    const dialog = await openPalette(user);
    await user.paste("moonstone");
    await waitFor(() => expect(search).toHaveBeenCalledWith("moonstone"));
    expect(within(dialog).queryByText("No matches for “moonstone”")).toBeNull();
    await act(async () => held.release());
    await waitFor(() => expect(options(dialog, "Sessions")).toEqual(["Moonstone"]));
  });

  test("the sessions not archived show at once, and the archived matches fill the group in order to 10 without moving the highlight", async () => {
    const held = heldSearches();
    const { user } = start(reconnect(), { gate: held.gate });
    const dialog = await openPalette(user);
    await user.paste("reconnect");
    expect(options(dialog, "Sessions")).toEqual(["Reconnect n0", "Reconnect n1", "Reconnect n2"]);
    await waitFor(() => expect(highlighted()).toBe("Reconnect n0"));
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("Reconnect n1");
    await act(async () => held.release());
    await waitFor(() => expect(options(dialog, "Sessions")).toHaveLength(6));
    expect(highlighted()).toBe("Reconnect n1");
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
});

describe("words inside conversations", () => {
  const written = (text: string, id = "m1") => ({ id, kind: "user", text, time: T0 }) as const;

  test("shows both marks with an ellipsis between distant matches", () => {
    const line = [
      { text: "timeout", found: true },
      { text: " … ", found: false },
      { text: "connection lost", found: true },
    ];
    const { container } = render(<FoundLine line={line} />);
    expect(container.textContent).toBe("timeout … connection lost");
    expect(Array.from(container.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual([
      "timeout",
      "connection lost",
    ]);
  });

  test("show in a group after the sessions with the words marked, and Enter opens the conversation there", async () => {
    const { user, source } = start([
      session("a", { project: "p1", title: "Roll out the checkout" }),
      session("b", { project: "p2", title: "Checkout tests" }),
      session("c", { project: "p2", title: "Old one", archivedAt: T0 }),
    ]);
    source.write("a", { ...written("The page has a failing test. I will fix it"), time: 0 });
    source.write("c", written("Three tests fail"));
    const dialog = await openPalette(user);
    await user.paste("test");
    expect(options(dialog, "Sessions")).toEqual(["Checkout tests"]);
    await waitFor(() =>
      expect(new Set(options(dialog, "In conversations"))).toEqual(
        new Set(["Old one", "Roll out the checkout"]),
      ),
    );
    expect(groupLabels(dialog).slice(0, 2)).toEqual(["Sessions", "In conversations"]);
    const row = within(dialog).getByRole("option", { name: /Roll out the checkout/ });
    expect(row.querySelector("mark")!.textContent).toBe("test");
    expect(row.textContent).toContain("a failing test. I will");
    expect(row.lastElementChild?.textContent).toBe("");
    await user.click(row);
    await closed();
    await waitFor(() =>
      expect(document.querySelector("[data-target]")?.textContent).toContain("failing test"),
    );
  });

  test("are asked for once typing rests, and a refusal says so", async () => {
    const asked = vi.fn();
    const { user, source } = start([session("a", { project: "p1", title: "One" })], {
      gate: (action) => (action === "search inside" ? { message: "No" } : undefined),
    });
    const search = source.searchInside;
    source.searchInside = (text, answer) => {
      asked(text);
      return search(text, answer);
    };
    const dialog = await openPalette(user);
    await user.keyboard("fail");
    await waitFor(() =>
      expect(within(dialog).getByText("Could not search conversations")).toBeTruthy(),
    );
    expect(asked.mock.calls).toEqual([["fail"]]);
    expect(options(dialog, "In conversations")).toEqual([]);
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

  test("a command's availability follows the session while the palette stays open", async () => {
    const { user, source } = start([session("a", { title: "Finished task", state: "done" })]);
    await user.click(screen.getByRole("button", { name: /^Finished task,/ }));
    const dialog = await openPalette(user);
    await user.paste(">");
    await waitFor(() => expect(titles()).toContain("Compact the conversation"));
    act(() =>
      source.put({ sessions: [session("a", { title: "Finished task", state: "working" })] }),
    );
    await waitFor(() => expect(titles()).not.toContain("Compact the conversation"));
    act(() => source.put({ sessions: [session("a", { title: "Finished task", state: "done" })] }));
    await waitFor(() => expect(titles()).toContain("Compact the conversation"));
    act(() => source.put({ sessions: [session("a", { title: "Finished task", state: "idle" })] }));
    await waitFor(() => expect(titles()).not.toContain("Compact the conversation"));
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBe(dialog);
  });

  test("snoozing until Monday uses the day the choice is made", async () => {
    writeSavedSetting("sessions.snoozeTimes", [{ day: "mon", at: "09:00" }]);
    const { user, snooze } = startWith([session("a", { title: "Finished task" })]);
    await user.click(screen.getByRole("button", { name: /^Finished task,/ }));
    await openPalette(user);
    await user.paste("snooze this");
    vi.setSystemTime(new Date(2026, 11, 27, 23, 59));
    await user.keyboard("{Enter}");
    const monday = await screen.findByRole("option", { name: /Monday/ });
    vi.setSystemTime(new Date(2026, 11, 28, 0, 1));
    fireEvent.click(monday);
    await waitFor(() =>
      expect(snooze).toHaveBeenCalledWith("a", new Date(2027, 0, 4, 9).getTime()),
    );
  });

  test("the snooze step shows the clock times, draws them again when one passed, and takes a time of one's own", async () => {
    vi.setSystemTime(new Date(2026, 11, 29, 10));
    const { user, snooze } = startWith([session("a", { title: "Finished task" })]);
    await user.click(screen.getByRole("button", { name: /^Finished task,/ }));
    await openPalette(user);
    await user.paste("snooze this");
    await user.keyboard("{Enter}");
    const evening = await screen.findByRole("option", { name: /This evening/ });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "For 1 hour11:00",
      "For 3 hours13:00",
      "This evening18:00",
      "TomorrowWed 09:00",
      "MondayMon 09:00",
      "Until I wake it",
      "Choose a time…",
    ]);
    vi.setSystemTime(new Date(2026, 11, 29, 18));
    fireEvent.click(evening);
    await waitFor(() => expect(screen.queryByRole("option", { name: /This evening/ })).toBeNull());
    expect(snooze).not.toHaveBeenCalled();
    await user.click(screen.getByRole("option", { name: "Choose a time…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Snooze until" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull(),
    );
    fireEvent.change(dialog.getByLabelText("Date and time", { selector: "input" }), {
      target: { value: "2026-12-31T14:00" },
    });
    await user.click(dialog.getByRole("button", { name: "Snooze" }));
    await waitFor(() =>
      expect(snooze).toHaveBeenCalledExactlyOnceWith("a", new Date(2026, 11, 31, 14).getTime()),
    );
    expect(await screen.findByText("Session snoozed")).toBeTruthy();
  });

  test("the command menu archives the open session, never preselected, with Undo in the sidebar, and snoozes it for a chosen time, with Undo", async () => {
    const { user, archive, unarchive, snooze } = startWith([
      session("a", { title: "Finished task" }),
    ]);
    await user.click(screen.getByRole("button", { name: /^Finished task,/ }));
    const dialog = await openPalette(user);
    expect(options(dialog, "Commands")).toContain("Archive this session");
    await waitFor(() => expect(highlighted()).toBeTruthy());
    expect(highlighted()).not.toBe("Archive this session");
    act(() => toggleSidebar());
    expect(getLayout().state.sidebar).toBe(false);
    await user.paste("archive this");
    await waitFor(() => expect(highlighted()).toBe("Archive this session"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(archive).toHaveBeenCalledWith("a"));
    expect(getLayout().state.sidebar).toBe(true);
    expect(await screen.findByText("Session archived")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(unarchive).toHaveBeenCalledWith("a"));

    await openPalette(user);
    await user.paste("snooze this");
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: /For 1 hour/ });
    expect(
      screen
        .getAllByRole("option")
        .slice(-2)
        .map((option) => option.textContent),
    ).toEqual(["Until I wake it", "Choose a time…"]);
    const before = Date.now();
    await user.paste("1 hour");
    await user.keyboard("{Enter}");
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
  async function twoComputers(saved?: string, folders?: Record<string, Entity[]>) {
    const { user, workspace, computers } = openApp(["Kiln", "Lamp"], (all) => {
      if (saved)
        new Draft({ machine: all[0]!.connection, session: newSessionKey }).update({ text: saved });
      for (const one of all) {
        const name = one.name.toLowerCase();
        const data = { name, path: "/" + name };
        one.answers["directory.subscribe"] = () => ({
          epoch: "e",
          seq: 1,
          reset: true,
          entities: [
            machine(one.name, 1),
            ...(folders?.[one.name] ?? [{ kind: "project", id: "p1", seq: 1, data }]),
          ],
        });
        one.answers["agents.list"] = () => ({ agents: [agent("fake", "Fake")] });
      }
    });
    await machinesConnected(workspace.source, 2);
    const choose = async (folder: string) => {
      await openPalette(user);
      await user.paste("new session in");
      await user.keyboard("{Enter}");
      await user.paste(folder);
      await user.keyboard("{Enter}");
      await closed();
      expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain(folder);
    };
    const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    const send = () => user.click(screen.getByRole("button", { name: "Send" }));
    act(() => chooseTarget(computers[0]!.connection));
    await screen.findByRole("combobox", { name: "Folder" });
    const pick = (folder: string) => {
      const [group] = projectGroups(workspace.source.getState());
      act(() => group!.choices.find((choice) => choice.title === folder)!.run());
    };
    return { user, workspace, computers, choose, pick, box, send };
  }

  async function pendingStart() {
    const { user, workspace, computers, choose, pick, box, send } = await twoComputers();
    const reply = deferred<StartOutcome>();
    const source = workspace.source.forMachine!(computers[0]!.connection);
    const startSession = vi.spyOn(source, "startSession").mockReturnValue(reply.promise);
    await user.click(box());
    await user.paste("Build");
    await send();
    expect(startSession).toHaveBeenCalledTimes(1);
    return { choose, pick, reply, box, send, startSession, user };
  }

  test("New session in… keeps the same folder's pending start", async () => {
    const { choose, pick, box } = await pendingStart();
    await choose("kiln");
    expect(box().readOnly).toBe(true);
    pick("lamp");
    pick("kiln");
    expect(box().readOnly).toBe(false);
  });

  test("New session in… prevents resending a pending draft until it fails", async () => {
    const { pick, box, send, startSession, reply } = await pendingStart();
    pick("lamp");
    pick("kiln");
    expect(box().readOnly).toBe(false);
    await send();
    expect(startSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      reply.resolve({ outcome: "not-started", failure: { message: "Unavailable" } });
    });
    await send();
    expect(startSession).toHaveBeenCalledTimes(2);
  });

  test("New session in… keeps the warning about a masked key with the draft", async () => {
    const { pick, box, user } = await twoComputers("Use ghp_" + "a1B2".repeat(9));
    expect(box().value).toBe("Use ghp_••••••••a1B2");
    expect(screen.getByText(hiddenKeyText)).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "Connection" }));
    await user.click(await screen.findByRole("option", { name: "Lamp" }));
    pick("kiln");
    expect(box().value).toBe("Use ghp_••••••••a1B2");
    expect(screen.getByText(hiddenKeyText)).toBeTruthy();
  });

  test("New session in… clears a message sent after switching computers", async () => {
    const { choose, reply, box, user } = await pendingStart();
    await choose("lamp");
    await user.type(box(), "Other");
    await act(async () => reply.resolve({ outcome: "started", session: "new" }));
    expect(box().value).toBe("Other");
    await choose("kiln");
    expect(box().value).toBe("");
  });

  test("New session in… clears a sent message while its session is waiting to be listed", async () => {
    const { choose, reply, box } = await pendingStart();
    await act(async () => reply.resolve({ outcome: "started", session: "new" }));
    expect(box().readOnly).toBe(true);
    await choose("lamp");
    await choose("kiln");
    expect(box().value).toBe("");
  });

  test("New session in… keeps edits made before the earlier start succeeds", async () => {
    const { choose, reply, box, user } = await pendingStart();
    await choose("lamp");
    await choose("kiln");
    await user.clear(box());
    await user.type(box(), "Build");
    await act(async () => reply.resolve({ outcome: "started", session: "new" }));
    expect(box().value).toBe("Build");
  });

  test("switching computers through New session in… leaves the first draft ready to send", async () => {
    const { choose, reply, box, send, startSession, user } = await pendingStart();
    await choose("lamp");
    await act(async () => {
      reply.resolve({
        outcome: "not-started",
        failure: { code: "agent_unavailable", message: "Agent unavailable" },
      });
    });
    await choose("kiln");
    expect(box().readOnly).toBe(false);
    await user.type(box(), " again");
    await send();
    expect(startSession).toHaveBeenCalledTimes(2);
    expect(startSession).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Build again" }));
  });

  test("archiving removes a folder shortcut and leaves its sessions searchable", async () => {
    const { user, source } = start([session("one", { title: "Fix a link", project: "p2" })]);
    act(() => source.put({ projects: [{ ...projects[1]!, archived: true }] }));
    const dialog = await openPalette(user);
    await user.paste("api-gateway");
    expect(options(dialog, "Folders")).toEqual([]);
    expect(options(dialog, "Sessions")).toEqual(["Fix a link"]);
    await user.clear(within(dialog).getByRole("combobox"));
    await user.paste("new session in");
    await user.keyboard("{Enter}");
    expect(options(dialog, "Folders")).toEqual(["whaleshark"]);
  });

  test.each([
    ["Search", "Atlas", "Lamp"],
    ["New session in…", "Atlas tools", "Kiln"],
  ])(
    "%s keeps the second checkout separate when the joined one is archived",
    async (step, folder, computer) => {
      const checkout = (id: string, name: string, archived = false): Entity => ({
        kind: "project",
        id,
        seq: 1,
        data: {
          name,
          path: "/work/" + id,
          sharedKey: "github.com/acme/atlas",
          ...(archived && { archived: true }),
        },
      });
      const { user } = await twoComputers(undefined, {
        Kiln: [checkout("p1", "Old location", true), checkout("p2", "Atlas tools")],
        Lamp: [checkout("p3", "Atlas")],
      });
      const dialog = await openPalette(user);
      if (step === "New session in…") {
        await user.paste("new session in");
        await user.keyboard("{Enter}");
      }
      await user.paste("atlas");
      expect(options(dialog, "Folders")).toEqual(["Atlas", "Atlas tools"]);
      const choices = within(within(dialog).getByRole("group", { name: "Folders" }));
      await user.click(choices.getByText(folder));
      await closed();
      expect(screen.getByRole("combobox", { name: "Connection" }).textContent).toContain(computer);
      expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain(folder);
    },
  );

  test("New session in… lists projects, Backspace steps back, and choosing one starts there", async () => {
    const { user } = start();
    const dialog = await openPalette(user);
    await user.paste("new session in");
    await user.keyboard("{Enter}");
    const field = within(dialog).getByRole("combobox", { name: "New session in…" });
    expect(document.activeElement).toBe(field);
    expect(options(dialog, "Folders")).toEqual(["whaleshark", "api-gateway"]);
    await user.keyboard("{Backspace}");
    expect(
      within(dialog).getByRole("combobox", { name: "Search sessions and commands" }),
    ).toBeTruthy();
    expect(groupLabels(dialog)).toContain("Commands");
    await user.paste("new session in");
    await user.keyboard("{Enter}");
    await user.paste("api");
    expect(options(dialog, "Folders")).toEqual(["api-gateway"]);
    await user.keyboard("{Enter}");
    await closed();
    expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain("api-gateway");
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
    controls,
    noted,
  }: {
    keys: string[];
    takesPointer: boolean;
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
    return (
      <div ref={list}>
        <Announcer announce={announce} />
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

  test("a list that announces its own highlight on every render, and will not take the kept one back, settles on its own highlight", () => {
    const controls: ListControls = { moveOnItsOwn: () => {} };
    const noted = vi.fn<Announce>();
    const { container } = render(
      <FakeList keys={["a", "b", "c"]} takesPointer={false} controls={controls} noted={noted} />,
    );
    noted.mockClear();
    act(() => controls.moveOnItsOwn(1));
    expect(shown(container)).toBe("b");
    expect(noted.mock.calls.length).toBeLessThan(5);
  });

  test("a list that moves its highlight on its own is moved back to the kept item", () => {
    const controls: ListControls = { moveOnItsOwn: () => {} };
    const { container } = render(
      <FakeList keys={["a", "b", "c"]} takesPointer controls={controls} noted={() => {}} />,
    );
    act(() => controls.moveOnItsOwn(2));
    expect(shown(container)).toBe("a");
  });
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
});

describe("the names of automations", () => {
  const id = "a".repeat(22);
  const schedule: Schedule = {
    id,
    name: "Count the herons",
    prompt: "Count them.",
    enabled: false,
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
    target: { kind: "self", session: "s" },
    createdBy: { kind: "person" },
    modeCap: null,
    nextDueAt: null,
    createdAt: 1,
    updatedAt: 2,
    disabledReason: null,
  };
  const row = {
    kind: "schedule",
    id,
    seq: 1,
    data: { enabled: false, updatedAt: 2, nextDueAt: null, lastRun: null },
  } satisfies Entity;

  test("are searchable after reconnecting the same computer", async () => {
    const { user, computers, list, workspace } = openApp(["Kiln"], ([one]) => {
      one!.connect(["schedule-checks"]);
      one!.answers["directory.subscribe"] = () => ({
        epoch: "e",
        seq: 1,
        reset: true,
        entities: [machine("Kiln", 1), row],
      });
      one!.answers["schedules.get"] = () => ({ schedule });
    });
    const kiln = computers[0]!;
    const search = async () => {
      await machinesConnected(workspace.source, 1);
      expect(workspace.source.forMachine!(kiln.connection).schedules!.snapshot().rows.has(id)).toBe(
        true,
      );
      await openPalette(user);
      await user.paste("herons");
    };
    await search();
    await waitFor(() => expect(titles()).toContain(schedule.name));
    await user.keyboard("{Escape}");
    await closed();
    vi.spyOn(kiln, "summary").mockReturnValueOnce({ ...kiln.summary(), active: false });
    act(list);
    await machinesConnected(workspace.source, 0);
    act(list);
    await search();
    await waitFor(() => expect(titles()).toContain(schedule.name));
  });

  async function chooseAutomation() {
    const { fake, source } = await liveSource({ entities: [row] });
    const connect = async (connection: number, entities: Entity[] = []) => {
      act(() => fake.setState(connectedState(connection, "0.0.0", ["schedule-checks"])));
      await act(async () =>
        fake.subscribed(connection, {
          epoch: "e1",
          seq: entities.at(-1)?.seq ?? 1,
          reset: false,
          entities,
        }),
      );
    };
    await connect(2);
    const { user } = renderApp({ source });
    const step = async () => {
      const dialog = await openPalette(user);
      await user.paste("open automation…");
      await user.keyboard("{Enter}");
      return within(dialog);
    };
    const answer = async (outcome: Parameters<typeof fake.replyTo<"schedules.get">>[1]) => {
      while (fake.waiting().includes("schedules.get"))
        await act(async () => fake.replyTo("schedules.get", outcome));
    };
    return { fake, user, connect, step, answer, palette: await step() };
  }

  test("are not called missing while they are read, and are read again after a lost connection", async () => {
    const { fake, connect, answer, palette } = await chooseAutomation();
    expect(palette.getByText("Searching automations…")).toBeTruthy();
    expect(palette.queryByText("Nothing to choose")).toBeNull();
    act(() => fake.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
    await answer({ outcome: "failure", reason: "not_connected" });
    await connect(3);
    await answer(result({ schedule }, 3));
    expect(titles()).toEqual([schedule.name]);
  });

  test("are refreshed when renamed while disconnected", async () => {
    const { fake, user, connect, answer } = await chooseAutomation();
    await answer(result({ schedule }, 2));
    expect(titles()).toEqual([schedule.name]);
    act(() => fake.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
    const renamed = { ...schedule, name: "Count the otters", updatedAt: 3 };
    await connect(3, [{ ...row, seq: 2, data: { ...row.data, updatedAt: renamed.updatedAt } }]);
    expect(titles()).not.toContain(schedule.name);
    await answer(result({ schedule: renamed }, 3));
    await user.paste("otters");
    expect(titles()).toEqual([renamed.name]);
  });

  test("are read again when the palette opens after a refused read", async () => {
    const { user, step, answer, palette } = await chooseAutomation();
    await answer({ outcome: "error", code: "internal", message: "Not now" });
    expect(palette.getByText("Nothing to choose")).toBeTruthy();
    await user.keyboard("{Escape}{Escape}");
    await closed();
    await step();
    await answer(result({ schedule }, 2));
    expect(titles()).toEqual([schedule.name]);
  });
});

test("a linked number and a full branch come before titles, with the reason below each hit", async () => {
  const { user } = start([
    session("title", { title: "Check 142 and fix/cache", lastActivity: T0 }),
    session("linked", {
      title: "Review changes",
      archivedAt: T0,
      search: {
        links: [
          { number: 10, title: "Notes" },
          { number: 142, title: "Refresh tokens" },
        ],
      },
    }),
    session("branch", {
      title: "Retry requests",
      worktree: { branch: "fix/cache", state: "ready" },
    }),
  ]);
  const dialog = await openPalette(user);
  const input = within(dialog).getByRole("combobox");
  async function find(text: string, expected: string[], reason: string) {
    await user.clear(input);
    await user.type(input, text);
    await waitFor(() => expect(options(dialog, "Sessions")).toEqual(expected));
    expect(within(dialog).getByText(reason, { ignore: "b" })).toBeTruthy();
  }
  await find("142", ["Review changes", "Check 142 and fix/cache"], "#142 Refresh tokens");
  await find("#142", ["Review changes"], "#142 Refresh tokens");
  await find("tokens", ["Review changes"], "#142 Refresh tokens");
  await find("CACHE", ["Check 142 and fix/cache", "Retry requests"], "fix/cache");
  await find("fix/cache", ["Retry requests", "Check 142 and fix/cache"], "fix/cache");
});

test("both command line entries follow the advertised feature", async () => {
  const { fake, source } = await liveSource();
  const { user } = renderApp({ source });
  const label = "Continue from the command line";
  expect(screen.queryByText(label)).toBeNull();
  await openPalette(user);
  await user.paste(label);
  expect(titles()).not.toContain(label);
  expect(fake.waiting()).not.toContain("sessions.cli");
  await user.keyboard("{Escape}");
  await closed();
  act(() => fake.setState(connectedState(2, "0.0.0", ["cli-conversations"])));
  await act(async () => fake.subscribed(2, { epoch: "e1", seq: 1, reset: false, entities: [] }));
  await screen.findByText(label);
  await openPalette(user);
  await user.paste(label);
  await waitFor(() => expect(titles()).toContain(label));
});

test.each(["remote", "shared", "remembered"])(
  "the command line picker uses the right computer and folder for a %s project",
  async (kind) => {
    const shared = kind !== "remote";
    const sharedKey = "github.com/acme/atlas";
    const listed = vi.fn();
    const { user, workspace, computers, list } = openApp(["Kiln", "Lamp"], (all) => {
      for (const one of all) {
        one.connect(["cli-conversations"]);
        one.answers["directory.subscribe"] = () => ({
          epoch: "e",
          seq: 1,
          reset: true,
          entities: [
            machine(one.name, 1),
            ...(shared || one.name === "Lamp"
              ? [
                  {
                    kind: "project" as const,
                    id: "p1",
                    seq: 1,
                    data: {
                      name: "Atlas",
                      path: one.name === "Lamp" ? "/atlas" : "/kiln",
                      sharedKey,
                    },
                  },
                ]
              : []),
          ],
        });
        one.answers["sessions.cli"] = () => {
          listed(one.name);
          return { missing: false, conversations: [] };
        };
      }
    });
    await machinesConnected(workspace.source, 2);
    if (shared) {
      const lamp = computers[1]!;
      vi.spyOn(lamp, "summary").mockReturnValue({ ...lamp.summary(), selection: 1 });
      act(list);
      await waitFor(() =>
        expect(workspace.source.getState()?.filter).toBe(computers[1]!.connection),
      );
    }
    if (kind === "remembered") {
      const projects = workspace.source.getState()!.projects;
      act(() => {
        for (const path of ["/atlas", "/kiln"]) {
          const project = projects.find((p) => p.path === path)!;
          selectTarget(project.machine, project.id);
        }
        showView({ kind: "usage" });
      });
    } else {
      act(() => showView({ kind: "project", id: "shared:" + sharedKey }));
      await screen.findByText("New session here");
    }
    await openPalette(user);
    await user.paste("Continue from the command line");
    await user.keyboard("{Enter}");
    await screen.findByRole("checkbox", { name: "Only in /atlas" });
    await waitFor(() => expect(listed.mock.calls).toEqual([["Lamp"]]));
  },
);

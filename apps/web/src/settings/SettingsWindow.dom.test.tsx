import { failed, ready } from "../sessions";
import {
  readSavedSetting,
  resetSavedSettings,
  storedSetting,
  writeSavedSetting,
} from "../saved-settings";
import {
  archiveAfterMergeFeature,
  gitAutoPullFeature,
  savedSettingsFeature,
  sessionTitleInstructionsFeature,
  settingsEntityId,
  type Entity,
} from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { currentView, getHistory } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { createMockSource, sampleSettings } from "../sessions/mock";
import { openSettings, type SettingsPage } from "../shell/overlays";
import { createMockGitSource, renderApp } from "../test/app";
import { setup as withFiles } from "../test/files";
import { openSession, repositoryOf } from "../test/git";
import { agentItem } from "../test/timeline";
import { anvilId, fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, onLocal, result } from "../test/server";
import { asksFirst } from "./confirmations";
import { findSettings, findShortcuts, settingsItems } from "./search";
import { restoreRealTimers } from "../test/timers";

const root = document.documentElement;

afterEach(() => {
  restoreRealTimers();
  vi.restoreAllMocks();
});

function pageButton(name: string) {
  const pages = screen.getByRole("navigation", { name: "Settings pages" });
  return within(pages).getByRole("button", { name });
}

const found = (page: HTMLElement, name: string) =>
  page.querySelector(`[data-setting-name="${name}"]`)?.hasAttribute("data-found");

describe("settings window", () => {
  test("the Git link preference changes existing answers and respects modifier clicks", async () => {
    const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
    const { source, user, unmount } = withFiles({}, {}, git);
    await openSession("s1");
    await act(async () =>
      source.write(
        "s1",
        agentItem(1, "[View commit](https://github.com/sample/whaleshark/commit/aaaaaaa)"),
      ),
    );
    const title = "Open commit and pull request links in";
    expect(findSettings("commit", undefined)).toContainEqual(
      expect.objectContaining({ name: title }),
    );
    const link = () => screen.findByRole("link", { name: "View commit" });
    const group = async () => {
      act(() => openSettings("general"));
      return within(await screen.findByRole("group", { name: title }));
    };
    const read = vi.spyOn(git, "commits");
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { button: 1 }])
      expect(fireEvent.click(await link(), options)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    await user.click(await link());
    await waitFor(() => expect(read).toHaveBeenCalledWith("s1", 0, undefined, "aaaaaaa"));
    const setting = await group();
    expect(setting.getByRole("button", { name: "Whaleshark" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await user.click(setting.getByRole("button", { name: "Browser" }));
    await user.keyboard("{Escape}");
    read.mockClear();
    expect(fireEvent.click(await link())).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(storedSetting("reader.gitLinks")).toBe("browser");
    unmount();
    resetSavedSettings();
    renderApp();
    expect(
      (await group()).getByRole("button", { name: "Browser" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });
  test("the header containing Close is capped at the page width plus its padding on large screens", async () => {
    renderApp({ width: 3840 });
    act(() => openSettings("general"));
    const page = await screen.findByRole("group", { name: "General" });
    const close = within(page).getByRole("button", { name: "Close" });
    expect(close.parentElement?.className).toContain(
      "min-[1920px]:max-w-[calc(920px+11*var(--spacing))]",
    );
  });

  test.each(["Dictation", "Word list", "Read aloud", "Voice conversation"])(
    "%s returns to speech from the group and directly to search from the list",
    async (title) => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
      const { user } = renderApp();
      act(() => openSettings("speech"));
      const speech = await screen.findByRole("group", { name: "Dictation and voice" });
      const row = within(speech).getByText(title, { exact: true }).closest("button")!;
      expect(row.textContent!.length).toBeGreaterThan(title.length);
      await user.click(row);
      await screen.findByRole("group", { name: title });
      await user.click(screen.getByRole("button", { name: "Back to Dictation and voice" }));
      await user.click(screen.getByRole("button", { name: "All settings" }));
      const search = screen.getByRole("searchbox", { name: "Search settings" });
      await user.click(search);
      await user.paste(title);
      await user.click(pageButton(title));
      await screen.findByRole("group", { name: title });
      await user.click(screen.getByRole("button", { name: "All settings" }));
      expect(screen.getByRole("searchbox", { name: "Search settings" })).toHaveProperty(
        "value",
        title,
      );
    },
  );

  test.each([
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ])("speech stays in the main area at %i by %i", async (width, height) => {
    const { user } = renderApp({ width, height });
    act(() => openSettings("speech"));
    const page = await screen.findByRole("group", { name: "Dictation and voice" });
    expect(page.closest('[role="dialog"]')).toBeNull();
    expect(pageButton("Dictation and voice").getAttribute("aria-current")).toBe("page");
    await user.click(within(page).getByText("Dictation"));
    await screen.findByRole("group", { name: "Dictation" });
    await user.click(within(page).getByRole("button", { name: "Close" }));
    act(() => openSettings());
    await user.click(await screen.findByRole("button", { name: "Back to Dictation and voice" }));
    await screen.findByRole("group", { name: "Dictation and voice" });
  });

  test("speech summaries follow the selected service, device and answers", async () => {
    writeSavedSetting("dictation.with", "cloud");
    writeSavedSetting("dictation.service", "groq");
    writeSavedSetting("readAloud.with", "device");
    writeSavedSetting("conversation.read", "first");
    renderApp();
    act(() => openSettings("speech"));
    const group = within(await screen.findByRole("group", { name: "Dictation and voice" }));
    expect(group.getByText(/^Groq through /)).toBeTruthy();
    expect(group.getByText(/Personal words on/)).toBeTruthy();
    expect(group.getByText("This device's voice")).toBeTruthy();
    expect(group.getByText(/s pause · First part only/)).toBeTruthy();
    act(() => {
      writeSavedSetting("dictation.with", "model");
      writeSavedSetting("readAloud.service", "xai");
      writeSavedSetting("readAloud.with", "cloud");
    });
    expect(group.getByText(/^Model on/)).toBeTruthy();
    expect(group.getByText(/^xAI through /)).toBeTruthy();
  });

  test("About opens Diagnostics and returns to About", async () => {
    const { user } = renderApp();
    act(() => openSettings("about"));
    await user.click(await screen.findByRole("button", { name: "Open diagnostics" }));
    await screen.findByRole("group", { name: "Diagnostics" });
    await user.click(screen.getByRole("button", { name: "Back to About" }));
    await screen.findByRole("group", { name: "About" });
    await user.click(pageButton("Diagnostics"));
    expect(screen.queryByRole("button", { name: "Back to About" })).toBeNull();
  });

  test("Sessions does not label Messages or Snooze as applying only to this app", async () => {
    renderApp();
    act(() => openSettings("sessions"));
    const page = within(await screen.findByRole("group", { name: "Sessions" }));
    for (const name of ["Messages", "Snooze"])
      expect(page.getByRole("region", { name }).textContent).not.toContain("Applies to this app");
  });

  test("Sessions saves what Send does while the agent works", async () => {
    const { user } = renderApp();
    act(() => openSettings("sessions"));
    const choice = await screen.findByRole("combobox", { name: "Messages while the agent works" });
    expect(choice.textContent).toContain("Tell it at once");
    await user.click(choice);
    await user.click(await screen.findByRole("option", { name: "Wait for the end" }));
    expect(readSavedSetting("sessions.waitForEnd")).toBe(true);
    await user.click(choice);
    await user.click(await screen.findByRole("option", { name: "Tell it at once" }));
    expect(readSavedSetting("sessions.waitForEnd")).toBe(false);
  });

  describe("the snooze choices", () => {
    async function open() {
      const { user } = renderApp();
      act(() => openSettings("sessions", "Snooze choices"));
      const region = await screen.findByRole("region", { name: "Snooze" });
      const page = within(region);
      const row = (number: number) => within(page.getByRole("group", { name: `Choice ${number}` }));
      const chosen = async (button: HTMLElement, option: string) => {
        await user.click(button);
        await user.click(await screen.findByRole("option", { name: option }));
      };
      return { user, page, row, chosen, saved: () => readSavedSetting("sessions.snoozeTimes") };
    }
    const count = (page: ReturnType<typeof within>) =>
      page.queryAllByRole("group", { name: /^Choice \d+$/ }).length;

    test("are added, changed, removed and reset", async () => {
      const { user, page, row, chosen, saved } = await open();
      const before = saved();
      expect(count(page)).toBe(before.length);
      expect(page.queryByRole("button", { name: "Reset" })).toBeNull();
      await user.click(page.getByRole("button", { name: "Add a choice" }));
      expect(saved()).toEqual([...before, { after: 30 }]);
      expect(row(6).getByText("For 30 minutes")).toBeTruthy();
      await user.click(row(6).getByRole("button", { name: "Choice 6: length: larger" }));
      expect(saved().at(-1)).toEqual({ after: 35 });
      await chosen(row(6).getByRole("combobox", { name: "Choice 6: unit" }), "hours");
      expect(saved().at(-1)).toEqual({ after: 35 * 60 });
      await chosen(row(6).getByRole("combobox", { name: "Choice 6: when" }), "Thursday");
      expect(saved().at(-1)).toEqual({ day: "thu", at: "09:00" });
      fireEvent.change(row(6).getByLabelText("Choice 6: time"), { target: { value: "14:00" } });
      expect(saved().at(-1)).toEqual({ day: "thu", at: "14:00" });
      expect(page.getByText(/^In the menu now: .*Thursday/)).toBeTruthy();
      await user.click(row(1).getByRole("button", { name: "Remove choice 1" }));
      expect(saved()).toEqual([...before.slice(1), { day: "thu", at: "14:00" }]);
      expect(document.activeElement).toBe(row(1).getByRole("button", { name: "Remove choice 1" }));
      await user.click(page.getByRole("button", { name: "Reset" }));
      expect(saved()).toEqual(before);
      expect(page.queryByRole("button", { name: "Reset" })).toBeNull();
    });

    test("a field that cannot be used keeps what it has and saves nothing", async () => {
      const { page, row, chosen, saved, user } = await open();
      const before = saved();
      const time = row(3).getByLabelText<HTMLInputElement>("Choice 3: time");
      fireEvent.change(time, { target: { value: "" } });
      expect(row(3).getByRole("alert").textContent).toBe("Enter a time.");
      expect(time.value).toBe("");
      expect(saved()).toEqual(before);
      await user.click(row(1).getByRole("button", { name: "Choice 1: length: larger" }));
      expect(saved()).toEqual([{ after: 120 }, ...before.slice(1)]);
      expect(row(3).getByRole("alert")).toBeTruthy();
      fireEvent.change(time, { target: { value: "20:15" } });
      expect(saved()[2]).toEqual({ day: "today", at: "20:15" });
      act(() => writeSavedSetting("sessions.snoozeTimes", [{ after: 400 * 60 }]));
      expect(count(page)).toBe(1);
      await chosen(row(1).getByRole("combobox", { name: "Choice 1: unit" }), "days");
      expect(row(1).getByRole("alert").textContent).toBe("Choose at most 365 days.");
      expect(saved()).toEqual([{ after: 400 * 60 }]);
    });

    test("can be none and at most twelve", async () => {
      const { user, page, saved } = await open();
      while (count(page)) await user.click(page.getByRole("button", { name: "Remove choice 1" }));
      expect(saved()).toEqual([]);
      const add = page.getByRole("button", { name: "Add a choice" });
      expect(document.activeElement).toBe(add);
      expect(page.getByText("The menu has only Until I wake it and Choose a time…")).toBeTruthy();
      for (let added = 0; added < 12; added++) await user.click(add);
      expect(saved()).toHaveLength(12);
      expect(add.getAttribute("aria-disabled")).toBe("true");
      await user.click(add);
      expect(saved()).toHaveLength(12);
    });

    test("one of today that passed says so, and the search finds them", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 19) });
      const { page, row } = await open();
      expect(row(3).getByText("Passed for today")).toBeTruthy();
      expect(
        page.getByText("In the menu now: For 1 hour, For 3 hours, Tomorrow, Monday"),
      ).toBeTruthy();
      for (const query of ["snooze", "remind", "later", "this evening"])
        expect(findSettings(query, "linux").map(({ name }) => name)).toContain("Snooze choices");
    });
  });

  test("a page opens at its top, whatever was scrolled on the page before, and so does an agent's page", async () => {
    const { user } = renderApp();
    act(() => openSettings("general"));
    await screen.findByRole("group", { name: "General" });
    const content = () => screen.getByRole("main").querySelector(".overflow-y-auto.flex-1")!;
    content().scrollTop = 300;
    await user.click(pageButton("Agents"));
    expect(content().scrollTop).toBe(0);
    const row = await screen.findByRole("button", { name: "Sample agent" });
    content().scrollTop = 200;
    await user.click(row);
    expect(content().scrollTop).toBe(0);
  });

  test("the closed part of Notifications has a name for a screen reader", async () => {
    renderApp();
    act(() => openSettings("notifications"));
    const page = await screen.findByRole("group", { name: "Notifications" });
    expect(within(page).getByRole("group", { name: "More" })).toBeTruthy();
  });

  test("the Settings button and Ctrl+, open it on General, the side list groups the pages and switches them, and Escape or Close closes it", async () => {
    const { user } = renderApp();
    const settings = screen.getByRole("button", { name: "Settings" });
    await user.click(settings);
    const dialog = await screen.findByRole("group", { name: "General" });
    expect(within(dialog).getByRole("heading", { name: "General" })).toBeTruthy();
    expect(pageButton("General").getAttribute("aria-current")).toBe("page");
    const pages = screen.getByRole("navigation", { name: "Settings pages" });
    expect(
      within(pages)
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["App", "Voice", "Workspace", "Agents"]);
    const buttons = within(pages).getAllByRole("button");
    expect(buttons.map((page) => page.textContent)).toEqual([
      "General",
      "Notifications",
      "Keyboard shortcuts",
      "Dictation and voice",
      "Folders",
      "Worktrees",
      "Commits and PRs",
      "Connections",
      "Hub",
      "Agents",
      "Sessions",
      "MCP servers",
      "Agent tools",
      "Diagnostics",
      "About",
    ]);
    for (const button of buttons)
      expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    await user.click(pageButton("Keyboard shortcuts"));
    expect(await screen.findByRole("group", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(pageButton("General").getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("navigation", { name: "Settings pages" })).toBeNull(),
    );
    expect(document.activeElement).toBe(settings);
    await user.keyboard("{Control>},{/Control}");
    const again = await screen.findByRole("group", { name: "Keyboard shortcuts" });
    await user.click(within(again).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("navigation", { name: "Settings pages" })).toBeNull(),
    );
  });

  test("searching filters the pages, Enter opens the first match on its row, and Escape clears the search", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const pages = await screen.findByRole("navigation", { name: "Settings pages" });
    const search = within(pages).getByRole("searchbox", { name: "Search settings" });
    for (const [query, title] of [
      ["check for updates", "About"],
      ["project trust", "Folders"],
      ["folder trust", "Folders"],
      ["pair phone", "Connections"],
      ["transcription", "Dictation"],
    ]) {
      await user.clear(search);
      await user.paste(query!);
      expect(
        within(pages)
          .getAllByRole("button")
          .filter((button) => !button.closest('[aria-label^="Settings on "]'))
          .map((page) => page.textContent),
      ).toEqual([title]);
    }
    await user.clear(search);
    await user.paste("branch prefix");
    await user.keyboard("{Enter}");
    const page = await screen.findByRole("group", { name: "Worktrees" });
    await waitFor(() => expect(found(page, "Branch names")).toBe(true));
    await user.clear(search);
    await user.type(search, "zzz");
    expect(screen.getByText("No matching settings")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(pageButton("Connections")).toBeTruthy();
  });

  test("the command menu finds a single setting and opens its page on that row, focused", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    await user.keyboard("{Control>}k{/Control}");
    const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await user.click(palette.getByRole("combobox"));
    await user.paste("terminal running");
    const settings = palette.getByRole("group", { name: "Settings" });
    const name = "Before closing a terminal that is busy";
    await user.click(within(settings).getByRole("option", { name: new RegExp(name) }));
    const page = await screen.findByRole("group", { name: "General" });
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    await waitFor(() => expect(found(page, name)).toBe(true));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(page).getByRole("switch", { name })),
    );
  });

  test.each([
    ["troubleshooting", "about/Diagnostics"],
    ["Tailscale", "hub/Tailscale"],
    ["guest links", "hub/Guest links"],
    ["approve devices", "hub/Computers on the hub"],
    ["work on other computers", "hub/Computers on the hub"],
    ["notices", "hub/Notices"],
    ["privacy", "hub/What the hub can see"],
    ["conversation balanced", "general/What to show"],
    ["thinking", "general/Expand reasoning"],
    ["colour mode", "general/Colours"],
    ["send wait", "sessions/Messages while the agent works"],
    ["default permission mode", "sessions/Permissions"],
    ["OpenRouter", "sessions/Model by API key"],
    ["title writer", "sessions/Written by"],
    ["session title instructions", "sessions/Title instructions"],
    ["close terminal", "general/Before closing a terminal that is busy"],
  ])("another name, %s, finds the setting", (query, found) => {
    expect(findSettings(query, "linux").map((item) => `${item.page}/${item.name}`)).toContain(
      found,
    );
  });

  test("each searchable setting has a unique name, and a search needs every word", () => {
    const names = settingsItems.map((item) => `${item.page}/${item.name}`);
    expect(new Set(names).size).toBe(names.length);
    expect(
      findSettings("automation fail", "linux").map((item) => `${item.page}/${item.name}`),
    ).toEqual(["notifications/An automation fails"]);
    expect(findSettings("   ", "linux")).toEqual([]);
  });
});

describe("a window too narrow for the list beside the page", () => {
  test("the page stays in place while its picker opens and returns focus", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    act(() => openSettings("general"));
    const page = within(await screen.findByRole("group", { name: "General" }));
    expect(page.queryByRole("navigation", { name: "Settings pages" })).toBeNull();
    await user.click(page.getByRole("button", { name: "All settings" }));
    expect(document.activeElement).toBe(pageButton("General"));
    expect(screen.getByRole("region", { name: "Look" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(page.queryByRole("navigation")).toBeNull();
    await user.click(page.getByRole("button", { name: "All settings" }));
    await user.type(page.getByRole("searchbox"), "sess");
    await user.keyboard("{Escape}");
    expect(page.getByRole("searchbox")).toHaveProperty("value", "");
    await user.click(pageButton("Sessions"));
    await screen.findByRole("group", { name: "Sessions" });
    const back = screen.getByRole("button", { name: "All settings" });
    expect(document.activeElement).toBe(back);
    await user.click(back);
    act(() => openSettings("about"));
    expect(await screen.findByRole("group", { name: "About" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Settings pages" })).toBeNull();
  });

  test("a setting found by search is shown and gets the focus", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    act(() => openSettings("general"));
    await user.click(await screen.findByRole("button", { name: "All settings" }));
    await user.click(screen.getByRole("searchbox", { name: "Search settings" }));
    await user.paste("fetch before");
    await user.keyboard("{Enter}");
    const page = await screen.findByRole("group", { name: "Worktrees" });
    await waitFor(() => expect(found(page, "Fetch first")).toBe(true));
    expect(document.activeElement?.closest("[data-setting-name]")).not.toBeNull();
  });
});

describe("General page", () => {
  test("file links follow the device's destination on the next click and after reopening", async () => {
    const { source, user, unmount } = withFiles({ "notes.txt": { text: "Notes" } });
    await openSession("s1");
    await act(async () => source.write("s1", agentItem(1, "See notes.txt.")));
    const link = async () => {
      const conversation = await screen.findByRole("region", { name: "Conversation" });
      return within(conversation).findByRole("button", { name: "notes.txt" });
    };
    expect(findSettings("file links", undefined)).toContainEqual(
      expect.objectContaining({ page: "general", name: "Open file links in" }),
    );
    const options = async () => {
      act(() => openSettings("general"));
      const conversations = await screen.findByRole("region", { name: "Conversations" });
      return within(within(conversations).getByRole("group", { name: "Open file links in" }));
    };
    const choose = async (before: string, after: string) => {
      const group = await options();
      expect(group.getByRole("button", { name: before }).getAttribute("aria-pressed")).toBe("true");
      await user.click(group.getByRole("button", { name: after }));
      await user.keyboard("{Escape}");
    };
    await choose("Dialog", "Side pane");
    await user.click(await link());
    expect(await screen.findByRole("region", { name: "notes.txt" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storedSetting("reader.fileLinks")).toBe("pane");
    await choose("Side pane", "Dialog");
    await user.click(await link());
    expect(await screen.findByRole("dialog", { name: /notes\.txt/ })).toBeTruthy();
    await user.keyboard("{Escape}");
    await choose("Dialog", "Side pane");
    unmount();
    resetSavedSettings();
    renderApp();
    const group = await options();
    expect(group.getByRole("button", { name: "Side pane" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test("in the desktop app, how Ctrl+Q quits is the last row of Ask first and says what it does", async () => {
    const quitKey = { set: vi.fn(), onHint: () => () => {} };
    const { user } = renderApp({ desktop: { platform: "linux", quitKey } });
    act(() => openSettings("general", "Quit with Ctrl+Q"));
    const group = await screen.findByRole("region", { name: "Ask first" });
    const rows = [...group.querySelectorAll<HTMLElement>("[data-setting-name]")];
    const row = rows.at(-1)!;
    expect(row.dataset.settingName).toBe("Quit with Ctrl+Q");
    const choice = within(row).getByRole("combobox", { name: "Quit with Ctrl+Q" });
    expect(choice.textContent).toBe("Hold");
    expect(within(row).getByText("Two quick presses quit too")).toBeTruthy();
    for (const [label, value, words] of [
      ["Press twice", "twice", "Holding does not quit"],
      ["At once", "once", "One press quits"],
      ["Hold", "hold", "Two quick presses quit too"],
    ]) {
      await user.click(choice);
      await user.click(await screen.findByRole("option", { name: label }));
      expect(readSavedSetting("window.quitKey")).toBe(value);
      expect(quitKey.set).toHaveBeenLastCalledWith(value);
      expect(within(row).getByText(words!)).toBeTruthy();
    }
  });

  test("how Ctrl+Q quits is not there in a browser, and only the desktop apps find it", async () => {
    renderApp();
    act(() => openSettings("general"));
    await screen.findByRole("region", { name: "Ask first" });
    expect(screen.queryByText("Quit with Ctrl+Q")).toBeNull();
    for (const query of ["quit ctrl+q", "close window", "exit", "shortcut quit", "hold"]) {
      const on = (system?: "linux" | "windows" | "macos") =>
        findSettings(query, system).map((item) => item.name);
      expect(on("linux")).toContain("Quit with Ctrl+Q");
      expect(on("windows")).toContain("Quit with Ctrl+Q");
      expect(on("macos")).not.toContain("Quit with Ctrl+Q");
      expect(on()).not.toContain("Quit with Ctrl+Q");
    }
  });

  test("folding reports starts off and is remembered when settings reopen", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "Settings" }));
      return screen.findByRole("switch", { name: "Fold earlier reports" });
    };
    const reports = await open();
    expect(reports.getAttribute("aria-checked")).toBe("false");
    await user.click(reports);
    expect(readSavedSetting("reader.foldReports")).toBe(true);
    await user.keyboard("{Escape}");
    expect((await open()).getAttribute("aria-checked")).toBe("true");
  });

  test("Minimal disables reasoning without losing the saved choice", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const group = within(await screen.findByRole("region", { name: "Conversations" }));
    const reasoning = group.getByRole("switch", { name: "Expand reasoning" });
    expect(group.getByRole("button", { name: "Balanced" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(reasoning.getAttribute("aria-checked")).toBe("false");
    await user.click(reasoning);
    await user.click(group.getByRole("button", { name: "Minimal" }));
    expect(reasoning.hasAttribute("data-disabled")).toBe(true);
    await user.click(group.getByRole("button", { name: "Full" }));
    expect(reasoning.hasAttribute("data-disabled")).toBe(false);
    expect(reasoning.getAttribute("aria-checked")).toBe("true");
    expect(readSavedSetting("reader.mode")).toBe("Full");
    expect(readSavedSetting("reader.expandReasoning")).toBe(true);
  });

  test("holds Look, Changes, Conversations, Sidebar, Your devices and Ask first, what asks first is kept in this browser, and Look sets the colours, the sizes and the code font on the document root", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("group", { name: "General" });
    const titles = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual([
      "Look",
      "Changes",
      "Conversations",
      "Sidebar",
      "Your devices",
      "Ask first",
    ]);
    expect(within(dialog).queryByText(/kept on this machine/)).toBeNull();
    const sidebar = within(dialog).getByRole("region", { name: "Sidebar" });
    expect(within(sidebar).queryByRole("combobox")).toBeNull();
    const group = within(dialog).getByRole("region", { name: "Ask first" });
    expect(
      within(group)
        .getAllByRole("switch")
        .map((control) => control.getAttribute("aria-checked")),
    ).toEqual(["true", "true", "true", "true"]);
    const terminal = within(group).getByRole("switch", {
      name: "Before closing a terminal that is busy",
    });
    await user.click(terminal);
    expect(terminal.getAttribute("aria-checked")).toBe("false");
    expect(asksFirst("closeTerminal")).toBe(false);
    expect(asksFirst("archive")).toBe(true);
    await user.click(terminal);
    expect(asksFirst("closeTerminal")).toBe(true);

    const mode = within(dialog).getByRole("group", { name: "Colours" });
    const modePressed = (name: string) =>
      within(mode).getByRole("button", { name }).getAttribute("aria-pressed");
    expect(modePressed("System")).toBe("true");
    await user.click(within(mode).getByRole("button", { name: "Dark" }));
    expect(root.dataset.mode).toBe("dark");
    await user.click(within(mode).getByRole("button", { name: "Light" }));
    expect(root.dataset.mode).toBe("light");
    act(() => writeSavedSetting("theme", "dark"));
    expect(modePressed("Dark")).toBe("true");
    expect(modePressed("Light")).toBe("false");
    const stepper = (name: string) => within(within(dialog).getByRole("group", { name }));
    const press = (name: string, step: string) =>
      user.click(stepper(name).getByRole("button", { name: `${name}: ${step}` }));
    const value = (name: string) => stepper(name).getByRole("status").textContent;
    expect(["Zoom", "Message size", "Code size"].map(value)).toEqual(["100 %", "15 px", "13 px"]);
    expect(stepper("Zoom").queryByRole("button", { name: "Zoom: reset" })).toBeNull();
    await press("Zoom", "larger");
    await press("Message size", "larger");
    await press("Code size", "smaller");
    expect(["Zoom", "Message size", "Code size"].map(value)).toEqual(["110 %", "16 px", "12 px"]);
    const variable = (name: string) => root.style.getPropertyValue(name);
    expect(["--ui-scale", "--message-size", "--code-size"].map(variable)).toEqual([
      "1.1",
      "16px",
      "12px",
    ]);
    await press("Zoom", "reset");
    expect(value("Zoom")).toBe("100 %");
    expect(document.activeElement).toBe(
      stepper("Zoom").getByRole("button", { name: "Zoom: larger" }),
    );
    act(() => writeSavedSetting("messageTextSize", 22));
    const larger = stepper("Message size").getByRole("button", { name: "Message size: larger" });
    expect(larger.getAttribute("aria-disabled")).toBe("true");
    await user.click(within(dialog).getByRole("combobox", { name: "Code font" }));
    await user.click(await screen.findByRole("option", { name: "JetBrains Mono" }));
    expect(root.dataset.codeFont).toBe("jetbrains-mono");
  });
});

describe("Keyboard shortcuts page", () => {
  test("shows the commands in groups, and the search of Settings finds them by name and keys", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    act(() => openSettings("shortcuts"));
    const page = await screen.findByRole("group", { name: "Keyboard shortcuts" });
    const groups = within(page)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(groups.slice(0, 3)).toEqual(["General", "Window", "Terminal"]);
    const general = within(page).getByRole("region", { name: "General" });
    const first = within(general).getByText("Search sessions and commands");
    expect(first.closest("[data-setting-name]")!.querySelectorAll("kbd kbd")).toHaveLength(2);
    expect(within(page).getByText("Side panel")).toBeTruthy();
    const search = within(page).getByRole("searchbox", { name: "Search settings" });
    for (const query of ["side panel", "ctrl+,"]) {
      await user.clear(search);
      await user.paste(query);
      expect(
        within(page).getByRole("list", { name: "Settings on Keyboard shortcuts" }),
      ).toBeTruthy();
    }
    await user.keyboard("{Enter}");
    await waitFor(() => expect(found(page, "Settings")).toBe(true));
  });
});

test("the next and the previous session have a key in the desktop app and none in a browser", async () => {
  const keysOf = async (name: string) =>
    (await screen.findByRole("button", { name: `Change shortcut for ${name}` })).textContent;
  const { unmount } = renderApp({ desktop: { platform: "linux" } });
  act(() => openSettings("shortcuts"));
  expect(await keysOf("Next session")).toBe("CtrlTab");
  expect(await keysOf("Previous session")).toBe("CtrlShiftTab");
  unmount();
  renderApp();
  act(() => openSettings("shortcuts"));
  expect(await keysOf("Next session")).toBe("None");
  expect(await keysOf("Previous session")).toBe("None");
  expect(await keysOf("Go to session 4")).toBe("Ctrl4");
  expect(await keysOf("Last visited session")).toBe("CtrlE");
});

test("the search of Settings leaves out commands without a key, and a row it opens is shown although the page is searched", async () => {
  expect(findShortcuts("worktree")).toEqual([]);
  expect(findShortcuts("about")).toEqual([]);
  expect(findShortcuts("side").map(({ name }) => name)).toEqual([
    "Side chat",
    "Sidebar",
    "Side panel",
  ]);
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  const page = await screen.findByRole("group", { name: "Keyboard shortcuts" });
  const own = within(page).getByRole<HTMLInputElement>("searchbox", { name: "Search shortcuts" });
  await user.type(own, "terminal");
  expect(page.querySelector('[data-setting-name="Side chat"]')).toBeNull();
  await user.type(within(page).getByRole("searchbox", { name: "Search settings" }), "side chat");
  await user.click(within(page).getByRole("button", { name: "Side chat" }));
  await waitFor(() => expect(found(page, "Side chat")).toBe(true));
  expect(own.value).toBe("");
});

describe("About page", () => {
  test("on the desktop it names the app, explains the sandbox, opens the logs folder and copies details", async () => {
    const open = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("No such folder");
    const { user } = renderApp({
      source: createMockSource({ projects: [], sessions: [] }),
      desktop: {
        app: { version: "1.2.3" },
        platform: "linux",
        sandboxOff: true,
        logs: { open },
      },
    });
    act(() => openSettings("general"));
    const general = within(await screen.findByRole("group", { name: "General" }));
    await user.type(general.getByRole("searchbox", { name: "Search settings" }), "logs");
    const listed = within(general.getByRole("list", { name: "Settings on About" }));
    await user.click(listed.getByRole("button", { name: "Open logs folder" }));
    const about = await screen.findByRole("group", { name: "About" });
    await waitFor(() => expect(found(about, "Open logs folder")).toBe(true));
    const dialog = within(about);
    expect(
      dialog.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(["Whaleshark", "Updates", "Help", "Project"]);
    expect(dialog.getByText("Version 1.2.3 · Linux")).toBeTruthy();
    expect(dialog.getByText("Run coding agents on your own computers.")).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Copy version" }));
    expect(await dialog.findByText("Copied")).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe("Whaleshark 1.2.3 · Linux");
    expect(dialog.getByText(/sandbox/i).textContent).toBe(
      "One layer of protection, the sandbox of Chromium, is off because this system blocks it.",
    );
    const row = within(about.querySelector<HTMLElement>('[data-setting-name="Open logs folder"]')!);
    await user.click(row.getByRole("button", { name: "Open" }));
    expect(open).toHaveBeenCalledOnce();
    expect(dialog.queryByRole("alert")).toBeNull();
    await user.click(row.getByRole("button", { name: "Open" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("No such folder");
    await user.click(dialog.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(dialog.getAllByText("Copied")).toHaveLength(2));
    const text = await navigator.clipboard.readText();
    expect(text.split("\n").slice(0, 1)).toEqual(["App: 1.2.3, protocol 1"]);
    expect(text).toContain("System: ");
    expect(text).toContain("Connections: 1\n- connection 1: sample data");
  });

  test("in a plain browser it has Updates and Help without the logs folder, and opens Getting started", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    act(() => openSettings("about"));
    const dialog = await screen.findByRole("group", { name: "About" });
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["Whaleshark", "Updates", "Help", "Project"]);
    expect(within(dialog).getByText("Browser build")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Copy version" })).toBeNull();
    expect(within(dialog).queryByText("Open logs folder")).toBeNull();
    expect(within(dialog).queryByText(/sandbox/i)).toBeNull();
    expect(within(dialog).getByText("Copy details for a bug report")).toBeTruthy();
    const row = within(dialog).getByText("Getting started").closest("[data-setting-name]")!;
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "About" })).toBeNull());
    expect(currentView(getHistory())).toMatchObject({ kind: "start" });
  });
});

describe("Notifications page", () => {
  const kinds = [
    "An agent asks for approval",
    "An agent has a question",
    "An agent finishes",
    "An agent fails",
    "An automation fails",
  ];
  const sound = "With sound";
  const away = "When I'm in another window";
  const badgeName = "Count sessions that need you on the app's icon";
  const select = (name: string) => screen.getByRole("combobox", { name });
  const badge = () => screen.getByRole("switch", { name: badgeName });
  const everything = () => screen.getByRole("switch", { name: "Notifications on this computer" });
  const send = () => screen.getByRole("button", { name: "Send" });

  async function page(supported = true, badgeSupported = true) {
    const notifications = {
      supported: async () => supported,
      focused: async () => true,
      onFocusChange: () => () => {},
      onClick: () => () => {},
      show: vi.fn(async () => {}),
      close: vi.fn(),
      setBadge: vi.fn(async (_count: number) => badgeSupported),
    };
    const view = renderApp({ desktop: readDesktop({ notifications }) });
    await act(async () => openSettings("notifications"));
    return { ...view, notifications };
  }

  const asked = () => screen.getByRole("switch", { name: "Show what is asked" });

  test("the choices and the badge show defaults and remember each choice on reload", async () => {
    const { user, unmount } = await page();
    expect(kinds.map((kind) => select(kind).textContent)).toEqual([
      sound,
      sound,
      away,
      sound,
      sound,
    ]);
    expect(screen.getByText("Also when the coordinator of a project writes")).toBeTruthy();
    expect(badge().getAttribute("aria-checked")).toBe("true");
    expect(Object.keys(localStorage).filter((key) => key.includes("notify"))).toEqual([]);
    const changed = ["Without sound", away, sound, "Off", "Off"];
    for (const [index, kind] of kinds.entries()) {
      await user.click(select(kind));
      const list = await screen.findByRole("listbox");
      expect(
        within(list)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([sound, "Without sound", away, "Off"]);
      await user.click(within(list).getByRole("option", { name: changed[index]! }));
    }
    await user.click(badge());
    expect(readSavedSetting("notify.automation")).toBe("off");
    expect(asked().getAttribute("aria-checked")).toBe("true");
    await user.click(asked());
    expect(readSavedSetting("notify.asked")).toBe(false);
    unmount();
    await page();
    expect(kinds.map((kind) => select(kind).textContent)).toEqual(changed);
    expect(badge().getAttribute("aria-checked")).toBe("false");
  });

  test("the switch at the top turns all of them off, and each keeps its choice", async () => {
    writeSavedSetting("notify.finished", "off");
    const { user } = await page();
    await user.click(everything());
    for (const kind of kinds) expect(select(kind).matches(":disabled")).toBe(true);
    expect(select(kinds[1]!).textContent).toBe(sound);
    await user.click(everything());
    expect(select(kinds[1]!).matches(":disabled")).toBe(false);
    expect(select(kinds[2]!).textContent).toBe("Off");
  });

  test("the main switch stays on when every individual kind is off", async () => {
    for (const kind of ["approval", "question", "finished", "failed", "automation"] as const)
      writeSavedSetting(`notify.${kind}`, "off");
    const { user } = await page();
    expect(everything().getAttribute("aria-checked")).toBe("true");
    await user.click(everything());
    expect(readSavedSetting("notify.on")).toBe(false);
    expect(everything().getAttribute("aria-checked")).toBe("false");
  });

  test("Tab reaches every control and Enter sends one test with focus and all kinds off", async () => {
    for (const kind of ["approval", "question", "finished", "failed", "automation"] as const)
      writeSavedSetting(`notify.${kind}`, "off");
    const { user, notifications } = await page();
    const dialog = screen.getByRole("group", { name: "Notifications" });
    for (const text of [
      "Your phone has its own setting",
      "Also for trust and secrets",
      "If nothing appears, check that your system allows notifications for Whaleshark",
    ])
      expect(within(dialog).getByText(text)).toBeTruthy();
    within(dialog).getByRole("button", { name: "Close" }).focus();
    screen.getByText("More").closest("details")!.open = true;
    for (const control of [
      everything(),
      ...kinds.map(select),
      send(),
      screen.getByText("More"),
      asked(),
      badge(),
    ]) {
      await user.tab();
      expect(document.activeElement).toBe(control);
    }
    send().focus();
    notifications.show.mockRejectedValueOnce(new Error("delivery failed"));
    await user.keyboard("{Enter}");
    expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
      key: "test",
      title: "Whaleshark",
      body: "Notifications are working",
      silent: false,
      urgency: "normal",
    });
    expect(notifications.setBadge.mock.calls).toEqual([[0]]);
    expect(screen.queryByText("delivery failed")).toBeNull();
  });

  test("a missing or unsupported bridge disables delivery independently of the badge, and an unsupported badge is hidden", async () => {
    const disabledDelivery = () => {
      expect(screen.getByText("Not available here")).toBeTruthy();
      for (const control of [...kinds.map(select), send()])
        expect(control.matches(":disabled")).toBe(true);
      expect(everything().hasAttribute("data-disabled")).toBe(true);
    };
    const missing = renderApp();
    await act(async () => openSettings("notifications"));
    expect(screen.queryByRole("switch", { name: badgeName })).toBeNull();
    disabledDelivery();
    missing.unmount();
    const unsupported = await page(false);
    await unsupported.user.click(badge());
    expect(badge().getAttribute("aria-checked")).toBe("false");
    disabledDelivery();
    unsupported.unmount();
    await page(true, false);
    expect(screen.queryByRole("switch", { name: badgeName })).toBeNull();
    expect(select(kinds[0]!).textContent).toBe(sound);
    expect(send().matches(":disabled")).toBe(false);
  });
});

test("Agent browser access saves locally and keeps its confirmed value on refusal", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const save = vi.spyOn(source, "updateSettings");
  const { user } = renderApp({ source });
  act(() => openSettings("sessions"));
  const toggle = await screen.findByRole("switch", { name: "Agent browser access" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await user.click(toggle);
  expect(save).toHaveBeenCalledExactlyOnceWith({ agentBrowserAccess: false });
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  save.mockResolvedValueOnce(failed("Could not save access."));
  await user.click(toggle);
  await screen.findByText(/Could not save access/);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

describe("session title instructions", () => {
  async function open() {
    const source = createMockSource({ projects: [], sessions: [] });
    const save = vi.spyOn(source, "updateSettings");
    const { user } = renderApp({ source });
    act(() => openSettings("sessions"));
    const group = within(await screen.findByRole("region", { name: "Titles and branch names" }));
    const field = group.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
    return { user, field, save, group, source };
  }

  test("Enter adds a line, blur saves the whole choice and whitespace clears it", async () => {
    const { user, field, save, group, source } = await open();
    expect(field.rows).toBe(4);
    expect(field.value).toBe("");
    expect(field.placeholder).toContain("German");
    expect(group.getByText(/new sessions and when you choose “Suggest a new name”/)).toBeTruthy();
    await user.type(field, "Use German.{Enter}Keep punctuation.");
    expect(save).not.toHaveBeenCalled();
    await user.tab();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      titleInstructions: "Use German.\nKeep punctuation.",
      scope: "everywhere",
    });
    await user.clear(field);
    await user.paste(" \n\t ");
    await user.tab();
    await waitFor(() => expect(field.value).toBe(""));
    expect(save).toHaveBeenLastCalledWith({ titleInstructions: "", scope: "everywhere" });
    await act(async () => void source.updateSettings({ titleInstructions: "From another app." }));
    expect(field.value).toBe("From another app.");
  });

  test("validation and a server refusal both keep the complete draft for correction", async () => {
    const { user, field, save, group } = await open();
    const limit = "🌊".repeat(500);
    await user.click(field);
    await user.paste(limit + "!");
    await user.tab();
    expect((await group.findByRole("alert")).textContent).toContain("2,000 UTF-8 bytes");
    expect(field.value).toBe(limit + "!");
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValueOnce(failed("Settings are busy."));
    await user.clear(field);
    await user.paste(limit);
    await user.tab();
    expect((await group.findByRole("alert")).textContent).toContain("Settings are busy.");
    expect(field.value).toBe(limit);
    await user.click(field);
    await user.tab();
    await waitFor(() => expect(group.queryByRole("alert")).toBeNull());
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("Commits and PRs page", () => {
  async function page(settings = {}) {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { ...sampleSettings, ...settings },
    });
    const save = vi.spyOn(source, "updateSettings");
    const { user } = renderApp({ source });
    act(() => openSettings("commits"));
    const commits = within(await screen.findByRole("group", { name: "Commits and PRs" }));
    const style = () => commits.getByRole("combobox", { name: "Style" });
    const choose = async (name: string) => {
      await user.click(style());
      await user.click(await screen.findByRole("option", { name }));
      await waitFor(() => expect(style().textContent).toBe(name));
    };
    const rules = () => commits.queryByRole<HTMLTextAreaElement>("textbox", { name: "Your rules" });
    return { user, save, commits, choose, rules };
  }
  const everywhere = { scope: "everywhere" };

  test("each choice says what it does, and the rules come and go with theirs and keep their text", async () => {
    const { user, save, commits, choose, rules } = await page();
    expect(commits.getByText("You can still change each text before it is used.")).toBeTruthy();
    expect(commits.getByText("Written like the earlier commits")).toBeTruthy();
    await choose("Conventional Commits");
    expect(save).toHaveBeenLastCalledWith({ gitTextStyle: "conventional", ...everywhere });
    expect(commits.getByText(/like feat: add search/)).toBeTruthy();
    expect(rules()).toBeNull();
    await choose("Your rules");
    expect(commits.getByText(/until you write a rule below/)).toBeTruthy();
    const text = "Start every title with TEA:\n\tIn English.";
    await user.click(rules()!);
    await user.paste(text);
    await user.tab();
    expect(save).toHaveBeenLastCalledWith({ gitTextRules: text, ...everywhere });
    expect(await commits.findByText("Written the way your rules say")).toBeTruthy();
    await choose("Like this repository");
    expect(rules()).toBeNull();
    await choose("Your rules");
    expect(rules()!.value).toBe(text);
  });

  test("rules that are too long are counted in bytes and stay in the field with the reason", async () => {
    const { user, save, commits, rules } = await page({ gitTextStyle: "custom" });
    const long = "é".repeat(1001);
    await user.click(rules()!);
    await user.paste(long);
    await user.tab();
    expect((await commits.findByRole("alert")).textContent).toContain("at most 2,000 UTF-8 bytes");
    expect(rules()!.value).toBe(long);
    expect(save).not.toHaveBeenCalled();
    await user.clear(rules()!);
    await user.paste(long.slice(1));
    await user.tab();
    expect(save).toHaveBeenLastCalledWith({ gitTextRules: long.slice(1), ...everywhere });
    expect(commits.queryByRole("alert")).toBeNull();
  });

  test("the template and the credit are switches, on and off at first", async () => {
    const { user, save, commits } = await page();
    for (const [name, id, first] of [
      ["Use the repository's template", "pullRequestTemplate", true],
      ["Leave out agent credit", "dropAgentCredit", false],
    ] as const) {
      const control = commits.getByRole("switch", { name });
      expect(control.getAttribute("aria-checked")).toBe(String(first));
      await user.click(control);
      expect(save).toHaveBeenLastCalledWith({ [id]: !first, ...everywhere });
    }
  });

  test.each([
    ["commit message", 3],
    ["pull request", 4],
    ["conventional", 1],
    ["template", 1],
    ["ticket", 2],
    ["co-author", 1],
    ["attribution", 1],
  ])("the search finds it by %s", (query, rows) => {
    expect(findSettings(query, undefined).filter((item) => item.page === "commits")).toHaveLength(
      rows,
    );
  });
});

describe("Applies to, with two connections", () => {
  type Settings = Record<string, unknown>;
  const { onlyHere: _onlyHere, ...older } = sampleSettings;
  const base = { ...older, defaultPermissionMode: "ask", branchPrefix: "ws/" };

  const entities = (seq: number, name: string, settings: Settings): Entity[] => [
    { kind: "machine", id: "m", seq, data: { name } },
    { kind: "settings", id: settingsEntityId, seq, data: settings } as unknown as Entity,
  ];

  async function start({
    third = false,
    desk = {} as Settings,
    harbor = {} as Settings | null,
    features = [] as string[],
    deskFeatures = [] as string[],
    name = "desk",
  } = {}) {
    const local = localSummary(connectedState(1, undefined, deskFeatures), { name });
    const state = connectedState(1, "1", features, forgeId);
    const remote = sshSummary(forgeId, "harbor", undefined, { state });
    const away = { state: "connecting", ...onLocal, machine: anvilId } as const;
    const anvil = sshSummary(anvilId, "anvil", undefined, { state: away });
    const machines = fakeMachines(
      third ? [local, remote, anvil] : harbor ? [local, remote] : [local],
    );
    const a = fakeServer(local.state, true);
    const b = fakeServer(state, true);
    const c = fakeServer(away, true);
    machines.part.server = (id) =>
      id === anvilId ? c.server : id === "local" ? a.server : b.server;
    const desktop = { machines: machines.part, server: a.server };
    const workspace = createWorkspace(desktop);
    const { user } = renderApp({ workspace, desktop });
    const live = harbor ? [a, b] : [a];
    await waitFor(() => {
      for (const fake of live) expect(fake.waiting()).toContain("directory.subscribe");
    });
    await act(async () => {
      const directory = { epoch: "e", seq: 1, reset: true };
      a.subscribed(1, { ...directory, entities: entities(1, name, { ...base, ...desk }) });
      if (harbor)
        b.subscribed(1, { ...directory, entities: entities(1, "harbor", { ...base, ...harbor }) });
    });
    await waitFor(() =>
      expect(
        workspace.source.getState()?.machines.filter((row) => ready(row.connection)),
      ).toHaveLength(live.length),
    );
    const lose = () =>
      act(async () => b.setState({ state: "connecting", ...onLocal, machine: forgeId }));
    return { user, a, b, c, lose, source: workspace.source };
  }

  type User = Awaited<ReturnType<typeof start>>["user"];
  type Fake = ReturnType<typeof fakeServer>;

  const updates = (fake: Fake) =>
    fake.requests.filter((request) => request.method === "settings.update").map((r) => r.params);

  async function page(name: SettingsPage, title: string) {
    act(() => openSettings(name));
    return within(await screen.findByRole("group", { name: title }));
  }

  const scopes = () => screen.getAllByRole("combobox", { name: "Applies to" });

  async function choose(user: User, name: string) {
    await user.click(scopes()[0]!);
    await user.click(await screen.findByRole("option", { name }));
  }

  const mode = () => screen.getByRole("combobox", { name: "Permissions" });
  const limit = () => screen.getByRole("switch", { name: "Continue when the limit resets" });

  async function chooseMode(user: User, name: string) {
    await user.click(mode());
    await user.click(await screen.findByRole("option", { name }));
  }

  test("search skips the send choice when the server cannot share settings", async () => {
    const { user } = await start();
    await page("sessions", "Sessions");
    await user.click(screen.getByRole("searchbox"));
    await user.paste("Wait for the end");
    expect(screen.getByText("No matching settings")).toBeTruthy();
  });

  test("the send choice says it applies to all computers when one is selected", async () => {
    const { user } = await start({ features: [savedSettingsFeature] });
    await page("sessions", "Sessions");
    await choose(user, "harbor");
    expect(screen.getByText("Applies to all computers")).toBeTruthy();
  });

  const power = "Keep awake while an agent works";
  const copy = (value: string) =>
    screen.getByRole("button", { name: `Use this on all connected computers · ${value}` });

  test.each([true, false])(
    "compare Power without a hub, copy %s once and change one computer afterwards",
    async (value) => {
      const { user, a, b, c } = await start({
        desk: { keepAwake: true },
        harbor: { keepAwake: false },
        third: true,
      });
      await page("sessions", "Sessions");
      const row = screen.getByRole("button", { name: `${power} · Values differ` });
      row.focus();
      await user.keyboard("{Enter}");
      const panel = within(screen.getByRole("dialog", { name: power }));
      expect(panel.getByText("desk")).toBeTruthy();
      expect(panel.getByText("harbor")).toBeTruthy();
      expect(panel.getByText(/anvil · Not connected/)).toBeTruthy();
      expect([updates(a), updates(b), updates(c)]).toEqual([[], [], []]);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(row));
      await user.keyboard(" ");
      const label = value ? "On" : "Off";
      copy(label).focus();
      await user.keyboard("{Enter}");
      const target = value ? b : a;
      expect(updates(target)).toEqual([{ keepAwake: value }]);
      expect([updates(value ? a : b), updates(c)]).toEqual([[], []]);
      expect(copy(label).hasAttribute("disabled")).toBe(true);
      await act(async () => {
        target.changed(
          1,
          "e",
          1,
          2,
          entities(2, value ? "harbor" : "desk", { ...base, keepAwake: value }),
        );
        target.replyTo("settings.update", result({}));
      });
      await waitFor(() => expect(row.textContent).toBe(label));
      expect(screen.queryByRole("button", { name: /Use this on all/ })).toBeNull();
      await act(async () => c.setState(connectedState(2, "1", [], anvilId)));
      await waitFor(() => expect(c.waiting()).toContain("directory.subscribe"));
      await act(async () =>
        c.subscribed(2, {
          epoch: "e",
          seq: 1,
          reset: true,
          entities: entities(1, "anvil", { ...base, keepAwake: !value }),
        }),
      );
      await waitFor(() => expect(row.textContent).toBe("Values differ"));
      await user.keyboard("{Escape}");
      await choose(user, "harbor");
      await user.click(screen.getByRole("switch", { name: power }));
      expect([updates(a), updates(b), updates(c)]).toEqual([[], [{ keepAwake: !value }], []]);
    },
  );

  test("Power distinguishes a refusal from a missing reply and shows older servers", async () => {
    const { user, a, b } = await start({ desk: { keepAwake: true }, harbor: { keepAwake: false } });
    await page("sessions", "Sessions");
    await user.click(screen.getByRole("button", { name: `${power} · Values differ` }));
    await user.click(copy("On"));
    await act(async () =>
      b.replyTo("settings.update", { outcome: "error", code: "failed", message: "Busy." }),
    );
    expect(await screen.findByText(/harbor · Refused · Busy/)).toBeTruthy();
    await user.click(copy("On"));
    await act(async () =>
      b.replyTo("settings.update", { outcome: "failure", reason: "connection_lost" }),
    );
    expect(await screen.findByText(/harbor · Save unconfirmed/)).toBeTruthy();
    await act(async () =>
      a.changed(1, "e", 1, 2, entities(2, "desk", { ...base, keepAwake: undefined })),
    );
    expect(await screen.findByText(/desk · Server too old/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Use this on all/ })).toBeNull();
  });

  test("a change for all goes once to each server, the row saves until all answered, and a server that drops is named", async () => {
    const { user, a, b } = await start();
    await page("sessions", "Sessions");
    expect(screen.queryByText("Messages while the agent works")).toBeNull();
    expect(scopes()[0]!.textContent).toBe("All connections");
    await chooseMode(user, "Auto");
    expect([updates(a), updates(b)]).toEqual([
      [{ defaultPermissionMode: "auto" }],
      [{ defaultPermissionMode: "auto" }],
    ]);
    await act(async () => a.replyTo("settings.update", result({})));
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(mode().hasAttribute("disabled")).toBe(true);
    await act(async () => b.replyTo("settings.update", result({})));
    await waitFor(() => expect(mode().hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText("Saving…")).toBeNull();
    await user.click(limit());
    await act(async () => {
      a.replyTo("settings.update", result({}));
      b.replyTo("settings.update", { outcome: "failure", reason: "connection_lost" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not confirm the change. Check the setting on harbor before trying again.",
    );
  });

  test("what belongs to one connection waits for a choice of one, and the choice stays across pages and sends to no other", async () => {
    const { user, a, b } = await start();
    const worktrees = await page("worktrees", "Worktrees");
    const button = (name: string) => worktrees.getByRole<HTMLButtonElement>("button", { name });
    expect(worktrees.getAllByText(/Choose one connection to change this\./)).toHaveLength(2);
    expect([button("Change…").disabled, button("Look at them…").disabled]).toEqual([true, true]);
    await choose(user, "harbor");
    await waitFor(() => expect(scopes()[0]).toBe(document.activeElement));
    await waitFor(() => expect(button("Change…").disabled).toBe(false));
    expect(button("Look at them…").disabled).toBe(false);
    await page("sessions", "Sessions");
    expect(scopes()[0]!.textContent).toBe("harbor");
    await user.click(limit());
    expect([updates(a), updates(b)]).toEqual([[], [{ continueAfterLimit: true }]]);
    await page("agent-tools", "Agent tools");
    expect(scopes()[0]!.textContent).toBe("harbor");
  });

  test("values that differ show as mixed with each value named", async () => {
    const { user, a, b } = await start({
      desk: { continueAfterLimit: true },
      harbor: { defaultPermissionMode: "auto", worktreeIdleDays: 30, branchPrefix: "" },
    });
    await page("sessions", "Sessions");
    expect(mode().textContent).toBe("Mixed");
    expect(screen.getByText("desk: Ask for everything · harbor: Auto")).toBeTruthy();
    const mixed = screen.getByRole("checkbox", { name: "Continue when the limit resets" });
    expect(mixed.getAttribute("aria-checked")).toBe("mixed");
    await user.click(mixed);
    expect([updates(a), updates(b)]).toEqual([
      [{ continueAfterLimit: true }],
      [{ continueAfterLimit: true }],
    ]);

    const worktrees = await page("worktrees", "Worktrees");
    const field = (name: string) => worktrees.getByRole<HTMLInputElement>("textbox", { name });
    const days = field("Suggest worktrees not used for");
    expect([days.value, days.placeholder]).toEqual(["", "Mixed"]);
    expect(worktrees.getByText("desk: ws/ · harbor: No word")).toBeTruthy();
    const prefix = field("Fixed word");
    await user.type(prefix, "x");
    await user.clear(prefix);
    await user.tab();
    expect(updates(a)).toHaveLength(1);
    await user.type(days, "21");
    await user.tab();
    expect([updates(a).at(-1), updates(b).at(-1)]).toEqual([
      { worktreeIdleDays: 21 },
      { worktreeIdleDays: 21 },
    ]);
  });

  test("a connection that is away keeps its settings, which the page says once", async () => {
    const { user, a, b, lose } = await start();
    await lose();
    await page("sessions", "Sessions");
    expect(screen.getAllByText(/not connected/).map((line) => line.textContent)).toEqual([
      "harbor is not connected and keeps its settings. What your computers share follows at the next connection.",
    ]);
    await user.click(limit());
    expect([updates(a), updates(b)]).toEqual([[{ continueAfterLimit: true }], []]);
  });

  test("the line about several that are away begins with a capital letter", async () => {
    const { a, lose } = await start({ name: "This computer" });
    await lose();
    act(() => a.setState({ state: "connecting", ...onLocal }));
    await page("sessions", "Sessions");
    expect(await screen.findByText(/^This computer and harbor are not connected/)).toBeTruthy();
  });

  test("title instructions are hidden on an older computer and skipped on a shared write", async () => {
    const { user, a, b } = await start({
      features: [sessionTitleInstructionsFeature],
      harbor: { titleInstructions: undefined, onlyHere: [] },
    });
    const sessions = await page("sessions", "Sessions");
    const field = () =>
      sessions.queryByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
    expect(field()!.value).toBe("");
    await user.type(field()!, "Uppercase");
    await user.tab();
    await waitFor(() =>
      expect([updates(a), updates(b)]).toEqual([
        [],
        [{ titleInstructions: "Uppercase", scope: "everywhere" }],
      ]),
    );
    await act(async () => b.replyTo("settings.update", result({})));
    await choose(user, "desk");
    expect(field()).toBeNull();
    await user.click(screen.getByRole("searchbox"));
    await user.paste("session title instructions");
    expect(screen.getByText("No matching settings")).toBeTruthy();
  });

  test("different title instructions show both choices and a refused draft stays on its computer", async () => {
    const features = [sessionTitleInstructionsFeature];
    const { user, a, b } = await start({
      desk: { titleInstructions: "Use German.", onlyHere: [] },
      harbor: { titleInstructions: "Use uppercase.", onlyHere: [] },
      deskFeatures: features,
      features,
    });
    const sessions = await page("sessions", "Sessions");
    const field = () =>
      sessions.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
    expect(field().placeholder).toBe("Mixed");
    expect(sessions.getByText(/desk: Use German.*harbor: Use uppercase/)).toBeTruthy();
    await choose(user, "desk");
    expect(field().value).toBe("Use German.");
    await user.clear(field());
    await user.paste("Just one word");
    await user.tab();
    await waitFor(() =>
      expect(updates(a)).toEqual([{ titleInstructions: "Just one word", scope: "here" }]),
    );
    await act(async () =>
      a.replyTo("settings.update", { outcome: "failure", reason: "connection_lost" }),
    );
    expect(await sessions.findByRole("alert")).toBeTruthy();
    expect(field().value).toBe("Just one word");
    await choose(user, "harbor");
    expect(field().value).toBe("Use uppercase.");
    expect(sessions.queryByRole("alert")).toBeNull();
    expect(updates(b)).toEqual([]);
  });

  test("a partial refusal keeps the shared title draft and identifies the computer", async () => {
    const features = [sessionTitleInstructionsFeature];
    const { user, a, b } = await start({
      desk: { titleInstructions: "Use German.", onlyHere: [] },
      harbor: { titleInstructions: "Use uppercase.", onlyHere: [] },
      deskFeatures: features,
      features,
    });
    const sessions = await page("sessions", "Sessions");
    const field = sessions.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Title instructions",
    });
    const titleInstructions = "Use French.\nKeep names.";
    await user.click(field);
    await user.paste(titleInstructions);
    await user.tab();
    const shared = [{ titleInstructions, scope: "everywhere" }];
    await waitFor(() => expect([updates(a), updates(b)]).toEqual([shared, shared]));
    await act(async () => {
      a.replyTo("settings.update", result({}));
      b.replyTo("settings.update", { outcome: "error", code: "failed", message: "Busy." });
    });
    expect((await sessions.findByRole("alert")).textContent).toContain("harbor did not change");
    expect(field.value).toBe(titleInstructions);
  });

  test("a clear can be retried on blur after only one computer accepted it", async () => {
    const features = [sessionTitleInstructionsFeature];
    const saved = { titleInstructions: "Use German.", onlyHere: [] };
    const { user, a, b } = await start({
      desk: saved,
      harbor: saved,
      deskFeatures: features,
      features,
    });
    const sessions = await page("sessions", "Sessions");
    const field = sessions.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Title instructions",
    });
    await user.clear(field);
    await user.tab();
    const clear = { titleInstructions: "", scope: "everywhere" };
    await waitFor(() => expect([updates(a), updates(b)]).toEqual([[clear], [clear]]));
    await act(async () => {
      a.replyTo("settings.update", result({}));
      a.changed(1, "e", 1, 2, entities(2, "desk", { ...base, ...saved, titleInstructions: "" }));
      b.replyTo("settings.update", { outcome: "error", code: "failed", message: "Busy." });
    });
    expect((await sessions.findByRole("alert")).textContent).toContain("harbor did not change");
    expect(sessions.getByText(/desk: No instructions.*harbor: Use German/)).toBeTruthy();
    expect(field.value).toBe("");
    expect(field.placeholder).not.toBe("Mixed");
    expect(updates(b)).toEqual([]);
    await user.click(field);
    await user.tab();
    await waitFor(() => expect(updates(b)).toEqual([clear]));
    await act(async () => {
      a.replyTo("settings.update", result({}));
      b.replyTo("settings.update", result({}));
      b.changed(1, "e", 1, 2, entities(2, "harbor", { ...base, ...saved, titleInstructions: "" }));
    });
    expect(sessions.queryByRole("alert")).toBeNull();
    expect(field.placeholder).toContain("German");
  });

  test("only the chosen remote computer offers archiving after merge", async () => {
    const { user, a, b } = await start({ features: [archiveAfterMergeFeature] });
    await page("sessions", "Sessions");
    const name = "Archive a session after its pull request was merged";
    await choose(user, "desk");
    expect(screen.queryByText(name)).toBeNull();
    await choose(user, "harbor");
    await user.click(screen.getByRole("combobox", { name }));
    await user.click(await screen.findByRole("option", { name: "After a day" }));
    expect([updates(a), updates(b)]).toEqual([[], [{ archiveAfterMerge: "day" }]]);
  });

  test("automatic updates are off initially and each switch changes just its computer", async () => {
    const { user, a, b } = await start({
      features: [gitAutoPullFeature],
      deskFeatures: [gitAutoPullFeature],
      harbor: { gitAutoPull: true },
    });
    const commits = await page("commits", "Commits and PRs");
    const keep = "Keep the default branch up to date on ";
    const desk = commits.getByRole("switch", { name: keep + "desk" });
    expect(desk.getAttribute("aria-checked")).toBe("false");
    expect(
      commits.getByRole("switch", { name: keep + "harbor" }).getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(desk);
    expect([updates(a), updates(b)]).toEqual([[{ gitAutoPull: true }], []]);
  });

  test("a computer without the choices for commits and pull requests gets none, and one that is alone says so", async () => {
    const old = {
      gitTextStyle: undefined,
      gitTextRules: undefined,
      pullRequestTemplate: undefined,
      dropAgentCredit: undefined,
    };
    const { user, a, b } = await start({ harbor: old });
    const commits = await page("commits", "Commits and PRs");
    expect(commits.queryByText(/Keep the default branch/)).toBeNull();
    expect(commits.getAllByText(/The server on harbor is too old for this setting/)).toHaveLength(
      3,
    );
    await user.click(commits.getByRole("switch", { name: "Leave out agent credit" }));
    expect([updates(a), updates(b)]).toEqual([[{ dropAgentCredit: true }], []]);
    await choose(user, "harbor");
    expect(
      commits.getByText(
        "Update the server on harbor to choose how commits and pull requests are written.",
      ),
    ).toBeTruthy();
    expect(commits.queryByRole("switch")).toBeNull();
    expect(commits.queryByRole("combobox", { name: "Style" })).toBeNull();
  });

  test("a shared setting changes everywhere, but not where a connection has its own", async () => {
    const { user, a, b } = await start({
      desk: { onlyHere: [] },
      harbor: { onlyHere: ["branchPrefix"], branchPrefix: "feat/" },
    });
    const worktrees = await page("worktrees", "Worktrees");
    const prefix = worktrees.getByRole<HTMLInputElement>("textbox", { name: "Fixed word" });
    expect(prefix.value).toBe("ws/");
    expect(worktrees.getByText("Only on harbor: feat/")).toBeTruthy();
    await user.type(prefix, "x/");
    await user.tab();
    expect([updates(a), updates(b)]).toEqual([
      [{ branchPrefix: "ws/x/", scope: "everywhere" }],
      [],
    ]);
    await page("sessions", "Sessions");
    await user.click(limit());
    expect(updates(b)).toEqual([{ continueAfterLimit: true, scope: "everywhere" }]);
    await chooseMode(user, "Auto");
    expect(updates(b).at(-1)).toEqual({ defaultPermissionMode: "auto" });
  });

  test("a shared setting changed for one connection is only its own, with a way back", async () => {
    const { user, a, b } = await start({
      desk: { onlyHere: [] },
      harbor: { onlyHere: ["snoozeUntilLimit"], snoozeUntilLimit: true },
    });
    await page("sessions", "Sessions");
    await choose(user, "harbor");
    await user.click(limit());
    expect([updates(a), updates(b)]).toEqual([[], [{ continueAfterLimit: true, scope: "here" }]]);
    expect(screen.getAllByText("Only on this computer")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Use the shared value" }));
    expect(b.requests.filter(({ method }) => method === "settings.follow")).toMatchObject([
      { params: { names: ["snoozeUntilLimit"] } },
    ]);
  });

  test("where each connection has its own, all of them cannot change at once", async () => {
    const { a, b } = await start({
      desk: { onlyHere: ["continueAfterLimit"] },
      harbor: { onlyHere: ["continueAfterLimit"], continueAfterLimit: true },
    });
    await page("sessions", "Sessions");
    expect(screen.getByText("Only on desk: Off")).toBeTruthy();
    expect(screen.getByText("Only on harbor: On")).toBeTruthy();
    expect(screen.getByText(/Each computer has its own/)).toBeTruthy();
    expect([updates(a), updates(b)]).toEqual([[], []]);
  });

  test("one connection has no choice of connections", async () => {
    const { user, a } = await start({ harbor: null });
    await page("sessions", "Sessions");
    expect(screen.queryByRole("combobox", { name: "Applies to" })).toBeNull();
    await user.click(limit());
    expect(updates(a)).toEqual([{ continueAfterLimit: true }]);
  });

  test("Projects lists the chosen connection's projects, or all with their connections", async () => {
    const { user, a, b } = await start();
    const project = (fake: Fake, name: string, id = "p1", seq = 2) =>
      act(async () =>
        fake.changed(1, "e", seq - 1, seq, [
          { kind: "project", id, seq, data: { name, path: "/work/" + name } },
        ]),
      );
    await project(a, "reef");
    await project(b, "cove");
    await page("projects", "Folders");
    const listed = () =>
      Array.from(document.querySelectorAll("[data-project-id]"), (row) =>
        row.getAttribute("data-project-id"),
      );
    await waitFor(() => expect(listed()).toEqual([forgeId + "/p1", "local/p1"]));
    const entry = (name: RegExp) => screen.getByRole("button", { name });
    expect(entry(/^cove/).textContent).toBe("coveharbor");
    expect(entry(/^reef/).textContent).toBe("reefdesk");
    await choose(user, "desk");
    await waitFor(() => expect(listed()).toEqual(["local/p1"]));
  });
});

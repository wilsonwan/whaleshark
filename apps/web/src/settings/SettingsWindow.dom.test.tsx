import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { currentView, getHistory } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { setAppearance } from "../theme/appearance";
import { asksFirst } from "./confirmations";
import { revealSetting, settingNameMark } from "./reveal";
import { findSettings, settingsItems } from "./search";

const root = document.documentElement;
type User = ReturnType<typeof renderApp>["user"];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function openFromPalette(user: User, query: string) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
  await user.keyboard(`${query}{Enter}`);
}

function pageButton(name: string) {
  const pages = screen.getByRole("navigation", { name: "Settings pages" });
  return within(pages).getByRole("button", { name });
}

const found = (page: HTMLElement, name: string) =>
  page.querySelector(`[data-setting-name="${name}"]`)?.hasAttribute("data-found");

describe("settings window", () => {
  test("the side list shows the pages under App, Voice, Workspace and Agents, then About alone", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const pages = await screen.findByRole("navigation", { name: "Settings pages" });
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
      "Dictation",
      "Word list",
      "Read aloud",
      "Voice conversation",
      "Projects",
      "Worktrees",
      "Connections",
      "Agents",
      "Sessions",
      "MCP servers",
      "Agent tools",
      "About",
    ]);
    for (const button of buttons)
      expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("the Settings button and Ctrl+, open it on General, the page list switches pages, and Escape or Close closes it", async () => {
    const { user } = renderApp();
    const settings = screen.getByRole("button", { name: "Settings" });
    await user.click(settings);
    const dialog = await screen.findByRole("dialog", { name: "General" });
    expect(within(dialog).getByRole("heading", { name: "General" })).toBeTruthy();
    expect(pageButton("General").getAttribute("aria-current")).toBe("page");
    await user.click(pageButton("Keyboard shortcuts"));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(pageButton("General").getAttribute("aria-current")).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(settings);
    await user.keyboard("{Control>},{/Control}");
    const again = await screen.findByRole("dialog", { name: "General" });
    await user.click(within(again).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("searching filters the pages, Enter opens the first match on its row, and Escape clears the search", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const pages = await screen.findByRole("navigation", { name: "Settings pages" });
    const search = within(pages).getByRole("searchbox", { name: "Search settings" });
    for (const [query, title] of [
      ["cleanup", "Worktrees"],
      ["version", "About"],
      ["permission mode", "Sessions"],
      ["trust", "Projects"],
      ["port forwarding", "Connections"],
      ["group sessions", "General"],
      ["microphone", "Dictation"],
    ]) {
      await user.clear(search);
      await user.type(search, query!);
      expect(
        within(pages)
          .getAllByRole("button")
          .filter((button) => !button.closest('[aria-label^="Settings on "]'))
          .map((page) => page.textContent),
      ).toEqual([title]);
    }
    await user.clear(search);
    await user.type(search, "branch prefix{Enter}");
    const page = await screen.findByRole("dialog", { name: "Worktrees" });
    await waitFor(() => expect(found(page, "Branch name prefix")).toBe(true));
    await user.clear(search);
    await user.type(search, "zzz");
    expect(screen.getByText("No matching settings")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(pageButton("Connections")).toBeTruthy();
  });

  test("palette commands open their pages", async () => {
    const { user } = renderApp();
    for (const [command, title] of [
      ["keyboard shortcuts", "Keyboard shortcuts"],
      ["open worktree settings", "Worktrees"],
      ["open about", "About"],
      ["open word list", "Word list"],
      ["dictation settings", "Dictation"],
    ] as const) {
      await openFromPalette(user, command);
      const dialog = await screen.findByRole("dialog", { name: title });
      expect(pageButton(title).getAttribute("aria-current")).toBe("page");
      if (title === "Word list")
        expect(await screen.findByText("Personal (12 of 500)")).toBeTruthy();
      if (title === "Dictation")
        expect(within(dialog).getByRole("radiogroup", { name: "Model" })).toBeTruthy();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  test("the command menu finds a single setting and opens its page on that row, focused", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    await user.keyboard("{Control>}k{/Control}");
    const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await user.type(palette.getByRole("combobox"), "terminal running");
    const settings = palette.getByRole("group", { name: "Settings" });
    const name = "Ask before closing a terminal that is running something";
    await user.click(within(settings).getByRole("option", { name: new RegExp(name) }));
    const page = await screen.findByRole("dialog", { name: "General" });
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    await waitFor(() => expect(found(page, name)).toBe(true));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(page).getByRole("switch", { name })),
    );
  });

  test("a setting revealed later leaves the focus with someone who started typing elsewhere", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout"] });
    const container = document.createElement("div");
    const elsewhere = document.createElement("input");
    document.body.append(container, elsewhere);
    const stop = revealSetting(() => container, "Theme");
    elsewhere.focus();
    const row = document.createElement("div");
    row.setAttribute(settingNameMark, "Theme");
    row.append(document.createElement("button"));
    container.append(row);
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(elsewhere);
    stop();
    container.remove();
    elsewhere.remove();
  });

  test("each searchable setting has a unique name, and a search needs every word", () => {
    const names = settingsItems.map((item) => `${item.page}/${item.name}`);
    expect(new Set(names).size).toBe(names.length);
    expect(findSettings("port windows").map((item) => item.name)).toEqual([
      "Allow port forwarding from Windows",
    ]);
    expect(findSettings("automation fail").map((item) => `${item.page}/${item.name}`)).toEqual([
      "notifications/Automation failed",
    ]);
    expect(findSettings("   ")).toEqual([]);
  });
});

describe("General page", () => {
  test("holds Appearance, Sidebar and Confirmations, and confirmations are kept in this browser", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "General" });
    const titles = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual(["Appearance", "Sidebar", "Confirmations"]);
    expect(within(dialog).queryByText(/kept on this machine/)).toBeNull();
    const sidebar = within(dialog).getByRole("region", { name: "Sidebar" });
    expect(within(sidebar).getByRole("combobox", { name: "Group sessions by" })).toBeTruthy();
    const icon = within(sidebar).getByRole("group", { name: "Icon in session lists" });
    const pressed = () =>
      within(icon)
        .getAllByRole("button", { pressed: true })
        .map((choice) => choice.textContent);
    expect(pressed()).toEqual(["Project"]);
    await user.click(within(icon).getByRole("button", { name: "Agent" }));
    expect(pressed()).toEqual(["Agent"]);
    const group = within(dialog).getByRole("region", { name: "Confirmations" });
    expect(
      within(group)
        .getAllByRole("switch")
        .map((control) => control.getAttribute("aria-checked")),
    ).toEqual(["true", "true", "true", "true"]);
    const terminal = within(group).getByRole("switch", {
      name: "Ask before closing a terminal that is running something",
    });
    await user.click(terminal);
    expect(terminal.getAttribute("aria-checked")).toBe("false");
    expect(asksFirst("closeTerminal")).toBe(false);
    expect(asksFirst("archive")).toBe(true);
    await user.click(terminal);
    expect(asksFirst("closeTerminal")).toBe(true);
  });

  test("Appearance sets the colour mode, font, scale and text sizes on the document root", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "General" });
    const mode = within(dialog).getByRole("group", { name: "Colour mode" });
    const pressed = (name: string) =>
      within(mode).getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("System")).toBe("true");
    await user.click(within(mode).getByRole("button", { name: "Dark" }));
    expect(root.dataset.mode).toBe("dark");
    await user.click(within(mode).getByRole("button", { name: "Light" }));
    expect(root.dataset.mode).toBe("light");
    act(() => setAppearance({ mode: "dark" }));
    expect(pressed("Dark")).toBe("true");
    expect(pressed("Light")).toBe("false");
    const scale = within(dialog).getByRole("combobox", { name: "UI scale" });
    expect(scale.textContent).toContain("Default (100%)");
    await user.click(scale);
    for (const label of ["Compact (92%)", "Default (100%)", "Comfortable (108%)"])
      expect(await screen.findByRole("option", { name: label })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "Compact (92%)" }));
    const choose = async (name: string, option: string) => {
      await user.click(within(dialog).getByRole("combobox", { name }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await choose("Font", "Inter and JetBrains Mono");
    await choose("Message text", "Large (112%)");
    await choose("Code size", "Small (90%)");
    await choose("Code font", "JetBrains Mono");
    const { scale: size, font, messageSize, codeSize, codeFont } = root.dataset;
    expect({ size, font, messageSize, codeSize, codeFont }).toEqual({
      size: "compact",
      font: "inter",
      messageSize: "large",
      codeSize: "small",
      codeFont: "jetbrains-mono",
    });
  });
});

describe("Keyboard shortcuts page", () => {
  test("the search keeps the commands whose title or keys match", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    act(() => openSettings("shortcuts"));
    const dialog = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
    const group = dialog.getByRole("region", { name: "Keyboard shortcuts" });
    const rows = () => group.querySelectorAll("kbd").length;
    const all = rows();
    expect(all).toBeGreaterThan(3);
    expect(within(group).getByText("Ctrl+K")).toBeTruthy();
    const search = dialog.getByRole("searchbox", { name: "Search shortcuts" });
    await user.type(search, "palette");
    expect(rows()).toBe(1);
    expect(within(group).getByText("Command palette")).toBeTruthy();
    await user.clear(search);
    await user.type(search, "ctrl+,");
    expect(rows()).toBeGreaterThan(0);
    expect(rows()).toBeLessThan(all);
    await user.clear(search);
    await user.type(search, "no such shortcut");
    expect(rows()).toBe(0);
    expect(dialog.getByRole("status").textContent).toBe("No shortcut matches.");
  });
});

describe("About page", () => {
  test("on the desktop it names the app, explains the sandbox, opens the logs folder and copies details", async () => {
    const open = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("No such folder");
    const { user } = renderApp({
      source: createMockSource({ projects: [], sessions: [] }),
      desktop: { app: { version: "1.2.3" }, sandboxOff: true, logs: { open } },
    });
    act(() => openSettings("general"));
    const general = within(await screen.findByRole("dialog", { name: "General" }));
    await user.type(general.getByRole("searchbox", { name: "Search settings" }), "logs");
    const listed = within(general.getByRole("list", { name: "Settings on About" }));
    await user.click(listed.getByRole("button", { name: "Open logs folder" }));
    const about = await screen.findByRole("dialog", { name: "About" });
    await waitFor(() => expect(found(about, "Open logs folder")).toBe(true));
    const dialog = within(about);
    expect(
      dialog.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(["Whaleshark", "Updates", "Help"]);
    expect(dialog.getByText("App version")).toBeTruthy();
    expect(dialog.getByText(/sandbox/i).textContent).toBe(
      "Chromium’s sandbox is off because this system blocks user namespaces.",
    );
    const row = within(about.querySelector<HTMLElement>('[data-setting-name="Open logs folder"]')!);
    await user.click(row.getByRole("button", { name: "Open" }));
    expect(open).toHaveBeenCalledOnce();
    expect(dialog.queryByRole("alert")).toBeNull();
    await user.click(row.getByRole("button", { name: "Open" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("No such folder");
    await user.click(dialog.getByRole("button", { name: "Copy" }));
    expect(await dialog.findByText("Copied")).toBeTruthy();
    const text = await navigator.clipboard.readText();
    expect(text.split("\n").slice(0, 1)).toEqual(["App: 1.2.3"]);
    expect(text).toContain("System: ");
    expect(text).toContain("Connections: 1\n- connection 1: sample data");
  });

  test("in a plain browser it has Updates and Help without the logs folder, and opens Getting started", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    act(() => openSettings("about"));
    const dialog = await screen.findByRole("dialog", { name: "About" });
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["Updates", "Help"]);
    expect(within(dialog).queryByText("Open logs folder")).toBeNull();
    expect(within(dialog).queryByText(/sandbox/i)).toBeNull();
    expect(within(dialog).getByText("Copy details for a bug report")).toBeTruthy();
    const row = within(dialog).getByText("Getting started").closest("[data-setting-name]")!;
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "About" })).toBeNull());
    expect(currentView(getHistory())).toMatchObject({ kind: "start" });
  });
});

describe("Notifications page", () => {
  const key = "whaleshark.notifications";
  const kinds = ["Approval", "Question", "Finished", "Failed"];
  const sound = "Alert with sound";
  const away = "Alert when the window is not focused";
  const badgeName = "Count sessions that need you on the app's icon";
  const select = (name: string) => screen.getByRole("combobox", { name });
  const badge = () => screen.getByRole("switch", { name: badgeName });
  const automation = () => screen.getByRole("switch", { name: "Automation failed" });
  const send = () => screen.getByRole("button", { name: "Send a test notification" });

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

  test("the selectors, Automation failed and the badge show defaults and remember each choice on reload", async () => {
    const { user, unmount } = await page();
    expect(kinds.map((kind) => select(kind).textContent)).toEqual([sound, sound, away, sound]);
    expect(badge().getAttribute("aria-checked")).toBe("true");
    expect(automation().getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem(key)).toBeNull();
    const changed = ["Alert", away, sound, "Off"];
    for (const [index, kind] of kinds.entries()) {
      await user.click(select(kind));
      const list = await screen.findByRole("listbox");
      expect(
        within(list)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([sound, "Alert", away, "Off"]);
      await user.click(within(list).getByRole("option", { name: changed[index]! }));
    }
    await user.click(badge());
    await user.click(automation());
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ automation: "off" });
    unmount();
    await page();
    expect(kinds.map((kind) => select(kind).textContent)).toEqual(changed);
    expect(badge().getAttribute("aria-checked")).toBe("false");
    expect(automation().getAttribute("aria-checked")).toBe("false");
  });

  test("Tab reaches every control and Enter sends one test with focus and all kinds off", async () => {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        approval: "off",
        question: "off",
        finished: "off",
        failed: "off",
      }),
    );
    const { user, notifications } = await page();
    const dialog = screen.getByRole("dialog", { name: "Notifications" });
    for (const text of [
      "An agent asks to run something, edit a file, trust a project or be given a secret.",
      "An agent asks a question and waits for the answer.",
      "A turn ended.",
      "A turn ended with an error.",
      "If no notification appears, check that your system allows notifications for Whaleshark.",
    ])
      expect(within(dialog).getByText(text)).toBeTruthy();
    within(dialog).getByRole("button", { name: "Close" }).focus();
    for (const control of [...kinds.map(select), automation(), badge(), send()]) {
      await user.tab();
      expect(document.activeElement).toBe(control);
    }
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
      expect(screen.getByText("Desktop notifications are unavailable.")).toBeTruthy();
      for (const control of [...kinds.map(select), send()])
        expect(control.matches(":disabled")).toBe(true);
      expect(automation().hasAttribute("data-disabled")).toBe(true);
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
    const newer = JSON.stringify({ version: 2, approval: "off" });
    localStorage.setItem(key, newer);
    await page(true, false);
    expect(screen.queryByRole("switch", { name: badgeName })).toBeNull();
    expect(select("Approval").textContent).toBe(sound);
    expect(send().matches(":disabled")).toBe(false);
    expect(localStorage.getItem(key)).toBe(newer);
  });

  test("blocked reads default and failed saves last through reopening Settings until reload", async () => {
    const read = localStorage.getItem.bind(localStorage);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((name) => {
      if (name === key) throw new Error("blocked");
      return read(name);
    });
    const { user, unmount } = await page();
    expect(select("Failed").textContent).toBe(sound);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    await user.click(select("Failed"));
    await user.click(await screen.findByRole("option", { name: "Off" }));
    await user.click(badge());
    await user.click(screen.getByRole("button", { name: "General" }));
    await user.click(screen.getByRole("button", { name: "Notifications" }));
    expect(select("Failed").textContent).toBe("Off");
    expect(badge().getAttribute("aria-checked")).toBe("false");
    unmount();
    vi.restoreAllMocks();
    await page();
    expect(select("Failed").textContent).toBe(sound);
    expect(badge().getAttribute("aria-checked")).toBe("true");
  });
});

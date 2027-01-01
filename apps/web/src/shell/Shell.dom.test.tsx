import { handledShortcut } from "../test/keys";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { openNewProject } from "./new-project";
import { closeSettings, openSettings } from "./overlays";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { setInDesktopApp } from "../commands";
import { useFastClock } from "../test/fast-clock";
import { goBack } from "../history/history";
import { getLayout, setToolsWidth } from "../layout/layout";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions";
import { sideChatField } from "../side-chat";
import { fakeDesktopWindow, renderApp, setWindowSize, showView } from "../test/app";
import { openSession, showGitTab, startGit } from "../test/git";
import { flush, liveSource, result, sessionEntity, type FakeServer } from "../test/server";
import { agentItem } from "../test/timeline";
import { friendsSource, missionId } from "../test/missions";
import { project, session } from "../test/sessions";
import { stubTerminalScreen, typingInTerminal } from "../test/terminal-screen";
import { layerVisible } from "../ui/dialog-open";
import {
  arrangementFor,
  closeToolTab,
  moveToolTab,
  openToolTab,
  reopenToolTab,
  resetToolTabs,
  setToolsWidthFor,
} from "./tool-tabs";
import { hideToolsPane, showToolsTab } from "./tools-tab";

afterEach(() => {
  vi.unstubAllGlobals();
});

const region = (name: string) => screen.queryByRole(roles[name]!, { name });
const roles: Record<string, string> = {
  Sidebar: "complementary",
  Main: "main",
  Tools: "complementary",
  "Bottom pane": "region",
};

function button(name: string, container: HTMLElement = document.body) {
  return within(container).getByRole("button", { name });
}

describe("regions", () => {
  test("Help offers learning, reporting, the app's own actions and its version, in that order", async () => {
    const restart = vi.fn();
    const { user } = renderApp({
      desktop: { window: { ...fakeDesktopWindow().window, restart }, app: { version: "1.2.3" } },
    });
    await user.click(button("Help", region("Sidebar")!));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Getting started",
      "Keyboard shortcutsCtrl+/",
      "What's new",
      "Documentation",
      "Report a problem…",
      "Check for updates",
      "Restart",
      "Whaleshark 1.2.3",
    ]);
    expect(within(screen.getByRole("menu")).getAllByRole("separator")).toHaveLength(3);
    await user.click(screen.getByRole("menuitem", { name: "Restart" }));
    expect(restart).toHaveBeenCalledOnce();
  });
});

describe("sidebar", () => {
  const nightly = "1.2.3-nightly.20261222.1";
  test.each([
    [nightly, "", "Whaleshark Nightly"],
    ["1.2.3", nightly, "Whaleshark"],
    ["1.2.3+nightly", "", "Whaleshark"],
    [undefined, nightly, "Whaleshark Nightly"],
    [undefined, "", "Whaleshark"],
    [undefined, "1.2.3-nightly.invalid", "Whaleshark"],
  ] as const)("app %s and browser build %s name Home %s", (version, build, name) => {
    vi.stubEnv("VITE_NIGHTLY_VERSION", build);
    try {
      renderApp({ desktop: version ? { app: { version } } : {} });
      expect(button(name, region("Sidebar")!).title).toBe("Home");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("the nightly name and history buttons share a non-wrapping row", () => {
    renderApp({ desktop: { app: { version: nightly } } });
    const home = button("Whaleshark Nightly", region("Sidebar")!);
    const row = home.parentElement!;
    expect(row.classList.contains("flex-nowrap")).toBe(true);
    expect(home.classList.contains("@max-[15.5em]/sidebar:[--ui-scale:1]")).toBe(true);
    expect(button("Go back", row)).toBeTruthy();
    expect(button("Go forward", row)).toBeTruthy();
  });

  test("the tooltip of Settings stays hidden when focus comes back from the settings", async () => {
    const { user } = renderApp();
    await user.click(button("Settings"));
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button("Settings")));
    await act(async () => {});
    expect(document.querySelector(".floating-layer")).toBeNull();
  });

  test("its toggle and Ctrl+B hide it, and the toggle and instance badge then sit in the centre top bar", async () => {
    const { user } = renderApp({ desktop: { instance: { kind: "other", label: "dev-1" } } });
    const badge = () => within(region("Main")!).getByRole("note", { name: "Instance dev-1" });
    expect(badge()).toBeTruthy();
    expect(within(region("Sidebar")!).queryByRole("button", { name: "Main menu" })).toBeNull();
    const toggle = button("Sidebar", region("Sidebar")!);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    expect(region("Sidebar")).toBeNull();
    expect(badge()).toBeTruthy();
    const moved = button("Sidebar", region("Main")!);
    expect(moved.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(moved);
    expect(within(region("Main")!).queryByRole("button", { name: "Main menu" })).toBeNull();
    await user.click(moved);
    expect(region("Sidebar")).toBeTruthy();
    expect(within(region("Main")!).queryByRole("button", { name: "Sidebar" })).toBeNull();
    await user.keyboard("{Control>}b{/Control}");
    expect(region("Sidebar")).toBeNull();
    await user.keyboard("{Control>}b{/Control}");
    expect(region("Sidebar")).toBeTruthy();
  });
});

describe("sheets", () => {
  test("the page, the tools and the terminal are sheets of their own, each pane as wide as its size with the gap in front, and a wide pane fills the window without one", async () => {
    const { user } = renderApp();
    const sheets = () => document.querySelectorAll(".sheet");
    const pane = () => document.querySelector<HTMLElement>('[data-region="tools"]')!;
    expect(region("Sidebar")!.querySelector(".sheet")).toBeNull();
    expect(region("Main")!.classList.contains("sheet")).toBe(true);
    expect(sheets()).toHaveLength(3);
    expect(pane().style.width).toBe("0px");
    await user.click(button("Tools pane"));
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    expect(pane().style.width).toBe(`${Number(handle.getAttribute("aria-valuenow")) + 8}px`);
    await user.click(button("Make wide"));
    expect(pane().style.width).toBe("");
  });

  test("large windows align each fixed header with its page and leave the pane buttons outside", async () => {
    const { user } = renderApp({
      width: 1919,
      source: createMockSource({
        projects: [project("p1", "lantern")],
        sessions: [session("s1", { title: "Trim the wick", project: "p1", pinnedAt: 1 })],
      }),
    });
    const main = region("Main")!;
    const title = () => main.querySelector("[data-page-title]")!;
    expect(title().closest(".basis-\\[712px\\]")).toBeNull();
    act(() => setWindowSize(1920));
    expect(title().closest(".basis-\\[712px\\]")).toBeTruthy();
    act(() => showView({ kind: "usage" }));
    expect(title().closest(".basis-372")).toBeTruthy();
    act(() => showView({ kind: "missions" }));
    expect(title().closest(".basis-240")).toBeTruthy();
    act(() => showView({ kind: "project", id: "p1" }));
    expect(button("Actions for lantern").closest(".basis-\\[712px\\]")).toBeTruthy();
    expect(main.querySelector("[data-pinned]")?.closest("ul")?.className).toContain(
      "min-[1920px]:[--sidebar-glyph:",
    );
    await user.click(within(region("Sidebar")!).getByRole("button", { name: /^Trim the wick,/ }));
    const header = title().closest(".conversation-column");
    expect(header?.contains(button("Session menu", main))).toBe(true);
    expect(header?.contains(button("Tools pane", main))).toBe(false);
    expect(
      within(main).getByRole("complementary", { name: "Session summary" }).className,
    ).toContain("min-[1920px]:right-[max(");
  });

  test("the header shows a session's title, then its project", async () => {
    const { user } = renderApp({
      source: createMockSource({
        projects: [project("p1", "lantern")],
        sessions: [session("s1", { title: "Trim the wick", project: "p1" })],
      }),
    });
    await user.click(screen.getByRole("button", { name: /^Trim the wick,/ }));
    const title = region("Main")!.querySelector("[data-page-title]")!;
    expect(title.textContent).toBe("Trim the wick");
    expect(title.nextElementSibling?.textContent).toBe("lantern");
    expect(button("Session menu", region("Main")!)).toBeTruthy();
  });
});

describe("panes", () => {
  beforeEach(useFastClock);

  test("a tooltip follows the shortcut while it is open", async () => {
    const { user } = renderApp();
    const toggle = button("Tools pane", region("Main")!);
    await user.tab();
    act(() => toggle.focus());
    await screen.findByText("Ctrl+Alt+B");
    act(() => writeSavedSetting("keyboard.shortcuts", { "layout.tools": "Ctrl+J" }));
    expect((await screen.findByText("Ctrl+J")).closest("kbd")).toBeTruthy();
    expect(screen.queryByText("Ctrl+Alt+B")).toBeNull();
  });

  test("the tools pane toggle and Ctrl+Alt+B show and hide the tools pane, and the toggle's tooltip shows the shortcut", async () => {
    const { user } = renderApp();
    const main = region("Main")!;
    const toggle = button("Tools pane", main);
    await user.tab();
    act(() => toggle.focus());
    expect((await screen.findByText("Ctrl+Alt+B")).closest("kbd")).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(button("Bottom pane", main)).toBeTruthy();
    await user.click(toggle);
    const tools = region("Tools")!;
    expect(within(tools).getByText("Open beside the session")).toBeTruthy();
    expect(button("Tools pane", tools).getAttribute("aria-pressed")).toBe("true");
    expect(button("Bottom pane", tools)).toBeTruthy();
    expect(within(main).queryByRole("button", { name: "Bottom pane" })).toBeNull();
    expect(document.activeElement).toBe(button("Tools pane", tools));
    await user.click(button("Tools pane", tools));
    expect(button("Bottom pane", main)).toBeTruthy();
    expect(document.activeElement).toBe(button("Tools pane", main));
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(region("Tools")).toBeTruthy();
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(region("Tools")).toBeNull();
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(region("Tools")).toBeTruthy();
  });

  test("Forge hides the tools pane and greys out its toggle and shortcut, and a session gets it back as left", async () => {
    const page = "Forge";
    const { user } = renderApp();
    await user.click(button("Tools pane", region("Main")!));
    await user.click(screen.getByRole("button", { name: /^Files/ }));
    await user.click(button(page, region("Sidebar")!));
    expect(region("Tools")).toBeNull();
    const toggle = button("Tools pane", region("Main")!);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    await user.hover(toggle);
    expect(await screen.findByText("The tools pane is for sessions")).toBeTruthy();
    await user.click(toggle);
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(region("Tools")).toBeNull();
    expect(getLayout().state.tools).toBe(true);
    await user.click(button("New session", region("Sidebar")!));
    const tools = region("Tools")!;
    expect(within(tools).getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  test("the bottom pane toggle, Ctrl+` and the close button show and hide the bottom pane, and a drag or the arrow keys resize it within its limits until a double-click resets it", async () => {
    const { user } = renderApp();
    const toggle = button("Bottom pane", region("Main")!);
    await user.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const bottom = region("Bottom pane")!;
    expect(within(bottom).getByText("Open a session to use a terminal")).toBeTruthy();
    await user.click(button("Close bottom pane", bottom));
    expect(region("Bottom pane")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    await user.keyboard("{Control>}`{/Control}");
    expect(region("Bottom pane")).toBeTruthy();
    const handle = screen.getByRole("separator", { name: "Resize bottom pane" });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientY: 660 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 600 });
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 0 });
    expect(handle.getAttribute("aria-valuenow")).toBe("500");
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 900 });
    expect(handle.getAttribute("aria-valuenow")).toBe("120");
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(region("Bottom pane")).toBeTruthy();
    expect(getLayout().state.bottomHeight).toBe(120);
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle.getAttribute("aria-valuemin")).toBe("120");
    expect(handle.getAttribute("aria-valuemax")).toBe("500");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(handle.getAttribute("aria-valuenow")).toBe("136");
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
    await user.keyboard("{Control>}`{/Control}");
    expect(region("Bottom pane")).toBeNull();
  });

  test.each([
    ["Bottom pane", "bottom.height", 300, 1440, 480, 120, "ArrowUp"],
    ["Tools pane", "tools.width", 600, 1100, 900, 404, "ArrowLeft"],
  ] as const)(
    "%s keeps its saved size when an arrow cannot enlarge it",
    async (pane, setting, size, width, height, limit, key) => {
      writeSavedSetting(setting, size);
      const { user } = renderApp();
      await user.click(button(pane));
      const handle = screen.getByRole("separator", { name: `Resize ${pane.toLowerCase()}` });
      act(() => setWindowSize(width, height));
      expect(handle.getAttribute("aria-valuenow")).toBe(String(limit));
      fireEvent.keyDown(handle, { key });
      act(() => setWindowSize(1440, 900));
      expect(handle.getAttribute("aria-valuenow")).toBe(String(size));
      expect(readSavedSetting(setting)).toBe(size);
    },
  );

  test("the tools pane handle moves 16px per arrow key, stops at its limits and resets on double-click", async () => {
    const { user } = renderApp();
    await user.click(button("Tools pane"));
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("480");
    expect(handle.getAttribute("aria-valuemin")).toBe("320");
    expect(handle.getAttribute("aria-valuemax")).toBe(String(1440 - 296 - 400));
    const press = (key: string, times = 1) => {
      for (let pressed = 0; pressed < times; pressed++) fireEvent.keyDown(handle, { key });
    };
    press("ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe("496");
    press("ArrowRight", 2);
    expect(handle.getAttribute("aria-valuenow")).toBe("464");
    act(() => setToolsWidth(735));
    press("ArrowLeft", 2);
    expect(handle.getAttribute("aria-valuenow")).toBe("744");
    act(() => setToolsWidth(330));
    press("ArrowRight", 2);
    expect(handle.getAttribute("aria-valuenow")).toBe("320");
    expect(getLayout().state.toolsWidth).toBe(320);
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("480");
  });
});

describe("window controls", () => {
  test("each control calls the desktop interface, the middle one follows maximising, and they move with the cluster", async () => {
    const { window, report } = fakeDesktopWindow();
    const { user } = renderApp({ desktop: { window } });
    expect(document.querySelectorAll("[data-drag-region]")).toHaveLength(3);
    await user.click(button("Minimise"));
    await user.click(button("Maximise"));
    await user.click(button("Close"));
    expect(window.minimise).toHaveBeenCalledOnce();
    expect(window.toggleMaximise).toHaveBeenCalledOnce();
    expect(window.close).toHaveBeenCalledOnce();
    act(() => report(true));
    expect(button("Restore")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Maximise" })).toBeNull();
    act(() => report(false));
    expect(button("Maximise")).toBeTruthy();
    expect(button("Close", region("Main")!)).toBeTruthy();
    await user.click(button("Tools pane"));
    expect(button("Close", region("Tools")!)).toBeTruthy();
  });
});

describe("dragging a resize handle", () => {
  function widthWrites(setItem: { mock: { calls: unknown[][] } }) {
    return setItem.mock.calls
      .filter(([key]) => key === "whaleshark.setting.tools.width")
      .map(([, value]) => JSON.parse(value as string));
  }

  test("the sidebar can cross the original default with the keyboard in either direction", () => {
    renderApp({ width: 2560 });
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    for (const width of [360, 344, 328, 312, 295, 279]) {
      fireEvent.keyDown(handle, { key: "ArrowLeft" });
      expect(handle.getAttribute("aria-valuenow")).toBe(String(width));
    }
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(readSavedSetting("sidebar.width")).toBe(311);
    fireEvent.doubleClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("376");
  });

  test("automatic width follows the window without saving it and a drag starts at the visible edge", () => {
    renderApp({ width: 2560 });
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    const resize = (width: number) => act(() => setWindowSize(width));
    const shown = () => handle.getAttribute("aria-valuenow");
    expect(shown()).toBe("376");
    resize(3840);
    expect(shown()).toBe("420");
    expect(readSavedSetting("sidebar.width")).toBe(296);
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 420 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 380 });
    resize(1920);
    expect(shown()).toBe("380");
    resize(2560);
    expect(shown()).toBe("380");
    fireEvent.doubleClick(handle);
    expect(shown()).toBe("376");
    expect(readSavedSetting("sidebar.width")).toBe(296);
  });

  test("modified and handled arrows leave the sidebar width alone", () => {
    renderApp();
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    const width = handle.getAttribute("aria-valuenow");
    for (const modifier of ["altKey", "ctrlKey", "shiftKey", "metaKey"]) {
      fireEvent.keyDown(handle, { key: "ArrowLeft", [modifier]: true });
      expect(handle.getAttribute("aria-valuenow")).toBe(width);
    }
    handledShortcut(handle, "ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe(width);
  });

  test("the sidebar follows its right edge, remembers the width and resets on double click", () => {
    renderApp();
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 296 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 360 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 360 });
    expect(readSavedSetting("sidebar.width")).toBe(360);
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(handle.getAttribute("aria-valuenow")).toBe("344");
    fireEvent.doubleClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("296");
  });

  test("a drag resizes the tools pane and stores the size once, on release, and hiding the pane ends a drag", async () => {
    const { user } = renderApp();
    await user.click(button("Tools pane"));
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 960 });
    expect(document.documentElement.dataset.resizing).toBe("vertical");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 700 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 660 });
    expect(handle.getAttribute("aria-valuenow")).toBe("744");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 });
    expect(handle.getAttribute("aria-valuenow")).toBe("540");
    expect(widthWrites(setItem)).toEqual([]);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 });
    expect(widthWrites(setItem)).toEqual([{ value: 540 }]);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    setItem.mockRestore();
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 760 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 740 });
    expect(document.documentElement.dataset.resizing).toBe("vertical");
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(screen.queryByRole("separator", { name: "Resize tools pane" })).toBeNull();
    expect(document.documentElement.dataset.resizing).toBeUndefined();
  });
});

describe("sidebar entries", () => {
  const pages = () =>
    within(screen.getByRole("navigation", { name: "Pages" }))
      .getAllByRole("button")
      .map((entry) => entry.textContent);

  test("Bots says that it is not here yet, and leads to the automations", async () => {
    const { user } = renderApp();
    await user.click(button("Bots", region("Sidebar")!));
    const bots = within(screen.getByRole("region", { name: "Bots" }));
    expect(bots.getByText(/^Bots are not here yet\./)).toBeTruthy();
    await user.click(bots.getByRole("button", { name: "Automations" }));
    expect(screen.queryByRole("region", { name: "Bots" })).toBeNull();
    expect(await screen.findByRole("region", { name: "Automations" })).toBeTruthy();
  });

  test("follow the order and the switches in Settings, and are kept", async () => {
    const { user } = renderApp();
    expect(pages()).toEqual(["Forge", "Bots", "Automations"]);
    await user.click(button("Settings", region("Sidebar")!));
    const group = within(await screen.findByRole("group", { name: "General" })).getByRole("list", {
      name: "At the top",
    });
    within(group).getByRole("button", { name: "Move Automations, 3 of 3" }).focus();
    await user.keyboard("{ArrowDown}{ArrowUp}");
    expect(screen.getByText("Automations is now 2 of 3.").getAttribute("role")).toBe("status");
    expect(
      within(group)
        .getAllByRole("switch")
        .map((entry) => entry.getAttribute("aria-label")),
    ).toEqual(["Show Forge", "Show Automations", "Show Bots"]);
    expect(document.activeElement).toBe(
      within(group).getByRole("button", { name: "Move Automations, 2 of 3" }),
    );
    await user.click(within(group).getByRole("switch", { name: "Show Bots" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pages()).toEqual(["Forge", "Automations"]);
    expect(readSavedSetting("sidebar.order")).toEqual(["forge", "automations", "bots"]);
    expect(readSavedSetting("sidebar.bots")).toBe(false);
  });

  test("a handle carries its entry along with the pointer until it is let go", async () => {
    renderApp();
    act(() => openSettings("general"));
    const list = await screen.findByRole("list", { name: "At the top" });
    const places = () => [...list.children].map((row) => row.textContent);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const at = [...list.children].indexOf(this);
      return new DOMRect(0, Math.max(at, 0) * 32, 248, 32);
    });
    const handle = within(list).getByRole("button", { name: "Move Forge, 1 of 3" });
    fireEvent.pointerDown(handle, { button: 0, clientY: 10 });
    fireEvent.pointerMove(window, { clientY: 90 });
    expect(places()).toEqual(["Bots", "Automations", "Forge"]);
    fireEvent.pointerMove(window, { clientY: 40 });
    expect(places()).toEqual(["Bots", "Forge", "Automations"]);
    fireEvent.pointerUp(window);
    fireEvent.pointerMove(window, { clientY: 10 });
    expect(places()).toEqual(["Bots", "Forge", "Automations"]);
    vi.restoreAllMocks();
  });
});

describe("read marks", () => {
  let focused = true;

  beforeEach(() => {
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function start(sessions: Session[]) {
    const source = createMockSource({ projects: [project("p1", "whaleshark")], sessions });
    const markRead = vi.spyOn(source, "markRead");
    const markSeen = vi.spyOn(source, "markSeen");
    return { ...renderApp({ source }), source, markRead, markSeen };
  }

  const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title},`) });
  const unread = (title: string) => row(title).querySelector('[data-mark="unread"]') !== null;

  describe("read marks while a session is shown", () => {
    test("opening an unread session marks it read, and a session that is not shown is never marked", async () => {
      const { user, source, markRead, markSeen } = start([
        session("a", { title: "Open", unread: true }),
        session("b", { title: "Other" }),
      ]);
      await user.click(row("Open"));
      expect(markRead).toHaveBeenCalledWith("a");
      await waitFor(() => expect(unread("Open")).toBe(false));
      act(() =>
        source.put({
          sessions: [session("b", { title: "Other", unread: true })],
        }),
      );
      act(() => void source.write("b", { id: "u", kind: "user", text: "Hello", time: Date.now() }));
      act(() => {
        fireEvent.focus(window);
      });
      expect(markSeen).not.toHaveBeenCalled();
      expect(unread("Other")).toBe(true);
    });

    test("opening Files from a row waits for the conversation beneath Tools", async () => {
      const { user, markRead, markSeen } = start([session("a", { title: "First", unread: true })]);
      act(() => setWindowSize(800));
      fireEvent.contextMenu(row("First"));
      await user.click(await screen.findByRole("menuitem", { name: "Files" }));
      expect(region("Main")!.hasAttribute("inert")).toBe(true);
      expect(markRead).not.toHaveBeenCalled();
      expect(markSeen).not.toHaveBeenCalled();
      await user.keyboard("{Escape}");
      expect(markRead).toHaveBeenCalledExactlyOnceWith("a");
    });

    test("a reply behind Tools preserves a manual mark on an older server", async () => {
      const { user, source, markRead } = start([
        session("a", { title: "First", state: "working", lastActivity: 1 }),
      ]);
      await act(async () => {
        await source.markUnread("a");
      });
      await user.click(button("Tools pane"));
      await user.click(button("Make wide"));
      await user.click(row("First"));
      expect(markRead).not.toHaveBeenCalled();
      act(() =>
        source.put({
          sessions: [
            session("a", { title: "First", state: "done", unread: true, lastActivity: 2 }),
          ],
        }),
      );
      await user.click(button("Show the conversation"));
      expect(markRead).not.toHaveBeenCalled();
      expect(unread("First")).toBe(true);
    });

    test("an opening read cannot clear a later manual unread mark", async () => {
      const { user, markRead } = start([session("a", { title: "First", unread: true })]);
      await user.click(button("Tools pane"));
      await user.click(button("Make wide"));
      await user.click(row("First"));
      expect(markRead).not.toHaveBeenCalled();
      fireEvent.contextMenu(row("First"));
      await user.click(await screen.findByRole("menuitem", { name: "Mark as read" }));
      await waitFor(() => expect(unread("First")).toBe(false));
      await user.click(button("Show the conversation"));
      fireEvent.contextMenu(row("First"));
      await user.click(await screen.findByRole("menuitem", { name: "Mark as unread" }));
      expect(markRead).toHaveBeenCalledOnce();
      expect(unread("First")).toBe(true);
      await user.click(row("First"));
      expect(markRead).toHaveBeenCalledTimes(2);
    });

    test("reselecting from the overlay sidebar clears a manual unread mark at the end", async () => {
      const { user, source, markRead } = start([session("a", { title: "First" })]);
      await user.click(row("First"));
      act(() => setWindowSize(480));
      await act(async () => {
        await source.markUnread("a");
      });
      await user.click(button("Sidebar"));
      expect(unread("First")).toBe(true);
      await user.click(row("First"));
      expect(markRead).toHaveBeenCalledExactlyOnceWith("a");
    });

    test("opening waits for focus but Mark as read works even behind Tools", async () => {
      const { user, markRead } = start([
        session("a", { title: "First", unread: true }),
        session("b", { title: "Other", unread: true }),
      ]);
      focused = false;
      await user.click(row("First"));
      expect(markRead).not.toHaveBeenCalled();
      focused = true;
      fireEvent.focus(window);
      expect(markRead).toHaveBeenCalledWith("a");
      await user.click(button("Tools pane"));
      await user.click(button("Make wide"));
      fireEvent.contextMenu(row("Other"));
      await user.click(await screen.findByRole("menuitem", { name: "Mark as read" }));
      expect(markRead).toHaveBeenCalledWith("b");
    });

    test("a shown session that becomes unread or gets an item is marked seen only with focus, and a mark the user made stays", async () => {
      const { user, source, markSeen } = start([session("a", { title: "Shown" }), session("b")]);
      await user.click(row("Shown"));
      expect(markSeen).not.toHaveBeenCalled();
      act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
      expect(markSeen).toHaveBeenCalledWith("a");
      await waitFor(() => expect(unread("Shown")).toBe(false));
      markSeen.mockClear();
      focused = false;
      act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
      expect(markSeen).not.toHaveBeenCalled();
      expect(unread("Shown")).toBe(true);
      focused = true;
      act(() => {
        fireEvent.focus(window);
      });
      expect(markSeen).toHaveBeenCalledWith("a");
      await waitFor(() => expect(unread("Shown")).toBe(false));
      markSeen.mockClear();
      focused = false;
      act(() => source.put({ sessions: [session("a", { title: "Shown", unread: true })] }));
      act(() => void source.write("a", { id: "u", kind: "user", text: "Hello", time: Date.now() }));
      expect(markSeen).not.toHaveBeenCalled();
      expect(unread("Shown")).toBe(true);
      focused = true;
      act(() => void source.write("a", { id: "v", kind: "user", text: "Again", time: Date.now() }));
      await waitFor(() => expect(markSeen).toHaveBeenCalledWith("a"));
      await waitFor(() => expect(unread("Shown")).toBe(false));
      await act(async () => {
        await source.markUnread("a");
      });
      act(() => {
        fireEvent.focus(window);
      });
      await act(async () => {});
      expect(unread("Shown")).toBe(true);
    });
  });

  describe("read marks on the server's data", () => {
    const marks = (fake: FakeServer) =>
      fake.requests.flatMap((r) => (r.method === "sessions.markRead" ? [r.params] : []));

    async function startLive(sessions: Array<[id: string, title: string, data?: object]>) {
      const { fake, source } = await liveSource({
        entities: sessions.map(([id, title, data]) => sessionEntity(id, 1, { title, ...data })),
      });
      return { ...renderApp({ source }), source, fake };
    }

    const startOver = (fake: FakeServer, connection: number, seq: number, epoch = "t1") =>
      act(async () => {
        fake.replyTo(
          "timeline.subscribe",
          result({ epoch, seq, reset: true, older: false, items: [] }, connection),
        );
        await flush();
      });

    test("opening behind Tools waits for a visible, focused conversation", async () => {
      const { user, fake } = await startLive([["a", "First"]]);
      await user.click(row("First"));
      await startOver(fake, 1, 10);
      await user.click(button("Tools pane"));
      await user.click(button("Make wide"));
      act(() =>
        fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { title: "First", unread: true })]),
      );
      await user.click(row("First"));
      expect(marks(fake)).toEqual([]);
      focused = false;
      await user.click(button("Show the conversation"));
      expect(marks(fake)).toEqual([]);
      focused = true;
      fireEvent.focus(window);
      expect(marks(fake)).toEqual([{ session: "a" }]);
    });

    test("a reply behind Getting started waits for the conversation", async () => {
      const { user, fake } = await startLive([["a", "First"]]);
      await user.click(row("First"));
      await startOver(fake, 1, 10);
      act(() => setWindowSize(650));
      await user.click(button("Help"));
      await user.click(await screen.findByRole("menuitem", { name: "Getting started" }));
      await screen.findByRole("dialog", { name: "Getting started" });
      act(() =>
        fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { title: "First", unread: true })]),
      );
      expect(marks(fake)).toEqual([]);
      await user.click(button("Set up later"));
      expect(marks(fake)).toEqual([{ session: "a", seq: 10 }]);
    });

    function completeTurn(fake: FakeServer) {
      act(() =>
        fake.changed(1, "e1", 1, 2, [
          sessionEntity("a", 2, { title: "First", state: "done", unread: true }),
        ]),
      );
    }

    function finishReply(fake: FakeServer) {
      completeTurn(fake);
      deliverReply(fake);
    }

    function deliverReply(fake: FakeServer) {
      act(() => {
        fake.emit({
          kind: "event",
          connection: 1,
          name: "timeline.changed",
          data: {
            session: "a",
            epoch: "t1",
            previous: 10,
            seq: 11,
            items: [agentItem(11)],
          },
        });
        fireEvent.focus(window);
      });
    }

    async function readingOlderMessages() {
      const { user, fake } = await startLive([["a", "First", { state: "working" }]]);
      await user.click(row("First"));
      await startOver(fake, 1, 10);
      const conversation = screen.getByRole("region", { name: "Conversation" });
      const hidden = () => conversation.closest(".hidden");
      let height = 500;
      Object.defineProperties(conversation, {
        scrollHeight: {
          get: () => (hidden() ? 0 : conversation.textContent.includes("Reply 11") ? 2500 : 2000),
        },
        clientHeight: { get: () => (hidden() ? 0 : height) },
      });
      conversation.scrollTop = 1500;
      fireEvent.wheel(conversation, { deltaY: -1500 });
      conversation.scrollTop = 0;
      fireEvent.scroll(conversation);
      return {
        user,
        fake,
        conversation,
        enlarge: () => {
          height = 2000;
          fireEvent.scroll(conversation);
        },
      };
    }

    test("a reply that overflows a resized conversation waits until it is in view", async () => {
      useFastClock();
      const { fake, conversation, enlarge } = await readingOlderMessages();
      await act(() => vi.advanceTimersByTimeAsync(500));
      enlarge();
      deliverReply(fake);
      completeTurn(fake);
      fireEvent.focus(window);
      await act(() => vi.advanceTimersByTimeAsync(16));
      expect(conversation.scrollHeight).toBe(2500);
      expect(conversation.scrollTop).toBe(0);
      expect(marks(fake)).toEqual([]);
      conversation.scrollTop = 500;
      fireEvent.scroll(conversation);
      expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
    });

    test("a reply below the conversation stays unread until Jump to latest", async () => {
      const { user, fake, conversation } = await readingOlderMessages();
      finishReply(fake);
      await screen.findByText("Reply 11");
      expect(marks(fake)).toEqual([]);
      expect(unread("First")).toBe(true);
      await user.click(row("First"));
      expect(marks(fake)).toEqual([]);
      await user.click(button("Jump to latest"));
      fireEvent.scroll(conversation);
      expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
    });

    test("reselecting from the overlay sidebar waits for the latest reply to come into view", async () => {
      const { user, fake, conversation } = await readingOlderMessages();
      act(() => setWindowSize(480));
      finishReply(fake);
      await screen.findByText("Reply 11");
      await user.click(button("Sidebar"));
      await user.click(row("First"));
      expect(marks(fake)).toEqual([]);
      await user.click(button("Jump to latest"));
      fireEvent.scroll(conversation);
      expect(marks(fake)).toEqual([{ session: "a" }]);
    });

    test("revealing a scrolled conversation behind wide Tools checks its current height", async () => {
      const { user, fake, conversation } = await readingOlderMessages();
      await user.click(button("Tools pane"));
      await user.click(button("Make wide"));
      fireEvent.scroll(conversation);
      finishReply(fake);
      await screen.findByText("Reply 11");
      await user.click(button("Show the conversation"));
      expect(marks(fake)).toEqual([]);
      conversation.scrollTop = conversation.scrollHeight;
      fireEvent.scroll(conversation);
      expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
    });

    test("a reply behind Tools stays unread until the conversation is visible", async () => {
      const { user, fake } = await startLive([["a", "First", { state: "working" }]]);
      await user.click(row("First"));
      await startOver(fake, 1, 10);
      await user.click(button("Tools pane"));
      await user.click(button("Make wide"));
      finishReply(fake);
      await screen.findByText("Reply 11");
      expect(marks(fake)).toEqual([]);
      act(() => setWindowSize(800));
      await user.click(button("Show the conversation"));
      expect(marks(fake)).toEqual([]);
      act(() => setWindowSize(1400));
      expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
    });

    test("going back to a session that became unread marks it once its timeline has loaded, and leaving it stops following its timeline", async () => {
      const { user, fake } = await startLive([
        ["a", "First"],
        ["b", "Second"],
      ]);
      await user.click(row("First"));
      await startOver(fake, 1, 10);
      await user.click(row("Second"));
      await startOver(fake, 1, 20);
      act(() =>
        fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { title: "First", unread: true })]),
      );
      expect(marks(fake)).toEqual([]);
      act(() => goBack());
      expect(marks(fake)).toEqual([]);
      await startOver(fake, 1, 11);
      expect(marks(fake)).toEqual([{ session: "a", seq: 11 }]);
      const unsubscribes = () =>
        fake.waiting().filter((method) => method === "timeline.unsubscribe").length;
      const before = unsubscribes();
      act(() => goBack());
      expect(unsubscribes()).toBe(before + 1);
    });
  });
});

describe("tool tabs", () => {
  beforeEach(useFastClock);

  const tabs = () =>
    within(screen.getByRole("tablist", { name: "Tool tabs" }))
      .getAllByRole("tab")
      .map((tab) => tab.textContent);
  const selected = () =>
    screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
      ?.textContent;

  async function start() {
    const app = startGit();
    await openSession("s1");
    await showGitTab();
    return app;
  }

  async function setWidth(width: number) {
    await act(async () => {
      window.innerWidth = width;
      window.dispatchEvent(new Event("resize"));
    });
  }

  test("a tab opens from + with its letter, and each session keeps its own tabs and width", async () => {
    const { user } = await start();
    const tools = () => screen.getByRole("complementary", { name: "Tools" });
    const handle = () => screen.getByRole("separator", { name: "Resize tools pane" });
    const resize = (key: string) => fireEvent.keyDown(handle(), { key });
    const initial = tools().style.width;
    resize("ArrowLeft");
    const widened = tools().style.width;
    expect(widened).not.toBe(initial);
    expect(tabs()).toEqual(["Git"]);
    await user.click(screen.getByRole("button", { name: "Open a tab" }));
    await screen.findByRole("menuitem", { name: /Changes/ });
    await user.keyboard("c");
    expect(tabs()).toEqual(["Git", "Changes"]);
    expect(selected()).toBe("Changes");
    await openSession("s2");
    expect(screen.queryByRole("tab")).toBeNull();
    resize("ArrowRight");
    await openSession("s1");
    expect(tabs()).toEqual(["Git", "Changes"]);
    expect(selected()).toBe("Changes");
    expect(tools().style.width).toBe(widened);
    fireEvent.doubleClick(handle());
    expect(handle().getAttribute("aria-valuenow")).toBe("480");
    expect(tools().style.width).toBe(initial);
    await openSession("s2");
    await openSession("s1");
    expect(handle().getAttribute("aria-valuenow")).toBe("480");
    expect(tools().style.width).toBe(initial);
  });

  test("a tab opens by a command, and closing the one that shows leads to another", async () => {
    const { user } = await start();
    await act(async () => showToolsTab("changes"));
    await act(async () => showToolsTab("files"));
    expect(selected()).toBe("Files");
    await user.click(screen.getByRole("button", { name: "Close Files" }));
    expect(tabs()).toEqual(["Git", "Changes"]);
    expect(selected()).toBe("Changes");
    await user.click(screen.getByRole("button", { name: "Close Git" }));
    expect(tabs()).toEqual(["Changes"]);
    expect(selected()).toBe("Changes");
  });

  test("a failed sidebar resize stays visible as a warning while tools are wide", async () => {
    const { user } = await start();
    await setWidth(1600);
    await user.click(button("Make wide"));
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    setItem.mockRestore();
    expect(screen.getByRole("alert").closest("[inert], .hidden")).toBeNull();
  });

  test("Make wide hides the conversation until the same button or Esc", async () => {
    const { user } = await start();
    const main = () => screen.getByRole("main", { hidden: true });
    await user.click(screen.getByRole("button", { name: "Make wide" }));
    expect(main().hasAttribute("inert")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Show the conversation" }));
    expect(main().hasAttribute("inert")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Make wide" }));
    await user.keyboard("{Escape}");
    expect(main().hasAttribute("inert")).toBe(false);
  });

  test("the panel of a session starts with a list, where a letter opens a tab, and comes back when the last tab closes", async () => {
    const { user } = startGit();
    await openSession("s1");
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    const list = () => screen.queryByRole("group", { name: "Open beside the session" });
    expect(list()!.classList.contains("overflow-y-auto")).toBe(true);
    expect(
      within(list()!)
        .getAllByRole("button")
        .map((entry) => entry.textContent),
    ).toEqual([
      "ChangesC",
      "GitG",
      "PRsP",
      "FilesF",
      "BrowserB",
      "SubagentsS",
      "Side chatA",
      "New side chatN",
      "TerminalT",
    ]);
    expect(screen.queryByRole("button", { name: "Open a tab" })).toBeNull();
    await user.keyboard("f");
    expect(tabs()).toEqual(["Files"]);
    expect(list()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close Files" }));
    expect(list()).toBeTruthy();
    await act(async () => showToolsTab("changes"));
    expect(tabs()).toEqual(["Changes"]);
  });

  test("Terminal is the last entry of the list and of +, opens the pane at the bottom ready to type in, and is no tab", async () => {
    stubTerminalScreen();
    onTestFinished(() => void vi.restoreAllMocks());
    const { user } = startGit();
    await openSession("s1");
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    await user.keyboard("t");
    await typingInTerminal();
    expect(getLayout().state).toMatchObject({ bottom: true, tools: true });
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    screen.getByRole("button", { name: /^Changes/ }).focus();
    await user.keyboard("b");
    expect(tabs()).toEqual(["Browser"]);
    await user.click(screen.getByRole("button", { name: "Open a tab" }));
    expect((await screen.findAllByRole("menuitem")).at(-1)!.textContent).toBe("TerminalT");
    await user.keyboard("t");
    await typingInTerminal();
    expect(getLayout().state.bottom).toBe(true);
    expect(tabs()).toEqual(["Browser"]);
  });

  const nothingLeft = () => screen.queryByText("No closed tab to bring back");

  async function startWith(...open: Parameters<typeof showToolsTab>[0][]) {
    const app = startGit();
    setInDesktopApp({ platform: "linux" });
    onTestFinished(() => setInDesktopApp({}));
    await openSession("s1");
    for (const tab of open) await act(async () => showToolsTab(tab));
    const bringBack = () => app.user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    return { ...app, bringBack };
  }

  test("a key brings back the closed tabs where they were, the last one first, and says when none is left", async () => {
    const { user, bringBack } = await startWith("git", "changes", "files", "subagents");
    await user.click(screen.getByRole("button", { name: "Close Changes" }));
    await user.click(screen.getByRole("button", { name: "Close Git" }));
    expect(tabs()).toEqual(["Files", "Subagents"]);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    await user.type(box, "Draft");
    await bringBack();
    expect(tabs()).toEqual(["Git", "Files", "Subagents"]);
    expect(selected()).toBe("Git");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Git"));
    resetToolTabs();
    await act(async () => hideToolsPane());
    await user.click(box);
    await bringBack();
    expect(getLayout().state.tools).toBe(true);
    expect(tabs()).toEqual(["Git", "Changes", "Files", "Subagents"]);
    expect(selected()).toBe("Changes");
    expect(nothingLeft()).toBeNull();
    await act(async () => hideToolsPane());
    await user.click(box);
    await bringBack();
    expect(getLayout().state.tools).toBe(true);
    expect(nothingLeft()?.getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("Draft");
    expect(tabs()).toEqual(["Git", "Changes", "Files", "Subagents"]);
    await act(() => vi.advanceTimersByTimeAsync(4100));
    expect(nothingLeft()).toBeNull();
    await bringBack();
    expect(nothingLeft()).toBeTruthy();
    await act(async () => showToolsTab("browser"));
    expect(nothingLeft()).toBeNull();
    await bringBack();
    await openSession("s2");
    expect(nothingLeft()).toBeNull();
  });

  /** As in a browser, where nothing in the pane can have the focus while the pane moves in. */
  function movePaneIn() {
    const { value: focus } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus") as {
      value: HTMLElement["focus"];
    };
    const movedIn = Date.now() + 100;
    const spy = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
      options,
    ) {
      if (Date.now() >= movedIn || !this.closest('[data-region="tools"]'))
        focus.call(this, options);
    });
    onTestFinished(() => spy.mockRestore());
  }

  test.each([
    ["the tab", "Files", () => screen.queryByRole("tab", { name: "Files" })],
    ["the message box of the side chat", "Side chat", sideChatField],
  ])(
    "with the pane hidden, the key puts the focus into %s once the pane has moved in",
    async (_, name, target) => {
      const { user, bringBack } = await startWith("git", "files", "side-chat");
      await user.click(screen.getByRole("button", { name: "Close " + name }));
      await act(async () => hideToolsPane());
      const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
      await user.click(box);
      movePaneIn();
      await bringBack();
      expect(document.activeElement).toBe(box);
      await waitFor(() => expect(document.activeElement).toBe(target()));
      await user.keyboard("hello");
      expect(box.value).toBe("");
    },
  );

  test("each session has its own closed tabs, and one that was opened again from + does not come back twice", async () => {
    const { user, bringBack } = await startWith("git", "files");
    await user.click(screen.getByRole("button", { name: "Close Files" }));
    await openSession("s2");
    await bringBack();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(nothingLeft()).toBeTruthy();
    await openSession("s1");
    await user.click(screen.getByRole("button", { name: "Open a tab" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Files/ }));
    await bringBack();
    expect(tabs()).toEqual(["Git", "Files"]);
    expect(nothingLeft()).toBeTruthy();
  });

  test("a closed tab that cannot be offered now is passed over", async () => {
    const app = startGit({ repositories: { s1: null as never }, sessions: [session("s1")] });
    setInDesktopApp({ platform: "linux" });
    onTestFinished(() => setInDesktopApp({}));
    await openSession("s1");
    for (const tab of ["files", "git"] as const) await act(async () => showToolsTab(tab));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Git" }).hasAttribute("data-disabled")).toBe(true),
    );
    await app.user.click(screen.getByRole("button", { name: "Close Files" }));
    await app.user.click(screen.getByRole("button", { name: "Close Git" }));
    await app.user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    expect(tabs()).toEqual(["Files"]);
  });

  const four = ["git", "changes", "files", "subagents"] as const;
  const tabNamed = (name: string) => screen.getByRole("tab", { name });
  const items = () =>
    screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent + (item.hasAttribute("data-disabled") ? " (grey)" : ""));

  test("a right click on a tab closes it, the others, those to the right or all, and the key brings them back in order", async () => {
    const { user, bringBack } = await startWith(...four);
    const choose = async (tab: string, entry: string) => {
      fireEvent.contextMenu(tabNamed(tab), { clientX: 40, clientY: 20 });
      await user.click(await screen.findByRole("menuitem", { name: entry }));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };
    const isFocused = (name: string) =>
      waitFor(() => expect(document.activeElement?.textContent).toContain(name));
    fireEvent.contextMenu(tabNamed("Changes"));
    await screen.findByRole("menu");
    expect(items()).toEqual(["Close", "Close others", "Close tabs to the right", "Close all"]);
    expect(selected()).toBe("Subagents");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(tabNamed("Changes")));

    await choose("Changes", "Close tabs to the right");
    expect(tabs()).toEqual(["Git", "Changes"]);
    expect(selected()).toBe("Changes");
    await isFocused("Changes");
    await bringBack();
    await bringBack();
    expect(tabs()).toEqual(["Git", "Changes", "Files", "Subagents"]);
    expect(selected()).toBe("Files");

    await choose("Subagents", "Close");
    expect(tabs()).toEqual(["Git", "Changes", "Files"]);
    expect(selected()).toBe("Files");
    await isFocused("Files");
    await bringBack();

    await choose("Changes", "Close others");
    expect(tabs()).toEqual(["Changes"]);
    expect(selected()).toBe("Changes");
    await isFocused("Changes");
    fireEvent.contextMenu(tabNamed("Changes"));
    await screen.findByRole("menu");
    expect(items()).toEqual([
      "Close",
      "Close others (grey)",
      "Close tabs to the right (grey)",
      "Close all",
    ]);
    await user.keyboard("{Escape}");
    for (let count = 0; count < 3; count++) await bringBack();
    expect(tabs()).toEqual(["Git", "Changes", "Files", "Subagents"]);

    await choose("Files", "Close all");
    expect(screen.queryByRole("tab")).toBeNull();
    expect(getLayout().state.tools).toBe(true);
    expect(screen.getByRole("group", { name: "Open beside the session" })).toBeTruthy();
    await isFocused("Changes");
    for (let count = 0; count < 4; count++) await bringBack();
    expect(tabs()).toEqual(["Git", "Changes", "Files", "Subagents"]);
  });

  test("Shift+F10 and the menu key open the menu of the tab that has the focus, and Escape gives it back", async () => {
    const { user } = await startWith(...four);
    tabNamed("Files").focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(tabNamed("Files"));
    await user.keyboard("{ContextMenu}");
    const others = await screen.findByRole("menuitem", { name: "Close others" });
    await waitFor(() =>
      expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true),
    );
    for (let count = 0; count < 2 && document.activeElement !== others; count++)
      await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(others);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(tabs()).toHaveLength(1));
    expect(tabs()).toEqual(["Files"]);
    expect(selected()).toBe("Files");
    await waitFor(() => expect(document.activeElement).toBe(tabNamed("Files")));
  });

  test("Git and PRs are greyed out with the reason where there is no repository", async () => {
    const { user } = startGit({
      repositories: { s1: null as never, s2: null as never },
      sessions: [session("s1"), session("s2")],
    });
    await openSession("s1");
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    const git = await screen.findByRole("button", { name: /^Git/ });
    await act(async () => {});
    expect(git.getAttribute("title")).toBe("No Git repository in this folder");
    expect(git.getAttribute("aria-disabled")).toBe("true");
    git.focus();
    await user.keyboard("p");
    expect(screen.queryByRole("tab")).toBeNull();
    await showGitTab();
    const tab = screen.getByRole("tab", { name: "Git" });
    expect(tab.hasAttribute("data-disabled")).toBe(true);
    expect(tab.getAttribute("title")).toBe("No Git repository in this folder");
  });

  test("in a narrow window the pane lies over the conversation: Escape closes a menu first, then the pane, and focus returns to its button", async () => {
    const { user } = await start();
    const width = window.innerWidth;
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    await user.type(editor, "Keep this draft");
    expect(document.activeElement).toBe(editor);
    await setWidth(900);
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
    await user.keyboard("{Enter}");
    expect(editor.value).toBe("Keep this draft");
    const pane = () => screen.queryByRole("complementary", { name: "Tools" });
    expect(
      pane()!.parentElement!.contains(screen.getByRole("separator", { name: "Resize tools pane" })),
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Open a tab" }));
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(pane()).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(pane()).toBeNull();
    const toggle = () => screen.getByRole("button", { name: "Tools pane" });
    toggle().focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    expect(pane()!.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(pane()).toBeNull();
    expect(document.activeElement).toBe(toggle());
    await user.keyboard("{Enter}");
    await act(async () => fireEvent.click(document.querySelector<HTMLElement>("[data-scrim]")!));
    expect(pane()).toBeNull();
    expect(document.querySelector("[data-scrim]")).toBeNull();
    expect(document.activeElement).toBe(toggle());
    await setWidth(width);
  });

  test("in a narrow window without panel movement the focus is in the pane once it opens, and on its button once it closes", async () => {
    writeSavedSetting("panels.duration", 0);
    const { user } = await start();
    const width = window.innerWidth;
    await setWidth(900);
    await user.keyboard("{Escape}");
    for (const [name, label, wide] of [
      ["Tools pane", "Tools", 900],
      ["Sidebar", "Sidebar", 500],
    ] as const) {
      await setWidth(wide);
      const pane = () => screen.queryByRole("complementary", { name: label });
      expect(pane()).toBeNull();
      await user.click(screen.getByRole("button", { name }));
      expect(pane()!.contains(document.activeElement)).toBe(true);
      await user.keyboard("{Escape}");
      expect(pane()).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name }));
    }
    await setWidth(width);
  });

  test("a tab moves to the place of another, either way", () => {
    for (const tab of ["git", "changes", "files"] as const) openToolTab("a", tab);
    moveToolTab("a", "files", "changes");
    expect(arrangementFor("a").open).toEqual(["git", "files", "changes"]);
    moveToolTab("a", "git", "changes");
    expect(arrangementFor("a").open).toEqual(["files", "changes", "git"]);
  });

  test("what is open and the width survive a restart, and bad storage and that of an earlier version read as nothing open", () => {
    openToolTab("a", "git");
    openToolTab("a", "files");
    closeToolTab("a", "files");
    setToolsWidthFor("a", 512.4);
    resetToolTabs();
    expect(arrangementFor("a")).toEqual({
      open: ["git"],
      width: 512,
      closed: [{ tab: "files", place: 1 }],
    });
    openToolTab("a", "browser");
    resetToolTabs();
    expect(arrangementFor("a").selected).toBe("browser");
    localStorage.setItem("whaleshark.toolTabs", "{not json");
    resetToolTabs();
    expect(arrangementFor("a").open).toEqual([]);
    localStorage.setItem(
      "whaleshark.toolTabs",
      JSON.stringify({
        a: { tabs: ["git", "nope", "git"], selected: "files" },
        b: { open: ["git", "files"], width: 400 },
        c: {
          tabs: ["git"],
          closed: [
            { tab: "files", place: 0 },
            { tab: "nope", place: 0 },
            { tab: "browser", place: -1 },
            { tab: "git", place: 1 },
            null,
            { tab: "files", place: 7 },
          ],
        },
        d: { tabs: ["git"], closed: "files" },
      }),
    );
    resetToolTabs();
    expect(arrangementFor("a")).toEqual({ open: ["git"] });
    expect(arrangementFor("b")).toEqual({ open: [], width: 400 });
    expect(arrangementFor("c")).toEqual({ open: ["git"], closed: [{ tab: "files", place: 7 }] });
    expect(arrangementFor("d")).toEqual({ open: ["git"] });
    reopenToolTab("c", "files");
    expect(arrangementFor("c")).toEqual({ open: ["git", "files"], selected: "files" });
  });
});

describe("the focus after the settings close", () => {
  const project = { kind: "mission", machine: "local", id: missionId } as const;
  const message = () => screen.getByRole("textbox", { name: "Message" });
  const hasFocus = (element: () => Element) =>
    waitFor(() => expect(document.activeElement).toBe(element()));

  const frames = () =>
    act(async () => {
      for (let count = 0; count < 5; count++) await new Promise(requestAnimationFrame);
    });

  /** Notes what gets the focus while something around it is hidden, which a browser refuses. */
  function watchHidden() {
    const hidden: HTMLElement[] = [];
    const note = ({ target }: FocusEvent) => {
      if (target instanceof HTMLElement && !layerVisible(target)) hidden.push(target);
    };
    document.addEventListener("focusin", note);
    onTestFinished(() => document.removeEventListener("focusin", note));
    return hidden;
  }

  async function open(view: Parameters<typeof showView>[0]) {
    const { user } = renderApp({ source: friendsSource() });
    act(() => showView(view));
    const hidden = watchHidden();
    async function enterSettings() {
      await user.keyboard("{Control>},{/Control}");
      await screen.findByRole("group", { name: "General" });
      await waitFor(() =>
        expect(document.activeElement!.closest("[data-settings-page]")).toBeTruthy(),
      );
    }
    return { user, hidden, enterSettings };
  }

  test("is in the message box of the project", async () => {
    const { user, hidden, enterSettings } = await open(project);
    await user.click(await screen.findByRole("textbox", { name: "Message" }));
    await enterSettings();
    await user.keyboard("{Escape}");
    await hasFocus(message);
    expect(hidden).toEqual([]);
  });

  test("is on the card of the page of projects", async () => {
    const { user, hidden, enterSettings } = await open({ kind: "missions" });
    const card = () =>
      within(screen.getByRole("region", { name: "Projects" })).getByRole("button", {
        name: "First release for friends",
      });
    act(() => card().focus());
    await enterSettings();
    await user.keyboard("{Escape}");
    await hasFocus(card);
    expect(hidden).toEqual([]);
  });

  test("is in the message box of a session whose button in the header had it", async () => {
    const { user, hidden, enterSettings } = await open({ kind: "session", id: "mine" });
    await screen.findByRole("textbox", { name: "Message" });
    act(() => button("Session menu", region("Main")!).focus());
    await enterSettings();
    await user.keyboard("{Escape}");
    await hasFocus(message);
    expect(hidden).toEqual([]);
  });

  test("stays with what took it meanwhile, and on a page that was opened next", async () => {
    const { user, enterSettings } = await open(project);
    await user.click(await screen.findByRole("textbox", { name: "Message" }));
    await enterSettings();
    act(() => {
      closeSettings();
      button("Settings").focus();
    });
    await frames();
    expect(document.activeElement).toBe(button("Settings"));
    act(() => message().focus());
    await enterSettings();
    act(() => {
      closeSettings();
      showView({ kind: "missions" });
    });
    await frames();
    expect(document.activeElement).toBe(document.body);
  });

  test("is in the form for a new project that waited behind them", async () => {
    const { user, hidden, enterSettings } = await open(project);
    await user.click(await screen.findByRole("textbox", { name: "Message" }));
    act(() => openNewProject());
    const form = () => screen.getByRole("dialog", { name: "New project" });
    await waitFor(() => expect(form().contains(document.activeElement)).toBe(true));
    await user.keyboard("Kites");
    await enterSettings();
    const taken: Element[] = [];
    const note = ({ target }: FocusEvent) => taken.push(target as Element);
    document.addEventListener("focusin", note);
    onTestFinished(() => document.removeEventListener("focusin", note));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(form().contains(document.activeElement)).toBe(true));
    expect(taken.filter((element) => element.closest("main"))).toEqual([]);
    expect(hidden).toEqual([]);
  });
});

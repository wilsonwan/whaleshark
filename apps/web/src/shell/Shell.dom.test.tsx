import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { goBack } from "../history/history";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { createMockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { fakeDesktopWindow, newSessionView, renderApp } from "../test/app";
import { openSession, showGitTab, startGit } from "../test/git";
import { flush, liveSource, result, sessionEntity, type FakeServer } from "../test/server";
import { project, session } from "../test/sessions";
import { sidebarEntriesKey } from "./sidebar-entries";
import {
  arrangementFor,
  closeToolTab,
  moveToolTab,
  resetToolTabs,
  setToolsWidthFor,
  toolTabs,
} from "./tool-tabs";
import { showToolsTab } from "./tools-tab";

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
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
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

  test("a first start shows the sidebar and the New session view, with both panes hidden", () => {
    renderApp();
    expect(region("Sidebar")).toBeTruthy();
    expect(region("Main")).toBeTruthy();
    expect(region("Tools")).toBeNull();
    expect(region("Bottom pane")).toBeNull();
    const main = region("Main")!;
    expect(newSessionView()).toBeTruthy();
    expect(within(main).getByText("Command palette")).toBeTruthy();
    expect(within(main).getByText("Ctrl+K").closest("kbd")).toBeTruthy();
    const sidebar = region("Sidebar")!;
    expect(within(sidebar).getByText("Whaleshark")).toBeTruthy();
    const search = button("Search", sidebar);
    expect(search.textContent).toContain("Ctrl+K");
    expect(search.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button("Settings", sidebar)).toBeTruthy();
    expect(button("Help", sidebar)).toBeTruthy();
    const tools = document.querySelector('[aria-label="Tools"]')!;
    expect(tools.hasAttribute("inert")).toBe(true);
    expect(tools.getAttribute("aria-hidden")).toBe("true");
  });

  test("Bots opens a page that says it is coming soon, Back leaves it, and Usage opens the usage workspace", async () => {
    const { user } = renderApp();
    await user.click(button("Bots", region("Sidebar")!));
    const page = screen.getByRole("region", { name: "Bots" });
    expect(within(page).getByRole("heading", { level: 1 }).textContent).toBe("Bots");
    expect(within(page).getByText("Coming soon")).toBeTruthy();
    act(() => goBack());
    expect(screen.queryByRole("region", { name: "Bots" })).toBeNull();
    await user.click(button("Usage", region("Sidebar")!));
    expect(await screen.findByRole("button", { name: "Limits", pressed: true })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Usage" })).toBeNull();
  });
});

describe("sidebar", () => {
  test("its toggle and Ctrl+B hide it, and the toggle, main menu and instance badge then sit in the centre top bar", async () => {
    const { user } = renderApp({ desktop: { instance: { kind: "other", label: "dev-1" } } });
    const badge = () => within(region("Main")!).getByRole("note", { name: "Instance dev-1" });
    const openMainMenu = async (area: string) => {
      await user.click(button("Main menu", region(area)!));
      expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
        "File",
        "Edit",
        "View",
        "Help",
      ]);
      await user.keyboard("{Escape}");
    };
    expect(badge()).toBeTruthy();
    await openMainMenu("Sidebar");
    const toggle = button("Sidebar", region("Sidebar")!);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    expect(region("Sidebar")).toBeNull();
    expect(badge()).toBeTruthy();
    const moved = button("Sidebar", region("Main")!);
    expect(moved.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(moved);
    await openMainMenu("Main");
    await user.click(moved);
    expect(region("Sidebar")).toBeTruthy();
    expect(within(region("Main")!).queryByRole("button", { name: "Sidebar" })).toBeNull();
    await user.keyboard("{Control>}b{/Control}");
    expect(region("Sidebar")).toBeNull();
    await user.keyboard("{Control>}b{/Control}");
    expect(region("Sidebar")).toBeTruthy();
  });
});

describe("panes", () => {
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
    expect(within(tools).getByText("Open a session to see its Git status")).toBeTruthy();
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
    await user.click(screen.getByRole("tab", { name: "Files" }));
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
    expect(handle.getAttribute("aria-valuenow")).toBe("700");
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 900 });
    expect(handle.getAttribute("aria-valuenow")).toBe("120");
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(region("Bottom pane")).toBeTruthy();
    expect(getLayout().state.bottomHeight).toBe(120);
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle.getAttribute("aria-valuemin")).toBe("120");
    expect(handle.getAttribute("aria-valuemax")).toBe("700");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(handle.getAttribute("aria-valuenow")).toBe("136");
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
    await user.keyboard("{Control>}`{/Control}");
    expect(region("Bottom pane")).toBeNull();
  });

  test("the tools pane handle moves 16px per arrow key, stops at its limits and resets on double-click", async () => {
    const { user } = renderApp();
    await user.click(button("Tools pane"));
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("680");
    expect(handle.getAttribute("aria-valuemin")).toBe("320");
    expect(handle.getAttribute("aria-valuemax")).toBe(String(1440 - 296 - 400));
    const press = (key: string, times = 1) => {
      for (let pressed = 0; pressed < times; pressed++) fireEvent.keyDown(handle, { key });
    };
    press("ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe("696");
    press("ArrowRight", 2);
    expect(handle.getAttribute("aria-valuenow")).toBe("664");
    press("ArrowLeft", 30);
    expect(handle.getAttribute("aria-valuenow")).toBe("744");
    press("ArrowRight", 40);
    expect(handle.getAttribute("aria-valuenow")).toBe("320");
    expect(getLayout().state.toolsWidth).toBe(320);
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("680");
  });

  test("showing the tools pane in a narrow window hides the sidebar", async () => {
    const { user } = renderApp({ width: 1000 });
    await user.click(button("Tools pane"));
    expect(region("Tools")).toBeTruthy();
    expect(region("Sidebar")).toBeNull();
    await user.click(button("Sidebar"));
    expect(region("Sidebar")).toBeTruthy();
    expect(region("Tools")).toBeNull();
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

  test("the middle control starts as Restore in a maximised window, and none is shown with a window part missing functions", async () => {
    const { window, report } = fakeDesktopWindow();
    report(true);
    const { unmount } = renderApp({ desktop: { window } });
    expect(await screen.findByRole("button", { name: "Restore" })).toBeTruthy();
    unmount();
    renderApp({ desktop: readDesktop({ window: { minimise: () => {} } }) });
    expect(region("Main")).toBeTruthy();
    for (const name of ["Minimise", "Maximise", "Restore", "Close"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(document.querySelectorAll("[data-drag-region]")).toHaveLength(0);
  });
});

describe("dragging a resize handle", () => {
  function layoutWrites(setItem: { mock: { calls: unknown[][] } }) {
    return setItem.mock.calls
      .filter(([key]) => key === layoutStorageKey)
      .map(([, value]) => JSON.parse(value as string));
  }

  test("the sidebar follows its right edge, remembers the width and resets on double click", () => {
    renderApp();
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 296 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 360 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 360 });
    expect(JSON.parse(localStorage.getItem(layoutStorageKey)!)).toMatchObject({
      sidebarWidth: 360,
    });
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
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 760 });
    expect(document.documentElement.dataset.resizing).toBe("vertical");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 700 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 660 });
    expect(handle.getAttribute("aria-valuenow")).toBe("744");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 });
    expect(handle.getAttribute("aria-valuenow")).toBe("540");
    expect(layoutWrites(setItem)).toEqual([]);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 });
    expect(layoutWrites(setItem)).toEqual([expect.objectContaining({ toolsWidth: 540 })]);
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

  test("follow the order and the switches in Settings, and are kept", async () => {
    const { user } = renderApp();
    expect(pages()).toEqual(["Forge", "Bots", "Automations"]);
    await user.click(button("Settings", region("Sidebar")!));
    const group = within(await screen.findByRole("dialog", { name: "General" })).getByRole(
      "group",
      { name: "Entries at the top" },
    );
    const up = within(group).getByRole("button", { name: "Move Forge up" });
    expect(up.getAttribute("aria-disabled")).toBe("true");
    await user.click(within(group).getByRole("button", { name: "Move Automations up" }));
    expect(
      within(group)
        .getAllByRole("switch")
        .map((entry) => entry.getAttribute("aria-label")),
    ).toEqual(["Show Forge", "Show Automations", "Show Bots"]);
    expect(document.activeElement).toBe(
      within(group).getByRole("button", { name: "Move Automations up" }),
    );
    await user.click(within(group).getByRole("switch", { name: "Show Bots" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pages()).toEqual(["Forge", "Automations"]);
    expect(JSON.parse(localStorage.getItem(sidebarEntriesKey)!)).toEqual([
      { id: "forge", shown: true },
      { id: "automations", shown: true },
      { id: "bots", shown: false },
    ]);
    await user.click(button("Settings", region("Sidebar")!));
    const again = within(await screen.findByRole("dialog", { name: "General" })).getByRole(
      "group",
      { name: "Entries at the top" },
    );
    await user.click(within(again).getByRole("switch", { name: "Show Forge" }));
    await user.click(within(again).getByRole("switch", { name: "Show Automations" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
    expect(button("Search", region("Sidebar")!)).toBeTruthy();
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
  const unread = (title: string) => row(title).querySelector("[data-unread]") !== null;

  describe("read marks while a session is shown", () => {
    test("opening an unread session marks it read, and a session that is not shown is never marked", async () => {
      const { user, source, markRead, markSeen } = start([
        session("a", { title: "Open", unread: true }),
        session("b", { title: "Other" }),
      ]);
      await user.click(row("Open"));
      expect(markRead).toHaveBeenCalledWith("a");
      await waitFor(() => expect(unread("Open")).toBe(false));
      act(() => source.put({ sessions: [session("b", { title: "Other", unread: true })] }));
      act(() => void source.write("b", { id: "u", kind: "user", text: "Hello", time: Date.now() }));
      act(() => {
        fireEvent.focus(window);
      });
      expect(markSeen).not.toHaveBeenCalled();
      expect(unread("Other")).toBe(true);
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
      expect(markSeen).toHaveBeenCalledWith("a");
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
  const tabs = () =>
    within(screen.getByRole("tablist", { name: "Tool tabs" }))
      .getAllByRole("tab")
      .map((tab) => tab.textContent);
  const selected = () =>
    screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
      ?.textContent;

  async function start() {
    const app = startGit();
    await showGitTab();
    await openSession("s1");
    return app;
  }

  async function setWidth(width: number) {
    await act(async () => {
      window.innerWidth = width;
      window.dispatchEvent(new Event("resize"));
    });
  }

  test("a tab closes, comes back from + with its letter or from a command, each session keeps its own tabs and width, and Make wide hides the conversation until the same button or Esc", async () => {
    const { user } = await start();
    const tools = () => screen.getByRole("complementary", { name: "Tools" });
    const resize = (key: string) =>
      fireEvent.keyDown(screen.getByRole("separator", { name: "Resize tools pane" }), { key });
    resize("ArrowLeft");
    const widened = tools().style.width;
    expect(widened).not.toBe("680px");
    await user.click(screen.getByRole("tab", { name: "Changes" }));
    await user.click(screen.getByRole("button", { name: "Close Changes" }));
    expect(tabs()).not.toContain("Changes");
    await openSession("s2");
    expect(tabs()).toContain("Changes");
    resize("ArrowRight");
    await openSession("s1");
    expect(tabs()).not.toContain("Changes");
    expect(tools().style.width).toBe(widened);
    await user.click(screen.getByRole("button", { name: "Open a tab" }));
    await screen.findByRole("menuitem", { name: /Changes/ });
    await user.keyboard("c");
    expect(tabs().at(-1)).toBe("Changes");
    expect(selected()).toBe("Changes");
    await user.click(screen.getByRole("tab", { name: "Files" }));
    await user.click(screen.getByRole("button", { name: "Close Files" }));
    await act(async () => showToolsTab("files"));
    expect(tabs()).toContain("Files");
    expect(selected()).toBe("Files");
    const main = () => screen.getByRole("main", { hidden: true });
    await user.click(screen.getByRole("button", { name: "Make wide" }));
    expect(main().hasAttribute("inert")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Show the conversation" }));
    expect(main().hasAttribute("inert")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Make wide" }));
    await user.keyboard("{Escape}");
    expect(main().hasAttribute("inert")).toBe(false);
  });

  test("Git and Pull request are greyed out with the reason where there is no repository", async () => {
    startGit({
      repositories: { s1: null as never, s2: null as never },
      sessions: [session("s1"), session("s2")],
    });
    await showGitTab();
    await openSession("s1");
    const git = await screen.findByRole("tab", { name: "Git" });
    await act(async () => {});
    expect(git.getAttribute("title")).toBe("No Git repository in this project");
    expect(screen.getByRole("tab", { name: "Pull request" }).hasAttribute("data-disabled")).toBe(
      true,
    );
  });

  test("in a narrow window the pane lies over the conversation: Escape closes a menu first, then the pane, and focus returns to its button", async () => {
    const { user } = await start();
    const width = window.innerWidth;
    await setWidth(900);
    const pane = () => screen.queryByRole("complementary", { name: "Tools" });
    expect(
      pane()!.parentElement!.contains(screen.getByRole("separator", { name: "Resize tools pane" })),
    ).toBe(true);
    await user.click(screen.getByRole("tab", { name: "Changes" }));
    await user.click(screen.getByRole("button", { name: "Close Changes" }));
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

  test("a tab moves to the place of another, either way", () => {
    moveToolTab("a", "files", "changes");
    expect(arrangementFor("a").open.slice(0, 3)).toEqual(["git", "files", "changes"]);
    moveToolTab("a", "git", "changes");
    expect(arrangementFor("a").open.slice(0, 3)).toEqual(["files", "changes", "git"]);
  });

  test("the arrangement and width survive a restart, and bad storage reads as the default", () => {
    closeToolTab("a", "browser");
    setToolsWidthFor("a", 512.4);
    resetToolTabs();
    expect(arrangementFor("a")).toEqual({
      open: toolTabs.filter((tab) => tab !== "browser"),
      width: 512,
    });
    localStorage.setItem("whaleshark.toolTabs", "{not json");
    resetToolTabs();
    expect(arrangementFor("a").open).toEqual(toolTabs);
    localStorage.setItem(
      "whaleshark.toolTabs",
      JSON.stringify({ a: { open: ["git", "nope", "git"] } }),
    );
    resetToolTabs();
    expect(arrangementFor("a").open).toEqual(["git"]);
  });
});

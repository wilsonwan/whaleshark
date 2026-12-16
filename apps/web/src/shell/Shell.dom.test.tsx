import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { fakeDesktopWindow, newSessionView, renderApp, setWindowSize } from "../test/app";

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

  test("the instance badge stays in the main bar when the sidebar closes", async () => {
    const { user } = renderApp({ desktop: { instance: { kind: "other", label: "dev-1" } } });
    const badge = () => within(region("Main")!).getByRole("note", { name: "Instance dev-1" });
    expect(badge()).toBeTruthy();
    await user.click(button("Sidebar", region("Sidebar")!));
    expect(badge()).toBeTruthy();
  });

  test("beside an instance badge, the title side of the bar takes the free space and the badge under a third", () => {
    renderApp({ desktop: { instance: { kind: "other", label: "dev-1" } } });
    const note = within(region("Main")!).getByRole("note", { name: "Instance dev-1" });
    const share = note.closest<HTMLElement>("[class*='max-w-[30%]']")!;
    expect(share.classList.contains("max-w-full")).toBe(false);
    const growing = [...share.parentElement!.children].filter((child) =>
      child.classList.contains("flex-1"),
    );
    expect(growing).toHaveLength(1);
    expect(
      growing[0]!.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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
  });

  test("Automations opens from the row below Bots, which is below Forge", async () => {
    const { user } = renderApp();
    const sidebar = region("Sidebar")!;
    const schedules = button("Automations", sidebar);
    expect(button("Forge", sidebar).nextElementSibling).toBe(button("Bots", sidebar));
    expect(button("Bots", sidebar).nextElementSibling).toBe(schedules);
    await user.click(schedules);
    expect(within(region("Main")!).getAllByText("Automations").length).toBeGreaterThan(0);
  });

  test("the sidebar Usage button opens the usage workspace", async () => {
    const { user } = renderApp();
    await user.click(button("Usage", region("Sidebar")!));
    expect(await screen.findByRole("button", { name: "Limits", pressed: true })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Usage" })).toBeNull();
  });

  test("the sidebar has the search button, an empty list and the footer", () => {
    renderApp();
    const sidebar = region("Sidebar")!;
    expect(within(sidebar).getByText("Whaleshark")).toBeTruthy();
    const search = button("Search", sidebar);
    expect(search.textContent).toContain("Ctrl+K");
    expect(search.getAttribute("aria-haspopup")).toBe("dialog");
    expect(search.parentElement?.nextElementSibling).toBe(
      screen.getByRole("navigation", { name: "Pages" }),
    );
    expect(button("Settings", sidebar)).toBeTruthy();
    expect(button("Help", sidebar)).toBeTruthy();
  });

  test("a hidden region is out of reach: it is inert", () => {
    renderApp();
    const tools = document.querySelector('[aria-label="Tools"]')!;
    expect(tools.hasAttribute("inert")).toBe(true);
    expect(tools.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("sidebar", () => {
  test("the main menu precedes the sidebar toggle in both layouts", async () => {
    const { user } = renderApp();
    for (const area of ["Sidebar", "Main"]) {
      const container = region(area)!;
      const menu = button("Main menu", container);
      const toggle = button("Sidebar", container);
      expect(menu.nextElementSibling).toBe(toggle);
      await user.click(menu);
      expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
        "File",
        "Edit",
        "View",
        "Help",
      ]);
      await user.keyboard("{Escape}");
      await user.click(toggle);
    }
  });

  test("its toggle hides it, and the toggle then sits in the centre top bar", async () => {
    const { user } = renderApp();
    const toggle = button("Sidebar", region("Sidebar")!);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    expect(region("Sidebar")).toBeNull();
    const moved = button("Sidebar", region("Main")!);
    expect(moved.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(moved);
    await user.click(moved);
    expect(region("Sidebar")).toBeTruthy();
    expect(within(region("Main")!).queryByRole("button", { name: "Sidebar" })).toBeNull();
  });

  test("Ctrl+B hides and shows it", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>}b{/Control}");
    expect(region("Sidebar")).toBeNull();
    await user.keyboard("{Control>}b{/Control}");
    expect(region("Sidebar")).toBeTruthy();
  });
});

describe("panes", () => {
  test("the tools pane toggle and Ctrl+Alt+B show and hide the tools pane", async () => {
    const { user } = renderApp();
    const toggle = button("Tools pane", region("Main")!);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle);
    const tools = region("Tools")!;
    expect(within(tools).getByText("Open a session to see its Git status")).toBeTruthy();
    expect(button("Tools pane", tools).getAttribute("aria-pressed")).toBe("true");
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(region("Tools")).toBeNull();
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(region("Tools")).toBeTruthy();
  });

  test.each(["Forge", "Automations"])(
    "%s hides the tools pane and greys out its toggle and shortcut, and a session gets it back as left",
    async (page) => {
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
    },
  );

  test("the bottom pane toggle, Ctrl+` and the close button show and hide the bottom pane", async () => {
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
    await user.keyboard("{Control>}`{/Control}");
    expect(region("Bottom pane")).toBeNull();
  });

  test("a toggle shows its command's shortcut in its tooltip", async () => {
    const { user } = renderApp();
    await user.hover(button("Tools pane"));
    const tooltip = await screen.findByText("Ctrl+Alt+B");
    expect(tooltip.closest("kbd")).toBeTruthy();
  });

  test("the tools pane handle moves 16px per arrow key, stops at its limits and resets on double-click", async () => {
    const { user } = renderApp();
    await user.click(button("Tools pane"));
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("680");
    expect(handle.getAttribute("aria-valuemin")).toBe("320");
    expect(handle.getAttribute("aria-valuemax")).toBe(String(1440 - 296 - 400));
    handle.focus();
    await user.keyboard("{ArrowLeft}");
    expect(handle.getAttribute("aria-valuenow")).toBe("696");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(handle.getAttribute("aria-valuenow")).toBe("664");
    for (let press = 0; press < 30; press++) await user.keyboard("{ArrowLeft}");
    expect(handle.getAttribute("aria-valuenow")).toBe("744");
    for (let press = 0; press < 40; press++) await user.keyboard("{ArrowRight}");
    expect(handle.getAttribute("aria-valuenow")).toBe("320");
    expect(getLayout().state.toolsWidth).toBe(320);
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("680");
  });

  test("the bottom pane handle moves 16px per arrow key, stops at its limits and resets on double-click", async () => {
    const { user } = renderApp();
    await user.click(button("Bottom pane"));
    const handle = screen.getByRole("separator", { name: "Resize bottom pane" });
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
    expect(handle.getAttribute("aria-valuemin")).toBe("120");
    expect(handle.getAttribute("aria-valuemax")).toBe("700");
    handle.focus();
    await user.keyboard("{ArrowUp}");
    expect(handle.getAttribute("aria-valuenow")).toBe("256");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(handle.getAttribute("aria-valuenow")).toBe("224");
    for (let press = 0; press < 10; press++) await user.keyboard("{ArrowDown}");
    expect(handle.getAttribute("aria-valuenow")).toBe("120");
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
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

describe("control cluster", () => {
  test("sits in the tools pane's top bar while the tools pane is shown, and in the centre top bar otherwise", async () => {
    const { user } = renderApp();
    const main = region("Main")!;
    expect(button("Bottom pane", main)).toBeTruthy();
    await user.click(button("Tools pane", main));
    const tools = region("Tools")!;
    expect(button("Bottom pane", tools)).toBeTruthy();
    expect(button("Tools pane", tools)).toBeTruthy();
    expect(within(main).queryByRole("button", { name: "Bottom pane" })).toBeNull();
    expect(document.activeElement).toBe(button("Tools pane", tools));
    await user.click(button("Tools pane", tools));
    expect(button("Bottom pane", main)).toBeTruthy();
    expect(document.activeElement).toBe(button("Tools pane", main));
  });
});

describe("window controls", () => {
  test("each control calls the desktop interface", async () => {
    const { window } = fakeDesktopWindow();
    const { user } = renderApp({ desktop: { window } });
    await user.click(button("Minimise"));
    await user.click(button("Maximise"));
    await user.click(button("Close"));
    expect(window.minimise).toHaveBeenCalledOnce();
    expect(window.toggleMaximise).toHaveBeenCalledOnce();
    expect(window.close).toHaveBeenCalledOnce();
  });

  test("the middle control follows maximising and restoring", async () => {
    const { window, report } = fakeDesktopWindow();
    renderApp({ desktop: { window } });
    expect(button("Maximise")).toBeTruthy();
    act(() => report(true));
    expect(button("Restore")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Maximise" })).toBeNull();
    act(() => report(false));
    expect(button("Maximise")).toBeTruthy();
  });

  test("the middle control starts as Restore in a maximised window", async () => {
    const { window, report } = fakeDesktopWindow();
    report(true);
    renderApp({ desktop: { window } });
    expect(await screen.findByRole("button", { name: "Restore" })).toBeTruthy();
  });

  test("move to the tools pane's top bar with the rest of the cluster", async () => {
    const { window } = fakeDesktopWindow();
    const { user } = renderApp({ desktop: { window } });
    expect(button("Close", region("Main")!)).toBeTruthy();
    await user.click(button("Tools pane"));
    expect(button("Close", region("Tools")!)).toBeTruthy();
  });

  test("in the desktop app, the top bars are drag areas", () => {
    const { window } = fakeDesktopWindow();
    renderApp({ desktop: { window } });
    expect(document.querySelectorAll("[data-drag-region]")).toHaveLength(3);
  });

  test.each([
    ["no desktop interface", undefined],
    ["a desktop interface without a window part", {}],
    ["a window part with missing functions", { window: { minimise: () => {} } }],
  ])("are not shown with %s, and the shell still renders", (_name, exposed) => {
    renderApp({ desktop: readDesktop(exposed) });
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

  test("a drag resizes the tools pane and stores the size once, on release", async () => {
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
  });

  test("a drag resizes the bottom pane and stops at its limits", async () => {
    const { user } = renderApp();
    await user.click(button("Bottom pane"));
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
  });

  test("a press without movement stores nothing, so the stored size comes back", () => {
    localStorage.setItem(
      layoutStorageKey,
      JSON.stringify({ sidebar: false, tools: true, toolsWidth: 900 }),
    );
    renderApp({ width: 800 });
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    expect(handle.getAttribute("aria-valuenow")).toBe("400");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 400 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 400 });
    expect(layoutWrites(setItem)).toEqual([]);
    setItem.mockRestore();
    expect(JSON.parse(localStorage.getItem(layoutStorageKey)!)).toMatchObject({ toolsWidth: 900 });
    act(() => setWindowSize(1440));
    expect(handle.getAttribute("aria-valuenow")).toBe("900");
  });

  test("hiding the pane during a drag ends the drag and clears the resizing state", async () => {
    const { user } = renderApp();
    await user.click(button("Tools pane"));
    const handle = screen.getByRole("separator", { name: "Resize tools pane" });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 760 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 740 });
    expect(document.documentElement.dataset.resizing).toBe("vertical");
    await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
    expect(screen.queryByRole("separator", { name: "Resize tools pane" })).toBeNull();
    expect(document.documentElement.dataset.resizing).toBeUndefined();
  });
});

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { closePalette, closeSettings, openPalette, openSettings } from "../shell/overlays";
import { toggleTools } from "../layout/layout";
import { showView } from "../history/history";
import type { PageEvent, PageKey, PageStatus } from "./desktop";
import { readDesktop } from "../desktop/desktop";

const page = (id = "a", title = "Chart", removed = false) => ({
  kind: "page" as const,
  id,
  page: id,
  title,
  size: 6,
  time: 1700000000000,
  removed,
});
const button = (name: string) => screen.getByRole("button", { name });
const tab = (title: string) => screen.getByRole("tab", { name: "Page: " + title });

async function setup(browser = false, items = [page()]) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1"), session("s2")],
    timelines: { s1: items },
  });
  const subscriptions = vi.spyOn(source, "subscribeTimeline");
  let update: (value: PageEvent) => void = () => {};
  const desktop = {
    open: vi.fn<(key: PageKey) => void>(),
    close: vi.fn(),
    focus: vi.fn(),
    place: vi.fn(),
    shortcuts: vi.fn(),
    onChange: (listener: typeof update) => {
      update = listener;
      return () => {
        update = () => {};
      };
    },
  };
  const { user } = renderApp({ source, desktop: browser ? {} : readDesktop({ pages: desktop }) });
  await openSession("s1");
  const current = () => desktop.open.mock.calls.at(-1)![0];
  const report = (
    status: PageStatus | { state: "shortcut"; shortcut: "escape" | number },
    key = current(),
  ) => act(() => update({ ...status, load: key.load }));
  const reset = (items: ReturnType<typeof page>[]) =>
    act(() => {
      for (const [id, listener] of subscriptions.mock.calls)
        if (id === "s1")
          listener.reload({
            items: items.map((item, i) => ({ ...item, seq: i + 1, rev: i + 1 })),
            hasOlder: true,
          });
    });
  return { user, desktop, source, current, report, reset };
}

test("the browser shows a fixed card, reveals titles, and only opens a placeholder", async () => {
  const title = "🦈".repeat(119) + "\u202e";
  const name = "🦈".repeat(119) + "[U+202E]";
  const { source } = await setup(true, [page("a", title)]);
  const open = await screen.findByRole("button", { name: "Open page " + name });
  const card = open.closest("[data-seq]")!;
  expect(card.querySelector("time")).toBeTruthy();
  expect(card.querySelector("svg")).toBeTruthy();
  expect(card.textContent).toContain("Page from agent");
  expect(card.querySelector("[data-hidden-character]")).toBeTruthy();
  fireEvent.click(open);
  expect(tab(name).getAttribute("aria-selected")).toBe("true");
  expect(button("Close page " + name).closest('[role="tab"]')).toBeNull();
  expect(screen.getByText("Pages show in the desktop app.")).toBeTruthy();
  act(() => {
    source.write("s1", page("a", "New"));
  });
  expect(await screen.findByRole("button", { name: "Open page New" })).toBeTruthy();
  expect(tab("New")).toBeTruthy();
  act(() => {
    source.write("s1", page("a", "New", true));
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open page New" })).toBeNull());
  expect(card.textContent).toContain("This page was removed to make room.");
  expect(document.querySelector("iframe")).toBeNull();
});

test("reopening selects the existing tab and the ninth drops the least recently shown", async () => {
  await setup(
    true,
    Array.from({ length: 9 }, (_, i) => page("p" + i, "Page " + i)),
  );
  await screen.findByRole("button", { name: "Open page Page 0" });
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 0, 8]) fireEvent.click(button("Open page Page " + i));
  expect(screen.getByRole("tab", { name: "Browser" })).toBeTruthy();
  expect(screen.getAllByRole("tab")).toHaveLength(11);
  expect(tab("Page 0")).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Page: Page 1" })).toBeNull();
  fireEvent.click(button("Close page Page 8"));
  expect(screen.getAllByRole("tab")).toHaveLength(10);
});

test("the menu opens by id outside fetched history and disables removed pages", async () => {
  const { source, user, current } = await setup();
  const { id, ...summary } = page("b", "Outside");
  const entries = Array.from({ length: 50 }, (_, i) => ({
    ...summary,
    id: id + i,
    title: i ? "Old " + i : "Outside",
    removed: i === 1,
    createdAt: 50 - i,
    updatedAt: 50 - i,
  }));
  vi.spyOn(source, "listPages").mockResolvedValue({ ok: true, value: entries });
  await user.click(await screen.findByRole("button", { name: "Open page Chart" }));
  await user.click(button("Pages"));
  const option = await screen.findByRole("menuitem", { name: "Outside" });
  expect(screen.getAllByRole("menuitem")).toHaveLength(50);
  expect(option.closest(".overflow-y-auto")?.classList.contains("max-h-(--available-height)")).toBe(
    true,
  );
  expect(screen.getByRole("menuitem", { name: "Old 1" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.click(option);
  expect(current().page).toBe("b0");
  expect(tab("Outside")).toBeTruthy();
});

test("a new revision replaces the view even at equal size and title, then removal and restoration", async () => {
  const { source, current, desktop, report } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  const first = current();
  expect(first).toMatchObject({ rev: 1, machine: "local", session: "s1", page: "a" });
  act(() => {
    source.write("s1", page());
  });
  expect(current().rev).toBe(2);
  expect(desktop.close).toHaveBeenCalledWith(first);
  report({ state: "stopped" }, first);
  expect(screen.getByText("Loading…")).toBeTruthy();
  act(() => {
    source.write("s1", page("a", "Chart", true));
  });
  expect(desktop.close).toHaveBeenCalledTimes(2);
  expect(screen.getByText("This page was removed to make room.")).toBeTruthy();
  act(() => {
    source.write("s1", page());
  });
  expect(current().rev).toBe(4);
  fireEvent.click(button("Reload"));
  expect(desktop.open).toHaveBeenCalledTimes(4);
});

test("the page reports each failure without interpreting server text", async () => {
  const { report, desktop } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  for (const [state, message] of [
    ["offline", "Not connected to This computer."],
    ["stopped", "This page stopped."],
    ["blocked", "This page tried to open another address and was stopped."],
    ["unsafe", "Pages cannot be shown safely by this build."],
    ["unresponsive", "This page is not responding."],
  ] as const) {
    report({ state });
    expect(screen.getByText(message)).toBeTruthy();
    if (state === "unresponsive") expect(button("Close")).toBeTruthy();
    fireEvent.click(button("Reload"));
  }
  for (const [code, text] of [
    ["page_removed", "This page was removed to make room."],
    ["unknown_method", "Update the server to show pages."],
    ["not_found", "<b>no page</b>"],
  ]) {
    report({ state: "error", code: code!, message: "<b>no page</b>" });
    expect(screen.getByText(text!)).toBeTruthy();
    fireEvent.click(button(code === "not_found" ? "Try again" : "Reload"));
  }
  expect(desktop.open).toHaveBeenCalledTimes(9);
});

test("hides beneath layers and while another tab is shown, keeps focus in the shell on Escape", async () => {
  const { desktop, user, report, current } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  report({ state: "ready" });
  const check = async (hidden: boolean) =>
    waitFor(() =>
      expect(desktop.place.mock.calls.at(-1)?.[1]).toEqual(
        hidden ? null : expect.objectContaining({ width: expect.any(Number) }),
      ),
    );
  fireEvent.click(button("Focus page"));
  expect(desktop.focus).toHaveBeenCalledWith(current());
  report({ state: "shortcut", shortcut: "escape" });
  expect(document.activeElement).toBe(button("Focus page"));
  for (const [open, close] of [
    [openPalette, () => closePalette()],
    [() => openSettings("general"), closeSettings],
    [toggleTools, toggleTools],
  ] as const) {
    act(() => {
      open();
    });
    await check(true);
    act(() => {
      close();
    });
    await check(false);
  }
  await user.click(button("Pages"));
  await check(true);
  await user.keyboard("{Escape}");
  await check(false);
  fireEvent.click(screen.getByRole("tab", { name: "Git" }));
  await check(true);
  fireEvent.click(tab("Chart"));
  await check(false);
  expect(desktop.open).toHaveBeenCalledOnce();
  expect(desktop.close).not.toHaveBeenCalled();
  expect(document.querySelector("iframe")).toBeNull();
});

test("leaving ends all views, returning reopens the chosen tab and archive forgets it", async () => {
  const { source, desktop, current } = await setup(false, [page(), page("b", "Other")]);
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  fireEvent.click(button("Open page Other"));
  await openSession("s2");
  expect(desktop.close).toHaveBeenCalledTimes(2);
  await openSession("s1");
  expect(tab("Other").getAttribute("aria-selected")).toBe("true");
  expect(desktop.open).toHaveBeenCalledTimes(3);
  expect(current().page).toBe("b");
  act(() => {
    showView({ kind: "new" });
  });
  expect(desktop.close).toHaveBeenCalledTimes(3);
  act(() => source.put({ sessions: [session("s1", { archivedAt: 1 })] }));
  act(() => source.put({ sessions: [session("s1")] }));
  await openSession("s1");
  expect(screen.queryByRole("tab", { name: "Page: Other" })).toBeNull();
});

test("a timeline reset without the page forces a new read and evicted hidden tabs load on selection", async () => {
  const { reset, desktop, current, report } = await setup(false, [page(), page("b", "Other")]);
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  const first = current();
  reset([page("b", "Other")]);
  expect(current().load).toBeGreaterThan(first.load);
  expect(current().rev).toBeUndefined();
  expect(desktop.close).toHaveBeenCalledWith(first);
  const second = current();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Other" }));
  report({ state: "evicted" }, second);
  expect(current().page).toBe("b");
  fireEvent.click(tab("Chart"));
  expect(current().page).toBe("a");
  expect(current().load).toBeGreaterThan(second.load);
});

test("a recognized shortcut reaches the registry and respects the palette", async () => {
  const { desktop, report } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  report({ state: "ready" });
  const keys = desktop.shortcuts.mock.calls.at(-1)![0] as { key: string; ctrl: boolean }[];
  const shortcut = keys.findIndex((k) => k.ctrl && k.key === "k");
  expect(shortcut).toBeGreaterThanOrEqual(0);
  report({ state: "shortcut", shortcut });
  expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
  report({ state: "shortcut", shortcut });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
});

test.each(["blocked", "stopped"] as const)(
  "%s waits for Reload across resets and session changes",
  async (state) => {
    const { desktop, report, reset, source } = await setup();
    fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
    report({ state });
    reset([page()]);
    expect(desktop.open).toHaveBeenCalledOnce();
    reset([]);
    expect(desktop.open).toHaveBeenCalledOnce();
    await openSession("s2");
    await openSession("s1");
    expect(desktop.open).toHaveBeenCalledOnce();
    fireEvent.click(button("Reload"));
    expect(desktop.open).toHaveBeenCalledTimes(2);
    report({ state });
    act(() => {
      source.write("s1", page());
    });
    expect(desktop.open).toHaveBeenCalledTimes(3);
  },
);

test("the view follows the tools pane when the width transition moves its body", async () => {
  const { desktop, report, current } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  const body = screen.getByText("Loading…");
  const tools = body.closest('[data-region="tools"]')!;
  const bounds = vi.spyOn(body, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect(1400, 80, 640, 500));
  report({ state: "ready" });
  expect(desktop.place).toHaveBeenLastCalledWith(current(), {
    x: 1400,
    y: 80,
    width: 640,
    height: 500,
  });
  bounds.mockReturnValue(new DOMRect(760, 80, 640, 500));
  fireEvent.transitionEnd(tools, { propertyName: "width" });
  expect(desktop.place).toHaveBeenLastCalledWith(current(), {
    x: 760,
    y: 80,
    width: 640,
    height: 500,
  });
});

test("a page restored while away opens from the list with its new title", async () => {
  const { source, user, current, desktop } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  act(() => {
    source.write("s1", page("a", "Chart", true));
  });
  expect(screen.getByText("This page was removed to make room.")).toBeTruthy();
  await openSession("s2");
  act(() => {
    source.write("s1", page("a", "Restored"));
  });
  await openSession("s1");
  await user.click(button("Pages"));
  await user.click(await screen.findByRole("menuitem", { name: "Restored" }));
  expect(desktop.open).toHaveBeenCalledTimes(2);
  expect(current().page).toBe("a");
  expect(tab("Restored").getAttribute("aria-selected")).toBe("true");
});

test("selecting a page outside reset history uses the listed title", async () => {
  const { source, user, reset } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  reset([]);
  vi.spyOn(source, "listPages").mockResolvedValue({
    ok: true,
    value: [
      {
        id: "a",
        title: "New title",
        size: 6,
        removed: false,
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  });
  await user.click(button("Pages"));
  await user.click(await screen.findByRole("menuitem", { name: "New title" }));
  expect(tab("New title").getAttribute("aria-selected")).toBe("true");
});

test("reopening focuses the tab and a hidden replacement waits for selection", async () => {
  const { desktop, source, current, user } = await setup(false, [page(), page("b", "Other")]);
  const open = await screen.findByRole("button", { name: "Open page Chart" });
  await user.click(open);
  const first = current();
  await user.click(button("Open page Other"));
  act(() => {
    source.write("s1", page());
  });
  expect(desktop.close).toHaveBeenCalledExactlyOnceWith(first);
  expect(desktop.open).toHaveBeenCalledTimes(2);
  await user.click(open);
  expect(document.activeElement).toBe(tab("Chart"));
  expect(current()).toMatchObject({ page: "a", rev: 3 });
  expect(desktop.open).toHaveBeenCalledTimes(3);
});

test("returning reads the selected page's current title even after removal", async () => {
  const { desktop, source, report, current } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  const old = current();
  act(() => {
    source.write("s1", page("a", "Chart", true));
  });
  await openSession("s2");
  await openSession("s1");
  expect(desktop.open).toHaveBeenCalledTimes(2);
  report({ state: "ready", title: "Back" });
  report({ state: "ready", title: "Old" }, old);
  expect(tab("Back")).toBeTruthy();
});

test("a stopped page opened from the menu stays stopped when its revision first appears in a reset", async () => {
  const { desktop, user, report, reset } = await setup(false, [page(), page("b", "Other")]);
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  await user.click(button("Pages"));
  await user.click(await screen.findByRole("menuitem", { name: "Other" }));
  report({ state: "stopped" });
  reset([page(), page("b", "Other")]);
  expect(desktop.open).toHaveBeenCalledTimes(2);
  expect(screen.getByText("This page stopped.")).toBeTruthy();
});

test.each([
  { state: "removed" },
  { state: "error", code: "page_removed", message: "Removed" },
] as const)("a listed page can be read again after a $state reply", async (status) => {
  const { desktop, user, report } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open page Chart" }));
  report(status);
  await user.click(button("Pages"));
  await user.click(await screen.findByRole("menuitem", { name: "Chart" }));
  expect(desktop.open).toHaveBeenCalledTimes(2);
});

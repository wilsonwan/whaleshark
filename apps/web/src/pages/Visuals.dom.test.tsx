import { folderCommandId } from "../commands";
import { stubTerminalScreen, typingInTerminal } from "../test/terminal-screen";
import { createAgentSource, deferred } from "../test/agents";
import { writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { readDesktop } from "../desktop/desktop";
import { showView } from "../history/history";
import { uncoverChat } from "../layout";
import { getLayout } from "../layout/layout";
import { openThread } from "../sessions";
import { getToolsTab, selectToolsTab } from "../shell";
import { createMockSource } from "../sessions/mock";
import { renderApp, setWindowSize } from "../test/app";
import { friends, missionId } from "../test/missions";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import tokens from "../theme/tokens.css?raw";
import type { DesktopPages, PageEvent, PageKey, PageStatus } from "./desktop";
import { maxBeside, maxLive } from "./visuals";

beforeEach(useFastClock);

const page = (id = "a", title = "Chart", removed = false) => ({
  kind: "page" as const,
  id,
  page: id,
  title,
  size: 6,
  time: 1700000000000,
  removed,
});
const many = (count: number) => Array.from({ length: count }, (_, i) => page("p" + i, "Page " + i));

const visual = (title = "Chart") => screen.getByRole("figure", { name: "Visual: " + title });
const button = (name: string, within_ = visual()) => within(within_).getByRole("button", { name });
const tab = (title = "Chart") => screen.queryByRole("tab", { name: "Visual: " + title });

type Report =
  | Omit<Extract<PageEvent, { state: "selection" }>, "load">
  | PageStatus
  | { state: "attach"; url: string }
  | { state: "height"; height: number };

function fakePages() {
  const listeners = new Set<(value: PageEvent) => void>();
  return {
    tell: (event: PageEvent) => {
      for (const listener of listeners) listener(event);
    },
    open: vi.fn<(key: PageKey) => void>(),
    close: vi.fn<(key: PageKey) => void>(),
    whole: vi.fn<(key: PageKey, whole: boolean) => void>(),
    style: vi.fn<DesktopPages["style"]>(),
    shortcuts: vi.fn(),
    capture: vi.fn(),
    element: vi.fn(),
    onChange: (listener: (value: PageEvent) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

async function setup(
  items = [page()],
  browser = false,
  source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1"), session("s2")],
    timelines: { s1: items },
  }),
) {
  const subscriptions = vi.spyOn(source, "subscribeTimeline");
  const desktop = fakePages();
  const { user } = renderApp({ source, desktop: browser ? {} : readDesktop({ pages: desktop }) });
  await openSession("s1");
  await screen.findAllByRole("figure");
  const opened = () => desktop.open.mock.calls.map(([key]) => key);
  const current = (id = "a") => opened().findLast((key) => key.page === id)!;
  const loaded = (count: number) => waitFor(() => expect(opened()).toHaveLength(count));
  const report = (event: Report | { state: "shortcut"; shortcut: "escape" | number }, id = "a") =>
    act(() => desktop.tell({ ...event, load: current(id).load } as PageEvent));
  /** Shows a page as the desktop does, and gives the element it runs in. */
  const show = async (height = 300, id = "a") => {
    report({ state: "attach", url: "whaleshark-page://" + id }, id);
    report({ state: "ready", height }, id);
    const element = document.querySelector(`webview[src="whaleshark-page://${id}"]`)!;
    await waitFor(() =>
      expect(element.closest("[data-visual]")!.querySelector('[role="status"]')).toBeNull(),
    );
    return element as HTMLElement;
  };
  const reset = (next: ReturnType<typeof page>[]) =>
    act(() => {
      for (const [id, listener] of subscriptions.mock.calls)
        if (id === "s1")
          listener.reload({
            items: next.map((item, i) => ({ ...item, seq: i + 1, rev: i + 1 })),
            hasOlder: true,
          });
    });
  const write = (item: ReturnType<typeof page>) =>
    act(() => {
      source.write("s1", item);
    });
  const choose = async (name: string, from = visual()) => {
    await user.click(button("More about this visual", from));
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  return { user, desktop, source, opened, current, loaded, report, show, reset, write, choose };
}

const frame = (element: HTMLElement) =>
  element.closest<HTMLElement>(".overflow-hidden")!.style.height;

test("the browser shows only a quiet line with the title", async () => {
  const title = "🦈".repeat(119) + "\u202e";
  const { write } = await setup([page("a", title)], true);
  const line = visual("🦈".repeat(119) + "[U+202E]");
  expect(line.textContent).toContain("Visuals show in the desktop app and on the phone.");
  expect(line.querySelector("[data-hidden-character]")).toBeTruthy();
  expect(within(line).queryByRole("button")).toBeNull();
  write(page("a", "New"));
  expect(await screen.findByRole("figure", { name: "Visual: New" })).toBeTruthy();
  write(page("a", "New", true));
  await waitFor(() =>
    expect(visual("New").textContent).toContain("This visual was removed to make room."),
  );
  expect(document.querySelector("webview,iframe")).toBeNull();
});

const versioned = (version: number, versions = version, title = "Chart") => ({
  ...page("a", title),
  version,
  versions,
});
const steps = (from = visual()) => within(from).queryByRole("group", { name: "Versions" });
const isDisabled = (name: string) => button(name).getAttribute("aria-disabled") === "true";

test("a visual with one version, or from an older server, shows no steps", async () => {
  const { loaded, write, current } = await setup();
  await loaded(1);
  expect(steps()).toBeNull();
  write(versioned(1));
  expect(steps()).toBeNull();
  expect(current().version).toBeUndefined();
});

test("the arrows step through the versions, in the reply and in full screen", async () => {
  const { user, loaded, current, show, report, choose } = await setup([versioned(5, 3)]);
  await loaded(1);
  await show();
  expect(steps()!.textContent).toBe("3 of 3");
  expect([isDisabled("Earlier version"), isDisabled("Later version")]).toEqual([false, true]);
  await user.click(button("Earlier version"));
  await loaded(2);
  expect(current().version).toBe(4);
  report({ state: "attach", url: "whaleshark-page://a" });
  report({ state: "ready", height: 200, title: "Old chart" });
  expect(steps(visual("Old chart"))!.textContent).toBe("2 of 3");
  await user.click(button("Full screen", visual("Old chart")));
  const dialog = await screen.findByRole("dialog");
  await user.click(button("Earlier version", dialog));
  expect(current().version).toBe(3);
  expect(steps(dialog)!.textContent).toBe("1 of 3");
  await user.click(button("Earlier version", dialog));
  await loaded(3);
  await user.click(button("Later version", dialog));
  await user.click(button("Later version", dialog));
  expect(current().version).toBeUndefined();
  expect(await screen.findByRole("dialog", { name: "Visual: Chart" })).toBe(dialog);
  await choose("Reload", dialog);
  expect(current().version).toBeUndefined();
});

test("a new version shows at once, but not to a person who looks at an older one", async () => {
  const { user, loaded, current, show, write, desktop } = await setup([versioned(2)]);
  await loaded(1);
  await show();
  write(versioned(3));
  await loaded(2);
  expect(steps()!.textContent).toBe("3 of 3");
  await user.click(button("Earlier version"));
  await loaded(3);
  const old = await show();
  desktop.close.mockClear();
  write(versioned(4, 4, "New chart"));
  await waitFor(() => expect(steps()!.textContent).toBe("2 of 4"));
  expect(old.isConnected).toBe(true);
  expect(desktop.close).not.toHaveBeenCalled();
  await loaded(3);
  await user.click(button("Later version"));
  await user.click(button("Later version"));
  expect(current().version).toBeUndefined();
  expect(await screen.findByRole("figure", { name: "Visual: New chart" })).toBeTruthy();
  expect(steps(visual("New chart"))!.textContent).toBe("4 of 4");
});

test("losing an older version leaves the newest running, and moves a person off it", async () => {
  const { user, loaded, current, show, write } = await setup([versioned(3)]);
  await loaded(1);
  const newest = await show();
  write(versioned(3, 2));
  await waitFor(() => expect(steps()!.textContent).toBe("2 of 2"));
  expect(newest.isConnected).toBe(true);
  await user.click(button("Earlier version"));
  await loaded(2);
  write(versioned(12, 10));
  await loaded(3);
  expect(current().version).toBe(3);
  expect(steps()!.textContent).toBe("1 of 10");
  write(versioned(12, 1));
  await loaded(4);
  expect(current().version).toBeUndefined();
  expect(steps()).toBeNull();
});

test("a version the server no longer has gives way to the newest", async () => {
  const { user, loaded, current, report } = await setup([versioned(2)]);
  await loaded(1);
  await user.click(button("Earlier version"));
  await loaded(2);
  report({ state: "error", code: "not_found", message: "gone" });
  await loaded(3);
  expect(current().version).toBeUndefined();
  expect(steps()!.textContent).toBe("2 of 2");
});

test("going back to an older version makes it the newest, and the page keeps running", async () => {
  const { user, loaded, current, show, choose, source, opened } = await setup([versioned(3)]);
  const restore = vi.spyOn(source, "restorePage");
  await loaded(1);
  await user.click(button("More about this visual"));
  await screen.findByRole("menuitem", { name: "Reload" });
  expect(screen.queryByRole("menuitem", { name: "Go back to this one" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(button("Earlier version"));
  await user.click(button("Earlier version"));
  await loaded(3);
  const element = await show();
  await choose("Go back to this one");
  expect(restore).toHaveBeenCalledExactlyOnceWith("s1", "a", 1);
  await waitFor(() => expect(steps()!.textContent).toBe("4 of 4"));
  expect(element.isConnected).toBe(true);
  expect(opened()).toHaveLength(3);
  await choose("Reload");
  expect(current().version).toBeUndefined();
});

test("going back twice before the server answers makes one new version", async () => {
  const { user, choose, source } = await setup([versioned(2)]);
  const restore = vi.spyOn(source, "restorePage").mockReturnValue(new Promise(() => {}));
  await user.click(button("Earlier version"));
  await choose("Go back to this one");
  await choose("Go back to this one");
  expect(restore).toHaveBeenCalledOnce();
});

test("a refused go-back says why, until the person steps on", async () => {
  const { user, choose, source } = await setup([versioned(2)]);
  vi.spyOn(source, "restorePage").mockResolvedValue({
    ok: false,
    failure: { message: "No room.\u202e" },
  } as Awaited<ReturnType<typeof source.restorePage>>);
  await user.click(button("Earlier version"));
  await choose("Go back to this one");
  expect((await within(visual()).findByRole("alert")).textContent).toBe(
    "Could not go back to this one. No room.[U+202E]",
  );
  expect(steps()!.textContent).toBe("1 of 2");
  await user.click(button("Later version"));
  expect(within(visual()).queryByRole("alert")).toBeNull();
});

test("a visual loads by itself in the reply, waits quietly and takes the page's height", async () => {
  const { loaded, current, report, desktop } = await setup();
  await loaded(1);
  expect(current()).toMatchObject({ machine: "local", session: "s1", page: "a", rev: 1 });
  expect(desktop.whole).toHaveBeenLastCalledWith(current(), false);
  expect(within(visual()).getByRole("status").textContent).toBe("Loading visual");
  report({ state: "attach", url: "whaleshark-page://a" });
  const element = visual().querySelector("webview") as HTMLElement;
  expect(element.getAttribute("partition")).toBe("agent-pages");
  expect(element.getAttribute("aria-label")).toBe("Visual: Chart");
  report({ state: "ready", height: 300 });
  await waitFor(() => expect(within(visual()).queryByRole("status")).toBeNull());
  expect(frame(element)).toBe("300px");
  expect(within(visual()).queryByRole("button", { name: "Show all" })).toBeNull();
  report({ state: "height", height: 520 });
  expect(frame(element)).toBe("520px");
  expect(within(visual()).queryByRole("button", { name: "Show all" })).toBeNull();
  report({ state: "height", height: 521 });
  expect(frame(element)).toBe("460px");
  expect(button("Show all")).toBeTruthy();
});

test.each(["Full screen", "Show all"])(
  "%s shows the same running page over the window, and Escape in the page brings it back",
  async (name) => {
    const { loaded, show, report, desktop, current } = await setup();
    await loaded(1);
    const element = await show(900);
    fireEvent.click(button(name));
    const dialog = await screen.findByRole("dialog", { name: "Visual: Chart" });
    expect(dialog.contains(element)).toBe(true);
    expect(desktop.whole).toHaveBeenLastCalledWith(current(), true);
    expect(button("Close", dialog)).toBeTruthy();
    expect(button("More about this visual", dialog)).toBeTruthy();
    report({ state: "shortcut", shortcut: "escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(visual().contains(element)).toBe(true);
    expect(desktop.whole).toHaveBeenLastCalledWith(current(), false);
    await waitFor(() => expect(document.activeElement).toBe(button("Full screen")));
    expect(desktop.open).toHaveBeenCalledOnce();
    expect(desktop.close).not.toHaveBeenCalled();
  },
);

test("a reply stays unread behind a full-screen visual", async () => {
  const { loaded, show, source, user } = await setup();
  await loaded(1);
  await show();
  fireEvent.click(button("Full screen"));
  const dialog = await screen.findByRole("dialog");
  const seen = vi.spyOn(source, "markSeen");
  act(() => source.put({ sessions: [session("s1", { unread: true })] }));
  expect(seen).not.toHaveBeenCalled();
  await user.click(button("Close", dialog));
  await waitFor(() => expect(seen).toHaveBeenCalledWith("s1"));
});

test("full screen closes with its button and with Escape in the app", async () => {
  const { loaded, show, user } = await setup();
  await loaded(1);
  await show();
  for (const close of [
    () => user.click(button("Close", screen.getByRole("dialog"))),
    () => user.keyboard("{Escape}"),
  ]) {
    fireEvent.click(button("Full screen"));
    await screen.findByRole("dialog");
    await close();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
});

test("a visual moves beside the conversation and back while it keeps running", async () => {
  const { loaded, show, desktop, current, choose } = await setup();
  await loaded(1);
  const element = await show();
  const before = getLayout().state.tools;
  await choose("Open beside");
  expect(tab()!.getAttribute("aria-selected")).toBe("true");
  const [reply, beside] = screen.getAllByRole("figure", { name: "Visual: Chart" });
  expect(reply!.textContent).toBe("Open beside the conversationBring it back");
  expect(beside!.contains(element)).toBe(true);
  expect(desktop.whole).toHaveBeenLastCalledWith(current(), true);
  await waitFor(() => expect(document.activeElement).toBe(button("Full screen", beside)));
  fireEvent.click(button("Bring it back", reply));
  expect(visual().contains(element)).toBe(true);
  expect(tab()).toBeNull();
  expect(getLayout().state.tools).toBe(before);
  await waitFor(() => expect(document.activeElement).toBe(button("Full screen")));
  await choose("Open beside");
  fireEvent.click(screen.getByRole("button", { name: "Close visual Chart" }));
  expect(visual().contains(element)).toBe(true);
  expect(desktop.open).toHaveBeenCalledOnce();
  expect(desktop.close).not.toHaveBeenCalled();
});

test("a visual beside the conversation goes full screen and back beside", async () => {
  const { loaded, show, report, choose } = await setup();
  await loaded(1);
  const element = await show();
  await choose("Open beside");
  const beside = () => screen.getAllByRole("figure", { name: "Visual: Chart" })[1]!;
  fireEvent.click(button("Full screen", beside()));
  expect((await screen.findByRole("dialog")).contains(element)).toBe(true);
  report({ state: "shortcut", shortcut: "escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(beside().contains(element)).toBe(true);
});

test("the menu holds what it should, beside and in the reply, and reloads", async () => {
  const { loaded, show, user, choose, desktop, current } = await setup();
  await loaded(1);
  await show();
  const names = async (from: HTMLElement) => {
    await user.click(button("More about this visual", from));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    return items;
  };
  expect(await names(visual())).toEqual(["Open beside", "Reload", "Other visuals"]);
  const first = current();
  await choose("Reload");
  expect(desktop.close).toHaveBeenCalledExactlyOnceWith(first);
  expect(desktop.open).toHaveBeenCalledTimes(2);
  await choose("Open beside");
  expect(await names(screen.getAllByRole("figure", { name: "Visual: Chart" })[1]!)).toEqual([
    "Reload",
    "Other visuals",
  ]);
});

test("a press in a visual closes an open menu", async () => {
  const { loaded, show, user } = await setup();
  await loaded(1);
  const element = await show();
  await user.click(button("More about this visual"));
  await screen.findAllByRole("menuitem");
  fireEvent.focus(element);
  await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
});

test("the menu opens the session's other visuals beside, also outside fetched history", async () => {
  const { source, user, loaded, opened } = await setup();
  await loaded(1);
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
  await user.click(button("More about this visual"));
  await user.click(await screen.findByRole("menuitem", { name: "Other visuals" }));
  const option = await screen.findByRole("menuitem", { name: "Outside" });
  expect(screen.getByRole("menuitem", { name: "Old 1" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  act(() => option.focus());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(tab("Outside")?.getAttribute("aria-selected")).toBe("true"));
  await loaded(2);
  expect(opened().at(-1)!.page).toBe("b0");
});

test("a new revision replaces the page in place, and removal says so", async () => {
  const { write, loaded, show, desktop, current, report } = await setup();
  await loaded(1);
  const element = await show(300);
  const first = current();
  write(page());
  await loaded(2);
  expect(current().rev).toBe(2);
  expect(desktop.close).toHaveBeenCalledExactlyOnceWith(first);
  expect(element.isConnected).toBe(false);
  const room = within(visual()).getByRole("status").parentElement!;
  expect(frame(room)).toBe("300px");
  await show(310);
  write(page("a", "Chart", true));
  expect(visual().textContent).toContain("This visual was removed to make room.");
  expect(document.querySelector("webview")).toBeNull();
  write(page());
  await loaded(3);
  report({ state: "error", code: "page_removed", message: "Removed" });
  expect(visual().textContent).toContain("This visual was removed to make room.");
});

test.each(["stopped", "blocked", "unresponsive"] as const)(
  "a page that is %s shows one calm box, and only a person tries again",
  async (state) => {
    const { loaded, show, report, reset, opened } = await setup();
    await loaded(1);
    await show();
    report({ state });
    expect(within(visual()).getByRole("status").textContent).toBe(
      "This visual did not load.Try again",
    );
    expect(document.querySelector("webview")).toBeNull();
    reset([page()]);
    await openSession("s2");
    await openSession("s1");
    await act(async () => {});
    expect(opened()).toHaveLength(1);
    fireEvent.click(button("Try again"));
    expect(opened()).toHaveLength(2);
  },
);

test.each([
  [{ state: "unsafe" }, /^Visuals cannot be shown safely by this build\.$/],
  [{ state: "offline" }, /^Not connected to .+\.$/],
  [
    { state: "error", code: "unknown_method", message: "<b>x</b>" },
    /^The server is too old to show visuals\.$/,
  ],
  [
    { state: "error", code: "not_found", message: "<b>x</b>" },
    /^This visual did not load\.Try again$/,
  ],
] as const)("the box for %j has its own words and never the server's", async (event, text) => {
  const { loaded, report } = await setup();
  await loaded(1);
  report(event);
  expect(within(visual()).getByRole("status").textContent).toMatch(text);
});

test("an interrupted visual loads when the connection resumes without a timeline reset", async () => {
  const source = createAgentSource({ sessions: [session("s1")], timelines: { s1: [page()] } });
  const { loaded, report, show } = await setup([page()], false, source);
  await loaded(1);
  act(source.disconnect);
  report({ state: "offline" });
  act(() => source.reconnect());
  await loaded(2);
  await show();
});

test("a visual that was offline loads once the conversation is back", async () => {
  const { loaded, report, reset } = await setup();
  await loaded(1);
  report({ state: "offline" });
  reset([page()]);
  await loaded(2);
});

test("only a few visuals run at once, and one let go keeps its height", async () => {
  const { loaded, opened, show, report, desktop } = await setup(many(maxLive + 3));
  await loaded(maxLive);
  const { page: first } = opened()[0]!;
  const element = await show(333, first);
  const title = first.replace("p", "Page ");
  report({ state: "evicted" }, first);
  expect(element.isConnected).toBe(false);
  expect(frame(within(visual(title)).getByRole("status"))).toBe("333px");
  await loaded(maxLive + 1);
  const running = opened().length - desktop.close.mock.calls.length;
  expect(running).toBeLessThanOrEqual(maxLive + 1);
});

test("a visual beside or full screen is never let go", async () => {
  const { loaded, opened, choose, desktop, show } = await setup(many(maxLive + 3));
  await loaded(maxLive);
  for (let i = 0; i < maxBeside; i++) await choose("Open beside", visual("Page " + i));
  const beside = Array.from({ length: maxBeside }, (_, i) => "p" + i);
  await waitFor(() =>
    expect(opened().map((key) => key.page)).toEqual(expect.arrayContaining(beside)),
  );
  await show(300, "p8").catch(() => {});
  const closed = desktop.close.mock.calls.map(([key]) => key.page);
  for (const id of beside) expect(closed).not.toContain(id);
  await choose("Open beside", visual("Page 4"));
  expect(tab("Page 0")).toBeNull();
  expect(tab("Page 1")).toBeTruthy();
});

test("leaving a session stops its visuals, and coming back starts them again", async () => {
  const { loaded, choose, desktop, source } = await setup([page(), page("b", "Other")]);
  await loaded(2);
  await choose("Open beside", visual("Other"));
  await openSession("s2");
  expect(desktop.close).toHaveBeenCalledTimes(2);
  await openSession("s1");
  await loaded(4);
  expect(tab("Other")!.getAttribute("aria-selected")).toBe("true");
  act(() => showView({ kind: "new" }));
  expect(desktop.close).toHaveBeenCalledTimes(4);
  act(() => source.put({ sessions: [session("s1", { archivedAt: 1 })] }));
  act(() => source.put({ sessions: [session("s1")] }));
  await openSession("s1");
  expect(tab("Other")).toBeNull();
});

test("an app shortcut pressed in a page works as in the app", async () => {
  const { loaded, show, report, desktop } = await setup();
  await loaded(1);
  await show();
  const keys = desktop.shortcuts.mock.calls.at(-1)![0] as { key: string; ctrl: boolean }[];
  const shortcut = keys.findIndex((k) => k.ctrl && k.key === "k");
  expect(shortcut).toBeGreaterThanOrEqual(0);
  report({ state: "shortcut", shortcut });
  expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
  report({ state: "shortcut", shortcut });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
  report({ state: "shortcut", shortcut: "escape" });
  expect(document.activeElement).toBe(button("Full screen"));
});

test("a visual can run a folder command that arrives after the page opened", async () => {
  stubTerminalScreen();
  writeSavedSetting("keyboard.shortcuts", { [folderCommandId("local", "Build")]: "Ctrl+Shift+U" });
  const { loaded, show, desktop, report, source } = await setup();
  await loaded(1);
  await show();
  act(() =>
    source.put({ projects: [{ ...project("p1"), commands: [{ name: "Build", line: "make" }] }] }),
  );
  const keys = desktop.shortcuts.mock.calls.at(-1)![0] as Parameters<DesktopPages["shortcuts"]>[0];
  const shortcut = keys.findIndex((k) => k.ctrl && k.shift && k.key === "u");
  expect(shortcut).toBeGreaterThanOrEqual(0);
  report({ state: "shortcut", shortcut });
  expect((await typingInTerminal())?.getAttribute("aria-label")).toBe("Build");
});

test("open pages register a changed shortcut and drop the old one", async () => {
  const { loaded, show, desktop, report } = await setup();
  await loaded(1);
  await show();
  act(() =>
    writeSavedSetting("keyboard.shortcuts", {
      "palette.open": "Ctrl+J",
      "terminal.next": "Ctrl+U",
    }),
  );
  const keys = desktop.shortcuts.mock.calls.at(-1)![0] as {
    key: string;
    ctrl: boolean;
    alt: boolean;
  }[];
  expect(keys.some((k) => k.ctrl && !k.alt && k.key === "u")).toBe(false);
  expect(keys.some((k) => k.ctrl && k.key === "k")).toBe(false);
  report({ state: "shortcut", shortcut: keys.findIndex((k) => k.ctrl && k.key === "j") });
  expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
});

test("a change of the app's look reaches pages at once, without a new load", async () => {
  const { loaded, show, desktop } = await setup();
  await loaded(1);
  await show();
  const schemes = () => desktop.style.mock.calls.at(-1)!.map((style) => style.scheme);
  act(() => writeSavedSetting("theme", "dark"));
  expect(schemes()).toEqual(["dark", "light"]);
  act(() => writeSavedSetting("theme", "light"));
  expect(schemes()).toEqual(["light", "dark"]);
  expect(desktop.open).toHaveBeenCalledOnce();
});

test("a page gets both local subsets of each chosen font and drops them for system fonts", async ({
  onTestFinished,
}) => {
  const sheet = document.createElement("style");
  sheet.textContent = tokens;
  document.head.append(sheet);
  onTestFinished(() => sheet.remove());
  const { loaded, desktop } = await setup();
  await loaded(1);
  const families = async () => {
    await act(() => vi.dynamicImportSettled());
    return desktop.style.mock.calls.at(-1)![0].faces.map((face) => face.family);
  };
  expect(await families()).toEqual([
    "Geist Variable",
    "Geist Variable",
    "Geist Mono Variable",
    "Geist Mono Variable",
  ]);
  act(() => writeSavedSetting("codeFont", "jetbrains-mono"));
  expect(await families()).toEqual([
    "Geist Variable",
    "Geist Variable",
    "JetBrains Mono Variable",
    "JetBrains Mono Variable",
  ]);
  act(() => writeSavedSetting("font", "system"));
  expect(await families()).toEqual(["JetBrains Mono Variable", "JetBrains Mono Variable"]);
  act(() => writeSavedSetting("codeFont", "system"));
  expect(await families()).toEqual([]);
  expect(desktop.open).toHaveBeenCalledOnce();
});

test("a live page supplies only selected text, and the app names it in the draft", async () => {
  const { show, user, report, source, loaded } = await setup();
  const send = vi.spyOn(source, "send");
  await loaded(1);
  await show();
  const words = { text: "One\nTwo", x: 0.4, top: 0.3, bottom: 0.5 };
  report({ state: "selection", words: { ...words, x: 2 } });
  expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
  report({ state: "selection", words });
  expect(screen.getByRole("button", { name: "Ask in side chat" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Ask about this" }));
  expect(screen.getByRole("group", { name: "Words from the page “Chart”" })).toBeTruthy();
  await user.type(screen.getByLabelText("Message"), "Why?{Enter}");
  expect(send).toHaveBeenCalledWith(
    "s1",
    "From the page “Chart”:\n\n> One\n> Two\n\nWhy?",
    "start",
  );
});

async function reviewPrototype(at: Awaited<ReturnType<typeof setup>>) {
  const { source, user } = at;
  act(() => {
    source.write("s1", {
      kind: "proof",
      id: "p",
      proof: "preview",
      title: "Try the graph",
      time: 1700000001000,
      advice: "Try the filters",
      state: "ready",
      shows: { kind: "prototype", page: "a" },
    });
  });
  await user.click(await screen.findByRole("button", { name: "Review Try the graph" }));
}

async function beforeHistory(chart: ReturnType<typeof page>) {
  const messages = Array.from({ length: 49 }, (_, i) => ({
    kind: "user" as const,
    id: "u" + i,
    text: "Message " + i,
    time: 1700000000000 + i,
  }));
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1")],
    timelines: { s1: [chart, ...messages, page("b", "Map")] },
  });
  const at = await setup([], false, source);
  expect(screen.queryByRole("figure", { name: "Visual: Chart" })).toBeNull();
  return at;
}

async function reviewBeforeHistory() {
  const at = await beforeHistory(versioned(3));
  await reviewPrototype(at);
  await waitFor(() => expect(at.current()).toBeDefined());
  at.report({ state: "ready", height: 300 });
  await at.user.click(button("Close", screen.getByRole("dialog", { name: "Try the graph" })));
  return at;
}

function scrollBack() {
  const region = screen.getByRole("region", { name: "Conversation" });
  Object.defineProperties(region, {
    scrollHeight: { value: 5000 },
    clientHeight: { value: 500 },
  });
  fireEvent.wheel(region, { deltaY: -100 });
  fireEvent.scroll(region);
}

test("a visual fetched after prototype review can step through its versions", async () => {
  const { user, current } = await reviewBeforeHistory();
  scrollBack();
  await screen.findByRole("figure", { name: "Visual: Chart" });
  expect(steps()?.textContent).toBe("3 of 3");
  await user.click(button("Earlier version"));
  expect(current().version).toBe(2);
  expect(steps()?.textContent).toBe("2 of 3");
  await user.click(button("Later version"));
  expect(current().version).toBeUndefined();
  expect(steps()?.textContent).toBe("3 of 3");
});

async function openChartBeside({ user }: Awaited<ReturnType<typeof setup>>) {
  await user.click(button("More about this visual", visual("Map")));
  await user.click(await screen.findByRole("menuitem", { name: "Other visuals" }));
  const option = await screen.findByRole("menuitem", { name: "Chart" });
  act(() => option.focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("tab", { name: "Visual: Chart" });
}

test("loading older history keeps an unversioned visual running beside the conversation", async () => {
  const at = await beforeHistory(page());
  await openChartBeside(at);
  await at.loaded(2);
  const chart = await at.show();
  const first = at.current();
  scrollBack();
  await screen.findByText("Open beside the conversation");
  expect(chart.isConnected).toBe(true);
  expect(at.desktop.close).not.toHaveBeenCalledWith(first);
  await at.choose("Reload", chart.closest<HTMLElement>("figure")!);
  await at.loaded(3);
  const reloaded = at.current();
  expect(reloaded.rev).toBe(1);
  at.write(page());
  await at.loaded(4);
  expect(at.desktop.close).toHaveBeenCalledWith(reloaded);
  expect(at.current().rev).toBeGreaterThan(1);
});

test("Other visuals supplies the versions of a page first seen in a prototype", async () => {
  await openChartBeside(await reviewBeforeHistory());
  expect(screen.queryByRole("group", { name: "Versions" })?.textContent).toBe("3 of 3");
});

test("a selection in a prototype closes the review and opens the session's side chat", async () => {
  const at = await setup();
  const { user, report, loaded, show } = at;
  await loaded(1);
  await show();
  await reviewPrototype(at);
  report({ state: "selection", words: { text: "Product", x: 0.5, top: 0.2, bottom: 0.3 } });
  const review = screen.getByRole("dialog", { name: "Try the graph" });
  await user.click(within(review).getByRole("button", { name: "Ask in side chat" }));
  const side = await screen.findByRole("region", { name: "Side chat" });
  expect(
    within(side).getByRole("group", { name: "Words from the page “Chart”" }).textContent,
  ).toContain("Product");
  expect(screen.queryByRole("dialog", { name: "Try the graph" })).toBeNull();
});

test("asking from a wide page restores the conversation", async () => {
  const { user, loaded, show, choose, report } = await setup();
  await loaded(1);
  await show();
  await choose("Open beside");
  await user.click(screen.getByRole("button", { name: "Make wide" }));
  report({ state: "selection", words: { text: "River", x: 0.5, top: 0.2, bottom: 0.3 } });
  await user.click(screen.getByRole("button", { name: "Ask about this" }));
  expect(screen.getByRole("main", { hidden: true }).hasAttribute("inert")).toBe(false);
  await waitFor(() =>
    expect(document.activeElement === screen.getByLabelText("Message")).toBe(true),
  );
});

test.each([
  ["Ask about this", "Message"],
  ["Ask in side chat", "Ask a quick question"],
])("%s keeps focus in the requested chat after full screen closes", async (action, field) => {
  const { user, loaded, show, report } = await setup();
  await loaded(1);
  const element = await show();
  element.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 600, 300);
  fireEvent.click(button("Full screen"));
  const dialog = await screen.findByRole("dialog");
  const closing = deferred<void>();
  Object.defineProperty(dialog, "animate", {
    value: () => ({ finished: closing.promise, cancel: vi.fn() }),
  });
  report({ state: "selection", words: { text: "River", x: 0.5, top: 0.2, bottom: 0.3 } });
  await user.click(button(action, dialog));
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByRole("dialog")).toBe(dialog);
  await act(async () => closing.resolve());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(document.activeElement === screen.getByLabelText(field)).toBe(true);
  expect(screen.getByRole("group", { name: "Words from the page “Chart”" }).textContent).toContain(
    "River",
  );
});

describe("in a project", () => {
  const thread = { kind: "mission", machine: "local", id: missionId } as const;
  const part = (name: string) => name.padEnd(22, "_");
  const inside = (id: string) =>
    within(document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!);
  const show = (id: string) => fireEvent.click(inside(id).getAllByText("Show here")[0]!);

  /** Keeps what runs as the desktop does, which ends the pages of every other session. */
  async function open(
    chat: ReturnType<typeof page>[],
    laptop: ReturnType<typeof page>[],
    { sample, mission } = friends(),
  ) {
    const source = createMockSource(
      { ...sample, timelines: { ...sample.timelines, chat, laptop } },
      { missions: [mission] },
    );
    const desktop = fakePages();
    const running = new Map<string, PageKey>();
    let opened = 0;
    desktop.open.mockImplementation((key) => {
      opened++;
      for (const [id, other] of running) if (other.session !== key.session) running.delete(id);
      running.set(key.page, key);
      expect(running.size).toBeLessThanOrEqual(maxLive);
    });
    desktop.close.mockImplementation((key) => {
      if (running.get(key.page)?.load === key.load) running.delete(key.page);
    });
    const { user } = renderApp({ source, desktop: readDesktop({ pages: desktop }) });
    act(() => showView({ ...thread, thread: part("laptop") }));
    await waitFor(() =>
      expect(screen.getAllByRole("figure")).toHaveLength(chat.length + laptop.length),
    );
    const settled = async (session: string, count: number) => {
      await waitFor(() =>
        expect([...running.values()].map((key) => key.session)).toEqual(
          Array.from({ length: count }, () => session),
        ),
      );
      const before = opened;
      await act(async () => void vi.advanceTimersByTime(1000));
      expect(opened).toBe(before);
    };
    return { user, source, desktop, running, settled };
  }

  test("a visual in a chat and one in a thread run, and the tools pane stays as it was", async () => {
    const { settled, running } = await open([], [page("b", "Plan")]);
    selectToolsTab("changes");
    const { tools } = getLayout().state;
    await settled("laptop", 1);
    expect(running.get("b")).toMatchObject({ machine: "local", session: "laptop", page: "b" });
    act(() => showView(thread));
    act(() => showView({ kind: "missions" }));
    expect(running.size).toBe(0);
    expect([getToolsTab(), getLayout().state.tools]).toEqual(["changes", tools]);
  });

  test("Show all and the full view work, and nothing opens beside", async () => {
    const { user, desktop, running, settled } = await open([page()], []);
    await settled("chat", 1);
    const tell = (event: Report) =>
      act(() => desktop.tell({ ...event, load: running.get("a")!.load } as PageEvent));
    tell({ state: "attach", url: "whaleshark-page://a" });
    tell({ state: "ready", height: 900 });
    await user.click(await screen.findByRole("button", { name: "Show all" }));
    const dialog = await screen.findByRole("dialog", { name: "Visual: Chart" });
    expect(dialog.querySelector("webview")).toBeTruthy();
    await user.click(button("Close", dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(button("More about this visual"));
    const names = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(names).toEqual(["Reload"]);
  });

  test("two conversations with many visuals settle, and the other one has its turn on a press", async () => {
    const some = (name: string) => many(8).map((item) => ({ ...item, page: name + item.page }));
    const { settled, user } = await open(some("c"), some("t"));
    await settled("chat", maxLive);
    expect(
      inside("laptop").getAllByText("Visuals run in one conversation at a time."),
    ).toHaveLength(8);
    expect(inside("chat").queryByText("Show here")).toBeNull();
    show("laptop");
    await settled("laptop", maxLive);
    expect(inside("laptop").queryByText("Show here")).toBeNull();
    await user.click(inside("chat").getAllByRole("button", { name: "Full screen" })[0]!);
    await user.click(button("Close", await screen.findByRole("dialog")));
    await settled("chat", maxLive);
    act(() => showView({ kind: "missions" }));
  });

  test.each(["the chat", "a project that has no chat"])(
    "Look in %s asks for the prototype of the thread that made it",
    async (place) => {
      const inChat = place === "the chat";
      const { sample, mission } = friends();
      const [card] = sample.timelines.pairing;
      const pairing = [{ ...card!, shows: { kind: "prototype", page: "p" } } as typeof card & {}];
      if (!inChat) mission.mission.session = null;
      const { user, desktop, running, settled } = await open([], [page("b", "Plan")], {
        sample: { ...sample, timelines: { ...sample.timelines, pairing } },
        mission,
      });
      await settled("laptop", 1);
      if (!inChat) act(() => showView(thread));
      await user.click(await screen.findByRole("button", { name: "Look" }));
      const dialog = await screen.findByRole("dialog", { name: "Pairing a phone" });
      await settled("pairing", 1);
      const key = running.get("p")!;
      expect(key).toMatchObject({ machine: "local", session: "pairing", page: "p" });
      act(() => desktop.tell({ load: key.load, state: "attach", url: "whaleshark-page://p" }));
      expect(dialog.querySelector('webview[src="whaleshark-page://p"]')).toBeTruthy();
      await user.click(button("Close", dialog));
      await (inChat ? settled("laptop", 1) : waitFor(() => expect(running.size).toBe(0)));
    },
  );

  test("in a narrow window the visuals of the conversation that shows run", async () => {
    const { settled } = await open([page("a")], [page("b", "Plan")]);
    await settled("chat", 1);
    act(() => setWindowSize(600));
    act(() => openThread("local", missionId, part("laptop")));
    await settled("laptop", 1);
    act(uncoverChat);
    await settled("chat", 1);
  });

  test("the browser says where visuals show, as in a session", async () => {
    const { sample, mission } = friends();
    const source = createMockSource(
      { ...sample, timelines: { chat: [page()] } },
      { missions: [mission] },
    );
    renderApp({ source, desktop: {} });
    act(() => showView(thread));
    const line = await screen.findByRole("figure", { name: "Visual: Chart" });
    expect(line.textContent).toContain("Visuals show in the desktop app and on the phone.");
  });
});

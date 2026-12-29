import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { resetProjectPanes } from "../layout";
import { currentConversation, openPlaceKey, showSession } from "../sessions";
import {
  currentView,
  fakeDesktopWindow,
  getHistory,
  goBack,
  renderApp,
  setWindowSize,
  showView,
} from "../test/app";
import { friendsSource, missionId } from "../test/missions";
import { useFastClock } from "../test/fast-clock";
import { onComputer } from "../test/sessions";

beforeEach(useFastClock);

const list = { kind: "mission", machine: "local", id: missionId } as const;
const laptop = { ...list, thread: "laptop".padEnd(22, "_") };
const view = () => currentView(getHistory());
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const row = () => screen.findByRole("button", { name: /^Laptop between two networks/ });
const reply = () => screen.findByRole("textbox", { name: "Reply in the thread" });
const hasReply = () => screen.queryByRole("textbox", { name: "Reply in the thread" }) !== null;
const hasChat = () => screen.queryByRole("textbox", { name: "Message" }) !== null;

async function open() {
  const source = friendsSource();
  const app = renderApp({ source, width: 600 });
  act(() => showView(list));
  await screen.findByText(/^Joining works now/);
  return { ...app, source };
}

test("opened from the list, Back and the arrow lead to the list", async () => {
  const { user } = await open();
  for (const back of [async () => act(goBack), () => user.click(button(/^Back to the threads/))]) {
    if (hasChat()) await user.click(button(/^Project pane/));
    await user.click(await row());
    await reply();
    expect([view(), hasChat()]).toEqual([laptop, false]);
    await back();
    expect([view(), hasChat()]).toEqual([list, false]);
    expect(await row()).toBeTruthy();
  }
});

test("opened over the chat, Back shows the chat and the arrow the list", async () => {
  const { user, source } = await open();
  act(() => showSession(source, "laptop"));
  await reply();
  act(goBack);
  expect([view(), hasChat(), hasReply()]).toEqual([list, true, false]);
  act(() => showSession(source, "laptop"));
  await user.click(button(/^Back to the threads/));
  expect([view(), hasChat()]).toEqual([list, false]);
});

test("one bar holds the arrow with its mark, and the page is in the menu", async () => {
  const { user, source } = await open();
  act(() => showSession(source, "laptop"));
  await reply();
  expect(screen.getByRole("tab", { name: /^Threads/ }).closest(".hidden")).toBeTruthy();
  const arrow = button("Back to the threads, 2 for you");
  expect(arrow.querySelector("[data-mark]")?.getAttribute("data-mark")).toBe("asks");
  expect(screen.queryByRole("button", { name: "Open as a page" })).toBeNull();
  await user.click(button("Thread menu"));
  await user.click(await screen.findByRole("menuitem", { name: "Open as a page" }));
  expect(view()).toEqual({ kind: "session", id: "laptop" });
  act(goBack);
  expect([view(), hasChat()]).toEqual([laptop, false]);
  await reply();
});

test("the button of the pane keeps the thread behind the chat, and a reload shows the chat", async () => {
  const { user, source } = await open();
  act(() => showSession(source, "laptop"));
  await reply();
  expect(currentConversation()?.session.id).toBe("laptop");
  await user.click(button("Show the chat"));
  expect([view(), hasChat(), hasReply()]).toEqual([laptop, true, false]);
  expect(currentConversation()?.session.id).toBe("chat");
  await user.click(button(/^Project pane/));
  await reply();
  const place = sessionStorage.getItem(openPlaceKey)!;
  cleanup();
  resetProjectPanes();
  sessionStorage.setItem(openPlaceKey, place);
  renderApp({ source: onComputer(friendsSource()), width: 600 });
  await screen.findByText(/^Joining works now/);
  expect([view(), hasChat(), hasReply()]).toEqual([laptop, true, false]);
  await user.click(button(/^Project pane/));
  await reply();
});

test("a window that grows shows both, and one that shrinks the chat", async () => {
  const { source } = await open();
  act(() => showSession(source, "laptop"));
  await reply();
  act(() => setWindowSize(1400));
  await waitFor(() => expect([hasChat(), hasReply()]).toEqual([true, true]));
  act(() => setWindowSize(600));
  await waitFor(() => expect([hasChat(), hasReply()]).toEqual([true, false]));
  expect(view()).toEqual(laptop);
});

describe("the bar in a very narrow window", () => {
  const bar = () => within(button("Thread menu").parentElement!.parentElement!);
  const inBar = (name: string) => bar().queryByRole("button", { name }) !== null;
  const moved = ["Bottom pane", "Session summary"];
  const entries = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
  const isBottomOpen = () => screen.queryByRole("region", { name: "Bottom pane" }) !== null;

  /** Without it, a conversation is taken for as wide as it can be. */
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function openThread({ width, isCalm = true }: { width: number; isCalm?: boolean }) {
    const source = friendsSource();
    if (isCalm)
      vi.spyOn(source, "usageLimits").mockResolvedValue({ ok: true, value: { agents: [] } });
    const { window } = fakeDesktopWindow();
    const app = renderApp({ source, width, desktop: { window } });
    act(() => showView(list));
    await screen.findByText(/^Joining works now/);
    act(() => showSession(source, "laptop"));
    await reply();
    return { ...app, source };
  }

  test("its menu opens the bottom pane and the summary with the keyboard", async () => {
    const { user } = await openThread({ width: 420 });
    await waitFor(() => expect(moved.map(inBar)).toEqual([false, false]));
    for (const name of ["Close", "Show the chat", /^Back to the threads/])
      expect(bar().getByRole("button", { name })).toBeTruthy();

    const openMenu = async () => {
      act(() => button("Thread menu").focus());
      await user.keyboard("{Enter}");
      const first = await screen.findByRole("menuitem", { name: /^Bottom pane/ });
      await waitFor(() => expect(document.activeElement).toBe(first));
    };
    await openMenu();
    expect(entries().slice(0, 2)).toEqual([expect.stringMatching(/^Bottom pane/), moved[1]]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(isBottomOpen()).toBe(true));
    await user.keyboard("{Control>}`{/Control}");
    await waitFor(() => expect(isBottomOpen()).toBe(false));

    await openMenu();
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("menuitem", { name: "Session summary" }),
      ),
    );
    await user.keyboard("{Enter}");
    const summary = await screen.findByRole("dialog", { name: "Session summary" });
    await waitFor(() => expect(summary.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button("Thread menu")));
    expect(screen.queryByRole("dialog", { name: "Session summary" })).toBeNull();
  });

  test("a wider one has the buttons and not the entries", async () => {
    const { user } = await openThread({ width: 600 });
    expect(moved.map(inBar)).toEqual([true, true]);
    await user.click(button("Thread menu"));
    await screen.findByRole("menuitem", { name: "Open as a page" });
    expect(entries().filter((name) => /^(Bottom pane|Session summary)/.test(name!))).toEqual([]);
    await user.keyboard("{Escape}");
    act(() => setWindowSize(500));
    expect(moved.map(inBar)).toEqual([true, true]);
    act(() => setWindowSize(499));
    expect(moved.map(inBar)).toEqual([false, false]);
  });

  test("the summary keeps its button while it warns", async () => {
    await openThread({ width: 420, isCalm: false });
    const summary = () => bar().getByRole("button", { name: "Session summary" });
    await waitFor(() =>
      expect(summary().getAttribute("aria-description")).toBe("a limit is nearly used up"),
    );
    expect(inBar("Bottom pane")).toBe(false);
  });
});

import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { resetProjectPanes } from "../layout";
import { currentConversation, showSession } from "../sessions";
import { openPlaceKey } from "../sessions/return";
import { currentView, getHistory, goBack, renderApp, setWindowSize, showView } from "../test/app";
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

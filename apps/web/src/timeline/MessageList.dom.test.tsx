import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource, type ItemDraft } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session, T0 } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { ownMessages } from "./MessageList";

const minute = 60_000;

test("ownMessages keeps what the person typed, newest first", () => {
  const items = [
    userItem(1, "first"),
    agentItem(2),
    userItem(3, "from a schedule", { automatic: "Nightly" }),
    userItem(4, "from another session", { from: { session: "b" } }),
    userItem(5, "second"),
  ];
  expect(ownMessages(items).map((item) => item.text)).toEqual(["second", "first"]);
});

function start() {
  const drafts: ItemDraft[] = [];
  for (let index = 1; index <= 25; index++) {
    drafts.push({ id: `u${index}`, kind: "user", text: `Question ${index}`, time: T0 - minute });
    drafts.push({
      id: `a${index}`,
      kind: "agent",
      author: "Claude Code",
      model: null,
      text: `Answer ${index}`,
      streaming: false,
      time: T0 - minute,
    });
  }
  drafts.push({
    id: "auto",
    kind: "user",
    text: "Sent by a schedule",
    automatic: "Nightly",
    time: T0 - minute,
  });
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a")],
    timelines: { a: drafts },
  });
  return renderApp({ source });
}

test("lists the person's messages, twenty at a time, and a click goes to one", async () => {
  const { user } = start();
  await act(async () => showView({ kind: "session", id: "a" }));
  const conversation = await screen.findByRole("region", { name: "Conversation" });
  await within(conversation).findByText("Answer 25");
  await user.click(screen.getByRole("button", { name: "Your messages" }));
  const popup = await screen.findByRole("dialog", { name: "Your messages" });
  const listed = () =>
    within(popup)
      .getAllByRole("listitem")
      .map((item) => item.querySelector("span")?.textContent);
  expect(listed()).toHaveLength(20);
  expect(listed()[0]).toBe("Question 25");
  expect(within(popup).queryByText("Sent by a schedule")).toBeNull();
  await user.click(within(popup).getByRole("button", { name: "Show earlier messages" }));
  await waitFor(() => expect(listed()).toHaveLength(25));
  expect(listed().at(-1)).toBe("Question 1");
  expect(within(popup).queryByRole("button", { name: "Show earlier messages" })).toBeNull();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  try {
    fireEvent.click(within(popup).getByText("Question 3").closest("button")!);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Your messages" })).toBeNull());
    const target = conversation.querySelector("[data-target]");
    expect(target?.textContent).toContain("Question 3");
    await act(async () => vi.advanceTimersByTime(1000));
    expect(conversation.querySelector("[data-target]")).toBe(target);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(conversation.querySelector("[data-target]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("says so when there is no message of the person's", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("a")] });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await user.click(await screen.findByRole("button", { name: "Your messages" }));
  expect(await screen.findByText("You have not sent a message yet")).toBeTruthy();
});

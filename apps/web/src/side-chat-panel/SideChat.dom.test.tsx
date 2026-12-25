import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { failed, noCapabilities, ok } from "../sessions";
import { agentWith, allCapabilities } from "../test/agents";
import {
  createMockSource,
  renderApp,
  resetToolTabs,
  showView,
  sideReply,
  type MockSource,
} from "../test/app";
import { project, session, T0 } from "../test/sessions";
import { canHaveSideChat } from "../side-chat";

beforeEach(useFastClock);

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
});

const reply = {
  id: "said",
  kind: "agent",
  author: "Sample agent",
  model: null,
  text: "The port is 4173.",
  streaming: false,
  time: T0,
} as const;

async function start({
  capable = true,
  change,
}: {
  capable?: boolean;
  change?: (source: MockSource) => void;
} = {}) {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [session("a"), session("b")],
      timelines: { a: [reply] },
    },
    { agents: [agentWith("sample-ready", capable ? allCapabilities : noCapabilities)] },
  );
  change?.(source);
  const send = vi.spyOn(source, "send");
  const app = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  return { ...app, source, send };
}

const shortcut = () =>
  act(async () => {
    fireEvent.keyDown(document.body, { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true });
  });
const panel = () => screen.findByRole("region", { name: "Side chat" });
const box = async () =>
  within(await panel()).findByRole<HTMLTextAreaElement>("textbox", {
    name: "Ask a quick question",
  });

test("the shortcut opens a side chat that answers without a word to the session", async () => {
  const open = vi.fn();
  const { user, send } = await start({
    change: (source) => vi.spyOn(source, "openSideChat").mockImplementation(open),
  });
  expect(open).not.toHaveBeenCalled();
  open.mockResolvedValue(failed("Not now"));
  await shortcut();
  expect(await within(await panel()).findByText("Not now")).toBeTruthy();
  expect(open).toHaveBeenCalledWith("a");
  const field = await box();
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(send).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
});

test("a question is answered in the panel, which keeps the chat while another session shows", async () => {
  const { user, send } = await start();
  await shortcut();
  await user.type(await box(), "Which port?{Enter}");
  expect((await box()).value).toBe("");
  const side = await panel();
  expect(await within(side).findByText("Which port?")).toBeTruthy();
  expect(await within(side).findByText(sideReply)).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  const main = screen.getByRole("region", { name: "Conversation" });
  expect(within(main).queryByText("Which port?")).toBeNull();

  await act(async () => showView({ kind: "session", id: "b" }));
  expect(screen.queryByText(sideReply)).toBeNull();
  await act(async () => showView({ kind: "session", id: "a" }));
  expect(await screen.findByText(sideReply)).toBeTruthy();
});

test("an answer can be stopped, and nothing more is asked until then", async () => {
  const { user, source } = await start();
  const ask = vi.spyOn(source, "askSideChat");
  await shortcut();
  await user.type(await box(), "Why?{Enter}");
  const side = await panel();
  const stop = await within(side).findByRole("button", { name: "Stop" });
  await user.type(await box(), "And this?{Enter}");
  expect(ask).toHaveBeenCalledOnce();
  await user.click(stop);
  expect(await within(side).findByRole("button", { name: "Send" })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(within(side).queryByText(sideReply)).toBeNull();
  expect((await box()).value).toBe("And this?");
});

test("a new and a deleted side chat can be undone", async () => {
  const { user } = await start();
  await shortcut();
  const side = await panel();
  expect(within(side).queryByRole("button", { name: "Side chat menu" })).toBeNull();
  await user.type(await box(), "Why?{Enter}");
  await within(side).findByText(sideReply);
  const choose = async (name: string) => {
    await user.click(within(side).getByRole("button", { name: "Side chat menu" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  await choose("New side chat");
  expect(await within(side).findByText("Earlier side chat deleted")).toBeTruthy();
  expect(within(side).queryByText(sideReply)).toBeNull();
  await user.click(within(side).getByRole("button", { name: "Undo" }));
  expect(await within(side).findByText(sideReply)).toBeTruthy();
  expect(within(side).queryByText("Earlier side chat deleted")).toBeNull();

  await choose("Delete side chat");
  expect(await within(side).findByText("Side chat deleted")).toBeTruthy();
  expect(within(side).queryByRole("textbox")).toBeNull();
  await user.click(within(side).getByRole("button", { name: "Undo" }));
  expect(await within(side).findByText(sideReply)).toBeTruthy();
});

test("a question that did not go out stays in the box", async () => {
  const { user, source } = await start();
  vi.spyOn(source, "askSideChat").mockResolvedValue(failed("Still answering"));
  await shortcut();
  await user.type(await box(), "Why?{Enter}");
  expect(await within(await panel()).findByText("Still answering")).toBeTruthy();
  expect((await box()).value).toBe("Why?");
});

test("a first question that costs more is said before it is asked", async () => {
  const { user } = await start({
    change: (source) => {
      const open = source.openSideChat;
      vi.spyOn(source, "openSideChat").mockImplementation(async (...args) => {
        const chat = await open(...args);
        return chat.ok ? ok({ ...chat.value, costsMore: true }) : chat;
      });
    },
  });
  await shortcut();
  const side = await panel();
  expect(await within(side).findByText(/costs more/)).toBeTruthy();
  await user.type(await box(), "Why?{Enter}");
  await waitFor(() => expect(within(side).queryByText(/costs more/)).toBeNull());
});

test("selected words of the session go to the side chat", async () => {
  const { user, source } = await start();
  const ask = vi.spyOn(source, "askSideChat");
  const words = await screen.findByText("The port is 4173.");
  const range = document.createRange();
  range.getBoundingClientRect = () => new DOMRect();
  range.selectNodeContents(words);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent(document, new Event("selectionchange"));
  await user.click(screen.getByRole("button", { name: "Ask in side chat" }));
  const side = await panel();
  expect(within(side).getByRole("group", { name: /^Words from/ }).textContent).toContain("4173");
  await user.type(await box(), "Why this one?{Enter}");
  await waitFor(() =>
    expect(ask).toHaveBeenCalledWith(expect.any(String), "> The port is 4173.\n\nWhy this one?"),
  );
  expect(within(side).queryByRole("group", { name: /^Words from/ })).toBeNull();
});

test("the session menu and the list of tabs offer it", async () => {
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: "Session menu" }));
  await user.click(await screen.findByRole("menuitem", { name: /^Side chat/ }));
  expect(screen.getByRole("tab", { name: "Side chat" })).toBeTruthy();
  const field = await box();
  await waitFor(() => expect(document.activeElement).toBe(field));
  await user.click(screen.getByRole("button", { name: "Close Side chat" }));
  await user.click(screen.getByRole("button", { name: /^Side chat/ }));
  expect(await box()).toBeTruthy();
});

test("a session whose agent cannot have one shows no way to a side chat", async () => {
  const { user, source } = await start({ capable: false });
  const open = vi.spyOn(source, "openSideChat");
  await shortcut();
  await user.click(screen.getByRole("button", { name: "Session menu" }));
  await screen.findByRole("menu");
  expect(screen.queryByRole("menuitem", { name: /^Side chat/ })).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Side chat" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Side chat/ })).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

test("an archived session has no side chat", () => {
  expect(canHaveSideChat(session("a"), allCapabilities)).toBe(true);
  expect(canHaveSideChat(session("a", { archivedAt: T0 }), allCapabilities)).toBe(false);
});

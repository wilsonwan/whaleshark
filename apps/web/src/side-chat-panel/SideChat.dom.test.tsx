import { showSummaryRows } from "../test/summary";
import { Draft, draftFor, savedPlaces, sideChatDraft } from "../composer";
import { writeSavedSetting } from "../saved-settings";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { markWords } from "../test/selection";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { useSideChat } from "./use-side-chat";
import { SourceProvider, appFailures, showAnswer, failed, noCapabilities, ok } from "../sessions";
import { agentWith, allCapabilities, createAgentSource, deferred } from "../test/agents";
import {
  createMockSource,
  renderApp,
  resetToolTabs,
  setWindowSize,
  showView,
  sideReply,
  type MockSource,
  createMockDictationSource,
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
  legacy = false,
  capable = true,
  dictation,
  change,
}: {
  legacy?: boolean;
  capable?: boolean;
  dictation?: ReturnType<typeof createMockDictationSource>;
  change?: (source: MockSource) => void;
} = {}) {
  const source = legacy
    ? createAgentSource({
        sessions: [session("a"), session("b")],
        features: ["side-chats", "replace-side-chat"],
        timelines: { a: [reply] },
      })
    : createMockSource(
        {
          projects: [project("p1")],
          sessions: [session("a"), session("b")],
          timelines: { a: [reply] },
        },
        { agents: [agentWith("sample-ready", capable ? allCapabilities : noCapabilities)] },
      );
  change?.(source);
  const send = vi.spyOn(source, "send");
  const app = renderApp({ source, dictation });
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
    legacy: true,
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

test("typing continues in side chat when Tools covers the session", async () => {
  const { user } = await start();
  await shortcut();
  const field = await box();
  await user.type(field, "My");
  await act(async () => setWindowSize(900));
  await user.keyboard(" question");
  expect(field.value).toBe("My question");
});

test("a side chat keeps a large paste in its text-only box", async () => {
  const { user, source } = await start();
  const upload = vi.spyOn(source, "upload");
  const text = "a".repeat(5001);
  await user.click(await screen.findByRole("textbox", { name: "Message" }));
  await user.paste(text);
  await screen.findByRole("group", { name: /Pasted text.*ready/ });
  await shortcut();
  const field = await box();
  await user.click(field);
  await user.paste(text);
  expect(field.value).toBe(text);
  expect(upload).toHaveBeenCalledOnce();
});

test("Return can add lines in a side chat and Ctrl+Enter sends after composition", async () => {
  writeSavedSetting("composer.returnKey", "newline");
  const { user } = await start();
  await shortcut();
  const field = await box();
  await user.type(field, "One{Enter}Two{Shift>}{Enter}{/Shift}か");
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, keyCode: 229 });
  expect(field.value).toBe("One\nTwo\nか");
  await user.hover(within(await panel()).getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Ctrl+Enter", { selector: "kbd" })).toBeTruthy();
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(await within(await panel()).findByText(sideReply)).toBeTruthy();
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

test("a side reply uses the session agent's chosen name for its article and announcement", async () => {
  const { user, source } = await start();
  await shortcut();
  await act(
    async () =>
      void source.updateSettings({ agentDetails: { "sample-ready": { name: "Gardener" } } }),
  );
  await user.type(await box(), "Which port?{Enter}");
  const side = within(await panel());
  const article = await side.findByRole("article", { name: "Gardener" });
  expect(article.textContent).toContain(sideReply);
  const notice = side.getByText("Gardener replied");
  expect(notice.closest('[aria-live="polite"]')).toBeTruthy();
  await act(async () => void source.updateSettings({ agentDetails: {} }));
  expect(side.getByRole("article", { name: "Mock agent" })).toBe(article);
  expect(side.getByText("Gardener replied")).toBe(notice);
});

test("switching the main agent never gives its new name to an existing side chat", async () => {
  const source = createMockSource(
    { projects: [project("p1")], sessions: [session("a")] },
    { agents: [agentWith("sample-ready", allCapabilities), agentWith("other", allCapabilities)] },
  );
  await source.updateSettings({
    agentDetails: { "sample-ready": { name: "Gardener" }, other: { name: "Keeper" } },
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await shortcut();
  await user.type(await box(), "First question{Enter}");
  const side = within(await panel());
  await side.findByRole("article", { name: "Gardener" });
  await act(async () => expect((await source.switchAgent("a", "other")).ok).toBe(true));
  expect(side.getByText(sideReply).closest("article")?.getAttribute("aria-label")).toBe(
    "Mock agent",
  );
  await user.type(await box(), "Second question{Enter}");
  await side.findByText("Mock agent replied");
  expect(side.getAllByRole("article", { name: "Mock agent" })).toHaveLength(2);
  expect(side.queryByText("Keeper replied")).toBeNull();
});

test("a chat that finishes while reopening accepts another question", async () => {
  const { user, source } = await start();
  await act(
    async () =>
      void source.updateSettings({ agentDetails: { "sample-ready": { name: "Keeper" } } }),
  );
  const first = await source.openSideChat("a");
  if (!first.ok) throw new Error(first.failure.message);
  await source.askSideChat(first.value.id, "Why?");
  const snapshot = await source.openSideChat("a");
  expect(snapshot).toMatchObject({ value: { working: true } });
  const opening = deferred<void>();
  vi.spyOn(source, "openSideChat").mockImplementationOnce(async () => {
    await opening.promise;
    return snapshot;
  });
  await shortcut();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await act(async () => opening.resolve());
  const side = within(await panel());
  await side.findByText(sideReply);
  expect(side.getByRole("article", { name: "Mock agent" }).textContent).toContain(sideReply);
  expect(side.queryByRole("button", { name: "Send" })).toBeTruthy();
  await user.type(await box(), "When?{Enter}");
  expect(await side.findByText("When?")).toBeTruthy();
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
  const { user } = await start({ legacy: true });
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

test("a concurrent replacement opens the winning chat without Undo", async () => {
  const source = createMockSource({ projects: [], sessions: [session("a")] });
  const open = source.openSideChat;
  const first = await open("a");
  if (!first.ok) throw new Error(first.failure.message);
  await source.askSideChat(first.value.id, "Why?");
  await source.stopSideChat(first.value.id);
  const stop = source.subscribeTimeline(first.value.id, { item: () => {}, reload: () => {} });
  const draft = new Draft();
  const { result } = renderHook(() => useSideChat("a", draft), {
    wrapper: ({ children }) => <SourceProvider source={source}>{children}</SourceProvider>,
  });
  await waitFor(() => expect(result.current.chat?.id).toBe(first.value.id));
  const pending = deferred<void>();
  vi.spyOn(source, "openSideChat").mockImplementationOnce(async (...args) => {
    await pending.promise;
    return open(...args);
  });
  await act(async () => {
    const renewal = result.current.renew();
    const next = await open("a", first.value.id);
    if (!next.ok) throw new Error(next.failure.message);
    await source.askSideChat(next.value.id, "Which port?");
    pending.resolve();
    await renewal;
  });
  stop();
  expect(result.current.chat).toMatchObject({ working: true, deleted: false });
  expect(result.current.replaced).toBeUndefined();
  await act(async () => {
    await result.current.stop();
    expect(await result.current.ask("And now?", [])).toBe(true);
  });
});

test("a rejected Undo keeps an answer that finished while waiting", async () => {
  const { user, source } = await start({ legacy: true });
  await shortcut();
  const side = await panel();
  await user.type(await box(), "Why?{Enter}");
  await within(side).findByText(sideReply);
  await user.click(within(side).getByRole("button", { name: "Side chat menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "New side chat" }));
  await act(() => vi.advanceTimersByTimeAsync(100));
  const current = await source.openSideChat("a");
  if (!current.ok) throw new Error(current.failure.message);
  await act(async () => {
    await source.askSideChat(current.value.id, "When?");
  });
  expect(within(side).getByRole("button", { name: "Stop" })).toBeTruthy();
  const pending = deferred<void>();
  const restore = source.restoreSideChat;
  vi.spyOn(source, "restoreSideChat").mockImplementation(async (id) => {
    const result = await restore(id);
    await pending.promise;
    return result;
  });
  await user.click(within(side).getByRole("button", { name: "Undo" }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await act(async () => pending.resolve());
  expect(within(side).getByRole("alert").textContent).toMatch(/already has a question/);
  expect(within(side).queryByRole("button", { name: "Stop" })).toBeNull();
  await user.type(await box(), "Again?{Enter}");
  expect(await within(side).findByText("Again?")).toBeTruthy();
});

function delayCostWarning(source: MockSource) {
  const opening = deferred<void>();
  const open = source.openSideChat;
  vi.spyOn(source, "openSideChat").mockImplementation(async (...args) => {
    await opening.promise;
    const chat = await open(...args);
    return chat.ok ? ok({ ...chat.value, costsMore: true }) : chat;
  });
  return opening;
}

test.each(["opening", "refresh"])(
  "a first question waits for the cost warning on %s",
  async (stage) => {
    const { user, source } = await start();
    if (stage === "refresh") {
      await shortcut();
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      (await box()).blur();
    }
    const opening = delayCostWarning(source);
    const ask = vi.spyOn(source, "askSideChat");
    if (stage === "opening") await shortcut();
    const side = await panel();
    const field = await box();
    await user.click(field);
    expect(source.openSideChat).toHaveBeenCalledWith(
      "a",
      undefined,
      undefined,
      stage === "opening" ? { create: true } : { chat: expect.any(String) },
    );
    await user.type(field, "Why?{Enter}");
    expect(ask).not.toHaveBeenCalled();
    const send = within(side).getByRole<HTMLButtonElement>("button", { name: "Send" });
    await user.click(send);
    await act(async () => opening.resolve());
    expect(ask).not.toHaveBeenCalled();
    expect(await within(side).findByText(/costs more/)).toBeTruthy();
    expect(field.value).toBe("Why?");
    await user.click(send);
    expect(ask).toHaveBeenCalledWith(expect.any(String), "Why?");
    await waitFor(() => expect(within(side).queryByText(/costs more/)).toBeNull());
  },
);

test("pressing a quote in the side chat marks its own answer briefly", async () => {
  const { user } = await start();
  await shortcut();
  await user.type(await box(), "Why?{Enter}");
  const side = await panel();
  const answer = await within(side).findByText(sideReply);
  const range = document.createRange();
  range.getBoundingClientRect = () => new DOMRect();
  range.selectNodeContents(answer);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent(document, new Event("selectionchange"));
  await user.click(within(side).getByRole("button", { name: "Ask about this" }));
  await user.type(await box(), "When?{Enter}");
  const quote = await within(side).findByTitle("Go to answer");
  fireEvent.click(quote);
  expect(side.querySelector("[data-target]")?.textContent).toContain(sideReply);
  await act(() => vi.advanceTimersByTimeAsync(2100));
  expect(side.querySelector("[data-target]")).toBeNull();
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

test("focusing a new side chat keeps Undo until its original deadline", async () => {
  const { user, source } = await start({ legacy: true });
  const open = vi.spyOn(source, "openSideChat");
  await shortcut();
  const side = await panel();
  await user.type(await box(), "Why?{Enter}");
  await within(side).findByText(sideReply);
  await act(() => vi.advanceTimersByTimeAsync(11_000));
  await user.click(within(side).getByRole("button", { name: "Side chat menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "New side chat" }));
  const undo = () => within(side).queryByRole("button", { name: "Undo" });
  expect(undo()).toBeTruthy();
  open.mockClear();
  const field = await box();
  await user.click(field);
  expect(undo()).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  vi.setSystemTime(Date.now() + 11_000);
  await act(async () => {
    field.blur();
    field.focus();
  });
  expect(open).toHaveBeenCalledWith("a");
  await act(() => vi.advanceTimersByTimeAsync(3999));
  expect(undo()).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(undo()).toBeNull();
});

async function queueDictatedQuestion() {
  let tick = () => {};
  const dictation = createMockDictationSource({
    pieces: ["Why?"],
    ticker: (run) => {
      tick = run;
      return () => {};
    },
  });
  const { source, user } = await start({ dictation });
  const ask = vi.spyOn(source, "askSideChat");
  await shortcut();
  const side = within(await panel());
  const field = await box();
  await user.click(side.getByRole("button", { name: "Dictate" }));
  await act(() => vi.advanceTimersByTimeAsync(11_000));
  await user.click(side.getByRole("button", { name: "Send" }));
  return { source, user, ask, field, side, tick };
}

test("typing after Send reaches the same side chat with the final speech", async () => {
  const { ask, field, tick } = await queueDictatedQuestion();
  expect(field.readOnly).toBe(false);
  fireEvent.change(field, { target: { value: "Line two." } });
  expect(ask).not.toHaveBeenCalled();
  await act(async () => tick());
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0]).toContain("Line two. Why?");
});

test("switching tool tabs leaves a queued dictated question in the box", async () => {
  const { user, ask, tick } = await queueDictatedQuestion();
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await user.click(await screen.findByRole("menuitem", { name: /Files/ }));
  expect(screen.queryByRole("region", { name: "Side chat" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Side chat" }));
  const field = await box();
  await act(async () => tick());
  expect(ask).not.toHaveBeenCalled();
  expect(field.value).toBe("Why?");
});

test("focus retries a failed refresh of a populated chat immediately", async () => {
  const source = createAgentSource({ sessions: [session("a")], timelines: { a: [reply] } });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await shortcut();
  const field = await box();
  await user.type(field, "Why?{Enter}");
  const side = within(await panel());
  await side.findByText(sideReply);
  field.blur();
  const open = vi.spyOn(source, "openSideChat").mockResolvedValueOnce(failed("Try again"));
  await act(async () => source.reconnect());
  expect(side.getByRole("alert").textContent).toBe("Try again");
  await user.click(field);
  expect(open).toHaveBeenCalledTimes(2);
  await user.type(field, "Again?{Enter}");
  expect(await side.findByText("Again?")).toBeTruthy();
});

test.each(["pending", "finished"])(
  "a dictated question waits after a %s refresh",
  async (stage) => {
    const { source, user, ask, field, side, tick } = await queueDictatedQuestion();
    const refresh = delayCostWarning(source);
    await user.click(field);
    expect(source.openSideChat).toHaveBeenCalledWith("a", undefined, undefined, {
      chat: expect.any(String),
    });
    if (stage === "finished") await act(async () => refresh.resolve());
    await act(async () => tick());
    expect(ask).not.toHaveBeenCalled();
    expect(field.value).toBe("Why?");
    if (stage === "pending") await act(async () => refresh.resolve());
    expect(side.getByText(/costs more/)).toBeTruthy();
    await user.click(side.getByRole("button", { name: "Send" }));
    expect(ask).toHaveBeenCalledWith(expect.any(String), "Why?");
  },
);

test("a retry that costs more shows the warning alongside the conversation", async () => {
  const { user, source } = await start();
  const watch = source.watchSideChat;
  vi.spyOn(source, "watchSideChat").mockImplementation((id, listener) =>
    watch(id, (chat) => listener({ ...chat, costsMore: true })),
  );
  await shortcut();
  const side = within(await panel());
  await user.type(await box(), "Why?{Enter}");
  expect(side.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(side.queryByText(/costs more/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(
    within(side.getByRole("region", { name: "Side chat messages" })).getByText("Why?"),
  ).toBeTruthy();
  expect(side.queryByText(/costs more/)).toBeTruthy();
});

test("a plan keeps the usual Ask action when this agent has no side chat", async () => {
  showSummaryRows("plan");
  const { source } = await start({ capable: false });
  await act(async () =>
    source.put({ sessions: [session("a", { plan: [{ state: "doing", text: "Find the port" }] })] }),
  );
  markWords(await screen.findByText("Find the port"));
  expect(screen.getByRole("button", { name: "Ask about this" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
});

async function longSideChat(earlier = 0) {
  const { source, user } = await start();
  const chat = await source.openSideChat("a");
  if (!chat.ok) throw new Error(chat.failure.message);
  const { id } = chat.value;
  await source.askSideChat(id, "Earlier question");
  await source.stopSideChat(id);
  for (let i = 0; i < earlier; i++) source.write(id, { ...reply, id: "old" + i, text: "Old " + i });
  const answer = source.write(id, reply);
  for (let i = 0; i < 150; i++) source.write(id, { ...reply, id: "part" + i, text: "Part " + i });
  await shortcut();
  const side = await panel();
  const list = await within(side).findByRole("region", { name: "Side chat messages" });
  await within(list).findByText("Part 149");
  return { source, user, list, id, answer };
}

test.each(["wheel", "button"])(
  "retry a failed side chat page that fits with the %s",
  async (method) => {
    const { source, list, id, answer } = await longSideChat();
    Object.defineProperty(list, "clientHeight", { value: 500 });
    const fetch = source.fetchTimeline;
    let offline = true;
    const calls = vi
      .spyOn(source, "fetchTimeline")
      .mockImplementation((chat, before) =>
        offline && before === answer.seq + 51
          ? Promise.reject(new Error("Offline"))
          : fetch(chat, before),
      );
    act(() => showAnswer(id, answer.seq, answer.id));
    await within(list).findByText(reply.text);
    expect(calls).toHaveBeenCalledWith(id, answer.seq + 51);
    expect(within(list).queryByText("Part 0")).toBeNull();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("Could not load newer messages.")).toBeTruthy();
    offline = false;
    if (method === "button") fireEvent.click(retry);
    else fireEvent.wheel(list, { deltaY: 100 });
    await within(list).findByText("Part 0");
    expect(screen.queryByText("Could not load newer messages.")).toBeNull();
  },
);

test("a side chat retry accounts only for the newer page after loading older messages", async () => {
  const { source, list, id, answer } = await longSideChat(60);
  Object.defineProperties(list, {
    clientHeight: { value: 500 },
    scrollHeight: {
      get: () =>
        1000 +
        (list.textContent?.includes("Old 0") ? 200 : 0) +
        (list.textContent?.includes("Part 0") ? 300 : 0),
    },
  });
  const fetch = source.fetchTimeline;
  let offline = true;
  vi.spyOn(source, "fetchTimeline").mockImplementation((chat, before) =>
    offline && before === answer.seq + 51
      ? Promise.reject(new Error("Offline"))
      : fetch(chat, before),
  );
  act(() => showAnswer(id, answer.seq, answer.id));
  await screen.findByRole("button", { name: "Try again" });
  list.scrollTop = -600;
  fireEvent.scroll(list);
  fireEvent.click(within(list).getByText("Show earlier messages"));
  await within(list).findByText("Old 0");
  expect(list.scrollTop).toBe(-600);
  offline = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await within(list).findByText("Part 0");
  expect(list.scrollTop).toBe(-900);
});

test("sending a side question cancels the first outstanding quote", async () => {
  const { source, user, list, id, answer } = await longSideChat();
  const pending = deferred<void>();
  const fetch = source.fetchTimeline;
  const fetches = vi.spyOn(source, "fetchTimeline").mockImplementationOnce(async (...args) => {
    const page = await fetch(...args);
    await pending.promise;
    return page;
  });
  act(() => showAnswer(id, answer.seq, answer.id));
  expect(fetches).toHaveBeenCalledWith(id, answer.seq + 1);
  await user.type(await box(), "Another question?{Enter}");
  await within(list).findByText(sideReply);
  await act(async () => pending.resolve());
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(within(list).queryByText(reply.text)).toBeNull();
  expect(within(list).getByText(sideReply)).toBeTruthy();
});

test("sending a side question cancels a failed older quote", async () => {
  const { source, user, list, id, answer } = await longSideChat(60);
  list.scrollTop = -300;
  act(() => showAnswer(id, answer.seq, answer.id));
  await within(list).findByText(reply.text);
  expect(within(list).queryByText("Old 0")).toBeNull();
  const fetches = vi.spyOn(source, "fetchTimeline").mockRejectedValueOnce(new Error("Offline"));
  act(() => showAnswer(id, answer.seq - 60, "old0"));
  await screen.findByRole("button", { name: "Try again" });
  fetches.mockClear();
  await user.type(await box(), "Another question?{Enter}");
  await within(list).findByText(sideReply);
  expect(fetches).not.toHaveBeenCalledWith(id, answer.seq - 59);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a new question returns a side chat from an old answer to the live reply", async () => {
  const { user, list, id, answer } = await longSideChat();
  list.scrollTop = -300;
  act(() => showAnswer(id, answer.seq, answer.id));
  await within(list).findByText(reply.text);
  expect(within(list).queryByText("Part 75")).toBeNull();
  await user.type(await box(), "Another question?{Enter}");
  await within(list).findByText("Another question?");
  await within(list).findByText(sideReply);
  expect(list.scrollTop).toBe(0);
});

test("loading the first visible question from an earlier page keeps the reading position", async () => {
  const { source, user } = await start();
  const chat = await source.openSideChat("a");
  if (!chat.ok) throw new Error(chat.failure.message);
  const { id } = chat.value;
  await source.askSideChat(id, "Earlier question");
  await source.stopSideChat(id);
  for (let i = 0; i < 60; i++) source.write(id, { ...reply, id: "part" + i, text: "Part " + i });
  await shortcut();
  const side = await panel();
  const list = await within(side).findByRole("region", { name: "Side chat messages" });
  list.scrollTop = -300;
  await user.click(await within(list).findByText("Show earlier messages"));
  await within(list).findByText("Earlier question");
  expect(list.scrollTop).toBe(-300);
});

test("a side chat restored on another device reappears while the panel stays open", async () => {
  const { source, user } = await start({ legacy: true });
  await shortcut();
  const side = await panel();
  await user.type(await box(), "Why?{Enter}");
  await within(side).findByText(sideReply);
  const chat = await source.openSideChat("a");
  if (!chat.ok) throw new Error(chat.failure.message);
  await act(async () => {
    await source.deleteSideChat(chat.value.id);
  });
  await within(side).findByText("Side chat deleted");
  await act(async () => {
    await source.restoreSideChat(chat.value.id);
  });
  expect(await within(side).findByText(sideReply)).toBeTruthy();
});

test("a pending question survives a reload with the next words until accepted", async () => {
  const { user, source } = await start();
  const pending = deferred<void>();
  const ask = vi.spyOn(source, "askSideChat").mockImplementation(async () => {
    await pending.promise;
    return ok(undefined);
  });
  await shortcut();
  await user.type(await box(), "Why?");
  const place = savedPlaces().find((row) => row.session === "side-chat:a")!;
  expect(new Draft(place).read().text).toBe("Why?");
  await user.keyboard("{Enter}");
  expect(draftFor(place.session, place.machine).hasUnsent).toBe(true);
  await user.keyboard("Next");
  expect(ask).toHaveBeenCalledOnce();
  expect(new Draft(place).read().text).toBe("Why?\nNext");
  await act(async () => pending.resolve());
  expect(new Draft(place).read().text).toBe("Next");
});

test("a question stays in the box if storage will not take it", async () => {
  const { user, source } = await start();
  const ask = vi.spyOn(source, "askSideChat");
  await shortcut();
  const field = await box();
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  try {
    await user.type(field, "Why?{Enter}");
    expect(ask).not.toHaveBeenCalled();
    expect(field.value).toBe("Why?");
  } finally {
    writes.mockRestore();
  }
});

test.each([true, false])(
  "reconnecting restores only undelivered questions (delivered: %s)",
  async (delivered) => {
    const source = createAgentSource({
      sessions: [session("a")],
      timelines: { a: [reply] },
      features: ["side-chat-keys"],
    });
    const { user } = renderApp({ source });
    await act(async () => showView({ kind: "session", id: "a" }));
    await shortcut();
    const field = await box();
    const send = source.askSideChat;
    const ask = vi.spyOn(source, "askSideChat").mockImplementationOnce(async (...args) => {
      if (delivered) await send(...args);
      source.disconnect();
      return failed(appFailures.connection_lost);
    });
    await user.type(field, "Why?{Enter}");
    await user.type(field, "Next?");
    const place = savedPlaces().find((row) => row.session === "side-chat:a")!;
    expect(new Draft(place).read()).toMatchObject({
      text: "Next?",
      question: { text: "Why?", key: ask.mock.calls[0]![3] },
    });
    await act(async () => source.reconnect());
    if (!delivered) {
      expect(field.value).toBe("Why?\nNext?");
      return;
    }
    await within(await panel()).findByText(sideReply);
    expect(field.value).toBe("Next?");
    await user.type(field, "{Enter}");
    expect(ask.mock.calls.map((call) => call[1])).toEqual(["Why?", "Next?"]);
    expect(await within(await panel()).findByText("Next?")).toBeTruthy();
  },
);

test.each([true, false])(
  "confirmation releases the next question in another window (synced: %s)",
  async (synced) => {
    const source = createAgentSource({
      sessions: [session("a")],
      timelines: { a: [reply] },
      features: ["side-chat-keys"],
    });
    const { user } = renderApp({ source });
    await act(async () => showView({ kind: "session", id: "a" }));
    await shortcut();
    const field = await box();
    const pending = deferred<void>();
    const ask = vi.spyOn(source, "askSideChat").mockImplementationOnce(async () => {
      await pending.promise;
      return ok(undefined);
    });
    await user.type(field, "Why?{Enter}");
    const place = savedPlaces().find((row) => row.session === "side-chat:a")!;
    const other = new Draft(place);
    other.update({ text: "Next?" });
    if (synced) await act(async () => draftFor(place.session, place.machine).follow());
    await act(async () => pending.resolve());
    expect(field.value).toBe("Next?");
    if (synced) other.follow();
    else other.update({ text: "Next? More" });
    expect(other.read().question).toBeUndefined();
    await act(async () => draftFor(place.session, place.machine).follow());
    await user.type(field, "{Enter}");
    expect(ask.mock.calls.map((call) => call[1])).toEqual([
      "Why?",
      synced ? "Next?" : "Next? More",
    ]);
  },
);

test("new tabs keep drafts separate and archive only the named conversation", async () => {
  const { user, source } = await start();
  await shortcut();
  await user.type(await box(), "First question{Enter}");
  await within(await panel()).findByText(sideReply);
  await user.type(await box(), "First follow-up");
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await user.click(await screen.findByRole("menuitem", { name: /New side chat/ }));
  expect((await box()).value).toBe("");
  await user.type(await box(), "Second question{Enter}");
  await within(await panel()).findByText(sideReply);
  await user.type(await box(), "Second follow-up");
  await user.click(screen.getByRole("tab", { name: "First question" }));
  expect((await box()).value).toBe("First follow-up");
  await user.click(within(await panel()).getByRole("button", { name: "Side chat menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive side chat" }));
  const confirm = await screen.findByRole("dialog", { name: "Archive side chat?" });
  expect(confirm.textContent).toContain("First question");
  await user.click(within(confirm).getByRole("button", { name: "Archive side chat" }));
  await within(await panel()).findByText("Side chat archived");
  expect(await source.listSideChats("a")).toMatchObject({ value: [{ title: "Second question" }] });
  await user.click(within(await panel()).getByRole("button", { name: "Undo" }));
  expect((await box()).value).toBe("First follow-up");
  await user.click(screen.getByRole("tab", { name: "Second question" }));
  expect((await box()).value).toBe("Second follow-up");
  await user.click(within(await panel()).getByRole("button", { name: "Side chat menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive side chat" }));
  const second = await screen.findByRole("dialog", { name: "Archive side chat?" });
  await user.click(within(second).getByRole("button", { name: "Archive side chat" }));
  await within(await panel()).findByText("Side chat archived");
  await user.click(screen.getByRole("tab", { name: "First question" }));
  expect((await box()).value).toBe("First follow-up");
  await user.click(screen.getByRole("tab", { name: "Side chat" }));
  const archived = within(await panel());
  await archived.findByText("Side chat archived");
  expect(archived.getByRole("button", { name: "Undo" })).toBeTruthy();
  expect(archived.queryByRole("textbox")).toBeNull();
  await user.click(within(await panel()).getByRole("button", { name: "Side chats" }));
  const list = await screen.findByRole("region", { name: "Side chats" });
  await user.click(within(list).getByRole("button", { name: "Archived" }));
  await user.click(await within(list).findByRole("button", { name: /Second question.*Restore/ }));
  expect((await box()).value).toBe("Second follow-up");
  expect(screen.getAllByRole("tab", { name: "Second question" })).toHaveLength(1);
});

test("a lost reply checks the same chat and key while another tab keeps its own draft", async () => {
  const source = createAgentSource({
    sessions: [session("a")],
    features: ["side-chats", "side-chat-list", "side-chat-keys"],
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await shortcut();
  await user.type(await box(), "First{Enter}");
  await within(await panel()).findByText(sideReply);
  await user.type(await box(), "Unsaved words");
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await user.click(await screen.findByRole("menuitem", { name: /New side chat/ }));
  const open = vi.spyOn(source, "openSideChat");
  const send = source.askSideChat;
  const ask = vi.spyOn(source, "askSideChat").mockImplementationOnce(async (...args) => {
    await send(...args);
    source.disconnect();
    return failed(appFailures.connection_lost);
  });
  await user.type(await box(), "Next{Enter}");
  const [id, , , key] = ask.mock.calls[0]!;
  expect(key).toBeTruthy();
  await user.type(await box(), "Follow-up");
  await act(async () => source.reconnect());
  expect(open).toHaveBeenCalledWith("a", undefined, key, { chat: id });
  expect((await box()).value).toBe("Follow-up");
  await user.click(screen.getByRole("tab", { name: "First" }));
  expect((await box()).value).toBe("Unsaved words");
  await user.click(screen.getByRole("button", { name: "Close Next" }));
  await user.click(screen.getByRole("button", { name: "Close First" }));
  await shortcut();
  expect((await box()).value).toBe("Unsaved words");
  expect(ask).toHaveBeenCalledOnce();
});

test("asking about a selection opens a separate draft without sending either draft", async () => {
  const { user, source } = await start();
  const main = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.type(main, "Main draft");
  await shortcut();
  await user.type(await box(), "Existing draft");
  const original = screen.getByRole("tab", { name: "Side chat" });
  markWords(await screen.findByText("The port is 4173."));
  await user.click(await screen.findByRole("button", { name: "Ask in side chat" }));
  expect((await box()).value).toBe("");
  expect(within(await panel()).getByRole("group", { name: /Words from/ }).textContent).toContain(
    "4173",
  );
  await user.click(original);
  expect((await box()).value).toBe("Existing draft");
  expect(main.value).toBe("Main draft");
  expect(await source.listSideChats("a")).toEqual(ok([]));
});

test("a saved single-chat tab without a draft reopens the newest question on upgrade", async () => {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [session("a")],
    },
    { agents: [agentWith("sample-ready", allCapabilities)] },
  );
  const first = await source.openSideChat("a");
  if (!first.ok) throw new Error(first.failure.message);
  await source.askSideChat(first.value.id, "Before the update");
  await source.stopSideChat(first.value.id);
  localStorage.setItem(
    "whaleshark.toolTabs",
    JSON.stringify({
      "local:a": { tabs: ["side-chat"], selected: "side-chat" },
    }),
  );
  const open = vi.spyOn(source, "openSideChat");
  const ready = deferred<void>();
  const list = source.listSideChats;
  vi.spyOn(source, "listSideChats").mockImplementation(async (...args) => {
    await ready.promise;
    return list(...args);
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await user.click(screen.getByRole("button", { name: "Tools pane" }));
  expect(open).not.toHaveBeenCalled();
  await act(async () => ready.resolve());
  await within(await panel()).findByText("Before the update", { selector: "p" });
  expect(open).toHaveBeenCalledWith("a", undefined, undefined, { chat: first.value.id });
  await shortcut();
  expect(screen.getAllByRole("tab", { name: "Before the update" })).toHaveLength(1);
  expect(open).toHaveBeenCalledOnce();
});

test("the draft from a single-chat session stays with its original conversation on upgrade", async () => {
  const { source, user } = await start();
  const legacy = await source.openSideChat("a");
  if (!legacy.ok) throw new Error(legacy.failure.message);
  await act(async () => {
    await source.askSideChat(legacy.value.id, "Older question");
    await source.stopSideChat(legacy.value.id);
    const newer = await source.openSideChat("a", undefined, undefined, { create: true });
    if (!newer.ok) throw new Error(newer.failure.message);
    await source.askSideChat(newer.value.id, "Newer question");
    await source.stopSideChat(newer.value.id);
    sideChatDraft(source, session("a")).update({ text: "Earlier draft" });
  });
  await shortcut();
  expect((await box()).value).toBe("Earlier draft");
  expect(await screen.findByRole("tab", { name: "Older question", selected: true })).toBeTruthy();
  await user.click(within(await panel()).getByRole("button", { name: "Side chats" }));
  const list = await screen.findByRole("region", { name: "Side chats" });
  await user.click(within(list).getByText("Newer question"));
  expect((await box()).value).toBe("");
});

test("closing an unused new chat leaves only the earlier question to resume", async () => {
  const { user, source } = await start();
  await shortcut();
  await user.type(await box(), "Only question{Enter}");
  await within(await panel()).findByText(sideReply);
  await user.click(screen.getByRole("button", { name: "Close Only question" }));
  await shortcut();
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await user.click(await screen.findByRole("menuitem", { name: /New side chat/ }));
  await box();
  await user.click(screen.getByRole("button", { name: "Close Only question" }));
  await user.click(screen.getByRole("button", { name: "Close Side chat" }));
  await shortcut();
  expect(await screen.findByRole("tab", { name: "Only question", selected: true })).toBeTruthy();
  expect(await source.listSideChats("a")).toMatchObject({ value: [{ title: "Only question" }] });
});

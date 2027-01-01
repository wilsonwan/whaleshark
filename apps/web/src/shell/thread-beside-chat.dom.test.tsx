import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands";
import type { Microphone } from "../dictation";
import type { DesktopNotifications } from "../desktop";
import { writeBindings, writeSavedSetting } from "../saved-settings";
import { currentConversation, ok, type Session, type SessionSource } from "../sessions";
import { createAgentSource } from "../test/agents";
import {
  createMockDictationSource,
  createMockSource,
  currentView,
  getHistory,
  goBack,
  renderApp,
  showView,
} from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { markWords } from "../test/selection";
import { session } from "../test/sessions";

beforeEach(useFastClock);

const idOf = (name: string) => name.padEnd(22, "_");
const list = { kind: "mission", machine: "local", id: missionId } as const;
const laptop = { ...list, thread: idOf("laptop") };
const view = () => currentView(getHistory());
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
const chatBox = () => box("Message");
const threadBox = () => box("Reply in the thread");
const thread = () => within(screen.getByRole("region", { name: /^Thread: / }));
const current = () => currentConversation()?.session.id;

type App = NonNullable<Parameters<typeof renderApp>[0]>;

async function open({
  change = {},
  more = [],
  source: parts = {},
  ...options
}: Omit<App, "source"> & {
  source?: Partial<SessionSource>;
  change?: Record<string, Partial<Session>>;
  more?: Session[];
} = {}) {
  const { sample, mission } = friends();
  const sessions = [...sample.sessions, ...more].map(
    (row) => ({ ...row, ...change[row.id] }) as Session,
  );
  const timelines = {
    ...sample.timelines,
    laptop: [
      {
        id: "e",
        kind: "tool",
        status: "done",
        duration: 1,
        time: Date.now(),
        tool: {
          kind: "edit",
          changes: [
            {
              change: "modified",
              path: "src/network.ts",
              binary: false,
              hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "x" }] }],
            },
          ],
        },
      } as never,
    ],
  };
  const source = {
    ...createMockSource({ ...sample, sessions, timelines }, { missions: [mission] }),
    ...parts,
  };
  const app = renderApp({ source, ...options });
  act(() => showView(laptop));
  await screen.findByText(/^Joining works now/);
  await screen.findByRole("textbox", { name: "Reply in the thread" });
  const put = (id: string, fields: Partial<Session>) => {
    const row = source.getState()!.sessions.find((entry) => entry.id === id)!;
    act(() => source.put({ sessions: [{ ...row, ...fields } as Session] }));
  };
  return { ...app, source, put };
}

test("Stop and the model act on the thread, and on the chat after a press there", async () => {
  const mode = { mode: "ask" } as const;
  const { user, source } = await open({
    change: {
      chat: { state: "working", workingSince: 1, ...mode } as Partial<Session>,
      laptop: mode,
    },
  });
  const stop = vi.spyOn(source, "stop");
  await user.click(threadBox());
  await act(async () => void runCommand(commandById("session.stop")));
  fireEvent.pointerDown(screen.getByText(/^Joining works now/));
  await act(async () => void runCommand(commandById("session.stop")));
  expect(stop.mock.calls).toEqual([["laptop"], ["chat"]]);
  await user.click(threadBox());
  await waitFor(() => expect(commandById("composer.model").available()).toBe(true));
  await act(async () => void runCommand(commandById("composer.model")));
  await screen.findByRole("dialog", { name: "Agent and model" });
  const opener = document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]');
  expect(opener?.closest("[data-conversation]")?.getAttribute("data-conversation")).toBe("laptop");
});

test("dictation starts in the box that was used last", async () => {
  const start = vi.fn<Microphone["start"]>(async () => async () => {});
  const dictation = createMockDictationSource({
    ticker: () => () => {},
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  const { user } = await open({ dictation });
  await user.click(threadBox());
  const key = { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true };
  await act(async () => void fireEvent.keyDown(window, key));
  await act(async () => void fireEvent.keyUp(window, key));
  const listens = await screen.findByRole("img", { name: /^Listening with / });
  expect(listens.closest("[data-conversation]")?.getAttribute("data-conversation")).toBe("laptop");
});

test("Send and go to next stays in the thread", async () => {
  const { user } = await open({ change: { mine: { unread: true } } });
  await user.type(threadBox(), "Continue");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() => expect(threadBox().value).toBe(""));
  expect(view()).toEqual(laptop);
  expect(current()).toBe("laptop");
});

test("a shortcut uses the agent and draft of the conversation last used", async () => {
  writeBindings({ "layout.thread": { keys: "Ctrl+Alt+Y", when: "agentRunning && composerEmpty" } });
  const { user } = await open();
  const keys = "{Control>}{Alt>}y{/Alt}{/Control}";
  await user.type(chatBox(), "A draft");
  await user.click(threadBox());
  await user.keyboard(keys);
  await waitFor(() => expect(document.activeElement).toBe(chatBox()));
  await user.clear(chatBox());
  await user.keyboard(keys);
  expect(document.activeElement).toBe(chatBox());
  await user.type(threadBox(), "A reply");
  await user.keyboard(keys);
  expect(document.activeElement).toBe(threadBox());
});

test("the command for the thread follows its changed keys, and is there only with a thread", async () => {
  writeSavedSetting("keyboard.shortcuts", { "layout.thread": "Ctrl+Alt+Y" });
  const { user } = await open();
  const command = commandById("layout.thread");
  expect(command.available()).toBe(true);
  await user.click(chatBox());
  await user.keyboard("{Control>}{Alt>}y{/Alt}{/Control}");
  await waitFor(() => expect(document.activeElement).toBe(threadBox()));
  await user.click(button(/^Project pane/));
  expect(command.available()).toBe(true);
  act(() => showView(list));
  expect(command.available()).toBe(false);
  act(() => showView({ kind: "session", id: "laptop" }));
  expect(command.available()).toBe(false);
});

const nested = session("helper", { parent: "laptop", title: "Read the logs", state: "working" });
const helpers = Array.from({ length: 8 }, (_, index) =>
  session(`helper${index}`, { parent: "laptop", title: `Look at log ${index}`, state: "done" }),
);

test.each<[string, RegExp, string]>([
  ["changes", /^Changes/, "Changes"],
  ["a pull request", /^Pull request #7/, "PRs"],
  ["more subagents", /^(Show )?\d+ more|^All \d+|^More/, "Subagents"],
])(
  "%s in the summary opens the page with its tab, and Back the thread",
  async (_name, name, tab) => {
    const { user } = await open({
      more: [nested, ...helpers],
      change: {
        laptop: {
          pullRequest: { number: 7, state: "open", checks: "none", failed: 0, pending: 0 },
        } as Partial<Session>,
      },
    });
    await user.click(button("Make wide"));
    const card = () => screen.queryByRole("complementary", { name: "Session summary" });
    if (!card()) await user.click(thread().getByRole("button", { name: "Session summary" }));
    const lines = within(
      card() ?? (await screen.findByRole("dialog", { name: "Session summary" })),
    );
    await user.click((await lines.findAllByRole("button", { name }))[0]!);
    await waitFor(() => expect(view()).toEqual({ kind: "session", id: "laptop" }));
    expect(
      await screen.findByRole("tab", { name: new RegExp(`^${tab}`), selected: true }),
    ).toBeTruthy();
    act(goBack);
    expect(view()).toEqual(laptop);
  },
);

test("a question for the side chat opens the page of the thread", async () => {
  const { listAgents } = createAgentSource({ sessions: [] });
  const { source } = await open({
    source: { listAgents },
    change: { laptop: { agent: "sample-ready" } },
  });
  await act(async () => {
    source.write("laptop", { id: "x", kind: "user", text: "Try both networks", time: 1 });
  });
  const words = await thread().findByText("Try both networks");
  await waitFor(() => expect(commandById("composer.model").available()).toBe(true));
  markWords(words);
  fireEvent.click(await screen.findByRole("button", { name: "Ask in side chat" }));
  expect(view()).toEqual({ kind: "session", id: "laptop" });
  expect(await screen.findByRole("tab", { name: "Side chat", selected: true })).toBeTruthy();
});

test("a notice about the thread is held back only while it is on the screen", async () => {
  writeSavedSetting("notify.asked", false);
  writeSavedSetting("notify.finished", "sound");
  type Listener = Parameters<SessionSource["subscribeNotifications"]>[0];
  let receive: Listener = () => {};
  const show = vi.fn<DesktopNotifications["show"]>(() => new Promise(() => {}));
  const nothing = () => () => {};
  let press: (key: string) => void = () => {};
  const { getConnection, subscribeConnection } = createAgentSource({ sessions: [] });
  const { user, put } = await open({
    change: { laptop: { state: "done", unread: true } as Partial<Session> },
    source: {
      getConnection,
      subscribeConnection,
      subscribeNotifications: (listener) => {
        receive = listener;
        return () => {};
      },
    },
    desktop: {
      notifications: {
        supported: async () => true,
        focused: async () => true,
        show,
        close: vi.fn<DesktopNotifications["close"]>(),
        setBadge: async () => false,
        onFocusChange: nothing,
        onClick: (listener) => {
          press = listener as typeof press;
          return () => {};
        },
      },
    },
  });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  let sent = 0;
  const comes = () => {
    show.mockClear();
    put("laptop", { state: "done", unread: true } as Partial<Session>);
    const id = `n${++sent}`;
    act(() =>
      receive({ id, session: "laptop", cause: "finished", request: null, at: sent }, false),
    );
    return show.mock.calls.length > 0;
  };
  expect(comes()).toBe(false);
  await user.click(screen.getByRole("tab", { name: "Context" }));
  expect(comes()).toBe(true);
  act(() => press("local/laptop"));
  await waitFor(() => expect(comes()).toBe(false));
  expect(view()).toEqual(laptop);
  await user.click(button(/^Project pane/));
  expect(comes()).toBe(true);
});

test("a thread and a chat at their end are both seen once the window has the focus", async () => {
  let focused = false;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  const { source } = await open({
    change: { chat: { unread: true }, laptop: { state: "done", unread: true } as Partial<Session> },
  });
  const seen = vi.spyOn(source, "markSeen").mockResolvedValue(ok(undefined));
  const focus = () => {
    seen.mockClear();
    focused = true;
    fireEvent.focus(window);
    focused = false;
    return seen.mock.calls.map(([id]) => id).sort();
  };
  expect(focus()).toEqual(["chat", "laptop"]);
  fireEvent.click(screen.getByRole("tab", { name: "Context" }));
  await waitFor(() => expect(focus()).toEqual(["chat"]));
  fireEvent.click(screen.getByRole("tab", { name: /^Threads/ }));
  await waitFor(() => expect(focus()).toEqual(["chat", "laptop"]));
});

test("a thread that is opened from the palette takes the focus", async () => {
  const { user } = await open();
  await user.click(chatBox());
  await user.keyboard("{Control>}k{/Control}");
  const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
  await user.type(palette.getByRole("combobox"), "Invite a friend");
  await user.click(await palette.findByRole("option", { name: /^Invite a friend by link/ }));
  expect(view()).toEqual({ ...list, thread: idOf("invite") });
  await waitFor(() => expect(current()).toBe("invite"));
  await waitFor(() => expect(document.activeElement).toBe(threadBox()));
});

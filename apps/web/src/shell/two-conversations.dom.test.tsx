import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { commandById, commands, runCommand } from "../commands";
import type { Microphone } from "../dictation";
import type { DesktopNotifications } from "../desktop";
import { requestCard } from "../requests";
import { repositoryOf } from "../test/git";
import { agentItem } from "../test/timeline";
import { writeSavedSetting } from "../saved-settings";
import {
  currentConversation,
  ok,
  openedSession,
  type Session,
  type SessionSource,
  subscribeCurrentConversation,
} from "../sessions";
import {
  createMockDictationSource,
  createMockGitSource,
  currentView,
  getHistory,
  goBack,
  openSettings,
  renderApp,
  setWindowSize,
  showView,
} from "../test/app";
import { createAgentSource } from "../test/agents";
import { friendsSource, missionId } from "../test/missions";
import { markWords } from "../test/selection";
import { session, useFakeClock } from "../test/sessions";
import { ProjectWithSecond, resetBeside, showBeside } from "./beside-chat";

vi.mock(import("../missions"), async (original) => {
  const all = await original();
  return {
    ...all,
    MissionView: (props) => <ProjectWithSecond Project={all.MissionView} {...props} />,
  };
});

const project = { kind: "mission", machine: "local", id: missionId } as const;
const view = () => currentView(getHistory());
const page = (id: string) => {
  const element = document.querySelector<HTMLElement>(`[data-conversation="${id}"]`);
  if (!element) throw new Error(`No conversation ${id}`);
  return element;
};
const inside = (id: string) => within(page(id));
const box = (id: string) =>
  inside(id).getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const current = () => currentConversation()?.session.id ?? null;
const use = (id: string) => act(() => box(id).focus());
const title = (id: string) => commandById(id).title;
const run = (id: string) => act(async () => void runCommand(commandById(id)));

beforeEach(() => {
  useFakeClock();
  resetBeside();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetBeside();
});

type App = NonNullable<Parameters<typeof renderApp>[0]>;

async function open(
  second: string | null = "laptop",
  {
    change = {},
    source: parts = {},
    ...options
  }: Omit<App, "source"> & {
    source?: Partial<SessionSource>;
    change?: Record<string, Partial<Session>>;
  } = {},
) {
  const source = { ...friendsSource(), ...parts };
  const put = (id: string, fields: Partial<Session>) => {
    const row = source.getState()!.sessions.find((entry) => entry.id === id)!;
    source.put({ sessions: [{ ...row, ...fields } as Session] });
  };
  for (const [id, fields] of Object.entries(change)) put(id, fields);
  const app = renderApp({ source, ...options });
  if (second !== null) showBeside({ session: second });
  act(() => showView(project));
  await screen.findByText(/^Joining works now/);
  if (second !== null) await inside(second).findByRole("textbox", { name: "Message" });
  return {
    ...app,
    source,
    put: (id: string, fields: Partial<Session>) => act(() => put(id, fields)),
  };
}

const working = { state: "working", workingSince: 1 } as Partial<Session>;
const hold = { reason: "building", until: Date.now() + 3_600_000 } as Session["hold"];

describe("the conversation that a command acts on", () => {
  test("a link uses the checkout of its own conversation and leaving cancels its result", async () => {
    const git = createMockGitSource({ repositories: { laptop: repositoryOf() } });
    const { source, user } = await open("laptop", { git });
    await act(async () =>
      source.write(
        "laptop",
        agentItem(1, "[Patch](https://github.com/sample/whaleshark/commit/aaaaaaa)"),
      ),
    );
    use("chat");
    git.setHold(["commits"]);
    await user.click(await inside("laptop").findByRole("link", { name: "Patch" }));
    await waitFor(() =>
      expect(git.pending()[0]).toMatchObject({
        session: "laptop",
        action: "commits",
        params: { lookup: "aaaaaaa" },
      }),
    );
    act(() => showView({ kind: "session", id: "mine" }));
    await act(async () => git.pending()[0]!.release());
    expect(view()).toEqual({ kind: "session", id: "mine" });
    expect(screen.queryByText("aaaaaaaa")).toBeNull();
  });

  test("is the one used last, else the chat with the coordinator", async () => {
    await open();
    expect(current()).toBe("chat");
    use("laptop");
    expect(current()).toBe("laptop");
    fireEvent.pointerDown(inside("chat").getByText(/^Joining works now/));
    expect(current()).toBe("chat");
    expect(openedSession()).toBeNull();
    showBeside({ chat: false, session: "invite" });
    expect(current()).toBeNull();
    use("invite");
    expect(current()).toBe("invite");
  });

  test("is the open session on its page, also while a pane covers it, and none elsewhere", async () => {
    const { user, source } = await open(null);
    act(() => showView({ kind: "session", id: "mine" }));
    act(() => setWindowSize(800));
    await user.click(await screen.findByRole("button", { name: "Tools pane" }));
    expect(currentConversation()).toEqual(openedSession());
    expect(currentConversation()).toEqual({
      source,
      session: source.getState()!.sessions.find(({ id }) => id === "mine"),
    });
    for (const next of ["new", "missions", "usage"] as const) {
      act(() => showView({ kind: next }));
      expect(current()).toBeNull();
    }
  });

  test("keeps its place while the focus is in a menu it opened, the palette or the project pane", async () => {
    const { user } = await open();
    use("laptop");
    await user.click(screen.getByRole("button", { name: "Second menu" }));
    await screen.findByRole("menu");
    expect(current()).toBe("laptop");
    await user.keyboard("{Escape}");
    use("chat");
    fireEvent.pointerDown(screen.getByRole("button", { name: "Second menu" }));
    expect(current()).toBe("laptop");
    use("laptop");
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(document.activeElement?.closest("[role=dialog]")).toBeTruthy());
    expect(current()).toBe("laptop");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: "Context" }));
    expect(current()).toBe("laptop");
  });

  test("goes to what is left when it is covered or gone, and comes back with it", async () => {
    await open();
    use("laptop");
    const heard = vi.fn();
    onTestFinished(subscribeCurrentConversation(heard));
    showBeside({ visible: false });
    expect(current()).toBe("chat");
    expect(heard).toHaveBeenCalled();
    showBeside({ visible: true });
    expect(current()).toBe("laptop");
    showBeside({ session: null });
    expect(current()).toBe("chat");
    showBeside({ session: "laptop" });
    expect(current()).toBe("laptop");
  });

  test("is none while the project pane covers the only chat", async () => {
    const { user } = await open(null, { width: 600 });
    expect(current()).toBe("chat");
    await user.click(screen.getByRole("button", { name: /^Project pane/ }));
    expect(current()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show the chat" }));
    expect(current()).toBe("chat");
  });

  test("is the same one after Settings, and starts anew on the next visit", async () => {
    await open();
    use("laptop");
    act(() => openSettings());
    expect(current()).toBeNull();
    act(goBack);
    await waitFor(() => expect(current()).toBe("laptop"));
    act(() => showView({ kind: "session", id: "mine" }));
    act(goBack);
    await waitFor(() => expect(current()).toBe("chat"));
  });
});

describe("commands", () => {
  test("Stop and Compact act on the conversation used last and name it", async () => {
    const { source, put } = await open("laptop", { change: { chat: working } });
    const stop = vi.spyOn(source, "stop");
    expect(title("session.stop")).toBe("Stop the coordinator");
    use("laptop");
    expect(title("session.stop")).toBe("Stop “Laptop between two networks”");
    await run("session.stop");
    expect(stop.mock.calls).toEqual([["laptop"]]);
    use("chat");
    await run("session.stop");
    expect(stop.mock.calls).toEqual([["laptop"], ["chat"]]);

    const compact = vi.spyOn(source, "compact").mockResolvedValue(ok(undefined));
    put("chat", { state: "done" });
    expect(title("session.compact")).toBe("Compact the conversation with the coordinator");
    await run("session.compact");
    use("laptop");
    expect(title("session.compact")).toBe("Compact “Laptop between two networks”");
    await run("session.compact");
    expect(compact.mock.calls).toEqual([["chat"], ["laptop"]]);
  });

  test("Stop says that it also stops subagents, and a session page keeps its titles", async () => {
    const { source } = await open("laptop");
    act(() => source.put({ sessions: [session("child", { parent: "chat", state: "working" })] }));
    expect(title("session.stop")).toBe("Stop the coordinator and running subagents");
    act(() => showView({ kind: "session", id: "laptop" }));
    expect(title("session.stop")).toBe("Stop the agent");
    expect(title("session.compact")).toBe("Compact the conversation");
  });

  test("Stop does nothing when its target changed while the palette was open", async () => {
    const { user, source } = await open("laptop", { change: { chat: working } });
    const stop = vi.spyOn(source, "stop");
    use("laptop");
    await user.keyboard("{Control>}k{/Control}");
    const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await user.type(palette.getByRole("combobox"), "stop agent");
    await palette.findByRole("option", { name: "Stop “Laptop between two networks”" });
    showBeside({ session: null });
    await user.click(await palette.findByRole("option", { name: "Stop the coordinator" }));
    expect(stop).not.toHaveBeenCalled();
  });

  test.each([
    ["composer.model", "Agent and model"],
    ["composer.permissions", "Permissions"],
    ["session.switchAgent", "Agent and model"],
  ])("%s opens the picker of the conversation used last", async (id, name) => {
    const mode = { mode: "ask" } as const;
    const { user } = await open("invite", { change: { invite: mode, chat: mode } });
    const opener = () =>
      document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]') as HTMLElement;
    for (const target of ["invite", "chat", "invite"]) {
      use(target);
      await waitFor(() => expect(commandById(id).available()).toBe(true));
      await run(id);
      await screen.findByRole("dialog", { name });
      expect(page(target).contains(opener())).toBe(true);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog", { name })).toBeNull());
    }
  });

  test("what belongs to a session page is not offered in a project", async () => {
    await open();
    const kept = [
      /^session\.(archive|changes|subagents|sideChat|moveToWorktree)$/,
      /^(git|files|browser)\.(?!go$)/,
    ];
    const ids = commands.map(({ id }) => id).filter((id) => kept.some((kind) => kind.test(id)));
    expect(ids.length).toBeGreaterThan(15);
    for (const used of ["chat", "laptop"]) {
      use(used);
      expect(ids.filter((id) => commandById(id).available())).toEqual([]);
    }
  });
});

describe("Stop inside a conversation", () => {
  test("each button stops its own session, whichever was used last", async () => {
    const { source } = await open("laptop", { change: { chat: working } });
    const stop = vi.spyOn(source, "stop");
    const press = (id: string) =>
      act(async () => inside(id).getByRole("button", { name: "Stop" }).click());
    use("chat");
    await press("laptop");
    expect(stop.mock.calls).toEqual([["laptop"]]);
    use("laptop");
    await press("chat");
    expect(stop.mock.calls).toEqual([["laptop"], ["chat"]]);
  });

  test("each question about held work stops its own session", async () => {
    const { user, source } = await open("laptop", {
      change: { chat: { ...working, hold }, laptop: { ...working, hold } },
    });
    const stop = vi.spyOn(source, "stop");
    const name = "Stop the background work?";
    const ask = async (id: string) => {
      await act(async () => inside(id).getByRole("button", { name: "Stop" }).click());
      return within(await screen.findByRole("dialog", { name }));
    };
    const [first, second] = ["chat", "laptop"] as const;
    use(second);
    const question = await ask(first);
    expect(screen.getAllByRole("dialog", { name })).toHaveLength(1);
    await user.click(question.getByRole("button", { name: "Stop" }));
    expect(stop.mock.calls).toEqual([[first]]);
    use(first);
    await user.click((await ask(second)).getByRole("button", { name: "Stop" }));
    expect(stop.mock.calls).toEqual([[first], [second]]);
  });

  test("the question still comes after the other conversation left", async () => {
    const { user, source } = await open("laptop", { change: { chat: { ...working, hold } } });
    const stop = vi.spyOn(source, "stop");
    showBeside({ session: null });
    await run("session.stop");
    const question = within(await screen.findByRole("dialog"));
    await user.click(question.getByRole("button", { name: "Stop" }));
    expect(stop.mock.calls).toEqual([["chat"]]);
  });
});

describe("dictation", () => {
  async function dictating(second: string) {
    const start = vi.fn<Microphone["start"]>(async () => async () => {});
    const dictation = createMockDictationSource({
      ticker: () => () => {},
      microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
    });
    return { ...(await open(second, { dictation })), start };
  }
  const key = { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true };
  const down = () => act(async () => void fireEvent.keyDown(window, key));
  const up = () => act(async () => void fireEvent.keyUp(window, key));
  const heard = (id: string) => inside(id).queryByRole("img", { name: /^Listening with / });
  const pressed = async (id: string) => {
    await down();
    await up();
    expect(heard(id)).toBeTruthy();
  };

  test.each([
    ["chat", "laptop"],
    ["laptop", "chat"],
  ])("the shortcut starts in %s, used last, and not in %s", async (used, other) => {
    await dictating("laptop");
    if (used === "laptop") {
      showBeside({ chat: false });
      showBeside({ chat: true });
    }
    use(other);
    use(used);
    await pressed(used);
    expect(heard(other)).toBeNull();
  });

  test("a held shortcut finishes the box it started in", async () => {
    writeSavedSetting("dictation.shortcut", "hold");
    await dictating("laptop");
    use("chat");
    await down();
    expect(heard("chat")).toBeTruthy();
    use("laptop");
    await up();
    expect(heard("chat")).toBeNull();
    expect(inside("chat").getByRole("img", { name: /^Writing the last words / })).toBeTruthy();
    expect(heard("laptop")).toBeNull();
  });

  test("the button of a box starts there without being used first", async () => {
    await dictating("laptop");
    use("laptop");
    // The message box is the last thing in the conversation, below the cards.
    const button = inside("chat").getAllByRole("button", { name: "Dictate" }).at(-1)!;
    await act(async () => button.click());
    expect(heard("chat")).toBeTruthy();
    expect(heard("laptop")).toBeNull();
  });
});

describe("notices", () => {
  test.each([
    ["laptop", "chat"],
    ["chat", "laptop"],
  ])("once %s leaves, only those about %s are held back", async (gone, left) => {
    writeSavedSetting("notify.asked", false);
    writeSavedSetting("notify.finished", "sound");
    type Listener = Parameters<SessionSource["subscribeNotifications"]>[0];
    let receive: Listener = () => {};
    const show = vi.fn<DesktopNotifications["show"]>(() => new Promise(() => {}));
    const close = vi.fn<DesktopNotifications["close"]>();
    const nothing = () => () => {};
    const { getConnection, subscribeConnection } = createAgentSource({ sessions: [] });
    const { put } = await open("laptop", {
      change: { chat: { unread: true }, laptop: { unread: true } },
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
          close,
          setBadge: async () => false,
          onFocusChange: nothing,
          onClick: nothing,
        },
      },
    });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    let sent = 0;
    const tell = (session: string) => {
      show.mockClear();
      put(session, { state: "done", unread: true });
      act(() =>
        receive({ id: `n${++sent}`, session, cause: "finished", request: null, at: sent }, false),
      );
      return show.mock.calls.map(([{ key }]) => key);
    };
    const showGone = (shown: boolean) =>
      showBeside(gone === "chat" ? { chat: shown } : { visible: shown });
    expect([...tell("chat"), ...tell("laptop")]).toEqual([]);
    showGone(false);
    expect(tell(left)).toEqual([]);
    expect(tell(gone)).toEqual([`local/${gone}`]);
    close.mockClear();
    showGone(true);
    expect(close).toHaveBeenCalledWith(`local/${gone}`);
    expect([...tell("chat"), ...tell("laptop")]).toEqual([]);
  });
});

describe("requests", () => {
  test("a card is found by its session, first in its own conversation", async () => {
    await open("windows");
    const cards = [...document.querySelectorAll<HTMLElement>("[data-request-card]")];
    expect(cards.map((card) => card.dataset.requestCard)).toEqual(["windows"]);
    expect(page("windows").contains(requestCard("windows"))).toBe(true);
    showBeside({ session: "laptop" });
    expect(requestCard("windows")).toBeNull();
    expect(requestCard("laptop")).toBeNull();
    act(() => showView({ kind: "session", id: "mine" }));
    expect(requestCard("windows")).toBeNull();
  });

  test("after an answer the focus stays in the conversation where the card stood", async () => {
    const { user } = await open("windows");
    await user.click(inside("windows").getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(document.activeElement).toBe(box("windows")));
  });

  test("both conversations note an answer, and leaving one forgets only its own", async () => {
    const { user, put } = await open("windows");
    put("mine", {
      state: "needs-you",
      request: { id: "x", kind: "approval", at: 1, seq: 1 },
    } as Partial<Session>);
    await user.click(inside("windows").getByRole("button", { name: "Allow" }));
    await inside("windows").findByRole("button", { name: "1 more needs you · Next" });
    showBeside({ chat: false });
    expect(inside("windows").getByRole("button", { name: "1 more needs you · Next" })).toBeTruthy();
  });
});

test("two unread conversations at their end are seen once the window has the focus", async () => {
  let focused = false;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  const { source } = await open("laptop", {
    change: { chat: { unread: true }, laptop: { unread: true } },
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

  const region = inside("chat").getByRole("region", { name: "Conversation" });
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, value: 900 },
    clientHeight: { configurable: true, value: 300 },
  });
  expect(focus()).toEqual(["laptop"]);
  showBeside({ visible: false });
  expect(focus()).toEqual([]);
  showBeside({ visible: true });
  Object.defineProperty(region, "scrollHeight", { configurable: true, value: 300 });
  showBeside({ session: null });
  expect(focus()).toEqual(["chat"]);
});

test("Find belongs to the focused conversation", async () => {
  const { user, source } = await open();
  const requests = vi.spyOn(source, "findTimeline");
  use("laptop");
  fireEvent.keyDown(box("laptop"), { key: "f", ctrlKey: true });
  const query = inside("laptop").getByRole("textbox", { name: "Find in conversation" });
  expect(inside("chat").queryByRole("search")).toBeNull();
  await user.type(query, "port");
  await waitFor(() => expect(requests).toHaveBeenCalledWith("laptop", "port", undefined));
  expect(requests.mock.calls.every(([id]) => id === "laptop")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Second menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Find in conversation" }));
  expect(document.activeElement).toBe(query);
  expect((query as HTMLInputElement).selectionEnd).toBe(4);
});

test("the menu items of the second conversation stand in its own header", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Second menu" }));
  expect(await screen.findByRole("menuitem", { name: "Your messages" })).toBeTruthy();
  const main = screen.getByRole("main");
  expect(within(main).getAllByRole("button", { name: "Second menu" })).toHaveLength(1);
});

test("Send and go to next goes on from the chat, and stays from the second conversation", async () => {
  const { user } = await open("invite", { change: { mine: { unread: true } } });
  const chord = "{Control>}{Shift>}{Enter}{/Shift}{/Control}";
  await user.type(box("invite"), "Continue");
  await user.keyboard(chord);
  await waitFor(() => expect(box("invite").value).toBe(""));
  await inside("invite").findByText("Continue");
  expect(view()).toEqual(project);
  await user.type(box("chat"), "Continue");
  await user.keyboard(chord);
  await waitFor(() => expect(view()).toEqual({ kind: "session", id: "mine" }));
});

test("a question for the side chat of the second conversation opens its session", async () => {
  const { listAgents } = createAgentSource({ sessions: [] });
  const { source } = await open("laptop", {
    source: { listAgents },
    change: { laptop: { agent: "sample-ready" } },
  });
  act(() => {
    source.write("laptop", { id: "x", kind: "user", text: "Try both networks", time: 1 });
  });
  markWords(await inside("laptop").findByText("Try both networks"));
  fireEvent.click(await screen.findByRole("button", { name: "Ask in side chat" }));
  expect(view()).toEqual({ kind: "session", id: "laptop" });
  expect(await screen.findByRole("tab", { name: "Side chat", selected: true })).toBeTruthy();
});

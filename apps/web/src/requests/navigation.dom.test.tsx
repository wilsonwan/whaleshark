import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory } from "../history/history";
import { writeSavedSetting } from "../saved-settings";
import { toggleSidebar } from "../layout/layout";
import { ownRequestCard, requestCard } from "./navigation";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { createAgentSource, openSession, startApp } from "../test/agents";
import { renderApp, showView } from "../test/app";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { approvalRequest, questionRequest, secretRequest } from "../test/requests";
import { chatCard, findChatCard } from "../test/cards";
import { colourQuestion, friends, friendsAsked, missionId } from "../test/missions";
import { createMockSource, needing, openItem, project, session, T0 } from "../test/sessions";

const next = commandById("session.nextRequest");
const button = () => screen.getByRole("button", { name: next.title });

async function connectedPair() {
  const local = localSummary(undefined, { selection: 1 });
  const remote = sshSummary(forgeId, "Build");
  const store = createMachinesStore(fakeMachines([local, remote]).part);
  const request = approvalRequest();
  const part = () =>
    createAgentSource({
      sessions: [needing("same", "approval", T0, { unread: true }, request)],
      timelines: { same: [openItem(request)] },
    });
  const here = part();
  const there = part();
  const source = mergedSource(store, (row) => (row.id === "local" ? here : there));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  return { user, source, here, there };
}

test("equal waits on different connections count separately, use the full id to break ties, and preserve the filter", async () => {
  const { user, source, here, there } = await connectedPair();
  const markHere = vi.spyOn(here, "markRead");
  const markThere = vi.spyOn(there, "markRead");
  expect(
    screen.getByRole("button", { name: next.title, description: "2 sessions waiting" }),
  ).toBeTruthy();
  await user.click(button());
  expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same" });
  expect(markHere).not.toHaveBeenCalled();
  expect(markThere).toHaveBeenCalledExactlyOnceWith("same");
  expect(source.getState()?.filter).toBe("local");
  act(() => here.disconnect());
  await machinesConnected(source.root, 1);
  expect(screen.queryByRole("button", { name: next.title })).toBeNull();
  expect(next.available()).toBe(false);
  act(() => here.reconnect());
  await machinesConnected(source.root, 2);
  await user.click(button());
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/same" });
});

test("after an answer, the next session opens also on another computer", async () => {
  const { user } = await connectedPair();
  await openSession("local/same");
  await user.click(screen.getByRole("button", { name: "Allow" }));
  await user.click(await screen.findByRole("button", { name: "1 more needs you · Next" }));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same" });
});

test("a request answered before the next merged frame is skipped on activation", async () => {
  const { there } = await connectedPair();
  const control = button();
  await act(async () => {
    there.put({ sessions: [session("same")] });
    fireEvent.click(control);
  });
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/same" });
  expect(runCommand(next)).toBe(false);
  await waitFor(() => expect(screen.queryByRole("button", { name: next.title })).toBeNull());
});

test("disconnecting keeps the question draft for the reconnect and takes the other session out of navigation", async () => {
  const question = questionRequest();
  const { source, user } = startApp({
    sessions: [needing("a", "question", T0, {}, question), needing("b")],
    timelines: { a: [openItem(question)] },
  });
  await openSession("a");
  const answer = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
  await user.type(answer(), "unsubmitted");
  expect(next.available()).toBe(true);
  act(() => source.disconnect());
  expect(answer().disabled).toBe(true);
  expect(screen.queryByRole("button", { name: next.title })).toBeNull();
  expect(runCommand(next)).toBe(false);
  act(() => source.reconnect());
  expect(answer().value).toBe("unsubmitted");
  expect(answer().disabled).toBe(false);
  expect(next.available()).toBe(true);
});

test("leaving a connection masks and clears an unsent secret, even on reconnect", async () => {
  const secret = secretRequest();
  const { source, user } = startApp({
    sessions: [needing("a", "secret", T0, {}, secret)],
    timelines: { a: [openItem(secret)] },
  });
  await openSession("a");
  const input = () => screen.getByLabelText<HTMLInputElement>(secret.what);
  const original = input();
  await user.type(original, "sample-value");
  await user.click(screen.getByRole("button", { name: "Show" }));
  act(() => source.disconnect());
  expect(original.value).toBe("");
  expect(input().disabled).toBe(true);
  act(() => source.reconnect());
  expect(input().type).toBe("password");
  expect(input().value).toBe("");
});

test("toggling the sidebar keeps keyboard focus on the single Next request control", async () => {
  const { user } = startApp({ sessions: [needing("a")] });
  act(() => button().focus());
  await user.keyboard("{Control>}b{/Control}");
  expect(document.activeElement).toBe(button());
  await user.keyboard("{Control>}b{/Control}");
  expect(document.activeElement).toBe(button());
});

test.each([true, false])(
  "losing the final wait while focused returns focus to a nearby control, sidebar shown %s",
  async (shown) => {
    const { source } = startApp({ sessions: [needing("a")] });
    if (!shown) act(toggleSidebar);
    act(() => button().focus());
    act(() => source.put({ sessions: [session("a")] }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: shown ? /^Session a,/ : "Sidebar" }),
      ),
    );
  },
);

test("send and go to next opens a request on another connected computer even with the same session id", async () => {
  const { user, here } = await connectedPair();
  act(() => here.put({ sessions: [session("same")] }));
  await openSession("local/same");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Continue");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() =>
    expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same" }),
  );
  expect(here.send).toHaveBeenCalledTimes(1);
});

test("send and go to next follows manual folder positions for unread sessions", async () => {
  const source = createAgentSource({
    sessions: [
      session("write"),
      session("latest", { state: "done", unread: true, lastActivity: Date.now() }),
      session("first", {
        state: "done",
        unread: true,
        project: "p2",
        lastActivity: Date.now() - 1000,
      }),
    ],
    features: ["folder-order", "folder-pins"],
  });
  source.put({ projects: [project("p2")] });
  writeSavedSetting("sidebar.grouping", "project");
  writeSavedSetting("sidebar.folderOrderMode", "manual");
  writeSavedSetting("sidebar.folderOrder", ["project:p2", "project:p1"]);
  writeSavedSetting("sidebar.pinnedFolders", ["project:p1"]);
  const { user } = renderApp({ source });
  await openSession("write");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Go");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() => expect(currentView(getHistory())).toEqual({ kind: "session", id: "first" }));
});

test("send and go to next skips requests on a disconnected computer", async () => {
  const { user, source, here, there } = await connectedPair();
  act(() => {
    there.disconnect();
    here.put({ sessions: [session("same"), session("ready", { state: "done", unread: true })] });
  });
  await machinesConnected(source.root, 1);
  await openSession("local/same");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Go");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() =>
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/ready" }),
  );
});

describe("in projects", () => {
  const place = { kind: "mission", machine: "local", id: missionId } as const;
  const colours = "Question from the thread Choose the colours";
  const windows = "Permission for the thread Windows installer";
  const view = () => currentView(getHistory());
  const key = "{Control>}{Alt>}u{/Alt}{/Control}";
  const minute = 60_000;

  /** The permission waits for six minutes, the question for three, and "mine" for four. */
  async function open({
    width = 1440,
    change = () => {},
  }: { width?: number; change?: (asked: ReturnType<typeof friendsAsked>) => void } = {}) {
    const now = Date.now();
    const asked = friendsAsked(colourQuestion, now);
    asked.mission.asks = [];
    const request = approvalRequest("mine");
    const at = now - 4 * minute;
    asked.sample.sessions = asked.sample.sessions.map((row) =>
      row.id === "mine" ? needing("mine", "approval", at, { title: row.title }, request) : row,
    );
    Object.assign(asked.sample.timelines, { mine: [openItem(request, at)] });
    change(asked);
    const source = createMockSource(asked.sample, { missions: [asked.mission] });
    const { user } = renderApp({ source, width });
    await waitFor(() => expect(source.missions!.snapshot().rows.size).toBe(1));
    return { user, source };
  }
  const isFocused = (name: string) =>
    waitFor(() => expect(document.activeElement).toBe(chatCard(name)));

  const own = approvalRequest("own");
  const withOwnRequest = ({ sample }: ReturnType<typeof friendsAsked>) => {
    const { title, mission } = sample.sessions.find(({ id }) => id === "chat")!;
    sample.sessions = [needing("chat", "approval", 1, { title, mission: mission! }, own, 90)];
    sample.timelines.chat = [...sample.timelines.chat, openItem(own)];
  };

  test("the key goes round all that waits, the longest first, with a card focused as a whole", async () => {
    const { user } = await open();
    expect(
      screen.getByRole("button", { name: next.title, description: "3 sessions waiting" }),
    ).toBeTruthy();
    await user.keyboard(key);
    expect(view()).toEqual(place);
    await isFocused(windows);
    await user.keyboard(key);
    expect(view()).toEqual({ kind: "session", id: "mine" });
    await user.keyboard(key);
    expect(view()).toEqual(place);
    await isFocused(colours);
    await user.keyboard(key);
    await isFocused(windows);
  });

  test("the project on the page comes first until the focus is in one of its cards", async () => {
    const { user } = await open({
      change: ({ sample }) => {
        const row = sample.sessions.find(({ id }) => id === "mine")!;
        Object.assign(row.request!, { at: 1 });
      },
    });
    act(() => showView(place));
    await findChatCard(windows);
    await user.click(screen.getByRole("button", { name: next.title }));
    await isFocused(windows);
    await user.click(screen.getByRole("button", { name: next.title }));
    await isFocused(colours);
    await user.keyboard(key);
    expect(view()).toEqual({ kind: "session", id: "mine" });
  });

  test("an ask of the coordinator is in the order while its project is on the page", async () => {
    const { user } = await open({
      change: ({ mission, sample }) => {
        mission.asks = friends().mission.asks!.map((ask) => ({ ...ask, at: Date.now() }));
        sample.sessions = sample.sessions.filter(({ id }) => id !== "mine");
      },
    });
    act(() => showView(place));
    await findChatCard("The coordinator asks");
    for (const name of [windows, colours, "The coordinator asks", windows]) {
      await user.keyboard(key);
      await isFocused(name);
    }
  });

  test("a card that was put away is opened again, and the palette leads there too", async () => {
    const { user } = await open();
    act(() => showView(place));
    for (const name of [windows, colours]) {
      const card = await findChatCard(name);
      await user.click(within(card).getByRole("button", { name: "Later" }));
      expect(chatCard(name).dataset.cardState).toBe("away");
    }
    await user.keyboard("{Control>}k{/Control}");
    const menu = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await waitFor(() => expect(document.activeElement).toBe(menu.getByRole("combobox")));
    await user.paste("> next secret");
    await user.keyboard("{Enter}");
    await isFocused(windows);
    expect(chatCard(windows).dataset.cardState).toBe("open");
    expect(chatCard(colours).dataset.cardState).toBe("away");
  });

  test("in a narrow window the chat is shown when the pane or a thread covers it", async () => {
    const { user } = await open({ width: 600 });
    act(() => showView(place));
    await user.click(await screen.findByRole("button", { name: /^Project pane, / }));
    await user.click(await screen.findByRole("button", { name: /^Laptop between two networks/ }));
    await screen.findByRole("textbox", { name: "Reply in the thread" });
    await user.keyboard(key);
    await isFocused(windows);
    expect(screen.queryByRole("textbox", { name: "Reply in the thread" })).toBeNull();
  });

  test("the coordinator's own request has the focus above the message box", async () => {
    const { user } = await open({ change: withOwnRequest });
    await user.keyboard(key);
    expect(view()).toEqual(place);
    await waitFor(() => expect(document.activeElement).toBe(ownRequestCard("chat")));
  });

  test("the focus that it gives a card shows, unlike that of a click", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    onTestFinished(() => focus.mockRestore());
    const visibly = () =>
      focus.mock.contexts.filter((_, at) => focus.mock.calls[at]![0]?.focusVisible);
    const { user } = await open();
    act(() => showView(place));
    await findChatCard(colours);
    await user.click(chatCard(colours));
    await isFocused(colours);
    expect(visibly()).toEqual([]);
    await user.keyboard(key);
    await isFocused(windows);
    expect(visibly()).toContain(chatCard(windows));
    await user.click(screen.getByRole("button", { name: next.title }));
    await waitFor(() => expect(document.activeElement).toBe(requestCard("mine")));
    expect(visibly()).toContain(requestCard("mine"));
  });

  test("the focus on the coordinator's own request shows too", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    onTestFinished(() => focus.mockRestore());
    const { user } = await open({ change: withOwnRequest });
    await user.keyboard(key);
    await waitFor(() => expect(document.activeElement).toBe(ownRequestCard("chat")));
    const at = focus.mock.contexts.lastIndexOf(ownRequestCard("chat")!);
    expect(focus.mock.calls[at]).toEqual([{ focusVisible: true }]);
  });

  test("a mark that a person set goes when it leads there from elsewhere, and not inside", async () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => focus.mockRestore());
    const { user, source } = await open();
    const isUnread = () => source.getState()!.sessions.find(({ id }) => id === "chat")!.unread;
    const mark = () =>
      act(async () => {
        await source.markUnread("chat");
      });
    await mark();
    await user.keyboard(key);
    await isFocused(windows);
    expect(isUnread()).toBe(false);
    await mark();
    act(() => showView({ ...place }));
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard(key);
    await isFocused(windows);
    expect(isUnread()).toBe(true);
  });

  test("an archived project and an automation are left out", async () => {
    const { source } = await open({
      change: ({ sample }) => {
        sample.sessions = sample.sessions.map((row) =>
          row.id === "mine" ? ({ ...row, automation: "daily" } as typeof row) : row,
        );
      },
    });
    expect(next.available()).toBe(true);
    await act(async () => {
      await source.missions!.call("missions.archive", { id: missionId, archived: true });
    });
    expect(next.available()).toBe(false);
    expect(screen.queryByRole("button", { name: next.title })).toBeNull();
  });
});

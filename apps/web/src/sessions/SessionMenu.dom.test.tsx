import { writeSavedSetting } from "../saved-settings";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { showView } from "../history";
import { connectedState, onLocal } from "../test/server";
import { deferred, done, failure } from "../test/agents";
import { createMachinesStore } from "../machines";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { friends, missionId } from "../test/missions";
import { mergedSource } from "./merged-source";
import { renderApp, toggleSidebar } from "../test/app";
import { hour, needing, project, session, T0, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { createMockSource, sampleSettings } from "./mock";

beforeEach(() => useFakeClock());
afterEach(() => {
  restoreRealTimers();
  vi.restoreAllMocks();
});

async function start(settings = sampleSettings) {
  const source = createMockSource({
    settings,
    projects: [project("p1")],
    sessions: [
      session("a", { title: "Fix the build" }),
      session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
    ],
  });
  const app = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  return { ...app, source };
}

const menuButton = () => screen.getByRole("button", { name: "Session menu" });
const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const main = () => within(screen.getByRole("main"));

test("sending once from Archived brings the conversation back without another request", async () => {
  const { source, user } = await start();
  const unarchive = vi.spyOn(source, "unarchive");
  const send = vi.spyOn(source, "send");
  act(() => source.put({ sessions: [session("a", { archivedAt: T0 })] }));
  await user.click(menuButton());
  expect(screen.getByText("Archived ·")).toBeTruthy();
  expect(await screen.findByRole("menuitem", { name: "Unarchive" })).toBeTruthy();
  await user.keyboard("{Escape}");
  const field = await main().findByRole("textbox", { name: "Message" });
  await user.type(field, "Continue here{Enter}");
  await waitFor(() =>
    expect(source.getState()?.sessions.find((row) => row.id === "a")?.archivedAt).toBeNull(),
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(unarchive).not.toHaveBeenCalled();
});

test("a session can opt out of automatic archive and return to the computer choice", async () => {
  const { user, source } = await start();
  const set = vi.spyOn(source, "setAutoArchive");
  const computer = "Use computer settings";
  const never = "Never archive automatically";
  for (const [current, next] of [
    [computer, never],
    [never, computer],
  ] as const) {
    await user.click(menuButton());
    const trigger = await screen.findByRole("menuitem", { name: "Automatic archive" });
    act(() => trigger.focus());
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menuitemradio", { name: current, checked: true })).toBeTruthy();
    const choice = screen.getByRole("menuitemradio", { name: next, checked: false });
    act(() => choice.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(set).toHaveBeenLastCalledWith("a", next === never));
    await user.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(screen.queryAllByRole("menu")).toHaveLength(0));
    expect(
      !!screen.queryByRole("button", { name: /Fix the build,.*never archive automatically/ }),
    ).toBe(next === never);
  }
});

async function choose(user: Awaited<ReturnType<typeof start>>["user"], name: string) {
  await user.click(menuButton());
  await user.click(await screen.findByRole("menuitem", { name }));
}

test("the header offers what the row in the sidebar offers, and the items of its page", async () => {
  const { user } = await start();
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Fix the build,/ }));
  await screen.findByRole("menu");
  const row = items().map((name) => name?.replace("F2", ""));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).toEqual([
    "Changes",
    "Files",
    "Terminal",
    "Browser",
    "Linked PRs and issues",
    "Subagents",
    "Pin",
    "Automatic archive",
    "Rename",
    "Suggest a new name",
    "Mark as unread",
    "Snooze",
    "Archive",
    "Copy session ID",
    "Your messages",
    "Find in conversation",
    "Restart agent",
    "Start the agent anew",
    "Side chatCtrl+Shift+S",
    "Move to folder…",
    "Move to worktree…",
    "Move into a project…",
    "Details",
  ]);
  expect(items().filter((name) => row.includes(name!))).toEqual(row);
});

test("copy uses the selected row or the header and omits only the computer prefix", async () => {
  const here = createMockSource({
    projects: [project("p1")],
    sessions: [session("local/row A", { title: "A different row" })],
  });
  const there = createMockSource({
    projects: [project("p1")],
    sessions: [session("same/id", { title: "Open conversation" })],
  });
  const store = createMachinesStore(
    fakeMachines([localSummary(), sshSummary(forgeId, "Studio")]).part,
  );
  const source = mergedSource(store, ({ id }) => (id === forgeId ? there : here));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  await act(async () => showView({ kind: "session", id: forgeId + "/same/id" }));
  fireEvent.contextMenu(screen.getByRole("button", { name: /^A different row,/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Copy session ID" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(await navigator.clipboard.readText()).toBe("local/row A");
  expect((await screen.findByText("Session ID copied.")).getAttribute("role")).toBe("status");
  expect(main().getByText("Open conversation")).toBeTruthy();
  await choose(user, "Copy session ID");
  expect(await navigator.clipboard.readText()).toBe("same/id");
  const localRestart = vi.spyOn(here, "restartAgent");
  const remoteRestart = vi.spyOn(there, "restartAgent");
  await choose(user, "Restart agent");
  expect(remoteRestart).toHaveBeenCalledExactlyOnceWith("same/id");
  expect(localRestart).not.toHaveBeenCalled();
});

test("copy works offline for an archived session and reports a clipboard failure", async () => {
  const { user, source } = await start();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: { state: "not-running", connectedBefore: true, ...onLocal },
    machine: "local",
    live: false,
    tooOld: false,
    lastFeatures: ["restart-agent"],
  });
  act(() => source.put({ sessions: [session("a", { archivedAt: T0 })] }));
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("Denied"));
  await choose(user, "Copy session ID");
  expect((await screen.findByText(/Could not copy the session ID/)).getAttribute("role")).toBe(
    "alert",
  );
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.queryByText("Session ID copied.")).toBeNull();
  await user.click(menuButton());
  expect(
    (await screen.findByRole("menuitem", { name: /Restart agent.*Reconnect/ })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
  await user.click(screen.getByRole("menuitem", { name: "Copy session ID" }));
  expect(write).toHaveBeenLastCalledWith("a");
  expect(await screen.findByText("Session ID copied.")).toBeTruthy();
});

const accepted = "Your next message will restart the agent and continue the same conversation.";

test("restart waits for acceptance, reports a refusal and can be retried without starting anew", async () => {
  const { user, source } = await start();
  const reply = deferred<ReturnType<typeof done>>();
  const restart = vi.spyOn(source, "restartAgent").mockReturnValueOnce(reply.promise);
  const switchAgent = vi.spyOn(source, "switchAgent");
  const send = vi.spyOn(source, "send");
  const field = await main().findByRole("textbox", { name: "Message" });
  await user.type(field, "Finish this later");
  await choose(user, "Restart agent");
  expect(screen.queryByText(accepted)).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Give it a summary" })).toBeNull();
  await user.click(menuButton());
  const waiting = await screen.findByRole("menuitem", {
    name: /Restart agent.*Waiting for the server/,
  });
  expect(waiting.getAttribute("aria-disabled")).toBe("true");
  await user.keyboard("{Escape}");
  await user.keyboard("{Control>}k{/Control}");
  await user.type(await screen.findByRole("combobox"), ">restart agent");
  const option = await screen.findByRole("option", {
    name: /Restart agent.*Waiting for the server/,
  });
  expect(option.getAttribute("aria-disabled")).toBe("true");
  expect(restart).toHaveBeenCalledExactlyOnceWith("a");
  await user.keyboard("{Escape}");
  await act(async () => reply.resolve(failure("An open request needs an answer.")));
  expect((await screen.findByText("An open request needs an answer.")).getAttribute("role")).toBe(
    "alert",
  );
  expect(screen.queryByText(accepted)).toBeNull();
  await user.keyboard("{Control>}k{/Control}");
  await user.click(await screen.findByRole("option", { name: "Restart agent" }));
  expect((await screen.findByText(accepted)).getAttribute("role")).toBe("status");
  expect(restart.mock.calls).toEqual([["a"], ["a"]]);
  expect(switchAgent).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("Finish this later")).toBe(field);
});

test("restart follows the parent project when its archive status changes", async () => {
  const { mission } = friends(T0);
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [
        session("chat", { mission: { id: missionId } }),
        session("child", { parent: "chat" }),
      ],
    },
    { missions: [{ mission: mission.mission }] },
  );
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "child" }));
  await user.click(menuButton());
  await screen.findByRole("menuitem", { name: "Restart agent" });
  await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
  const blocked = await screen.findByRole("menuitem", {
    name: /Restart agent.*Unarchive this project/,
  });
  expect(blocked.getAttribute("aria-disabled")).toBe("true");
});

test("restart explains temporary blocks and becomes available when the work finishes", async () => {
  const { user, source } = await start();
  const restart = vi.spyOn(source, "restartAgent");
  const move = { step: "unknown" as const, name: "Desk", computer: crypto.randomUUID() };
  act(() => source.put({ sessions: [session("a", { move })] }));
  await user.click(menuButton());
  const moving = await screen.findByRole("menuitem", { name: /Restart agent.*Wait for the move/ });
  expect(moving.getAttribute("aria-disabled")).toBe("true");
  act(() => source.put({ sessions: [needing("a")] }));
  await screen.findByText("Answer the open request first.");
  act(() => source.put({ sessions: [session("a", { unconfirmedCommands: true })] }));
  await screen.findByText("Wait for background work to finish.");
  act(() =>
    source.put({
      sessions: [session("a"), session("child", { parent: "a", hasRunningSubagents: true })],
    }),
  );
  const waiting = await screen.findByRole("menuitem", {
    name: /Restart agent.*Wait for subagents/,
  });
  expect(waiting.getAttribute("aria-disabled")).toBe("true");
  act(() => source.put({ sessions: [session("child", { parent: "a" })] }));
  await screen.findByRole("menuitem", { name: "Restart agent" });
  const work = { id: "w", kind: "command", text: "watch", since: T0, canStop: false };
  act(() => source.put({ sessions: [session("a", { background: [work] })] }));
  await screen.findByText("Wait for background work to finish.");
  act(() => source.put({ sessions: [session("a", { archivedAt: T0 })] }));
  await screen.findByText("Unarchive this session first.");
  act(() =>
    source.put({
      sessions: [session("a", { background: [{ ...work, end: { at: T0, how: "done" } }] })],
    }),
  );
  expect(
    (await screen.findByRole("menuitem", { name: "Restart agent" })).hasAttribute("data-disabled"),
  ).toBe(false);
  expect(restart).not.toHaveBeenCalled();
});

test("a suggestion replaces the name once and Undo puts it back without asking again", async () => {
  const { user, source } = await start();
  const suggest = vi.spyOn(source, "suggestName");
  await choose(user, "Suggest a new name");
  expect(await main().findByText("Update the tests")).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await main().findByText("Fix the build")).toBeTruthy();
  expect(suggest).toHaveBeenCalledExactlyOnceWith("a", "Fix the build");
  suggest.mockResolvedValue({ ok: false, failure: { message: "Writer timed out." } });
  await choose(user, "Suggest a new name");
  expect(await screen.findByText("Writer timed out.")).toBeTruthy();
  expect(main().getByText("Fix the build")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test.each(["openai", "anthropic"] as const)(
  "an API writer needs a usable connection for %s",
  async (kind) => {
    const { user, source } = await start({
      ...sampleSettings,
      titleWriter: "api",
      titleApi: { kind, address: "https://example.com", model: "small" },
    });
    const state = vi.spyOn(source, "titleApiState");
    const suggest = vi.spyOn(source, "suggestName");
    await user.click(menuButton());
    await screen.findByRole("menu");
    await waitFor(() => expect(state).toHaveBeenCalled());
    if (kind === "openai")
      expect(await screen.findByRole("menuitem", { name: "Suggest a new name" })).toBeTruthy();
    else expect(items()).not.toContain("Suggest a new name");
    expect(suggest).not.toHaveBeenCalled();
  },
);

test("an older server offers Rename alone", async () => {
  const { user, source } = await start();
  const status = {
    source: "server" as const,
    state: connectedState(1),
    machine: "local",
    live: true,
    tooOld: false,
  };
  source.getConnection = () => status;
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).toContain("Rename");
  expect(items()).not.toContain("Suggest a new name");
  expect(items()).not.toContain("Automatic archive");
});

test("the session menu hides suggestions without a writer", async () => {
  const { user, source } = await start();
  source.canWriteTitles = () => false;
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).not.toContain("Suggest a new name");
});

test("the session menu follows a changed shortcut and leaves out a removed one", async () => {
  const { user } = await start();
  await user.click(menuButton());
  await screen.findByRole("menu");
  act(() => writeSavedSetting("keyboard.shortcuts", { "session.sideChat": "Alt+J" }));
  expect(items()).toContain("Side chatAlt+J");
  act(() => writeSavedSetting("keyboard.shortcuts", { "session.sideChat": null }));
  expect(items()).toContain("Side chat");
});

test("leaving the header title alone preserves a rename from another device", async () => {
  const { user, source } = await start();
  await choose(user, "Rename");
  await main().findByRole("textbox", { name: "Session title" });
  await act(async () => {
    await source.rename("a", "New");
  });
  const rename = vi.spyOn(source, "rename");
  await user.tab();
  expect(rename).not.toHaveBeenCalled();
  expect(await main().findByText("New")).toBeTruthy();
});

test("a conflicting rename survives leaving the header", async () => {
  const { user, source } = await start();
  act(() => source.put({ sessions: [session("b")] }));
  await choose(user, "Rename");
  await main().findByRole("textbox", { name: "Session title" });
  await user.keyboard("Mine");
  act(() => source.put({ sessions: [session("a", { title: "Theirs" })] }));
  await user.click(screen.getByRole("button", { name: /^Session b,/ }));
  await user.click(screen.getByRole("button", { name: /^Theirs,/ }));
  await choose(user, "Rename");
  expect(
    ((await main().findByRole("textbox", { name: "Session title" })) as HTMLInputElement).value,
  ).toBe("Mine");
  await user.tab();
  expect(main().getByText("Theirs")).toBeTruthy();
});

test("a conflicting rename keeps the typed title in the header", async () => {
  const { user, source } = await start();
  await choose(user, "Rename");
  await main().findByRole("textbox", { name: "Session title" });
  await user.keyboard("Mine");
  act(() => source.put({ sessions: [session("a", { title: "Theirs" })] }));
  await user.keyboard("{Enter}");
  expect(main().getByDisplayValue("Mine")).toBeTruthy();
  expect(main().getByText("Now “Theirs”")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(main().getByText("Theirs")).toBeTruthy();
});

test("Rename turns the title in the header into a field, and focus returns to the menu", async () => {
  const { user, source } = await start();
  const rename = vi.spyOn(source, "rename");
  await choose(user, "Rename");
  const field = await main().findByRole("textbox", { name: "Session title" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  await user.keyboard("Other{Escape}");
  expect(rename).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(menuButton());

  await choose(user, "Rename");
  await waitFor(() =>
    expect(document.activeElement).toBe(main().getByRole("textbox", { name: "Session title" })),
  );
  await user.keyboard("Repair the build{Enter}");
  expect(rename).toHaveBeenCalledWith("a", "Repair the build", "Fix the build");
  expect(await main().findByText("Repair the build")).toBeTruthy();
});

test("Pin acts at once, Archive offers Undo in the sidebar, and a failure is said there", async () => {
  const { user, source } = await start();
  await choose(user, "Pin");
  await user.click(menuButton());
  expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  vi.spyOn(source, "markUnread").mockResolvedValue({
    ok: false,
    failure: { code: "unavailable", message: "The computer is away." },
  } as never);
  act(() => toggleSidebar());
  expect(screen.queryByRole("complementary", { name: "Sidebar" })).toBeNull();
  await choose(user, "Mark as unread");
  const sidebar = await screen.findByRole("complementary", { name: "Sidebar" });
  expect(await within(sidebar).findAllByText(/The computer is away/)).toBeTruthy();

  await choose(user, "Archive");
  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
});

test.each([false, true])(
  "start anew offers a summary, off at first, and marks the conversation (%s)",
  async (summary) => {
    const { user, source } = await start();
    const change = vi.spyOn(source, "switchAgent");
    await choose(user, "Start the agent anew");
    const box = await screen.findByRole("checkbox", { name: "Give it a summary" });
    expect(box.getAttribute("aria-checked")).toBe("false");
    if (summary) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Start anew" }));
    expect(change).toHaveBeenCalledWith("a", "sample-ready", summary);
    expect(
      await screen.findByText(
        summary ? "Started the agent anew with a summary" : "Started the agent anew",
      ),
    ).toBeTruthy();
  },
);

test("a running session cannot start anew", async () => {
  const { user, source } = await start();
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).not.toContain("Start the agent anew");
  expect(screen.getByText("Wait for the agent to finish.")).toBeTruthy();
});

test("the menu leaves out starting anew on an older server", async () => {
  const { user, source } = await start();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1, undefined, []),
    machine: "studio",
    live: true,
    tooOld: false,
  });
  await act(async () => {
    source.put({ sessions: [session("a")] });
  });
  await user.click(menuButton());
  await screen.findByRole("menu");
  expect(items()).not.toContain("Start the agent anew");
  expect(items()).not.toContain("Restart agent");
  expect(items()).toContain("Copy session ID");
  await user.keyboard("{Escape}");
  await user.keyboard("{Control>}k{/Control}");
  await user.type(await screen.findByRole("combobox"), ">restart agent");
  expect(screen.queryByRole("option", { name: /Restart agent/ })).toBeNull();
});

test("the header snoozes until a time of one's own, and the focus returns to its button", async () => {
  const { user, source } = await start();
  const snooze = vi.spyOn(source, "snooze");
  const open = async () => {
    await user.click(menuButton());
    await user.click(await screen.findByRole("menuitem", { name: "Snooze" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a time…" }));
    return within(await screen.findByRole("dialog", { name: "Snooze until" }));
  };
  act(() => toggleSidebar());
  await open();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(menuButton()));
  expect(snooze).not.toHaveBeenCalled();
  const dialog = await open();
  await user.click(dialog.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(snooze).toHaveBeenCalledExactlyOnceWith("a", T0 + hour));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
});

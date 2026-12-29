import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { missionThreadEditsFeature, missionThreadNamesFeature } from "@whaleshark/protocol";
import { createMachinesStore } from "../machines";
import { showSession, type ConnectionStatus } from "../sessions";
import { mergedSource } from "../sessions/merged-source";
import { goBack, renderApp, showView } from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { missionId } from "../test/missions";
import {
  button,
  chatBox,
  dotsOf,
  entries,
  entry,
  everyRow,
  failure,
  failures,
  featuresOf,
  focused,
  group,
  held,
  idOf,
  interceptThreads,
  isOff,
  listPlace,
  menu,
  menuOpened,
  openProject,
  pane,
  reply,
  row,
  sourceOf,
  thread,
  threadPlace,
  tickOf,
  view,
} from "../test/project-threads";
import { MissionError } from "../sessions/mission-store";

beforeEach(useFastClock);

const conversation = (id: string) =>
  document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!;
const bar = () => screen.queryByRole("group", { name: "Resolved thread" });
const rowMenu = ["Open as a page", "Mark as unread", "Rename", "Suggest a new name", "Pin"];

describe("the menu of a row", () => {
  test("has every entry in its order, and with the letters that press them", async () => {
    const { user, openMenu } = await openProject();
    await openMenu("names");
    expect(entries()).toEqual([...rowMenu, "Resolve"]);
    expect(
      menu()
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-keyshortcuts")),
    ).toEqual(["O", "U", "R", null, "P", "A"]);
    expect(menu().getAllByRole("separator")).toHaveLength(2);
    await user.keyboard("{Escape}");
    await openMenu("tray");
    expect(entries()).toEqual([...rowMenu, "Earlier sessions", "Resolve"]);
  });

  test("opens at a right click, also on the sign, and with Shift+F10 and the menu key", async () => {
    const { user } = await openProject();
    fireEvent.contextMenu(row("names").querySelector("svg, span")!);
    expect(entries()).toContain("Resolve");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(row("names")));
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(entry("Pin")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(row("names")));
    fireEvent.keyDown(row("names"), { key: "ContextMenu" });
    expect(entry("Pin")).toBeTruthy();
  });

  test("gives the focus back to the dots that opened it", async () => {
    const { user, openMenu } = await openProject();
    await openMenu("invite");
    expect(dotsOf("invite").getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(dotsOf("invite")));
    expect(view()).toEqual(listPlace);
  });

  test("opens the page of the thread with the cursor in its message box", async () => {
    const { user, openMenu } = await openProject();
    await openMenu("names");
    await user.keyboard("o");
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "names" }));
    await waitFor(() => expect(focused()).toBe(chatBox()));
  });

  test("marks as unread and as read", async () => {
    const { user, openMenu } = await openProject();
    const mark = () => row("names").querySelector('[data-mark="unread"]');
    expect(mark()).toBeNull();
    await openMenu("names");
    await user.keyboard("u");
    await waitFor(() => expect(mark()).toBeTruthy());
    await openMenu("names");
    await user.click(entry(/^Mark as read/));
    await waitFor(() => expect(mark()).toBeNull());
  });

  test("pins and unpins, and the row keeps the focus", async () => {
    const { user, openMenu } = await openProject();
    expect(group("Pinned")).toEqual(["star"]);
    await openMenu("names");
    await user.keyboard("p");
    await waitFor(() => expect(group("Pinned")).toEqual(expect.arrayContaining(["star", "names"])));
    await waitFor(() => expect(row("names").parentElement!.contains(focused())).toBe(true));
    await openMenu("star");
    await user.click(entry(/^Unpin/));
    await waitFor(() => expect(group("Pinned")).toEqual(["names"]));
    expect(group("Idle")).toContain("star");
  });

  test("lists earlier sessions, which open as pages", async () => {
    const { user, openMenu } = await openProject();
    await openMenu("tray");
    act(() => entry("Earlier sessions").focus());
    await user.keyboard("{Enter}");
    const earlier = await screen.findByRole("menuitem", { name: /^First icon in the tray/ });
    act(() => earlier.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "tray-first" }));
  });

  test.each([
    ["laptop", "It is still at work. Stop it first, or wait."],
    ["windows", "It asks for something else first. Answer that, or stop it."],
  ])("says why %s cannot be resolved now", async (name, words) => {
    const { user, openMenu } = await openProject();
    await openMenu(name);
    const item = entry(/^Resolve/);
    expect(isOff(item)).toBe(true);
    expect(item.textContent).toContain(words);
    await user.keyboard("a");
    expect(group("Working")).toEqual(["laptop"]);
  });

  test("judges also by a subagent of the thread", async () => {
    const source = sourceOf(({ sample }) => {
      const names = sample.sessions.find(({ id }) => id === "names")!;
      sample.sessions.push({
        ...names,
        id: "helper",
        parent: "names",
        state: "working",
        workingSince: Date.now(),
      } as typeof names);
    });
    const { openMenu } = await openProject({ source });
    await openMenu("names");
    expect(entry(/^Resolve/).textContent).toContain("It is still at work.");
  });

  test("of a resolved thread opens it again and has no pin", async () => {
    const { user, openMenu } = await openProject();
    await user.click(button(/^Resolved/));
    await openMenu("pairing");
    expect(entries()).toEqual([...rowMenu.filter((name) => name !== "Pin"), "Open again"]);
    await user.keyboard("a");
    await waitFor(() => expect(group("Resolved")).not.toContain("pairing"));
    expect(row("pairing")).toBeTruthy();
    expect(view()).toEqual(listPlace);
    await waitFor(() => expect(row("pairing").parentElement!.contains(focused())).toBe(true));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("is missing where a thread has no session", async () => {
    const { user } = await openProject();
    await user.hover(row("guide"));
    expect(dotsOf("guide")).toBeNull();
    expect(tickOf("guide")).toBeNull();
    fireEvent.contextMenu(row("guide"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("of an archived thread or project only opens sessions", async () => {
    const source = sourceOf(({ sample }) => {
      for (const one of sample.sessions) if (one.id === "tray") one.archivedAt = Date.now() - 1000;
    });
    const { user, openMenu } = await openProject({ source });
    await user.click(pane().getByRole("button", { name: /^Archived/ }));
    await openMenu("tray");
    expect(entries()).toEqual(["Open as a page", "Earlier sessions"]);
    await user.keyboard("{Escape}");
    await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
    await openMenu("names");
    expect(entries()).toEqual(["Open as a page"]);
    expect(tickOf("names")).toBeNull();
  });

  test("only opens the page while the computer is away", async () => {
    const { source, openMenu } = await openProject();
    act(() => source.missions!.sync(featuresOf(null)));
    await openMenu("names");
    expect(entries()).toEqual([...rowMenu, "Resolve"]);
    const usable = menu()
      .getAllByRole("menuitem")
      .filter((item) => !isOff(item));
    expect(usable.map((item) => item.textContent)).toEqual(["Open as a pageO"]);
  });

  test.each<[string, ConnectionStatus, readonly string[]]>([
    [
      "resolve threads",
      featuresOf([missionThreadNamesFeature]),
      ["Open as a page", "Mark as unread", "Rename", "Suggest a new name", "Pin"],
    ],
    [
      "name threads",
      featuresOf([missionThreadEditsFeature]),
      ["Open as a page", "Mark as unread", "Pin", "Resolve"],
    ],
  ])("leaves out what an older server cannot do: %s", async (what, status, expected) => {
    const { source, openMenu, user } = await openProject();
    act(() => source.missions!.sync(status));
    await waitFor(() => expect(row("names")).toBeTruthy());
    await openMenu("names");
    expect(entries()).toEqual(expected);
    if (what === "resolve threads") expect(tickOf("names")).toBeNull();
    else expect(tickOf("names")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(dotsOf("names")));
    await user.click(row("pairing") ?? button(/^Resolved/));
    await user.click(row("pairing"));
    await reply();
    expect(bar() === null).toBe(what === "resolve threads");
  });
});

describe("the menu of the open thread and of its page", () => {
  const openThreadMenu = async (user: Awaited<ReturnType<typeof openProject>>["user"]) => {
    await user.click(button("Thread menu"));
    await menuOpened();
  };

  test("begins with the same entries, without letters and with the keys", async () => {
    const { user } = await openProject({ at: threadPlace("tray") });
    await openThreadMenu(user);
    const names = entries();
    expect(names.slice(0, 8)).toEqual([
      "Previous thread",
      "Next thread",
      "Open as a page",
      "Rename",
      "Suggest a new name",
      "Pin",
      "Earlier sessions",
      "Resolve",
    ]);
    expect(names.length).toBeGreaterThan(8);
    expect(screen.getByRole("menu").querySelector("[role=menuitem][data-letter]")).toBeNull();
    expect(entry(/^Previous thread/).textContent).toContain("PageUp");
    expect(entry(/^Resolve/).textContent).toContain("Enter");
  });

  test("resolves on the page of a thread, which stays, with the bar", async () => {
    const { user } = await openProject();
    act(() => showView({ kind: "session", id: "names" }));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "names" }));
    await user.type(chatBox(), "Half a sentence");
    await user.click(button("Session menu"));
    await menuOpened();
    expect(entries()).toContain("Resolve");
    await user.click(entry(/^Resolve/));
    await waitFor(() => expect(bar()).toBeTruthy());
    expect(view()).toMatchObject({ kind: "session", id: "names" });
    expect(chatBox().value).toBe("Half a sentence");
    await user.click(button("Session menu"));
    await menuOpened();
    await user.click(entry(/^Open again/));
    await waitFor(() => expect(bar()).toBeNull());
    await waitFor(() => expect(focused()).toBe(chatBox()));
  });

  test("a session of no project has neither the entry nor the bar", async () => {
    const { user } = await openProject();
    act(() => showView({ kind: "session", id: "mine" }));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "mine" }));
    await user.click(button("Session menu"));
    await menuOpened();
    expect(entries()).not.toContain("Resolve");
  });
});

describe("resolving", () => {
  const resolveRow = async (app: Awaited<ReturnType<typeof openProject>>, name: string) => {
    await app.openMenu(name);
    await app.user.click(entry(/^Resolve/));
  };

  test("moves the row, gives the focus to the next one, and marks the line in the chat", async () => {
    const app = await openProject();
    const before = everyRow();
    const next = before[before.indexOf("invite") + 1]!;
    await resolveRow(app, "invite");
    await waitFor(() => expect(row("invite")).toBeNull());
    await waitFor(() => expect(focused()).toBe(row(next)));
    expect(view()).toEqual(listPlace);
    expect(screen.getByText("Resolved “Invite a friend by link”.")).toBeTruthy();
    const line = within(conversation("chat")).getByRole("button", {
      name: /^Started the thread Invite a friend by link/,
    });
    expect(line.getAttribute("aria-label")).toMatch(/, Resolved$/);
    await app.user.click(button(/^Resolved/));
    expect(group("Resolved")).toContain("invite");
  });

  test("the last row gives the focus to the one before", async () => {
    const app = await openProject({
      source: sourceOf(({ mission }) => {
        mission.parts = mission.parts.filter(({ session }) => session !== null);
      }),
    });
    const last = everyRow().at(-1)!;
    const before = everyRow().at(-2)!;
    await resolveRow(app, last);
    await waitFor(() => expect(focused()).toBe(row(before)));
  });

  test.each([false, true])(
    "the only row gives the focus to the heading of its new group (open: %s)",
    async (isOpen) => {
      const app = await openProject({
        source: sourceOf(({ mission }) => {
          mission.parts = mission.parts.filter(({ session }) => session === "names");
        }),
      });
      if (isOpen) {
        await resolveRow(app, "names");
        await app.user.click(await screen.findByRole("button", { name: /^Resolved/ }));
        await app.openMenu("names");
        await app.user.click(entry(/^Open again/));
        await waitFor(() => expect(group("Idle")).toEqual(["names"]));
      }
      await resolveRow(app, "names");
      await waitFor(() => expect(group("Idle")).toBeNull());
      await waitFor(() =>
        expect(focused()).toBe(pane().getByRole("button", { name: /^Resolved/ })),
      );
    },
  );

  test("with a view that leaves resolved threads out, the row goes and Undo brings it back", async () => {
    const app = await openProject();
    await app.user.click(button("View of the threads"));
    const show = await screen.findByRole("menuitem", { name: /^Show/ });
    act(() => show.focus());
    await app.user.keyboard("{Enter}");
    const resolved = await screen.findByRole("menuitemcheckbox", { name: /^Resolved/ });
    act(() => resolved.focus());
    await app.user.keyboard("{Enter}");
    await app.user.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(group("Resolved")).toBeNull());
    await resolveRow(app, "names");
    await waitFor(() => expect(row("names")).toBeNull());
    await app.user.click(button("Undo"));
    await waitFor(() => expect(focused()).toBe(row("names")));
  });

  test("a pinned thread goes to Resolved, and stands under Pinned when it is opened again", async () => {
    const app = await openProject();
    await resolveRow(app, "star");
    await waitFor(() => expect(group("Pinned")).toBeNull());
    await app.user.click(button("Undo"));
    await waitFor(() => expect(group("Pinned")).toEqual(["star"]));
  });

  test("the open thread gives way to the list, with the focus on the next row", async () => {
    const { user } = await openProject();
    const next = everyRow()[everyRow().indexOf("names") + 1]!;
    await user.click(row("names"));
    await user.type(await reply(), "Half a sentence");
    await user.click(button("Thread menu"));
    await menuOpened();
    await user.click(entry(/^Resolve/));
    await waitFor(() => expect(view()).toEqual(listPlace));
    await waitFor(() => expect(focused()).toBe(row(next)));
    act(goBack);
    expect(view()).toEqual({ kind: "new" });
    act(() => showView(threadPlace("names")));
    expect((await reply()).value).toBe("Half a sentence");
    expect(bar()).toBeTruthy();
  });

  test("a question is closed, and the notice says so", async () => {
    const app = await openProject();
    await resolveRow(app, "sound");
    await waitFor(() => expect(screen.getByText("Its question was closed.")).toBeTruthy());
  });

  test("is off while the server works, and twice asks once", async () => {
    const app = await openProject();
    const { wait, release } = held();
    const calls = vi.fn<(params: object) => void>();
    interceptThreads(app.source, async (params, go) => {
      calls(params);
      await wait;
      return go();
    });
    await resolveRow(app, "names");
    await app.openMenu("names");
    expect(isOff(entry(/^Resolve/))).toBe(true);
    expect(entry(/^Resolve/).textContent).toContain("Something is done with this thread now.");
    await app.user.keyboard("{Escape}");
    release();
    await waitFor(() => expect(row("names")).toBeNull());
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls).toHaveBeenCalledWith({ id: missionId, thread: idOf("names"), resolved: true });
  });

  test("leaves a focus alone that the person moved, and a thread that they opened", async () => {
    const app = await openProject();
    const first = held();
    interceptThreads(app.source, (_params, go) => first.wait.then(go));
    await resolveRow(app, "names");
    act(() => chatBox().focus());
    first.release();
    await waitFor(() => expect(row("names")).toBeNull());
    expect(focused()).toBe(chatBox());

    vi.restoreAllMocks();
    const second = held();
    interceptThreads(app.source, (_params, go) => second.wait.then(go));
    await app.user.click(row("tray"));
    await reply();
    await app.user.click(button("Thread menu"));
    await menuOpened();
    await app.user.click(entry(/^Resolve/));
    act(() => showSession(app.source, "invite"));
    await waitFor(() => expect(thread().queryByText(/tray/i)).toBeNull());
    second.release();
    await waitFor(() => expect(screen.getByText("Resolved “Icon in the tray”.")).toBeTruthy());
    expect(view()).toEqual(threadPlace("invite"));
  });

  test("shows the words of the server when it refuses, until they are dismissed", async () => {
    const app = await openProject();
    interceptThreads(app.source, () =>
      Promise.reject(new MissionError("It still works on something.", "session_busy")),
    );
    await resolveRow(app, "names");
    const alert = await failure();
    expect(alert.textContent).toContain("“Short names for computers”:");
    expect(alert.textContent).toContain("It still works on something.");
    expect(row("names")).toBeTruthy();
    await app.user.click(within(alert).getByRole("button", { name: "Dismiss" }));
    expect(failures()).toEqual([]);
  });

  test("a failure goes away with the next action that succeeds, and stands also where the list is hidden", async () => {
    const app = await openProject();
    const spy = interceptThreads(app.source, () =>
      Promise.reject(new MissionError("The connection was lost.", "lost")),
    );
    await resolveRow(app, "names");
    await failure();
    await app.user.click(pane().getByRole("tab", { name: /^Rules/ }));
    expect(failures()).toHaveLength(1);
    await app.user.click(pane().getByRole("tab", { name: /^Threads/ }));
    await app.user.click(row("tray"));
    await reply();
    expect(within(await failure()).getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(failures()).toHaveLength(1);
    spy.mockRestore();
    await app.user.click(button("Thread menu"));
    await menuOpened();
    await app.user.click(entry(/^Pin/));
    await waitFor(() => expect(failures()).toEqual([]));
  });

  test("a failure after the person left the project is there when they come back", async () => {
    const app = await openProject();
    const { wait, release } = held();
    interceptThreads(app.source, () =>
      wait.then(() => Promise.reject(new MissionError("The disk is full.", "internal"))),
    );
    await resolveRow(app, "names");
    act(() => showView({ kind: "session", id: "mine" }));
    release();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(failures()).toEqual([]);
    act(() => showView(listPlace));
    expect((await failure()).textContent).toContain("The disk is full.");
  });

  test("by somebody else leaves the open thread open, with the bar", async () => {
    const { user, source } = await openProject();
    await user.click(row("names"));
    await user.type(await reply(), "Half");
    await act(() =>
      source.missions!.call("missions.changeThread", {
        id: missionId,
        thread: idOf("names"),
        resolved: true,
      }),
    );
    await waitFor(() => expect(bar()).toBeTruthy());
    expect(view()).toEqual(threadPlace("names"));
    expect((await reply()).value).toBe("Half");
    expect(focused()).toBe(await reply());
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("the bar of a resolved thread", () => {
  test("opens the thread again, with the cursor in the message box", async () => {
    const { user } = await openProject({ at: threadPlace("pairing") });
    const box = await reply();
    await user.type(box, "Half a sentence");
    expect(bar()!.textContent).toBe(
      "This thread is resolved. A new message opens it again.Open again",
    );
    await user.click(within(bar()!).getByRole("button", { name: "Open again" }));
    await waitFor(() => expect(bar()).toBeNull());
    await waitFor(() => expect(focused()).toBe(box));
    expect(box.value).toBe("Half a sentence");
    expect(view()).toEqual(threadPlace("pairing"));
  });

  test("goes when a message is sent, and while the thread goes on", async () => {
    const { user, put } = await openProject({ at: threadPlace("pairing") });
    await screen.findByRole("group", { name: "Resolved thread" });
    put("pairing", { state: "working", workingSince: Date.now() } as never);
    expect(bar()).toBeNull();
    put("pairing", { state: "done", workingSince: null } as never);
    expect(bar()).toBeTruthy();
    await user.type(await reply(), "One more thing{Enter}");
    await waitFor(() => expect(bar()).toBeNull());
    expect(view()).toEqual(threadPlace("pairing"));
  });

  test("gives way in an archived project", async () => {
    const { source } = await openProject({ at: threadPlace("pairing") });
    await waitFor(() => expect(bar()).toBeTruthy());
    await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
    await waitFor(() => expect(thread().getByText("This project is archived.")).toBeTruthy());
    expect(bar()).toBeNull();
  });
});

test("in a narrow window, resolving and what fails can be seen in the thread that covers the chat", async () => {
  const { user, source } = await openProject({ at: threadPlace("names"), width: 420 });
  const spy = interceptThreads(source, () =>
    Promise.reject(new MissionError("It still works.", "session_busy")),
  );
  await user.click(button("Thread menu"));
  await menuOpened();
  await user.click(entry(/^Resolve/));
  expect((await failure()).textContent).toContain("It still works.");
  spy.mockRestore();
  await user.click(button("Thread menu"));
  await menuOpened();
  await user.click(entry(/^Resolve/));
  await waitFor(() => expect(view()).toEqual(listPlace));
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
});

test("with two computers, each action goes to the project of its own", async () => {
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge")]);
  const store = createMachinesStore(machines.part);
  const here = sourceOf();
  const there = sourceOf();
  const source = mergedSource(store, (one) => (one.id === forgeId ? there : here));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  const stateOf = async (own: typeof here, name: string) => {
    const { threads } = await own.missions!.call("missions.threads", { id: missionId });
    return threads.find(({ id }) => id === idOf(name))!;
  };
  for (const [machine, own, other, name] of [
    [forgeId, there, here, "names"],
    ["local", here, there, "invite"],
  ] as const) {
    act(() => showView({ ...listPlace, machine }));
    await waitFor(() => expect(row(name)).toBeTruthy());
    const press = async (key: string) => {
      act(() => row(name).focus());
      fireEvent.contextMenu(row(name));
      await menuOpened();
      await user.keyboard(key);
    };
    await press("p");
    const pinned = (one: typeof here) =>
      one.getState()!.sessions.find(({ id }) => id === name)!.pinnedAt !== null;
    await waitFor(() => expect(pinned(own)).toBe(true));
    expect(pinned(other)).toBe(false);
    await press("a");
    await waitFor(async () => expect((await stateOf(own, name)).state).toBe("resolved"));
    expect((await stateOf(other, name)).state).toBe("idle");
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await stateOf(own, name)).state).toBe("idle"));
    await waitFor(() => expect(focused()).toBe(row(name)));
    await user.keyboard("{F2}");
    const field = await screen.findByRole("textbox", { name: "Name of the thread" });
    await user.clear(field);
    await user.type(field, `Name on ${machine}{Enter}`);
    await waitFor(async () => expect((await stateOf(own, name)).title).toBe(`Name on ${machine}`));
    expect((await stateOf(other, name)).title).not.toContain("Name on");
    await press("o");
    await waitFor(() =>
      expect(view()).toMatchObject({ kind: "session", id: `${machine}/${name}` }),
    );
  }
});

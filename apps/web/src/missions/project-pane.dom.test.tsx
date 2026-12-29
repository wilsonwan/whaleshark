import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { resetProjectPanes } from "../layout";
import { writeSavedSetting } from "../saved-settings";
import { currentView, getHistory, renderApp, setWindowSize, showView } from "../test/app";
import { settledCard } from "../test/cards";
import { friends, missionId } from "../test/missions";
import { markWords } from "../test/selection";
import { createMockSource, session, useFakeClock } from "../test/sessions";
import { layOutTabs } from "../test/tab-widths";
import { useVisibleSession } from "../notifications";
import { restoreRealTimers } from "../test/timers";

vi.mock("../notifications", { spy: true });

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const title = "First release for friends";
const gardenId = "garden".padEnd(22, "_");
type Mission = ReturnType<typeof friends>["mission"];

/** The project of the friends, and one that has only begun. */
function twoProjects(change: (mission: Mission) => void = () => {}) {
  const { sample, mission } = friends();
  const { mission: garden } = friends();
  change(mission);
  Object.assign(garden, { parts: [], decisions: [], asks: [], files: {}, needsYou: 0 });
  Object.assign(garden.mission, { id: gardenId, title: "The garden", session: "garden" });
  const inGarden = session("garden", { state: "done", mission: { id: gardenId } });
  return createMockSource(
    { ...sample, sessions: [...sample.sessions, inGarden] },
    { missions: [mission, garden] },
  );
}

const go = (id = missionId) => act(() => showView({ kind: "mission", machine: "local", id }));
const toSession = () => act(() => showView({ kind: "session", id: "mine" }));

async function open({
  source = twoProjects(),
  ...options
}: Parameters<typeof renderApp>[0] & {
  source?: ReturnType<typeof createMockSource>;
} = {}) {
  const app = renderApp({ source, ...options });
  go();
  await screen.findByRole("region", { name: "Conversation" });
  return { ...app, source };
}

const pane = () => screen.queryByRole("complementary", { name: "Project pane" });
const inPane = () => within(pane()!);
const main = () => screen.queryByRole("main", { name: "Main" });
const tools = () => screen.queryByRole("complementary", { name: "Tools" });
const toggle = (name: string | RegExp = /^Project pane/) => screen.getByRole("button", { name });
const tab = (name: string | RegExp) => inPane().getByRole("tab", { name });
async function openTab(user: Awaited<ReturnType<typeof open>>["user"], name: string) {
  await user.click(toggle("Open a tab"));
  await user.click(await screen.findByRole("menuitem", { name }));
}
const message = () => screen.getByRole("textbox", { name: "Message" });
const focused = () => document.activeElement;
const shortcut = "{Control>}{Alt>}b{/Alt}{/Control}";
const mark = () => toggle().querySelector("[data-mark]")?.getAttribute("data-mark");

function reload() {
  cleanup();
  resetProjectPanes();
}

describe("opening and closing", () => {
  test("the pane is open at first, and each project keeps whether it is closed", async () => {
    const { user } = await open();
    expect(await screen.findByText("14 of 19 done")).toBeTruthy();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle());
    expect(pane()).toBeNull();
    expect(focused()).toBe(within(main()!).getByRole("button", { name: /^Project pane/ }));
    go(gardenId);
    expect(pane()).toBeTruthy();

    reload();
    await open();
    expect(pane()).toBeNull();
    go(gardenId);
    expect(pane()).toBeTruthy();
  });

  test("the shortcut of the side panel opens and closes it, also a changed one", async () => {
    const { user } = await open();
    await user.click(message());
    await user.keyboard(shortcut);
    expect(pane()).toBeNull();
    expect(focused()).toBe(message());
    act(() => writeSavedSetting("keyboard.shortcuts", { "layout.tools": "Ctrl+J" }));
    await user.keyboard(shortcut);
    expect(pane()).toBeNull();
    await user.keyboard("{Control>}j{/Control}");
    expect(pane()).toBeTruthy();
    expect(focused()).toBe(message());
  });

  test("closing it with the focus inside puts that on the button in the header", async () => {
    const { user } = await open();
    act(() => tab("Threads, 2 for you").focus());
    await user.keyboard(shortcut);
    expect(focused()).toBe(toggle());
    expect(main()!.contains(focused())).toBe(true);
    await user.keyboard(shortcut);
    expect(focused()).toBe(toggle());
    expect(pane()!.contains(focused())).toBe(true);
  });

  test("Escape does not close it", async () => {
    const { user } = await open();
    act(() => tab("Threads, 2 for you").focus());
    await user.keyboard("{Escape}");
    expect(pane()).toBeTruthy();
    expect(currentView(getHistory()).kind).toBe("mission");
  });

  test("a half-written rule and a search are still there after closing", async () => {
    const { user } = await open();
    const search = () => inPane().getByRole("searchbox", { name: "Search threads" });
    await user.type(await screen.findByRole("searchbox", { name: "Search threads" }), "phone");
    await user.click(toggle());
    await user.click(toggle());
    expect(search()).toHaveProperty("value", "phone");
    await openTab(user, "Rules");
    await user.click(inPane().getByRole("button", { name: "Change Rules" }));
    await user.type(inPane().getByRole("textbox", { name: "Rules" }), " Ask first.");
    await user.click(toggle());
    await user.click(toggle());
    expect(inPane().getByRole("textbox", { name: "Rules" })).toHaveProperty(
      "value",
      expect.stringMatching(/ Ask first\.$/),
    );
  });

  test("the bar is there before the project was read", async () => {
    const source = twoProjects();
    vi.spyOn(source.missions!, "known").mockReturnValue(undefined);
    await open({ source });
    expect(inPane().getByText("Loading…")).toBeTruthy();
    for (const name of ["Make wide", "Bottom pane", "Project pane"])
      expect(inPane().getByRole("button", { name })).toBeTruthy();
    expect(tab("Threads, 2 for you")).toBeTruthy();
  });

  test("a project that is not here has no pane and no button", async () => {
    renderApp({ source: twoProjects() });
    go("nobody".padEnd(22, "_"));
    expect(await screen.findByText(/^This project is not here/)).toBeTruthy();
    expect(pane()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Project pane/ })).toBeNull();
  });

  test("going to a project and away from it moves nothing, and closing its pane does", async () => {
    const { user } = await open();
    const region = (name: string) => document.querySelector(`[data-region="${name}"]`)!;
    const moves = (name: string) => region(name).className.includes("transition-");
    toSession();
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    expect(moves("tools")).toBe(true);
    go();
    expect([moves("tools"), moves("project"), moves("sidebar")]).toEqual([false, false, false]);
    toSession();
    expect(moves("tools")).toBe(false);
    go();
    await user.click(toggle());
    expect(moves("project")).toBe(true);
  });
});

describe("the project pane and the tools pane", () => {
  test.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])("tools open %s and project open %s stay as they are", async (ofTools, ofProject) => {
    const { user } = await open();
    if (!ofProject) await user.click(toggle());
    toSession();
    if (ofTools) await user.click(screen.getByRole("button", { name: "Tools pane" }));
    const kept = localStorage.getItem("whaleshark.layout");
    go();
    expect(!!pane()).toBe(ofProject);
    expect(tools()).toBeNull();
    await user.click(toggle());
    await user.click(toggle());
    toSession();
    expect(!!tools()).toBe(ofTools);
    expect(localStorage.getItem("whaleshark.layout")).toBe(kept);
    go();
    expect(!!pane()).toBe(ofProject);
  });

  test("asking about marked words in the chat leaves the tools pane of sessions open", async () => {
    const { user } = await open({ width: 960 });
    toSession();
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    go();
    markWords(await screen.findByText(/^Joining works now/));
    expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Ask about this" }));
    expect(pane()).toBeTruthy();
    toSession();
    expect(tools()).toBeTruthy();
  });

  test("opening the sidebar where there is no room for it closes the pane, and not that of sessions", async () => {
    const { user } = await open({ width: 800 });
    const sidebar = () => screen.queryByRole("complementary", { name: "Sidebar" });
    expect(sidebar()).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Sidebar/ }));
    expect([!!sidebar(), !!pane()]).toEqual([true, false]);
    await user.click(toggle());
    expect([!!sidebar(), !!pane()]).toEqual([false, true]);
  });
});

const handle = () => screen.getByRole("separator", { name: "Resize project pane" });
const width = () => Number(handle().getAttribute("aria-valuenow"));

test("the width is dragged with the keys, and a double click makes both equally wide", async () => {
  await open({ width: 1400 });
  expect(width()).toBe(435);
  fireEvent.keyDown(handle(), { key: "ArrowLeft" });
  const moved = width();
  expect(moved).toBeGreaterThan(435);
  toSession();
  go();
  expect(width()).toBe(moved);
  fireEvent.doubleClick(handle());
  expect(width()).toBe(544);
  act(() => setWindowSize(1100));
  expect(width()).toBe(394);
});

test("a width chosen in one project is that of every project, also after a restart", async () => {
  await open({ width: 1400 });
  for (let press = 0; press < 5; press++) fireEvent.keyDown(handle(), { key: "ArrowLeft" });
  const moved = width();
  expect(moved).toBeGreaterThan(435);
  go(gardenId);
  expect(width()).toBe(moved);
  fireEvent.doubleClick(handle());
  go();
  expect(width()).toBe(544);

  reload();
  await open({ width: 1400 });
  expect(width()).toBe(544);
  go(gardenId);
  expect(width()).toBe(544);
});

describe("the button of a closed pane", () => {
  test("counts what waits for the person until that is answered, and then says that something is new", async () => {
    const { user } = await open({ source: twoProjects((mission) => (mission.needsYou = 1)) });
    expect(mark()).toBeUndefined();
    await user.click(toggle());
    expect(toggle("Project pane, 1 for you")).toBeTruthy();
    expect(mark()).toBe("asks");
    await user.click(toggle());
    expect(mark()).toBeUndefined();
    const card = await settledCard("The coordinator asks");
    await user.click(card.getByRole("button", { name: "Looks good" }));
    await waitFor(() => expect(tab("Threads")).toBeTruthy());
    await user.click(toggle());
    expect(toggle("Project pane, something new")).toBeTruthy();
    expect(mark()).toBe("accent");
    await user.click(toggle());
    await user.click(tab("Decisions, 1 new"));
    await waitFor(() => expect(tab("Decisions")).toBeTruthy());
    await user.click(toggle());
    expect(toggle("Project pane")).toBeTruthy();
    expect(mark()).toBeUndefined();
  });

  test("says that a thread is unread", async () => {
    const { user, source } = await open({
      source: twoProjects((mission) =>
        Object.assign(mission, { decisions: [], asks: [], needsYou: 0 }),
      ),
    });
    await user.click(toggle());
    expect(toggle("Project pane")).toBeTruthy();
    const laptop = source.getState()!.sessions.find(({ id }) => id === "laptop")!;
    act(() => source.put({ sessions: [{ ...laptop, unread: true }] }));
    expect(toggle("Project pane, something new")).toBeTruthy();
  });
});

const chatIsUnread = (source: ReturnType<typeof createMockSource>) => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => focus.mockRestore());
  const seen = vi.spyOn(source, "markSeen");
  const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
  act(() => source.put({ sessions: [{ ...chat, unread: true }] }));
  return seen;
};

describe("a wide pane", () => {
  test("takes the place of the chat, which stays unread, until Escape or the button", async () => {
    const { user, source } = await open();
    await user.click(toggle("Make wide"));
    expect(main()).toBeNull();
    expect(focused()).toBe(toggle("Show the chat"));
    const seen = chatIsUnread(source);
    expect(seen).not.toHaveBeenCalled();
    await user.click(toggle("Show the chat"));
    expect(main()).toBeTruthy();
    expect(seen).toHaveBeenCalledWith("chat");
    await user.click(toggle("Make wide"));
    await user.keyboard("{Escape}");
    expect(main()).toBeTruthy();
    expect(pane()).toBeTruthy();
  });

  test("Escape first closes a menu and clears the search", async () => {
    const { user } = await open();
    await user.click(toggle("Make wide"));
    await user.click(await inPane().findByRole("button", { name: "View of the threads" }));
    await screen.findByRole("menuitem", { name: "Reset to defaults" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(main()).toBeNull();
    await user.type(inPane().getByRole("searchbox", { name: "Search threads" }), "phone{Escape}");
    expect(main()).toBeNull();
    await user.keyboard("{Escape}");
    expect(main()).toBeTruthy();
  });

  test("lasts through Settings, and ends with another place or the closed pane", async () => {
    const { user } = await open();
    await user.click(toggle("Make wide"));
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    expect(pane()).toBeNull();
    await user.keyboard("{Escape}");
    expect(main()).toBeNull();
    toSession();
    go();
    expect([!!main(), !!pane()]).toEqual([true, true]);
    await user.click(toggle("Make wide"));
    await user.click(toggle());
    await user.click(toggle());
    expect([!!main(), !!pane()]).toEqual([true, true]);
  });

  test("a next step brings back the chat with the focus in the message box", async () => {
    const { user } = await open({
      source: twoProjects(({ mission }) => {
        mission.state = "reached";
        mission.reached = { at: 1, how: "They all use it.", next: ["Ask five more friends"] };
      }),
    });
    await user.click(toggle("Make wide"));
    await user.click(await inPane().findByRole("button", { name: "Ask five more friends" }));
    expect(main()).toBeTruthy();
    await vi.waitFor(() => expect(focused()).toBe(message()));
    expect(message()).toHaveProperty("value", "Go on with this: Ask five more friends");
  });
});

describe("a window of 600 px", () => {
  test("the row for what the coordinator asks shows the chat, where that is answered", async () => {
    const source = twoProjects();
    const { user } = await open({ source, width: 600 });
    const asks = source.getState()!.sessions.find(({ id }) => id === "windows")!;
    const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() =>
      source.put({ sessions: [{ ...chat, state: asks.state, request: asks.request }] } as never),
    );
    await user.click(toggle());
    await user.click(inPane().getByRole("button", { name: /^The coordinator asks for something/ }));
    expect([!!main(), !!pane()]).toEqual([true, false]);
  });

  test("opens with the chat, and changes between chat and pane", async () => {
    const { user, source } = await open({ width: 600 });
    expect([!!main(), !!pane()]).toEqual([true, false]);
    await user.click(message());
    await user.keyboard(shortcut);
    expect([!!main(), !!pane()]).toEqual([false, true]);
    expect(focused()).toBe(tab("Threads, 2 for you"));
    expect(toggle("Show the chat").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Make wide" })).toBeNull();
    expect(inPane().getByRole("button", { name: /^Sidebar/ })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect([!!main(), !!pane()]).toEqual([false, true]);
    const seen = chatIsUnread(source);
    expect(seen).not.toHaveBeenCalled();
    await user.click(toggle("Show the chat"));
    expect([!!main(), !!pane()]).toEqual([true, false]);
    expect(focused()).toBe(toggle("Project pane, 2 for you"));
    expect(seen).toHaveBeenCalledWith("chat");
    expect(localStorage.getItem("whaleshark.project-panes")).toBeNull();
  });

  test("new decisions stay new behind the chat, and Change shows it with the focus in the message box", async () => {
    localStorage.setItem(
      "whaleshark.project-panes",
      JSON.stringify({ [`local/${missionId}`]: { tab: "decisions" } }),
    );
    const { user, source } = await open({ width: 600 });
    const call = vi.spyOn(source.missions!, "call");
    await screen.findByText(/^Joining works now/);
    expect(call).not.toHaveBeenCalledWith("missions.seen", expect.anything());
    await user.click(toggle());
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith("missions.seen", expect.anything()));
    await user.click(inPane().getByRole("button", { name: "Change" }));
    expect([!!main(), !!pane()]).toEqual([true, false]);
    await vi.waitFor(() => expect(focused()).toBe(message()));
    expect(message()).toHaveProperty("value", expect.stringMatching(/^About your decision/));
  });

  test("a window that grows shows what is kept, and one that shrinks shows the chat", async () => {
    const { user } = await open({ width: 1400 });
    await user.click(toggle());
    act(() => setWindowSize(600));
    expect([!!main(), !!pane()]).toEqual([true, false]);
    await user.click(toggle());
    expect([!!main(), !!pane()]).toEqual([false, true]);
    act(() => setWindowSize(1400));
    expect([!!main(), !!pane()]).toEqual([true, false]);
    await user.click(toggle());
    await user.click(toggle("Make wide"));
    act(() => setWindowSize(600));
    expect([!!main(), !!pane()]).toEqual([true, false]);
    act(() => setWindowSize(1400));
    expect([!!main(), !!pane()]).toEqual([true, true]);
  });

  test("keeps the button of the pane in the header and that of the bottom pane in the menu below 440 px", async () => {
    const { user } = await open({ width: 420 });
    expect(toggle("Project pane, 2 for you")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bottom pane" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Project settings" })).toBeNull();
    await user.click(toggle("Project menu"));
    await user.click(await screen.findByRole("menuitem", { name: /^Bottom pane/ }));
    expect(await screen.findByRole("region", { name: "Bottom pane" })).toBeTruthy();
  });
});

describe("the tabs", () => {
  test("each project keeps its tab", async () => {
    const { user } = await open();
    await openTab(user, "Rules");
    go(gardenId);
    expect(tab("Threads").getAttribute("aria-selected")).toBe("true");
    reload();
    await open();
    expect(tab("Rules").getAttribute("aria-selected")).toBe("true");
  });

  test("a kept tab that is not known counts as Threads", async () => {
    localStorage.setItem(
      "whaleshark.project-panes",
      JSON.stringify({ [`local/${missionId}`]: { tab: "files", added: ["files"] } }),
    );
    await open();
    await screen.findByText("14 of 19 done");
    expect(inPane().getAllByRole("tab")).toHaveLength(4);
    expect(tab("Threads, 2 for you").getAttribute("aria-selected")).toBe("true");
  });

  test("Rules stands behind the button after the tabs, and has an X once it is open", async () => {
    const { user } = await open();
    await screen.findByText("14 of 19 done");
    const names = () =>
      inPane()
        .getAllByRole("tab")
        .map((one) => one.textContent);
    expect(names()).toEqual(["Threads 2", "Context", "Scheduled", "Decisions 1"]);
    await openTab(user, "Rules");
    expect(names()).toEqual(["Threads 2", "Context", "Rules", "Scheduled", "Decisions 1"]);
    await vi.waitFor(() => expect(focused()).toBe(tab("Rules")));
    expect(screen.queryByRole("button", { name: "Open a tab" })).toBeNull();
    await user.click(toggle("Close Rules"));
    expect(names()).toHaveLength(4);
    expect(tab(/^Threads/).getAttribute("aria-selected")).toBe("true");
  });

  test("Decisions opens with the button after the tabs, closes while it is empty, and comes by itself", async () => {
    const source = twoProjects((mission) => (mission.decisions = []));
    const { user } = await open({ source });
    const names = () =>
      inPane()
        .getAllByRole("tab")
        .map((one) => one.getAttribute("aria-label"));
    await screen.findByText("14 of 19 done");
    expect(names()).toEqual(["Threads, 2 for you", "Context", "Scheduled"]);
    await openTab(user, "Decisions");
    expect(tab("Decisions").getAttribute("aria-selected")).toBe("true");
    await vi.waitFor(() => expect(focused()).toBe(tab("Decisions")));
    await user.click(toggle("Close Decisions"));
    expect(names()).toEqual(["Threads, 2 for you", "Context", "Scheduled"]);
    await vi.waitFor(() => expect(focused()).toBe(tab("Threads, 2 for you")));
  });

  test("Decisions is there without opening it once there is one", async () => {
    const decided: NonNullable<Mission["decisions"]> = [];
    let add = () => {};
    const source = twoProjects((mission) => {
      const all = mission.decisions ?? [];
      mission.decisions = decided;
      add = () => decided.push(...all);
    });
    await open({ source });
    await screen.findByText("14 of 19 done");
    expect(inPane().queryByRole("tab", { name: /^Decisions/ })).toBeNull();
    add();
    await act(async () => {
      await source.missions!.call("missions.update", { id: missionId, title });
    });
    expect(await inPane().findByRole("tab", { name: "Decisions, 1 new" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close Decisions" })).toBeNull();
  });

  const more = () => inPane().getByRole("button", { name: /^More tabs/ });
  const moreMark = () => more().querySelector("[data-mark]")?.getAttribute("data-mark");

  test("a decision that is new while its tab is in the menu lights the button of the menu", async () => {
    layOutTabs({ bar: 260, buttons: 100, tab: () => 80 });
    const later: NonNullable<Mission["decisions"]> = [];
    let add = () => {};
    const source = twoProjects((mission) => {
      const all = mission.decisions ?? [];
      const isNew = ({ differs }: (typeof all)[number]) => differs;
      later.push(...all.filter((one) => !isNew(one)));
      mission.decisions = later;
      add = () => later.push(...all.filter(isNew));
    });
    const { user } = await open({ source });
    await screen.findByText("14 of 19 done");
    await waitFor(() => expect(more().getAttribute("aria-label")).toBe("More tabs"));
    expect(moreMark()).toBeUndefined();
    add();
    await act(async () => {
      await source.missions!.call("missions.update", { id: missionId, title });
    });
    await waitFor(() =>
      expect(more().getAttribute("aria-label")).toBe("More tabs, Decisions, 1 new"),
    );
    expect(moreMark()).toBe("accent");
    await user.click(more());
    await user.click(await screen.findByRole("menuitem", { name: "Decisions, 1 new" }));
    await waitFor(() => expect(tab("Decisions")).toBeTruthy());
    await user.click(tab("Threads, 2 for you"));
    await waitFor(() => expect(more().getAttribute("aria-label")).toBe("More tabs"));
    expect(moreMark()).toBeUndefined();
  });

  test("Threads in the menu says there what waits", async () => {
    layOutTabs({ bar: 260, buttons: 100, tab: () => 120 });
    const { user } = await open();
    await screen.findByText("14 of 19 done");
    await user.click(more());
    await user.click(await screen.findByRole("menuitem", { name: "Decisions, 1 new" }));
    await waitFor(() => expect(inPane().getAllByRole("tab")).toEqual([tab("Decisions")]));
    expect(more().getAttribute("aria-label")).toBe("More tabs, Threads, 2 for you");
    expect(moreMark()).toBe("asks");
  });
});

describe("the goal", () => {
  const goal = "Three friends use it every day without help from me";

  test("stands in a card with how far the project is", async () => {
    const { user } = await open();
    expect(await inPane().findByText(goal)).toBeTruthy();
    expect(inPane().getByText("14 of 19 done")).toBeTruthy();
    expect(inPane().queryByRole("button", { name: "Show all" })).toBeNull();
    await openTab(user, "Rules");
    expect(inPane().queryByText(goal)).toBeNull();
  });

  test("has no figures without a thread", async () => {
    await open();
    go(gardenId);
    expect(await inPane().findByText(goal)).toBeTruthy();
    expect(inPane().queryByText(/ done$/)).toBeNull();
    expect(inPane().queryByText("No threads yet")).toBeNull();
  });

  test("of a project without an end stands above the rules, also when it is archived", async () => {
    const { user } = await open({
      source: twoProjects(({ mission }) =>
        Object.assign(mission, { endless: true, archivedAt: Date.now() }),
      ),
    });
    await inPane().findByRole("searchbox", { name: "Search threads" });
    expect(inPane().queryByText(goal)).toBeNull();
    await openTab(user, "Rules");
    expect(inPane().getByText(goal)).toBeTruthy();
  });

  test("that was reached says how, also in a project without an end", async () => {
    await open({
      source: twoProjects(({ mission }) => {
        mission.endless = true;
        mission.reached = { at: 1, how: "They all use it.", next: [] };
      }),
    });
    expect(await inPane().findByText("Goal reached")).toBeTruthy();
    expect(inPane().getByText("They all use it.")).toBeTruthy();
  });

  test("that is longer than its lines can be shown whole", async () => {
    const heights = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("line-clamp-3") ? 200 : 0;
      });
    onTestFinished(() => heights.mockRestore());
    const { user } = await open();
    await user.click(await inPane().findByRole("button", { name: "Show all" }));
    expect(inPane().getByText(goal).closest(".line-clamp-3")).toBeNull();
    await user.click(inPane().getByRole("button", { name: "Show less" }));
    expect(inPane().getByText(goal).closest(".line-clamp-3")).toBeTruthy();
  });
});

describe("an archived project", () => {
  const archive = async (source: ReturnType<typeof createMockSource>) =>
    act(async () => {
      await source.missions!.call("missions.archive", { id: missionId, archived: true });
    });
  const bar = () => screen.queryByRole("group", { name: "Archived project" });

  test("has a bar in place of the message box, whose text comes back", async () => {
    const { user, source } = await open();
    await user.type(message(), "Not sent yet");
    await archive(source);
    expect(within(main()!).getByText("Archived")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(within(bar()!).getByText("This project is archived.")).toBeTruthy();
    expect(inPane().queryByText("This project is archived.")).toBeNull();
    expect(screen.getByText(/^Joining works now/)).toBeTruthy();
    expect(toggle("Project settings").hasAttribute("disabled")).toBe(false);
    await user.click(toggle("Bring back"));
    await waitFor(() => expect(message()).toHaveProperty("value", "Not sent yet"));
    expect(bar()).toBeNull();
    expect(focused()).toBe(message());
    expect(within(main()!).queryByText("Archived")).toBeNull();
  });

  test("says why it could not come back, and waits for its computer", async () => {
    const { user, source } = await open();
    await archive(source);
    vi.spyOn(source.missions!, "call").mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(toggle("Bring back"));
    expect(await within(bar()!).findByText("The disk is full.")).toBeTruthy();
    act(() =>
      source.missions!.sync({
        source: "server",
        state: { state: "connecting", machine: "local", socket: "demo" },
        machine: null,
        live: false,
        tooOld: false,
      }),
    );
    expect(toggle("Bring back").getAttribute("aria-disabled")).toBe("true");
  });

  test("whose coordinator never started has the bar and the menu", async () => {
    const source = twoProjects(({ mission }) =>
      Object.assign(mission, { session: null, archivedAt: Date.now() }),
    );
    renderApp({ source });
    go();
    expect(await screen.findByText("The coordinator has not started yet.")).toBeTruthy();
    expect(bar()).toBeTruthy();
    expect(toggle("Project menu")).toBeTruthy();
  });
});

describe("a long group of threads", () => {
  const rows = (name = "Idle") => [
    ...inPane().getByRole("region", { name }).querySelectorAll<HTMLElement>("[data-thread]"),
  ];
  const line = (name: string) => inPane().queryByRole("button", { name });
  const more = "Show more · 7";

  /** Twelve threads at rest, one that works and two that did not start. */
  function twelveIdle() {
    const { sample, mission } = friends();
    const names = Array.from({ length: 12 }, (_, index) => `rest${index}`);
    const part = mission.parts!.find(({ id }) => id.startsWith("laptop"))!;
    const idOf = (name: string) => name.padEnd(22, "_");
    mission.parts = [
      ...mission.parts!.filter(({ id }) => /^(laptop|guide|clean)/.test(id)),
      ...names.map((name) => ({ ...part, id: idOf(name), title: name, session: name })),
    ];
    const resting = names.map((name, index) =>
      session(name, {
        title: name,
        state: "done",
        created: Date.now() - index,
        mission: { id: missionId, part: idOf(name) },
      }),
    );
    const { mission: garden } = friends();
    Object.assign(garden, { parts: [], decisions: [], asks: [], files: {}, needsYou: 0 });
    Object.assign(garden.mission, { id: gardenId, title: "The garden", session: "garden" });
    const inGarden = session("garden", { state: "done", mission: { id: gardenId } });
    return createMockSource(
      { ...sample, sessions: [...sample.sessions, ...resting, inGarden] },
      { missions: [{ ...mission, asks: [], needsYou: 0 }, garden] },
    );
  }

  test("shows five and leads to the others, until the app starts again", async () => {
    const { user } = await open({ source: twelveIdle() });
    expect(await inPane().findByRole("button", { name: "Idle · 12" })).toBeTruthy();
    expect(rows()).toHaveLength(5);
    expect(rows("Suggested")).toHaveLength(2);
    expect(line(more)!.getAttribute("aria-expanded")).toBe("false");

    await user.click(line(more)!);
    expect(rows()).toHaveLength(12);
    expect(focused()).toBe(rows()[5]);
    const fewer = line("Show fewer")!;
    expect(fewer.getAttribute("aria-expanded")).toBe("true");
    expect(line("Idle · 12")).toBeTruthy();

    go(gardenId);
    toSession();
    go();
    expect(rows()).toHaveLength(12);
    await user.click(line("Idle · 12")!);
    expect(line("Show fewer")).toBeNull();
    await user.click(line("Idle · 12")!);
    expect(rows()).toHaveLength(12);
    const stored = localStorage.getItem("whaleshark.project-panes");
    expect(stored).not.toContain("all rows");

    reload();
    await open({ source: twelveIdle() });
    expect(await inPane().findByRole("button", { name: more })).toBeTruthy();
    expect(rows()).toHaveLength(5);
  });

  test("keeps the focus on the line that shows five again, and stores nothing", async () => {
    const { user } = await open({ source: twelveIdle() });
    await user.click(await inPane().findByRole("button", { name: more }));
    await user.click(line("Show fewer")!);
    expect(rows()).toHaveLength(5);
    expect(focused()).toBe(line(more));
    expect(localStorage.getItem("whaleshark.project-panes")).toBeNull();
  });

  test("has no line while there are words in the search", async () => {
    const { user } = await open({ source: twelveIdle() });
    await user.type(await inPane().findByRole("searchbox", { name: "Search threads" }), "rest");
    await waitFor(() => expect(rows()).toHaveLength(12));
    expect(inPane().queryByRole("button", { name: /^Show (more|fewer)/ })).toBeNull();
  });

  test("behaves for a thread that it leaves out as if it were folded", async () => {
    const { user } = await open({ source: twelveIdle() });
    await user.click(await inPane().findByRole("button", { name: more }));
    await user.click(rows()[8]!);
    await user.click(await screen.findByRole("button", { name: "Back to the threads" }));
    await waitFor(() => expect(focused()).toBe(rows()[8]));
    const tick = () =>
      rows()[8]?.closest("[data-thread-row]")?.querySelector<HTMLElement>('[data-control="tick"]');
    await user.click(tick()!);
    const selected = () => screen.queryByRole("toolbar", { name: "Selected threads" });
    expect(selected()).toBeTruthy();
    await user.click(line("Show fewer")!);
    await waitFor(() => expect(selected()).toBeNull());
    act(() => rows()[4]!.focus());
    await user.keyboard("{ArrowDown}");
    expect(focused()).toBe(rows("Suggested")[0]);

    const thread = "rest8".padEnd(22, "_");
    act(() => showView({ kind: "mission", machine: "local", id: missionId, thread }));
    await user.click(await screen.findByRole("button", { name: "Back to the threads" }));
    await waitFor(() => expect(focused()).toBe(line("Idle · 12")));
  });
});

describe("the folded groups of threads", () => {
  const panesKey = "whaleshark.project-panes";
  const threadsKey = "whaleshark.project-threads";
  const garden = `local/${gardenId}`;
  const heading = (name: RegExp) => inPane().findByRole("button", { name });
  const isOpen = async (name: RegExp) =>
    (await heading(name)).getAttribute("aria-expanded") === "true";
  const idleAndResolved = async () => [await isOpen(/^Idle · /), await isOpen(/^Resolved · /)];
  const stored = () =>
    JSON.parse(localStorage.getItem(panesKey) ?? "{}") as Record<string, { folded?: string[] }>;

  const seedsPart = "seeds".padEnd(22, "_");
  const seeds = (state: "done" | "working") =>
    session("seeds", { state, mission: { id: gardenId, part: seedsPart } });

  /** Two projects that both have threads that are idle and resolved. */
  function twoWithThreads() {
    const { sample, mission } = friends();
    const { mission: other } = friends();
    const [done, , , idle] = mission.parts!;
    other.parts = [
      { ...done!, id: "bed".padEnd(22, "_"), title: "Dig a bed", session: null },
      { ...idle!, id: seedsPart, title: "Buy seeds", session: "seeds" },
    ];
    Object.assign(other, { decisions: [], asks: [], files: {}, needsYou: 0 });
    Object.assign(other.mission, { id: gardenId, title: "The garden", session: "garden" });
    const inGarden = session("garden", { state: "done", mission: { id: gardenId } });
    return createMockSource(
      { ...sample, sessions: [...sample.sessions, inGarden, seeds("done")] },
      { missions: [mission, other] },
    );
  }

  test("count for their project, and after a restart Resolved is folded again", async () => {
    const { user } = await open({ source: twoWithThreads() });
    expect(await idleAndResolved()).toEqual([true, false]);
    await user.click(await heading(/^Idle · /));
    await user.click(await heading(/^Resolved · /));
    expect(await idleAndResolved()).toEqual([false, true]);
    go(gardenId);
    expect(await idleAndResolved()).toEqual([true, false]);
    toSession();
    go();
    expect(await idleAndResolved()).toEqual([false, true]);
    expect(stored()).toEqual({ [`local/${missionId}`]: { folded: ["idle"] } });

    reload();
    await open({ source: twoWithThreads() });
    expect(await idleAndResolved()).toEqual([false, false]);
    go(gardenId);
    expect(await idleAndResolved()).toEqual([true, false]);
  });

  test("a group that was folded and opened again is open after a restart", async () => {
    const { user } = await open({ source: twoWithThreads() });
    await user.click(await heading(/^Idle · /));
    await user.click(await heading(/^Idle · /));
    reload();
    await open({ source: twoWithThreads() });
    expect(await isOpen(/^Idle · /)).toBe(true);
  });

  test("Resolved can be folded again, and nothing is stored for it", async () => {
    const { user } = await open({ source: twoWithThreads() });
    await user.click(await heading(/^Resolved · /));
    await user.click(await heading(/^Resolved · /));
    expect(await isOpen(/^Resolved · /)).toBe(false);
    expect(localStorage.getItem(panesKey)).toBeNull();
  });

  test("two presses before the list is drawn again both count", async () => {
    await open({ source: twoWithThreads() });
    const [idle, working] = [await heading(/^Idle · /), await heading(/^Working · /)];
    act(() => {
      idle.click();
      working.click();
    });
    expect([await isOpen(/^Idle · /), await isOpen(/^Working · /)]).toEqual([false, false]);
  });

  test("a group by date stays folded in its project after a restart", async () => {
    localStorage.setItem(threadsKey, JSON.stringify({ view: { group: "date" } }));
    const { user } = await open({ source: twoWithThreads() });
    const day = /^(Today|Yesterday|Last 7 days|Earlier) · /;
    const name = (await heading(day)).textContent;
    await user.click(await heading(day));
    reload();
    await open({ source: twoWithThreads() });
    expect((await heading(day)).textContent).toBe(name);
    expect(await isOpen(day)).toBe(false);
    go(gardenId);
    expect(await isOpen(day)).toBe(true);
  });

  test("a fold stays while its group is empty", async () => {
    const { user, source } = await open({ source: twoWithThreads() });
    go(gardenId);
    await user.click(await heading(/^Idle · /));
    act(() => source.put({ sessions: [seeds("working")] }));
    expect(await isOpen(/^Working · /)).toBe(true);
    expect(inPane().queryByRole("button", { name: /^Idle · / })).toBeNull();
    act(() => source.put({ sessions: [seeds("done")] }));
    expect(await isOpen(/^Idle · /)).toBe(false);
    expect(stored()).toEqual({ [garden]: { folded: ["idle"] } });
  });

  test("what an earlier version stored for all projects folds nothing, and its view counts", async () => {
    localStorage.setItem(
      threadsKey,
      JSON.stringify({ view: { sort: "active" }, open: { idle: false, resolved: true } }),
    );
    const { user } = await open({ source: twoWithThreads() });
    expect(await idleAndResolved()).toEqual([true, false]);
    go(gardenId);
    expect(await idleAndResolved()).toEqual([true, false]);
    await user.click(await heading(/^Idle · /));
    await user.click(toggle("View of the threads"));
    expect(await screen.findByRole("menuitem", { name: /^Sort by.*Last activity/ })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(threadsKey)!)).toHaveProperty("view.sort", "active");
  });
});

test("a new line of a thread does not draw the chat again", async () => {
  const { source } = await open();
  await screen.findByText(/^Joining works now/);
  const drawn = vi.mocked(useVisibleSession);
  expect(drawn).toHaveBeenCalled();
  drawn.mockClear();
  const laptop = source.getState()!.sessions.find(({ id }) => id === "laptop")!;
  act(() => source.put({ sessions: [{ ...laptop, line: { kind: "step", text: "Reading" } }] }));
  expect(await inPane().findByText("Reading")).toBeTruthy();
  expect(drawn).not.toHaveBeenCalled();
});

test("the button beside the menu opens the dialog of the project", async () => {
  const { user } = await open();
  await user.click(toggle("Project settings"));
  expect(await screen.findByRole("dialog", { name: "Project settings" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", title);
});

describe("the place in the chat", () => {
  const conversation = () => screen.getByRole("region", { name: "Conversation" });
  const rowHeight = 100;
  const height = 500;

  /** Draws each row of the conversation 100 px high in a view of 500 px, as a browser would. */
  function drawRows() {
    const tops = new WeakMap<Element, number>();
    const rows = (region: Element) => [...region.querySelectorAll("[data-seq]")];
    const isRegion = (element: Element) => element.getAttribute("aria-label") === "Conversation";
    const end = (region: Element) => Math.max(0, rows(region).length * rowHeight - height);
    const define = (name: string, descriptor: PropertyDescriptor) => {
      const before = Object.getOwnPropertyDescriptor(Element.prototype, name)!;
      Object.defineProperty(Element.prototype, name, { configurable: true, ...descriptor });
      onTestFinished(() => void Object.defineProperty(Element.prototype, name, before));
    };
    define("clientHeight", {
      get(this: Element) {
        return isRegion(this) ? height : 0;
      },
    });
    define("scrollHeight", {
      get(this: Element) {
        return isRegion(this) ? rows(this).length * rowHeight : 0;
      },
    });
    define("scrollTop", {
      get(this: Element) {
        return Math.min(tops.get(this) ?? 0, isRegion(this) ? end(this) : 0);
      },
      set(this: Element, top: number) {
        tops.set(this, Math.max(0, isRegion(this) ? Math.min(top, end(this)) : top));
      },
    });
    define("getBoundingClientRect", {
      value(this: Element) {
        const region = this.closest('[aria-label="Conversation"]');
        const inside = region && region !== this;
        if (!inside) return new DOMRect(0, 0, 700, region ? height : 0);
        const own = [...this.querySelectorAll("[data-seq]")];
        const row = this.closest("[data-seq]") ?? own[0];
        const all = rows(region);
        const top = (row ? all.indexOf(row) : all.length) * rowHeight - region.scrollTop;
        const count = this.closest("[data-seq]") ? 1 : own.length;
        return new DOMRect(0, top, 700, count * rowHeight);
      },
    });
  }
  function firstShown() {
    const row = [...conversation().querySelectorAll<HTMLElement>("[data-seq]")].find(
      (one) => one.getBoundingClientRect().bottom > 0,
    )!;
    return within(row).getByText(/^Question \d+$/).textContent;
  }

  async function openTalk() {
    drawRows();
    const source = twoProjects();
    for (let index = 0; index < 140; index++)
      source.write("chat", {
        kind: "user",
        id: `q${index}`,
        time: Date.now(),
        text: `Question ${index}`,
      });
    const app = await open({ source });
    await screen.findByText("Question 139");
    return app;
  }
  function scrollTo(top: number) {
    fireEvent.wheel(conversation(), { deltaY: -100 });
    conversation().scrollTop = top;
    fireEvent.scroll(conversation());
  }

  test("is the end after leaving it at the end", async () => {
    const { source } = await openTalk();
    toSession();
    source.write("chat", { kind: "user", id: "new", time: Date.now(), text: "Question 140" });
    go();
    await screen.findByText("Question 140");
    expect(conversation().scrollTop).toBe(conversation().scrollHeight - height);
  });

  test("is the same message at the top after leaving it scrolled up", async () => {
    await openTalk();
    scrollTo(1230);
    const before = firstShown();
    toSession();
    go();
    await vi.waitFor(() => expect(firstShown()).toBe(before));
    expect(conversation().scrollTop % rowHeight).toBe(30);
  });

  test("is found again among messages that are read later", async () => {
    await openTalk();
    scrollTo(0);
    await screen.findByText("Question 60");
    scrollTo(0);
    await screen.findByText("Question 10");
    scrollTo(730);
    const before = firstShown();
    expect(Number(before.split(" ")[1])).toBeLessThan(90);
    toSession();
    go();
    await vi.waitFor(() => expect(firstShown()).toBe(before));
  });
});

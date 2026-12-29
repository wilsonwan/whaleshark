import type { MissionPart } from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { currentView, getHistory, goBack, resetHistory, showView } from "../history";
import {
  areThreadsShown,
  coverChat,
  projectPaneOf,
  resetProjectPanes,
  uncoverChat,
} from "../layout";
import { initLayout, setWindowSize } from "../test/app";
import { friends, missionId } from "../test/missions";
import { createMockSource, session } from "../test/sessions";
import { setCommandSource } from "./current";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { openById, openSession, openSessionPage, showSession, shownAs } from "./open";
import { leaveThread, openMission, openThread } from "./open-thread";
import { watchVisible } from "./opening";

const idOf = (name: string) => name.padEnd(22, "_");
const list = { kind: "mission", machine: "local", id: missionId } as const;
const threadPlace = (name: string) => ({ ...list, thread: idOf(name) });
const page = (id: string) => ({ kind: "session", id }) as const;
const view = () => currentView(getHistory());
const project = `local/${missionId}`;
const inPart = (part: string) => ({ mission: { id: missionId, part: idOf(part) } });

beforeEach(() => {
  setWindowSize(1400, 900, false);
  initLayout();
  resetProjectPanes();
  resetHistory();
});

/** The project of the friends with more sessions, whose first thread was moved to a second one. */
function sourceOf(change: (parts: MissionPart[]) => void = () => {}) {
  const { sample, mission } = friends();
  change(mission.parts!);
  const more = [
    session("earlier", { state: "done", ...inPart("laptop"), created: 1 }),
    session("child", { state: "done", parent: "laptop", created: 9 }),
    session("nested", { state: "done", ...inPart("laptop"), parent: "laptop", created: 9 }),
    session("dropped", { state: "done", ...inPart("dropped") }),
  ];
  const sessions = [...sample.sessions, ...more].map((row) =>
    row.id === "laptop" ? { ...row, created: 5 } : row,
  );
  return createMockSource({ ...sample, sessions }, { missions: [mission] });
}

const reading = async (source: SessionSource) => {
  const store = source.missions!;
  const stop = store.follow(missionId);
  await expect.poll(() => store.known(missionId)).toBeTruthy();
  return stop;
};

describe.each(["a project that was read", "a project that was not read"])("in %s", (name) => {
  async function setup() {
    const source = sourceOf();
    if (name === "a project that was read") await reading(source);
    return source;
  }

  test.each([
    ["the session of a thread", "laptop", threadPlace("laptop")],
    ["the coordinator", "chat", list],
    ["an earlier session of a part", "earlier", page("earlier")],
    ["a subagent", "child", page("child")],
    ["a subagent that names the part", "nested", page("nested")],
    ["a session of the person", "mine", page("mine")],
  ])("%s", async (_name, id, place) => {
    const source = await setup();
    showView({ kind: "usage" });
    showSession(source, id);
    expect(view()).toEqual(place);
    expect(shownAs(source, id)).toBe(
      place.kind === "session" ? "page" : "thread" in place ? "thread" : "chat",
    );
  });

  test("a page that is open stays, and Back from any page leads to the thread beside it", async () => {
    const source = await setup();
    openThread("local", missionId, idOf("windows"));
    showSession(source, "earlier");
    expect(view()).toEqual(page("earlier"));
    goBack();
    expect(view()).toEqual(threadPlace("windows"));
    const laptop = source.getState()!.sessions.find(({ id }) => id === "laptop")!;
    openSessionPage(source, laptop);
    showSession(source, "laptop");
    expect(view()).toEqual(page("laptop"));
    goBack();
    expect(view()).toEqual(threadPlace("windows"));
  });
});

test("opening by id fetches an archived session that is absent from the list", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [session("earlier", { state: "done", archivedAt: 1 })],
  });
  showView({ kind: "usage" });
  expect(source.getState()!.sessions).toHaveLength(0);
  openById(source, "earlier");
  await expect.poll(view).toEqual(page("earlier"));
});

test("a session whose part left the plan opens its page, and Back leads to the project", async () => {
  const source = sourceOf();
  await reading(source);
  showSession(source, "dropped");
  expect(view()).toEqual(page("dropped"));
  goBack();
  expect(view()).toEqual(list);
});

test("the project says which session a thread has, also when an older one has it", async () => {
  const source = sourceOf((parts) => {
    parts.find(({ id }) => id === idOf("laptop"))!.session = "earlier";
  });
  await reading(source);
  showSession(source, "laptop");
  expect(view()).toEqual(page("laptop"));
  showView({ kind: "usage" });
  showSession(source, "earlier");
  expect(view()).toEqual(threadPlace("laptop"));
});

test("a server that does not say what belongs to a project shows pages", () => {
  const { missions: _missions, ...older } = createMockSource({
    projects: [],
    sessions: [session("laptop", { ...inPart("laptop") })],
  });
  showSession(older, "laptop");
  expect(view()).toEqual(page("laptop"));
});

test("opening a thread opens a closed pane on its threads, also when it is open already", () => {
  openThread("local", missionId, idOf("laptop"));
  for (const change of [{ open: false }, { tab: "rules" }]) {
    localStorage.clear();
    resetProjectPanes();
    localStorage.setItem("whaleshark.project-panes", JSON.stringify({ [project]: change }));
    expect(areThreadsShown(project)).toBe(false);
    openThread("local", missionId, idOf("laptop"));
    expect(areThreadsShown(project)).toBe(true);
    expect(view()).toEqual(threadPlace("laptop"));
  }
});

test("a project opens with the thread that was open, until the arrow leads to the list", () => {
  openThread("local", missionId, idOf("laptop"));
  showView({ kind: "usage" });
  openMission("local", missionId);
  expect(view()).toEqual(threadPlace("laptop"));
  leaveThread();
  expect(view()).toEqual(list);
  expect(projectPaneOf(project).thread).toBeUndefined();
  showView({ kind: "usage" });
  openMission("local", missionId);
  expect(view()).toEqual(list);
});

test("opening an unread thread marks it read under the rules of a page", () => {
  const source = sourceOf();
  const row = source.getState()!.sessions.find(({ id }) => id === "invite")!;
  const unread: Session = { ...row, unread: true };
  source.put({ sessions: [unread] });
  const marked: string[] = [];
  const watched = {
    ...source,
    markRead: async (id: string) => {
      marked.push(id);
      return { ok: true, value: undefined } as const;
    },
  };
  const hasFocus = document.hasFocus.bind(document);
  document.hasFocus = () => false;
  openSession(watched, unread);
  expect(marked).toEqual([]);
  showView({ kind: "usage" });
  document.hasFocus = () => true;
  openSession(watched, unread);
  expect(marked).toEqual(["invite"]);
  document.hasFocus = hasFocus;
});

describe("the mark of the chat of a project", () => {
  async function setup(change?: Parameters<typeof friends>[0], session: string | null = "chat") {
    const { sample, mission } = friends(change);
    mission.mission.session = session;
    const sessions = sample.sessions.map((row) =>
      row.id === "chat" || row.id === "invite" ? { ...row, unread: true } : row,
    );
    const source = createMockSource({ ...sample, sessions }, { missions: [mission] });
    await expect.poll(() => source.missions!.snapshot().rows.size).toBe(1);
    const marked = vi.spyOn(source, "markRead");
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setCommandSource(source);
    onTestFinished(() => {
      setCommandSource(null);
      focus.mockRestore();
      uncoverChat();
    });
    const chat = () => source.getState()!.sessions.find(({ id }) => id === "chat")!;
    const see = (isAtEnd = () => true) => onTestFinished(watchVisible(source, "chat", isAtEnd));
    return { source, marked: () => marked.mock.calls.map(([id]) => id), focus, chat, see };
  }
  type App = Awaited<ReturnType<typeof setup>>;
  const returnToWindow = ({ focus }: App) => {
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
  };

  describe.each<[string, (app: App) => void]>([
    ["the project", () => openMission("local", missionId)],
    ["its session", ({ source, chat }) => openSession(source, chat())],
  ])("when %s is opened", (_name, open) => {
    test("goes once, and the thread beside it keeps its own", async () => {
      const app = await setup();
      openThread("local", missionId, idOf("invite"));
      showView({ kind: "usage" });
      open(app);
      expect(view()).toEqual(threadPlace("invite"));
      expect(app.marked()).toEqual(["chat"]);
    });

    test("waits for the focus of the window", async () => {
      const app = await setup();
      app.focus.mockReturnValue(false);
      open(app);
      app.see();
      expect(app.marked()).toEqual([]);
      returnToWindow(app);
      expect(app.marked()).toEqual(["chat"]);
    });

    test("stays when it changed before the window got the focus", async () => {
      const app = await setup();
      app.focus.mockReturnValue(false);
      open(app);
      app.see();
      app.source.put({ sessions: [{ ...app.chat(), lastActivity: Date.now() + 1 } as Session] });
      returnToWindow(app);
      expect(app.marked()).toEqual([]);
    });
  });

  test("waits until the pane does not cover the chat, and is dropped at another place", async () => {
    const app = await setup();
    setWindowSize(600);
    coverChat(project);
    openMission("local", missionId);
    expect(app.marked()).toEqual([]);
    uncoverChat();
    app.see();
    expect(app.marked()).toEqual(["chat"]);
    app.source.put({ sessions: [{ ...app.chat(), unread: true }] });
    coverChat(project);
    showView({ kind: "usage" });
    openMission("local", missionId);
    showView({ kind: "usage" });
    showView(list);
    app.see();
    expect(app.marked()).toEqual(["chat"]);
  });

  test("goes while the project is open only when the chat is at its end", async () => {
    const app = await setup();
    await app.source.markUnread("chat");
    let isAtEnd = false;
    showView(list);
    app.see(() => isAtEnd);
    openMission("local", missionId);
    expect(app.marked()).toEqual([]);
    isAtEnd = true;
    returnToWindow(app);
    expect(app.marked()).toEqual([]);
    openMission("local", missionId);
    expect(app.marked()).toEqual(["chat"]);
  });

  test.each([
    ["without a coordinator", null],
    ["whose chat is not listed yet", "later"],
  ])("a project %s opens and sends nothing", async (_name, session) => {
    const app = await setup(undefined, session);
    openMission("local", missionId);
    expect(view()).toEqual(list);
    expect(app.marked()).toEqual([]);
  });
});

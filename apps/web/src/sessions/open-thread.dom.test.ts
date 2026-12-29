import type { MissionPart } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import { currentView, getHistory, goBack, resetHistory, showView } from "../history/history";
import { areThreadsShown, projectPaneOf, resetProjectPanes } from "../layout";
import { initLayout } from "../layout/layout";
import { setWindowSize } from "../test/app";
import { friends, missionId } from "../test/missions";
import { createMockSource, session } from "../test/sessions";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { openSession, openSessionPage, showSession, shownAs } from "./open";
import { leaveThread, openMission, openThread } from "./open-thread";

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

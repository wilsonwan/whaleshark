import { missionLimits, type MissionPart, type Params } from "@whaleshark/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { requestCard } from "../requests";
import { resetProjectPanes } from "../layout";
import {
  currentConversation,
  MissionError,
  openPlaceKey,
  openSessionAt,
  showSession,
  threadSession,
  wantedThreadFocus,
} from "../sessions";
import {
  currentView,
  getHistory,
  goBack,
  openSettings,
  renderApp,
  showView,
  toggleSidebar,
} from "../test/app";
import { friends, missionId } from "../test/missions";
import { held, interceptHistory } from "../test/project-threads";
import { useFastClock } from "../test/fast-clock";
import { createMockSource, onComputer, session } from "../test/sessions";
import { isSessionVisible } from "../notifications";

beforeEach(useFastClock);

type Source = ReturnType<typeof createMockSource>;
type Mission = ReturnType<typeof friends>["mission"];

const idOf = (name: string) => name.padEnd(22, "_");
const list = { kind: "mission", machine: "local", id: missionId } as const;
const threadPlace = (name: string) => ({ ...list, thread: idOf(name) });
const view = () => currentView(getHistory());
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const pane = () => screen.queryByRole("complementary", { name: "Project pane" });
const inPane = () => within(pane()!);
const tab = (name: RegExp) => inPane().getByRole("tab", { name });
const row = (name: string) => document.querySelector<HTMLElement>(`[data-thread="${idOf(name)}"]`)!;
const thread = (name = /^Thread/) => within(screen.getByRole("region", { name }));
const chatBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const reply = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Reply in the thread" });
const conversation = (id: string) =>
  document.querySelector<HTMLElement>(`[data-conversation="${id}"]`);
const visible = (id: string) => isSessionVisible(`local/${id}`);
const focused = () => document.activeElement;
const switchKeys = "{Control>}{Alt>}j{/Alt}{/Control}";

function sourceOf(
  change: (mission: Mission, sample: ReturnType<typeof friends>["sample"]) => void = () => {},
) {
  const { sample, mission } = friends();
  change(mission, sample);
  return createMockSource(sample, { missions: [mission] });
}

const partIn = (mission: Mission, name: string): MissionPart =>
  mission.parts!.find(({ id }) => id === idOf(name))!;

async function open({
  source = sourceOf(),
  at = list,
  ...options
}: Omit<NonNullable<Parameters<typeof renderApp>[0]>, "source"> & {
  source?: Source;
  at?: typeof list | ReturnType<typeof threadPlace>;
} = {}) {
  const app = renderApp({ source, ...options });
  act(() => showView(at));
  await screen.findByText(/^Joining works now/);
  if (at === list && pane()) await waitFor(() => expect(row("laptop")).toBeTruthy());
  return { ...app, source };
}

describe("a press on a row", () => {
  test("opens the thread beside the chat, which stays as it was, and the arrow leads back", async () => {
    const { user } = await open();
    const chat = conversation("chat");
    await user.type(chatBox(), "Half a sentence");
    await user.click(row("laptop"));
    expect(view()).toEqual(threadPlace("laptop"));
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
    expect(chatBox().placeholder).toBe("Message the coordinator");
    expect(screen.queryByRole("searchbox", { name: "Search threads" })).toBeNull();
    await user.type(await reply(), "And half another");
    await user.click(button("Back to the threads"));
    expect(view()).toEqual(list);
    await waitFor(() => expect(focused()).toBe(row("laptop")));
    await user.click(row("invite"));
    expect((await reply()).value).toBe("");
    act(goBack);
    await user.click(row("laptop"));
    expect((await reply()).value).toBe("And half another");
    expect(chatBox().value).toBe("Half a sentence");
    expect(conversation("chat")).toBe(chat);
  });

  test("three threads read one after the other need one Back to the list", async () => {
    const { user, source } = await open();
    await user.click(row("laptop"));
    for (const id of ["invite", "windows"]) act(() => showSession(source, id));
    expect(view()).toEqual(threadPlace("windows"));
    act(goBack);
    expect(view()).toEqual(list);
    act(goBack);
    expect(view()).toEqual({ kind: "new" });
  });

  test("with a question puts the focus on its card, and an answer goes to the thread", async () => {
    const { user, source } = await open();
    await user.click(row("windows"));
    await waitFor(() => expect(focused()).toBe(requestCard("windows")));
    expect(conversation("windows")!.contains(focused())).toBe(true);
    await user.click(within(requestCard("windows")!).getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(source.getState()!.sessions.find(({ id }) => id === "windows")!.state).not.toBe(
        "needs-you",
      ),
    );
    expect(view()).toEqual(threadPlace("windows"));
  });

  test("leaves a focus alone that the person moved meanwhile", async () => {
    const { user } = await open();
    await user.click(row("windows"));
    act(() => chatBox().focus());
    await waitFor(() => expect(wantedThreadFocus()).toBeNull());
    expect(focused()).toBe(chatBox());
  });
});

describe("the list behind a thread", () => {
  test("keeps the words of the search and its folded groups, and takes no focus", async () => {
    const { user } = await open();
    await user.click(await screen.findByRole("button", { name: /^Suggested/ }));
    const search = () => screen.getByRole("searchbox", { name: "Search threads" });
    await user.type(search(), "laptop");
    await user.click(row("laptop"));
    await reply();
    expect(screen.queryByRole("searchbox", { name: "Search threads" })).toBeNull();
    await user.click(button("Back to the threads"));
    expect(search()).toHaveProperty("value", "laptop");
    expect(focused()).toBe(row("laptop"));
    await user.clear(search());
    expect(button(/^Suggested/).getAttribute("aria-expanded")).toBe("false");
  });

  test("gives the focus to the search when that hides the row, and to the heading of a folded group", async () => {
    const { user, source } = await open();
    const search = screen.getByRole("searchbox", { name: "Search threads" });
    await user.type(search, "laptop");
    act(() => showSession(source, "invite"));
    await reply();
    await user.click(button("Back to the threads"));
    await waitFor(() => expect(focused()).toBe(search));
    await user.clear(search);
    await user.click(button(/^Working/));
    act(() => showSession(source, "laptop"));
    await reply();
    await user.click(button("Back to the threads"));
    await waitFor(() => expect(focused()).toBe(button(/^Working/)));
  });
});

describe("the tabs", () => {
  test("Threads shows the thread again after another tab, and leads to the list when it is chosen", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    const box = await reply();
    await user.type(box, "Wait");
    await user.click(tab(/^Context/));
    expect(screen.queryByRole("textbox", { name: "Reply in the thread" })).toBeNull();
    expect(view()).toEqual(threadPlace("laptop"));
    await user.click(tab(/^Threads/));
    expect(await reply()).toBe(box);
    expect(box.value).toBe("Wait");
    await user.click(tab(/^Threads/));
    expect(view()).toEqual(list);
    expect(row("laptop")).toBeTruthy();
  });

  test("a second press on another tab leaves the thread open behind it", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await user.dblClick(tab(/^Context/));
    expect(tab(/^Context/).getAttribute("aria-selected")).toBe("true");
    expect(view()).toEqual(threadPlace("laptop"));
    await user.click(tab(/^Threads/));
    expect(await reply()).toBeTruthy();
  });

  test("the thread that is opened again shows from behind another tab and a closed pane", async () => {
    const { user, source } = await open();
    await user.click(row("laptop"));
    await user.click(tab(/^Context/));
    act(() => showSession(source, "laptop"));
    expect(await reply()).toBeTruthy();
    await user.click(button(/^Project pane/));
    expect(pane()).toBeNull();
    act(() => showSession(source, "laptop"));
    expect(pane()).toBeTruthy();
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
  });
});

describe("what is remembered", () => {
  const reload = (keep: () => void = () => {}) => {
    const place = sessionStorage.getItem(openPlaceKey);
    cleanup();
    resetProjectPanes();
    if (place) sessionStorage.setItem(openPlaceKey, place);
    keep();
  };

  test("another project and back shows the same thread, and leaves the focus", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await reply();
    act(() => showView({ kind: "session", id: "mine" }));
    const sidebar = within(screen.getByRole("navigation", { name: "Projects" }));
    const entry = sidebar.getByRole("button", { name: "First release for friends" });
    await user.click(entry);
    expect(view()).toEqual(threadPlace("laptop"));
    await reply();
    expect(wantedThreadFocus()).toBeNull();
    expect(focused()).toBe(entry);
  });

  test("a reload shows the thread beside the chat, and the list after the pane was closed", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await reply();
    reload();
    renderApp({ source: onComputer(sourceOf()) });
    expect(view()).toEqual(threadPlace("laptop"));
    await reply();
    expect(focused()).toBe(document.body);
    await user.click(button(/^Project pane/));
    reload();
    renderApp({ source: onComputer(sourceOf()) });
    expect(view()).toEqual(list);
    expect(pane()).toBeNull();
  });

  test("a saved thread of a wrong type is left out", async () => {
    await open();
    reload(() => sessionStorage.setItem(openPlaceKey, JSON.stringify({ ...list, thread: 3 })));
    renderApp({ source: onComputer(sourceOf()) });
    expect(view()).toEqual(list);
  });

  test("a thread that is gone gives way to the list", async () => {
    await open({ at: threadPlace("nothing") });
    await waitFor(() => expect(view()).toEqual(list));
    await waitFor(() => expect(row("laptop")).toBeTruthy());
  });
});

describe("the page of the thread", () => {
  test("opens from the button and the menu, and Back leads to the thread", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await user.click(thread().getByRole("button", { name: "Open as a page" }));
    expect(view()).toEqual({ kind: "session", id: "laptop" });
    act(goBack);
    expect(view()).toEqual(threadPlace("laptop"));
    await user.click(thread().getByRole("button", { name: "Thread menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open as a page" }));
    expect(view()).toEqual({ kind: "session", id: "laptop" });
    const header = within(screen.getByRole("main", { name: "Main" }));
    await user.click(header.getByRole("button", { name: /First release for friends/ }));
    expect(view()).toEqual(threadPlace("laptop"));
  });

  test("each conversation fills its own bar", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await user.click(thread().getByRole("button", { name: "Thread menu" }));
    expect(await screen.findByRole("menuitem", { name: "Your messages" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await reply();
    expect(thread().getAllByRole("button", { name: "Session summary" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Session summary" })).toHaveLength(1);
  });

  test("a hit inside the conversation shows in the pane", async () => {
    const { source } = await open();
    const invite = source.getState()!.sessions.find(({ id }) => id === "invite")!;
    act(() => {
      source.write("invite", { id: "x", kind: "user", text: "Make the link shorter", time: 1 });
    });
    act(() => openSessionAt(source, invite, 1));
    expect(view()).toEqual(threadPlace("invite"));
    expect(await thread().findByText("Make the link shorter")).toBeTruthy();
  });
});

describe("the thread is visible", () => {
  test.each<[string, (user: Awaited<ReturnType<typeof open>>["user"]) => unknown, () => unknown]>([
    [
      "behind another tab",
      (user) => user.click(tab(/^Context/)),
      () => fireEvent.click(tab(/^Threads/)),
    ],
    [
      "in a closed pane",
      (user) => user.click(button(/^Project pane/)),
      () => fireEvent.click(button(/^Project pane/)),
    ],
    ["under Settings", () => act(() => openSettings()), () => act(goBack)],
    ["under Getting started", () => act(() => showView({ kind: "start" })), () => act(goBack)],
  ])("not %s, and again after it", async (_name, hide, show) => {
    const { user } = await open();
    await user.click(row("invite"));
    await reply();
    expect([visible("chat"), visible("invite")]).toEqual([true, true]);
    await hide(user);
    await waitFor(() => expect(visible("invite")).toBe(false));
    show();
    await waitFor(() => expect(visible("invite")).toBe(true));
  });

  test("alone while the pane is wide, and not under an open sidebar", async () => {
    const { user } = await open();
    await user.click(row("invite"));
    await user.click(button("Make wide"));
    await waitFor(() => expect([visible("chat"), visible("invite")]).toEqual([false, true]));
    expect(currentConversation()?.session.id).toBe("invite");
    cleanup();
    await open({ at: threadPlace("invite"), width: 600 });
    await user.click(button(/^Project pane/));
    await waitFor(() => expect(visible("invite")).toBe(true));
    act(() => toggleSidebar());
    await waitFor(() => expect(visible("invite")).toBe(false));
  });
});

describe("a finished thread whose conversation was deleted", () => {
  const title = "Invite a friend by link";
  const note = "The invitation link works";
  const generic = "This thread’s conversation was deleted.";
  const removed =
    "This thread’s conversation was deleted when its folder was removed from Whaleshark.";
  const folder = { id: "p3", name: "Invitations", path: "/work/invitations" };
  const data = {
    mission: missionId,
    title,
    state: "resolved",
    session: null,
    about: note,
    since: 2,
    createdAt: 1,
    origin: "coordinator",
    resolvedAt: null,
    resolvedBy: null,
  } as const;

  function deleted(cause: "folder" | "session" | "unknown") {
    return sourceOf((mission, sample) => {
      const part = partIn(mission, "invite");
      part.session = null;
      part.note = note;
      if (cause === "folder") part.deletedWithFolder = true;
      if (cause !== "session") mission.mission.goneFolders = [folder];
      mission.named = {
        [part.id]:
          cause === "unknown"
            ? {
                state: "suggested",
                about: "Try starting again",
                suggestion: { card: null, failed: true },
              }
            : { state: "resolved", about: note },
      };
      sample.sessions = sample.sessions.filter(({ id }) => id !== "invite");
      mission.library = [
        {
          path: "invite.txt",
          content: "Welcome",
          session: "invite",
          thread: { id: part.id, title },
        },
      ];
    });
  }

  async function checkPane(words: string) {
    const opened = thread(/^Thread: Invite a friend by link$/);
    expect(await opened.findByText(words)).toBeTruthy();
    expect(view()).toEqual(threadPlace("invite"));
    expect(opened.queryByText(/not started|Try starting again/)).toBeNull();
    expect(opened.queryByRole("textbox")).toBeNull();
    expect(opened.getAllByRole("button")).toEqual([button("Back to the threads")]);
  }

  function lineInChat() {
    const line = within(conversation("chat")!).getByRole("button", {
      name: /Invite a friend by link, Resolved/,
    });
    expect(line.querySelector('[data-sign="resolved"]')).toBeTruthy();
    expect(line.getAttribute("aria-description")).toContain(note);
    return line;
  }

  test.each(["folder", "session"] as const)(
    "after removing a %s, the row, chat and files still open",
    async (cause) => {
      const { user } = await open({ source: deleted(cause) });
      const words = cause === "folder" ? removed : generic;
      await user.click(button(/^Resolved/));
      const entry = row("invite");
      expect(entry.closest("section")?.getAttribute("aria-label")).toBe("Resolved");
      expect(entry.querySelector('[data-sign="resolved"]')).toBeTruthy();
      expect(entry.textContent).toContain(note);
      await user.click(entry);
      await checkPane(words);
      await user.click(button("Back to the threads"));
      await waitFor(() => expect(focused()).toBe(row("invite")));
      await user.click(lineInChat());
      await checkPane(words);
      await user.click(button("Back to the threads"));
      await user.click(tab(/^Context/));
      const file = await inPane().findByRole("button", {
        name: /^invite\.txt, Invite a friend by link/,
      });
      await user.click(file);
      expect(await screen.findByRole("dialog", { name: "invite.txt" })).toBeTruthy();
    },
  );

  test("a chat line from an older server opens the part without blaming another folder", async () => {
    const { user } = await open({ source: deleted("unknown") });
    await user.click(lineInChat());
    await checkPane(generic);
    await user.click(button("Back to the threads"));
    expect(view()).toEqual(list);
  });

  function fillPlan(mission: Mission) {
    const later = partIn(mission, "done1");
    for (let i = 0; mission.parts!.length < 180; i++)
      mission.parts!.push({ ...later, id: idOf(`later-${i}`), session: `kept-${i}` });
  }

  function outsidePlan(from: "chat" | "pane" | "list" = "chat") {
    const id = idOf("invite");
    const source = sourceOf((mission, sample) => {
      mission.parts = mission.parts!.filter((part) => part.id !== id);
      sample.sessions = sample.sessions.filter((session) => session.id !== "invite");
      if (from !== "chat")
        sample.timelines.chat = sample.timelines.chat.filter((item) => item.kind !== "threads");
      if (from === "list") fillPlan(mission);
    });
    return { source, id };
  }

  test("a chat line still opens a resolved thread that made room in the plan", async () => {
    const { source, id } = outsidePlan();
    source.missions!.apply([{ kind: "mission-thread", id, seq: 1000, data }]);
    const { user } = await open({ source });
    await user.click(lineInChat());
    await checkPane(generic);
    await user.click(button("Back to the threads"));
    await user.click(button(/^Resolved/));
    await user.click(inPane().getByRole("button", { name: /^Show more/ }));
    expect(row("invite").textContent).toContain(note);
    await user.click(row("invite"));
    await checkPane(generic);
  });

  function inHistory(from: "chat" | "pane" | "list") {
    const { source, id } = outsidePlan(from);
    const store = source.missions!;
    const last = held();
    const page = vi.fn(async ({ before }: Params<"missions.threads">) => {
      if (before === undefined) {
        const threads = Array.from({ length: missionLimits.threads }, (_, i) => ({
          ...data,
          id: idOf(`later-${i}`),
          session: `kept-${i}`,
        }));
        return { threads, next: 42 };
      }
      await last.wait;
      return { threads: [{ ...data, id }], next: null };
    });
    interceptHistory(source, page);
    return { source, store, id, page, last };
  }

  async function openWhileReading(user: ReturnType<typeof renderApp>["user"]) {
    await user.click(
      within(conversation("chat")!).getByRole("button", { name: /Invite a friend by link/ }),
    );
    expect(view()).toEqual(threadPlace("invite"));
    expect(await thread().findByText("Loading the thread…")).toBeTruthy();
  }

  test("after restart a chat line finds a deleted thread beyond the plan and directory", async () => {
    const { source, store, id, page, last } = inHistory("chat");
    const { user } = await open({ source });
    expect(store.snapshot().threads.has(id)).toBe(false);
    expect(page).toHaveBeenCalledWith({ id: missionId, before: 42 });
    await openWhileReading(user);
    await act(async () => last.release());
    await screen.findByText(generic);
    await checkPane(generic);
    await user.click(button("Back to the threads"));
    await user.click(lineInChat());
    await checkPane(generic);
    await user.click(button("Back to the threads"));
    await user.click(button(/^Resolved/));
    await user.click(inPane().getByRole("button", { name: /^Show more/ }));
    expect(row("invite").textContent).toContain(note);
    expect(page).toHaveBeenCalledTimes(2);
  });

  test("opening an older thread by id keeps a fresher directory reply", async () => {
    const { source, store, id, page, last } = inHistory("pane");
    await open({ source, at: threadPlace("invite") });
    await waitFor(() => expect(page).toHaveBeenCalledWith({ id: missionId, before: 42 }));
    expect(thread().getByText("Loading the thread…")).toBeTruthy();
    const newer = { ...data, title: "A new invitation" };
    act(() => store.apply([{ kind: "mission-thread", id, seq: 1001, data: newer }]));
    await act(async () => last.release());
    expect(thread(/^Thread: A new invitation$/).getByText(generic)).toBeTruthy();
    expect(view()).toEqual(threadPlace("invite"));
  });

  test("a failed page keeps the thread open and retries from that page", async () => {
    const { source, page, last } = inHistory("chat");
    page.mockResolvedValueOnce({ threads: [], next: 42 }).mockImplementationOnce(async () => {
      await last.wait;
      throw new MissionError("Could not read the page.");
    });
    const { user } = await open({ source });
    await openWhileReading(user);
    await act(async () => last.release());
    expect(view()).toEqual(threadPlace("invite"));
    expect(thread().getByText("Loading the thread…")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await checkPane(generic);
    expect(page.mock.calls.map(([params]) => params.before)).toEqual([undefined, 42, 42]);
    lineInChat();
  });

  test("a thread known only from history follows changes to its last note", async () => {
    const { source, id } = outsidePlan();
    let about = note;
    interceptHistory(source, async () => ({ threads: [{ ...data, id, about }], next: null }));
    await open({ source });
    const line = lineInChat();
    about = "The invitation link is ready to share";
    await act(async () => {
      await source.missions!.call("missions.update", { id: missionId, title: "Ready for friends" });
    });
    expect(line.getAttribute("aria-description")).toContain(about);
  });

  test("a full plan lists the deleted thread even without its chat line", async () => {
    const { source, last } = inHistory("list");
    last.release();
    const { user } = await open({ source });
    await user.click(button(/^Resolved/));
    await user.click(inPane().getByRole("button", { name: /^Show more/ }));
    expect(row("invite")?.textContent).toContain(note);
    await user.click(row("invite"));
    await checkPane(generic);
  });

  test("a failed later page keeps the rows already found and stops retrying on close", async () => {
    const { source, id } = outsidePlan("list");
    const page = vi.fn(async ({ before }: Params<"missions.threads">) => {
      if (before !== undefined) throw new MissionError("Could not read the next page.");
      return { threads: [{ ...data, id }], next: 42 };
    });
    interceptHistory(source, page);
    const { user } = await open({ source });
    await user.click(button(/^Resolved/));
    await user.click(inPane().getByRole("button", { name: /^Show more/ }));
    expect(row("invite")?.textContent).toContain(note);
    cleanup();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(page).toHaveBeenCalledTimes(2);
  });

  test.each(["after", "during"])(
    "a thread deleted %s the history read keeps its tick when it leaves a full plan",
    async (when) => {
      const { mission, sample } = friends();
      const invite = partIn(mission, "invite");
      invite.state = "done";
      fillPlan(mission);
      const source = createMockSource(sample, { missions: [mission] });
      const store = source.missions!;
      const first = held();
      const refreshed = held();
      if (when === "after") first.release();
      const page = vi.fn(async () => {
        const session = mission.parts!.includes(invite) ? invite.session : null;
        await (session ? first : refreshed).wait;
        return { threads: [{ ...data, id: invite.id, session }], next: null };
      });
      interceptHistory(source, page);
      const { user } = await open({ source });
      expect(store.snapshot().threads.has(invite.id)).toBe(false);
      expect(page).toHaveBeenCalledOnce();
      act(() => source.remove({ sessions: ["invite"] }));
      expect(page).toHaveBeenCalledOnce();
      const parts = mission.parts!;
      parts.splice(parts.indexOf(invite), 1);
      parts.push({ ...partIn(mission, "guide"), id: idOf("new") });
      await act(async () => {
        await store.call("missions.update", { id: missionId, title: "Ready for friends" });
      });
      expect(store.known(missionId)!.parts.some(({ id }) => id === invite.id)).toBe(false);
      expect(page).toHaveBeenCalledTimes(2);
      await openWhileReading(user);
      await act(async () => refreshed.release());
      await act(async () => first.release());
      await checkPane(generic);
      await user.click(button("Back to the threads"));
      lineInChat();
      await user.click(button(/^Resolved/));
      await user.click(inPane().getByRole("button", { name: /^Show more/ }));
      expect(row("invite").textContent).toContain(note);
      expect(page).toHaveBeenCalledTimes(2);
    },
  );

  test("an archived project can tell from the plan alone", async () => {
    const source = sourceOf((mission, sample) => {
      mission.mission.archivedAt = Date.now();
      partIn(mission, "invite").session = null;
      sample.sessions = sample.sessions.filter(({ id }) => id !== "invite");
    });
    await open({ source, at: threadPlace("invite") });
    await checkPane(generic);
  });

  test("search uses the known plan when an older server calls it a suggestion", async () => {
    const { user } = await open({ source: deleted("unknown") });
    await user.keyboard("{Control>}k{/Control}");
    const field = await screen.findByRole("combobox", { name: /^Search/ });
    await waitFor(() => expect(focused()).toBe(field));
    await user.paste(title);
    const result = await screen.findByRole("option", { name: /Invite a friend by link/ });
    expect(result.querySelector('[data-sign="resolved"]')).toBeTruthy();
    await user.click(result);
    await checkPane(generic);
  });
});

describe("before there is something to read", () => {
  test.each(["working", "waiting", "missing"] as const)(
    "a start in progress stays visible when its directory row is %s",
    async (state) => {
      const source = sourceOf((mission) => {
        const part = partIn(mission, "guide");
        part.state = "working";
        part.note = "Getting started";
        if (state !== "missing") mission.named = { [part.id]: { state } };
      });
      await open({ source });
      const sign = state === "missing" ? "working" : state;
      expect(row("guide").querySelector(`[data-sign="${sign}"]`)).toBeTruthy();
      act(() => showView(threadPlace("guide")));
      expect(await thread().findByText("Getting started")).toBeTruthy();
      expect(thread().queryByText(/conversation was deleted|has not started/)).toBeNull();
    },
  );

  const states: [string, string, (mission: Mission) => void, RegExp][] = [
    ["a genuine suggestion", "guide", () => {}, /^This thread has not started yet\.$/],
    [
      "a thread that says why it waits",
      "guide",
      (mission) => {
        Object.assign(partIn(mission, "guide"), { note: "Waits for the installer" });
      },
      /Waits for the installer/,
    ],
    [
      "a session that is not known",
      "laptop",
      (mission) => {
        partIn(mission, "laptop").session = "unknown";
      },
      /^Loading the thread…$/,
    ],
  ];
  test.each(states)("%s", async (_name, name, change, words) => {
    await open({ source: sourceOf(change), at: threadPlace(name) });
    expect(await thread().findByText(words)).toBeTruthy();
    fireEvent.click(button("Back to the threads"));
    expect(view()).toEqual(list);
  });

  test.each([
    ["working", undefined, "This thread runs on Desk.", /On Desk$/],
    ["idle", undefined, "This thread runs on Desk.", /On Desk$/],
    [
      "working",
      true,
      "Desk cannot be reached now. The thread goes on there.",
      /On Desk, which is away$/,
    ],
  ] as const)("%s on another computer, away %s", async (state, unreachable, words, line) => {
    const { sample, mission } = friends();
    const on = {
      computer: "3f1c2a90-7b64-4d15-9e02-5a8b6c7d1e2f",
      name: "Desk",
      session: "there",
      ...(unreachable && { unreachable }),
    };
    const named = { [idOf("guide")]: { state, session: null, about: "", on } };
    const source = createMockSource(sample, { missions: [{ ...mission, named }] });
    await open({ source });
    expect(row("guide").textContent).toMatch(line);
    cleanup();
    await open({ source, at: threadPlace("guide") });
    expect(await thread().findByText(words)).toBeTruthy();
    expect(screen.queryByText(/has not started yet/)).toBeNull();
  });

  test("in an archived project it says where it ran", async () => {
    const source = sourceOf((mission) => {
      mission.mission.archivedAt = Date.now();
      Object.assign(partIn(mission, "guide"), {
        state: "working",
        on: { computer: "3f1c2a90-7b64-4d15-9e02-5a8b6c7d1e2f", name: "Desk", session: "there" },
      });
    });
    await open({ source, at: threadPlace("guide") });
    expect(await thread().findByText("This thread ran on Desk.")).toBeTruthy();
  });

  test("a computer that is away says so, and a held conversation stays", async () => {
    const source = sourceOf((mission) => {
      partIn(mission, "laptop").session = "unknown";
    });
    await open({ source, at: threadPlace("laptop") });
    const away = {
      source: "server",
      state: { state: "connecting", machine: "local", socket: "demo" },
      machine: null,
      live: false,
      tooOld: false,
    } as const;
    act(() => source.missions!.sync(away));
    expect(await thread().findByText("Disconnected.")).toBeTruthy();
    act(() => showSession(source, "invite"));
    expect(await reply()).toBeTruthy();
  });

  test("a session that works without a message gets ready, and an idle one has none yet", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    expect(await thread().findByText("Getting the thread ready…")).toBeTruthy();
    await user.click(button("Back to the threads"));
    await user.click(row("invite"));
    expect(await thread().findByText("No messages yet")).toBeTruthy();
  });

  test("a thread that gets another session changes to that one, and each keeps its draft", async () => {
    const { sample, mission } = friends();
    const source = createMockSource(sample, { missions: [mission] });
    const { user } = await open({ source });
    await user.click(row("laptop"));
    await user.type(await reply(), "For the first");
    const next = { mission: { id: missionId, part: idOf("laptop") } };
    act(() => source.put({ sessions: [session("second", { state: "done", ...next })] }));
    expect(conversation("laptop")).toBeTruthy();
    const read = source.missions!.known(missionId)!;
    partIn({ ...mission, parts: read.parts }, "laptop").session = "second";
    act(() => source.put({ sessions: [session("second", { state: "working", ...next })] }));
    await waitFor(() => expect(conversation("second")).toBeTruthy());
    expect((await reply()).value).toBe("");
    expect(view()).toEqual(threadPlace("laptop"));
  });

  test("an earlier session that works again stays the thread while the project is read again", async () => {
    const source = sourceOf(({ mission }, { sessions }) => {
      const created = mission.updatedAt - 1;
      const later = { id: missionId, part: idOf("laptop") };
      sessions.push(session("second", { state: "done", created, mission: later }));
    });
    const { user } = await open({ source });
    await user.click(row("laptop"));
    const box = await reply();
    await user.type(box, "Half a");
    const drawn = conversation("laptop");
    await act(async () => {
      const change = source.missions!.call("missions.update", { id: missionId, title: "Another" });
      expect(source.missions!.isOutdated(missionId)).toBe(true);
      expect(threadSession(source, threadPlace("laptop"))).toBe("laptop");
      showSession(source, "laptop");
      await change;
    });
    await waitFor(() => expect(source.missions!.isOutdated(missionId)).toBe(false));
    expect(view()).toEqual(threadPlace("laptop"));
    expect(conversation("laptop")).toBe(drawn);
    expect(focused()).toBe(box);
  });

  test("a session that began after the project was read shows before it is read again", async () => {
    const { source } = await open({ at: threadPlace("laptop") });
    const created = source.missions!.known(missionId)!.mission.updatedAt + 1;
    const next = { id: missionId, part: idOf("laptop") };
    act(() => source.put({ sessions: [session("second", { created, mission: next })] }));
    expect(threadSession(source, threadPlace("laptop"))).toBe("laptop");
    await act(async () => {
      const change = source.missions!.call("missions.update", { id: missionId, title: "Another" });
      expect(threadSession(source, threadPlace("laptop"))).toBe("second");
      await change;
    });
  });

  test("a thread of an archived project is read, and brings the project back", async () => {
    const source = sourceOf(({ mission }) => {
      mission.archivedAt = Date.now();
    });
    await open({ source, at: threadPlace("invite") });
    const bar = await thread().findByText("This project is archived.");
    expect(bar).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Reply in the thread" })).toBeNull();
    fireEvent.click(thread().getByRole("button", { name: "Bring back" }));
    expect(await reply()).toBeTruthy();
  });
});

describe("the command between the chat and the thread", () => {
  test("goes from the chat to the thread and back, and from elsewhere to the thread", async () => {
    const { user } = await open();
    await user.click(chatBox());
    await user.keyboard(switchKeys);
    expect(focused()).toBe(chatBox());
    await user.click(row("laptop"));
    const box = await reply();
    await waitFor(() => expect(focused()).toBe(box));
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(chatBox()));
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(box));
    act(() => tab(/^Context/).focus());
    await user.click(tab(/^Context/));
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
  });

  test("opens a closed pane, brings back a covered chat, and works at 600 px", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await reply();
    await user.click(button(/^Project pane/));
    await user.click(chatBox());
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
    await user.click(button("Make wide"));
    await user.click(await reply());
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(chatBox()));
    cleanup();
    await open({ at: threadPlace("laptop"), width: 600 });
    await user.click(chatBox());
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
    await user.keyboard(switchKeys);
    await waitFor(() => expect(focused()).toBe(chatBox()));
  });

  test("from the palette leaves the thread that was used last", async () => {
    const { user } = await open();
    await user.click(row("laptop"));
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
    const choose = async () => {
      await user.keyboard("{Control>}k{/Control}");
      const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
      await user.type(palette.getByRole("combobox"), "switch between the chat");
      await user.click(
        await palette.findByRole("option", { name: /^Switch between the chat and the thread/ }),
      );
    };
    await choose();
    await waitFor(() => expect(focused()).toBe(chatBox()));
    await choose();
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
  });
});

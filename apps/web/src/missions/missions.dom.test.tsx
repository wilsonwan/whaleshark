import { reviewOf, resetReviews } from "../proofs";
import { markWords } from "../test/selection";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { approvalRequest, questionRequest } from "../test/requests";
import {
  createMockSource,
  type ItemDraft,
  needing,
  openItem,
  project,
  session,
  useFakeClock,
} from "../test/sessions";
import { openSessionAt, openThread, type Session, showSession } from "../sessions";
import { queryChatCard, settledCard } from "../test/cards";
import { restoreRealTimers } from "../test/timers";
import { agentWith, createAgentSource, deferred } from "../test/agents";
import { coordinatorProblem, unable } from "./AgentLine";
import { friends, friendsSource, largeProject, missionId } from "../test/missions";
import { showMore } from "../test/project-threads";
import { ThreadSign } from "./ThreadSign";

vi.mock("./ThreadSign", { spy: true });

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const title = "First release for friends";
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const view = () => currentView(getHistory());
const windows = "Permission for the thread Windows installer";
const look = "The coordinator asks";

async function open(options: Parameters<typeof renderApp>[0] = {}) {
  const source = friendsSource();
  const app = renderApp({ source, ...options });
  await app.user.click(sidebar().getByRole("button", { name: title }));
  return { ...app, source };
}
async function openRules(user: Awaited<ReturnType<typeof open>>["user"]) {
  await user.click(await screen.findByRole("button", { name: "Open a tab" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rules" }));
}
const tab = async ({ user }: Awaited<ReturnType<typeof open>>, name: RegExp) =>
  user.click(await screen.findByRole("tab", { name }));

test("a pending approval behind Settings lets Escape return to the project", async () => {
  const { user } = await open();
  await screen.findByRole("button", { name: "Allow" });
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  await user.keyboard("{Escape}");
  expect(view().kind).toBe("mission");
  expect(button("Allow")).toBeTruthy();
});

test("Settings ends Undo when the coordinator chat releases later messages", async () => {
  const { getConnection, subscribeConnection, send, disconnect, reconnect } = createAgentSource({
    sessions: [],
  });
  const { user } = await open({
    source: { ...friendsSource(), getConnection, subscribeConnection, send },
  });
  const field = await screen.findByRole("textbox", { name: "Message" });
  act(() => disconnect());
  await user.type(field, "One{Enter}Two{Enter}");
  const list = screen.getByRole("list", { name: "Messages that are not sent" });
  await user.click(within(list).getAllByRole("button", { name: "Remove" })[0]!);
  expect(button("Undo")).toBeTruthy();
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  await act(async () => reconnect());
  await user.keyboard("{Escape}");
  expect(view().kind).toBe("mission");
  expect(send.mock.calls.map((call) => call[1])).toEqual(["Two"]);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("unfinished rules survive a visit to Settings", async () => {
  const app = await open();
  const { user } = app;
  await openRules(app.user);
  await user.click(button("Change Rules"));
  const field = () => screen.getByRole("textbox", { name: "Rules" });
  await user.clear(field());
  await user.paste("Ask first.");
  await user.keyboard("{Control>},{/Control}");
  expect(screen.queryByRole("textbox", { name: "Rules" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(field()).toHaveProperty("value", "Ask first.");
});

test("the sessions of a project are only inside it, and it says when it needs the person", async () => {
  const { user } = renderApp({ source: friendsSource() });
  const entry = sidebar().getByRole("button", { name: title });
  expect(entry.getAttribute("aria-description")).toBe("2 for you");
  expect(screen.getByText("Tidy the settings page")).toBeTruthy();
  for (const hidden of ["Pairing a phone", "Windows installer", "Laptop between two networks"])
    expect(screen.queryByText(hidden)).toBeNull();
  await user.click(entry);
  expect(view()).toEqual({ kind: "mission", machine: "local", id: missionId });
  expect(await screen.findByText("14 of 19 done")).toBeTruthy();
  const pane = within(screen.getByRole("complementary", { name: "Project pane" }));
  expect(await pane.findByText("Laptop between two networks")).toBeTruthy();
});

test("a large project shows its open parts, and a line of one session leaves the chat alone", async () => {
  const { sample, mission } = largeProject({ chat: 150, otherSessions: 40 });
  const source = createMockSource(sample, { missions: [mission] });
  const { user } = renderApp({ source });
  await user.click(sidebar().getByRole("button", { name: /A garden for the whole street/ }));
  expect(await screen.findByText("170 of 200 done")).toBeTruthy();
  const pane = within(screen.getByRole("complementary", { name: "Project pane" }));
  const rowsOf = async (state: string, name: string) =>
    within(await pane.findByRole("region", { name })).getAllByText(
      new RegExp(`^Bed \\d+, ${state}$`),
    );
  await screen.findByRole("button", { name: "Show more · 11" });
  for (const name of ["Working", "Suggested"]) await showMore(user, name);
  expect(await rowsOf("working", "Working")).toHaveLength(16);
  expect(await rowsOf("next", "Suggested")).toHaveLength(10);
  const last = await screen.findByText("Bed 30 is ready.");

  const touched = new Set<string | null>();
  const observer = new MutationObserver((changes) => {
    for (const { target } of changes) {
      const element = target instanceof Element ? target : target.parentElement;
      const message = element?.closest("[data-seq]");
      if (message) touched.add(message.getAttribute("data-seq"));
    }
  });
  onTestFinished(() => observer.disconnect());
  observer.observe(screen.getByRole("region", { name: "Conversation" }), {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  const working = sample.sessions.find(({ id }) => id === "working1")!;
  await act(async () =>
    source.put({ sessions: [{ ...working, line: { kind: "step", text: "Runs the tests" } }] }),
  );
  await act(async () => {});
  expect([...touched]).toEqual([]);

  last.closest("[data-seq]")!.setAttribute("data-checked", "");
  await act(async () => {});
  expect([...touched]).toEqual(["150"]);
});

test("a folded coordinator chat can read forward from an old search result", async () => {
  const source = friendsSource({}, Date.now() - 86400000);
  const hit = source.write("chat", {
    kind: "user",
    id: "old",
    time: Date.now() - 86400000,
    text: "Old result",
  });
  for (let i = 0; i < 150; i++)
    source.write("chat", { kind: "user", id: "q" + i, time: Date.now(), text: "Question " + i });
  await open({ source });
  await screen.findByText("Question 149");
  act(() => openSessionAt(source, session("chat"), hit.seq));
  await screen.findByText("Old result");
  expect(screen.queryByText("Question 0")).toBeNull();
  const region = screen.getByRole("region", { name: "Conversation" });
  region.scrollTop = 0;
  fireEvent.scroll(region);
  await screen.findByText("Question 0");
  region.scrollTop = 0;
  fireEvent.scroll(region);
  await screen.findByText("Question 149");
  expect(screen.queryByText("Old result")).toBeTruthy();
});

test("the chat holds what was said, and folds reports and the days before", async () => {
  const { user } = await open();
  expect(await screen.findByText(/^Joining works now/)).toBeTruthy();
  expect(screen.queryByText("Start with the hub.")).toBeNull();
  await user.click(button("Yesterday and before · 4 messages"));
  expect(await screen.findByText("Start with the hub.")).toBeTruthy();
  expect(screen.queryByText(/200 computers joined/)).toBeNull();
  await user.click(button("2 threads"));
  expect(await screen.findByText(/200 computers joined/)).toBeTruthy();
});

test("a chat that goes over midnight keeps the last question and its answer", async () => {
  vi.setSystemTime(new Date(2026, 2, 19, 0, 25));
  await open();
  expect(await screen.findByText(/^Joining works now/)).toBeTruthy();
  expect(screen.getByText("How far is the hub?")).toBeTruthy();
  expect(screen.getByText(/^The new pairing on the phone is ready/)).toBeTruthy();
  expect(screen.queryByText("Start with the hub.")).toBeNull();
  expect(button("Yesterday and before · 4 messages")).toBeTruthy();
});

test("Stop in the chat stops the coordinator", async () => {
  const { user, source } = await open();
  const row = source.getState()!.sessions.find(({ id }) => id === "chat")!;
  act(() =>
    source.put({ sessions: [{ ...row, state: "working", workingSince: 1 } as typeof row] }),
  );
  const stop = vi.spyOn(source, "stop");
  await user.click(await screen.findByRole("button", { name: "Stop" }));
  expect(stop.mock.calls).toEqual([["chat"]]);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
});

test("a permission of any session is answered in the chat", async () => {
  const { user, source } = await open();
  await user.click((await settledCard(windows)).getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(source.getState()?.sessions.find(({ id }) => id === "windows")?.state).not.toBe(
      "needs-you",
    ),
  );
});

test("a child of the coordinator can be answered in the chat", async () => {
  const { mission, sample } = friends();
  const membership = { id: missionId };
  const question = questionRequest();
  const child = needing(
    "child",
    "question",
    Date.now(),
    { parent: "chat", mission: membership },
    question,
  );
  const source = createMockSource(
    {
      projects: sample.projects,
      sessions: [session("chat", { mission: membership }), child],
      timelines: { child: [openItem(question)] },
    },
    { missions: [{ ...mission, asks: [], needsYou: 1 }] },
  );
  const { user } = await open({ source });
  await screen.findByText("Which part first?");
  const card = await settledCard("Question from Session child");
  await user.click(card.getByRole("radio", { name: /Ports/ }));
  await user.click(card.getByRole("checkbox", { name: /Tests/ }));
  await user.click(card.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(source.getState()?.sessions.find(({ id }) => id === "child")?.state).not.toBe(
      "needs-you",
    ),
  );
  expect(await card.findByText("2 questions answered")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Send" })).toBeNull();
});

test("finished work opens in the review that its session has", async () => {
  const { mission } = friends();
  mission.asks![0]!.blocks = true;
  const source = friendsSource({ missions: [mission] });
  const { user } = await open({ source });
  const call = vi.spyOn(source.missions!, "call");
  const card = await settledCard(look);
  const before = (await source.fetchTimeline("pairing")).items.length;
  expect(card.getByText("Before and after")).toBeTruthy();
  await user.click(card.getByRole("button", { name: "Look" }));
  const review = within(await screen.findByRole("dialog", { name: "Pairing a phone" }));
  await user.click(review.getByRole("button", { name: "Take it" }));
  await waitFor(() => expect(screen.queryByText(/^Look at/)).toBeNull());
  expect(call).toHaveBeenCalledWith(
    "missions.answer",
    expect.objectContaining({ text: "Looks good" }),
  );
  // The agent may have begun its answer already, so look at the first new item, not the last.
  expect((await source.fetchTimeline("pairing")).items[before]).toMatchObject({ kind: "user" });
});

test("a result can be waved through, and then nothing asks for it any more", async () => {
  const { user } = await open();
  await user.click((await settledCard(look)).getByRole("button", { name: "Looks good" }));
  await waitFor(() => expect(screen.queryByText(/^Look at/)).toBeNull());
  expect(queryChatCard(look)).toBeNull();
});

test("a thread opens as a page, and Back leads to the project", async () => {
  const { user } = await open();
  await user.click(await screen.findByRole("button", { name: /^Laptop between two networks/ }));
  await user.click(await screen.findByRole("button", { name: "Open as a page" }));
  expect(view()).toEqual({ kind: "session", id: "laptop" });
  expect(sidebar().getByRole("button", { name: title }).getAttribute("aria-current")).toBe("page");
  await user.click(button("Go back"));
  expect(view()).toEqual({
    kind: "mission",
    machine: "local",
    id: missionId,
    thread: "laptop".padEnd(22, "_"),
  });
});

describe("the name of the project above the session of a thread", () => {
  async function openWithMark(width: number) {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => focus.mockRestore());
    const source = friendsSource();
    const { user } = renderApp({ source, width });
    const setMark = () =>
      act(async () => {
        await source.markUnread("chat");
      });
    await setMark();
    act(() => showView({ kind: "session", id: "invite" }));
    const marked = vi.spyOn(source, "markRead");
    await user.click(await screen.findByRole("button", { name: `Project: ${title}` }));
    expect(view()).toMatchObject({ kind: "mission", thread: "invite".padEnd(22, "_") });
    const isMarked = () => source.getState()!.sessions.find(({ id }) => id === "chat")!.unread;
    return { user, setMark, isMarked, marked: () => marked.mock.calls.map(([id]) => id) };
  }

  test("takes away the mark of the chat, and another thread there does not", async () => {
    const { setMark, isMarked, marked } = await openWithMark(1280);
    expect(isMarked()).toBe(false);
    expect(marked()).toEqual(["chat"]);
    await setMark();
    act(() => openThread("local", missionId, "laptop".padEnd(22, "_")));
    expect(isMarked()).toBe(true);
  });

  test("keeps the mark in a narrow window until the thread does not cover the chat", async () => {
    const { user, isMarked, marked } = await openWithMark(600);
    expect(isMarked()).toBe(true);
    await user.click(await screen.findByRole("button", { name: "Show the chat" }));
    await waitFor(() => expect(isMarked()).toBe(false));
    expect(marked()).toEqual(["chat"]);
  });
});

test("a decision that the person sees differently begins a message to the coordinator", async () => {
  const app = await open();
  await tab(app, /^Decisions, 1 new/);
  const differing = within(
    await screen.findByRole("region", { name: "You may see these differently" }),
  );
  expect(differing.getByText("A code to join works for one hour")).toBeTruthy();
  expect(screen.queryByText("The button says “Join”")).toBeNull();
  await app.user.click(button("2 small decisions"));
  expect(screen.getByText("The button says “Join”")).toBeTruthy();
  await app.user.click(differing.getByRole("button", { name: "Change" }));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
    "About your decision “A code to join works for one hour”: ",
  );
  await app.user.click(differing.getByRole("button", { name: "Keep" }));
  expect(await screen.findByRole("button", { name: "3 small decisions" })).toBeTruthy();
});

test("the sample rejects a memory write based on an old timestamp", async () => {
  const store = friendsSource().missions!;
  const file = { id: missionId, name: "index.md" };
  const { updatedAt } = await store.call("missions.readFile", file);
  const edit = { ...file, ifUpdatedAt: updatedAt, text: "One" };
  await store.call("missions.writeFile", edit);
  await expect(store.call("missions.writeFile", { ...edit, text: "Two" })).rejects.toMatchObject({
    code: "conflict",
  });
});

test("another memory save waits for the timestamp of the first", async () => {
  const app = await open();
  await openRules(app.user);
  await app.user.click(await screen.findByRole("button", { name: "Change Memory" }));
  const field = screen.getByRole("textbox", { name: "Memory" });
  const store = app.source.missions!;
  const read = { id: missionId, name: "index.md" };
  const { updatedAt } = await store.call("missions.readFile", read);
  const refresh = deferred<{ name: string; text: string; updatedAt: number }>();
  const call = store.call;
  const sent = vi
    .spyOn(store, "call")
    .mockImplementationOnce(call)
    .mockReturnValueOnce(refresh.promise);
  fireEvent.change(field, { target: { value: "One" } });
  await act(async () => {
    fireEvent.click(button("Save"));
    fireEvent.change(field, { target: { value: "One more" } });
  });
  expect(sent).toHaveBeenCalledWith("missions.readFile", read);
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  const saved = await call("missions.readFile", read);
  expect(saved.updatedAt).not.toBe(updatedAt);
  await act(async () => refresh.resolve(saved));
  await app.user.click(button("Save"));
  expect(sent).toHaveBeenCalledWith("missions.writeFile", {
    ...read,
    text: "One more",
    ifUpdatedAt: saved.updatedAt,
  });
});

test.each(["Rules", "Memory"])("saving %s keeps later typing", async (name) => {
  const app = await open();
  const { user, source } = app;
  await openRules(app.user);
  await user.click(await screen.findByRole("button", { name: `Change ${name}` }));
  const field = screen.getByRole("textbox", { name });
  fireEvent.change(field, { target: { value: "One" } });
  await act(async () => {
    fireEvent.click(button("Save"));
    fireEvent.change(field, { target: { value: "One more" } });
  });
  expect(screen.getByDisplayValue("One more")).toBeTruthy();
  await user.click(button("Save"));
  const store = source.missions!;
  if (name === "Rules")
    expect((await store.call("missions.get", { id: missionId })).mission.rules).toBe("One more");
  else
    expect((await store.call("missions.readFile", { id: missionId, name: "index.md" })).text).toBe(
      "One more",
    );
});

test("a failed memory read keeps the server’s reason and explains how to retry", async () => {
  const { mission } = friends();
  const source = friendsSource({ missions: [mission] });
  const app = await open({ source });
  await screen.findByText("14 of 19 done");
  delete mission.files!["index.md"];
  await openRules(app.user);
  expect(
    await screen.findByText(
      "Could not open this project’s memory file. Close and reopen the project to try again. No such project",
    ),
  ).toBeTruthy();
});

test("the rules and the memory can be read and changed", async () => {
  const app = await open();
  const { user, source } = app;
  await openRules(app.user);
  expect(await screen.findByText("Ask before a release.")).toBeTruthy();
  expect(await screen.findByText("The hub is the first thing to finish.")).toBeTruthy();
  await user.click(button("Change Rules"));
  const field = screen.getByRole("textbox", { name: "Rules" });
  await user.clear(field);
  await user.type(field, "Ask before everything.");
  await user.click(button("Save"));
  expect(await screen.findByText("Ask before everything.")).toBeTruthy();
  const { mission } = await source.missions!.call("missions.get", { id: missionId });
  expect(mission.rules).toBe("Ask before everything.");
});

test("an archived project opens with read-only rules and memory", async () => {
  const source = friendsSource();
  await source.missions!.call("missions.archive", { id: missionId, archived: true });
  const { user } = renderApp({ source });
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(button(title));
  await openRules(user);
  expect(await screen.findByText("The hub is the first thing to finish.")).toBeTruthy();
  expect(button("Change Rules").hasAttribute("disabled")).toBe(true);
  expect(button("Change Memory").hasAttribute("disabled")).toBe(true);
  await user.click(button("signing"));
  expect(await screen.findByText("The test certificate lasts until March.")).toBeTruthy();
  expect(button("Change signing").hasAttribute("disabled")).toBe(true);
});

test("a project is archived after a question, stays open and comes back without one", async () => {
  const { user } = await open();
  await user.click(await screen.findByRole("button", { name: "Project menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive the project" }));
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  await waitFor(() => expect(sidebar().queryByRole("button", { name: title })).toBeNull());
  expect(await screen.findByText("This project is archived.")).toBeTruthy();
  await user.click(button("Bring back"));
  await waitFor(() => expect(sidebar().getByRole("button", { name: title })).toBeTruthy());
});

test("on a narrow window the pane is behind a button that counts what needs the person", async () => {
  const { user } = await open({ width: 600 });
  await user.click(await screen.findByRole("button", { name: "Project pane, 2 for you" }));
  expect(await screen.findByText("14 of 19 done")).toBeTruthy();
  await user.click(button("Show the chat"));
  expect(screen.getByText(/^Joining works now/)).toBeTruthy();
});

test("a reply behind the project pane stays unread until the chat is shown", async () => {
  const { user, source } = await open({ width: 600 });
  await user.click(await screen.findByRole("button", { name: "Project pane, 2 for you" }));
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => focus.mockRestore());
  const seen = vi.spyOn(source, "markSeen");
  const chat = source.getState()!.sessions.find((entry) => entry.id === "chat")!;
  act(() => source.put({ sessions: [{ ...chat, unread: true }] }));
  expect(seen).not.toHaveBeenCalled();
  await user.click(button("Show the chat"));
  expect(seen).toHaveBeenCalledWith("chat");
});

test("coordination needs project tools and compatible permissions, regardless of the agent's name", () => {
  const agent = {
    ...agentWith("example", {}),
    name: "Example",
    tools: true,
    modes: [{ mode: "accept-edits", enforcedBy: "agent" }] as const,
  };
  expect(coordinatorProblem(agent, undefined, "ask")).toContain("Choose a permission level");
  expect(coordinatorProblem(agent, "ask", "full-access")).toContain("Choose a permission level");
  expect(coordinatorProblem(agent, "accept-edits", "ask")).toBeUndefined();
  const worker = { ...agent, tools: false };
  expect(coordinatorProblem(worker, undefined, null)).toContain("manage parts and start sessions");
  expect(unable(worker, false)).toBeUndefined();
});

test.each(["grok", "copilot"])(
  "%s explains when the coordinator gets project tools",
  async (id) => {
    const source = createMockSource(
      { projects: [project("p1")], sessions: [] },
      { agents: [{ ...agentWith(id, {}), tools: true }] },
    );
    const { user } = renderApp({ source });
    await user.click(sidebar().getByRole("button", { name: "Projects" }));
    await user.click(await screen.findByRole("button", { name: "New project" }));
    await user.click(await screen.findByRole("button", { name: "Models, limits and rules" }));
    expect(
      await screen.findByText(
        "Project tools are available once the agent confirms its permissions.",
      ),
    ).toBeTruthy();
  },
);

test("a new project cannot use the only folder when it belongs to a private session", async () => {
  const source = createMockSource({
    projects: [{ ...project("p1"), withoutFolder: true }],
    sessions: [session("mine")],
  });
  const { user } = renderApp({ source });
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  const dialog = within(await screen.findByRole("dialog", { name: "New project" }));
  await user.click(dialog.getByRole("button", { name: "Add context" }));
  await user.click(await screen.findByRole("menuitem", { name: /^Folder/ }));
  await user.click(await screen.findByRole("button", { name: "Choose" }));
  const list = within(await screen.findByRole("dialog", { name: "Add a folder" }));
  expect(list.getAllByRole("button").map((row) => row.textContent)).toEqual([
    "Find, make or clone another folder…",
  ]);
});

test("a new project survives a visit to Settings", async () => {
  const { user } = renderApp({ source: friendsSource() });
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Kite");
  await user.type(screen.getByRole("textbox", { name: "Goal" }), "Fly");
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("dialog", { name: "Command palette" });
  await user.keyboard("{Escape}");
  await user.keyboard("{Escape}");
  await screen.findByRole("dialog", { name: "New project" });
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", "Kite");
  expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty("value", "Fly");
});

test("a new project survives losing the connection before the first project starts", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  const form = () => within(screen.getByRole("dialog", { name: "New project" }));
  await user.type(form().getByRole("textbox", { name: "Name" }), "Kite school");
  await user.type(form().getByRole("textbox", { name: "Goal" }), "Book a lesson.");
  await user.click(form().getByRole("button", { name: "Models, limits and rules" }));
  const rules = form().getByRole("textbox", { name: "Rules" });
  await user.clear(rules);
  await user.type(rules, "Ask first.");
  act(() =>
    source.missions!.sync({
      source: "server",
      state: { state: "connecting", machine: "local", socket: "demo" },
      machine: null,
      live: false,
      tooOld: false,
    }),
  );
  const call = vi.spyOn(source.missions!, "call");
  await user.click(form().getByRole("button", { name: "Create project" }));
  expect(form().getByRole("alert").textContent).toMatch(/not connected/);
  expect(call).not.toHaveBeenCalled();
  act(() => source.missions!.sync({ source: "sample" }));
  expect(form().queryByRole("alert")).toBeNull();
  expect(form().getByDisplayValue("Ask first.")).toBeTruthy();
  expect(form().getByDisplayValue("Kite school")).toBeTruthy();
  expect(form().getByDisplayValue("Book a lesson.")).toBeTruthy();
});

test("the coordinator's own session shows as its project", async () => {
  const { source } = await open();
  act(() => showView({ kind: "session", id: "mine" }));
  act(() => showSession(source, "chat"));
  expect(view()).toEqual({ kind: "mission", machine: "local", id: missionId });
});

test("send and go to next opens an unread session from the coordinator chat", async () => {
  const { user, source } = await open();
  act(() => source.put({ sessions: [session("mine", { state: "done", unread: true })] }));
  await user.type(await screen.findByRole("textbox", { name: "Message" }), "Continue");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() => expect(view()).toEqual({ kind: "session", id: "mine" }));
});

test.each(["Ask about this", "Ask in side chat"])(
  "mission proof quotes open the part for %s",
  async (action) => {
    resetReviews();
    const note = reviewOf("pairing", "card").mark({ x: 0.5, y: 0.5, frame: "", picture: "after" })!;
    note.words.update({ text: "Bigger digits" });
    const { user } = await open();
    await user.click(await screen.findByRole("button", { name: "Look" }));
    const dialog = await screen.findByRole("dialog", { name: "Pairing a phone" });
    const review = within(dialog);
    // The review takes the focus a moment after it opens, which drops marked words.
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    markWords(review.getByText("Bigger digits"));
    await user.click(review.getByRole("button", { name: action }));
    const isAsked = action === "Ask about this";
    await vi.waitFor(() =>
      expect(view()).toEqual(
        isAsked
          ? { kind: "mission", machine: "local", id: missionId, thread: "pairing".padEnd(22, "_") }
          : { kind: "session", id: "pairing" },
      ),
    );
    const target = isAsked
      ? within(await screen.findByRole("region", { name: "Thread: Pairing a phone" }))
      : within(await screen.findByRole("region", { name: "Side chat" }));
    expect(
      await target.findByRole("group", { name: "Words from note 1 on “Pairing a phone”" }),
    ).toBeTruthy();
    await vi.waitFor(() =>
      expect(
        document.activeElement ===
          target.getByLabelText(isAsked ? "Reply in the thread" : "Ask a quick question"),
      ).toBe(true),
    );
  },
);

test("Create project prevents edits until the project is saved", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  await user.type(await screen.findByRole("textbox", { name: "Name" }), "Kite school");
  const goal = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Goal" });
  await user.clear(goal);
  await user.type(goal, "Book a lesson");
  vi.spyOn(source.missions!, "call").mockReturnValueOnce(new Promise(() => {}));
  await user.click(button("Create project"));
  expect(button("Creating…").ariaDisabled).toBe("true");
  await user.type(goal, " later");
  expect(goal.value).toBe("Book a lesson");
});

test("a stale edit of the rules stays open and shows a conflict", async () => {
  const { user, source } = await open();
  await openRules(user);
  await user.click(await screen.findByRole("button", { name: "Change Rules" }));
  const field = await screen.findByRole("textbox", { name: "Rules" });
  await act(async () => {
    await source.missions!.call("missions.update", { id: missionId, rules: "Phone" });
  });
  await user.clear(field);
  await user.type(field, "Desktop");
  await user.click(button("Save"));
  expect((await source.missions!.call("missions.get", { id: missionId })).mission.rules).toBe(
    "Phone",
  );
  expect(await screen.findByText(/changed elsewhere/)).toBeTruthy();
  expect(screen.getByDisplayValue("Desktop")).toBeTruthy();
});

test.each([true, false])("approval answers only blocking work, blocks %s", async (blocks) => {
  const { mission } = friends();
  const ask = mission.asks![0]!;
  ask.blocks = blocks;
  const source = friendsSource({ missions: [mission] });
  const call = vi.spyOn(source.missions!, "call");
  const { user } = await open({ source });
  await user.click((await settledCard(look)).getByRole("button", { name: "Looks good" }));
  expect(call).toHaveBeenCalledWith("missions.answer", {
    id: missionId,
    ask: ask.id,
    ...(blocks && { text: "Looks good" }),
  });
});

test.each(["Rules", "Memory"])("the %s stays locked until save finishes", async (name) => {
  const { user, source } = await open();
  await openRules(user);
  await user.click(await screen.findByRole("button", { name: "Change " + name }));
  const field = await screen.findByRole("textbox", { name });
  await user.type(field, " More");
  vi.spyOn(source.missions!, "call").mockReturnValueOnce(new Promise(() => {}));
  await user.click(button("Save"));
  expect(field.matches(":disabled")).toBe(true);
});

const group = (name: string) => screen.queryByRole("region", { name });
const heading = (name: RegExp) => screen.getByRole("button", { name });
const rowsIn = (name: string) =>
  [...(group(name)?.querySelectorAll("[data-thread]") ?? [])].map(
    (row) => row.getAttribute("aria-label")!.split(",")[0],
  );
const laptop = "Laptop between two networks";
const laptopRow = () => {
  const rows = screen.getAllByRole("button", { name: new RegExp(`^${laptop}, `) });
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const change = (source: ReturnType<typeof friendsSource>, ...sessions: Session[]) =>
  act(() => source.put({ sessions }));
const inLaptop = (source: ReturnType<typeof friendsSource>) => {
  const {
    state: _,
    request: _asked,
    ...fields
  } = source.getState()!.sessions.find(({ id }) => id === "laptop")!;
  return fields;
};

test("a thread moves to its group as its session ends, asks, is answered and is archived", async () => {
  const { user, source } = await open();
  await screen.findByRole("button", { name: /^Working · 1/ });
  expect(rowsIn("Working")).toEqual([laptop]);
  expect(rowsIn("Waiting on you")).toEqual(["Windows installer"]);
  expect(rowsIn("Suggested")).toHaveLength(2);
  expect(screen.getByRole("tab", { name: "Threads, 2 for you" })).toBeTruthy();

  change(source, session("laptop", { ...inLaptop(source), state: "done" }));
  expect(group("Working")).toBeNull();
  expect(rowsIn("Idle")).toContain(laptop);

  const asked = approvalRequest("network");
  act(() => {
    source.write("laptop", openItem(asked));
    source.put({ sessions: [needing("laptop", "approval", 1, inLaptop(source), asked)] });
  });
  expect(rowsIn("Waiting on you")).toHaveLength(2);

  const card = await settledCard(`Permission for the thread ${laptop}`);
  await user.click(card.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(rowsIn("Waiting on you")).toEqual(["Windows installer"]));

  change(source, session("laptop", { ...inLaptop(source), archivedAt: Date.now() }));
  expect(rowsIn("Archived")).toEqual([]);
  await user.click(heading(/^Archived · 1/));
  expect(rowsIn("Archived")).toEqual([laptop]);
});

async function chooseIn(
  user: Awaited<ReturnType<typeof open>>["user"],
  menu: RegExp,
  role: "menuitemradio" | "menuitemcheckbox",
  name: string,
) {
  const entry = await screen.findByRole("menuitem", { name: menu });
  act(() => entry.focus());
  await user.keyboard("{Enter}");
  const choice = await screen.findByRole(role, { name });
  act(() => choice.focus());
  await user.keyboard("{Enter}");
}

test("what is folded and how the threads are shown stays after another page, and can be reset", async () => {
  const app = await open();
  const { user } = app;
  const resolved = await screen.findByRole("button", { name: /^Resolved · 14/ });
  expect(resolved.getAttribute("aria-expanded")).toBe("false");
  expect(rowsIn("Resolved")).toEqual([]);
  await user.click(resolved);
  await user.click(heading(/^Working · 1/));
  await user.click(button("View of the threads"));
  const reset = await screen.findByRole("menuitem", { name: "Reset to defaults" });
  expect(reset.getAttribute("aria-disabled")).toBe("true");
  await chooseIn(user, /^Group by.*State/, "menuitemradio", "None");
  await user.keyboard("{Escape}{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(rowsIn("Threads")).toHaveLength(3);
  expect(within(group("Threads")!).getByText("Needs you")).toBeTruthy();

  await user.click(screen.getByText("Tidy the settings page"));
  expect(view().kind).toBe("session");
  await user.click(sidebar().getByRole("button", { name: title }));
  expect(await screen.findByRole("region", { name: "Threads" })).toBeTruthy();
  expect(rowsIn("Resolved")).toHaveLength(5);

  await user.click(button("View of the threads"));
  await user.click(await screen.findByRole("menuitem", { name: "Reset to defaults" }));
  expect(await screen.findByRole("button", { name: /^Working · 1/ })).toBeTruthy();
  expect(rowsIn("Working")).toEqual([]);
});

test("the threads can be sorted by name, which stays after a restart and can be reset", async () => {
  const { user, source, unmount } = await open();
  await user.click(await screen.findByRole("button", { name: /^Resolved · 14/ }));
  const first = "Join the hub with a code";
  expect(rowsIn("Resolved")[0]).toBe(first);
  await user.click(button("View of the threads"));
  await chooseIn(user, /^Sort by.*Date created/, "menuitemradio", "Name");
  await user.keyboard("{Escape}{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(rowsIn("Resolved")).toEqual([
    "Find a session",
    "First start without an account",
    "Icons of the installers",
    "Installer for Linux",
    "Installer for macOS",
  ]);
  expect(rowsIn("Suggested")).toEqual([
    "First-run guide on the phone",
    "Try it on a clean computer",
  ]);
  change(source, session("laptop", { ...inLaptop(source), state: "done" }));
  expect(rowsIn("Idle")).toEqual(["Invite a friend by link", laptop]);
  await act(() => source.rename("laptop", "Between two networks", laptop));
  await waitFor(() =>
    expect(rowsIn("Idle")).toEqual(["Between two networks", "Invite a friend by link"]),
  );

  unmount();
  const again = await open();
  await again.user.click(await screen.findByRole("button", { name: "View of the threads" }));
  expect(await screen.findByRole("menuitem", { name: /^Sort by.*Name/ })).toBeTruthy();
  await again.user.click(screen.getByRole("menuitem", { name: "Reset to defaults" }));
  await again.user.click(button("View of the threads"));
  expect(await screen.findByRole("menuitem", { name: /^Sort by.*Date created/ })).toBeTruthy();
});

test("the view leaves out the resolved threads when they are switched off", async () => {
  const { user } = await open();
  await user.click(await screen.findByRole("button", { name: "View of the threads" }));
  await chooseIn(user, /^Show.*Resolved, Archived/, "menuitemcheckbox", "Resolved");
  expect(group("Resolved")).toBeNull();
  expect(screen.getByRole("menuitem", { name: /^Show.*Archived/ })).toBeTruthy();
});

test("a stored view that cannot be read counts as the default", async () => {
  localStorage.setItem(
    "whaleshark.project-threads",
    JSON.stringify({ view: { group: 7, sort: "active", archived: "no" }, open: { idle: false } }),
  );
  const { user } = await open();
  expect((await screen.findByRole("button", { name: /^Idle/ })).getAttribute("aria-expanded")).toBe(
    "true",
  );
  await user.click(button("View of the threads"));
  expect(await screen.findByRole("menuitem", { name: /^Group by.*State/ })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /^Sort by.*Last activity/ })).toBeTruthy();
});

test("a search opens the folded groups for as long as there is text", async () => {
  const { user } = await open();
  const field = await screen.findByRole("searchbox", { name: "Search threads" });
  await user.type(field, "INSTALL");
  await waitFor(() => expect(rowsIn("Resolved")).toHaveLength(3));
  expect(rowsIn("Waiting on you")).toEqual(["Windows installer"]);
  expect(group("Working")).toBeNull();
  await user.type(field, "x");
  expect(await screen.findByText("No thread has that name.")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(field).toHaveProperty("value", "");
  await waitFor(() => expect(group("Working")).toBeTruthy());
  expect(rowsIn("Resolved")).toEqual([]);
  expect(view().kind).toBe("mission");
});

const focusedRow = () => document.activeElement?.getAttribute("aria-label")?.split(",")[0];

test("the arrow keys go through the rows, which are one stop of Tab", async () => {
  const { user } = await open();
  await user.click(await screen.findByRole("searchbox", { name: "Search threads" }));
  await user.keyboard("{ArrowDown}");
  expect(focusedRow()).toBe("Windows installer");
  await user.keyboard("{ArrowUp}");
  expect(focusedRow()).toBe("Windows installer");
  await user.keyboard("{ArrowDown}");
  expect(focusedRow()).toBe(laptop);
  await user.keyboard("{End}");
  expect(focusedRow()).toBe("Try it on a clean computer");
  await user.keyboard("{Home}{ArrowDown}");
  expect(document.querySelectorAll('[data-thread][tabindex="0"]')).toHaveLength(1);
  expect(laptopRow().tabIndex).toBe(0);
  await user.keyboard("{Enter}");
  expect(view()).toMatchObject({ id: missionId, thread: "laptop".padEnd(22, "_") });
  await user.click(button("Go back"));
  expect(view()).toEqual({ kind: "mission", machine: "local", id: missionId });
  expect(await screen.findByRole("tab", { name: "Threads, 2 for you" })).toBeTruthy();
});

test("a suggested thread has nothing to open", async () => {
  await open();
  const row = await screen.findByRole("group", { name: "First-run guide on the phone, Suggested" });
  expect(within(row).queryByRole("button")).toBeNull();
  expect(screen.queryByRole("button", { name: /^First-run guide/ })).toBeNull();
});

test("a row keeps the focus in its new group, and gives it to the heading of a folded one", async () => {
  const { user, source } = await open();
  await user.click(await screen.findByRole("button", { name: /^Idle/ }));
  act(() => laptopRow().focus());
  change(source, needing("laptop", "approval", 1, inLaptop(source)));
  expect(rowsIn("Waiting on you")).toContain(laptop);
  expect(document.activeElement).toBe(laptopRow());
  change(source, session("laptop", { ...inLaptop(source), state: "done" }));
  expect(document.activeElement).toBe(heading(/^Idle/));
});

test("a thread that moves without the focus leaves it where it is", async () => {
  const { user, source } = await open();
  act(() => laptopRow().focus());
  const field = screen.getByRole("searchbox", { name: "Search threads" });
  await user.click(field);
  change(source, session("laptop", { ...inLaptop(source), state: "done" }));
  expect(document.activeElement).toBe(field);
});

test("a new line of one session draws one of 200 rows again", async () => {
  const { mission, sample } = friends();
  const many = Array.from({ length: 200 }, (_, index) => {
    const id = `t${index}`.padEnd(22, "_");
    return {
      part: { ...mission.parts![0]!, id, title: `Thread ${index}`, state: "working", session: id },
      session: session(id, { state: "working", mission: { id: missionId, part: id } }),
    };
  });
  const source = createMockSource(
    { ...sample, sessions: [sample.sessions[0]!, ...many.map((one) => one.session)] },
    { missions: [{ ...mission, asks: [], needsYou: 0, parts: many.map((one) => one.part) }] },
  );
  const { user } = await open({ source });
  await waitFor(() => expect(rowsIn("Working")).toHaveLength(5));
  await showMore(user, "Working");
  expect(rowsIn("Working")).toHaveLength(200);
  const signs = vi.mocked(ThreadSign);
  signs.mockClear();
  const line = { kind: "step", text: "Reading the shop" } as const;
  act(() => source.put({ sessions: [{ ...many[7]!.session, line }] }));
  expect(screen.getByText("Reading the shop")).toBeTruthy();
  expect(signs).toHaveBeenCalledTimes(1);
});

test("the chat has a line for each thread that was started and written to", async () => {
  const { sample, mission } = friends();
  const { chat } = sample.timelines;
  const thread = { id: "hidden".padEnd(22, "_"), session: null, title: "One\u202eTwo" };
  const odd = {
    id: "odd",
    kind: "threads",
    act: "put-aside",
    threads: [thread],
    time: Date.now(),
  } satisfies ItemDraft;
  const timelines = { ...sample.timelines, chat: [...chat, odd] };
  await open({ source: createMockSource({ ...sample, timelines }, { missions: [mission] }) });
  await screen.findByRole("button", { name: /^Started the thread Invite a friend by link, / });
  expect(button("Wrote to the thread Laptop between two networks, Working")).toBeTruthy();
  const mark = document.querySelector("[data-hidden-character='U+202E']");
  expect(mark?.parentElement?.textContent).toBe("One\u202eTwo");
});

test("a project without threads says where they will be", async () => {
  const { mission } = friends();
  const source = friendsSource({ missions: [{ ...mission, parts: [], asks: [], needsYou: 0 }] });
  await open({ source });
  expect(await screen.findByText(/^Work runs in threads beside the chat/)).toBeTruthy();
  expect(screen.queryByText("No threads yet")).toBeNull();
  expect(screen.queryByRole("searchbox", { name: "Search threads" })).toBeNull();
});

const noticeRow = () => screen.findByRole("menuitem", { name: /^Notifications/ });
const levels = () => screen.findAllByRole("menuitemradio");
const chosen = async () =>
  (await levels())
    .filter((level) => level.getAttribute("aria-checked") === "true")
    .map((level) => level.getAttribute("aria-label"));

/** The menu of the project, whose server sends this level. */
async function noticeMenu(notify?: string) {
  const { mission } = friends();
  const source = friendsSource({
    missions: [{ ...mission, mission: { ...mission.mission, notify } }],
  });
  const { user } = await open({ source });
  await user.click(await screen.findByRole("button", { name: "Project menu" }));
  return { user, source, call: vi.spyOn(source.missions!, "call") };
}

test("the level of notices is chosen with the keys and saved alone", async () => {
  const { user, call } = await noticeMenu("needs-you");
  const row = await noticeRow();
  expect(row.textContent).toBe("NotificationsOnly what needs you");
  act(() => row.focus());
  await user.keyboard("{ArrowRight}");
  const shown = await levels();
  expect(shown.map((level) => level.getAttribute("aria-label"))).toEqual([
    "Everything",
    "Coordinator and what needs you",
    "Coordinator only",
    "Only what needs you",
    "Nothing",
  ]);
  const described = document.getElementById(shown[2]!.getAttribute("aria-describedby")!);
  expect(described?.textContent).toBe("Not when a thread waits for you");
  expect(await chosen()).toEqual(["Only what needs you"]);
  await waitFor(() => expect(document.activeElement).toBe(shown[0]));
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(call.mock.calls.filter(([method]) => method === "missions.update")).toEqual([
    ["missions.update", { id: missionId, notify: "coordinator" }],
  ]);
  await waitFor(async () => expect(await chosen()).toEqual(["Coordinator only"]));
  expect((await noticeRow()).textContent).toBe("NotificationsCoordinator only");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menuitemradio")).toBeNull());
});

test("another device changes the level that is shown", async () => {
  const { user, source } = await noticeMenu("all");
  await user.click(await noticeRow());
  expect(await chosen()).toEqual(["Everything"]);
  await act(async () => {
    await source.missions!.call("missions.update", { id: missionId, notify: "nothing" });
  });
  await waitFor(async () => expect(await chosen()).toEqual(["Nothing"]));
});

test("a level that could not be saved says so and keeps the old one", async () => {
  const { user, call } = await noticeMenu("all");
  call.mockRejectedValueOnce(new Error("The disk is full."));
  await chooseIn(user, /^Notifications/, "menuitemradio", "Nothing");
  expect((await screen.findByText("The disk is full.")).closest("[role=alert]")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("menuitemradio")).toBeNull());
  await user.click(button("Project menu"));
  expect((await noticeRow()).textContent).toBe("NotificationsEverything");
});

test("a level of a later server is none of the choices", async () => {
  const { user } = await noticeMenu("at-night");
  expect((await noticeRow()).textContent).toBe("Notifications");
  await user.click(await noticeRow());
  expect(await chosen()).toEqual([]);
});

test("a server that sends no level has no choice of notices", async () => {
  await noticeMenu();
  expect(await screen.findByRole("menuitem", { name: "Project settings" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: /^Notifications/ })).toBeNull();
});

test("an archived project can still be made quiet", async () => {
  const { user, call } = await noticeMenu("all");
  await user.click(await screen.findByRole("menuitem", { name: "Archive the project" }));
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  await screen.findByText("This project is archived.");
  await user.click(await screen.findByRole("button", { name: "Project menu" }));
  await screen.findByRole("menuitem", { name: "Bring back" });
  await chooseIn(user, /^Notifications/, "menuitemradio", "Nothing");
  expect(call).toHaveBeenCalledWith("missions.update", { id: missionId, notify: "nothing" });
  await waitFor(async () => expect(await chosen()).toEqual(["Nothing"]));
});

test("the level cannot be changed while the computer is away", async () => {
  const { user, source } = await noticeMenu("all");
  await user.click(await noticeRow());
  await levels();
  act(() => source.missions!.sync({ source: "server", live: false, state: {} } as never));
  for (const level of await levels()) expect(level.getAttribute("aria-disabled")).toBe("true");
  expect((await noticeRow()).getAttribute("aria-disabled")).toBe("true");
});

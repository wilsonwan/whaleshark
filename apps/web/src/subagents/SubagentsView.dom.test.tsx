import { act, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { connectedState, onLocal } from "../test/server";
import { failed, SourceProvider, type ConnectionStatus } from "../sessions";
import { SubagentsView } from "./SubagentsView";
import { setupUser, useFastClock } from "../test/fast-clock";
import { currentView, getHistory, showView } from "../history/history";
import { createMockSource, olderPageDelay, type ItemDraft } from "../sessions/mock";
import { renderApp } from "../test/app";
import { needing, project, session, T0 } from "../test/sessions";

beforeEach(useFastClock);

const run: ItemDraft = {
  kind: "subagent",
  id: "run",
  time: T0,
  name: "Reviewer",
  description: "Read the change",
  status: "running",
  progress: null,
  result: null,
  resultCut: false,
  duration: null,
  depth: null,
};
const finished: ItemDraft = { ...run, id: "old", name: "Planner", status: "done" };

const listed = () => {
  const card = screen.getByRole("complementary", { name: "Session summary" });
  const heading = within(card).queryByRole("heading", { name: "Subagents" });
  return heading
    ? within(heading.parentElement!.parentElement!)
        .getAllByRole("button")
        .map((line) => line.getAttribute("aria-label") ?? line.textContent?.trim())
    : [];
};

function start() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("a"),
      session("b", { parent: "a", state: "working", title: "Writer", lastActivity: T0 - 1 }),
      session("c", { parent: "a", title: "Tester", lastActivity: T0 }),
    ],
    timelines: { a: [run, finished] },
  });
  return { ...renderApp({ source }), source };
}

async function openMenu(user: ReturnType<typeof renderApp>["user"]) {
  await act(async () => showView({ kind: "session", id: "a" }));
  screen.getByRole("button", { name: "Session menu" }).focus();
  await user.keyboard("{Enter}");
  return screen.findByRole("menu");
}

test("the summary lists the subagents of a session, the working ones first", async () => {
  start();
  await act(async () => showView({ kind: "session", id: "c" }));
  await screen.findByRole("region", { name: "Conversation" });
  expect(listed()).toEqual([]);

  await act(async () => showView({ kind: "session", id: "a" }));
  await waitFor(() =>
    expect(listed()).toEqual([
      "Show 4 subagents",
      "Writer, Working",
      "Read the change, Running",
      "Tester, Idle",
      "1 more",
    ]),
  );
});

test("a child and an independent task each appear once while the conversation keeps each run", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a"), session("b", { parent: "a", title: "Writer", state: "working" })],
    timelines: { a: [{ ...finished, child: "b" }, run] },
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  const conversation = await screen.findByRole("region", { name: "Conversation" });
  await within(conversation).findByText("Planner");
  expect(listed()).toEqual(["Show 2 subagents", "Writer, Working", "Read the change, Running"]);
  await user.click(screen.getByRole("button", { name: "Show 2 subagents" }));
  const view = await screen.findByRole("region", { name: "Subagents" });
  await within(view).findByText("Reviewer");
  expect(within(view).getAllByRole("article")).toHaveLength(2);
});

async function startList() {
  const app = start();
  await app.user.click(
    within(await openMenu(app.user)).getByRole("menuitem", { name: "Subagents" }),
  );
  const view = await screen.findByRole("region", { name: "Subagents" });
  await within(view).findByText("Reviewer");
  return { ...app, view };
}

test("the session menu opens the list of the subagents, where one leads to its session", async () => {
  const { user, view } = await startList();
  expect(screen.getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected")).toBe("true");
  expect(
    within(view)
      .getAllByRole("article")
      .map(
        (entry) =>
          entry.getAttribute("aria-label") ?? entry.textContent?.match(/Reviewer|Planner/)?.[0],
      ),
  ).toEqual(["Writer", "Reviewer", "Tester", "Planner"]);
  expect(within(view).queryByRole("button", { name: "Stop Tester" })).toBeNull();
  expect(within(view).queryByRole("button", { name: "Stop Planner" })).toBeNull();
  await user.click(within(view).getByRole("button", { name: "Open session Tester" }));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "c" });
  expect(
    within(screen.getByRole("main", { name: "Main" })).getAllByText("Tester").length,
  ).toBeGreaterThan(0);
});

test("a subagent is stopped only after a question", async () => {
  const { user, source, view } = await startList();
  const stop = vi.spyOn(source, "stop");
  const stopSubagent = vi.spyOn(source, "stopSubagent");
  await user.click(within(view).getByRole("button", { name: "Stop Writer" }));
  let dialog = await screen.findByRole("dialog", { name: "Stop this subagent?" });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(stop).not.toHaveBeenCalled();
  await user.click(within(view).getByRole("button", { name: "Stop Writer" }));
  dialog = await screen.findByRole("dialog", { name: "Stop this subagent?" });
  await user.click(within(dialog).getByRole("button", { name: "Stop" }));
  expect(stop).toHaveBeenCalledWith("b");

  await user.click(within(view).getByRole("button", { name: "Stop Reviewer" }));
  dialog = await screen.findByRole("dialog", { name: "Stop this subagent?" });
  await user.click(within(dialog).getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(stopSubagent).toHaveBeenCalledWith("a", "run"));
  await waitFor(() =>
    expect(within(view).queryByRole("button", { name: "Stop Reviewer" })).toBeNull(),
  );
});

test("the summary names the subagents that wait, run and are done, those the conversation has not loaded included, and opens each", async () => {
  const messages = Array.from({ length: 60 }, (_, index): ItemDraft => ({
    id: `u${index}`,
    kind: "user",
    text: `Message ${index}`,
    time: T0,
  }));
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("a"),
      session("b", { parent: "a", state: "working", title: "Writer" }),
      needing("c", "approval", T0, { parent: "a", title: "Tester" }),
      session("d", { parent: "b", title: "Helper" }),
      session("e", { parent: "a", archivedAt: T0, title: "Shelved" }),
    ],
    timelines: { a: [finished, ...messages, run] },
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  const first = ["Tester, Needs you: Approval", "Writer, Working", "Read the change, Running"];
  await waitFor(() => expect(listed()).toEqual(["Show 5 subagents", ...first, "2 more"]));
  const conversation = screen.getByRole("region", { name: "Conversation" });
  expect(within(conversation).queryByText("Planner")).toBeNull();

  await user.click(screen.getByRole("button", { name: "2 more" }));
  expect(screen.getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected")).toBe("true");
  const view = await screen.findByRole("region", { name: "Subagents" });
  await within(view).findByText("Planner");
  expect(within(view).getAllByRole("article")).toHaveLength(5);

  act(() => source.put({ sessions: [session("b", { parent: "a", title: "Writer" })] }));
  expect(listed().slice(1, 3)).toEqual(["Tester, Needs you: Approval", "Read the change, Running"]);
  expect(within(view).getAllByRole("article")).toHaveLength(5);

  await user.click(screen.getByRole("button", { name: "Read the change, Running" }));
  expect(
    within(view)
      .getByRole("button", { name: /^Reviewer Read the change/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  await user.click(screen.getByRole("button", { name: "Tester, Needs you: Approval" }));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "c" });
});

test("the summary gives no number of further subagents while part of the conversation was not searched", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a")],
    timelines: {
      a: Array.from({ length: 160 }, (_, index): ItemDraft => {
        if (index < 5 || index >= 155) return { ...finished, id: `t${index}` };
        return { id: `u${index}`, kind: "user", text: "Go on", time: T0 };
      }),
    },
  });
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await waitFor(() => expect(listed().at(-1)).toBe("More"));
  await waitFor(() => expect(listed().at(-1)).toBe("7 more"));
});

function longSession(length: number, distance: number) {
  const a = Array.from({ length }, (_, index): ItemDraft =>
    index === length - distance
      ? finished
      : { id: `u${index}`, kind: "user", text: "Go on", time: T0 },
  );
  return createMockSource({
    projects: [project("p1")],
    sessions: [session("a")],
    timelines: { a },
  });
}

async function openSubagents(source: ReturnType<typeof longSession>) {
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <SubagentsView session={session("a")} />
    </SourceProvider>,
  );
  const view = within(await screen.findByRole("region", { name: "Subagents" }));
  await act(() => vi.advanceTimersByTimeAsync(10 * olderPageDelay));
  return { user, view };
}

test("the search continues from a cached newest page without a live update", async () => {
  const source = longSession(600, 500);
  const cached = await source.fetchTimeline("a");
  source.subscribeTimeline = (_, listener) => {
    listener.held?.(cached);
    return () => {};
  };
  const fetch = vi.spyOn(source, "fetchTimeline");
  const { view } = await openSubagents(source);
  expect(fetch).toHaveBeenCalledWith("a", cached.items[0]!.seq);
  await view.findByText("Planner");
  await view.findByRole("button", { name: "Look further back" });
});

test("one press searches the next 500 items for subagents", async () => {
  const source = longSession(1200, 900);
  const fetch = vi.spyOn(source, "fetchTimeline");
  const { user, view } = await openSubagents(source);
  expect(view.queryByText("Planner")).toBeNull();
  expect(fetch).toHaveBeenLastCalledWith("a", 751);
  await user.click(view.getByRole("button", { name: "Look further back" }));
  await act(() => vi.advanceTimersByTimeAsync(10 * olderPageDelay));
  expect(fetch).toHaveBeenLastCalledWith("a", 251);
  view.getByText("Planner");
  view.getByRole("button", { name: "Look further back" });
});

test("new messages before and during a search do not count towards the next 500 older items", async () => {
  const source = longSession(1200, 1000);
  const { user, view } = await openSubagents(source);
  const arrive = async (prefix: string) => {
    await act(async () => {
      for (let i = 0; i < 500; i++) {
        source.write("a", { id: prefix + i, kind: "user", text: "More", time: T0 });
      }
      await vi.advanceTimersByTimeAsync(100);
    });
  };
  await arrive("before");
  await user.click(view.getByRole("button", { name: "Look further back" }));
  view.getByText("Looking for subagents…");
  await arrive("during");
  await act(() => vi.advanceTimersByTimeAsync(10 * olderPageDelay));
  view.getByText("Planner");
  view.getByRole("button", { name: "Look further back" });
});

test("a reload at the cached boundary retries the discarded older page", async () => {
  const source = longSession(600, 500);
  const cached = await source.fetchTimeline("a");
  source.subscribeTimeline = (_, listener) => {
    listener.held?.(cached);
    const timer = setTimeout(() => listener.reload(cached), 1);
    return () => clearTimeout(timer);
  };
  const fetch = vi.spyOn(source, "fetchTimeline");
  const { view } = await openSubagents(source);
  const boundary = cached.items[0]!.seq;
  expect(fetch.mock.calls.filter(([, before]) => before === boundary)).toHaveLength(2);
  expect(view.queryByText("Could not read the earlier conversation.")).toBeNull();
  view.getByText("Planner");
  view.getByRole("button", { name: "Look further back" });
});

test("a reload during a search keeps the older boundary from before new arrivals", async () => {
  const source = longSession(1200, 1000);
  const subscribe = vi.spyOn(source, "subscribeTimeline");
  const { user, view } = await openSubagents(source);
  await act(async () => {
    for (let i = 0; i < 100; i++) {
      source.write("a", { id: "new" + i, kind: "user", text: "More", time: T0 });
    }
    await vi.advanceTimersByTimeAsync(100);
  });
  await user.click(view.getByRole("button", { name: "Look further back" }));
  await act(() => vi.advanceTimersByTimeAsync(2 * olderPageDelay));
  const newest = await source.fetchTimeline("a");
  act(() => subscribe.mock.calls.at(-1)![1].reload(newest));
  await act(() => vi.advanceTimersByTimeAsync(21 * olderPageDelay));
  view.getByText("Planner");
  view.getByRole("button", { name: "Look further back" });
});

test("a dropped connection leaves an older search pending until it reconnects", async () => {
  const source = longSession(1200, 1000);
  const online = {
    source: "server",
    state: connectedState(1),
    machine: "local",
    live: true,
    tooOld: false,
  } as const;
  let connection: ConnectionStatus = online;
  const listeners = new Set<() => void>();
  source.getConnection = () => connection;
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const { user, view } = await openSubagents(source);
  vi.spyOn(source, "fetchTimeline").mockImplementationOnce(async () => {
    connection = { ...online, state: { state: "connecting", ...onLocal }, live: false };
    for (const listener of listeners) listener();
    throw new Error("Connection lost");
  });
  await user.click(view.getByRole("button", { name: "Look further back" }));
  expect(view.queryByText("Could not read the earlier conversation.")).toBeNull();
  view.getByText("Looking for subagents…");
  await act(async () => {
    connection = { ...online, state: connectedState(2) };
    for (const listener of listeners) listener();
    await vi.advanceTimersByTimeAsync(10 * olderPageDelay);
  });
  view.getByText("Planner");
});

test("an older page that fails while connected still offers a retry", async () => {
  const source = longSession(1200, 1000);
  const { user, view } = await openSubagents(source);
  vi.spyOn(source, "fetchTimeline").mockRejectedValueOnce(new Error("Page unavailable"));
  await user.click(view.getByRole("button", { name: "Look further back" }));
  await user.click(view.getByRole("button", { name: "Try again" }));
  await act(() => vi.advanceTimersByTimeAsync(10 * olderPageDelay));
  view.getByText("Planner");
});

test("keyboard detail shows the assignment, ordered steps and answer, and hiding only changes the list", async () => {
  const task = {
    ...finished,
    task: "Check both documents",
    steps: [
      { label: "List folder docs", status: "done" as const },
      { label: "Read docs/story.md", status: "failed" as const },
    ],
    stepsCut: true as const,
    result: "**First** report",
  };
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a")],
    timelines: {
      a: [
        task,
        {
          kind: "agent",
          id: "answer",
          time: T0,
          text: "Main answer",
          author: "Guide",
          streaming: false,
          model: null,
        },
      ],
    },
  });
  const { user } = renderApp({ source });
  await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Subagents" }));
  const view = within(await screen.findByRole("region", { name: "Subagents" }));
  (await view.findByRole("button", { name: /^Planner/ })).focus();
  await user.keyboard("{Enter}");
  view.getByText("Read-only subagent");
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.getByText("Assignment").closest("details")?.open).toBe(false);
  await user.click(view.getByText("Assignment"));
  view.getByText("Check both documents");
  await user.click(view.getByText("Steps (2)"));
  expect(view.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "List folder docsDone",
    "Read docs/story.mdFailed",
  ]);
  view.getByText("Earlier steps omitted");
  expect(view.getByText("First").tagName).toBe("STRONG");
  await user.keyboard("{Escape}");
  const menu = async () => {
    await user.click(view.getByRole("button", { name: "More for Planner" }));
    await user.click(await screen.findByRole("menuitem", { name: "Hide from list" }));
    return within(await screen.findByRole("dialog", { name: "Hide from list?" }));
  };
  await user.click((await menu()).getByText("Cancel"));
  await user.click((await menu()).getByText("Hide from list"));
  await waitFor(() => expect(listed()).toEqual([]));
  expect(view.queryByText("Planner")).toBeNull();
  screen.getByText("Main answer");
  await user.click(view.getByText("Show hidden (1)"));
  await user.click(view.getByText("Restore"));
  expect(listed()).toEqual(["Show 1 subagent", "Read the change, Done"]);
  view.getByText("Planner");
  screen.getByText("Main answer");
  const dialog = await menu();
  act(() => {
    source.write("a", { ...run, id: task.id, name: "Planner" });
  });
  await user.click(dialog.getByText("Hide from list"));
  expect(view.queryByText("Show hidden (1)")).toBeNull();
  view.getByText("Planner");
  act(() => {
    source.write("a", task);
  });
  await user.click((await menu()).getByText("Hide from list"));
  await view.findByText("Show hidden (1)");
  act(() => {
    source.write("a", { ...run, id: task.id, name: "Planner" });
  });
  await view.findByText("Planner");
  act(() => {
    source.write("a", task);
  });
  await view.findByRole("button", { name: "More for Planner" });
  expect(view.queryByText("Show hidden (1)")).toBeNull();
});

test("Details follows three awaited runs and Stop leaves the failed run and unrelated work alone", async () => {
  const tasks = ["One", "Two", "Three"].map((name) => ({
    ...run,
    id: name,
    name,
    awaited: true as const,
  }));
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a", { state: "working" })],
    timelines: { a: [...tasks, run] },
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  const parent = vi.spyOn(source, "stop");
  const stop = vi.spyOn(source, "stopSubagent").mockResolvedValueOnce(failed("Try again later"));
  await screen.findByText("3 subagents running");
  await user.click(screen.getByRole("button", { name: "Details" }));
  const view = within(await screen.findByRole("region", { name: "Subagents" }));
  await user.click(await view.findByRole("button", { name: /^One / }));
  view.getByText("No individual steps reported");
  await user.click(view.getByText("Back to list"));
  act(() => {
    source.write("a", { ...tasks[0]!, status: "done" });
  });
  await screen.findByText("2 subagents running");
  await user.click(screen.getByRole("button", { name: "Stop waiting subagents" }));
  await screen.findByText(/Try again later/);
  expect(stop.mock.calls).toEqual([
    ["a", "Three"],
    ["a", "Two"],
  ]);
  expect(parent).not.toHaveBeenCalled();
  await screen.findByText("1 subagent running");
  await user.click(screen.getByRole("button", { name: "Stop waiting subagents" }));
  await waitFor(() => expect(screen.queryByText("1 subagent running")).toBeNull());
  view.getByText("Reviewer");
  act(() => source.put({ sessions: [session("a", { state: "done" })] }));
  await screen.findByText("1 subagent running");
  act(() => source.put({ sessions: [needing("a", "approval", T0)] }));
  await waitFor(() => expect(screen.queryByText("1 subagent running")).toBeNull());
});

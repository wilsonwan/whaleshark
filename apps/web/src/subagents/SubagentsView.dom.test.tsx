import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { currentView, getHistory, showView } from "../history/history";
import { createMockSource, type ItemDraft } from "../sessions/mock";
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
      "Writer, Working",
      "Read the change, Running",
      "Tester, Idle",
      "1 more",
    ]),
  );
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
  ).toEqual(["Writer", "Tester", "Reviewer", "Planner"]);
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
  await waitFor(() => expect(listed()).toEqual([...first, "2 more"]));
  const conversation = screen.getByRole("region", { name: "Conversation" });
  expect(within(conversation).queryByText("Planner")).toBeNull();

  await user.click(screen.getByRole("button", { name: "2 more" }));
  expect(screen.getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected")).toBe("true");
  const view = await screen.findByRole("region", { name: "Subagents" });
  await within(view).findByText("Planner");
  expect(within(view).getAllByRole("article")).toHaveLength(5);

  act(() => source.put({ sessions: [session("b", { parent: "a", title: "Writer" })] }));
  expect(listed().slice(0, 2)).toEqual(["Tester, Needs you: Approval", "Read the change, Running"]);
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

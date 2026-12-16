import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockGitSource } from "../git/mock-source";
import { currentView, getHistory } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { showToolsTab } from "../shell/tools-tab";
import { renderApp } from "../test/app";
import { openSession, repositoryOf } from "../test/git";
import { project, session, T0 } from "../test/sessions";
import { toolItem, userItem } from "../test/timeline";
import type { TimelineItem } from "../timeline/model";

const todoTool = (todos: { content: string; status: string }[]) =>
  ({
    kind: "other",
    name: "TodoWrite",
    summary: null,
    input: JSON.stringify({ todos }),
    output: null,
  }) as const;
const todo = (seq: number, todos: { content: string; status: string }[]) =>
  toolItem(seq, todoTool(todos));

function start(fields: Parameters<typeof session>[1] = {}, items: TimelineItem[] = [userItem(1)]) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha", ...fields })],
    timelines: { s1: items },
  });
  const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
  return { ...renderApp({ source, git }), source };
}

async function showDetails() {
  await openSession("s1");
  await act(async () => {
    showToolsTab("details");
    await Promise.resolve();
  });
  return screen.getByRole("tabpanel");
}

const block = (panel: HTMLElement, name: string) => within(panel).queryByRole("region", { name });

test("the plan ticks off as the agent reports it", async () => {
  const { source } = start({}, [
    userItem(1),
    todo(2, [
      { content: "Read the code", status: "in_progress" },
      { content: "Fix the bug", status: "pending" },
    ]),
  ]);
  const panel = await showDetails();
  const plan = await within(panel).findByRole("listitem", { name: "Read the code, in progress" });
  expect(plan).toBeTruthy();
  expect(within(panel).getByText("0 of 2 done")).toBeTruthy();
  await act(async () => {
    source.write("s1", {
      kind: "tool",
      id: "i3",
      time: T0,
      status: "done",
      duration: 400,
      tool: todoTool([
        { content: "Read the code", status: "completed" },
        { content: "Fix the bug", status: "in_progress" },
      ]),
    });
  });
  expect(await within(panel).findByText("1 of 2 done")).toBeTruthy();
  expect(within(panel).getByRole("listitem", { name: "Read the code, done" })).toBeTruthy();
});

test("with no to-do list it says the agent has no plan, and shows context and where it runs", async () => {
  start({ context: { used: 50_000, limit: 200_000 } });
  const panel = await showDetails();
  expect(await within(panel).findByText("No plan from this agent")).toBeTruthy();
  expect(
    within(panel).getByRole("meter", { name: "Context used" }).getAttribute("aria-valuenow"),
  ).toBe("25");
  const where = block(panel, "Where it runs")!;
  expect(within(where).getByText("This server")).toBeTruthy();
  expect(within(where).getByText("/home/dev/code/whaleshark")).toBeTruthy();
  expect(block(panel, "Started by")).toBeNull();
  expect(block(panel, "Linked")).toBeNull();
});

test("a session from an automation links to it, and a linked pull request to its tab", async () => {
  const { user } = start({
    schedule: "a".repeat(22),
    pullRequest: { number: 7, state: "open", checks: "none", failed: 0, pending: 0 },
  });
  const panel = await showDetails();
  expect(within(block(panel, "Linked")!).getByText(/Pull request #7, Open/)).toBeTruthy();
  await user.click(within(panel).getByRole("button", { name: "Show the automation" }));
  expect(currentView(getHistory())).toEqual({
    kind: "schedules",
    machine: "local",
    id: "a".repeat(22),
  });
});

test("blocks can be hidden from Show in Details, and stay hidden", async () => {
  const { user } = start();
  let panel = await showDetails();
  await user.click(within(panel).getByRole("button", { name: "Show in Details" }));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Context" }));
  expect(block(panel, "Context")).toBeNull();
  await act(async () => showToolsTab("git"));
  panel = await showDetails();
  expect(block(panel, "Context")).toBeNull();
  expect(block(panel, "Plan")).toBeTruthy();
});

test("a plan the server sends with the session is shown without reading the conversation", async () => {
  start(
    {
      plan: [
        { text: "Read the code", state: "done" },
        { text: "Fix the bug", state: "doing" },
        { text: "Run the tests", state: "todo" },
      ],
    },
    [userItem(1), todo(2, [{ content: "An older list", status: "pending" }])],
  );
  const panel = await showDetails();
  const plan = block(panel, "Plan")!;
  expect(within(plan).getByText("1 of 3 done")).toBeTruthy();
  expect(within(plan).getByRole("listitem", { name: "Fix the bug, in progress" })).toBeTruthy();
  expect(within(plan).queryByText("An older list")).toBeNull();
});

test("an empty plan from the server says so", async () => {
  start({ plan: [] });
  const panel = await showDetails();
  expect(within(block(panel, "Plan")!).getByText("The plan is empty.")).toBeTruthy();
});

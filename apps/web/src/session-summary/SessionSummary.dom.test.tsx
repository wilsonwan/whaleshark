import { markWords } from "../test/selection";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands";
import { agentWith, allCapabilities } from "../test/agents";
import {
  createMockGitSource,
  createMockSource,
  currentView,
  getHistory,
  newSessionView,
  renderApp,
} from "../test/app";
import { openSession } from "../test/git";
import { hour, project, session, T0 } from "../test/sessions";
import { toolItem, userItem } from "../test/timeline";
import type { TimelineItem } from "../timeline";
import { ok } from "../sessions";
import { placeFor } from "./SummaryPage";

const todoTool = (todos: { content: string; status: string }[]) =>
  ({
    kind: "other",
    name: "TodoWrite",
    summary: null,
    input: JSON.stringify({ todos }),
    output: null,
  }) as const;

const edit = (seq: number, lines: ("added" | "removed")[]) =>
  toolItem(seq, {
    kind: "edit",
    changes: [
      {
        change: "modified",
        path: `src/${seq}.ts`,
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: lines.map((kind) => ({ kind, text: "x" })) }],
      },
    ],
  });

function start(
  fields: Parameters<typeof session>[1] = {},
  items: TimelineItem[] = [userItem(1)],
  others: ReturnType<typeof session>[] = [],
) {
  const source = createMockSource({
    projects: [project("p1", "shop")],
    sessions: [session("s1", { title: "Alpha", ...fields }), ...others],
    timelines: { s1: items },
  });
  vi.spyOn(source, "usageLimits").mockResolvedValue(ok({ agents: [] }));
  const git = createMockGitSource({ repositories: { s1: null } });
  return { ...renderApp({ source, git }), source };
}

const card = () => screen.queryByRole("complementary", { name: "Session summary" });
const toggle = () => screen.getByRole("button", { name: "Session summary" });
const selectedTool = () => screen.getByRole("tab", { selected: true }).textContent;

test("a quiet session says only where it runs", async () => {
  start();
  await openSession("s1");
  expect(card()!.textContent).toContain("This server");
  expect(card()!.textContent).toContain("shop");
  expect(card()!.textContent).not.toMatch(/To do|Changes|Started|Subagents|PRs|Context|left/);
});

test("the plan is first and shows the step it is on, opens to every step, and moves down when it is done", async () => {
  const { user, source } = start({}, [
    userItem(1),
    toolItem(
      2,
      todoTool([
        { content: "Read the code", status: "in_progress" },
        { content: "Fix the bug", status: "pending" },
      ]),
    ),
  ]);
  await openSession("s1");
  const plan = await within(card()!).findByRole("button", { name: /To do/ });
  expect(plan.textContent).toBe("To do 0 of 2");
  expect(within(card()!).getAllByRole("button")[0]).toBe(plan);
  const steps = () =>
    within(card()!)
      .getAllByRole("listitem")
      .map((step) => step.getAttribute("aria-label"));
  expect(steps()).toEqual(["Read the code, in progress"]);
  await user.click(plan);
  expect(steps()).toEqual(["Read the code, in progress", "Fix the bug, to do"]);
  await act(async () => {
    source.put({
      sessions: [
        session("s1", {
          title: "Alpha",
          plan: [
            { text: "Read the code", state: "done" },
            { text: "Fix the bug", state: "done" },
          ],
        }),
      ],
    });
  });
  expect(card()!.textContent).toMatch(/^This server.*To do 2 of 2/);
});

test("a session without a folder has no branch, changes or Git commands", async () => {
  const { source } = start({}, [userItem(1), edit(2, ["added"])]);
  await openSession("s1");
  const summary = within(card()!);
  const commands = ["session.changes", "git.show"].map(commandById);
  expect(await summary.findByRole("button", { name: "Folder" })).toBeTruthy();
  expect(summary.getByRole("button", { name: /^Changes/ })).toBeTruthy();
  for (const command of commands) expect(command.available()).toBe(true);
  act(() => source.put({ projects: [{ ...project("p1"), withoutFolder: true }] }));
  expect.soft(summary.queryByRole("button", { name: "Folder" })).toBeNull();
  expect.soft(summary.queryByRole("button", { name: /^Changes/ })).toBeNull();
  for (const command of commands) expect.soft(command.available()).toBe(false);
});

test("the changes of the session are counted and open Changes", async () => {
  const { user } = start({}, [
    userItem(1),
    edit(2, ["added", "added", "removed"]),
    edit(3, ["added"]),
  ]);
  await openSession("s1");
  const changes = await within(card()!).findByRole("button", { name: /^Changes/ });
  expect(changes.textContent).toBe("Changes +3−1");
  await user.click(changes);
  expect(selectedTool()).toBe("Changes");
});

test("it leads to the session or the automation that started this one", async () => {
  const { user, source } = start(
    { startedBy: "s2" },
    [userItem(1)],
    [session("s2", { title: "Planner" })],
  );
  await openSession("s1");
  expect(card()!.textContent).toContain("Started by Planner");
  await user.click(within(card()!).getByRole("button", { name: "Open session Planner" }));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
  act(() => source.put({ sessions: [session("s1", { parent: "s2" })] }));
  await openSession("s1");
  expect(card()!.textContent).toContain("Subagent of Planner");
  act(() => source.put({ sessions: [session("s1", { schedule: "a".repeat(22) })] }));
  expect(card()!.textContent).toContain("Started by a deleted automation");
});

test("pull requests and issues show their state and open their tab", async () => {
  const { user } = start({
    pullRequest: { number: 7, state: "merged", checks: "none", failed: 0, pending: 0 },
  });
  await openSession("s1");
  const link = within(card()!).getByRole("button", { name: "Pull request #7, merged" });
  expect(link.querySelector('[data-icon="merged"]')).toBeTruthy();
  await user.click(link);
  expect(selectedTool()).toBe("PRs");
});

test("Details in the menu of the session brings the card back", async () => {
  const { user } = start();
  await openSession("s1");
  await user.click(toggle());
  expect(card()).toBeNull();
  const details = async () => {
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Details" }));
  };
  await details();
  await waitFor(() => expect(card()).toBeTruthy());
  await details();
  expect(card()).toBeTruthy();
});

test("the button hides the card for every session, warns while the context is nearly full, and the choice is kept", async () => {
  const { user } = start({ context: { used: 80, limit: 100 } }, undefined, [session("s2")]);
  await openSession("s1");
  await within(card()!).findByRole("button", { name: "Context: 80% used" });
  expect(toggle().getAttribute("aria-pressed")).toBe("true");
  expect(toggle().getAttribute("aria-description")).toBeNull();
  await user.click(toggle());
  expect(card()).toBeNull();
  expect(toggle().getAttribute("aria-description")).toBe("the context is nearly full");
  await openSession("s2");
  expect(card()).toBeNull();
  expect(toggle().getAttribute("aria-description")).toBeNull();
  await user.click(toggle());
  expect(card()).toBeTruthy();
  expect(newSessionView()).toBeNull();
});

test("the tightest limit of the agent shows what is left, and opens Usage", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { agent: "claudecode" })],
  });
  vi.spyOn(source, "listAgents").mockResolvedValue(
    ok([agentWith("claudecode", { ...allCapabilities, limits: true })]),
  );
  vi.spyOn(source, "usageLimits").mockResolvedValue(
    ok({
      agents: [
        {
          agent: "claudecode",
          state: "ok",
          readAt: T0,
          message: null,
          spendReset: false,
          limits: {
            plan: null,
            banked: null,
            windows: [
              {
                id: "week",
                label: "Week",
                scope: null,
                percentUsed: 90.5,
                resetsAt: Date.now() + hour,
                lengthMs: 604_800_000,
              },
            ],
          },
        },
      ],
    }),
  );
  const { user } = renderApp({ source });
  await openSession("s1");
  const limit = await within(card()!).findByRole("button", { name: /^Week/ });
  expect(limit.textContent).toBe("Week 9.5% left");
  expect(limit.querySelector('[data-tone="warning"]')).toBeTruthy();
  await user.click(limit);
  expect(currentView(getHistory())).toEqual({ kind: "usage" });
});

test("in a page with no room the button opens the same over the page, the menu holds the messages, and the card goes beside the text where it fits", async () => {
  expect([795, 796, 1591, 1592].map(placeFor)).toEqual([
    "over",
    "beside, text moved",
    "beside, text moved",
    "beside",
  ]);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  try {
    const { user } = start();
    await openSession("s1");
    expect(card()).toBeNull();
    await user.click(toggle());
    const popup = await screen.findByRole("dialog", { name: "Session summary" });
    expect(popup.textContent).toContain("This server");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Session summary" })).toBeNull(),
    );
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Details" }));
    expect(await screen.findByRole("dialog", { name: "Session summary" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Session summary" })).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "Your messages" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Your messages" }));
    expect(await screen.findByRole("dialog", { name: "Your messages" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Session menu" })),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the current step quotes the plan in the message the agent gets", async () => {
  const { source, user } = start({ plan: [{ text: "Map the route", state: "doing" }] });
  const send = vi.spyOn(source, "send");
  await openSession("s1");
  markWords(await within(card()!).findByText("Map the route"));
  expect(screen.getByRole("button", { name: "Ask in side chat" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Ask about this" }));
  expect(screen.getByRole("group", { name: "Words from the plan" })).toBeTruthy();
  await user.type(screen.getByLabelText("Message"), "When?{Enter}");
  expect(send).toHaveBeenCalledWith("s1", "From the plan:\n\n> Map the route\n\nWhen?", "start");
});

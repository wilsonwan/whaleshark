import { markWords } from "../test/selection";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands";
import {
  agentWith,
  allCapabilities,
  sampleModels,
  createAgentSource,
  deferred,
} from "../test/agents";
import {
  createMockGitSource,
  createMockSource,
  currentView,
  getHistory,
  newSessionView,
  renderApp,
  setWindowSize,
} from "../test/app";
import { openSession } from "../test/git";
import { hour, project, session, T0, useFakeClock } from "../test/sessions";
import { toolItem, userItem } from "../test/timeline";
import { messageTime, type TimelineItem } from "../timeline";
import { failed, ok } from "../sessions";
import { writeSavedSetting } from "../saved-settings";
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
  act(() => source.put({ sessions: [session("s1", { webhook: "b".repeat(22) })] }));
  expect(card()!.textContent).toContain("Started by a webhook");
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
  const context = await within(card()!).findByRole("button", { name: "Context: 80% used" });
  expect(context.textContent).toContain("80% used");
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

function showLimits(
  percentUsed: number | null,
  resetsAt: number | null,
  delay?: Promise<void>,
  model: string | null = null,
) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { agent: "claudecode", model })],
  });
  vi.spyOn(source, "listAgents").mockResolvedValue(
    ok([agentWith("claudecode", { ...allCapabilities, limits: true })]),
  );
  vi.spyOn(source, "usageLimits").mockImplementation(async () => {
    await delay;
    return ok({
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
                percentUsed,
                resetsAt,
                lengthMs: 604_800_000,
              },
              {
                id: "session",
                label: "Session",
                scope: null,
                percentUsed: percentUsed === null ? null : 40,
                resetsAt: T0 + 2 * hour,
                lengthMs: 18_000_000,
              },
              {
                id: "other",
                label: "Other",
                scope: "Fable",
                percentUsed: 100,
                resetsAt: null,
                lengthMs: null,
              },
              {
                id: "old",
                label: "Old",
                scope: null,
                percentUsed: 99,
                resetsAt: T0,
                lengthMs: null,
              },
              {
                id: "extra",
                label: "Extra",
                scope: null,
                percentUsed: null,
                resetsAt: null,
                lengthMs: null,
              },
            ],
          },
        },
      ],
    });
  });
  return { ...renderApp({ source }), source };
}

test("the low meter gives the reset beside the figure and opens all the windows and the way to Usage", async () => {
  useFakeClock();
  const { user } = showLimits(90.5, T0 + hour);
  await openSession("s1");
  const limit = await within(card()!).findByRole("button", { name: "Week 9.5% left" });
  const reset = `Resets at ${messageTime(T0 + hour, T0)} (in 1h)`;
  expect(limit.textContent).toContain(reset);
  expect(limit.getAttribute("title")).toBe(reset);
  expect(limit.querySelector('[data-tone="warning"]')).toBeTruthy();
  limit.focus();
  await user.keyboard("{Enter}");
  const popup = () => screen.getByRole("dialog", { name: "Limits" });
  const rows = within(popup()).getAllByRole("listitem");
  const row = (name: string) => within(rows.find((item) => within(item).queryByText(name))!);
  expect(row("Weekly · All models").getByText("9.5% left")).toBeTruthy();
  expect(row("Weekly · All models").getByText(reset)).toBeTruthy();
  expect(row("5h").getByText("60% left")).toBeTruthy();
  expect(row("5h").getByText(`Resets at ${messageTime(T0 + 2 * hour, T0)} (in 2h)`)).toBeTruthy();
  expect(row("Fable · Other").getByText("0% left")).toBeTruthy();
  expect(row("Fable · Other").getByText("Reset time not known")).toBeTruthy();
  expect(row("Old").getByText("Reset time passed")).toBeTruthy();
  expect(row("Old").queryByText(/% left/)).toBeNull();
  expect(row("Extra").getByText("Reset time not known")).toBeTruthy();
  expect(row("Extra").queryByText(/% left/)).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(limit));
  await user.click(limit);
  await user.click(within(popup()).getByRole("button", { name: "Usage" }));
  expect(currentView(getHistory())).toEqual({ kind: "usage" });
  const figures = await screen.findByRole("group", { name: "Usage figures" });
  expect(within(figures).getByRole("button", { pressed: true }).textContent).toBe("Limits");
});

test("limits with only reset times can still be opened without a warning", async () => {
  useFakeClock();
  const { user } = showLimits(null, T0 + hour);
  await openSession("s1");
  const button = await within(card()!).findByRole("button", { name: "Limits" });
  expect(button.querySelector("[data-share]")).toBeNull();
  await user.click(button);
  const popup = within(screen.getByRole("dialog", { name: "Limits" }));
  expect(popup.getByText(`Resets at ${messageTime(T0 + hour, T0)} (in 1h)`)).toBeTruthy();
  expect(popup.getByText(`Resets at ${messageTime(T0 + 2 * hour, T0)} (in 2h)`)).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(toggle());
  expect(toggle().getAttribute("aria-description")).toBeNull();
});

test.each([14.9, 15])(
  "with %s percent left the missing time is visible only below the warning boundary",
  async (left) => {
    useFakeClock();
    showLimits(100 - left, null);
    await openSession("s1");
    const limit = await within(card()!).findByRole("button", { name: `Week ${left}% left` });
    expect(limit.textContent?.includes("Reset time not known")).toBe(left < 15);
  },
);

test.each(["open", "no", undefined] as const)(
  "without a limit a button leads to the question only while nobody answered: %s",
  async (choice) => {
    const { source, user } = showLimits(50, null);
    act(
      () =>
        void source.updateSettings({ usageSources: choice === "no" ? { claudecode: false } : {} }),
    );
    const read = vi.spyOn(source, "usageLimits").mockResolvedValue(
      ok({
        agents: [
          {
            agent: "claudecode",
            state: "missing",
            limits: null,
            readAt: null,
            message: null,
            spendReset: false,
            choice,
          },
        ],
      }),
    );
    await openSession("s1");
    await waitFor(() => expect(read).toHaveBeenCalled());
    const button = () => within(card()!).queryByRole("button", { name: "Show plan limits…" });
    if (choice !== "open") {
      expect(button()).toBeNull();
      return;
    }
    await waitFor(() => expect(button()).toBeTruthy());
    await user.click(button()!);
    expect(
      (await screen.findByRole("button", { name: "Limits" })).getAttribute("aria-pressed"),
    ).toBe("true");
  },
);

test("Undo uses the session wait even when the tightest account limit resets sooner", async () => {
  useFakeClock();
  const reading = deferred<void>();
  const { user, source } = showLimits(100, T0 + hour, reading.promise);
  const waiting = session("s1", {
    agent: "claudecode",
    limitWait: { action: "continue", resetsAt: T0 + 2 * hour },
  });
  act(() => source.put({ sessions: [waiting] }));
  await openSession("s1");
  const summary = within(card()!);
  const undo = summary.getByRole("button", { name: "Undo" });
  await user.hover(undo);
  const position = summary.getAllByRole("button").indexOf(undo);
  await act(async () => reading.resolve());
  const meter = await summary.findByRole("button", { name: "Week 0% left" });
  expect(summary.getAllByRole("button")[position]).toBe(undo);
  expect(meter.textContent).toContain(messageTime(T0 + hour, T0));
  expect(summary.getByText(/goes on by itself/).textContent).toContain(
    messageTime(T0 + 2 * hour, T0),
  );
  await user.click(summary.getByRole("button", { name: "Undo" }));
  expect(summary.queryByText(/goes on by itself/)).toBeNull();
  expect(summary.getByRole("button", { name: "Week 0% left" })).toBe(meter);
});

test("a scheduled session has its own time and Undo even without account readings", async () => {
  useFakeClock();
  const { user, source } = start({ limitWait: { action: "continue", resetsAt: T0 + hour } });
  const undo = vi.spyOn(source, "goOn").mockResolvedValueOnce(failed("Try later"));
  await openSession("s1");
  const summary = within(card()!);
  const words = `This session goes on by itself after the reset at ${messageTime(T0 + hour, T0)}.`;
  expect(summary.getByText(words)).toBeTruthy();
  const button = summary.getByRole("button", { name: "Undo" });
  await user.click(button);
  expect(undo).toHaveBeenCalledWith("s1", false);
  expect(summary.getByRole("alert").textContent).toBe("Try later");
  await user.click(button);
  await waitFor(() => expect(summary.queryByText(words)).toBeNull());
  expect(summary.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("without go-on support a reported continuation is read-only and snooze makes no promise", async () => {
  const source = createAgentSource({
    features: [],
    sessions: [session("s1", { limitWait: { action: "continue", resetsAt: null } })],
  });
  renderApp({ source });
  await openSession("s1");
  expect(card()!.textContent).toContain("This session goes on by itself after the reset.");
  expect(within(card()!).queryByRole("button", { name: "Undo" })).toBeNull();
  act(() =>
    source.put({ sessions: [session("s1", { limitWait: { action: "snooze", resetsAt: T0 } })] }),
  );
  expect(card()!.textContent).not.toContain("goes on");
});

test("the header tracks the conversation when the summary needs room, including at 125% zoom", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1374);
  try {
    const { user } = start();
    act(() => setWindowSize(2560));
    await openSession("s1");
    const text = document.querySelector<HTMLElement>('[data-view="session"]')!
      .firstElementChild as HTMLElement;
    const title = document.querySelector("[data-page-title]")!;
    expect(text.style.marginRight).toBe("296px");
    expect(title.closest(".mr-74")).toBeTruthy();
    await user.click(toggle());
    expect(text.style.marginRight).toBe("");
    expect(title.closest(".mr-74")).toBeNull();
    width.mockReturnValue(1650);
    act(() => writeSavedSetting("interfaceSize", 125));
    await user.click(toggle());
    expect(text.style.marginRight).toBe("370px");
    expect(title.closest(".mr-74")).toBeTruthy();
    expect(card()!.className).toContain("50%-500px-70*var(--spacing)");
  } finally {
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("in a page with no room the button opens the same over the page, the menu holds the messages, and the card goes beside the text where it fits", async () => {
  expect([795, 796, 1591, 1592].map((width) => placeFor(width))).toEqual([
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

test.each([null, "default"])(
  "the meter counts the default model allowance with model %s",
  async (model) => {
    useFakeClock();
    const { source } = showLimits(5, T0 + hour, undefined, model);
    vi.spyOn(source, "listModels").mockResolvedValue(
      ok([{ ...sampleModels[1]!, id: "claude-fable" }]),
    );
    await openSession("s1");
    await within(card()!).findByRole("button", { name: /% left/ });
    expect(card()!.textContent).toContain("Other 0% left");
  },
);

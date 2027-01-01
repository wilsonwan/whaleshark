import { computerUseFeature, sessionServersFeature } from "@whaleshark/protocol";
import { InUseNow } from "../settings";
import { setSummaryRows, showSummaryRows } from "../test/summary";
import { useFastClock } from "../test/fast-clock";
import { stubTerminalScreen } from "../test/terminal-screen";
import { markWords } from "../test/selection";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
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
  createMockTerminalSource,
  currentView,
  getHistory,
  newSessionView,
  renderApp,
  setWindowSize,
} from "../test/app";
import { openSession } from "../test/git";
import { friendsSource } from "../test/missions";
import { hour, project, session, T0, useFakeClock } from "../test/sessions";
import { toolItem, userItem } from "../test/timeline";
import { messageTime, type TimelineItem } from "../timeline";
import { SourceProvider, failed, ok, showSession } from "../sessions";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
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

test("a quiet session shows its computer, folder and file action", async () => {
  start();
  await openSession("s1");
  expect(card()!.textContent).toContain("This server");
  expect(card()!.textContent).toContain("shop");
  expect(within(card()!).getByRole("button", { name: "Open in Files" })).toBeTruthy();
  expect(card()!.textContent).not.toMatch(/To do|Changes|Started|Subagents|PRs|Context|left/);
});

test("the enabled plan keeps its place when expanded and completed", async () => {
  showSummaryRows("plan");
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
  expect(card()!.textContent).toMatch(/^This server.*To do 0 of 2/);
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
  expect(within(card()!).queryByRole("button", { name: /^Context: / })).toBeNull();
  fireEvent.contextMenu(card()!.querySelector("[data-summary-section]")!);
  const usage = choice("Context usage");
  expect(usage.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(usage);
  expect(usage.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(usage, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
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
  showSummaryRows("limits");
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
    const update = vi.spyOn(source, "updateSettings");
    fireEvent.contextMenu(card()!);
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Usage limits" }));
    expect(button()).toBeNull();
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Usage limits" }));
    await user.keyboard("{Escape}");
    expect(update).not.toHaveBeenCalled();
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

function stubResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

test.each([
  { width: 1600, role: "complementary", saved: true },
  { width: 700, role: "dialog", saved: false },
])(
  "sidebar Details opens the summary on a new session page at $width px",
  async ({ width, role, saved }) => {
    stubResizeObserver();
    const size = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    onTestFinished(() => {
      size.mockRestore();
      vi.unstubAllGlobals();
    });
    writeSavedSetting("session.summary", false);
    const { user } = start();
    expect(currentView(getHistory()).kind).not.toBe("session");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^Alpha,/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Details" }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s1" });
    expect(await screen.findByRole(role, { name: "Session summary" })).toBeTruthy();
    expect(readSavedSetting("session.summary")).toBe(saved);
  },
);

test("the header tracks the conversation when the summary needs room, including at 125% zoom", async () => {
  stubResizeObserver();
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
  stubResizeObserver();
  try {
    const { user } = start();
    await openSession("s1");
    expect(card()).toBeNull();
    await user.click(toggle());
    const popup = await screen.findByRole("dialog", { name: "Session summary" });
    expect(popup.textContent).toContain("This server");
    fireEvent.contextMenu(popup.firstElementChild!);
    await user.click(choice("Computer"));
    expect(popup.textContent).not.toContain("This server");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Session summary" })).toBe(popup);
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
  showSummaryRows("plan");
  const { source, user } = start({ plan: [{ text: "Map the route", state: "doing" }] });
  const send = vi.spyOn(source, "send");
  await openSession("s1");
  const step = await within(card()!).findByText("Map the route");
  markWords(step);
  fireEvent.contextMenu(step);
  expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
  expect(document.getSelection()?.toString()).toBe("Map the route");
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

function withRepository() {
  const source = createMockSource({
    projects: [project("p1", "shop")],
    sessions: [session("s1")],
    timelines: { s1: [userItem(1), edit(2, ["added"])] },
  });
  const git = createMockGitSource({
    repositories: { s1: { branch: "topic", root: "/code/shop", folder: "/code/shop/src" } },
  });
  return renderApp({ source, git });
}

const grip = (name: string) => within(card()!).getByRole("button", { name: "Move " + name });
const order = (kind: "row" | "section") =>
  Array.from(card()!.querySelectorAll(`[data-summary-${kind}]`), (node) =>
    node.getAttribute("data-summary-" + kind),
  );
const choice = (name: string) => screen.getByRole("menuitemcheckbox", { name });

test("keyboard moves Changes, then the repository section, retaining focus and hidden slots", async () => {
  const { user } = withRepository();
  await openSession("s1");
  await within(card()!).findByRole("button", { name: "Branch topic" });
  const changes = grip("Changes");
  const initial = order("row");
  changes.focus();
  await user.keyboard(" {ArrowUp}{ArrowUp}{Escape}");
  expect(order("row")).toEqual(initial);
  expect(document.activeElement).toBe(changes);
  await user.keyboard(" {ArrowUp}{ArrowUp} ");
  expect(order("row").slice(3, 6)).toEqual(["changes", "branch", "repository"]);
  expect(document.activeElement).toBe(changes);
  const group = grip("Repository section");
  group.focus();
  await user.keyboard(" {ArrowUp} ");
  expect(order("section")[0]).toBe("repository");
  expect(document.activeElement).toBe(group);
  expect(card()!.querySelector("[aria-live]")?.textContent).toMatch(/Repository, position 1 of/);
  expect(screen.queryByRole("tab", { name: "Changes", selected: true })).toBeNull();
  fireEvent.contextMenu(card()!);
  await user.click(choice("Git actions"));
  expect(order("row").slice(0, 4)).toEqual(["changes", "git", "branch", "repository"]);
  await user.click(choice("Changes"));
  await user.click(choice("Changes"));
  expect(order("row")[0]).toBe("changes");
  await user.click(screen.getByRole("menuitem", { name: "Restore defaults" }));
  expect(order("row")).toEqual(initial);
  expect(order("section")[0]).toBe("workspace");
});

test("pointer drag previews a line and never runs a row action", async () => {
  withRepository();
  await openSession("s1");
  await within(card()!).findByRole("button", { name: "Branch topic" });
  const before = order("row");
  const drag = (button: HTMLElement) => {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientY: 150 });
    fireEvent.pointerMove(window, { pointerId: 1, clientY: -1 });
    expect(card()!.querySelector("[data-summary-drop]")).toBeTruthy();
  };
  drag(grip("Changes"));
  fireEvent.pointerCancel(window, { pointerId: 1 });
  expect(order("row")).toEqual(before);
  drag(grip("Changes"));
  fireEvent.pointerUp(window, { pointerId: 1 });
  drag(grip("Repository section"));
  fireEvent.pointerUp(window, { pointerId: 1 });
  expect(order("row")[0]).toBe("changes");
  expect(screen.queryByRole("tab", { name: "Changes", selected: true })).toBeNull();
});

test("computer and folder have their own copy menus and separate choices", async () => {
  const { user } = withRepository();
  await openSession("s1");
  const summary = within(card()!);
  fireEvent.contextMenu(summary.getByText("This server"));
  await user.click(screen.getByRole("menuitem", { name: "Copy computer name" }));
  expect(await navigator.clipboard.readText()).toBe("This server");
  fireEvent.contextMenu(await summary.findByRole("button", { name: "Folder" }));
  await user.click(screen.getByRole("menuitem", { name: "Copy path" }));
  expect(await navigator.clipboard.readText()).toBe("/code/shop/src");
  fireEvent.contextMenu(card()!);
  await user.click(choice("Computer"));
  expect(card()!.textContent).not.toContain("This server");
  expect(card()!.textContent).toContain("/code/shop/src");
  await user.click(choice("Folder or worktree"));
  await user.keyboard("{Escape}");
  await user.click(summary.getByRole("button", { name: "Open in Files" }));
  expect(selectedTool()).toBe("Files");
});

test("even with every row off a warning, Undo and a way to restore the card remain", async () => {
  const { user } = start({
    context: { used: 90, limit: 100 },
    plan: [{ state: "doing", text: "Do something" }],
    limitWait: { action: "continue", resetsAt: null },
  });
  await openSession("s1");
  expect(toggle().getAttribute("aria-description")).toBe("the context is nearly full");
  expect(card()!.textContent).not.toMatch(/Do something|90%/);
  fireEvent.contextMenu(card()!);
  const checked = screen.getAllByRole("menuitemcheckbox", { checked: true });
  expect(checked).toHaveLength(11);
  for (const item of checked) await user.click(item);
  await user.keyboard("{Escape}");
  expect(order("section")).toEqual([]);
  const summary = within(card()!);
  await user.click(summary.getByRole("button", { name: "Undo" }));
  await user.click(summary.getByRole("button", { name: "Choose contents" }));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Running servers" }));
  expect(order("section")).toEqual([]);
  await user.click(choice("To-do list"));
  expect(order("section")).toEqual(["agent"]);
  await user.click(screen.getByRole("menuitem", { name: "Restore defaults" }));
  expect(order("section")[0]).toBe("workspace");
});

test("a low limit still warns when its meter is hidden", async () => {
  useFakeClock();
  showLimits(96, T0 + hour);
  act(() => setSummaryRows(false, "limits"));
  await openSession("s1");
  await waitFor(() =>
    expect(toggle().getAttribute("aria-description")).toBe("a limit is nearly used up"),
  );
  expect(card()!.textContent).not.toContain("4% left");
});

test("reading computer activity starts on demand, shares the monitor and stops when hidden", async () => {
  useFastClock();
  const source = createAgentSource({ sessions: [session("s1")], features: [computerUseFeature] });
  const read = vi.spyOn(source, "computerUse").mockResolvedValue(
    ok({
      processor: 15,
      memory: 42,
      disk: 81,
      lowDisk: false,
      lowMemory: false,
      sessions: [],
      other: {},
    }),
  );
  const { user } = renderApp({ source });
  await openSession("s1");
  expect(read).not.toHaveBeenCalled();
  fireEvent.contextMenu(card()!);
  await user.click(choice("Processor, memory and disk usage"));
  expect(card()!.textContent).toMatch(/15%.*42%.*81%/);
  const second = render(
    <SourceProvider source={source}>
      <InUseNow machine="local" />
    </SourceProvider>,
  );
  expect(read).toHaveBeenCalledTimes(1);
  second.unmount();
  await user.click(choice("Processor, memory and disk usage"));
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(read).toHaveBeenCalledTimes(1);
});

test("the summary shares server discovery, previews three addresses and honours disconnection", async () => {
  const source = createAgentSource({
    sessions: [session("s1")],
    features: [sessionServersFeature],
  });
  const read = vi
    .spyOn(source, "listPorts")
    .mockResolvedValue(ok([3100, 3200, 3300, 3400].map((port) => ({ port }))));
  const { user } = renderApp({ source });
  await openSession("s1");
  const summary = within(card()!);
  expect(await summary.findAllByRole("button", { name: /^localhost:/ })).toHaveLength(3);
  expect(read).toHaveBeenCalledExactlyOnceWith("s1");
  await user.click(summary.getByRole("button", { name: "1 more" }));
  expect(summary.getByRole("button", { name: "localhost:3400" }).hasAttribute("disabled")).toBe(
    true,
  );
  act(() => source.disconnect());
  expect(summary.queryByText("Running servers")).toBeNull();
});

test("the repository root, Git actions and the side chat use this session", async () => {
  showSummaryRows("git");
  const { user } = withRepository();
  await openSession("s1");
  const summary = within(card()!);
  await summary.findByTitle("/code/shop");
  await user.click(summary.getByRole("button", { name: "Git actions" }));
  expect(selectedTool()).toBe("Git");
  await user.click(summary.getByRole("button", { name: "Open side chat" }));
  expect(selectedTool()).toBe("Side chat");
});

function folderCommand() {
  stubTerminalScreen();
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  return { name: "Run shop", line: "make shop" };
}

test("folder commands follow the project and keep their place while a parent worktree is missing", async () => {
  const parent = (state: "ready" | "missing") =>
    session("s2", { worktree: { branch: "shop", state } });
  const { source, user } = start({ parent: "s2" }, [userItem(1)], [parent("ready")]);
  await openSession("s1");
  expect(order("row")).not.toContain("commands");
  const command = { name: "Check shop", line: "make check" };
  act(() => source.put({ projects: [{ ...project("p1"), commands: [command] }] }));
  grip("Folder commands").focus();
  await user.keyboard(" {ArrowUp} ");
  expect(order("row").slice(0, 4)).toEqual(["computer", "folder", "commands", "files"]);
  act(() => source.put({ sessions: [parent("missing")] }));
  expect(order("row")).not.toContain("commands");
  act(() => source.put({ sessions: [parent("ready")] }));
  expect(order("row").slice(0, 4)).toEqual(["computer", "folder", "commands", "files"]);
  await user.click(within(card()!).getByRole("button", { name: "Folder commands" }));
  expect(await screen.findByRole("menuitem", { name: /Check shop/ })).toBeTruthy();
});

test.each([1400, 600])(
  "a folder command from a project thread starts in the open bottom pane at %i px",
  async (width) => {
    const command = folderCommand();
    const source = friendsSource();
    source.put({ projects: [{ ...project("p1"), commands: [command] }] });
    const terminals = createMockTerminalSource(source);
    const { user } = renderApp({ source, terminals, width });
    await user.keyboard("{Control>}`{/Control}");
    await screen.findByText("Open a session to use a terminal");
    act(() => showSession(source, "laptop"));
    const thread = within(await screen.findByRole("region", { name: /^Thread: / }));
    await user.click(await thread.findByRole("button", { name: "Session summary" }));
    await user.click(await screen.findByRole("button", { name: "Folder commands" }));
    await user.click(await screen.findByRole("menuitem", { name: /Run shop/ }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "laptop" });
    await act(() => vi.dynamicImportSettled());
    await screen.findByLabelText(command.name, { selector: "[data-terminal-input]" });
    expect(await terminals("local", 0, "laptop").list()).toMatchObject({
      value: { terminals: [{ command }] },
    });
  },
);

test("folder commands use the existing terminal and remain running after hiding the row", async () => {
  const command = folderCommand();
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1600);
  const source = createMockSource({
    projects: [{ ...project("p1"), commands: [command] }],
    sessions: [session("s1")],
  });
  const { user } = renderApp({ source });
  await openSession("s1");
  await user.click(await within(card()!).findByRole("button", { name: "Folder commands" }));
  await user.click(await screen.findByRole("menuitem", { name: /Run shop/ }));
  const terminal = await screen.findByRole("tab", { name: "Run shop" });
  await act(() => vi.dynamicImportSettled());
  const input = await screen.findByLabelText(command.name, { selector: "[data-terminal-input]" });
  act(() => setSummaryRows(false, "commands"));
  expect(within(card()!).queryByRole("button", { name: "Folder commands" })).toBeNull();
  expect(input.isConnected).toBe(true);
  expect(terminal.isConnected).toBe(true);
});

test("Side chats shows the newest three questions and opens the rest in the pane", async () => {
  const { source, user } = start();
  await openSession("s1");
  expect(card()!.textContent).not.toContain("Side chats");
  for (const text of ["One", "Two", "Three", "Four"]) {
    await act(async () => {
      const chat = await source.openSideChat("s1", undefined, undefined, { create: true });
      if (!chat.ok) throw new Error(chat.failure.message);
      await source.askSideChat(chat.value.id, text);
      await source.stopSideChat(chat.value.id);
    });
  }
  await within(card()!).findByText("Side chats");
  expect(card()!.textContent).toMatch(/Four StoppedThree StoppedTwo Stopped1 more/);
  await user.click(within(card()!).getByText("1 more"));
  const list = await screen.findByRole("region", { name: "Side chats" });
  await user.click(within(list).getByText("One"));
  expect(await screen.findByRole("tab", { name: "One", selected: true })).toBeTruthy();
});

test("the summary popover can reopen a side conversation", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  try {
    const { source, user } = start();
    await openSession("s1");
    await act(async () => {
      const chat = await source.openSideChat("s1", undefined, undefined, { create: true });
      if (!chat.ok) throw new Error(chat.failure.message);
      await source.askSideChat(chat.value.id, "Where is the guide?");
      await source.stopSideChat(chat.value.id);
    });
    await user.click(toggle());
    const popup = await screen.findByRole("dialog", { name: "Session summary" });
    await user.click(await within(popup).findByText("Where is the guide?"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Session summary" })).toBeNull(),
    );
    expect(
      await screen.findByRole("tab", { name: "Where is the guide?", selected: true }),
    ).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import {
  SourceProvider,
  type CleanupPlan,
  type CleanupResult,
  type SessionSource,
} from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { sampleSet } from "../sessions/sample";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { plan, proposal } from "../test/cleanup";
import {
  connectedState,
  liveSource,
  machine,
  onLocal,
  restart,
  result,
  sessionEntity,
} from "../test/server";
import { minute, project, session, T0, useFakeClock } from "../test/sessions";
import { TooltipProvider } from "../ui/Tooltip";
import { CleanupDialog } from "./CleanupDialog";

const command = commandById("worktrees.cleanup");
const name = "Clean up worktrees";
const again = "Make the plan again";
const dialog = () => screen.getByRole("dialog", { name });
const button = (name: string) => within(dialog()).getByRole<HTMLButtonElement>("button", { name });
const box = (name: string) => within(dialog()).getByRole("checkbox", { name });
const remove = (title: string) => box("Remove the worktree of " + title);
const deleting = () => box("Also delete the branch topic/a");
const checked = (box: HTMLElement) => box.getAttribute("aria-checked");
const kept = {
  ...proposal("a"),
  branchKept: true,
  unpushed: { count: 1, more: false, commits: [{ id: "aaaaaaa", subject: "Incomplete fix" }] },
};
const review = { ...plan, proposed: [kept, proposal("b")] };

function setup(value: CleanupPlan = review) {
  const source = createMockSource({
    projects: [project("p1", "Repo")],
    sessions: [session("a"), session("b")],
  });
  const check = vi.spyOn(source, "cleanupPlan").mockResolvedValue(ok(value));
  const clean = vi.spyOn(source, "cleanUp");
  const { user } = renderApp({ source });
  return { source, check, clean, user };
}

async function start() {
  await act(async () => {
    expect(runCommand(command)).toBe(true);
  });
  await screen.findByRole("dialog", { name });
}

afterEach(() => vi.useRealTimers());

test("the keyboard hands focus from the palette to Cancel and back to the original control", async () => {
  const { user, check, clean } = setup();
  const trigger = screen.getByRole("button", { name: "Search" });
  trigger.focus();
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
  await user.keyboard("clean up worktrees{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  expect(check).toHaveBeenCalledTimes(1);
  const first = remove("Session a");
  first.focus();
  await user.keyboard(" ");
  expect(checked(first)).toBe("false");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(clean).not.toHaveBeenCalled();
});

test("the Worktrees page keeps Settings open, drops cancelled plans and restores the button after Escape and Close", async () => {
  const { user, check, clean } = setup();
  const late = deferred<Outcome<CleanupPlan>>();
  check.mockReturnValueOnce(late.promise).mockResolvedValueOnce(ok({ ...plan, proposed: [] }));
  act(() => openSettings("worktrees"));
  const opener = await screen.findByRole("button", { name: command.title });
  await user.click(opener);
  expect(await screen.findByText("Checking worktrees…")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(check.mock.calls[0]![0]?.aborted).toBe(true);
  await user.keyboard("{Enter}");
  await screen.findByText("No worktree is ready to clean up.");
  await act(async () => late.resolve(ok(review)));
  expect(dialog().textContent).not.toContain("Session a");
  await user.click(within(dialog()).getByText("Close"));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(screen.getByRole("dialog", { name: "Worktrees" })).toBeTruthy();
  expect(clean).not.toHaveBeenCalled();
});

test("an empty plan still explains every skip and the forge warning", async () => {
  const reasons = {
    working: "Working or needs you",
    starting: "Starting",
    recent: "Used in the last hour",
    terminal: "Open terminal",
    changes: "Uncommitted changes",
    operation: "Git operation in progress",
    locked: "Worktree locked",
    submodules: "Checked-out submodule",
    not_on_branch: "HEAD is off the recorded branch",
    nested_repository: "Nested repository",
    check_failed: "Check failed",
    not_checked: "Not checked this time",
  };
  const skipped = Object.keys(reasons).map((reason, i) => ({
    session: i === 0 ? "a" : String(i),
    branch: "branch-" + i,
    reason: reason as keyof typeof reasons,
    message: "note\n" + i,
  }));
  const { user } = setup({
    ...plan,
    proposed: [],
    skipped,
    skippedCount: 35,
    forge: "unreachable",
    forgeMessage: "Failed\tforge",
  });
  await start();
  const text = dialog().textContent;
  for (const part of [
    "No worktree is ready to clean up.",
    "Not proposed (35)",
    "Showing 12",
    "Session a · branch-0",
    "note\\n9",
    "note\\n10",
    "Failed\\tforge",
    "recently merged pull request",
    ...Object.values(reasons),
  ])
    expect(text).toContain(part);
  expect(within(dialog()).queryByRole("checkbox")).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name })).toBeNull();
});

test("the report orders evidence, caps titles by code point and reveals hidden characters in labels, paths and commits", async () => {
  const long = "🐋".repeat(99) + "\u202e";
  const { source } = setup({
    ...plan,
    proposed: [
      {
        ...kept,
        why: "idle",
        evidence: { lastUsed: T0 },
        branch: "ws/\u200bbranch",
        folder: "/tree\nfolder",
        unpushed: {
          count: 1000,
          more: true,
          commits: Array.from({ length: 10 }, (_, i) => ({
            id: "aaaaaa" + i,
            subject: "Subject\t" + i,
          })),
        },
      },
      { ...proposal("b"), present: false, evidence: { kind: "pullRequest", number: 123 } },
      proposal("missing"),
    ],
  });
  act(() =>
    source.put({
      sessions: [session("a", { title: long + "overflow" }), session("b", { title: "" })],
    }),
  );
  await start();
  expect(within(dialog()).getAllByRole("checkbox")[0]).toBe(remove("topic/b"));
  expect(remove("🐋".repeat(99) + "[U+202E]")).toBeTruthy();
  expect(box("Also delete the branch ws/[U+200B]branch")).toBeTruthy();
  expect(dialog().querySelectorAll("[data-hidden-character]").length).toBeGreaterThanOrEqual(3);
  expect(dialog().textContent).not.toContain("overflow");
  for (const text of [
    "Idle after 23 days",
    "Local refs may be stale",
    "never fetches",
    "ignored files",
    "close the agent",
    "Session history stays",
    "Repo",
    "Unknown project",
    "more than 1,000",
    "Subject\\t9",
    "/tree\\nfolder",
    "Last used " + new Date(T0).toLocaleString(),
    "Pull request #123 merged",
    "Merged into origin/main",
    "already gone",
    "try to delete",
    "stays by default",
    "can lose these commits",
  ])
    expect(dialog().textContent).toContain(text);
});

test("only the two reviewed sets are sent once, the branch tick clears, dismissal is blocked and results follow ids", async () => {
  const items = [kept, ...["b", "c", "d", "e", "f"].map(proposal)];
  const { source, user, clean } = setup({ ...plan, proposed: items });
  const pending = deferred<Outcome<{ results: CleanupResult[] }>>();
  clean.mockReturnValueOnce(pending.promise);
  await start();
  expect(checked(deleting())).toBe("false");
  expect(dialog().textContent).toContain("remote-tracking branch (1)");
  expect(button("Remove 6 worktrees").disabled).toBe(false);
  await user.click(deleting());
  await user.click(remove("Session a"));
  expect(checked(deleting())).toBe("false");
  expect(deleting().hasAttribute("data-disabled")).toBe(true);
  await user.click(remove("Session a"));
  expect(checked(deleting())).toBe("false");
  await user.click(deleting());
  await user.click(remove("Session b"));
  const submit = button("Remove 5 worktrees");
  act(() => {
    submit.click();
    submit.click();
  });
  expect(clean).toHaveBeenCalledExactlyOnceWith({
    plan: "opaque/plan",
    remove: ["a", "c", "d", "e", "f"],
    deleteBranches: ["a"],
  });
  expect(within(dialog()).getAllByText("Removing…")).toHaveLength(5);
  expect(remove("Session b").closest("li")?.textContent).not.toContain("Removing");
  for (const control of within(dialog()).getAllByRole("checkbox"))
    expect(control.hasAttribute("data-disabled")).toBe(true);
  expect(button("Cancel").disabled).toBe(true);
  await user.keyboard("{Escape}{Control>}k{/Control}");
  await user.click(button("Close"));
  expect(dialog()).toBeTruthy();
  act(() =>
    source.put({ sessions: [session("a", { worktree: { branch: "topic/a", state: "removed" } })] }),
  );
  await act(async () =>
    pending.resolve(
      ok({
        results: [
          { session: "f", outcome: "not_started" },
          { session: "e", outcome: "refused", code: "busy", message: "Busy\nnow" },
          { session: "d", outcome: "changed" },
          { session: "c", outcome: "removed", branchDeleted: false, folderLeft: true },
          { session: "a", outcome: "removed", branchDeleted: true, folderLeft: false },
        ],
      }),
    ),
  );
  const row = (title: string) => remove(title).closest("li")!.textContent;
  expect(within(dialog()).getAllByText("Removed")).toHaveLength(2);
  expect(row("Session a")).toContain("Branch deleted");
  expect(row("Session b")).not.toContain("Removed");
  expect(row("topic/c")).toContain("Branch not deleted");
  expect(row("topic/c")).toContain("Files remain");
  expect(row("topic/d")).toContain("Changed since the check. Make the plan again");
  expect(row("topic/e")).toContain("Not removed. Busy\\nnow");
  expect(row("topic/f")).toContain("Not started. Time ran out");
  expect(button(again)).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name })).toBeNull();
});

test("an empty selection cannot submit and an expired plan starts over without either choice", async () => {
  useFakeClock();
  const { user, clean, check } = setup();
  clean
    .mockResolvedValueOnce(failed("Plan expired", "invalid_params"))
    .mockResolvedValueOnce(ok({ results: [{ session: "a", outcome: "changed" }] }));
  await start();
  await user.click(remove("Session a"));
  await user.click(remove("Session b"));
  expect(button("Remove 0 worktrees").disabled).toBe(true);
  fireEvent.click(button("Remove 0 worktrees"));
  expect(clean).not.toHaveBeenCalled();
  await user.click(remove("Session a"));
  await user.click(deleting());
  vi.setSystemTime(T0 + 11 * minute);
  await user.click(button("Remove 1 worktree"));
  expect(dialog().textContent).toContain("Plan expired");
  expect(dialog().textContent).not.toContain("unknown");
  check.mockResolvedValueOnce(ok({ ...review, plan: "fresh" }));
  await user.click(button(again));
  expect(checked(deleting())).toBe("false");
  expect(checked(remove("Session b"))).toBe("true");
  expect(document.activeElement).toBe(button("Cancel"));
  await user.click(button("Remove 2 worktrees"));
  expect(clean).toHaveBeenLastCalledWith({ plan: "fresh", remove: ["a", "b"], deleteBranches: [] });
  expect(remove("Session b").closest("li")?.textContent).toContain("outcome is unknown");
  await user.click(button(again));
  expect(check).toHaveBeenCalledTimes(3);
  expect(clean).toHaveBeenCalledTimes(2);
});

test("an unsupported server explains cleanup is missing and offers only Close", async () => {
  const { user, check } = setup();
  check.mockResolvedValueOnce(failed("Unknown\nmethod", "unknown_method"));
  await start();
  expect(dialog().textContent).toContain("Unknown\\nmethod");
  expect(dialog().textContent).toContain("does not support worktree cleanup");
  expect(within(dialog()).queryByText(again)).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name })).toBeNull();
});

test("sample cleanup publishes both removals, shows a change and refreshes the plan", async () => {
  const source = createMockSource({ ...sampleSet(T0), scripts: [] });
  const { user } = renderApp({ source });
  await start();
  await user.click(button("Remove 3 worktrees"));
  expect(within(dialog()).getAllByText("Removed")).toHaveLength(2);
  expect(dialog().textContent).toContain("Changed since the check");
  await user.click(button(again));
  expect(button("Remove 1 worktree")).toBeTruthy();
  expect(remove("Tune CI cache keys")).toBeTruthy();
});

test.each(["checking", "review", "removing"] as const)(
  "a machine switch and return while %s discards the plan even with identical session ids",
  async (phase) => {
    const entities = [sessionEntity("a", 1)];
    const { source, fake } = await liveSource({ entities });
    const { user } = renderApp({ source });
    await start();
    expect(dialog().textContent).toContain("forge");
    if (phase !== "checking")
      await act(async () => fake.replyTo("worktrees.cleanupPlan", result(plan)));
    if (phase === "removing") await user.click(button("Remove 1 worktree"));
    await act(async () => {
      fake.setState(connectedState(2, "1", [], "remote"));
      fake.subscribed(2, {
        epoch: "e2",
        seq: 1,
        reset: true,
        entities: [machine("remote", 1), ...entities],
      });
    });
    expect(dialog().textContent).toContain("connection to the server was lost");
    expect(dialog().textContent).not.toContain(again);
    expect(dialog().textContent?.includes("outcome is unknown")).toBe(phase === "removing");
    await act(async () => {
      await restart(fake, entities, "e3", 3);
      if (phase === "checking") fake.replyTo("worktrees.cleanupPlan", result(plan));
      if (phase === "removing")
        fake.replyTo(
          "worktrees.cleanUp",
          result({ results: [{ session: "a", outcome: "changed" }] }),
        );
    });
    expect(button(again)).toBeTruthy();
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    expect(fake.waiting().filter((method) => method.startsWith("worktrees."))).toEqual([]);
    await user.click(button(again));
    await act(async () =>
      fake.replyTo("worktrees.cleanupPlan", result({ ...plan, plan: "new" }, 3)),
    );
    expect(checked(remove("Title a"))).toBe("true");
  },
);

test.each(["checking", "review", "removing"] as const)(
  "disconnecting during %s invalidates pending work, even across reconnect",
  async (phase) => {
    const entities = [sessionEntity("a", 1)];
    const { source, fake } = await liveSource({ entities });
    const clean = vi.spyOn(source, "cleanUp");
    const { user } = renderApp({ source });
    await start();
    if (phase !== "checking")
      await act(async () => fake.replyTo("worktrees.cleanupPlan", result(plan)));
    if (phase === "removing") await user.click(button("Remove 1 worktree"));
    act(() => fake.setState({ state: "connecting", ...onLocal }));
    expect(command.available()).toBe(false);
    expect(dialog().textContent).toContain("connection to the server was lost");
    expect(dialog().textContent).not.toContain(again);
    await act(async () => {
      await restart(fake, entities);
      if (phase === "checking") fake.replyTo("worktrees.cleanupPlan", result(plan));
      if (phase === "removing")
        fake.replyTo(
          "worktrees.cleanUp",
          result({ results: [{ session: "a", outcome: "changed" }] }),
        );
    });
    expect(button(again)).toBeTruthy();
    expect(dialog().textContent?.includes("outcome is unknown")).toBe(phase === "removing");
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    expect(clean).toHaveBeenCalledTimes(phase === "removing" ? 1 : 0);
  },
);

test("a timed-out removal never retries and a new plan may be requested", async () => {
  const { source, fake } = await liveSource({ entities: [sessionEntity("a", 1)] });
  const { user } = renderApp({ source });
  await start();
  await act(async () =>
    fake.replyTo("worktrees.cleanupPlan", { outcome: "failure", reason: "timeout" }),
  );
  expect(dialog().textContent).toContain("did not answer in time");
  expect(dialog().textContent).not.toContain("outcome is unknown");
  await user.click(button(again));
  await act(async () => fake.replyTo("worktrees.cleanupPlan", result(plan)));
  await user.click(button("Remove 1 worktree"));
  await act(async () =>
    fake.replyTo("worktrees.cleanUp", { outcome: "failure", reason: "timeout" }),
  );
  expect(dialog().textContent).toContain("did not answer in time");
  expect(dialog().textContent).toContain("outcome is unknown");
  await user.click(button(again));
  expect(fake.waiting().filter((method) => method.startsWith("worktrees."))).toEqual([
    "worktrees.cleanupPlan",
  ]);
});

test("replacing the source and switching back drops a late removal response", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const replacement = createMockSource({ projects: [], sessions: [] });
  const target = { source, connection: source.getConnection() };
  const check = vi.spyOn(source, "cleanupPlan").mockResolvedValue(ok(plan));
  const pending = deferred<Outcome<{ results: CleanupResult[] }>>();
  vi.spyOn(source, "cleanUp").mockReturnValueOnce(pending.promise);
  const frame = (current: SessionSource) => (
    <SourceProvider source={current}>
      <TooltipProvider>
        <CleanupDialog target={target} focus={() => true} close={() => {}} />
      </TooltipProvider>
    </SourceProvider>
  );
  const { rerender } = render(frame(source));
  fireEvent.click(await screen.findByText("Remove 1 worktree"));
  rerender(frame(replacement));
  expect(dialog().textContent).toContain("outcome is unknown");
  rerender(frame(source));
  await act(async () => pending.resolve(ok({ results: [{ session: "a", outcome: "changed" }] })));
  expect(dialog().textContent).toContain("outcome is unknown");
  expect(check).toHaveBeenCalledTimes(1);
});

test("the connection is checked again at dispatch, before a change notification", async () => {
  const { source, clean } = setup();
  await start();
  const submit = button("Remove 2 worktrees");
  vi.spyOn(source, "getConnection").mockReturnValue({ source: "sample" });
  fireEvent.click(submit);
  expect(clean).not.toHaveBeenCalled();
});

test("a full plan shows the truncated skip list and sends all 100 distinct sessions without changing the plan id", async () => {
  const proposed = Array.from({ length: 100 }, (_, i) => proposal("session/" + i));
  const skipped = Array.from({ length: 500 }, (_, i) => ({
    session: "skip" + i,
    branch: "branch-" + i,
    reason: "working" as const,
    message: "Working",
  }));
  const id = "🐋".repeat(200);
  const { clean } = setup({ ...plan, plan: id, proposed, skipped, skippedCount: 640 });
  clean.mockResolvedValueOnce(
    ok({ results: proposed.map(({ session }) => ({ session, outcome: "changed" })) }),
  );
  await start();
  const root = dialog();
  expect(root.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(100);
  expect(root.textContent).toContain("Not proposed (640)");
  expect(root.textContent).toContain("Showing 500");
  expect(root.textContent).toContain("branch-499");
  await act(async () => within(root).getByText("Remove 100 worktrees").click());
  expect(clean).toHaveBeenCalledExactlyOnceWith({
    plan: id,
    remove: proposed.map((item) => item.session),
    deleteBranches: [],
  });
  expect(within(root).getAllByText("Changed since the check. Make the plan again")).toHaveLength(
    100,
  );
});

test("archived names fill gaps only and later directory titles take precedence", async () => {
  const { source, fake } = await liveSource({ entities: [sessionEntity("a", 1)] });
  const retain = vi.spyOn(source, "retain");
  renderApp({ source });
  retain.mockClear();
  await start();
  await act(async () =>
    fake.replyTo(
      "worktrees.cleanupPlan",
      result({ ...plan, proposed: [proposal("a"), proposal("archived"), proposal("gone")] }),
    ),
  );
  expect(fake.requests.find((r) => r.method === "sessions.get")?.params).toEqual({
    sessions: ["archived", "gone"],
  });
  await act(async () =>
    fake.replyTo(
      "sessions.get",
      result({
        epoch: "e1",
        sessions: [sessionEntity("archived", 1, { title: "Old title", archivedAt: 100 })],
        missing: ["gone"],
      }),
    ),
  );
  expect(remove("Title a")).toBeTruthy();
  expect(remove("Old title")).toBeTruthy();
  expect(remove("topic/gone")).toBeTruthy();
  act(() => fake.changed(1, "e1", 1, 2, [sessionEntity("archived", 2, { title: "New title" })]));
  expect(remove("New title")).toBeTruthy();
  expect(retain).not.toHaveBeenCalled();
  expect(source.getState()?.archived.loaded).toBe(false);
});

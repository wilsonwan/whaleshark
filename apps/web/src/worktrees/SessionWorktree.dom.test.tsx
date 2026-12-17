import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { draftFor, uploaded } from "../composer/drafts";
import type { WorktreeCheck } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, deferred, openSession, queueEntry } from "../test/agents";
import { renderApp } from "../test/app";
import { needing, project, session } from "../test/sessions";

const branch = "test\u200fbranch";
const branchButton = () => screen.getByRole("button", { name: "Branch test[U+200F]branch" });
const row = () => screen.getByRole("button", { name: /^Session a,/ });
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const task = (state: "ready" | "missing" | "removed") =>
  session("a", { worktree: { state, branch } });
test("a worktree has a labelled branch and copyable details, preserving the row description", async () => {
  const entry = task("ready");
  entry.pullRequest = { number: 12, state: "open", checks: "passed", failed: 0, pending: 0 };
  const source = createAgentSource({ sessions: [entry] });
  const read = source.worktreeDetails.bind(source);
  let failNext = false;
  const details = vi.spyOn(source, "worktreeDetails").mockImplementation(async (id) => {
    if (!failNext) return read(id);
    failNext = false;
    return failed("No details");
  });
  const { user } = renderApp({ source });
  await openSession();
  const description = document.getElementById(row().getAttribute("aria-describedby")!)?.textContent;
  expect(description).toContain("pull request 12, open, checks passed");
  expect(description).toContain("Worktree · test[U+200F]branch");
  expect(row().getAttribute("aria-label")).not.toContain("branch");
  expect(branchButton().textContent).toBe(branch);
  expect(branchButton().querySelector('[data-hidden-character="U+200F"]')).toBeTruthy();
  await user.click(branchButton());
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByText("Remove worktree…")).toBeTruthy();
  failNext = true;
  await user.click(within(menu).getByText("Worktree details"));
  const dialog = await screen.findByRole("dialog", { name: "Worktree details" });
  expect(dialog.textContent).toContain("No details");
  await user.click(button("Try again"));
  expect(details).toHaveBeenCalledWith("a");
  for (const value of [
    "/home/dev/.whaleshark/worktrees/a",
    "Session folder",
    branch,
    "origin/main",
    "a".repeat(40),
    "Ready",
    "Created",
  ])
    expect(dialog.textContent).toContain(value);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(branchButton()));
});
test("a missing worktree blocks button, Enter, Send now, steer and queue, keeps Stop and recovers on ready", async () => {
  const state = "missing";
  const source = createAgentSource({ sessions: [task(state)] });
  source.setQueue("a", [queueEntry("one")]);
  const { user } = renderApp({ source });
  await openSession();
  const now = await screen.findByRole("button", { name: "Send now" });
  expect(now.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(now);
  expect(source.unqueue).not.toHaveBeenCalled();
  expect(screen.getByRole("list", { name: "Queued messages" }).textContent).toContain(
    "Message one",
  );
  await user.type(message(), "hello{Enter}{Alt>}{Enter}{/Alt}");
  expect(button("Send").getAttribute("aria-description")).toContain(state);
  fireEvent.click(button("Send"));
  act(() =>
    source.put({ sessions: [session("a", { state: "working", worktree: { branch, state } })] }),
  );
  expect(button("Steer").getAttribute("aria-disabled")).toBe("true");
  await user.keyboard("{Enter}{Alt>}{Enter}{/Alt}");
  expect(source.send).not.toHaveBeenCalled();
  expect(button("Stop").disabled).toBe(false);
  await user.click(branchButton());
  const menu = await screen.findByRole("menu");
  expect(
    within(menu).getByRole("menuitem", { name: "Remove worktree…" }).getAttribute("aria-disabled"),
  ).toBe("true");
  await user.keyboard("{Escape}");
  act(() => source.put({ sessions: [task("ready")] }));
  await user.click(button("Send"));
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "hello", "start");
});
test("the removed notice opens New session on the same project", async () => {
  const source = createMockSource({
    projects: [project("p1"), project("p2")],
    sessions: [{ ...task("removed"), project: "p2" }],
  });
  const { user } = renderApp({ source });
  await openSession();
  const main = within(screen.getByRole("main"));
  await user.click(main.getByRole("button", { name: "New session" }));
  expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("p2");
});
test.each(["missing", "removed"] as const)(
  "a worktree_%s race restores attachments or keeps newer input",
  async (state) => {
    const source = createAgentSource({ sessions: [task("ready")] });
    const { user } = renderApp({ source });
    await openSession();
    const pending = deferred<Outcome<void>>();
    source.send.mockReturnValueOnce(pending.promise);
    const draft = draftFor("a", "local");
    act(() =>
      draft.update({
        chips: uploaded([{ id: "a", name: "note", kind: "file", size: 1, mediaType: null }]),
      }),
    );
    await user.type(message(), "first{Enter}");
    expect(source.send).toHaveBeenCalledWith("a", "first", "start", ["a"]);
    if (state === "removed") await user.type(message(), "later");
    await act(async () => pending.resolve(failed("Worktree gone", "worktree_" + state)));
    expect(await screen.findByText("Worktree gone")).toBeTruthy();
    expect(message().value).toBe(state === "removed" ? "later" : "first");
    expect(draft.read().chips).toHaveLength(state === "removed" ? 0 : 1);
  },
);
test("a worktree lost while taking a queued message keeps it in the draft", async () => {
  const source = createAgentSource({ sessions: [task("ready")] });
  source.setQueue("a", [queueEntry("one")]);
  const taking = deferred<Outcome<void>>();
  source.unqueue.mockReturnValueOnce(taking.promise);
  const { user } = renderApp({ source });
  await openSession();
  await user.click(await screen.findByRole("button", { name: "Send now" }));
  act(() => source.put({ sessions: [task("missing")] }));
  await act(async () => taking.resolve(ok(undefined)));
  expect(source.send).not.toHaveBeenCalled();
  expect(message().value).toBe("Message one");
});

describe("removing a worktree", () => {
  const tree = { branch: "topic", state: "ready" } as const;
  const task = session("a", { worktree: tree });
  const branch = () => screen.getByRole("button", { name: "Branch topic" });
  const row = () => screen.getByRole("button", { name: /^Session a,/ });
  const dialog = () => screen.getByRole("dialog", { name: "Remove worktree" });
  const button = (name: string) =>
    within(dialog()).getByRole<HTMLButtonElement>("button", { name });
  const tick = () =>
    within(dialog()).getByRole("checkbox", { name: "Also delete the branch topic" });
  const remove = "Remove worktree";
  const lose = "Remove and lose these changes";
  const commit = "a".repeat(40);
  const first = "1".repeat(64);
  const second = "2".repeat(64);
  function report(change: Partial<WorktreeCheck> = {}): WorktreeCheck {
    return {
      present: true,
      changed: { count: 0, paths: [] },
      untracked: { count: 0, paths: [] },
      ignoredChanged: { count: 0, paths: [] },
      unpushed: { count: 0, more: false, commits: [] },
      operation: null,
      locked: null,
      submodules: false,
      branch: { name: "topic", tip: commit, delete: true },
      head: commit,
      fingerprint: first,
      ...change,
    };
  }
  const unpushed = report({
    branch: { name: "topic", tip: commit, delete: false },
    unpushed: { count: 1, more: false, commits: [{ id: "1234", subject: "First" }] },
  });
  async function setup(check = report()) {
    const source = createAgentSource({ sessions: [task, session("b")] });
    const checks = vi.spyOn(source, "checkWorktree").mockResolvedValue(ok(check));
    const removes = vi.spyOn(source, "removeWorktree");
    const { user } = renderApp({ source });
    await openSession();
    const start = async () => {
      await user.click(branch());
      await user.click(await screen.findByRole("menuitem", { name: "Remove worktree…" }));
      await screen.findByRole("dialog", { name: "Remove worktree" });
    };
    return { source, checks, removes, user, start };
  }
  test("Cancel starts focused, Escape ignores a late check and returns focus, and a failed check retries", async () => {
    const { start, user, checks, removes } = await setup();
    const late = deferred<Outcome<WorktreeCheck>>();
    checks.mockReturnValueOnce(late.promise).mockResolvedValueOnce(failed("Cannot check"));
    await start();
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    expect(button(remove).disabled).toBe(true);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(branch()));
    await start();
    expect(await screen.findByText("Cannot check")).toBeTruthy();
    await act(async () => late.resolve(ok(unpushed)));
    expect(button(remove).disabled).toBe(true);
    await user.click(button("Try again"));
    expect(await screen.findByText("No changes reported")).toBeTruthy();
    expect(dialog().textContent).toContain("plans to delete");
    expect(dialog().textContent).toContain("agent and terminals");
    expect(dialog().textContent).toContain("nested ignored repositories");
    await user.click(button("Cancel"));
    expect(removes).not.toHaveBeenCalled();
  });
  test("only the displayed report's fingerprint and explicit tick are submitted once, even across an early directory change", async () => {
    const { source, start, user, removes } = await setup(unpushed);
    const late = deferred<Outcome<{ removed: true; folderLeft: true }>>();
    removes
      .mockResolvedValueOnce(
        ok({
          removed: false,
          check: {
            ...unpushed,
            fingerprint: second,
            unpushed: { count: 1, more: false, commits: [{ id: "abcd", subject: "New commit" }] },
          },
        }),
      )
      .mockReturnValueOnce(late.promise);
    await start();
    expect(dialog().textContent).toContain("plans to keep");
    expect(button(remove).disabled).toBe(false);
    expect(tick().getAttribute("aria-checked")).toBe("false");
    await user.click(tick());
    await user.click(button(lose));
    expect(removes).toHaveBeenCalledExactlyOnceWith("a", first, true);
    expect(
      await screen.findByText("The worktree changed since the check. Review it again."),
    ).toBeTruthy();
    expect(dialog().textContent).toContain("New commit");
    expect(tick().getAttribute("aria-checked")).toBe("false");
    await user.dblClick(button(remove));
    expect(removes).toHaveBeenCalledTimes(2);
    expect(removes).toHaveBeenLastCalledWith("a", second, false);
    expect(button(remove).disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(dialog()).toBeTruthy();
    act(() =>
      source.put({ sessions: [session("a", { worktree: { ...tree, state: "removed" } })] }),
    );
    await act(async () => late.resolve(ok({ removed: true, folderLeft: true })));
    expect(await screen.findByText(/Files remain at the worktree path/)).toBeTruthy();
    expect(screen.getByText(/This session's worktree was removed/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("the report covers all file lists, capped commits and a different HEAD, revealing controls", async () => {
    const paths = Array.from({ length: 20 }, (_, i) => "src/file" + i);
    const { start } = await setup({
      ...unpushed,
      head: "b".repeat(40),
      changed: { count: 21, paths },
      ignoredChanged: { count: 2, paths: [".env\tlocal", ".env"] },
      untracked: { count: 4, paths: ["new\u202e"] },
      unpushed: {
        count: 1000,
        more: true,
        commits: Array.from({ length: 10 }, (_, i) => ({ id: "abcd" + i, subject: "part\n" + i })),
      },
    });
    await start();
    const report = within(dialog());
    for (const name of [
      "Changed files (21)",
      "Changed ignored files (2)",
      "Untracked files (4)",
      "Unpushed commits (more than 1,000)",
    ])
      expect(report.getByRole("heading", { name })).toBeTruthy();
    for (const text of [
      "1 more",
      "3 more",
      "src/file19",
      ".env\\tlocal",
      "abcd9 part\\n9",
      commit,
      "b".repeat(40),
      "may not preserve",
    ])
      expect(dialog().textContent).toContain(text);
    expect(dialog().querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
    expect(button(lose).disabled).toBe(false);
  });
  test.each([
    [{ operation: "rebase" }, "rebase"],
    [{ locked: { reason: "" } }, "locked"],
  ] as const)("a blocker %j needs a clean report", async (change, text) => {
    const { start, checks, user } = await setup(report(change));
    await start();
    expect(dialog().textContent).toContain(text);
    expect(button(remove).disabled).toBe(true);
    checks.mockResolvedValueOnce(ok(report()));
    await user.click(button("Try again"));
    expect(button(remove).disabled).toBe(false);
  });
  test("a hold and a running turn block removal while reviewing, and a busy refusal keeps the report", async () => {
    const { source, removes, start, user } = await setup();
    await start();
    for (const current of [
      session("a", { state: "working", worktree: tree }),
      needing("a", "approval", undefined, { worktree: tree }),
    ]) {
      act(() => source.put({ sessions: [current] }));
      expect(button(remove).disabled).toBe(true);
      expect(dialog().textContent).toContain("The session is working");
    }
    act(() => source.put({ sessions: [task] }));
    for (const code of ["session_busy", "git_busy"]) {
      removes.mockResolvedValueOnce(failed(code, code));
      await user.click(button(remove));
      expect(dialog().textContent).toContain(code);
      expect(button(remove).disabled).toBe(false);
    }
  });
  test("an expired fingerprint requires a new check and fresh consent", async () => {
    const { removes, start, user, checks } = await setup(unpushed);
    removes.mockResolvedValueOnce(failed("Expired", "invalid_params"));
    await start();
    await user.click(tick());
    await user.click(button(lose));
    expect(dialog().textContent).toContain("Expired");
    expect(button(remove).disabled).toBe(true);
    await user.click(button("Try again"));
    expect(checks).toHaveBeenCalledTimes(2);
    expect(tick().getAttribute("aria-checked")).toBe("false");
  });
  test.each(["connection", "session"] as const)(
    "a change of %s discards the report",
    async (change) => {
      const { start, source, removes } = await setup();
      await start();
      if (change === "session") await openSession("b");
      else act(() => source.reconnect());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(removes).not.toHaveBeenCalled();
    },
  );
  test("the missing notice uses the check's presence independently of a missing branch", async () => {
    const { source, checks, user } = await setup({
      ...unpushed,
      branch: { name: "topic", tip: null, delete: false },
    });
    act(() =>
      source.put({ sessions: [session("a", { worktree: { ...tree, state: "missing" } })] }),
    );
    const action = () => screen.getByRole("button", { name: "Remove worktree…" });
    await user.click(action());
    expect(dialog().textContent).toContain("whole worktree");
    expect(dialog().textContent).toContain("recorded branch is gone");
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    expect(button(lose).disabled).toBe(false);
    await user.click(button("Cancel"));
    checks.mockResolvedValueOnce(ok(report({ present: false, head: null })));
    await user.click(action());
    expect(dialog().textContent).toContain("cannot identify");
    expect(dialog().textContent).toContain("leave any files");
    expect(dialog().textContent).toContain("plans to delete");
  });
  test("an archived row opens the same dialog and reports leftover files over another session", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [{ ...task, archivedAt: 1 }, session("b")],
    });
    const removeCall = vi
      .spyOn(source, "removeWorktree")
      .mockResolvedValue(ok({ removed: true, folderLeft: true }));
    const { user } = renderApp({ source });
    await openSession("b");
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    fireEvent.contextMenu(row());
    await user.click(await screen.findByRole("menuitem", { name: "Remove worktree…" }));
    await screen.findByText("No changes reported");
    await user.click(button(remove));
    expect(removeCall).toHaveBeenCalledExactlyOnceWith("a", "a".repeat(64), false);
    expect(await screen.findByText(/Files remain at the worktree path/)).toBeTruthy();
    expect(screen.getByRole("main").textContent).toContain("Session b");
  });

  test("a double-click on Remove and lose cannot confirm a replacement report", async () => {
    const { start, user, removes } = await setup(
      report({ changed: { count: 1, paths: ["before"] } }),
    );
    removes
      .mockResolvedValueOnce(
        ok({
          removed: false,
          check: report({ fingerprint: second, changed: { count: 1, paths: ["after"] } }),
        }),
      )
      .mockResolvedValueOnce(ok({ removed: true }));
    await start();
    await user.dblClick(button(lose));
    expect(removes).toHaveBeenCalledExactlyOnceWith("a", first, false);
    expect(await screen.findByText("after")).toBeTruthy();
    button(lose).focus();
    await user.keyboard("{Enter}");
    expect(removes).toHaveBeenCalledTimes(2);
    expect(removes).toHaveBeenLastCalledWith("a", second, false);
  });
});

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { WorktreeCheck } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { needing, project, session } from "../test/sessions";

const tree = { branch: "topic", state: "ready" } as const;
const task = session("a", { worktree: tree });
const branch = () => screen.getByRole("button", { name: "Branch topic" });
const row = () => screen.getByRole("button", { name: /^Session a,/ });
const dialog = () => screen.getByRole("dialog", { name: "Remove worktree" });
const button = (name: string) => within(dialog()).getByRole<HTMLButtonElement>("button", { name });
const tick = () => within(dialog()).getByRole("checkbox", { name: "Also delete the branch topic" });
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
  act(() => source.put({ sessions: [session("a", { worktree: { ...tree, state: "removed" } })] }));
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
  ]) {
    expect(report.getByRole("heading", { name }).closest("li")?.parentElement?.tagName).toBe("UL");
  }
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
test.each(["changed", "untracked", "ignoredChanged"] as const)(
  "a single %s file changes the consent label",
  async (field) => {
    const { start } = await setup(report({ [field]: { count: 1, paths: ["file"] } }));
    await start();
    expect(button(lose).disabled).toBe(false);
  },
);
test("unreachable HEAD can be lost without deleting the branch", async () => {
  const { start } = await setup({ ...unpushed, head: "b".repeat(40) });
  await start();
  expect(tick().getAttribute("aria-checked")).toBe("false");
  expect(button(lose)).toBeTruthy();
});
test.each([
  [{ operation: "rebase" }, "rebase"],
  [{ locked: { reason: "busy\u200b" } }, "busy"],
  [{ locked: { reason: "" } }, "locked"],
  [{ submodules: true }, "submodules"],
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
test.each(["connection", "session", "removed"] as const)(
  "a change of %s discards the report",
  async (change) => {
    const { start, source, removes } = await setup();
    await start();
    if (change === "session") await openSession("b");
    else
      act(() =>
        change === "removed"
          ? source.put({ sessions: [session("a", { worktree: { ...tree, state: "removed" } })] })
          : source.reconnect(),
      );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(removes).not.toHaveBeenCalled();
  },
);
test("the missing notice uses the check's presence independently of a missing branch", async () => {
  const { source, checks, user } = await setup({
    ...unpushed,
    branch: { name: "topic", tip: null, delete: false },
  });
  act(() => source.put({ sessions: [session("a", { worktree: { ...tree, state: "missing" } })] }));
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

test.each([remove, lose])(
  "a double-click on %s cannot confirm a replacement report",
  async (label) => {
    const original =
      label === lose ? report({ changed: { count: 1, paths: ["before"] } }) : report();
    const { start, user, removes } = await setup(original);
    const replacement = report({
      fingerprint: second,
      changed: { count: 1, paths: ["after"] },
    });
    removes
      .mockResolvedValueOnce(ok({ removed: false, check: replacement }))
      .mockResolvedValueOnce(ok({ removed: true }));
    await start();
    await user.dblClick(button(label));
    expect(removes).toHaveBeenCalledExactlyOnceWith("a", first, false);
    expect(await screen.findByText("after")).toBeTruthy();
    if (label === lose) {
      button(lose).focus();
      await user.keyboard("{Enter}");
    } else await user.click(button(lose));
    expect(removes).toHaveBeenCalledTimes(2);
    expect(removes).toHaveBeenLastCalledWith("a", second, false);
  },
);

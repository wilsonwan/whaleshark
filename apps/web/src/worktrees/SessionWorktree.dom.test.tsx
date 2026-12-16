import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { draftFor, uploaded } from "../composer/drafts";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, deferred, openSession, queueEntry } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

const branch = "test\u200fbranch";
const branchButton = () => screen.getByRole("button", { name: "Branch test[U+200F]branch" });
const row = () => screen.getByRole("button", { name: /^Session a,/ });
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const task = (state: "ready" | "missing" | "removed") =>
  session("a", { worktree: { state, branch } });
test.each(["ready", "missing", "removed"] as const)(
  "the %s worktree has a labelled branch and copyable details, preserving the row description",
  async (state) => {
    const entry = task(state);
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
    const description = document.getElementById(
      row().getAttribute("aria-describedby")!,
    )?.textContent;
    expect(description).toContain("pull request 12, open, checks passed");
    expect(description).toContain("Worktree · test[U+200F]branch");
    expect(row().getAttribute("aria-label")).not.toContain("branch");
    expect(branchButton().textContent).toBe(branch);
    expect(branchButton().querySelector('[data-hidden-character="U+200F"]')).toBeTruthy();
    await user.click(branchButton());
    const menu = await screen.findByRole("menu");
    expect(!!within(menu).queryByText("Remove worktree…")).toBe(state !== "removed");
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
      { ready: "Ready", missing: "Missing", removed: "Removed" }[state],
      "Created",
    ])
      expect(dialog.textContent).toContain(value);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(branchButton()));
  },
);
test.each(["missing", "removed"] as const)(
  "%s blocks button, Enter, Send now, steer and queue, keeps Stop and recovers on ready",
  async (state) => {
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
    expect(within(menu).queryByText("Remove worktree…") === null).toBe(state === "removed");
    if (state === "missing")
      expect(
        screen.getByRole("menuitem", { name: "Remove worktree…" }).getAttribute("aria-disabled"),
      ).toBe("true");
    await user.keyboard("{Escape}");
    act(() => source.put({ sessions: [task("ready")] }));
    await user.click(button("Send"));
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "hello", "start");
  },
);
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
test("a row action in flight disables both menus and the missing notice", async () => {
  const source = createAgentSource({ sessions: [task("missing")] });
  const held = deferred<Outcome<void>>();
  vi.spyOn(source, "pin").mockReturnValueOnce(held.promise);
  const { user } = renderApp({ source });
  await openSession();
  fireEvent.contextMenu(row());
  await user.click(await screen.findByRole("menuitem", { name: "Pin" }));
  expect(button("Remove worktree…").disabled).toBe(true);
  await user.click(branchButton());
  expect(
    (await screen.findByRole("menuitem", { name: "Worktree details" })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
  await user.keyboard("{Escape}");
  fireEvent.contextMenu(row());
  expect(
    (await screen.findByRole("menuitem", { name: "Remove worktree…" })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
  await act(async () => held.resolve(ok(undefined)));
});

test.each(["missing", "removed"] as const)(
  "Send now checks for a %s worktree before taking a queued message from a stale view",
  async (state) => {
    const source = createAgentSource({ sessions: [task("ready")] });
    source.setQueue("a", [queueEntry("one")]);
    renderApp({ source });
    await openSession();
    const now = await screen.findByRole("button", { name: "Send now" });
    expect(now.getAttribute("aria-disabled")).not.toBe("true");
    const current = source.getState()!;
    vi.spyOn(source, "getState").mockReturnValue({ ...current, sessions: [task(state)] });
    fireEvent.click(now);
    expect(source.unqueue).not.toHaveBeenCalled();
    expect(source.send).not.toHaveBeenCalled();
  },
);

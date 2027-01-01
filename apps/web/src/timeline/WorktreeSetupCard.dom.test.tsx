import type { WorktreeSetup } from "@whaleshark/protocol";
import { act, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { failed, ok, type ConnectionStatus } from "../sessions";
import * as terminals from "../terminals";
import { openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { connectedState } from "../test/server";
import { createMockSource, project, session, T0 } from "../test/sessions";

beforeEach(useFastClock);

const command = { name: "Install", line: "make install" };
function attempt(state: WorktreeSetup["state"] = "running", id = "one"): WorktreeSetup {
  return {
    attempt: id,
    state,
    command,
    ...(state !== "cancelled" && { terminal: "term-" + id }),
    started: Date.now() - 1600,
    ...(state !== "running" && { ended: Date.now() }),
    ...(state === "failed" && { exitCode: 3 }),
    steps: [
      { kind: "fetch", state: "skipped", reason: "Using a local base." },
      { kind: "checkout", state: "succeeded", elapsedMs: 86 },
      { kind: "copy", state: "succeeded", elapsedMs: 12 },
      { kind: "submodules", state: "skipped" },
      { kind: "setup", state, elapsedMs: 1400 },
      { kind: "agent", state: "succeeded", elapsedMs: 265 },
    ],
  };
}

const card = () => screen.queryByRole("region", { name: "Worktree setup" });
const button = (name: string) => within(card()!).getByRole("button", { name });
const tick = () => act(() => vi.advanceTimersByTimeAsync(1000));

async function show(initial: WorktreeSetup | null, older = false, cleanup = false) {
  const source = createMockSource({
    projects: [{ ...project("p1"), commands: [{ ...command, setup: true }] }],
    sessions: [session("a", { worktree: { branch: "topic", state: "ready" } })],
    timelines: {
      a: [
        { kind: "user", id: "first", text: "First task", time: T0 },
        {
          kind: "agent",
          id: "reply",
          author: "Agent",
          model: null,
          text: "First answer",
          streaming: false,
          time: T0 + 10,
        },
        { kind: "user", id: "next", text: "Next task", time: T0 + 20 },
        ...(cleanup
          ? [
              {
                kind: "notice" as const,
                id: "notice",
                cacheCleanup: "clean",
                time: T0 + 30,
                text: "Cleaned caches\nRecovery copy: example.tar.gz",
              },
            ]
          : []),
      ],
    },
  });
  const state = { setup: initial, output: ["old", "one", "two", "three", "four", "", ""] };
  const read = vi.spyOn(source, "worktreeSetup").mockImplementation(async () => ok(state.setup));
  const run = vi.spyOn(source, "setupAfterCleanup").mockImplementation(async () => {
    state.setup = { ...attempt("failed", "again"), cacheCleanup: "clean" };
    return ok(state.setup);
  });
  vi.spyOn(source, "cleanupSetup").mockImplementation(async () =>
    ok({ setup: state.setup, ...(!state.setup?.cacheCleanup && { pendingCleanup: "clean" }) }),
  );
  const output = vi.spyOn(source, "readTerminal").mockImplementation(async () => ok(state.output));
  const save = vi.spyOn(source, "setProjectChoices");
  const retry = vi.spyOn(source, "retryWorktreeSetup").mockImplementation(async (_, id) => {
    state.setup = {
      ...attempt("running", "two"),
      ...(cleanup && { cacheCleanup: "clean", ...(id === "one" && { fromStart: true }) }),
    };
    return ok(state.setup);
  });
  const cancel = vi.spyOn(source, "cancelWorktreeSetup").mockImplementation(async (_, id) => {
    state.setup = { ...attempt("cancelled", id), reason: "Setup was cancelled." };
    return ok(state.setup);
  });
  const connection = (id: number, supported: boolean): ConnectionStatus => ({
    source: "server",
    machine: "Computer",
    live: true,
    tooOld: false,
    state: connectedState(
      id,
      "1",
      supported
        ? ["worktree-setup", "folder-commands", "terminal-read", "worktree-cache-cleanup"]
        : [],
    ),
  });
  const subscriptions = new Set<() => void>();
  const status = vi.spyOn(source, "getConnection").mockReturnValue(connection(1, !older));
  vi.spyOn(source, "subscribeConnection").mockImplementation((listener) => {
    subscriptions.add(listener);
    return () => subscriptions.delete(listener);
  });
  const reconnect = async () =>
    act(async () => {
      status.mockReturnValue(connection(2, true));
      for (const refresh of subscriptions) refresh();
    });
  const { user } = renderApp({ source });
  await openSession();
  await screen.findByText("Next task");
  return { user, state, read, output, save, cancel, retry, reconnect, run };
}

test("the first message is followed by live setup, before the reply, with the right terminal and details", async () => {
  const { user, state, output, read } = await show(attempt());
  const region = card()!;
  const first = screen.getByText("First task");
  expect(first.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    region.compareDocumentPosition(screen.getByText("First answer")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(region).getByText("Preparing worktree")).toBeTruthy();
  expect(within(region).getByText("86ms")).toBeTruthy();
  expect(within(region).getByText("1.4s")).toBeTruthy();
  const tail = () => within(region).getByLabelText("Setup output").textContent;
  expect(tail()).toBe("one\ntwo\nthree\nfour");
  expect(output).toHaveBeenCalledWith("a", "term-one");
  state.output = ["one", "two", "three", "four", "five"];
  await tick();
  expect(tail()).toBe("two\nthree\nfour\nfive");
  await user.click(button("Details"));
  expect(region.textContent).toContain("topic");
  expect(region.textContent).toContain("origin/main");
  expect(region.textContent).toContain("/worktrees/a");
  expect(region.textContent).toContain(command.line);
  const opened = vi.spyOn(terminals, "showTerminal").mockImplementation(() => {});
  await user.click(button("Open terminal"));
  expect(opened).toHaveBeenCalledWith("term-one");
  opened.mockRestore();
  state.setup = attempt("succeeded");
  state.setup.steps[5] = { kind: "agent", state: "pending" };
  await tick();
  expect(card()?.textContent).toContain("Starting agent");
  state.setup = attempt("succeeded");
  await tick();
  expect(card()).toBeNull();
  const count = read.mock.calls.length;
  await tick();
  expect(read).toHaveBeenCalledTimes(count);
  expect(screen.getByText("First task")).toBeTruthy();
});

test.each(["failed", "cancelled"] as const)(
  "a waiting agent remains pending after setup is %s",
  async (outcome) => {
    const pending = (state: WorktreeSetup["state"]) => {
      const setup = attempt(state);
      setup.waitForSetup = true;
      setup.steps[5] = { kind: "agent", state: "pending" };
      return setup;
    };
    const { state } = await show(pending("running"));
    expect(card()?.textContent).toContain("The agent is waiting for setup.");
    state.setup = pending(outcome);
    await tick();
    expect(card()?.textContent).toContain("The agent has not started.");
    expect(card()?.textContent).toContain("Start agent pending");
    expect(button("Retry")).toBeTruthy();
    state.setup = pending("succeeded");
    await tick();
    expect(card()?.textContent).toContain("Starting agent");
    state.setup = attempt("succeeded");
    await tick();
    expect(card()).toBeNull();
  },
);

test("failure stays compact, reveals its output, and lets the person correct setup before retrying", async () => {
  const { user, state, retry, save } = await show(attempt("failed"));
  expect(card()?.textContent).toContain("Worktree setup failed");
  expect(card()?.textContent).toContain("The worktree is available.");
  expect(card()?.textContent).toContain("code 3");
  expect(card()?.textContent).toContain("The agent has already started.");
  expect(screen.queryByLabelText("Setup output")).toBeNull();
  await user.click(button("Details"));
  expect(screen.getByLabelText("Setup output").textContent).toContain("old");
  await user.click(button("Edit commands"));
  await user.click(button("Edit Install"));
  await user.type(within(card()!).getByLabelText("Command"), " all");
  await user.click(within(card()!).getByRole("switch", { name: "Run when creating a worktree" }));
  await user.click(button("Save"));
  expect(save).toHaveBeenCalledWith("p1", {
    expectedCommands: [{ ...command, setup: true }],
    commands: [{ name: "Install", line: "make install all", setup: true }],
  });
  retry.mockResolvedValueOnce(failed("Approval is gone."));
  await user.click(button("Retry"));
  expect(card()?.textContent).toContain("Approval is gone.");
  state.output = ["corrected"];
  await user.click(button("Retry"));
  expect(retry).toHaveBeenLastCalledWith("a", "one");
  expect(card()?.textContent).toContain("Preparing worktree");
  expect(await within(card()!).findByText("corrected")).toBe(screen.getByLabelText("Setup output"));
});

test("a failed refresh shows its error until the next snapshot arrives", async () => {
  const { read } = await show(attempt());
  read.mockResolvedValueOnce(failed("Could not read setup."));
  await tick();
  expect(card()?.textContent).toContain("Could not read setup.");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(card()?.textContent).not.toContain("Could not read setup.");
});

test("a delayed read from a previous attempt cannot replace the retry or its output", async () => {
  const { user, state, read } = await show(attempt("failed"));
  let reply!: () => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = () => resolve(ok(attempt("failed")));
      }),
  );
  await act(() => vi.advanceTimersByTimeAsync(3000));
  state.output = ["fresh"];
  await user.click(button("Retry"));
  await act(async () => reply());
  expect(screen.getByLabelText("Setup output").textContent).toBe("fresh");
  state.setup = attempt("succeeded", "two");
  await tick();
  expect(card()).toBeNull();
});

test("cancel warns about background services before retry, including after reconnect", async () => {
  const { user, state, cancel, retry, reconnect } = await show(attempt());
  await user.click(button("Cancel"));
  expect(cancel).toHaveBeenCalledWith("a", "one");
  const warning =
    "Setup was stopped. A service the command deliberately moved to the background may still be running.";
  const summary = `The worktree is available. ${warning} Check for it before retrying to avoid starting a second copy.`;
  const status = () => within(card()!).getByRole("status").textContent;
  expect(status()).toBe(summary);
  expect(screen.queryByRole("button", { name: "Open terminal" })).toBeNull();
  expect(screen.getByText("Next task")).toBeTruthy();
  state.setup = attempt("cancelled");
  await reconnect();
  expect(status()).toBe(summary);
  state.setup = { ...state.setup, reason: warning };
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(status()).toBe(summary);
  expect(retry).not.toHaveBeenCalled();
  await user.click(within(card()!).getByRole("button", { name: "Retry", description: summary }));
  expect(retry).toHaveBeenCalledWith("a", "one");
  expect(button("Cancel").hasAttribute("aria-describedby")).toBe(false);
  expect(card()?.textContent).not.toContain(warning);
});

test.each(["failed", "cancelled"] as const)(
  "another window can retry a %s setup while this conversation stays open",
  async (stateBefore) => {
    const { user, state, read, output, retry } = await show(attempt(stateBefore));
    if (stateBefore === "failed") {
      retry.mockResolvedValueOnce(failed("The command changed."));
      await user.click(button("Retry"));
      expect(card()?.textContent).toContain("The command changed.");
      await user.click(button("Details"));
      expect(screen.getByLabelText("Setup output").textContent).toContain("old");
    } else expect(output).not.toHaveBeenCalled();
    state.setup = attempt("running", "two");
    state.output = ["new output"];
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(card()?.textContent).toContain("Preparing worktree");
    expect(card()?.textContent).not.toContain("The command changed.");
    expect(button("Details").getAttribute("aria-expanded")).toBe("false");
    expect(output).toHaveBeenLastCalledWith("a", "term-two");
    expect(screen.getByLabelText("Setup output").textContent).toBe("new output");
    state.setup = attempt("succeeded", "two");
    await tick();
    expect(card()).toBeNull();
    const count = read.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(read).toHaveBeenCalledTimes(count);
  },
);

test.each(["succeeded", "failed", "cancelled"] as const)(
  "command edits survive a retry from another window (%s)",
  async (result) => {
    const { user, state, save, retry, cancel } = await show(attempt("failed"));
    await user.click(button("Edit commands"));
    await user.click(button("Edit Install"));
    const field = within(card()!).getByLabelText("Command");
    await user.type(field, " all");
    await user.click(within(card()!).getByRole("switch", { name: "Run when creating a worktree" }));
    state.setup = attempt("running", "two");
    state.output = ["new output"];
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByLabelText("Setup output").textContent).toBe("new output");
    expect(field.isConnected).toBe(true);
    if (result === "cancelled") {
      await user.click(button("Cancel setup"));
      expect(cancel).toHaveBeenCalledWith("a", "two");
    } else {
      state.setup = attempt(result, "two");
      await tick();
    }
    expect(within(card()!).getByDisplayValue("make install all")).toBe(field);
    if (result === "succeeded") expect(card()?.textContent).toContain("Worktree setup complete");
    else expect(button("Retry").hasAttribute("disabled")).toBe(true);
    expect(save).not.toHaveBeenCalled();
    await user.click(button("Save"));
    expect(save).toHaveBeenCalledWith("p1", {
      expectedCommands: [{ ...command, setup: true }],
      commands: [{ ...command, line: "make install all", setup: true }],
    });
    if (result === "succeeded") expect(card()).toBeNull();
    else {
      await user.click(button("Retry"));
      expect(retry).toHaveBeenCalledWith("a", "two");
    }
  },
);

test("no setup on an older connection, then the latest skipped attempt on reconnect", async () => {
  const { read, reconnect } = await show(
    {
      ...attempt("skipped"),
      terminal: undefined,
      reason: "The initiating agent needs full access.",
    },
    true,
  );
  expect(read).not.toHaveBeenCalled();
  expect(card()).toBeNull();
  await reconnect();
  expect(card()?.textContent).toContain("full access");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("no card or repeated reads without an attempt", async () => {
  const { read, output } = await show(null);
  await tick();
  expect(card()).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(output).not.toHaveBeenCalled();
});

test("a failed agent start does not keep successful setup spinning", async () => {
  const done = attempt("succeeded");
  done.steps[5] = { kind: "agent", state: "failed", reason: "The agent did not start." };
  const { read } = await show(done);
  expect(card()?.textContent).toContain("Setup complete. Agent did not start.");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  const count = read.mock.calls.length;
  await tick();
  expect(read).toHaveBeenCalledTimes(count);
});

test("retrying the original setup after cleanup keeps progress and failure above the collapsed notice", async () => {
  const { user, state, retry, run, output, reconnect } = await show(attempt("failed"), false, true);
  state.output = ["installing packages"];
  await user.click(button("Retry"));
  expect(retry).toHaveBeenCalledExactlyOnceWith("a", "one");
  expect(card()).not.toBeNull();
  expect(card()?.textContent).toContain("Preparing worktree");
  expect(card()?.textContent).not.toContain("The agent has already started.");
  expect(button("Cancel")).toBeTruthy();
  expect(await within(card()!).findByText("installing packages")).toBe(
    screen.getByLabelText("Setup output"),
  );
  expect(output).toHaveBeenCalledWith("a", "term-two");
  await reconnect();
  expect(card()?.textContent).toContain("Preparing worktree");
  state.setup = { ...attempt("failed", "two"), cacheCleanup: "clean", fromStart: true };
  await tick();
  expect(card()?.textContent).toContain("Worktree setup failed");
  await reconnect();
  expect(card()?.textContent).toContain("Worktree setup failed");
  expect(button("Retry")).toBeTruthy();
  expect(screen.queryByText(/Recovery copy/)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

test("expanding a cleanup offers setup once and a successful retry stays done after reconnect", async () => {
  const { user, run, retry, state, reconnect } = await show(attempt("succeeded"), false, true);
  expect(screen.queryByText(/Recovery copy/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Cleaned caches" }));
  screen.getByText(/Recovery copy/);
  expect(run).not.toHaveBeenCalled();
  await user.click(await screen.findByRole("button", { name: "Run setup again" }));
  expect(run).toHaveBeenCalledExactlyOnceWith("a", "clean");
  await screen.findByText("Worktree setup failed");
  await user.click(button("Retry"));
  expect(retry).toHaveBeenCalledWith("a", "again");
  state.setup = { ...attempt("succeeded", "two"), cacheCleanup: "clean" };
  await tick();
  await reconnect();
  expect(screen.queryByRole("button", { name: "Run setup again" })).toBeNull();
  expect(card()).toBeNull();
  expect(run).toHaveBeenCalledTimes(1);
});

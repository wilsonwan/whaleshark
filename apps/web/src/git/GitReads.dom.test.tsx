import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { session } from "../test/sessions";
import { showToolsTab } from "../shell/tools-tab";
import { resetCommitDrafts } from "./drafts";
import { openSession, startOpen } from "../test/git";

afterEach(() => {
  vi.useRealTimers();
  resetCommitDrafts();
});

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const button = (name: string) => within(tools()).getByRole("button", { name });
const loaded = () => screen.findByRole("button", { name: "Fetch" });
const reads = (git: { calls: readonly { action: string; session?: string }[] }) =>
  git.calls.filter((call) => call.action === "status").map((call) => call.session);

async function start(options: Parameters<typeof startOpen>[0] = {}) {
  const app = await startOpen(options);
  await loaded();
  return app;
}

describe("when the status is read", () => {
  test("when the view is shown, and again each time it is shown", async () => {
    const { git, user } = await start();
    expect(reads(git)).toEqual(["s1"]);
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    expect(screen.queryByRole("complementary", { name: "Tools" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1"]));
  });

  test("when the open session changes, for the new session", async () => {
    const { git } = await start();
    await openSession("s2");
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s2"]));
  });

  test("when the window gains focus", async () => {
    const { git } = await start();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1"]));
  });

  test("when the session's turn ends, and not when it starts or goes on", async () => {
    const { git, sessions } = await start();
    act(() => sessions.put({ sessions: [session("s1", { state: "working" })] }));
    await screen.findByText(/The agent is working in this folder/);
    expect(reads(git)).toEqual(["s1"]);
    act(() => sessions.put({ sessions: [session("s1", { state: "working", title: "Renamed" })] }));
    expect(reads(git)).toEqual(["s1"]);
    act(() => sessions.put({ sessions: [session("s1", { state: "idle" })] }));
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1"]));
    expect(screen.queryByText(/The agent is working in this folder/)).toBeNull();
  });

  test("when the app connects again, and not when the connection drops", async () => {
    const { git } = await start();
    act(() => git.setConnected(false));
    await screen.findByText("Not connected");
    expect(reads(git)).toEqual(["s1"]);
    act(() => git.setConnected(true));
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1"]));
    await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());
  });

  test("on Refresh", async () => {
    const { git, user } = await start();
    await user.click(button("Refresh"));
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1"]));
  });

  test("not after an action that returns the status", async () => {
    const { git, user } = await start();
    await user.click(button("Stage notes.txt"));
    await screen.findByRole("list", { name: "Staged, 4" });
    await user.click(button("Fetch"));
    await screen.findByText("Fetched.");
    expect(reads(git)).toEqual(["s1"]);
  });

  test("once after an action that returns no status", async () => {
    const { git, user } = await start();
    git.omitStatusAfterWrites(true);
    await user.click(button("Stage notes.txt"));
    await screen.findByRole("list", { name: "Staged, 4" });
    expect(reads(git)).toEqual(["s1", "s1"]);
  });

  test("once after an action that fails", async () => {
    const { git, user } = await start({
      options: { failures: [{ action: "fetch", code: "x", message: "No." }] },
    });
    await user.click(button("Fetch"));
    await screen.findByText("No.");
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1"]));
  });

  test("never on a timer: an hour passes and nothing is read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { git } = await start();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    });
    expect(reads(git)).toEqual(["s1"]);
  });

  test("several reasons at once start one read and at most one more", async () => {
    const { git } = await start();
    git.setHold(["status"]);
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
      button("Refresh").click();
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    expect(reads(git)).toHaveLength(2);
    act(() => git.pending()[0]!.release());
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    git.setHold([]);
    act(() => git.pending()[0]!.release());
    await act(async () => {});
    expect(reads(git)).toHaveLength(3);
    expect(git.pending()).toHaveLength(0);
  });

  test("when the window gains focus with the tools pane hidden, for the composer's branch", async () => {
    const { git, user } = await start();
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(reads(git)).toEqual(["s1", "s1"]);
    act(() => showToolsTab("git"));
    await waitFor(() => expect(reads(git)).toEqual(["s1", "s1", "s1"]));
  });
});

describe("a first read that is on its way", () => {
  test("is not repeated by what happens meanwhile, apart from one read after it", async () => {
    const { git } = await startOpen({ options: { hold: ["status"] } });
    await screen.findByText("Loading the Git status");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(git.pending()).toHaveLength(1);
    git.setHold([]);
    act(() => git.pending()[0]!.release());
    await loaded();
    await waitFor(() => expect(reads(git)).toHaveLength(2));
  });
});

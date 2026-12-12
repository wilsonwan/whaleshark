import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import type { QueueEntry } from "../sessions/data";
import {
  agentWith,
  allCapabilities,
  deferred,
  done,
  failure,
  openSession,
  queueEntry,
  startApp,
} from "../test/agents";
import { session } from "../test/sessions";
import { getDraft } from "./drafts";
import { fullTextLimit, rowTextLimit, waitingLine } from "./QueueList";

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const list = () => screen.queryByRole("list", { name: "Queued messages" });
const rows = () => within(list()!).getAllByRole("listitem");
const shown = () => list()?.textContent ?? "";
const rowText = (row: HTMLElement) => row.querySelector(".truncate")!.textContent;
const rowButton = (row: HTMLElement, name: string) => within(row).queryByRole("button", { name });

function start(
  entries: readonly QueueEntry[],
  state: "working" | "done" | "stopped" | "error" | "idle" = "done",
) {
  const app = startApp({
    sessions: [session("a", { state }), session("b", { state })],
    agents: [agentWith("sample-ready", allCapabilities)],
  });
  app.source.setQueue("a", entries);
  return app;
}

describe("the queue list", () => {
  test("is not drawn while the queue is empty", async () => {
    start([]);
    await openSession();
    expect(list()).toBeNull();
  });

  test("shows a steer row with no actions and a follow-up row with three, oldest first", async () => {
    start(
      [queueEntry("s1", "steer", "Go left"), queueEntry("f1", "follow-up", "Then test")],
      "working",
    );
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    const [steer, followUp] = rows();
    expect(steer!.textContent).toContain("Steering:");
    expect(steer!.textContent).toContain("Go left");
    expect(steer!.textContent).toContain("Waiting for the agent");
    expect(within(steer!).queryAllByRole("button")).toEqual([]);
    expect(followUp!.textContent).toContain("Follow-up:");
    expect(followUp!.textContent).toContain("Then test");
    expect(
      within(followUp!)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Edit", "Remove"]);
  });

  test("shows a kind the app does not know as a plain row with no actions", async () => {
    start([queueEntry("u1", "unknown", "From the future")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(rows()[0]!.textContent).toContain("Queued:");
    expect(within(rows()[0]!).queryAllByRole("button")).toEqual([]);
  });

  test("offers Send now only while no turn runs", async () => {
    const { source } = start([queueEntry("f1")], "done");
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(rowButton(rows()[0]!, "Send now")).not.toBeNull();
    for (const state of ["idle", "stopped", "error"] as const) {
      act(() =>
        source.put({ sessions: [session("a", { state, queue: { count: 1, version: 5 } })] }),
      );
      expect(rowButton(rows()[0]!, "Send now")).not.toBeNull();
    }
    for (const state of ["working"] as const) {
      act(() =>
        source.put({ sessions: [session("a", { state, queue: { count: 1, version: 6 } })] }),
      );
      expect(rowButton(rows()[0]!, "Send now")).toBeNull();
      expect(rowButton(rows()[0]!, "Edit")).not.toBeNull();
    }
  });

  test("draws a row's text as it is, with a hidden character made visible, and cut to a limit", async () => {
    const long = "x".repeat(rowTextLimit + 50);
    start([queueEntry("f1", "follow-up", "a‮b"), queueEntry("f2", "follow-up", long)]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(rows()[0]!.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    expect(rowText(rows()[1]!)).toBe(`${"x".repeat(rowTextLimit)}…`);
  });

  test("describes each row by its full text, cut to a limit", async () => {
    const long = `${"y".repeat(fullTextLimit)}tail`;
    start([queueEntry("f1", "follow-up", "Full text of one"), queueEntry("f2", "follow-up", long)]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    const [first, second] = rows();
    expect(first!.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(first!.getAttribute("aria-describedby")!)!.textContent).toBe(
      "Full text of one",
    );
    const description = document.getElementById(second!.getAttribute("aria-describedby")!)!;
    expect(description.textContent).toBe(`${"y".repeat(fullTextLimit)}…`);
  });

  test("shows its full text in a tooltip", async () => {
    const { user } = start([queueEntry("f1", "follow-up", "Hover to read all of this")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.hover(rows()[0]!.querySelector(".truncate")!);
    const tip = await screen.findByText("Hover to read all of this", {
      selector: ".floating-layer",
    });
    expect(tip).toBeTruthy();
  });

  test("is five rows high before it scrolls", async () => {
    start(Array.from({ length: 8 }, (_, index) => queueEntry(`f${index}`)));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(rows()).toHaveLength(8);
    expect(list()!.className).toContain("max-h-35");
    expect(list()!.className).toContain("overflow-y-auto");
  });

  test("says that queued messages wait when the state is stopped or error", async () => {
    const { source } = start([queueEntry("f1")], "stopped");
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(screen.getByText(waitingLine)).toBeTruthy();
    act(() =>
      source.put({ sessions: [session("a", { state: "error", queue: { count: 1, version: 9 } })] }),
    );
    expect(screen.getByText(waitingLine)).toBeTruthy();
    for (const state of ["done", "idle", "working"] as const) {
      act(() =>
        source.put({ sessions: [session("a", { state, queue: { count: 1, version: 9 } })] }),
      );
      expect(screen.queryByText(waitingLine)).toBeNull();
    }
  });

  test("does not say they wait when only a steer entry is queued", async () => {
    start([queueEntry("s1", "steer")], "stopped");
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(screen.queryByText(waitingLine)).toBeNull();
  });
});

describe("reading the queue", () => {
  test("reads when the session is shown and whenever its queue version changes", async () => {
    const { source } = start([queueEntry("f1")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(source.queue).toHaveBeenCalledTimes(1);
    expect(source.queue).toHaveBeenCalledWith("a");
    act(() => source.setQueue("a", [queueEntry("f1"), queueEntry("f2")]));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(source.queue).toHaveBeenCalledTimes(2);
    act(() => source.setQueue("a", []));
    await waitFor(() => expect(list()).toBeNull());
  });

  test("hides the list as soon as the session says its queue is empty", async () => {
    const { source } = start([queueEntry("f1")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    source.queue.mockReturnValue(new Promise(() => {}));
    act(() => source.put({ sessions: [session("a", { queue: { count: 0, version: 7 } })] }));
    expect(list()).toBeNull();
  });

  test("draws at most as many rows as a queue can hold", async () => {
    start(Array.from({ length: 25 }, (_, index) => queueEntry(`f${index}`)));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    expect(rows()).toHaveLength(20);
  });

  test("drops a reply that a newer version has passed", async () => {
    const { source } = start([queueEntry("old")]);
    const first = deferred<{ ok: true; value: readonly QueueEntry[] }>();
    source.queue.mockReturnValueOnce(first.promise);
    await openSession();
    act(() => source.setQueue("a", [queueEntry("new", "follow-up", "The newer entry")]));
    await waitFor(() => expect(shown()).toContain("The newer entry"));
    await act(async () =>
      first.resolve({ ok: true, value: [queueEntry("old", "follow-up", "The older entry")] }),
    );
    expect(shown()).not.toContain("The older entry");
    expect(shown()).toContain("The newer entry");
  });

  test("drops a reply for a session the user has left", async () => {
    const { source } = start([queueEntry("a1", "follow-up", "Belongs to a")]);
    source.setQueue("b", [queueEntry("b1", "follow-up", "Belongs to b")]);
    const slow = deferred<{ ok: true; value: readonly QueueEntry[] }>();
    source.queue.mockReturnValueOnce(slow.promise);
    await openSession("a");
    await openSession("b");
    await waitFor(() => expect(shown()).toContain("Belongs to b"));
    await act(async () =>
      slow.resolve({ ok: true, value: [queueEntry("a1", "follow-up", "Belongs to a")] }),
    );
    expect(shown()).not.toContain("Belongs to a");
    expect(shown()).toContain("Belongs to b");
  });

  test("shows a failed read above the entries it keeps", async () => {
    const { source } = start([queueEntry("f1", "follow-up", "Kept")]);
    await openSession();
    await waitFor(() => expect(shown()).toContain("Kept"));
    source.queue.mockResolvedValueOnce(failure("The server could not read the queue."));
    act(() => source.setQueue("a", [queueEntry("f1", "follow-up", "Kept"), queueEntry("f2")]));
    expect(await screen.findByText("The server could not read the queue.")).toBeTruthy();
    expect(shown()).toContain("Kept");
  });
});

describe("Edit", () => {
  test("takes the entry out of the queue and puts its text in the empty field, focused", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Rewrite me")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Edit")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    await waitFor(() => expect(field().value).toBe("Rewrite me"));
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe("Rewrite me".length);
    expect(getDraft("a")).toBe("Rewrite me");
    act(() => source.setQueue("a", []));
    await waitFor(() => expect(list()).toBeNull());
  });

  test("is disabled while the field holds text, and its tooltip says to empty the field", async () => {
    const { user, source } = start([queueEntry("f1")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.type(field(), "Draft");
    const edit = rowButton(rows()[0]!, "Edit")!;
    expect(edit.hasAttribute("data-disabled")).toBe(true);
    await user.click(edit);
    expect(source.unqueue).not.toHaveBeenCalled();
    await user.hover(edit);
    expect(await screen.findByText(/Empty the field first/)).toBeTruthy();
    await user.clear(field());
    expect(edit.hasAttribute("data-disabled")).toBe(false);
  });

  test("keeps what was typed while the entry was on its way out, after the entry's text", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Queued text")]);
    const out = deferred<ReturnType<typeof done>>();
    source.unqueue.mockReturnValueOnce(out.promise);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Edit")!);
    await user.type(field(), "typed meanwhile");
    await act(async () => out.resolve(done()));
    expect(field().value).toBe("Queued text\ntyped meanwhile");
  });

  test("says so when the entry was already sent, and puts nothing into the field", async () => {
    const { user, source } = start([queueEntry("f1")]);
    source.unqueue.mockResolvedValueOnce(failure("That message was already sent to the agent."));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Edit")!);
    expect(await screen.findByText("That message was already sent to the agent.")).toBeTruthy();
    expect(field().value).toBe("");
    expect(rows()).toHaveLength(1);
  });

  test("takes the entry out once for a double click", async () => {
    const { source } = start([queueEntry("f1")]);
    source.unqueue.mockReturnValue(new Promise(() => {}));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    const button = rowButton(rows()[0]!, "Edit")!;
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(source.unqueue).toHaveBeenCalledTimes(1);
  });
});

describe("Alt+Up", () => {
  const altUp = () => fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });

  test("does Edit for the newest follow-up in an empty field", async () => {
    const { source } = start([
      queueEntry("f1", "follow-up", "Older"),
      queueEntry("f2", "follow-up", "Newest"),
      queueEntry("s1", "steer", "A steer"),
    ]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    field().focus();
    altUp();
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f2");
    await waitFor(() => expect(field().value).toBe("Newest"));
  });

  test("does nothing with text in the field", async () => {
    const { user, source } = start([queueEntry("f1")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.type(field(), "Text");
    altUp();
    expect(source.unqueue).not.toHaveBeenCalled();
    expect(field().value).toBe("Text");
  });

  test("does nothing when only a steer entry is queued, or nothing is", async () => {
    const { source } = start([queueEntry("s1", "steer")], "working");
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    field().focus();
    altUp();
    act(() => source.setQueue("a", []));
    await waitFor(() => expect(list()).toBeNull());
    altUp();
    expect(source.unqueue).not.toHaveBeenCalled();
  });

  test("does nothing for a key held down, or with another modifier", async () => {
    const { source } = start([queueEntry("f1")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    field().focus();
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, repeat: true });
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, shiftKey: true });
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    expect(source.unqueue).not.toHaveBeenCalled();
  });

  test("does nothing while an input method composes text", async () => {
    const { source } = start([queueEntry("f1")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    field().focus();
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, isComposing: true });
    expect(source.unqueue).not.toHaveBeenCalled();
  });
});

describe("Send now", () => {
  test("takes the entry out, then sends its text with start", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Run this now")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    await waitFor(() =>
      expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Run this now", "start"),
    );
    expect(source.unqueue.mock.invocationCallOrder[0]).toBeLessThan(
      source.send.mock.invocationCallOrder[0]!,
    );
    expect(field().value).toBe("");
  });

  test("does not send when it could not take the entry out", async () => {
    const { user, source } = start([queueEntry("f1")]);
    source.unqueue.mockResolvedValueOnce(failure("That message was already sent to the agent."));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(await screen.findByText("That message was already sent to the agent.")).toBeTruthy();
    expect(field().readOnly).toBe(false);
    expect(source.send).not.toHaveBeenCalled();
  });

  test("puts the text into the field when the send fails, as another turn started meanwhile", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Too late")]);
    source.send.mockResolvedValueOnce(failure("The agent is busy with another reply."));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(await screen.findByText("The agent is busy with another reply.")).toBeTruthy();
    await waitFor(() => expect(field().value).toBe("Too late"));
  });

  test("takes the entry out once for a double click", async () => {
    const { source } = start([queueEntry("f1")]);
    source.unqueue.mockReturnValue(new Promise(() => {}));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    const button = rowButton(rows()[0]!, "Send now")!;
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(source.unqueue).toHaveBeenCalledTimes(1);
  });
});

describe("Remove", () => {
  test("takes the entry out of the queue, and the row goes when the source reports it", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Drop me"), queueEntry("f2")]);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Remove")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    expect(rows()).toHaveLength(2);
    act(() => source.setQueue("a", [queueEntry("f2")]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByText("Drop me")).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  test("shows a failure on the failure line and keeps the row", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Stays")]);
    source.unqueue.mockResolvedValueOnce(failure("The server could not remove it."));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.click(rowButton(rows()[0]!, "Remove")!);
    expect(await screen.findByText("The server could not remove it.")).toBeTruthy();
    expect(rows()).toHaveLength(1);
    expect(field().value).toBe("");
  });

  test("takes the entry out once for a double click", async () => {
    const { source } = start([queueEntry("f1")]);
    source.unqueue.mockReturnValue(new Promise(() => {}));
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    const button = rowButton(rows()[0]!, "Remove")!;
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(source.unqueue).toHaveBeenCalledTimes(1);
  });
});

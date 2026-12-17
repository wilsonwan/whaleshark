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
import { hoverForTooltip } from "../test/tooltip";
import { getDraft } from "./drafts";
import { fullTextLimit, rowTextLimit, waitingLine } from "./QueueList";

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const list = () => screen.queryByRole("list", { name: "Queued messages" });
const rows = () => within(list()!).getAllByRole("listitem");
const shown = () => list()?.textContent ?? "";
const rowButton = (row: HTMLElement, name: string) => within(row).queryByRole("button", { name });
const rowButtons = (row: HTMLElement) =>
  within(row)
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
const altUp = () => fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });

type State = "working" | "done" | "stopped" | "error" | "idle";

function start(entries: readonly QueueEntry[], state: State = "done") {
  const app = startApp({
    sessions: [session("a", { state }), session("b", { state })],
    agents: [agentWith("sample-ready", allCapabilities)],
  });
  app.source.setQueue("a", entries);
  return app;
}

async function openQueue() {
  await openSession();
  await screen.findByRole("list", { name: "Queued messages" });
}

describe("the queue list", () => {
  test("shows each kind of entry oldest first, with the actions and waiting line the session's state allows", async () => {
    const longRow = "x".repeat(rowTextLimit + 50);
    const longFull = `${"y".repeat(fullTextLimit)}tail`;
    const { source } = start(
      [
        queueEntry("s1", "steer", "Go left"),
        queueEntry("f1", "follow-up", "a‮b"),
        queueEntry("f2", "follow-up", longRow),
        queueEntry("f3", "follow-up", longFull),
        queueEntry("u1", "unknown", "From the future"),
      ],
      "working",
    );
    await openQueue();
    const [steer, hidden, long, longer, unknown] = rows();
    expect(steer!.textContent).toContain("Steering:");
    expect(steer!.textContent).toContain("Go left");
    expect(steer!.textContent).toContain("Waiting for the agent");
    expect(rowButtons(steer!)).toEqual([]);
    expect(hidden!.textContent).toContain("Follow-up:");
    expect(rowButtons(hidden!)).toEqual(["Edit", "Remove"]);
    expect(hidden!.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    expect(within(long!).getByText(`${"x".repeat(rowTextLimit)}…`)).toBeTruthy();
    const description = (row: HTMLElement) =>
      document.getElementById(row.getAttribute("aria-describedby")!)!.textContent;
    expect(description(long!)).toBe(longRow);
    expect(description(longer!)).toBe(`${"y".repeat(fullTextLimit)}…`);
    expect(unknown!.textContent).toContain("Queued:");
    expect(rowButtons(unknown!)).toEqual([]);
    expect(screen.queryByText(waitingLine)).toBeNull();

    const cases: [State, boolean][] = [
      ["done", false],
      ["idle", false],
      ["stopped", true],
      ["error", true],
      ["working", false],
    ];
    for (const [index, [state, waits]] of cases.entries()) {
      act(() =>
        source.put({
          sessions: [session("a", { state, queue: { count: 5, version: index + 9 } })],
        }),
      );
      expect(rowButton(rows()[1]!, "Send now") === null).toBe(state === "working");
      expect(rowButton(rows()[1]!, "Edit")).not.toBeNull();
      expect(screen.queryByText(waitingLine) !== null).toBe(waits);
    }

    act(() => source.setQueue("a", [queueEntry("s1", "steer")]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    act(() =>
      source.put({
        sessions: [session("a", { state: "stopped", queue: { count: 1, version: 20 } })],
      }),
    );
    expect(screen.queryByText(waitingLine)).toBeNull();
    field().focus();
    altUp();
    act(() => source.setQueue("a", []));
    await waitFor(() => expect(list()).toBeNull());
    altUp();
    expect(source.unqueue).not.toHaveBeenCalled();
  });

  test("a row's tooltip gives its full text, and Edit with text in the field is disabled and says why", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Hover to read all of this")]);
    await openQueue();
    const [rowText] = within(rows()[0]!).getAllByText("Hover to read all of this");
    expect(
      screen.queryByText("Hover to read all of this", { selector: ".floating-layer" }),
    ).toBeNull();
    await hoverForTooltip(rowText!);
    expect(
      screen.getByText("Hover to read all of this", { selector: ".floating-layer" }),
    ).toBeTruthy();

    await user.type(field(), "Draft");
    const edit = rowButton(rows()[0]!, "Edit")!;
    expect(edit.hasAttribute("data-disabled")).toBe(true);
    await user.click(edit);
    expect(source.unqueue).not.toHaveBeenCalled();
    await hoverForTooltip(edit);
    expect(screen.getByText(/Empty the field first/)).toBeTruthy();
    await user.clear(field());
    expect(edit.hasAttribute("data-disabled")).toBe(false);
  });
});

describe("reading the queue", () => {
  test("reads when the session is shown and when its queue version changes, keeping entries through a failed read", async () => {
    const { source } = start([queueEntry("f1", "follow-up", "Kept")]);
    await openQueue();
    expect(source.queue).toHaveBeenCalledExactlyOnceWith("a");
    act(() =>
      source.setQueue(
        "a",
        Array.from({ length: 25 }, (_, index) => queueEntry(`f${index}`)),
      ),
    );
    await waitFor(() => expect(rows()).toHaveLength(20));
    expect(source.queue).toHaveBeenCalledTimes(2);

    source.queue.mockResolvedValueOnce(failure("The server could not read the queue."));
    act(() => source.setQueue("a", [queueEntry("f1", "follow-up", "Kept")]));
    expect(await screen.findByText("The server could not read the queue.")).toBeTruthy();
    expect(rows()).toHaveLength(20);

    source.queue.mockReturnValue(new Promise(() => {}));
    act(() => source.put({ sessions: [session("a", { queue: { count: 0, version: 50 } })] }));
    expect(list()).toBeNull();
  });

  test("drops a reply that a newer version has passed, or that is for a session the user has left", async () => {
    const { source } = start([queueEntry("old")]);
    source.setQueue("b", [queueEntry("b1", "follow-up", "Belongs to b")]);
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

    const slow = deferred<{ ok: true; value: readonly QueueEntry[] }>();
    source.queue.mockReturnValueOnce(slow.promise);
    act(() => source.setQueue("a", [queueEntry("a1", "follow-up", "Belongs to a")]));
    await openSession("b");
    await waitFor(() => expect(shown()).toContain("Belongs to b"));
    await act(async () =>
      slow.resolve({ ok: true, value: [queueEntry("a1", "follow-up", "Belongs to a")] }),
    );
    expect(shown()).not.toContain("Belongs to a");
    expect(shown()).toContain("Belongs to b");
  });
});

describe("the row actions", () => {
  test("Edit takes the entry out of the queue and puts its text in the empty field, focused", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Rewrite me")]);
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    await waitFor(() => expect(field().value).toBe("Rewrite me"));
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe("Rewrite me".length);
    expect(getDraft("a")).toBe("Rewrite me");
    act(() => source.setQueue("a", []));
    await waitFor(() => expect(list()).toBeNull());
  });

  test("a row takes one action at a time, and Edit keeps what was typed while the entry was on its way out", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Queued text")]);
    const out = deferred<ReturnType<typeof done>>();
    source.unqueue.mockReturnValueOnce(out.promise);
    await openQueue();
    const [row] = rows();
    act(() => {
      fireEvent.click(rowButton(row!, "Edit")!);
      fireEvent.click(rowButton(row!, "Edit")!);
      fireEvent.click(rowButton(row!, "Send now")!);
      fireEvent.click(rowButton(row!, "Remove")!);
    });
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    await user.type(field(), "typed meanwhile");
    await act(async () => out.resolve(done()));
    expect(field().value).toBe("Queued text\ntyped meanwhile");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a failed Edit, Send now or Remove says why, keeps the row and puts nothing into the field", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Stays")]);
    source.unqueue
      .mockResolvedValueOnce(failure("That message was already sent to the agent."))
      .mockResolvedValueOnce(failure("The entry is gone."))
      .mockResolvedValueOnce(failure("The server could not remove it."));
    await openQueue();
    for (const [action, message] of [
      ["Edit", "That message was already sent to the agent."],
      ["Send now", "The entry is gone."],
      ["Remove", "The server could not remove it."],
    ]) {
      await user.click(rowButton(rows()[0]!, action!)!);
      expect(await screen.findByText(message!)).toBeTruthy();
      expect(rows()).toHaveLength(1);
      expect(field().value).toBe("");
      expect(field().readOnly).toBe(false);
    }
    expect(source.unqueue).toHaveBeenCalledTimes(3);
    expect(source.send).not.toHaveBeenCalled();
  });

  test("Alt+Up edits the newest follow-up from an empty field, and no other key or a held key does", async () => {
    const { user, source } = start([
      queueEntry("f1", "follow-up", "Older"),
      queueEntry("f2", "follow-up", "Newest"),
      queueEntry("s1", "steer", "A steer"),
    ]);
    await openQueue();
    await user.type(field(), "Text");
    altUp();
    expect(field().value).toBe("Text");
    await user.clear(field());
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, repeat: true });
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, shiftKey: true });
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, isComposing: true });
    expect(source.unqueue).not.toHaveBeenCalled();
    altUp();
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f2");
    await waitFor(() => expect(field().value).toBe("Newest"));
  });

  test("Send now takes the entry out, then starts a turn with its text, and returns the text when that fails", async () => {
    const { user, source } = start([
      queueEntry("f1", "follow-up", "Run this now"),
      queueEntry("f2", "follow-up", "Too late"),
    ]);
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    await waitFor(() =>
      expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Run this now", "start"),
    );
    expect(source.unqueue.mock.invocationCallOrder[0]).toBeLessThan(
      source.send.mock.invocationCallOrder[0]!,
    );
    expect(field().value).toBe("");

    source.send.mockResolvedValueOnce(failure("The agent is busy with another reply."));
    await user.click(rowButton(rows()[1]!, "Send now")!);
    expect(await screen.findByText("The agent is busy with another reply.")).toBeTruthy();
    await waitFor(() => expect(field().value).toBe("Too late"));
  });

  test("Remove takes the entry out, and the row goes when the source reports it", async () => {
    const { user, source } = start([queueEntry("f1", "follow-up", "Drop me"), queueEntry("f2")]);
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Remove")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1");
    expect(rows()).toHaveLength(2);
    act(() => source.setQueue("a", [queueEntry("f2")]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByText("Drop me")).toBeNull();
    expect(document.activeElement).toBe(field());
  });
});

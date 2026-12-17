import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  maxFindQueryLength,
  type FilesFindResult,
  type SessionsCommandsResult,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { QueueEntry } from "../sessions/data";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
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
import { renderApp } from "../test/app";
import { requestOf } from "../test/requests";
import { needing, openItem, project, session } from "../test/sessions";
import { hoverForTooltip } from "../test/tooltip";
import { getDraft } from "./drafts";
import { fullTextLimit, rowTextLimit, waitingLine } from "./QueueList";

const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };
const withSteer = agentWith("sample-ready", allCapabilities);
const withoutSteer = agentWith("sample-ready", { ...allCapabilities, steer: false });

function start(sessions: Session[] = [session("a", { title: "Alpha" })]) {
  const source = createMockSource({ projects: [project("p1")], sessions }, quietAgent);
  return { ...renderApp({ source }), source };
}

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => screen.queryByRole("button", { name });
const userMessages = () =>
  within(screen.getByRole("region", { name: "Conversation" }))
    .queryAllByRole("article", { name: "You" })
    .map((article) => article.textContent);

describe("sending", () => {
  test("Enter sends the text trimmed; the field empties at once and keeps focus", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await openSession();
    expect(field().placeholder).toBe("Send a message");
    await user.click(field());
    await user.keyboard("  Hi{Shift>}{Enter}{/Shift}yo {Shift>}{Enter}{/Shift}");
    expect(field().value).toBe("  Hi\nyo \n");
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledWith("a", "Hi\nyo", "start");
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    await waitFor(() => expect(userMessages()).toHaveLength(1));
    const message = screen.getByRole("article", { name: "You" });
    expect(message.textContent).toContain("Hiyo");
    expect(message.querySelector("br")).not.toBeNull();
  });

  test("an empty or blank field, Shift+Enter and a composing input method send nothing", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    await openSession();
    await user.click(field());
    await user.keyboard("{Enter}{Alt>}{Enter}{/Alt}");
    await user.keyboard("  {Shift>}{Enter}{/Shift} {Enter}{Alt>}{Enter}{/Alt}");
    expect(field().value).toBe("  \n ");
    await user.clear(field());
    await user.keyboard("a{Shift>}{Enter}{/Shift}bか");
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, keyCode: 229 });
    expect(field().value).toBe("a\nbか");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("Enter queues until the agents are listed, then steers a running turn and starts one when none runs; Alt+Enter always queues", async () => {
    const { user, source } = startApp({ sessions: [needing("a")], agents: [withSteer] });
    const listed = deferred<void>();
    const list = source.listAgents.getMockImplementation()!;
    source.listAgents.mockImplementationOnce(async (...args) => {
      await listed.promise;
      return list(...args);
    });
    await openSession();
    await user.type(field(), "N{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "N", "queue");
    await act(async () => listed.resolve());
    await user.type(field(), "L{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "L", "steer");
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    await user.type(field(), "R{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "R", "steer");
    await user.type(field(), "Q{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Q", "queue");
    expect(field().value).toBe("");
    for (const state of ["done", "idle"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      await user.type(field(), `${state}{Alt>}{Enter}{/Alt}`);
      expect(source.send).toHaveBeenLastCalledWith("a", state, "queue");
    }
    await user.type(field(), "G{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "G", "start");
    expect(source.send).toHaveBeenCalledTimes(7);
  });
});

describe("the send and stop buttons", () => {
  test("the send button shows with text, is named for what Enter does, sits left of Stop and sends once; Stop stops and says when it fails", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    const stop = vi.spyOn(source, "stop");
    await openSession();
    expect(button("Stop")).not.toBeNull();
    expect(button("Steer")).toBeNull();
    await user.type(field(), "  ");
    expect(button("Steer")).toBeNull();
    await user.type(field(), "Hi");
    const steer = button("Steer")!;
    expect(steer.compareDocumentPosition(button("Stop")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByText("Enter", { selector: "kbd" })).toBeNull();
    await hoverForTooltip(steer);
    const tip = screen.getByText("Enter", { selector: "kbd" });
    expect(tip.parentElement?.textContent).toBe("SteerEnter");
    await user.dblClick(steer);
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Hi", "steer");
    expect(button("Stop")).not.toBeNull();
    await user.type(field(), "C");
    for (const state of ["done", "idle", "stopped", "error"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      expect(button("Send")).not.toBeNull();
      expect(button("Stop")).toBeNull();
    }
    await user.click(button("Send")!);
    expect(source.send).toHaveBeenLastCalledWith("a", "C", "start");
    expect(document.activeElement).toBe(field());

    act(() => source.put({ sessions: [needing("a")] }));
    expect(button("Stop")).not.toBeNull();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    await user.click(button("Stop")!);
    expect(stop).toHaveBeenCalledWith("a");
    expect(button("Stop")).toBeNull();
    expect(document.activeElement).toBe(field());
    stop.mockResolvedValue(failed(appFailures.not_connected));
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    await user.click(button("Stop")!);
    const line = await screen.findByText(appFailures.not_connected);
    expect(line.closest('[aria-live="polite"]')).not.toBeNull();
  });

  test("the palette hands focus to the opened composer, offers Stop the agent only while it works or needs you, and settings later returns focus to the row", async () => {
    const { user, source } = start();
    async function openPalette() {
      await user.keyboard("{Control>}k{/Control}");
      const dialog = await screen.findByRole("dialog", { name: "Command palette" });
      const search = within(dialog).getByRole("combobox", {
        name: "Search commands and sessions",
      });
      await waitFor(() => expect(document.activeElement).toBe(search));
      return dialog;
    }
    async function paletteTitles() {
      const dialog = await openPalette();
      const titles = within(dialog)
        .getAllByRole("option")
        .map((option) => option.textContent);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      return titles;
    }
    const palette = await openPalette();
    await user.keyboard("Alpha");
    await user.click(await within(palette).findByRole("option", { name: /Alpha/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(field()));

    expect(await paletteTitles()).not.toContain("Stop the agent");
    act(() => source.put({ sessions: [needing("a", "approval", undefined, { title: "Alpha" })] }));
    expect(await paletteTitles()).toContain("Stop the agent");
    act(() => source.put({ sessions: [session("a", { title: "Alpha", state: "working" })] }));
    const stop = vi.spyOn(source, "stop");
    const dialog = await openPalette();
    await user.keyboard("stop agent");
    await user.click(within(dialog).getByRole("option", { name: "Stop the agent" }));
    expect(stop).toHaveBeenCalledWith("a");
    await waitFor(() =>
      expect(source.getState()!.sessions.find((entry) => entry.id === "a")?.state).toBe("stopped"),
    );

    const row = screen.getByRole("button", { name: /^Alpha,/ });
    await user.click(row);
    expect(document.activeElement).toBe(row);
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });
});

describe("a failed send", () => {
  const busy = "The session is busy with another turn";

  test("to an agent that cannot steer, Enter queues; a failure shows its message politely, puts the text back unless the user typed since, and goes on the next edit or send", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withoutSteer],
    });
    const replies: ReturnType<typeof deferred<Outcome<void>>>[] = [];
    source.send.mockImplementation(() => {
      const reply = deferred<Outcome<void>>();
      replies.push(reply);
      return reply.promise;
    });
    const failureLine = () => screen.queryByText(busy);
    await openSession();
    await user.type(field(), "Hi");
    expect(button("Queue")).not.toBeNull();
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Hi", "queue");
    expect(field().value).toBe("");
    await act(async () => replies[0]!.resolve(failed(busy, "busy")));
    expect(failureLine()!.closest('[aria-live="polite"]')).not.toBeNull();
    expect(field().value).toBe("Hi");
    expect(getDraft("a")).toBe("Hi");
    fireEvent.keyDown(field(), { key: "Enter", repeat: true });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, repeat: true });
    expect(source.send).toHaveBeenCalledTimes(1);
    await user.keyboard("!");
    expect(failureLine()).toBeNull();

    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Hi!", "queue");
    await user.keyboard("O");
    await act(async () => replies[1]!.resolve(failed(busy, "busy")));
    expect(failureLine()).not.toBeNull();
    expect(field().value).toBe("O");
    expect(getDraft("a")).toBe("O");

    await user.keyboard("{Enter}");
    expect(failureLine()).toBeNull();
    await act(async () => replies[2]!.resolve(ok(undefined)));
    expect(field().value).toBe("");
  });
});

describe("drafts", () => {
  test("what was typed comes back per session, stays when a request arrives, and goes when its session is removed", async () => {
    const { user, source } = start([session("a"), session("b", { state: "working" })]);
    await openSession("a");
    await user.type(field(), "A");
    await openSession("b");
    expect(field().value).toBe("");
    await user.type(field(), "B");
    await openSession("a");
    expect(field().value).toBe("A");
    await openSession("b");
    expect(field().value).toBe("B");
    await user.type(field(), "b");
    source.write("b", openItem(requestOf("approval", "b-r")));
    act(() => source.put({ sessions: [needing("b")] }));
    expect(await screen.findByRole("region", { name: "Run a command" })).toBeTruthy();
    expect(field().value).toBe("Bb");
    expect(document.activeElement).toBe(field());
    act(() => source.remove({ sessions: ["a"] }));
    expect(getDraft("a")).toBe("");
    expect(getDraft("b")).toBe("Bb");
  });

  test("sending takes the timeline to its end, and it follows", async () => {
    const { user, source } = start([session("a", { state: "done" })]);
    await openSession();
    const region = screen.getByRole("region", { name: "Conversation" });
    const sizes = { scrollHeight: 2000, clientHeight: 500 };
    let top = 0;
    Object.defineProperties(region, {
      scrollHeight: { configurable: true, get: () => sizes.scrollHeight },
      clientHeight: { configurable: true, get: () => sizes.clientHeight },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight));
        },
      },
    });
    region.scrollTop = 1500;
    fireEvent.scroll(region);
    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 300;
    fireEvent.scroll(region);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    await user.type(field(), "G{Enter}");
    expect(region.scrollTop).toBe(1500);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    sizes.scrollHeight = 2400;
    act(() => {
      source.write("a", { id: "late", kind: "user", text: "More", time: Date.now() });
    });
    await waitFor(() => expect(region.scrollTop).toBe(1900));
  });
});

describe("the queue", () => {
  const list = () => screen.queryByRole("list", { name: "Queued messages" });
  const rows = () => within(list()!).getAllByRole("listitem");
  const shown = () => list()?.textContent ?? "";
  const rowButton = (row: HTMLElement, name: string) => within(row).queryByRole("button", { name });
  const rowButtons = (row: HTMLElement) =>
    within(row)
      .queryAllByRole("button")
      .map((element) => element.getAttribute("aria-label"));
  const altUp = () => fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });

  type State = "working" | "done" | "stopped" | "error" | "idle";

  function startQueue(entries: readonly QueueEntry[], state: State = "done") {
    const app = startApp({
      sessions: [session("a", { state }), session("b", { state })],
      agents: [withSteer],
    });
    app.source.setQueue("a", entries);
    return app;
  }

  async function openQueue() {
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
  }

  test("shows each kind of entry oldest first, with the actions and waiting line the session's state allows", async () => {
    const longRow = "x".repeat(rowTextLimit + 50);
    const longFull = `${"y".repeat(fullTextLimit)}tail`;
    const { source } = startQueue(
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
    const { user, source } = startQueue([queueEntry("f1", "follow-up", "Hover to read all")]);
    await openQueue();
    const [rowText] = within(rows()[0]!).getAllByText("Hover to read all");
    const tooltip = () => screen.queryByText("Hover to read all", { selector: ".floating-layer" });
    expect(tooltip()).toBeNull();
    await hoverForTooltip(rowText!);
    expect(tooltip()).not.toBeNull();

    await user.type(field(), "D");
    const edit = rowButton(rows()[0]!, "Edit")!;
    expect(edit.hasAttribute("data-disabled")).toBe(true);
    await user.click(edit);
    expect(source.unqueue).not.toHaveBeenCalled();
    await hoverForTooltip(edit);
    expect(screen.getByText(/Empty the field first/)).toBeTruthy();
    await user.clear(field());
    expect(edit.hasAttribute("data-disabled")).toBe(false);
  });

  test("reads when the session is shown and when its queue version changes, keeping entries through a failed read", async () => {
    const { source } = startQueue([queueEntry("f1", "follow-up", "Kept")]);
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
    const { source } = startQueue([queueEntry("old")]);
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

  test("Edit takes the entry out once, and puts its text, before anything typed meanwhile, in the focused field", async () => {
    const { user, source } = startQueue([queueEntry("f1", "follow-up", "Queued")]);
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
    await user.type(field(), "t");
    await act(async () => out.resolve(done()));
    expect(field().value).toBe("Queued\nt");
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe("Queued\nt".length);
    expect(getDraft("a")).toBe("Queued\nt");
    expect(source.send).not.toHaveBeenCalled();
    act(() => source.setQueue("a", []));
    await waitFor(() => expect(list()).toBeNull());
  });

  test("a failed Edit, Send now or Remove says why and keeps the row; Alt+Up edits the newest follow-up from an empty field only", async () => {
    const { user, source } = startQueue([
      queueEntry("f1", "follow-up", "Older"),
      queueEntry("f2", "follow-up", "Newest"),
      queueEntry("s1", "steer", "A steer"),
    ]);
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
      expect(rows()).toHaveLength(3);
      expect(field().value).toBe("");
      expect(field().readOnly).toBe(false);
    }
    expect(source.unqueue).toHaveBeenCalledTimes(3);
    expect(source.send).not.toHaveBeenCalled();

    await user.type(field(), "T");
    altUp();
    expect(field().value).toBe("T");
    await user.clear(field());
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, repeat: true });
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, shiftKey: true });
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true, isComposing: true });
    expect(source.unqueue).toHaveBeenCalledTimes(3);
    altUp();
    expect(source.unqueue).toHaveBeenLastCalledWith("a", "f2");
    await waitFor(() => expect(field().value).toBe("Newest"));
  });

  test("Send now takes the entry out and then starts a turn, returning the text when that fails; Remove's row goes when the source reports it", async () => {
    const { user, source } = startQueue([
      queueEntry("f1", "follow-up", "Run this now"),
      queueEntry("f2", "follow-up", "Too late"),
      queueEntry("f3", "follow-up", "Drop me"),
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

    await user.click(rowButton(rows()[2]!, "Remove")!);
    expect(source.unqueue).toHaveBeenLastCalledWith("a", "f3");
    expect(rows()).toHaveLength(3);
    act(() => source.setQueue("a", [queueEntry("f2", "follow-up", "Too late")]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByText("Drop me")).toBeNull();
    expect(document.activeElement).toBe(field());

    source.send.mockResolvedValueOnce(failure("The agent is busy with another reply."));
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(await screen.findByText("The agent is busy with another reply.")).toBeTruthy();
    await waitFor(() => expect(field().value).toBe("Too late"));
  });
});

describe("suggestions", () => {
  const messageField = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
  const typeInto = (value: string, caret = value.length) => {
    messageField().focus();
    fireEvent.change(messageField(), {
      target: { value, selectionStart: caret, selectionEnd: caret },
    });
  };
  const commands = (...names: string[]) =>
    ok({
      known: true,
      commands: names.map((name) => ({ name, hint: "<text>\u200d", description: "Repeat \u202e" })),
    });
  const files = (...paths: string[]) => ok({ paths, complete: true });
  const selected = () =>
    document.getElementById(messageField().getAttribute("aria-activedescendant")!);
  const startTwo = () => startApp({ sessions: [session("a"), session("b")] });

  test("only the initial slash opens Commands, filters in two stable groups, and picks the original name", async () => {
    const { source, user } = startTwo();
    const ask = vi
      .spyOn(source, "listCommands")
      .mockResolvedValue(commands("deci", "EC\u200bho", "unrelated", "echo", "leCture"));
    await openSession();
    typeInto(" /");
    typeInto("inside/a");
    expect(ask).not.toHaveBeenCalled();
    typeInto("/");
    const box = screen.getByRole("combobox", { name: "Message" });
    const list = screen.getByRole("listbox", { name: "Commands" });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    expect(await within(list).findAllByRole("option")).toHaveLength(5);
    typeInto("/ec");
    expect(ask).toHaveBeenCalledExactlyOnceWith("a");
    const rows = within(list).getAllByRole("option");
    expect(rows.map((row) => row.querySelector(".font-code")?.textContent)).toEqual([
      "/EC\u200bho",
      "/echo",
      "/deci",
      "/leCture",
    ]);
    expect(rows[0]!.querySelectorAll("[data-hidden-character]")).toHaveLength(3);
    expect(selected()).toBe(rows[0]);
    await user.keyboard("{ArrowDown}");
    expect(selected()).toBe(rows[1]);
    await user.keyboard("{ArrowUp}{Enter}");
    expect(messageField().value).toBe("/EC\u200bho ");
    expect(messageField().selectionStart).toBe(messageField().value.length);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
    await user.keyboard("hi{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/EC\u200bho hi", "start");
  });

  test("shows 50 commands, gives a long description on hover, closes on Escape, caret exit, a wider selection and blur, and sends with no choice", async () => {
    const { source, user } = startTwo();
    const long = "Installs and drives a tool. ".repeat(20).trim();
    const ask = vi.spyOn(source, "listCommands").mockResolvedValue(
      ok({
        known: true,
        commands: [
          ...Array.from({ length: 52 }, (_, i) => ({
            name: String(i),
            hint: null,
            description: "",
          })),
          { name: "tool", hint: null, description: long },
        ],
      }),
    );
    await openSession();
    typeInto("/");
    expect(await screen.findAllByRole("option")).toHaveLength(50);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("/tool rest", 5);
    expect(await screen.findByTitle(long)).toBeTruthy();
    messageField().setSelectionRange(5, 10);
    fireEvent.select(messageField());
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("/1 x", 2);
    await screen.findAllByRole("option");
    await user.keyboard("{ArrowRight}");
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("/2");
    await screen.findAllByRole("option");
    act(() => messageField().blur());
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("/zzz");
    await screen.findByText("No command matches.");
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/zzz", "start");
    expect(ask).toHaveBeenCalledTimes(5);
  });

  test("each opening asks again, ignores an older reply and shows unknown commands and failures", async () => {
    const { source, user } = startTwo();
    const old = deferred<Outcome<SessionsCommandsResult>>();
    vi.spyOn(source, "listCommands")
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(ok({ known: false, commands: [] }))
      .mockResolvedValue(failed("Cannot list commands"));
    await openSession();
    typeInto("/");
    expect(screen.getByText("Loading…")).toBeTruthy();
    await user.keyboard("{Escape}");
    typeInto("/e");
    await screen.findByText("Commands are listed once the agent has started.");
    await act(async () => old.resolve(commands("stale")));
    expect(screen.queryByRole("option")).toBeNull();
    await user.keyboard("{Escape}");
    typeInto("/ec");
    await screen.findByText("Cannot list commands");
  });

  test("New session uses the chosen project for files and has no commands", async () => {
    const { source, user } = startTwo();
    const ask = vi.spyOn(source, "listCommands");
    const find = vi.spyOn(source, "findFiles").mockResolvedValue(files("My Notes/plan.md"));
    await screen.findByRole("button", { name: /^Add (files|a saved prompt)/ });
    typeInto("/");
    expect(ask).not.toHaveBeenCalled();
    typeInto("@pl");
    await user.click(await screen.findByRole("option", { name: /plan.md/ }));
    expect(find).toHaveBeenCalledExactlyOnceWith({ project: "p1" }, "pl");
    expect(messageField().value).toBe('@"My Notes/plan.md" ');
    expect(document.activeElement).toBe(messageField());
  });

  test("without commands a slash sends as text and a mention still works after white space", async () => {
    const { source, user } = startApp({
      sessions: [session("a")],
      agents: [agentWith("sample-ready", {})],
    });
    const ask = vi.spyOn(source, "listCommands");
    const find = vi
      .spyOn(source, "findFiles")
      .mockResolvedValue(ok({ paths: ["ab\u202e/c\u200bd", "two"], complete: false }));
    await openSession();
    typeInto("/test");
    await user.keyboard("{Enter}");
    expect(ask).not.toHaveBeenCalled();
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/test", "start");
    typeInto("email@domain");
    expect(find).not.toHaveBeenCalled();
    typeInto("see\n@c tail", 6);
    const list = screen.getByRole("listbox", { name: "Files" });
    await within(list).findByText("Not every file was searched.");
    expect(selected()?.querySelectorAll("[data-hidden-character]")).toHaveLength(2);
    expect(find).toHaveBeenCalledExactlyOnceWith({ session: "a" }, "c");
    await user.keyboard("{ArrowDown}{Tab}");
    expect(messageField().value).toBe("see\n@two  tail");
    expect(messageField().selectionStart).toBe(9);
  });

  test("one file search runs at a time, only the newest result is drawn, and a closed search never reopens elsewhere", async () => {
    const { source } = startTwo();
    const old = deferred<Outcome<FilesFindResult>>();
    const latest = deferred<Outcome<FilesFindResult>>();
    const find = vi
      .spyOn(source, "findFiles")
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(latest.promise)
      .mockResolvedValueOnce(failed("Search timed out"))
      .mockResolvedValue(files());
    await openSession();
    typeInto("@");
    typeInto("@a");
    typeInto("@ab");
    typeInto("@abc");
    expect(find).toHaveBeenCalledExactlyOnceWith({ session: "a" }, "");
    await act(async () => old.resolve(files("wrong")));
    expect(find).toHaveBeenCalledTimes(2);
    expect(find).toHaveBeenLastCalledWith({ session: "a" }, "abc");
    expect(screen.queryByRole("option")).toBeNull();
    await act(async () =>
      latest.resolve(files(...Array.from({ length: 51 }, (_, i) => `abc${i}`))),
    );
    expect(screen.getAllByRole("option")).toHaveLength(50);
    typeInto("@abcd");
    expect(screen.queryByRole("option")).toBeNull();
    await screen.findByText("Search timed out");
    typeInto("@none");
    await screen.findByText("No file matches.");
    typeInto("@" + "a".repeat(maxFindQueryLength + 1));
    expect(find).toHaveBeenCalledTimes(4);
    const waiting = deferred<Outcome<FilesFindResult>>();
    find.mockReturnValueOnce(waiting.promise);
    typeInto("@w");
    typeInto("@wa");
    await openSession("b");
    await act(async () => waiting.resolve(files("wrong")));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(find).toHaveBeenCalledTimes(5);
  });

  test("a mention fits the field exactly, and is not inserted when it would not fit", async () => {
    const { source } = startTwo();
    vi.spyOn(source, "findFiles").mockResolvedValue(files("file.txt"));
    await openSession();
    for (const extra of [1, 0]) {
      const suffix = " " + "x".repeat(messageField().maxLength - "@file.txt  ".length + extra);
      typeInto("@" + suffix, 1);
      await screen.findByRole("option");
      fireEvent.keyDown(messageField(), { key: "Enter" });
      expect(messageField().value.length).toBeLessThanOrEqual(messageField().maxLength);
      expect(messageField().value).toBe((extra ? "@" : "@file.txt ") + suffix);
    }
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a new agent replaces slash results and ignores late answers for the same session", async () => {
    const { source } = startApp({
      sessions: [session("a", { agent: "one" })],
      agents: ["one", "two", "three"].map((id) => agentWith(id, { commands: true })),
    });
    const pending = deferred<Outcome<SessionsCommandsResult>>();
    const ask = vi
      .spyOn(source, "listCommands")
      .mockResolvedValueOnce(commands("before"))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(commands("after"));
    await openSession();
    typeInto("/");
    await screen.findByText("/before");
    act(() => source.put({ sessions: [session("a", { agent: "one", model: "another" })] }));
    expect(ask).toHaveBeenCalledOnce();
    act(() => source.put({ sessions: [session("a", { agent: "two" })] }));
    expect(screen.queryByText("/before")).toBeNull();
    act(() => source.put({ sessions: [session("a", { agent: "three" })] }));
    await screen.findByText("/after");
    await act(async () => pending.resolve(commands("late")));
    expect(screen.queryByText("/late")).toBeNull();
    expect(screen.getByText("/after")).toBeTruthy();
    expect(messageField().value).toBe("/");
    expect(ask).toHaveBeenCalledTimes(3);
  });
});

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { agentWith, allCapabilities, deferred, openSession, startApp } from "../test/agents";
import { renderApp } from "../test/app";
import { requestOf } from "../test/requests";
import { needing, openItem, project, session } from "../test/sessions";
import { getDraft } from "./drafts";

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

async function hoverForTooltip(element: Element) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.mouseMove(element);
    await act(async () => vi.advanceTimersByTime(1000));
  } finally {
    vi.useRealTimers();
  }
}

describe("sending", () => {
  test("Enter sends the text trimmed; the field empties at once and keeps focus", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await openSession();
    expect(field().placeholder).toBe("Send a message");
    await user.click(field());
    await user.keyboard("  Hello{Shift>}{Enter}{/Shift}there {Shift>}{Enter}{/Shift}");
    expect(field().value).toBe("  Hello\nthere \n");
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledWith("a", "Hello\nthere", "start");
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    await waitFor(() => expect(userMessages()).toHaveLength(1));
    const message = screen.getByRole("article", { name: "You" });
    expect(message.textContent).toContain("Hellothere");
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
    await user.keyboard("a{Shift>}{Enter}{/Shift}bかな");
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, keyCode: 229 });
    expect(field().value).toBe("a\nbかな");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("Enter steers a running turn, starts one when none runs, and Alt+Enter always queues", async () => {
    const { user, source } = startApp({ sessions: [needing("a")], agents: [withSteer] });
    await openSession();
    await user.type(field(), "Left instead{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Left instead", "steer");
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    await user.type(field(), "Right{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Right", "steer");
    await user.type(field(), "Later{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Later", "queue");
    expect(field().value).toBe("");
    for (const state of ["done", "idle"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      await user.type(field(), `Queue ${state}{Alt>}{Enter}{/Alt}`);
      expect(source.send).toHaveBeenLastCalledWith("a", `Queue ${state}`, "queue");
    }
    await user.type(field(), "Go{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Go", "start");
    expect(source.send).toHaveBeenCalledTimes(6);
  });

  test("Enter queues, and the button says Queue, while the agent cannot be steered", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withoutSteer],
    });
    await openSession();
    await user.type(field(), "Next");
    expect(button("Queue")).not.toBeNull();
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Next", "queue");
  });

  test("Enter queues while the agents are not listed yet, and never steers", async () => {
    const { user, source } = startApp({ sessions: [session("a", { state: "working" })] });
    source.listAgents.mockReturnValue(new Promise(() => {}));
    await openSession();
    await user.type(field(), "Next{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Next", "queue");
  });
});

describe("the send and stop buttons", () => {
  test("the send button shows with text, is named for what Enter does, sits left of Stop and sends once", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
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
    await user.type(field(), "By click");
    for (const state of ["done", "idle", "stopped", "error"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      expect(button("Send")).not.toBeNull();
      expect(button("Stop")).toBeNull();
    }
    await user.click(button("Send")!);
    expect(source.send).toHaveBeenLastCalledWith("a", "By click", "start");
    expect(document.activeElement).toBe(field());
  });

  test("Stop shows while working and while needing you, stops the agent, and says when it fails", async () => {
    const { user, source } = start([needing("a")]);
    const stop = vi.spyOn(source, "stop");
    await openSession();
    expect(button("Send")).toBeNull();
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

  test("Stop the agent is in the palette only while the open session works or needs you", async () => {
    const { user, source } = start([session("a", { state: "idle" })]);
    async function paletteTitles() {
      await user.keyboard("{Control>}k{/Control}");
      const dialog = await screen.findByRole("dialog", { name: "Command palette" });
      await waitFor(() =>
        expect(document.activeElement).toBe(within(dialog).getByRole("combobox")),
      );
      const titles = within(dialog)
        .getAllByRole("option")
        .map((option) => option.textContent);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      return titles;
    }
    expect(await paletteTitles()).not.toContain("Stop the agent");
    await openSession();
    expect(await paletteTitles()).not.toContain("Stop the agent");
    act(() => source.put({ sessions: [needing("a")] }));
    expect(await paletteTitles()).toContain("Stop the agent");
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));

    const stop = vi.spyOn(source, "stop");
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
    await user.keyboard("stop agent");
    await user.click(within(dialog).getByRole("option", { name: "Stop the agent" }));
    expect(stop).toHaveBeenCalledWith("a");
    await waitFor(() =>
      expect(source.getState()!.sessions.find((entry) => entry.id === "a")?.state).toBe("stopped"),
    );
  });
});

describe("a failed send", () => {
  const busy = "The session is busy with another turn";

  test("shows its message politely, puts the text back unless the user typed since, and goes on the next edit or send", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    const replies: ReturnType<typeof deferred<Outcome<void>>>[] = [];
    source.send.mockImplementation(() => {
      const reply = deferred<Outcome<void>>();
      replies.push(reply);
      return reply.promise;
    });
    const failureLine = () => screen.queryByText(busy);
    await openSession();
    await user.type(field(), "Hello{Enter}");
    expect(field().value).toBe("");
    await act(async () => replies[0]!.resolve(failed(busy, "busy")));
    expect(failureLine()!.closest('[aria-live="polite"]')).not.toBeNull();
    expect(field().value).toBe("Hello");
    expect(getDraft("a")).toBe("Hello");
    fireEvent.keyDown(field(), { key: "Enter", repeat: true });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, repeat: true });
    expect(source.send).toHaveBeenCalledTimes(1);
    await user.keyboard("!");
    expect(failureLine()).toBeNull();

    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Hello!", "steer");
    await user.keyboard("Other");
    await act(async () => replies[1]!.resolve(failed(busy, "busy")));
    expect(failureLine()).not.toBeNull();
    expect(field().value).toBe("Other");
    expect(getDraft("a")).toBe("Other");

    await user.keyboard("{Enter}");
    expect(failureLine()).toBeNull();
    await act(async () => replies[2]!.resolve(ok(undefined)));
    expect(field().value).toBe("");
  });
});

describe("drafts and focus", () => {
  test("what was typed and not sent comes back per session, and goes when its session is removed", async () => {
    const { user, source } = start([session("a"), session("b")]);
    await openSession("a");
    await user.type(field(), "For a");
    await openSession("b");
    expect(field().value).toBe("");
    await user.type(field(), "For b");
    await openSession("a");
    expect(field().value).toBe("For a");
    await openSession("b");
    expect(field().value).toBe("For b");
    act(() => source.remove({ sessions: ["a"] }));
    expect(getDraft("a")).toBe("");
    expect(getDraft("b")).toBe("For b");
  });

  test("a request arriving while the user types leaves the text and the focus", async () => {
    const { user, source } = start([session("a", { state: "working" })]);
    await openSession();
    await user.type(field(), "Still typing");
    source.write("a", openItem(requestOf("approval", "a-r")));
    act(() => source.put({ sessions: [needing("a")] }));
    expect(await screen.findByRole("region", { name: "Run a command" })).toBeTruthy();
    expect(field().value).toBe("Still typing");
    expect(document.activeElement).toBe(field());
  });

  test("the palette hands focus to the opened composer for that close only; the sidebar keeps it on the row", async () => {
    const { user } = start();
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    const search = within(palette).getByRole("combobox", { name: "Search commands and sessions" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    await user.keyboard("Alpha");
    await user.click(await within(palette).findByRole("option", { name: /Alpha/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(field()));

    const row = screen.getByRole("button", { name: /^Alpha,/ });
    await user.click(row);
    expect(document.activeElement).toBe(row);
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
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

    await user.type(field(), "Go{Enter}");
    expect(region.scrollTop).toBe(1500);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    sizes.scrollHeight = 2400;
    act(() => {
      source.write("a", { id: "late", kind: "user", text: "More", time: Date.now() });
    });
    await waitFor(() => expect(region.scrollTop).toBe(1900));
  });
});

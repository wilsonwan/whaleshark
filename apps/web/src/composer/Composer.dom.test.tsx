import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  maxMessageAttachments,
  maxMessageAttachmentBytes,
  maxMessageLength,
  maxFileBytes,
  type ComputerLinks,
  type Attachment,
  errorCode,
  type SessionsCommandsResult,
  savedSettingsFeature,
  composerReferencesFeature,
  queueEditsFeature,
  quotePlacesFeature,
  skillsFeature,
  skillTextFeature,
  type SkillsReadResult,
  type SkillsListResult,
  type FilesFindResult,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { directoryOffers } from "./reference-search";
import { useFastClock } from "../test/fast-clock";
import {
  type Agent,
  type QueueEntry,
  type StartOutcome,
  type Session,
  appFailures,
  expiredAttachmentText,
  failed,
  ok,
  type Outcome,
} from "../sessions";
import { createMockSource, type MockOptions } from "../sessions/mock";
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
import { newSessionView, renderApp } from "../test/app";
import { approvalRequest, requestOf } from "../test/requests";
import { onComputer, needing, openItem, project, session } from "../test/sessions";
import { agentItem, turnEndItem, userItem } from "../test/timeline";
import { hoverForTooltip } from "../test/tooltip";
import { removePrompt, savedPrompts, savePrompt } from "./saved-prompts";
import { mostSavedCharacters, readDraft } from "./draft-store";
import {
  changeLeftText,
  getDraft,
  draftFor,
  setDraft,
  resetDrafts,
  sessionDraft,
  uploaded,
  unsavedText,
} from "./drafts";
import { focusComposer, registerComposer, resetComposerFocus } from "./focus";
import { fullTextLimit, rowTextLimit, stopAndSendHint } from "./WaitingRow";
import { waitingLine } from "./WaitingMessages";
import { undoTime } from "./removals";
import { withExcerpts } from "./excerpts";

beforeEach(useFastClock);

const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };
const withSteer = agentWith("sample-ready", allCapabilities);
const withoutSteer = agentWith("sample-ready", { ...allCapabilities, steer: false });

function start(
  sessions: Session[] = [session("a", { title: "Alpha" })],
  projects = [project("p1")],
) {
  const source = createMockSource({ projects, sessions }, quietAgent);
  return { ...renderApp({ source }), source };
}

test("Pi status stays immediately above the box, yielding to a docked question until answered", async () => {
  const { source } = start([session("a", { agent: "pi", piStatus: ["Reading", "Waiting"] })]);
  await openSession();
  const status = () => screen.queryByRole("status", { name: "Pi status" });
  expect(status()?.textContent).toBe("PiReadingWaiting");
  expect(status()?.nextElementSibling?.contains(field())).toBe(true);
  act(() =>
    source.put({
      sessions: [needing("a", "question", undefined, { agent: "pi", piStatus: ["New"] })],
    }),
  );
  expect(status()).toBeNull();
  act(() => source.put({ sessions: [session("a", { agent: "pi", piStatus: ["New"] })] }));
  expect(status()?.textContent).toBe("PiNew");
  act(() => source.put({ sessions: [session("a", { agent: "pi" })] }));
  expect(status()).toBeNull();
});

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => screen.queryByRole("button", { name });
const messageField = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const pasteText = (box: HTMLTextAreaElement, text: string) =>
  fireEvent.paste(box, { clipboardData: { files: [], getData: () => text } });
const userMessages = () =>
  within(screen.getByRole("region", { name: "Conversation" }))
    .queryAllByRole("article", { name: "You" })
    .map((article) => article.textContent);

describe("sending", () => {
  test("Return can add a line while Ctrl+Enter sends and Alt+Enter still queues", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    await openSession();
    act(() => writeSavedSetting("composer.returnKey", "newline"));
    await user.type(field(), "One{Enter}Two{Shift>}{Enter}{/Shift}Three");
    expect(field().value).toBe("One\nTwo\nThree");
    await hoverForTooltip(button("Send now")!);
    expect(screen.getByText("Ctrl+Enter", { selector: "kbd" })).toBeTruthy();
    expect(screen.getByText("Alt+Enter", { selector: "kbd" })).toBeTruthy();
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { shiftKey: true },
    ])
      fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true, ...extra });
    expect(source.send).not.toHaveBeenCalled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "One\nTwo\nThree", "steer");
    await user.type(field(), "Later{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Later", "queue");
  });

  test("Enter sends the text trimmed, the field empties at once and keeps focus, and the timeline goes to its end and follows", async () => {
    const { user, source } = start();
    const send = vi.spyOn(source, "send");
    await openSession();
    expect(field().placeholder).toBe("Message Sample agent");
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

  test("Enter queues until the agents are listed, then steers a running turn and starts one when none runs; Alt+Enter always queues; blank text, Shift+Enter and a composing input method send nothing", async () => {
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
    expect(source.send).toHaveBeenCalledTimes(4);
    await user.clear(field());
    for (const state of ["done", "idle"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      await user.type(field(), `${state[0]}{Alt>}{Enter}{/Alt}`);
      expect(source.send).toHaveBeenLastCalledWith("a", state[0], "queue");
    }
    await user.type(field(), "G{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "G", "start");
    expect(source.send).toHaveBeenCalledTimes(7);
  });
});

describe("resuming stopped work", () => {
  const stopped = session("a", { state: "stopped" });
  const end = turnEndItem(2, "interrupted");
  const explanation = {
    id: "why",
    kind: "notice" as const,
    text: "The computer restarted.",
    time: 3,
  };

  test("stopping and resuming once shows the continuation in the same conversation", async () => {
    const { source, user } = start([session("a", { state: "working" })]);
    const send = vi.spyOn(source, "send");
    await openSession();
    await user.click(button("Stop")!);
    const resume = await screen.findByRole("button", { name: "Resume" });
    await hoverForTooltip(resume);
    expect(screen.getByText("Resume", { selector: ".floating-layer" })).toBeTruthy();
    await user.dblClick(resume);
    expect(send).toHaveBeenCalledExactlyOnceWith("a", "Continue where you stopped.", "start");
    await waitFor(() => expect(userMessages().join(" ")).toContain("Continue where you stopped."));
    expect(button("Resume")).toBeNull();
    expect(field().value).toBe("");
  });

  test("an interrupted turn on an older server keeps the queue and retries a failed send", async () => {
    const { source, user } = startApp({
      sessions: [stopped],
      features: [],
      timelines: {
        a: [
          userItem(1),
          end,
          explanation,
          {
            id: "ask",
            kind: "request",
            request: "ask",
            details: approvalRequest("ask"),
            outcome: "cancelled",
            time: 4,
          },
        ],
      },
    });
    source.setQueue("a", [queueEntry("later", "follow-up", "Still waiting")]);
    const result = deferred<Outcome<void>>();
    source.send.mockReturnValueOnce(result.promise);
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
    await user.type(field(), "{Enter}{Control>}{Enter}{/Control}");
    expect(source.send).not.toHaveBeenCalled();
    const resume = await screen.findByRole("button", { name: "Resume" });
    await user.dblClick(resume);
    expect(resume.hasAttribute("disabled")).toBe(true);
    expect(source.send).toHaveBeenCalledExactlyOnceWith(
      "a",
      "Continue where you stopped.",
      "start",
    );
    await act(async () => result.resolve(failure("The computer is busy.")));
    expect(
      (await screen.findByText("The computer is busy.")).closest('[aria-live="polite"]'),
    ).toBeTruthy();
    expect(field().value).toBe("");
    await user.click(button("Resume")!);
    expect(source.send).toHaveBeenCalledTimes(2);
    expect(source.send).toHaveBeenLastCalledWith("a", "Continue where you stopped.", "start");
    expect(button("Resume")).toBeNull();
    expect(screen.getByRole("list", { name: "Queued messages" }).textContent).toContain(
      "Still waiting",
    );
    expect(source.unqueue).not.toHaveBeenCalled();
    expect(source.sendQueued).not.toHaveBeenCalled();
  });

  test("a draft, files, quotes, dictation and losing the connection take precedence", async () => {
    const { source, user } = startApp({ sessions: [stopped], timelines: { a: [end] } });
    await openSession();
    await screen.findByRole("button", { name: "Resume" });
    await user.type(field(), "A different plan");
    expect(button("Resume")).toBeNull();
    expect(button("Send")).toBeTruthy();
    await user.clear(field());
    expect(button("Resume")).toBeTruthy();
    const draft = sessionDraft(source, "a");
    const chips = uploaded([{ id: "f", kind: "file", name: "log.txt", mediaType: null, size: 3 }]);
    act(() => draft.update({ chips }));
    expect(button("Resume")).toBeNull();
    act(() =>
      draft.update({ chips: [], excerpts: [{ kind: "quote", source: "Reply", text: "Here" }] }),
    );
    expect(button("Resume")).toBeNull();
    act(() =>
      draft.update({
        excerpts: [],
        dictation: { kind: "recording", since: Date.now(), stop: vi.fn(), cancel: vi.fn() },
      }),
    );
    expect(button("Resume")).toBeNull();
    act(() => draft.update({ dictation: undefined }));
    expect(button("Resume")).toBeTruthy();
    act(() => draft.update({ replaces: { item: "u1", text: "Before" } }));
    expect(button("Resume")).toBeNull();
    act(() => draft.update({ replaces: undefined }));
    expect(button("Resume")).toBeTruthy();
    act(() => source.disconnect());
    expect(button("Resume")).toBeNull();
    await act(async () => source.reconnect());
    expect(button("Resume")).toBeTruthy();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(button("Stop")).toBeTruthy();
    expect(button("Resume")).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a successful send leaves new typing alone and cannot repeat until another turn stops", async () => {
    const { source, user } = startApp({ sessions: [stopped], timelines: { a: [end] } });
    const result = deferred<Outcome<void>>();
    source.send.mockReturnValueOnce(result.promise);
    await openSession();
    await user.click(await screen.findByRole("button", { name: "Resume" }));
    await user.type(field(), "A follow-up");
    await act(async () => result.resolve(done()));
    expect(field().value).toBe("A follow-up");
    await user.clear(field());
    expect(button("Resume")).toBeNull();
    act(() => {
      source.write("a", userItem(3, "Continue where you stopped."));
      source.write("a", turnEndItem(4, "stopped"));
    });
    await user.click(await screen.findByRole("button", { name: "Resume" }));
    expect(source.send).toHaveBeenCalledTimes(2);
  });

  test("archived work, a missing folder and a restart hold keep Resume out of the box", async () => {
    const { source } = startApp({ sessions: [stopped], timelines: { a: [end] } });
    await openSession();
    await screen.findByRole("button", { name: "Resume" });
    for (const session of [
      { ...stopped, worktree: { branch: "test", state: "missing" as const } },
      { ...stopped, hold: { reason: "Goes on after a restart", until: Date.now() + 60_000 } },
      { ...stopped, archivedAt: Date.now() },
    ]) {
      act(() => source.put({ sessions: [session] }));
      expect(button("Resume")).toBeNull();
    }
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a recovery notice starts a turn even before the directory catches up", async () => {
    const { source } = startApp({ sessions: [stopped], timelines: { a: [end, explanation] } });
    await openSession();
    const resume = await screen.findByRole("button", { name: "Resume" });
    fireEvent.pointerDown(resume, { button: 0 });
    act(() => {
      source.write("a", { ...explanation, id: "restart", startsTurn: true });
    });
    fireEvent.pointerUp(resume);
    fireEvent.click(resume, { detail: 1 });
    await waitFor(() => expect(button("Resume")).toBeNull());
    expect(source.send).not.toHaveBeenCalled();
  });

  test.each([
    ["paused", { id: "pause", time: 3, kind: "turn-end", outcome: "stopped", stoppedBy: "pause" }],
    ["failed", turnEndItem(3, "failed")],
    ["an open request", openItem(requestOf("approval", "open"))],
    ["a newer turn", userItem(3, "Something else")],
    ["automatic recovery", userItem(3, "Going on", { automatic: "restart" })],
  ] as const)("no continuation after %s", async (_, last) => {
    const { source } = startApp({ sessions: [stopped], timelines: { a: [end, last] } });
    await openSession();
    await screen.findByText("Interrupted");
    expect(button("Resume")).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
  });
});

describe("the send and stop buttons", () => {
  test("when Return adds a line and Send waits, Ctrl+Enter queues and Alt+Enter steers", async () => {
    writeSavedSetting("composer.returnKey", "newline");
    writeSavedSetting("sessions.waitForEnd", true);
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
      features: [savedSettingsFeature],
    });
    await openSession();
    await user.type(field(), "One{Enter}Two");
    expect(source.send).not.toHaveBeenCalled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "One\nTwo", "queue");
    await user.type(field(), "Now{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Now", "steer");
  });

  test("waiting swaps Send and Enter with Alt+Enter, including their names", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
      features: [savedSettingsFeature],
    });
    await openSession();
    await user.type(field(), "Later");
    expect(button("Send now")).toBeTruthy();
    act(() => writeSavedSetting("sessions.waitForEnd", true));
    const send = button("Send when done")!;
    await hoverForTooltip(send);
    expect(screen.getByText("Enter", { selector: "kbd" }).parentElement?.textContent).toBe(
      "Send when doneEnter",
    );
    expect(screen.getByText("Alt+Enter", { selector: "kbd" }).parentElement?.textContent).toBe(
      "Send nowAlt+Enter",
    );
    await user.click(send);
    expect(source.send).toHaveBeenLastCalledWith("a", "Later", "queue");
    await user.type(field(), "Next{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Next", "queue");
    await user.type(field(), "Now{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Now", "steer");
    act(() => source.put({ sessions: [session("a", { state: "idle" })] }));
    await user.type(field(), "Start{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Start", "start");
  });

  test.each([
    { name: "an older server", features: [], agent: withSteer, primary: "steer" },
    {
      name: "an agent that cannot steer",
      features: [savedSettingsFeature],
      agent: withoutSteer,
      primary: "queue",
    },
  ])("waiting keeps the existing deliveries for $name", async ({ features, agent, primary }) => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
      features: [savedSettingsFeature],
    });
    await openSession();
    act(() => writeSavedSetting("sessions.waitForEnd", true));
    await user.type(field(), "Later{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Later", "queue");
    await user.type(field(), "Now{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "Now", "steer");
    source.listAgents.mockResolvedValue(ok([agent]));
    await act(async () => source.reconnect(features));
    await user.type(field(), "A{Enter}");
    expect(source.send).toHaveBeenLastCalledWith("a", "A", primary);
    await user.type(field(), "B{Alt>}{Enter}{/Alt}");
    expect(source.send).toHaveBeenLastCalledWith("a", "B", "queue");
  });

  test("one button stops while there is nothing to send, and else sends, named for what Enter does; Stop then stays beside it, and says when it fails", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    const stop = vi.spyOn(source, "stop");
    await openSession();
    expect(button("Stop")).not.toBeNull();
    expect(button("Send now")).toBeNull();
    await user.type(field(), "  ");
    expect(button("Send now")).toBeNull();
    await user.type(field(), "Hi");
    const steer = button("Send now")!;
    expect(button("Stop")!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByText("Enter", { selector: "kbd" })).toBeNull();
    await hoverForTooltip(steer);
    const tip = screen.getByText("Enter", { selector: "kbd" });
    expect(tip.parentElement?.textContent).toBe("Send nowEnter");
    expect(screen.getByText("Alt+Enter", { selector: "kbd" }).parentElement?.textContent).toBe(
      "Send when doneAlt+Enter",
    );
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

  test("what waits to be sent and every notice lie as rows on top of the box", async () => {
    const { source } = startApp({
      sessions: [session("a", { worktree: { branch: "work", state: "removed" } })],
    });
    source.setQueue("a", [queueEntry("f1", "follow-up")]);
    await openSession();
    const queue = await screen.findByRole("list", { name: "Queued messages" });
    const notice = screen.getByText(/worktree was removed/);
    const rows = [notice, queue].map((element) => element.closest(".box-row"));
    expect(rows).not.toContain(null);
    expect(rows[0]!.parentElement).toBe(rows[1]!.parentElement);
    expect(rows[1]!.parentElement!.contains(field())).toBe(true);
  });

  describe("with the command palette", () => {
    type User = ReturnType<typeof start>["user"];
    async function openPalette(user: User) {
      await user.keyboard("{Control>}k{/Control}");
      const dialog = await screen.findByRole("dialog", { name: "Command palette" });
      const search = within(dialog).getByRole("combobox", {
        name: "Search sessions and commands",
      });
      await waitFor(() => expect(document.activeElement).toBe(search));
      return dialog;
    }
    async function paletteTitles(user: User) {
      const dialog = await openPalette(user);
      const titles = within(dialog)
        .getAllByRole("option")
        .map((option) => option.textContent);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      return titles;
    }

    test("the palette hands focus to the composer of the session that it opened", async () => {
      const { user } = start();
      const palette = await openPalette(user);
      expect(within(palette).queryByRole("option", { name: "Stop the agent" })).toBeNull();
      await user.keyboard("Al");
      await user.click(await within(palette).findByRole("option", { name: /Alpha/ }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(field()));
    });

    test("the composer and palette leave out Stop while disconnected", async () => {
      const { user, source } = startApp({
        sessions: [session("a", { state: "working" })],
        agents: [withSteer],
      });
      await openSession();
      act(() => source.disconnect());
      expect(button("Stop")).toBeNull();
      await user.type(field(), "Later");
      expect(button("Stop")).toBeNull();
      expect(await paletteTitles(user)).not.toContain("Stop the agent");
      await act(async () => source.reconnect());
      expect(button("Stop")).not.toBeNull();
    });

    test("the palette offers Stop the agent only while it works or needs you", async () => {
      const { user, source } = start();
      await openSession("a");
      act(() =>
        source.put({ sessions: [needing("a", "approval", undefined, { title: "Alpha" })] }),
      );
      expect(await paletteTitles(user)).toContain("Stop the agent");
      const stop = vi.spyOn(source, "stop");
      const dialog = await openPalette(user);
      await user.click(within(dialog).getByRole("option", { name: "Stop the agent" }));
      expect(stop).toHaveBeenCalledWith("a");
      await waitFor(() =>
        expect(source.getState()!.sessions.find((entry) => entry.id === "a")?.state).toBe(
          "stopped",
        ),
      );
      expect(await paletteTitles(user)).not.toContain("Stop the agent");
    });
  });

  test("the settings give the focus back to the row that had it", async () => {
    const { user } = start();
    const row = screen.getByRole("button", { name: /^Alpha,/ });
    await user.click(row);
    expect(document.activeElement).toBe(row);
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("group", { name: "General" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });
});

describe("a failed send", () => {
  const busy = "The session is busy with another turn";

  test("to an agent that cannot steer, Enter queues; a failure shows its message politely, puts the text back above what the user typed since, and goes on the next edit or send", async () => {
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
    expect(button("Send when done")).not.toBeNull();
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
    expect(field().value).toBe("Hi!\nO");
    expect(getDraft("a")).toBe("Hi!\nO");

    await user.keyboard("{Enter}");
    expect(failureLine()).toBeNull();
    await act(async () => replies[2]!.resolve(ok(undefined)));
    expect(field().value).toBe("");
  });
});

describe("drafts", () => {
  test("what was typed comes back per session, stays when a request arrives, and goes when its session is removed with its project", async () => {
    const { user, source } = start(
      [session("a", { project: "p2" }), session("b", { state: "working" })],
      [project("p1"), project("p2")],
    );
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
    expect(await screen.findByRole("region", { name: "Run this command?" })).toBeTruthy();
    expect(field().value).toBe("Bb");
    expect(document.activeElement).toBe(field());
    act(() => source.remove({ projects: ["p2"], sessions: ["a"] }));
    expect(getDraft("a")).toBe("");
    expect(getDraft("b")).toBe("Bb");
  });
});

describe("the queue", () => {
  const list = () => screen.queryByRole("list", { name: "Queued messages" });
  const rows = () => within(list()!).getAllByRole("listitem");
  const rowButton = (row: HTMLElement, name: string) => within(row).queryByRole("button", { name });
  const rowButtons = (row: HTMLElement) =>
    within(row)
      .queryAllByRole("button")
      .map((element) => element.getAttribute("aria-label") ?? element.textContent);
  const altUp = () => fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });

  type State = "working" | "done" | "stopped" | "error" | "idle";

  function startQueue(
    entries: readonly QueueEntry[],
    state: State = "done",
    { features, agent = withSteer }: { features?: string[]; agent?: Agent } = {},
  ) {
    const app = startApp({
      sessions: [session("a", { state }), session("b", { state })],
      agents: [agent],
      features,
    });
    app.source.setQueue("a", entries);
    return app;
  }

  async function openQueue() {
    await openSession();
    await screen.findByRole("list", { name: "Queued messages" });
  }

  test("an older server's queue disappears only when the move succeeds", async () => {
    const { source } = startQueue([queueEntry("f", "follow-up", "later")]);
    await openQueue();
    const target = { computer: crypto.randomUUID(), name: "Home" };
    const queue = { count: 1, version: 1 };
    act(() =>
      source.put({
        sessions: [
          session("a", {
            queue,
            move: { ...target, step: "failed", reason: "failed", message: "Try again." },
          }),
        ],
      }),
    );
    expect(list()).not.toBeNull();
    act(() =>
      source.put({
        sessions: [
          session("a", {
            queue,
            archivedAt: 1,
            move: { ...target, step: "done", session: "next" },
          }),
        ],
      }),
    );
    expect(list()).toBeNull();
  });

  test("shows each kind of entry oldest first with its full text on hover, and the actions and waiting line the session's state and the field allow", async () => {
    const longRow = "x".repeat(rowTextLimit + 50);
    const longFull = `${"y".repeat(fullTextLimit)}tail`;
    const { source } = startQueue(
      [
        queueEntry("s1", "steer", "/src/main.ts is the wrong file"),
        queueEntry("f1", "follow-up", "a‮b"),
        queueEntry("f2", "follow-up", longRow),
        queueEntry("f3", "follow-up", longFull),
        queueEntry("u1", "unknown", "From the future"),
      ],
      "working",
    );
    await openQueue();
    const [steer, hidden, long, longer, unknown] = rows();
    expect(steer!.textContent).toContain("/src/main.ts is the wrong file");
    expect(steer!.textContent).toContain("Waiting for the agent");
    expect(steer!.textContent).toContain("Working · your message is next");
    expect(hidden!.textContent).toContain("your message waits for the end");
    expect(rowButtons(steer!)).toEqual([]);
    expect(rowButtons(hidden!)).toEqual(["Move, 2 of 5", "Edit", "Send now", "Remove"]);
    expect(hidden!.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    expect(within(long!).getByText(`${"x".repeat(rowTextLimit)}…`)).toBeTruthy();
    const description = (row: HTMLElement) =>
      document.getElementById(row.getAttribute("aria-describedby")!)!.textContent;
    expect(description(long!)).toBe(longRow);
    expect(description(longer!)).toBe(`${"y".repeat(fullTextLimit)}…`);
    expect(rowButtons(unknown!)).toEqual([]);
    expect(screen.queryByText(waitingLine)).toBeNull();

    const tooltip = () => screen.queryByText("From the future", { selector: ".floating-layer" });
    expect(tooltip()).toBeNull();
    await hoverForTooltip(within(unknown!).getAllByText("From the future")[0]!);
    expect(tooltip()).not.toBeNull();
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
      expect(rowButton(rows()[1]!, "Send now")).not.toBeNull();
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

  test.each([
    ["one computer", ""],
    ["more computers", "0123456789ab/"],
  ])(
    "with %s, a report and a question of a subagent are one line that can be moved and removed, and Alt+Up passes them by",
    async (_, machine) => {
      const id = "ac8d0959-0000";
      const word = (entry: string, rest: string) => ({
        ...queueEntry(entry, "follow-up", `Subagent "Collect the opening hours" (${id}) ${rest}`),
        from: { session: machine + id },
      });
      const { user, source } = startQueue(
        [
          queueEntry("f1", "follow-up", "Mine"),
          word("r1", "ended its turn: done. The following report comes from another agent."),
          word("q1", "is waiting for an answer to question 7. Use subagent_read to see it."),
        ],
        "stopped",
      );
      await openQueue();
      const [, report, question] = rows();
      expect(report!.textContent).toBe("Report of Collect the opening hours is waiting");
      expect(question!.textContent).toBe("Question of Collect the opening hours is waiting");
      expect(rowButtons(report!)).toEqual(["Move, 2 of 3", "Remove"]);
      await user.click(rowButton(report!, "Remove")!);
      expect(source.unqueue).toHaveBeenLastCalledWith("a", "r1", 0);
      altUp();
      expect(editor().value).toBe("Mine");
    },
  );

  test("the report of a session that the agent started is one line that cannot be changed", async () => {
    const text = 'Session "New shop" (b) ended its turn: done. The following report comes from';
    startQueue([{ ...queueEntry("r1", "follow-up", text), from: { session: "b" } }], "stopped");
    await openQueue();
    const [report] = rows();
    expect(report!.textContent).toBe("Report of New shop is waiting");
    expect(rowButtons(report!)).toEqual(["Remove"]);
  });

  const editor = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit the waiting message" });
  const three = () => [
    queueEntry("f1", "follow-up", "One"),
    queueEntry("f2", "follow-up", "Two"),
    queueEntry("f3", "follow-up", "Three"),
  ];
  const texts = () => rows().map((row) => row.querySelector(".truncate")?.textContent ?? "");

  test("a request folds the queue, except during an edit", async () => {
    const { user, source } = startQueue(three());
    await openQueue();
    const queue = source.getState()!.sessions.find((row) => row.id === "a")!.queue;
    const ask = () =>
      act(() => source.put({ sessions: [needing("a", "approval", undefined, { queue })] }));
    ask();
    const summary = await screen.findByRole("button", { name: /3 waiting for the agent/ });
    expect(summary.textContent).toContain("One");
    expect(list()).toBeNull();
    await user.click(summary);
    expect(rows()).toHaveLength(3);
    await user.click(rowButton(rows()[0]!, "Edit")!);
    await user.type(editor(), " more");
    act(() => source.put({ sessions: [session("a", { state: "working", queue })] }));
    ask();
    expect(editor().value).toBe("One more");
    expect(document.activeElement).toBe(editor());
    expect(screen.queryByRole("button", { name: /3 waiting/ })).toBeNull();
  });

  test("an offline approval keeps its command, names the computer and offers one retry", async () => {
    const request = requestOf("approval", "a-r");
    const { user, source } = startApp({
      sessions: [needing("a")],
      timelines: { a: [openItem(request)] },
    });
    await openSession();
    const retry = vi.spyOn(source, "retryConnection");
    act(() => source.disconnect());
    const status = document.querySelector<HTMLElement>("[data-activity]")!;
    expect(status.textContent).toContain("test machine. Answer when this computer is back.");
    const stack = status.parentElement!;
    expect(stack.classList.contains("max-h-[50cqh]")).toBe(true);
    const card = screen.getByRole("region", { name: "Run this command?" });
    expect(stack.contains(card)).toBe(true);
    expect(card.classList.contains("overflow-y-auto")).toBe(true);
    expect(stack.contains(field())).toBe(false);
    expect(card.textContent).toContain("pnpm test");
    expect(within(card).getByRole("button", { name: "Allow" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    await user.click(within(status).getByRole("button", { name: "Reconnect" }));
    expect(retry).toHaveBeenCalledOnce();
    await user.type(field(), "Later{Enter}");
    const summary = await screen.findByRole("button", {
      name: /1 waiting for the connection/,
    });
    expect(summary.textContent).toContain("Later");
    await user.click(summary);
    expect(screen.getByRole("list", { name: "Messages that are not sent" })).toBeTruthy();
  });

  test("switching rows keeps the unsaved change in the box", async () => {
    const { user } = startQueue(three());
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    await user.type(editor(), " more");
    await user.click(rowButton(rows()[1]!, "Edit")!);
    expect(editor().value).toBe("Two");
    expect(field().value).toBe("One more");
    expect(screen.getByText(unsavedText)).toBeTruthy();
  });

  test.each([
    ["accepted", ok(undefined), "One more", ""],
    ["refused", failure("Too late."), "One", "One more"],
  ] as const)(
    "an earlier save leaves the next edit open and focused when %s",
    async (_, outcome, first, kept) => {
      const { user, source } = startQueue(three());
      const saved = deferred<Outcome<void>>();
      source.editQueued.mockReturnValueOnce(saved.promise);
      await openQueue();
      await user.click(rowButton(rows()[0]!, "Edit")!);
      await user.type(editor(), " more{Enter}");
      await user.click(rowButton(rows()[1]!, "Edit")!);
      await user.type(editor(), " more");
      await act(async () => saved.resolve(outcome));
      expect(texts()[0]).toBe(first);
      expect(editor().value).toBe("Two more");
      expect(document.activeElement).toBe(editor());
      expect(field().value).toBe(kept);
    },
  );

  test("a stale edit keeps the draft and saves against the revision it opened", async () => {
    const original = { ...three()[0]!, revision: 1 };
    const { user, source } = startQueue([original]);
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    const file: Attachment = { name: "a.txt", kind: "file", size: 3, mediaType: null, id: "a" };
    const changed = { ...original, revision: 2, text: "read this", attachments: [file] };
    await act(async () => source.setQueue("a", [changed]));
    source.editQueued.mockResolvedValueOnce(failure("Message changed."));
    await user.type(editor(), " more{Enter}");
    expect(source.editQueued).toHaveBeenCalledExactlyOnceWith("a", "f1", "One more", [], 1);
    expect(editor().value).toBe("One more");
    expect(editor().readOnly).toBe(false);
    expect(within(list()!).getByText("read this")).toBeTruthy();
    expect(within(list()!).getByText("Attachment · a.txt")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(source.editQueued).toHaveBeenCalledOnce();
    await act(async () => source.setQueue("a", [{ ...changed, revision: 3, text: "One more" }]));
    expect(editor().value).toBe("One more");
    await user.click(rowButton(rows()[0]!, "Replace")!);
    expect(source.editQueued).toHaveBeenLastCalledWith("a", "f1", "One more", [], 3);
    expect(texts()).toEqual(["One more"]);
  });

  test("a lost save reply succeeds when the refreshed text and files match", async () => {
    const original = three()[0]!;
    const { user, source } = startQueue([original]);
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    source.editQueued.mockResolvedValueOnce(failed(appFailures.timeout));
    source.queue.mockResolvedValueOnce(ok([{ ...original, text: "One more", revision: 1 }]));
    await user.type(editor(), " more{Enter}");
    await waitFor(() => expect(texts()).toEqual(["One more"]));
    expect(screen.queryByText(appFailures.timeout)).toBeNull();
    expect(source.editQueued).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(field());
  });

  test("Escape during a save keeps the edit open if the save fails", async () => {
    const { user, source } = startQueue(three());
    const saved = deferred<Outcome<void>>();
    source.editQueued.mockReturnValueOnce(saved.promise);
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    await user.type(editor(), " more{Enter}{Escape}");
    await act(async () => saved.resolve(failure("Too late.")));
    expect(editor().value).toBe("One more");
    expect(editor().readOnly).toBe(false);
  });

  test.each(["Save", "Replace"])(
    "a refused %s leaves an unchanged caption out of the draft after attachment removal",
    async (action) => {
      const file: Attachment = { name: "a.txt", kind: "file", size: 3, mediaType: null, id: "a" };
      const { user, source } = startQueue([{ ...three()[0]!, attachments: [file] }]);
      const saved = deferred<Outcome<void>>();
      await openQueue();
      await user.click(rowButton(rows()[0]!, "Edit")!);
      await user.click(rowButton(rows()[0]!, "Remove a.txt")!);
      if (action === "Replace") {
        const changed = { ...three()[0]!, attachments: [file], text: "Updated", revision: 1 };
        await act(async () => source.setQueue("a", [changed]));
        source.editQueued.mockResolvedValueOnce(failure("Message changed."));
        await user.click(rowButton(rows()[0]!, "Save")!);
      }
      source.editQueued.mockReturnValueOnce(saved.promise);
      await user.click(rowButton(rows()[0]!, action)!);
      expect(source.editQueued).toHaveBeenLastCalledWith(
        "a",
        "f1",
        "One",
        [],
        action === "Replace" ? 1 : undefined,
      );
      await openSession("b");
      await act(async () => saved.resolve(failure("Too late.")));
      await openSession("a");
      expect(field().value).toBe("");
    },
  );

  test("reconnecting reads an unchanged queue after a failed read", async () => {
    const { source } = startQueue(three(), "stopped");
    source.queue.mockResolvedValueOnce(failure("Connection lost."));
    await openSession();
    await screen.findByText("Connection lost.");
    act(() => source.disconnect());
    await act(async () => source.reconnect());
    expect(list()).not.toBeNull();
    expect(texts()).toEqual(["One", "Two", "Three"]);
    expect(screen.queryByText("Connection lost.")).toBeNull();
  });

  test("a large paste in a queued edit waits for its own upload and saves its id", async () => {
    const { user, source } = startQueue(three());
    const reply = deferred<Outcome<Attachment>>();
    vi.spyOn(source, "upload").mockReturnValue(reply.promise);
    await openQueue();
    await user.click(rowButton(rows()[1]!, "Edit")!);
    expect(pasteText(editor(), "a".repeat(5001))).toBe(false);
    fireEvent.keyDown(editor(), { key: "Enter" });
    expect(source.editQueued).not.toHaveBeenCalled();
    reply.resolve(
      ok({ name: "Pasted text.txt", kind: "file", size: 5001, id: "p", mediaType: null }),
    );
    await screen.findByRole("group", { name: /Pasted text.*ready/ });
    fireEvent.keyDown(editor(), { key: "Enter" });
    expect(source.editQueued).toHaveBeenCalledExactlyOnceWith("a", "f2", "Two", ["p"], undefined);
    expect(field().value).toBe("");
  });

  test("Return can add lines in a waiting message and Cmd+Enter saves it", async () => {
    writeSavedSetting("composer.returnKey", "newline");
    const { user, source } = startQueue(three(), "working", {
      features: [queueEditsFeature],
    });
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    await user.keyboard("{Enter}more{Shift>}{Enter}{/Shift}again");
    fireEvent.keyDown(editor(), { key: "Enter", metaKey: true, isComposing: true });
    fireEvent.keyDown(editor(), { key: "Enter", metaKey: true, keyCode: 229 });
    expect(source.editQueued).not.toHaveBeenCalled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(source.editQueued).toHaveBeenCalledExactlyOnceWith(
      "a",
      "f1",
      "One\nmore\nagain",
      [],
      undefined,
    );
  });

  test("a message is changed in its row, which keeps its place, and the box keeps what is in it", async () => {
    const { user, source } = startQueue(three(), "working");
    await openQueue();
    await user.type(field(), "A draft");
    await user.click(rowButton(rows()[1]!, "Edit")!);
    expect(document.activeElement).toBe(editor());
    await user.type(editor(), "!{Escape}");
    expect(source.editQueued).not.toHaveBeenCalled();
    await user.click(rowButton(rows()[1]!, "Edit")!);
    await user.type(editor(), " and a half{Enter}");
    expect(source.editQueued).toHaveBeenCalledExactlyOnceWith(
      "a",
      "f2",
      "Two and a half",
      [],
      undefined,
    );
    await waitFor(() => expect(texts()).toEqual(["One", "Two and a half", "Three"]));
    expect(field().value).toBe("A draft");
    expect(document.activeElement).toBe(field());
  });

  test("a change to a message that the agent took meanwhile goes to the box", async () => {
    const { user, source } = startQueue(three(), "working");
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Edit")!);
    await user.type(editor(), " more");
    act(() => source.setQueue("a", three().slice(1)));
    await waitFor(() => expect(field().value).toBe("One more"));
    expect(rows()).toHaveLength(2);
    expect(screen.getByText(changeLeftText).className).toContain("text-muted");
  });

  test("opening another session keeps an unsaved change in the box, and one being saved only when it is refused", async () => {
    const { user, source } = startQueue(three(), "working");
    await openQueue();
    const leaveWith = async (more: string) => {
      await user.click(rowButton(rows()[0]!, "Edit")!);
      await user.type(editor(), more);
      await openSession("b");
      expect(field().value).toBe("");
    };
    await leaveWith(" more");
    await openSession("a");
    expect(field().value).toBe("One more");
    expect(screen.getByText(unsavedText)).toBeTruthy();
    expect(source.editQueued).not.toHaveBeenCalled();
    await user.clear(field());

    for (const [outcome, kept] of [
      [ok(undefined), ""],
      [failure("Too late."), "One again"],
    ] as const) {
      const saved = deferred<Outcome<void>>();
      source.editQueued.mockReturnValueOnce(saved.promise);
      await leaveWith(" again{Enter}");
      await act(async () => saved.resolve(outcome));
      await openSession("a");
      expect(field().value).toBe(kept);
    }
  });

  test("undoing the second removal last keeps the original queue order", async () => {
    const { source } = startQueue(three(), "working");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Remove")!));
    await act(async () => source.setQueue("a", [three()[0]!, three()[2]!]));
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Remove")!));
    await act(async () => source.setQueue("a", [three()[2]!]));
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
    expect(texts()).toEqual(["Undo", "Two", "Three"]);
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Undo")!));
    expect(texts()).toEqual(["One", "Two", "Three"]);
  });

  test("Undo keeps a new arrival behind both removed messages", async () => {
    const { source } = startQueue(three().slice(0, 2), "working");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Remove")!));
    await act(async () => source.setQueue("a", three().slice(1)));
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Remove")!));
    await act(async () => source.setQueue("a", three().slice(2)));
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Undo")!));
    expect(texts()).toEqual(["One", "Undo", "Three"]);
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
    expect(texts()).toEqual(["One", "Two", "Three"]);
  });

  test("Undo preserves a move between removals", async () => {
    const { source } = startQueue(three().slice(0, 2), "working");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Remove")!));
    await act(async () => source.setQueue("a", [three()[2]!, three()[1]!]));
    await act(async () => fireEvent.click(rowButton(rows()[2]!, "Remove")!));
    const four = queueEntry("f4", "follow-up", "Four");
    await act(async () => source.setQueue("a", [three()[2]!, four]));
    expect(texts()).toEqual(["Three", "Undo", "Undo", "Four"]);
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
    expect(texts()).toEqual(["Three", "One", "Undo", "Four"]);
    await act(async () => fireEvent.click(rowButton(rows()[2]!, "Undo")!));
    expect(texts()).toEqual(["Three", "One", "Two", "Four"]);
  });

  test("Undo stays ahead of a restored successor from another device", async () => {
    const [one, two, last] = three().map((entry, at) => ({ ...entry, at }));
    const { source } = startQueue([one!, last!], "working");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Remove")!));
    await act(async () => source.setQueue("a", [two!, last!]));
    expect(texts()).toEqual(["Undo", "Two", "Three"]);
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Undo")!));
    expect(texts()).toEqual(["One", "Two", "Three"]);
  });

  test("Undo keeps its place when a new message moves to the front", async () => {
    const { source } = startQueue(three().slice(0, 2), "working");
    const four = queueEntry("f4", "follow-up", "Four");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Remove")!));
    await act(async () => source.setQueue("a", [three()[2]!, three()[0]!, four]));
    expect(texts()).toEqual(["Three", "One", "Undo", "Four"]);
    await act(async () => fireEvent.click(rowButton(rows()[2]!, "Undo")!));
    expect(texts()).toEqual(["Three", "One", "Two", "Four"]);
  });

  test("Undo stays behind an older message restored on another device", async () => {
    const [one, two] = three();
    const { source } = startQueue([two!], "working");
    const four = queueEntry("f4", "follow-up", "Four");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Remove")!));
    await act(async () => source.setQueue("a", []));
    await act(async () =>
      source.setQueue("a", [
        { ...one!, at: two!.at - 1 },
        { ...four, at: two!.at + 1 },
      ]),
    );
    expect(texts()).toEqual(["One", "Undo", "Four"]);
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
    expect(texts()).toEqual(["One", "Two", "Four"]);
  });

  test("uncertain delivery shows how to retry and sends the displayed revision", async () => {
    const { source, user } = startQueue([{ ...three()[0]!, held: true, revision: 2 }], "working");
    await openQueue();
    expect(rows()[0]!.textContent).toContain("Delivery uncertain. Use Send now to retry.");
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(source.sendQueued).toHaveBeenCalledExactlyOnceWith("a", "f1", 2);
  });

  test("a removed message says so in its own place, and Undo puts it back there", async () => {
    const { source } = startQueue(three(), "working");
    await openQueue();
    fireEvent.click(rowButton(rows()[1]!, "Remove")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f2", 0);
    expect(rows()[1]!.textContent).toBe("Removed·Undo");
    await act(async () => source.setQueue("a", [three()[0]!, three()[2]!]));
    expect(rows()[1]!.textContent).toBe("Removed·Undo");
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
    expect(source.restoreQueued).toHaveBeenCalledExactlyOnceWith("a", "f2");
    expect(texts()).toEqual(["One", "Two", "Three"]);

    await act(async () => fireEvent.click(rowButton(rows()[0]!, "Remove")!));
    fireEvent.pointerEnter(rows()[0]!);
    await act(async () => vi.advanceTimersByTime(undoTime * 2));
    expect(rows()[0]!.textContent).toBe("Removed·Undo");
    fireEvent.pointerLeave(rows()[0]!);
    await act(async () => vi.advanceTimersByTime(undoTime));
    expect(texts()).toEqual(["Two", "Three"]);
  });

  test("Undo remains available after losing the removal reply", async () => {
    const { source } = startQueue(three(), "working");
    const reply = deferred<Outcome<void>>();
    source.unqueue.mockReturnValueOnce(reply.promise);
    await openQueue();
    fireEvent.click(rowButton(rows()[1]!, "Remove")!);
    await act(async () => source.setQueue("a", [three()[0]!, three()[2]!]));
    act(() => source.disconnect());
    await act(async () => reply.resolve(failed(appFailures.connection_lost)));
    expect(texts()).toEqual(["One", "Undo", "Three"]);
    fireEvent.click(rowButton(rows()[1]!, "Undo")!);
    await act(async () => source.reconnect());
    expect(source.restoreQueued).toHaveBeenCalledExactlyOnceWith("a", "f2");
  });

  test("when Undo expires a lost removal reply does not hide a message still queued", async () => {
    const { source } = startQueue(three(), "working");
    source.unqueue.mockResolvedValueOnce(failed(appFailures.timeout));
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Remove")!));
    expect(texts()).toEqual(["One", "Undo", "Three"]);
    await act(async () => vi.advanceTimersByTime(undoTime));
    expect(texts()).toEqual(["One", "Two", "Three"]);
  });

  test("Undo while offline after confirmed removal waits for reconnect", async () => {
    const { source } = startQueue(three(), "working");
    await openQueue();
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Remove")!));
    await act(async () => source.setQueue("a", [three()[0]!, three()[2]!]));
    act(() => source.disconnect());
    await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
    expect(source.restoreQueued).not.toHaveBeenCalled();
    await act(async () => source.reconnect());
    expect(source.restoreQueued).toHaveBeenCalledExactlyOnceWith("a", "f2");
    expect(field().value).toBe("");
  });

  test.each(["queued", "next turn"])(
    "a lost restore reply does not duplicate the message (%s)",
    async (state) => {
      const { source } = startQueue(three(), "working");
      const reply = deferred<Outcome<void>>();
      source.restoreQueued.mockReturnValueOnce(reply.promise);
      await openQueue();
      await act(async () => fireEvent.click(rowButton(rows()[1]!, "Remove")!));
      await act(async () => source.setQueue("a", [three()[0]!, three()[2]!]));
      await act(async () => fireEvent.click(rowButton(rows()[1]!, "Undo")!));
      await act(async () => source.setQueue("a", three()));
      act(() => source.disconnect());
      await act(async () => reply.resolve(failed(appFailures.connection_lost)));
      if (state === "next turn") {
        await act(async () => {
          source.setQueue("a", [three()[0]!, three()[2]!]);
          source.write("a", { id: "f2", kind: "user", text: "Two", time: Date.now() });
        });
      }
      await act(async () => source.reconnect());
      expect(texts()).toEqual(state === "queued" ? ["One", "Two", "Three"] : ["One", "Three"]);
      expect(field().value).toBe("");
    },
  );

  test.each(["removed", "still queued", "expired"])(
    "Undo checks the queue after a lost removal reply (%s)",
    async (state) => {
      const { source } = startQueue(three(), "working");
      const reply = deferred<Outcome<void>>();
      source.unqueue.mockReturnValueOnce(reply.promise);
      await openQueue();
      fireEvent.click(rowButton(rows()[1]!, "Remove")!);
      fireEvent.click(rowButton(rows()[1]!, "Undo")!);
      if (state !== "still queued")
        await act(async () => source.setQueue("a", [three()[0]!, three()[2]!]));
      source.restoreQueued.mockImplementationOnce(async () => {
        if (state === "expired") return failure("Too late.");
        source.setQueue("a", three());
        return done();
      });
      act(() => source.disconnect());
      await act(async () => reply.resolve(failed(appFailures.connection_lost)));
      expect(source.restoreQueued).not.toHaveBeenCalled();
      await act(async () => source.reconnect());
      if (state === "still queued") expect(source.restoreQueued).not.toHaveBeenCalled();
      else expect(source.restoreQueued).toHaveBeenCalledExactlyOnceWith("a", "f2");
      if (state === "expired") expect(field().value).toBe("Two");
      else {
        expect(texts()).toEqual(["One", "Two", "Three"]);
        expect(field().value).toBe("");
      }
    },
  );

  test("a recovered reused attachment can be sent after Undo expires", async () => {
    const file: Attachment = { name: "a.txt", kind: "file", size: 3, mediaType: null, id: "a" };
    const { user, source } = startQueue(
      [{ ...three()[0]!, attachments: [file], reused: [file.id] }],
      "done",
    );
    source.restoreQueued.mockResolvedValueOnce(failure("Too late."));
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Remove")!);
    await user.click(rowButton(rows()[0]!, "Undo")!);
    await screen.findByText("Too late.");
    await user.click(button("Send")!);
    expect(source.send.mock.calls[0]?.[4]).toBe(true);
  });

  test("a message that cannot be put back keeps its words in the box", async () => {
    const { user, source } = startQueue(three(), "working");
    source.restoreQueued.mockResolvedValueOnce(failure("Too late."));
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Remove")!);
    await user.click(rowButton(rows()[0]!, "Undo")!);
    expect(await screen.findByText("Too late.")).toBeTruthy();
    expect(field().value).toBe("One");
  });

  test("the same message keeps keyboard focus while a move finishes", async () => {
    const { user, source } = startQueue(three(), "working");
    const moved = deferred<Outcome<void>>();
    source.moveQueued.mockReturnValueOnce(moved.promise);
    await openQueue();
    const handle = rowButton(rows()[0]!, "Move, 1 of 3")!;
    handle.focus();
    await user.keyboard("{ArrowDown}");
    expect(texts()).toEqual(["Two", "One", "Three"]);
    expect(handle.matches(":disabled")).toBe(false);
    expect(document.activeElement).toBe(handle);
    await user.keyboard("{ArrowDown}");
    expect(source.moveQueued).toHaveBeenCalledTimes(1);
    await act(async () => moved.resolve(ok(undefined)));
    await user.keyboard("{ArrowDown}");
    expect(source.moveQueued).toHaveBeenLastCalledWith("a", "f1", null);
    expect(texts()).toEqual(["Two", "Three", "One"]);
    expect(document.activeElement).toBe(handle);
  });

  test("keyboard moves keep the focused message in view in an overflowing queue", async () => {
    const { user } = startQueue([
      ...three(),
      queueEntry("f4", "follow-up", "Four"),
      queueEntry("f5", "follow-up", "Five"),
    ]);
    await openQueue();
    const first = rows()[0]!;
    const handle = rowButton(first, "Move, 1 of 5")!;
    const positions: number[] = [];
    first.scrollIntoView = (options) => {
      if (typeof options === "object" && options.block === "nearest")
        positions.push(rows().indexOf(first));
    };
    handle.focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(handle);
    expect(positions).toEqual([1, 2, 3, 4]);
  });

  test("a message moves by a drag and by the arrow keys", async () => {
    const { source } = startQueue(three(), "working");
    await openQueue();
    const handle = (at: number) => within(rows()[at]!).getByRole("button", { name: /^Move/ });
    fireEvent.keyDown(handle(0), { key: "ArrowUp" });
    expect(source.moveQueued).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(handle(0), { key: "ArrowDown" }));
    expect(source.moveQueued).toHaveBeenLastCalledWith("a", "f1", "f3");
    expect(texts()).toEqual(["Two", "One", "Three"]);
    for (const [at, row] of rows().entries())
      row.getBoundingClientRect = () => new DOMRect(0, at * 30, 100, 30);
    fireEvent.pointerDown(handle(2), { button: 0 });
    await act(async () => fireEvent.pointerMove(window, { clientY: 2 }));
    expect(texts()).toEqual(["Three", "Two", "One"]);
    await act(async () => fireEvent.pointerUp(window));
    expect(source.moveQueued).toHaveBeenLastCalledWith("a", "f3", "f2");
    source.queue.mockResolvedValueOnce(ok(three()));
    source.moveQueued.mockResolvedValueOnce(failure("It did not move."));
    await act(async () => fireEvent.keyDown(handle(0), { key: "ArrowDown" }));
    expect(await screen.findByText("It did not move.")).toBeTruthy();
    await waitFor(() => expect(texts()).toEqual(["One", "Two", "Three"]));
  });

  test("Send now hands a message to the running agent, and is not there for one that takes none", async () => {
    const { user, source } = startQueue(three(), "working");
    await openQueue();
    await user.type(field(), "A draft");
    await user.click(rowButton(rows()[1]!, "Send now")!);
    expect(source.sendQueued).toHaveBeenCalledExactlyOnceWith("a", "f2", 0);
    await waitFor(() => expect(rows()[1]!.textContent).toContain("Waiting for the agent"));
    expect(field().value).toBe("A draft");
    cleanup();
    startQueue(three(), "working", { agent: withoutSteer });
    await openQueue();
    expect(rowButtons(rows()[0]!)).toEqual(["Move, 1 of 3", "Edit", "Stop and send", "Remove"]);
  });

  describe("while an agent works that takes no messages", () => {
    const why = (words: string) =>
      `sample-ready takes no messages while it works, so ${words} until it has finished.`;
    const deaf = { agent: withoutSteer };
    const press = (at = 0) => fireEvent.click(rowButton(rows()[at]!, "Stop and send")!);

    /** A queue whose stop is answered by the test, and that hands over what is sent. */
    async function startStopping(state: Session = session("a", { state: "working" })) {
      const { source, user } = startQueue(three(), "working", deaf);
      act(() => source.put({ sessions: [{ ...state, queue: queueNow(source) } as Session] }));
      const { stop: end } = source;
      const answer = deferred<Outcome<void>>();
      const stop = vi.spyOn(source, "stop").mockImplementation(async (id) => {
        const outcome = await answer.promise;
        return outcome.ok ? end(id) : outcome;
      });
      source.sendQueued.mockImplementation(async (id, entry) => {
        source.setQueue(
          id,
          three().filter((other) => other.id !== entry),
        );
        return done();
      });
      await openQueue();
      return { source, user, stop, answer: (outcome = done()) => answer.resolve(outcome) };
    }
    const queueNow = (source: ReturnType<typeof startQueue>["source"]) =>
      source.getState()!.sessions.find(({ id }) => id === "a")!.queue;

    test("a line says so with its name, and goes when it no longer works", async () => {
      const { source } = startQueue(three(), "working", deaf);
      await openQueue();
      expect(screen.getByText(why("these wait"))).toBeTruthy();
      await hoverForTooltip(rowButton(rows()[0]!, "Stop and send")!);
      expect(screen.getByText(stopAndSendHint)).toBeTruthy();
      act(() => source.setQueue("a", three().slice(0, 1)));
      expect(await screen.findByText(why("this one waits"))).toBeTruthy();
      act(() =>
        source.put({ sessions: [session("a", { state: "stopped", queue: queueNow(source) })] }),
      );
      expect(screen.queryByText(why("this one waits"))).toBeNull();
      expect(screen.getByText(waitingLine)).toBeTruthy();
      expect(rowButtons(rows()[0]!)).toEqual(["Edit", "Send now", "Remove"]);
    });

    test("neither the line nor the button is there for an agent that takes them", async () => {
      startQueue(three(), "working");
      await openQueue();
      expect(screen.queryByText(/takes no messages/)).toBeNull();
      expect(rowButtons(rows()[0]!)).toEqual(["Move, 1 of 3", "Edit", "Send now", "Remove"]);
    });

    test("neither the line nor the button is there before the agents are listed", async () => {
      const { source } = startQueue(three(), "working", deaf);
      const listed = deferred<void>();
      const list = source.listAgents.getMockImplementation()!;
      source.listAgents.mockImplementation(async (...args) => {
        await listed.promise;
        return list(...args);
      });
      await openQueue();
      expect(screen.queryByText(/takes no messages/)).toBeNull();
      expect(rowButtons(rows()[0]!)).toEqual(["Move, 1 of 3", "Edit", "Remove"]);
      await act(async () => listed.resolve());
      expect(await screen.findByText(why("these wait"))).toBeTruthy();
      expect(rowButton(rows()[0]!, "Stop and send")).not.toBeNull();
    });

    test("a server that cannot send a waiting message has the line without the button", async () => {
      startQueue(three(), "working", { ...deaf, features: [queueEditsFeature] });
      await openQueue();
      expect(await screen.findByText(why("these wait"))).toBeTruthy();
      expect(rowButtons(rows()[0]!)).toEqual(["Edit", "Remove"]);
    });

    test("the report of a subagent has no button and does not count for the line", async () => {
      const text = 'Session "New shop" (b) ended its turn: done. The following report comes from';
      startQueue(
        [{ ...queueEntry("r1", "follow-up", text), from: { session: "b" } }, queueEntry("f1")],
        "working",
        deaf,
      );
      await openQueue();
      expect(await screen.findByText(why("this one waits"))).toBeTruthy();
      expect(rowButton(rows()[0]!, "Stop and send")).toBeNull();
      expect(rowButton(rows()[1]!, "Stop and send")).not.toBeNull();
    });

    test("nothing is stopped for a message that cannot be sent", async () => {
      const { source, stop } = await startStopping(
        session("a", { state: "working", worktree: { branch: "work", state: "removed" } }),
      );
      const send = rowButton(rows()[0]!, "Stop and send")!;
      expect(send.getAttribute("aria-disabled")).toBe("true");
      press();
      expect(stop).not.toHaveBeenCalled();
      expect(source.sendQueued).not.toHaveBeenCalled();
    });

    test("Stop and send sends once the agent has stopped, and leaves the box alone", async () => {
      const { source, user, stop, answer } = await startStopping();
      const seen = [{ ...three()[0]!, revision: 4 }, ...three().slice(1)];
      await act(async () => source.setQueue("a", seen));
      await user.type(field(), "A draft");
      press();
      expect(stop).toHaveBeenCalledExactlyOnceWith("a");
      expect(source.sendQueued).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(field());
      const off = (at: number, name: string) => {
        const button = rowButton(rows()[at]!, name)!;
        return button.matches(":disabled") || button.getAttribute("aria-disabled") === "true";
      };
      for (const name of ["Edit", "Stop and send", "Remove"]) expect(off(0, name)).toBe(true);
      expect([off(1, "Stop and send"), off(1, "Remove")]).toEqual([true, false]);
      press();
      await act(async () => answer());
      expect(source.sendQueued).toHaveBeenCalledExactlyOnceWith("a", "f1", 4);
      expect(stop).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(texts()).toEqual(["Two", "Three"]));
      expect(field().value).toBe("A draft");
    });

    test("a stop that fails says why, and the message stays and is not sent", async () => {
      const { source, answer } = await startStopping();
      press();
      await act(async () => answer(failure("It did not stop.")));
      expect(await screen.findByText("It did not stop.")).toBeTruthy();
      expect(source.sendQueued).not.toHaveBeenCalled();
      expect(texts()).toEqual(["One", "Two", "Three"]);
      expect(rowButton(rows()[0]!, "Stop and send")!.getAttribute("aria-disabled")).toBe("false");
    });

    test("a message that cannot be sent after the stop stays, with the reason and Send now", async () => {
      const { source, answer } = await startStopping();
      source.sendQueued.mockResolvedValueOnce(failure("The disk is full."));
      press();
      await act(async () => answer());
      expect(await screen.findByText("The disk is full.")).toBeTruthy();
      expect(texts()).toEqual(["One", "Two", "Three"]);
      expect(rowButton(rows()[0]!, "Send now")!.getAttribute("aria-disabled")).toBe("false");
      expect(screen.getByText(waitingLine)).toBeTruthy();
    });

    test("a message that the agent got before the stop goes away without a failure", async () => {
      const { source, answer } = await startStopping();
      source.sendQueued.mockImplementationOnce(async () => {
        source.setQueue("a", three().slice(1));
        return failed("That message is no longer waiting.", errorCode.notFound);
      });
      press();
      const reads = source.queue.mock.calls.length;
      await act(async () => answer());
      await waitFor(() => expect(texts()).toEqual(["Two", "Three"]));
      expect(source.queue.mock.calls.length).toBeGreaterThan(reads);
      expect(screen.queryByText("That message is no longer waiting.")).toBeNull();
    });

    test("an agent that has just finished is not stopped", async () => {
      const { source, stop } = await startStopping();
      const send = rowButton(rows()[0]!, "Stop and send")!;
      await act(async () => {
        source.put({ sessions: [session("a", { state: "done", queue: queueNow(source) })] });
        send.click();
      });
      expect(stop).not.toHaveBeenCalled();
      expect(source.sendQueued).toHaveBeenCalledExactlyOnceWith("a", "f1", 0);
    });

    test("nothing is sent when the connection is lost during the stop", async () => {
      const { source, answer } = await startStopping();
      press();
      act(() => source.disconnect());
      await act(async () => answer());
      expect(await screen.findByText(appFailures.not_connected)).toBeTruthy();
      expect(source.sendQueued).not.toHaveBeenCalled();
    });

    test("background work is asked about first: Cancel does nothing, and Stop does both", async () => {
      const hold = { reason: "Build", until: Date.now() + 3_600_000 };
      const { source, user, stop, answer } = await startStopping(
        session("a", { state: "working", hold }),
      );
      const question = () => screen.findByRole("dialog", { name: "Stop the background work?" });
      press();
      await user.click(within(await question()).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(stop).not.toHaveBeenCalled();
      expect(rowButton(rows()[0]!, "Stop and send")!.getAttribute("aria-disabled")).toBe("false");
      press();
      await user.click(within(await question()).getByRole("button", { name: "Stop" }));
      expect(stop).toHaveBeenCalledExactlyOnceWith("a");
      expect(source.sendQueued).not.toHaveBeenCalled();
      await act(async () => answer());
      expect(source.sendQueued).toHaveBeenCalledExactlyOnceWith("a", "f1", 0);
      await waitFor(() => expect(document.activeElement).toBe(field()));
    });
  });

  test("a server without the new ways gets only what it knows", async () => {
    startQueue(three(), "working", { features: [] });
    await openQueue();
    expect(rowButtons(rows()[0]!)).toEqual(["Edit", "Remove"]);
    fireEvent.click(rowButton(rows()[0]!, "Remove")!);
    await waitFor(() => expect(texts()).toEqual(["Two", "Three"]));
  });

  test("on an older server, a failed Edit, Send now or Remove says why and keeps the row; Alt+Up edits the newest follow-up from an empty field only", async () => {
    const { user, source } = startQueue(
      [
        queueEntry("f1", "follow-up", "Older"),
        queueEntry("f2", "follow-up", "Newest"),
        queueEntry("s1", "steer", "A steer"),
      ],
      "done",
      { features: [] },
    );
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
    expect(source.unqueue).toHaveBeenLastCalledWith("a", "f2", 0);
    await waitFor(() => expect(field().value).toBe("Newest"));
  });

  test("on an older server, Send now takes the entry out and then starts a turn, returning the text when that fails; Remove's row goes when the source reports it", async () => {
    const { user, source } = startQueue(
      [
        queueEntry("f1", "follow-up", "Run this now"),
        queueEntry("f2", "follow-up", "Too late"),
        queueEntry("f3", "follow-up", "Drop me"),
      ],
      "done",
      { features: [] },
    );
    await openQueue();
    await user.click(rowButton(rows()[0]!, "Send now")!);
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "f1", 0);
    await waitFor(() =>
      expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Run this now", "start"),
    );
    expect(source.unqueue.mock.invocationCallOrder[0]).toBeLessThan(
      source.send.mock.invocationCallOrder[0]!,
    );
    expect(field().value).toBe("");

    await user.click(rowButton(rows()[2]!, "Remove")!);
    expect(source.unqueue).toHaveBeenLastCalledWith("a", "f3", 0);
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
  const startTwo = () =>
    startApp({
      sessions: [session("a"), session("b")],
      features: [skillsFeature, "large-attachments"],
    });
  afterEach(() => {
    for (const { id } of savedPrompts()) removePrompt(id);
  });

  const names = () =>
    screen.getAllByRole("option").map((row) => within(row).getByTestId("offer-name").textContent);
  const skills = (...names: string[]) =>
    ok({
      skills: names.map((name) => ({
        name,
        hint: null,
        description: `About ${name}`,
        skill: true as const,
      })),
    });

  const withText = () =>
    startApp({
      sessions: [session("a"), session("b")],
      features: [skillsFeature, skillTextFeature],
    });
  const local = (name: string) => ({
    name,
    description: `About\n${name}`,
    hint: null,
    skill: true as const,
    canInsertText: true as const,
  });
  const instructions = "Check the names.\nRead the summary.\nList the changes.";

  test("without a folder only slash looks up the added agent's defaults", async () => {
    const agent = { ...agentWith("acpink", { commands: true }), name: "Ink", acp: { auth: [] } };
    const source = createMockSource({ projects: [], sessions: [] }, { agents: [agent] });
    const lookup = vi.spyOn(source, "acpOffers").mockResolvedValue(
      ok({
        options: [],
        auth: [],
        known: true,
        commands: [{ name: "mix", description: null, hint: "colors" }],
      }),
    );
    const files = vi.spyOn(source, "findFiles");
    const { user } = renderApp({ source });
    await waitFor(() => expect(newSessionView()).toBeTruthy());
    typeInto("/");
    await screen.findByText("Ink · colors");
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "acpink", target: undefined }),
    );
    await user.keyboard("{Enter}");
    expect(messageField().value).toBe("/mix ");
    typeInto("@");
    expect(files).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("the first slash shows added-agent commands and skills, then replaces the list", async () => {
    const agent = { ...agentWith("acpink", { commands: true }), name: "Ink", acp: { auth: [] } };
    const { source, user } = startApp({
      sessions: [],
      agents: [agent],
      features: ["acp-offers", skillsFeature],
    });
    const lookup = vi
      .spyOn(source, "acpOffers")
      .mockResolvedValueOnce(
        ok({
          options: [],
          auth: [],
          known: true,
          commands: [
            { name: "mix", description: null, hint: "colors" },
            { name: "draw", description: "Draw", hint: null, skill: true as const },
          ],
        }),
      )
      .mockResolvedValue(ok({ options: [], auth: [], commands: [], known: true }));
    await waitFor(() => expect(newSessionView()).toBeTruthy());
    typeInto("/");
    await screen.findAllByRole("option");
    expect(names()).toEqual(["/draw", "/mix"]);
    expect(screen.getByText("Ink · colors")).toBeTruthy();
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "acpink", target: { project: "p1" } }),
    );
    await user.keyboard("{ArrowDown}{Enter}");
    expect(messageField().value).toBe("/mix ");
    typeInto("/");
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("/mix")).toBeNull());
    expect(messageField().value).toBe("/");
  });

  test("long descriptions give way to the names of skills, prompts, commands and files", async () => {
    const { source } = withText();
    const description = "Many details about this choice. ".repeat(30).trim();
    vi.spyOn(source, "listSkills").mockResolvedValue(
      ok({ skills: [{ ...local("plan"), description }] }),
    );
    vi.spyOn(source, "listCommands").mockResolvedValue(
      ok({ known: true, commands: [{ name: "run", description, hint: null }] }),
    );
    act(() => void savePrompt({ name: "Reply", text: description }));
    vi.spyOn(source, "findFiles").mockResolvedValue(files("deep/".repeat(60) + "note.md"));
    await openSession();
    const check = async (word: string, expected: string[]) => {
      typeInto(word);
      const rows = await screen.findAllByRole("option");
      expect(names()).toEqual(expected);
      for (const row of rows) {
        const name = within(row).getByTestId("offer-name");
        expect(name.classList).toContain("shrink-0");
        expect(name.classList).toContain("truncate");
        expect(within(row).getByTitle(/.+/).classList).toContain("min-w-0");
      }
    };
    await check("/", ["/plan", "Reply", "/run"]);
    await check(":", ["plan"]);
    await check("@note", ["note.md"]);
  });

  test("reported skills still invoke when local lookup fails and a colon offers to retry", async () => {
    const { source, user } = startApp({
      sessions: [session("a", { agent: "codex" })],
      agents: [agentWith("codex", { commands: true })],
      features: [skillsFeature, skillTextFeature],
    });
    const reported = { name: "plan", skill: true as const, description: "Plan a task", hint: null };
    const localFailure = "Could not find the agent's skill folders. Try again.";
    vi.spyOn(source, "listCommands").mockResolvedValue(ok({ known: true, commands: [reported] }));
    const list = vi
      .spyOn(source, "listSkills")
      .mockResolvedValue(ok({ skills: [reported], localFailure }));
    await openSession();
    typeInto("/");
    await user.click(await screen.findByRole("option"));
    expect(messageField().value).toBe("/plan ");
    typeInto("Use :pl");
    await screen.findByText(localFailure);
    expect(screen.queryByText("No skills to insert.")).toBeNull();
    expect(messageField().value).toBe("Use :pl");
    list.mockResolvedValue(ok({ skills: [local("plan")] }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("option");
    expect(names()).toEqual(["plan"]);
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a colon lists only readable skills, then Enter inserts all lines at the caret for a one-time edit", async () => {
    const { source, user } = withText();
    const list = vi.spyOn(source, "listSkills").mockResolvedValue(
      ok({
        skills: [
          local("preview"),
          local("review"),
          { name: "remote", skill: true as const, description: null, hint: null },
        ],
      }),
    );
    const read = vi.spyOn(source, "readSkill").mockResolvedValue(ok({ text: instructions }));
    await openSession();
    for (const word of ["word:", "12:30", "https://shop", "host:80", "name:user"]) {
      typeInto(word);
      expect(screen.queryByRole("listbox")).toBeNull();
    }
    expect(list).not.toHaveBeenCalled();
    typeInto("Please : now", "Please :".length);
    await screen.findAllByRole("option");
    expect(names()).toEqual(["preview", "review"]);
    expect(screen.getByTitle("About review")).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
    typeInto("Please :rev now", "Please :re".length);
    expect(names()).toEqual(["review", "preview"]);
    await user.keyboard("{ArrowDown}");
    expect(selected()?.textContent).toContain("preview");
    await user.keyboard("{ArrowUp}{Enter}");
    expect(read).toHaveBeenCalledExactlyOnceWith("sample-ready", { session: "a" }, "review");
    expect(messageField().value).toBe(`Please ${instructions} now`);
    expect(messageField().selectionStart).toBe("Please ".length + instructions.length);
    expect(messageField().selectionEnd).toBe(messageField().selectionStart);
    expect(document.activeElement).toBe(messageField());
    expect(getDraft("a")).toBe(messageField().value);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
    const edited = instructions.replace("Read the summary.", "Read the whole report.");
    typeInto(`Please ${edited} now`);
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", `Please ${edited} now`, "start");
    typeInto(":review");
    await screen.findByRole("option", { name: /^review/ });
    expect(names()).toEqual(["review", "preview"]);
    await user.keyboard("{Tab}");
    expect(messageField().value).toBe(instructions);
    expect(read).toHaveBeenCalledTimes(2);
    await user.keyboard("{Control>}z{/Control}");
    expect(messageField().value).toBe(":review");
  });

  test("Insert as text keeps attachments, quotes and Markdown, and the row still invokes the skill", async () => {
    const { source, user } = withText();
    const body = "  # Title\n\n    one\n    two\n";
    vi.spyOn(source, "listSkills").mockResolvedValue(ok({ skills: [local("skill:tidy")] }));
    const read = vi.spyOn(source, "readSkill").mockResolvedValue(ok({ text: body }));
    await openSession();
    const draft = sessionDraft(source, "a");
    const chips = uploaded([{ id: "a", kind: "file", name: "plan.txt", mediaType: null, size: 3 }]);
    const quote = { kind: "quote" as const, text: "First", source: "Answer" };
    act(() => draft.update({ chips, excerpts: [quote] }));
    typeInto("Use /tidy here", 8);
    await user.click(await screen.findByRole("button", { name: /Insert as text/ }));
    expect(read).toHaveBeenCalledExactlyOnceWith("sample-ready", { session: "a" }, "skill:tidy");
    expect(draft.read()).toMatchObject({ text: `Use ${body} here`, chips, excerpts: [quote] });
    expect(document.activeElement).toBe(messageField());
    expect(messageField().selectionStart).toBe(4 + body.length);
    typeInto("Use /tidy");
    await user.click(await screen.findByRole("option", { name: /skill:tidy/ }));
    expect(messageField().value).toBe("Use /skill:tidy ");
    expect(read).toHaveBeenCalledOnce();
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a browser with native text insertion gets one edit of the full word, including its suffix", async () => {
    const { source, user } = withText();
    const original = Object.getOwnPropertyDescriptor(document, "execCommand");
    const insert = vi.fn((command: string, _show: boolean, body: string) => {
      const field = messageField();
      const start = field.selectionStart;
      const end = field.selectionEnd;
      const value = field.value.slice(0, start) + body + field.value.slice(end);
      fireEvent.input(field, { target: { value } });
      return command === "insertText";
    });
    Object.defineProperty(document, "execCommand", { value: insert, configurable: true });
    onTestFinished(() => {
      if (original) Object.defineProperty(document, "execCommand", original);
      else Reflect.deleteProperty(document, "execCommand");
    });
    vi.spyOn(source, "listSkills").mockResolvedValue(ok({ skills: [local("plan")] }));
    vi.spyOn(source, "readSkill").mockResolvedValue(ok({ text: "First\r\n  second\r\n" }));
    await openSession();
    typeInto("Use :plan today", 6);
    await screen.findByRole("option");
    await user.keyboard("{Enter}");
    expect(insert).toHaveBeenCalledExactlyOnceWith("insertText", false, "First\n  second\n");
    expect(messageField().value).toBe("Use First\n  second\n today");
    expect(messageField().selectionStart).toBe("Use First\n  second\n".length);
    expect(getDraft("a")).toBe(messageField().value);
    expect(sessionDraft(source, "a").read().insertion).toBeUndefined();
  });

  test("a lookup can be retried, an empty list says so, and Enter never sends while a skill is loading", async () => {
    const { source, user } = withText();
    const listing = deferred<Outcome<SkillsListResult>>();
    const reading = deferred<Outcome<SkillsReadResult>>();
    vi.spyOn(source, "listSkills")
      .mockReturnValueOnce(listing.promise)
      .mockResolvedValueOnce(skills())
      .mockResolvedValue(ok({ skills: [local("review")] }));
    vi.spyOn(source, "readSkill")
      .mockReturnValueOnce(reading.promise)
      .mockResolvedValue(ok({ text: "Ready" }));
    await openSession();
    typeInto(":re");
    await user.keyboard("{Enter}");
    expect(screen.getByText("Loading…")).toBeTruthy();
    await act(async () => listing.resolve(failed("Cannot list skills")));
    expect(screen.getByText("Cannot list skills")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No skills to insert.")).toBeTruthy();
    await user.keyboard("{Escape}");
    typeInto("Use :re");
    await screen.findByRole("option");
    await user.keyboard("{Enter}{Enter}{Control>}{Enter}{/Control}");
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
    expect(source.send).not.toHaveBeenCalled();
    expect(screen.getByText("Reading skill…")).toBeTruthy();
    expect(messageField().value).toBe("Use :re");
    await act(async () => reading.resolve(failed("This skill disappeared.")));
    expect(screen.getByText("This skill disappeared.")).toBeTruthy();
    expect(messageField().value).toBe("Use :re");
    expect(messageField().selectionStart).toBe(7);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(messageField().value).toBe("Use Ready");
    expect(document.activeElement).toBe(messageField());
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a skill that cannot fit leaves the message intact and counts Unicode code points", async () => {
    const { source, user } = withText();
    const text = "🐋".repeat(maxMessageLength - 2);
    vi.spyOn(source, "listSkills").mockResolvedValue(ok({ skills: [local("review")] }));
    vi.spyOn(source, "readSkill").mockResolvedValue(ok({ text }));
    await openSession();
    typeInto("XX :re");
    await screen.findByRole("option");
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/too long.*100,000/)).toBeTruthy();
    expect(messageField().value).toBe("XX :re");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("X :re");
    await screen.findByRole("option");
    await user.keyboard("{Enter}");
    expect(messageField().value).toBe("X " + text);
    expect(messageField().selectionStart).toBe(text.length + 2);
    expect(source.send).not.toHaveBeenCalled();
  });

  test("failed, empty and overfull reads leave the original quote and text untouched", async () => {
    const { source, user } = withText();
    vi.spyOn(source, "listSkills").mockResolvedValue(ok({ skills: [local("review")] }));
    vi.spyOn(source, "readSkill")
      .mockRejectedValueOnce(new Error("Private detail"))
      .mockResolvedValueOnce(ok({ text: "   \n" }))
      .mockResolvedValueOnce(ok({ text: "x".repeat(maxMessageLength - 4) }));
    await openSession();
    const draft = sessionDraft(source, "a");
    act(() =>
      draft.update({ excerpts: [{ kind: "quote", source: "Answer", text: "Read this." }] }),
    );
    typeInto("Use :re");
    const before = draft.read();
    await user.click(await screen.findByRole("option"));
    expect(await screen.findByText("Could not read this skill. Try again.")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("This skill has no instructions.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/too long with the words you added/)).toBeTruthy();
    expect(draft.read()).toBe(before);
    expect(messageField().value).toBe("Use :re");
    expect(document.activeElement).toBe(messageField());
    expect(source.send).not.toHaveBeenCalled();
  });

  test.each(["dismiss", "type", "move", "replace", "quote", "reconnect", "session", "agent"])(
    "a late skill read is discarded after %s",
    async (action) => {
      const { source, user } = withText();
      const reading = deferred<Outcome<SkillsReadResult>>();
      vi.spyOn(source, "listSkills").mockResolvedValue(
        ok({ skills: [local("one"), local("two")] }),
      );
      vi.spyOn(source, "readSkill")
        .mockReturnValueOnce(reading.promise)
        .mockResolvedValue(ok({ text: "Second" }));
      await openSession();
      typeInto("Keep :one here", 9);
      await user.click(await screen.findByRole("option"));
      expect(screen.getByText("Reading skill…")).toBeTruthy();
      if (action === "dismiss") await user.keyboard("{Escape}");
      if (action === "type") typeInto("New draft");
      if (action === "quote")
        act(() =>
          sessionDraft(source, "a").update({
            excerpts: [{ kind: "quote", text: "Added", source: "Answer" }],
          }),
        );
      if (action === "move") {
        messageField().setSelectionRange(6, 9);
        fireEvent.select(messageField());
      }
      if (action === "replace") {
        typeInto("Use :two");
        await user.click(await screen.findByRole("option"));
        expect(messageField().value).toBe("Use Second");
      }
      if (action === "reconnect") act(() => source.reconnect());
      if (action === "session") await openSession("b");
      if (action === "agent")
        act(() => source.put({ sessions: [session("a", { agent: "other" })] }));
      const before = messageField().value;
      await act(async () => reading.resolve(ok({ text: "Too late" })));
      expect(messageField().value).toBe(before);
      expect(getDraft("a")).not.toContain("Too late");
      expect(source.send).not.toHaveBeenCalled();
    },
  );

  test("hiding skills immediately restores shadowed commands and keeps prompts, colon and + → Skills", async () => {
    const { source, user } = withText();
    vi.spyOn(source, "listSkills").mockResolvedValue(ok({ skills: [local("review")] }));
    vi.spyOn(source, "listCommands").mockResolvedValue(
      ok({
        known: true,
        commands: [
          { name: "reported", skill: true as const, description: null, hint: null },
          { name: "review", description: "Ordinary command", hint: null },
          { name: "other", description: null, hint: null },
        ],
      }),
    );
    act(() => void savePrompt({ name: "Tone", text: "Keep it short." }));
    await openSession();
    typeInto("/");
    await screen.findAllByRole("option");
    expect(names()).toEqual(["/review", "/reported", "Tone", "/other"]);
    expect(screen.getAllByText("Insert as text")).toHaveLength(1);
    act(() => writeSavedSetting("composer.showSkillsInSlash", false));
    expect(names()).toEqual(["Tone", "/review", "/other"]);
    expect(screen.getByTitle("Ordinary command")).toBeTruthy();
    typeInto(":");
    expect(names()).toEqual(["review"]);
    typeInto("Run");
    await user.click(screen.getByRole("button", { name: "Add to the message" }));
    await user.click(await screen.findByRole("menuitem", { name: "Skills" }));
    await screen.findByRole("option", { name: /reported/ });
    await user.keyboard("rep{Enter}");
    expect(messageField().value).toBe("Run /reported ");
    typeInto("/");
    await screen.findAllByRole("option");
    expect(names()).toEqual(["Tone", "/review", "/other"]);
  });

  test("an older server treats a colon as text and offers invocation only", async () => {
    const { source, user } = startTwo();
    const listed = vi
      .spyOn(source, "listSkills")
      .mockResolvedValue(ok({ skills: [local("review")] }));
    const read = vi.spyOn(source, "readSkill");
    await openSession();
    typeInto(":review");
    expect(listed).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("/review");
    await screen.findByRole("option");
    expect(screen.queryByText("Insert as text")).toBeNull();
    await user.keyboard("{Enter}");
    expect(messageField().value).toBe("/review ");
    expect(read).not.toHaveBeenCalled();
  });

  test("only locally matched enabled names can insert after the agent reports its list", async () => {
    const { source } = startApp({
      sessions: [session("a", { agent: "codex" })],
      agents: [agentWith("codex", { commands: true })],
      features: [skillsFeature, skillTextFeature],
    });
    vi.spyOn(source, "listSkills").mockResolvedValue(
      ok({ skills: [local("disabled"), local("ready")] }),
    );
    vi.spyOn(source, "listCommands").mockResolvedValue(
      ok({
        known: true,
        commands: ["remote", "ready"].map((name) => ({
          name,
          description: "Reported",
          hint: null,
          skill: true as const,
        })),
      }),
    );
    await openSession();
    typeInto("/");
    await screen.findAllByRole("option");
    expect(names()).toEqual(["/ready", "/remote"]);
    expect(screen.getAllByText("Insert as text")).toHaveLength(1);
    typeInto(":");
    expect(names()).toEqual(["ready"]);
    expect(screen.getByTitle("Reported")).toBeTruthy();
  });

  test("the colon limit applies after filtering and a new session reads from its project", async () => {
    const { source, user } = withText();
    vi.spyOn(source, "listSkills").mockResolvedValue(
      ok({
        skills: [
          { name: "remote", description: null, hint: null, skill: true as const },
          ...Array.from({ length: 55 }, (_, index) => local("local" + index)),
        ],
      }),
    );
    const read = vi.spyOn(source, "readSkill").mockResolvedValue(ok({ text: instructions }));
    await screen.findByRole("button", { name: "Add to the message" });
    typeInto("Use :");
    expect(await screen.findAllByRole("option")).toHaveLength(50);
    expect(names().at(-1)).toBe("local49");
    await user.keyboard("{Enter}");
    expect(read).toHaveBeenCalledExactlyOnceWith(expect.any(String), { project: "p1" }, "local0");
    expect(messageField().value).toBe("Use " + instructions);
    await user.keyboard("{Control>}z{/Control}");
    expect(messageField().value).toBe("Use :");
  });

  test("a skill request for the previous project cannot edit a new session draft", async () => {
    const { source, user } = withText();
    const reading = deferred<Outcome<SkillsReadResult>>();
    vi.spyOn(source, "listSkills").mockResolvedValue(ok({ skills: [local("one")] }));
    vi.spyOn(source, "readSkill").mockReturnValue(reading.promise);
    await screen.findByRole("button", { name: "Add to the message" });
    typeInto("Keep :one");
    await user.click(await screen.findByRole("option"));
    expect(screen.getByText("Reading skill…")).toBeTruthy();
    act(() => {
      source.put({ projects: [project("p2", "beta")] });
      source.remove({ projects: ["p1"] });
    });
    expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain("beta");
    await act(async () => reading.resolve(ok({ text: "Too late" })));
    expect(messageField().value).toBe("Keep :one");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("Codex skills come from disk only until the session reports its list", async () => {
    const { source } = startApp({
      sessions: [session("a", { agent: "codex" })],
      agents: [agentWith("codex", { commands: true })],
      features: [skillsFeature],
    });
    vi.spyOn(source, "listSkills").mockResolvedValue(skills("review"));
    vi.spyOn(source, "listCommands")
      .mockResolvedValueOnce(ok({ known: false, commands: [] }))
      .mockResolvedValueOnce(commands())
      .mockResolvedValue(
        ok({
          known: true,
          commands: ["example", "changed"].map((name) => ({
            name,
            description: null,
            hint: null,
            skill: true as const,
          })),
        }),
      );
    await openSession();
    typeInto("/");
    await screen.findByRole("option");
    expect(names()).toEqual(["/review"]);
    typeInto("");
    typeInto("/");
    await screen.findByText("No skills found.");
    expect(screen.queryByRole("option")).toBeNull();
    typeInto("");
    typeInto("/");
    await screen.findAllByRole("option");
    expect(names()).toEqual(["/changed", "/example"]);
  });

  test("a slash at the start of any word lists skills, then saved prompts, then the agent's own commands, and gets shorter with each letter", async () => {
    const { source, user } = startTwo();
    const reported = vi.spyOn(source, "listCommands").mockResolvedValue(
      ok({
        known: true,
        commands: [
          { name: "echo", hint: "<text>\u200d", description: "Repeat \u202e" },
          { name: "review", hint: null, description: null },
          { name: "extra", hint: null, description: null, skill: true },
          { name: "recap", hint: "<text>", description: null },
        ],
      }),
    );
    const listed = vi
      .spyOn(source, "listSkills")
      .mockResolvedValue(skills("core", "review", "tidy"));
    act(() => void savePrompt({ name: "Release", text: "Write the\n release notes." }));
    await openSession();
    typeInto("inside/a");
    expect(listed).not.toHaveBeenCalled();
    typeInto("Please /");
    const list = await screen.findByRole("listbox", { name: "Skills" });
    await within(list).findAllByRole("option");
    expect(names()).toEqual(["/core", "/review", "/tidy", "/extra", "Release", "/echo", "/recap"]);
    expect(list.contains(screen.getByTitle("About core"))).toBe(true);
    expect(screen.getByTitle("Write the release notes.")).toBeTruthy();
    expect(screen.getByTitle(/^Repeat/).querySelectorAll("[data-hidden-character]")).toHaveLength(
      1,
    );
    const box = screen.getByRole("combobox", { name: "Message" });
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    typeInto("Please /re");
    expect(names()).toEqual(["/review", "/core", "Release", "/recap"]);
    expect(listed).toHaveBeenCalledExactlyOnceWith("sample-ready", { session: "a" });
    expect(reported).toHaveBeenCalledExactlyOnceWith("a");
    typeInto("Please /recx");
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("Please /re now", 10);
    expect(selected()?.textContent).toContain("/review");
    await user.keyboard("{ArrowDown}");
    expect(selected()?.classList).toContain("aria-selected:outline-2");
    expect(selected()?.classList).toContain("aria-selected:outline-accent");
    await user.keyboard("{ArrowUp}{Enter}");
    expect(messageField().value).toBe("Please /review  now");
    expect(messageField().selectionStart).toBe("Please /review ".length);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
  });

  test("moving a command keeps the next line", async () => {
    const { source, user } = startTwo();
    vi.spyOn(source, "listSkills").mockResolvedValue(skills());
    vi.spyOn(source, "listCommands").mockResolvedValue(commands("review"));
    await openSession();
    typeInto("Review /rev\nKeep the tests unchanged", 11);
    await user.click(await screen.findByRole("option", { name: /review/ }));
    expect(messageField().value).toBe("/review Review \nKeep the tests unchanged");
  });

  test.each(["review", "git:commit/all"])(
    "a picked command /%s receives the linked quote",
    async (name) => {
      const { source, user } = startApp({
        sessions: [session("a")],
        features: [quotePlacesFeature],
        timelines: { a: [agentItem(1, "First")] },
      });
      vi.spyOn(source, "listCommands").mockResolvedValue(commands(name));
      await openSession();
      await user.click(screen.getByRole("button", { name: "Quote reply" }));
      typeInto("Check /" + name.slice(0, 3));
      await user.click(await screen.findByRole("option", { name: new RegExp(name) }));
      await user.keyboard("{Enter}");
      expect(source.send).toHaveBeenCalledWith(
        "a",
        `/${name}\n\n> First\n\nCheck`,
        "start",
        [],
        undefined,
        undefined,
        undefined,
        [expect.objectContaining({ start: name.length + 3, end: name.length + 10 })],
      );
    },
  );

  test("editing a picked command into a path keeps the path together after the quote", async () => {
    const { source, user } = startApp({
      sessions: [session("a")],
      timelines: { a: [agentItem(1, "First")] },
    });
    vi.spyOn(source, "listCommands").mockResolvedValue(commands("git:commit/all"));
    await openSession();
    await user.click(screen.getByRole("button", { name: "Quote reply" }));
    typeInto("/git");
    await user.click(await screen.findByRole("option", { name: /git:commit/ }));
    const draft = draftFor("a", "local");
    expect(draft.read().command).toBe("/git:commit/all");
    typeInto("/usr/bin is missing");
    expect(draft.read().command).toBeUndefined();
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledWith("a", "> First\n\n/usr/bin is missing", "start");
  });

  test("a picked prompt puts its text there, and a picked command goes to the start, where it counts", async () => {
    const { source, user } = startTwo();
    vi.spyOn(source, "listSkills").mockResolvedValue(skills());
    vi.spyOn(source, "listCommands").mockResolvedValue(commands("compact"));
    act(() => void savePrompt({ name: "Tone", text: "Keep it short." }));
    await openSession();
    typeInto("Hi. /to");
    await user.click(await screen.findByRole("option", { name: /Tone/ }));
    expect(messageField().value).toBe("Hi. Keep it short.");
    typeInto("the old part /comp please", 18);
    await user.click(await screen.findByRole("option", { name: /compact/ }));
    expect(messageField().value).toBe("/compact the old part please");
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith(
      "a",
      "/compact the old part please",
      "start",
    );
  });

  test("the arrow keys reach each of two saved prompts with one name, and the row below them", async () => {
    const { source, user } = startTwo();
    vi.spyOn(source, "listSkills").mockResolvedValue(skills());
    vi.spyOn(source, "listCommands").mockResolvedValue(commands("review-all"));
    act(() => {
      savePrompt({ name: "Review", text: "Read the tests." }, "first");
      savePrompt({ name: "Review", text: "Read the docs." }, "second");
    });
    await openSession();
    typeInto("/rev");
    await screen.findByRole("option", { name: /review-all/ });
    const places = () => screen.getAllByRole("option").map((row) => row.ariaSelected);
    const visited = [];
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp"]) {
      await user.keyboard(`{${key}}`);
      visited.push(places().indexOf("true"));
    }
    expect(visited).toEqual([1, 2, 1]);
    await user.keyboard("{Enter}");
    expect(messageField().value).toBe("Read the docs.");
  });

  test("shows 50 of a kind and closes on Escape, caret exit, a wider selection and blur, and sends with no choice", async () => {
    const { source, user } = startTwo();
    vi.spyOn(source, "listSkills").mockResolvedValue(skills("tool"));
    const ask = vi
      .spyOn(source, "listCommands")
      .mockResolvedValue(commands(...Array.from({ length: 52 }, (_, i) => String(i))));
    await openSession();
    typeInto("/");
    expect(await screen.findAllByRole("option")).toHaveLength(51);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("/tool rest", 5);
    await screen.findByRole("option", { name: /tool/ });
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
    typeInto("/usr/bin");
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(5));
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/usr/bin", "start");
  });

  test("each opening asks again and ignores an older reply; a list that fails leaves the others", async () => {
    const { source, user } = startTwo();
    vi.spyOn(source, "listSkills").mockResolvedValue(skills());
    const old = deferred<Outcome<SessionsCommandsResult>>();
    vi.spyOn(source, "listCommands")
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(ok({ known: false, commands: [] }))
      .mockResolvedValue(failed("Cannot list commands"));
    await openSession();
    typeInto("/");
    expect(screen.getByText("Loading…")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(source.send).not.toHaveBeenCalled();
    typeInto("/rev");
    await user.keyboard("{Enter}");
    expect(source.send).not.toHaveBeenCalled();
    expect(messageField().value).toBe("/rev");
    expect(screen.getByText("Loading…")).toBeTruthy();
    await user.keyboard("{Escape}");
    typeInto("say /");
    await screen.findByText("No skills found.");
    await act(async () => old.resolve(commands("stale")));
    expect(screen.queryByRole("option")).toBeNull();
    await user.keyboard("{Escape}");
    typeInto("/");
    await screen.findByText("Cannot list commands");
    await user.keyboard("{Escape}");
    vi.spyOn(source, "listSkills").mockResolvedValue(skills("review"));
    typeInto("say /");
    await screen.findByRole("option", { name: /review/ });
    expect(screen.queryByText("Cannot list commands")).toBeNull();
  });

  test("a single word finds conversations, folders, models and files in order", async () => {
    const { source, user } = startApp({
      sessions: [
        session("a", { title: "Shop now" }),
        session("old", { title: "Shop", lastActivity: 1 }),
        session("new", { title: "Shop", lastActivity: 2 }),
        session("other", { title: "My shop", lastActivity: 9 }),
      ],
      features: [composerReferencesFeature],
      models: {
        "sample-ready": [
          {
            id: "shop-id",
            name: "Shop",
            description: null,
            isDefault: false,
            levels: [],
            provider: "Harbour",
          },
        ],
      },
    });
    act(() =>
      source.put({
        projects: [
          project("p2", "shop", "/one/shop"),
          project("p3", "shop", "/two work/shop"),
          { ...project("p4", "shop"), folderMissing: true },
        ],
      }),
    );
    const find = vi
      .spyOn(source, "findFiles")
      .mockResolvedValue(ok({ paths: ["shop.ts"], folders: ["shop docs"], complete: true }));
    vi.spyOn(source, "findChats").mockResolvedValue(
      ok({ chats: [{ id: "side", session: "old", title: "Shop hours?" }] }),
    );
    await openSession();
    typeInto("Read @sHoP now", 10);
    await screen.findByRole("option", { name: /shop.ts/ });
    expect(names()).toEqual([
      "Shop",
      "Shop",
      "My shop",
      "Shop hours?",
      "shop",
      "shop",
      "Shop",
      "shop docs",
      "shop.ts",
    ]);
    expect(selected()?.textContent).toContain("new");
    expect(find).toHaveBeenCalledWith({ session: "a" }, "sHoP", true);
    await user.keyboard("{Tab}");
    expect(messageField().value).toBe('Read Shop (session_read {"session":"new"})  now');
    expect(messageField().selectionStart).toBe(messageField().value.indexOf("  now") + 1);
    typeInto("@shop");
    await user.click(await screen.findByRole("option", { name: /\/two work\/shop/ }));
    expect(messageField().value).toBe('@"/two work/shop" ');
    typeInto("@shop:SAMPLE");
    await user.click(await screen.findByRole("option", { name: /Harbour/ }));
    expect(messageField().value).toBe(
      'Shop (subagent_start {"agent":"sample-ready","model":"shop-id"}) ',
    );
    expect(find).not.toHaveBeenCalledWith({ session: "a" }, "shop:SAMPLE", true);
    expect(source.setModel).not.toHaveBeenCalled();
    expect(source.send).not.toHaveBeenCalled();
  });

  test("project chats and threads omit sessions belonging to other projects", () => {
    const state = createMockSource({
      projects: [project("p1")],
      sessions: [
        session("chat", { title: "Work plan", mission: { id: "one" } }),
        session("thread", { mission: { id: "one", part: "work" } }),
        session("elsewhere", { title: "Work chat", mission: { id: "two" } }),
        session("other-thread", { title: "Work thread", mission: { id: "two", part: "work" } }),
        session("child", { title: "Work helper", parent: "other-thread" }),
        session("regular", { title: "Work log" }),
      ],
    }).getState()!;
    const names = (id: string) =>
      directoryOffers(state, "local", "p1", id, "work").sessions.map((row) => row.name);
    expect(names("chat")).toEqual(["Work log"]);
    expect(names("thread").sort()).toEqual(["Work log", "Work plan"]);
    expect(names("regular")).toContain("Work chat");
  });

  test("a linked session uses the original id and an unlinked one offers a transcript", () => {
    const here = "fbb9ea12-bd31-4780-83dc-82b9e5d11910";
    const there = "bc78bc6e-c0d7-4aa3-bbba-9d2b154cd731";
    const machine = "123456789abc";
    const id = machine + "/original";
    const state = onComputer(
      createMockSource({
        sessions: [session(id, { machine, title: "Workshop" })],
        projects: [project("p1")],
      }),
    ).getState()!;
    const local = state.machines[0]!;
    const machines = [
      { ...local, serverId: here },
      { ...local, id: machine, name: "Desk", serverId: there },
    ];
    const states = new Map<string, ComputerLinks>();
    const choices = () =>
      directoryOffers({ ...state, machines }, "local", "p1", undefined, "work", { states })
        .sessions;
    expect(choices()).toMatchObject([
      { about: expect.stringContaining("Desk"), transcript: { machine, id } },
    ]);
    const base = { hub: here, uses: true, takes: true, to: [], from: [], out: [] };
    const key = "a".repeat(64);
    states.set(here, { ...base, to: [{ computer: there, key, name: "Desk", state: "open" }] });
    states.set(there, { ...base, from: [{ computer: here, key, name: "Home", lastAt: null }] });
    expect(choices()[0]?.insertion).toBe(
      'Workshop (session_read {"session":"away-for:' + there + ':original"}) ',
    );
    expect(choices()[0]?.transcript).toBeUndefined();
  });

  test("a conversation cannot start an upload if the current agent does not accept files", async () => {
    const { source, user } = startApp({
      sessions: [session("a")],
      agents: [agentWith("sample-ready", { ...allCapabilities, files: false })],
      features: [composerReferencesFeature],
    });
    await openSession();
    vi.spyOn(source, "findChats").mockResolvedValue(
      ok({ chats: [{ id: "aside", session: "a", title: "Ask about tea" }] }),
    );
    const upload = vi.spyOn(source, "upload");
    typeInto("Read @ask");
    await user.click(await screen.findByRole("option", { name: /Attach Side chat/ }));
    await screen.findByText("The agent does not take files.");
    expect(messageField().value).toBe("Read @ask");
    expect(upload).not.toHaveBeenCalled();
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a side chat is attached only after a complete upload, even after cancellation and retry", async () => {
    const { source, user } = startApp({
      sessions: [session("a")],
      features: [composerReferencesFeature],
    });
    await openSession();
    vi.spyOn(source, "findChats").mockResolvedValue(
      ok({ chats: [{ id: "aside", session: "a", title: "Ask about tea" }] }),
    );
    vi.spyOn(source, "findFiles").mockResolvedValue(files());
    const fetch = vi.spyOn(source, "fetchTimeline").mockImplementation(async (_id, before) =>
      before === undefined
        ? {
            items: [
              agentItem(3, "Green", { author: "Guide" }),
              userItem(4, "Check the price", { from: { session: "planner" } }),
              userItem(5, "Include tax", { from: { session: "planner" }, forwarded: {} }),
              agentItem(6, "Five", { author: "Guide" }),
              userItem(7, "Check the price again", { automatic: "schedule" }),
              agentItem(8, "Still five", { author: "Guide" }),
            ],
            hasOlder: true,
          }
        : {
            items: [
              userItem(1, "Tea?"),
              { ...userItem(2), kind: "thinking" as const, streaming: false, text: "omit" },
            ],
            hasOlder: false,
          },
    );
    const gate = deferred<Outcome<Attachment>>();
    const upload = vi
      .spyOn(source, "upload")
      .mockReturnValueOnce(gate.promise)
      .mockResolvedValueOnce(failure("Upload interrupted"))
      .mockResolvedValue(
        ok({ id: "file", name: "Side chat.txt", size: 42, kind: "file", mediaType: null }),
      );
    const select = async () =>
      user.click(await screen.findByRole("option", { name: /Attach Side chat.*Ask about tea/ }));
    typeInto("Read @ask");
    await select();
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    await user.keyboard("{Enter}{Escape}");
    expect(upload.mock.calls[0]![2]?.aborted).toBe(true);
    await act(async () => gate.resolve(failure("Cancelled")));
    expect(messageField().value).toBe("Read @ask");
    typeInto("Read @askz");
    typeInto("Read @ask");
    await select();
    await screen.findByText("Upload interrupted");
    expect(messageField().value).toBe("Read @ask");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(messageField().value).toBe("Read Ask about tea "));
    expect(fetch).toHaveBeenCalledWith("aside", 3);
    expect(upload.mock.calls[2]![1]).toEqual(
      new TextEncoder().encode(
        "Ask about tea\n\nUser:\nTea?\n\nGuide:\nGreen" +
          "\n\nSession planner:\nCheck the price\n\nUser:\nInclude tax\n\nGuide:\nFive" +
          "\n\nAutomation:\nCheck the price again\n\nGuide:\nStill five",
      ),
    );
    expect(sessionDraft(source, "a").read().chips).toMatchObject([
      { state: "ready", file: { id: "file" } },
    ]);
    expect(source.send).not.toHaveBeenCalled();
  });

  test("an issue number is a nonmatching pull request and Enter sends the message", async () => {
    const { source, user } = startTwo();
    const exact = vi
      .spyOn(source.forge("p1"), "pullRequest")
      .mockResolvedValue(failed("#42 is an issue.", errorCode.notFound));
    await openSession();
    typeInto("Please fix #42");
    await screen.findByText("No pull request matches.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledWith("a", "Please fix #42", "start");
    expect(exact).toHaveBeenCalledOnce();
  });

  test.each(["#todo", "@zebra", "#missing"])(
    "Enter sends after a failed lookup for %s",
    async (word) => {
      const { source, user } = startTwo();
      const missing = word === "#missing";
      vi.spyOn(source.forge("p1"), "pullRequests").mockResolvedValue(
        missing
          ? failed("No remote", errorCode.notOnForge)
          : failed("Service busy", errorCode.forgeBusy),
      );
      vi.spyOn(source, "findFiles").mockResolvedValue(failure("Service busy"));
      await openSession();
      typeInto("Check " + word);
      await screen.findByRole("button", { name: "Retry" });
      expect(
        screen.getByText(missing ? /supported repository.*No remote/ : "Service busy"),
      ).toBeTruthy();
      await user.keyboard("{Enter}");
      expect(source.send).toHaveBeenCalledWith("a", "Check " + word, "start");
    },
  );

  test("pull requests use exact numbers or the updated search across states and stay in the draft", async () => {
    const { source, user } = startTwo();
    const forge = source.forge("p1");
    const exact = vi.spyOn(forge, "pullRequest");
    const search = vi.spyOn(forge, "pullRequests");
    await openSession();
    typeInto("https://example.org/page#104");
    expect(screen.queryByRole("listbox")).toBeNull();
    typeInto("See #104");
    await screen.findByRole("option", { name: /#104.*merged/ });
    expect(exact).toHaveBeenCalledWith({ number: 104 });
    await user.keyboard("{Enter}");
    expect(messageField().value).toMatch(/^See https:.*\/pull\/104 $/u);
    typeInto("#sidebar");
    await screen.findAllByRole("option");
    expect(search).toHaveBeenCalledWith({
      filter: { query: "sidebar", state: "all", sort: "updated" },
    });
    await user.keyboard("{Escape}");
    search.mockResolvedValueOnce(failed("No remote", errorCode.noRemote));
    typeInto("#");
    await screen.findByText(/supported repository.*No remote/);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(selected()?.textContent).toContain("#100"));
    expect(source.send).not.toHaveBeenCalled();
  });

  test("late results after an edit do not replace a partial result from an older server", async () => {
    const { source, user } = startTwo();
    const first = deferred<Outcome<FilesFindResult>>();
    const find = vi
      .spyOn(source, "findFiles")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(failure("Folder busy"));
    const chats = vi.spyOn(source, "findChats");
    await openSession();
    typeInto("@old");
    await waitFor(() => expect(find).toHaveBeenCalledWith({ session: "a" }, "old"));
    typeInto("@small");
    await screen.findByText("Folder busy");
    await act(async () => first.resolve(files("obsolete")));
    expect(names()).toEqual(["Small model"]);
    expect(chats).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(messageField().value).toContain("subagent_start");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("reconnecting drops the old lookup and keeps the draft when no new result matches", async () => {
    const { source, user } = startTwo();
    await openSession();
    const gate = deferred<Outcome<FilesFindResult>>();
    const find = vi
      .spyOn(source, "findFiles")
      .mockReturnValueOnce(gate.promise)
      .mockResolvedValue(files());
    typeInto("Read @zebra");
    await waitFor(() => expect(find).toHaveBeenCalledOnce());
    act(() => source.reconnect());
    await screen.findByText("No matches.");
    await act(async () => gate.resolve(files("zebra.txt")));
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    await user.keyboard("{Escape}");
    expect(messageField().value).toBe("Read @zebra");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("Enter waits for file suggestions before picking a mention", async () => {
    const { source, user } = startTwo();
    const result = deferred<Outcome<FilesFindResult>>();
    const find = vi.spyOn(source, "findFiles").mockReturnValue(result.promise);
    await openSession();
    typeInto("Check @comp");
    await waitFor(() => expect(find).toHaveBeenCalledWith({ session: "a" }, "comp"));
    await user.keyboard("{Enter}");
    expect(source.send).not.toHaveBeenCalled();
    expect(messageField().value).toBe("Check @comp");
    await act(async () => result.resolve(files("src/composer.ts")));
    await user.keyboard("{Enter}");
    expect(messageField().value).toBe("Check @src/composer.ts ");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("while the next search runs, the files found before that still match stay", async () => {
    const { source } = startTwo();
    const next = deferred<Outcome<FilesFindResult>>();
    const find = vi
      .spyOn(source, "findFiles")
      .mockResolvedValueOnce(files("src/apple.ts", "banana.ts"))
      .mockReturnValue(next.promise);
    await openSession();
    typeInto("@a");
    await screen.findAllByRole("option");
    expect(names()).toEqual(["Small model", "Large model", "apple.ts", "banana.ts"]);
    typeInto("@ap");
    typeInto("@app");
    expect(names()).toEqual(["apple.ts"]);
    await waitFor(() => expect(find).toHaveBeenCalledTimes(2));
    expect(find).toHaveBeenLastCalledWith({ session: "a" }, "app");
    await act(async () => next.resolve(files("app.ts")));
    expect(names()).toEqual(["app.ts"]);
  });

  test("New session has the files and the skills of the chosen project before an agent has started", async () => {
    const { source, user } = startTwo();
    const ask = vi.spyOn(source, "listCommands");
    const find = vi.spyOn(source, "findFiles").mockResolvedValue(files("My Notes/plan.md"));
    await screen.findByRole("button", { name: "Add to the message" });
    const listed = vi.spyOn(source, "listSkills").mockResolvedValue(skills("review"));
    typeInto("/");
    await screen.findByRole("option", { name: /review/ });
    expect(listed).toHaveBeenCalledExactlyOnceWith(expect.any(String), { project: "p1" });
    expect(ask).not.toHaveBeenCalled();
    typeInto("@pl");
    await user.click(await screen.findByRole("option", { name: /plan.md/ }));
    expect(find).toHaveBeenCalledExactlyOnceWith({ project: "p1" }, "pl");
    expect(messageField().value).toBe('@"My Notes/plan.md" ');
    expect(document.activeElement).toBe(messageField());
  });

  test("moving through file suggestions only scrolls the list", async () => {
    const { source, user } = startApp({ sessions: [session("a")] });
    vi.spyOn(source, "findFiles").mockResolvedValue(files("one", "two"));
    await openSession();
    await user.type(messageField(), "@");
    const second = await screen.findByRole("option", { name: "two" });
    const scroll = vi.fn();
    second.scrollIntoView = scroll;
    await user.keyboard("{ArrowDown}");
    expect(scroll).toHaveBeenCalledWith({ block: "nearest", container: "nearest" });
    expect(document.activeElement).toBe(messageField());
  });

  test("an empty incomplete mention search announces the warning in the loading status", async () => {
    const { source } = startApp({ sessions: [session("a")] });
    vi.spyOn(source, "findFiles").mockResolvedValue(ok({ paths: [], complete: false }));
    await openSession();
    typeInto("@settings");
    const list = within(screen.getByRole("listbox", { name: "Files" }));
    const status = list.getByRole("status");
    expect(status.textContent).toBe("Loading…");
    await list.findByText("Not every file was searched.");
    expect(list.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Not every file was searched.");
    expect(screen.queryByText("No file matches.")).toBeNull();
  });

  test("without commands a slash sends as text, and a mention works after white space and is inserted only where it fits", async () => {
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

    find.mockResolvedValue(files("file.txt"));
    for (const extra of [1, 0]) {
      const suffix = " " + "x".repeat(messageField().maxLength - "@file.txt  ".length + extra);
      typeInto("@" + suffix, 1);
      await screen.findByRole("option", { name: /file.txt/ });
      fireEvent.keyDown(messageField(), { key: "Enter" });
      expect(messageField().value.length).toBeLessThanOrEqual(messageField().maxLength);
      expect(messageField().value).toBe((extra ? "@" : "@file.txt ") + suffix);
    }
    expect(source.send).toHaveBeenCalledOnce();
  });
});

describe("attachments", () => {
  const control = (name: string) => screen.getByRole("button", { name });
  const attach = "Attach files or images";
  const note = (name = "notes.txt", type = "text/plain") => new File(["abc"], name, { type });
  const drop = (...files: File[]) => fireEvent.drop(messageField(), { dataTransfer: { files } });
  const paste = (...files: File[]) => fireEvent.paste(messageField(), { clipboardData: { files } });
  const stored: Attachment = {
    name: "notes.txt",
    kind: "file",
    size: 3,
    mediaType: null,
    id: "notes",
  };
  const picture: Attachment = {
    name: "dot.png",
    kind: "image",
    size: 68,
    mediaType: "image/png",
    id: "dot",
  };
  const startTwo = () =>
    startApp({
      sessions: [session("a"), session("b")],
      features: [skillsFeature, "large-attachments"],
    });
  afterEach(() => {
    for (const { id } of savedPrompts()) removePrompt(id);
  });
  const chip = (name: RegExp) => screen.findByRole("group", { name });
  const enter = () => fireEvent.keyDown(messageField(), { key: "Enter" });
  const announcements = (message: string) =>
    screen.getAllByText(message).filter((element) => element.closest('[aria-live="polite"]'));

  test("a paste that cannot fit leaves other saved drafts alone", async () => {
    startTwo();
    await openSession();
    setDraft("b", "second");
    setDraft("c", "third");
    pasteText(field(), "x".repeat(mostSavedCharacters + 100_000));
    await chip(/Pasted text.*ready/);
    fireEvent.click(control("Pasted text"));
    fireEvent.click(control("Put in the message"));
    expect(field().value).toBe("");
    expect(button("Pasted text")).toBeTruthy();
    expect(screen.getByText(/too long/)).toBeTruthy();
    act(() => {
      draftFor("a", "local").update({ text: "", chips: [] });
      resetDrafts();
    });
    expect(["b", "c"].map((id) => draftFor(id, "local").read().text)).toEqual(["second", "third"]);
  });

  test("a refused paste that cannot fit keeps the message and the paste", async () => {
    const { source } = startTwo();
    vi.spyOn(source, "upload").mockResolvedValue(failed("Full"));
    await openSession();
    fireEvent.change(field(), { target: { value: "a" } });
    pasteText(field(), "x".repeat(field().maxLength));
    await chip(/Pasted text.*failed/);
    expect(field().value).toBe("a");
    expect(screen.getByText(/too long/)).toBeTruthy();
  });

  test("a large paste uploads UTF-8, opens and replaces the current selection without sending the file", async () => {
    const { source, user } = startTwo();
    const upload = vi.spyOn(source, "upload").mockResolvedValue(ok(stored));
    await openSession();
    await user.type(field(), "abc");
    const short = "🦈".repeat(5000);
    expect(pasteText(field(), short)).toBe(true);
    const long = short + "!";
    expect(pasteText(field(), long)).toBe(false);
    await chip(/Pasted text, 1 line, file, ready/);
    expect(field().value).toBe("abc");
    expect(upload).toHaveBeenCalledOnce();
    const [name, bytes] = upload.mock.calls[0]!;
    expect(name).toBe("Pasted text.txt");
    if ("size" in bytes) expect(await bytes.text()).toBe(long);
    else expect(new TextDecoder().decode(bytes)).toBe(long);
    field().setSelectionRange(1, 2);
    await user.click(control("Pasted text"));
    const dialog = await screen.findByRole("dialog", { name: "Pasted text" });
    expect(dialog.textContent).toContain(long);
    await user.click(control("Put in the message"));
    expect(field().value).toBe("a" + long + "c");
    expect(field().selectionStart).toBe(1 + long.length);
    expect(button("Pasted text")).toBeNull();
  });

  test("a failed save when putting a paste in the message preserves its stored file", async () => {
    const { source } = startTwo();
    vi.spyOn(source, "upload").mockResolvedValue(ok(stored));
    await openSession();
    const place = { machine: "local", session: "a" };
    const text = "x".repeat(6000);
    pasteText(field(), text);
    await chip(/Pasted text, 1 line, file, ready/);
    expect(readDraft(place).saved?.files?.[0]?.file).toEqual(stored);
    const set = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (value.includes(text)) throw new DOMException("Full", "QuotaExceededError");
      set(key, value);
    });
    onTestFinished(() => write.mockRestore());
    fireEvent.click(control("Pasted text"));
    fireEvent.click(control("Put in the message"));
    expect(field().value.length).toBe(text.length);
    expect(readDraft(place).saved?.files?.[0]?.file).toEqual(stored);
  });

  test("the message field shrinks back when its column finishes resizing", async () => {
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        notify: () => void;
        constructor(notify: () => void) {
          this.notify = notify;
        }
        observe(element: Element) {
          observers.set(element, this.notify);
        }
        disconnect() {}
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    startTwo();
    await openSession();
    const box = field();
    Object.defineProperties(box, {
      clientWidth: { configurable: true, value: 279 },
      scrollHeight: { configurable: true, value: 32 },
    });
    act(() => observers.get(box)!());
    expect(box.style.height).toBe("32px");
  });

  test("the message below a paste grows when the window narrows", async () => {
    startTwo();
    await openSession();
    fireEvent.change(field(), { target: { value: "Find the slow requests in this log." } });
    pasteText(field(), "line\n".repeat(80));
    await chip(/Pasted text.*ready/);
    const box = field();
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 56 });
    fireEvent.resize(window);
    expect(box.style.height).toBe("56px");
  });

  test("putting back the first of two pastes closes its preview and keeps the second attached", async () => {
    const { user } = startTwo();
    await openSession();
    const first = "first\n".repeat(80);
    pasteText(field(), first);
    const one = await chip(/Pasted text, 81 lines.*ready/);
    pasteText(field(), "second\n".repeat(81));
    await chip(/Pasted text, 82 lines.*ready/);
    await user.click(within(one).getByRole("button", { name: "Pasted text" }));
    await user.click(control("Put in the message"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(field().value).toBe(first);
    expect(screen.getByRole("group", { name: /Pasted text, 82 lines.*ready/ })).toBeTruthy();
  });

  test("putting back Windows lines leaves the caret at the end for the next paste", async () => {
    const { user } = startTwo();
    await openSession();
    const putBack = async (text: string) => {
      pasteText(field(), text);
      await chip(/Pasted text.*ready/);
      await user.click(control("Pasted text"));
      await user.click(control("Put in the message"));
    };
    await putBack("first\r\n".repeat(80) + "end");
    const first = "first\n".repeat(80) + "end";
    expect(field().selectionStart).toBe(first.length);
    const second = "second\n".repeat(80);
    await putBack(second);
    expect(field().value).toBe(first + second);
    expect(field().selectionStart).toBe(first.length + second.length);
  });

  test("a paste over the single file limit stays with the browser without an upload", async () => {
    const { source } = startTwo();
    const upload = vi.spyOn(source, "upload");
    await openSession();
    expect(pasteText(field(), "x".repeat(maxFileBytes + 1))).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(pasteText(field(), "x".repeat(5001))).toBe(false);
    await chip(/Pasted text.*ready/);
    expect(upload).toHaveBeenCalledOnce();
  });

  test("80 lines stay inline, 81 attach to a first message, and either plain paste shortcut bypasses once", async () => {
    const { source } = startTwo();
    const upload = vi.spyOn(source, "upload").mockResolvedValue(ok(stored));
    await screen.findByLabelText("Choose files or images");
    const short = "x\r\n".repeat(79);
    const long = short + "x\n";
    expect(pasteText(field(), short)).toBe(true);
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      fireEvent.keyDown(field(), { key: "V", shiftKey: true, ...modifier });
      expect(pasteText(field(), long)).toBe(true);
    }
    expect(pasteText(field(), long)).toBe(false);
    await chip(/Pasted text, 81 lines, file, ready/);
    expect(upload).toHaveBeenCalledOnce();
  });

  test("the byte limit includes the UTF-8 bytes of a paste and the files already in the draft", async () => {
    const { source } = startTwo();
    const upload = vi.spyOn(source, "upload");
    await openSession();
    const sizes = [maxFileBytes, maxMessageAttachmentBytes - maxFileBytes - 6000];
    act(() =>
      sessionDraft(source, "a").update({
        chips: uploaded(sizes.map((size, index) => ({ ...stored, size, id: String(index) }))),
      }),
    );
    const text = "é".repeat(5001);
    expect(pasteText(field(), text)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    act(() => sessionDraft(source, "a").update({ chips: [] }));
    expect(pasteText(field(), text)).toBe(false);
    await chip(/Pasted text.*ready/);
    expect(upload).toHaveBeenCalledOnce();
  });

  test("a delayed refusal follows the original paste through edits and keeps newly selected words", async () => {
    const { source, user } = startTwo();
    const reply = deferred<Outcome<Attachment>>();
    vi.spyOn(source, "upload").mockReturnValue(reply.promise);
    await openSession();
    await user.type(field(), "ab");
    field().setSelectionRange(1, 1);
    const text = "x".repeat(5001);
    expect(pasteText(field(), text)).toBe(false);
    fireEvent.change(field(), { target: { value: "first ab" } });
    fireEvent.change(field(), { target: { value: "first ab last" } });
    field().setSelectionRange(9, 13);
    await act(async () => reply.resolve(failed("Full")));
    expect(field().value).toBe("first a" + text + "b last");
    expect(button("Pasted text")).toBeNull();
  });

  test.each([true, false])(
    "a refused send restores the pasted file and its action (new session %s)",
    async (first) => {
      const { source, user } = startTwo();
      vi.spyOn(source, "upload").mockResolvedValue(ok(stored));
      if (first) {
        vi.spyOn(source, "startSession").mockResolvedValue({
          outcome: "not-sent",
          session: "a",
          failure: { message: "Busy" },
        });
        await screen.findByLabelText("Choose files or images");
      } else {
        await openSession();
        source.send.mockResolvedValueOnce(failed("Busy"));
      }
      const text = "a\n".repeat(80);
      expect(pasteText(field(), text)).toBe(false);
      await chip(/Pasted text, 81 lines.*ready/);
      enter();
      await screen.findByText("Busy");
      await chip(/Pasted text, 81 lines.*ready/);
      await user.click(control("Pasted text"));
      expect((await screen.findByRole("dialog")).textContent).toContain(text);
      await user.click(control("Put in the message"));
      expect(field().value).toBe(text);
      expect(button("Pasted text")).toBeNull();
    },
  );

  test("an older server without file support keeps the same paste inline", async () => {
    const text = "x".repeat(5001);
    const { source, user } = startApp({
      sessions: [session("a", { agent: "old" })],
      features: [],
      agents: [agentWith("old", {})],
    });
    const upload = vi.spyOn(source, "upload");
    await openSession();
    await user.click(field());
    await user.paste(text);
    expect(field().value).toBe(text);
    expect(upload).not.toHaveBeenCalled();
    cleanup();
    startTwo();
    await openSession();
    expect(pasteText(field(), text)).toBe(false);
    await chip(/Pasted text.*ready/);
  });

  test("a server refusal restores the paste and a full draft leaves pasting to the box", async () => {
    const { source, user } = startTwo();
    const upload = vi.spyOn(source, "upload").mockResolvedValue(failed("Full"));
    await openSession();
    await user.type(field(), "ab");
    field().setSelectionRange(1, 1);
    const text = "x".repeat(5001);
    expect(pasteText(field(), text)).toBe(false);
    await waitFor(() => expect(field().value).toBe("a" + text + "b"));
    expect(button("Pasted text")).toBeNull();
    drop(...Array.from({ length: maxMessageAttachments }, () => note()));
    expect(pasteText(field(), text)).toBe(true);
    expect(upload).toHaveBeenCalledOnce();
  });

  test("prepares a still picture locally and rejects oversized files before upload", async () => {
    const { source } = startTwo();
    const upload = vi.spyOn(source, "upload").mockResolvedValue(ok(picture));
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 80, height: 40, close }));
    const drawImage = vi.fn();
    const canvas = HTMLCanvasElement.prototype;
    const context = vi
      .spyOn(canvas, "getContext")
      .mockReturnValue({ drawImage, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);
    const blob = vi.spyOn(canvas, "toBlob").mockImplementation((done) => done(new Blob(["fit"])));
    onTestFinished(() => {
      vi.unstubAllGlobals();
      context.mockRestore();
      blob.mockRestore();
    });
    await openSession();
    fireEvent.change(field(), { target: { value: "keep" } });
    const photo = new File([new Uint8Array([255, 216, 255])], "large.jpg", { type: "image/jpeg" });
    Object.defineProperty(photo, "size", { value: 11 * 1024 * 1024 });
    const movie = note("movie.mp4", "video/mp4");
    Object.defineProperty(movie, "size", { value: maxFileBytes + 1 });
    drop(movie, photo);
    await chip(/dot.png.*ready/);
    expect(screen.getByText(/movie.mp4:.*50 MiB/)).toBeTruthy();
    expect(field().value).toBe("keep");
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 80, 40);
    expect(close).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledOnce();
    const [name, bytes] = upload.mock.calls[0]!;
    expect(name).toBe("large.jpg");
    expect(bytes instanceof Uint8Array && Array.from(bytes)).toEqual([102, 105, 116]);
  });

  test("an older connection refuses the eleventh file and files over 20 MiB", async () => {
    const { source } = startApp({ sessions: [session("a")], features: [] });
    const upload = vi.spyOn(source, "upload").mockResolvedValue(ok(stored));
    await openSession();
    const big = note("movie");
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    drop(big, ...Array.from({ length: 11 }, (_, i) => note(String(i))));
    expect(screen.getByText(/movie:.*20 MiB.*10:.*10 attachments/)).toBeTruthy();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(10));
  });

  test("thirty files upload four at a time and send in selection order", async () => {
    const { source, user } = startTwo();
    const replies = Array.from({ length: 30 }, () => deferred<void>());
    const bytes = new Uint8Array(2 * 1024 * 1024);
    const files = replies.map((_, index) => new File([bytes], String(index)));
    const names = files.map((file) => file.name);
    const upload = vi.spyOn(source, "upload").mockImplementation(async (name) => {
      await replies[Number(name)]!.promise;
      return ok({ ...stored, id: name, name, size: bytes.length });
    });
    await openSession();
    await user.upload(screen.getByLabelText("Choose files or images"), files);
    for (const [index, reply] of [replies[1]!, replies[0]!, ...replies.slice(2)].entries()) {
      expect(upload.mock.calls.map(([name]) => name)).toEqual(names.slice(0, index + 4));
      await act(async () => reply.resolve());
    }
    await user.click(control("Send"));
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", names);
  });

  test("removed files and files waiting on a previous connection never start", async () => {
    const { source, user } = startTwo();
    const reply = deferred<Outcome<Attachment>>();
    const upload = vi.spyOn(source, "upload").mockReturnValue(reply.promise);
    await openSession();
    drop(note("1"), note("2"), note("3"), note("4"));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(4));
    await openSession("b");
    drop(note("remove"), note("waiting"));
    await user.click(await screen.findByRole("button", { name: "Remove remove" }));
    expect(upload).toHaveBeenCalledTimes(4);
    await act(async () => source.reconnect());
    drop(note("new"));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(5));
    await act(async () => reply.resolve(ok(stored)));
    expect(upload.mock.calls.map(([name]) => name)).toEqual(["1", "2", "3", "4", "new"]);
  });

  test("the chooser takes several files, announces readiness, and the server decides the kind; the timeline shows sent chips without controls", async () => {
    const { source, user } = startTwo();
    const upload = vi
      .spyOn(source, "upload")
      .mockResolvedValueOnce(ok({ ...stored, name: "false.png" }))
      .mockResolvedValueOnce(ok({ ...stored, name: "a\u202eb", id: "second" }));
    await openSession();
    const input = screen.getByLabelText<HTMLInputElement>("Choose files or images");
    const open = vi.spyOn(input, "click");
    await user.click(control("Add to the message"));
    await user.click(await screen.findByRole("menuitem", { name: attach }));
    expect(open).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);
    await user.upload(input, [note("false.png", "image/png"), note("a\u202eb")]);
    await chip(/false.png, 3 bytes, file, ready/);
    const marked = await chip(/a\u202eb, 3 bytes, file, ready/);
    expect(marked.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(announcements("Attachment ready")).toHaveLength(2);
    expect(document.activeElement).toBe(messageField());
    await user.click(control("Remove false.png"));
    expect(document.activeElement).toBe(messageField());
    expect(screen.queryByRole("group", { name: /false.png/ })).toBeNull();
    enter();
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["second"]);

    act(() => {
      source.write("a", {
        kind: "user",
        text: "Look",
        id: "one",
        time: 1,
        attachments: [{ ...stored, name: "a\u202eb" }],
      });
      source.write("a", { kind: "user", text: "", id: "two", time: 2, attachments: [picture] });
    });
    await chip(/dot.png.*image/);
    const [first, second] = screen.getAllByRole("article", { name: "You" });
    expect(first!.textContent).toContain("Look");
    expect(first!.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
    expect(second!.textContent).toMatch(/^dot\.png68 bytes/);
    expect(second!.querySelector("[data-quote-body]")!.textContent).toBe("");
    const sent = within(second!).getByRole("group", { name: /^dot.png/ });
    expect(sent.querySelector("button,img,p")).toBeNull();
  });

  test("a drop waits for the upload, follows its session, and sends the returned id once, as a start, a steer or a queued message", async () => {
    const { source, user } = startTwo();
    const reply = deferred<Outcome<Attachment>>();
    const upload = vi.spyOn(source, "upload").mockReturnValue(reply.promise);
    await openSession();
    await user.type(messageField(), "Hi");
    fireEvent.dragOver(messageField(), { dataTransfer: { types: ["Files"] } });
    expect(screen.getByText("Drop to attach").parentElement?.className).toContain("border-accent");
    drop(note());
    expect(screen.queryByText("Drop to attach")).toBeNull();
    await chip(/notes.txt, 3 bytes, file, uploading/);
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    expect(control("Send").getAttribute("aria-description")).toBe("Waiting for uploads");
    expect(control("Send").hasAttribute("data-disabled")).toBe(true);
    enter();
    fireEvent.keyDown(messageField(), { key: "Enter", altKey: true });
    expect(source.send).not.toHaveBeenCalled();
    await openSession("b");
    await act(async () => reply.resolve(ok(stored)));
    expect(screen.queryByText("notes.txt")).toBeNull();
    await openSession();
    await chip(/notes.txt.*ready/);
    expect(messageField().value).toBe("Hi");
    await user.dblClick(control("Send"));
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Hi", "start", ["notes"]);
    expect(screen.queryByText("notes.txt")).toBeNull();
    expect(screen.queryByRole("article", { name: "You" })).toBeNull();

    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    for (const [delivery, altKey] of [
      ["steer", false],
      ["queue", true],
    ] as const) {
      drop(note());
      await chip(/notes.txt.*ready/);
      fireEvent.keyDown(messageField(), { key: "Enter", altKey });
      expect(source.send).toHaveBeenLastCalledWith("a", "", delivery, ["notes"]);
    }
    expect(source.send).toHaveBeenCalledTimes(3);
  });

  test("a failed upload explains itself and blocks Send until removed and attached again", async () => {
    const { source, user } = startTwo();
    const message = "The server has no room for this attachment.";
    vi.spyOn(source, "upload")
      .mockResolvedValueOnce(failed(message, "storage_full"))
      .mockResolvedValueOnce(ok(stored));
    await openSession();
    await user.type(messageField(), "T");
    paste(note());
    const failedChip = await chip(/notes.txt.*failed/);
    expect(document.getElementById(failedChip.getAttribute("aria-describedby")!)?.textContent).toBe(
      message,
    );
    expect(
      screen.getAllByText(message).some((element) => element.closest('[aria-live="polite"]')),
    ).toBe(true);
    expect(screen.getAllByText(message).some((element) => element.closest(".floating-layer"))).toBe(
      false,
    );
    await hoverForTooltip(within(failedChip).getByRole("img", { name: "Upload failed" }));
    expect(screen.getAllByText(message).some((element) => element.closest(".floating-layer"))).toBe(
      true,
    );
    expect(control("Send").getAttribute("aria-description")).toBe(
      "Remove the attachments that failed",
    );
    expect(control("Send").hasAttribute("data-disabled")).toBe(true);
    enter();
    expect(source.send).not.toHaveBeenCalled();
    await user.click(control("Remove notes.txt"));
    paste(note());
    await chip(/notes.txt.*ready/);
    enter();
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "T", "start", ["notes"]);
  });

  test("a switch to an images-only agent keeps text and chips but blocks the file; it refuses files, bounds the refused names, and blocks a file the server classified", async () => {
    const { source, user } = startApp({
      sessions: [session("a", { agent: "one" })],
      agents: [agentWith("one", { files: true }), agentWith("two", { images: true })],
    });
    const upload = vi.spyOn(source, "upload").mockResolvedValue(ok(stored));
    await openSession();
    await user.type(messageField(), "r");
    drop(note());
    await chip(/notes.txt, 3 bytes, file, ready/);
    act(() => source.put({ sessions: [session("a", { agent: "two" })] }));
    expect(messageField().value).toBe("r");
    expect(control("Send").getAttribute("aria-description")).toMatch(/Choose an agent/);
    enter();
    expect(source.send).not.toHaveBeenCalled();
    await user.click(control("Remove notes.txt"));

    expect(screen.getByLabelText("Choose files or images")).toBeTruthy();
    expect(pasteText(field(), "x".repeat(5001))).toBe(true);
    drop(note("thing"));
    expect(screen.getByText("thing: The agent does not take files.")).toBeTruthy();
    drop(...Array.from({ length: maxMessageAttachments + 1 }, (_, i) => note(`refused-${i}.`)));
    expect(screen.getByText(/refused-0/).textContent).not.toContain(
      `refused-${maxMessageAttachments}.`,
    );
    expect(upload).toHaveBeenCalledOnce();
    paste(note("false.png", "image/png"));
    await chip(/notes.txt.*file, ready/);
    enter();
    expect(source.send).not.toHaveBeenCalled();
    expect(control("Send").getAttribute("aria-description")).toMatch(/Choose an agent/);
  });

  test("a failed send restores chips and text in an empty draft and blocks sending until missing files are removed", async () => {
    const { source, user } = startTwo();
    vi.spyOn(source, "upload")
      .mockResolvedValueOnce(ok(picture))
      .mockResolvedValueOnce(ok(stored))
      .mockResolvedValueOnce(ok({ ...stored, name: "extra.txt", id: "extra" }));
    source.send
      .mockResolvedValueOnce({
        ok: false,
        failure: { message: expiredAttachmentText, code: "not_found", attachment: "dot" },
      })
      .mockResolvedValueOnce(failed(expiredAttachmentText, "not_found"));
    await openSession();
    await user.type(messageField(), "A");
    paste(note("dot.png", "image/png"), note(), note("extra.txt"));
    await chip(/extra.txt.*ready/);
    await chip(/notes.txt.*ready/);
    enter();
    await chip(/dot.png.*no longer on the server/);
    await chip(/notes.txt.*ready/);
    await chip(/extra.txt.*ready/);
    expect(messageField().value).toBe("A");
    expect(screen.getAllByText(expiredAttachmentText).length).toBeGreaterThan(0);
    enter();
    expect(source.send).toHaveBeenCalledOnce();
    await user.click(control("Remove dot.png"));
    enter();
    expect(source.send).toHaveBeenLastCalledWith("a", "A", "start", ["notes", "extra"]);
    await chip(/notes.txt.*no longer on the server/);
    await chip(/extra.txt.*no longer on the server/);
    expect(screen.queryAllByRole("group", { name: /ready/ })).toHaveLength(0);
  });

  test("a first message can be attachment-only, waits for its upload, starts once, and a failed start moves its chips to the session", async () => {
    const { source } = startTwo();
    const file = deferred<Outcome<Attachment>>();
    const started = deferred<StartOutcome>();
    const upload = vi.spyOn(source, "upload").mockReturnValue(file.promise);
    const startSession = vi.spyOn(source, "startSession").mockReturnValue(started.promise);
    await screen.findByLabelText("Choose files or images");
    drop(note("dot.png", "image/png"));
    await chip(/dot.png.*uploading/);
    enter();
    expect(startSession).not.toHaveBeenCalled();
    await act(async () => file.resolve(ok(picture)));
    enter();
    enter();
    drop(note());
    expect(startSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: "", attachments: ["dot"] }),
    );
    expect(upload).toHaveBeenCalledOnce();
    expect(control("Remove dot.png").hasAttribute("data-disabled")).toBe(true);
    await act(async () =>
      started.resolve({ outcome: "not-sent", session: "a", failure: { message: "Busy" } }),
    );
    await screen.findByText("Busy");
    await chip(/dot.png.*ready/);
    enter();
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["dot"]);
  });

  const queued = { ...queueEntry("first", "follow-up", "Follow"), attachments: [stored, picture] };
  test.each(["Edit", "Send now"])(
    "on an older server, %s recovers the message and files after a lost removal reply",
    async (action) => {
      const { source, user } = startApp({ sessions: [session("a")], features: [] });
      source.setQueue("a", [queued]);
      source.unqueue.mockImplementationOnce(async () => {
        source.setQueue("a", []);
        return failed(appFailures.connection_lost);
      });
      await openSession();
      await screen.findByText("+2 attachments");
      await user.click(control(action));
      expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "first", 0);
      expect(messageField().value).toBe("Follow");
      await chip(/dot.png.*ready/);
      await chip(/notes.txt.*ready/);
      expect(screen.getByText(/Check the queue before resending/)).toBeTruthy();
      expect(source.send).not.toHaveBeenCalled();
    },
  );

  test("a recovered draft still warns after reopening when the message remains queued", async () => {
    const start = () => {
      const app = startApp({ sessions: [session("a")], features: [] });
      app.source.setQueue("a", [queued]);
      return app;
    };
    const { source, user } = start();
    source.unqueue.mockResolvedValueOnce(failed(appFailures.connection_lost));
    await openSession();
    await user.click(await screen.findByRole("button", { name: "Send now" }));
    expect(screen.getByText(/Check the queue before resending/)).toBeTruthy();
    cleanup();
    resetDrafts();
    const reopened = start();
    await openSession();
    await screen.findByText("+2 attachments");
    expect(messageField().value).toBe("Follow");
    await chip(/dot.png.*ready/);
    expect(screen.queryByText(/Check the queue before resending/)).toBeTruthy();
    await reopened.user.type(messageField(), "!");
    expect(screen.queryByText(/Check the queue before resending/)).toBeNull();
  });

  test("on an older server, Edit reserves the field while it takes the entry, puts its ready chips back without uploading, and they block another Edit or Send now", async () => {
    const { source, user } = startApp({
      sessions: [session("a"), session("b")],
      features: [],
    });
    const upload = vi.spyOn(source, "upload");
    const waiting = deferred<Outcome<void>>();
    source.unqueue.mockReturnValueOnce(waiting.promise);
    source.setQueue("a", [
      { ...queueEntry("steer", "steer"), attachments: [picture] },
      queueEntry("another"),
      queued,
    ]);
    await openSession();
    await screen.findByText("+2 attachments");
    expect(screen.getByText("+1 attachment")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Edit" })[1]!);
    await user.click(control("Add to the message"));
    const item = await screen.findByRole("menuitem", { name: attach });
    expect(item.hasAttribute("data-disabled")).toBe(true);
    await user.keyboard("{Escape}");
    drop(note());
    fireEvent.keyDown(messageField(), { key: "ArrowUp", altKey: true });
    await user.type(messageField(), "t");
    await act(async () => waiting.resolve(done()));
    expect(messageField().value).toBe("Follow\nt");
    await chip(/dot.png.*ready/);
    await chip(/notes.txt.*ready/);
    await user.clear(messageField());
    await user.click(screen.getAllByRole("button", { name: "Edit" })[0]!);
    expect(await screen.findByText(/Empty the field first/)).toBeTruthy();
    const sendNow = screen.getAllByRole("button", { name: "Send now" })[0]!;
    expect(sendNow.hasAttribute("data-disabled")).toBe(true);
    await user.click(sendNow);
    fireEvent.keyDown(messageField(), { key: "ArrowUp", altKey: true });
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "first", 0);
    expect(upload).not.toHaveBeenCalled();
    enter();
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["notes", "dot"]);
  });
});

describe("a pasted key", () => {
  const key = "sk-or-v1-" + "0123456789abcdef".repeat(3) + "WXYZ";
  const dialog = () => screen.findByRole("dialog", { name: "That looks like a key" });

  function paste(text: string) {
    return fireEvent.paste(messageField(), {
      clipboardData: { files: [], getData: (type: string) => (type === "text/plain" ? text : "") },
    });
  }

  async function start(before = "use  now") {
    const app = startApp({ sessions: [session("a")], features: ["message-secrets"] });
    await openSession();
    fireEvent.change(messageField(), { target: { value: before } });
    messageField().setSelectionRange(4, 4);
    return app;
  }

  test("a temporary lock inserted before a word keeps its name and value", async () => {
    const { source, user } = await start("use now");
    paste("TOKEN=" + key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    expect(messageField().value).toBe("use 🔒TOKEN now");
    fireEvent.keyDown(messageField(), { key: "Enter" });
    await waitFor(() => expect(source.send).toHaveBeenCalledOnce());
    expect(vi.mocked(source.send).mock.lastCall?.at(-1)).toEqual([{ name: "TOKEN", value: key }]);
  });

  test("typing against a temporary lock keeps the value and the caret with the new word", async () => {
    const { source, user } = await start();
    paste("TOKEN=" + key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    await user.click(messageField());
    const at = "use 🔒TOKEN".length;
    messageField().setSelectionRange(at, at);
    await user.keyboard("x{Backspace}go");
    expect(messageField().value).toBe("use 🔒TOKEN go now");
    expect(messageField().selectionStart).toBe("use 🔒TOKEN go".length);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(source.send).toHaveBeenCalledOnce());
    expect(vi.mocked(source.send).mock.lastCall?.at(-1)).toEqual([{ name: "TOKEN", value: key }]);
  });

  test("a reviewed paste right after a lock stays separate from its name and keeps its value", async () => {
    const { source, user } = await start("use now");
    paste("TOKEN=" + key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    const at = "use 🔒TOKEN".length;
    messageField().setSelectionRange(at, at);
    paste("and deploy with\nOTHER=" + key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    expect(messageField().value).toBe("use 🔒TOKEN and deploy with\n🔒OTHER now");
    messageField().setSelectionRange(at, at);
    paste("THIRD=" + key);
    await user.click(within(await dialog()).getByRole("button", { name: "Paste as is" }));
    await user.click(screen.getByRole("button", { name: "Paste literal value" }));
    expect(messageField().value).toBe(`use 🔒TOKEN THIRD=${key} and deploy with\n🔒OTHER now`);
    expect(screen.queryByText(/Add the secret value again/)).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
  });

  test("a folder lock stays separate from existing and newly typed text", async () => {
    const { user } = await start("use now");
    paste("TOKEN=" + key);
    await user.click(within(await dialog()).getByLabelText("Keep for this folder"));
    await user.click(screen.getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(messageField().value).toBe("use 🔒$TOKEN now");
    await user.click(messageField());
    const at = "use 🔒$TOKEN".length;
    messageField().setSelectionRange(at, at);
    await user.keyboard("2");
    expect(messageField().value).toBe("use 🔒$TOKEN 2 now");
  });

  test("replacing a selected lock with a longer name drops its value", async () => {
    const { user } = await start("use ");
    paste("TOKEN=" + key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    await user.click(messageField());
    messageField().setSelectionRange(4, messageField().value.length);
    await user.paste("🔒TOKEN_TWO");
    expect(messageField().value).toBe("use 🔒TOKEN_TWO");
    expect(screen.getByText(/Add the secret value again/)).toBeTruthy();
  });

  test("a restored temporary reference needs its value again, unlike a folder variable", async () => {
    const { source } = await start();
    fireEvent.change(messageField(), { target: { value: "use 🔒TOKEN now" } });
    fireEvent.keyDown(messageField(), { key: "Enter" });
    expect(source.send).not.toHaveBeenCalled();
    expect(screen.getByText(/Add the secret value again/)).toBeTruthy();
    fireEvent.change(messageField(), { target: { value: "use 🔒$TOKEN now" } });
    fireEvent.keyDown(messageField(), { key: "Enter" });
    await waitFor(() => expect(source.send).toHaveBeenCalledOnce());
  });

  test("a value in the message blocks sending and similarly named locks do not share values", async () => {
    const { source, user } = await start();
    paste(key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    fireEvent.change(messageField(), { target: { value: key + " 🔒OPENROUTER_API_KEY" } });
    fireEvent.keyDown(messageField(), { key: "Enter" });
    expect(source.send).not.toHaveBeenCalled();
    expect(screen.getByText(/Remove the secret value/)).toBeTruthy();
    fireEvent.change(messageField(), { target: { value: "🔒OPENROUTER_API_KEY_TWO" } });
    expect(screen.queryByRole("button", { name: "OPENROUTER_API_KEY" })).toBeNull();
    expect(screen.getByText(/Add the secret value again/)).toBeTruthy();
  });

  test("the plus menu and slash command share validation and keep surrounding words", async () => {
    const { user, source } = await start();
    await user.click(screen.getByRole("button", { name: "Add to the message" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add secret" }));
    const form = await screen.findByRole("dialog", { name: "Add secret" });
    const secret = within(form).getByLabelText("Secret value");
    expect(secret).toHaveProperty("type", "password");
    const add = within(form).getByRole("button", { name: "Add secret" });
    await user.type(secret, "abc");
    await user.type(within(form).getByLabelText("Variable name"), "1bad");
    expect(add).toHaveProperty("disabled", true);
    await user.keyboard("{Escape}");
    expect(messageField().value).toBe("use  now");
    fireEvent.change(messageField(), {
      target: { value: "use /secret now", selectionStart: 11, selectionEnd: 11 },
    });
    await user.click(await screen.findByRole("option", { name: /secret/i }));
    const again = await screen.findByRole("dialog", { name: "Add secret" });
    await user.type(within(again).getByLabelText("Secret value"), "made-up value");
    await user.type(within(again).getByLabelText("Variable name"), "TOKEN");
    await user.click(within(again).getByRole("button", { name: "Add secret" }));
    expect(messageField().value).toBe("use 🔒TOKEN now");
    expect(document.querySelector("[data-named-words] svg.text-green-600")).toBeTruthy();
    expect(JSON.stringify(localStorage)).not.toContain("made-up value");
    fireEvent.keyDown(messageField(), { key: "Enter" });
    await waitFor(() => expect(source.send).toHaveBeenCalled());
    expect(vi.mocked(source.send).mock.lastCall?.at(-1)).toEqual([
      { name: "TOKEN", value: "made-up value" },
    ]);
  });

  test("a protected send keeps a refused value in memory and retries with the same key", async () => {
    const { source, user } = await start();
    vi.mocked(source.send).mockResolvedValueOnce({ ok: false, failure: { message: key } });
    paste(key);
    await user.click(within(await dialog()).getByRole("button", { name: "Add secret" }));
    fireEvent.keyDown(messageField(), { key: "Enter" });
    await screen.findByText(/Could not send the protected message/);
    expect(document.body.textContent).not.toContain(key);
    expect(JSON.stringify(localStorage)).not.toContain(key);
    expect(messageField().value).toBe("use 🔒OPENROUTER_API_KEY now");
    fireEvent.keyDown(messageField(), { key: "Enter" });
    await waitFor(() => expect(messageField().value).toBe(""));
    const attempts = vi.mocked(source.send).mock.calls;
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.[5]).toBeTruthy();
    expect(attempts[1]).toEqual(attempts[0]);
  });

  test("older servers offer a folder variable and plain paste skips review", async () => {
    const { user, source } = startApp({ sessions: [session("a")], features: [] });
    await openSession();
    for (const modifier of ["ctrlKey", "metaKey"]) {
      fireEvent.keyDown(messageField(), { key: "v", shiftKey: true, [modifier]: true });
      expect(paste(key)).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    paste(key);
    const form = await dialog();
    expect(within(form).getByLabelText("24 hours")).toHaveProperty("disabled", true);
    expect(form.textContent).toContain("Update the server");
    const save = vi.spyOn(source, "setProjectSecret");
    await user.click(within(form).getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(messageField().value).toBe("🔒$OPENROUTER_API_KEY");
  });
  test("reviewing three keys precedes attachment conversion, blocks Enter and resolves duplicates", async () => {
    const { source, user } = await start();
    paste(
      [
        "begin",
        "ONE=" + key,
        "ONE=" + key + "1",
        "TWO=" + key,
        "end",
        ...Array(82).fill("line"),
      ].join("\n"),
    );
    fireEvent.keyDown(messageField(), { key: "Enter" });
    expect(source.send).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Protect all (3)" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(screen.getByRole("button", { name: /ONE · duplicate/ }));
    await user.click(within(await dialog()).getByRole("button", { name: "Replace" }));
    await user.click(screen.getByRole("button", { name: "Protect all (2)" }));
    expect(messageField().value).toContain("begin\n🔒ONE\n🔒TWO\nend");
    expect(JSON.stringify(localStorage)).not.toContain(key);
  });
  test("a refused folder save keeps the form for retry", async () => {
    const { source, user } = await start();
    vi.spyOn(source, "setProjectSecret").mockResolvedValueOnce({
      ok: false,
      failure: { message: key },
    });
    paste(key);
    await user.click(within(await dialog()).getByLabelText("Keep for this folder"));
    await user.click(screen.getByRole("button", { name: "Store as variable" }));
    expect((await screen.findByRole("alert")).textContent).not.toContain(key);
    expect(messageField().value).toBe("use  now");
    await user.click(screen.getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(messageField().value).toContain("🔒$OPENROUTER_API_KEY"));
  });

  test("saving a key inserts a folder reference and a literal paste needs confirmation", async () => {
    const { source, user } = await start();
    const store = vi.spyOn(source, "setProjectSecret");
    for (const text of [`export KEY=${key}`, "hello world"]) {
      expect(paste(text)).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(paste(`  ${key}\n`)).toBe(false);
    const shown = await dialog();
    expect(within(shown).getByLabelText("Key").textContent).toBe("sk-or-••••••••WXYZ");
    expect(shown.textContent).not.toContain(key.slice(6, -4));
    expect(within(shown).getByLabelText("Variable name")).toHaveProperty(
      "value",
      "OPENROUTER_API_KEY",
    );
    await user.click(within(shown).getByLabelText("Keep for this folder"));
    await user.click(within(shown).getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(store).toHaveBeenCalledExactlyOnceWith("p1", "OPENROUTER_API_KEY", key, undefined, true);
    expect(messageField().value).toBe("use 🔒$OPENROUTER_API_KEY now");
    expect(messageField().selectionStart).toBe("use 🔒$OPENROUTER_API_KEY".length);

    paste(` ${key}`);
    await user.click(within(await dialog()).getByRole("button", { name: "Paste as is" }));
    expect(messageField().value).not.toContain(key);
    await user.click(screen.getByRole("button", { name: "Paste literal value" }));
    expect(messageField().value).toBe(`use 🔒$OPENROUTER_API_KEY ${key} now`);
    expect(store).toHaveBeenCalledOnce();
  });

  test("in a new-session draft the key goes to the project picked for it", async () => {
    const source = createMockSource(
      { projects: [project("p2", "beta")], sessions: [] },
      { agent: { reply: () => [], followUp: () => [] } },
    );
    const { user } = renderApp({ source });
    const store = vi.spyOn(source, "setProjectSecret");
    await waitFor(() => expect(newSessionView()).toBeTruthy());
    paste(key);
    await user.click(within(await dialog()).getByLabelText("Keep for this folder"));
    await user.click(within(await dialog()).getByRole("button", { name: "Store as variable" }));
    await waitFor(() => expect(messageField().value).toBe("🔒$OPENROUTER_API_KEY"));
    expect(store).toHaveBeenCalledExactlyOnceWith("p2", "OPENROUTER_API_KEY", key, undefined, true);
  });
});

describe("the predicted reply", () => {
  const shown = () => screen.queryByTestId("prediction")?.textContent ?? null;
  const suggested = (id: string, suggestion: string) =>
    session(id, { state: "done", suggestion, lastActivity: 1 });
  const commands = (...names: string[]): Outcome<SessionsCommandsResult> =>
    ok({ known: true, commands: names.map((name) => ({ name, hint: null, description: null })) });

  test("each idle session shows its own suggestion with a Tab hint, and Tab, Right arrow or a click on the hint puts it in the field without sending; none shows while a turn runs or a request waits, and with the skills open Tab picks one", async () => {
    const { source, user } = startApp({
      sessions: [
        suggested("a", "Run the tests"),
        suggested("b", "Fix the build"),
        suggested("c", "Check lint"),
        session("d", { state: "working", suggestion: "Run the tests" }),
        needing("e", "approval", undefined, { suggestion: "Run the tests" }),
        suggested("f", "Run the tests"),
      ],
    });
    vi.spyOn(source, "listCommands").mockResolvedValue(commands("review"));
    await openSession("a");
    expect(shown()).toBe("Run the testsTab");
    expect(messageField().placeholder).toBe("");
    expect(messageField().getAttribute("aria-description")).toBe(
      "Suggested: Run the tests. Tab puts it here.",
    );
    await openSession("b");
    expect(shown()).toBe("Fix the buildTab");

    await openSession("a");
    await user.click(messageField());
    await user.keyboard("{Tab}");
    expect(messageField().value).toBe("Run the tests");
    expect(messageField().selectionStart).toBe("Run the tests".length);
    expect(document.activeElement).toBe(messageField());
    expect(shown()).toBeNull();
    await user.keyboard(" again");
    expect(messageField().value).toBe("Run the tests again");

    await openSession("b");
    await user.click(screen.getByRole("button", { name: "Use the suggestion" }));
    expect(messageField().value).toBe("Fix the build");
    expect(document.activeElement).toBe(messageField());

    await openSession("c");
    await user.click(messageField());
    await user.keyboard("{ArrowRight}");
    expect(messageField().value).toBe("Check lint");
    expect(source.send).not.toHaveBeenCalled();

    await openSession("d");
    expect(shown()).toBeNull();
    await openSession("e");
    expect(shown()).toBeNull();
    await openSession("f");
    fireEvent.change(messageField(), {
      target: { value: "/", selectionStart: 1, selectionEnd: 1 },
    });
    messageField().focus();
    const list = await screen.findByRole("listbox", { name: "Skills" });
    await within(list).findAllByRole("option");
    await user.keyboard("{Tab}");
    expect(messageField().value).toBe("/review ");
  });

  test("typing hides the suggestion and keeps Tab and Right arrow as usual, and Escape dismisses it for the turn", async () => {
    const { user } = startApp({ sessions: [suggested("a", "Run the tests")] });
    await openSession();
    await user.click(messageField());
    await user.keyboard("x");
    expect(shown()).toBeNull();
    expect(fireEvent.keyDown(messageField(), { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(messageField(), { key: "ArrowRight" })).toBe(true);
    expect(messageField().value).toBe("x");
    await user.keyboard("{Backspace}");
    expect(messageField().value).toBe("");
    await vi.waitFor(() => expect(shown()).toBe("Run the testsTab"));

    await user.keyboard("{Escape}");
    expect(shown()).toBeNull();
    expect(messageField().placeholder).toBe("Message sample-ready");
    await user.keyboard("{Tab}");
    expect(messageField().value).toBe("");
  });
});

describe("quote reply", () => {
  async function setup() {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("a"), session("b")],
      timelines: { a: [userItem(1, "First\nSecond"), agentItem(2, "A **small** example.")] },
    });
    const send = vi.spyOn(source, "send");
    const { user } = renderApp({ source });
    await openSession("a");
    const reply = () =>
      within(screen.getByRole("article", { name: "You" })).getByRole("button", {
        name: "Quote reply",
      });
    return { send, user, reply };
  }

  test("quote reply keeps the typed text, focuses the field, comes back separately after a failed delivery, and sends a Markdown quote", async () => {
    expect(
      withExcerpts(
        [
          { kind: "quote", source: "You", text: "one\r\n\r\ntwo" },
          { kind: "quote", source: "You", text: "three" },
        ],
        "yes",
      ),
    ).toBe("> one\n> \n> two\n\n> three\n\nyes");
    const { send, user, reply } = await setup();
    const waits = () => screen.getByRole("group", { name: "Words from You" }).textContent;
    await user.type(messageField(), "My reply");
    await user.click(reply());
    await user.click(reply());
    expect(document.activeElement).toBe(messageField());
    expect(messageField().value).toBe("My reply");
    expect(waits()).toContain("First");
    expect(send).not.toHaveBeenCalled();

    send.mockResolvedValueOnce(failed("Try later", "busy"));
    await user.keyboard("{Enter}");
    await screen.findByText("Try later");
    expect(messageField().value).toBe("My reply");
    expect(waits()).toContain("Second");

    await user.click(messageField());
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenLastCalledWith("a", "> First\n> Second\n\nMy reply", "start");
    await waitFor(() =>
      expect(
        screen.getAllByRole("article", { name: "You" })[1]?.querySelector("blockquote")
          ?.textContent,
      ).toContain("Second"),
    );
    expect(screen.queryByRole("button", { name: "Remove these words" })).toBeNull();
  });

  function select(change: (range: Range) => void) {
    const range = document.createRange();
    range.getBoundingClientRect = () => new DOMRect();
    change(range);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(document, new Event("selectionchange"));
  }

  test("only the words selected in an answer link back after sending", async () => {
    const { user, send } = await setup();
    const part = screen.getByText("small");
    fireEvent.pointerDown(part, { button: 0, pointerType: "mouse" });
    select((range) => range.selectNodeContents(part));
    fireEvent.pointerUp(part, { button: 0 });
    await user.click(screen.getByRole("button", { name: "Ask about this" }));
    await user.type(messageField(), "> small{Enter}");
    expect(send.mock.calls[0]?.[1]).toBe("> small\n\n> small");
    const link = await screen.findByTitle("Go to answer");
    await user.click(link);
    expect(document.querySelector("[data-target]")?.textContent).toContain("small");
  });

  test("selected words stay out of the message box until they are asked about", async () => {
    const { user, send } = await setup();
    const waits = () => screen.queryByRole("group", { name: /^Words from/ });
    await user.type(messageField(), "My draft");
    const part = screen.getByText("small");
    fireEvent.pointerDown(part, { button: 0, pointerType: "mouse" });
    select((range) => range.selectNodeContents(part));
    expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
    fireEvent.pointerUp(part, { button: 0 });
    expect(screen.getByRole("toolbar", { name: "Selected words" })).toBeTruthy();
    expect(waits()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Ask about this" }));
    expect(waits()?.textContent).toBe("small");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Comment" }));
    expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
    await user.keyboard("{Enter}");
    expect(waits()?.textContent).toBe("small");
    expect(document.activeElement).toBe(messageField());

    await openSession("b");
    expect(waits()).toBeNull();
    await openSession("a");
    await user.click(screen.getByRole("button", { name: "Remove these words" }));
    expect(messageField().value).toBe("My draft");
    expect(waits()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  test("selected words can be copied, and words of two messages have no bar", async () => {
    const { user } = await setup();
    const part = screen.getByText("small");
    const [mine] = screen.getAllByRole("article", { name: "You" });
    select((range) => {
      range.setStartBefore(mine!);
      range.setEndAfter(part);
    });
    expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
    select((range) => range.selectNodeContents(part));
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe("small");
    expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
    expect(document.getSelection()!.isCollapsed).toBe(true);
  });
});

describe("focus asked for before the composer is drawn", () => {
  afterEach(() => {
    resetComposerFocus();
    document.body.replaceChildren();
  });

  function element<K extends keyof HTMLElementTagNameMap>(tag: K) {
    return document.body.appendChild(document.createElement(tag));
  }

  test("goes to the composer from the element that asked", () => {
    const opener = element("button");
    opener.focus();
    focusComposer("a");
    const composer = element("textarea");
    registerComposer("a", composer);
    expect(document.activeElement).toBe(composer);
  });

  test("leaves focus where the person has since put it", () => {
    const opener = element("button");
    opener.focus();
    focusComposer("a");
    opener.remove();
    const search = element("input");
    search.focus();
    const composer = element("textarea");
    registerComposer("a", composer);
    expect(document.activeElement).toBe(search);
    registerComposer("a", null);
    registerComposer("a", composer);
    expect(document.activeElement).toBe(search);
  });
});

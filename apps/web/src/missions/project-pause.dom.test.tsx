import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { activeRecording, waitForComment } from "../composer/dictate";
import { Draft, sessionDraft } from "../composer/drafts";
import type { Microphone } from "../dictation";
import { writeSavedSetting } from "../saved-settings";
import { type Request, requestCard } from "../requests";
import { MissionError } from "../sessions";
import {
  createMockDictationSource,
  createMockSource,
  currentView,
  getHistory,
  renderApp,
  showView,
} from "../test/app";
import { chatCard, inChatCard, letCardsSettle } from "../test/cards";
import { useFastClock } from "../test/fast-clock";
import { friendsAsked, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { secretRequest } from "../test/requests";

type Asked = ReturnType<typeof friendsAsked>;

const idOf = (name: string) => name.padEnd(22, "_");
const place = { kind: "mission", machine: "local", id: missionId } as const;
const thread = { ...place, thread: idOf("colours") };
const title = "First release for friends";
const colours = "Question from the thread Choose the colours";
const windows = "Permission for the thread Windows installer";
const coordinator = "The coordinator asks";
const words = "This project is paused.";
const focused = () => document.activeElement;
const main = () => within(screen.getByRole("region", { name: title }));
const bar = () => screen.queryByRole("group", { name: "Paused project" });
const chatBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const row = () =>
  within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", { name: title });
const cut = () => screen.queryByRole("group", { name: "Stopped by the pause" });
const news = () => screen.queryByRole("group", { name: "Reports that wait" });

beforeEach(() => useFastClock());
afterEach(() => localStorage.clear());

function sourceOf(change: (asked: Asked) => void = () => {}, request?: Request) {
  const asked = friendsAsked(request);
  change(asked);
  return createMockSource(asked.sample, { missions: [asked.mission] });
}
type Source = ReturnType<typeof sourceOf>;

async function open(
  source: Source = sourceOf(),
  at: Parameters<typeof showView>[0] = place,
  options: Omit<NonNullable<Parameters<typeof renderApp>[0]>, "source"> = {},
) {
  const app = renderApp({ source, ...options });
  act(() => showView(at));
  if (at.kind === "mission") await screen.findByText(/^Joining works now/);
  letCardsSettle();
  const pause = (paused: boolean) =>
    act(async () => {
      await source.missions!.call("missions.pause", { id: missionId, paused });
    });
  return { ...app, source, pause, call: vi.spyOn(source.missions!, "call") };
}

async function fromMenu(user: Awaited<ReturnType<typeof open>>["user"], name: string) {
  await user.click(screen.getByRole("button", { name: "Project menu" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

describe("the menu", () => {
  test("pauses at once and lets the project go on again", async () => {
    const { user, call } = await open();
    await fromMenu(user, "Pause");
    expect(call).toHaveBeenLastCalledWith("missions.pause", { id: missionId, paused: true });
    await waitFor(() => expect(bar()).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    const page = document.querySelector<HTMLElement>("[data-page-title]")!;
    expect(within(page).getByText("Paused")).toBeTruthy();
    expect(within(page).getByRole("button", { name: title })).toBeTruthy();
    await fromMenu(user, "Resume");
    await waitFor(() => expect(bar()).toBeNull());
    expect(within(page).queryByText("Paused")).toBeNull();
  });

  test("says what went wrong", async () => {
    const { user, call } = await open();
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await fromMenu(user, "Pause");
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    expect(bar()).toBeNull();
  });

  test("has no such entry with an older server", async () => {
    const source = sourceOf();
    const { rows } = source.missions!.snapshot();
    const { pausedAt: _, ...older } = rows.get(missionId)!.data;
    source.missions!.apply([{ kind: "mission", id: missionId, seq: 1_000_000, data: older }]);
    const { user } = await open(source);
    await user.click(screen.getByRole("button", { name: "Project menu" }));
    expect(await screen.findByRole("menuitem", { name: "Archive the project" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Pause" })).toBeNull();
  });
});

describe("the place of the message box", () => {
  test("has the bar, and Resume brings the box back with its words and the focus", async () => {
    const { user, pause } = await open();
    await user.type(chatBox(), "Not sent yet");
    await pause(true);
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    await user.click(within(bar()!).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(focused()).toBe(chatBox()));
    expect(chatBox().value).toBe("Not sent yet");
    expect(bar()).toBeNull();
  });

  test("has it in a thread beside the chat, too", async () => {
    const { user, pause } = await open(sourceOf(), thread);
    const pane = await screen.findByRole("region", { name: /^Thread: / });
    await pause(true);
    expect(screen.getAllByRole("group", { name: "Paused project" })).toHaveLength(2);
    expect(within(pane).queryByRole("textbox", { name: "Reply in the thread" })).toBeNull();
    const own = within(within(pane).getByRole("group", { name: "Paused project" }));
    await user.click(own.getByRole("button", { name: "Resume" }));
    const reply = await within(pane).findByRole("textbox", { name: "Reply in the thread" });
    await waitFor(() => expect(focused()).toBe(reply));
  });

  test("has it in a thread that is opened as a page", async () => {
    const at = { kind: "session", id: "laptop" } as const;
    const { user, pause } = await open(sourceOf(), at);
    await screen.findByRole("textbox", { name: "Message" });
    await pause(true);
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    await user.click(within(bar()!).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(focused()).toBe(chatBox()));
    expect(currentView(getHistory())).toMatchObject(at);
  });

  test("keeps the bar with the reason when the project cannot go on", async () => {
    const { user, pause, call } = await open();
    await pause(true);
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(within(bar()!).getByRole("button", { name: "Resume" }));
    expect(await within(bar()!).findByText("The disk is full.")).toBeTruthy();
  });

  test("says only that it is archived when it is paused as well", async () => {
    const source = sourceOf(({ mission }) => {
      Object.assign(mission.mission, { archivedAt: Date.now(), pausedAt: Date.now() });
    });
    await open(source);
    expect(screen.getByText("This project is archived.")).toBeTruthy();
    expect(bar()).toBeNull();
    expect(screen.queryByText("Paused")).toBeNull();
  });
});

test("the row and the card say that it is paused, and the number stays", async () => {
  const { source, pause } = await open();
  await pause(true);
  expect(row().getAttribute("aria-description")).toMatch(/^\d for you, Paused$/);
  const [mission] = source.missions!.snapshot().rows.values();
  act(() =>
    source.missions!.apply([
      {
        kind: "mission",
        id: missionId,
        seq: 1_000_000,
        data: { ...mission!.data, needsYou: 0 },
      },
    ]),
  );
  expect(row().getAttribute("aria-description")).toBe("Paused");
  act(() => showView({ kind: "missions" }));
  const card = await screen.findByRole("region", { name: "Projects" });
  expect(within(card).getByText("Paused")).toBeTruthy();
  expect(within(card).queryByText(/working/)).toBeNull();
});

describe("a card that asks", () => {
  test("keeps what was typed, answers nothing while it is paused, and can be answered at once after", async () => {
    const { source, user, pause } = await open();
    const answer = vi.spyOn(source, "answer");
    const card = inChatCard(colours);
    await user.click(card.getByRole("button", { name: "Write another answer" }));
    await user.keyboard("Purple");
    await pause(true);
    letCardsSettle();
    expect(card.getByText(words)).toBeTruthy();
    const field = card.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
    expect([field.value, field.disabled || field.readOnly]).toEqual(["Purple", true]);
    const choice = chatCard(colours).querySelector<HTMLElement>("[data-choice]")!;
    fireEvent.click(choice);
    fireEvent.click(card.getByRole("button", { name: "Send" }));
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(inChatCard(windows).getByRole("button", { name: /^Allow/ }));
    expect(answer).not.toHaveBeenCalled();
    expect(card.getByRole("button", { name: "Later" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    await user.click(card.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(card.queryByText(words)).toBeNull());
    expect(chatCard(colours).contains(focused())).toBe(true);
    await user.click(card.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0]![2]).toMatchObject({ answers: [{ written: "Purple" }] });
  });

  test("of the coordinator is off with its field, and its other buttons are not", async () => {
    const { user, pause, call } = await open();
    const card = inChatCard(coordinator);
    const field = card.getByRole<HTMLInputElement>("textbox");
    await user.type(field, "Neither");
    await pause(true);
    call.mockClear();
    fireEvent.click(chatCard(coordinator).querySelector("[data-choice]")!);
    await user.type(field, " of them{Enter}");
    expect(field.value).toBe("Neither");
    expect(call).not.toHaveBeenCalled();
    await user.click(card.getByRole("button", { name: "Later" }));
    expect(chatCard(coordinator).dataset.cardState).toBe("away");
  });

  test("in the thread is off as well, and a secret that was typed stays", async () => {
    const { source, user, pause } = await open(sourceOf(undefined, secretRequest()), thread);
    const answer = vi.spyOn(source, "answer");
    await waitFor(() => expect(requestCard("colours")).toBeTruthy());
    const card = within(requestCard("colours")!);
    const field = await card.findByLabelText<HTMLInputElement>(
      (_, element) => element instanceof HTMLInputElement,
    );
    letCardsSettle();
    await user.type(field, "sk-made-up-value");
    await pause(true);
    expect(card.getByText(words)).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Provide" }));
    fireEvent.click(card.getByRole("button", { name: "Decline" }));
    expect(answer).not.toHaveBeenCalled();
    expect(field.value).toBe("sk-made-up-value");
    await pause(false);
    await user.click(card.getByRole("button", { name: "Provide" }));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  test("shows the words of the server when that knows of the pause first", async () => {
    const { user, call } = await open();
    const card = inChatCard(coordinator);
    await user.type(card.getByRole("textbox"), "Neither");
    const refusal = "This project is paused. Resume it to go on.";
    call.mockRejectedValueOnce(new MissionError(refusal, "project_paused"));
    await user.click(card.getByRole("button", { name: "Send" }));
    expect(await card.findByText(refusal)).toBeTruthy();
    expect(card.getByRole<HTMLInputElement>("textbox").value).toBe("Neither");
  });

  test("is off beside a project that has no chat", async () => {
    const source = sourceOf(({ mission }) => (mission.mission.session = null));
    renderApp({ source });
    act(() => showView(place));
    const pane = within(await screen.findByRole("complementary", { name: "Project pane" }));
    await pane.findAllByText(/for you|Needs you/);
    expect(pane.queryByText(words)).toBeNull();
    await act(async () => {
      await source.missions!.call("missions.pause", { id: missionId, paused: true });
    });
    expect((await pane.findAllByText(words)).length).toBeGreaterThan(1);
    expect(main().getAllByText(words)).toHaveLength(1);
  });
});

describe("speech", () => {
  afterEach(() => writeSavedSetting("dictation.sendRecordings", false));

  async function speaking(source = sourceOf()) {
    const ticks = new Set<() => void>();
    const release = vi.fn(async () => {});
    let sound: (samples: Int16Array) => void = () => {};
    const start = vi.fn<Microphone["start"]>(async (_device, chunk) => {
      sound = chunk;
      return release;
    });
    const dictation = createMockDictationSource({
      pieces: ["Purple", "please"],
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
      microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
    });
    const app = await open(source, place, { dictation });
    const tick = () =>
      act(async () => {
        for (const run of ticks) run();
      });
    return {
      ...app,
      release,
      tick,
      hear: () => act(async () => sound(new Int16Array(16_000).fill(4000))),
      answer: vi.spyOn(app.source, "answer"),
      send: vi.spyOn(app.source, "send"),
    };
  }

  test.each([false, true])(
    "for an answer ends with its words, and nothing is sent (after Send: %s)",
    async (sends) => {
      const { user, pause, tick, release, answer } = await speaking();
      const card = inChatCard(colours);
      await user.click(card.getByRole("button", { name: "Write another answer" }));
      await user.click(card.getByRole("button", { name: "Dictate" }));
      await tick();
      const field = card.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
      expect(field.value).toBe("Purple");
      if (sends) await user.click(card.getByRole("button", { name: "Send" }));
      await pause(true);
      expect(release).toHaveBeenCalledOnce();
      expect(card.queryByRole("button", { name: "Stop dictation" })).toBeNull();
      await tick();
      await tick();
      expect(field.value).toBe("Purple please");
      expect(card.queryByRole("button", { name: "Cancel dictation" })).toBeNull();
      expect(answer).not.toHaveBeenCalled();
      await pause(false);
      await tick();
      expect(answer).not.toHaveBeenCalled();
      expect(field.value).toBe("Purple please");
    },
  );

  test("for an answer is not sent when the project goes on before the last words", async () => {
    const { user, pause, tick, answer } = await speaking();
    const card = inChatCard(colours);
    await user.click(card.getByRole("button", { name: "Write another answer" }));
    await user.click(card.getByRole("button", { name: "Dictate" }));
    await tick();
    await user.click(card.getByRole("button", { name: "Send" }));
    await pause(true);
    await pause(false);
    await tick();
    expect(answer).not.toHaveBeenCalled();
    expect(card.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Purple please");
  });

  test.each([
    ["during speech", false, false],
    ["just after Send", true, false],
    ["away from the project", false, true],
  ])("for a message ends with its words, and nothing is sent: %s", async (_, sends, isAway) => {
    const { user, pause, tick, release, send } = await speaking();
    await user.click(chatBox());
    await user.keyboard("{Control>}{Shift>}d{/Shift}{/Control}");
    await tick();
    expect(chatBox().value).toBe("Purple");
    if (sends) await user.keyboard("{Enter}");
    if (isAway) act(() => showView({ kind: "usage" }));
    await pause(true);
    expect(release).toHaveBeenCalledOnce();
    await tick();
    await tick();
    expect(send).not.toHaveBeenCalled();
    if (isAway) act(() => showView(place));
    await pause(false);
    await waitFor(() => expect(chatBox().value).toBe("Purple please"));
    expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  test("into a comment of a message does not send the message after the pause", async () => {
    const { source, user, pause, send } = await speaking();
    const comment = new Draft();
    waitForComment(sessionDraft(source, "chat"), comment);
    await user.type(chatBox(), "Purple");
    comment.update({
      dictation: { kind: "transcribing", recording: { finish: vi.fn() } } as never,
    });
    await user.keyboard("{Enter}");
    const written = activeRecording(comment)!.send!;
    comment.update({ dictation: undefined });
    await pause(true);
    act(() => written.run());
    expect(send).not.toHaveBeenCalled();
    await pause(false);
    expect(chatBox().value).toBe("Purple");
  });

  test.each([
    ["during it", undefined],
    ["just after Send", "sound"],
    ["while it is uploaded for a Send", "upload"],
  ])("recorded to send as it is stays as a file: a pause %s", async (_, sentBefore) => {
    writeSavedSetting("dictation.sendRecordings", true);
    const source = sourceOf(({ sample }) => {
      const chat = sample.sessions!.find(({ id }) => id === "chat")!;
      Object.assign(chat, { model: "sample-ear" });
    });
    let arrive = () => {};
    const upload = source.uploadRecording.bind(source);
    vi.spyOn(source, "uploadRecording").mockImplementation(async (...file) => {
      await new Promise<void>((resolve) => (arrive = resolve));
      return upload(...file);
    });
    const { user, pause, hear, release, send } = await speaking(source);
    await user.click(chatBox());
    await user.keyboard("{Control>}{Shift>}d{/Shift}{/Control}");
    await screen.findByRole("button", { name: "Stop recording" });
    await hear();
    let released = () => {};
    if (sentBefore === "sound")
      release.mockImplementationOnce(() => new Promise<void>((resolve) => (released = resolve)));
    if (sentBefore) await user.keyboard("{Enter}");
    await pause(true);
    expect(release).toHaveBeenCalledOnce();
    await act(async () => released());
    await act(async () => arrive());
    await pause(false);
    const file = await screen.findByRole("group", { name: /recording, ready$/ });
    expect(file).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^(Stop|Cancel) recording$/ })).toBeNull();
  });
});

describe("after it goes on", () => {
  const left = (cutOff: string[], newsWaiting = 0) =>
    sourceOf(({ mission }) => Object.assign(mission, { cutOff, newsWaiting }));

  test("the line names the threads that were stopped, opens them and lets them go on", async () => {
    const { user, pause, call } = await open(left(["laptop", "windows"]));
    expect(cut()!.textContent).toContain("The pause stopped 2 threads: ");
    await pause(true);
    expect(cut()).toBeNull();
    await pause(false);
    call.mockClear();
    await user.click(within(cut()!).getByRole("button", { name: "Let them go on" }));
    expect(call).toHaveBeenCalledWith("missions.goOn", {
      id: missionId,
      sessions: ["laptop", "windows"],
    });
    await waitFor(() => expect(cut()).toBeNull());
    expect(focused()).toBe(chatBox());
  });

  test("a name in the line opens its thread", async () => {
    const { user } = await open(left(["laptop"]));
    expect(cut()!.textContent).toContain("The pause stopped 1 thread: ");
    await user.click(within(cut()!).getByRole("button", { name: "Laptop between two networks" }));
    expect(currentView(getHistory())).toMatchObject({ ...place, thread: idOf("laptop") });
    const pane = within(await screen.findByRole("region", { name: /^Thread: / }));
    expect(pane.queryByRole("group", { name: "Stopped by the pause" })).toBeNull();
  });

  test("it names three at most, and the coordinator", async () => {
    await open(left(["chat", "laptop", "windows", "colours", "pairing", "invite"]));
    const { textContent } = cut()!;
    expect(textContent).toContain("The pause stopped 5 threads and the coordinator: ");
    expect(textContent).toContain(" and 2 more");
    expect(within(cut()!).getAllByRole("button")).toHaveLength(5);
  });

  test("a line that is put away stays away until another pause", async () => {
    const source = left(["laptop"]);
    const { user, pause, unmount } = await open(source);
    await user.click(within(cut()!).getByRole("button", { name: "Put this line away" }));
    expect(cut()).toBeNull();
    unmount();
    await open(source);
    expect(cut()).toBeNull();
    await pause(true);
    await pause(false);
    expect(cut()).toBeTruthy();
  });

  test("a failure stands at the line", async () => {
    const { user, call } = await open(left(["laptop"]));
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(within(cut()!).getByRole("button", { name: "Let them go on" }));
    expect(await within(cut()!).findByText("The disk is full.")).toBeTruthy();
  });

  test("reports that wait are told to the coordinator, unless it works", async () => {
    const { user, call, source } = await open(left([], 3));
    expect(news()!.textContent).toContain("3 reports wait for the coordinator.");
    const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() => source.put({ sessions: [{ ...chat, state: "working", workingSince: 1 } as never] }));
    expect(news()).toBeNull();
    act(() => source.put({ sessions: [chat] }));
    await user.click(within(news()!).getByRole("button", { name: "Go on" }));
    expect(call).toHaveBeenCalledWith("missions.tellNews", { id: missionId });
    await waitFor(() => expect(news()).toBeNull());
  });

  test("the buttons are off while the computer is away", async () => {
    const { source } = await open(left(["laptop"], 1));
    act(() =>
      source.missions!.sync({
        source: "server",
        live: false,
        machine: null,
        tooOld: false,
        state: { ...connectedState(0), state: "lost" } as never,
      }),
    );
    for (const name of ["Let them go on", "Go on"])
      expect(screen.getByRole("button", { name }).getAttribute("aria-disabled")).toBe("true");
    expect(news()!.textContent).toContain("1 report waits for the coordinator.");
  });
});

import { dictationAudioParamsSchema, maxMessageAttachmentBytes } from "@whaleshark/protocol";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { browserMicrophone, type Microphone } from "../dictation/microphone";
import { addMicrophone, encodeWav, usedMicrophone } from "../dictation";
import { readDesktop } from "../desktop";
import { createMachinesStore } from "../machines";
import { fakeMachines, sshSummary } from "../test/machines";
import { createWorkspace } from "../machines/workspace";
import { createMockSource } from "../sessions/mock";
import { expiredAttachmentText, failed, ok, type Outcome } from "../sessions";
import { openSettings } from "../shell/overlays";
import { createAgentSource, deferred, openSession } from "../test/agents";
import {
  createMockDictationSource,
  fakeDesktopWindow,
  goBack,
  renderApp,
  showView,
} from "../test/app";
import { machinesConnected } from "../test/connections";
import { project, session } from "../test/sessions";
import { userItem } from "../test/timeline";
import { Draft, draftFor, setDraft, uploaded } from "./drafts";
import { hush, voice } from "../test/sound";
import { restoreRealTimers } from "../test/timers";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const bar = () => screen.getByRole("region", { name: "Dictation" });
const idle = () => expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull();
const hearing = (name: string | RegExp = /^Listening with /) => screen.getByRole("img", { name });
const writing = () => hearing(/^Writing the last words with /);
const quiet = () => expect(screen.queryByRole("button", { name: /^Stop / })).toBeNull();
const click = async (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const down = (repeat = false) =>
  fireEvent.keyDown(window, { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true, repeat });
const press = async () =>
  act(async () => {
    down();
  });
const enter = async () =>
  act(async () => {
    fireEvent.keyDown(field(), { key: "Enter" });
  });
const escape = () => fireEvent.keyDown(field(), { key: "Escape" });
const change = (text: string) => fireEvent.change(field(), { target: { value: text } });
const live = () => document.querySelector("[data-live-words]");
const announced = () =>
  Array.from(document.querySelectorAll('[aria-live="polite"]'))
    .map((node) => node.textContent)
    .join(" ");

async function setup(
  pieces: string[] = ["Hello", "world"],
  desktop?: NonNullable<Parameters<typeof renderApp>[0]>["desktop"],
) {
  const source = createAgentSource({
    sessions: [session("a"), session("b")],
    timelines: { a: [userItem(1, "Earlier")] },
  });
  const ticks = new Set<() => void>();
  let chunk: (samples: Int16Array) => void;
  let unplug: () => void;
  const release = vi.fn(async () => {});
  const start = vi.fn<Microphone["start"]>(async (_device, emit, unplugged) => {
    chunk = emit;
    unplug = unplugged;
    return release;
  });
  const dictation = createMockDictationSource({
    pieces,
    ticker: (tick) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  const send = vi.spyOn(source, "send");
  const finish = vi.spyOn(dictation, "finish");
  const cancel = vi.spyOn(dictation, "cancel");
  const { user } = renderApp({ source, dictation, ...(desktop && { desktop }) });
  await openSession();
  const tick = async (times = 1) =>
    act(async () => {
      for (let i = 0; i < times; i++) for (const run of ticks) run();
    });
  return {
    user,
    source,
    dictation,
    tick,
    send,
    start,
    release,
    finish,
    cancel,
    chunk: (samples: Int16Array = new Int16Array(3200)) => chunk(samples),
    unplug: async () => act(async () => unplug()),
  };
}

afterEach(() => {
  restoreRealTimers();
  writeSavedSetting("dictation.enabled", true);
  writeSavedSetting("dictation.sendRecordings", false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the palette stops a recording in hold mode", async () => {
  const { tick } = await setup([]);
  writeSavedSetting("dictation.shortcut", "hold");
  await click("Dictate");
  hearing();
  await act(async () => {
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
  });
  const dialog = screen.getByRole("dialog", { name: "Command palette" });
  fireEvent.click(within(dialog).getByText("Show all commands"));
  await act(async () => {
    fireEvent.click(within(dialog).getByText("Dictate"));
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  writing();
  await tick();
  expect(bar().textContent).toContain("No speech was recognised.");
});

test.each([
  ["auto", 299, "d", false],
  ["auto", 300, "Control", true],
  ["toggle", 500, "Shift", false],
  ["hold", 10, "blur", true],
] as const)(
  "with the shortcut on %s, letting go after %i ms by %s stops the recording: %s",
  async (mode, ms, key, stops) => {
    const { start, finish, tick } = await setup([]);
    vi.useFakeTimers();
    writeSavedSetting("dictation.shortcut", mode);
    button("Search").focus();
    await press();
    expect(start).toHaveBeenCalledOnce();
    down(true);
    fireEvent.keyUp(window, { key: "e" });
    act(() => {
      vi.advanceTimersByTime(ms);
    });
    expect(finish).not.toHaveBeenCalled();
    await act(async () => {
      if (key === "blur") fireEvent.blur(window);
      else fireEvent.keyUp(window, { key });
    });
    expect(finish).toHaveBeenCalledTimes(stops ? 1 : 0);
    if (!stops) {
      await press();
      await act(async () => {
        fireEvent.keyUp(window, { key: "d" });
      });
    }
    expect(finish).toHaveBeenCalledOnce();
    await press();
    await act(async () => {
      fireEvent.keyUp(window, { key: "d" });
    });
    expect(start).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
    await tick();
    expect(bar().textContent).toContain("No speech was recognised.");
    expect(field().readOnly).toBe(false);
  },
);

test("a hold survives a new name of the machine", async () => {
  const { source, release, finish, tick } = await setup([]);
  writeSavedSetting("dictation.shortcut", "hold");
  await press();
  const current = source.getConnection();
  if (current.source !== "server") throw new Error("Expected a server");
  vi.spyOn(source, "getConnection").mockReturnValue({ ...current, machine: "Renamed" });
  act(() => source.reconnect());
  expect(release).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.keyUp(window, { key: "Control" });
  });
  expect(release).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledOnce();
  await tick();
  expect(bar().textContent).toContain("No speech was recognised.");
});

test("silence sends nothing and says so", async () => {
  const { tick, send } = await setup([]);
  await click("Dictate");
  await enter();
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(bar().textContent).toContain("Nothing was understood, so nothing was sent.");
});

test.each(["skip", "escape", "edited", "finish", "stop"])(
  "final clean-up with %s protects edits and pending delivery",
  async (action) => {
    const { dictation, send } = await setup([]);
    act(() => dictation.update({ cleanUp: true }));
    const skip = vi.spyOn(dictation, "skipCleanUp");
    await click("Dictate");
    const id = "sample-1";
    act(() =>
      dictation.emit({ name: "dictation.text", data: { dictation: id, piece: 0, text: "four" } }),
    );
    await click(action === "stop" ? "Stop dictation" : "Send");
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    act(() => {
      dictation.emit({ name: "dictation.text", data: { dictation: id, piece: 1, text: "no six" } });
      dictation.emit({ name: "dictation.cleaning", data: { dictation: id } });
    });
    button("Skip");
    button("Cancel dictation");
    expect(send).not.toHaveBeenCalled();
    if (action === "skip" || action === "stop") {
      await click("Skip");
      expect(skip).toHaveBeenCalledExactlyOnceWith(id);
      if (action === "skip")
        expect(send).toHaveBeenCalledExactlyOnceWith("a", "four no six", "start");
    } else if (action === "escape") await act(async () => escape());
    else if (action === "edited") change("my words");
    await act(async () => {
      dictation.emit({
        name: "dictation.ended",
        data: { dictation: id, reason: "finished", message: null, replacement: "Six." },
      });
    });
    if (action === "stop" || action === "escape") {
      expect(send).not.toHaveBeenCalled();
      expect(field().value).toBe(action === "stop" ? "four no six" : "");
    } else
      expect(send).toHaveBeenCalledExactlyOnceWith(
        "a",
        action === "edited" ? "my words" : action === "skip" ? "four no six" : "Six.",
        "start",
      );
  },
);

test("undo restores the spoken words and selection after typing during final clean-up", async () => {
  const { dictation } = await setup([]);
  act(() => dictation.update({ cleanUp: true }));
  change("Buy:");
  await click("Dictate");
  const id = "sample-1";
  act(() =>
    dictation.emit({
      name: "dictation.text",
      data: { dictation: id, piece: 0, text: "four no six" },
    }),
  );
  await click("Stop dictation");
  act(() => dictation.emit({ name: "dictation.cleaning", data: { dictation: id } }));
  expect(field().value).toBe("Buy: four no six");
  change("Buy: four no six today");
  field().setSelectionRange(17, 22);
  await act(async () => {
    dictation.emit({
      name: "dictation.ended",
      data: { dictation: id, reason: "finished", message: null, replacement: "six" },
    });
  });
  expect(field().value).toBe("Buy: six today");
  expect([field().selectionStart, field().selectionEnd]).toEqual([9, 14]);
  fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
  expect(field().value).toBe("Buy: four no six today");
  expect([field().selectionStart, field().selectionEnd]).toEqual([17, 22]);
});

describe("Send while the microphone is on", () => {
  test("Send stands in an empty box that listens, takes the place of the voice button, and sends the words without another press", async () => {
    const { tick, send, finish } = await setup();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    button("Voice conversation");
    await click("Dictate");
    expect(screen.queryByRole("button", { name: "Voice conversation" })).toBeNull();
    expect(button("Send").getAttribute("aria-description")).toContain("as soon as");
    await click("Send");
    expect(finish).toHaveBeenCalledOnce();
    expect(button("Finishing dictation…").getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector("[data-finishing]")).toBeNull();
    expect(announced()).toContain("then sends the message");
    expect(send).not.toHaveBeenCalled();
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello", "start");
  });

  test("Cancel takes a Send back while the last words are written", async () => {
    const { tick, send } = await setup();
    await click("Dictate");
    await click("Send");
    await click("Cancel dictation");
    await tick();
    expect(send).not.toHaveBeenCalled();
    button("Voice conversation");
    idle();
  });

  test("words that were there stay, and nothing goes, when nothing is understood", async () => {
    const { tick, send } = await setup([]);
    change("Typed");
    await click("Dictate");
    await click("Send");
    await tick();
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("Typed");
    expect(bar().textContent).toContain("Nothing was understood, so nothing was sent.");
    await click("Send");
    expect(send).toHaveBeenCalledExactlyOnceWith("a", "Typed", "start");
    idle();
  });

  test("a failure keeps the words so far and says that nothing was sent", async () => {
    const { tick, send, dictation } = await setup();
    await click("Dictate");
    await tick();
    await click("Send");
    act(() =>
      dictation.emit({
        name: "dictation.ended",
        data: { dictation: "sample-1", reason: "failed", message: "The model stopped" },
      }),
    );
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("Hello");
    expect(bar().textContent).toContain("The model stopped. Nothing was sent.");
  });

  test("Stop and Send stand side by side while the agent works", async () => {
    const { source, tick, send } = await setup();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    button("Stop");
    await click("Dictate");
    button("Stop");
    await click("Send now");
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello", "steer");
  });

  test("a server without dictation keeps Send, which waits for a message", async () => {
    const { dictation } = await setup();
    act(() => dictation.setUnavailable("no-dictation"));
    expect(screen.queryByRole("button", { name: "Voice conversation" })).toBeNull();
    expect(button("Send").getAttribute("aria-description")).toBe("Write a message");
  });

  test.each([false, true])(
    "a new session uses the latest words unless the destination changed (%s)",
    async (changed) => {
      const workspace = createWorkspace({});
      const { user } = renderApp({ workspace });
      await machinesConnected(workspace.source, 2);
      act(() => showView({ kind: "usage" }));
      const ticks = new Set<() => void>();
      workspace.tools.get("local")!.dictation = createMockDictationSource({
        pieces: ["Fix the build"],
        ticker: (tick) => {
          ticks.add(tick);
          return () => ticks.delete(tick);
        },
        microphone: {
          start: async () => async () => {},
          inputs: async () => [],
          watchInputs: () => () => {},
        },
      });
      act(() => showView({ kind: "new" }));
      const local = workspace.source.forMachine!("local");
      const started = vi.spyOn(local, "startSession");
      await user.click(await screen.findByRole("button", { name: "Dictate" }));
      await waitFor(() => hearing());
      await waitFor(() => expect(button("Send").disabled).toBe(false));
      await click("Send");
      button("Finishing dictation…");
      expect(started).not.toHaveBeenCalled();
      expect(field().readOnly).toBe(false);
      change("Please");
      if (changed) {
        await user.click(screen.getByRole("combobox", { name: "Folder" }));
        await user.click(await screen.findByRole("option", { name: "No folder" }));
      }
      await act(async () => {
        for (const run of ticks) run();
      });
      if (changed) {
        expect(started).not.toHaveBeenCalled();
        expect(field().value).toBe("Please Fix the build");
        expect(screen.getByText(/destination changed, so nothing was sent/)).toBeTruthy();
        return;
      }
      await waitFor(() => expect(started).toHaveBeenCalledOnce());
      expect(started.mock.calls[0]![0]).toMatchObject({ text: "Please Fix the build" });
    },
  );
});

async function startPendingPaste(original: string, start: number, spoken: string) {
  const { source, tick, user } = await setup([spoken]);
  const reply = deferred<Awaited<ReturnType<typeof source.upload>>>();
  vi.spyOn(source, "upload").mockReturnValue(reply.promise);
  change(original);
  field().setSelectionRange(start, original.length);
  const paste = "x".repeat(5001);
  fireEvent.paste(field(), { clipboardData: { files: [], getData: () => paste } });
  await waitFor(() => expect(source.upload).toHaveBeenCalledOnce());
  return { user, paste, reply, tick };
}

test("a refused paste keeps dictated words that match the old selection", async () => {
  const { tick, reply, paste } = await startPendingPaste("Review this", 7, "Check this");
  field().select();
  await click("Dictate");
  await click("Stop dictation");
  await tick();
  expect(field().value).toBe("Check this");
  await act(async () => reply.resolve(failed("Full")));
  expect(field().value).toBe(paste + "Check this");
});

test("a refused paste keeps dictated words after deleting the original", async () => {
  const { tick, user, reply, paste } = await startPendingPaste("Review", 0, "Review this");
  field().setSelectionRange(6, 6);
  await click("Dictate");
  await click("Stop dictation");
  await tick();
  expect(field().value).toBe("Review Review this");
  await user.click(field());
  field().setSelectionRange(0, 7);
  await user.keyboard("{Backspace}");
  expect(field().value).toBe("Review this");
  await act(async () => reply.resolve(failed("Full")));
  expect(field().value).toBe(paste + "Review this");
});

test("speech replaces the current selection and advances the caret through Stop", async () => {
  const { tick, release, start } = await setup(["First", ",", "second"]);
  addMicrophone({ id: "usb", name: "USB microphone" });
  addMicrophone({ id: "desk", name: "Desk microphone" });
  change("/fix @file old.next");
  field().setSelectionRange(0, 4);
  field().scrollTop = 17;
  await click("Dictate");
  expect(start.mock.calls[0]?.[0]).toEqual(["usb", "desk"]);
  expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
  expect(field().readOnly).toBe(false);
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 4]);
  field().setSelectionRange(11, 14);
  await tick();
  expect(field().value).toBe("/fix @file First.next");
  expect(field().scrollTop).toBe(17);
  await tick();
  expect(field().value).toBe("/fix @file First,.next");
  await click("Stop dictation");
  expect(release).toHaveBeenCalledOnce();
  expect(field().readOnly).toBe(false);
  expect(button("Dictate").getAttribute("aria-disabled")).toBe("true");
  await tick();
  expect(field().value).toBe("/fix @file First, second.next");
  expect(field().readOnly).toBe(false);
  idle();
});

test("insertion spaces itself around the caret and Cancel or Escape restores the draft", async () => {
  const { tick, cancel } = await setup();
  const cases = [
    ["", 0, "Hello world", "Cancel"],
    ["onetwo", 3, "one Hello world two", "Escape"],
    ["\n two", 1, "\nHello world two", "Cancel"],
  ] as const;
  for (const [index, [text, at, expected, end]] of cases.entries()) {
    change(text);
    field().setSelectionRange(at, at);
    await click("Dictate");
    await tick(2);
    expect(field().value).toBe(expected);
    if (end === "Cancel") await click("Cancel dictation");
    else await act(async () => escape());
    expect(cancel).toHaveBeenCalledTimes(index + 1);
    expect(field().value).toBe(text);
    idle();
  }
});

test("typing, pasting and changing selection redirect speech, even after Stop", async () => {
  const { tick, user, send } = await setup(["on mobile", "now"]);
  change("Fix teh header");
  field().setSelectionRange(4, 7);
  await click("Dictate");
  expect(document.activeElement).toBe(field());
  await user.paste("the");
  field().setSelectionRange(14, 14);
  await tick();
  expect(field().value).toBe("Fix the header on mobile");
  await click("Stop dictation");
  field().setSelectionRange(4, 7);
  await user.keyboard("our");
  field().setSelectionRange(8, 14);
  await tick();
  expect(field().value).toBe("Fix our now on mobile");
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
  expect(field().value).toBe("Fix our header on mobile");
  expect([field().selectionStart, field().selectionEnd]).toEqual([8, 14]);
});

test("a correction wins over clean-up, while an untouched shifted piece can be revised once", async () => {
  const { tick, dictation } = await setup(["on moblie", "this week"]);
  change("Fix the header");
  await click("Dictate");
  await tick();
  change("Fix the header on mobile");
  await tick();
  change("Please Fix the header on mobile this week");
  field().setSelectionRange(7, 10, "backward");
  field().scrollTop = 21;
  act(() => {
    dictation.emit(revised(0, "overwritten"));
    dictation.emit(revised(1, "today"));
    dictation.emit(revised(1, "twice"));
    dictation.emit({
      name: "dictation.text",
      data: { dictation: "sample-1", piece: 0, text: "again" },
    });
  });
  expect(field().value).toBe("Please Fix the header on mobile today");
  expect([field().selectionStart, field().selectionEnd, field().selectionDirection]).toEqual([
    7,
    10,
    "backward",
  ]);
  expect(field().scrollTop).toBe(21);
  escape();
  expect(field().value).toBe("Please Fix the header mobile");
  expect([field().selectionStart, field().selectionEnd]).toEqual([7, 10]);
});

test("Escape restores displaced text, keeps a typed correction and withdraws a pending Send", async () => {
  const { tick, dictation, send, cancel } = await setup(["title", "later"]);
  change("Fix teh header");
  await click("Dictate");
  change("Fix the header");
  field().setSelectionRange(8, 14);
  await tick();
  expect(field().value).toBe("Fix the title");
  await enter();
  change("Please Fix the title");
  fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
  expect(cancel).not.toHaveBeenCalled();
  escape();
  act(() => dictation.emit(revised(0, "late")));
  await tick();
  expect(field().value).toBe("Please Fix the header");
  expect(cancel).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

test.each(["Cancel", "Undo"])(
  "%s restores the selected command as well as its text",
  async (stop) => {
    const { tick } = await setup(["replace"]);
    const draft = draftFor("a", "local");
    act(() => draft.update({ text: "/review changes", command: "/review" }));
    field().setSelectionRange(0, 7);
    await click("Dictate");
    await tick();
    expect(field().value).toBe("replace changes");
    expect(draft.read().command).toBeUndefined();
    if (stop === "Cancel") await click("Cancel dictation");
    else fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(draft.read()).toMatchObject({ text: "/review changes", command: "/review" });
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 7]);
    if (stop === "Undo") await click("Cancel dictation");
  },
);

test("Send waits through composition and sends the last edit and final speech once", async () => {
  const { tick, finish, send } = await setup(["Hello", "today"]);
  await click("Dictate");
  await tick();
  await enter();
  await enter();
  expect(field().readOnly).toBe(false);
  fireEvent.compositionStart(field());
  change("Hello 雪");
  await tick();
  expect(field().value).toBe("Hello 雪");
  expect(send).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.compositionEnd(field());
    change("Hello 雪子");
  });
  expect(finish).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello 雪子 today", "start");
});

test("the input method keeps Return and Undo until the composition ends", async () => {
  const { tick, finish, send } = await setup(["Hello", "today"]);
  await click("Dictate");
  await tick();
  fireEvent.compositionStart(field());
  fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
  expect(field().value).toBe("Hello");
  await enter();
  expect(finish).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.compositionEnd(field());
  });
  await click("Stop dictation");
  await tick();
  expect(field().value).toBe("Hello today");
  expect(send).not.toHaveBeenCalled();
});

test("cancelling leaves a newly selected passage and its scroll position in place", async () => {
  const { tick } = await setup();
  change("Keep this sentence");
  await click("Dictate");
  await tick();
  field().setSelectionRange(0, 4, "backward");
  field().scrollTop = 15;
  escape();
  expect(field().value).toBe("Keep this sentence");
  expect([field().selectionStart, field().selectionEnd, field().selectionDirection]).toEqual([
    0,
    4,
    "backward",
  ]);
  expect(field().scrollTop).toBe(15);
});

test("Cancel while composing waits to remove speech and never delivers the queued Send", async () => {
  const { tick, send } = await setup(["Hello", "later"]);
  await click("Dictate");
  await tick();
  await enter();
  fireEvent.compositionStart(field());
  change("Hello 雪");
  await tick();
  await click("Cancel dictation");
  expect(field().value).toBe("Hello 雪");
  await act(async () => {
    fireEvent.compositionEnd(field());
    change("Hello 雪子");
  });
  expect(field().value).toBe(" 雪子");
  expect(send).not.toHaveBeenCalled();
});

test("disabling dictation cancels pending delivery and blocks the shortcut until enabled", async () => {
  const { tick, start, cancel, send } = await setup();
  writeSavedSetting("dictation.shortcut", "toggle");
  change("Typed");
  await press();
  await tick();
  await click("Send");
  act(() => writeSavedSetting("dictation.enabled", false));
  await tick();
  expect(field().value).toBe("Typed");
  expect(cancel).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
  await press();
  expect(start).toHaveBeenCalledOnce();
  act(() => writeSavedSetting("dictation.enabled", true));
  await press();
  expect(start).toHaveBeenCalledTimes(2);
  await click("Cancel dictation");
});

test("only stable pieces are inserted and neither elapsed time nor live text is announced", async () => {
  const { tick, dictation } = await setup(["Stable phrase"]);
  vi.useFakeTimers();
  dictation.update({ model: "parakeet-unified-en", engine: { state: "starting" } });
  await click("Dictate");
  expect(announced()).toContain("Loading the model");
  act(() => dictation.update({ engine: { state: "loading" } }));
  expect(screen.getByText("Loading the model…")).toBeTruthy();
  act(() => dictation.update({ engine: { state: "ready" } }));
  act(() => {
    vi.advanceTimersByTime(4100);
  });
  hearing("Listening with Parakeet Unified English on test machine");
  expect(screen.getByRole("timer").textContent).toBe("0:04");
  idle();
  await tick();
  expect(live()?.textContent).toContain("Stable phrase");
  expect(announced()).toContain("Dictation listens");
  expect(announced()).not.toMatch(/0:04|Stable/);
  expect(field().value).toBe("");
  act(() =>
    dictation.emit({
      name: "dictation.preview",
      data: { dictation: "sample-1", piece: 0, committed: "", tentative: "" },
    }),
  );
  expect(live()).toBeNull();
  expect(field().value).toBe("");
  await tick();
  expect(live()).toBeNull();
  expect(field().value).toBe("Stable phrase");
  await click("Stop dictation");
  expect(announced()).toContain("Dictation stopped listening and writes the last words");
  await tick();
  expect(announced()).toContain("Dictation ended");
  idle();
});

test("Send finishes first and sends once, but a destination change leaves the draft and a stuck finish times out", async () => {
  const { send, finish, cancel, tick, source } = await setup();
  const branch = "ws/topic";
  await click("Dictate");
  await tick();
  await click("Send");
  await enter();
  await act(async () => {
    fireEvent.keyDown(field(), { key: "Enter", altKey: true });
  });
  expect(button("Finishing dictation…").disabled).toBe(true);
  expect(finish).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  act(() => source.put({ sessions: [session("a", { model: "small" })] }));
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello world", "start");
  expect(field().value).toBe("");
  idle();
  const changes = [
    [{ worktree: { branch, state: "ready" } }, [{ worktree: { branch, state: "missing" } }]],
    [{}, [{ agent: "other" }, {}]],
    [{}, [{ project: "another" }, {}]],
  ] as const;
  for (const [before, during] of changes) {
    change("");
    act(() => source.put({ sessions: [session("a", before)] }));
    await click("Dictate");
    await tick();
    await enter();
    for (const fields of during) act(() => source.put({ sessions: [session("a", fields)] }));
    await tick();
    expect(send).toHaveBeenCalledOnce();
    expect(field().value).toBe("Hello world");
  }
  change("");
  vi.useFakeTimers();
  await click("Dictate");
  await tick();
  await enter();
  act(() => {
    vi.advanceTimersByTime(69999);
  });
  expect(field().readOnly).toBe(false);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(bar().textContent).toContain("Dictation did not finish in time.");
  await tick();
  expect(cancel).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  expect(field().value).toBe("Hello");
  expect(field().readOnly).toBe(false);
});

test("a microphone that fails to start or a busy machine never starts the server and says why", async () => {
  const { dictation, start, release } = await setup();
  const begin = vi.spyOn(dictation, "begin");
  const denied = vi
    .fn<() => Promise<boolean>>()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error("no answer"))
    .mockResolvedValue(false);
  Object.assign(dictation, { microphoneDenied: denied });
  await click("Dictate");
  expect(denied).not.toHaveBeenCalled();
  await act(async () => escape());
  begin.mockClear();
  const failures = [
    [
      "NotFoundError",
      "Windows blocks the microphone for desktop apps. Turn on Settings, Privacy & security, Microphone, Let desktop apps access your microphone.",
    ],
    ["NotFoundError", "No microphone found."],
    [
      "NotAllowedError",
      "The microphone is blocked. Allow it in the system's privacy settings and try again.",
    ],
  ] as const;
  for (const [name, message] of failures) {
    start.mockRejectedValueOnce(new DOMException("no", name));
    await click("Dictate");
    expect(announced()).toContain(message);
    expect(field().readOnly).toBe(false);
    await click("Dismiss");
  }
  expect(denied).toHaveBeenCalledTimes(3);
  expect(begin).not.toHaveBeenCalled();
  start.mockClear();
  release.mockClear();
  act(() => dictation.update({ dictating: true }));
  await click("Dictate");
  expect(start).not.toHaveBeenCalled();
  expect(announced()).toContain("Dictation is in use on test machine");
  await click("Dismiss");
  act(() => dictation.update({ dictating: false }));
  begin.mockResolvedValueOnce(failed("busy", "dictation_busy"));
  await click("Dictate");
  expect(start).toHaveBeenCalledOnce();
  expect(bar().textContent).toContain("Dictation is in use on test machine");
  expect(release).toHaveBeenCalledOnce();
});

test("before begin replies, samples queue in order and never enter browser storage", async () => {
  const { dictation, chunk } = await setup();
  const open = vi.fn();
  vi.stubGlobal("indexedDB", { open });
  const ready = deferred<Outcome<{ dictation: string; model: string; liveText: boolean }>>();
  vi.spyOn(dictation, "begin").mockReturnValueOnce(ready.promise);
  const audio = vi.spyOn(dictation, "audio");
  await click("Dictate");
  const signature = "r86-pcm-DvY42k";
  const bytes = Uint8Array.from(signature, (c) => c.charCodeAt(0));
  chunk(new Int16Array(bytes.buffer));
  chunk(new Int16Array([1, -1]));
  expect(audio).not.toHaveBeenCalled();
  await act(async () =>
    ready.resolve(ok({ dictation: "mine", model: "cohere-2-nano", liveText: false })),
  );
  expect(audio.mock.calls.map(([data]) => data)).toEqual([
    { dictation: "mine", seq: 0, pcm: btoa(signature) },
    { dictation: "mine", seq: 1, pcm: "AQD//w==" },
  ]);
  escape();
  for (const storage of [localStorage, sessionStorage]) {
    for (const form of [signature, btoa(signature), bytes.toString()])
      expect(JSON.stringify(storage)).not.toContain(form);
  }
  expect(open).not.toHaveBeenCalled();
});

async function cloudSetup() {
  const context = await setup();
  const { dictation } = context;
  await act(async () => {
    await dictation.configure({ provider: "groq", model: "cohere-2", cloudFallback: true });
    await dictation.consent({ provider: "groq", given: true });
    await dictation.setKey({ provider: "groq", key: "dummy" });
  });
  writeSavedSetting("dictation.with", "cloud");
  writeSavedSetting("dictation.service", "groq");
  return { ...context, download: vi.spyOn(dictation, "download") };
}

const elsewhere = (name: string, value: unknown) =>
  localStorage.setItem(
    `whaleshark.setting.${name}`,
    JSON.stringify({ value, stamp: { at: Date.now(), count: 0, by: "aaaaaaaaaaaa-bbbbbbbb" } }),
  );
const cancelDictation = () => click("Cancel dictation");

test("the first dictation after another device moved speech says once where it goes, with the setting", async () => {
  await cloudSetup();
  elsewhere("dictation.with", "cloud");
  await click("Dictate");
  expect(bar().textContent).toMatch(/Speech now goes to Groq through .+, as chosen on another/);
  await cancelDictation();
  await click("Dictate");
  hearing();
  idle();
});

test("the line about where speech goes leads to the setting", async () => {
  await cloudSetup();
  elsewhere("dictation.with", "cloud");
  await click("Dictate");
  await act(async () => fireEvent.click(within(bar()).getByText("Dictation settings")));
  expect(await screen.findByRole("group", { name: "Dictation" })).toBeTruthy();
});

test("where speech goes is not told when it was chosen on this device", async () => {
  await cloudSetup();
  await click("Dictate");
  hearing();
  idle();
});

test("a choice from another device that leaves speech where it goes is not told", async () => {
  await setup();
  elsewhere("dictation.with", "model");
  await click("Dictate");
  hearing();
  idle();
});

test("cloud skips the local download, uses the actual provider and sends once, a withdrawn consent drops delivery, and a missing key leads to settings", async () => {
  const { dictation, download, tick, send, finish, chunk, release } = await cloudSetup();
  const audio = vi.spyOn(dictation, "audio");
  const begin = dictation.begin;
  const wait = deferred<void>();
  dictation.begin = async (listener, params) => {
    await wait.promise;
    const result = await begin(listener, params);
    if (result.ok) result.value.model = "cloud.xai";
    return result;
  };
  change("Start end");
  field().setSelectionRange(5, 5);
  await click("Dictate");
  hearing(/Groq \(cloud\)/);
  chunk();
  expect(audio).not.toHaveBeenCalled();
  await act(async () => wait.resolve());
  expect(audio).toHaveBeenCalledOnce();
  hearing(/xAI \(cloud\)/);
  act(() =>
    dictation.emit({
      name: "dictation.preview",
      data: { dictation: "sample-1", piece: 0, committed: "No", tentative: "preview" },
    }),
  );
  expect(live()).toBeNull();
  await tick();
  expect(field().value).toBe("Start Hello end");
  await enter();
  await enter();
  expect(finish).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Start Hello world end", "start");
  await click("Dictate");
  await tick();
  await enter();
  await act(async () => {
    await dictation.consent({ provider: "groq", given: false });
  });
  idle();
  await tick();
  expect(field().value).toBe("Hello");
  expect(send).toHaveBeenCalledOnce();
  await act(async () => {
    await dictation.consent({ provider: "groq", given: true });
  });
  release.mockClear();
  audio.mockClear();
  dictation.begin = async () => {
    chunk();
    return failed("No\u0000 access." + "🐳".repeat(301), "cloud_key_missing");
  };
  await click("Dictate");
  expect(release).toHaveBeenCalledOnce();
  expect(audio).not.toHaveBeenCalled();
  expect(announced()).toContain("No access." + "🐳".repeat(290));
  expect(announced()).not.toContain("🐳".repeat(291));
  await click("Dictation settings");
  expect(await screen.findByRole("group", { name: "Dictation" })).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
});

test("fallback lasts for the recording and the notice lasts for five seconds", async () => {
  const { dictation, tick, send } = await cloudSetup();
  await act(async () => {
    await dictation.configure({ model: "cohere-2-nano" });
  });
  vi.useFakeTimers();
  await click("Dictate");
  const text = "Using local.";
  act(() => dictation.emit({ name: "dictation.notice", data: { dictation: "sample-1", text } }));
  hearing("Listening with Cohere Transcribe 2 Nano on test machine");
  expect(bar().textContent).toContain(text);
  act(() => {
    vi.advanceTimersByTime(4999);
  });
  expect(announced()).toContain(text);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  idle();
  hearing(/Cohere Transcribe 2 Nano/);
  expect(dictation.state()).toMatchObject({ state: { cloud: { provider: "groq" } } });
  await tick();
  await enter();
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello world", "start");
});

const suggestion = () => screen.queryByRole("region", { name: "Word list suggestion" });
const revised = (piece: number, text: string, dictation = "sample-1") => ({
  name: "dictation.revised" as const,
  data: { dictation, piece, text },
});
const cleanUp = { revised: 1, unchanged: 0, discarded: 1, skipped: 1, failure: null };

test("revise a piece once, keep the preview, caret, scroll and surrounding punctuation", async () => {
  const { dictation, tick } = await setup(["first", "second"]);
  act(() => dictation.update({ model: "parakeet-unified-en" }));
  change("beforeafter");
  field().setSelectionRange(6, 6);
  field().scrollTop = 17;
  await click("Dictate");
  await tick(4);
  act(() => {
    dictation.emit({
      name: "dictation.preview",
      data: { dictation: "sample-1", piece: 2, committed: "still", tentative: " speaking" },
    });
    dictation.emit(revised(0, ","));
    dictation.emit(revised(0, "duplicate"));
    dictation.emit(revised(3, "unknown"));
    dictation.emit(revised(1, "stale", "other"));
  });
  expect(field().value).toBe("before, second after");
  expect(live()?.textContent).toBe("still speaking");
  expect(field().selectionStart).toBe(14);
  expect(field().scrollTop).toBe(17);
  act(() => setDraft("a", "unrelated"));
  act(() => dictation.emit(revised(1, "changed")));
  expect(field().value).toBe("unrelated");
  expect(live()?.textContent).toBe("still speaking");
  await click("Cancel dictation");
  act(() => dictation.emit(revised(1, "late")));
  expect(field().value).toBe("unrelated");
});

test("a transcription error and clean-up failure are both visible and earlier revisions remain", async () => {
  const { dictation, tick, send } = await setup();
  await click("Dictate");
  await tick();
  await enter();
  act(() => {
    dictation.emit(revised(0, "Revised"));
    dictation.emit({
      name: "dictation.ended",
      data: {
        dictation: "sample-1",
        reason: "failed",
        message: "No transcription",
        cleanUp: { ...cleanUp, failure: "Model failed" },
      },
    });
  });
  expect(bar().textContent).toContain("Model failed");
  expect(bar().textContent).toContain("No transcription");
  expect(field().value).toBe("Revised");
  expect(send).not.toHaveBeenCalled();
});

async function correct(tick: () => Promise<void>, fixed: string) {
  await click("Dictate");
  await click("Stop dictation");
  await tick();
  change(fixed);
}

test("undone dictation teaches nothing, queue and steer count once each, dismissal resets the pair and case fixes add only the term", async () => {
  const { dictation, source, tick, send } = await setup(["Github"]);
  const read = vi.spyOn(dictation, "wordList");
  for (let i = 0; i < 2; i++) {
    change("GitHub");
    field().select();
    await click("Dictate");
    await click("Stop dictation");
    await tick();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(field().value).toBe("GitHub");
    await enter();
  }
  expect(read).not.toHaveBeenCalled();
  expect(suggestion()).toBeNull();
  const add = vi.spyOn(dictation, "addTerm");
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  for (const action of ["Escape", "Add to word list"]) {
    await correct(tick, "GitHub");
    await enter();
    expect(send).toHaveBeenLastCalledWith("a", "GitHub", "steer");
    expect(suggestion()).toBeNull();
    await correct(tick, "GitHub");
    await act(async () => {
      fireEvent.keyDown(field(), { key: "Enter", altKey: true });
    });
    expect(send).toHaveBeenLastCalledWith("a", "GitHub", "queue");
    expect(suggestion()?.textContent).toContain("Add GitHub to the word list?");
    if (action === "Escape") fireEvent.keyDown(button("Dismiss suggestion"), { key: "Escape" });
    else await click(action);
    expect(suggestion()).toBeNull();
  }
  expect(add).toHaveBeenCalledExactlyOnceWith({ project: null, term: "GitHub", heardAs: [] });
});

test("only ordinary sends and an accepted write carry a private correction", async () => {
  const marker = "PrivateMarker346";
  const original = "PrivateMaker346";
  const { dictation, tick, send } = await setup([original + " and " + original]);
  const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
    vi.spyOn(console, name),
  );
  const writes = vi.spyOn(Storage.prototype, "setItem");
  const calls = (
    [
      "wordList",
      "addTerm",
      "updateTerm",
      "removeTerm",
      "audio",
      "begin",
      "finish",
      "cancel",
      "configure",
    ] as const
  ).map((name) => vi.spyOn(dictation, name));
  const add = vi.spyOn(dictation, "addHeardAs");
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (const action of ["dismiss", "expire", "accept"]) {
      await correct(tick, marker + " and " + marker);
      await enter();
      expect(suggestion()?.textContent).toContain(marker);
      expect(add).not.toHaveBeenCalled();
      if (action === "dismiss") await click("Dismiss suggestion");
      if (action === "expire")
        act(() => {
          vi.advanceTimersByTime(86400000);
        });
      if (action === "accept") await click("Add to word list");
      expect(suggestion()).toBeNull();
    }
    expect(add).toHaveBeenCalledExactlyOnceWith({ project: null, term: marker, heardAs: original });
    expect(send).toHaveBeenCalledTimes(3);
    const other = JSON.stringify([
      localStorage,
      sessionStorage,
      writes.mock.calls.filter(([key]) => !/^whaleshark\.(draft|unsent)\./.test(key)),
      ...[...logs, ...calls].map((spy) => spy.mock.calls),
    ]);
    for (const text of [marker, original]) expect(other).not.toContain(text);
  } finally {
    for (const spy of [...logs, writes]) spy.mockRestore();
  }
});

const away = () => screen.queryByRole("region", { name: "Dictation in another place" });
const inAway = (name: string) => within(away()!).getByRole<HTMLButtonElement>("button", { name });
const newestBar = (root: ParentNode = document) =>
  Number.parseFloat(
    root.querySelector<HTMLElement>("[data-sound-bars] [style]:last-child")!.style.height,
  );
const show = (view: Parameters<typeof showView>[0]) => act(async () => showView(view));
const goTo = (id: string) => show({ kind: "session", id });

describe("what the message box shows while it listens", () => {
  const speech = () => voice(200, 6000);
  const bars = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-sound-bars] [style]"), (each) =>
      Number.parseFloat(each.style.height),
    );
  const said = () => screen.queryAllByText(/^(No sound|Nothing heard)/).map((e) => e.textContent);

  test("the newest sound comes in at the end and moves along, low when quiet and high when spoken", async () => {
    const { chunk } = await setup();
    await click("Dictate");
    act(() => chunk(speech()));
    const [first, second] = bars().slice(-2);
    expect(Math.min(first!, second!)).toBeGreaterThan(60);
    act(() => chunk(hush(200)));
    expect(bars().slice(-4, -2)).toEqual([first, second]);
    expect(Math.max(...bars().slice(-2))).toBeLessThan(15);
  });

  test("with reduced motion nothing slides and every bar follows the sound", async () => {
    const slide = vi.fn();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener() {},
      removeEventListener() {},
    }));
    HTMLElement.prototype.animate = slide;
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    });
    const { chunk } = await setup();
    await click("Dictate");
    act(() => chunk(speech()));
    expect(slide).not.toHaveBeenCalled();
    expect(Math.min(...bars().slice(-9))).toBeGreaterThan(30);
  });

  test("a hidden window draws nothing", async () => {
    const { chunk } = await setup();
    await click("Dictate");
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    act(() => chunk(speech()));
    expect(Math.max(0, ...bars())).toBe(0);
    hidden.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    act(() => chunk(speech()));
    expect(newestBar()).toBeGreaterThan(60);
  });

  test("a level renders nothing again", async () => {
    const { chunk } = await setup();
    await click("Dictate");
    act(() => chunk(speech()));
    const changed = vi.fn();
    const observer = new MutationObserver(changed);
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    act(() => chunk(speech()));
    await act(async () => {});
    expect(changed).not.toHaveBeenCalled();
    observer.disconnect();
  });

  test("silence is said after some seconds, a muted microphone in other words, and speech takes the line away", async () => {
    const { chunk } = await setup();
    vi.useFakeTimers();
    await click("Dictate");
    act(() => chunk(speech()));
    act(() => void vi.advanceTimersByTime(4900));
    expect(said()).toEqual([]);
    act(() => chunk(hush(200)));
    act(() => void vi.advanceTimersByTime(200));
    expect(said()).toContain("Nothing heard. Check the microphone.");
    expect(announced()).toContain("Nothing heard");
    act(() => chunk(new Int16Array(3200)));
    expect(said()).toContain("No sound from the microphone. Is it muted?");
    act(() => chunk(speech()));
    expect(said()).toEqual([]);
  });

  test("a microphone that sends nothing at all is said too", async () => {
    await setup();
    vi.useFakeTimers();
    await click("Dictate");
    act(() => void vi.advanceTimersByTime(5000));
    expect(said()).toContain("No sound from the microphone. Is it muted?");
    await click("Cancel dictation");
    expect(said()).toEqual([]);
  });

  test("stopping takes the bars down for a working sign, and the focus stays on the microphone", async () => {
    const { chunk, tick } = await setup();
    await click("Dictate");
    act(() => chunk(speech()));
    button("Stop dictation").focus();
    await click("Stop dictation");
    expect(document.querySelector("[data-finishing]")).not.toBeNull();
    expect(Math.max(...bars())).toBe(0);
    expect(screen.queryByRole("timer")).toBeNull();
    expect(document.activeElement).toBe(button("Dictate"));
    expect(button("Cancel dictation")).toBeTruthy();
    await tick(2);
    expect(document.querySelector("[data-finishing]")).toBeNull();
    quiet();
  });

  test("tentative words stay outside the text and leave the selection alone", async () => {
    const { dictation } = await setup([]);
    act(() => dictation.update({ model: "parakeet-unified-en" }));
    change("Fix the old test.");
    field().setSelectionRange(8, 11);
    await click("Dictate");
    act(() =>
      dictation.emit({
        name: "dictation.preview",
        data: { dictation: "sample-1", piece: 0, committed: "sign-", tentative: "out" },
      }),
    );
    expect(field().value).toBe("Fix the old test.");
    expect(live()?.textContent).toBe("sign-out");
    expect([field().selectionStart, field().selectionEnd]).toEqual([8, 11]);
    await click("Cancel dictation");
    expect(live()).toBeNull();
    expect(field().value).toBe("Fix the old test.");
    expect([field().selectionStart, field().selectionEnd]).toEqual([8, 11]);
  });
});

describe("away from its box", () => {
  test("it goes on over the Forge, Usage, settings, another session and a new one, and says where it writes and how loud it is", async () => {
    const { source, tick, chunk, finish, release, send } = await setup(["One", "two", "three"]);
    act(() => source.put({ sessions: [session("a", { title: "Fix the login" })] }));
    change("Start.");
    field().setSelectionRange(6, 6);
    await click("Dictate");
    expect(away()).toBeNull();
    await show({ kind: "usage" });
    expect(away()?.textContent).toContain("Listening");
    expect(away()?.textContent).toContain("Fix the login");
    act(() => chunk(new Int16Array(3200).fill(16384)));
    expect(newestBar(away()!)).toBe(100);
    await tick();
    await show({ kind: "new" });
    await tick();
    await goTo("b");
    expect(field().value).toBe("");
    expect(finish).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    act(() => source.put({ sessions: [session("a", { title: "Repair the login" })] }));
    expect(away()?.textContent).toContain("Repair the login");
    act(() => openSettings("general"));
    const settings = await screen.findByRole("group", { name: "General" });
    expect(away()?.textContent).toContain("Listening");
    fireEvent.keyDown(settings, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("group", { name: "General" })).toBeNull());
    expect(away()?.textContent).toContain("Listening");
    await act(async () => fireEvent.click(inAway("Go back")));
    expect(away()).toBeNull();
    expect(field().value).toBe("Start. One two");
    expect(document.activeElement).toBe(field());
    hearing();
    await click("Stop dictation");
    await tick(2);
    expect(field().value).toBe("Start. One two three");
    expect(send).not.toHaveBeenCalled();
  });

  test("after coming back the next words go where the caret was", async () => {
    const { tick } = await setup(["Hello"]);
    change("Start.");
    field().setSelectionRange(6, 6);
    await click("Dictate");
    await show({ kind: "usage" });
    await act(async () => fireEvent.click(inAway("Go back")));
    await tick();
    expect(field().value).toBe("Start. Hello");
  });

  test("after coming back the next words follow what was typed, or replace what was selected", async () => {
    const { tick } = await setup(["Hello", "world", "again"]);
    change("Start.");
    field().setSelectionRange(6, 6);
    await click("Dictate");
    await tick();
    change("Start. Hello, dear");
    field().setSelectionRange(18, 18);
    await show({ kind: "usage" });
    await act(async () => fireEvent.click(inAway("Go back")));
    await tick();
    expect(field().value).toBe("Start. Hello, dear world");
    field().setSelectionRange(7, 12);
    await goTo("b");
    await goTo("a");
    expect([field().selectionStart, field().selectionEnd]).toEqual([7, 12]);
    await tick();
    expect(field().value).toBe("Start. again, dear world");
  });

  test("over the settings of its own session the bar shows, and going back closes them", async () => {
    await setup();
    await click("Dictate");
    act(() => openSettings("general"));
    await screen.findByRole("group", { name: "General" });
    await act(async () => fireEvent.click(inAway("Go back")));
    await waitFor(() => expect(screen.queryByRole("group", { name: "General" })).toBeNull());
    expect(away()).toBeNull();
    expect(document.activeElement).toBe(field());
    hearing();
  });

  test("the bar shows over the list of settings pages too, when the narrow picker is open", async () => {
    await setup();
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    await click("Dictate");
    act(() => openSettings("general"));
    await screen.findByRole("group", { name: "General" });
    await click("All settings");
    await screen.findByRole("navigation", { name: "Settings pages" });
    expect(away()?.textContent).toContain("Listening");
    width.mockRestore();
  });

  test("Stop there puts the text in its box and sends nothing, but a send asked for before goes out", async () => {
    const { tick, send } = await setup();
    await click("Dictate");
    await tick();
    await show({ kind: "usage" });
    await act(async () => fireEvent.click(inAway("Stop")));
    expect(away()?.textContent).toContain("Writing the last words");
    expect(within(away()!).queryByRole("button", { name: "Stop" })).toBeNull();
    await tick();
    expect(away()).toBeNull();
    expect(send).not.toHaveBeenCalled();
    await act(async () => goBack());
    expect(field().value).toBe("Hello world");
    change("");
    await click("Dictate");
    await tick();
    await enter();
    await show({ kind: "usage" });
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello world", "start");
  });

  test("the shortcut stops it from a page without a box, and a key held down ends it wherever it is let go", async () => {
    const { tick, finish } = await setup();
    writeSavedSetting("dictation.shortcut", "toggle");
    await press();
    await show({ kind: "usage" });
    await press();
    expect(finish).toHaveBeenCalledOnce();
    await tick(2);
    writeSavedSetting("dictation.shortcut", "hold");
    await goTo("a");
    await press();
    await show({ kind: "usage" });
    expect(away()?.textContent).toContain("Listening");
    await act(async () => {
      fireEvent.keyUp(window, { key: "d" });
    });
    expect(finish).toHaveBeenCalledTimes(2);
  });

  test("one started elsewhere ends the first, hears at once and begins when the first has its text", async () => {
    const { dictation, tick, start, finish, chunk } = await setup();
    const begin = vi.spyOn(dictation, "begin");
    const audio = vi.spyOn(dictation, "audio");
    await click("Dictate");
    await tick();
    await goTo("b");
    await click("Dictate");
    expect(finish).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenCalledOnce();
    act(() => chunk());
    expect(audio).not.toHaveBeenCalled();
    await tick();
    expect(begin).toHaveBeenCalledTimes(2);
    expect(audio).toHaveBeenCalledOnce();
    expect(field().value).toBe("");
    await tick();
    await click("Stop dictation");
    await tick();
    expect(field().value).toBe("Hello world");
    await goTo("a");
    expect(field().value).toBe("Hello world");
  });

  test("an archived session keeps the words said, and does not send them", async () => {
    const { source, tick, finish, cancel, send } = await setup();
    await click("Dictate");
    await tick();
    await enter();
    await show({ kind: "usage" });
    act(() => source.put({ sessions: [session("a", { archivedAt: 5 })] }));
    expect(cancel).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledOnce();
    await tick(2);
    expect(send).not.toHaveBeenCalled();
    await goTo("a");
    expect(field().value).toBe("Hello world");
  });

  test("when its session is deleted the words can still be copied", async () => {
    const { source, tick, user } = await setup();
    await click("Dictate");
    await tick();
    await show({ kind: "usage" });
    await act(async () => void source.removeProject("p1"));
    await tick();
    expect(away()?.textContent).toContain("The session is gone. Its message was not sent.");
    expect(within(away()!).queryByRole("button", { name: "Go back" })).toBeNull();
    await user.click(inAway("Copy text"));
    expect(await navigator.clipboard.readText()).toBe("Hello world");
    await act(async () => fireEvent.click(inAway("Dismiss")));
    expect(away()).toBeNull();
  });

  test("a lost connection keeps the text and the live text, and says so until it is seen", async () => {
    const { dictation, tick, release } = await setup(["Stable", "phrase"]);
    act(() => dictation.update({ model: "parakeet-unified-en" }));
    await click("Dictate");
    await tick(2);
    expect(field().value).toBe("Stable");
    act(() =>
      dictation.emit({
        name: "dictation.preview",
        data: { dictation: "sample-1", piece: 1, committed: "and then", tentative: " some" },
      }),
    );
    await show({ kind: "usage" });
    act(() => dictation.setUnavailable("not-connected"));
    expect(release).toHaveBeenCalledOnce();
    expect(away()?.textContent).toContain("Lost the connection to test machine");
    await act(async () => fireEvent.click(inAway("Go back")));
    expect(field().value).toBe("Stable and then some");
    expect(bar().textContent).toContain("Lost the connection to test machine");
    await click("Dismiss");
    await show({ kind: "usage" });
    expect(away()).toBeNull();
  });

  test("closing the window waits for the last words, and a second attempt goes through", async () => {
    const { window: desktop } = fakeDesktopWindow();
    const { tick, finish } = await setup(undefined, { window: desktop });
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await click("Dictate");
    await tick();
    await act(async () => expect(leave()).toBe(true));
    expect(finish).toHaveBeenCalledOnce();
    expect(desktop.close).not.toHaveBeenCalled();
    expect(leave()).toBe(false);
    await tick();
    await waitFor(() => expect(desktop.close).toHaveBeenCalledOnce());
    expect(field().value).toBe("Hello world");
  });

  test("a box scrolled out of view counts as away", async () => {
    let seen: (rows: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(listener: typeof seen) {
          seen = listener;
        }
        observe() {}
        disconnect() {}
      },
    );
    await setup();
    await click("Dictate");
    act(() => seen([{ isIntersecting: false }]));
    expect(away()?.textContent).toContain("Listening");
    act(() => seen([{ isIntersecting: true }]));
    expect(away()).toBeNull();
  });
});

describe("sending a recording as it is", () => {
  const chip = () => screen.getByRole("group", { name: /^Recording\.wav/ });

  async function setupRecording(
    model: string | null,
    pieces = ["Hello", "world"],
    desktop?: NonNullable<Parameters<typeof renderApp>[0]>["desktop"],
  ) {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("a", { model })],
    });
    const ticks = new Set<() => void>();
    let chunk: (samples: Int16Array) => void = () => {};
    const start = vi.fn<Microphone["start"]>(async (_device, emit) => {
      chunk = emit;
      return async () => {};
    });
    const dictation = createMockDictationSource({
      pieces,
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
      microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
    });
    const send = vi.spyOn(source, "send");
    const upload = vi.spyOn(source, "uploadRecording");
    renderApp({ source, dictation, desktop });
    await openSession("a");
    await screen.findByRole("button", { name: /^(Record|Dictate)$/ });
    const tick = async () =>
      act(async () => {
        for (const run of ticks) run();
      });
    const record = async () => {
      await click("Record");
      hearing("Recording to send as it is");
      idle();
      await act(async () => chunk(new Int16Array(16_000).fill(4000)));
      await click("Stop recording");
      await waitFor(() =>
        expect(chip().getAttribute("aria-label")).toMatch(/0:01, recording, ready$/),
      );
    };
    return {
      source,
      dictation,
      send,
      upload,
      start,
      tick,
      record,
      chunk: () => chunk(new Int16Array(16_000)),
    };
  }

  test("switching off stops raw recording without changing the recording preference", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { start, chunk, send, upload } = await setupRecording("sample-ear");
    await click("Record");
    change("Typed while recording");
    chunk();
    act(() => writeSavedSetting("dictation.enabled", false));
    expect(field().value).toBe("Typed while recording");
    expect(screen.queryByRole("button", { name: /^(Record|Dictate|Stop recording)$/ })).toBeNull();
    await press();
    expect(start).toHaveBeenCalledOnce();
    expect(upload).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    act(() => writeSavedSetting("dictation.enabled", true));
    expect(readSavedSetting("dictation.sendRecordings")).toBe(true);
    expect(button("Record").disabled).toBe(false);
  });

  test.each(["Dictate", "Try dictation"])("%s stays off until restart fails", async (action) => {
    writeSavedSetting("dictation.sendRecordings", true);
    const onBeforeRestart = vi.fn<(prepare: (starting: boolean) => Promise<boolean>) => () => void>(
      () => () => {},
    );
    const { start, upload, chunk, source } = await setupRecording("sample-ear", undefined, {
      window: { ...fakeDesktopWindow().window, onBeforeRestart },
    });
    const pending = deferred<Awaited<ReturnType<typeof source.uploadRecording>>>();
    upload.mockReturnValueOnce(pending.promise);
    await click("Record");
    await act(async () => chunk());
    const prepare = onBeforeRestart.mock.calls.at(-1)![0];
    let ready!: Promise<boolean>;
    await act(async () => {
      ready = prepare(true);
    });
    expect(upload).toHaveBeenCalledOnce();
    act(() => writeSavedSetting("dictation.sendRecordings", false));
    if (action === "Dictate") {
      await click(action);
      expect(start).toHaveBeenCalledOnce();
    }
    await act(async () => {
      pending.resolve(
        ok({
          id: "recording",
          name: "Recording.wav",
          kind: "audio",
          mediaType: "audio/wav",
          size: 32044,
          durationMs: 1000,
        }),
      );
      expect(await ready).toBe(true);
    });
    if (action === "Try dictation") {
      act(() => openSettings("dictation"));
      await screen.findByRole("button", { name: action });
    }
    await click(action);
    expect(start).toHaveBeenCalledOnce();
    await prepare(false);
    await click(action);
    expect(start).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])("a failed recording guards Restart (discard=%s)", async (discard) => {
    writeSavedSetting("dictation.sendRecordings", true);
    let prepare: ((starting: boolean) => Promise<boolean>) | undefined;
    const desktop = {
      ...fakeDesktopWindow().window,
      onBeforeRestart(listener: typeof prepare) {
        prepare = listener;
        return () => {
          prepare = undefined;
        };
      },
    };
    const { chunk, upload, start } = await setupRecording(
      "sample-ear",
      undefined,
      readDesktop({ window: desktop }),
    );
    upload.mockResolvedValueOnce(failed("Interrupted"));
    await click("Record");
    await act(async () => chunk());
    await click("Stop recording");
    vi.useFakeTimers();
    onTestFinished(restoreRealTimers);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
    expect(await prepare!(true)).toBe(discard);
    if (discard) {
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
      await click("Record");
      expect(start).toHaveBeenCalledOnce();
      await prepare!(false);
    }
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(confirm).toHaveBeenCalledOnce();
    expect(desktop.close).not.toHaveBeenCalled();
    if (discard) {
      await click("Record");
      expect(start).toHaveBeenCalledTimes(2);
      return;
    }
    await retry();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[1]![1]).toEqual(upload.mock.calls[0]![1]);
    await click("Record");
    expect(start).toHaveBeenCalledTimes(2);
  });

  test("closing asks before discarding a failed recording", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const desktop = { ...fakeDesktopWindow().window, cancelClose: vi.fn() };
    const { chunk, upload } = await setupRecording("sample-ear", undefined, { window: desktop });
    upload.mockResolvedValueOnce(failed("Interrupted"));
    await click("Record");
    await act(async () => chunk());
    await click("Stop recording");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const event = new Event("beforeunload", { cancelable: true });
    await act(async () => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(desktop.cancelClose).toHaveBeenCalledOnce();
    expect(desktop.close).not.toHaveBeenCalled();
  });

  test.each([true, false])(
    "closing waits for the recording to reach the saved draft with timeout=%s",
    async (timeout) => {
      writeSavedSetting("dictation.sendRecordings", true);
      const desktop = fakeDesktopWindow().window;
      const { source, chunk, upload } = await setupRecording("sample-ear", undefined, {
        window: desktop,
      });
      const pending = deferred<Awaited<ReturnType<typeof source.uploadRecording>>>();
      upload.mockReturnValueOnce(pending.promise);
      await click("Record");
      await act(async () => chunk());
      vi.useFakeTimers();
      onTestFinished(restoreRealTimers);
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await act(async () => {
        window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(upload).toHaveBeenCalledOnce();
      expect(desktop.close).not.toHaveBeenCalled();
      if (timeout) {
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(confirm).toHaveBeenCalledOnce();
        expect(desktop.close).not.toHaveBeenCalled();
      }
      await act(async () => {
        pending.resolve(
          ok({
            id: "recording",
            name: "Recording.wav",
            kind: "audio",
            mediaType: "audio/wav",
            size: 32044,
            durationMs: 1000,
          }),
        );
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(desktop.close).toHaveBeenCalledTimes(timeout ? 0 : 1);
      expect(new Draft({ session: "a", machine: "local" }).read().chips[0]?.state).toBe("ready");
    },
  );

  function fillAttachments(count = 100, size = 1) {
    const chips = uploaded(
      Array.from({ length: count }, (_, i) => ({
        id: String(i),
        name: `note${i}.txt`,
        kind: "file",
        mediaType: null,
        size,
      })),
    );
    act(() => draftFor("a", "local").update({ chips }));
  }

  test("a full message refuses recording before opening the microphone", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { start } = await setupRecording("sample-ear");
    fillAttachments();
    await click("Record");
    expect(start).not.toHaveBeenCalled();
    expect(bar().textContent).toContain("A message takes at most 100 attachments.");
  });

  test("a message with only 45 bytes free refuses recording before opening the microphone", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { start } = await setupRecording("sample-ear");
    fillAttachments(5, (maxMessageAttachmentBytes - 45) / 5);
    await click("Record");
    expect(start).not.toHaveBeenCalled();
    expect(bar().textContent).toContain("The limit for a message is 100 MiB.");
  });

  const retry = () =>
    act(async () => {
      fireEvent.click(within(chip()).getByRole("button", { name: "Try again" }));
    });

  async function recoverWhileUploading() {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, chunk, upload, tick } = await setupRecording("sample-ear", ["Hello"]);
    const pending = deferred<Awaited<ReturnType<typeof source.uploadRecording>>>();
    upload.mockResolvedValueOnce(failed("Interrupted")).mockReturnValueOnce(pending.promise);
    await click("Record");
    await act(async () => chunk());
    await click("Stop recording");
    expect(chip().getAttribute("aria-label")).toMatch(/recording, failed$/);
    await retry();
    expect(chip().getAttribute("aria-label")).toMatch(/recording, uploading$/);
    return { source, tick, pending };
  }

  test("a recovered recording stays playable if the connection drops during upload", async () => {
    const { source } = await recoverWhileUploading();
    act(() => draftFor("a", "local").dropUploads());
    expect(chip().getAttribute("aria-label")).toMatch(/recording, failed$/);
    expect(button("Play the recording, 0:01").hasAttribute("data-disabled")).toBe(false);
    await retry();
    expect(source.uploadRecording).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/));
  });

  test("Undo restores a retryable recording when conversion finishes before upload", async () => {
    const { source, tick, pending } = await recoverWhileUploading();
    await act(async () => {
      await source.setModel("a", null, null);
    });
    await click("Turn into text");
    await waitFor(() => writing());
    await tick();
    expect(field().value).toBe("Hello");
    fireEvent.keyDown(field(), { key: "z", metaKey: true });
    await act(async () => pending.resolve(failed("Interrupted")));
    expect(field().value).toBe("");
    expect(chip().getAttribute("aria-label")).toMatch(/recording, failed$/);
    await retry();
    await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/));
  });

  test("a recovered recording that finishes uploading during conversion is replaced by its words", async () => {
    const { source, tick, pending } = await recoverWhileUploading();
    await act(async () => {
      await source.setModel("a", null, null);
    });
    await click("Turn into text");
    await act(async () =>
      pending.resolve(
        ok({
          id: "recording",
          name: "Recording.wav",
          kind: "audio",
          mediaType: "audio/wav",
          size: 32_044,
          durationMs: 1000,
        }),
      ),
    );
    expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/);
    await waitFor(() => writing());
    await tick();
    expect(field().value).toBe("Hello");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
  });

  test("an expired recording can be uploaded again after Send", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { send, upload, record } = await setupRecording("sample-ear");
    await record();
    send.mockResolvedValueOnce(failed(expiredAttachmentText, "not_found"));
    await click("Send");
    expect(chip().getAttribute("aria-label")).toMatch(/recording, failed$/);
    await retry();
    expect(upload.mock.calls[1]?.[1]).toBe(upload.mock.calls[0]?.[1]);
  });

  test("Try again checks the limit and uploads only after room is made", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { chunk, upload } = await setupRecording("sample-ear");
    await click("Record");
    fillAttachments();
    await act(async () => chunk());
    await click("Stop recording");
    expect(upload).not.toHaveBeenCalled();
    expect(button("Play the recording, 0:01").disabled).toBe(false);
    await click("Dismiss");
    await retry();
    expect(upload).not.toHaveBeenCalled();
    expect(bar().textContent).toContain("A message takes at most 100 attachments.");
    expect(chip().getAttribute("aria-label")).toMatch(/recording, failed$/);
    await click("Remove note0.txt");
    expect(upload).not.toHaveBeenCalled();
    await retry();
    await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/));
  });

  test("Try again keeps the recording in place and is disabled offline", async () => {
    const { source } = await setup();
    const upload = vi.spyOn(source, "uploadRecording");
    const wav = encodeWav([new Int16Array(16_000)]);
    const clip = { id: "recording", wav, durationMs: 1000, levels: [1] };
    const file = { name: "Recording.wav", size: wav.length, kind: "audio" } as const;
    const draft = draftFor("a", "local");
    act(() => {
      source.disconnect();
      draft.update({
        chips: [
          { state: "failed", file, clip, message: "Interrupted" },
          {
            state: "failed",
            file: { name: "note.txt", size: 1, kind: "file" },
            message: "Interrupted",
          },
        ],
      });
    });
    expect(button("Try again").hasAttribute("data-disabled")).toBe(true);
    act(() => source.reconnect());
    expect(upload).not.toHaveBeenCalled();
    await retry();
    expect(upload.mock.calls[0]?.[1]).toBe(wav);
    await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/));
    expect(draft.read().chips.map((item) => item.file.name)).toEqual(["Recording.wav", "note.txt"]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("Try again uploads a kept recording after disconnect and reconnect", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { chunk, upload } = await setupRecording("sample-ear");
    const row = sshSummary("local", "Forge", undefined, { route: 1 });
    const machines = fakeMachines([row]);
    onTestFinished(createMachinesStore(machines.part).start());
    machines.set([row]);
    await click("Record");
    fillAttachments();
    await act(async () => chunk());
    await click("Stop recording");
    await show({ kind: "usage" });
    machines.set([{ ...row, active: false, route: 2 }]);
    machines.set([{ ...row, route: 2 }]);
    await goTo("a");
    await click("Remove note0.txt");
    expect(upload).not.toHaveBeenCalled();
    await retry();
    await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/));
    expect(upload).toHaveBeenCalledOnce();
  });

  test("a recording too large for the remaining space can be recovered without sending", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { chunk, upload, send } = await setupRecording("sample-ear");
    fillAttachments(5, maxMessageAttachmentBytes / 5 - 100);
    await click("Record");
    await act(async () => chunk());
    await click("Send");
    expect(bar().textContent).toContain("The limit for a message is 100 MiB.");
    expect(upload).not.toHaveBeenCalled();
    await click("Remove note0.txt");
    expect(upload).not.toHaveBeenCalled();
    await retry();
    await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/recording, ready$/));
    expect(send).not.toHaveBeenCalled();
    idle();
  });

  test("a recording goes on when another page is opened, and is attached where it was started", async () => {
    elsewhere("dictation.sendRecordings", true);
    const { upload, chunk } = await setupRecording("sample-ear");
    await click("Record");
    expect(bar().textContent).toContain("Recordings are now sent as raw audio");
    await show({ kind: "usage" });
    expect(away()?.textContent).toContain("Recording");
    await act(async () => chunk());
    expect(upload).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(inAway("Stop")));
    expect(away()).toBeNull();
    await goTo("a");
    expect(chip()).toBeTruthy();
    expect(upload).toHaveBeenCalledOnce();
  });

  test("turning dictation off while reading a saved recording withdraws the conversion", async () => {
    const { source, dictation } = await setupRecording(null);
    const pending = deferred<Outcome<Uint8Array>>();
    const read = vi.spyOn(source, "readRecording").mockReturnValue(pending.promise);
    const begin = vi.spyOn(dictation, "begin");
    const wav = encodeWav([new Int16Array(1600)]);
    act(() =>
      draftFor("a", "local").update({
        chips: uploaded([
          {
            id: "saved",
            name: "Recording.wav",
            kind: "audio",
            durationMs: 100,
            size: wav.length,
            mediaType: "audio/wav",
          },
        ]),
      }),
    );
    await click("Turn into text");
    expect(read).toHaveBeenCalledOnce();
    act(() => writeSavedSetting("dictation.enabled", false));
    expect(screen.queryByRole("button", { name: "Turn into text" })).toBeNull();
    act(() => writeSavedSetting("dictation.enabled", true));
    await act(async () => pending.resolve(ok(wav)));
    expect(begin).not.toHaveBeenCalled();
    expect(chip()).toBeTruthy();
  });

  test("a recording removed while loading never starts playing", async () => {
    const { source } = await setupRecording("sample-ear");
    const pending = deferred<Outcome<Uint8Array>>();
    const read = vi.spyOn(source, "readRecording").mockReturnValue(pending.promise);
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }),
    );
    act(() =>
      draftFor("a", "local").update({
        chips: uploaded([
          {
            id: "one",
            name: "Recording.wav",
            kind: "audio",
            durationMs: 1000,
            size: 10,
            mediaType: "audio/wav",
          },
        ]),
      }),
    );
    await click("Play the recording, 0:01");
    expect(read).toHaveBeenCalledOnce();
    await click("Remove Recording.wav");
    await act(async () => pending.resolve(ok(new Uint8Array(10))));
    expect(play).not.toHaveBeenCalled();
  });

  test("removing the first recording releases its player before playing the second", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { record, chunk } = await setupRecording("sample-ear");
    await record();
    await click("Record");
    await act(async () => chunk());
    await click("Stop recording");
    const create = vi.fn(() => "blob:x");
    const revoke = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    await act(async () =>
      fireEvent.click(screen.getAllByRole("button", { name: "Play the recording, 0:01" })[0]!),
    );
    const audio = play.mock.instances[0];
    if (!(audio instanceof HTMLMediaElement)) throw new Error("Missing player");
    fireEvent.ended(audio);
    await act(async () =>
      fireEvent.click(screen.getAllByRole("button", { name: "Remove Recording.wav" })[0]!),
    );
    await click("Play the recording, 0:01");
    expect(create).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledOnce();
    await click("Remove Recording.wav");
  });

  test("with the setting on and a model that hears, stopping attaches the recording, which can be removed, goes only with Send and plays from the conversation", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { send, upload, start, record } = await setupRecording("sample-ear");
    await record();
    expect(start).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]![0]).toBe("Recording.wav");
    expect(within(chip()).getByRole("button", { name: "Play the recording, 0:01" })).toBeTruthy();
    expect(chip().querySelector("[data-levels]")).not.toBeNull();
    expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull();
    await click("Remove Recording.wav");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
    expect(send).not.toHaveBeenCalled();

    await record();
    change("Listen to this");
    await enter();
    expect(send).toHaveBeenCalledWith("a", "Listen to this", "start", [expect.any(String)]);

    const play = vi.fn(async () => {});
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL() {} }),
    );
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
    const sent = await waitFor(() => {
      const articles = screen.getAllByRole("article", { name: "You" });
      return within(articles.at(-1)!).getByRole("group", { name: /^Recording\.wav, 0:01/ });
    });
    await act(async () => {
      fireEvent.click(within(sent).getByRole("button", { name: "Play the recording, 0:01" }));
    });
    expect(play).toHaveBeenCalledOnce();
    expect(within(sent).getByRole("button", { name: "Pause the recording, 0:01" })).toBeTruthy();
  });

  test("Send ends the recording, waits for the upload and sends it; Cancel meanwhile takes it back", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, send, upload, chunk } = await setupRecording("sample-ear");
    const never = deferred<Awaited<ReturnType<typeof source.uploadRecording>>>();
    upload.mockReturnValueOnce(never.promise);
    await click("Record");
    await act(async () => chunk());
    await click("Send");
    button("Sending the recording…");
    expect(field().readOnly).toBe(true);
    await click("Cancel recording");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
    button("Voice conversation");

    await click("Record");
    await act(async () => chunk());
    expect(send).not.toHaveBeenCalled();
    await click("Send");
    await waitFor(() =>
      expect(send).toHaveBeenCalledExactlyOnceWith("a", "", "start", [expect.any(String)]),
    );
    expect(field().readOnly).toBe(false);
  });

  test("a recording that is not uploaded, or that has no sound, is not sent and says so", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { send, upload, chunk } = await setupRecording("sample-ear");
    await click("Record");
    await click("Send");
    expect(bar().textContent).toContain("Nothing was recorded, so nothing was sent.");
    upload.mockResolvedValueOnce(failed("No space left"));
    await click("Record");
    await act(async () => chunk());
    await click("Send");
    expect(bar().textContent).toContain("The recording was not uploaded, so nothing was sent.");
    expect(chip().getAttribute("aria-label")).toMatch(/failed$/);
    expect(send).not.toHaveBeenCalled();
  });

  test("with the setting off, or a model that cannot hear, the microphone dictates as before", async () => {
    const { source, upload } = await setupRecording("sample-ear");
    await click("Dictate");
    hearing();
    await click("Cancel dictation");
    act(() => writeSavedSetting("dictation.sendRecordings", true));
    await act(async () => {
      await source.setModel("a", null, null);
    });
    await click("Dictate");
    hearing();
    expect(upload).not.toHaveBeenCalled();
  });

  test("retrying an interrupted conversion adds each piece only once", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, dictation, tick, record } = await setupRecording("sample-ear");
    await record();
    await act(async () => {
      await source.setModel("a", null, null);
      dictation.update({ model: "parakeet-unified-en" });
    });
    change("Note");
    await click("Turn into text");
    await tick();
    await tick();
    await tick();
    expect(draftFor("a", "local").read().text).toBe("Note");
    act(() =>
      dictation.emit({
        name: "dictation.ended",
        data: { dictation: "sample-1", reason: "failed", message: "Connection lost" },
      }),
    );
    expect(chip()).toBeTruthy();
    expect(field().value).toBe("Note");
    await click("Turn into text");
    await tick();
    await tick();
    await waitFor(() => writing());
    await tick();
    expect(field().value).toBe("Note Hello world");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
  });

  test("an empty first piece still lets later words replace the recording", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, tick, record } = await setupRecording("sample-ear", [" ", "words"]);
    await record();
    await act(async () => {
      await source.setModel("a", null, null);
    });
    await click("Turn into text");
    await tick();
    await waitFor(() => writing());
    await tick();
    expect(field().value).toBe("words");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
  });

  test("an empty transcription keeps the recording and explains why", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, tick, record } = await setupRecording("sample-ear", []);
    await record();
    await act(async () => {
      await source.setModel("a", null, null);
    });
    change("Note");
    await click("Turn into text");
    await waitFor(() => writing());
    await tick();
    expect(field().value).toBe("Note");
    expect(chip()).toBeTruthy();
    expect(bar().textContent).toContain("No speech was recognised.");
  });

  test("stopping conversion early sends the whole recording in valid chunks", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, dictation, tick, chunk } = await setupRecording("sample-ear");
    const audio = vi.spyOn(dictation, "audio");
    const finish = vi.spyOn(dictation, "finish");
    await click("Record");
    await act(async () => {
      chunk();
      chunk();
      chunk();
    });
    await click("Stop recording");
    await act(async () => {
      await source.setModel("a", null, null);
    });
    await click("Turn into text");
    await waitFor(() => expect(audio.mock.calls.length).toBeGreaterThanOrEqual(10));
    await tick();
    await click("Stop dictation");
    await waitFor(() => expect(finish).toHaveBeenCalledOnce());
    let bytes = 0;
    for (const [request] of audio.mock.calls) {
      expect(dictationAudioParamsSchema.safeParse(request).success).toBe(true);
      bytes += atob(request.pcm).length;
    }
    expect(bytes).toBe(3 * 16_000 * 2);
    await tick();
    expect(field().value).toBe("Hello world");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
  });

  test("a model changed to one that cannot hear says so, holds Send, and turns the recording into text", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { source, send, tick, record } = await setupRecording("sample-ear");
    fillAttachments(1);
    await record();
    await act(async () => {
      await source.setModel("a", null, null);
    });
    const notice = await screen.findByRole("status", {
      name: (_name, element) => !!element.textContent?.includes("cannot hear"),
    });
    expect(notice.textContent).toContain("Sample large cannot hear recordings.");
    expect(button("Dictate")).toBeTruthy();
    change("Note");
    await enter();
    expect(send).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(within(notice).getByRole("button", { name: "Turn into text" }));
    });
    await waitFor(async () => {
      await tick();
      expect(field().value).toBe("Note Hello world");
      expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
    });
    expect(screen.queryByText(/cannot hear recordings/)).toBeNull();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(field().value).toBe("Note");
    expect(draftFor("a", "local").read().chips[1]?.clip).toBeDefined();
  });
});

describe("where dictation runs", () => {
  const remote = "000000000001";
  const id = remote + "/s05";

  function voice() {
    return createMockDictationSource({
      ticker: () => () => {},
      microphone: {
        start: async () => async () => {},
        inputs: async () => [],
        watchInputs: () => () => {},
      },
    });
  }

  async function start() {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    const here = voice();
    const there = voice();
    workspace.tools.get("local")!.dictation = here;
    workspace.tools.get(remote)!.dictation = there;
    const found = workspace.source.getState()!.sessions.find((item) => item.id === id)!;
    return { workspace, here, there, user, session: found };
  }

  test("without a choice, a session elsewhere is dictated on this computer with its project's terms, and Cloud waits for consent", async () => {
    const { here, there, session: elsewhere } = await start();
    await there.addTerm({ project: "whaleshark", term: "pytest", heardAs: ["pie test"] });
    const begin = vi.spyOn(here, "begin");
    const away = vi.spyOn(there, "begin");
    await openSession(id);
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledOnce());
    expect(begin.mock.calls[0]?.[1]).toEqual({
      agent: elsewhere.agent,
      engine: "local",
      terms: [{ term: "pytest", heardAs: ["pie test"] }],
    });
    expect(away).not.toHaveBeenCalled();
    hearing(/on workstation$/);
    await click("Cancel dictation");

    writeSavedSetting("dictation.with", "cloud");
    writeSavedSetting("dictation.service", "openai");
    await here.setKey({ provider: "openai", key: "dummy" });
    await openSession("local/s01");
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
    expect(begin.mock.calls[1]?.[1]).toMatchObject({ engine: "local" });
    await click("Cancel dictation");
    await here.consent({ provider: "openai", given: true });
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(3));
    expect(begin.mock.calls[2]?.[1]).toMatchObject({ engine: "openai" });
  });

  test("a dictation on this computer goes on while the connection of its session is away", async () => {
    const { workspace, here } = await start();
    const cancel = vi.spyOn(here, "cancel");
    const finish = vi.spyOn(here, "finish");
    await openSession(id);
    await click("Dictate");
    await waitFor(() => hearing());
    await show({ kind: "usage" });
    const { source } = workspace;
    const status = source.forMachine!(remote).getConnection();
    vi.spyOn(source.forMachine!(remote), "getConnection").mockReturnValue({
      ...status,
      live: false,
    } as typeof status);
    await act(async () => workspace.store.desktop.retry("local"));
    expect(away()?.textContent).toContain("Listening");
    expect(cancel).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(inAway("Stop")));
    expect(finish).toHaveBeenCalledOnce();
  });

  test("a new session's box is found again on the connection it was written for", async () => {
    const { user } = await start();
    await click("Dictate");
    await waitFor(() => hearing());
    expect(away()).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "Connection" }));
    await user.click(await screen.findByRole("option", { name: "build-linux" }));
    expect(away()?.textContent).toContain("Listening");
    expect(away()?.textContent).toContain("New session");
    await openSession(id);
    await act(async () => fireEvent.click(inAway("Go back")));
    expect(away()).toBeNull();
    hearing();
    expect(document.activeElement).toBe(field());
  });

  test("the message box offers the only ready speech computer and waits for another press", async () => {
    const { here, there } = await start();
    writeSavedSetting("dictation.computer", remote);
    act(() => there.setUnavailable("not-connected"));
    const begin = vi.spyOn(here, "begin");
    await openSession("local/s01");
    await click("Dictate");
    await click("Use workstation");
    expect(begin).not.toHaveBeenCalled();
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledOnce());
    await click("Cancel dictation");
  });

  test("reconnecting clears the warning without starting dictation", async () => {
    const { here, there } = await start();
    writeSavedSetting("dictation.computer", remote);
    act(() => there.setUnavailable("not-connected"));
    const local = vi.spyOn(here, "begin");
    const chosen = vi.spyOn(there, "begin");
    await openSession("local/s01");
    await click("Dictate");
    expect(bar().textContent).toContain("Use workstation");
    await click("Connect");
    act(() => there.setUnavailable(null));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull());
    expect(local).not.toHaveBeenCalled();
    expect(chosen).not.toHaveBeenCalled();
  });

  test("a chosen connection that is not connected is named, with a way to connect or choose another", async () => {
    const { workspace, here, there } = await start();
    writeSavedSetting("dictation.computer", remote);
    act(() => there.setUnavailable("not-connected"));
    const retry = vi.spyOn(workspace.store.desktop, "retry");
    const begin = vi.spyOn(here, "begin");
    await openSession("local/s01");
    await click("Dictate");
    expect(bar().textContent).toContain("build-linux is not connected. It runs the speech model.");
    expect(begin).not.toHaveBeenCalled();
    await click("Connect");
    expect(retry).toHaveBeenCalledExactlyOnceWith(remote);
    await click("Choose another");
    expect(await screen.findByRole("group", { name: "Dictation" })).toBeTruthy();
  });
});

describe("the browser microphone", () => {
  function stubAudio({ addModule = async () => {}, resume = async () => {}, drain = () => {} }) {
    const close = vi.fn(async () => {});
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor(options?: AudioContextOptions) {
          if (options && options.sampleRate !== 16000) throw new Error("Unexpected rate");
        }
        close = close;
        audioWorklet = { addModule };
        resume = resume;
        createMediaStreamSource = () => ({ connect: vi.fn() });
      },
    );
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        port = {
          onmessage: vi.fn(),
          close: vi.fn(),
          postMessage: () => drain.call(this),
        };
      },
    );
    return close;
  }

  test("a saved microphone id is opaque and at most 512 characters", () => {
    for (const length of [512, 513]) {
      const saved = "a".repeat(length);
      writeSavedSetting("dictation.microphone", "");
      writeSavedSetting("dictation.microphone", saved);
      expect(readSavedSetting("dictation.microphone")).toBe(length === 512 ? saved : "");
    }
  });

  function stubDevices(enumerateDevices: () => Promise<{ kind: string; deviceId: string }[]>) {
    const opened = vi.fn(async (_constraints: { audio: { deviceId?: { exact: string } } }) => ({
      active: true,
      getTracks: () => [{ stop: () => {} }],
    }));
    const ask = vi.fn(enumerateDevices);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: opened, enumerateDevices: ask } });
    stubAudio({});
    const start = async (devices: string[], signal = new AbortController().signal) => {
      await browserMicrophone.start(devices, vi.fn(), vi.fn(), signal);
      return opened.mock.calls.at(-1)?.[0].audio.deviceId?.exact;
    };
    return { ask, opened, start };
  }

  test("the recorder opens the first microphone that is connected, or else the first", async () => {
    let present = ["desk", "headset"];
    const { start } = stubDevices(async () => [
      { kind: "audiooutput", deviceId: "speaker" },
      ...present.map((deviceId) => ({ kind: "audioinput", deviceId })),
    ]);
    expect(await start(["headset", "desk"])).toBe("headset");
    present = ["desk"];
    expect(await start(["headset", "desk"])).toBe("desk");
    expect(await start(["speaker", "desk"])).toBe("desk");
    present = [];
    expect(await start(["headset", "desk"])).toBe("headset");
  });

  test("the recorder opens the first microphone when it cannot ask, and asks nothing for one or none", async () => {
    const { ask, start } = stubDevices(() => Promise.reject(new Error("refused")));
    expect(await start(["headset"])).toBe("headset");
    expect(await start([])).toBeUndefined();
    expect(ask).not.toHaveBeenCalled();
    expect(await start(["headset", "desk"])).toBe("headset");
    expect(ask).toHaveBeenCalledOnce();
  });

  test("the recorder opens the system's default when the microphone is gone, and nothing once it is aborted", async () => {
    const { opened, start } = stubDevices(async () => []);
    const gone = Object.assign(new Error("Gone"), { name: "OverconstrainedError" });
    opened.mockRejectedValueOnce(gone);
    expect(await start(["headset", "desk"])).toBeUndefined();
    expect(opened.mock.calls.map(([{ audio }]) => audio.deviceId)).toEqual([
      { exact: "headset" },
      undefined,
    ]);
    const controller = new AbortController();
    opened.mockImplementationOnce(async () => {
      controller.abort();
      throw gone;
    });
    await expect(start(["headset"], controller.signal)).rejects.toThrow();
    expect(opened).toHaveBeenCalledTimes(3);
    opened.mockRejectedValueOnce(new DOMException("No", "NotAllowedError"));
    await expect(start(["headset"])).rejects.toThrow("No");
    expect(opened).toHaveBeenCalledTimes(4);
  });

  test("the recorder opens nothing when it is aborted while it asks", async () => {
    const reply = deferred<{ kind: string; deviceId: string }[]>();
    const { opened, start } = stubDevices(() => reply.promise);
    const controller = new AbortController();
    const starting = start(["headset", "desk"], controller.signal);
    controller.abort();
    reply.resolve([{ kind: "audioinput", deviceId: "desk" }]);
    await expect(starting).rejects.toThrow();
    expect(opened).not.toHaveBeenCalled();
  });

  test("an unplugged microphone ends the dictation with its words, and the next one uses the next microphone", async () => {
    const { start, tick, unplug } = await setup(["Hello"]);
    addMicrophone({ id: "headset", name: "Headset" });
    addMicrophone({ id: "desk", name: "Desk microphone" });
    const usedBy = (call: number, connected: string[]) =>
      usedMicrophone(start.mock.calls[call]![0], connected);
    await click("Dictate");
    await tick();
    await unplug();
    await tick();
    expect(field().value).toBe("Hello");
    expect(bar().textContent).toContain("The microphone stopped.");
    expect(start).toHaveBeenCalledOnce();
    expect(usedBy(0, ["desk", "headset"])).toBe("headset");
    await click("Dictate");
    expect(start).toHaveBeenCalledTimes(2);
    expect(usedBy(1, ["desk"])).toBe("desk");
  });

  test.each([
    [true, false],
    [false, true],
  ])(
    "the recorder releases the track and context, worklet failure %s, echo cancelled %s",
    async (fail, cancelEcho) => {
      const stop = vi.fn();
      const getUserMedia = vi.fn(async () => ({ active: true, getTracks: () => [{ stop }] }));
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
      const close = stubAudio({
        addModule: async () => {
          if (fail) throw new Error("load");
        },
        drain(this: { port: { onmessage: (event: { data: null }) => void } }) {
          this.port.onmessage({ data: null });
        },
      });
      const recording = browserMicrophone.start(
        ["usb"],
        vi.fn(),
        vi.fn(),
        new AbortController().signal,
        cancelEcho,
      );
      if (fail) await expect(recording).rejects.toThrow("load");
      else await (await recording)();
      expect(getUserMedia).toHaveBeenCalledWith({
        audio: {
          channelCount: 1,
          echoCancellation: cancelEcho,
          noiseSuppression: cancelEcho,
          autoGainControl: false,
          deviceId: { exact: "usb" },
        },
      });
      expect(stop).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    },
  );

  test("only named audio inputs with device ids are offered", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: "audioinput", label: "Mic", deviceId: "m" },
          { kind: "audiooutput", label: "Speaker", deviceId: "s" },
          { kind: "videoinput", label: "Camera", deviceId: "c" },
          { kind: "audioinput", label: "", deviceId: "x" },
          { kind: "audioinput", label: "No ID", deviceId: "" },
        ],
      },
    });
    expect(await browserMicrophone.inputs()).toEqual([{ value: "m", label: "Mic" }]);
  });

  test.each(["addModule", "drain"])(
    "abort closes the context even if %s never settles",
    async (stall) => {
      const stop = vi.fn();
      const stalled = deferred<void>();
      function step(name: string) {
        if (name !== stall) return Promise.resolve();
        stalled.resolve();
        return new Promise<void>(() => {});
      }
      vi.stubGlobal("navigator", {
        mediaDevices: { getUserMedia: async () => ({ active: true, getTracks: () => [{ stop }] }) },
      });
      const close = stubAudio({
        addModule: () => step("addModule"),
        resume: () => step("resume"),
        drain: () => void step("drain"),
      });
      const controller = new AbortController();
      const starting = browserMicrophone.start([], vi.fn(), vi.fn(), controller.signal);
      void starting.catch(() => {});
      if (stall === "drain") void (await starting)();
      await stalled.promise;
      controller.abort();
      expect(stop).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    },
  );
});

test("hold follows the new dictation key and ignores releases of the old keys", async () => {
  const { start, finish } = await setup([]);
  act(() => {
    writeSavedSetting("dictation.shortcut", "hold");
    writeSavedSetting("keyboard.shortcuts", { "session.dictate": "Alt+J" });
  });
  await act(async () => {
    fireEvent.keyDown(window, { key: "j", altKey: true });
  });
  expect(start).toHaveBeenCalledOnce();
  fireEvent.keyUp(window, { key: "Control" });
  fireEvent.keyUp(window, { key: "d" });
  expect(finish).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.keyUp(window, { key: "Alt" });
  });
  expect(finish).toHaveBeenCalledOnce();
});

test("the row takes no drop while dictation listens or writes the last words", async () => {
  const { source, tick } = await setup([], { droppedPath: async () => "" });
  const upload = vi.spyOn(source, "upload");
  const row = document.querySelector('[data-row-id="a"]')!;
  const drag = { dataTransfer: { types: ["Files"], files: [new File(["abc"], "notes.txt")] } };
  const refused = () => {
    fireEvent.dragOver(row, drag);
    expect(row.textContent).not.toContain("Drop to attach");
    fireEvent.drop(row, drag);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByText(why)).toBeTruthy();
  };
  let why = /the box is recording\. Drop the file again/;
  await click("Dictate");
  hearing();
  refused();
  await click("Stop dictation");
  writing();
  why = /the box is still writing down what you said\. Drop the file again/;
  refused();
  await tick();
  fireEvent.dragOver(row, drag);
  expect(row.textContent).toContain("Drop to attach");
});

test("why a drop was refused while the words went out stays until the next message", async () => {
  const { user, send, tick } = await setup();
  const why = /a message is being sent\. Drop the file again/;
  await click("Dictate");
  await tick();
  await click("Send");
  fireEvent.drop(field(), {
    dataTransfer: { types: ["Files"], files: [new File(["abc"], "notes.txt")] },
  });
  expect(screen.getByText(why)).toBeTruthy();
  await tick(3);
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(screen.getByText(why)).toBeTruthy();
  await user.type(field(), "Next");
  expect(screen.queryByText(why)).toBeNull();
});

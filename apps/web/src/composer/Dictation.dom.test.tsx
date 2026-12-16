import { createWorkspace } from "../machines/workspace";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { unavailableLines } from "../dictation/display";
import { createMockDictationSource } from "../dictation/mock-source";
import { microphoneKey, type Microphone } from "../dictation/microphone";
import { chooseSpeechMachine, chooseSpeechUse } from "../dictation/place";
import { saveShortcutMode } from "../dictation/shortcut-mode";
import { createAgentSource, openSession, deferred, done, queueEntry } from "../test/agents";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { session } from "../test/sessions";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { draftFor, getDraft, setDraft } from "./drafts";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const bar = () => screen.getByRole("region", { name: "Dictation" });
const idle = () => expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull();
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
const live = () => screen.queryByRole("group", { name: "Live text" });
const announced = () =>
  Array.from(document.querySelectorAll('[aria-live="polite"]'))
    .map((node) => node.textContent)
    .join(" ");

async function setup(pieces: string[] = ["Hello", "world"]) {
  const source = createAgentSource({ sessions: [session("a"), session("b")] });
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
  const { user } = renderApp({ source, dictation });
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
    chunk: (samples = new Int16Array(3200)) => chunk(samples),
    unplug: async () => act(async () => unplug()),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each([
  ["auto", 100, "d", false],
  ["auto", 299, "Shift", false],
  ["auto", 300, "Control", true],
  ["auto", 500, "d", true],
  ["toggle", 500, "Shift", false],
  ["hold", 20, "Shift", true],
  ["hold", 10, "Control", true],
  ["hold", 10, "blur", true],
] as const)("%s for %i ms until %s", async (mode, ms, key, stops) => {
  const { start, finish, tick } = await setup([]);
  vi.useFakeTimers();
  saveShortcutMode(mode);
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
  expect(start).toHaveBeenCalledOnce();
  await tick();
  idle();
  expect(field().readOnly).toBe(false);
});

test("the palette toggles even in hold mode", async () => {
  const { user, tick } = await setup();
  saveShortcutMode("hold");
  for (const expected of ["Listening", "Transcribing…"]) {
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(within(dialog).getByText("Dictate"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bar().textContent).toContain(expected);
  }
  await tick();
  idle();
});

test("the button toggles and each pause replaces the saved selection then advances the caret", async () => {
  const { tick, release, start } = await setup(["First", ",", "second"]);
  localStorage.setItem(microphoneKey, "usb");
  change("/fix @file old.next");
  field().setSelectionRange(11, 14);
  field().scrollTop = 17;
  await click("Dictate");
  expect(start.mock.calls[0]?.[0]).toBe("usb");
  expect(button("Dictate").getAttribute("aria-pressed")).toBe("true");
  expect(field().readOnly).toBe(true);
  expect([field().selectionStart, field().selectionEnd]).toEqual([11, 14]);
  field().setSelectionRange(0, 0);
  await tick();
  expect(field().value).toBe("/fix @file First.next");
  expect(field().scrollTop).toBe(17);
  await tick();
  expect(field().value).toBe("/fix @file First,.next");
  await click("Dictate");
  expect(release).toHaveBeenCalledOnce();
  expect(field().readOnly).toBe(true);
  expect(button("Dictate").getAttribute("aria-pressed")).toBe("false");
  await tick();
  expect(field().value).toBe("/fix @file First, second.next");
  expect(field().readOnly).toBe(false);
  idle();
});

test.each([
  ["", 0, "Hello world"],
  ["onetwo", 3, "one Hello world two"],
  ["\n two", 1, "\nHello world two"],
  ["one", 3, "one Hello world"],
] as const)("insertion into %j at %i supports cancel and undo", async (text, at, expected) => {
  const { tick, cancel } = await setup();
  change(text);
  field().setSelectionRange(at, at);
  await click("Dictate");
  await tick(2);
  await click("Cancel");
  expect(cancel).toHaveBeenCalledOnce();
  expect(field().value).toBe(expected);
  fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
  expect(field().value).toBe(text);
});

test("only stable pieces are inserted and neither elapsed time nor live text is announced", async () => {
  const { tick, dictation } = await setup(["Stable phrase"]);
  vi.useFakeTimers();
  dictation.update({ model: "parakeet-unified-en", engine: { state: "starting" } });
  await click("Dictate");
  expect(announced()).toContain("Loading Parakeet Unified English…");
  act(() => dictation.update({ engine: { state: "loading" } }));
  expect(bar().textContent).toContain("Loading");
  act(() => dictation.update({ engine: { state: "ready" } }));
  act(() => {
    vi.advanceTimersByTime(4100);
  });
  expect(bar().textContent).toContain("Listening · Parakeet Unified English · test machine");
  expect(bar().textContent).toContain("0:04");
  await tick();
  expect(live()?.textContent).toContain("Stable phrase");
  expect(live()?.querySelector(".text-subtle")?.textContent).toBe("phrase");
  expect(announced()).toContain("Listening");
  expect(announced()).not.toMatch(/0:04|Stable/);
  expect(field().value).toBe("");
  await tick();
  expect(live()).toBeNull();
  expect(field().value).toBe("Stable phrase");
  await click("Stop");
  expect(announced()).toContain("Transcribing…");
  await tick();
  idle();
});

test("a non-streaming recording ignores preview events", async () => {
  const { dictation } = await setup();
  await click("Dictate");
  act(() =>
    dictation.emit({
      name: "dictation.preview",
      data: { dictation: "sample-1", piece: 0, committed: "No", tentative: "preview" },
    }),
  );
  expect(live()).toBeNull();
  escape();
  idle();
});

test.each(["missing", "removed"] as const)(
  "a %s worktree blocks a pending dictation send",
  async (state) => {
    const { source, tick, send } = await setup();
    const branch = "ws/topic";
    act(() => source.put({ sessions: [session("a", { worktree: { branch, state: "ready" } })] }));
    await click("Dictate");
    await tick();
    await enter();
    act(() => source.put({ sessions: [session("a", { worktree: { branch, state } })] }));
    await tick();
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("Hello world");
  },
);

test.each(["Send", "Enter"])("%s finishes first and sends all text once", async (key) => {
  const { send, finish, tick } = await setup();
  await click("Dictate");
  await tick();
  if (key === "Send") await click(key);
  else await enter();
  await enter();
  expect(button("Finishing dictation…").disabled).toBe(true);
  expect(finish).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello world", "start");
  expect(field().value).toBe("");
  idle();
});

test.each(["timeout", "Escape"])(
  "%s aborts a pending send and keeps inserted text",
  async (end) => {
    const { tick, send, cancel } = await setup();
    vi.useFakeTimers();
    await click("Dictate");
    await tick();
    await enter();
    act(() => {
      vi.advanceTimersByTime(69999);
    });
    expect(field().readOnly).toBe(true);
    if (end === "timeout") {
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(bar().textContent).toContain("Dictation did not finish in time.");
    } else escape();
    await tick();
    expect(cancel).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(field().value).toBe("Hello");
    expect(field().readOnly).toBe(false);
  },
);

test("silence closes the bar without sending an empty message", async () => {
  const { tick, send } = await setup([]);
  await click("Dictate");
  await enter();
  await tick();
  expect(send).not.toHaveBeenCalled();
  idle();
});

test("switching finishes into the original draft, even after returning to it", async () => {
  const { tick, finish } = await setup();
  await click("Dictate");
  await tick();
  await openSession("b");
  expect(finish).toHaveBeenCalledOnce();
  expect(field().value).toBe("");
  change("Other");
  await tick();
  expect(getDraft("a")).toBe("Hello world");
  expect(field().value).toBe("Other");
  await openSession();
  expect(field().value).toBe("Hello world");
});

test.each(["archive", "remove"])("%s cancels the recording", async (action) => {
  const { source, cancel, release } = await setup();
  await click("Dictate");
  await act(async () => {
    if (action === "archive") await source.archive("a");
    else source.remove({ sessions: ["a"] });
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

test.each([
  ["not-connected", "Dictation runs on test machine, which is not connected."],
  ["no-dictation", "test machine has no dictation. Update its server."],
  ["subscribing", unavailableLines.subscribing],
  ["unreadable", unavailableLines.unreadable],
] as const)("%s blocks the microphone and announces why", async (reason, message) => {
  const { dictation, start } = await setup();
  act(() => dictation.setUnavailable(reason));
  await click("Dictate");
  expect(start).not.toHaveBeenCalled();
  expect(bar().textContent).toContain(message);
  expect(announced()).toContain(message);
  await click("Dismiss");
  idle();
});

test("first use downloads with progress, can cancel, then waits for a fresh start", async () => {
  const { tick, start, dictation } = await setup();
  await dictation.deleteModel("cohere-2-nano");
  await press();
  expect(bar().textContent).toContain(
    "Cohere Transcribe 2 Nano is not downloaded on test machine.",
  );
  expect(button("Choose another")).toBeTruthy();
  await click("Download");
  await tick(4);
  expect(bar().textContent).toContain("Downloading Cohere Transcribe 2 Nano: 40% of 528 MB");
  await click("Cancel");
  idle();
  await click("Dictate");
  await click("Download");
  await tick(10);
  expect(announced()).toContain("Ready. Press Ctrl+Shift+D to dictate.");
  expect(start).not.toHaveBeenCalled();
  await click("Dictate");
  expect(start).toHaveBeenCalledOnce();
  escape();
});

test.each([
  ["NotFoundError", "No microphone found."],
  [
    "NotAllowedError",
    "The microphone is blocked. Allow it in the system's privacy settings and try again.",
  ],
])("%s never starts the server", async (name, message) => {
  const { dictation, start } = await setup();
  const begin = vi.spyOn(dictation, "begin");
  start.mockRejectedValueOnce(new DOMException("no", name));
  await click("Dictate");
  expect(begin).not.toHaveBeenCalled();
  expect(announced()).toContain(message);
  expect(field().readOnly).toBe(false);
});

test("a known busy machine never opens the microphone", async () => {
  const { dictation, start } = await setup();
  act(() => dictation.update({ dictating: true }));
  await click("Dictate");
  expect(start).not.toHaveBeenCalled();
  expect(announced()).toContain("Dictation is in use on test machine");
});

test("a busy reply releases the microphone and identifies the machine", async () => {
  const { dictation, release } = await setup();
  vi.spyOn(dictation, "begin").mockResolvedValueOnce(failed("busy", "dictation_busy"));
  await click("Dictate");
  expect(bar().textContent).toContain("Dictation is in use on test machine");
  expect(release).toHaveBeenCalledOnce();
});

test("model_missing drops held audio and goes back to downloading", async () => {
  const { dictation, release, chunk } = await setup();
  const audio = vi.spyOn(dictation, "audio");
  vi.spyOn(dictation, "begin").mockImplementationOnce(async () => {
    chunk();
    await dictation.deleteModel("cohere-2-nano");
    return failed("gone", "model_missing");
  });
  await click("Dictate");
  expect(release).toHaveBeenCalledOnce();
  expect(audio).not.toHaveBeenCalled();
  expect(bar().textContent).toContain("is not downloaded");
  await click("Download");
  expect(bar().textContent).toContain("Downloading");
  await click("Cancel");
});

test.each(["limit", "too_slow", "failed"] as const)(
  "the %s message replaces the bar and prevents send",
  async (reason) => {
    const { dictation, tick, send } = await setup();
    await click("Dictate");
    await tick();
    await enter();
    act(() =>
      dictation.emit({
        name: "dictation.ended",
        data: { dictation: "sample-1", reason, message: "Server stopped." },
      }),
    );
    expect(announced()).toContain("Server stopped.");
    expect(field().value).toBe("Hello");
    expect(send).not.toHaveBeenCalled();
  },
);

test("disconnect keeps the draft and stops recording", async () => {
  const { dictation, tick, release } = await setup();
  await click("Dictate");
  await tick();
  act(() => dictation.setUnavailable("not-connected"));
  expect(release).toHaveBeenCalledOnce();
  expect(field().value).toBe("Hello");
  expect(announced()).toContain("Lost the connection to test machine. Dictation stopped.");
});

test("unplugging finishes with the last piece and an explanation", async () => {
  const { tick, finish, release, unplug } = await setup();
  await click("Dictate");
  await unplug();
  expect(finish).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  await tick();
  expect(field().value).toBe("Hello");
  expect(announced()).toContain("The microphone stopped.");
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

test("ten requests at most, then 480000 held samples stop the recorder", async () => {
  const { dictation, chunk, release, finish } = await setup();
  const first = deferred<Outcome<void>>();
  const waiting = deferred<Outcome<void>>();
  const audio = vi
    .spyOn(dictation, "audio")
    .mockReturnValue(waiting.promise)
    .mockReturnValueOnce(first.promise);
  await click("Dictate");
  for (let i = 0; i < 11; i++) chunk();
  expect(audio).toHaveBeenCalledTimes(10);
  await act(async () => first.resolve(done()));
  expect(audio).toHaveBeenCalledTimes(11);
  expect(audio.mock.calls[10]?.[0].seq).toBe(10);
  for (let i = 0; i < 149; i++) chunk();
  chunk(new Int16Array(3199));
  expect(release).not.toHaveBeenCalled();
  act(() => chunk(new Int16Array(1)));
  expect(release).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledOnce();
  expect(announced()).toContain("The connection is too slow for dictation");
  await act(async () => waiting.resolve(done()));
  expect(audio).toHaveBeenCalledTimes(11);
});

test("the same hold limit applies before begin and a late reply is cancelled", async () => {
  const { dictation, chunk, cancel, release } = await setup();
  const ready = deferred<Outcome<{ dictation: string; model: string; liveText: boolean }>>();
  vi.spyOn(dictation, "begin").mockReturnValueOnce(ready.promise);
  await click("Dictate");
  act(() => {
    for (let i = 0; i < 150; i++) chunk();
  });
  expect(release).toHaveBeenCalledOnce();
  expect(announced()).toContain("The connection is too slow for dictation");
  await act(async () =>
    ready.resolve(ok({ dictation: "late", model: "cohere-2-nano", liveText: false })),
  );
  expect(cancel).toHaveBeenCalledWith("late");
});

test("finish waits for the short tail and every earlier audio reply", async () => {
  const { dictation, chunk, finish, release, tick } = await setup();
  const last = deferred<Outcome<void>>();
  const audio = vi.spyOn(dictation, "audio").mockReturnValueOnce(last.promise);
  release.mockImplementationOnce(async () => {
    chunk(new Int16Array([2]));
  });
  await click("Dictate");
  chunk();
  await click("Stop");
  expect(finish).not.toHaveBeenCalled();
  expect(audio.mock.calls[1]?.[0]).toEqual({ dictation: "sample-1", seq: 1, pcm: "AgA=" });
  await act(async () => last.resolve(done()));
  expect(finish).toHaveBeenCalledOnce();
  await tick();
});

test.each(["error", "failure"])("an audio %s cancels and reports the problem", async (reason) => {
  const { dictation, chunk, cancel, release } = await setup();
  const audio = vi.spyOn(dictation, "audio");
  if (reason === "error") audio.mockResolvedValueOnce(failed("Out of order"));
  else audio.mockRejectedValueOnce(new Error("request failed"));
  await click("Dictate");
  await act(async () => chunk());
  expect(release).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  expect(announced()).toContain(
    reason === "error" ? "Out of order" : "The app could not read the server's answer",
  );
});

test("an attachment stays with the draft through dictation and send", async () => {
  const { tick, send, source } = await setup();
  vi.spyOn(source, "upload").mockResolvedValueOnce(
    ok({ id: "note", name: "note.txt", mediaType: null, size: 3, kind: "file" }),
  );
  await act(async () => {
    fireEvent.drop(field(), { dataTransfer: { files: [new File(["abc"], "note.txt")] } });
  });
  await click("Dictate");
  expect(button("Remove note.txt").disabled).toBe(true);
  await enter();
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello", "start", ["note"]);
});

test("an empty preview clears the line and a tentative word never goes in the draft", async () => {
  const { dictation, tick } = await setup();
  act(() => dictation.update({ model: "parakeet-unified-en" }));
  await click("Dictate");
  await tick();
  expect(live()).toBeTruthy();
  act(() =>
    dictation.emit({
      name: "dictation.preview",
      data: { dictation: "sample-1", piece: 0, committed: "", tentative: "" },
    }),
  );
  expect(live()).toBeNull();
  expect(field().value).toBe("");
  escape();
});

test("a stop before the microphone opens releases a late stream without beginning", async () => {
  const { dictation, start, release } = await setup();
  const pending = deferred<() => Promise<void>>();
  start.mockReturnValueOnce(pending.promise);
  const begin = vi.spyOn(dictation, "begin");
  await click("Dictate");
  await click("Stop");
  await act(async () => pending.resolve(release));
  expect(begin).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  idle();
});

test("an unsuccessful finish keeps the draft instead of sending", async () => {
  const { tick, send, finish, cancel } = await setup();
  finish.mockResolvedValueOnce(failed("Failed to finish"));
  await click("Dictate");
  await tick();
  await enter();
  expect(announced()).toContain("Failed to finish");
  expect(send).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
  expect(field().value).toBe("Hello");
});

test("a cancellation event does not hide the error on the outstanding chunk", async () => {
  const { dictation, chunk, release } = await setup();
  const pending = deferred<Outcome<void>>();
  vi.spyOn(dictation, "audio").mockReturnValueOnce(pending.promise);
  await click("Dictate");
  chunk();
  await act(async () =>
    dictation.emit({
      name: "dictation.ended",
      data: { dictation: "sample-1", reason: "cancelled", message: null },
    }),
  );
  expect(release).toHaveBeenCalledOnce();
  await act(async () => pending.resolve(failed("Out of order", "audio_out_of_order")));
  expect(announced()).toContain("Out of order");
});

test.each(["Control", "blur"])(
  "a held shortcut survives a machine rename until %s",
  async (key) => {
    const { source, release, finish, tick } = await setup([]);
    saveShortcutMode("hold");
    await press();
    const current = source.getConnection();
    if (current.source !== "server") throw new Error("Expected a server");
    vi.spyOn(source, "getConnection").mockReturnValue({ ...current, machine: "Renamed" });
    act(() => source.reconnect());
    expect(release).not.toHaveBeenCalled();
    await act(async () => {
      if (key === "Control") fireEvent.keyUp(window, { key });
      else fireEvent.blur(window);
    });
    expect(release).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
    await tick();
    idle();
  },
);

test("at ten minutes the last chunk finishes on the server and the final phrase still arrives", async () => {
  const { dictation, chunk, release, cancel, finish } = await setup([]);
  let sent = 0;
  dictation.audio = async () => (++sent <= 3000 ? done() : failed("takes no more audio"));
  await click("Dictate");
  const pcm = new Int16Array(3200);
  await act(async () => {
    for (let i = 0; i < 2999; i++) {
      chunk(pcm);
      await Promise.resolve();
    }
  });
  expect(release).not.toHaveBeenCalled();
  await act(async () => {
    chunk(pcm);
    chunk(pcm);
  });
  expect(sent).toBe(3000);
  expect(finish).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(announced()).toContain("Transcribing");
  act(() => {
    dictation.emit({
      name: "dictation.text",
      data: { dictation: "sample-1", piece: 0, text: "Last phrase" },
    });
    dictation.emit({
      name: "dictation.ended",
      data: { dictation: "sample-1", reason: "limit", message: "Ten minutes reached." },
    });
  });
  expect(field().value).toBe("Last phrase");
  expect(announced()).toContain("Ten minutes reached.");
  expect(cancel).not.toHaveBeenCalled();
});

test.each(["/fix", "@file"])(
  "Enter sends %s and the inserted text without picking a stale suggestion",
  async (prefix) => {
    const { source, send, tick } = await setup(["done"]);
    vi.spyOn(source, "listCommands").mockResolvedValue(
      ok({ known: true, commands: [{ name: "fix-all", hint: "", description: "Fix all" }] }),
    );
    vi.spyOn(source, "findFiles").mockResolvedValue(ok({ paths: ["file.txt"], complete: true }));
    field().focus();
    change(prefix);
    await screen.findByRole("option");
    await press();
    await click("Stop");
    await tick();
    await enter();
    expect(send).toHaveBeenCalledExactlyOnceWith("a", prefix + " done", "start");
  },
);

test("Send while permission is pending sends the existing text once and releases a late stream", async () => {
  const { send, start, release, dictation } = await setup();
  const permission = deferred<() => Promise<void>>();
  start.mockReturnValueOnce(permission.promise);
  const begin = vi.spyOn(dictation, "begin");
  change("Already here");
  await click("Dictate");
  await click("Send");
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Already here", "start");
  await act(async () => permission.resolve(release));
  expect(begin).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  idle();
});

test("a second Send cannot replace a pending delivery or send the message twice", async () => {
  const { send, tick, finish } = await setup(["Hello"]);
  await click("Dictate");
  await click("Send");
  await act(async () => {
    fireEvent.keyDown(field(), { key: "Enter", altKey: true });
  });
  await tick();
  expect(finish).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello", "start");
});

test.each([false, true])(
  "an earlier failed send restores text and attachments during dictation, with speech %s",
  async (speech) => {
    const { source, send, tick } = await setup();
    vi.spyOn(source, "upload").mockResolvedValueOnce(
      ok({ id: "note", name: "note.txt", mediaType: null, size: 3, kind: "file" }),
    );
    await act(async () => {
      fireEvent.drop(field(), { dataTransfer: { files: [new File(["abc"], "note.txt")] } });
    });
    const reply = deferred<Outcome<void>>();
    send.mockReturnValueOnce(reply.promise);
    change("Original");
    await enter();
    await click("Dictate");
    if (speech) await tick();
    await act(async () => reply.resolve(failed("Try again")));
    if (speech) await tick();
    escape();
    expect(button("Remove note.txt").disabled).toBe(false);
    const expected = speech ? "Original\nHello world" : "Original";
    expect(field().value).toBe(expected);
    await enter();
    expect(send).toHaveBeenLastCalledWith("a", expected, "start", ["note"]);
  },
);

test("model_missing downloads the model selected while waiting for permission", async () => {
  const { start, release, dictation, tick } = await setup();
  const permission = deferred<() => Promise<void>>();
  start.mockReturnValueOnce(permission.promise);
  const download = vi.spyOn(dictation, "download");
  await click("Dictate");
  await act(async () => {
    await dictation.configure({ model: "cohere-2" });
  });
  await act(async () => permission.resolve(release));
  expect(bar().textContent).toContain("Cohere Transcribe 2 is not downloaded");
  await click("Download");
  expect(download).toHaveBeenCalledExactlyOnceWith("cohere-2");
  await tick();
  expect(bar().textContent).toContain("Downloading Cohere Transcribe 2: 10%");
  await tick(9);
  expect(announced()).toContain("Ready.");
});

test("a failed download cancellation keeps showing progress and offers another try", async () => {
  const { dictation, tick } = await setup();
  await act(async () => {
    await dictation.configure({ model: "cohere-2" });
  });
  await click("Dictate");
  await click("Download");
  const reply = deferred<Outcome<void>>();
  vi.spyOn(dictation, "cancelDownload").mockReturnValueOnce(reply.promise);
  await click("Cancel");
  expect(bar().textContent).toContain("Downloading");
  await act(async () => reply.resolve(failed("Could not cancel")));
  await tick();
  expect(bar().textContent).toContain("10%");
  expect(bar().textContent).toContain("Could not cancel");
  expect(announced()).toContain("Could not cancel");
  await click("Cancel");
  idle();
});

test("a draft update between pieces survives the next piece and undo", async () => {
  const { tick } = await setup();
  await click("Dictate");
  await tick();
  act(() => setDraft("a", "Additional text\nHello"));
  await tick();
  escape();
  expect(field().value).toBe("Additional text\nHello world");
  fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
  expect(field().value).toBe("Additional text\nHello");
});

test("a failed message restored while Send is waiting stays in the draft for review", async () => {
  const { send, tick } = await setup();
  const reply = deferred<Outcome<void>>();
  send.mockReturnValueOnce(reply.promise);
  change("Original");
  await enter();
  await click("Dictate");
  await tick();
  await enter();
  await act(async () => reply.resolve(failed("Try again")));
  await tick();
  expect(send).toHaveBeenCalledOnce();
  expect(field().value).toBe("Original\nHello world");
  expect(announced()).toContain("Try again");
});

test.each(["Cancel", "timeout"])(
  "%s aborts a microphone waiting for the worklet to drain",
  async (end) => {
    const { start, release, cancel } = await setup();
    vi.useFakeTimers();
    release.mockReturnValueOnce(new Promise(() => {}));
    await click("Dictate");
    const signal = start.mock.calls[0]![3];
    await click("Stop");
    expect(signal.aborted).toBe(false);
    if (end === "timeout")
      act(() => {
        vi.advanceTimersByTime(70000);
      });
    else await click("Cancel");
    expect(signal.aborted).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  },
);

async function cloudSetup() {
  const context = await setup();
  const { dictation } = context;
  await act(async () => {
    await dictation.configure({ provider: "groq", model: "cohere-2", cloudFallback: true });
    await dictation.consent({ provider: "groq", given: true });
    await dictation.setKey({ provider: "groq", key: "dummy" });
  });
  chooseSpeechUse("local", { cloud: true, provider: "groq" });
  return { ...context, download: vi.spyOn(dictation, "download") };
}

test("cloud skips the local download, uses the actual provider, inserts at the caret and sends once", async () => {
  const { dictation, download, tick, send, finish, chunk } = await cloudSetup();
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
  expect(bar().textContent).toContain("Groq (cloud)");
  chunk();
  expect(audio).not.toHaveBeenCalled();
  await act(async () => wait.resolve());
  expect(audio).toHaveBeenCalledOnce();
  expect(bar().textContent).toContain("xAI (cloud)");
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
  expect(download).not.toHaveBeenCalled();
});

test.each(["cloud_consent_needed", "cloud_key_missing", "model_missing"])(
  "a cloud %s drops buffered audio and never downloads",
  async (code) => {
    const { dictation, release, chunk, download } = await cloudSetup();
    const audio = vi.spyOn(dictation, "audio");
    dictation.begin = async () => {
      chunk();
      return failed("No\u0000 access." + "🐳".repeat(301), code);
    };
    await click("Dictate");
    expect(release).toHaveBeenCalledOnce();
    expect(audio).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(announced()).toContain("No access." + "🐳".repeat(290));
    expect(announced()).not.toContain("🐳".repeat(291));
    if (code === "model_missing") {
      expect(screen.queryByRole("button", { name: "Dictation settings" })).toBeNull();
    } else {
      await click("Dictation settings");
      expect(await screen.findByRole("dialog", { name: "Dictation" })).toBeTruthy();
    }
  },
);

test("a busy cloud machine does not start capture", async () => {
  const { dictation, start, download } = await cloudSetup();
  act(() => dictation.update({ dictating: true }));
  await click("Dictate");
  expect(start).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  expect(announced()).toContain("in use on test machine");
});

test.each(["failed", "withdraw"])(
  "%s during a cloud send keeps inserted text and drops delivery",
  async (reason) => {
    const { dictation, tick, send } = await cloudSetup();
    await click("Dictate");
    await tick();
    await enter();
    if (reason === "withdraw") {
      await act(async () => {
        await dictation.consent({ provider: "groq", given: false });
      });
      idle();
    } else {
      act(() =>
        dictation.emit({
          name: "dictation.ended",
          data: { dictation: "sample-1", reason: "failed", message: "Provider refused." },
        }),
      );
      expect(announced()).toContain("Provider refused.");
    }
    await tick();
    expect(field().value).toBe("Hello");
    expect(send).not.toHaveBeenCalled();
  },
);

test("fallback lasts for the recording and the notice lasts for five seconds", async () => {
  const { dictation, tick, send } = await cloudSetup();
  await act(async () => {
    await dictation.configure({ model: "cohere-2-nano" });
  });
  vi.useFakeTimers();
  await click("Dictate");
  const text = "Using local.";
  act(() => dictation.emit({ name: "dictation.notice", data: { dictation: "sample-1", text } }));
  expect(bar().textContent).toContain("Cohere Transcribe 2 Nano");
  expect(bar().textContent).not.toContain("(cloud)");
  expect(bar().textContent).toContain(text);
  act(() => {
    vi.advanceTimersByTime(4999);
  });
  expect(announced()).toContain(text);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(bar().textContent).not.toContain(text);
  expect(bar().textContent).toContain("Cohere Transcribe 2 Nano");
  expect(dictation.state()).toMatchObject({ state: { cloud: { provider: "groq" } } });
  await tick();
  await enter();
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello world", "start");
});

test("an old notice and timer cannot affect a new recording or outlive disconnect", async () => {
  const { dictation } = await cloudSetup();
  vi.useFakeTimers();
  const notice = (id: string, text: string) =>
    act(() => dictation.emit({ name: "dictation.notice", data: { dictation: id, text } }));
  await click("Dictate");
  notice("sample-1", "First");
  expect(announced()).toContain("First");
  await click("Cancel");
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  await click("Dictate");
  expect(bar().textContent).toContain("Groq (cloud)");
  notice("sample-2", "Second");
  notice("sample-1", "Late");
  act(() => {
    vi.advanceTimersByTime(4000);
  });
  expect(announced()).toContain("Second");
  expect(announced()).not.toContain("Late");
  act(() => dictation.setUnavailable("not-connected"));
  expect(announced()).not.toContain("Second");
  expect(announced()).toContain("Lost the connection");
});

test("an older server records with the local model and sends no cloud settings", async () => {
  const { dictation, tick } = await setup();
  const configure = vi.spyOn(dictation, "configure");
  const consent = vi.spyOn(dictation, "consent");
  act(() => dictation.update({ cloud: undefined }));
  await click("Dictate");
  expect(bar().textContent).toContain("Cohere Transcribe 2 Nano");
  await tick();
  expect(field().value).toBe("Hello");
  await click("Cancel");
  expect(configure).not.toHaveBeenCalled();
  expect(consent).not.toHaveBeenCalled();
});

test.each(["shortcut", "button"])(
  "a local download does not block a cloud start by %s",
  async (how) => {
    const { dictation, start, tick } = await setup();
    const cancel = vi.spyOn(dictation, "cancelDownload");
    await act(async () => {
      await dictation.deleteModel("cohere-2-nano");
    });
    await click("Dictate");
    await click("Download");
    await tick();
    expect(bar().textContent).toContain("Downloading");
    expect(button("Dictate").disabled).toBe(true);
    await act(async () => {
      await dictation.consent({ provider: "groq", given: true });
      await dictation.setKey({ provider: "groq", key: "dummy" });
    });
    act(() => chooseSpeechUse("local", { cloud: true, provider: "groq" }));
    if (how === "shortcut") await press();
    else {
      expect(button("Dictate").disabled).toBe(false);
      await click("Dictate");
    }
    expect(start).toHaveBeenCalledOnce();
    await tick();
    expect(bar().textContent).toContain("Groq (cloud)");
    expect(field().value).toBe("Hello");
    await tick(9);
    expect(bar().textContent).toContain("Groq (cloud)");
    expect(cancel).not.toHaveBeenCalled();
    await click("Cancel");
  },
);

test.each(["cancel", "disconnect"])("the notice timeout is cleared on %s", async (end) => {
  const { dictation } = await cloudSetup();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await click("Dictate");
  const timers = vi.getTimerCount();
  act(() =>
    dictation.emit({ name: "dictation.notice", data: { dictation: "sample-1", text: "Fallback" } }),
  );
  expect(vi.getTimerCount()).toBe(timers + 1);
  if (end === "cancel") await click("Cancel");
  else act(() => dictation.setUnavailable("not-connected"));
  expect(vi.getTimerCount()).toBe(timers);
});

test.each([true, false, "failed"] as const)(
  "Windows microphone privacy result %s after failed capture",
  async (result) => {
    const { dictation, start } = await setup();
    const check = vi.fn(async () => {
      if (result === "failed") throw new Error("no answer");
      return result;
    });
    Object.assign(dictation, { microphoneDenied: check });
    await click("Dictate");
    expect(check).not.toHaveBeenCalled();
    escape();
    start.mockRejectedValueOnce(new DOMException("no", "NotFoundError"));
    await click("Dictate");
    expect(start).toHaveBeenCalledBefore(check);
    expect(check).toHaveBeenCalledExactlyOnceWith();
    expect(announced()).toContain(
      result === true
        ? "Windows blocks the microphone for desktop apps. Turn on Settings, Privacy & security, Microphone, Let desktop apps access your microphone."
        : "No microphone found.",
    );
  },
);

const suggestion = () => screen.queryByRole("region", { name: "Word list suggestion" });
const revised = (piece: number, text: string, dictation = "sample-1") => ({
  name: "dictation.revised" as const,
  data: { dictation, piece, text },
});
const cleanUp = { revised: 1, unchanged: 0, discarded: 1, skipped: 1, failure: null };

test("the current agent and project start recording, and changing agent before Send leaves a draft", async () => {
  const { source, dictation, tick, send } = await setup();
  const begin = vi.spyOn(dictation, "begin");
  act(() => source.put({ sessions: [session("a", { agent: "newagent" })] }));
  await click("Dictate");
  expect(begin).toHaveBeenCalledWith(expect.any(Function), {
    project: "p1",
    agent: "newagent",
    engine: "local",
  });
  await tick();
  act(() => source.put({ sessions: [session("a", { agent: "changed" })] }));
  await enter();
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(field().value).toBe("Hello world");
});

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
  expect(live()?.textContent).toContain("speaking");
  expect(field().value).toBe("before, second after");
  expect(field().selectionStart).toBe(14);
  expect(field().scrollTop).toBe(17);
  expect(draftFor("a", "local").read().spans).toEqual([
    { start: 6, end: 7, original: "," },
    { start: 8, end: 14, original: "second" },
  ]);
  act(() => setDraft("a", "unrelated"));
  act(() => dictation.emit(revised(1, "changed")));
  expect(field().value).toBe("unrelated");
  await click("Cancel");
  act(() => dictation.emit(revised(1, "late")));
  expect(field().value).toBe("unrelated");
});

test.each(["local", "cloud", "fallback"])(
  "an earlier %s piece can change after Send and a view change",
  async (mode) => {
    const { dictation, tick, send } = mode === "local" ? await setup() : await cloudSetup();
    await click("Dictate");
    if (mode === "fallback")
      act(() =>
        dictation.emit({
          name: "dictation.notice",
          data: { dictation: "sample-1", text: "Local" },
        }),
      );
    await tick(2);
    await enter();
    await enter();
    expect(field().readOnly).toBe(true);
    await openSession("b");
    await act(async () => {
      dictation.emit(revised(0, "Welcome"));
      dictation.emit({
        name: "dictation.ended",
        data: {
          dictation: "sample-1",
          reason: "finished",
          message: null,
          cleanUp: { ...cleanUp, failure: "Title model unavailable" },
        },
      });
    });
    expect(send).toHaveBeenCalledExactlyOnceWith("a", "Welcome world", "start");
    expect(field().value).toBe("");
    idle();
    await openSession();
    expect(bar().textContent).toContain("Title model unavailable");
    await click("Dismiss");
    idle();
  },
);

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

test("keep only the last 200 spans without limiting revision of earlier pieces", async () => {
  const { dictation, tick } = await setup(Array.from({ length: 201 }, (_, i) => "Word" + i));
  await click("Dictate");
  await tick(201);
  act(() => {
    dictation.emit(revised(0, "Earlier"));
    dictation.emit({
      name: "dictation.ended",
      data: { dictation: "sample-1", reason: "finished", message: null, cleanUp },
    });
  });
  idle();
  expect(field().value.startsWith("Earlier Word1 ")).toBe(true);
  const { spans } = draftFor("a", "local").read();
  expect(spans).toHaveLength(200);
  expect(spans[0]).toEqual({ start: 8, end: 13, original: "Word1" });
});

async function correct(tick: () => Promise<void>, fixed: string) {
  await click("Dictate");
  await act(async () => {
    fireEvent.click(within(bar()).getByRole("button", { name: "Stop" }));
  });
  await tick();
  change(fixed);
}

test("a successful retry and a second session earn one project suggestion without taking focus", async () => {
  const { dictation, tick, send } = await setup(["pie test"]);
  const add = vi.spyOn(dictation, "addHeardAs");
  await dictation.addTerm({ project: "p1", term: "pytest", heardAs: [] });
  await correct(tick, "pytest");
  send.mockResolvedValueOnce(failed("Try again"));
  await enter();
  expect(field().value).toBe("pytest");
  await enter();
  expect(suggestion()).toBeNull();
  await openSession("b");
  await correct(tick, "pytest");
  expect(suggestion()).toBeNull();
  await enter();
  expect(document.activeElement).toBe(field());
  expect(announced()).toContain(
    "You fixed ‘pie test’ to ‘pytest’ twice. Add ‘pie test’ as a ‘heard as’ spelling of ‘pytest’?",
  );
  expect(screen.getByRole("combobox", { name: "List" }).textContent).toContain("p1");
  await openSession();
  expect(suggestion()).toBeNull();
  await openSession("b");
  add.mockResolvedValueOnce(failed("Cannot save"));
  await click("Add to word list");
  expect(suggestion()?.textContent).toContain("Cannot save");
  vi.useFakeTimers();
  await click("Try again");
  expect(add).toHaveBeenLastCalledWith({ project: "p1", term: "pytest", heardAs: "pie test" });
  expect(suggestion()).toBeNull();
  act(() => {
    vi.advanceTimersByTime(3999);
  });
  expect(screen.getByText("Added to p1")).toBeDefined();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.queryByText("Added to p1")).toBeNull();
});

test("queue and steer count once each, dismissal resets the pair and case fixes add only the term", async () => {
  const { dictation, source, tick, send } = await setup(["Github"]);
  const add = vi.spyOn(dictation, "addTerm");
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  for (const action of ["Dismiss suggestion", "Escape", "Add to word list"]) {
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

test("two separated fixes earn one offer each in order, and typed text earns none", async () => {
  const { tick, dictation } = await setup(["pie test and pie test then Github and Github"]);
  const read = vi.spyOn(dictation, "wordList");
  const fixed = "pytest and pytest then GitHub and GitHub";
  change(fixed);
  await enter();
  expect(read).not.toHaveBeenCalled();
  await correct(tick, fixed);
  await enter();
  expect(suggestion()?.textContent).toContain("pie test");
  expect(suggestion()?.textContent).not.toContain("GitHub");
  await click("Dismiss suggestion");
  expect(suggestion()?.textContent).toContain("GitHub");
});

test("a failed send never attaches old spans to newer text", async () => {
  const { tick, send, dictation } = await setup(["Github and Github"]);
  const read = vi.spyOn(dictation, "wordList");
  const reply = deferred<Outcome<void>>();
  send.mockReturnValueOnce(reply.promise);
  await correct(tick, "GitHub and GitHub");
  await enter();
  change("newer");
  await act(async () => reply.resolve(failed("Oops")));
  expect(field().value).toBe("newer");
  await enter();
  expect(read).not.toHaveBeenCalled();
});

test.each(["Send now", "Remove"])("%s does not recount queued text", async (action) => {
  const { tick, source, dictation } = await setup(["Github"]);
  const read = vi.spyOn(dictation, "wordList");
  await correct(tick, "GitHub");
  await act(async () => {
    fireEvent.keyDown(field(), { key: "Enter", altKey: true });
  });
  expect(read).toHaveBeenCalledTimes(2);
  act(() => source.setQueue("a", [queueEntry("one", "follow-up", "GitHub")]));
  await screen.findByRole("list", { name: "Queued messages" });
  await click(action);
  expect(source.unqueue).toHaveBeenCalledWith("a", "one");
  expect(read).toHaveBeenCalledTimes(2);
  expect(suggestion()).toBeNull();
});

test.each([null, "p1"])("skip learning on failure to read %s", async (project) => {
  const { dictation, tick } = await setup(["Github and Github"]);
  const wordList = dictation.wordList;
  vi.spyOn(dictation, "wordList").mockImplementation((id) =>
    id === project
      ? { subscribe: () => () => {}, snapshot: () => failed("unavailable"), refresh: () => {} }
      : wordList(id),
  );
  await correct(tick, "GitHub and GitHub");
  await enter();
  expect(suggestion()).toBeNull();
});

test("removing a project leaves Personal as the only destination", async () => {
  const { dictation, source, tick } = await setup(["pie test and pie test"]);
  await dictation.addTerm({ project: "p1", term: "pytest", heardAs: [] });
  await correct(tick, "pytest and pytest");
  await enter();
  expect(screen.getByRole("combobox", { name: "List" }).textContent).toBe("p1");
  act(() => source.remove({ projects: ["p1"] }));
  expect(screen.getByRole("combobox", { name: "List" }).textContent).toBe("Personal");
  const add = vi.spyOn(dictation, "addHeardAs");
  await click("Add to word list");
  expect(add).toHaveBeenCalledExactlyOnceWith({
    project: null,
    term: "pytest",
    heardAs: "pie test",
  });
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
    vi.useFakeTimers();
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
      writes.mock.calls,
      ...[...logs, ...calls].map((spy) => spy.mock.calls),
    ]);
    for (const text of [marker, original]) expect(other).not.toContain(text);
  } finally {
    for (const spy of [...logs, writes]) spy.mockRestore();
  }
});

test("pending saves survive a change of session and cannot run twice", async () => {
  const { tick, dictation } = await setup(["Github and Github"]);
  const reply = deferred<Awaited<ReturnType<typeof dictation.addTerm>>>();
  const add = vi.spyOn(dictation, "addTerm").mockReturnValueOnce(reply.promise);
  await correct(tick, "GitHub and GitHub");
  await enter();
  await click("Add to word list");
  await openSession("b");
  await openSession("a");
  expect(button("Add to word list").disabled).toBe(true);
  await click("Add to word list");
  expect(add).toHaveBeenCalledOnce();
  await act(async () => reply.resolve(failed("Failed")));
  expect(button("Try again").disabled).toBe(false);
});

test("a filtered-out remote conversation dictated on its own machine sends only server project ids", async () => {
  chooseSpeechMachine("000000000001");
  const workspace = createWorkspace({});
  renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const machine = "000000000001";
  const id = machine + "/s05";
  const current = workspace.source.getState()!.sessions.find((item) => item.id === id)!;
  const voice = createMockDictationSource({
    ticker: () => () => {},
    microphone: {
      start: async () => async () => {},
      inputs: async () => [],
      watchInputs: () => () => {},
    },
  });
  workspace.tools.get(machine)!.dictation = voice;
  const begin = vi.spyOn(voice, "begin");
  const read = vi.spyOn(voice, "wordList");
  const local = vi.spyOn(workspace.tools.get("local")!.dictation, "wordList");
  const add = vi.spyOn(voice, "addHeardAs");
  await voice.addTerm({ project: "whaleshark", term: "pytest", heardAs: [] });
  const source = workspace.source.forMachine!(machine);
  const send = vi.spyOn(source, "send").mockResolvedValue(done());
  await openSession(id);
  await click("Dictate");
  expect(begin).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
    agent: current.agent,
    project: "whaleshark",
    engine: "local",
  });
  act(() => workspace.store.desktop.choose("local"));
  await waitFor(() => expect(workspace.source.getState()?.filter).toBe("local"));
  act(() => {
    voice.emit({
      name: "dictation.text",
      data: { dictation: "sample-1", piece: 0, text: "pie test and pie test" },
    });
    voice.emit({
      name: "dictation.ended",
      data: { dictation: "sample-1", reason: "finished", message: null },
    });
  });
  change("pytest and pytest");
  await enter();
  expect(send).toHaveBeenCalledExactlyOnceWith(id, "pytest and pytest", "start");
  expect(read.mock.calls).toEqual([[null], ["whaleshark"]]);
  expect(local).not.toHaveBeenCalled();
  await click("Add to word list");
  expect(add).toHaveBeenCalledExactlyOnceWith({
    project: "whaleshark",
    term: "pytest",
    heardAs: "pie test",
  });
});

test("an agent change while Send finishes dictation leaves the draft for review", async () => {
  const { source, tick, send } = await setup();
  await click("Dictate");
  await tick();
  await enter();
  act(() => source.put({ sessions: [session("a", { agent: "next" })] }));
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(field().value).toBe("Hello world");
});

test("Send keeps the transcript for review after switching away and back", async () => {
  const { source, tick, send } = await setup();
  await click("Dictate");
  await tick();
  await enter();
  act(() => source.put({ sessions: [session("a", { agent: "other" })] }));
  act(() => source.put({ sessions: [session("a")] }));
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(field().value).toBe("Hello world");
});

test("a model change while Send finishes dictation still sends the transcript", async () => {
  const { source, tick, send } = await setup();
  await click("Dictate");
  await tick();
  await enter();
  act(() => source.put({ sessions: [session("a", { model: "small" })] }));
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "Hello world", "start");
});

test("undo restores typed text without teaching it", async () => {
  const { tick, dictation } = await setup(["Github"]);
  const read = vi.spyOn(dictation, "wordList");
  for (let i = 0; i < 2; i++) {
    change("GitHub");
    field().select();
    await click("Dictate");
    await click("Stop");
    await tick();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(field().value).toBe("GitHub");
    await enter();
  }
  expect(read).not.toHaveBeenCalled();
  expect(suggestion()).toBeNull();
});

test("undo restores the preceding dictated original after a revision", async () => {
  const { tick, dictation } = await setup(["pie test"]);
  await click("Dictate");
  await click("Stop");
  await tick();
  change("pytest");
  field().select();
  await click("Dictate");
  await tick();
  act(() => dictation.emit(revised(0, "different", "sample-2")));
  await click("Stop");
  await tick();
  fireEvent.keyDown(field(), { key: "z", metaKey: true });
  expect(field().value).toBe("pytest");
  expect(draftFor("a", "local").read().spans).toEqual([{ start: 0, end: 6, original: "pie test" }]);
});

test("deleting the dictated copy leaves its typed twin outside learning", async () => {
  const { tick, dictation } = await setup(["Github"]);
  const read = vi.spyOn(dictation, "wordList");
  for (let i = 0; i < 2; i++) {
    await click("Dictate");
    await click("Stop");
    await tick();
    change("Github Github");
    field().setSelectionRange(0, 7);
    fireEvent.change(field(), { target: { value: "Github", selectionStart: 0, selectionEnd: 0 } });
    change("GitHub");
    await enter();
  }
  expect(read).not.toHaveBeenCalled();
  expect(suggestion()).toBeNull();
});

test.each([true, false])(
  "a failed earlier send preserves piece identities when revised before the next piece=%s",
  async (early) => {
    const { dictation, send, tick } = await setup();
    const reply = deferred<Outcome<void>>();
    send.mockReturnValueOnce(reply.promise);
    change("Original");
    await enter();
    await click("Dictate");
    await tick();
    await act(async () => reply.resolve(failed("Try again")));
    expect(field().value).toBe("Original\nHello");
    if (early) act(() => dictation.emit(revised(0, "Welcome")));
    await tick();
    if (!early) act(() => dictation.emit(revised(0, "Welcome")));
    expect(field().value).toBe("Original\nWelcome world");
    act(() =>
      dictation.emit({
        name: "dictation.text",
        data: { dictation: "sample-1", piece: 0, text: "Hello" },
      }),
    );
    expect(field().value).toBe("Original\nWelcome world");
    expect(draftFor("a", "local").read().spans).toEqual([
      { start: 9, end: 16, original: "Welcome" },
      { start: 17, end: 22, original: "world" },
    ]);
    expect(field().selectionStart).toBe(22);
    await click("Stop");
    await tick();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(field().value).toBe("Original");
  },
);

test("replaying an old piece cannot duplicate it after a separate draft edit", async () => {
  const { tick, dictation } = await setup();
  await click("Dictate");
  await tick();
  act(() => setDraft("a", "keep this"));
  await tick();
  act(() => {
    dictation.emit({
      name: "dictation.text",
      data: { dictation: "sample-1", piece: 0, text: "Hello" },
    });
    dictation.emit(revised(0, "late"));
  });
  expect(field().value).toBe("keep this world");
  await click("Cancel");
});

test("a failed send restores its dictated spans ahead of the next recording and undo", async () => {
  const { send, tick, dictation } = await setup(["Github"]);
  await correct(tick, "GitHub");
  const reply = deferred<Outcome<void>>();
  send.mockReturnValueOnce(reply.promise);
  await enter();
  change("new text");
  field().setSelectionRange(4, 8);
  await click("Dictate");
  await tick();
  await act(async () => reply.resolve(failed("Try again")));
  act(() => dictation.emit(revised(0, "words", "sample-2")));
  expect(field().value).toBe("GitHub\nnew words");
  await click("Stop");
  await tick();
  fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
  expect(field().value).toBe("GitHub\nnew text");
  expect(draftFor("a", "local").read().spans).toEqual([{ start: 0, end: 6, original: "Github" }]);
  expect([field().selectionStart, field().selectionEnd]).toEqual([11, 15]);
});

test("a slow Send response does not extend a suggestion's lifetime", async () => {
  const { send, tick } = await setup(["Github and Github"]);
  await correct(tick, "GitHub and GitHub");
  vi.useFakeTimers();
  const reply = deferred<Outcome<void>>();
  send.mockReturnValueOnce(reply.promise);
  await enter();
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  await act(async () => reply.resolve(done()));
  expect(suggestion()).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(86400000 - 5000);
  });
  expect(suggestion()).toBeNull();
});

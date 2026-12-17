import { createWorkspace } from "../machines/workspace";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { unavailableLines } from "../dictation/display";
import { createMockDictationSource } from "../dictation/mock-source";
import { microphoneKey, type Microphone } from "../dictation/microphone";
import { chooseSpeechMachine, chooseSpeechUse } from "../dictation/place";
import { saveShortcutMode } from "../dictation/shortcut-mode";
import { createAgentSource, openSession, deferred, done } from "../test/agents";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { session } from "../test/sessions";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { getDraft, setDraft } from "./drafts";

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

test("every shortcut mode starts and stops as set, a hold survives a machine rename, the palette stops a recording in hold mode, and silence sends nothing", async () => {
  const { source, start, release, finish, tick, send } = await setup([]);
  saveShortcutMode("hold");
  await click("Dictate");
  expect(bar().textContent).toContain("Listening");
  await act(async () => {
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
  });
  const dialog = screen.getByRole("dialog", { name: "Command palette" });
  await act(async () => {
    fireEvent.click(within(dialog).getByText("Dictate"));
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bar().textContent).toContain("Transcribing…");
  await tick();
  idle();
  vi.useFakeTimers();
  const modes = [
    ["auto", 299, "d", false],
    ["auto", 300, "Control", true],
    ["toggle", 500, "Shift", false],
    ["hold", 10, "blur", true],
  ] as const;
  for (const [mode, ms, key, stops] of modes) {
    start.mockClear();
    finish.mockClear();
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
    await act(async () => {
      fireEvent.keyUp(window, { key: "d" });
    });
    expect(start).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
    await tick();
    idle();
    expect(field().readOnly).toBe(false);
  }
  release.mockClear();
  finish.mockClear();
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
  idle();
  await click("Dictate");
  await enter();
  await tick();
  expect(send).not.toHaveBeenCalled();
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

test("insertion spaces itself from the text around the caret and survives Cancel or Escape until undo", async () => {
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
    if (end === "Cancel") await click("Cancel");
    else await act(async () => escape());
    expect(cancel).toHaveBeenCalledTimes(index + 1);
    expect(field().value).toBe(expected);
    idle();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(field().value).toBe(text);
  }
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
  expect(announced()).toContain("Listening");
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
  await click("Stop");
  expect(announced()).toContain("Transcribing…");
  await tick();
  idle();
});

test("Send finishes first and sends once, but a worktree or agent change meanwhile leaves the draft and a stuck finish times out", async () => {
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
  expect(field().readOnly).toBe(true);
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

test("switching finishes into the original draft, even after returning to it, and archiving cancels a recording", async () => {
  const { source, tick, finish, cancel, release } = await setup();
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
  release.mockClear();
  await click("Dictate");
  await act(async () => {
    await source.archive("a");
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

test("a disconnect stops recording and keeps the draft, and each unavailable reason blocks the microphone", async () => {
  const { dictation, start, tick, release } = await setup();
  await click("Dictate");
  await tick();
  act(() => dictation.setUnavailable("not-connected"));
  expect(release).toHaveBeenCalledOnce();
  expect(field().value).toBe("Hello");
  expect(announced()).toContain("Lost the connection to test machine. Dictation stopped.");
  await click("Dismiss");
  start.mockClear();
  const reasons = [
    ["not-connected", "Dictation runs on test machine, which is not connected."],
    ["no-dictation", "test machine has no dictation. Update its server."],
    ["subscribing", unavailableLines.subscribing],
    ["unreadable", unavailableLines.unreadable],
  ] as const;
  for (const [reason, message] of reasons) {
    act(() => dictation.setUnavailable(reason));
    await click("Dictate");
    expect(start).not.toHaveBeenCalled();
    expect(bar().textContent).toContain(message);
    expect(announced()).toContain(message);
    await click("Dismiss");
    idle();
  }
});

test("first use downloads with progress, survives a failed cancel, then waits for a fresh start", async () => {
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
  const reply = deferred<Outcome<void>>();
  vi.spyOn(dictation, "cancelDownload").mockReturnValueOnce(reply.promise);
  await click("Cancel");
  expect(bar().textContent).toContain("Downloading");
  await act(async () => reply.resolve(failed("Could not cancel")));
  await tick();
  expect(bar().textContent).toContain("50%");
  expect(bar().textContent).toContain("Could not cancel");
  expect(announced()).toContain("Could not cancel");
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

test("unplugging, a failed finish or an audio error ends the recording, keeps the draft and says why, and Cancel frees a stuck microphone", async () => {
  const { dictation, tick, send, start, finish, cancel, release, unplug, chunk } = await setup();
  await click("Dictate");
  await unplug();
  expect(finish).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  await tick();
  expect(field().value).toBe("Hello");
  expect(announced()).toContain("The microphone stopped.");
  await click("Dismiss");
  change("");
  finish.mockResolvedValueOnce(failed("Failed to finish"));
  await click("Dictate");
  await tick();
  await enter();
  expect(announced()).toContain("Failed to finish");
  expect(send).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
  expect(field().value).toBe("Hello");
  await click("Dismiss");
  vi.spyOn(dictation, "audio").mockResolvedValueOnce(failed("Out of order"));
  await click("Dictate");
  await act(async () => chunk());
  expect(release).toHaveBeenCalledTimes(3);
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(announced()).toContain("Out of order");
  await click("Dismiss");
  release.mockReturnValueOnce(new Promise(() => {}));
  await click("Dictate");
  const signal = start.mock.lastCall![3];
  await click("Stop");
  expect(signal.aborted).toBe(false);
  await click("Cancel");
  expect(signal.aborted).toBe(true);
  expect(release).toHaveBeenCalledTimes(4);
  expect(cancel).toHaveBeenCalledTimes(3);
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

test("at ten minutes the last chunk finishes on the server and the final phrase still arrives", async () => {
  const { dictation, chunk, release, cancel, finish } = await setup([]);
  const tenMinutes = 10 * 60 * 16_000;
  const pcm = new Int16Array(32_000);
  const chunks = tenMinutes / pcm.length;
  let sent = 0;
  dictation.audio = async () => (++sent <= chunks ? done() : failed("takes no more audio"));
  await click("Dictate");
  await act(async () => {
    for (let i = 0; i < chunks - 1; i++) {
      chunk(pcm);
      await Promise.resolve();
    }
  });
  expect(release).not.toHaveBeenCalled();
  await act(async () => {
    chunk(pcm);
    chunk(pcm);
  });
  expect(sent).toBe(chunks);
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

test("Enter sends a command and the inserted text without picking a stale suggestion", async () => {
  const { source, send, tick } = await setup(["done"]);
  vi.spyOn(source, "listCommands").mockResolvedValue(
    ok({ known: true, commands: [{ name: "fix-all", hint: "", description: "Fix all" }] }),
  );
  field().focus();
  change("/fix");
  await screen.findByRole("option");
  await press();
  await click("Stop");
  await tick();
  await enter();
  expect(send).toHaveBeenCalledExactlyOnceWith("a", "/fix done", "start");
});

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

test("a send that fails while Send waits for dictation comes back with its attachment and is not sent again", async () => {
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
  await tick();
  await enter();
  await act(async () => reply.resolve(failed("Try again")));
  expect(button("Remove note.txt").disabled).toBe(true);
  await tick();
  expect(send).toHaveBeenCalledOnce();
  expect(field().value).toBe("Original\nHello world");
  expect(announced()).toContain("Try again");
  expect(button("Remove note.txt").disabled).toBe(false);
  await enter();
  expect(send).toHaveBeenLastCalledWith("a", "Original\nHello world", "start", ["note"]);
});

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
  expect(await screen.findByRole("dialog", { name: "Dictation" })).toBeTruthy();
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

test("a local download does not block a cloud start", async () => {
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
  expect(button("Dictate").disabled).toBe(false);
  await click("Dictate");
  expect(start).toHaveBeenCalledOnce();
  await tick();
  expect(bar().textContent).toContain("Groq (cloud)");
  expect(field().value).toBe("Hello");
  await tick(9);
  expect(bar().textContent).toContain("Groq (cloud)");
  expect(cancel).not.toHaveBeenCalled();
  await click("Cancel");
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
  expect(live()?.textContent).toContain("speaking");
  expect(field().value).toBe("before, second after");
  expect(field().selectionStart).toBe(14);
  expect(field().scrollTop).toBe(17);
  act(() => setDraft("a", "unrelated"));
  act(() => dictation.emit(revised(1, "changed")));
  expect(field().value).toBe("unrelated");
  await click("Cancel");
  act(() => dictation.emit(revised(1, "late")));
  expect(field().value).toBe("unrelated");
});

test("an earlier piece of a local fallback recording can change after Send and a view change", async () => {
  const { dictation, tick, send } = await cloudSetup();
  await click("Dictate");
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

test("undone dictation teaches nothing, queue and steer count once each, dismissal resets the pair and case fixes add only the term", async () => {
  const { dictation, source, tick, send } = await setup(["Github"]);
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

test("two separated fixes earn one offer each in order, typed text earns none, and a pending save survives a change of session once", async () => {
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
  const reply = deferred<Awaited<ReturnType<typeof dictation.addTerm>>>();
  const add = vi.spyOn(dictation, "addTerm").mockReturnValueOnce(reply.promise);
  await click("Add to word list");
  await openSession("b");
  await openSession("a");
  expect(button("Add to word list").disabled).toBe(true);
  await click("Add to word list");
  expect(add).toHaveBeenCalledOnce();
  await act(async () => reply.resolve(failed("Failed")));
  expect(button("Try again").disabled).toBe(false);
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

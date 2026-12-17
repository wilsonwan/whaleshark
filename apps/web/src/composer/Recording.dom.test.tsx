import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  browserMicrophone,
  loadMicrophone,
  microphoneKey,
  type Microphone,
} from "../dictation/microphone";
import { createMockDictationSource } from "../dictation/mock-source";
import { chooseSpeechMachine, chooseSpeechUse } from "../dictation/place";
import { setSendRecordings } from "../dictation/send-recordings";
import { createWorkspace } from "../machines/workspace";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { deferred, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { project, session } from "../test/sessions";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const bar = () => screen.getByRole("region", { name: "Dictation" });
const click = async (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const change = (text: string) => fireEvent.change(field(), { target: { value: text } });
const enter = async () =>
  act(async () => {
    fireEvent.keyDown(field(), { key: "Enter" });
  });

afterEach(() => {
  setSendRecordings(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sending a recording as it is", () => {
  const chip = () => screen.getByRole("group", { name: /^Recording\.wav/ });

  async function setupRecording(model: string | null) {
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
      pieces: ["Hello", "world"],
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
      microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
    });
    const send = vi.spyOn(source, "send");
    const upload = vi.spyOn(source, "uploadRecording");
    renderApp({ source, dictation });
    await openSession("a");
    await screen.findByRole("button", { name: /^(Record|Dictate)$/ });
    const tick = async () =>
      act(async () => {
        for (const run of ticks) run();
      });
    const record = async () => {
      await click("Record");
      expect(bar().textContent).toContain("Recording to send as it is");
      await act(async () => chunk(new Int16Array(16_000).fill(4000)));
      await act(async () => {
        fireEvent.click(within(bar()).getByRole("button", { name: "Stop" }));
      });
      await waitFor(() =>
        expect(chip().getAttribute("aria-label")).toMatch(/0:01, recording, ready$/),
      );
    };
    return { source, send, upload, start, tick, record };
  }

  test("with the setting on and a model that hears, stopping attaches the recording, which can be removed, goes only with Send and plays from the conversation", async () => {
    setSendRecordings(true);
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

  test("with the setting off, or a model that cannot hear, the microphone dictates as before", async () => {
    const { source, upload } = await setupRecording("sample-ear");
    await click("Dictate");
    expect(bar().textContent).toContain("Listening");
    await click("Cancel");
    act(() => setSendRecordings(true));
    await act(async () => {
      await source.setModel("a", null, null);
    });
    await click("Dictate");
    expect(bar().textContent).toContain("Listening");
    expect(upload).not.toHaveBeenCalled();
  });

  test("a model changed to one that cannot hear says so, holds Send, and turns the recording into text", async () => {
    setSendRecordings(true);
    const { source, send, tick, record } = await setupRecording("sample-ear");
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
    renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    const here = voice();
    const there = voice();
    workspace.tools.get("local")!.dictation = here;
    workspace.tools.get(remote)!.dictation = there;
    const found = workspace.source.getState()!.sessions.find((item) => item.id === id)!;
    return { workspace, here, there, session: found };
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
    expect(bar().textContent).toContain("workstation");
    await click("Cancel");

    chooseSpeechUse("local", { cloud: true, provider: "openai" });
    await here.setKey({ provider: "openai", key: "dummy" });
    await openSession("local/s01");
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
    expect(begin.mock.calls[1]?.[1]).toMatchObject({ engine: "local" });
    await click("Cancel");
    await here.consent({ provider: "openai", given: true });
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(3));
    expect(begin.mock.calls[2]?.[1]).toMatchObject({ engine: "openai" });
  });

  test("a chosen cloud provider goes with its connection, never the session's", async () => {
    const { here, there } = await start();
    await there.consent({ provider: "groq", given: true });
    await there.setKey({ provider: "groq", key: "dummy" });
    chooseSpeechMachine(remote);
    chooseSpeechUse(remote, { cloud: true, provider: "groq" });
    const begin = vi.spyOn(there, "begin");
    const local = vi.spyOn(here, "begin");
    await openSession("local/s01");
    await click("Dictate");
    await waitFor(() => expect(begin).toHaveBeenCalledOnce());
    expect(begin.mock.calls[0]?.[1]).toMatchObject({ engine: "groq" });
    expect(begin.mock.calls[0]?.[1]).not.toHaveProperty("project");
    expect(local).not.toHaveBeenCalled();
    expect(bar().textContent).toContain("Groq (cloud)");
  });

  test("a chosen connection that is not connected is named, with a way to connect or choose another", async () => {
    const { workspace, here, there } = await start();
    chooseSpeechMachine(remote);
    act(() => there.setUnavailable("not-connected"));
    const retry = vi.spyOn(workspace.store.desktop, "retry");
    const begin = vi.spyOn(here, "begin");
    await openSession("local/s01");
    await click("Dictate");
    expect(bar().textContent).toContain("Dictation runs on build-linux, which is not connected.");
    expect(begin).not.toHaveBeenCalled();
    await click("Connect");
    expect(retry).toHaveBeenCalledExactlyOnceWith(remote);
    await click("Choose another");
    expect(await screen.findByRole("dialog", { name: "Dictation" })).toBeTruthy();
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

  test("a saved microphone id is opaque and at most 512 characters, and the selector lists labelled inputs and falls back after removal", async () => {
    for (const length of [512, 513]) {
      const saved = "a".repeat(length);
      localStorage.setItem(microphoneKey, saved);
      expect(loadMicrophone()).toBe(length === 512 ? saved : "");
    }
    localStorage.removeItem(microphoneKey);
    const dictation = createMockDictationSource({ ticker: () => () => {} });
    let refresh: () => void;
    dictation.microphone.watchInputs = (listener) => {
      refresh = listener;
      return () => {};
    };
    const { user } = renderApp({ dictation });
    act(() => openSettings("dictation"));
    await screen.findByRole("combobox", { name: "Microphone" });
    const chooser = () => screen.getByRole("combobox", { name: "Microphone" });
    expect(chooser().textContent).toBe("System default");
    dictation.microphone.inputs = async () => [{ value: "opaque", label: "USB microphone" }];
    await act(async () => refresh());
    await user.click(chooser());
    await user.click(await screen.findByRole("option", { name: "USB microphone" }));
    expect(localStorage.getItem(microphoneKey)).toBe("opaque");
    expect(chooser().textContent).toBe("USB microphone");
    dictation.microphone.inputs = async () => [];
    await act(async () => refresh());
    expect(chooser().textContent).toBe("System default");
    expect(screen.getByText(/Saved microphone unavailable/)).toBeTruthy();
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
        "usb",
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
          deviceId: { ideal: "usb" },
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
      const starting = browserMicrophone.start("", vi.fn(), vi.fn(), controller.signal);
      void starting.catch(() => {});
      if (stall === "drain") void (await starting)();
      await stalled.promise;
      controller.abort();
      expect(stop).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    },
  );
});

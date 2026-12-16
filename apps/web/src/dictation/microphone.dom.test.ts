import { deferred } from "../test/agents";
import { act, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { openSettings } from "../shell/overlays";
import { browserMicrophone, loadMicrophone, microphoneKey } from "./microphone";
import { createMockDictationSource } from "./mock-source";

afterEach(() => vi.unstubAllGlobals());

test("a microphone id is opaque and at most 512 characters", () => {
  for (const length of [512, 513]) {
    const id = "a".repeat(length);
    localStorage.setItem(microphoneKey, id);
    expect(loadMicrophone()).toBe(length === 512 ? id : "");
  }
});

test("the selector starts at default, lists labelled inputs and falls back after removal", async () => {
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
  [false, false],
  [true, false],
  [false, true],
])(
  "the recorder releases the track and context, worklet failure %s, echo cancelled %s",
  async (fail, cancelEcho) => {
    const stop = vi.fn();
    const close = vi.fn();
    const getUserMedia = vi.fn(async () => ({ active: true, getTracks: () => [{ stop }] }));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor(options?: AudioContextOptions) {
          if (options && options.sampleRate !== 16000) throw new Error("Unexpected rate");
        }
        close = close;
        audioWorklet = {
          addModule: async () => {
            if (fail) throw new Error("load");
          },
        };
        resume = async () => {};
        createMediaStreamSource = () => ({ connect: vi.fn() });
      },
    );
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        port = {
          onmessage: vi.fn(),
          close: vi.fn(),
          postMessage: () => this.port.onmessage({ data: null }),
        };
      },
    );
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

test.each(["addModule", "resume", "drain"])(
  "abort closes the context even if %s never settles",
  async (stall) => {
    const stop = vi.fn();
    const close = vi.fn(async () => {});
    const stalled = deferred<void>();
    function step(name: string) {
      if (name !== stall) return Promise.resolve();
      stalled.resolve();
      return new Promise<void>(() => {});
    }
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: async () => ({ active: true, getTracks: () => [{ stop }] }) },
    });
    vi.stubGlobal(
      "AudioContext",
      class {
        audioWorklet = { addModule: () => step("addModule") };
        resume = () => step("resume");
        createMediaStreamSource = () => ({ connect: vi.fn() });
        close = close;
      },
    );
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        port = { postMessage: () => step("drain"), close: vi.fn() };
      },
    );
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

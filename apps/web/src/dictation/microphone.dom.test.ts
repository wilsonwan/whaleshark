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

test.each([false, true])(
  "the recorder releases the track and context, worklet failure %s",
  async (fail) => {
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
    );
    if (fail) await expect(recording).rejects.toThrow("load");
    else await (await recording)();
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        deviceId: { ideal: "usb" },
      },
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  },
);

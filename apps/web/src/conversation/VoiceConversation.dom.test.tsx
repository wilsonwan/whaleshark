import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import type { Microphone } from "../dictation/microphone";
import { changeChoice, deviceVoice } from "../read-aloud/choice";
import { createMockSource } from "../sessions/mock";
import { getOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { chunks, hush, joined, voice } from "../test/sound";
import { leftNote } from "./VoiceConversation";

const spoken: string[] = [];
let ending: (() => void)[] = [];

class Utterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  voice: unknown = null;
  rate = 1;
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}

beforeEach(() => {
  localStorage.clear();
  spoken.length = 0;
  ending = [];
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ voiceURI: "v1", name: "Voice", lang: "en", localService: true }],
    addEventListener() {},
    removeEventListener() {},
    speak(utterance: Utterance) {
      spoken.push(utterance.text);
      utterance.onstart?.();
      ending.push(() => utterance.onend?.());
    },
    cancel: () => {
      for (const end of ending.splice(0)) end();
    },
    pause() {},
    resume() {},
  });
  changeChoice({ from: deviceVoice });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup({
  model = "ready",
  fields = {},
}: { model?: "ready" | "absent"; fields?: Parameters<typeof session>[1] } = {}) {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("a", fields)] });
  const ticks = new Set<() => void>();
  let chunk: (samples: Int16Array) => void = () => {};
  const stop = vi.fn(async () => {});
  const start = vi.fn<Microphone["start"]>(async (_device, emit) => {
    chunk = emit;
    return stop;
  });
  const initial = sampleDictation();
  const dictation = createMockDictationSource({
    pieces: ["Run the tests"],
    initial:
      model === "ready"
        ? initial
        : {
            ...initial,
            models: initial.models.map((entry) => ({ ...entry, download: { state: "absent" } })),
          },
    ticker: (tick) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source, dictation });
  await openSession("a");
  const tick = () =>
    act(async () => {
      for (const run of ticks) run();
    });
  const speak = (samples: Int16Array) =>
    act(async () => {
      for (const piece of chunks(samples)) chunk(piece);
    });
  return { source, send, start, stop, user, tick, speak };
}

const panel = () => screen.getByRole("region", { name: "Voice conversation" });
const phase = () => panel().getAttribute("data-phase");

test("the button shows in an empty message box, and a conversation sends what is said and reads the answer", async () => {
  const { send, start, stop, tick, speak } = await setup();
  const button = await screen.findByRole("button", { name: "Voice conversation" });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "typed" } });
  expect(screen.queryByRole("button", { name: "Voice conversation" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "" } });
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Voice conversation" }));
  });
  expect(button).toBeTruthy();
  await waitFor(() => expect(phase()).toBe("listening"));
  expect(start.mock.calls[0]![4]).toBe(true);
  expect(within(panel()).getByText("Listening")).toBeTruthy();
  expect(within(panel()).getByRole("meter", { name: "Microphone level" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Dictate" }).hasAttribute("disabled")).toBe(true);

  await speak(joined(hush(600), voice(1200), hush(1200)));
  expect(phase()).toBe("writing");
  await tick();
  await waitFor(() => expect(send).toHaveBeenCalledWith("a", "Run the tests", "start"));
  await waitFor(() => expect(phase()).toBe("speaking"), { timeout: 5000 });
  expect(spoken.length).toBeGreaterThan(0);
  expect(screen.queryByRole("group", { name: "Reading aloud" })).toBeNull();
  await act(async () => {
    for (const end of ending.splice(0)) end();
  });

  await act(async () => {
    fireEvent.keyDown(document.body, { key: "Escape" });
  });
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  expect(stop).toHaveBeenCalled();
});

test("mute closes the microphone and End ends the conversation", async () => {
  const { start, stop, user } = await setup();
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  await waitFor(() => expect(phase()).toBe("listening"));
  await user.click(within(panel()).getByRole("button", { name: "Mute" }));
  expect(stop).toHaveBeenCalledOnce();
  expect(within(panel()).getByText("Muted")).toBeTruthy();
  expect(within(panel()).getByRole("button", { name: "Mute", pressed: true })).toBeTruthy();
  await user.click(within(panel()).getByRole("button", { name: "Mute" }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  await user.click(within(panel()).getByRole("button", { name: "Pause" }));
  expect(phase()).toBe("paused");
  await user.click(within(panel()).getByRole("button", { name: "Resume" }));
  await user.click(within(panel()).getByRole("button", { name: "End" }));
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  expect(stop).toHaveBeenCalledTimes(3);
});

test("the dictation shortcut opens no second microphone while a conversation listens", async () => {
  const { start, user } = await setup();
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  await waitFor(() => expect(phase()).toBe("listening"));
  await act(async () => {
    fireEvent.keyDown(window, { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
  });
  expect(start).toHaveBeenCalledOnce();
  expect(phase()).toBe("listening");
});

test("starting a conversation puts the focus in its panel, and ending it puts it in the message box", async () => {
  const { user } = await setup();
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  await waitFor(() => expect(phase()).toBe("listening"));
  expect(panel().contains(document.activeElement)).toBe(true);
  await user.click(within(panel()).getByRole("button", { name: "End" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));
});

test("a spoken message is not sent to a session whose worktree is missing, and says why", async () => {
  const { send, user, speak, tick } = await setup({
    fields: { worktree: { branch: "work", state: "missing" } },
  });
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  await waitFor(() => expect(phase()).toBe("listening"));
  await speak(joined(hush(600), voice(1200), hush(1200)));
  await tick();
  await waitFor(() => expect(within(panel()).getByText("The worktree is missing.")).toBeTruthy());
  expect(send).not.toHaveBeenCalled();
});

test("leaving the session ends the conversation and closes the microphone", async () => {
  const { stop, user } = await setup();
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  await waitFor(() => expect(phase()).toBe("listening"));
  await user.click(screen.getByRole("button", { name: /New session/ }));
  await waitFor(() => expect(stop).toHaveBeenCalled());
  await openSession("a");
  expect(await within(panel()).findByText(leftNote)).toBeTruthy();
  await user.click(within(panel()).getByRole("button", { name: "Close" }));
  expect(await screen.findByRole("button", { name: "Voice conversation" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
});

test("without a dictation model or a voice, the button leads to the missing setting", async () => {
  const { user } = await setup({ model: "absent" });
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  expect(getOverlays().settings).toBe("dictation");
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
});

test("without a dictation model, Dictation says why and puts the focus on getting the chosen model", async () => {
  const { user } = await setup({ model: "absent" });
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  const page = await screen.findByRole("dialog", { name: "Dictation" });
  expect(
    within(page).getByText("A voice conversation needs a dictation model on this connection."),
  ).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Download /),
  );
});

test("without a voice, the button leads to the Read aloud settings", async () => {
  vi.stubGlobal("speechSynthesis", undefined);
  const { user } = await setup();
  await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
  expect(getOverlays().settings).toBe("read-aloud");
});

test("the settings page sets the pause and how much of an answer is read", async () => {
  const { user } = await setup();
  const { openSettings } = await import("../shell/overlays");
  act(() => openSettings("conversation"));
  const page = await screen.findByRole("dialog", { name: "Voice conversation" });
  await user.click(within(page).getByRole("combobox", { name: "Pause that ends a message" }));
  await user.click(await screen.findByRole("option", { name: "1.8 seconds" }));
  await user.click(within(page).getByRole("combobox", { name: "Read answers" }));
  await user.click(await screen.findByRole("option", { name: "Only the first part" }));
  expect(JSON.parse(localStorage.getItem("whaleshark.conversation")!)).toEqual({
    pauseMs: 1800,
    read: "first",
  });
});

test("a spoken message takes the timeline to its end, as a typed one does", async () => {
  const { send, tick, speak } = await setup();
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

  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Voice conversation" }));
  });
  await waitFor(() => expect(phase()).toBe("listening"));
  await speak(joined(hush(600), voice(1200), hush(1200)));
  await tick();
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(region.scrollTop).toBe(1500);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
});

test("the button's tooltip stays hidden when focus comes back to it from closing Settings", async () => {
  const { user } = await setup({ model: "absent" });
  const button = await screen.findByRole("button", { name: "Voice conversation" });
  await user.click(button);
  await screen.findByRole("dialog", { name: "Dictation" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button));
  await act(async () => {});
  expect(document.querySelector(".floating-layer")).toBeNull();
});

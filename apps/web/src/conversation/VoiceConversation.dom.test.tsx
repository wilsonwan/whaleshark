import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import type { Microphone } from "../dictation/microphone";
import { changeChoice, deviceVoice, readChoice } from "../read-aloud/choice";
import { createPlayer } from "../read-aloud/player";
import { showView } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { createMockSource } from "../sessions/mock";
import type { MockAgent } from "../sessions/mock-agent";
import { getOverlays, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { chunks, hush, joined, voice } from "../test/sound";
import { dictationTranscriber, microphoneEars, playerMouth } from "./ports";
import { changeConversationSettings, defaultSettings, readConversationSettings } from "./settings";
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

const answeringAgent: MockAgent = {
  reply: () => [
    {
      delay: 0,
      add: {
        id: "r1",
        kind: "agent",
        author: "Codex",
        model: null,
        text: "All tests pass.",
        streaming: false,
      },
    },
    { delay: 0, state: "done" },
  ],
  followUp: () => [],
};

async function setup({
  model = "ready",
  fields = {},
}: { model?: "ready" | "absent"; fields?: Parameters<typeof session>[1] } = {}) {
  const source = createMockSource(
    { projects: [project("p1")], sessions: [session("a", fields)] },
    { agent: answeringAgent },
  );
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
const conversationButton = () => screen.findByRole("button", { name: "Voice conversation" });

function scrollable(region: HTMLElement) {
  let top = 0;
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, get: () => 2000 },
    clientHeight: { configurable: true, get: () => 500 },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, 1500));
      },
    },
  });
}

test("a conversation sends what is said, takes the timeline to its end, reads the answer and ends on Escape", async () => {
  const { send, start, stop, tick, speak } = await setup();
  const region = screen.getByRole("region", { name: "Conversation" });
  scrollable(region);
  region.scrollTop = 1500;
  fireEvent.scroll(region);
  fireEvent.wheel(region, { deltaY: -100 });
  region.scrollTop = 300;
  fireEvent.scroll(region);
  expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

  await conversationButton();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "typed" } });
  expect(screen.queryByRole("button", { name: "Voice conversation" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "" } });
  await act(async () => {
    fireEvent.click(await conversationButton());
  });
  await waitFor(() => expect(phase()).toBe("listening"));
  expect(start.mock.calls[0]![4]).toBe(true);
  expect(within(panel()).getByText("Listening")).toBeTruthy();
  expect(within(panel()).getByRole("meter", { name: "Microphone level" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Dictate" }).hasAttribute("disabled")).toBe(true);

  await speak(joined(hush(600), voice(1200), hush(1200)));
  expect(phase()).toBe("writing");
  await tick();
  await waitFor(() => expect(send).toHaveBeenCalledWith("a", "Run the tests", "start"));
  expect(region.scrollTop).toBe(1500);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  await waitFor(() => expect(phase()).toBe("speaking"));
  expect(spoken.join(" ")).toContain("All tests pass.");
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

test("the panel takes the focus, mute and pause work, the dictation shortcut opens no second microphone, and End returns to the message box", async () => {
  const { start, stop, user } = await setup();
  await user.click(await conversationButton());
  await waitFor(() => expect(phase()).toBe("listening"));
  expect(panel().contains(document.activeElement)).toBe(true);
  await act(async () => {
    fireEvent.keyDown(window, { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
  });
  expect(start).toHaveBeenCalledOnce();
  expect(phase()).toBe("listening");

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
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));
});

test("a spoken message is not sent to a session whose worktree is missing, and says why", async () => {
  const { send, user, speak, tick } = await setup({
    fields: { worktree: { branch: "work", state: "missing" } },
  });
  await user.click(await conversationButton());
  await waitFor(() => expect(phase()).toBe("listening"));
  await speak(joined(hush(600), voice(1200), hush(1200)));
  await tick();
  await waitFor(() => expect(within(panel()).getByText("The worktree is missing.")).toBeTruthy());
  expect(send).not.toHaveBeenCalled();
});

test("leaving the session ends the conversation and closes the microphone", async () => {
  const { stop, user } = await setup();
  await user.click(await conversationButton());
  await waitFor(() => expect(phase()).toBe("listening"));
  await user.click(screen.getByRole("button", { name: /New session/ }));
  await waitFor(() => expect(stop).toHaveBeenCalled());
  await openSession("a");
  expect(await within(panel()).findByText(leftNote)).toBeTruthy();
  await user.click(within(panel()).getByRole("button", { name: "Close" }));
  expect(await conversationButton()).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
});

test("without a dictation model, the button opens Dictation, says why, focuses getting the model, and its tooltip stays hidden when focus comes back", async () => {
  const { user } = await setup({ model: "absent" });
  const button = await conversationButton();
  await user.click(button);
  expect(getOverlays().settings).toBe("dictation");
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  const page = await screen.findByRole("dialog", { name: "Dictation" });
  expect(
    within(page).getByText("A voice conversation needs a dictation model on this connection."),
  ).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Download /),
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button));
  await act(async () => {});
  expect(document.querySelector(".floating-layer")).toBeNull();
});

test("without a voice, the button leads to the Read aloud settings", async () => {
  vi.stubGlobal("speechSynthesis", undefined);
  const { user } = await setup();
  await user.click(await conversationButton());
  expect(getOverlays().settings).toBe("read-aloud");
});

test("the settings page sets the pause and how much of an answer is read, and a bad saved value falls back to the defaults", async () => {
  const { user } = await setup();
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
  changeConversationSettings({ pauseMs: 1800, read: "first" });
  expect(readConversationSettings()).toEqual({ pauseMs: 1800, read: "first" });
  localStorage.setItem("whaleshark.conversation", JSON.stringify({ pauseMs: 5, read: "all" }));
  expect(readConversationSettings()).toEqual(defaultSettings);
  localStorage.setItem("whaleshark.conversation", "{");
  expect(readConversationSettings()).toEqual(defaultSettings);
});

describe("the ports", () => {
  async function settle() {
    for (let index = 0; index < 20; index++) await Promise.resolve();
  }

  function dictation({ busy = false } = {}) {
    const ticks = new Set<() => void>();
    const source = createMockDictationSource({
      pieces: ["Check the", "build"],
      initial: { ...sampleDictation(), dictating: busy },
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
    });
    const tick = async () => {
      for (const run of ticks) run();
      await settle();
    };
    return {
      source,
      tick,
      audio: vi.spyOn(source, "audio"),
      cancel: vi.spyOn(source, "cancel"),
    };
  }

  test("the transcriber sends audio in order and joins the pieces, a busy dictation fails with where it is in use, and a cancelled one sends no more audio", async () => {
    const joining = dictation();
    const transcribed = dictationTranscriber(joining.source, "Workstation", () => ({})).begin();
    transcribed.audio(new Int16Array(4));
    await settle();
    await joining.tick();
    transcribed.audio(new Int16Array(6));
    const text = transcribed.finish();
    await settle();
    await joining.tick();
    expect(await text).toBe("Check the build");
    expect(joining.audio.mock.calls.map(([chunk]) => chunk.seq)).toEqual([0, 1]);

    const busy = dictation({ busy: true });
    const refused = dictationTranscriber(busy.source, "Workstation", () => ({})).begin();
    refused.audio(new Int16Array(4));
    await expect(refused.finish()).rejects.toThrow("Dictation is in use on Workstation");

    const { source, audio, cancel } = dictation();
    const transcription = dictationTranscriber(source, "Workstation", () => ({})).begin();
    await settle();
    transcription.cancel();
    transcription.audio(new Int16Array(4));
    await settle();
    expect(cancel).toHaveBeenCalledOnce();
    expect(audio).not.toHaveBeenCalled();
  });

  test("the ears say why the microphone cannot open", async () => {
    const blocked: Microphone = {
      start: async () => {
        throw new DOMException("No", "NotFoundError");
      },
      inputs: async () => [],
      watchInputs: () => () => {},
    };
    await expect(microphoneEars(blocked, {}).open(vi.fn(), vi.fn())).rejects.toThrow(
      "No microphone found.",
    );
  });

  test("the mouth tells done, stopped and a failure apart", async () => {
    function player({ fail = false } = {}) {
      const ends: (() => void)[] = [];
      const synthesis = {
        getVoices: () => [{ voiceURI: "v1", default: true, localService: true }],
        speak(utterance: Utterance) {
          if (fail) utterance.onerror?.({ error: "synthesis-failed" });
          else ends.push(() => utterance.onend?.());
        },
        cancel: () => {
          for (const end of ends.splice(0)) end();
        },
        pause() {},
        resume() {},
      } as unknown as SpeechSynthesis;
      const made = createPlayer({
        sourceFor: () => undefined,
        output: () => null,
        speech: () => synthesis,
      });
      return { mouth: playerMouth(made, "s1"), ends };
    }
    const { mouth, ends } = player();
    const done = mouth.say([{ text: "All green.", leaf: 0 }], "a1");
    await settle();
    ends.shift()!();
    expect(await done).toBe("done");
    const stopped = mouth.say([{ text: "Long. Answer.", leaf: 0 }]);
    await settle();
    mouth.stop();
    expect(await stopped).toBe("stopped");
    expect(await player({ fail: true }).mouth.say([{ text: "Hello.", leaf: 0 }])).toEqual({
      failure: "This device could not say it.",
    });
  });
});

describe("reading a reply aloud", () => {
  class FakeAudioContext {
    static made: FakeAudioContext[] = [];
    born = performance.now();
    state = "running";
    get currentTime() {
      return (performance.now() - this.born) / 1000;
    }
    destination = {};
    started: { at: number; node: { onended: (() => void) | null } }[] = [];
    constructor() {
      FakeAudioContext.made.push(this);
    }
    createBuffer(_channels: number, length: number, rate: number) {
      return { duration: length / rate, copyToChannel: () => {} };
    }
    createBufferSource() {
      const node = {
        buffer: null,
        onended: null as (() => void) | null,
        connect: () => {},
        start: (at: number) => this.started.push({ at, node }),
      };
      return node;
    }
    suspend() {
      this.state = "suspended";
      return Promise.resolve();
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    FakeAudioContext.made = [];
    vi.stubGlobal("AudioContext", FakeAudioContext);
    localStorage.clear();
  });

  const replySession = "000000000001/s01";

  function sized(region: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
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
  }

  async function openReply() {
    const workspace = createWorkspace({});
    const app = renderApp({ workspace });
    await waitFor(() => expect(workspace.source.getState()?.sessions.length).toBeGreaterThan(0));
    act(() => showView({ kind: "session", id: replySession }));
    const buttons = await screen.findAllByRole("button", { name: "Read aloud" });
    return { ...app, workspace, button: buttons.at(-1)! };
  }

  test('a finished reply is read aloud with a player above the message box, keeps "Jump to latest" to when the end is out of view, and stops on leaving the session', async () => {
    const { user, button } = await openReply();
    const region = screen.getByRole("region", { name: "Conversation" });
    const sizes = { scrollHeight: 500, clientHeight: 500 };
    sized(region, sizes);
    await user.click(button);
    const player = await screen.findByRole("group", { name: "Reading aloud" });
    expect(button.getAttribute("aria-label")).toBe("Stop reading");
    const context = FakeAudioContext.made[0]!;
    await waitFor(() => expect(context.started.length).toBeGreaterThan(0));
    await waitFor(() => expect(within(player).getByText("Reading aloud")).toBeTruthy());
    await waitFor(() => expect(document.querySelector("[data-reading]")).not.toBeNull());
    fireEvent.scroll(region);
    expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();
    sizes.scrollHeight = 2000;
    region.scrollTop = 600;
    fireEvent.scroll(region);
    expect(screen.getByRole("button", { name: /Jump to latest/ })).toBeTruthy();
    region.scrollTop = 1500;
    fireEvent.scroll(region);
    expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();

    await user.click(within(player).getByRole("button", { name: "Pause" }));
    expect(context.state).toBe("suspended");
    expect(within(player).getByText("Paused")).toBeTruthy();
    await user.click(within(player).getByRole("button", { name: "Play" }));
    expect(context.state).toBe("running");
    await user.click(within(player).getByRole("button", { name: "Stop" }));
    expect(screen.queryByRole("group", { name: "Reading aloud" })).toBeNull();
    expect(context.state).toBe("closed");
    expect(document.querySelector("[data-reading]")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Read aloud");

    await user.click(button);
    await screen.findByRole("group", { name: "Reading aloud" });
    const again = FakeAudioContext.made.at(-1)!;
    expect(again).not.toBe(context);
    act(() => showView({ kind: "new" }));
    await waitFor(() => expect(again.state).toBe("closed"));
  });

  test("with no voice ready, the button opens the Read aloud settings", async () => {
    const { user, button, workspace } = await openReply();
    await act(() => workspace.tools.get("local")!.readAloud.deleteModel());
    await user.click(button);
    expect(getOverlays().settings).toBe("read-aloud");
  });

  test("the settings page chooses where the voice comes from, the voice, the speed and code blocks", async () => {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    act(() => openSettings("read-aloud"));
    const page = await screen.findByRole("dialog", { name: "Read aloud" });
    await within(page).findByText("Kokoro 82M · 103 MB · Apache-2.0");
    expect(within(page).getByRole("combobox", { name: "Voice from" }).textContent).toContain(
      "This computer's model",
    );
    expect(within(page).getByRole("combobox", { name: "Voice" }).textContent).toContain("Heart");
    await user.click(within(page).getByRole("switch", { name: "Skip code blocks" }));
    expect(readChoice().skipCode).toBe(false);
    await user.click(within(page).getByRole("combobox", { name: "Voice" }));
    await user.click(await screen.findByRole("option", { name: /Michael/ }));
    expect(readChoice().modelVoice).toBe("am_michael");
    await user.click(within(page).getByRole("button", { name: "Play a sample" }));
    expect(await within(page).findByRole("button", { name: "Stop" })).toBeTruthy();
    await user.click(within(page).getByRole("button", { name: "Remove" }));
    expect(await within(page).findByRole("button", { name: "Download" })).toBeTruthy();
  });
});

import { messageKeysFeature } from "@whaleshark/protocol";
import { appFailures, failed, newKey, openSessionAt } from "../sessions";
import { draftFor, machineOf, newSessionKey, readUnsent, writeUnsent } from "../composer";
import { agentItem, userItem } from "../test/timeline";
import { createAgentSource, deferred, done, startApp } from "../test/agents";
import type { Desktop, DesktopBackground } from "../desktop";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  createMockDictationSource,
  sampleDictation,
  ticksPerDownload,
} from "../dictation/mock-source";
import type { Microphone } from "../dictation/microphone";
import { deviceVoice, createPlayer } from "../read-aloud";
import { currentView, getHistory, showView } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { createMockSource } from "../sessions/mock";
import type { MockAgent } from "../sessions/mock-agent";
import { getOverlays, openSettings } from "../shell/overlays";
import { markWords } from "../test/selection";
import { renderApp } from "../test/app";
import { setRestarting } from "../update";
import { machinesConnected } from "../test/connections";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { chunks, hush, joined, voice } from "../test/sound";
import { dictationTranscriber, microphoneEars, playerMouth } from "./ports";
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
  writeSavedSetting("readAloud.from", deviceVoice);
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
  desktop = {},
  model = "ready",
  fields = {},
  server,
}: {
  server?: ReturnType<typeof createAgentSource>;
  desktop?: Desktop;
  model?: "ready" | "absent";
  fields?: Parameters<typeof session>[1];
} = {}) {
  const source =
    server ??
    createMockSource(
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
  const pieces = ["Run the tests"];
  const initial = sampleDictation();
  const dictation = createMockDictationSource({
    pieces,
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
  const { user } = renderApp({ source, dictation, desktop });
  await openSession("a");
  const tick = () =>
    act(async () => {
      for (const run of ticks) run();
    });
  const speak = (samples: Int16Array) =>
    act(async () => {
      for (const piece of chunks(samples)) chunk(piece);
    });
  return { source, send, start, stop, user, tick, speak, pieces };
}

const panel = () => screen.getByRole("region", { name: "Voice conversation" });
const phase = () => panel().getAttribute("data-phase");
const talk = () => screen.getByRole("button", { name: "Voice conversation" });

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

async function withTray(platform: "linux" | "windows", model: "ready" | "absent" = "ready") {
  const listeners = new Set<() => void>();
  const background: DesktopBackground = {
    state: async () => ({ on: true }),
    onChange: () => () => {},
    set: async () => ({ ok: true }),
    onClosed(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const app = await setup({
    model,
    desktop:
      platform === "linux"
        ? { platform, background }
        : {
            platform,
            linux: {
              state: async () => ({ systems: [], chosen: null }),
              onChange: () => () => {},
              choose() {},
              folder: async () => undefined,
              enableSystemd: async () => ({ ok: true }),
              setUp() {},
              restartWindows: async () => false,
              background,
            },
          },
  });
  const close = () =>
    act(() => {
      for (const listener of listeners) listener();
    });
  return { ...app, close };
}

test("Resume takes the place of the idle voice button on a stopped turn", async () => {
  const { source, start } = await setup();
  expect(talk()).toBeTruthy();
  act(() => {
    source.write("a", { id: "end", time: 1, kind: "turn-end", outcome: "stopped" });
    source.put({ sessions: [session("a", { state: "stopped" })] });
  });
  await screen.findByRole("button", { name: "Resume" });
  expect(screen.queryByRole("button", { name: "Voice conversation" })).toBeNull();
  expect(start).not.toHaveBeenCalled();
});

test("a voice conversation cannot start while the app restarts", async () => {
  const { user, start } = await setup();
  setRestarting(true);
  try {
    await user.click(talk());
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  } finally {
    setRestarting(false);
  }
  await user.click(talk());
  expect(start).toHaveBeenCalledOnce();
});

describe.each(["windows", "linux"] as const)("closing to the %s tray", (platform) => {
  test.each(["Voice conversation", "Dictate"])(
    "a download keeps the microphone off for %s",
    async (name) => {
      const { user, start, close, tick } = await withTray(platform, "absent");
      const begin = () => user.click(screen.getByRole("button", { name }));
      await begin();
      await user.click(await screen.findByRole("button", { name: "Download and start" }));
      expect(screen.getByRole("progressbar")).toBeTruthy();
      close();
      for (let i = 0; i < ticksPerDownload; i++) await tick();
      expect(start).not.toHaveBeenCalled();
      await begin();
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
    },
  );

  test("finishes dictation without starting a waiting conversation", async () => {
    const { source, start, tick, close } = await withTray(platform);
    act(() => source.put({ sessions: [session("b")] }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
    });
    await openSession("b");
    await act(async () => {
      fireEvent.click(talk());
    });
    close();
    await tick();
    expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
    expect(start).toHaveBeenCalledOnce();
    await openSession("a");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("Run the tests");
  });

  test.each(["listening", "writing"])("ends a conversation while %s", async (stage) => {
    const { speak, tick, stop, send, close } = await withTray(platform);
    fireEvent.click(talk());
    await waitFor(() => expect(phase()).toBe("listening"));
    const speech = joined(hush(600), voice(1200), hush(1200));
    if (stage === "writing") await speak(speech);
    expect(phase()).toBe(stage);
    close();
    await speak(speech);
    await tick();
    expect(send).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  });
});

test("spoken follow-ups switch from waiting to sending at once during the same turn", async () => {
  vi.spyOn(answeringAgent, "reply").mockReturnValue([]);
  writeSavedSetting("sessions.waitForEnd", true);
  const { send, tick, speak, user } = await setup();
  const say = async () => {
    await speak(joined(hush(600), voice(1200), hush(1200)));
    await tick();
  };
  await user.click(talk());
  await waitFor(() => expect(phase()).toBe("listening"));
  await say();
  await waitFor(() => expect(send).toHaveBeenNthCalledWith(1, "a", "Run the tests", "start"));
  await say();
  await waitFor(() => expect(send).toHaveBeenNthCalledWith(2, "a", "Run the tests", "queue"));
  act(() => writeSavedSetting("sessions.waitForEnd", false));
  await say();
  await waitFor(() => expect(send).toHaveBeenNthCalledWith(3, "a", "Run the tests", "steer"));
});

test.each(["before", "after"])(
  "a disconnect %s acceptance delivers spoken words once",
  async (when) => {
    const server = createAgentSource({ sessions: [session("a")], features: [messageKeysFeature] });
    const { user, speak, tick } = await setup({ server });
    server.send.mockImplementation(async (id, text, _delivery, _files, _again, key) => {
      const first = server.send.mock.calls.length === 1;
      if ((!first || when === "after") && key) {
        server.write(id, { id: key, kind: "user", text, time: Date.now() });
      }
      if (!first) return done();
      server.disconnect();
      return failed(appFailures.connection_lost);
    });
    await user.click(talk());
    await waitFor(() => expect(phase()).toBe("listening"));
    await speak(joined(hush(600), voice(1200), hush(1200)));
    await tick();
    await waitFor(() => expect(server.send).toHaveBeenCalledOnce());
    await act(async () => server.reconnect());
    await waitFor(() => expect(server.send).toHaveBeenCalledTimes(2));
    const keys = server.send.mock.calls.map((call) => call[5]);
    expect(keys).toEqual([expect.any(String), keys[0]]);
    const page = await server.fetchTimeline("a");
    expect(
      page.items.filter((item) => item.kind === "user" && item.text === "Run the tests"),
    ).toHaveLength(1);
  },
);

test.each(["here", "elsewhere", "after an edit elsewhere"])(
  "removing an uncertain spoken message %s lets the next one go out",
  async (where) => {
    const server = createAgentSource({ sessions: [session("a")], features: [] });
    const { user, speak, tick, pieces } = await setup({ server });
    server.send.mockResolvedValueOnce(failed(appFailures.timeout));
    await user.click(talk());
    await waitFor(() => expect(phase()).toBe("listening"));
    await speak(joined(hush(600), voice(1200), hush(1200)));
    await tick();
    await screen.findByRole("button", { name: "Send again" }, { timeout: 5000 });
    if (where === "here") await user.click(screen.getByRole("button", { name: "Remove" }));
    else {
      const machine = machineOf(server.getConnection());
      const place = { machine, session: "a" };
      const key = "whaleshark.unsent." + JSON.stringify([machine, "a"]);
      const sync = () =>
        act(async () => {
          window.dispatchEvent(new StorageEvent("storage", { key }));
        });
      if (where === "after an edit elsewhere") {
        const message = readUnsent(place).messages[0]!;
        writeUnsent(place, [
          { ...message, key: newKey(), originalKey: message.key, text: "Edited" },
        ]);
        await sync();
        expect(phase()).toBe("working");
      }
      writeUnsent(place, []);
      await sync();
    }
    pieces[0] = "Only this";
    await speak(joined(hush(600), voice(1200), hush(1200)));
    await tick();
    expect(server.send.mock.calls.map((call) => call[1])).toEqual(["Run the tests", "Only this"]);
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("");
  },
);

test("a rejected spoken message returns to the message box", async () => {
  const { user, send, speak, tick, pieces } = await setup();
  await user.type(screen.getByLabelText("Message"), " ");
  send.mockResolvedValueOnce(failed("Message refused."));
  await user.click(talk());
  await waitFor(() => expect(phase()).toBe("listening"));
  await speak(joined(hush(600), voice(1200), hush(1200)));
  await tick();
  expect(await within(panel()).findByText("Message refused.")).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("Run the tests");
  pieces[0] = "Then fix them";
  await speak(joined(hush(600), voice(1200), hush(1200)));
  await tick();
  expect(send).toHaveBeenCalledOnce();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
    "Run the tests\nThen fix them",
  );
});

test("a conversation sends what is said, takes the timeline to its end, reads the answer and ends on Escape; the panel takes the focus, mute and pause work, the dictation shortcut opens no second microphone, and End returns to the message box", async () => {
  const { send, start, stop, tick, speak, user } = await setup();
  const region = screen.getByRole("region", { name: "Conversation" });
  scrollable(region);
  region.scrollTop = 1500;
  fireEvent.scroll(region);
  fireEvent.wheel(region, { deltaY: -100 });
  region.scrollTop = 300;
  fireEvent.scroll(region);
  expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

  await act(async () => {
    fireEvent.click(talk());
  });
  await waitFor(() => expect(phase()).toBe("listening"));
  expect(start.mock.calls[0]![4]).toBe(true);
  expect(within(panel()).getByText("Listening")).toBeTruthy();
  expect(panel().querySelector("[data-sound-bars]")).not.toBeNull();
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

  start.mockClear();
  stop.mockClear();
  await user.click(talk());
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

test("a conversation starts once the dictation still going elsewhere has its last words", async () => {
  const { source, start, tick } = await setup();
  act(() => source.put({ sessions: [session("b")] }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
  });
  await openSession("b");
  const item = talk();
  await act(async () => {
    fireEvent.click(item);
  });
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  await tick();
  await waitFor(() => expect(phase()).toBe("listening"));
  expect(start).toHaveBeenCalledTimes(2);
  await openSession("a");
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("Run the tests");
});

test("leaving the session ends the conversation and closes the microphone", async () => {
  const { stop, user } = await setup();
  await user.click(talk());
  await waitFor(() => expect(phase()).toBe("listening"));
  await user.click(screen.getByRole("button", { name: /New session/ }));
  await waitFor(() => expect(stop).toHaveBeenCalled());
  await openSession("a");
  expect(await within(panel()).findByText(leftNote)).toBeTruthy();
  await user.click(within(panel()).getByRole("button", { name: "Close" }));
  expect(talk()).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
});

test("without a speech model, its button opens one sheet, and focus comes back when it closes", async () => {
  const { user } = await setup({ model: "absent" });
  await user.click(talk());
  const sheet = screen.getByRole("dialog", { name: "Talk with the agent" });
  expect(within(sheet).getByRole("button", { name: "Download and start" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(talk()));
});

test("without a voice, its button leads to the Read aloud settings", async () => {
  vi.stubGlobal("speechSynthesis", undefined);
  const { user } = await setup();
  await user.click(talk());
  expect(getOverlays().settings).toBe("read-aloud");
});

test("a voice conversation sends the other computer's project words to dictation", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  let chunk!: (samples: Int16Array) => void;
  const here = createMockDictationSource({
    ticker: () => () => {},
    microphone: {
      start: async (_device, emit) => {
        chunk = emit;
        return async () => {};
      },
      inputs: async () => [],
      watchInputs: () => () => {},
    },
  });
  const remote = "000000000001";
  const there = workspace.tools.get(remote)!.dictation;
  workspace.tools.get("local")!.dictation = here;
  const term = { term: "pytest", heardAs: ["pie test"] };
  await there.addTerm({ project: "whaleshark", ...term });
  const begin = vi.spyOn(here, "begin");
  await openSession(remote + "/s09");
  await user.click(talk());
  await waitFor(() => expect(chunk).toBeDefined());
  await act(async () => {
    for (const piece of chunks(joined(hush(600), voice(1200)))) chunk(piece);
  });
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]![1]).toMatchObject({ engine: "local", terms: [term] });
  expect(begin.mock.calls[0]![1]).not.toHaveProperty("project");
});

test("an offline cloud voice leads to its key computer even without a local model", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const offline = "000000000002";
  await workspace.tools.get("local")!.readAloud.deleteModel();
  const voice = workspace.tools.get(offline)!.readAloud;
  const down = { status: "unavailable", reason: "not-connected" } as const;
  voice.status = () => down;
  writeSavedSetting("readAloud.with", "cloud");
  writeSavedSetting("readAloud.cloudComputer", offline);
  await openSession("local/s01");
  await user.click(talk());
  const page = within(await screen.findByRole("group", { name: "Read aloud" }));
  expect(
    page.getByText("vps-eu is not connected. It holds the key for the speech service."),
  ).toBeTruthy();
  expect(page.getByRole("button", { name: "Connect" })).toBeTruthy();
});

describe("on the New session page", () => {
  async function setupNew() {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    act(() => showView({ kind: "usage" }));
    const ticks = new Set<() => void>();
    let chunk: (samples: Int16Array) => void = () => {};
    const stop = vi.fn(async () => {});
    const start = vi.fn<Microphone["start"]>(async (_device, emit) => {
      chunk = emit;
      return stop;
    });
    const pieces = ["Fix the build"];
    workspace.tools.get("local")!.dictation = createMockDictationSource({
      pieces,
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
      microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
    });
    act(() => showView({ kind: "new" }));
    const local = workspace.source.forMachine!("local");
    const create = local.startSession.bind(local);
    const starting = vi.spyOn(local, "startSession");
    const send = vi.spyOn(workspace.source.forMachine!("local"), "send");
    const speak = (samples = joined(hush(600), voice(1200), hush(1200))) =>
      act(async () => {
        for (const piece of chunks(samples)) chunk(piece);
      });
    const tick = () =>
      act(async () => {
        for (const run of ticks) run();
      });
    const say = async () => {
      await speak();
      await tick();
    };
    await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
    await waitFor(() => expect(phase()).toBe("listening"));
    return { user, start, stop, starting, say, speak, tick, pieces, send, create };
  }

  test("a spoken worktree request can skip a failed fetch until the draft changes", async () => {
    const { user, starting, say } = await setupNew();
    await user.type(screen.getByLabelText("Message"), " ");
    await user.click(screen.getByRole("combobox", { name: "Folder or worktree" }));
    await user.click(await screen.findByRole("option", { name: "In a new worktree" }));
    starting.mockResolvedValueOnce({
      outcome: "not-started",
      failure: { message: "Fetch failed", code: "fetch_failed" },
    });
    await say();
    expect(starting.mock.calls[0]?.[0].worktree?.base).toMatchObject({
      kind: "remote",
      fetch: true,
    });
    expect(await screen.findByText("Start without fetching")).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("Fix the build");
    await user.type(screen.getByRole("textbox", { name: "Message" }), " again");
    expect(screen.queryByText("Start without fetching")).toBeNull();
  });

  test.each([
    ["Send", true],
    ["Send", false],
    ["Start without fetching", true],
    ["Start without fetching", false],
  ] as const)(
    "speech follows a manual start retry with %s, success %s",
    async (button, success) => {
      const { user, starting, say, tick, pieces, send, create } = await setupNew();
      if (button === "Start without fetching") {
        await user.click(screen.getByRole("combobox", { name: "Folder or worktree" }));
        await user.click(await screen.findByRole("option", { name: "In a new worktree" }));
      }
      const retry = deferred<void>();
      const refused = {
        outcome: "not-started",
        failure: { code: "fetch_failed", message: "Try again." },
      } as const;
      starting.mockResolvedValueOnce(refused).mockImplementationOnce(async (request) => {
        await retry.promise;
        return success ? create(request) : refused;
      });
      await say();
      await user.click(await screen.findByRole("button", { name: button }));
      await waitFor(() => expect(starting).toHaveBeenCalledTimes(2));
      pieces[0] = "Then test it";
      await say();
      await act(async () => retry.resolve());
      if (success) await waitFor(() => expect(currentView(getHistory()).kind).toBe("session"));
      await tick();
      const draft = draftFor(newSessionKey, "local");
      if (success) {
        expect(draft.read().text).toBe("");
        expect(send.mock.calls.map((call) => call[1])).toEqual(["Then test it"]);
      } else {
        expect(draft.read().text).toBe("Fix the build\nThen test it");
        expect(send).not.toHaveBeenCalled();
      }
    },
  );

  test.each(["speaking", "writing", "finished", "refused"])(
    "a manual retry keeps follow-up speech when %s",
    async (stage) => {
      const { user, starting, say, speak, tick, pieces, send, create } = await setupNew();
      const retry = deferred<void>();
      starting
        .mockResolvedValueOnce({
          outcome: "not-started",
          failure: { code: "server_error", message: "Try again." },
        })
        .mockImplementationOnce(async (request) => {
          await retry.promise;
          const created = await create(request);
          if (stage === "refused" && created.outcome !== "not-started")
            return {
              outcome: "not-sent",
              session: created.session,
              failure: { message: "Declined" },
            };
          return created;
        });
      await say();
      pieces[0] = "Then test it";
      if (stage === "speaking") await speak(joined(hush(600), voice(800)));
      else if (stage !== "refused") await speak();
      await user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(starting).toHaveBeenCalledTimes(2));
      if (stage === "finished") await tick();
      if (stage === "refused") await say();
      await act(async () => retry.resolve());
      await waitFor(() => expect(currentView(getHistory()).kind).toBe("session"));
      if (stage === "speaking") await speak(joined(voice(800), hush(1200)));
      await tick();
      if (stage === "refused") {
        expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
          "Fix the build\nThen test it",
        );
        expect(send).not.toHaveBeenCalled();
      } else expect(send.mock.calls.map((call) => call[1])).toEqual(["Then test it"]);
    },
  );

  test("the first thing said starts the session, and the conversation goes on there", async () => {
    const { start, starting, say } = await setupNew();
    expect(starting).not.toHaveBeenCalled();
    await say();
    await waitFor(() => expect(starting).toHaveBeenCalledOnce());
    expect(starting.mock.calls[0]![0]).toMatchObject({ text: "Fix the build" });
    await waitFor(() => expect(currentView(getHistory()).kind).toBe("session"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(["working", "speaking", "listening"]).toContain(phase());
    expect(within(panel()).queryByText(leftNote)).toBeNull();
  });

  test("speech during the first transcription follows the new session", async () => {
    const { starting, speak, tick, pieces, send } = await setupNew();
    await speak();
    await speak();
    await tick();
    await waitFor(() => expect(currentView(getHistory()).kind).toBe("session"));
    pieces[0] = "Then test it";
    await tick();
    expect(starting).toHaveBeenCalledOnce();
    expect(starting.mock.calls[0]![0]).toMatchObject({ text: "Fix the build" });
    expect(send).toHaveBeenCalledOnce();
    const [id, text] = send.mock.calls[0]!;
    expect(currentView(getHistory())).toEqual({ kind: "session", id });
    expect(text).toBe("Then test it");
  });

  test("speech spanning the opening of the session keeps the same microphone", async () => {
    const { start, stop, speak, tick, pieces, send } = await setupNew();
    await speak();
    await speak(joined(hush(600), voice(800)));
    await tick();
    await waitFor(() => expect(currentView(getHistory()).kind).toBe("session"));
    expect(stop).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledOnce();
    pieces[0] = "Then test it";
    await speak(joined(voice(800), hush(1200)));
    await tick();
    expect(send.mock.calls.map((call) => call[1])).toEqual(["Then test it"]);
    act(() => showView({ kind: "usage" }));
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  test("a session that does not start is said, and the conversation listens on", async () => {
    const { starting, say, pieces } = await setupNew();
    starting.mockResolvedValueOnce({
      outcome: "not-started",
      failure: { code: "server_error", message: "The agent is not there." },
    });
    await say();
    expect(await within(panel()).findByText("The agent is not there.")).toBeTruthy();
    expect(phase()).toBe("listening");
    expect(currentView(getHistory()).kind).toBe("new");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    expect(field.value).toBe("Fix the build");
    pieces[0] = "Then test it";
    await say();
    expect(field.value).toBe("Fix the build\nThen test it");
    expect(starting).toHaveBeenCalledOnce();
  });

  test("leaving the page ends it without starting anything", async () => {
    const { starting, stop } = await setupNew();
    act(() => showView({ kind: "usage" }));
    await waitFor(() => expect(stop).toHaveBeenCalled());
    act(() => showView({ kind: "new" }));
    expect(await screen.findByRole("button", { name: "Voice conversation" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Voice conversation" })).toBeNull();
    expect(starting).not.toHaveBeenCalled();
  });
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

  test("a cancelled finish settles without another server event", async () => {
    const { source, cancel } = dictation();
    cancel.mockResolvedValue({ ok: true, value: undefined });
    const transcription = dictationTranscriber(source, "Workstation", () => ({})).begin();
    transcription.audio(new Int16Array(4));
    const done = vi.fn();
    void transcription.finish().then(done);
    await settle();
    transcription.cancel();
    await settle();
    expect(done).toHaveBeenCalledWith("");
  });

  test("the transcriber fails when the computer that writes the words goes away before they came", async () => {
    const { source } = dictation();
    let status = source.state();
    const listeners = new Set<() => void>();
    const elsewhere = {
      ...source,
      state: () => status,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const transcription = dictationTranscriber(elsewhere, "Workstation", () => ({})).begin();
    transcription.audio(new Int16Array(4));
    const text = transcription.finish();
    await settle();
    status = { status: "unavailable", reason: "not-connected" };
    for (const listener of listeners) listener();
    await expect(text).rejects.toThrow("Lost the connection to Workstation.");
    expect(listeners.size).toBe(0);
  });

  test("the transcriber has ten pieces on the way at once, in order, and finishes after the last", async () => {
    const { source, tick } = dictation();
    const arrived: (() => void)[] = [];
    const sent: number[] = [];
    const finish = vi.spyOn(source, "finish");
    vi.spyOn(source, "audio").mockImplementation(({ seq }) => {
      sent.push(seq);
      return new Promise((resolve) => arrived.push(() => resolve({ ok: true, value: undefined })));
    });
    const transcription = dictationTranscriber(source, "Workstation", () => ({})).begin();
    for (let piece = 0; piece < 12; piece++) transcription.audio(new Int16Array(4));
    await settle();
    expect(sent).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const text = transcription.finish();
    arrived.shift()!();
    await settle();
    expect(sent.at(-1)).toBe(10);
    for (const arrive of arrived.splice(0)) arrive();
    await settle();
    expect(sent).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(finish).not.toHaveBeenCalled();
    arrived.shift()!();
    await settle();
    expect(finish).toHaveBeenCalledOnce();
    await tick();
    await text;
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
    function player(error?: string) {
      const ends: (() => void)[] = [];
      const synthesis = {
        getVoices: () => [{ voiceURI: "v1", default: true, localService: true }],
        speak(utterance: Utterance) {
          if (error) utterance.onerror?.({ error });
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
      return {
        made,
        mouth: playerMouth(made, "s1", () => ({ from: deviceVoice, voice: null, speed: 1 })),
        ends,
      };
    }
    const { made, mouth, ends } = player();
    const done = mouth.say([{ text: "All green.", leaf: 0 }], "a1");
    await settle();
    ends.shift()!();
    expect(await done).toBe("done");
    const stopped = mouth.say([{ text: "Long. Answer.", leaf: 0 }]);
    await settle();
    mouth.stop();
    expect(await stopped).toBe("stopped");
    const interrupted = mouth.say([{ text: "Allow it?", leaf: 0 }]);
    await settle();
    made.stop();
    expect(await interrupted).toBe("stopped");
    expect(await player("interrupted").mouth.say([{ text: "Allow it?", leaf: 0 }])).toBe("stopped");
    expect(await player("synthesis-failed").mouth.say([{ text: "Hello.", leaf: 0 }])).toEqual({
      failure: "This device could not say it.",
    });
  });
});

test("only readable selections in a finished answer start at the selected occurrence and continue", async () => {
  const { user } = startApp({
    sessions: [session("a")],
    timelines: {
      a: [
        userItem(1, "My question"),
        agentItem(2, "~~~\nskipped\n~~~\n\n**Again** and *Again* here.\n\nLast paragraph."),
        agentItem(3, "Still writing", { streaming: true }),
      ],
    },
  });
  await openSession("a");
  const draft = await screen.findByLabelText<HTMLTextAreaElement>("Message");
  await user.type(draft, "Unsent");
  const action = () => screen.queryByRole("button", { name: "Read from here" });
  for (const words of ["My question", "skipped", "Still writing"]) {
    markWords((await screen.findAllByText(words))[0]!);
    expect(action()).toBeNull();
  }
  const repeats = await screen.findAllByText("Again");
  markWords(repeats[1]!);
  await user.click(action()!);
  expect(spoken).toEqual(["Again here."]);
  expect(draft.value).toBe("Unsent");
  expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
  await act(async () => ending.shift()?.());
  expect(spoken.at(-1)).toBe("Last paragraph.");
  expect(document.querySelector("[data-reading]")?.textContent).toBe("Last paragraph.");
  await act(async () => ending.shift()?.());
  expect(document.querySelector("[data-reading]")).toBeNull();
});

test.each(["opening a search result", "sending a message"])(
  "%s suspends following while the next paragraph is read and marked",
  async (action) => {
    const chat = session("a");
    const { user, source } = startApp({
      sessions: [chat],
      timelines: { a: [userItem(1, "My question"), agentItem(2, "First.\n\nSecond.")] },
    });
    await openSession("a");
    await user.click(await screen.findByRole("button", { name: "Read aloud" }));
    expect(spoken).toEqual(["First."]);
    if (action === "opening a search result") {
      act(() => openSessionAt(source, chat, 1));
      expect(document.querySelector("[data-target]")?.textContent).toContain("My question");
    } else {
      await user.type(screen.getByLabelText("Message"), "More{Enter}");
      expect(source.send).toHaveBeenCalledOnce();
    }
    const next = screen.getByText("Second.");
    const scroll = vi.fn();
    next.scrollIntoView = scroll;
    await act(async () => ending.shift()?.());
    expect(spoken).toEqual(["First.", "Second."]);
    expect(document.querySelector("[data-reading]")).toBe(next);
    expect(scroll).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Follow reading" }));
    expect(scroll).toHaveBeenCalledOnce();
  },
);

test("reading the last paragraph allows a selection ending just beyond the answer", async () => {
  const { user } = startApp({
    sessions: [session("a")],
    timelines: { a: [agentItem(1, "First.\n\nLast paragraph."), userItem(2, "Another message")] },
  });
  await openSession("a");
  const last = await screen.findByText("Last paragraph.");
  const other = await screen.findByText("Another message");
  markWords(last, other);
  expect(screen.queryByRole("button", { name: "Read from here" })).toBeNull();
  const range = document.createRange();
  range.getBoundingClientRect = () => new DOMRect();
  range.setStart(last, 0);
  range.setEndAfter(last.closest("[data-body]")!);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent(document, new Event("selectionchange"));
  const bar = await screen.findByRole("toolbar", { name: "Selected words" });
  await user.click(within(bar).getByRole("button", { name: "Read from here" }));
  expect(spoken).toEqual(["Last paragraph."]);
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

  const replySession = "000000000001/s06";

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

  test("page keys on the focused playback button suspend following but Space does not", async () => {
    const { user, button } = await openReply();
    await user.click(button);
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(button, { key: " " });
    expect(screen.queryByRole("button", { name: "Follow reading" })).toBeNull();
    fireEvent.keyDown(button, { key: "PageUp" });
    expect(screen.getByRole("button", { name: "Follow reading" })).toBeTruthy();
  });

  test("a selection starts reading, paused words stay marked and following can be restored separately", async () => {
    const marks = new Map<string, { range: Range }>();
    vi.stubGlobal(
      "Highlight",
      class {
        range: Range;
        constructor(range: Range) {
          this.range = range;
          range.getBoundingClientRect = () => new DOMRect(0, 800, 45, 20);
        }
      },
    );
    vi.stubGlobal(
      "CSS",
      Object.assign(Object.create(globalThis.CSS ?? null), { highlights: marks }),
    );
    const { button, user } = await openReply();
    const article = button.closest("article")!;
    const leaf = article.querySelector("[data-body] [data-leaf]")!;
    const original = leaf.textContent;
    markWords(leaf);
    const toolbar = await screen.findByRole("toolbar", { name: "Selected words" });
    expect(within(toolbar).getByRole("button", { name: "Copy" })).toBeTruthy();
    await user.click(within(toolbar).getByRole("button", { name: "Read from here" }));
    expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
    await waitFor(() => expect(marks.get("spoken-word")?.range.toString()).toBeTruthy());
    expect(leaf.textContent).toBe(original);
    const player = within(screen.getByRole("group", { name: "Reading aloud" }));
    await user.click(player.getByRole("button", { name: "Pause" }));
    const range = marks.get("spoken-word")!.range;
    const region = screen.getByRole("region", { name: "Conversation" });
    const scroll = vi.fn();
    region.scrollBy = scroll;
    vi.spyOn(region, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
    fireEvent.wheel(region);
    expect(scroll).not.toHaveBeenCalled();
    expect(marks.get("spoken-word")!.range.toString()).toBe(range.toString());
    await user.click(player.getByRole("button", { name: "Follow reading" }));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ top: 610 }));
    expect(player.queryByRole("button", { name: "Follow reading" })).toBeNull();
    expect(player.getByText("Paused")).toBeTruthy();
    const block = article.querySelector("[data-reading]")!;
    const caret = Object.getOwnPropertyDescriptor(document, "caretPositionFromPoint");
    Object.defineProperty(document, "caretPositionFromPoint", {
      configurable: true,
      value: () => ({ offsetNode: range.startContainer, offset: range.startOffset }),
    });
    try {
      fireEvent.pointerMove(block);
      expect(marks.get("reading-pointer")?.range.toString()).toBe(range.toString());
      fireEvent.pointerDown(block, { clientX: 2, buttons: 1 });
      fireEvent.pointerMove(block, { clientX: 50, buttons: 1 });
      fireEvent.pointerUp(block);
      fireEvent.click(block);
      expect(FakeAudioContext.made).toHaveLength(1);
      fireEvent.pointerDown(block);
      markWords(block);
      fireEvent.click(block);
      expect(FakeAudioContext.made).toHaveLength(1);
      document.getSelection()?.removeAllRanges();
      fireEvent.keyDown(region, { key: "PageUp" });
      expect(player.getByRole("button", { name: "Follow reading" })).toBeTruthy();
      fireEvent.click(block);
      expect(player.queryByRole("button", { name: "Follow reading" })).toBeNull();
      expect(FakeAudioContext.made).toHaveLength(2);
      expect(marks.has("spoken-word")).toBe(false);
      await waitFor(() => expect(marks.get("spoken-word")?.range.toString()).toBeTruthy());
      await user.click(player.getByRole("button", { name: "Stop" }));
      expect(marks.size).toBe(0);
      expect(article.querySelector("[data-reading]")).toBeNull();
    } finally {
      if (caret) Object.defineProperty(document, "caretPositionFromPoint", caret);
      else Reflect.deleteProperty(document, "caretPositionFromPoint");
    }
  });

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
    await user.click(screen.getByRole("button", { name: /Jump to latest/ }));
    expect(within(player).getByRole("button", { name: "Follow reading" })).toBeTruthy();
    expect(document.querySelector("[data-reading]")).not.toBeNull();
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

  test("the settings pages choose where the voice comes from, the voice, the speed and code blocks, then the pause and how much of an answer is read, and a bad saved value falls back to the defaults", async () => {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    act(() => openSettings("read-aloud"));
    const page = await screen.findByRole("group", { name: "Read aloud" });
    await within(page).findByText("Kokoro 82M · 103 MB · Apache-2.0");
    expect(within(page).getByRole("combobox", { name: "Computer" }).textContent).toContain(
      "workstation",
    );
    expect(within(page).getByRole("combobox", { name: "Voice" }).textContent).toContain("Heart");
    await user.click(within(page).getByRole("switch", { name: "Skip code blocks" }));
    expect(readSavedSetting("readAloud.skipCode")).toBe(false);
    await user.click(within(page).getByRole("combobox", { name: "Voice" }));
    await user.click(await screen.findByRole("option", { name: /Michael/ }));
    expect(readSavedSetting("readAloud.modelVoice")).toBe("am_michael");
    await user.click(within(page).getByRole("button", { name: "Play a sample" }));
    expect(await within(page).findByRole("button", { name: "Stop" })).toBeTruthy();
    await user.click(within(page).getByRole("button", { name: "Remove" }));
    expect(await within(page).findByRole("button", { name: "Download" })).toBeTruthy();

    act(() => openSettings("conversation"));
    const conversation = await screen.findByRole("group", { name: "Voice conversation" });
    await user.click(
      within(conversation).getByRole("combobox", { name: "Pause that ends a message" }),
    );
    await user.click(await screen.findByRole("option", { name: "1.8 seconds" }));
    await user.click(within(conversation).getByRole("combobox", { name: "Read answers" }));
    await user.click(await screen.findByRole("option", { name: "Only the first part" }));
    expect(readSavedSetting("conversation.pause")).toBe(1800);
    expect(readSavedSetting("conversation.read")).toBe("first");
  });
});

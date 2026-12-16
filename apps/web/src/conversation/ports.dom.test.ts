import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import type { Microphone } from "../dictation/microphone";
import { changeChoice, deviceVoice } from "../read-aloud/choice";
import { createPlayer } from "../read-aloud/player";
import { dictationTranscriber, microphoneEars, playerMouth } from "./ports";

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
  const audio = vi.spyOn(source, "audio");
  const cancel = vi.spyOn(source, "cancel");
  const tick = async () => {
    for (const run of ticks) run();
    await settle();
  };
  return { source, audio, cancel, tick };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

describe("the transcriber", () => {
  test("sends audio in order, also what came before the dictation began, and joins the pieces", async () => {
    const { source, audio, tick } = dictation();
    const transcription = dictationTranscriber(source, "Workstation", () => ({})).begin();
    transcription.audio(new Int16Array(4));
    await settle();
    await tick();
    transcription.audio(new Int16Array(6));
    const text = transcription.finish();
    await settle();
    await tick();
    expect(await text).toBe("Check the build");
    expect(audio.mock.calls.map(([chunk]) => chunk.seq)).toEqual([0, 1]);
  });

  test("a busy dictation fails with where it is in use", async () => {
    const { source } = dictation({ busy: true });
    const transcription = dictationTranscriber(source, "Workstation", () => ({})).begin();
    transcription.audio(new Int16Array(4));
    await expect(transcription.finish()).rejects.toThrow("Dictation is in use on Workstation");
  });

  test("cancel stops the dictation and sends no more audio", async () => {
    const { source, audio, cancel } = dictation();
    const transcription = dictationTranscriber(source, "Workstation", () => ({})).begin();
    await settle();
    transcription.cancel();
    transcription.audio(new Int16Array(4));
    await settle();
    expect(cancel).toHaveBeenCalledOnce();
    expect(audio).not.toHaveBeenCalled();
  });
});

describe("the ears", () => {
  test("open the microphone with echo cancellation, and say why when it cannot", async () => {
    const stop = vi.fn(async () => {});
    const start = vi.fn<Microphone["start"]>(async () => stop);
    const microphone: Microphone = { start, inputs: async () => [], watchInputs: () => () => {} };
    const close = await microphoneEars(microphone, {}).open(vi.fn(), vi.fn());
    expect(start.mock.calls[0]![4]).toBe(true);
    close();
    expect(stop).toHaveBeenCalledOnce();
    const blocked: Microphone = {
      ...microphone,
      start: async () => {
        throw new DOMException("No", "NotFoundError");
      },
    };
    await expect(microphoneEars(blocked, {}).open(vi.fn(), vi.fn())).rejects.toThrow(
      "No microphone found.",
    );
  });
});

describe("the mouth", () => {
  function speech({ fail = false } = {}) {
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    const ends: (() => void)[] = [];
    const said: string[] = [];
    const synthesis = {
      getVoices: () => [{ voiceURI: "v1", default: true, localService: true }],
      speak(utterance: Utterance) {
        said.push(utterance.text);
        if (fail) utterance.onerror?.({ error: "synthesis-failed" });
        else ends.push(() => utterance.onend?.());
      },
      cancel: () => {
        for (const end of ends.splice(0)) end();
      },
      pause() {},
      resume() {},
    } as unknown as SpeechSynthesis;
    return { synthesis, ends, said };
  }

  test("says it with the chosen voice, and tells done, stopped and a failure apart", async () => {
    changeChoice({ from: deviceVoice });
    const { synthesis, ends, said } = speech();
    const player = createPlayer({
      sourceFor: () => undefined,
      output: () => null,
      speech: () => synthesis,
    });
    const mouth = playerMouth(player, "s1");
    const done = mouth.say([{ text: "All green.", leaf: 0 }], "a1");
    expect(player.state().target).toEqual({ session: "s1", item: "a1" });
    await settle();
    ends.shift()!();
    expect(await done).toBe("done");
    expect(said).toEqual(["All green."]);
    const stopped = mouth.say([{ text: "Long. Answer.", leaf: 0 }]);
    await settle();
    mouth.stop();
    expect(await stopped).toBe("stopped");

    const failing = speech({ fail: true });
    const broken = playerMouth(
      createPlayer({
        sourceFor: () => undefined,
        output: () => null,
        speech: () => failing.synthesis,
      }),
      "s1",
    );
    expect(await broken.say([{ text: "Hello.", leaf: 0 }])).toEqual({
      failure: "This device could not say it.",
    });
  });
});

import type { Params } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { failed, ok } from "../sessions";
import { deviceVoice } from "./choice";
import { createNarrator } from "./narrator";
import type { ReadAloudSource } from "./source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const texts = ["One.", "Two.", "Three."];

afterEach(() => vi.unstubAllGlobals());

function fromModel(hasFailed = false) {
  const played: { onStart: () => void; onEnd: () => void }[] = [];
  const output = {
    play: vi.fn((_: Float32Array, onStart: () => void, onEnd: () => void) => {
      played.push({ onStart, onEnd });
    }),
    pause: vi.fn(),
    resume: vi.fn(),
    close: vi.fn(),
  };
  const start = vi.fn(async ({ text }: Params<"readAloud.start">) =>
    hasFailed
      ? failed("No room.", "failed")
      : ok({ reading: text, pieces: [{ start: 0, end: text.length }] }),
  );
  const source = {
    status: () => ({ status: "available", state: { voices: [{ id: "first" }] } }),
    start,
    next: async () => ok({ piece: 0, audio: "AAAA" }),
    stop: vi.fn(),
  } as unknown as ReadAloudSource;
  const onFailure = vi.fn();
  const narrator = createNarrator({
    texts,
    voice: { from: "m1", voice: null, speed: 1.2 },
    sourceFor: () => source,
    output: () => output,
    speech: () => undefined,
    onFailure,
  });
  return { narrator, played, output, start, onFailure };
}

test("a model says a sentence with the chosen speed, and makes the next one ahead", async () => {
  const { narrator, played, start } = fromModel();
  const onStart = vi.fn();
  let isSaid = false;
  void narrator.say(0, onStart).then(() => {
    isSaid = true;
  });
  await flush();
  expect(start.mock.calls.map(([params]) => params)).toEqual([
    { text: "One.", voice: "first", speed: 1.2 },
    { text: "Two.", voice: "first", speed: 1.2 },
  ]);
  played[0]!.onStart();
  expect(onStart).toHaveBeenCalledOnce();
  expect(isSaid).toBe(false);
  played[0]!.onEnd();
  await flush();
  expect(isSaid).toBe(true);
  void narrator.say(1, onStart);
  await flush();
  expect(start).toHaveBeenCalledTimes(3);
  expect(played).toHaveLength(2);
});

test("a sentence that is left off ends at once", async () => {
  const { narrator, output } = fromModel();
  const said = narrator.say(0, () => {});
  await flush();
  narrator.hush();
  await said;
  expect(output.close).toHaveBeenCalledOnce();
});

test("a failure is told once, and the film goes on without a voice", async () => {
  const { narrator, onFailure } = fromModel(true);
  await narrator.say(0, () => {});
  await narrator.say(1, () => {});
  expect(onFailure.mock.calls).toEqual([["No room."]]);
});

test("the voice of the device says it, sentence by sentence", async () => {
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      readonly text: string;
      constructor(text: string) {
        this.text = text;
      }
    },
  );
  const spoken: SpeechSynthesisUtterance[] = [];
  const speech = {
    getVoices: () => [{ voiceURI: "v", name: "V", lang: "en", localService: true, default: true }],
    speak: (utterance: SpeechSynthesisUtterance) => spoken.push(utterance),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } as unknown as SpeechSynthesis;
  const onFailure = vi.fn();
  const narrator = createNarrator({
    texts: ["Hello there. This is it."],
    voice: { from: deviceVoice, voice: "v", speed: 1.5 },
    sourceFor: () => undefined,
    output: () => null,
    speech: () => speech,
    onFailure,
  });
  const said = narrator.say(0, () => {});
  for (let count = 1; count <= spoken.length; count++) {
    expect(spoken[count - 1]!.rate).toBe(1.5);
    spoken[count - 1]!.onend!(null as never);
    await flush();
  }
  await said;
  expect(spoken.map(({ text }) => text).join(" ")).toBe("Hello there. This is it.");
  expect(onFailure).not.toHaveBeenCalled();
});

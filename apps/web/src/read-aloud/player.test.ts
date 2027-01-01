import type { Params, Result } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions";
import { deviceVoice } from "./choice";
import {
  createPlayer,
  decodePcm,
  noDeviceVoice,
  piecesAhead,
  sentencesOf,
  webAudioOutput,
  type AudioOutput,
} from "./player";
import { spokenUnits } from "./speech";
import type { ReadAloudSource } from "./source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeOutput() {
  const queued: {
    onStart: () => void;
    onEnd: () => void;
    progress: (fraction: number) => void;
    length: number;
  }[] = [];
  const output = {
    queued,
    play: vi.fn(
      (
        samples: Float32Array,
        onStart: () => void,
        onEnd: () => void,
        progress: (fraction: number) => void = vi.fn(),
      ) => {
        queued.push({ onStart, onEnd, progress, length: samples.length });
      },
    ),
    pause: vi.fn(),
    resume: vi.fn(),
    close: vi.fn(),
  };
  return output;
}

function fakeSource(options: { fail?: string } = {}) {
  const asked: Params<"readAloud.next">[] = [];
  const stopped: string[] = [];
  let reading = 0;
  const start = vi.fn(({ text }: Params<"readAloud.start">) => {
    const pieces = [];
    let at = 0;
    for (const line of text.split("\n")) {
      pieces.push({ start: at, end: at + line.length });
      at += line.length + 1;
    }
    return Promise.resolve(ok({ reading: "r" + ++reading, pieces }));
  });
  const source: ReadAloudSource = {
    sample: false,
    status: () => ({
      status: "available",
      state: {
        model: { id: "m", name: "M", bytes: 1, licence: "MIT", download: { state: "ready" } },
        voices: [{ id: "first", name: "First", language: "English" }],
        engine: { state: "ready" },
      },
    }),
    subscribe: () => () => {},
    download: () => Promise.resolve(ok(undefined)),
    cancelDownload: () => Promise.resolve(ok(undefined)),
    deleteModel: () => Promise.resolve(ok(undefined)),
    configure: () => Promise.resolve(ok(undefined)),
    setKey: () => Promise.resolve(ok(undefined)),
    removeKey: () => Promise.resolve(ok(undefined)),
    consent: () => Promise.resolve(ok(undefined)),
    cloudModels: () => Promise.resolve(ok({ models: [] })),
    cloudVoices: () => Promise.resolve(ok({ voices: [] })),
    start,
    next: vi.fn((params: Params<"readAloud.next">): Promise<Outcome<Result<"readAloud.next">>> => {
      asked.push(params);
      if (options.fail) return Promise.resolve(failed(options.fail, "failed"));
      const piece = asked.filter((earlier) => earlier.reading === params.reading).length - 1;
      return Promise.resolve(ok({ piece, audio: "AAABAA==", last: false }));
    }),
    stop: (reading) => stopped.push(reading),
  };
  return { source, asked, stopped, start };
}

const units = ["One.", "Two.", "Three.", "Four.", "Five."].map((text, leaf) => ({ text, leaf }));
const target = { session: "s1", item: "i1" };

function setup(source: ReadAloudSource, speech?: SpeechSynthesis) {
  const output = fakeOutput();
  const player = createPlayer({
    sourceFor: (machine) => (machine === "local" ? source : undefined),
    output: (): AudioOutput => output,
    speech: () => speech,
  });
  return { player, output };
}

test("pieces play in order, a few made ahead, and the block heard is marked", async () => {
  const { source, asked, start } = fakeSource();
  const { player, output } = setup(source);
  player.play({ target, units, from: "local", voice: null, speed: 1 });
  expect(player.state()).toMatchObject({ status: "loading", target, units: 5 });
  await flush();
  expect(start).toHaveBeenCalledWith({
    text: "One.\nTwo.\nThree.\nFour.\nFive.",
    voice: "first",
    speed: 1,
  });
  expect(asked).toHaveLength(piecesAhead + 1);
  output.queued[0]!.onStart();
  expect(player.state()).toMatchObject({ status: "playing", unit: 0, leaf: 0 });
  output.queued[0]!.onEnd();
  await flush();
  expect(asked).toHaveLength(piecesAhead + 2);
  output.queued[1]!.onStart();
  expect(player.state()).toMatchObject({ unit: 1, leaf: 1 });
  player.setSpeed(1.5);
  output.queued[1]!.onEnd();
  await flush();
  expect(asked.at(-1)).toEqual({ reading: "r1", speed: 1.5 });
  for (let index = 2; index < units.length; index++) {
    output.queued[index]!.onStart();
    output.queued[index]!.onEnd();
    await flush();
  }
  expect(asked).toHaveLength(units.length);
  expect(player.state()).toMatchObject({ status: "idle", target: null, failure: null });
  expect(output.close).toHaveBeenCalled();
});

test("every part of a split paragraph keeps its highlight until the conclusion starts", async () => {
  const { source } = fakeSource();
  const { player, output } = setup(source);
  const paragraphs = [
    { text: "A sentence. ".repeat(1800).trim(), leaf: 2 },
    { text: "Done.", leaf: 4 },
  ];
  player.play({ target, units: paragraphs, from: "local", voice: null, speed: 1 });
  for (const unit of [0, 0, 1]) {
    await flush();
    const piece = output.queued.shift()!;
    piece.onStart();
    expect(player.state()).toMatchObject({ unit, units: 2, leaf: paragraphs[unit]!.leaf });
    piece.onEnd();
  }
});

test("a speed selected during startup reaches the first piece request", async () => {
  const { source, asked, start } = fakeSource();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  source.start = async (params) => {
    const reply = start(params);
    await pending;
    return reply;
  };
  const { player } = setup(source);
  player.play({ target, units, from: "local", voice: null, speed: 1 });
  expect(start.mock.calls[0]![0].speed).toBe(1);
  player.setSpeed(1.5);
  release();
  await flush();
  expect(asked[0]).toEqual({ reading: "r1", speed: 1.5 });
  expect(asked[1]).toEqual({ reading: "r1" });
});

test("after a long pause, a reading the server ended goes on from the next sentence", async () => {
  const { source, asked, start } = fakeSource();
  let expired = false;
  const next = source.next.bind(source);
  source.next = (params) =>
    expired && params.reading === "r1"
      ? Promise.resolve(failed("The reading has ended", "not_found"))
      : next(params);
  start.mockImplementationOnce(({ text }) => {
    const pieces = text.split("\n").map((line, index, lines) => {
      const at = lines.slice(0, index).join("\n").length + (index ? 1 : 0);
      return { start: at, end: at + line.length };
    });
    return Promise.resolve(ok({ reading: "r1", pieces }));
  });
  start.mockImplementation(({ text }) =>
    Promise.resolve(ok({ reading: "r2", pieces: [{ start: 0, end: text.length }] })),
  );
  const { player, output } = setup(source);
  player.play({
    target,
    units: spokenUnits("One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.", true),
    from: "local",
    voice: null,
    speed: 1,
  });
  await flush();
  output.queued[0]!.onStart();
  player.pause();
  expired = true;
  player.resume();
  output.queued[0]!.onEnd();
  await flush();
  expect(start).toHaveBeenLastCalledWith({ text: "Four.\nFive.", voice: "first", speed: 1 });
  expect(asked.at(-1)).toEqual({ reading: "r2" });
  output.queued.at(-1)!.onStart();
  expect(player.state()).toMatchObject({ status: "playing", unit: 3, failure: null });
  output.queued.at(-1)!.progress(0.9);
  expect(player.state()).toMatchObject({
    unit: 4,
    leaf: 4,
    word: { renderStart: 0, renderEnd: 4 },
  });
  player.stop();
});

test("pause, resume and stop reach the output and end the reading", async () => {
  const { source, stopped } = fakeSource();
  const { player, output } = setup(source);
  player.play({ target, units, from: "local", voice: "first", speed: 1 });
  await flush();
  output.queued[0]!.onStart();
  player.pause();
  expect(output.pause).toHaveBeenCalled();
  expect(player.state().status).toBe("paused");
  player.resume();
  expect(output.resume).toHaveBeenCalled();
  expect(player.state().status).toBe("playing");
  player.stop();
  expect(stopped).toEqual(["r1"]);
  expect(output.close).toHaveBeenCalled();
  expect(player.state()).toMatchObject({ status: "idle", target: null });
});

test("leaving another session keeps reading, and leaving its own stops it", async () => {
  const { source } = fakeSource();
  const { player } = setup(source);
  player.play({ target, units, from: "local", voice: null, speed: 1 });
  await flush();
  player.leave("s2");
  expect(player.state().status).toBe("loading");
  player.leave("s1");
  expect(player.state().status).toBe("idle");
});

test("a failure stops with its reason for the target, until dismissed", async () => {
  const { source } = fakeSource({ fail: "The voice failed" });
  const { player } = setup(source);
  player.play({ target, units, from: "local", voice: null, speed: 1 });
  await flush();
  expect(player.state()).toMatchObject({ status: "idle", target, failure: "The voice failed" });
  player.stop();
  expect(player.state()).toMatchObject({ target: null, failure: null });
  player.play({ target, units, from: "elsewhere", voice: null, speed: 1 });
  expect(player.state().failure).toBe("The connection that reads aloud is not available.");
});

test("this device's voice says each sentence in turn, at the chosen speed", async () => {
  const spoken: SpeechSynthesisUtterance[] = [];
  const speech = {
    getVoices: () => [{ voiceURI: "v1" }],
    speak: (utterance: SpeechSynthesisUtterance) => spoken.push(utterance),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } as unknown as SpeechSynthesis;
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      text: string;
      voice: unknown = null;
      rate = 1;
      onstart?: () => void;
      onend?: () => void;
      constructor(text: string) {
        this.text = text;
      }
    },
  );
  const { source } = fakeSource();
  const { player } = setup(source, speech);
  player.play({
    target,
    units: [{ text: "One. Two!", leaf: 3 }],
    from: deviceVoice,
    voice: "v1",
    speed: 1.25,
  });
  await flush();
  expect(spoken.map((utterance) => [utterance.text, utterance.rate])).toEqual([["One.", 1.25]]);
  spoken[0]!.onstart?.(new Event("start") as SpeechSynthesisEvent);
  expect(player.state()).toMatchObject({ status: "playing", leaf: 3 });
  spoken[0]!.onend?.(new Event("end") as SpeechSynthesisEvent);
  await flush();
  expect(spoken[1]!.text).toBe("Two!");
  spoken[1]!.onend?.(new Event("end") as SpeechSynthesisEvent);
  await flush();
  expect(player.state().status).toBe("idle");
  vi.unstubAllGlobals();
});

test("this device's voice stays on the device unless the person chose a network voice", async () => {
  const spoken: SpeechSynthesisUtterance[] = [];
  const voices = [
    { voiceURI: "online", default: true, localService: false },
    { voiceURI: "here", default: false, localService: true },
  ];
  const speech = {
    getVoices: () => voices,
    speak: (utterance: SpeechSynthesisUtterance) => spoken.push(utterance),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } as unknown as SpeechSynthesis;
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      text: string;
      voice: unknown = null;
      rate = 1;
      onstart?: () => void;
      onend?: () => void;
      constructor(text: string) {
        this.text = text;
      }
    },
  );
  const { source } = fakeSource();
  const { player } = setup(source, speech);
  player.play({
    target,
    units: [{ text: "One.", leaf: 1 }],
    from: deviceVoice,
    voice: null,
    speed: 1,
  });
  await flush();
  expect(spoken[0]!.voice).toBe(voices[1]);
  player.stop();
  player.play({
    target,
    units: [{ text: "Two.", leaf: 1 }],
    from: deviceVoice,
    voice: "gone",
    speed: 1,
  });
  await flush();
  expect(spoken[1]!.voice).toBe(voices[1]);
  player.stop();
  player.play({
    target,
    units: [{ text: "Three.", leaf: 1 }],
    from: deviceVoice,
    voice: "online",
    speed: 1,
  });
  await flush();
  expect(spoken[2]!.voice).toBe(voices[0]);
  vi.unstubAllGlobals();
});

test("with only network voices and none chosen, this device's voice says nothing and says why", async () => {
  const speak = vi.fn();
  const speech = {
    getVoices: () => [{ voiceURI: "online", default: true, localService: false }],
    speak,
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } as unknown as SpeechSynthesis;
  const { source } = fakeSource();
  const { player } = setup(source, speech);
  player.play({
    target,
    units: [{ text: "One.", leaf: 1 }],
    from: deviceVoice,
    voice: null,
    speed: 1,
  });
  await flush();
  expect(speak).not.toHaveBeenCalled();
  expect(player.state()).toMatchObject({ status: "idle", failure: noDeviceVoice });
});

test("samples decode from little-endian 16-bit PCM, and sentences split at their marks", () => {
  expect([...decodePcm("AAABAP9/AIA=")]).toEqual([0, 1 / 32768, 32767 / 32768, -1]);
  expect(sentencesOf("One. Two! Three")).toEqual(["One.", "Two!", "Three"]);
});

test("a cloud voice is asked for by its service, and a stop also ends a reading that was just asked for", async () => {
  const { source, start, stopped, asked } = fakeSource();
  const player = createPlayer({
    sourceFor: () => source,
    output: fakeOutput,
    speech: () => undefined,
  });
  const cloud = { service: "xai", model: null, voice: "eve" } as const;
  player.play({ target, units, from: "local", voice: null, cloud, speed: 1 });
  expect(start.mock.calls[0]![0]).toMatchObject({ cloud, speed: 1 });
  expect(start.mock.calls[0]![0]).not.toHaveProperty("voice");
  player.stop();
  await flush();
  expect(stopped).toEqual(["r1"]);
  expect(asked).toEqual([]);
});

test("a device that stays paused on cancel can read the next reply", async () => {
  let paused = false;
  const speech = {
    getVoices: () => [{ voiceURI: "here", localService: true }],
    speak(utterance: SpeechSynthesisUtterance) {
      if (!paused) utterance.onstart?.(new Event("start") as SpeechSynthesisEvent);
    },
    cancel: vi.fn(),
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
  } as unknown as SpeechSynthesis;
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  try {
    const { player } = setup(fakeSource().source, speech);
    const request = { target, units, from: deviceVoice, voice: "here", speed: 1 };
    player.play(request);
    await flush();
    expect(player.state().status).toBe("playing");
    player.pause();
    player.stop();
    player.play({ ...request, target: { ...target, item: "i2" } });
    await flush();
    expect(player.state().status).toBe("playing");
    player.stop();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("PCM progress starts at its scheduled time and tracks the audio clock at 24 kHz", () => {
  vi.useFakeTimers();
  let time = 0;
  const start = vi.fn();
  const progress = vi.fn();
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      get currentTime() {
        return time;
      }
      createBuffer(_channels: number, length: number, rate: number) {
        return { duration: length / rate, copyToChannel: vi.fn() };
      }
      createBufferSource() {
        return { connect: vi.fn(), start: vi.fn() };
      }
      close() {}
    },
  );
  const speaker = webAudioOutput()!;
  try {
    speaker.play(new Float32Array(24000), start, vi.fn(), progress);
    speaker.play(new Float32Array(12000), start, vi.fn(), progress);
    vi.advanceTimersByTime(60);
    expect(start).not.toHaveBeenCalled();
    time = 0.55;
    vi.advanceTimersByTime(60);
    expect(start).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenLastCalledWith(0.5);
    time = 1.3;
    vi.advanceTimersByTime(60);
    expect(start).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(0.5);
  } finally {
    speaker.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("only the playing piece moves the word, and jumping discards queued speech", async () => {
  const { source, start } = fakeSource();
  const { player, output } = setup(source);
  const parts = spokenUnits("Again again, finish.\n\nLast words.", true);
  player.play({ target, units: parts, from: "local", voice: "chosen", speed: 1 });
  await flush();
  expect(player.state().word).toBeNull();
  const [first, second] = output.queued;
  first!.onStart();
  expect(player.state().word?.renderStart).toBe(0);
  first!.progress(0.35);
  expect(player.state().word?.renderStart).toBe(6);
  player.pause();
  first!.progress(0.95);
  expect(player.state().word?.renderStart).toBe(6);
  player.resume();
  first!.progress(0.95);
  expect(player.state().word?.renderStart).toBe(13);
  player.follow(false);
  player.setSpeed(2);
  player.jump({ unit: 0, offset: 6 });
  expect(player.state()).toMatchObject({ word: null, leaf: null, following: true });
  await flush();
  expect(start.mock.calls.at(-1)?.[0]).toEqual({
    text: "again, finish.\nLast words.",
    voice: "chosen",
    speed: 2,
  });
  second!.onStart();
  first!.onEnd();
  expect(player.state().word).toBeNull();
  output.queued[2]!.onStart();
  second!.progress(1);
  expect(player.state().word?.renderStart).toBe(6);
  output.queued[2]!.onEnd();
  output.queued[3]!.onStart();
  expect(player.state()).toMatchObject({ leaf: 1, word: { renderStart: 0 } });
  output.queued[3]!.onEnd();
  await flush();
  expect(player.state().word).toBeNull();
});

test("device boundaries take precedence and a new sentence estimates at its own speed without paused time", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  const spoken: SpeechSynthesisUtterance[] = [];
  const speech = {
    getVoices: () => [{ voiceURI: "v1" }],
    speak: (u: SpeechSynthesisUtterance) => spoken.push(u),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } as unknown as SpeechSynthesis;
  const { player } = setup(fakeSource().source, speech);
  try {
    player.play({
      target,
      units: spokenUnits("Go go now. Go go now.", true),
      from: deviceVoice,
      voice: "v1",
      speed: 1,
    });
    const first = spoken[0]!;
    const event = { name: "word", charIndex: 3 } as SpeechSynthesisEvent;
    first.onstart?.(event);
    first.onboundary?.(event);
    vi.advanceTimersByTime(1000);
    expect(player.state().word?.renderStart).toBe(3);
    player.setSpeed(2);
    first.onend?.(event);
    await Promise.resolve();
    const next = spoken[1]!;
    next.onstart?.(event);
    expect(next.rate).toBe(2);
    player.pause();
    vi.advanceTimersByTime(2000);
    expect(player.state().word?.renderStart).toBe(11);
    player.resume();
    vi.advanceTimersByTime(200);
    expect(player.state().word?.renderStart).toBe(14);
    player.jump({ unit: 0, offset: 3 });
    next.onboundary?.(event);
    expect(player.state().word).toBeNull();
    spoken[2]!.onstart?.(event);
    expect(player.state().word?.renderStart).toBe(3);
  } finally {
    player.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

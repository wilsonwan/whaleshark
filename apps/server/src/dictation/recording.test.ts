import { errorCode, type EventData } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { silence, speech } from "./dictate-support.ts";
import type { DictationHold, ModelOffer } from "./dictation.ts";
import { TestClock } from "./engine-test-support.ts";
import { testModelList } from "./test-dictation.ts";
import { frameSamples } from "./pieces.ts";
import type { PreviewText, TranscribeOptions, Transcript } from "./speech-engine.ts";
import { finishLimitMs, maxHeldSamples, Recording, type RecordingOptions } from "./recording.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeHold implements DictationHold {
  readonly model: ModelOffer;
  readonly log: string[] = [];
  readonly detected: number[] = [];
  releases = 0;
  #gate: Promise<void> | undefined;
  #open: (() => void) | undefined;
  #failures = new Map<string, Error>();
  #hangs = new Set<string>();
  #pieces = 0;
  #fed = 0;
  probabilityCount: ((frames: number) => number) | undefined;
  tasks: TranscribeOptions[] = [];
  transcribed: { samples: number; wordList: readonly string[] }[] = [];
  text: (piece: number) => Transcript = (piece) => `piece ${piece}`;
  previewText = (fed: number) => `${fed / 16} ms`;

  constructor(liveText = false) {
    this.model = { id: "small", liveText, wordList: false };
  }

  pause(): void {
    this.#gate = new Promise((resolve) => {
      this.#open = resolve;
    });
  }

  resume(): void {
    this.#open?.();
    this.#gate = undefined;
  }

  failOn(call: string, error: Error): void {
    this.#failures.set(call, error);
  }

  hangOn(call: string): void {
    this.#hangs.add(call);
  }

  count(call: string): number {
    return this.log.filter((entry) => entry === call).length;
  }

  async #enter(call: string): Promise<void> {
    this.log.push(call);
    await this.#gate;
    if (this.#hangs.has(call)) await new Promise<void>(() => {});
    const failure = this.#failures.get(call);
    if (failure) throw failure;
  }

  async detectVoice(pcm: Int16Array): Promise<Float32Array> {
    await this.#enter("detectVoice");
    this.detected.push(pcm.length);
    const frames = pcm.length / frameSamples;
    const probabilities = new Float32Array(this.probabilityCount?.(frames) ?? frames);
    for (let frame = 0; frame < frames; frame++) {
      const loud = pcm
        .subarray(frame * frameSamples, (frame + 1) * frameSamples)
        .some((sample) => Math.abs(sample) >= 3000);
      probabilities[frame] = loud ? 0.9 : 0.05;
    }
    return probabilities;
  }

  async resetVoice(): Promise<void> {
    await this.#enter("resetVoice");
  }

  async transcribe(pcm: Int16Array, options: TranscribeOptions): Promise<Transcript> {
    await this.#enter("transcribe");
    this.tasks.push(options);
    this.transcribed.push({ samples: pcm.length, wordList: options.wordList });
    const piece = ++this.#pieces;
    return this.text(piece) === `piece ${piece}`
      ? `piece ${piece}: ${pcm.length / 16} ms`
      : this.text(piece);
  }

  async startPreview(): Promise<void> {
    await this.#enter("startPreview");
    this.#fed = 0;
  }

  async feedPreview(pcm: Int16Array): Promise<PreviewText> {
    await this.#enter("feedPreview");
    this.#fed += pcm.length;
    return { committed: this.previewText(this.#fed), tentative: "" };
  }

  async endPreview(): Promise<void> {
    await this.#enter("endPreview");
  }

  release(): void {
    this.releases++;
    this.log.push("release");
  }
}

type Sent = {
  [
    N in
      | "dictation.cleaning"
      | "dictation.revised"
      | "dictation.text"
      | "dictation.preview"
      | "dictation.ended"
  ]: EventData<N>;
};

function make(
  options: {
    recognition?: RecordingOptions["recognition"];
    cleanUp?: RecordingOptions["cleanUp"];
    liveText?: boolean;
    hold?: Promise<DictationHold>;
    model?: string;
  } = {},
) {
  const clock = new TestClock();
  const hold = new FakeHold(options.liveText);
  const events: { name: keyof Sent; data: Sent[keyof Sent] }[] = [];
  const logs: string[] = [];
  const ends: number[] = [];
  const recording = new Recording({
    id: "d1",
    ...(options.recognition && { recognition: options.recognition }),
    ...(options.cleanUp ? { cleanUp: options.cleanUp } : {}),
    model: options.model ?? "small",
    hold: options.hold ?? Promise.resolve(hold),
    clock,
    models: testModelList.models,
    send: (name, data) => events.push({ name, data }),
    onEnd: () => ends.push(events.length),
    log: (line) => logs.push(line),
  } satisfies RecordingOptions);
  let seq = 0;
  return {
    recording,
    hold,
    clock,
    events,
    logs,
    ends,
    send(samples: Int16Array, chunk = 3200) {
      for (let from = 0; from < samples.length; from += chunk) {
        recording.audio(seq++, samples.slice(from, from + chunk));
      }
    },
    named: <N extends keyof Sent>(name: N) =>
      events.filter((event) => event.name === name).map((event) => event.data as Sent[N]),
    ended: () => events.filter((event) => event.name === "dictation.ended"),
  };
}

type World = ReturnType<typeof make>;

describe("every way a dictation ends releases the hold once and holds no audio", () => {
  const ways: [string, (world: World) => Promise<void>, string][] = [
    [
      "finish",
      async (world) => {
        world.send(speech(2000));
        world.recording.finish();
        await settle();
      },
      "finished",
    ],
    [
      "cancel",
      async (world) => {
        world.hold.pause();
        world.send(speech(2000));
        await settle();
        world.recording.cancel();
        world.hold.resume();
        await settle();
      },
      "cancelled",
    ],
    [
      "the longest recording",
      async (world) => {
        for (let chunk = 0; chunk < 600; chunk++) {
          world.recording.audio(chunk, silence(1000));
          await settle();
        }
        await settle();
      },
      "limit",
    ],
    [
      "audio the engine cannot keep up with",
      async (world) => {
        world.hold.pause();
        for (let chunk = 0; chunk <= 120; chunk++) world.recording.audio(chunk, silence(1000));
        world.hold.resume();
        await settle();
      },
      "too_slow",
    ],
    [
      "a failure of the engine",
      async (world) => {
        world.hold.failOn("transcribe", new Error("The speech engine ended with exit code 9"));
        world.send(speech(2000));
        world.recording.finish();
        await settle();
      },
      "failed",
    ],
    [
      "a finish that takes too long",
      async (world) => {
        world.hold.hangOn("transcribe");
        world.send(speech(2000));
        world.recording.finish();
        await settle();
        world.clock.advance(finishLimitMs);
        await settle();
      },
      "failed",
    ],
    [
      "a voice detection that answers wrongly",
      async (world) => {
        world.hold.probabilityCount = (frames) => frames + 1;
        world.send(speech(500));
        await settle();
      },
      "failed",
    ],
  ];

  test.each(ways)("%s", async (_name, run, reason) => {
    const world = make({ liveText: true });
    await run(world);
    expect(world.ended().map((event) => (event.data as { reason: string }).reason)).toEqual([
      reason,
    ]);
    expect(world.ends).toHaveLength(1);
    expect(world.hold.releases).toBe(1);
    expect(world.recording.heldSamples).toBe(0);
    expect(world.recording.accepting).toBe(false);
    const calls = world.hold.log.length;
    world.clock.advance(10 * finishLimitMs);
    world.recording.cancel();
    world.recording.finish();
    await settle();
    expect(world.hold.log).toHaveLength(calls);
    expect(world.hold.releases).toBe(1);
    expect(world.ended()).toHaveLength(1);
  });

  test("a cancel before the engine is ready releases the hold when it comes", async () => {
    let ready!: (hold: DictationHold) => void;
    const world = make({
      hold: new Promise<DictationHold>((resolve) => {
        ready = resolve;
      }),
    });
    world.send(speech(1000));
    world.recording.cancel();
    expect(world.recording.heldSamples).toBe(0);
    ready(world.hold);
    await settle();
    expect(world.hold.releases).toBe(1);
    expect(world.hold.log).toEqual(["release"]);
  });

  test("a cancel drops the pieces that wait for the engine and the one it is working on", async () => {
    const world = make();
    world.hold.hangOn("transcribe");
    world.send(join(speech(4000), silence(700), speech(4000), silence(700), speech(4000)));
    await settle();
    expect(world.recording.heldSamples).toBeGreaterThan(2 * 4000 * 16);
    world.recording.cancel();
    expect(world.recording.heldSamples).toBe(0);
  });

  test("a cancel during voice detection drops the audio being detected", async () => {
    const world = make();
    await settle();
    world.hold.pause();
    world.send(speech(1000));
    await settle();
    expect(world.hold.count("detectVoice")).toBe(1);
    expect(world.recording.heldSamples).toBe(1000 * 16);
    world.recording.cancel();
    expect(world.recording.heldSamples).toBe(0);
  });

  test("a hold that cannot be opened ends the dictation with its message and holds nothing", async () => {
    const world = make({
      hold: Promise.reject(new Error("The model Small model is not downloaded")),
    });
    await settle();
    expect(world.named("dictation.ended")).toEqual([
      {
        dictation: "d1",
        cleanUp: null,
        reason: "failed",
        message: "The model Small model is not downloaded",
      },
    ]);
    expect(world.hold.releases).toBe(0);
  });

  test("a message of the engine is cut and made printable", async () => {
    const world = make({ hold: Promise.reject(new Error(`é${"x".repeat(1000)}`)) });
    await settle();
    const ended = world.named("dictation.ended")[0] as { message: string };
    expect(ended.message).toBe(`?${"x".repeat(299)}`);
  });
});

describe("the end of a dictation", () => {
  test("a call in flight is left to finish, and its result is thrown away", async () => {
    const world = make();
    world.hold.pause();
    world.send(speech(2000));
    world.recording.finish();
    await settle();
    world.recording.cancel();
    world.hold.resume();
    await settle();
    expect(world.named("dictation.text")).toEqual([]);
    expect(world.named("dictation.ended")).toEqual([
      { dictation: "d1", cleanUp: null, reason: "cancelled", message: null },
    ]);
    expect(world.hold.count("transcribe")).toBe(0);
  });

  test("a cancel makes no engine call, and the next dictation ends a live text stream left open", async () => {
    const world = make({ liveText: true });
    world.send(speech(400));
    await settle();
    expect(world.hold.count("feedPreview")).toBeGreaterThan(0);
    world.recording.cancel();
    await settle();
    expect(world.hold.log.at(-1)).toBe("release");
    const next = make({ liveText: true });
    await settle();
    expect(next.hold.log).toEqual(["resetVoice", "endPreview"]);
  });

  test("the log line of an end holds the reason and the engine's message, never the text", async () => {
    const failed = make();
    failed.hold.failOn("detectVoice", new Error("The speech engine ended with exit code 9"));
    failed.send(speech(500));
    await settle();
    expect(failed.logs).toEqual([
      "The dictation d1 ended: failed, The speech engine ended with exit code 9",
    ]);
    const finished = make();
    finished.send(speech(1000));
    finished.recording.finish();
    await settle();
    expect(finished.named("dictation.text")).toHaveLength(1);
    expect(finished.logs).toEqual(["The dictation d1 ended: finished"]);
  });
});

describe("the chunks", () => {
  test("a chunk out of order cancels the dictation and fails", async () => {
    const world = make();
    world.recording.audio(0, speech(200));
    expect(() => world.recording.audio(2, speech(200))).toThrowError(
      expect.objectContaining({ code: errorCode.audioOutOfOrder }),
    );
    await settle();
    expect(world.named("dictation.ended")).toEqual([
      { dictation: "d1", cleanUp: null, reason: "cancelled", message: null },
    ]);
    expect(world.hold.releases).toBe(1);
  });

  test("a chunk repeated is refused and ends the recording", () => {
    const world = make();
    world.recording.audio(0, speech(200));
    expect(() => world.recording.audio(0, speech(200))).toThrowError(
      expect.objectContaining({ code: errorCode.audioOutOfOrder }),
    );
    expect(world.recording.accepting).toBe(false);
  });

  test("voice detection gets whole frames only, in batches of at most 31 frames", async () => {
    const world = make();
    world.send(speech(5000), 16_000);
    world.send(speech(100), 1);
    world.recording.finish();
    await settle();
    expect(world.hold.detected.length).toBeGreaterThan(1);
    for (const samples of world.hold.detected) {
      expect(samples % frameSamples).toBe(0);
      expect(samples).toBeLessThanOrEqual(31 * frameSamples);
    }
  });

  test("audio is held until the engine is ready, and then handled in order", async () => {
    let ready!: (hold: DictationHold) => void;
    const world = make({
      hold: new Promise<DictationHold>((resolve) => {
        ready = resolve;
      }),
    });
    world.send(join(speech(4000), silence(700), speech(4000)));
    expect(world.recording.heldSamples).toBe((4000 + 700 + 4000) * 16);
    ready(world.hold);
    world.recording.finish();
    await settle();
    expect(world.named("dictation.text").map((text) => text.text)).toEqual([
      "piece 1: 4200 ms",
      "piece 2: 4228 ms",
    ]);
  });
});

function join(...parts: Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

describe("the limits", () => {
  test("the recording is 10 minutes: the chunk that reaches it is held and the dictation finishes", async () => {
    const world = make();
    for (let chunk = 0; chunk < 599; chunk++) {
      world.recording.audio(chunk, silence(1000));
      await settle();
    }
    world.recording.audio(599, new Int16Array(15_999));
    await settle();
    expect(world.recording.accepting).toBe(true);
    expect(world.ended()).toEqual([]);
    world.recording.audio(600, new Int16Array(1));
    expect(world.recording.accepting).toBe(false);
    await settle();
    expect(world.named("dictation.ended")).toEqual([
      {
        dictation: "d1",
        cleanUp: null,
        reason: "limit",
        message: "Dictation stops after 10 minutes",
      },
    ]);
  });

  test("a limit that finishes sends the text of the last piece first", async () => {
    const world = make();
    for (let chunk = 0; chunk < 600; chunk++) {
      world.recording.audio(chunk, chunk < 3 ? speech(1000) : silence(1000));
      await settle();
    }
    await settle();
    expect(world.named("dictation.text")).toHaveLength(1);
    expect(world.ended().at(-1)?.name).toBe("dictation.ended");
  });

  test("2 minutes of audio not yet transcribed are held, and one sample more ends the dictation", async () => {
    expect(maxHeldSamples).toBe(1_920_000);
    const world = make({ model: "big" });
    world.hold.pause();
    for (let chunk = 0; chunk < 120; chunk++) world.recording.audio(chunk, silence(1000));
    expect(world.recording.heldSamples).toBe(1_920_000);
    expect(world.recording.accepting).toBe(true);
    world.recording.audio(120, new Int16Array(1));
    expect(world.recording.accepting).toBe(false);
    expect(world.recording.heldSamples).toBe(0);
    await settle();
    const ended = world.named("dictation.ended")[0] as { reason: string; message: string };
    expect(ended.reason).toBe("too_slow");
    expect(ended.message).toBe(
      "The model Big model is too slow for this connection's computer. Choose a smaller model, such as Small model",
    );
  });

  test("the smallest model has no smaller one to name", async () => {
    const world = make();
    world.hold.pause();
    for (let chunk = 0; chunk <= 120; chunk++) world.recording.audio(chunk, silence(1000));
    await settle();
    expect(world.named("dictation.ended")[0]).toMatchObject({
      message: "The model Small model is too slow for this connection's computer",
    });
  });

  test("a finish that is not done within 60 seconds ends the dictation", async () => {
    expect(finishLimitMs).toBe(60_000);
    const world = make();
    world.hold.hangOn("transcribe");
    world.send(speech(2000));
    world.recording.finish();
    await settle();
    world.clock.advance(finishLimitMs - 1);
    await settle();
    expect(world.ended()).toEqual([]);
    world.clock.advance(1);
    await settle();
    expect(world.named("dictation.ended")).toEqual([
      {
        dictation: "d1",
        cleanUp: null,
        reason: "failed",
        message: "The dictation did not finish within 60 seconds",
      },
    ]);
    expect(world.clock.pending).toBe(0);
  });

  test("a finish that ends in time leaves no timer", async () => {
    const world = make();
    world.send(speech(2000));
    world.recording.finish();
    await settle();
    expect(world.clock.pending).toBe(0);
  });
});

describe("the text of a piece", () => {
  test("is transcribed with an empty word list", async () => {
    const world = make();
    world.send(speech(2000));
    world.recording.finish();
    await settle();
    expect(world.hold.transcribed).toEqual([{ samples: 2000 * 16, wordList: [] }]);
  });
});

describe("previews", () => {
  async function previewsBehind(samples: number) {
    const world = make({ liveText: true });
    world.hold.pause();
    world.send(speech(Math.ceil(samples / 16)).subarray(0, samples), 16_000);
    await settle();
    world.hold.resume();
    await settle();
    return world;
  }

  test("stop for the piece when the audio received is more than 3 s ahead of them", async () => {
    const world = await previewsBehind(48_001);
    expect(world.named("dictation.preview")).toEqual([]);
    expect(world.hold.count("startPreview")).toBe(0);
    world.send(speech(200));
    await settle();
    expect(world.named("dictation.preview")).toEqual([]);
  });

  test("an open stream is ended when previews stop", async () => {
    const world = make({ liveText: true });
    world.send(speech(400));
    await settle();
    expect(world.hold.count("startPreview")).toBe(1);
    const ended = world.hold.count("endPreview");
    world.hold.pause();
    world.send(speech(3300), 16_000);
    await settle();
    world.hold.resume();
    await settle();
    expect(world.hold.count("endPreview")).toBe(ended + 1);
    expect(world.named("dictation.preview")).toHaveLength(1);
  });

  test("start again with the next piece, from the audio held for it", async () => {
    const world = make({ liveText: true });
    world.hold.pause();
    world.send(join(speech(4000), silence(700), speech(400)), 16_000);
    await settle();
    world.hold.resume();
    await settle();
    const previews = world.named("dictation.preview");
    expect(previews.map((preview) => preview.piece)).toEqual([1]);
    expect(previews[0]?.committed).toBe("800 ms");
    expect(world.named("dictation.text")).toHaveLength(1);
  });

  test("never run when the model has no live text, or once the dictation is finishing", async () => {
    const plain = make({ liveText: false });
    plain.send(speech(1000));
    await settle();
    expect(plain.named("dictation.preview")).toEqual([]);
    const finishing = make({ liveText: true });
    finishing.hold.pause();
    finishing.send(speech(1000));
    finishing.recording.finish();
    await settle();
    finishing.hold.resume();
    await settle();
    expect(finishing.named("dictation.preview")).toEqual([]);
  });

  test("a piece that gets no text clears its preview", async () => {
    const world = make({ liveText: true });
    world.hold.text = () => "  ";
    world.send(speech(1000));
    await settle();
    expect(world.named("dictation.preview").at(-1)?.committed).not.toBe("");
    world.recording.finish();
    await settle();
    expect(world.named("dictation.text")).toEqual([]);
    expect(world.named("dictation.preview").at(-1)).toEqual({
      dictation: "d1",
      piece: 0,
      committed: "",
      tentative: "",
    });
  });

  test("a piece dropped for too little speech clears its preview", async () => {
    const world = make({ liveText: true });
    world.send(silence(3000), 3200);
    await settle();
    world.send(speech(200));
    await settle();
    const shown = world.named("dictation.preview").length;
    expect(world.named("dictation.preview").at(-1)?.committed).not.toBe("");
    world.send(silence(700));
    await settle();
    expect(world.named("dictation.text")).toEqual([]);
    expect(world.named("dictation.preview")[shown]).toEqual({
      dictation: "d1",
      piece: 0,
      committed: "",
      tentative: "",
    });
  });
});

function withCleanUp(safe = () => true, final = false) {
  const calls: { text: string; sent: number; signal: AbortSignal; answer: () => void }[] = [];
  const world = make({
    liveText: true,
    cleanUp: {
      entries: [{ term: "Vite" }],
      ...(final && { final, context: { before: "left", after: "right" } }),
      writer: () => ({
        safe,
        submit: (text, sent, signal, complete) => {
          const skip = () => complete("skipped");
          signal.addEventListener("abort", skip, { once: true });
          calls.push({
            text,
            sent,
            signal,
            answer: () => {
              signal.removeEventListener("abort", skip);
              complete({ answer: "Vite" });
            },
          });
        },
      }),
    },
  });
  world.hold.text = () => "vight";
  return { ...world, calls };
}

test.each(["finished", "limit"])(
  "at 60 seconds only clean-up is left, so the original end is %s",
  async (reason) => {
    const world = withCleanUp();
    if (reason === "limit") {
      for (let chunk = 0; chunk < 599; chunk++) {
        world.send(silence(1000), 16000);
        await settle();
      }
    }
    world.hold.pause();
    world.send(speech(1000), 16000);
    if (reason === "finished") world.recording.finish();
    await settle();
    world.clock.advance(50_000);
    world.hold.resume();
    await settle();
    expect(world.calls[0].sent).toBe(50_000);
    expect(world.named("dictation.text")).toHaveLength(1);
    world.clock.advance(9999);
    expect(world.ended()).toEqual([]);
    expect(world.calls[0].signal.aborted).toBe(false);
    world.clock.advance(1);
    await settle();
    expect(world.calls[0].signal.aborted).toBe(true);
    expect(world.named("dictation.ended")).toEqual([
      {
        dictation: "d1",
        reason,
        message: reason === "finished" ? null : "Dictation stops after 10 minutes",
        cleanUp: { revised: 0, skipped: 1, discarded: 0, unchanged: 0, failure: null },
      },
    ]);
    expect(world.hold.releases).toBe(1);
  },
);

test.each([
  { sent: 0, deadline: 20_000 },
  { sent: 50_000, deadline: 60_000 },
])(
  "a revision sent for the piece at $sent ms rechecks the deadline after validation",
  async ({ sent, deadline }) => {
    for (const now of [deadline - 1, deadline]) {
      const world = withCleanUp(() => {
        world.clock.time = now;
        return true;
      });
      world.hold.pause();
      world.send(speech(1000));
      world.recording.finish();
      world.clock.advance(sent);
      world.hold.resume();
      await settle();
      expect(world.calls[0].sent).toBe(sent);
      world.calls[0].answer();
      await settle();
      const accepted = now < deadline;
      expect(world.named("dictation.revised")).toHaveLength(accepted ? 1 : 0);
      expect(world.named("dictation.ended")[0]).toMatchObject({
        reason: "finished",
        cleanUp: { skipped: accepted ? 0 : 1, revised: accepted ? 1 : 0 },
      });
    }
  },
);

test("a transcription returning at the finish deadline after sleep sends no piece", async () => {
  const world = withCleanUp();
  world.hold.pause();
  world.send(speech(1000));
  world.recording.finish();
  await settle();
  world.clock.time = 60_000;
  world.hold.resume();
  await settle();
  expect(world.named("dictation.ended")[0]).toMatchObject({
    reason: "failed",
    message: "The dictation did not finish within 60 seconds",
  });
  expect(world.named("dictation.text")).toEqual([]);
  expect(world.calls).toHaveLength(0);
});

test("previews and empty transcriptions do no work and a transcription failure aborts the remaining call", async () => {
  const world = withCleanUp();
  world.hold.text = (piece) => (piece === 1 ? "" : "vight");
  world.send(speech(2000));
  await settle();
  expect(world.named("dictation.preview").length).toBeGreaterThan(0);
  expect(world.calls).toHaveLength(0);
  world.send(join(speech(2000), silence(704), speech(4000), silence(704)));
  await settle();
  expect(world.calls.map((call) => call.text)).toEqual(["vight"]);
  expect(world.named("dictation.text").map((data) => data.piece)).toEqual([0]);
  world.hold.failOn("transcribe", new Error("failed piece"));
  world.send(speech(1000));
  world.recording.finish();
  await settle();
  expect(world.named("dictation.ended")[0]).toMatchObject({
    reason: "failed",
    message: "failed piece",
    cleanUp: { skipped: 1 },
  });
  expect(world.calls[0].signal.aborted).toBe(true);
  expect(world.named("dictation.revised")).toEqual([]);
});

test("only the final job receives the surrounding text and a long transcript bypasses it", async () => {
  for (const long of [false, true]) {
    const world = withCleanUp(undefined, true);
    const first = long ? "a".repeat(2100) : "Order four";
    const last = long ? "b".repeat(2100) : "no I mean six";
    world.hold.text = (i) => (i === 1 ? first : last);
    world.send(join(speech(4000), silence(704), speech(500)));
    await settle();
    expect(world.calls).toHaveLength(0);
    world.recording.finish();
    await settle();
    expect(world.named("dictation.text").map((p) => p.text)).toEqual([first, last]);
    if (long) {
      expect(world.calls).toHaveLength(0);
      expect(world.named("dictation.cleaning")).toEqual([]);
    } else {
      expect(world.calls).toHaveLength(1);
      expect(JSON.parse(world.calls[0].text)).toEqual({
        before: "left",
        after: "right",
        transcript: first + " " + last,
      });
      expect(world.named("dictation.cleaning")).toEqual([{ dictation: "d1" }]);
      world.recording.skipCleanUp();
      await settle();
      expect(world.calls[0].signal.aborted).toBe(true);
    }
    expect(world.named("dictation.ended")).toMatchObject([
      { reason: "finished", cleanUp: { skipped: 1 } },
    ]);
  }
});

test("cloud pieces use silence and filler preferences without local language or translation hints", async () => {
  for (const filter of [false, true]) {
    const hold = new FakeHold(false);
    hold.model.id = "cloud.custom";
    hold.text = () => ({ text: "Um, hello uh, world.", language: "en" });
    const world = make({
      model: hold.model.id,
      hold: Promise.resolve(hold),
      recognition: {
        language: "fr",
        translateToEnglish: true,
        filterSilence: filter,
        removeFillers: filter,
      },
    });
    world.send(join(silence(500), speech(500), silence(500)));
    world.recording.finish();
    await settle();
    expect(hold.tasks[0]).toMatchObject({
      language: null,
      translateToEnglish: false,
      removeFillers: filter,
    });
    expect(hold.transcribed[0]?.samples === 24000).toBe(!filter);
    expect(world.named("dictation.text")[0]?.text).toBe(
      filter ? "hello world." : "Um, hello uh, world.",
    );
  }
});

test.each([false, true])(
  "the reported language protects non-English words (translation requested %s)",
  async (translateToEnglish) => {
    const world = make({ recognition: { translateToEnglish } });
    world.hold.text = () => ({ text: "Um dia.", language: "pt" });
    world.send(speech(1000));
    world.recording.finish();
    await settle();
    expect(world.named("dictation.text")).toEqual([{ dictation: "d1", piece: 0, text: "Um dia." }]);
  },
);

test("the begin snapshot suppresses previews but translates completed speech", async () => {
  const recognition = { language: "fr", translateToEnglish: true, liveText: false };
  const world = make({ liveText: true, recognition });
  recognition.translateToEnglish = false;
  world.hold.text = () => "Um, uh, UM! Summer uh_count drum.";
  world.send(speech(1000));
  await settle();
  world.recording.finish();
  await settle();
  expect(world.hold.tasks[0]).toMatchObject({ language: "fr", translateToEnglish: true });
  expect(world.hold.count("startPreview")).toBe(0);
  expect(world.named("dictation.text")[0]?.text).toBe("Summer uh_count drum.");
});
test("filler-only speech clears a preview and leaves piece zero for the next words", async () => {
  const world = make({ liveText: true });
  world.hold.text = (piece) => (piece === 1 ? "Um, uh! UM." : "Hello uh, world.");
  world.send(speech(1000));
  await settle();
  world.send(join(speech(2500), silence(704)));
  await settle();
  expect(world.named("dictation.preview")).toContainEqual({
    dictation: "d1",
    piece: 0,
    committed: "",
    tentative: "",
  });
  world.send(speech(600));
  world.recording.finish();
  await settle();
  expect(world.named("dictation.text")).toEqual([
    { dictation: "d1", piece: 0, text: "Hello world." },
  ]);
});
test("keep fillers on request and outside English, and silence never yields text", async () => {
  for (const recognition of [{ removeFillers: false }, { language: "pt" }]) {
    const world = make({ recognition: { ...recognition, filterSilence: false } });
    world.hold.text = () => "Um, um dia.";
    world.send(join(silence(500), speech(500), silence(500)));
    world.recording.finish();
    await settle();
    expect(world.hold.transcribed[0]?.samples).toBe(24000);
    expect(world.named("dictation.text")[0]?.text).toBe("Um, um dia.");
    const quiet = make({ recognition: { filterSilence: false } });
    quiet.send(silence(1600));
    quiet.recording.finish();
    await settle();
    expect(quiet.hold.tasks).toEqual([]);
  }
});

test.each([
  ["cloud.custom", "Um animal. Um hotel."],
  ["multilingual", { text: "Bitte um Information.", language: "" }],
] as const)(
  "automatic recognition preserves words without a language from %s",
  async (model, result) => {
    const hold = new FakeHold();
    hold.model.id = model;
    hold.text = () => result;
    const world = make({ model, hold: Promise.resolve(hold) });
    world.send(speech(1000));
    world.recording.finish();
    await settle();
    expect(world.named("dictation.text")[0]?.text).toBe(
      typeof result === "string" ? result : result.text,
    );
  },
);

test.each(["multilingual", "cloud.custom"])(
  "automatic recognition filters clearly English speech without a language from %s",
  async (model) => {
    const text = "Um, I think we should open the folder now, and then, uh, start the server again.";
    for (const removeFillers of [undefined, false]) {
      const hold = new FakeHold();
      hold.model.id = model;
      hold.text = () => (model === "multilingual" ? { text, language: "" } : text);
      const world = make({
        model,
        hold: Promise.resolve(hold),
        recognition: removeFillers === false ? { removeFillers } : {},
      });
      world.send(speech(1000));
      world.recording.finish();
      await settle();
      expect(world.named("dictation.text")[0]?.text).toBe(
        removeFillers === false
          ? text
          : "I think we should open the folder now, and then, start the server again.",
      );
    }
  },
);

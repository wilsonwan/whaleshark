import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { speech } from "../apps/server/src/dictation/dictate-support.ts";
import { placeTestModels } from "../apps/server/src/dictation/test-dictation.ts";
import { isolatedEnvironment, removeIsolatedEnvironment } from "../apps/server/src/test-support.ts";
import {
  dictateAudio,
  checkVocabulary,
  vocabularyInputs,
  dictateRequiredWords,
  judgeDictation,
  matchedWords,
  maxChunksWithoutReply,
  parseCheckArgs,
  readWav,
  ReplyWindow,
  requiredWords,
  runDictate,
  sampleClip,
  words,
  type HeardText,
} from "./dictation-check.ts";

vi.setConfig({ testTimeout: 60_000 });

function wav(samples: readonly number[], options: { rate?: number; extraChunk?: boolean } = {}) {
  const extra = options.extraChunk ? 8 + 3 + 1 : 0;
  const bytes = new Uint8Array(44 + extra + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, options.rate ?? 16000, true);
  view.setUint32(28, (options.rate ?? 16000) * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  let at = 36;
  if (options.extraChunk) {
    tag(at, "LIST");
    view.setUint32(at + 4, 3, true);
    at += 12;
  }
  tag(at, "data");
  view.setUint32(at + 4, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(at + 8 + index * 2, sample, true));
  return bytes;
}

describe("the text comparison", () => {
  test("the known text has 22 words", () => {
    expect(words(sampleClip.text)).toHaveLength(22);
  });

  test("case and punctuation do not count", () => {
    expect(
      matchedWords(
        sampleClip.text,
        "and so my fellow americans ask not what your country can do for you ask what you can do for your country",
      ),
    ).toBe(22);
  });

  test("each heard word counts once, so a repeated word does not match twice", () => {
    expect(matchedWords("ask not ask", "ask")).toBe(1);
    expect(matchedWords("ask not ask", "Ask, ask!")).toBe(2);
  });

  test("15 matched words pass and 14 do not", () => {
    const heard15 = "And so, my fellow Americans, ask not what your country can do for you, ask.";
    expect(matchedWords(sampleClip.text, heard15)).toBe(15);
    expect(matchedWords(sampleClip.text, heard15) >= requiredWords).toBe(true);
    const heard14 = "And so, my fellow Americans, ask not what your country can do for you.";
    expect(matchedWords(sampleClip.text, heard14) >= requiredWords).toBe(false);
  });
});

describe("the clip", () => {
  test("its samples are read past other chunks", () => {
    expect(Array.from(readWav(wav([1, -2, 32767], { extraChunk: true })))).toEqual([1, -2, 32767]);
  });

  test("a clip that is not 16 kHz is refused", () => {
    expect(() => readWav(wav([1], { rate: 44100 }))).toThrow("16 kHz mono 16-bit PCM");
  });
});

describe("the arguments", () => {
  test("the defaults are the default model on auto, in a new folder", () => {
    expect(parseCheckArgs([])).toEqual({
      data: undefined,
      device: "auto",
      model: "cohere-2-nano",
      dictate: false,
    });
  });

  test("an unknown device or model is refused", () => {
    expect(parseCheckArgs(["--device", "tpu"])).toContain("--device is one of");
    expect(parseCheckArgs(["--model", "whisper"])).toContain("--model is one of");
  });
});

describe("the dictate mode", () => {
  test("needs a data folder of its own", () => {
    expect(parseCheckArgs(["--dictate"])).toContain("--dictate needs --data");
    expect(parseCheckArgs(["--dictate", "--data", "/tmp/folder"])).toMatchObject({
      dictate: true,
      data: "/tmp/folder",
    });
  });

  test("sends the clip, 2 seconds of silence and the clip again", () => {
    const clip = Int16Array.from({ length: 1000 }, (_, index) => index + 1);
    const audio = dictateAudio(clip);
    expect(audio).toHaveLength(2000 + 32_000);
    expect(Array.from(audio.subarray(0, 1000))).toEqual(Array.from(clip));
    expect(audio.subarray(1000, 33_000).every((sample) => sample === 0)).toBe(true);
    expect(Array.from(audio.subarray(33_000))).toEqual(Array.from(clip));
  });
});

describe("the verdict of a dictation", () => {
  const heard = (text: string, atMs: number): HeardText => ({ piece: 0, text, atMs });
  const spoken = sampleClip.text.split(" ");
  const first = heard(spoken.slice(0, 15).join(" "), 4000);
  const second = heard(spoken.slice(0, 15).join(" "), 14_000);

  test("passes with 30 of the 44 words, a text before the finish and a finished end", () => {
    expect(dictateRequiredWords).toBe(30);
    expect(
      judgeDictation({ texts: [first, second], finishSentMs: 20_000, endedReason: "finished" }),
    ).toEqual({ passed: true, matched: 30, total: 44, early: 2 });
  });

  test("fails with 29 words", () => {
    const fewer = heard(spoken.slice(0, 14).join(" "), 14_000);
    expect(
      judgeDictation({ texts: [first, fewer], finishSentMs: 20_000, endedReason: "finished" }),
    ).toMatchObject({ passed: false, matched: 29 });
  });

  test("fails when no text came before the finish was sent", () => {
    const late = [heard(first.text, 21_000), heard(second.text, 22_000)];
    expect(
      judgeDictation({ texts: late, finishSentMs: 20_000, endedReason: "finished" }),
    ).toMatchObject({ passed: false, matched: 30, early: 0 });
  });

  test("fails when the dictation did not end as finished", () => {
    for (const endedReason of ["failed", "cancelled", "too_slow", undefined]) {
      expect(
        judgeDictation({ texts: [first, second], finishSentMs: 20_000, endedReason }).passed,
      ).toBe(false);
    }
  });
});

describe("the calls without a reply", () => {
  const gate = () => {
    let open!: () => void;
    let fail!: (error: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      open = resolve;
      fail = reject;
    });
    return { promise, open, fail };
  };

  test("are at most 10, and the next waits for a reply", async () => {
    expect(maxChunksWithoutReply).toBe(10);
    const window = new ReplyWindow(maxChunksWithoutReply);
    const gates = Array.from({ length: 11 }, gate);
    let started = 0;
    const sends = gates.map((entry) =>
      window.send(() => {
        started++;
        return entry.promise;
      }),
    );
    await Promise.all(sends.slice(0, 10));
    expect(started).toBe(10);
    expect(window.waiting).toBe(10);
    gates[3]?.open();
    await sends[10];
    expect(started).toBe(11);
    gates.forEach((entry) => entry.open());
    await window.drain();
    expect(window.waiting).toBe(0);
  });

  test("throw what the first call that failed threw", async () => {
    const window = new ReplyWindow(2);
    const failing = gate();
    await window.send(() => failing.promise);
    await window.send(() => Promise.resolve());
    failing.fail(new Error("refused"));
    await expect(window.send(() => Promise.resolve())).rejects.toThrow("refused");
    await expect(window.drain()).rejects.toThrow("refused");
  });
});

describe("a dictation to a server", () => {
  const folders: string[] = [];
  afterEach(() => {
    removeIsolatedEnvironment();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  test("runs the whole dictation over the connection and stops the server", async () => {
    const data = mkdtempSync(join(tmpdir(), "ws-dictate-check-"));
    folders.push(data);
    placeTestModels(data);
    const entry = fileURLToPath(new URL("../apps/server/src/test-entry.ts", import.meta.url));
    const lines: string[] = [];
    const code = await runDictate(
      { data, device: "cpu", model: "small", dictate: true },
      (line) => lines.push(line),
      {
        serverArgs: (dataDir) => [
          "--disable-sigusr1",
          entry,
          "dictation",
          "run",
          "--data-dir",
          dataDir,
        ],
        env: isolatedEnvironment(),
        clip: () => Promise.resolve(speech(1500)),
        chunkMs: 0,
      },
    );
    expect(code).toBe(1);
    expect(lines.some((line) => line.startsWith("Began dictation "))).toBe(true);
    expect(lines.filter((line) => line.startsWith("Text "))).not.toHaveLength(0);
    expect(lines).toContain("Ended: finished");
    expect(lines.some((line) => /^Matched \d+ of 44 words; 30 are needed$/.test(line))).toBe(true);
    expect(lines).toContain("server: Stopped");
  });
});

describe("the vocabulary mode", () => {
  const entry = { term: "Whaleshark", heardAs: ["well shark"] };
  const expected = "Try Whaleshark today.";
  const folder = "/voice";
  test("requires a data folder and cannot also run the sample", () => {
    expect(parseCheckArgs(["--vocabulary", folder])).toContain("--data");
    const args = ["--data", "/data", "--vocabulary", folder, "--model", "parakeet-tdt-v2"];
    expect(parseCheckArgs(args)).toMatchObject({ vocabulary: folder, model: "parakeet-tdt-v2" });
    expect(parseCheckArgs([...args, "--dictate"])).toContain("either");
  });

  test("checks file sizes before reading the inputs", () => {
    const root = mkdtempSync(join(tmpdir(), "ws-voc-"));
    try {
      const path = join(root, "expected.txt");
      for (const text of ["", "a".repeat(65537)]) {
        writeFileSync(path, text);
        expect(() => vocabularyInputs(root)).toThrow(/size limit/);
      }
      writeFileSync(path, expected.padEnd(65536));
      writeFileSync(join(root, "words.json"), JSON.stringify([entry]).padEnd(2097152));
      expect(() => vocabularyInputs(root)).toThrow(/recording.wav/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("each file has a read limit, with room for a ten minute recording", () => {
    const clip = Buffer.from(wav([1, 2, 3]));
    const read = vi.fn((path: string) =>
      path.endsWith(".wav")
        ? clip
        : Buffer.from(path.endsWith(".txt") ? expected : JSON.stringify([entry])),
    );
    const inputs = vocabularyInputs(folder, read);
    expect(inputs).toEqual({ expected, entries: [entry], pcm: Int16Array.of(1, 2, 3) });
    expect(read.mock.calls).toEqual([
      ["/voice/expected.txt", 65536],
      ["/voice/words.json", 2097152],
      ["/voice/recording.wav", 19200044],
    ]);
    const broken = Buffer.from(wav([0]));
    broken.writeUInt32LE(1, 40);
    expect(() => readWav(broken)).toThrow(/whole/);
  });

  test("checks the expected text and the structure and size of the word list", () => {
    function parse(text: string, json: string) {
      return vocabularyInputs(folder, (path) =>
        path.endsWith(".wav")
          ? Buffer.from(wav([1]))
          : Buffer.from(path.endsWith(".txt") ? text : json),
      );
    }
    const full = JSON.stringify(
      Array.from({ length: 1000 }, (_, i) => ({ ...entry, term: "entry" + i, heardAs: [] })),
    );
    expect(parse("a ".repeat(4000), full).entries).toHaveLength(1000);
    for (const input of ["!", "a ".repeat(4001)]) expect(() => parse(input, full)).toThrow(/words/);
    for (const json of ["[", "{}", "[]", "[{}]", JSON.stringify(Array(1001).fill(entry))])
      expect(() => parse(expected, json)).toThrow();
  });

  test.each([false, true])(
    "reports three measurements with word list support %s",
    async (supported) => {
      const lines: string[] = [];
      const sent: (readonly string[])[] = [];
      const hold = {
        model: { id: "test", wordList: supported, liveText: false },
        resetVoice: async () => {},
        detectVoice: async (pcm: Int16Array) => new Float32Array(pcm.length / 512).fill(1),
        transcribe: async (_pcm: Int16Array, options: { wordList: readonly string[] }) => {
          sent.push(options.wordList);
          return options.wordList.length ? "Try well shark today." : "Try well shark tonight.";
        },
      };
      const inputs = { expected, entries: [entry], pcm: speech(1500) };
      await checkVocabulary(hold, inputs, (line) => lines.push(line));
      const words = supported ? ["Whaleshark"] : [];
      expect(sent).toEqual([[], words, words]);
      expect(lines).toEqual([
        "No word list  Term recall 0/1 (0.00%), false replacements 1/2 (50.00%)",
        "Recogniser only  Term recall 0/1 (0.00%), false replacements " +
          (supported ? "0/2 (0.00%)" : "1/2 (50.00%)"),
        "Recogniser and correction  Term recall 1/1 (100.00%), false replacements " +
          (supported ? "0/2 (0.00%)" : "1/2 (50.00%)"),
      ]);
      await expect(
        checkVocabulary({ ...hold, detectVoice: async () => new Float32Array() }, inputs, () => {}),
      ).rejects.toThrow(/count/);
    },
  );
});

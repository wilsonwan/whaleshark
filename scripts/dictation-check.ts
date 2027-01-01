import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connectLocalServer, localSystem } from "../packages/local-server/src/local-server.ts";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { openCloudKeys } from "../apps/server/src/cloud-keys.ts";
import { vocabulary } from "../apps/server/src/dictation/correction.ts";
import { figures, scoreVocabulary } from "../apps/server/src/dictation/vocabulary-score.ts";
import { frameSamples, PieceCutter } from "../apps/server/src/dictation/pieces.ts";
import { detectBatchFrames } from "../apps/server/src/dictation/recording.ts";
import { pieceText } from "../apps/server/src/dictation/piece-text.ts";
import { transcriptText } from "../apps/server/src/dictation/speech-engine.ts";
import { Dictation, type DictationHold } from "../apps/server/src/dictation/dictation.ts";
import { modelList } from "../apps/server/src/dictation/models.ts";
import { serverArgs } from "../apps/server/src/paths.ts";
import {
  ClientConnection,
  dictationWord,
  wordListEntrySchema,
  wordListLimit,
  maxDictationRecordingSamples,
  dictationDevices,
  type DictationDevice,
  type DictationState,
  type KnownEvent,
} from "../packages/protocol/src/index.ts";

/** `samples/jfk.wav` of `ggml-org/whisper.cpp`, pinned to a commit of 2026-12-11. */
export const sampleClip = {
  url: "https://raw.githubusercontent.com/ggml-org/whisper.cpp/c331e9ca30b539cb5104150cabd654b6d6cd011c/samples/jfk.wav",
  bytes: 352078,
  sha256: "59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e",
  text: "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.",
};

const requiredWords = 15;
const sampleRate = 16000;
const previewStepSamples = (sampleRate * 200) / 1000;
const liveTextModel = "parakeet-unified-en";

export const dictateRequiredWords = 30;
const dictateChunkSamples = (sampleRate * 200) / 1000;
const dictateSilenceSamples = 2 * sampleRate;
export const maxChunksWithoutReply = 10;
const serverStopMs = 15_000;
const downloadWaitMs = 60 * 60_000;
const endWaitMs = 5 * 60_000;

export interface CheckArgs {
  data: string | undefined;
  device: DictationDevice;
  model: string;
  dictate: boolean;
  vocabulary?: string;
}

/** Reads the command line, or returns a message for people when it is wrong. */
export function parseCheckArgs(args: readonly string[]): CheckArgs | string {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        data: { type: "string" },
        device: { type: "string", default: "auto" },
        model: { type: "string", default: modelList.models[0]?.id ?? "" },
        vocabulary: { type: "string" },
        dictate: { type: "boolean", default: false },
      },
      strict: true,
    }));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const device = values.device as DictationDevice;
  if (!dictationDevices.includes(device)) {
    return `--device is one of ${dictationDevices.join(", ")}`;
  }
  if (!modelList.models.some((entry) => entry.id === values.model)) {
    return `--model is one of ${modelList.models.map((entry) => entry.id).join(", ")}`;
  }
  if (values.vocabulary !== undefined) {
    if (!values.data || !values.vocabulary) return "--vocabulary <folder> needs --data";
    if (values.dictate) return "Choose either --vocabulary or --dictate";
  }
  if (values.dictate && values.data === undefined) {
    return "--dictate needs --data, the data folder the server runs on";
  }
  return {
    data: values.data === undefined ? undefined : resolve(values.data),
    device,
    model: values.model,
    dictate: values.dictate,
    ...(values.vocabulary ? { vocabulary: resolve(values.vocabulary) } : {}),
  };
}

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
}

/** How many of the expected words the heard text holds, each heard word counted once. */
export function matchedWords(expected: string, heard: string): number {
  const left = new Map<string, number>();
  for (const word of words(heard)) left.set(word, (left.get(word) ?? 0) + 1);
  let matched = 0;
  for (const word of words(expected)) {
    const count = left.get(word) ?? 0;
    if (count === 0) continue;
    left.set(word, count - 1);
    matched++;
  }
  return matched;
}

/** The samples of a 16 kHz mono 16-bit PCM WAV file. It throws on any other file. */
export function readWav(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("The clip is not a WAV file");
  }
  let format: { pcm: boolean; channels: number; rate: number; bits: number } | undefined;
  for (let at = 12; at + 8 <= bytes.byteLength;) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (body + size > bytes.byteLength) throw new Error("The clip's WAV chunks run past its end");
    if (tag(at) === "fmt " && size >= 16) {
      format = {
        pcm: view.getUint16(body, true) === 1,
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (tag(at) === "data") {
      if (
        !format?.pcm ||
        format.channels !== 1 ||
        format.rate !== sampleRate ||
        format.bits !== 16
      ) {
        throw new Error("The clip is not 16 kHz mono 16-bit PCM");
      }
      if (size % 2 !== 0 || !size) throw new Error("The clip needs whole PCM samples");
      const samples = new Int16Array(size / 2);
      for (let index = 0; index < samples.length; index++) {
        samples[index] = view.getInt16(body + index * 2, true);
      }
      return samples;
    }
    // RIFF pads each chunk to an even length.
    at = body + size + (size % 2);
  }
  throw new Error("The clip has no data chunk");
}

export async function fetchClip(): Promise<Uint8Array> {
  const reply = await fetch(sampleClip.url);
  if (reply.status !== 200) throw new Error(`The sample clip's download answered ${reply.status}`);
  const bytes = new Uint8Array(await reply.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (bytes.byteLength !== sampleClip.bytes || sha256 !== sampleClip.sha256) {
    throw new Error(
      `The sample clip has ${bytes.byteLength} bytes and SHA-256 ${sha256}, not the pinned ones`,
    );
  }
  return bytes;
}

function waitForDownload(dictation: Dictation, id: string, out: (line: string) => void) {
  return new Promise<void>((resolveDownload, reject) => {
    let shownTenth = -1;
    const check = (state: DictationState) => {
      const download = state.models.find((model) => model.id === id)?.download;
      if (download?.state === "ready") {
        unsubscribe();
        resolveDownload();
      } else if (download?.state === "failed") {
        unsubscribe();
        reject(new Error(`The download failed: ${download.code}: ${download.message}`));
      } else if (download?.state === "downloading" && download.total > 0) {
        const tenth = Math.floor((download.received * 10) / download.total);
        if (tenth > shownTenth) {
          shownTenth = tenth;
          out(`Downloaded ${tenth * 10}% of ${download.total} bytes`);
        }
      }
    };
    const unsubscribe = dictation.subscribe(check);
    check(dictation.state());
  });
}

function dictateAudio(clip: Int16Array): Int16Array {
  const audio = new Int16Array(clip.length * 2 + dictateSilenceSamples);
  audio.set(clip, 0);
  audio.set(clip, clip.length + dictateSilenceSamples);
  return audio;
}

export class ReplyWindow {
  #max: number;
  #open = new Set<Promise<void>>();
  #failure: { error: unknown } | undefined;

  constructor(max: number) {
    this.#max = max;
  }

  /**
   * Starts `call` once fewer than `max` calls wait for a reply. It throws what the first call
   * that failed threw.
   */
  async send(call: () => Promise<unknown>): Promise<void> {
    while (this.#open.size >= this.#max) await Promise.race(this.#open);
    this.#throwFailure();
    const tracked = call().then(
      () => {},
      (error: unknown) => {
        this.#failure ??= { error };
      },
    );
    this.#open.add(tracked);
    void tracked.then(() => this.#open.delete(tracked));
  }

  /** Resolves once every call has its reply, and throws what the first call that failed threw. */
  async drain(): Promise<void> {
    await Promise.all(this.#open);
    this.#throwFailure();
  }

  get waiting(): number {
    return this.#open.size;
  }

  #throwFailure(): void {
    if (this.#failure) throw this.#failure.error;
  }
}

export interface HeardText {
  piece: number;
  text: string;
  /** Milliseconds from the first chunk to the event. */
  atMs: number;
}

export interface DictateOutcome {
  texts: readonly HeardText[];
  /** Milliseconds from the first chunk to the moment the finish was sent. */
  finishSentMs: number;
  endedReason: string | undefined;
}

export interface DictateVerdict {
  passed: boolean;
  matched: number;
  total: number;
  /** The texts that arrived before the finish was sent. */
  early: number;
}

/**
 * The dictation passes when it ended as finished, the texts joined hold at least 30 of the 44
 * words spoken, and at least one text arrived before the finish was sent.
 */
export function judgeDictation(outcome: DictateOutcome): DictateVerdict {
  const spoken = `${sampleClip.text} ${sampleClip.text}`;
  const matched = matchedWords(spoken, outcome.texts.map((heard) => heard.text).join(" "));
  const early = outcome.texts.filter((heard) => heard.atMs < outcome.finishSentMs).length;
  return {
    passed: outcome.endedReason === "finished" && matched >= dictateRequiredWords && early >= 1,
    matched,
    total: words(spoken).length,
    early,
  };
}

function waitMs(ms: number): Promise<void> {
  return ms > 0 ? new Promise((done) => setTimeout(done, ms)) : Promise.resolve();
}

export interface DictateDeps {
  serverArgs: (dataDir: string) => string[];
  env?: NodeJS.ProcessEnv;
  clip: () => Promise<Int16Array>;
  chunkMs: number;
}

const realDictateDeps: DictateDeps = {
  serverArgs: (dataDir) => serverArgs(["run", "--data-dir", dataDir]),
  clip: async () => readWav(await fetchClip()),
  chunkMs: 200,
};

function startServer(
  dataDir: string,
  deps: DictateDeps,
  out: (line: string) => void,
): { child: ChildProcess; listening: Promise<string> } {
  const child = spawn(process.execPath, deps.serverArgs(dataDir), {
    stdio: ["ignore", "pipe", "pipe"],
    ...(deps.env ? { env: deps.env } : {}),
  });
  const listening = new Promise<string>((resolveListening, reject) => {
    let pending = "";
    const onText = (text: string) => {
      pending += text;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        out(`server: ${line}`);
        const match = /^Listening on (.+)$/.exec(line);
        if (match?.[1]) resolveListening(match[1]);
      }
    };
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", onText);
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      reject(new Error(`The server ended before it listened: ${signal ?? `exit code ${code}`}`)),
    );
  });

  return { child, listening };
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), serverStopMs);
  await exited;
  clearTimeout(timer);
}

export async function runDictate(
  parsed: CheckArgs & { data: string },
  out: (line: string) => void,
  deps: DictateDeps = realDictateDeps,
): Promise<number> {
  const server = startServer(parsed.data, deps, out);
  try {
    await server.listening;
    const socket = await connectLocalServer(parsed.data, localSystem(process.platform));
    socket.on("error", () => {});
    let state: DictationState | undefined;
    const texts: HeardText[] = [];
    let endedReason: string | undefined;
    let startedAt = performance.now();
    const listeners = new Set<() => void>();
    const client = new ClientConnection({
      app: { name: "whaleshark-dictation-check", version: "0.0.0" },
      write: (bytes) => {
        if (!socket.destroyed) socket.write(bytes);
      },
      close: () => socket.end(),
      onEvent: (event: KnownEvent) => {
        if (event.name === "dictation.changed") state = event.data;
        if (event.name === "dictation.text") {
          const atMs = Math.round(performance.now() - startedAt);
          texts.push({ piece: event.data.piece, text: event.data.text, atMs });
          out(`Text ${event.data.piece} at ${atMs} ms: ${event.data.text}`);
        }
        if (event.name === "dictation.preview") {
          out(
            `Preview of piece ${event.data.piece}: ${event.data.committed}|${event.data.tentative}`,
          );
        }
        if (event.name === "dictation.ended") {
          endedReason = event.data.reason;
          out(
            `Ended: ${event.data.reason}${event.data.message === null ? "" : `: ${event.data.message}`}`,
          );
        }
        for (const listener of listeners) listener();
      },
      onEnd: () => {
        for (const listener of listeners) listener();
      },
    });
    socket.on("data", (chunk: Buffer) => client.receive(chunk));
    socket.once("close", () => client.streamClosed());
    client.open();
    await client.ready;
    const until = (check: () => boolean, ms: number, what: string) =>
      new Promise<void>((done, reject) => {
        const test = () => {
          if (check()) finish();
          else if (client.end) finish(new Error(`The connection ended before ${what}`));
        };
        const finish = (error?: Error) => {
          clearTimeout(timer);
          listeners.delete(test);
          if (error) reject(error);
          else done();
        };
        const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${what}`)), ms);
        listeners.add(test);
        test();
      });
    state = await client.call("dictation.subscribe", {});
    await client.call("dictation.configure", { model: parsed.model, device: parsed.device });
    const ready = () =>
      state?.models.find((model) => model.id === parsed.model)?.download.state === "ready";
    if (!ready()) {
      await client.call("dictation.download", { model: parsed.model });
      let shown = -1;
      await until(
        () => {
          const download = state?.models.find((model) => model.id === parsed.model)?.download;
          if (download?.state === "failed") {
            throw new Error(`The download failed: ${download.code}: ${download.message}`);
          }
          if (download?.state === "downloading" && download.total > 0) {
            const tenth = Math.floor((download.received * 10) / download.total);
            if (tenth > shown)
              out(`Downloaded ${(shown = tenth) * 10}% of ${download.total} bytes`);
          }
          return ready();
        },
        downloadWaitMs,
        "the download",
      );
    }
    const audio = dictateAudio(await deps.clip());
    out(`Dictating ${audio.length / sampleRate} seconds of audio in chunks of 200 ms`);
    const begun = await client.call("dictation.begin", {});
    out(
      `Began dictation ${begun.dictation} with the model ${begun.model}; live text: ${begun.liveText}`,
    );
    startedAt = performance.now();
    const window = new ReplyWindow(maxChunksWithoutReply);
    for (let from = 0, seq = 0; from < audio.length; from += dictateChunkSamples, seq++) {
      await waitMs(startedAt + seq * deps.chunkMs - performance.now());
      const chunk = audio.subarray(from, from + dictateChunkSamples);
      const pcm = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("base64");
      await window.send(() =>
        client.call("dictation.audio", { dictation: begun.dictation, seq, pcm }),
      );
    }
    await window.drain();
    const finishSentMs = Math.round(performance.now() - startedAt);
    await client.call("dictation.finish", { dictation: begun.dictation });
    await until(() => endedReason !== undefined, endWaitMs, "the dictation to end");
    const verdict = judgeDictation({ texts, finishSentMs, endedReason });
    out(`Finish sent at ${finishSentMs} ms; ${verdict.early} texts arrived before it`);
    out(`Matched ${verdict.matched} of ${verdict.total} words; ${dictateRequiredWords} are needed`);
    client.close();
    return verdict.passed ? 0 : 1;
  } finally {
    await stopServer(server.child);
  }
}

function readInput(path: string, limit: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    const { size } = file;
    if (!file.isFile() || !size || size > limit)
      throw new Error("Expected a nonempty regular file within the size limit");
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const count = readSync(fd, bytes, offset, size - offset, null);
      if (!count) throw new Error("A vocabulary input ended early");
      offset += count;
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function vocabularyInputs(folder: string, read = readInput) {
  const expected = read(join(folder, "expected.txt"), 64 * 1024)
    .toString("utf8")
    .trim();
  const wordCount = Array.from(expected.matchAll(dictationWord)).length;
  if (!wordCount || wordCount > 4000) throw new Error("Expected text needs 1 to 4,000 words");
  let list: unknown;
  try {
    list = JSON.parse(read(join(folder, "words.json"), 2 * 1024 * 1024).toString("utf8"));
  } catch {
    throw new Error("Cannot read words.json as a JSON array");
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > 2 * wordListLimit)
    throw new Error("Expected 1 to 1,000 terms in words.json");
  const entries = list.map((value) => {
    const entry = wordListEntrySchema.safeParse(value);
    if (!entry.success)
      throw new Error("Each entry needs a term and a heardAs array of valid spellings");
    return entry.data;
  });
  const pcm = readWav(read(join(folder, "recording.wav"), 44 + 2 * maxDictationRecordingSamples));
  return { expected, entries, pcm };
}

export async function checkVocabulary(
  hold: Pick<DictationHold, "model" | "transcribe" | "detectVoice" | "resetVoice">,
  { expected, entries, pcm }: ReturnType<typeof vocabularyInputs>,
  out: (line: string) => void,
) {
  const words = vocabulary(entries);
  const cutter = new PieceCutter();
  const end = pcm.length - (pcm.length % frameSamples);
  await hold.resetVoice();
  const pieces = [];
  for (let start = 0; start < end; start += detectBatchFrames * frameSamples) {
    const frames = pcm.subarray(start, Math.min(end, start + detectBatchFrames * frameSamples));
    const probabilities = await hold.detectVoice(frames);
    if (probabilities.length * frameSamples !== frames.length)
      throw new Error("Invalid voice probability count");
    for (const cut of cutter.push(frames, probabilities)) pieces.push(cut.piece);
  }
  pieces.push(cutter.finish(pcm.subarray(end)));
  const supported = hold.model.wordList ? words.wordList : [];
  const modes = [
    { name: "No word list", wordList: [] },
    { name: "Recogniser only", wordList: supported },
    { name: "Recogniser and correction", wordList: supported, correct: words.correct },
  ];
  for (const { name, wordList, correct } of modes) {
    const texts: string[] = [];
    for (const piece of pieces) {
      if (!piece) continue;
      const raw = await hold.transcribe(piece, { wordList });
      texts.push(pieceText(transcriptText(raw), correct));
    }
    out(name + "  " + figures(scoreVocabulary(entries, expected, texts.join(" "))));
  }
}

export async function runDictationCheck(
  args: readonly string[],
  out: (line: string) => void = (line) => console.log(line),
): Promise<number> {
  const parsed = parseCheckArgs(args);
  if (typeof parsed === "string") {
    out(parsed);
    return 2;
  }
  if (parsed.dictate && parsed.data !== undefined) {
    out(`Data folder: ${parsed.data}`);
    try {
      return await runDictate({ ...parsed, data: parsed.data }, out);
    } catch (error) {
      out(`The check failed: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
  const dataDir = parsed.data ?? (await mkdtemp(join(tmpdir(), "whaleshark-dictation-")));
  out(`Data folder: ${dataDir}`);
  const dictation = new Dictation({
    dataDir,
    keys: openCloudKeys(dataDir, (line) => out(`server: ${line}`)).dictation,
    list: modelList,
    program: () => ({ backend: "real" }),
    log: (line) => out(`server: ${line}`),
  });
  try {
    if (parsed.vocabulary) {
      const inputs = vocabularyInputs(parsed.vocabulary);
      const hold = await dictation.openLocal(parsed.model, parsed.device);
      try {
        await checkVocabulary(hold, inputs, out);
        return 0;
      } finally {
        hold.release();
      }
    }
    dictation.configure({ model: parsed.model, device: parsed.device });
    const downloaded = waitForDownload(dictation, parsed.model, out);
    await dictation.download(parsed.model);
    await downloaded;
    const pcm = readWav(await fetchClip());
    out(`Sample clip: ${pcm.length} samples, ${pcm.length / sampleRate} seconds`);
    const loadStart = performance.now();
    const hold = await dictation.open();
    try {
      const loadMs = performance.now() - loadStart;
      out(`Device used: ${dictation.state().using}; load took ${Math.round(loadMs)} ms`);
      const probabilities = await hold.detectVoice(pcm);
      const speech = probabilities.filter((probability) => probability >= 0.5).length;
      out(`Voice detection: ${speech} of ${probabilities.length} frames are speech`);
      const transcribeStart = performance.now();
      const text = transcriptText(await hold.transcribe(pcm, { wordList: [] }));
      out(`Transcription took ${Math.round(performance.now() - transcribeStart)} ms`);
      out(`Text: ${text}`);
      const secondStart = performance.now();
      const secondText = transcriptText(await hold.transcribe(pcm, { wordList: [] }));
      out(`Second transcription took ${Math.round(performance.now() - secondStart)} ms`);
      out(`Second text: ${secondText}`);
      if (parsed.model === liveTextModel && hold.model.liveText) {
        await hold.startPreview();
        for (let at = 0; at < pcm.length; at += previewStepSamples) {
          const preview = await hold.feedPreview(pcm.slice(at, at + previewStepSamples));
          out(
            `Live text at ${Math.round(((at + previewStepSamples) * 1000) / sampleRate)} ms: ${preview.committed}|${preview.tentative}`,
          );
        }
        await hold.endPreview();
      }
      const matched = matchedWords(sampleClip.text, text);
      const total = words(sampleClip.text).length;
      out(`Matched ${matched} of ${total} words; ${requiredWords} are needed`);
      return matched >= requiredWords ? 0 : 1;
    } finally {
      hold.release();
    }
  } catch (error) {
    out(`The check failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await dictation.close();
    if (parsed.data === undefined) await rm(dataDir, { recursive: true, force: true });
  }
}

import { connect } from "node:net";
import type { EngineBackend } from "./engine-backend.ts";
import type {
  SpeechTask,
  EngineDevice,
  EngineSystem,
  LoadedModel,
  PreviewText,
} from "./speech-engine.ts";

export type FakeScript =
  | { name: "echo" }
  | { name: "options"; languages: string[]; translate: boolean }
  | { name: "dictated" }
  | { name: "words"; supported: boolean; fail?: boolean }
  | { name: "stream" }
  /**
   * Every call waits for one byte from the Unix socket at `steps`, after writing the call's name
   * to it. The model loads with live text when `stream` is true.
   */
  | { name: "slow"; steps: string; noGpu?: boolean; stream?: boolean }
  /** Transcribe writes `transcribe hangs` to stderr and never answers. */
  | { name: "hang" }
  /** Answers like echo, and keeps its event loop busy with a timer. */
  | { name: "timer" }
  | { name: "hang-on-start" }
  | { name: "ignore-close" }
  | { name: "crash-on-load" }
  /** Transcribe answers like echo `after` times, then ends the process. */
  | { name: "crash-on-transcribe"; after?: number }
  | { name: "gpu-fails" }
  | { name: "gpu-crashes" }
  | { name: "no-gpu" }
  | { name: "flood" }
  /** Transcribe, and each preview's committed and tentative text, return `length` characters. */
  | { name: "text"; length: number }
  /** Transcribe writes `count` lines of `length` characters to `to`, then answers like echo. */
  | { name: "lines"; count: number; length: number; to: "stdout" | "stderr" }
  /** Voice detection answers `count` probabilities, whatever the audio. */
  | { name: "probabilities"; count: number };

export const fakeLibraryVersion = "fake-1.0.0";
export const fakeGpu = { id: "fake-gpu-0", name: "Fake GPU" } as const;
const frameSamples = 512;
const speechLevel = 3000;
const floodLines = 10_000;
const floodLineLength = 5000;
const floodTextLength = 20_000;

function waitForStep(path: string, call: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.once("error", reject);
    socket.once("connect", () => socket.write(call));
    socket.once("data", () => {
      socket.end();
      resolve();
    });
  });
}

function writeLines(stream: NodeJS.WriteStream, count: number, line: string): Promise<void> {
  return new Promise((resolve) => {
    if (count === 0) return resolve();
    for (let written = 1; written < count; written++) stream.write(line);
    stream.write(line, () => resolve());
  });
}

class FakeBackend implements EngineBackend {
  readonly system: EngineSystem;
  #script: FakeScript;
  #voiceOnly = false;
  #pieces = 0;
  #fillSamples = 0;
  #peak = 0;
  #previewSamples: number | undefined;

  constructor(script: FakeScript) {
    this.#script = script;
    const noGpu = script.name === "no-gpu" || (script.name === "slow" && script.noGpu === true);
    this.system = { library: fakeLibraryVersion, gpu: noGpu ? null : { ...fakeGpu } };
  }

  async #step(call: string): Promise<void> {
    if (this.#script.name === "slow") await waitForStep(this.#script.steps, call);
  }

  async load(_model: unknown, device: EngineDevice): Promise<LoadedModel> {
    await this.#step("load");
    const { name } = this.#script;
    if (name === "crash-on-load") process.exit(9);
    const gpu = device === "gpu" && this.system.gpu !== null;
    if (gpu && name === "gpu-crashes") process.exit(9);
    if (gpu && name === "gpu-fails") throw new Error("The fake GPU cannot load the model");
    this.#voiceOnly = false;
    const streams =
      name === "stream" ||
      name === "text" ||
      (this.#script.name === "slow" && this.#script.stream === true);
    return {
      device: gpu ? "gpu" : "cpu",
      liveText: streams,
      ...(this.#script.name === "options" && {
        languageCodes: this.#script.languages,
        canTranslateToEnglish: this.#script.translate,
      }),
      wordList: this.#script.name === "words" ? this.#script.supported : streams,
    };
  }

  async loadVoiceDetection(): Promise<void> {
    await this.#step("loadVoiceDetection");
    this.#voiceOnly = true;
    this.#previewSamples = undefined;
    this.#fillSamples = 0;
    this.#peak = 0;
  }

  #requireModel(): void {
    if (this.#voiceOnly) throw new Error("No model is loaded");
  }

  async detectVoice(pcm: Int16Array): Promise<Float32Array> {
    await this.#step("detectVoice");
    if (this.#script.name === "probabilities") return new Float32Array(this.#script.count);
    const probabilities: number[] = [];
    for (const sample of pcm) {
      this.#peak = Math.max(this.#peak, Math.abs(sample));
      if (++this.#fillSamples === frameSamples) {
        probabilities.push(this.#peak >= speechLevel ? 0.9 : 0.05);
        this.#fillSamples = 0;
        this.#peak = 0;
      }
    }
    return Float32Array.from(probabilities);
  }

  async resetVoice(): Promise<void> {
    await this.#step("resetVoice");
    this.#fillSamples = 0;
    this.#peak = 0;
  }

  async transcribe(
    pcm: Int16Array,
    wordList: readonly string[],
    options: SpeechTask,
  ): Promise<string> {
    this.#requireModel();
    await this.#step("transcribe");
    const script = this.#script;
    if (script.name === "options")
      return JSON.stringify([options.language, options.translateToEnglish]);
    if (script.name === "dictated") return "do not use vight two times";
    if (script.name === "words") {
      if (script.fail && wordList.length) throw new Error(`Could not encode ${wordList[0]}`);
      return JSON.stringify(wordList);
    }
    if (script.name === "hang") {
      process.stderr.write("transcribe hangs\n");
      return new Promise<string>(() => {});
    }
    if (script.name === "crash-on-transcribe" && this.#pieces >= (script.after ?? 0)) {
      process.exit(9);
    }
    if (script.name === "text") return "a".repeat(script.length);
    if (script.name === "lines") {
      const stream = script.to === "stdout" ? process.stdout : process.stderr;
      await writeLines(stream, script.count, `${"x".repeat(script.length)}\n`);
    }
    if (script.name === "flood") {
      await writeLines(process.stderr, floodLines, `${"x".repeat(floodLineLength)}\n`);
      return "y".repeat(floodTextLength);
    }
    return `piece ${++this.#pieces}: ${pcm.length / 16} ms`;
  }

  async startPreview(): Promise<void> {
    this.#requireModel();
    await this.#step("startPreview");
    this.#previewSamples = 0;
  }

  async feedPreview(pcm: Int16Array): Promise<PreviewText> {
    this.#requireModel();
    await this.#step("feedPreview");
    this.#previewSamples = (this.#previewSamples ?? 0) + pcm.length;
    if (this.#script.name === "text") {
      return {
        committed: "a".repeat(this.#script.length),
        tentative: "b".repeat(this.#script.length),
      };
    }
    return { committed: `${this.#previewSamples / 16} ms`, tentative: "…" };
  }

  async endPreview(): Promise<void> {
    this.#requireModel();
    await this.#step("endPreview");
    this.#previewSamples = undefined;
  }

  close(): Promise<void> {
    if (this.#script.name === "ignore-close") return new Promise<void>(() => {});
    return Promise.resolve();
  }
}

export async function createFakeBackend(script: FakeScript): Promise<EngineBackend> {
  process.on("SIGTERM", () => {});
  if (script.name === "timer") setInterval(() => {}, 60_000);
  if (script.name === "hang-on-start") await new Promise<void>(() => {});
  return new FakeBackend(script);
}

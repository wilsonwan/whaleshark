export type EngineDevice = "gpu" | "cpu";

/** The first Vulkan device the library reports. `id` is its `deviceUuid`, else its `deviceId`. */
export interface GpuDevice {
  id: string;
  name: string;
}

export interface EngineSystem {
  library: string;
  gpu: GpuDevice | null;
}

export interface ModelPaths {
  model: string;
  voiceDetection: string;
}

export interface LoadedModel {
  /** The device the model runs on: the CPU when `gpu` was asked for and the library has none. */
  device: EngineDevice;
  languageCodes?: string[];
  canTranslateToEnglish?: boolean;
  liveText: boolean;
  wordList: boolean;
}

export interface PreviewText {
  committed: string;
  tentative: string;
}

export type Transcript = string | { text: string; language: string };

export function transcriptText(result: Transcript): string {
  return typeof result === "string" ? result : result.text;
}

export interface SpeechTask {
  language?: string | null;
  translateToEnglish?: boolean;
  removeFillers?: boolean;
}

export interface TranscribeOptions extends SpeechTask {
  wordList: readonly string[];
}

/**
 * Samples are 16 kHz mono. It runs one call at a time, in order. A call that fails rejects with
 * an `EngineError`.
 */
export interface SpeechEngine {
  describe(): Promise<EngineSystem>;
  /** Loads a model and the voice detection file, replacing a model loaded before. */
  load(model: ModelPaths, device: EngineDevice): Promise<LoadedModel>;
  loadVoiceDetection(path: string): Promise<void>;
  /**
   * The speech probability, 0 to 1, of each 512-sample frame the samples complete. The frame
   * position carries over from the call before, until `resetVoice`.
   */
  detectVoice(pcm: Int16Array): Promise<Float32Array>;
  resetVoice(): Promise<void>;
  transcribe(pcm: Int16Array, options: TranscribeOptions): Promise<Transcript>;
  /** Live text, for a model whose load reported `liveText` only. */
  startPreview(options?: SpeechTask): Promise<void>;
  feedPreview(pcm: Int16Array): Promise<PreviewText>;
  endPreview(): Promise<void>;
  /** Ends the engine and frees all it holds. It never rejects. */
  close(): Promise<void>;
}

export type EngineErrorCode = "engine_failed" | "engine_timeout";

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

/** A call or load ended because the engine was closed on purpose, not because it failed. */
export class EngineClosed extends EngineError {
  constructor() {
    super("engine_failed", "The speech engine was closed");
    this.name = "EngineClosed";
  }
}

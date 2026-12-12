import type {
  EngineDevice,
  EngineSystem,
  LoadedModel,
  ModelPaths,
  PreviewText,
} from "./speech-engine.ts";

/**
 * What the child program runs a request on: the real engine or the scripted fake. It is the
 * `SpeechEngine` operations as the child sees them. Its calls never overlap, except `close`.
 */
export interface EngineBackend {
  readonly system: EngineSystem;
  load(model: ModelPaths, device: EngineDevice): Promise<LoadedModel>;
  loadVoiceDetection(path: string): Promise<void>;
  detectVoice(pcm: Int16Array): Promise<Float32Array>;
  resetVoice(): Promise<void>;
  transcribe(pcm: Int16Array, wordList: readonly string[]): Promise<string>;
  startPreview(): Promise<void>;
  feedPreview(pcm: Int16Array): Promise<PreviewText>;
  endPreview(): Promise<void>;
  /** Frees what the backend holds. The program exits once it resolves. */
  close(): Promise<void>;
}

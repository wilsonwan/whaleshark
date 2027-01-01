import {
  getAvailableBackendsAsync,
  TranscribeModel,
  version,
  type BackendInfo,
  type Stream,
  type VadSession,
} from "transcribe-cpp";
import type { EngineBackend } from "./engine-backend.ts";
import type {
  EngineDevice,
  SpeechTask,
  Transcript,
  EngineSystem,
  LoadedModel,
  ModelPaths,
  PreviewText,
} from "./speech-engine.ts";

/** The library takes 32-bit floats from -1 to 1, and borrows the buffer, so each call gets its own. */
function toFloats(pcm: Int16Array): Float32Array {
  const floats = new Float32Array(pcm.length);
  for (let index = 0; index < pcm.length; index++) floats[index] = (pcm[index] as number) / 32768;
  return floats;
}

function firstVulkan(devices: readonly BackendInfo[]): BackendInfo | undefined {
  return devices.find((device) => device.kind === "vulkan");
}

function task(model: TranscribeModel, options: SpeechTask) {
  return {
    ...(options.language && { language: options.language }),
    ...(options.translateToEnglish && { task: "translate" as const, targetLanguage: "en" }),
    ...(options.removeFillers === false &&
      model.supports("transcript_style") && { transcriptStyle: "verbatim" as const }),
  };
}

class RealBackend implements EngineBackend {
  readonly system: EngineSystem;
  #devices: readonly BackendInfo[];
  #model: TranscribeModel | undefined;
  #voiceModel: TranscribeModel | undefined;
  #voice: VadSession | undefined;
  #preview: { stream: Stream; dispose: () => void } | undefined;

  constructor(system: EngineSystem, devices: readonly BackendInfo[]) {
    this.system = system;
    this.#devices = devices;
  }

  async load(paths: ModelPaths, device: EngineDevice): Promise<LoadedModel> {
    this.#dispose();
    const gpu = firstVulkan(this.#devices);
    const target = device === "gpu" ? gpu : undefined;
    const cpu = this.#devices.find((candidate) => candidate.kind === "cpu");
    try {
      this.#model = await TranscribeModel.load(
        paths.model,
        target ? { device: target } : cpu ? { device: cpu } : { backend: "cpu" },
      );
      await this.#loadVoice(paths.voiceDetection);
    } catch (error) {
      this.#dispose();
      throw error;
    }
    return {
      device: target ? "gpu" : "cpu",
      liveText: this.#model.capabilities.supportsStreaming,
      languageCodes: this.#model.capabilities.languages.filter((code) => /^[a-z]{2,3}$/.test(code)),
      canTranslateToEnglish:
        this.#model.capabilities.supportsTranslate &&
        (this.#model.capabilities.translateTargetLanguages.length === 0 ||
          this.#model.capabilities.translateTargetLanguages.includes("en")),
      wordList: this.#model.supports("vocabulary"),
    };
  }

  async loadVoiceDetection(path: string): Promise<void> {
    this.#dispose();
    try {
      await this.#loadVoice(path);
    } catch (error) {
      this.#dispose();
      throw error;
    }
  }

  async #loadVoice(path: string): Promise<void> {
    const cpu = this.#devices.find((candidate) => candidate.kind === "cpu");
    this.#voiceModel = await TranscribeModel.load(path, cpu ? { device: cpu } : { backend: "cpu" });
    this.#voice = this.#voiceModel.createVadSession();
  }

  async detectVoice(pcm: Int16Array): Promise<Float32Array> {
    const result = await this.#loadedVoice().streamFeed(toFloats(pcm));
    return Float32Array.from(result.probs);
  }

  async resetVoice(): Promise<void> {
    await this.#loadedVoice().streamReset();
  }

  async transcribe(
    pcm: Int16Array,
    wordList: readonly string[],
    options: SpeechTask,
  ): Promise<Transcript> {
    const model = this.#loadedModel();
    const vocabulary = wordList.length > 0 && model.supports("vocabulary") ? wordList : undefined;
    const result = await model.transcribe(toFloats(pcm), {
      ...task(model, options),
      ...(vocabulary && { vocabulary }),
    });
    return {
      text: result.text,
      language: options.translateToEnglish ? "en" : options.language || result.language,
    };
  }

  async startPreview(options: SpeechTask = {}): Promise<void> {
    this.#endPreview();
    const session = this.#loadedModel().createSession();
    try {
      this.#preview = {
        stream: await session.stream(task(this.#loadedModel(), options)),
        dispose: () => session.dispose(),
      };
    } catch (error) {
      session.dispose();
      throw error;
    }
  }

  async feedPreview(pcm: Int16Array): Promise<PreviewText> {
    if (!this.#preview) throw new Error("No live text was started");
    await this.#preview.stream.feed(toFloats(pcm));
    const { committed, tentative } = this.#preview.stream.text;
    return { committed, tentative };
  }

  async endPreview(): Promise<void> {
    this.#loadedModel();
    this.#endPreview();
  }

  async close(): Promise<void> {
    this.#dispose();
  }

  #loadedModel(): TranscribeModel {
    if (!this.#model) throw new Error("No model is loaded");
    return this.#model;
  }

  #loadedVoice(): VadSession {
    if (!this.#voice) throw new Error("No voice detection is loaded");
    return this.#voice;
  }

  #endPreview(): void {
    this.#preview?.stream.reset();
    this.#preview?.dispose();
    this.#preview = undefined;
  }

  #dispose(): void {
    this.#endPreview();
    this.#voice?.dispose();
    this.#voiceModel?.dispose();
    this.#model?.dispose();
    this.#voice = undefined;
    this.#voiceModel = undefined;
    this.#model = undefined;
  }
}

export async function createRealBackend(): Promise<EngineBackend> {
  const devices = await getAvailableBackendsAsync();
  const gpu = firstVulkan(devices);
  const system: EngineSystem = {
    library: version().version,
    gpu: gpu ? { id: gpu.deviceUuid ?? gpu.deviceId ?? gpu.name, name: gpu.description } : null,
  };
  return new RealBackend(system, devices);
}

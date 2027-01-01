import {
  errorCode,
  maxDownloadMessageLength,
  maxEngineMessageLength,
  type CloudProvider,
  type DictationState,
  type RecognitionOptions,
  type EngineState,
  type GpuState,
  type ModelDownload,
  type ParsedParams,
} from "@whaleshark/protocol";
import { join } from "node:path";
import type { FeatureKeys } from "../cloud-keys.ts";
import { MethodError } from "../method-error.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { ChildEngine, type EngineProgram } from "./child-engine.ts";
import { Cloud, cloudOffer, type CloudEvents } from "./cloud.ts";
import { checkAddress } from "./cloud-address.ts";
import { providers } from "./cloud-providers.ts";
import { httpsSource, type DownloadSource } from "./download-source.ts";
import { DownloadCancelled, DownloadError, Downloader } from "./downloads.ts";
import { messageText } from "./message-text.ts";
import { ModelFiles } from "./model-files.ts";
import type { ModelEntry, ModelList } from "./models.ts";
import { recommendModel, thisComputer, type SpeechComputer } from "./recommendation.ts";
import {
  forgetGpuFailure,
  readGpuFailure,
  readSettings,
  writeGpuFailure,
  writeSettings,
  type DictationSettings,
  type GpuFailure,
} from "./settings.ts";
import {
  EngineClosed,
  EngineError,
  type EngineDevice,
  type SpeechTask,
  type Transcript,
  type LoadedModel,
  type EngineSystem,
  type PreviewText,
  type TranscribeOptions,
} from "./speech-engine.ts";

const voiceId = "cloud.voice";

export interface DictationOptions {
  dataDir: string;
  keys: FeatureKeys;
  list: ModelList;
  program: () => EngineProgram;
  source?: DownloadSource;
  freeSpace?: (path: string) => Promise<number | undefined>;
  computer?: () => SpeechComputer;
  clock?: SessionClock;
  log: (line: string) => void;
}

export interface ModelOffer {
  id: string;
  liveText: boolean;
  wordList: boolean;
}

/**
 * The engine, held by one dictation: it is not closed for idleness, and a change of model or
 * device waits until every hold is released.
 */
export interface DictationHold {
  readonly model: ModelOffer;
  detectVoice(pcm: Int16Array): Promise<Float32Array>;
  resetVoice(): Promise<void>;
  /** On a GPU that fails, it is tried once more on the CPU. */
  transcribe(pcm: Int16Array, options: TranscribeOptions): Promise<Transcript>;
  startPreview(options?: SpeechTask): Promise<void>;
  feedPreview(pcm: Int16Array): Promise<PreviewText>;
  endPreview(): Promise<void>;
  /** Idempotent. */
  release(): void;
}

interface Loaded extends ModelOffer {
  device: EngineDevice;
}

export class Dictation {
  #options: DictationOptions;
  #clock: SessionClock;
  #log: (line: string) => void;
  #settingsPath: string;
  #gpuPath: string;
  #settings: DictationSettings;
  #cloud: Cloud;
  #gpuFailure: GpuFailure | undefined;
  #files: ModelFiles;
  #downloader: Downloader;
  #downloads = new Map<string, ModelDownload>();
  #offers = new Map<string, LoadedModel>();
  #download: { id: string; controller: AbortController } | undefined;
  #engine: ChildEngine;
  #engineState: EngineState = { state: "stopped" };
  #system: EngineSystem | undefined;
  #loaded: Loaded | undefined;
  #loading: { id: string; promise: Promise<Loaded> } | undefined;
  readonly #closing = new AbortController();
  #holds = 0;
  #calls = 0;
  #closeOnRelease = false;
  #dictating = false;
  #idleTimer: unknown;
  #idleSince = 0;
  #listeners = new Set<(state: DictationState) => void>();

  constructor(options: DictationOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemSessionClock;
    this.#log = options.log;
    const folder = join(options.dataDir, "dictation");
    this.#cloud = new Cloud(options.keys, this.#clock);
    options.keys.onOtherChange(() => this.#emit());
    this.#settingsPath = join(folder, "settings.json");
    this.#gpuPath = join(folder, "gpu.json");
    this.#settings = readSettings(this.#settingsPath, options.list, options.log);
    this.#reconcile(this.#settings, {});
    this.#gpuFailure = readGpuFailure(this.#gpuPath, options.log);
    this.#files = new ModelFiles({
      dataDir: options.dataDir,
      files: [...options.list.models, options.list.voiceDetection],
      log: options.log,
    });
    this.#downloader = new Downloader({
      folder: this.#files,
      source: options.source ?? httpsSource,
      clock: this.#clock,
      log: options.log,
      ...(options.freeSpace ? { freeSpace: options.freeSpace } : {}),
    });
    for (const entry of this.#options.list.models) {
      this.#downloads.set(entry.id, this.#presence(entry));
    }
    this.#engine = new ChildEngine({
      program: options.program,
      clock: this.#clock,
      log: options.log,
      onExit: (message) => this.#engineEnded(message),
    });
  }

  get busy(): boolean {
    return this.#dictating || this.#download !== undefined;
  }

  get cleanUp(): boolean {
    return this.#settings.cleanUp;
  }

  get recognition(): RecognitionOptions {
    const {
      language,
      translateToEnglish,
      filterSilence,
      removeFillers,
      liveText,
      unloadAfterMinutes,
    } = this.#settings;
    return {
      language,
      translateToEnglish,
      filterSilence,
      removeFillers,
      liveText,
      unloadAfterMinutes,
    };
  }

  #capabilities(entry: ModelEntry) {
    const loaded = this.#offers.get(entry.id);
    const codes = entry.languageCodes ?? [];
    return {
      languageCodes: codes.filter(
        (code) => !loaded?.languageCodes || loaded.languageCodes.includes(code),
      ),
      canTranslateToEnglish: loaded?.canTranslateToEnglish ?? entry.canTranslateToEnglish ?? false,
    };
  }

  #reconcile(next: DictationSettings, change: ParsedParams<"dictation.configure">) {
    const { languageCodes, canTranslateToEnglish } = this.#capabilities(this.#entry(next.model));
    if (next.language !== null && !languageCodes.includes(next.language)) {
      if (change.language)
        throw new MethodError(errorCode.invalidParams, "This model cannot select that language.");
      next.language = null;
    }
    if (next.translateToEnglish && !canTranslateToEnglish) {
      if (change.translateToEnglish)
        throw new MethodError(
          errorCode.invalidParams,
          "This model cannot translate speech into English.",
        );
      next.translateToEnglish = false;
    }
  }

  state(): DictationState {
    return {
      models: this.#options.list.models.map((entry) => ({
        id: entry.id,
        name: entry.name,
        bytes: entry.bytes,
        licence: entry.licence,
        languages: entry.languages,
        ...this.#capabilities(entry),
        wordList: this.#offers.get(entry.id)?.wordList ?? entry.wordList,
        liveText: this.#offers.get(entry.id)?.liveText ?? entry.liveText,
        ...(entry.measured && { measured: entry.measured }),
        download: this.#downloads.get(entry.id) ?? { state: "absent" },
      })),
      model: this.#settings.model,
      device: this.#settings.device,
      engine: this.#engineState,
      using: this.#loaded?.device ?? null,
      gpu: this.#gpuState(),
      dictating: this.#dictating,
      engineBusy: this.#holds > 0 || this.#calls > 0,
      ...this.recognition,
      cleanUp: this.#settings.cleanUp,
      cleanUpInstructions: this.#settings.cleanUpInstructions ?? "",
      correctionPhrase: this.#settings.correctionPhrase ?? "",
      cloud: this.#cloud.state(
        this.#settings,
        this.#downloads.get(voiceId) ?? {
          state: this.#files.isPresent(this.#options.list.voiceDetection) ? "ready" : "absent",
        },
      ),
    };
  }

  /** The model to offer a person who speaks the languages, or null when none suits. */
  recommend(languages: readonly string[]): string | null {
    const { model, modelChosen, device } = this.#settings;
    if (modelChosen) return model;
    const gpu = device !== "cpu" && !!this.#system?.gpu && this.#gpuFailure === undefined;
    return recommendModel(this.#options.list.models, languages, {
      ...(this.#options.computer ?? thisComputer)(),
      gpu,
    });
  }

  setDictating(dictating: boolean): void {
    if (this.#dictating === dictating) return;
    this.#dictating = dictating;
    this.#emit();
  }

  /** Checks cloud access before accepting audio. Only a local choice needs files in advance. */
  nextModel(engine?: DictationSettings["provider"]): {
    offer: ModelOffer;
    name: string;
    present: boolean;
  } {
    const choice = this.#cloud.choice(this.#withEngine(engine));
    if (choice)
      return {
        offer: cloudOffer(choice.provider),
        name: providers[choice.provider].name,
        present: true,
      };
    const entry = this.#entry(this.#settings.model);
    const offered = this.#offers.get(entry.id);
    return {
      offer: {
        id: entry.id,
        liveText: this.#settings.liveText && (offered?.liveText ?? entry.liveText),
        wordList: offered?.wordList ?? entry.wordList,
      },
      name: entry.name,
      present: this.#presence(entry).state === "ready",
    };
  }

  subscribe(listener: (state: DictationState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setKey(provider: CloudProvider, key: string): void {
    this.#options.keys.set(provider, key);
    this.#emit();
  }

  removeKey(provider: CloudProvider): void {
    this.#options.keys.remove(provider);
    this.#emit();
  }

  consent(params: ParsedParams<"dictation.consent">): void {
    this.#cloud.consent(params, this.#settings.customAddress);
    this.#emit();
  }

  configure(change: ParsedParams<"dictation.configure"> & { customAddress?: null }): void;
  configure(change: ParsedParams<"dictation.configure">): void | Promise<void>;
  configure(change: ParsedParams<"dictation.configure">): void | Promise<void> {
    if (typeof change.customAddress === "string") {
      return checkAddress(change.customAddress).then(() => this.#configure(change));
    }
    this.#configure(change);
  }

  #configure(change: ParsedParams<"dictation.configure">): void {
    const model = change.model === undefined ? undefined : this.#entry(change.model).id;
    const next = {
      language: change.language === undefined ? this.#settings.language : change.language,
      translateToEnglish: change.translateToEnglish ?? this.#settings.translateToEnglish,
      filterSilence: change.filterSilence ?? this.#settings.filterSilence,
      removeFillers: change.removeFillers ?? this.#settings.removeFillers,
      liveText: change.liveText ?? this.#settings.liveText,
      unloadAfterMinutes:
        change.unloadAfterMinutes === undefined
          ? this.#settings.unloadAfterMinutes
          : change.unloadAfterMinutes,
      model: model ?? this.#settings.model,
      modelChosen: this.#settings.modelChosen || model !== undefined,
      device: change.device ?? this.#settings.device,
      provider: change.provider ?? this.#settings.provider,
      cloudModels: { ...this.#settings.cloudModels, ...change.cloudModels },
      customAddress:
        change.customAddress === undefined ? this.#settings.customAddress : change.customAddress,
      cloudFallback: change.cloudFallback ?? this.#settings.cloudFallback,
      cleanUp: change.cleanUp ?? this.#settings.cleanUp,
      cleanUpInstructions: change.cleanUpInstructions ?? this.#settings.cleanUpInstructions,
      correctionPhrase: change.correctionPhrase ?? this.#settings.correctionPhrase,
    };
    this.#reconcile(next, change);
    const delayChanged = next.unloadAfterMinutes !== this.#settings.unloadAfterMinutes;
    const changed =
      next.model !== this.#settings.model ||
      next.device !== this.#settings.device ||
      next.provider !== this.#settings.provider;
    const previous = this.#settings.customAddress;
    if (previous !== next.customAddress && this.#cloud.access.consented("custom", previous)) {
      this.#cloud.consent({ provider: "custom", given: false }, previous);
    }
    writeSettings(this.#settingsPath, next);
    this.#settings = next;
    if (changed && (this.#loaded !== undefined || this.#loading !== undefined)) {
      if (this.#holds > 0 || this.#calls > 0 || this.#loading) this.#closeOnRelease = true;
      else void this.#close("the dictation settings changed");
    } else if (delayChanged) this.#scheduleUnload();
    this.#emit();
  }

  /** Starts downloading a model, and the voice detection file when it is not there yet. */
  async download(id: string): Promise<void> {
    const entry = this.#entry(id);
    const files = [this.#options.list.voiceDetection, entry].filter(
      (file) => !this.#files.isPresent(file),
    );
    if (files.length === 0) {
      this.#setDownload(entry.id, { state: "ready" });
      return;
    }
    if (this.#download !== undefined) {
      throw new MethodError(
        errorCode.downloadBusy,
        "Another model is downloading, so this one cannot start",
      );
    }
    const controller = new AbortController();
    this.#download = { id: entry.id, controller };
    try {
      await this.#downloader.checkSpace(files);
    } catch (error) {
      this.#download = undefined;
      if (error instanceof DownloadError) throw new MethodError(error.code, error.message);
      throw error;
    }
    const total = files.reduce((sum, file) => sum + file.bytes, 0);
    this.#setDownload(entry.id, { state: "downloading", received: 0, total });
    void this.#downloader
      .download(files, {
        signal: controller.signal,
        onInstalled: (file) => {
          if (file === this.#options.list.voiceDetection) {
            this.#downloads.delete(voiceId);
            this.#emit();
          }
        },
        onProgress: (received, all) =>
          this.#setDownload(entry.id, { state: "downloading", received, total: all }),
      })
      .then(
        () => this.#setDownload(entry.id, this.#presence(entry)),
        (error: unknown) => {
          if (error instanceof DownloadCancelled) {
            this.#setDownload(entry.id, this.#presence(entry));
          } else if (error instanceof DownloadError) {
            this.#setDownload(entry.id, {
              state: "failed",
              code: error.code,
              message: messageText(error.message, maxDownloadMessageLength),
            });
          } else if (!controller.signal.aborted) {
            this.#log(`The download of ${entry.file} failed: ${String(error)}`);
            this.#setDownload(entry.id, {
              state: "failed",
              code: errorCode.downloadFailed,
              message: "The download failed in the server",
            });
          }
        },
      )
      .finally(() => {
        if (this.#download?.controller === controller) this.#download = undefined;
      });
  }

  cancelDownload(id: string): void {
    const entry = this.#entry(id);
    if (this.#download?.id === entry.id) this.#download.controller.abort(new DownloadCancelled());
  }

  async deleteModel(id: string): Promise<void> {
    const entry = this.#entry(id);
    if (this.#loaded?.id === entry.id || this.#loading?.id === entry.id) {
      if (this.#holds > 0 || this.#calls > 0 || this.#loading) {
        throw new MethodError(
          errorCode.dictationBusy,
          "The model is in use by a running dictation",
        );
      }
      await this.#close(`its model ${entry.file} is deleted`);
    }
    this.cancelDownload(entry.id);
    this.#files.remove(entry);
    this.#setDownload(entry.id, { state: "absent" });
  }

  async unload(): Promise<void> {
    if (this.#loading || this.#holds > 0 || this.#calls > 0 || this.#dictating)
      throw new MethodError(errorCode.dictationBusy, "The speech engine is busy.");
    if (this.#engineState.state !== "stopped") await this.#close("unloaded by request");
  }

  resetGpu(): void {
    if (this.#gpuFailure === undefined) return;
    forgetGpuFailure(this.#gpuPath);
    this.#gpuFailure = undefined;
    this.#log("The remembered GPU failure is forgotten, so the next load tries the GPU");
    this.#emit();
  }

  /** Holds the selected model or the voice detector until release. Cloud access is checked before loading. */
  /** With an `engine`, uses it in place of the setting, and never falls back to the local model. */
  async open(
    events?: CloudEvents,
    fallbackWords?: readonly string[],
    engine?: DictationSettings["provider"],
  ): Promise<DictationHold> {
    const settings = this.#withEngine(engine);
    const choice = this.#cloud.choice(settings);
    if (!choice) return this.#engineHold(settings);
    return this.#cloud.hold(
      choice,
      this.#engineHold(settings, cloudOffer(choice.provider), fallbackWords),
      async () => {
        if (
          engine !== undefined ||
          !settings.cloudFallback ||
          this.#presence(this.#entry(settings.model)).state !== "ready"
        )
          return false;
        try {
          await this.#startLoading(settings.model, settings.device);
          return true;
        } catch (error) {
          if (error instanceof MethodError && error.code === errorCode.notFound) return false;
          throw error;
        }
      },
      events,
    );
  }

  #withEngine(engine?: DictationSettings["provider"]): DictationSettings {
    return engine === undefined ? this.#settings : { ...this.#settings, provider: engine };
  }

  openLocal(model: string, device: DictationSettings["device"]): Promise<DictationHold> {
    return this.#engineHold({ model, device });
  }

  async #engineHold(
    settings: Pick<DictationSettings, "model" | "device"> & SpeechTask,
    cloud?: ModelOffer,
    fallbackWords?: readonly string[],
  ): Promise<DictationHold> {
    this.#holds++;
    if (!this.#dictating) this.#emit();
    this.#stopIdleTimer();
    let loaded: Loaded;
    try {
      loaded = await this.#startLoading(cloud ? voiceId : settings.model, settings.device);
    } catch (error) {
      this.#release();
      throw error;
    }
    let released = false;
    const offer: ModelOffer = cloud ?? {
      id: loaded.id,
      liveText: loaded.liveText,
      wordList: loaded.wordList,
    };
    const effective = (options: SpeechTask): SpeechTask => {
      const current = this.#loaded;
      if (!current || current.id === voiceId) return {};
      const capabilities = this.#capabilities(this.#entry(current.id));
      const { language, translateToEnglish } = cloud ? settings : options;
      return {
        ...(language && capabilities.languageCodes.includes(language) && { language }),
        translateToEnglish: !!translateToEnglish && capabilities.canTranslateToEnglish,
        ...(options.removeFillers !== undefined && { removeFillers: options.removeFillers }),
      };
    };
    return {
      model: offer,
      detectVoice: (pcm) => this.#call(() => this.#engine.detectVoice(pcm)),
      resetVoice: () => this.#call(() => this.#engine.resetVoice()),
      transcribe: (pcm, options) =>
        this.#call(
          () =>
            this.#engine.transcribe(pcm, {
              ...effective(options),
              wordList: fallbackWords && this.#loaded?.wordList ? fallbackWords : options.wordList,
            }),
          { retryOnCpu: true },
        ),
      startPreview: (options = {}) =>
        this.#call(() => this.#engine.startPreview(effective(options))),
      feedPreview: (pcm) => this.#call(() => this.#engine.feedPreview(pcm)),
      endPreview: () => this.#call(() => this.#engine.endPreview()),
      release: () => {
        if (released) return;
        released = true;
        this.#release();
      },
    };
  }

  /**
   * Ends a download, keeping what it received, and the engine. Calls and loads under way reject
   * with `EngineClosed`, and none starts after.
   */
  async close(): Promise<void> {
    this.#closing.abort(new EngineClosed());
    this.#stopIdleTimer();
    this.#loaded = undefined;
    this.#cloud.close();
    this.#download?.controller.abort(new Error("The server is stopping"));
    await this.#engine.shutDown();
    await this.#loading?.promise.catch(() => {});
    this.#setEngine({ state: "stopped" });
  }

  async #startLoading(id: string, device: DictationSettings["device"]): Promise<Loaded> {
    if (this.#loading) {
      if (this.#loading.id === id) return this.#loading.promise;
      await this.#loading.promise.catch(() => {});
      return this.#startLoading(id, device);
    }
    if (this.#loaded?.id === id) return this.#loaded;
    const promise = (id === voiceId ? this.#loadVoice() : this.#load(id, device)).finally(() => {
      this.#loading = undefined;
      if (!this.#holds) this.#becameIdle();
    });
    this.#loading = { id, promise };
    return promise;
  }

  async #verifyVoice(): Promise<boolean> {
    const verified = await this.#files.verify(
      this.#options.list.voiceDetection,
      this.#closing.signal,
    );
    if (verified) this.#downloads.delete(voiceId);
    return verified;
  }

  async #loadVoice(): Promise<Loaded> {
    const file = this.#options.list.voiceDetection;
    this.#loaded = undefined;
    this.#setEngine({ state: "loading" });
    try {
      if (!(await this.#verifyVoice())) await this.#downloadVoice();
      await this.#engine.loadVoiceDetection(this.#files.path(file));
      const loaded: Loaded = { id: voiceId, liveText: false, wordList: false, device: "cpu" };
      this.#loaded = loaded;
      this.#setEngine({ state: "ready" });
      return loaded;
    } catch (error) {
      this.#setEngine(engineFailure(error));
      throw error;
    }
  }

  async #downloadVoice(): Promise<void> {
    if (this.#download)
      throw new MethodError(
        errorCode.downloadBusy,
        "Another model is downloading, so voice detection cannot start",
      );
    const controller = new AbortController();
    this.#download = { id: voiceId, controller };
    const file = this.#options.list.voiceDetection;
    try {
      await this.#downloader.checkSpace([file]);
      const onProgress = (received: number, total: number) =>
        this.#setDownload(voiceId, { state: "downloading", received, total });
      onProgress(0, file.bytes);
      await this.#downloader.download([file], { signal: controller.signal, onProgress });
      this.#downloads.delete(voiceId);
      for (const model of this.#options.list.models)
        this.#downloads.set(model.id, this.#presence(model));
      this.#emit();
    } catch (error) {
      this.#setDownload(voiceId, {
        state: "failed",
        code: error instanceof DownloadError ? error.code : errorCode.downloadFailed,
        message: messageText(engineMessage(error), maxDownloadMessageLength),
      });
      throw error;
    } finally {
      this.#download = undefined;
    }
  }

  async #load(id: string, device: DictationSettings["device"]): Promise<Loaded> {
    const entry = this.#entry(id);
    const usable =
      (await this.#files.verify(entry, this.#closing.signal)) && (await this.#verifyVoice());
    if (!usable) {
      this.#setDownload(entry.id, this.#presence(entry));
      throw new MethodError(errorCode.notFound, `The model ${entry.name} is not downloaded`);
    }
    return this.#loadOn(entry, await this.#chooseDevice(device));
  }

  async #chooseDevice(device: DictationSettings["device"]): Promise<EngineDevice> {
    if (device === "cpu") return "cpu";
    this.#setEngine({ state: "starting" });
    try {
      this.#system = await this.#engine.describe();
    } catch (error) {
      this.#setEngine(engineFailure(error));
      throw error;
    }
    const gpu = this.#system.gpu;
    if (gpu === null) return "cpu";
    const failure = this.#gpuFailure;
    const failed =
      failure !== undefined &&
      failure.device === gpu.id &&
      failure.library === this.#system.library;
    return failed ? "cpu" : "gpu";
  }

  async #loadOn(entry: ModelEntry, device: EngineDevice): Promise<Loaded> {
    const paths = {
      model: this.#files.path(entry),
      voiceDetection: this.#files.path(this.#options.list.voiceDetection),
    };
    this.#loaded = undefined;
    this.#setEngine({ state: "loading" });
    let model;
    try {
      model = await this.#engine.load(paths, device);
    } catch (error) {
      if (device !== "gpu" || !isGpuFailure(error)) {
        this.#setEngine(engineFailure(error));
        throw error;
      }
      this.#gpuFailed(error);
      return this.#loadOn(entry, "cpu");
    }
    if (model.liveText !== entry.liveText || model.wordList !== entry.wordList) {
      this.#log(
        `The library reports that ${entry.file} has live text ${yesNo(model.liveText)} and a word list ${yesNo(model.wordList)}, where the model list says ${yesNo(entry.liveText)} and ${yesNo(entry.wordList)}`,
      );
    }
    const offer = { liveText: model.liveText, wordList: model.wordList };
    this.#offers.set(entry.id, model);
    if (entry.id === this.#settings.model) {
      const next = { ...this.#settings };
      this.#reconcile(next, {});
      if (
        next.language !== this.#settings.language ||
        next.translateToEnglish !== this.#settings.translateToEnglish
      ) {
        this.#settings = next;
        try {
          writeSettings(this.#settingsPath, next);
        } catch (error) {
          this.#log(`Cannot save speech options: ${String(error)}`);
        }
      }
    }
    const loaded = { id: entry.id, device: model.device, ...offer };
    this.#loaded = loaded;
    this.#setEngine({ state: "ready" });
    return loaded;
  }

  async #call<T>(run: () => Promise<T>, options: { retryOnCpu?: boolean } = {}): Promise<T> {
    this.#stopIdleTimer();
    this.#calls++;
    try {
      const loaded = this.#loaded;
      try {
        return await run();
      } catch (error) {
        if (loaded?.device !== "gpu" || !isGpuFailure(error)) throw error;
        this.#gpuFailed(error);
        const entry = this.#entry(loaded.id);
        await this.#loadOn(entry, "cpu");
        if (!options.retryOnCpu) throw error;
        return await run();
      }
    } finally {
      this.#calls--;
      this.#becameIdle();
    }
  }

  #gpuFailed(error: EngineError): void {
    const gpu = this.#system?.gpu;
    if (gpu === undefined || gpu === null || this.#system === undefined) return;
    const message = messageText(`The GPU failed: ${error.message}`, maxEngineMessageLength);
    this.#gpuFailure = {
      device: gpu.id,
      library: this.#system.library,
      at: new Date(this.#clock.now()).toISOString(),
      message,
    };
    this.#log(`${message}. The CPU is used instead`);
    try {
      writeGpuFailure(this.#gpuPath, this.#gpuFailure);
    } catch (writeError) {
      this.#log(`Cannot remember the GPU failure in ${this.#gpuPath}: ${String(writeError)}`);
    }
    this.#emit();
  }

  #gpuState(): GpuState {
    const failure = this.#gpuFailure;
    const system = this.#system;
    const applies =
      failure !== undefined &&
      (system === undefined ||
        (system.gpu?.id === failure.device && system.library === failure.library));
    if (failure !== undefined && applies) return { state: "failed", message: failure.message };
    return system?.gpu === null ? { state: "none" } : { state: "available" };
  }

  #engineEnded(message: string): void {
    this.#loaded = undefined;
    this.#setEngine({ state: "failed", message: messageText(message, maxEngineMessageLength) });
  }

  #release(): void {
    this.#holds--;
    this.#becameIdle();
  }

  #becameIdle() {
    if (this.#holds || this.#calls || this.#loading || this.#closing.signal.aborted) return;
    if (!this.#dictating) this.#emit();
    if (this.#closeOnRelease) {
      this.#closeOnRelease = false;
      void this.#close("the dictation settings changed");
      return;
    }
    this.#idleSince = this.#clock.now();
    this.#scheduleUnload();
  }

  #scheduleUnload() {
    this.#stopIdleTimer();
    const minutes = this.#settings.unloadAfterMinutes;
    if (
      minutes === null ||
      this.#holds ||
      this.#calls ||
      this.#loading ||
      this.#engineState.state === "stopped"
    )
      return;
    const delay = this.#idleSince + minutes * 60_000 - this.#clock.now();
    if (delay <= 0) {
      void this.#close("idle");
      return;
    }
    this.#idleTimer = this.#clock.setTimeout(() => {
      this.#idleTimer = undefined;
      if (!this.#holds && !this.#calls && !this.#loading) void this.#close("idle");
    }, delay);
  }

  #stopIdleTimer(): void {
    if (this.#idleTimer === undefined) return;
    this.#clock.clearTimeout(this.#idleTimer);
    this.#idleTimer = undefined;
  }

  async #close(reason: string): Promise<void> {
    this.#stopIdleTimer();
    this.#loaded = undefined;
    this.#log(`Closing the speech engine: ${reason}`);
    await this.#engine.close();
    if (!this.#loading && !this.#loaded) this.#setEngine({ state: "stopped" });
  }

  #entry(id: string): ModelEntry {
    const entry = this.#options.list.models.find((model) => model.id === id);
    if (entry === undefined) {
      throw new MethodError(
        errorCode.invalidParams,
        `This server has no dictation model with the id ${id}`,
      );
    }
    return entry;
  }

  #presence(entry: ModelEntry): ModelDownload {
    const ready =
      this.#files.isPresent(entry) && this.#files.isPresent(this.#options.list.voiceDetection);
    return { state: ready ? "ready" : "absent" };
  }

  #setDownload(id: string, download: ModelDownload): void {
    this.#downloads.set(id, download);
    this.#emit();
  }

  #setEngine(state: EngineState): void {
    this.#engineState = state;
    this.#emit();
  }

  #emit(): void {
    if (this.#listeners.size === 0) return;
    const state = this.state();
    for (const listener of this.#listeners) listener(state);
  }
}

function isGpuFailure(error: unknown): error is EngineError {
  return error instanceof EngineError && !(error instanceof EngineClosed);
}

function engineFailure(error: unknown): EngineState {
  if (error instanceof EngineClosed) return { state: "stopped" };
  return { state: "failed", message: engineMessage(error) };
}

function engineMessage(error: unknown): string {
  return messageText(
    error instanceof Error ? error.message : String(error),
    maxEngineMessageLength,
  );
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

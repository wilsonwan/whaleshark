import {
  errorCode,
  maxDownloadMessageLength,
  maxReadAloudPieces,
  maxReadings,
  maxReadingsPerConnection,
  type EngineState,
  type ModelDownload,
  type ParsedParams,
  type ReadAloudService,
  type ReadAloudState,
} from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { httpsSource, type DownloadSource } from "../dictation/download-source.ts";
import { DownloadCancelled, DownloadError, Downloader } from "../dictation/downloads.ts";
import { messageText } from "../dictation/message-text.ts";
import { ModelFiles } from "../dictation/model-files.ts";
import type { ModelFile, StoredFile } from "../dictation/models.ts";
import { ProviderError } from "../dictation/cloud-request.ts";
import type { FeatureKeys } from "../cloud-keys.ts";
import { MethodError } from "../method-error.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { services, type CloudModel, type CloudVoice } from "./cloud-services.ts";
import { CloudVoices } from "./cloud-voices.ts";
import { allFiles, type ReadAloudFiles } from "./files.ts";
import { joined, piecesOf, type Piece } from "./pieces.ts";
import { unpackLibrary } from "./runtime.ts";
import { atSpeed } from "./sound.ts";
import type { VoicePaths } from "./voice-backend.ts";
import { VoiceEngine, VoiceError, type VoiceProgram } from "./voice-engine.ts";

/** A reading no one asked a piece of for this long ends. */
export const readingIdleMs = 10 * 60_000;
const maxListRequests = 8;

export interface ReadAloudOptions {
  dataDir: string;
  keys: FeatureKeys;
  files: ReadAloudFiles;
  program: () => VoiceProgram;
  source?: DownloadSource;
  freeSpace?: (path: string) => Promise<number | undefined>;
  log: (line: string) => void;
  clock?: SessionClock;
  /** Takes the place of each cloud service's own origin, for tests. */
  cloudOrigin?: string;
}

type Say = (text: string, speed: number, signal: AbortSignal) => Promise<Int16Array>;

interface Reading {
  id: string;
  owner: object;
  text: string;
  pieces: readonly Piece[];
  say: Say;
  /** Null for the model. */
  service: ReadAloudService | null;
  speed: number;
  next: number;
  ahead: Promise<Int16Array> | undefined;
  asking: boolean;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  onEnd: () => void;
}

function base64(pcm: Int16Array): string {
  const bytes = Buffer.alloc(pcm.length * 2);
  for (let index = 0; index < pcm.length; index++) bytes.writeInt16LE(pcm[index]!, index * 2);
  return bytes.toString("base64");
}

/**
 * Reads text aloud with a local model or a cloud service. Text goes to the one chosen only, and is
 * not logged.
 */
export class ReadAloud {
  #options: ReadAloudOptions;
  #folder: ModelFiles;
  #downloader: Downloader;
  #download: ModelDownload;
  #downloading: AbortController | undefined;
  #verified = false;
  #engine: VoiceEngine;
  #engineState: EngineState = { state: "stopped" };
  #cloud: CloudVoices;
  /** The requests for a service's lists that are open. */
  #asking = new Map<AbortController, ReadAloudService>();
  #readings = new Map<string, Reading>();
  #listeners = new Set<(state: ReadAloudState) => void>();

  constructor(options: ReadAloudOptions) {
    this.#options = options;
    this.#cloud = new CloudVoices({
      dataDir: options.dataDir,
      keys: options.keys,
      clock: options.clock ?? systemSessionClock,
      log: options.log,
      ...(options.cloudOrigin && { origin: options.cloudOrigin }),
    });
    options.keys.onOtherChange(() => this.#afterCloudChange());
    this.#folder = new ModelFiles({
      dataDir: options.dataDir,
      directory: join(options.dataDir, "read-aloud", "models"),
      files: [...allFiles(options.files), ...this.#runtimeFiles()],
      log: options.log,
    });
    this.#downloader = new Downloader({
      folder: this.#folder,
      source: options.source ?? httpsSource,
      log: options.log,
      ...(options.freeSpace ? { freeSpace: options.freeSpace } : {}),
    });
    this.#download = this.#presence();
    this.#engine = new VoiceEngine({
      program: options.program,
      log: options.log,
      onState: (state) => {
        this.#engineState = state;
        this.#emit();
      },
    });
  }

  get busy(): boolean {
    return this.#readings.size > 0 || this.#downloading !== undefined;
  }

  state(): ReadAloudState {
    const { files } = this.#options;
    return {
      model: {
        id: files.id,
        name: files.name,
        bytes: [...allFiles(files), ...(files.runtime ? [files.runtime.archive] : [])].reduce(
          (sum, file) => sum + file.bytes,
          0,
        ),
        licence: files.licence,
        download: this.#download,
      },
      voices: files.voices.map(({ id, name }) => ({ id, name, language: files.language })),
      engine: this.#engineState,
      cloud: this.#cloud.state(),
    };
  }

  async configure(params: ParsedParams<"readAloud.configure">): Promise<void> {
    await this.#cloud.configure(params);
    this.#afterCloudChange();
  }

  setKey(service: ReadAloudService, key: string): void {
    this.#cloud.setKey(service, key);
    this.#emit();
  }

  useDictationKey(service: ReadAloudService): void {
    this.#cloud.useDictationKey(service);
    this.#emit();
  }

  removeKey(service: ReadAloudService): void {
    this.#cloud.removeKey(service);
    this.#afterCloudChange();
  }

  consent(params: ParsedParams<"readAloud.consent">): void {
    this.#cloud.consent(params);
    this.#afterCloudChange();
  }

  cloudModels(service: ReadAloudService): Promise<CloudModel[]> {
    return this.#list(service, (signal) => this.#cloud.models(service, signal));
  }

  cloudVoices(service: ReadAloudService, model: string | null): Promise<CloudVoice[]> {
    return this.#list(service, (signal) => this.#cloud.voices(service, model, signal));
  }

  subscribe(listener: (state: ReadAloudState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async download(): Promise<void> {
    if (this.#presence().state === "ready") {
      this.#setDownload({ state: "ready" });
      return;
    }
    if (this.#downloading) return;
    const files = this.#downloads().filter((file) => !this.#folder.isPresent(file));
    const controller = new AbortController();
    this.#downloading = controller;
    try {
      await this.#downloader.checkSpace(files);
    } catch (error) {
      this.#downloading = undefined;
      if (error instanceof DownloadError) throw new MethodError(error.code, error.message);
      throw error;
    }
    const total = files.reduce((sum, file) => sum + file.bytes, 0);
    this.#setDownload({ state: "downloading", received: 0, total });
    void this.#downloader
      .download(files, {
        signal: controller.signal,
        onProgress: (received, all) =>
          this.#setDownload({ state: "downloading", received, total: all }),
      })
      .then(() => this.#unpackRuntime())
      .then(
        () => this.#setDownload(this.#presence()),
        (error: unknown) => {
          if (error instanceof DownloadCancelled) this.#setDownload(this.#presence());
          else if (error instanceof DownloadError)
            this.#setDownload({
              state: "failed",
              code: error.code,
              message: messageText(error.message, maxDownloadMessageLength),
            });
          else if (!controller.signal.aborted) {
            this.#options.log(`The download of the read-aloud model failed: ${String(error)}`);
            this.#setDownload({
              state: "failed",
              code: errorCode.downloadFailed,
              message: "The download failed in the server",
            });
          }
        },
      )
      .finally(() => {
        if (this.#downloading === controller) this.#downloading = undefined;
      });
  }

  cancelDownload(): void {
    this.#downloading?.abort(new DownloadCancelled());
  }

  deleteModel(): void {
    this.cancelDownload();
    for (const reading of this.#readings.values()) if (reading.service === null) this.#end(reading);
    this.#engine.close();
    for (const file of [...allFiles(this.#options.files), ...this.#runtimeFiles()])
      this.#folder.remove(file);
    this.#verified = false;
    this.#setDownload(this.#presence());
  }

  /**
   * Starts a reading for its owner, the connection, and calls `onEnd` once it ends, however it
   * ends.
   */
  start(
    owner: object,
    params: ParsedParams<"readAloud.start">,
    onEnd: () => void,
  ): { reading: string; pieces: Piece[] } {
    const { cloud } = params;
    const say = cloud ? this.#cloudVoice(cloud) : this.#modelVoice(params.voice);
    const mine = [...this.#readings.values()].filter((reading) => reading.owner === owner);
    if (mine.length >= maxReadingsPerConnection || this.#readings.size >= maxReadings)
      throw new MethodError(errorCode.limitReached, "Too many readings are open");
    const longest = cloud && services[cloud.service].longest;
    const cut = piecesOf(params.text, longest);
    const pieces = longest ? joined(params.text, cut, longest) : cut;
    if (pieces.length === 0) throw new MethodError(errorCode.invalidParams, "Nothing to read");
    if (pieces.length > maxReadAloudPieces)
      throw new MethodError(errorCode.invalidParams, "The text has too many sentences");
    const reading: Reading = {
      id: randomUUID(),
      owner,
      text: params.text,
      pieces,
      say,
      service: cloud?.service ?? null,
      speed: params.speed,
      next: 0,
      ahead: undefined,
      asking: false,
      controller: new AbortController(),
      timer: setTimeout(() => this.#end(reading), readingIdleMs),
      onEnd,
    };
    this.#readings.set(reading.id, reading);
    this.#makeAhead(reading);
    return { reading: reading.id, pieces };
  }

  async next(
    owner: object,
    id: string,
    speed: number | undefined,
  ): Promise<{ piece: number; audio: string; last: boolean }> {
    const reading = this.#owned(owner, id);
    if (reading.asking) throw new MethodError(errorCode.conflict, "A piece is already on its way");
    if (speed !== undefined) reading.speed = speed;
    reading.timer.refresh();
    reading.asking = true;
    const piece = reading.next - 1;
    try {
      const pcm = await reading.ahead!;
      if (reading.controller.signal.aborted)
        throw new MethodError(errorCode.notFound, "The reading has ended");
      const last = piece === reading.pieces.length - 1;
      if (last) this.#end(reading);
      else this.#makeAhead(reading);
      return { piece, audio: base64(pcm), last };
    } catch (error) {
      const ended = reading.controller.signal.aborted;
      this.#end(reading);
      if (error instanceof MethodError) throw error;
      if (ended) throw new MethodError(errorCode.notFound, "The reading has ended");
      throw new MethodError(
        errorCode.failed,
        error instanceof VoiceError || error instanceof ProviderError
          ? error.message
          : "The voice failed",
      );
    } finally {
      reading.asking = false;
    }
  }

  stop(owner: object, id: string): void {
    const reading = this.#readings.get(id);
    if (reading?.owner === owner) this.#end(reading);
  }

  close(): void {
    for (const reading of this.#readings.values()) this.#end(reading);
    for (const controller of this.#asking.keys()) controller.abort();
    this.cancelDownload();
    this.#engine.close();
  }

  #modelVoice(voice: string | undefined): Say {
    if (this.#download.state !== "ready")
      throw new MethodError(errorCode.modelMissing, "The read-aloud model is not downloaded");
    if (voice === undefined || !this.#options.files.voices.some(({ id }) => id === voice))
      throw new MethodError(errorCode.invalidParams, "Unknown voice");
    return async (text, speed, signal) =>
      this.#engine.speak(await this.#paths(), text, voice, speed, signal);
  }

  #cloudVoice(voice: NonNullable<ParsedParams<"readAloud.start">["cloud"]>): Say {
    this.#cloud.check(voice.service);
    if (voice.model === null && services[voice.service].hasModels)
      throw new MethodError(errorCode.invalidParams, "Choose a model in Read aloud settings.");
    return async (text, speed, signal) =>
      atSpeed(await this.#cloud.say(voice, text, signal), speed);
  }

  /** Ends what a service may no longer be used for, at once. */
  #afterCloudChange() {
    const allowed = (service: ReadAloudService) => {
      try {
        this.#cloud.check(service);
        return true;
      } catch {
        return false;
      }
    };
    for (const reading of this.#readings.values())
      if (reading.service && !allowed(reading.service)) this.#end(reading);
    for (const [controller, service] of this.#asking) if (!allowed(service)) controller.abort();
    this.#emit();
  }

  async #list<Item>(
    service: ReadAloudService,
    get: (signal: AbortSignal) => Promise<Item[]>,
  ): Promise<Item[]> {
    if (this.#asking.size >= maxListRequests)
      throw new MethodError(errorCode.limitReached, "Too many lists are being read. Try again.");
    const controller = new AbortController();
    this.#asking.set(controller, service);
    try {
      return await get(controller.signal);
    } catch (error) {
      if (error instanceof ProviderError) throw new MethodError(errorCode.failed, error.message);
      throw error;
    } finally {
      this.#asking.delete(controller);
    }
  }

  #owned(owner: object, id: string): Reading {
    const reading = this.#readings.get(id);
    if (!reading || reading.owner !== owner)
      throw new MethodError(errorCode.notFound, "No reading of this connection has this id");
    return reading;
  }

  #makeAhead(reading: Reading) {
    const piece = reading.pieces[reading.next++]!;
    const text = reading.text.slice(piece.start, piece.end);
    reading.ahead = reading.say(text, reading.speed, reading.controller.signal);
    reading.ahead.catch(() => {});
  }

  async #paths(): Promise<VoicePaths> {
    const { files } = this.#options;
    if (!this.#verified) {
      for (const file of this.#loaded()) {
        if (!(await this.#folder.verify(file))) {
          this.#setDownload(this.#presence());
          throw new VoiceError("A file of the read-aloud model is missing or damaged");
        }
      }
      this.#verified = true;
    }
    return {
      model: this.#folder.path(files.model),
      tokenizer: this.#folder.path(files.tokenizer),
      lexicons: files.lexicons.map((file) => this.#folder.path(file)),
      voices: Object.fromEntries(
        files.voices.map((voice) => [voice.id, this.#folder.path(voice.file)]),
      ),
      ...(files.runtime && { runtime: this.#folder.directory }),
    };
  }

  #runtimeFiles(): StoredFile[] {
    const { runtime } = this.#options.files;
    return runtime ? [runtime.archive, runtime.library] : [];
  }

  /** The files the voice loads. */
  #loaded(): StoredFile[] {
    const { files } = this.#options;
    return [...allFiles(files), ...(files.runtime ? [files.runtime.library] : [])];
  }

  /** The files to download: the runtime's archive only while its library is missing. */
  #downloads(): ModelFile[] {
    const { runtime } = this.#options.files;
    const archive = runtime && !this.#folder.isPresent(runtime.library) ? [runtime.archive] : [];
    return [...allFiles(this.#options.files), ...archive];
  }

  async #unpackRuntime(): Promise<void> {
    const { runtime } = this.#options.files;
    if (!runtime || this.#folder.isPresent(runtime.library)) return;
    try {
      await unpackLibrary(
        this.#folder.path(runtime.archive),
        runtime.library,
        this.#folder.path(runtime.library),
      );
      this.#folder.record(runtime.library);
      this.#options.log(`Unpacked ${runtime.library.file}`);
    } finally {
      this.#folder.remove(runtime.archive);
    }
  }

  #end(reading: Reading) {
    if (this.#readings.get(reading.id) !== reading) return;
    this.#readings.delete(reading.id);
    clearTimeout(reading.timer);
    reading.controller.abort();
    reading.onEnd();
  }

  #presence(): ModelDownload {
    return this.#loaded().every((file) => this.#folder.isPresent(file))
      ? { state: "ready" }
      : { state: "absent" };
  }

  #setDownload(next: ModelDownload) {
    this.#download = next;
    this.#emit();
  }

  #emit() {
    const state = this.state();
    for (const listener of this.#listeners) listener(state);
  }
}

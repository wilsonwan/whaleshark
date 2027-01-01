import { mockWordLists } from "./mock-word-lists";
import { providerNames } from "./display";
import type { Microphone } from "./microphone";
import {
  cloudProviders,
  dictationOptionsSchema,
  dictationBeginParamsSchema,
  errorCode,
  maxAgentIdLength,
  type CloudProvider,
  type DictationModel,
  type ModelDownload,
} from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions";
import type {
  CloudSettings,
  DictationEvent,
  DictationListener,
  DictationSource,
  DictationStatus,
  MachineDictation,
  UnavailableReason,
} from "./source";

/** Calls `tick` at a steady pace until the stop it returns is called. */
export type Ticker = (tick: () => void) => () => void;

export const ticksPerDownload = 10;

export const intervalTicker =
  (ms: number): Ticker =>
  (tick) => {
    const id = setInterval(tick, ms);
    return () => clearInterval(id);
  };

type SampleModel = Omit<DictationModel, "download">;

/** The server's models, in its order, with the sizes of the files it downloads. */
export const sampleModels: readonly SampleModel[] = [
  {
    id: "cohere-2-nano",
    name: "Cohere Transcribe 2 Nano",
    bytes: 527797280,
    licence: "Apache-2.0",
    languages: "14 languages",
    languageCodes: "en fr de it es pt el nl pl zh ja ko vi ar".split(" "),
    wordList: false,
    liveText: false,
    measured: { wordErrors: 4.05, cpuSpeed: 18.93, gpuSpeed: 31.34 },
  },
  {
    id: "cohere-2",
    name: "Cohere Transcribe 2",
    bytes: 2352361856,
    licence: "Apache-2.0",
    languages: "14 languages",
    languageCodes: "en fr de it es pt el nl pl zh ja ko vi ar".split(" "),
    wordList: false,
    liveText: false,
    measured: { wordErrors: 3.27, cpuSpeed: 5.08, gpuSpeed: 9.41 },
  },
  {
    id: "parakeet-unified-en",
    name: "Parakeet Unified English",
    bytes: 731357568,
    licence: "NVIDIA Open Model Licence",
    languages: "English",
    wordList: true,
    liveText: true,
    measured: { wordErrors: 3.99, cpuSpeed: 13.96, gpuSpeed: 25.28 },
  },
  {
    id: "parakeet-tdt-v2",
    name: "Parakeet TDT 0.6B v2",
    bytes: 729574912,
    licence: "CC-BY-4.0",
    languages: "English",
    wordList: true,
    liveText: false,
    measured: { wordErrors: 4.11, cpuSpeed: 14.27, gpuSpeed: 27.44 },
  },
  {
    id: "parakeet-tdt-v3",
    name: "Parakeet TDT 0.6B v3 (25 languages)",
    bytes: 739508576,
    licence: "CC-BY-4.0",
    languages: "25 languages",
    wordList: true,
    liveText: false,
    measured: { wordErrors: 4.83, cpuSpeed: 13.66, gpuSpeed: 25.06 },
  },
  {
    id: "qwen3-asr-0.6b",
    name: "Qwen3-ASR 0.6B",
    bytes: 850423456,
    licence: "Apache-2.0",
    languages: "30 languages",
    wordList: true,
    liveText: false,
    measured: { wordErrors: 4.23, cpuSpeed: 5.29, gpuSpeed: 9.71 },
  },
  {
    id: "qwen3-asr-1.7b",
    name: "Qwen3-ASR 1.7B",
    bytes: 2185030624,
    licence: "Apache-2.0",
    languages: "30 languages",
    wordList: true,
    liveText: false,
    measured: { wordErrors: 3.23, cpuSpeed: 2.47, gpuSpeed: 4.08 },
  },
];

const downloadedAtStart = new Set(["cohere-2-nano", "parakeet-unified-en"]);

const sampleCloudModels: Record<CloudProvider, string | null> = {
  openai: "gpt-transcribe",
  xai: "grok-voice-transcribe-2.0",
  groq: "whisper-large-v3-turbo",
  openrouter: "openai/whisper-large-v3",
  custom: null,
};

export function sampleDictation(): MachineDictation {
  return {
    models: sampleModels.map((model) => ({
      ...model,
      download: { state: downloadedAtStart.has(model.id) ? "ready" : "absent" },
    })),
    model: sampleModels[0]!.id,
    device: "auto",
    engine: { state: "stopped" },
    using: null,
    gpu: { state: "available" },
    dictating: false,
    cleanUp: false,
    cloud: {
      provider: "local",
      cloudFallback: false,
      customAddress: null,
      voiceDetection: { state: "ready" },
      providers: cloudProviders.map((id) => ({
        id,
        model: sampleCloudModels[id],
        keySet: false,
        consented: false,
      })),
    },
  };
}

export interface MockDictationSource extends DictationSource {
  emit: (event: DictationEvent) => void;
  update: (change: Partial<MachineDictation>) => void;
  setUnavailable: (reason: UnavailableReason | null) => void;
  failNext: (message: string) => void;
}

export function createMockDictationSource({
  ticker,
  engines = true,
  options = engines,
  recommended,
  initial = { ...sampleDictation(), cleanUpInstructions: "", correctionPhrase: "" },
  pieces = ["Check the connection", "and try again."],
  microphone = {
    inputs: async () => [],
    watchInputs: () => () => {},
    start: async () => async () => {},
  },
}: {
  ticker: Ticker;
  /** Whether it takes an engine and terms on begin, as a newer server does. */
  engines?: boolean;
  options?: boolean;
  /** The model it recommends, in place of the one it uses. */
  recommended?: string | null;
  initial?: MachineDictation;
  microphone?: Microphone;
  pieces?: readonly string[];
}): MockDictationSource {
  let sequence = 0;
  let recording:
    | {
        id: string;
        provider: CloudSettings["provider"];
        listener: DictationListener;
        stop: () => void;
        finishing: boolean;
      }
    | undefined;
  let machine = initial;
  let unavailable: UnavailableReason | null = null;
  let status: DictationStatus = { status: "available", state: machine, engines, options };
  let nextFailure: string | null = null;
  let stopTicking: (() => void) | undefined;
  const listeners = new Set<() => void>();

  function publish() {
    status =
      unavailable === null
        ? { status: "available", state: machine, engines, options }
        : { status: "unavailable", reason: unavailable };
    for (const listener of listeners) listener();
  }

  function setDownload(id: string, download: ModelDownload) {
    machine = {
      ...machine,
      models: machine.models.map((model) => (model.id === id ? { ...model, download } : model)),
    };
    publish();
  }

  const downloading = () => machine.models.find((model) => model.download.state === "downloading");

  function tick() {
    const model = downloading();
    if (!model || model.download.state !== "downloading") {
      stopTicking?.();
      stopTicking = undefined;
      return;
    }
    const { total } = model.download;
    const received = Math.min(total, model.download.received + Math.ceil(total / ticksPerDownload));
    if (received < total) {
      setDownload(model.id, { state: "downloading", received, total });
      return;
    }
    stopTicking?.();
    stopTicking = undefined;
    setDownload(model.id, { state: "ready" });
  }

  function act<T = void>(run: () => Outcome<T>): Promise<Outcome<T>> {
    if (nextFailure !== null) {
      const message = nextFailure;
      nextFailure = null;
      return Promise.resolve(failed(message));
    }
    if (unavailable !== null) {
      return Promise.resolve(failed("The app is not connected"));
    }
    return Promise.resolve(run());
  }

  function find(id: string) {
    return machine.models.find((model) => model.id === id);
  }

  const noModel = (id: string) =>
    failed<void>(
      `This connection has no dictation model with the id ${id}`,
      errorCode.invalidParams,
    );

  function clearRecording() {
    recording?.stop();
    recording = undefined;
    machine = { ...machine, dictating: false };
  }

  function emit(event: DictationEvent) {
    if (recording?.id !== event.data.dictation) return;
    const { listener } = recording;
    if (event.name === "dictation.ended") {
      clearRecording();
      publish();
    }
    listener(event);
  }

  function setCloud(cloud: CloudSettings) {
    machine = { ...machine, cloud };
    if (
      recording &&
      recording.provider !== "local" &&
      !cloud.providers.find((entry) => entry.id === recording?.provider)?.consented
    ) {
      emit({
        name: "dictation.ended",
        data: { dictation: recording.id, reason: "cancelled", message: null },
      });
    } else publish();
  }

  function updateProvider(
    provider: CloudProvider,
    change: Partial<CloudSettings["providers"][number]>,
  ) {
    return act<void>(() => {
      const { cloud } = machine;
      if (!cloud) return failed("Cloud dictation is unavailable.");
      setCloud({
        ...cloud,
        providers: cloud.providers.map((entry) =>
          entry.id === provider ? { ...entry, ...change } : entry,
        ),
      });
      return ok(undefined);
    });
  }

  return {
    emit,
    ...mockWordLists(act),
    begin: (listener, params) =>
      act(() => {
        const sampleAgent =
          params.agent &&
          params.agent.length <= maxAgentIdLength &&
          /^sample-[a-z]+(?:-[a-z]+)*$/.test(params.agent);
        const agent = sampleAgent ? undefined : params.agent;
        if (!dictationBeginParamsSchema.safeParse({ ...params, agent }).success)
          return failed("Invalid folder or agent", errorCode.invalidParams);
        if (machine.dictating) return failed("Already in use", errorCode.dictationBusy);
        const provider = (engines && params.engine) || (machine.cloud?.provider ?? "local");
        const model = find(machine.model);
        if (provider === "local") {
          if (model?.download.state !== "ready")
            return failed("Not downloaded", errorCode.modelMissing);
        } else {
          const entry = machine.cloud?.providers.find((item) => item.id === provider);
          if (!entry?.model || (provider === "custom" && !machine.cloud?.customAddress))
            return failed(
              "Set the custom address and model in Dictation settings.",
              errorCode.invalidParams,
            );
          const name = providerNames[provider];
          if (!entry.consented)
            return failed(
              `Allow ${name} in Dictation settings before dictating.`,
              errorCode.cloudConsentNeeded,
            );
          if (!entry.keySet) return failed(`No key is set for ${name}.`, errorCode.cloudKeyMissing);
        }
        const dictation = `sample-${++sequence}`;
        const liveText =
          machine.liveText !== false && provider === "local" && model?.liveText === true;
        let piece = 0;
        let previewed = false;
        const stop = ticker(() => {
          if (!recording || recording.id !== dictation) return;
          const text = pieces[piece];
          if (text && liveText && !previewed && !recording.finishing) {
            const split = text.indexOf(" ") + 1;
            emit({
              name: "dictation.preview",
              data: {
                dictation,
                piece,
                committed: text.slice(0, split),
                tentative: text.slice(split),
              },
            });
            previewed = true;
            return;
          }
          if (text) {
            emit({ name: "dictation.text", data: { dictation, piece, text } });
            previewed = false;
            piece++;
          }
          if (recording.finishing)
            emit({
              name: "dictation.ended",
              data: { dictation, reason: "finished", message: null },
            });
        });
        recording = { id: dictation, provider, listener, stop, finishing: false };
        machine = { ...machine, dictating: true };
        publish();
        return ok({
          dictation,
          model: provider === "local" ? machine.model : `cloud.${provider}`,
          liveText,
        });
      }),
    audio: () => act(() => ok(undefined)),
    skipCleanUp: (id) =>
      act(() => {
        emit({
          name: "dictation.ended",
          data: { dictation: id, reason: "finished", message: null },
        });
        return ok(undefined);
      }),
    finish: (id) =>
      act(() => {
        if (recording?.id === id) recording.finishing = true;
        return ok(undefined);
      }),
    cancel: (id) =>
      act(() => {
        emit({
          name: "dictation.ended",
          data: { dictation: id, reason: "cancelled", message: null },
        });
        return ok(undefined);
      }),
    sample: true,
    microphone,
    state: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    configure: (change) =>
      act(() => {
        if (change.model !== undefined && !find(change.model)) return noModel(change.model);
        machine = {
          ...machine,
          ...(change.cleanUpInstructions !== undefined && {
            cleanUpInstructions: change.cleanUpInstructions,
          }),
          ...(change.correctionPhrase !== undefined && {
            correctionPhrase: change.correctionPhrase,
          }),
          ...dictationOptionsSchema.partial().parse(change),
          ...(change.cleanUp === undefined ? {} : { cleanUp: change.cleanUp }),
          ...(change.model === undefined ? {} : { model: change.model }),
          ...(change.device === undefined ? {} : { device: change.device }),
        };
        const { cloud } = machine;
        if (cloud) {
          const { customAddress = cloud.customAddress, cloudModels } = change;
          setCloud({
            ...cloud,
            provider: change.provider ?? cloud.provider,
            cloudFallback: change.cloudFallback ?? cloud.cloudFallback,
            customAddress,
            providers: cloud.providers.map((entry) => ({
              ...entry,
              model: cloudModels?.[entry.id] ?? entry.model,
              consented:
                entry.consented && (entry.id !== "custom" || customAddress === cloud.customAddress),
            })),
          });
        } else publish();
        return ok(undefined);
      }),
    setKey: ({ provider }) => updateProvider(provider, { keySet: true, keySharing: undefined }),
    removeKey: ({ provider }) => updateProvider(provider, { keySet: false, keySharing: undefined }),
    consent: ({ provider, address, given = true }) => {
      if (given && provider === "custom" && address !== machine.cloud?.customAddress)
        return Promise.resolve(
          failed("Consent must name the current custom address.", errorCode.invalidParams),
        );
      return updateProvider(provider, { consented: given });
    },
    download: (id) =>
      act(() => {
        const model = find(id);
        if (!model) return noModel(id);
        if (model.download.state === "ready") return ok(undefined);
        if (downloading()) {
          return failed(
            "Another model is downloading, so this one cannot start",
            errorCode.downloadBusy,
          );
        }
        setDownload(id, { state: "downloading", received: 0, total: model.bytes });
        stopTicking = ticker(tick);
        return ok(undefined);
      }),
    cancelDownload: (id) =>
      act(() => {
        const model = find(id);
        if (!model) return noModel(id);
        if (model.download.state !== "downloading") return ok(undefined);
        stopTicking?.();
        stopTicking = undefined;
        setDownload(id, { state: "absent" });
        return ok(undefined);
      }),
    deleteModel: (id) =>
      act(() => {
        const model = find(id);
        if (!model) return noModel(id);
        if (machine.dictating && machine.model === id) {
          return failed("The model is in use by a running dictation", errorCode.dictationBusy);
        }
        if (model.download.state === "downloading") {
          stopTicking?.();
          stopTicking = undefined;
        }
        setDownload(id, { state: "absent" });
        return ok(undefined);
      }),
    unload: () =>
      act(() => {
        machine = { ...machine, engine: { state: "stopped" }, using: null };
        publish();
        return ok(undefined);
      }),
    resetGpu: () =>
      act(() => {
        if (machine.gpu.state === "failed") {
          machine = { ...machine, gpu: { state: "available" } };
          publish();
        }
        return ok(undefined);
      }),
    recommend: () => act(() => ok(recommended === undefined ? machine.model : recommended)),
    update: (change) => {
      machine = { ...machine, ...change };
      publish();
    },
    setUnavailable: (reason) => {
      if (recording) clearRecording();
      unavailable = reason;
      publish();
    },
    failNext: (message) => {
      nextFailure = message;
    },
  };
}

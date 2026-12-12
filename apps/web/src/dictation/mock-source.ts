import type { Microphone } from "./microphone";
import { errorCode, type DictationModel, type ModelDownload } from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import type {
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
    languages: "Multilingual",
    wordList: false,
    liveText: false,
  },
  {
    id: "cohere-2",
    name: "Cohere Transcribe 2",
    bytes: 2352361856,
    licence: "Apache-2.0",
    languages: "Multilingual",
    wordList: false,
    liveText: false,
  },
  {
    id: "parakeet-unified-en",
    name: "Parakeet Unified English",
    bytes: 731357568,
    licence: "NVIDIA Open Model Licence",
    languages: "English",
    wordList: true,
    liveText: true,
  },
  {
    id: "parakeet-tdt-v2",
    name: "Parakeet TDT 0.6B v2",
    bytes: 729574912,
    licence: "CC-BY-4.0",
    languages: "English",
    wordList: true,
    liveText: false,
  },
  {
    id: "parakeet-tdt-v3",
    name: "Parakeet TDT 0.6B v3 (25 languages)",
    bytes: 739508576,
    licence: "CC-BY-4.0",
    languages: "25 languages",
    wordList: true,
    liveText: false,
  },
  {
    id: "qwen3-asr-0.6b",
    name: "Qwen3-ASR 0.6B",
    bytes: 850423456,
    licence: "Apache-2.0",
    languages: "Multilingual",
    wordList: true,
    liveText: false,
  },
  {
    id: "qwen3-asr-1.7b",
    name: "Qwen3-ASR 1.7B",
    bytes: 2185030624,
    licence: "Apache-2.0",
    languages: "Multilingual",
    wordList: true,
    liveText: false,
  },
];

const downloadedAtStart = new Set(["cohere-2-nano", "parakeet-unified-en"]);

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
  };
}

export interface MockDictationSource extends DictationSource {
  update: (change: Partial<MachineDictation>) => void;
  setUnavailable: (reason: UnavailableReason) => void;
  failNext: (message: string) => void;
}

export function createMockDictationSource({
  ticker,
  initial = sampleDictation(),
  microphone = {
    inputs: async () => [],
    watchInputs: () => () => {},
    start: async () => async () => {},
  },
}: {
  ticker: Ticker;
  initial?: MachineDictation;
  microphone?: Microphone;
}): MockDictationSource {
  let machine = initial;
  let unavailable: UnavailableReason | null = null;
  let status: DictationStatus = { status: "available", state: machine };
  let nextFailure: string | null = null;
  let stopTicking: (() => void) | undefined;
  const listeners = new Set<() => void>();

  function publish() {
    status =
      unavailable === null
        ? { status: "available", state: machine }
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

  function act(run: () => Outcome<void>): Promise<Outcome<void>> {
    if (nextFailure !== null) {
      const message = nextFailure;
      nextFailure = null;
      return Promise.resolve(failed(message));
    }
    if (unavailable !== null) {
      return Promise.resolve(failed("The app is not connected to the machine"));
    }
    return Promise.resolve(run());
  }

  function find(id: string) {
    return machine.models.find((model) => model.id === id);
  }

  const noModel = (id: string) =>
    failed<void>(`This machine has no dictation model with the id ${id}`, errorCode.invalidParams);

  return {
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
          ...(change.model === undefined ? {} : { model: change.model }),
          ...(change.device === undefined ? {} : { device: change.device }),
        };
        publish();
        return ok(undefined);
      }),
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
    resetGpu: () =>
      act(() => {
        if (machine.gpu.state === "failed") {
          machine = { ...machine, gpu: { state: "available" } };
          publish();
        }
        return ok(undefined);
      }),
    update: (change) => {
      machine = { ...machine, ...change };
      publish();
    },
    setUnavailable: (reason) => {
      unavailable = reason;
      publish();
    },
    failNext: (message) => {
      nextFailure = message;
    },
  };
}

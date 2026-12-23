import type { FeatureKeys } from "../cloud-keys.ts";
import type { Handlers, ServerParts } from "../methods.ts";
import type { DownloadSource } from "../dictation/download-source.ts";
import type { SessionClock } from "../timeline.ts";
import { kokoroFiles, type ReadAloudFiles } from "./files.ts";
import { ReadAloud } from "./read-aloud.ts";
import type { VoiceProgram } from "./voice-engine.ts";

export interface ReadAloudHandlerOptions {
  program?: () => VoiceProgram;
  files?: ReadAloudFiles;
  source?: DownloadSource;
  freeSpace?: (path: string) => Promise<number | undefined>;
  clock?: SessionClock;
}

export type ReadAloudHandlers = Pick<
  Handlers,
  | "readAloud.subscribe"
  | "readAloud.download"
  | "readAloud.cancelDownload"
  | "readAloud.deleteModel"
  | "readAloud.configure"
  | "readAloud.setKey"
  | "readAloud.useDictationKey"
  | "readAloud.removeKey"
  | "readAloud.consent"
  | "readAloud.cloudModels"
  | "readAloud.cloudVoices"
  | "readAloud.start"
  | "readAloud.next"
  | "readAloud.stop"
>;

const streamOf = (reading: string) => `readAloud:${reading}`;

export function createReadAloudHandlers(
  parts: Pick<ServerParts, "dataDir" | "log" | "onStop"> & { keys: FeatureKeys },
  options: ReadAloudHandlerOptions = {},
): { readAloud: ReadAloud; handlers: ReadAloudHandlers } {
  const readAloud = new ReadAloud({
    dataDir: parts.dataDir,
    keys: parts.keys,
    log: parts.log,
    files: options.files ?? kokoroFiles,
    program: options.program ?? (() => ({ backend: "real" })),
    ...(options.source && { source: options.source }),
    ...(options.freeSpace && { freeSpace: options.freeSpace }),
    ...(options.clock && { clock: options.clock }),
  });
  parts.onStop(async () => readAloud.close());
  const handlers: ReadAloudHandlers = {
    "readAloud.subscribe": (_params, call) => {
      call.subscribe(
        "readAloud",
        readAloud.subscribe((state) => call.sendEvent("readAloud.changed", state)),
      );
      return readAloud.state();
    },
    "readAloud.download": async () => {
      await readAloud.download();
      return {};
    },
    "readAloud.cancelDownload": () => {
      readAloud.cancelDownload();
      return {};
    },
    "readAloud.deleteModel": () => {
      readAloud.deleteModel();
      return {};
    },
    "readAloud.configure": async (params) => {
      await readAloud.configure(params);
      return {};
    },
    "readAloud.setKey": ({ service, key }) => {
      readAloud.setKey(service, key);
      return {};
    },
    "readAloud.useDictationKey": ({ service }) => {
      readAloud.useDictationKey(service);
      return {};
    },
    "readAloud.removeKey": ({ service }) => {
      readAloud.removeKey(service);
      return {};
    },
    "readAloud.consent": (params) => {
      readAloud.consent(params);
      return {};
    },
    "readAloud.cloudModels": async ({ service }) => ({
      models: await readAloud.cloudModels(service),
    }),
    "readAloud.cloudVoices": async ({ service, model }) => ({
      voices: await readAloud.cloudVoices(service, model),
    }),
    "readAloud.start": (params, call) => {
      const owner = call.transfers;
      let stream: string | undefined;
      const started = readAloud.start(owner, params, () => {
        if (stream) call.unsubscribe(stream);
      });
      stream = streamOf(started.reading);
      call.subscribe(stream, () => readAloud.stop(owner, started.reading));
      return started;
    },
    "readAloud.next": ({ reading, speed }, call) => readAloud.next(call.transfers, reading, speed),
    "readAloud.stop": ({ reading }, call) => {
      readAloud.stop(call.transfers, reading);
      return {};
    },
  };
  return { readAloud, handlers };
}

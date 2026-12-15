import type { Handlers, ServerParts } from "../methods.ts";
import type { DownloadSource } from "../dictation/download-source.ts";
import { kokoroFiles, type ReadAloudFiles } from "./files.ts";
import { ReadAloud } from "./read-aloud.ts";
import type { VoiceProgram } from "./voice-engine.ts";

export interface ReadAloudHandlerOptions {
  program?: () => VoiceProgram;
  files?: ReadAloudFiles;
  source?: DownloadSource;
  freeSpace?: (path: string) => Promise<number | undefined>;
}

export type ReadAloudHandlers = Pick<
  Handlers,
  | "readAloud.subscribe"
  | "readAloud.download"
  | "readAloud.cancelDownload"
  | "readAloud.deleteModel"
  | "readAloud.start"
  | "readAloud.next"
  | "readAloud.stop"
>;

const streamOf = (reading: string) => `readAloud:${reading}`;

export function createReadAloudHandlers(
  parts: Pick<ServerParts, "dataDir" | "log" | "onStop">,
  options: ReadAloudHandlerOptions = {},
): ReadAloudHandlers {
  const readAloud = new ReadAloud({
    dataDir: parts.dataDir,
    log: parts.log,
    files: options.files ?? kokoroFiles,
    program: options.program ?? (() => ({ backend: "real" })),
    ...(options.source && { source: options.source }),
    ...(options.freeSpace && { freeSpace: options.freeSpace }),
  });
  parts.onStop(async () => readAloud.close());
  return {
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
}

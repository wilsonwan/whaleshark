import type { Handlers, ServerParts } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import type { EngineProgram } from "./child-engine.ts";
import { Dictation } from "./dictation.ts";
import type { DownloadSource } from "./download-source.ts";
import type { ModelList } from "./models.ts";

export interface DictationHandlerOptions {
  list: ModelList;
  program: () => EngineProgram;
  source?: DownloadSource;
  freeSpace?: (path: string) => Promise<number | undefined>;
  clock?: SessionClock;
}

export type DictationHandlers = Pick<
  Handlers,
  | "dictation.subscribe"
  | "dictation.configure"
  | "dictation.download"
  | "dictation.cancelDownload"
  | "dictation.deleteModel"
  | "dictation.resetGpu"
>;

export function createDictationHandlers(
  parts: Pick<ServerParts, "dataDir" | "log" | "onStop">,
  options: DictationHandlerOptions,
): { dictation: Dictation; handlers: DictationHandlers } {
  const dictation = new Dictation({ ...options, dataDir: parts.dataDir, log: parts.log });
  parts.onStop(() => dictation.close());
  return {
    dictation,
    handlers: {
      "dictation.subscribe": (_params, call) => {
        call.subscribe(
          "dictation",
          dictation.subscribe((state) => call.sendEvent("dictation.changed", state)),
        );
        return dictation.state();
      },
      "dictation.configure": (params) => {
        dictation.configure(params);
        return {};
      },
      "dictation.download": async (params) => {
        await dictation.download(params.model);
        return {};
      },
      "dictation.cancelDownload": (params) => {
        dictation.cancelDownload(params.model);
        return {};
      },
      "dictation.deleteModel": async (params) => {
        await dictation.deleteModel(params.model);
        return {};
      },
      "dictation.resetGpu": () => {
        dictation.resetGpu();
        return {};
      },
    },
  };
}

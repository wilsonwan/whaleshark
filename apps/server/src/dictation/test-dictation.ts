import type { DictationHandlerOptions } from "./handlers.ts";
import { modelList } from "./models.ts";

export const fakeDictation: DictationHandlerOptions = {
  list: modelList,
  program: () => ({ backend: "fake", script: { name: "echo" } }),
  source: {
    get: () => Promise.reject(new Error("A test server downloads nothing")),
  },
};

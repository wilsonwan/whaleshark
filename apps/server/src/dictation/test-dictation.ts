import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionClock } from "../timeline.ts";
import type { FakeScript } from "./fake-backend.ts";
import type { DictationHandlerOptions } from "./handlers.ts";
import { modelList, type ModelEntry, type ModelList } from "./models.ts";
import { testFile } from "./test-downloads.ts";

export const fakeDictation: DictationHandlerOptions = {
  list: modelList,
  program: () => ({ backend: "fake", script: { name: "echo" } }),
  source: {
    get: () => Promise.reject(new Error("A test server downloads nothing")),
  },
};

const testContents = {
  small: Buffer.alloc(2048, 1),
  big: Buffer.alloc(8192, 2),
  live: Buffer.alloc(4096, 3),
  voice: Buffer.alloc(1024, 4),
};

const testEntry = (id: string, name: string, content: Buffer, liveText: boolean): ModelEntry => ({
  ...testFile(id, content),
  id,
  name,
  licence: "MIT",
  languages: "English",
  wordList: liveText,
  liveText,
});

/** Small files of known content, so that a test server can verify them. The first is the default. */
export const testModelList: ModelList = {
  models: [
    testEntry("small", "Small model", testContents.small, false),
    testEntry("big", "Big model", testContents.big, false),
    testEntry("live", "Live model", testContents.live, true),
  ],
  voiceDetection: testFile("voice", testContents.voice),
};

/** Writes the test models and the voice detection file where a server on `dataDir` looks. */
export function placeTestModels(dataDir: string): void {
  const folder = join(dataDir, "dictation", "models");
  mkdirSync(folder, { recursive: true });
  const contents = Object.values(testContents);
  const files = [...testModelList.models, testModelList.voiceDetection];
  files.forEach((file, index) => writeFileSync(join(folder, file.file), contents[index] as Buffer));
}

/** Options for a dictation on the test models, run on the fake engine with `script`. */
export function testDictation(
  script: FakeScript | (() => FakeScript),
  clock?: SessionClock,
): DictationHandlerOptions {
  return {
    list: testModelList,
    program: () => ({ backend: "fake", script: typeof script === "function" ? script() : script }),
    source: { get: () => Promise.reject(new Error("A test server downloads nothing")) },
    ...(clock ? { clock } : {}),
  };
}

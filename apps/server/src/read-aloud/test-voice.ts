import { createHash } from "node:crypto";
import type { DownloadSource } from "../dictation/download-source.ts";
import { modelFileUrl, type ModelFile } from "../dictation/models.ts";
import type { ReadAloudFiles } from "./files.ts";
import type { ReadAloudHandlerOptions } from "./handlers.ts";

const contents = new Map<string, Buffer>();

function file(name: string, text: string): ModelFile {
  const content = Buffer.from(text);
  const entry = {
    repository: "test/voice",
    revision: "a".repeat(40),
    file: name,
    bytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
  contents.set(modelFileUrl(entry), content);
  return entry;
}

/** Two voices whose small files download from `testVoiceSource`. */
export const testVoiceFiles: ReadAloudFiles = {
  id: "test-voice",
  name: "Test voice",
  licence: "MIT",
  language: "Test English",
  model: file("model.onnx", "model"),
  tokenizer: file("tokenizer.json", "{}"),
  lexicons: [file("lexicon.json", "{}")],
  voices: [
    { id: "one", name: "One", file: file("one.bin", "one") },
    { id: "two", name: "Two", file: file("two.bin", "two") },
  ],
};

export const testVoiceSource: DownloadSource = {
  get(url) {
    const content = contents.get(url.toString());
    return Promise.resolve({
      status: content ? 200 : 404,
      location: undefined,
      contentRange: undefined,
      body: (async function* () {
        if (content) yield new Uint8Array(content);
      })(),
    });
  },
};

/**
  A voice for a test server: small model files that download from memory, and a fake voice that
  makes a quiet ramp of `samplesPerCharacter` samples for each character.
*/
export function testReadAloud(samplesPerCharacter = 600): ReadAloudHandlerOptions {
  return {
    files: testVoiceFiles,
    source: testVoiceSource,
    freeSpace: () => Promise.resolve(undefined),
    program: () => ({ backend: "fake", script: { samplesPerCharacter } }),
  };
}

import { createHash } from "node:crypto";
import type { DownloadSource } from "../dictation/download-source.ts";
import { modelFileUrl, type ModelFile } from "../dictation/models.ts";
import type { ReadAloudFiles } from "./files.ts";
import type { ReadAloudHandlerOptions } from "./handlers.ts";
import type { VoiceRuntime } from "./runtime.ts";
import { tgzOf } from "./test-tar.ts";

const contents = new Map<string, Buffer>();

const sha256 = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");

function file(name: string, text: string): ModelFile {
  const content = Buffer.from(text);
  const entry = {
    repository: "test/voice",
    revision: "a".repeat(40),
    file: name,
    bytes: content.length,
    sha256: sha256(content),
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

/**
 * A runtime whose archive downloads from `testVoiceSource`. Its archive holds `held`, so a
 * `held` other than `library` makes a library that does not match its checksum.
 */
export function testVoiceRuntime(library = "runtime library", held = library): VoiceRuntime {
  const member = "rt/lib/libonnxruntime.so.1.0.0";
  const archive = tgzOf([
    { name: "rt/LICENSE", content: "MIT" },
    { name: member, content: held },
  ]);
  const url = `https://example.test/runtime-${contents.size}.tgz`;
  contents.set(url, archive);
  return {
    archive: { file: "runtime.tgz", url, bytes: archive.length, sha256: sha256(archive) },
    library: {
      file: "libonnxruntime.so.1",
      member,
      bytes: Buffer.byteLength(library),
      sha256: sha256(library),
    },
  };
}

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

import type { ModelFile } from "../dictation/models.ts";
import { voiceRuntimeFor, type VoiceRuntime } from "./runtime.ts";

export interface VoiceEntry {
  id: string;
  name: string;
  file: ModelFile;
}

export interface ReadAloudFiles {
  id: string;
  name: string;
  licence: string;
  language: string;
  model: ModelFile;
  /** The model's vocabulary of phoneme symbols. */
  tokenizer: ModelFile;
  /** Words and their phonemes, the first looked up first. */
  lexicons: readonly ModelFile[];
  /** The first is the default. */
  voices: readonly VoiceEntry[];
  /** The native runtime it downloads, when it does not use the one its Node package ships. */
  runtime?: VoiceRuntime;
}

const kokoro = {
  repository: "onnx-community/Kokoro-82M-v1.0-ONNX",
  revision: "1939ad2a8e416c0acfeecc08a694d14ef25f2231",
};
const runtime = voiceRuntimeFor(process.platform, process.arch);
const lexicon = {
  repository: "datasets/hexgrad/misaki",
  revision: "7a6093fd11124188077f2dc16397cc465466d59a",
};

/**
 * Kokoro 82M and the files it reads with. Each revision is the newest commit of its repository
 * on 2026-12-15, and each size and SHA-256 is the one that commit's file gives.
 */
export const kokoroFiles: ReadAloudFiles = {
  id: "kokoro-82m",
  name: "Kokoro 82M",
  licence: "Apache-2.0",
  language: "American English",
  model: {
    ...kokoro,
    file: "kokoro-82m-q8.onnx",
    path: "onnx/model_quantized.onnx",
    bytes: 92361116,
    sha256: "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
  },
  tokenizer: {
    ...kokoro,
    file: "kokoro-tokenizer.json",
    path: "tokenizer.json",
    bytes: 3497,
    sha256: "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34",
  },
  lexicons: [
    {
      ...lexicon,
      file: "us_gold.json",
      bytes: 3001196,
      sha256: "8507f89840f0813b10cf584740942f58e9cc9ad3660e24088b442ab0a6b126be",
    },
    {
      ...lexicon,
      file: "us_silver.json",
      bytes: 3105352,
      sha256: "ea0e1abca0c9b18fb0d3402034633a337154a3153e9a9f49f97d668c908e140c",
    },
  ],
  voices: [
    {
      id: "af_heart",
      name: "Heart",
      file: {
        ...kokoro,
        file: "af_heart.bin",
        path: "voices/af_heart.bin",
        bytes: 522240,
        sha256: "d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b",
      },
    },
    {
      id: "af_bella",
      name: "Bella",
      file: {
        ...kokoro,
        file: "af_bella.bin",
        path: "voices/af_bella.bin",
        bytes: 522240,
        sha256: "f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b",
      },
    },
    {
      id: "af_nicole",
      name: "Nicole",
      file: {
        ...kokoro,
        file: "af_nicole.bin",
        path: "voices/af_nicole.bin",
        bytes: 522240,
        sha256: "cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a",
      },
    },
    {
      id: "af_kore",
      name: "Kore",
      file: {
        ...kokoro,
        file: "af_kore.bin",
        path: "voices/af_kore.bin",
        bytes: 522240,
        sha256: "9be5221b6a941c04b561959b8ff0b06e809444dcc4ab7e75a7b23606f691819e",
      },
    },
    {
      id: "af_sarah",
      name: "Sarah",
      file: {
        ...kokoro,
        file: "af_sarah.bin",
        path: "voices/af_sarah.bin",
        bytes: 522240,
        sha256: "4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a",
      },
    },
    {
      id: "am_michael",
      name: "Michael",
      file: {
        ...kokoro,
        file: "am_michael.bin",
        path: "voices/am_michael.bin",
        bytes: 522240,
        sha256: "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1",
      },
    },
    {
      id: "am_fenrir",
      name: "Fenrir",
      file: {
        ...kokoro,
        file: "am_fenrir.bin",
        path: "voices/am_fenrir.bin",
        bytes: 522240,
        sha256: "c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43",
      },
    },
    {
      id: "am_puck",
      name: "Puck",
      file: {
        ...kokoro,
        file: "am_puck.bin",
        path: "voices/am_puck.bin",
        bytes: 522240,
        sha256: "fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0",
      },
    },
  ],
  ...(runtime && { runtime }),
};

export function allFiles(files: ReadAloudFiles): ModelFile[] {
  return [
    files.tokenizer,
    ...files.lexicons,
    ...files.voices.map((voice) => voice.file),
    files.model,
  ];
}

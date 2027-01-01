import type { ModelMeasures } from "@whaleshark/protocol";

interface NamedFile {
  file: string;
  bytes: number;
}

/** A file of a model folder, by its name there. */
export interface StoredFile extends NamedFile {
  /** 64 lowercase hex characters. */
  sha256: string;
}

/** A file at an https address, whose publisher gives only its SHA-1. */
export interface Sha1File extends NamedFile {
  url: string;
  /** 40 lowercase hex characters. */
  sha1: string;
}

export type CheckedFile = StoredFile | Sha1File;

/** A file of a Hugging Face repository. */
export interface HubFile extends StoredFile {
  repository: string;
  /** Its path in the repository, when that is not `file`. */
  path?: string;
  revision: string;
}

/** A file at an https address of its own. */
export interface AddressedFile extends StoredFile {
  url: string;
}

export type ModelFile = HubFile | AddressedFile;
export type DownloadFile = ModelFile | Sha1File;

export interface ModelEntry extends HubFile {
  id: string;
  name: string;
  licence: string;
  languages: string;
  /** The languages it hears, as ISO 639 codes. */
  hears: readonly string[];
  languageCodes?: readonly string[];
  canTranslateToEnglish?: boolean;
  manualOnly?: boolean;
  /** What the list claims. The loaded library's answer replaces it. */
  wordList: boolean;
  /** What the list claims. The loaded library's answer replaces it. */
  liveText: boolean;
  measured?: ModelMeasures;
}

export interface ModelList {
  /** The first is the default. */
  models: readonly ModelEntry[];
  voiceDetection: HubFile;
}

const whisperLanguages =
  "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su".split(
    " ",
  );
const cohereLanguages = "en fr de it es pt el nl pl zh ja ko vi ar".split(" ");
const parakeetLanguages =
  "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro ru sk sl es sv uk".split(" ");
const qwenLanguages =
  "zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el ro hu mk".split(
    " ",
  );

/**
 * Except for Whisper Small, each revision is the newest commit of its repository on 2026-12-11, and
 * each size and SHA-256 is the one that commit's file listing gives. What is measured is what the
 * publisher's model card gives for the Q8_0 file: `wer_fleurs_en` and `rtf_ryzen_4750u`, read on
 * 2026-12-23. The languages it hears are those of `language` on the same card, read on 2026-12-24.
 */
export const modelList: ModelList = {
  models: [
    {
      id: "cohere-2-nano",
      name: "Cohere Transcribe 2 Nano",
      repository: "handy-computer/cohere-transcribe-2.0-nano-gguf",
      file: "cohere-transcribe-2.0-nano-Q8_0.gguf",
      revision: "e964315c3683c5c767418452ccce0819f455ac11",
      bytes: 527797280,
      sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
      licence: "Apache-2.0",
      languages: "14 languages",
      hears: cohereLanguages,
      languageCodes: cohereLanguages,
      wordList: false,
      liveText: false,
      measured: { wordErrors: 4.05, cpuSpeed: 18.93, gpuSpeed: 31.34 },
    },
    {
      id: "cohere-2",
      name: "Cohere Transcribe 2",
      repository: "handy-computer/cohere-transcribe-2.0-gguf",
      file: "cohere-transcribe-2.0-Q8_0.gguf",
      revision: "c5ee570b152bafdede71a08da15a10526d889209",
      bytes: 2352361856,
      sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
      licence: "Apache-2.0",
      languages: "14 languages",
      hears: cohereLanguages,
      languageCodes: cohereLanguages,
      wordList: false,
      liveText: false,
      measured: { wordErrors: 3.27, cpuSpeed: 5.08, gpuSpeed: 9.41 },
    },
    {
      id: "parakeet-unified-en",
      name: "Parakeet Unified English",
      repository: "handy-computer/parakeet-unified-en-0.6b-gguf",
      file: "parakeet-unified-en-0.6b-Q8_0.gguf",
      revision: "843b1b175ace04f5a89d379c79e2518c0d065b25",
      bytes: 731357568,
      sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
      licence: "NVIDIA Open Model Licence",
      languages: "English",
      hears: ["en"],
      wordList: true,
      liveText: true,
      measured: { wordErrors: 3.99, cpuSpeed: 13.96, gpuSpeed: 25.28 },
    },
    {
      id: "parakeet-tdt-v2",
      name: "Parakeet TDT 0.6B v2",
      repository: "handy-computer/parakeet-tdt-0.6b-v2-gguf",
      file: "parakeet-tdt-0.6b-v2-Q8_0.gguf",
      revision: "58239cf6d0ecb0af921e7936c1e5e0a8dba91dbb",
      bytes: 729574912,
      sha256: "f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa",
      licence: "CC-BY-4.0",
      languages: "English",
      hears: ["en"],
      wordList: true,
      liveText: false,
      measured: { wordErrors: 4.11, cpuSpeed: 14.27, gpuSpeed: 27.44 },
    },
    {
      id: "parakeet-tdt-v3",
      name: "Parakeet TDT 0.6B v3",
      repository: "handy-computer/parakeet-tdt-0.6b-v3-gguf",
      file: "parakeet-tdt-0.6b-v3-Q8_0.gguf",
      revision: "d8d8c32cb2017c57e5307767343e97870f8a7f53",
      bytes: 739508576,
      sha256: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7",
      licence: "CC-BY-4.0",
      languages: "25 languages",
      hears: parakeetLanguages,
      wordList: true,
      liveText: false,
      measured: { wordErrors: 4.83, cpuSpeed: 13.66, gpuSpeed: 25.06 },
    },
    {
      id: "qwen3-asr-0.6b",
      name: "Qwen3-ASR 0.6B",
      repository: "handy-computer/Qwen3-ASR-0.6B-gguf",
      file: "Qwen3-ASR-0.6B-Q8_0.gguf",
      revision: "7e7c69a577fa2725dfedbe34b5e999336e30a19b",
      bytes: 850423456,
      sha256: "f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8",
      licence: "Apache-2.0",
      languages: "30 languages",
      hears: qwenLanguages,
      languageCodes: qwenLanguages,
      wordList: true,
      liveText: false,
      measured: { wordErrors: 4.23, cpuSpeed: 5.29, gpuSpeed: 9.71 },
    },
    {
      id: "qwen3-asr-1.7b",
      name: "Qwen3-ASR 1.7B",
      repository: "handy-computer/Qwen3-ASR-1.7B-gguf",
      file: "Qwen3-ASR-1.7B-Q8_0.gguf",
      revision: "0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f",
      bytes: 2185030624,
      sha256: "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
      licence: "Apache-2.0",
      languages: "30 languages",
      hears: qwenLanguages,
      languageCodes: qwenLanguages,
      wordList: true,
      liveText: false,
      measured: { wordErrors: 3.23, cpuSpeed: 2.47, gpuSpeed: 4.08 },
    },
    {
      id: "whisper-small",
      name: "Whisper Small",
      file: "whisper-small-Q5_K_M.gguf",
      repository: "handy-computer/whisper-small-gguf",
      revision: "4afdc7942ecf1997f359deae48a63506b062eac4",
      bytes: 193_749_056,
      sha256: "326cd00c3e7217c751667c7c1600eaf7e0de174e186ca2c16b4bf590251c3c3b",
      licence: "Apache-2.0",
      languages: "99 languages",
      hears: whisperLanguages,
      languageCodes: whisperLanguages,
      canTranslateToEnglish: true,
      manualOnly: true,
      liveText: false,
      wordList: true,
    },
  ],
  voiceDetection: {
    repository: "handy-computer/silero-vad-v6.2-gguf",
    file: "silero-vad-v6.2-F32.gguf",
    revision: "a9b2d61c20ae4ddf3644edb34969e8185a485448",
    bytes: 1241056,
    sha256: "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
  },
};

export function modelFileUrl(file: DownloadFile): string {
  if ("url" in file) return file.url;
  return `https://huggingface.co/${file.repository}/resolve/${file.revision}/${file.path ?? file.file}`;
}

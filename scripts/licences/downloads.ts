import type { Licence } from "../../apps/web/src/licences/list.ts";
import { modelList, type ModelList } from "../../apps/server/src/dictation/models.ts";
import { kokoroFiles, type ReadAloudFiles } from "../../apps/server/src/read-aloud/files.ts";
import { gitHubToolVersion } from "../../apps/server/src/forge-github-tool-release.ts";
import { voiceRuntimeVersion } from "../../apps/server/src/read-aloud/runtime.ts";
import { licenceText } from "./entries.ts";
import { goModuleEntries } from "./go-modules.ts";

interface Author {
  author: string;
  original: string;
}

const hub = "https://huggingface.co/";

const modelAuthors: Readonly<Record<string, Author>> = {
  "whisper-small": { author: "OpenAI", original: `${hub}openai/whisper-small` },
  "cohere-2-nano": { author: "Cohere", original: `${hub}CohereLabs/cohere-transcribe-2.0-nano` },
  "cohere-2": { author: "Cohere", original: `${hub}CohereLabs/cohere-transcribe-2.0` },
  "parakeet-unified-en": {
    author: "NVIDIA",
    original: `${hub}nvidia/parakeet-unified-en-0.6b`,
  },
  "parakeet-tdt-v2": { author: "NVIDIA", original: `${hub}nvidia/parakeet-tdt-0.6b-v2` },
  "parakeet-tdt-v3": { author: "NVIDIA", original: `${hub}nvidia/parakeet-tdt-0.6b-v3` },
  "qwen3-asr-0.6b": { author: "Qwen", original: `${hub}Qwen/Qwen3-ASR-0.6B` },
  "qwen3-asr-1.7b": { author: "Qwen", original: `${hub}Qwen/Qwen3-ASR-1.7B` },
};

const licenceAddresses: Readonly<Record<string, string>> = {
  "Apache-2.0": "https://www.apache.org/licenses/LICENSE-2.0",
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "NVIDIA Open Model Licence":
    "https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/",
};

const voiceDetection = {
  repository: "handy-computer/silero-vad-v6.2-gguf",
  name: "Silero VAD v6.2 model",
  author: "Silero Team",
  original: "https://github.com/snakers4/silero-vad",
  licence: "MIT",
  terms: "https://github.com/snakers4/silero-vad/blob/master/LICENSE",
};

const voice = {
  id: "kokoro-82m",
  author: "hexgrad",
  original: `${hub}hexgrad/Kokoro-82M`,
};

const wordLists = {
  repository: "datasets/hexgrad/misaki",
  name: "Misaki word lists",
  author: "hexgrad",
  licence: "Apache-2.0",
};

function licenceAddress(licence: string): string {
  const address = licenceAddresses[licence];
  if (address === undefined) throw new Error(`The licence ${licence} has no address`);
  return address;
}

function conversion(
  model: Author & {
    name: string;
    licence: string;
    terms?: string;
    repository: string;
    format: string;
    measured?: unknown;
  },
): Licence {
  const { name, author, original, licence, repository, format } = model;
  const terms = model.terms ?? licenceAddress(licence);
  return {
    name,
    licence,
    places: ["Server"],
    downloaded: true,
    source: original,
    terms,
    text: [
      `${name} is by ${author}:\n${original}`,
      `The server downloads a copy that ${repository.split("/")[0]} converted to ${format}:\n${hub}${repository}`,
      ...(model.measured
        ? ["The accuracy and the speed that the app shows for it are the ones published there."]
        : []),
      `The licence is ${licence}:\n${terms}`,
    ].join("\n\n"),
  };
}

/** The entries of what the server downloads on request, from the lists it downloads by. */
export function downloadEntries(
  models: ModelList = modelList,
  files: ReadAloudFiles = kokoroFiles,
): Licence[] {
  const unused = new Set(Object.keys(modelAuthors));
  const entries = models.models.map((model) => {
    const author = modelAuthors[model.id];
    if (author === undefined) throw new Error(`The model ${model.id} has no author to credit`);
    unused.delete(model.id);
    return conversion({ ...model, ...author, format: "GGUF" });
  });
  if (unused.size > 0)
    throw new Error(`These credited models are not offered: ${[...unused].join(", ")}`);
  if (models.voiceDetection.repository !== voiceDetection.repository)
    throw new Error("The credit of the voice detection model is for another model");
  if (files.id !== voice.id || !("repository" in files.model))
    throw new Error("The credit of the read-aloud voice is for another voice");
  const { repository } = files.model;
  if (
    files.lexicons.some(
      (file) => !("repository" in file) || file.repository !== wordLists.repository,
    )
  )
    throw new Error("The credit of the voice's word lists is for other lists");
  const lists = `${hub}${wordLists.repository}`;
  const terms = licenceAddress(wordLists.licence);
  const notices = `https://github.com/microsoft/onnxruntime/blob/v${voiceRuntimeVersion}/ThirdPartyNotices.txt`;
  return [
    ...entries,
    ...goModuleEntries(),
    conversion({ ...voiceDetection, format: "GGUF" }),
    conversion({ ...voice, ...files, repository, format: "ONNX" }),
    {
      name: wordLists.name,
      licence: wordLists.licence,
      places: ["Server"],
      downloaded: true,
      source: lists,
      terms,
      covers: files.lexicons.map((file) => file.file),
      text: `The word lists that ${files.name} reads with are by ${wordLists.author}:\n${lists}\n\nThe licence is ${wordLists.licence}:\n${terms}`,
    },
    {
      name: "ONNX Runtime",
      version: voiceRuntimeVersion,
      licence: "MIT",
      places: ["Server"],
      downloaded: true,
      source: "https://github.com/microsoft/onnxruntime",
      note: `The server downloads Microsoft's own build. The notices of what is in it are at ${notices}`,
      text: licenceText("onnx-runtime.txt"),
    },
    {
      name: "GitHub CLI",
      version: gitHubToolVersion,
      licence: "MIT",
      places: ["Server"],
      downloaded: true,
      source: "https://github.com/cli/cli",
      note: "The server downloads GitHub's own build, on a computer that has none. The command gh licenses shows the notices of what is in it.",
      text: licenceText("github-cli.txt"),
    },
  ];
}

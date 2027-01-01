import {
  cloudModelSchema,
  dictationOptionsSchema,
  defaultRecognitionOptions,
  type RecognitionOptions,
  cloudProviders,
  dictationProviderSchema,
  type CloudProvider,
  dictationDevices,
  maxEngineMessageLength,
  type DictationDevice,
} from "@whaleshark/protocol";
import { rmSync } from "node:fs";
import { osReason } from "../exit.ts";
import { parseAddress } from "./cloud-address.ts";
import { readJsonFile, writeJsonFile } from "./json-file.ts";
import { messageText } from "./message-text.ts";
import type { ModelEntry } from "./models.ts";

export interface DictationSettings extends RecognitionOptions {
  model: string;
  /** Whether a person chose the model. */
  modelChosen: boolean;
  device: DictationDevice;
  provider: "local" | CloudProvider;
  cloudModels: Partial<Record<CloudProvider, string>>;
  customAddress: string | null;
  cloudFallback: boolean;
  cleanUp: boolean;
  cleanUpInstructions?: string;
  correctionPhrase?: string;
}

export interface GpuFailure {
  device: string;
  library: string;
  /** ISO 8601. */
  at: string;
  message: string;
}

const maxRecordTextLength = 200;

export function defaultSettings(list: { models: readonly ModelEntry[] }): DictationSettings {
  return {
    ...defaultRecognitionOptions,
    model: list.models[0]?.id ?? "",
    modelChosen: false,
    device: "auto",
    provider: "local",
    cloudModels: {},
    customAddress: null,
    cloudFallback: false,
    cleanUp: false,
  };
}

/**
 * The settings in the file, or the default of any value that is missing or unknown. A file that
 * cannot be read gives the defaults. Either logs one line.
 */
export function readSettings(
  path: string,
  list: { models: readonly ModelEntry[] },
  log: (line: string) => void,
): DictationSettings {
  const defaults = defaultSettings(list);
  const value = readRecord(path, "the dictation settings", log);
  if (value === undefined) return defaults;
  const model = list.models.some((entry) => entry.id === value.model)
    ? (value.model as string)
    : undefined;
  const device = (dictationDevices as readonly unknown[]).includes(value.device)
    ? (value.device as DictationDevice)
    : undefined;
  if (model === undefined || device === undefined) {
    log(
      `The dictation settings in ${path} hold a value this server does not know, so its default is used`,
    );
  }
  const provider = dictationProviderSchema.safeParse(value.provider);
  const cloudModels: DictationSettings["cloudModels"] = {};
  if (value.cloudModels && typeof value.cloudModels === "object") {
    for (const id of cloudProviders) {
      const parsed = cloudModelSchema.safeParse((value.cloudModels as Record<string, unknown>)[id]);
      if (parsed.success) cloudModels[id] = parsed.data;
    }
  }
  let customAddress = null;
  if (typeof value.customAddress === "string") {
    try {
      parseAddress(value.customAddress);
      customAddress = value.customAddress;
    } catch {
      log("Ignoring an invalid custom dictation address");
    }
  }
  return {
    ...recognitionSettings(value),
    model: model ?? defaults.model,
    modelChosen: model !== undefined && (value.modelChosen === true || model !== defaults.model),
    device: device ?? defaults.device,
    provider: provider.success ? provider.data : "local",
    cloudModels,
    customAddress,
    cloudFallback: value.cloudFallback === true,
    cleanUp: value.cleanUp === true,
    ...(typeof value.cleanUpInstructions === "string" &&
      Array.from(value.cleanUpInstructions).length <= 2000 && {
        cleanUpInstructions: value.cleanUpInstructions,
      }),
    ...(typeof value.correctionPhrase === "string" &&
      Array.from(value.correctionPhrase).length <= 100 && {
        correctionPhrase: value.correctionPhrase,
      }),
  };
}

function recognitionSettings(value: Record<string, unknown>): RecognitionOptions {
  const fields = dictationOptionsSchema.shape;
  const read = <K extends keyof RecognitionOptions>(key: K): RecognitionOptions[K] => {
    const result = fields[key].safeParse(value[key]);
    return result.success ? (result.data as RecognitionOptions[K]) : defaultRecognitionOptions[key];
  };
  return {
    language: read("language"),
    translateToEnglish: read("translateToEnglish"),
    filterSilence: read("filterSilence"),
    removeFillers: read("removeFillers"),
    liveText: read("liveText"),
    unloadAfterMinutes: read("unloadAfterMinutes"),
  };
}

export function writeSettings(path: string, settings: DictationSettings): void {
  writeJsonFile(path, settings);
}

/** The remembered GPU failure, or undefined when there is none or the file cannot be read. */
export function readGpuFailure(path: string, log: (line: string) => void): GpuFailure | undefined {
  const value = readRecord(path, "the remembered GPU failure", log);
  if (value === undefined) return undefined;
  const { device, library, at, message } = value;
  if (
    !isRecordText(device) ||
    !isRecordText(library) ||
    !isRecordText(at) ||
    typeof message !== "string"
  ) {
    log(`The remembered GPU failure in ${path} is not one this server can read, so it is ignored`);
    return undefined;
  }
  return { device, library, at, message: messageText(message, maxEngineMessageLength) };
}

export function writeGpuFailure(path: string, failure: GpuFailure): void {
  writeJsonFile(path, failure);
}

export function forgetGpuFailure(path: string): void {
  rmSync(path, { force: true });
}

function readRecord(
  path: string,
  what: string,
  log: (line: string) => void,
): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = readJsonFile(path);
  } catch (error) {
    log(`Cannot read ${what} in ${path}, so the defaults are used: ${osReason(error)}`);
    return undefined;
  }
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    log(`The file ${path}, ${what}, is not a JSON object, so the defaults are used`);
    return undefined;
  }
  return value as Record<string, unknown>;
}

function isRecordText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxRecordTextLength;
}

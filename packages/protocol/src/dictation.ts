import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";

/** The most models a dictation state lists. */
export const maxDictationModels = 64;
/** The longest model id, in characters. */
export const maxDictationModelIdLength = 64;
/** The longest name, licence or languages of a model, in characters. */
export const maxDictationModelTextLength = 100;
/** The longest message of a failed download, in characters. */
export const maxDownloadMessageLength = 300;
/** The longest message of a failed engine or a failed GPU, in characters. */
export const maxEngineMessageLength = 500;
/** The longest error code of a failed download, in characters. */
export const maxDownloadCodeLength = 64;

/** A model's id: lowercase ASCII letters, digits, dots and hyphens, starting with a letter. */
export const dictationModelIdSchema = z
  .string()
  .max(maxDictationModelIdLength)
  .regex(/^[a-z][a-z0-9.-]*$/, "expected a model id");

export const dictationDevices = ["auto", "gpu", "cpu"] as const;
export type DictationDevice = (typeof dictationDevices)[number];
export const dictationDeviceSchema = z.enum(dictationDevices);

const modelText = boundedText(maxDictationModelTextLength);
const optionalText = (max: number) =>
  z.string().refine((text) => Array.from(text).length <= max, `expected at most ${max} characters`);

export const modelDownloadSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("absent") }),
  z.object({
    state: z.literal("downloading"),
    /** Bytes on disk so far, the voice detection file's included when it comes along. */
    received: safeCount(),
    /** Bytes in all, the voice detection file's included when it comes along. */
    total: safeCount(),
  }),
  z.object({ state: z.literal("ready") }),
  z.object({
    state: z.literal("failed"),
    /** An error code, such as `checksum_mismatch`. */
    code: boundedText(maxDownloadCodeLength),
    message: optionalText(maxDownloadMessageLength),
  }),
]);

export type ModelDownload = z.output<typeof modelDownloadSchema>;

export const dictationModelSchema = z.object({
  id: dictationModelIdSchema,
  name: modelText,
  bytes: safeCount(),
  licence: modelText,
  /** The languages it hears, in words, such as `English` or `Multilingual`. */
  languages: modelText,
  /** Whether it takes a word list. The loaded library's answer replaces the list's claim. */
  wordList: z.boolean(),
  /** Whether it gives live text. The loaded library's answer replaces the list's claim. */
  liveText: z.boolean(),
  download: modelDownloadSchema,
});

export type DictationModel = z.output<typeof dictationModelSchema>;

export const engineStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("stopped") }),
  z.object({ state: z.literal("starting") }),
  z.object({ state: z.literal("loading") }),
  z.object({ state: z.literal("ready") }),
  z.object({ state: z.literal("failed"), message: optionalText(maxEngineMessageLength) }),
]);

export type EngineState = z.output<typeof engineStateSchema>;

export const gpuStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available") }),
  /** The library reports no GPU on this machine. */
  z.object({ state: z.literal("none") }),
  /** A GPU failure is remembered, and the CPU is used instead. */
  z.object({ state: z.literal("failed"), message: optionalText(maxEngineMessageLength) }),
]);

export type GpuState = z.output<typeof gpuStateSchema>;

/** Dictation on the server's machine, sent whole on every change. */
export const dictationStateSchema = z.object({
  /** Every model the server offers, in its order. The first is the default. */
  models: z.array(dictationModelSchema).max(maxDictationModels),
  model: dictationModelIdSchema,
  device: dictationDeviceSchema,
  engine: engineStateSchema,
  /** The device the loaded model runs on, or `null` when none is loaded. */
  using: z.enum(["gpu", "cpu"]).nullable(),
  gpu: gpuStateSchema,
});

export type DictationState = z.output<typeof dictationStateSchema>;

export const dictationSubscribeParamsSchema = z.object({});
export const dictationSubscribeResultSchema = dictationStateSchema;

export const dictationConfigureParamsSchema = z
  .object({ model: dictationModelIdSchema.optional(), device: dictationDeviceSchema.optional() })
  .refine(
    (params) => params.model !== undefined || params.device !== undefined,
    "expected a model, a device or both",
  );
export const dictationConfigureResultSchema = z.object({});

export const dictationModelParamsSchema = z.object({ model: dictationModelIdSchema });

export const dictationDownloadParamsSchema = dictationModelParamsSchema;
export const dictationDownloadResultSchema = z.object({});
export const dictationCancelDownloadParamsSchema = dictationModelParamsSchema;
export const dictationCancelDownloadResultSchema = z.object({});
export const dictationDeleteModelParamsSchema = dictationModelParamsSchema;
export const dictationDeleteModelResultSchema = z.object({});
export const dictationResetGpuParamsSchema = z.object({});
export const dictationResetGpuResultSchema = z.object({});

export const dictationChangedSchema = dictationStateSchema;

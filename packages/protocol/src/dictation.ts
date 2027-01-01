import { agentIdSchema, entityIdSchema } from "./directory.ts";
import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";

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
/** The sample rate of the audio a client sends, in samples a second. */
export const dictationSampleRate = 16_000;
/** The most samples in one `dictation.audio` chunk: one second. */
export const maxAudioChunkSamples = 16_000;
/** The most samples a dictation takes in all: 10 minutes. */
export const maxDictationRecordingSamples = 9_600_000;
/** The longest text of a `dictation.text` event, and the longest committed part of a preview, in characters. */
export const maxPieceTextLength = 4000;
/** The longest tentative part of a preview, in characters. */
export const maxPreviewTentativeLength = 1000;
/** The longest message of a `dictation.ended` event, in characters. */
export const maxDictationEndMessageLength = 300;
/** The longest dictation id, in characters. */
export const maxDictationIdLength = 64;
/** The longest `pcm` of a chunk, in characters: 32,000 bytes in base64. */
export const maxPcmLength = 42_668;

/** A model's id: lowercase ASCII letters, digits, dots and hyphens, starting with a letter. */
export const dictationModelIdSchema = z
  .string()
  .max(maxDictationModelIdLength)
  .regex(/^[a-z][a-z0-9.-]*$/, "expected a model id");

/** A dictation's id: letters, digits and hyphens. The server makes it. */
export const dictationIdSchema = z
  .string()
  .max(maxDictationIdLength)
  .regex(/^[A-Za-z0-9-]+$/, "expected a dictation id");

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
    code: boundedText(maxDownloadCodeLength),
    message: optionalText(maxDownloadMessageLength),
  }),
]);

export type ModelDownload = z.output<typeof modelDownloadSchema>;

/** What the publisher of a model's file measured, on a computer of its own. */
export const modelMeasuresSchema = z.object({
  /** Wrong words in a hundred, on English speech. */
  wordErrors: z.number().min(0).max(100),
  /** Seconds of speech turned into text in one second, on the CPU and on the GPU. */
  cpuSpeed: z.number().positive(),
  gpuSpeed: z.number().positive(),
});

export type ModelMeasures = z.output<typeof modelMeasuresSchema>;

const languageCode = z.string().regex(/^[a-z]{2,3}$/);
export const unloadMinutes = [0, 2, 5, 10, 15, 60] as const;
export const dictationOptionsSchema = z.object({
  language: languageCode.nullable(),
  translateToEnglish: z.boolean(),
  filterSilence: z.boolean(),
  removeFillers: z.boolean(),
  liveText: z.boolean(),
  unloadAfterMinutes: z.literal(unloadMinutes).nullable(),
});
export type RecognitionOptions = z.output<typeof dictationOptionsSchema>;
export const defaultRecognitionOptions: RecognitionOptions = {
  language: null,
  translateToEnglish: false,
  filterSilence: true,
  removeFillers: true,
  liveText: true,
  unloadAfterMinutes: 15,
};
const optionFields = dictationOptionsSchema.partial().shape;

export const dictationModelSchema = z.object({
  id: dictationModelIdSchema,
  name: modelText,
  bytes: safeCount(),
  licence: modelText,
  /** The languages it hears, in words, such as `English` or `Multilingual`. */
  languages: modelText,
  languageCodes: z.array(languageCode).max(256).optional(),
  canTranslateToEnglish: z.boolean().optional(),
  /** Whether it takes a word list. The loaded library's answer replaces the list's claim. */
  wordList: z.boolean(),
  /** Whether it gives live text. The loaded library's answer replaces the list's claim. */
  liveText: z.boolean(),
  /** Missing from an older server, and for a model nobody measured. */
  measured: modelMeasuresSchema.optional(),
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

export const cloudProviders = ["openai", "xai", "groq", "openrouter", "custom"] as const;
export const cloudProviderSchema = z.enum(cloudProviders);
export type CloudProvider = z.output<typeof cloudProviderSchema>;
export const dictationProviderSchema = z.enum(["local", ...cloudProviders]);
export const cloudKeySchema = z
  .string()
  .regex(/^[!-~]{1,1024}$/, "expected 1 to 1024 printable ASCII characters without spaces");
export const cloudModelSchema = z
  .string()
  .regex(/^[A-Za-z0-9._/:-]{1,200}$/, "expected a cloud model name");
export const customAddressSchema = boundedText(2048);
/**
 * How dictation and reading aloud share the key of a company on this computer. `borrowed`: this one
 * has none and uses the other's. `lent`: the other has none and uses this one's. `separate`: each
 * has its own. Missing without a key, for a service only one of them has, for `custom`, and from an
 * older server.
 */
export const keySharingSchema = z.enum(["borrowed", "lent", "separate"]);
export type KeySharing = z.output<typeof keySharingSchema>;

const cloudStateSchema = z.object({
  provider: dictationProviderSchema,
  cloudFallback: z.boolean(),
  customAddress: customAddressSchema.nullable(),
  providers: z
    .array(
      z.object({
        id: cloudProviderSchema,
        /** Whether there is a key to use, also a borrowed one. */
        keySet: z.boolean(),
        keySharing: keySharingSchema.optional(),
        consented: z.boolean(),
        model: cloudModelSchema.nullable(),
      }),
    )
    .max(cloudProviders.length),
  voiceDetection: modelDownloadSchema,
});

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
  /** Whether a dictation runs on the machine, whichever connection began it. */
  dictating: z.boolean(),
  /** Work can still be finishing after a recording was cancelled. */
  engineBusy: z.boolean().optional(),
  ...optionFields,
  cleanUp: z.boolean().optional(),
  cleanUpInstructions: optionalText(2000).optional(),
  correctionPhrase: optionalText(100).optional(),
  cloud: cloudStateSchema.optional(),
});

export type DictationState = z.output<typeof dictationStateSchema>;

export const dictationSubscribeParamsSchema = z.object({});
export const dictationSubscribeResultSchema = dictationStateSchema;

export const dictationConfigureParamsSchema = z
  .object({
    model: dictationModelIdSchema.optional(),
    device: dictationDeviceSchema.optional(),
    provider: dictationProviderSchema.optional(),
    cloudModels: z.partialRecord(cloudProviderSchema, cloudModelSchema).optional(),
    customAddress: customAddressSchema.nullable().optional(),
    cloudFallback: z.boolean().optional(),
    ...optionFields,
    cleanUp: z.boolean().optional(),
    cleanUpInstructions: optionalText(2000).optional(),
    correctionPhrase: optionalText(100).optional(),
  })
  .refine(
    (params) => Object.values(params).some((value) => value !== undefined),
    "expected a dictation setting",
  );
export const dictationConfigureResultSchema = z.object({});

export const dictationSetKeyParamsSchema = z.object({
  provider: cloudProviderSchema,
  key: cloudKeySchema,
});
export const dictationRemoveKeyParamsSchema = z.object({ provider: cloudProviderSchema });
export const dictationConsentParamsSchema = z.object({
  provider: cloudProviderSchema,
  address: customAddressSchema.optional(),
  given: z.boolean().default(true),
});

export const dictationModelParamsSchema = z.object({ model: dictationModelIdSchema });

export const dictationDownloadParamsSchema = dictationModelParamsSchema;
export const dictationDownloadResultSchema = z.object({});
export const dictationCancelDownloadParamsSchema = dictationModelParamsSchema;
export const dictationCancelDownloadResultSchema = z.object({});
export const dictationDeleteModelParamsSchema = dictationModelParamsSchema;
export const dictationDeleteModelResultSchema = z.object({});
export const dictationResetGpuParamsSchema = z.object({});
export const dictationUnloadParamsSchema = z.object({});
export const dictationResetGpuResultSchema = z.object({});
export const dictationUnloadResultSchema = z.object({});

export const dictationChangedSchema = dictationStateSchema;

/**
 * Signed 16-bit little-endian samples, 16 kHz, mono, in padded base64: 1 to 16,000 samples. A
 * string that is not that is `invalid_params`.
 */
export const pcmSchema = z
  .string()
  .max(maxPcmLength)
  .refine((text) => {
    if (text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
      return false;
    }
    const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
    const bytes = (text.length / 4) * 3 - padding;
    return bytes % 2 === 0 && bytes <= maxAudioChunkSamples * 2;
  }, `expected 1 to ${maxAudioChunkSamples} samples of 16-bit PCM in base64`);

export const wordListLimit = 500;
export const maxHeardAs = 8;
export const dictationWord = /[\p{L}\p{Nd}]+(?:['._/-][\p{L}\p{Nd}]+)*/gu;

const spelling = z
  .string()
  .refine((text) => !/\p{Cs}/u.test(text), "expected valid Unicode")
  .refine(
    (text) => !/[\p{Cc}\u2028\u2029]/u.test(text),
    "expected no control characters or line breaks",
  )
  .transform((text) => text.normalize("NFC").trim().replace(/\s+/gu, " "))
  .refine(
    (text) => text.length > 0 && text.length <= 128 && Array.from(text).length <= 64,
    "expected 1 to 64 characters",
  )
  .refine((text) => /[\p{L}\p{Nd}]/u.test(text), "expected a letter or digit")
  .refine(
    (text) => Array.from(text.matchAll(dictationWord)).length <= 4,
    "expected at most four words",
  );

const termFields = {
  term: spelling,
  heardAs: z.array(spelling).max(maxHeardAs),
};
const distinct = ({ term, heardAs }: { term?: string; heardAs?: string[] }) =>
  !heardAs?.some((value) => value.toLowerCase() === term?.toLowerCase());
const distinctMessage = "a heard spelling must differ from its term";
export const wordListEntrySchema = z.object(termFields).refine(distinct, distinctMessage);
type WordListEntry = z.output<typeof wordListEntrySchema>;

export function sameWordListEntry(a: WordListEntry, b: WordListEntry) {
  return (
    a.term === b.term &&
    a.heardAs.length === b.heardAs.length &&
    a.heardAs.every((value, i) => value === b.heardAs[i])
  );
}

const wordTarget = z.object({ id: entityIdSchema, original: wordListEntrySchema.optional() });

export const wordListTermSchema = z
  .object({
    id: entityIdSchema,
    ...termFields,
    updated: safeCount(),
  })
  .refine(distinct, distinctMessage);
export type WordListTerm = z.output<typeof wordListTermSchema>;

export const dictationWordListChangedSchema = z.object({ project: entityIdSchema.nullable() });
export const wordListMethods = {
  "dictation.wordList": {
    params: dictationWordListChangedSchema,
    result: dictationWordListChangedSchema.extend({
      terms: z.array(wordListTermSchema).max(wordListLimit),
      limit: z.literal(wordListLimit),
    }),
  },
  "dictation.addTerm": {
    params: dictationWordListChangedSchema.extend(termFields).refine(distinct, distinctMessage),
    result: wordListTermSchema,
  },
  "dictation.updateTerm": {
    params: wordTarget
      .extend({
        term: spelling.optional(),
        heardAs: termFields.heardAs.optional(),
      })
      .refine(
        (value) => value.term !== undefined || value.heardAs !== undefined,
        "expected term or heardAs",
      )
      .refine(distinct, distinctMessage),
    result: wordListTermSchema,
  },
  "dictation.removeTerm": {
    params: wordTarget,
    result: z.object({}),
  },
  "dictation.addHeardAs": {
    params: dictationWordListChangedSchema
      .extend({ term: spelling, heardAs: spelling })
      .refine(({ term, heardAs }) => term.toLowerCase() !== heardAs.toLowerCase(), distinctMessage),
    result: wordListTermSchema,
  },
};

/** The most terms a client passes on `dictation.begin`: one project's whole list. */
export const maxBeginTerms = wordListLimit;

export const dictationBeginParamsSchema = z.object({
  finalCleanUp: z.literal(true).optional(),
  context: z.strictObject({ before: optionalText(250), after: optionalText(250) }).optional(),
  voiceReply: z.boolean().optional(),
  /** A project of this server, whose word list is used. */
  project: entityIdSchema.optional(),
  agent: agentIdSchema.optional(),
  /**
   * Where the speech is turned into text for this dictation, in place of the server's own setting.
   * Only with the `dictation-engines` feature. `local` is the server's chosen model.
   */
  engine: dictationProviderSchema.optional(),
  /**
   * The word list of a project on another server, used with this server's personal list. Only with
   * the `dictation-engines` feature. With it, `project` is ignored for the word list.
   */
  terms: z.array(wordListEntrySchema).max(maxBeginTerms).optional(),
});
export const dictationBeginResultSchema = z.object({
  dictation: dictationIdSchema,
  model: dictationModelIdSchema,
  /** Whether `dictation.preview` events will come. */
  liveText: z.boolean(),
});

export const dictationAudioParamsSchema = z.object({
  dictation: dictationIdSchema,
  /** The chunk's number: 0 for the first, then one more each time. */
  seq: safeCount(),
  pcm: pcmSchema,
});
export const dictationAudioResultSchema = z.object({});

export const dictationFinishParamsSchema = z.object({ dictation: dictationIdSchema });
export const dictationFinishResultSchema = z.object({});
export const dictationCancelParamsSchema = z.object({ dictation: dictationIdSchema });
export const dictationCancelResultSchema = z.object({});

export const dictationTextSchema = z.object({
  dictation: dictationIdSchema,
  /** The piece's number, from 0. */
  piece: safeCount(),
  text: boundedText(maxPieceTextLength),
});

export const dictationPreviewSchema = z.object({
  dictation: dictationIdSchema,
  /** The number the piece's `dictation.text` will have. */
  piece: safeCount(),
  /** The stable part. */
  committed: optionalText(maxPieceTextLength),
  /** The rest, which may change. */
  tentative: optionalText(maxPreviewTentativeLength),
});

export const dictationNoticeSchema = z.object({
  dictation: dictationIdSchema,
  text: boundedText(maxDictationEndMessageLength),
});

const cleanUp = z
  .object({
    revised: safeCount(),
    unchanged: safeCount(),
    discarded: safeCount(),
    skipped: safeCount(),
    failure: boundedText(maxDictationEndMessageLength).nullable(),
  })
  .nullable()
  .default(null)
  .optional();

export const dictationEndedSchema = z.discriminatedUnion("reason", [
  z.object({
    dictation: dictationIdSchema,
    cleanUp,
    replacement: boundedText(maxPieceTextLength).optional(),
    reason: z.enum(["finished", "cancelled"]),
    message: z.null(),
  }),
  z.object({
    dictation: dictationIdSchema,
    cleanUp,
    replacement: boundedText(maxPieceTextLength).optional(),
    reason: z.enum(["limit", "too_slow", "failed"]),
    message: boundedText(maxDictationEndMessageLength),
  }),
]);

export type DictationEnded = z.output<typeof dictationEndedSchema>;

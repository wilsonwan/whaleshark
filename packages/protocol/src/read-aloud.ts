import { z } from "zod";
import {
  cloudKeySchema,
  cloudModelSchema,
  customAddressSchema,
  engineStateSchema,
  keySharingSchema,
  modelDownloadSchema,
} from "./dictation.ts";
import { boundedText, safeCount } from "./messages.ts";

/** The sample rate of the audio a reading gives, in samples a second. */
export const readAloudSampleRate = 24_000;
/** The longest text of one reading, in UTF-16 code units. A client reads a longer text in parts. */
export const maxReadAloudTextLength = 20_000;
/** The most pieces one reading is cut into. */
export const maxReadAloudPieces = 2000;
/** The most samples of one piece: one minute. */
export const maxReadAloudPieceSamples = 60 * readAloudSampleRate;
/** The longest `audio` of a piece, in characters: its samples as 16-bit PCM in base64. */
export const maxReadAloudAudioLength = Math.ceil((maxReadAloudPieceSamples * 2) / 3) * 4;
/** The most readings one connection has open at once. */
export const maxReadingsPerConnection = 2;
/** The most readings a server has open at once, over every connection. */
export const maxReadings = 4;
export const minReadAloudSpeed = 0.5;
export const maxReadAloudSpeed = 2;
export const maxReadAloudVoices = 64;
export const maxReadAloudIdLength = 64;
export const maxReadAloudTextFieldLength = 100;
/** The most models, and the most voices of a model, a list of a cloud service holds. */
export const maxCloudVoices = 1000;
export const maxCloudVoiceLength = 200;

const readAloudId = z
  .string()
  .max(maxReadAloudIdLength)
  .regex(/^[A-Za-z0-9_.-]+$/, "expected an id of letters, digits, _, . and -");
const field = boundedText(maxReadAloudTextFieldLength);

export const readAloudVoiceSchema = z.object({
  id: readAloudId,
  name: field,
  /** In words, such as `American English`. */
  language: field,
});
export type ReadAloudVoice = z.output<typeof readAloudVoiceSchema>;

export const readAloudModelSchema = z.object({
  id: readAloudId,
  name: field,
  /** Every file it needs, in bytes. */
  bytes: safeCount(),
  licence: field,
  download: modelDownloadSchema,
});

/** `custom` is an address of the person's own that takes requests as OpenAI's speech interface does. */
export const readAloudServices = ["xai", "groq", "openrouter", "elevenlabs", "custom"] as const;
export const readAloudServiceSchema = z.enum(readAloudServices);
export type ReadAloudService = z.output<typeof readAloudServiceSchema>;

export const cloudVoiceIdSchema = z
  .string()
  .max(maxCloudVoiceLength)
  .regex(/^[^\p{C}]+$/u, "expected a voice without control characters");

export const readAloudCloudSchema = z.object({
  customAddress: customAddressSchema.nullable(),
  services: z
    .array(
      z.object({
        id: readAloudServiceSchema,
        /** Whether there is a key to use, also a borrowed one. */
        keySet: z.boolean(),
        keySharing: keySharingSchema.optional(),
        /** For `custom`, consent to the address it has now. */
        consented: z.boolean(),
        /** Whether a model is named with each request. */
        hasModels: z.boolean(),
        /** What to use until the person chooses. Null where they have to. */
        model: cloudModelSchema.nullable(),
        voice: cloudVoiceIdSchema.nullable(),
      }),
    )
    .max(readAloudServices.length),
});
export type ReadAloudCloud = z.output<typeof readAloudCloudSchema>;

export const readAloudStateSchema = z.object({
  model: readAloudModelSchema,
  /** The voices of the model, in the order to offer them. The first is the default. */
  voices: z.array(readAloudVoiceSchema).max(maxReadAloudVoices),
  engine: engineStateSchema,
  /** Missing from an older server, which cannot use a cloud service. */
  cloud: readAloudCloudSchema.optional(),
});
export type ReadAloudState = z.output<typeof readAloudStateSchema>;

const speed = z.number().min(minReadAloudSpeed).max(maxReadAloudSpeed);

/** A piece's place in the text, in UTF-16 code units: from `start` up to `end`. */
const pieceSchema = z
  .object({ start: safeCount(), end: safeCount() })
  .refine(({ start, end }) => start < end, "expected start before end");

export const readAloudCloudVoiceSchema = z.object({
  service: readAloudServiceSchema,
  model: cloudModelSchema.nullable(),
  /** Null for a model that takes no voice. */
  voice: cloudVoiceIdSchema.nullable(),
});
export type ReadAloudCloudVoice = z.output<typeof readAloudCloudVoiceSchema>;

export const readAloudStartParamsSchema = z
  .object({
    /**
     * Plain sentences, not Markdown. A line break ends a piece, so a client puts one between the
     * parts it wants to tell apart, such as paragraphs.
     */
    text: z
      .string()
      .min(1)
      .max(maxReadAloudTextLength)
      .refine((text) => text.trim() !== "", "expected text to read"),
    /** A voice of the model. */
    voice: readAloudId.optional(),
    /** Reads with a cloud service, only where the state has `cloud`. */
    cloud: readAloudCloudVoiceSchema.optional(),
    speed,
  })
  .refine(
    ({ voice, cloud }) => (voice === undefined) !== (cloud === undefined),
    "expected either a voice of the model or a cloud service",
  );

export const readAloudStartResultSchema = z.object({
  reading: readAloudId,
  /** In the order they are read. None crosses a line break. */
  pieces: z.array(pieceSchema).min(1).max(maxReadAloudPieces),
});

export const readAloudNextParamsSchema = z.object({
  reading: readAloudId,
  /** The speed of the pieces made from now on. The piece made ahead keeps its own. */
  speed: speed.optional(),
});

export const readAloudNextResultSchema = z.object({
  /** Its index in `pieces`. */
  piece: safeCount(),
  /**
   * Signed 16-bit little-endian samples at 24 kHz, mono, in padded base64. Empty for a piece
   * with nothing to say.
   */
  audio: z
    .string()
    .max(maxReadAloudAudioLength)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "expected base64"),
  /** Whether it is the last piece. The reading ends with it. */
  last: z.boolean(),
});

export const readAloudReadingParamsSchema = z.object({ reading: readAloudId });

const serviceParams = z.object({ service: readAloudServiceSchema });

export const readAloudMethods = {
  /** Gives the state, and sends `readAloud.changed` to this connection after each change. */
  "readAloud.subscribe": { params: z.object({}), result: readAloudStateSchema },
  /** Starts downloading the model and its voices. Progress comes as `readAloud.changed`. */
  "readAloud.download": { params: z.object({}), result: z.object({}) },
  "readAloud.cancelDownload": { params: z.object({}), result: z.object({}) },
  /** Deletes the model's files and ends the readings that use them. */
  "readAloud.deleteModel": { params: z.object({}), result: z.object({}) },
  "readAloud.configure": {
    params: z.object({ customAddress: customAddressSchema.nullable() }),
    result: z.object({}),
  },
  "readAloud.setKey": {
    params: serviceParams.extend({ key: cloudKeySchema }),
    result: z.object({}),
  },
  /**
   * Uses dictation's key for the same company in place of an own one. `not_found` when dictation has
   * none. Only an older app calls it: without an own key, dictation's is used anyway.
   */
  "readAloud.useDictationKey": { params: serviceParams, result: z.object({}) },
  /** Removes the own key. `conflict` when dictation's is used. */
  "readAloud.removeKey": { params: serviceParams, result: z.object({}) },
  /** Allows sending text to a service, or withdraws that and ends its readings. */
  "readAloud.consent": {
    params: serviceParams.extend({
      /** The address allowed, for `custom`. */
      address: customAddressSchema.optional(),
      given: z.boolean(),
    }),
    result: z.object({}),
  },
  /** The service's models that speak. Empty where it has no list. It needs a key and consent. */
  "readAloud.cloudModels": {
    params: serviceParams,
    result: z.object({
      models: z.array(z.object({ id: cloudModelSchema, name: field })).max(maxCloudVoices),
    }),
  },
  /** The voices of a model. Empty where the service has no list. It needs a key and consent. */
  "readAloud.cloudVoices": {
    params: serviceParams.extend({ model: cloudModelSchema.nullable() }),
    result: z.object({
      voices: z
        .array(
          z.object({
            id: cloudVoiceIdSchema,
            name: field,
            /** In a few words, such as its language. */
            note: field.optional(),
          }),
        )
        .max(maxCloudVoices),
    }),
  },
  /** Cuts the text into pieces and starts making the first. The model has to be downloaded. */
  "readAloud.start": { params: readAloudStartParamsSchema, result: readAloudStartResultSchema },
  /** Gives the next piece once it is made, and starts making the one after it. */
  "readAloud.next": { params: readAloudNextParamsSchema, result: readAloudNextResultSchema },
  /** Ends a reading. One that has ended already is no failure. */
  "readAloud.stop": { params: readAloudReadingParamsSchema, result: z.object({}) },
};

export const readAloudEvents = {
  /** The whole state, sent to a connection that subscribed after each change. */
  "readAloud.changed": { data: readAloudStateSchema },
};

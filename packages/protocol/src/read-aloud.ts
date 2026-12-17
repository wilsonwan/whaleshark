import { z } from "zod";
import { engineStateSchema, modelDownloadSchema } from "./dictation.ts";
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

export const readAloudStateSchema = z.object({
  model: readAloudModelSchema,
  /** The voices of the model, in the order to offer them. The first is the default. */
  voices: z.array(readAloudVoiceSchema).max(maxReadAloudVoices),
  engine: engineStateSchema,
});
export type ReadAloudState = z.output<typeof readAloudStateSchema>;

const speed = z.number().min(minReadAloudSpeed).max(maxReadAloudSpeed);

/** A piece's place in the text, in UTF-16 code units: from `start` up to `end`. */
const pieceSchema = z
  .object({ start: safeCount(), end: safeCount() })
  .refine(({ start, end }) => start < end, "expected start before end");

export const readAloudStartParamsSchema = z.object({
  /**
   * Plain sentences, not Markdown. A line break ends a piece, so a client puts one between the
   * parts it wants to tell apart, such as paragraphs.
   */
  text: z
    .string()
    .min(1)
    .max(maxReadAloudTextLength)
    .refine((text) => text.trim() !== "", "expected text to read"),
  voice: readAloudId,
  speed,
});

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

export const readAloudMethods = {
  /** Gives the state, and sends `readAloud.changed` to this connection after each change. */
  "readAloud.subscribe": { params: z.object({}), result: readAloudStateSchema },
  /** Starts downloading the model and its voices. Progress comes as `readAloud.changed`. */
  "readAloud.download": { params: z.object({}), result: z.object({}) },
  "readAloud.cancelDownload": { params: z.object({}), result: z.object({}) },
  /** Deletes the model's files and ends the readings that use them. */
  "readAloud.deleteModel": { params: z.object({}), result: z.object({}) },
  /** Cuts the text into pieces and starts making the first. It needs the model downloaded. */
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

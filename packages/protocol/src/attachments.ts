import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";
import { maxTransfer } from "./frame.ts";

import {
  maxAudioBytes,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
  mebibyte,
} from "./attachment-limits.ts";

export {
  attachmentLimits,
  largeAttachmentLimits,
  legacyAttachmentLimits,
  uploadLimit,
} from "./attachment-limits.ts";

export {
  maxAudioBytes,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
};
/** The most uploads open at once on one connection. */
export const maxConnectionUploads = 4;
/** The most uploads open at once on the server. */
export const maxServerUploads = 16;
/** How long an upload has to send all its bytes, from the moment its request arrives. */
export const uploadTimeLimitMs = 10 * 60_000;
/** How long the server keeps an attachment on no message, from its upload or its return to one. */
export const pendingAttachmentKeepMs = 60 * 60_000;
/** The most the server stores on its machine, uploads in progress counted at their declared size. */
export const maxStoredAttachmentBytes = 2 * 1024 * mebibyte;

/** The longest name of an attachment, in characters. */
export const maxAttachmentNameLength = 255;
/** The longest id of an attachment, in characters. */
export const maxAttachmentIdLength = 64;

export const attachmentIdSchema = z
  .string()
  .regex(
    new RegExp(`^[A-Za-z0-9-]{1,${maxAttachmentIdLength}}$`),
    `expected 1 to ${maxAttachmentIdLength} ASCII letters, digits and hyphens`,
  );

/** `audio` is used only on a connection where the feature `audio-attachments` is in use. */
export const attachmentKinds = ["image", "file", "audio"] as const;

export type AttachmentKind = (typeof attachmentKinds)[number];

/** The media types of the images the server recognises by their first bytes. */
export const imageMediaTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export type ImageMediaType = (typeof imageMediaTypes)[number];

/** The media types of recordings: WAV, recognised by its first bytes. */
export const audioMediaTypes = ["audio/wav"] as const;

export type AudioMediaType = (typeof audioMediaTypes)[number];

/** The longest recording, in milliseconds, that `durationMs` reports. */
export const maxAudioDurationMs = 24 * 60 * 60 * 1000;

/**
 * Its kind and media type come from its bytes, never from its name. `name` is for people and for
 * the agent, with each `/`, NUL and other control character replaced by `_`.
 */
export const attachmentSchema = z.object({
  /** Made by the server, unique on its machine. */
  id: attachmentIdSchema,
  kind: z.enum(attachmentKinds),
  name: boundedText(maxAttachmentNameLength),
  /** In bytes. */
  size: safeCount(),
  /** For an image or a recording, its media type. For a file, `null`. */
  mediaType: z.enum([...imageMediaTypes, ...audioMediaTypes]).nullable(),
  /** For a recording, its length from its WAV header. Absent for other kinds and from older servers. */
  durationMs: z.int().min(0).max(maxAudioDurationMs).optional(),
});

export type Attachment = z.output<typeof attachmentSchema>;

/** The attachments of a message, in the order sent. */
export const messageAttachmentsSchema = z.array(attachmentSchema).max(maxMessageAttachments);

const transferSchema = z.int().min(1).max(maxTransfer);

export const attachmentsUploadParamsSchema = z.object({
  name: boundedText(maxAttachmentNameLength),
  /** In bytes. */
  size: z.int().min(0).max(maxFileBytes),
  /**
   * The transfer number whose data frames carry the bytes, in order. Unique among the
   * connection's open transfers, terminal attaches included.
   */
  transfer: transferSchema,
  /**
   * Stores it as a recording, kind `audio`: its bytes must be a WAV file of at most
   * `maxAudioBytes`, else `invalid_params`. Only with the feature `audio-attachments`; without it,
   * a WAV file is a `file`.
   */
  audio: z.boolean().optional(),
  /**
   * Stores the bytes as a `file` with no media type, whatever they are, so that a picture may be as
   * large as a file. For the library of a mission. Only to a server with `mission-library`, and
   * never together with `audio`, else `invalid_params`.
   */
  asFile: z.boolean().optional(),
});

export const attachmentsUploadResultSchema = z.object({
  attachment: attachmentSchema,
});

export const attachmentsReadParamsSchema = z.object({
  id: attachmentIdSchema,
});

export const attachmentsReadResultSchema = z.object({
  mediaType: z.enum(audioMediaTypes),
  /** The recording's bytes, in base64. */
  data: z.base64().max(4 * Math.ceil(maxAudioBytes / 3)),
});

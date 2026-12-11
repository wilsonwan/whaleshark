import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";
import { maxTransfer } from "./frame.ts";

const mebibyte = 1024 * 1024;

/** The largest image a message carries: 5 MiB. */
export const maxImageBytes = 5 * mebibyte;
/** The largest file a message carries: 20 MiB. */
export const maxFileBytes = 20 * mebibyte;
/** The most attachments on one message. */
export const maxMessageAttachments = 10;
/** The most bytes of every attachment on one message together: 50 MiB. */
export const maxMessageAttachmentBytes = 50 * mebibyte;
/** The most uploads open at once on one connection. */
export const maxConnectionUploads = 4;
/** The most uploads open at once on the server. */
export const maxServerUploads = 16;
/** How long an upload has to send all its bytes, from the moment its request arrives. */
export const uploadTimeLimitMs = 10 * 60_000;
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

export const attachmentKinds = ["image", "file"] as const;

export type AttachmentKind = (typeof attachmentKinds)[number];

/** The media types of the images the server recognises by their first bytes. */
export const imageMediaTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export type ImageMediaType = (typeof imageMediaTypes)[number];

/**
 * A stored attachment. Its kind and media type come from its bytes, never from its name. `name`
 * is for people and for the agent, with each `/`, NUL and other control character replaced by `_`.
 */
export const attachmentSchema = z.object({
  /** Made by the server, unique on its machine. */
  id: attachmentIdSchema,
  kind: z.enum(attachmentKinds),
  name: boundedText(maxAttachmentNameLength),
  /** In bytes. */
  size: safeCount(),
  /** For an image, its media type. For a file, `null`. */
  mediaType: z.enum(imageMediaTypes).nullable(),
});

export type Attachment = z.output<typeof attachmentSchema>;

/** The attachments of a message, in the order sent. */
export const messageAttachmentsSchema = z.array(attachmentSchema).max(maxMessageAttachments);

const transferSchema = z.int().min(1).max(maxTransfer);

export const attachmentsUploadParamsSchema = z.object({
  /** The file's name. */
  name: boundedText(maxAttachmentNameLength),
  /** Its size in bytes. */
  size: z.int().min(0).max(maxFileBytes),
  /**
   * The transfer number whose data frames carry the bytes, in order. Unique among the
   * connection's open transfers, terminal attaches included.
   */
  transfer: transferSchema,
});

export const attachmentsUploadResultSchema = z.object({
  attachment: attachmentSchema,
});

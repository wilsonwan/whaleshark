import { z } from "zod";
import { mebibyte } from "./attachment-limits.ts";
import { attachmentIdSchema, imageMediaTypes } from "./attachments.ts";
import { fileVersionSchema } from "./files.ts";
import { gitCommitIdSchema, gitComparisonSchema, gitDiffSides, gitPathSchema } from "./git.ts";
import { entityIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { maxPathLength } from "./paths.ts";
import { proofPictures } from "./proofs.ts";
import { itemIdSchema } from "./timeline.ts";

export const imageReadFeature = "image-read";

/** The largest image `images.read` gives. */
export const maxReadImageBytes = 10 * mebibyte;
/** The largest SVG drawing `images.read` gives. */
export const maxReadSvgBytes = mebibyte;

export const svgMediaType = "image/svg+xml";

/** Small, so that other messages of the connection find their turn between two pages. */
export const maxImagePageBytes = mebibyte / 4;

/** Where the server finds an image of the session: each kind names something the session holds. */
export const imageSourceSchema = z.discriminatedUnion("kind", [
  /** An attachment of the user message `item`. */
  z.object({
    kind: z.literal("sent"),
    session: entityIdSchema,
    item: itemIdSchema,
    attachment: attachmentIdSchema,
  }),
  /**
   * An image in the text of the agent's message or notice `item`. `address` is as the Markdown
   * gives it. The server finds the file itself, in the session's working folder.
   */
  z.object({
    kind: z.literal("reply"),
    session: entityIdSchema,
    item: itemIdSchema,
    address: boundedText(maxPathLength),
  }),
  /** A file that `files.read` gave this `version` for. */
  z.object({
    kind: z.literal("file"),
    session: entityIdSchema,
    path: gitPathSchema,
    version: fileVersionSchema,
  }),
  /**
   * One end of a file that differs on this `side`, as `git.diff` compares it. `path` is from the
   * repository's top-level folder; before a staged rename, it is the path the file came from.
   */
  z
    .object({
      kind: z.literal("change"),
      session: entityIdSchema,
      path: gitPathSchema,
      side: z.enum(gitDiffSides),
      comparison: gitComparisonSchema.optional(),
      commit: gitCommitIdSchema.optional(),
      end: z.enum(["before", "after"]),
    })
    .refine((p) => p.comparison === undefined || p.side === "base")
    .refine((p) => (p.side === "commit") === (p.commit !== undefined)),
  /** A picture of the item `item` of the kind `proof`. */
  z.object({
    kind: z.literal("proof"),
    session: entityIdSchema,
    item: itemIdSchema,
    picture: z.enum(proofPictures),
  }),
]);

export type ImageSource = z.output<typeof imageSourceSchema>;

export const imagesReadParamsSchema = z.object({
  source: imageSourceSchema,
  /** The page to continue after. It fails with `changed` when the image is another one now. */
  after: z.object({ version: fileVersionSchema, offset: safeCount().min(1) }).optional(),
  /**
   * Whether the client can show an SVG drawing, which it may only ever give to an image element or
   * to something as closed. It counts for a `reply` or, with `file-views`, a `file`.
   */
  svg: z.boolean().optional(),
});

export const imagesReadResultSchema = z.object({
  /** Told from what is in the file, never from its name. */
  mediaType: z.enum([...imageMediaTypes, svgMediaType]),
  version: fileVersionSchema,
  /** The whole image, in bytes. */
  size: safeCount().min(1).max(maxReadImageBytes),
  /** The page's bytes, in base64. */
  data: z.base64().max(4 * Math.ceil(maxImagePageBytes / 3)),
  /** The offset of the next page. Null when this page ends the image. */
  next: safeCount().nullable(),
});

export type ImagesReadResult = z.output<typeof imagesReadResultSchema>;

export const faviconFeature = "favicons";
export const maxFaviconBytes = 128 * 1024;

export const imageMethods = {
  "images.favicon": {
    params: z.object({ host: z.string().min(1).max(253) }),
    result: z.object({
      icon: z
        .object({
          type: z.enum(["image/png", "image/jpeg", "image/webp", "image/x-icon"]),
          data: z
            .string()
            .max(Math.ceil(maxFaviconBytes / 3) * 4)
            .base64(),
        })
        .nullable(),
    }),
  },
  /**
   * Reads an image to show it. It fails with `not_found` for what the session does not hold, with
   * `invalid_params` for a file that is no image of a known type or a drawing that is damaged or
   * too complex, and with `too_large` for a larger one than `maxReadImageBytes` or, for an SVG,
   * `maxReadSvgBytes`.
   */
  "images.read": { params: imagesReadParamsSchema, result: imagesReadResultSchema },
};

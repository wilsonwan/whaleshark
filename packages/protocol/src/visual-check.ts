import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { errorCode, safeCount, type ReplyError } from "./messages.ts";
import { pageIdSchema } from "./timeline.ts";

/** Checks one app draws or keeps waiting at a time. */
export const maxVisualChecks = 4;
/** From the request to the reply. */
export const visualCheckDeadlineMs = 10_000;
/** Of the whole reply message. */
export const maxVisualReplyBytes = 512 * 1024;
/** Before it is encoded as base64. */
export const maxPictureBytes = 300 * 1024;
export const maxPageErrors = 5;
/** In Unicode code points. */
export const maxPageErrorLength = 300;
/** In CSS pixels. */
const maxPagePixels = 1_000_000;

const jpegStart = "/9j/";

const pageError = z.object({
  text: z
    .string()
    .max(2 * maxPageErrorLength)
    .refine((text) => Array.from(text).length <= maxPageErrorLength && !/\p{Cs}/u.test(text)),
  /** The line of the page's own HTML, from 1. */
  line: z.int().min(1).max(maxPagePixels).optional(),
});
export type PageError = z.output<typeof pageError>;

const seen = {
  scheme: z.enum(["light", "dark"]),
  errors: z.array(pageError).max(maxPageErrors),
  /** How many more errors there were than `errors` holds. */
  moreErrors: safeCount(),
};
const pixels = z.int().min(0).max(maxPagePixels);

export const visualCheck = {
  params: z.object({
    session: entityIdSchema,
    page: pageIdSchema,
    /** In CSS pixels. */
    width: z.int().min(200).max(1600),
    /** The tallest picture wanted, in CSS pixels and in its own. None is made for 0. */
    pictureHeight: z.int().min(0).max(2000),
    /** Left out, the app uses what it shows itself at that moment. */
    scheme: seen.scheme.optional(),
  }),
  result: z.discriminatedUnion("state", [
    z.object({
      state: z.literal("drawn"),
      ...seen,
      height: pixels,
      /** More than the width asked for when the page scrolls sideways. */
      contentWidth: pixels,
      /** A JPEG in base64, one of its pixels to one CSS pixel. */
      picture: z
        .string()
        .max(Math.ceil(maxPictureBytes / 3) * 4)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/)
        .startsWith(jpegStart)
        .nullable(),
    }),
    /** The page hung, crashed or took too much memory, or tried to leave, and was stopped for it. */
    z.object({ state: z.enum(["unresponsive", "stopped", "blocked"]), ...seen }),
  ]),
};
export type VisualCheckParams = z.output<typeof visualCheck.params>;
export type VisualCheckResult = z.output<typeof visualCheck.result>;

/** Why an app did not check a visual, as its reply. */
export function visualCheckFailure(code?: string): ReplyError {
  switch (code) {
    case errorCode.invalidParams:
      return { code, message: "Invalid parameters for a check of a visual." };
    case errorCode.limitReached:
      return { code, message: "The app already checks as many visuals as it can." };
    case errorCode.timedOut:
      return { code, message: "The check of the visual timed out." };
    default:
      return { code: errorCode.failed, message: "The app cannot draw a visual now." };
  }
}

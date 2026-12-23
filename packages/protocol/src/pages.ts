import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { safeCount } from "./messages.ts";
import { maxPageHtmlBytes, pageIdSchema, pageItemSchema } from "./timeline.ts";

export const maxPagesPerSession = 50;

const encoder = new TextEncoder();
export const pageHtmlSchema = z
  .string()
  .refine((html) => !/\p{Cs}/u.test(html), "The page must be valid UTF-8.")
  .refine(
    (html) => !/(?![\t\r\n])\p{Cc}/u.test(html),
    "The only control characters a page may contain are tab, line feed and carriage return.",
  )
  .refine((html) => encoder.encode(html).length <= maxPageHtmlBytes, "A page is at most 4 MiB.");

export const pageSchema = pageItemSchema.omit({ kind: true, page: true }).extend({
  id: pageIdSchema,
  createdAt: safeCount(),
  updatedAt: safeCount(),
});

export type Page = z.output<typeof pageSchema>;

export const pagesListParamsSchema = z.object({ session: entityIdSchema });
export const pagesListResultSchema = z.object({
  pages: z.array(pageSchema).max(maxPagesPerSession),
});

export const pagesReadParamsSchema = z.object({
  session: entityIdSchema,
  page: pageIdSchema,
  /** Left out, it is the newest. */
  version: z.int().min(1).optional(),
});
export const pagesReadResultSchema = z.object({ page: pageSchema, html: pageHtmlSchema });

export const pagesRestoreParamsSchema = pagesReadParamsSchema.required();
export const pagesRestoreResultSchema = z.object({ page: pageSchema });

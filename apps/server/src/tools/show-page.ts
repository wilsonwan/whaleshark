import { pageIdSchema, pageTitleSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { defineTool, type ToolEntry } from "./catalogue.ts";

const maxInlineBytes = 192 * 1024;
const maxPathBytes = 4096;

function byteString(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => Buffer.byteLength(value) <= max);
}

const pageInput = z
  .object({
    title: pageTitleSchema.describe("One line that says what the visual shows."),
    html: byteString(maxInlineBytes)
      .optional()
      .describe(
        "The whole page, up to 196,608 UTF-8 bytes. Many quotes or backslashes can take the call over 256 KiB. Use path then.",
      ),
    path: byteString(maxPathBytes)
      .refine((path) => !path.includes("\0") && !/\p{Cs}/u.test(path))
      .optional()
      .describe(
        "Instead of html: a .html or .htm file in the session's folder, up to 4 MiB. It is copied, so call again after a change.",
      ),
    replace: pageIdSchema
      .optional()
      .describe("The page id of an earlier visual, to update it in place."),
  })
  .refine(({ html, path }) => (html === undefined) !== (path === undefined));

export type PageInput = z.output<typeof pageInput>;

export function showPage(): ToolEntry {
  return defineTool({
    name: "show_page",
    title: "Show a visual or a mock-up in the reply",
    description:
      "Show a live visual inside your reply, on desktop and phone. Scripts run on both. Use it for a clickable prototype or mock-up, design options side by side, a chart, a diagram, a comparison or a report with parts to open. Plain text is better for a short answer, a list, code or a few numbers. Say what it shows, but do not repeat it. Put styles, scripts and images (data:) inside: there is no network, and links do nothing. Set no page background, outer margin or card. For light and dark, use var() with --bg --surface --text --muted --line --accent --on-accent --accent-soft --good --warning --bad --chart-1 to --chart-6 --font --mono --radius. Only a picture of something else has its own colours. Fit 340 to 760 px wide without sideways scroll. Make tap targets 44 px or more and never need hover. Do not size by window height. Over 400 px high it is cut until opened, so put the main part first. Look once at a layout with check_page. Give a page id as replace to update it. Returns { page, title, size, replaced }.",
    area: "messages",
    core: true,
    askFirst: false,
    needsTurn: false,
    input: pageInput,
    invalidInput:
      "invalid_params: Give a one-line title of 1 to 120 characters and exactly one of html (1 to 196608 bytes) or path (1 to 4096 bytes). Use a page id for replace.",
    run: ({ session, input, sessions, signal }) => sessions.showPage(session, input, signal),
  });
}

import { pageIdSchema, pageTitleSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { defineTool, type ToolEntry } from "./catalogue.ts";

const maxInlineBytes = 192 * 1024;
const maxPathBytes = 4096;
const maxCallsPerMinute = 10;

function byteString(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => Buffer.byteLength(value) <= max);
}

const pageInput = z
  .object({
    title: pageTitleSchema,
    html: byteString(maxInlineBytes).optional(),
    path: byteString(maxPathBytes)
      .refine((path) => !/[\p{Cc}\p{Cs}]/u.test(path))
      .optional(),
    replace: pageIdSchema.optional(),
  })
  .refine(({ html, path }) => (html === undefined) !== (path === undefined));

export type PageInput = z.output<typeof pageInput>;

export function showPage(): ToolEntry {
  const calls = new Map<string, number[]>();
  return defineTool({
    name: "show_page",
    title: "Show a page",
    description:
      "Show a table of results, a chart or a short report inside this session. Give a one-line title and either html (up to 196,608 UTF-8 bytes) or path to a .html or .htm file in the session's folder (up to 4 MiB). Many quotes or backslashes can take the JSON body over 256 KiB. Use path then. A page is shown sandboxed with no network, so it must hold everything it needs inline (styles, scripts and images as data: addresses). Links in it do nothing. Scripts run on the desktop only. On a phone the page is shown without scripts, so write anything the reader must see (a chart, a table) as HTML and inline SVG, not drawn by a script. Give a page id as replace to update it in place. Returns { page, title, size, replaced } with size in bytes.",
    area: "messages",
    core: false,
    askFirst: false,
    needsTurn: false,
    input: pageInput,
    invalidInput:
      "invalid_params: Give a one-line title of 1 to 120 characters and exactly one of html (1 to 196608 bytes) or path (1 to 4096 bytes). Use a page id for replace.",
    run: ({ session, input, sessions, signal, now }) => {
      const at = now();
      const recent = (calls.get(session) ?? []).filter((time) => time > at - 60_000);
      if (recent.length >= maxCallsPerMinute)
        return { error: "rate_limited: At most 10 pages a minute." };
      calls.set(session, [...recent, at]);
      return sessions.showPage(session, input, signal);
    },
  });
}

import { maxPageHtmlBytes, pageIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { MethodError } from "../method-error.ts";
import { defineTool, encodedBytes, maxResultBytes } from "./catalogue.ts";

const readInput = z.strictObject({
  page: pageIdSchema.describe("The page id that show_page returned."),
  version: z.int().min(1).optional().describe("Left out, it is the newest."),
  from: z
    .int()
    .min(0)
    .max(maxPageHtmlBytes)
    .default(0)
    .describe("Where to go on: next of the result before."),
});

export const readPage = defineTool({
  name: "read_page",
  title: "Read a visual's HTML",
  description:
    "Read the HTML of a visual you showed with show_page, or of an earlier version of it, when you no longer have it: after the person went back to an earlier version, or after you changed the file it came from. Returns { version, title, size, html, next }, with a part of the HTML that fits in 8 KiB. While next is not null, call again with it as from.",
  area: "messages",
  core: false,
  askFirst: false,
  needsTurn: false,
  input: readInput,
  run({ session, input: { page, version, from }, sessions }) {
    try {
      const read = sessions.readPage(session, page, version);
      const { title, size } = read.page;
      const part = (length: number) => {
        const html = read.html.slice(from, from + length).replace(/\p{Cs}$/u, "");
        const end = from + html.length;
        const next = end < read.html.length ? end : null;
        return { version: read.page.version, title, size, html, next };
      };
      let fits = 1;
      let over = maxResultBytes;
      while (over - fits > 1) {
        const length = Math.floor((fits + over) / 2);
        if (encodedBytes(part(length)) <= maxResultBytes) fits = length;
        else over = length;
      }
      return { text: JSON.stringify(part(fits)) };
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      return { error: `${error.code}: ${error.message}` };
    }
  },
});

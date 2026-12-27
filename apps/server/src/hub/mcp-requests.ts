import { appUri, mcpIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { parseExactly } from "./exact-json.ts";

/** The most bytes in one request of a computer, with everything around its arguments. */
export const maxRequestBytes = 256 * 1024;

const number = z.int().min(0).max(0x7fff_ffff);
export const appListing = z.object({
  connection: z.string().min(1).max(64),
  revision: z.int().nonnegative(),
});
export type AppListing = z.infer<typeof appListing>;
const about = {
  /** Chosen by the computer, and free again once the request was answered or cancelled. */
  id: number,
  /** Requests with the same number share one session at the MCP server. */
  session: number,
  server: mcpIdSchema,
  apps: z.literal(true).optional(),
};
const requestSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("app"), uri: appUri, ...about }),
  z.strictObject({ do: z.literal("tools"), ...about }),
  z.strictObject({
    do: z.literal("call"),
    fromApp: appListing.optional(),
    ...about,
    tool: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
    arguments: z.custom<Record<string, unknown>>(
      (value) => typeof value === "object" && value !== null && !Array.isArray(value),
    ),
    /** The work of the computer that this is a part of. Only for a hub that said `traces`. */
    trace: z.string().max(64).optional(),
  }),
  z.strictObject({ do: z.literal("cancel"), id: number }),
  z.strictObject({ do: z.literal("end"), session: number }),
]);
export type McpRequest = z.output<typeof requestSchema>;

/** Undefined for a line that is anything else than one request. */
export function readRequest(line: Uint8Array): McpRequest | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line);
    return requestSchema.safeParse(parseExactly(text)).data;
  } catch {
    return undefined;
  }
}

/** Cuts a stream of bytes into lines. */
export class LineReader {
  readonly #limit: number;
  #parts: Buffer[] = [];
  #size = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** The bytes of the line that is not complete yet. */
  get size(): number {
    return this.#size;
  }

  /** The lines that `chunk` completes and what follows them, or undefined past the limit. */
  push(chunk: Buffer): Buffer[] | undefined {
    const lines: Buffer[] = [];
    let from = 0;
    for (;;) {
      const end = chunk.indexOf(0x0a, from);
      const part = chunk.subarray(from, end < 0 ? chunk.length : end);
      this.#size += part.length;
      if (this.#size > this.#limit) return undefined;
      this.#parts.push(part);
      if (end < 0) return lines;
      lines.push(Buffer.concat(this.#parts));
      this.#parts = [];
      this.#size = 0;
      from = end + 1;
    }
  }
}

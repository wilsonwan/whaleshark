import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { jsonObject, safeCount, type ReplyError } from "./messages.ts";

export const maxBrowserMessageBytes = 16 * 1024;
export const browserDeadlineMs = 15_000;
export const maxBrowserCalls = 4;

const share = { session: entityIdSchema, generation: z.string().regex(/^[0-9a-f]{32}$/) };
export const browserAnnounce = {
  params: z.object({ ...share, shared: z.boolean() }),
  result: z.object({}),
};
export const browserCancel = { data: z.object({ id: safeCount() }) };

const offset = safeCount().max(1_048_576);
const visible = (limit: number) =>
  z
    .string()
    .refine(
      (value) =>
        value.length <= limit * 2 &&
        Array.from(value).length <= limit &&
        !/[\p{Bidi_Control}\p{Cc}\p{Cs}]/u.test(value),
    );
const result = z.object({
  part: z.literal("text"),
  url: visible(2048).refine((value) => {
    try {
      const address = new URL(value);
      return (
        (address.protocol === "http:" || address.protocol === "https:") &&
        address.hostname === "127.0.0.1" &&
        address.origin + address.pathname === value
      );
    } catch {
      return false;
    }
  }),
  title: visible(120),
  text: visible(6000),
  next: offset.nullable(),
  truncated: z.boolean(),
});

export const clientMethods = {
  "browser.read": {
    params: z.object({ ...share, part: z.literal("text"), from: offset }),
    result: jsonObject
      .refine((value) => {
        try {
          return new TextEncoder().encode(JSON.stringify(value)).length <= 8192;
        } catch {
          return false;
        }
      })
      .pipe(result),
  },
};
export type BrowserReadParams = z.output<(typeof clientMethods)["browser.read"]["params"]>;
export type BrowserReadResult = z.output<typeof result>;

export function checkedBrowserResult(value: unknown, from: number): BrowserReadResult | undefined {
  const parsed = clientMethods["browser.read"].result.safeParse(value);
  if (!parsed.success) return;
  const { next, text } = parsed.data;
  const end = from + Array.from(text).length;
  if (end > 1_048_576 || (next !== null && (next <= from || next !== end))) return;
  return parsed.data;
}

const failures = {
  browser_not_shared: "Ask the person to open Browser and share it with this session's agent.",
  browser_unavailable:
    "The shared browser is unavailable. Ask the person to show the page and try again.",
  limit_reached: "A browser read is already running or the connection is busy.",
  timed_out: "The browser read timed out.",
};

export class BrowserReadError extends Error {
  readonly code: keyof typeof failures;
  constructor(code: keyof typeof failures = "browser_unavailable") {
    super(`${code}: ${failures[code]}`);
    this.code = code;
  }
}

export function browserFailure(code?: string): ReplyError {
  switch (code) {
    case "invalid_params":
      return { code, message: "Invalid browser parameters." };
    case "unknown_method":
      return { code, message: "Unknown client method." };
    case "unsupported":
      return { code, message: "Browser sharing was not negotiated." };
    case "not_found":
      return { code, message: "Session not found." };
    case "session_archived":
      return { code, message: "The session is archived." };
    case "conflict":
      return { code, message: "Another desktop is already sharing this session." };
    default: {
      const failure = new BrowserReadError(readFailureCode(code));
      return { code: failure.code, message: failure.message };
    }
  }
}

export function readFailureCode(code?: string): BrowserReadError["code"] {
  return code === "browser_not_shared" || code === "limit_reached" || code === "timed_out"
    ? code
    : "browser_unavailable";
}

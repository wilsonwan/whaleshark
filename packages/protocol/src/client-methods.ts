import { z } from "zod";
import { browserAddress } from "./browser-address.ts";
import { entityIdSchema } from "./directory.ts";
import { jsonObject, safeCount, type ReplyError } from "./messages.ts";
import { transferSchema } from "./terminals.ts";
import { visualCheck, maxPictureBytes } from "./visual-check.ts";

export const maxBrowserMessageBytes = 16 * 1024;
export const browserDeadlineMs = 15_000;
export const maxBrowserCalls = 4;

const handle = z
  .string()
  .regex(/^[0-9a-f]{32}$/)
  .meta({ maxLength: 32 });
const share = { session: entityIdSchema, generation: handle };
export const browserAnnounce = {
  params: z.object({
    ...share,
    shared: z.boolean(),
    actions: z.literal(true).optional(),
    failed: z.literal(true).optional(),
    retained: z.literal(true).optional(),
  }),
  result: z.object({}),
};
export const browserCancel = { data: z.object({ id: safeCount() }) };
export const browserRelease = { data: z.object(share) };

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
const metadata = {
  url: visible(2048).refine((value) => {
    const address = URL.parse(value);
    if (!address) return false;
    return (
      (address.protocol === "http:" || address.protocol === "https:") &&
      (address.hostname === "127.0.0.1" || address.hostname === "[::1]") &&
      address.origin + address.pathname === value
    );
  }),
  title: visible(120),
};
const item = z
  .object({
    ref: handle,
    role: z.enum([
      "link",
      "button",
      "textbox",
      "checkbox",
      "radio",
      "combobox",
      "option",
      "heading",
      "image",
      "list item",
      "table",
      "row",
      "cell",
      "dialog",
      "text",
    ]),
    name: visible(100),
    level: z.int().min(1).max(6).optional(),
    checked: z.boolean().optional(),
    disabled: z.boolean().optional(),
  })
  .refine((value) => value.level === undefined || value.role === "heading");
export type BrowserOutlineItem = z.output<typeof item>;
const result = z.discriminatedUnion("part", [
  z.object({
    ...metadata,
    part: z.literal("text"),
    document: handle.optional(),
    text: visible(6000),
    next: offset.nullable(),
    truncated: z.boolean(),
  }),
  z.object({
    ...metadata,
    part: z.literal("outline"),
    document: handle,
    items: z.array(item).max(64),
    next: safeCount().max(5000).nullable(),
    truncated: z.boolean(),
  }),
]);
const bounded = jsonObject.refine((value) => {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= 8192;
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    return false;
  }
});
function entry(limit: number) {
  return z
    .string()
    .min(1)
    .refine(
      (value) =>
        value.length <= limit * 2 && !/\p{Cs}/u.test(value) && Array.from(value).length <= limit,
    )
    .meta({ maxLength: limit });
}
const key = z
  .enum([
    "Enter",
    "Tab",
    "Backspace",
    "Delete",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ])
  .meta({ maxLength: 10 });
const direction = z.enum(["up", "down"]).meta({ maxLength: 4 });
const text = entry(2000);
const url = entry(2048)
  .refine((value) => {
    const address = URL.parse(value);
    if (!address) return false;
    return (
      /^https?:\/\//i.test(value) &&
      !/[\p{Cc}\s\\]/u.test(value) &&
      !address.username &&
      !address.password
    );
  })
  .meta({ maxLength: 2048 });
const documentField = { document: handle };
export const browserActInput = z
  .strictObject({
    ...documentField,
    action: z
      .enum(["click", "type", "press", "select", "scroll", "navigate", "back", "forward", "reload"])
      .meta({ maxLength: 8 }),
    ref: handle.optional(),
    text: text.optional(),
    key: key.optional(),
    direction: direction.optional(),
    url: url.optional(),
  })
  .meta({
    oneOf: [
      { properties: { action: { const: "click" } }, required: ["ref"], maxProperties: 3 },
      { properties: { action: { const: "type" } }, required: ["ref", "text"], maxProperties: 4 },
      {
        properties: { action: { const: "select" }, text: { maxLength: 200 } },
        required: ["ref", "text"],
        maxProperties: 4,
      },
      { properties: { action: { const: "press" } }, required: ["key"], maxProperties: 3 },
      { properties: { action: { const: "scroll" } }, required: ["direction"], maxProperties: 3 },
      { properties: { action: { const: "navigate" } }, required: ["url"], maxProperties: 3 },
      { properties: { action: { enum: ["back", "forward", "reload"] } }, maxProperties: 2 },
    ],
  })
  .pipe(
    z.discriminatedUnion("action", [
      z.strictObject({ ...documentField, action: z.literal("click"), ref: handle }),
      z.strictObject({ ...documentField, action: z.literal("type"), ref: handle, text }),
      z.strictObject({ ...documentField, action: z.literal("press"), key }),
      z.strictObject({
        ...documentField,
        action: z.literal("select"),
        ref: handle,
        text: entry(200),
      }),
      z.strictObject({ ...documentField, action: z.literal("scroll"), direction }),
      z.strictObject({ ...documentField, action: z.literal("navigate"), url }),
      z.strictObject({ ...documentField, action: z.literal("back") }),
      z.strictObject({ ...documentField, action: z.literal("forward") }),
      z.strictObject({ ...documentField, action: z.literal("reload") }),
    ]),
  );
export type BrowserActInput = z.output<typeof browserActInput>;

export const browserScreenshotInput = z.strictObject(documentField);

export const browserOpenInput = z.strictObject({
  url: url.refine((text) => !!browserAddress(text, true)).meta({ maxLength: 2048 }),
});

export const clientMethods = {
  "browser.open": {
    params: browserOpenInput.extend({ ...share, page: handle }),
    result: bounded.pipe(z.object(metadata)),
  },
  "browser.read": {
    params: z
      .object({ ...share, part: z.enum(["text", "outline"]), from: offset })
      .refine((p) => p.part === "text" || p.from <= 5000),
    result: bounded.pipe(result),
  },
  "browser.screenshot": {
    params: browserScreenshotInput.extend(share),
    result: z.strictObject({
      width: z.int().positive(),
      height: z.int().positive(),
      picture: z
        .string()
        .max(Math.ceil(maxPictureBytes / 3) * 4)
        .startsWith("/9j/")
        .pipe(z.base64()),
    }),
  },
  "browser.act": {
    params: z.strictObject({ ...share, input: browserActInput }),
    result: bounded.pipe(z.object({ ...metadata, changed: z.boolean() })),
  },
  /** Its pictures come on the transfer, in the frames that `encodeDevicePicture` makes. */
  "browser.film": {
    params: z.object({ ...share, transfer: transferSchema }),
    result: bounded.pipe(z.object({})),
  },
  "visual.check": visualCheck,
};
export type BrowserOpenParams = z.output<(typeof clientMethods)["browser.open"]["params"]>;
export type BrowserOpenResult = z.output<(typeof clientMethods)["browser.open"]["result"]>;
export type BrowserFilmParams = z.output<(typeof clientMethods)["browser.film"]["params"]>;
export type BrowserScreenshotParams = z.output<
  (typeof clientMethods)["browser.screenshot"]["params"]
>;
export type BrowserScreenshotResult = z.output<
  (typeof clientMethods)["browser.screenshot"]["result"]
>;
export type BrowserActParams = z.output<(typeof clientMethods)["browser.act"]["params"]>;
export type BrowserActResult = z.output<(typeof clientMethods)["browser.act"]["result"]>;
export type BrowserReadParams = z.output<(typeof clientMethods)["browser.read"]["params"]>;
export type BrowserReadResult = z.output<typeof result>;

export function checkedBrowserOpenResult(
  value: unknown,
  requested: string,
): BrowserOpenResult | undefined {
  const page = clientMethods["browser.open"].result.safeParse(value).data;
  const address = browserAddress(requested, true);
  if (!page || !address) return;
  const shown = new URL(page.url);
  if (address.hostname === "localhost") address.hostname = shown.hostname;
  if (address.origin === shown.origin) return page;
}

export function checkedBrowserResult(value: unknown, from: number): BrowserReadResult | undefined {
  const parsed = clientMethods["browser.read"].result.safeParse(value);
  if (!parsed.success) return;
  const page = parsed.data;
  const { next } = page;
  const end = from + (page.part === "text" ? Array.from(page.text).length : page.items.length);
  if (
    end > (page.part === "text" ? 1_048_576 : 5000) ||
    (next !== null && (next <= from || next !== end))
  )
    return;
  return parsed.data;
}

const failures = {
  not_found: "The document or target changed. Read the page again.",
  not_allowed: "This browser action is not allowed.",
  too_large: "The browser request is too large.",
  browser_not_shared:
    "Use browser_open to open a page of your own. Ask the person to open Browser and share only if you need the page they already have open.",
  browser_unavailable:
    "The shared browser is unavailable. Ask the person to show the page and try again.",
  limit_reached: "A browser call is already running or the connection is busy.",
  timed_out: "The browser call timed out.",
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
  return code === "not_found" ||
    code === "not_allowed" ||
    code === "too_large" ||
    code === "browser_not_shared" ||
    code === "limit_reached" ||
    code === "timed_out"
    ? code
    : "browser_unavailable";
}

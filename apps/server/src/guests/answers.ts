import { maxWebhookBodyBytes, maxWebhookHeaderBytes, webhookIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { maxConnections, maxStreams, maxSuggestionLength, type Answer } from "./program/wire.ts";

export const linkIdPattern = /^[A-Za-z0-9_-]{16}$/;
const link = z.string().regex(linkIdPattern);
const word = z.string().regex(/^[A-Za-z_]{1,32}$/);
const count = (most: number) => z.int().min(0).max(most);

/** Everything the program may say, each with exactly these fields. */
export const answerSchema: z.ZodType<Answer> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("ready"),
    pid: z
      .int()
      .min(2)
      .max(2 ** 31 - 1),
  }),
  z.strictObject({
    kind: z.literal("proof"),
    proof: z.strictObject({
      read: word,
      list: word,
      write: word,
      run: word,
      connect: word,
      own: word,
    }),
  }),
  z.strictObject({ kind: z.literal("up") }),
  z.strictObject({
    kind: z.literal("opened"),
    link,
    key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  }),
  z.strictObject({ kind: z.literal("watching"), link, count: count(maxStreams) }),
  z.strictObject({
    kind: z.literal("suggestion"),
    link,
    text: z
      .string()
      .min(1)
      .refine((text) => Array.from(text).length <= maxSuggestionLength),
  }),
  z.strictObject({ kind: z.literal("stopped"), link }),
  z.strictObject({ kind: z.literal("refused"), count: count(100 * maxConnections) }),
  z.strictObject({ kind: z.literal("close"), connection: count(2 ** 32 - 1) }),
  z.strictObject({ kind: z.literal("guest"), connection: count(2 ** 32 - 1), link }),
  z.strictObject({
    kind: z.literal("delivery"),
    connection: count(2 ** 32 - 1),
    hook: webhookIdSchema,
    more: z.boolean().optional(),
    headers: z
      .record(z.string().regex(/^x-[a-z0-9-]+$/), z.string())
      .refine(
        (headers) =>
          Object.entries(headers).reduce((n, [key, value]) => n + key.length + value.length, 0) <=
          maxWebhookHeaderBytes,
      ),
    body: z
      .base64()
      .max(4 * Math.ceil(maxWebhookBodyBytes / 3))
      .refine((body) => Buffer.byteLength(body, "base64") <= maxWebhookBodyBytes),
  }),
  z.strictObject({ kind: z.literal("pong"), n: count(Number.MAX_SAFE_INTEGER) }),
]);

import { z } from "zod";
import { webhookIdSchema, entityIdSchema } from "./directory.ts";
import { outsideSchema } from "./guests.ts";
import { boundedText, safeCount } from "./messages.ts";
import { plainNameSchema } from "./names.ts";
import { permissionModeSchema } from "./permissions.ts";
import { sessionsStartParamsSchema } from "./sessions.ts";

export const webhooksFeature = "webhooks";
export const maxWebhooks = 20;
export const maxWebhookName = 60;
export const maxWebhookPrompt = 8000;
export const maxWebhookEvents = 10;
export const maxWebhookConditions = 10;
export const maxWebhookRuns = 60;
export const defaultWebhookRuns = 10;
export const maxWebhookDeliveries = 100;
export const webhookDays = 30;
export const maxWebhookBodyBytes = 256 * 1024;
export const maxWebhookHeaderBytes = 16 * 1024;
export const maxWebhookKeptBytes = 64 * 1024;
/** How much external data a run includes after the person's prompt. */
export const maxWebhookPromptBytes = 32 * 1024;
export const webhookTimeoutMs = 10_000;
export const webhookSkewSeconds = 300;
export const webhookPort = 8443;

const part = /^(?:[A-Za-z_][A-Za-z0-9_-]*|0|[1-9]\d*)$/;
export function validWebhookPath(value: string): boolean {
  return value.length <= 256 && value.split(".").every((key) => part.test(key));
}

const event = boundedText(256);
const condition = z.strictObject({
  path: z.string().refine(validWebhookPath),
  op: z.enum(["is", "is-not", "contains", "exists"]),
  text: z.string().max(1024),
});
export const webhookFilterSchema = z.strictObject({
  events: z.array(event).max(maxWebhookEvents),
  conditions: z.array(condition).max(maxWebhookConditions),
});
export type WebhookFilter = z.output<typeof webhookFilterSchema>;

const { isRawJSON } = JSON as JSON & { isRawJSON?: (value: unknown) => boolean };

export function webhookContainer(value: unknown): value is object {
  return value !== null && typeof value === "object" && !isRawJSON?.(value);
}

/** Reads only own JSON fields and zero-based array positions. Missing paths give undefined. */
export function webhookValue(body: unknown, key: string): unknown {
  if (!validWebhookPath(key)) return undefined;
  let value = body;
  for (const part of key.split(".")) {
    if (!webhookContainer(value) || !Object.hasOwn(value, part)) return undefined;
    if (Array.isArray(value) && !/^\d+$/.test(part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** Missing fields fail even `is-not`. Only `exists` can match null or a container. */
export function matchesWebhook(
  filter: WebhookFilter | null,
  name: string | null,
  body: unknown,
): boolean {
  return webhookMismatch(filter, name, body) === null;
}

export function webhookMismatch(
  filter: WebhookFilter | null,
  name: string | null,
  body: unknown,
): string | null {
  if (!filter) return null;
  if (filter.events.length && (name === null || !filter.events.includes(name)))
    return "Event did not match any of: " + filter.events.join(", ");
  for (const { path, op, text } of filter.conditions) {
    const value = webhookValue(body, path);
    if (op === "exists" && value !== undefined) continue;
    const scalar = isRawJSON?.(value) ? JSON.stringify(value) : value;
    if (typeof scalar === "string" || typeof scalar === "number" || typeof scalar === "boolean") {
      const actual = String(scalar);
      if (
        op === "contains" ? actual.includes(text) : op === "is" ? actual === text : actual !== text
      )
        continue;
    }
    return (
      "Condition did not match: " +
      path +
      " " +
      op.replace("-", " ") +
      (op === "exists" ? "" : " " + text)
    );
  }
  return null;
}

export const webhookDeliveriesFeature = "webhook-deliveries";
const coalesce = z.strictObject({ path: condition.shape.path, seconds: z.int().min(10).max(3600) });
const reason = boundedText(3000);
const prompt = boundedText(maxWebhookPrompt + maxWebhookPromptBytes + 256).nullable();
const bytesWithin = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((text) => new TextEncoder().encode(text).length <= limit);
export const webhookHeaderNames = [
  "x-github-event",
  "x-github-delivery",
  "x-webhook-event",
  "x-webhook-id",
  "x-webhook-timestamp",
] as const;

const status = z.object({
  on: z.boolean(),
  /** Why this computer cannot receive webhooks. */
  closed: boundedText(300).optional(),
  outside: outsideSchema.optional(),
});
export type WebhookStatus = z.output<typeof status>;

const start = sessionsStartParamsSchema.shape;
const definition = z.strictObject({
  name: plainNameSchema(maxWebhookName),
  enabled: z.boolean(),
  project: start.project.refine((id) => id !== "no-folder"),
  prompt: boundedText(maxWebhookPrompt).refine((text) => /\S/u.test(text)),
  agent: start.agent,
  model: start.model.unwrap().nullable(),
  thinkingLevel: start.thinkingLevel.unwrap().nullable(),
  mode: permissionModeSchema.extract(["ask", "accept-edits", "auto"]),
  sender: z.enum(["github", "other"]),
  filter: webhookFilterSchema.nullable(),
  coalesce: coalesce.nullable().optional(),
  perHour: z.int().min(1).max(maxWebhookRuns),
});
function validModel({
  model,
  thinkingLevel,
}: {
  model?: string | null | undefined;
  thinkingLevel?: string | null | undefined;
}) {
  return thinkingLevel == null || model != null;
}
const create = definition
  .extend({
    enabled: definition.shape.enabled.default(false),
    perHour: definition.shape.perHour.default(defaultWebhookRuns),
    model: definition.shape.model.default(null),
    thinkingLevel: definition.shape.thinkingLevel.default(null),
    filter: definition.shape.filter.default(null),
  })
  .refine(validModel);
const id = z.strictObject({ id: webhookIdSchema });
export const webhookSchema = definition
  .extend({
    ...id.shape,
    createdAt: safeCount(),
    updatedAt: safeCount(),
    address: boundedText(500).nullable(),
    wrongSignatures: safeCount(),
  })
  .refine(validModel);
export type Webhook = z.output<typeof webhookSchema>;
const result = z.strictObject({ webhook: webhookSchema });
const made = result.extend({ secret: boundedText(256) });

const delivery = z.strictObject({
  id: webhookIdSchema,
  at: safeCount(),
  deliveryId: boundedText(256).nullable(),
  event: event.nullable(),
  bytes: safeCount(),
  /** Whether the hub still has the signed body for `again`. */
  kept: z.boolean(),
});
export const deliverySchema = z
  .discriminatedUnion("outcome", [
    delivery.extend({ outcome: z.literal("started"), session: entityIdSchema }),
    delivery.extend({ outcome: z.literal("failed"), reason: boundedText(500) }),
    delivery.extend({ outcome: z.literal("waiting"), dueAt: safeCount() }),
    delivery.extend({ outcome: z.literal("superseded"), replacedBy: webhookIdSchema }),
    delivery.extend({ outcome: z.literal("filtered"), reason: reason.optional() }),
    delivery.extend({
      outcome: z.enum(["too-old", "seen", "over-limit", "too-large", "off"]),
    }),
  ])
  .refine((d) => !d.kept || (d.bytes <= maxWebhookKeptBytes && d.outcome !== "too-large"));
export type WebhookDelivery = z.output<typeof deliverySchema>;

/** Only a person on an app may change webhooks. Each run starts in a fresh worktree on the hub. */
export const webhookMethods = {
  "webhooks.status": { params: z.object({}), result: status },
  /** Repeat with the public name shown in outside.confirm. A changed name gives conflict. */
  "webhooks.set": {
    params: z
      .strictObject({ on: z.boolean(), to: outsideSchema.shape.to, name: outsideSchema.shape.name })
      .refine((p) => p.name === undefined || (p.on && p.to !== "here")),
    result: status,
  },
  "webhooks.list": {
    params: z.object({}),
    result: z.object({ webhooks: z.array(webhookSchema).max(maxWebhooks) }),
  },
  "webhooks.create": { params: create, result: made },
  /** A stale ifUpdatedAt gives conflict. Send the model with a level, or null to clear either. */
  "webhooks.update": {
    params: definition
      .partial()
      .extend({ ...id.shape, ifUpdatedAt: safeCount() })
      .refine(validModel)
      .refine((p) => Object.keys(p).length > 2),
    result,
  },
  "webhooks.delete": { params: id, result: z.object({}) },
  "webhooks.newSecret": { params: id, result: made },
  "webhooks.deliveries": {
    params: id,
    result: z.object({ deliveries: z.array(deliverySchema).max(maxWebhookDeliveries) }),
  },
  "webhooks.delivery": {
    params: id.extend({ delivery: webhookIdSchema }),
    result: z.strictObject({
      delivery: deliverySchema,
      headers: z
        .partialRecord(z.enum(webhookHeaderNames), z.string().max(maxWebhookHeaderBytes))
        .nullable(),
      body: bytesWithin(maxWebhookKeptBytes).nullable(),
      prompt,
    }),
  },
  "webhooks.preview": {
    params: id.extend({ event: event.nullable(), body: bytesWithin(maxWebhookBodyBytes) }),
    result: z.strictObject({
      matches: z.boolean(),
      reason: reason.nullable(),
      group: z.string().max(maxWebhookBodyBytes).nullable(),
      prompt,
    }),
  },
  "webhooks.again": {
    params: id.extend({ delivery: webhookIdSchema }),
    result: z.object({ delivery: deliverySchema }),
  },
};

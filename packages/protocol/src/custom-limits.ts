import { z } from "zod";
import { cloudKeySchema } from "./dictation.ts";
import { limitWindowSchema, maxLimitMessage, maxLimitText, maxLimitWindows } from "./limits.ts";
import { boundedText, safeCount } from "./messages.ts";
import { serviceAddressSchema } from "./title-api.ts";

const label = boundedText(maxLimitText).refine((text) => text.trim().length > 0);
const id = limitWindowSchema.shape.id;
const windowSchema = z.object({
  id,
  label,
  percentUsed: limitWindowSchema.shape.percentUsed.unwrap(),
  resetsAt: limitWindowSchema.shape.resetsAt,
});

function distinct(rows: { id: string }[]) {
  return rows.length === new Set(rows.map((row) => row.id)).size;
}

const account = z.object({
  id,
  label,
  windows: z
    .array(windowSchema)
    .min(1)
    .max(maxLimitWindows)
    .refine(distinct, "Duplicate window id"),
});
const accounts = z.array(account).max(16).refine(distinct, "Duplicate account id");
export const customLimitsSchema = z.object({ accounts: accounts.min(1) });
const reading = z.object({
  name: boundedText(2048),
  state: z.enum(["ok", "waiting", "failed"]),
  accounts,
  readAt: safeCount().nullable(),
  message: boundedText(maxLimitMessage).nullable(),
});
export type CustomReading = z.output<typeof reading>;

const empty = z.strictObject({});
export const customLimitMethods = {
  "usage.limitSource": {
    params: empty,
    result: z.object({
      address: serviceAddressSchema.nullable(),
      name: boundedText(2048).nullable(),
      keySet: z.boolean(),
      enabled: z.boolean(),
    }),
  },
  "usage.setLimitSource": {
    params: z.strictObject({
      address: serviceAddressSchema,
      name: label.optional(),
      key: cloudKeySchema.nullable().optional(),
    }),
    result: z.object({}),
  },
  "usage.enableLimitSource": {
    params: z.strictObject({ enabled: z.boolean() }),
    result: z.object({}),
  },
  "usage.disconnectLimitSource": { params: empty, result: z.object({}) },
  "usage.customLimits": {
    params: z.strictObject({ refresh: z.boolean().optional() }),
    result: z.object({ source: reading.nullable() }),
  },
};

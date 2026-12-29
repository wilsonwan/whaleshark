import { z } from "zod";
import { maxAgents } from "./agents.ts";
import { agentIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";

export const maxLimitWindows = 16;
export const maxLimitText = 100;
export const maxLimitMessage = 400;

export const limitWindowSchema = z.object({
  id: z.string().regex(/^[ -~]{1,64}$/u),
  label: boundedText(maxLimitText),
  scope: boundedText(maxLimitText).nullable(),
  weeklyShare: z.number().min(0).max(100).optional(),
  percentUsed: z
    .number()
    .min(0)
    .max(100)
    .refine((value) => Number.isInteger(value * 10))
    .nullable(),
  resetsAt: safeCount().nullable(),
  lengthMs: z
    .int()
    .min(60_000)
    .max(400 * 86_400_000)
    .nullable(),
});
export type LimitWindow = z.output<typeof limitWindowSchema>;

/** An opaque name the server gives one reset credit, valid for the sign-in it was read under. */
export const resetHandleSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);

export const limitsSchema = z.object({
  account: z
    .object({ key: z.string().regex(/^[a-f0-9]{64}$/u), label: boundedText(254).optional() })
    .optional(),
  credits: z
    .array(
      z.object({
        kind: z.enum(["full", "session", "weekly", "fable"]),
        expiresAt: safeCount().nullable(),
        count: safeCount().min(1).max(1000),
        handle: resetHandleSchema.optional(),
      }),
    )
    .max(64)
    .optional(),
  plan: boundedText(maxLimitText).nullable(),
  windows: z.array(limitWindowSchema).max(maxLimitWindows),
  banked: safeCount().max(1000).nullable(),
});
export type Limits = z.output<typeof limitsSchema>;

export const agentLimitsSchema = z.object({
  agent: agentIdSchema,
  state: z.enum(["ok", "missing", "failed", "waiting"]),
  limits: limitsSchema.nullable(),
  readAt: safeCount().nullable(),
  message: boundedText(maxLimitMessage).nullable(),
  spendReset: z.boolean(),
  resetId: resetHandleSchema.optional(),
  /**
   * Why the server does not ask the agent for its limits: nobody answered in `usageSources`, or the
   * answer is no. Absent with a yes, for an agent without limits, and from older servers.
   */
  choice: z.enum(["open", "no"]).optional(),
});
export type AgentLimits = z.output<typeof agentLimitsSchema>;

export const usageLimitsParamsSchema = z.object({
  refresh: z.boolean().optional(),
  includeScopedCredits: z.boolean().optional(),
});
export const usageLimitsResultSchema = z.object({
  agents: z.array(agentLimitsSchema).max(maxAgents),
});
export const usageSpendResetParamsSchema = z.object({
  agent: agentIdSchema,
  resetId: resetHandleSchema.optional(),
  accountKey: limitsSchema.shape.account.unwrap().shape.key.optional(),
  handle: resetHandleSchema.optional(),
});

import { z } from "zod";
import { maxAgentTextLength, maxAgents } from "./agents.ts";
import { agentIdSchema, entityIdSchema, maxProjectNameLength, modelIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { maxTitleLength } from "./sessions.ts";

export const usageReportParamsSchema = z
  .object({
    since: safeCount(),
    scope: z.enum(["all", "whaleshark"]).optional(),
    buckets: z.array(safeCount()).min(1).max(90).optional(),
    until: safeCount(),
    project: entityIdSchema.optional(),
    agent: agentIdSchema.optional(),
    by: z.enum(["model", "project", "session"]),
    offset: safeCount().max(100_000).default(0),
  })
  .refine(
    ({ buckets, since, until }) =>
      !buckets ||
      buckets.every((at, i) => at < until && (i === 0 ? at === since : at > buckets[i - 1]!)),
  )
  .refine(
    ({ since, until }) => since < until && until - since <= 400 * 86_400_000,
    "Choose a time range longer than zero and no longer than 400 days.",
  );

const amount = z.union([safeCount(), z.string().regex(/^[1-9][0-9]*$/)]);
export const usageFiguresSchema = z.object({
  input: amount,
  output: amount,
  cacheRead: amount,
  cacheWrite: amount,
  turns: safeCount(),
  reportedCostMicros: amount,
  estimatedCostMicros: amount,
  unpricedTokens: amount,
  /**
   * What the cache reads of priced models would have cost at the input price, less what they cost
   * at the cache read price, in millionths of a US dollar. Missing from older servers.
   */
  cacheSavingsMicros: amount.optional(),
  speed: z
    .object({
      standardCostMicros: amount,
      fastCostMicros: amount,
      extraCostMicros: amount.nullable(),
      partial: z.boolean(),
    })
    .optional(),
  cacheHitRate: z.number().min(0).max(1).nullable(),
  priced: z.enum(["reported", "estimated", "mixed", "unpriced"]),
});

export const usageReportResultSchema = z.object({
  totals: usageFiguresSchema,
  /** How many sessions the totals cover. Missing from older servers. */
  sessions: safeCount().optional(),
  scanning: z.boolean().optional(),
  trend: z
    .array(z.object({ agent: agentIdSchema, values: z.array(z.tuple([amount, amount])).max(90) }))
    .max(64)
    .optional(),
  rows: z
    .array(
      z.union([
        usageFiguresSchema.extend({
          agent: agentIdSchema,
          model: modelIdSchema.nullable(),
          customPrice: z.literal(true).optional(),
        }),
        usageFiguresSchema.extend({
          project: entityIdSchema,
          name: boundedText(maxProjectNameLength),
          /** True for a project that was removed. Absent otherwise, and from older servers. */
          removed: z.literal(true).optional(),
        }),
        usageFiguresSchema.extend({
          session: entityIdSchema,
          title: z.union([z.literal(""), boundedText(maxTitleLength)]),
          agent: agentIdSchema,
        }),
      ]),
    )
    .max(200),
  next: safeCount().max(100_000).nullable(),
  pricesAsOf: z.iso.date().nullable(),
  overridden: safeCount().max(200),
});

export const usageSourcesParamsSchema = z.object({});
/**
 * The agents whose usage outside Whaleshark can be read, in the order of `agents.list`. One with
 * nothing to read is left out, and so is one that is turned off and was not answered.
 */
export const usageSourcesResultSchema = z.object({
  agents: z
    .array(
      z.object({
        agent: agentIdSchema,
        name: boundedText(maxAgentTextLength),
        /** Whether the place where it saves conversations exists. */
        history: z.boolean(),
        /** Whether its program is installed and can report plan limits. */
        limits: z.boolean(),
      }),
    )
    .max(maxAgents),
});
export type UsageSource = z.output<typeof usageSourcesResultSchema>["agents"][number];

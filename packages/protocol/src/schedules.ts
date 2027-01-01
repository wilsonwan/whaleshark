import { z } from "zod";
import { entityIdSchema, scheduleIdSchema, runOutcomeSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { permissionModeSchema } from "./permissions.ts";
import { sessionsStartParamsSchema } from "./sessions.ts";
import { sessionWorktreeStartSchema } from "./worktrees.ts";

export const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

const daily = z
  .object({
    kind: z.literal("daily"),
    times: z
      .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/))
      .min(1)
      .max(24),
    days: z.array(z.enum(weekdays)).min(1).max(7),
    zone: boundedText(64).refine(
      (zone) => /^[A-Za-z]/.test(zone) && /^[A-Za-z0-9_+./-]+$/.test(zone),
    ),
  })
  .refine(({ times, days }) => {
    if (times.length > 24 || days.length > 7) return false;
    const minutes = days
      .flatMap((day) =>
        times.map(
          (time) =>
            weekdays.indexOf(day) * 1440 + Number(time.slice(0, 2)) * 60 + Number(time.slice(3)),
        ),
      )
      .sort((a, b) => a - b);
    return minutes.every(
      (at, i) => at - (minutes[i - 1] ?? minutes[minutes.length - 1]! - 10080) >= 15,
    );
  }, "Select distinct days and times at least 15 minutes apart");

const time = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("once"), at: safeCount() }),
  z.object({ kind: z.literal("every"), minutes: z.int().min(15).max(10080) }),
  daily,
]);

const trigger = z.discriminatedUnion("kind", [z.object({ kind: z.literal("time"), time })]);
/** How a message reaches a session that has one already. Absent is the same as `queue`. */
export const scheduleDeliverySchema = z.enum(["queue", "steer", "fresh"]);
export type ScheduleDelivery = z.output<typeof scheduleDeliverySchema>;
export const scheduleDeliveryFeature = "schedule-delivery";
const target = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("self"),
    session: entityIdSchema,
    delivery: scheduleDeliverySchema.optional(),
  }),
  sessionsStartParamsSchema
    .extend({
      kind: z.literal("new"),
      worktree: sessionWorktreeStartSchema
        .omit({ branch: true, preparation: true })
        .extend({ branch: z.never().optional() })
        .optional(),
    })
    .refine(
      (value) => value.model !== undefined || value.thinkingLevel === undefined,
      "A thinking level needs a model",
    ),
]);
const reason = boundedText(500).nullable();
const script = boundedText(16384).refine((text) => !/[\0\p{Cs}]/u.test(text));
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const definition = z.object({
  name: boundedText(60).refine((name) => !/[\p{Cc}]/u.test(name)),
  enabled: z.boolean(),
  prompt: boundedText(8000).refine((prompt) => /\S/u.test(prompt)),
  trigger,
  target,
});
const create = definition.extend({ script: script.nullable().optional() });
export const scheduleSchema = definition.extend({
  check: z.object({ script, sha256, approved: z.boolean() }).nullable().optional(),
  id: scheduleIdSchema,
  createdBy: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("person") }),
    z.object({ kind: z.literal("agent"), session: entityIdSchema }),
  ]),
  modeCap: permissionModeSchema.nullable(),
  nextDueAt: safeCount().nullable(),
  createdAt: safeCount(),
  updatedAt: safeCount(),
  disabledReason: reason,
});
export type Schedule = z.output<typeof scheduleSchema>;
export const scheduleRunSchema = z.object({
  id: scheduleIdSchema,
  schedule: scheduleIdSchema,
  dueAt: safeCount(),
  startedAt: safeCount(),
  endedAt: safeCount().nullable(),
  outcome: runOutcomeSchema,
  session: entityIdSchema.nullable(),
  reason,
  manual: z.boolean(),
  stage: z.literal("check").optional(),
  checkMs: safeCount().optional(),
  checkExit: z.union([z.int(), boundedText(32)]).optional(),
  outputCut: z.boolean().optional(),
  output: z
    .string()
    .max(2048)
    .refine((text) => new TextEncoder().encode(text).length <= 2048)
    .optional(),
});
export type ScheduleRun = z.output<typeof scheduleRunSchema>;
const id = z.object({ id: scheduleIdSchema });
const result = z.object({ schedule: scheduleSchema });
export const scheduleMethods = {
  "schedules.create": { params: create, result },
  "schedules.update": {
    params: z.union([
      z.strictObject({ ...id.shape, approveScript: z.literal(true), scriptSha256: sha256 }),
      create
        .partial()
        .extend({
          ...id.shape,
          /** The `updatedAt` the change was made from. The update fails with `conflict` when it is another by now. */
          ifUpdatedAt: safeCount().optional(),
          approveScript: z.never().optional(),
          scriptSha256: z.never().optional(),
        })
        .refine((value) => Object.keys(value).some((key) => key !== "id" && key !== "ifUpdatedAt")),
    ]),
    result,
  },
  "schedules.get": { params: id, result },
  "schedules.delete": { params: id, result: z.object({}) },
  "schedules.runNow": { params: id, result: z.object({ run: scheduleRunSchema }) },
  "schedules.runs": {
    params: id.extend({
      before: scheduleIdSchema.optional(),
      limit: z.int().min(1).max(200).optional(),
    }),
    result: z.object({ runs: z.array(scheduleRunSchema).max(200), more: z.boolean() }),
  },
};

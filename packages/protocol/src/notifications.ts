import { z } from "zod";
import {
  entityIdSchema,
  epochSchema,
  scheduleIdSchema,
  sessionRequestSchema,
} from "./directory.ts";
import { safeCount } from "./messages.ts";
import { requestIdSchema } from "./timeline.ts";

export const maxStandingNotifications = 100;

/**
 * A notification is about a session or, only where the `automation-notifications` feature is in
 * use, about an automation: exactly one of `session` and `schedule` is present.
 */
export const notificationSchema = z
  .object({
    id: requestIdSchema,
    session: entityIdSchema.optional(),
    schedule: scheduleIdSchema.optional(),
    cause: z
      .string()
      .max(64)
      .regex(/^[a-z]+(?:-[a-z]+)*$/),
    request: sessionRequestSchema.pick({ id: true, kind: true }).nullable(),
    at: safeCount(),
  })
  .refine(({ cause, request }) => cause !== "needs-you" || request !== null, {
    path: ["request"],
    message: "expected a request for needs-you",
  })
  .refine(({ session, schedule }) => (session === undefined) !== (schedule === undefined), {
    path: ["session"],
    message: "expected either a session or a schedule",
  });

export type Notification = z.output<typeof notificationSchema>;

export const notificationsSubscribeResultSchema = z.object({
  epoch: epochSchema,
  notifications: z.array(notificationSchema).max(maxStandingNotifications),
});

export const notificationsSentSchema = z.object({
  epoch: epochSchema,
  notification: notificationSchema,
});

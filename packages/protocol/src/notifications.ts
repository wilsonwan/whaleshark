import { z } from "zod";
import { entityIdSchema, epochSchema, sessionRequestSchema } from "./directory.ts";
import { safeCount } from "./messages.ts";
import { requestIdSchema } from "./timeline.ts";

export const maxStandingNotifications = 100;

export const notificationSchema = z
  .object({
    id: requestIdSchema,
    session: entityIdSchema,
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

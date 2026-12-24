import { z } from "zod";
import { plainNameSchema } from "./computers.ts";
import {
  entityIdSchema,
  epochSchema,
  maxSessionLineLength,
  scheduleIdSchema,
  sessionRequestSchema,
} from "./directory.ts";
import { safeCount } from "./messages.ts";
import { requestIdSchema } from "./timeline.ts";

export const maxStandingNotifications = 100;

export const maxNoticeTitleLength = 200;

/** Names what a notice about guests is of: a link that was made, or the switch. */
export const guestNoticeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/** The ids of what a notification can be about. Exactly one of them is present. */
export const noticeAbout = {
  session: entityIdSchema.optional(),
  schedule: scheduleIdSchema.optional(),
  guest: guestNoticeSchema.optional(),
};

/** Whether exactly one thing is named that a notification is about. */
export const namesOne = (
  about: Partial<Record<keyof typeof noticeAbout, string | undefined>>,
): boolean =>
  [about.session, about.schedule, about.guest].filter((id) => id !== undefined).length === 1;

export const noticeSubjectIssue = {
  path: ["session"],
  message: "expected one of a session, a schedule and a guest",
};

/**
 * A notification is about a session, about an automation where the `automation-notifications`
 * feature is in use, or about guests where `guest-notices` is. One about guests has the words to
 * show it with in `title` and `text`.
 */
export const notificationSchema = z
  .object({
    id: requestIdSchema,
    ...noticeAbout,
    title: plainNameSchema(maxNoticeTitleLength).optional(),
    text: plainNameSchema(maxSessionLineLength).optional(),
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
  .refine(({ guest, title }) => (guest === undefined) === (title === undefined), {
    path: ["title"],
    message: "expected a title for a guest, and only for one",
  })
  .refine(namesOne, noticeSubjectIssue);

export type Notification = z.output<typeof notificationSchema>;

export const notificationsSubscribeResultSchema = z.object({
  epoch: epochSchema,
  notifications: z.array(notificationSchema).max(maxStandingNotifications),
});

export const notificationsSentSchema = z.object({
  epoch: epochSchema,
  notification: notificationSchema,
});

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
import { appIdSchema } from "./settings-sync.ts";
import { requestIdSchema } from "./timeline.ts";

/** Both sides announce it when notices about what changed on the computers can be shown. */
export const changeNoticesFeature = "change-notices";

export const maxStandingNotifications = 100;

export const maxNoticeTitleLength = 200;

/** Names what a notice about guests is of: a link that was made, or the switch. */
export const guestNoticeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/**
 * Names what changed on a person's computers. Every computer that tells of the same thing uses the
 * same name, so that an app can make one notice of them.
 */
export const changeNoticeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** The change that a device was let in, by the public key of the device in base64. */
export const deviceChange = (key: string): string =>
  `device-${key.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;

/** The ids of what a notification can be about. Exactly one of them is present. */
export const noticeAbout = {
  session: entityIdSchema.optional(),
  schedule: scheduleIdSchema.optional(),
  guest: guestNoticeSchema.optional(),
  change: changeNoticeSchema.optional(),
};

/** Whether exactly one thing is named that a notification is about. */
export const namesOne = (
  about: Partial<Record<keyof typeof noticeAbout, string | undefined>>,
): boolean =>
  [about.session, about.schedule, about.guest, about.change].filter((id) => id !== undefined)
    .length === 1;

export const noticeSubjectIssue = {
  path: ["session"],
  message: "expected one of a session, a schedule, a guest and a change",
};

/**
 * A notification is about a session, about an automation where the `automation-notifications`
 * feature is in use, about guests where `guest-notices` is, or about a change on the computers where
 * `change-notices` is. The last two have the words to show them with in `title` and `text`.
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
    /** The app in which the person did what a notice about guests or a change tells. */
    by: appIdSchema.optional(),
  })
  .refine(({ cause, request }) => cause !== "needs-you" || request !== null, {
    path: ["request"],
    message: "expected a request for needs-you",
  })
  .refine(
    ({ guest, change, title }) => ((guest ?? change) === undefined) === (title === undefined),
    {
      path: ["title"],
      message: "expected a title for a guest or a change, and only for one",
    },
  )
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

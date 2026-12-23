import { z } from "zod";
import { cursorSchema, entityIdSchema, epochSchema } from "./directory.ts";
import { grownItemSchema } from "./grown-items.ts";
import { safeCount } from "./messages.ts";
import { timelineItemSchema } from "./timeline.ts";

/** Field names are binding, because the Kotlin parser reads the same bytes. */

/** The most timeline subscriptions one connection holds. */
export const maxTimelineSubscriptions = 100;
/** The most changed items a catch-up sends. A cursor further behind gets a reset. */
export const maxCatchUpItems = 500;
/** The most bytes of encoded items a catch-up sends: 8 MiB. A cursor further behind gets a reset. */
export const maxCatchUpBytes = 8 * 1024 * 1024;
/** The most bytes of encoded items one `timeline.changed` event holds: 8 MiB. */
export const maxTimelineEventBytes = 8 * 1024 * 1024;

export const timelineSubscribeParamsSchema = z.object({
  session: entityIdSchema,
  /**
   * "I hold this session's timeline as it was at this `seq` of this epoch." Without one, the reply
   * is a reset.
   */
  cursor: cursorSchema.optional(),
  /** Asks for every version whole in `items`, for a client that could not follow `grown`. */
  whole: z.boolean().optional(),
});

export const timelineSubscribeResultSchema = z.object({
  /** The server's current epoch: the directory's. */
  epoch: epochSchema,
  /** The session's current `seq`: the highest `rev` written to its timeline. */
  seq: safeCount(),
  /** True when `items` is the newest page, to replace everything the client holds. */
  reset: z.boolean(),
  /**
   * On a reset, the newest page, oldest first. Otherwise every item whose `rev` is above the
   * cursor's `seq`, in its latest version, in `rev` order.
   */
  items: z.array(timelineItemSchema),
  /** On a reset, whether items before the page exist. Otherwise false. */
  older: z.boolean(),
});

export type TimelineSubscribeResult = z.output<typeof timelineSubscribeResultSchema>;

export const timelineUnsubscribeParamsSchema = z.object({
  session: entityIdSchema,
});

export const timelineUnsubscribeResultSchema = z.object({});

export const timelineChangedSchema = z
  .object({
    session: entityIdSchema,
    /** The server's epoch. */
    epoch: epochSchema,
    /** The `seq` the receiver must hold for this event to follow on. */
    previous: safeCount(),
    /** The session's `seq` after this event. */
    seq: safeCount(),
    /** The items that changed, each whole, in its latest version, in `rev` order. */
    items: z.array(timelineItemSchema),
    /**
     * Other items that changed, each in its latest version, in `rev` order, without the text the
     * receiver already has. Only with the feature `grown-items`, and only for an item whose
     * earlier version this subscription sent before.
     */
    grown: z.array(grownItemSchema).optional(),
  })
  .refine((change) => change.seq > change.previous, {
    message: "expected seq to be above previous",
    path: ["seq"],
  });

export type TimelineChanged = z.output<typeof timelineChangedSchema>;

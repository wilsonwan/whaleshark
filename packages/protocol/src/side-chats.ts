import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { quoteLinksSchema } from "./timeline.ts";
import { messageKeySchema, messageTextSchema } from "./sessions.ts";

export const maxQuickReplyLength = 8192;
export const quickRepliesFeature = "quick-replies";

export const quickReplyDefault = (agent: string) => agent === "claudecode" || agent === "opencode";

export const sideChatsFeature = "side-chats";

/**
 * A chat beside a session. Its agent starts as a copy of the session's conversation and can only
 * read. Its id takes the place of a session's in `timeline.subscribe`, `timeline.unsubscribe` and
 * `timeline.fetch`.
 */
export const sideChatSchema = z.object({
  id: entityIdSchema,
  session: entityIdSchema,
  /** Whether it is answering now. */
  working: z.boolean(),
  /** Whether nothing was asked in it yet. */
  empty: z.boolean(),
  /** Whether its first answer reads the session's long conversation anew, which costs more. */
  costsMore: z.boolean(),
  /** A deleted one comes back with `sideChats.restore`, for at least ten minutes. */
  deleted: z.boolean(),
  /** Whether the session received the question checked on open. */
  accepted: z.boolean().optional(),
});

export type SideChat = z.output<typeof sideChatSchema>;

const oneChat = z.object({ chat: entityIdSchema });

export const sideChatMethods = {
  /**
   * Gives a session's side chat, or makes one, and readies its agent. With `fresh`, a new one takes
   * the place of the one there is, which is deleted. When `replace` names another chat than that
   * one, it gives a conflict.
   */
  "sideChats.open": {
    params: z.object({
      session: entityIdSchema,
      check: messageKeySchema.optional(),
      fresh: z.literal(true).optional(),
      replace: entityIdSchema.optional(),
    }),
    result: z.object({ chat: sideChatSchema }),
  },
  "sideChats.received": {
    params: z.object({ session: entityIdSchema, key: messageKeySchema }),
    result: z.object({ accepted: z.boolean() }),
  },
  "sideChats.send": {
    params: oneChat.extend({
      key: messageKeySchema.optional(),
      text: messageTextSchema,
      quotes: quoteLinksSchema.optional(),
    }),
    result: z.object({}),
  },
  "sideChats.stop": { params: oneChat, result: z.object({}) },
  "sideChats.delete": { params: oneChat, result: z.object({}) },
  /** Brings a deleted side chat back, in the place of a newer one of its session. */
  "sideChats.restore": { params: oneChat, result: z.object({ chat: sideChatSchema }) },
};

export const sideChatEvents = {
  "quickReplies.changed": {
    data: z.object({
      session: entityIdSchema,
      message: entityIdSchema,
      text: z.string().max(maxQuickReplyLength),
      complete: z.boolean(),
    }),
  },
  /** A side chat's new state, sent to a connection that subscribed to its timeline. */
  "sideChats.changed": { data: sideChatSchema },
};

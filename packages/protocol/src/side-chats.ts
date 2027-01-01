import { z } from "zod";
import { safeCount } from "./messages.ts";
import { entityIdSchema } from "./directory.ts";
import { filesFindParamsSchema, maxFindPaths } from "./files.ts";
import { quoteLinksSchema } from "./timeline.ts";
import { messageKeySchema, messageTextSchema } from "./sessions.ts";

export const maxQuickReplyLength = 8192;
export const quickRepliesFeature = "quick-replies";

export const quickReplyDefault = (agent: string) => agent === "claudecode" || agent === "opencode";

export const sideChatListFeature = "side-chat-list";

export function sideChatTitle(question: string) {
  return Array.from(question.trim().replace(/\s+/gu, " ")).slice(0, 80).join("") || "Side chat";
}

export const sideChatSummarySchema = z.object({
  id: entityIdSchema,
  session: entityIdSchema,
  title: z
    .string()
    .min(1)
    .refine((title) => Array.from(title).length <= 80),
  created: safeCount(),
  state: z.enum(["working", "done", "stopped", "interrupted", "failed"]),
});
export type SideChatSummary = z.output<typeof sideChatSummarySchema>;

export const composerReferencesFeature = "composer-references";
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
  /** An archived conversation can be brought back with `sideChats.restore`. */
  deleted: z.boolean(),
  /** Whether the session received the question checked on open. */
  accepted: z.boolean().optional(),
});

export type SideChat = z.output<typeof sideChatSchema>;

const oneChat = z.object({ chat: entityIdSchema });

export const sideChatMethods = {
  "sideChats.list": {
    params: z.object({ session: entityIdSchema, archived: z.literal(true).optional() }),
    result: z.object({ chats: z.array(sideChatSummarySchema) }),
  },
  "sideChats.find": {
    params: filesFindParamsSchema.pick({ query: true }),
    result: z.object({
      chats: z
        .array(
          sideChatSchema.pick({ id: true, session: true }).extend({
            title: z.string().min(1).max(240),
          }),
        )
        .max(maxFindPaths),
    }),
  },
  /**
   * Opens the named chat, creates an independent chat, or opens the legacy chat by default.
   * Only the legacy chat can be replaced with `fresh`. A mismatched `replace` gives a conflict.
   */
  "sideChats.open": {
    params: z
      .object({
        session: entityIdSchema,
        check: messageKeySchema.optional(),
        fresh: z.literal(true).optional(),
        replace: entityIdSchema.optional(),
        create: z.literal(true).optional(),
        chat: entityIdSchema.optional(),
      })
      .refine(
        ({ create, chat, fresh, replace }) =>
          !(create && chat) && !((create || chat) && (fresh || replace)),
      ),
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
  /** Restores an archived side chat. */
  "sideChats.restore": { params: oneChat, result: z.object({ chat: sideChatSchema }) },
};

export const sideChatEvents = {
  "sideChats.listChanged": { data: z.object({ session: entityIdSchema }) },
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

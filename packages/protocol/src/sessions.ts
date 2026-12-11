import { z } from "zod";
import {
  agentIdSchema,
  entityIdSchema,
  entityKinds,
  maxSessionQueue,
  modelIdSchema,
  thinkingLevelIdSchema,
} from "./directory.ts";
import {
  maxQuestions,
  questionAnswerSchema,
  requestIdSchema,
  timelineItemSchema,
  maxChoiceIdLength,
} from "./timeline.ts";
import {
  attachmentIdSchema,
  maxMessageAttachments,
  messageAttachmentsSchema,
} from "./attachments.ts";
import { boundedText, safeCount } from "./messages.ts";
import { permissionModeSchema } from "./permissions.ts";

/** The longest message a user sends a session, in characters. */
export const maxMessageLength = 100_000;
/** The most items one page of `timeline.fetch` holds. */
export const maxPageItems = 50;
/** The most bytes of encoded items one page of `timeline.fetch` holds: 8 MiB. */
export const maxPageBytes = 8 * 1024 * 1024;

/** A message a user sends: 1 to 100,000 characters, counted as code points, not only white space. */
export const messageTextSchema = z.string().refine((text) => {
  let count = 0;
  for (const _ of text) {
    if (++count > maxMessageLength) return false;
  }
  return /\S/u.test(text);
}, `expected 1 to ${maxMessageLength} characters, not only white space`);

/** The text of a message with attachments: up to 100,000 characters, which may be white space or none. */
export const attachedMessageTextSchema = z.string().refine((text) => {
  let count = 0;
  for (const _ of text) {
    if (++count > maxMessageLength) return false;
  }
  return true;
}, `expected at most ${maxMessageLength} characters`);

/** A message's text is not only white space unless the message has attachments. */
function textOrAttachments(message: { text: string; attachments?: readonly unknown[] }): boolean {
  return (message.attachments?.length ?? 0) > 0 || /\S/u.test(message.text);
}

const noText = {
  path: ["text"],
  message: "expected text that is not only white space, or an attachment",
};

/** A session as a method returns it: its id, and its data as in the directory. */
export const sessionSchema = z.object({
  id: entityIdSchema,
  data: entityKinds.session.data,
});

export type Session = z.output<typeof sessionSchema>;

export const sessionsStartParamsSchema = z.object({
  /** The id of the project to start the session in. */
  project: entityIdSchema,
  /** The id of the agent to run. */
  agent: agentIdSchema,
  /** The mode to start in. The default mode, or the nearest the agent offers, when absent. */
  mode: permissionModeSchema.optional(),
  /** One of the agent's models. The agent's default when absent. */
  model: modelIdSchema.optional(),
  /** One of the model's levels. The model's default when absent. A level without a model fails. */
  thinkingLevel: thinkingLevelIdSchema.optional(),
});

export const sessionsStartResultSchema = z.object({
  /** The new session. */
  session: sessionSchema,
});

export const sessionsSetModeParamsSchema = z.object({
  session: entityIdSchema,
  mode: permissionModeSchema,
});

export const sessionsSetModeResultSchema = z.object({});

/** `null` is the agent's default model, or the model's default level. */
export const sessionsSetModelParamsSchema = z
  .object({
    session: entityIdSchema,
    model: modelIdSchema.nullable(),
    thinkingLevel: thinkingLevelIdSchema.nullable(),
  })
  .refine((params) => params.thinkingLevel === null || params.model !== null, {
    path: ["thinkingLevel"],
    message: "expected a model with a thinking level",
  });

export const sessionsSetModelResultSchema = z.object({});

export const sessionsCompactParamsSchema = z.object({
  session: entityIdSchema,
});

export const sessionsCompactResultSchema = z.object({});

/**
 * What a send does while a turn runs: `start` fails with `session_busy`, `queue` adds a follow-up
 * to the session's queue, and `steer` hands the message to the running turn. With no turn running,
 * each starts a turn.
 */
export const deliveries = ["start", "steer", "queue"] as const;
export type Delivery = (typeof deliveries)[number];

export const sessionsSendParamsSchema = z
  .object({
    /** The session's id. */
    session: entityIdSchema,
    /** The user's message. Empty or only white space only when `attachments` holds an id. */
    text: attachedMessageTextSchema,
    /** `start` when absent. */
    delivery: z.enum(deliveries).optional(),
    /** Pending attachments, by their ids, in the order the message carries them. */
    attachments: z.array(attachmentIdSchema).max(maxMessageAttachments).optional(),
  })
  .refine(textOrAttachments, noText);

export const sessionsSendResultSchema = z.object({});

/** The longest id of a queue entry, in characters. */
export const maxQueueEntryIdLength = 64;

export const queueEntryIdSchema = z
  .string()
  .regex(
    new RegExp(`^[A-Za-z0-9-]{1,${maxQueueEntryIdLength}}$`),
    `expected 1 to ${maxQueueEntryIdLength} ASCII letters, digits and hyphens`,
  );

/** The longest `kind` of a queue entry, in characters. */
export const maxQueueEntryKindLength = 64;

/**
 * An entry of a session's follow-up queue. `kind` is an open set: `follow-up` waits for the turn
 * to end, and `steer` was handed to the running turn and not yet taken by the agent.
 */
export const queueEntrySchema = z
  .object({
    /** Unique within the session. */
    id: queueEntryIdSchema,
    kind: boundedText(maxQueueEntryKindLength),
    text: attachedMessageTextSchema,
    /** When the user sent it, in milliseconds since the epoch. */
    at: safeCount(),
    /** Present only when the message has at least one, in the order sent. */
    attachments: messageAttachmentsSchema.optional(),
  })
  .refine(textOrAttachments, noText);

export type QueueEntry = z.output<typeof queueEntrySchema>;

export const sessionsQueueParamsSchema = z.object({
  session: entityIdSchema,
});

export const sessionsQueueResultSchema = z.object({
  /** Oldest first. */
  entries: z.array(queueEntrySchema).max(maxSessionQueue),
});

export const sessionsUnqueueParamsSchema = z.object({
  session: entityIdSchema,
  entry: queueEntryIdSchema,
});

export const sessionsUnqueueResultSchema = z.object({});

export const sessionsStopParamsSchema = z.object({
  /** The session's id. */
  session: entityIdSchema,
});

export const sessionsStopResultSchema = z.object({});

export const timelineFetchParamsSchema = z.object({
  /** The session's id. */
  session: entityIdSchema,
  /** Only items whose `seq` is below this. The newest items when absent. */
  before: z.int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
});

export const timelineFetchResultSchema = z.object({
  /** The newest items in the range, oldest first, each in its latest version. */
  items: z.array(timelineItemSchema),
  /** Whether items before the first one exist. */
  older: z.boolean(),
});

export type TimelineFetchResult = z.output<typeof timelineFetchResultSchema>;

/** A person's answer to a request. `answers` is null to dismiss the questions. */
export const answerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    /** The id of one of the request's choices. */
    choice: boundedText(maxChoiceIdLength),
  }),
  z.object({
    kind: z.literal("question"),
    answers: z.array(questionAnswerSchema).min(1).max(maxQuestions).nullable(),
  }),
  z.object({ kind: z.literal("trust"), trusted: z.boolean() }),
]);

export type Answer = z.output<typeof answerSchema>;

export const sessionsAnswerParamsSchema = z.object({
  session: entityIdSchema,
  request: requestIdSchema,
  answer: answerSchema,
});

export const sessionsAnswerResultSchema = z.object({});

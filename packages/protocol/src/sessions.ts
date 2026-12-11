import { z } from "zod";
import { agentIdSchema, entityIdSchema, entityKinds } from "./directory.ts";
import {
  maxQuestions,
  questionAnswerSchema,
  requestIdSchema,
  timelineItemSchema,
  maxChoiceIdLength,
} from "./timeline.ts";
import { boundedText } from "./messages.ts";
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
});

export const sessionsStartResultSchema = z.object({
  /** The new session. */
  session: sessionSchema,
});

export const sessionsSetModeParamsSchema = z.object({
  /** The session's id. */
  session: entityIdSchema,
  /** The mode to switch to. */
  mode: permissionModeSchema,
});

export const sessionsSetModeResultSchema = z.object({});

export const sessionsSendParamsSchema = z.object({
  /** The session's id. */
  session: entityIdSchema,
  /** The user's message. */
  text: messageTextSchema,
});

export const sessionsSendResultSchema = z.object({});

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

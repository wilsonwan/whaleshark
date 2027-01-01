import { envNameSchema } from "./mcp.ts";
import { acpOptionsSchema } from "./custom-acp.ts";
import { realPathSchema } from "./paths.ts";
import { z } from "zod";
import {
  agentIdSchema,
  entityIdSchema,
  entityKinds,
  epochSchema,
  maxSessionQueue,
  modelIdSchema,
  copilotAgentIdSchema,
  thinkingLevelIdSchema,
  worktreeBranchSchema,
} from "./directory.ts";
import {
  maxQuestions,
  questionAnswerSchema,
  requestIdSchema,
  sessionAttributionSchema,
  itemIdSchema,
  quoteLinksSchema,
  timelineItemSchema,
  maxChoiceIdLength,
  maxWrittenLength,
} from "./timeline.ts";
import {
  attachmentIdSchema,
  maxMessageAttachments,
  messageAttachmentsSchema,
} from "./attachments.ts";
import { boundedText, safeCount } from "./messages.ts";
import { permissionModeSchema } from "./permissions.ts";
import { listedRepositorySchema } from "./github-repositories.ts";
import {
  worktreeBaseSchema,
  refPartSchema,
  listedPathsSchema,
  copyResultSchema,
  maxUnpushedCounted,
  sessionWorktreeStartSchema,
  worktreeFingerprintSchema,
} from "./worktrees.ts";

/** The longest message a user sends a session, in characters. */
export const maxMessageLength = 100_000;
/** The most items one page of `timeline.fetch` holds. */
export const maxPageItems = 50;
/** The most bytes of encoded items one page of `timeline.fetch` holds: 8 MiB. */
export const maxPageBytes = 8 * 1024 * 1024;
/** The most items one page of `timeline.edits` holds. Its bytes have the limit of `timeline.fetch`. */
export const maxEditsPageItems = 200;

/** A message a user sends: 1 to 100,000 characters, counted as code points, not only white space. */
export const messageTextSchema = z.string().refine((text) => {
  let count = 0;
  for (const _ of text) {
    if (++count > maxMessageLength) return false;
  }
  return /\S/u.test(text);
}, `expected 1 to ${maxMessageLength} characters, not only white space`);

/** The text of a message with attachments: up to `maxMessageLength` characters, which may be white space or none. */
export const attachedMessageTextSchema = z.string().refine((text) => {
  let count = 0;
  for (const _ of text) {
    if (++count > maxMessageLength) return false;
  }
  return true;
}, `expected at most ${maxMessageLength} characters`);

function textOrAttachments(message: { text: string; attachments?: readonly unknown[] }): boolean {
  return (message.attachments?.length ?? 0) > 0 || /\S/u.test(message.text);
}

const noText = {
  path: ["text"],
  message: "expected text that is not only white space, or an attachment",
};

export const sessionSchema = z.object({
  id: entityIdSchema,
  data: entityKinds.session.data,
});

export type Session = z.output<typeof sessionSchema>;

export const pullSourceSchema = listedRepositorySchema.pick({ owner: true, name: true }).extend({
  remote: refPartSchema,
  branch: refPartSchema,
  base: refPartSchema,
});
export type PullSource = z.output<typeof pullSourceSchema>;

export const sessionsStartParamsSchema = z.object({
  acpOptions: acpOptionsSchema.optional(),
  /** With no-folder, "no-folder" asks for a new empty folder just for this session. */
  project: entityIdSchema,
  agent: agentIdSchema,
  /** The mode to start in. The default mode, or the nearest the agent offers, when absent. */
  mode: permissionModeSchema.optional(),
  /** One of the agent's models. The agent's default when absent. */
  model: modelIdSchema.optional(),
  /** One of the model's levels. The model's default when absent. A level without a model fails. */
  thinkingLevel: thinkingLevelIdSchema.optional(),
  copilotAgent: copilotAgentIdSchema.optional(),
  contextTier: thinkingLevelIdSchema.optional(),
  fast: z.boolean().optional(),
  ultracode: z.boolean().optional(),
  /**
   * Starts the session in a new worktree on a new branch. The start then takes up to 420 seconds
   * from its arrival. Without it, the session runs in its project's folder.
   */
  worktree: sessionWorktreeStartSchema.optional(),
  /**
   * The forge issue or pull request the session is started from, with its original repository when known. The server keeps the link and lists the session under that item's `sessions`.
   */
  from: z
    .object({
      kind: z.enum(["issue", "pullRequest"]),
      source: pullSourceSchema.optional(),
      number: z
        .int()
        .positive()
        .max(2 ** 31 - 1),
    })
    .refine(({ kind, source }) => !source || kind === "pullRequest")
    .optional(),
});

const comparisonChoiceSchema = sessionsStartParamsSchema
  .pick({ agent: true, mode: true, model: true, thinkingLevel: true, fast: true })
  .required({ model: true });
export const startComparisonSchema = z.object({
  key: z.uuid(),
  project: entityIdSchema,
  base: worktreeBaseSchema,
  text: messageTextSchema,
  choices: z
    .array(comparisonChoiceSchema)
    .min(2)
    .max(4)
    .refine(
      (rows) =>
        new Set(rows.map((row) => JSON.stringify([row.agent, row.model]))).size === rows.length,
      "Choose different models.",
    ),
});
const comparisonError = z.object({ code: z.string(), message: z.string() });
export const comparisonResultSchema = z.object({
  results: z
    .array(
      z.discriminatedUnion("state", [
        z.object({ state: z.literal("started"), session: entityIdSchema }),
        z.object({ state: z.literal("not-started"), error: comparisonError }),
        z.object({ state: z.literal("not-sent"), session: entityIdSchema, error: comparisonError }),
      ]),
    )
    .min(2)
    .max(4),
});
export type ComparisonRequest = z.output<typeof startComparisonSchema>;
export type ComparisonResult = z.output<typeof comparisonResultSchema>;

export const sessionsStartResultSchema = z.object({
  session: sessionSchema,
  copied: copyResultSchema.optional(),
});

export const moveToWorktreeResultSchema = z.object({
  session: sessionSchema,
  moved: z.object({ paths: safeCount(), untrackedBytes: safeCount() }),
  copied: copyResultSchema,
  left: listedPathsSchema,
  submodules: listedPathsSchema,
});

export const startAnewFeature = "start-anew";
export const restartAgentFeature = "restart-agent";

export const sessionsSwitchAgentParamsSchema = z.object({
  /** Present only to start the current agent anew. True includes the usual handover. */
  giveSummary: z.boolean().optional(),
  session: entityIdSchema,
  agent: agentIdSchema,
});

export const sessionsSwitchAgentResultSchema = z.object({});

export const sessionsSetModeParamsSchema = z.object({
  session: entityIdSchema,
  mode: permissionModeSchema,
});

export const sessionsSetModeResultSchema = z.object({});

/** `null` is the agent's default model, or the model's default level. */
export const modelChoiceSchema = z
  .object({
    model: modelIdSchema.nullable(),
    thinkingLevel: thinkingLevelIdSchema.nullable(),
    fast: z.boolean().optional(),
    ultracode: z.boolean().optional(),
  })
  .refine((params) => params.thinkingLevel === null || params.model !== null, {
    path: ["thinkingLevel"],
    message: "expected a model with a thinking level",
  });

export const sessionsSetModelParamsSchema = modelChoiceSchema.safeExtend({
  contextTier: thinkingLevelIdSchema.nullable().optional(),
  acpOptions: acpOptionsSchema.optional(),
  session: entityIdSchema,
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

export const messageKeySchema = z.uuid();

export const sessionsSendParamsSchema = z
  .object({
    session: entityIdSchema,
    /** The user's message. Empty or only white space only when `attachments` holds an id. */
    text: attachedMessageTextSchema,
    /** `start` when absent. */
    delivery: z.enum(deliveries).optional(),
    quickReply: z.literal(true).optional(),
    /** Pending attachments, by their ids, in the order the message carries them. */
    attachments: z.array(attachmentIdSchema).max(maxMessageAttachments).optional(),
    /** Sends an earlier message again: its attachments may be those already on that message. */
    again: z.literal(true).optional(),
    /**
     * Made by the client for this message. A message whose key the session already has is not taken
     * again, and gets the same result.
     */
    key: messageKeySchema.optional(),
    /**
     * The person's earlier message that this one takes the place of: it and all after it leave the
     * conversation, and a running turn stops first. For servers with `going-back`.
     */
    replaces: itemIdSchema.optional(),
    /** Refuse the replacement if a turn or user message began after this timeline sequence. */
    replaceThrough: safeCount().optional(),
    quotes: quoteLinksSchema.optional(),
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
    held: z.boolean().optional(),
    reused: z.array(attachmentIdSchema).max(maxMessageAttachments).optional(),
    revision: safeCount().optional(),
    kind: boundedText(maxQueueEntryKindLength),
    text: attachedMessageTextSchema,
    from: sessionAttributionSchema.optional(),
    /** When it was sent, in milliseconds since the epoch. */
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
  revision: safeCount().optional(),
  session: entityIdSchema,
  entry: queueEntryIdSchema,
});

export const sessionsUnqueueResultSchema = z.object({});

export const sessionsEditQueuedParamsSchema = z
  .object({
    session: entityIdSchema,
    entry: queueEntryIdSchema,
    revision: safeCount().optional(),
    text: attachedMessageTextSchema,
    quotes: quoteLinksSchema.optional(),
    /** All the message carries from now on, in order: those it has already, and pending ones. */
    attachments: z.array(attachmentIdSchema).max(maxMessageAttachments).optional(),
  })
  .refine(textOrAttachments, noText);

export const sessionsEditQueuedResultSchema = z.object({});

/** Puts an entry right before another one, or at the end when `before` is null. */
export const sessionsMoveQueuedParamsSchema = z.object({
  session: entityIdSchema,
  entry: queueEntryIdSchema,
  before: queueEntryIdSchema.nullable(),
});

export const sessionsMoveQueuedResultSchema = z.object({});

/**
 * Sends an entry ahead of the others, as the person's own message: into the running turn, which
 * fails with `unsupported` when the agent cannot be steered, or as a new turn when none runs.
 */
export const sessionsSendQueuedParamsSchema = z.object({
  quickReply: z.literal(true).optional(),
  revision: safeCount().optional(),
  session: entityIdSchema,
  entry: queueEntryIdSchema,
});

export const sessionsSendQueuedResultSchema = z.object({});

/** How long after `sessions.unqueue` an entry can be put back, in milliseconds. */
export const queueRestoreMs = 60_000;

/**
 * Puts an entry that `sessions.unqueue` removed back in its place. It fails with `not_found` once
 * `queueRestoreMs` have passed or the server restarted.
 */
export const sessionsRestoreQueuedParamsSchema = z.object({
  session: entityIdSchema,
  entry: queueEntryIdSchema,
});

export const sessionsRestoreQueuedResultSchema = z.object({});

export const oneSessionSchema = z.object({ session: entityIdSchema });
export const sessionsStopParamsSchema = oneSessionSchema;

export const sessionsStopResultSchema = z.object({});

export const sessionsStopSubagentParamsSchema = z.object({
  session: entityIdSchema,
  item: itemIdSchema,
});
export const sessionsStopSubagentResultSchema = z.object({});

export const sessionsStopBackgroundParamsSchema = z.object({
  session: entityIdSchema,
  /** The `id` of an entry of the session's `background`. */
  id: entityIdSchema,
});
export const sessionsStopBackgroundResultSchema = z.object({});

export const timelineFetchParamsSchema = z.object({
  session: entityIdSchema,
  /** Only items whose `seq` is below this. The newest items when absent. */
  before: z.int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
});

export const timelineFetchResultSchema = z.object({
  /** The newest items in the range, oldest first, each in its latest version. */
  items: z.array(timelineItemSchema),
  older: z.boolean(),
});

export type TimelineFetchResult = z.output<typeof timelineFetchResultSchema>;

export const timelineEditsParamsSchema = timelineFetchParamsSchema;

export const timelineEditsResultSchema = z.object({
  /** The newest edits in the range, tool items of the kind `edit`, oldest first. */
  items: z.array(timelineItemSchema),
  /** Whether edits before the first one exist. */
  older: z.boolean(),
  /** Whether a command that was not declined is anywhere below `before`. */
  commandsRan: z.boolean(),
});

export type TimelineEditsResult = z.output<typeof timelineEditsResultSchema>;

/** The fewest characters, counted as code points, of a secret. */
export const minSecretLength = 4;
/** The most bytes, in UTF-8, of a secret. */
export const maxSecretBytes = 8192;

/** A secret a person gives, with no NUL. No issue message quotes the value. */
export const secretValueSchema = z
  .string()
  .max(maxSecretBytes, `expected at most ${maxSecretBytes} bytes in UTF-8`)
  .superRefine((value, context) => {
    if (value.length > maxSecretBytes) return;
    let count = 0;
    for (const _ of value) count++;
    if (count < minSecretLength) {
      context.addIssue({
        code: "custom",
        message: `expected at least ${minSecretLength} characters`,
      });
    }
    if (new TextEncoder().encode(value).length > maxSecretBytes) {
      context.addIssue({
        code: "custom",
        message: `expected at most ${maxSecretBytes} bytes in UTF-8`,
      });
    }
    if (value.includes("\0")) {
      context.addIssue({ code: "custom", message: "expected no NUL character" });
    }
  });

export const sessionsSendWithSecretsParamsSchema = z
  .strictObject({
    session: entityIdSchema,
    key: messageKeySchema,
    text: attachedMessageTextSchema,
    attachments: sessionsSendParamsSchema.shape.attachments,
    quotes: quoteLinksSchema.optional(),
    secrets: z
      .array(
        z.object({
          name: envNameSchema,
          value: secretValueSchema.refine(
            (value) => !/[\r\n]/.test(value),
            "Expected a single line.",
          ),
        }),
      )
      .min(1)
      .max(8),
  })
  .refine(textOrAttachments, noText)
  .refine(
    ({ secrets }) => new Set(secrets.map((s) => s.name)).size === secrets.length,
    "Choose distinct secret names.",
  )
  .refine(
    ({ text, secrets }) =>
      secrets.every((s) => !text.includes(s.value) && !s.name.includes(s.value)),
    "Remove the secret value from the message and name.",
  );

/**
 * A person's answer to a request. `answers` is null to dismiss the questions, and a secret's
 * `value` null to refuse it.
 */
export const answerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    /** The id of one of the request's choices. */
    choice: boundedText(maxChoiceIdLength),
    /**
     * What to do instead, only with a choice that denies. The agent gets it as the reason, or as
     * the person's next message when it takes no reason. Needs the feature `say-instead`.
     */
    instead: boundedText(maxWrittenLength)
      .refine((text) => /\S/u.test(text), "expected more than white space")
      .optional(),
  }),
  z.object({
    kind: z.literal("question"),
    answers: z.array(questionAnswerSchema).min(1).max(maxQuestions).nullable(),
  }),
  z.object({ kind: z.literal("trust"), trusted: z.boolean() }),
  z.object({ kind: z.literal("secret"), value: secretValueSchema.nullable() }),
]);

export type Answer = z.output<typeof answerSchema>;

export const sessionsAnswerParamsSchema = z.object({
  session: entityIdSchema,
  request: requestIdSchema,
  answer: answerSchema,
});

export const sessionsAnswerResultSchema = z.object({});

/** The longest title a session has, in characters, counted as code points. */
export const maxTitleLength = 100;
/** The longest title a client sends before it is trimmed, in characters, counted as code points. */
export const maxTitleInputLength = 1000;

function countUpTo(text: string, max: number): number {
  let count = 0;
  for (const _ of text) {
    if (++count > max) break;
  }
  return count;
}

/**
 * Whether a trimmed text is a title: 1 to 100 code points, none of them a control character
 * (U+0000 to U+001F, or U+007F) or an unpaired surrogate. Such a title encodes in JSON to at most
 * 400 bytes.
 */
export function isTitle(text: string): boolean {
  let count = 0;
  for (const character of text) {
    if (++count > maxTitleLength) return false;
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || (code >= 0xd800 && code <= 0xdfff)) return false;
  }
  return count >= 1;
}

/** A title a client gives a session: at most `maxTitleInputLength` characters, and a title once trimmed. */
export const sessionTitleSchema = z
  .string()
  .refine(
    (text) => countUpTo(text, maxTitleInputLength) <= maxTitleInputLength,
    `expected at most ${maxTitleInputLength} characters`,
  )
  .trim()
  .refine(
    isTitle,
    `expected 1 to ${maxTitleLength} characters once trimmed, with no control character and no unpaired surrogate`,
  );

export const suggestNameFeature = "suggest-name";

export const sessionsSuggestNameParamsSchema = z.object({
  session: entityIdSchema,
  title: sessionTitleSchema,
});
export const sessionsSuggestNameResultSchema = z.object({ title: sessionTitleSchema });

export const sessionsRenameParamsSchema = z.object({
  expected: z.union([z.literal(""), sessionTitleSchema]).optional(),
  session: entityIdSchema,
  title: sessionTitleSchema,
});

export const sessionsRenameResultSchema = z.object({});

export const sessionsUnsentParamsSchema = z.object({
  device: entityIdSchema,
  sessions: z.array(entityIdSchema).max(10000),
});
export const sessionsUnsentResultSchema = z.object({});

export const sessionsSetAutoArchiveParamsSchema = z.object({
  session: entityIdSchema,
  neverAutoArchive: z.boolean(),
});
export const sessionsPreviewArchiveParamsSchema = z.object({
  archiveInactive: z.boolean(),
  archiveIdleDays: z.int().min(1).max(365),
  archiveKeepPullRequests: z.boolean(),
});
export const sessionsPreviewArchiveResultSchema = z.object({ count: safeCount() });

export const restorePinFeature = "restore-pin";

const listRevisionSchema = z.object({ epoch: epochSchema, seq: safeCount() });

export const sessionsPinParamsSchema = z.object({
  ifUnchanged: listRevisionSchema.optional(),
  restore: safeCount().optional(),
  session: entityIdSchema,
  pinned: z.boolean(),
});

export const sessionsPinResultSchema = z.object({});

export const deleteSessionFeature = "delete-session";
export const keepRunsFeature = "keep-runs";

export const sessionsKeepParamsSchema = z.object({
  session: entityIdSchema,
  kept: z.boolean(),
});

export const sessionsKeepResultSchema = z.object({});

export const checkedSessionActionsFeature = "checked-session-actions";
export const manualWakeFeature = "manual-wake";

/** The largest valid JavaScript date. Older clients read this as a future snooze. */
export const untilWoken = 8_640_000_000_000_000;

/** The furthest a timed snooze reaches past now: 366 days, in milliseconds. */
export const maxSnoozeMs = 366 * 24 * 60 * 60 * 1000;

export const sessionsSnoozeParamsSchema = z.object({
  ifUnchanged: listRevisionSchema.optional(),
  expected: safeCount().nullable().optional(),
  session: entityIdSchema,
  /**
   * When the session wakes, in milliseconds since the epoch: after now and at most 366 days
   * after now. `untilWoken` has no timer. `null` wakes it.
   */
  until: safeCount().nullable(),
});

export const sessionsSnoozeResultSchema = z.object({});

export const sessionsGoOnParamsSchema = z.object({
  session: entityIdSchema,
  /** Whether the session continues by itself once the usage limit that stopped it resets. */
  on: z.boolean(),
});

export const sessionsGoOnResultSchema = z.object({});

export const sessionsArchiveParamsSchema = z.object({
  ifUnchanged: listRevisionSchema.optional(),
  session: entityIdSchema,
  archived: z.boolean(),
});

export const sessionsArchiveResultSchema = z.object({});

export const checkedReadsFeature = "checked-reads";

export const sessionsMarkReadParamsSchema = z.object({
  session: entityIdSchema,
  /** The timeline `seq` the client has shown. A manual mark survives this read. */
  seq: safeCount().optional(),
  /** Only clear the unread revision the person chose. Requires checked-reads. */
  expected: z.int().optional(),
});

export const sessionsMarkReadResultSchema = z.object({});

export const privateFilesFeature = "delete-session-files";
export const deleteSessionWorktreeFeature = "delete-session-worktree";

const keptReasonSchema = boundedText(200);

/** What becomes of a session's worktree when the session is deleted. */
export const deletedSessionWorktreeSchema = z.object({
  /** The worktree's top folder. */
  folder: realPathSchema,
  branch: worktreeBranchSchema,
  /**
   * An open set: `removable`, `changes`, `shared`, `missing` or `kept` in this version. A client
   * treats one that it does not know as `kept` without a message.
   */
  state: boundedText(64),
  /** With `changes`: the changed, new and changed ignored files together. */
  files: safeCount().optional(),
  /** With `changes` and `removable`: the commits found nowhere else. 1,000 also stands for more. */
  commits: z.int().min(0).max(maxUnpushedCounted).optional(),
  /** With `kept`: the reason in one sentence. */
  message: keptReasonSchema.optional(),
  /** With `removable`: what `sessions.delete` takes as `removeWorktree`. */
  fingerprint: worktreeFingerprintSchema.optional(),
});

export const privateFilesResultSchema = z.object({
  folder: z
    .object({ path: realPathSchema, bytes: safeCount().optional(), shared: z.boolean() })
    .optional(),
  /** Only for a client that announced `delete-session-worktree`. */
  worktree: deletedSessionWorktreeSchema.optional(),
});
export const sessionsDeleteParamsSchema = oneSessionSchema.extend({
  deleteFiles: z.literal(true).optional(),
  /**
   * The `fingerprint` that `sessions.privateFiles` gave for the same session within the last 10
   * minutes. Not together with `deleteFiles`.
   */
  removeWorktree: worktreeFingerprintSchema.optional(),
});
export const sessionsDeleteResultSchema = z.object({
  keptPath: realPathSchema.optional(),
  /** After `removeWorktree`, when something is still at the worktree's path. */
  keptWorktree: z
    .object({ folder: realPathSchema, message: keptReasonSchema.optional() })
    .optional(),
});

export const sessionsMarkUnreadParamsSchema = z.object({
  session: entityIdSchema,
});

export const sessionsMarkUnreadResultSchema = z.object({});

export const sessionEntitySchema = z.object({
  kind: z.literal("session"),
  id: entityIdSchema,
  /** The directory's `seq` when the reply was built. */
  seq: safeCount(),
  data: entityKinds.session.data,
});

export const maxArchivedPageSessions = 50;
/** The longest query of `sessions.archived`, in characters, counted as code points. */
export const maxArchivedQueryLength = 200;
/** The most words of a query that are matched. */
export const maxQueryWords = 10;
/** The most stored archived sessions one call of `sessions.archived` reads. */
export const maxArchivedReads = 20_000;

/** A place in the order of archived sessions: newest `archivedAt` first, then by `id`, descending. */
export const archivedPlaceSchema = z.object({
  at: safeCount(),
  id: entityIdSchema,
});

export type ArchivedPlace = z.output<typeof archivedPlaceSchema>;

export const archivedQuerySchema = z.string().refine((text) => {
  const count = countUpTo(text, maxArchivedQueryLength);
  return count >= 1 && count <= maxArchivedQueryLength && /\S/u.test(text);
}, `expected 1 to ${maxArchivedQueryLength} characters, not only white space`);

export const timelineFindFeature = "timeline-find";

export const timelineFindParamsSchema = timelineFetchParamsSchema.extend({
  query: archivedQuerySchema,
});

export const timelineFindResultSchema = z.object({
  matches: z
    .array(
      z.object({
        item: itemIdSchema,
        seq: z.int().positive(),
        rev: z.int().positive(),
        count: z.int().positive(),
      }),
    )
    .max(maxPageItems),
  before: timelineFetchParamsSchema.shape.before,
});

export type TimelineFindParams = z.output<typeof timelineFindParamsSchema>;
export type TimelineFindResult = z.output<typeof timelineFindResultSchema>;

const archiveCursorSchema = archivedPlaceSchema.extend({
  /** Where ordinary hits start, and whether more exact hits still come first. */
  resume: z
    .object({
      after: archivedPlaceSchema.nullable(),
      phase: z.enum(["exact", "ordinary"]),
    })
    .optional(),
});

export const sessionsArchivedParamsSchema = z.object({
  /** Where the previous page ended. The newest archived session first when absent. */
  before: archiveCursorSchema.optional(),
  /** Words that each appear in a session's title or its project's name, ignoring case. */
  query: archivedQuerySchema.optional(),
});

export const sessionsArchivedResultSchema = z.object({
  epoch: epochSchema,
  sessions: z.array(sessionEntitySchema).max(maxArchivedPageSessions),
  /** Where this page ended, when more archived sessions may follow; otherwise null. */
  next: archiveCursorSchema.nullable(),
});

/** The most ids one `sessions.get` reads. */
export const maxGetSessions = 100;

export const sessionsGetParamsSchema = z.object({
  sessions: z
    .array(entityIdSchema)
    .min(1)
    .max(maxGetSessions)
    .refine((ids) => new Set(ids).size === ids.length, "expected each id at most once"),
});

export const sessionsGetResultSchema = z.object({
  epoch: epochSchema,
  sessions: z.array(sessionEntitySchema).max(maxGetSessions),
  /** The ids that name no session. */
  missing: z.array(entityIdSchema).max(maxGetSessions),
});

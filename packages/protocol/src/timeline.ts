import { envNameSchema, mcpNameSchema } from "./mcp.ts";
import { sessionMoveItemSchema } from "./session-move.ts";
import { agentIdSchema, agentText } from "./agent-identity.ts";
import { z } from "zod";
import {
  attachmentIdSchema,
  legacyAttachmentLimits,
  messageAttachmentsSchema,
} from "./attachments.ts";
import { maxAwaySessionLength } from "./away-sessions.ts";
import { buildItemSchema } from "./builds.ts";
import { proofItemSchema } from "./proofs.ts";
import { maxMachineNameLength, serverIdSchema } from "./server-id.ts";
import { boundedText, safeCount } from "./messages.ts";
import { entityIdSchema, linkWordSchema, missionIdSchema, missionTitleSchema } from "./names.ts";
import { maxNamedThreads, maxThreadNameLength } from "./thread-names.ts";
import { gitPathSchema, maxPathLength } from "./paths.ts";

/** Field names and string values are binding, because the Kotlin parser reads the same bytes. */

import { maxItemBytes } from "./timeline-limits.ts";

export { maxItemBytes };
/** The longest item `id`, in characters. */
export const maxItemIdLength = 100;

/** An item's `id`: 1 to 100 characters, made by the server, unique within its session. */
export const itemIdSchema = boundedText(maxItemIdLength);

export const diffLineKinds = ["context", "added", "removed"] as const;

/** One line of a hunk, without its line break. */
export const diffLineSchema = z.object({
  kind: z.enum(diffLineKinds),
  text: z.string(),
});

export const hunkSchema = z.object({
  /** The number of the hunk's first line in the old file. */
  oldStart: safeCount(),
  /** The number of the hunk's first line in the new file. */
  newStart: safeCount(),
  lines: z.array(diffLineSchema),
});

export const fileChangeKinds = ["added", "modified", "deleted", "renamed"] as const;

/**
 * A change to one file. `oldPath` is present only on a rename, and `hunks` only on a change that
 * is not binary.
 */
export const fileChangeSchema = z
  .object({
    change: z.enum(fileChangeKinds),
    path: z.string(),
    oldPath: z.string().optional(),
    binary: z.boolean(),
    hunks: z.array(hunkSchema).optional(),
    /** How many of the change's lines the server dropped to keep the item within its limit. */
    linesOmitted: safeCount(),
  })
  .superRefine((change, context) => {
    if ((change.change === "renamed") !== (change.oldPath !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["oldPath"],
        message: "expected oldPath on a rename, and only on a rename",
      });
    }
    if (change.binary === (change.hunks !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["hunks"],
        message: "expected hunks on a change that is not binary, and only on one",
      });
    }
  });

export type DiffLine = z.output<typeof diffLineSchema>;
export type Hunk = z.output<typeof hunkSchema>;
export type FileChange = z.output<typeof fileChangeSchema>;

const output = { output: z.string().nullable(), outputTruncated: z.boolean() };

export const toolSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("command"),
    command: z.string(),
    ...output,
    exitCode: z.int().nullable(),
  }),
  z.object({
    kind: z.literal("edit"),
    changes: z.array(fileChangeSchema).min(1),
    /** How many changes, from the end, the server dropped to keep the item within its limit. */
    changesOmitted: safeCount(),
  }),
  z.object({
    kind: z.literal("read"),
    path: z.string(),
    /** The first and last line read, or null for the whole file. */
    lines: z.object({ first: safeCount(), last: safeCount() }).nullable(),
  }),
  z.object({
    kind: z.literal("search"),
    query: z.string(),
    path: z.string().nullable(),
    results: safeCount().nullable(),
    ...output,
  }),
  z.object({
    kind: z.literal("fetch"),
    url: z.string(),
    ...output,
  }),
  z.object({
    kind: z.literal("other"),
    app: z.uuid().optional(),
    /** The tool's name as the agent gave it. */
    name: z.string(),
    summary: z.string().nullable(),
    input: z.string().nullable(),
    ...output,
  }),
]);

export type Tool = z.output<typeof toolSchema>;
export type ToolKind = Tool["kind"];

/** `declined`: the tool did not run, because a person or a rule refused it before it started. */
export const toolStatuses = ["running", "done", "failed", "declined", "cancelled"] as const;
export type ToolStatus = (typeof toolStatuses)[number];

export const turnOutcomes = ["stopped", "interrupted", "failed"] as const;
export type TurnOutcome = (typeof turnOutcomes)[number];

export const compactionTriggers = ["manual", "auto"] as const;
export const compactionStatuses = ["running", "done", "failed", "cancelled"] as const;
export const maxCompactionErrorLength = 4000;

export const maxRequestIdLength = 64;
export const maxRequestTitleLength = 200;
export const maxRequestReasonLength = 4000;
export const minChoices = 2;
export const maxChoices = 8;
export const maxChoiceIdLength = 64;
export const maxChoiceLabelLength = 100;
export const maxToolNameLength = 200;
export const maxQuestions = 8;
export const maxQuestionTextLength = 4000;
export const maxQuestionHeaderLength = 100;
export const maxOptions = 16;
export const maxOptionLabelLength = 200;
export const maxOptionDescriptionLength = 4000;
export const maxWrittenLength = 10_000;
export const maxNoticeLength = 4000;
export const maxPageHtmlBytes = 4 * 1024 * 1024;
export const maxPageTitleLength = 120;
/** The most versions of one page that are kept, with the newest. */
export const maxPageVersions = 10;

export const pageIdSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);
export const pageTitleSchema = boundedText(maxPageTitleLength)
  .refine(
    (title) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(title),
    "expected a single line of Unicode text",
  )
  .meta({ maxLength: maxPageTitleLength });

export const pageItemSchema = z.object({
  kind: z.literal("page"),
  page: pageIdSchema,
  title: pageTitleSchema,
  size: z.int().min(0).max(maxPageHtmlBytes),
  removed: z.boolean(),
  /** The number of this version. The first is 1, and a number is never used again. */
  version: z.int().min(1).optional(),
  /** How many versions are kept: the newest, and those right before it without a gap. */
  versions: z.int().min(1).max(maxPageVersions).optional(),
});

/** A request's id: 1 to 64 ASCII letters, digits and hyphens, made by the server. */
export const requestIdSchema = z
  .string()
  .regex(
    new RegExp(`^[A-Za-z0-9-]{1,${maxRequestIdLength}}$`),
    `expected 1 to ${maxRequestIdLength} ASCII letters, digits and hyphens`,
  );

export const approvalSubjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("command"), command: z.string() }),
  z.object({
    kind: z.literal("edit"),
    changes: z.array(fileChangeSchema).min(1),
    /** How many changes, from the end, the server dropped to keep the item within its limit. */
    changesOmitted: safeCount(),
  }),
  z.object({
    kind: z.literal("tool"),
    name: boundedText(maxToolNameLength),
    input: z.string().nullable(),
  }),
]);

/** What an approval `asks` about a command when the server cannot say safely what it does. */
export const plainCommandWords = "Run this command?";

/** A session choice with these words gives its full rule after the prefix on the first line of `reason`. */
export const sessionRulesOnCard = "The rules shown on this card";
export const sessionRulesPrefix = "Session rules: ";

/** How far a yes reaches: this one time, the running turn, the session, or beyond it. */
export const choiceReaches = ["once", "turn", "session", "always"] as const;
export type ChoiceReach = (typeof choiceReaches)[number];

export const approvalChoiceSchema = z.object({
  id: boundedText(maxChoiceIdLength),
  label: boundedText(maxChoiceLabelLength),
  allows: z.boolean(),
  /**
   * Only on a choice that allows. Absent when the server does not know, and from older servers. A
   * reach this version does not know is read as absent.
   */
  reach: z.enum(choiceReaches).optional().catch(undefined),
  /** What the agent itself calls the choice, when that says more than its reach. */
  words: boundedText(maxChoiceLabelLength).optional(),
});

/** An approval offers 2 to 8 choices, with unique ids: at least one allows and one denies. */
export const approvalSchema = z
  .object({
    kind: z.literal("approval"),
    title: boundedText(maxRequestTitleLength),
    /** What a yes lets happen, as one question for the person. Absent from older servers. */
    asks: boundedText(maxRequestTitleLength).optional(),
    /** What a yes allows beyond the subject, such as the network. Absent when the server knows of nothing. */
    more: boundedText(maxRequestTitleLength).optional(),
    reason: boundedText(maxRequestReasonLength).nullable(),
    subject: approvalSubjectSchema,
    /**
     * The one file a yes lets the agent read, and nothing more. Requests with it that wait together
     * may be asked as one, and so may those with `edits`. Absent from older servers.
     */
    reads: boundedText(maxPathLength).optional(),
    /** A yes lets the agent change the files of `subject` as shown, and nothing more. */
    edits: z.literal(true).optional(),
    /** Every file of `reads` or `edits` is outside the session's folder. */
    outside: z.literal(true).optional(),
    /**
     * A yes accepts the terms of what `devices.toolsOffer` offers now, and installs it. Absent from
     * older servers, and when this version does not know what is installed.
     */
    installs: z.literal("device-tools").optional().catch(undefined),
    /** The mission that a yes writes to. Then `subject.input` is the message, to the letter. */
    message: z
      .object({ mission: missionIdSchema, title: missionTitleSchema })
      .optional()
      .catch(undefined),
    folderChoice: z
      .object({
        id: z.literal("allow-folder"),
        allows: z.literal(true),
        reach: z.literal("always"),
        label: boundedText(maxChoiceLabelLength),
        words: boundedText(maxChoiceLabelLength),
        project: entityIdSchema,
        path: boundedText(maxPathLength),
      })
      .optional(),
    choices: z.array(approvalChoiceSchema).min(minChoices).max(maxChoices),
  })
  .superRefine((approval, context) => {
    const { choices } = approval;
    if (!choices.some((choice) => choice.allows) || choices.every((choice) => choice.allows)) {
      context.addIssue({
        code: "custom",
        path: ["choices"],
        message: "expected a choice that allows and a choice that denies",
      });
    }
    const ids = choices.map((choice) => choice.id);
    if (approval.folderChoice) ids.push(approval.folderChoice.id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", path: ["choices"], message: "expected unique ids" });
    }
  });

export const questionOptionSchema = z.object({
  label: boundedText(maxOptionLabelLength),
  description: boundedText(maxOptionDescriptionLength).nullable(),
});

/** Option labels are unique within the question. A question with no options takes a written answer. */
export const questionSchema = z
  .object({
    text: boundedText(maxQuestionTextLength),
    /** UTF-16 offset of the field after a form message. */
    fieldStart: z.int().positive().optional(),
    piDialog: z
      .object({
        method: z.enum(["confirm", "select", "input", "editor"]),
        titleLength: z.int().positive(),
        placeholder: boundedText(maxQuestionTextLength).optional(),
      })
      .optional(),
    header: boundedText(maxQuestionHeaderLength).nullable(),
    options: z.array(questionOptionSchema).max(maxOptions),
    multiple: z.boolean(),
    minItems: z.int().nonnegative().optional(),
    maxItems: z.int().positive().optional(),
    written: z.boolean(),
  })
  .superRefine((question, context) => {
    const { fieldStart, text, piDialog } = question;
    if (piDialog && piDialog.titleLength !== text.length && text[piDialog.titleLength] !== "\n")
      context.addIssue({
        code: "custom",
        path: ["piDialog", "titleLength"],
        message: "expected the end of the title",
      });
    if (fieldStart !== undefined && (fieldStart >= text.length || text[fieldStart - 1] !== "\n")) {
      context.addIssue({
        code: "custom",
        path: ["fieldStart"],
        message: "expected a field after a newline",
      });
    }
    const labels = question.options.map((option) => option.label);
    if (new Set(labels).size !== labels.length) {
      context.addIssue({ code: "custom", path: ["options"], message: "expected unique labels" });
    }
    if (labels.length === 0 && !question.written) {
      context.addIssue({
        code: "custom",
        path: ["written"],
        message: "expected a written answer on a question with no options",
      });
    }
  });

export const questionsSchema = z.object({
  kind: z.literal("question"),
  questions: z.array(questionSchema).min(1).max(maxQuestions),
});

/** The server asks whether the project's folder may run its own agent settings. */
export const trustRequestSchema = z.object({
  kind: z.literal("trust"),
  folder: boundedText(maxPathLength),
  why: boundedText(maxRequestReasonLength).nullable(),
});

export const maxSecretLabelLength = 100;
export const maxSecretReasonLength = 1000;

/** The answer is never part of a request item. */
export const secretRequestSchema = z.object({
  kind: z.literal("secret"),
  label: boundedText(maxSecretLabelLength),
  reason: boundedText(maxSecretReasonLength).nullable(),
  mcp: z
    .strictObject({
      name: mcpNameSchema,
      scope: z.enum(["project", "all"]),
      variable: envNameSchema,
    })
    .optional(),
  mcpSaveFailed: z.literal(true).optional(),
});

export const requestDetailsSchema = z.discriminatedUnion("kind", [
  approvalSchema,
  questionsSchema,
  trustRequestSchema,
  secretRequestSchema,
]);

export type ApprovalSubject = z.output<typeof approvalSubjectSchema>;
export type Approval = z.output<typeof approvalSchema>;
export type Question = z.output<typeof questionSchema>;
export type RequestDetails = z.output<typeof requestDetailsSchema>;
export type RequestKind = RequestDetails["kind"];

const answerWords = z.object({
  chosen: z.array(boundedText(maxOptionLabelLength)).max(maxOptions),
  written: boundedText(maxWrittenLength).nullable(),
});

export const questionAnswerSchema = answerWords.extend({
  attachments: z.array(attachmentIdSchema).min(1).max(legacyAttachmentLimits.count).optional(),
});

export type QuestionAnswer = z.output<typeof questionAnswerSchema>;

/**
 * `dismissed` is only for a question or a secret request. `cancelled`: its turn ended before it
 * was answered, or the agent withdrew it.
 */
export const requestOutcomes = ["open", "answered", "dismissed", "cancelled"] as const;
export type RequestOutcome = (typeof requestOutcomes)[number];

export const sessionAttributionSchema = z.object({ session: boundedText(200) });

const requestItemFields = {
  kind: z.literal("request"),
  request: requestIdSchema,
  details: requestDetailsSchema,
  outcome: z.enum(requestOutcomes),
  background: z.boolean().optional(),
  choice: z.object({ label: boundedText(maxChoiceLabelLength), allows: z.boolean() }).optional(),
  /**
   * What the person said to do instead, on an approval they refused, when the agent took it as the
   * reason. When it did not, the words are the person's next message.
   */
  instead: boundedText(maxWrittenLength).optional(),
  answers: z
    .array(answerWords.extend({ attachments: messageAttachmentsSchema.optional() }))
    .optional(),
  answeredBy: sessionAttributionSchema.optional(),
  trusted: z.boolean().optional(),
};

const secretItemKeys = new Set([
  "id",
  "seq",
  "rev",
  "time",
  "kind",
  "request",
  "details",
  "outcome",
]);

/**
 * A request item: added `open`, and changed once, when it closes. An answered approval carries
 * `choice`, an answered question `answers`, one per question, and an answered trust request
 * `trusted`; no other item carries any of them. An approval or a trust request is never dismissed.
 * A secret request carries no field beyond `kind`, `request`, `details` and `outcome`, and an
 * envelope's: the value a person gave is not in it.
 */
export const requestItemSchema = z
  .looseObject(requestItemFields)
  .superRefine((item, context) => {
    if (item.details.kind === "secret") {
      for (const key of Object.keys(item)) {
        if (!secretItemKeys.has(key)) {
          context.addIssue({
            code: "custom",
            path: [key],
            message:
              "expected no field on a secret request beyond its request, details and outcome",
          });
        }
      }
    }
    const answered = item.outcome === "answered";
    if (
      item.answeredBy !== undefined &&
      (item.details.kind !== "question" || (!answered && item.outcome !== "dismissed"))
    ) {
      context.addIssue({
        code: "custom",
        path: ["answeredBy"],
        message: "expected answeredBy only on an answered or dismissed question",
      });
    }
    const approval = item.details.kind === "approval";
    if ((answered && approval) !== (item.choice !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["choice"],
        message: "expected a choice on an answered approval, and only on one",
      });
    }
    if (item.instead !== undefined && item.choice?.allows !== false) {
      context.addIssue({
        code: "custom",
        path: ["instead"],
        message: "expected what to do instead only on a refused approval",
      });
    }
    if ((answered && item.details.kind === "trust") !== (item.trusted !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["trusted"],
        message: "expected trusted on an answered trust request, and only on one",
      });
    }
    if ((answered && item.details.kind === "question") !== (item.answers !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["answers"],
        message: "expected answers on an answered question, and only on one",
      });
    }
    if (
      item.answers !== undefined &&
      item.details.kind === "question" &&
      item.answers.length !== item.details.questions.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["answers"],
        message: "expected one answer per question",
      });
    }
    if (
      item.details.kind !== "question" &&
      item.details.kind !== "secret" &&
      item.outcome === "dismissed"
    ) {
      context.addIssue({
        code: "custom",
        path: ["outcome"],
        message:
          "expected an approval or a trust request to be answered or cancelled, never dismissed",
      });
    }
  })
  .pipe(z.object(requestItemFields));

export const subagentLimits = {
  name: 100,
  description: 1000,
  task: 4000,
  steps: 64,
  lastTool: 200,
  summary: 400,
  result: 16_000,
  error: 1000,
  depth: 16,
} as const;

function displayText(max: number) {
  return z.union([z.literal(""), boundedText(max)]);
}

export const subagentSchema = z
  .object({
    kind: z.literal("subagent"),
    /** The local child session whose turn this item records. */
    child: boundedText(200).optional(),
    name: boundedText(subagentLimits.name).nullable(),
    description: displayText(subagentLimits.description),
    task: displayText(subagentLimits.task).optional(),
    model: boundedText(subagentLimits.lastTool).optional(),
    steps: z
      .array(
        z.object({
          label: boundedText(subagentLimits.lastTool),
          status: z.enum(["running", "done", "failed", "stopped"]),
        }),
      )
      .max(subagentLimits.steps)
      .optional(),
    stepsCut: z.literal(true).optional(),
    /** The parent is waiting for this run during its turn. */
    awaited: z.literal(true).optional(),
    status: z.enum(["running", "done", "failed", "stopped"]),
    progress: z
      .object({
        tokens: safeCount(),
        toolUses: safeCount(),
        lastTool: displayText(subagentLimits.lastTool).nullable(),
        summary: displayText(subagentLimits.summary).nullable(),
      })
      .nullable(),
    result: displayText(subagentLimits.result).nullable(),
    resultCut: z.boolean(),
    error: displayText(subagentLimits.error).optional(),
    duration: safeCount().nullable(),
    depth: z.int().min(1).max(subagentLimits.depth).nullable(),
    /** The computer that it works on and its session there. Absent for one on this computer. */
    on: z
      .object({
        computer: serverIdSchema,
        name: boundedText(maxMachineNameLength),
        session: boundedText(maxAwaySessionLength),
      })
      .optional(),
  })
  .refine(
    (item) =>
      (item.status === "failed") === (item.error !== undefined) &&
      (item.status !== "running" || (item.result === null && item.duration === null)) &&
      (!item.resultCut || item.result !== null),
  );

export type Subagent = z.output<typeof subagentSchema>;

export const maxHandoverLength = 60_000;

/** An agent-switch with no summary still needs nonempty handover text for older readers. */
export const noHandover = "Started the agent anew without a summary.";
const switchAgent = z.object({ id: agentIdSchema, name: agentText });

/** The most threads that one item names. */
export const maxThreadMentions = 20;
/** The longest title of a thread in an item. */
export const maxThreadTitleLength = 200;
/** The longest line about a suggestion in an item. */
export const maxSuggestionLineLength = 200;

/** A thread as it was called when the item was written. */
export const threadMentionSchema = z.object({
  /** The id of the thread, which is the id of its part. */
  id: missionIdSchema,
  /** The session that worked on it then. Null when it had none. */
  session: entityIdSchema.nullable(),
  title: boundedText(maxThreadTitleLength),
  /** One line about it. Only in an item with the act `suggested`. */
  about: boundedText(maxSuggestionLineLength)
    .refine((text) => !/\p{Cc}/u.test(text))
    .optional(),
});
export type ThreadMention = z.output<typeof threadMentionSchema>;
const threadMentionsSchema = z.array(threadMentionSchema).min(1).max(maxThreadMentions);

/** The most files that one item names. */
export const maxNewsFiles = 20;

/** A file that a thread made or changed, as it was when the coordinator was told. */
export const newsFileSchema = z.object({
  /** The id of the thread. It is also in `threads`. */
  thread: missionIdSchema,
  /** The session whose folder the file is in. */
  session: entityIdSchema,
  /** Relative to the folder of that session, as `media.read` and `files.read` take it. */
  path: gitPathSchema,
  /** `added` or `modified`: an open word. Read one you do not know as `modified`. */
  change: linkWordSchema,
  /** In bytes, when it was told. */
  size: safeCount(),
  /** A guess to show it by. Null when unknown. */
  mediaType: z.string().max(100).nullable(),
});
export type NewsFile = z.output<typeof newsFileSchema>;

/** Gathers what happened since the coordinator's last wake-up into one line of the chat. */
export const missionNewsSchema = z.object({
  /** How many sessions ended a turn, failed, waited or wrote. */
  reported: safeCount(),
  merged: safeCount(),
  decided: safeCount(),
  /** The threads that the news is about, in the order in which it names them first. */
  threads: threadMentionsSchema.optional(),
  /** The files that these threads made or changed since they were last told of. */
  files: z.array(newsFileSchema).min(1).max(maxNewsFiles).optional(),
  /** How many more there were. Absent for none. */
  moreFiles: safeCount().optional(),
});
export type MissionNews = z.output<typeof missionNewsSchema>;

export const maxQuoteLinks = 64;
export const quotePlaceSchema = z.object({ item: itemIdSchema, seq: safeCount() });
/** Start and exclusive end in UTF-16 units of the sent text, including the quote marks. */
export const quoteLinksSchema = z
  .array(quotePlaceSchema.extend({ start: safeCount(), end: safeCount() }))
  .max(maxQuoteLinks);
export type QuoteLink = z.output<typeof quoteLinksSchema>[number];

/** The most characters that a line about changed rules shows of what came in, and of what went out. */
export const maxRulesShownLength = 4000;
export const missionRulesChangeSchema = z.object({
  /** For `missions.undoRules`. */
  change: missionIdSchema,
  /** The whole lines that came in and that went out. Empty for nothing, and cut with `…`. */
  added: z.union([z.literal(""), boundedText(maxRulesShownLength)]),
  removed: z.union([z.literal(""), boundedText(maxRulesShownLength)]),
  undone: z.boolean(),
});
export type MissionRulesChange = z.output<typeof missionRulesChangeSchema>;

export const maxForwardedNoteLength = 20_000;
export const forwardedSchema = z.object({
  /** What the coordinator added. */
  note: z.string().min(1).max(maxForwardedNoteLength).optional(),
});
export type Forwarded = z.output<typeof forwardedSchema>;

export const namedThreadsSchema = z
  .array(
    z.object({
      id: missionIdSchema,
      /** As it stands in the text, without the "@". */
      name: boundedText(maxThreadNameLength),
    }),
  )
  .min(1)
  .max(maxNamedThreads);
export type NamedThreads = z.output<typeof namedThreadsSchema>;

export const startedSuggestionSchema = z.object({
  /** The person changed the task before it started. */
  changed: z.literal(true).optional(),
});
export type StartedSuggestion = z.output<typeof startedSuggestionSchema>;

export const itemContentSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("user"),
      quotes: quoteLinksSchema.optional(),
      turn: z.object({ model: z.string().nullable(), effort: z.string().nullable() }).optional(),
      /** Present when the message joined a running turn. Older histories omit it. */
      continuesTurn: z.literal(true).optional(),
      from: sessionAttributionSchema.optional(),
      automatic: z.enum(["limit-reset", "schedule", "job-ended", "watch"]).optional(),
      automaticId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/)
        .optional(),
      /** Present when the server wrote it to wake the coordinator of a mission. */
      news: missionNewsSchema.optional(),
      /** On a message that the coordinator passed on: `text` holds the person's words, to the letter. */
      forwarded: forwardedSchema.optional(),
      /** The threads of the project that the person's words name with "@", in the order they first come. */
      names: namedThreadsSchema.optional(),
      /** On the first message of a thread that began as a suggestion. */
      suggestion: startedSuggestionSchema.optional(),
      text: z.string(),
      /** Present only when the message has at least one. */
      attachments: messageAttachmentsSchema.optional(),
    })
    .refine(
      (item) =>
        item.automatic !== "watch" ||
        (!item.from &&
          !!item.automaticId &&
          /^[1-9][0-9]{0,9}$/.test(item.automaticId) &&
          Number(item.automaticId) <= 2 ** 31 - 1),
    ),
  z.object({
    kind: z.literal("agent"),
    /** The agent's display name. */
    author: z.string(),
    /** A model label, or null. */
    model: z.string().nullable(),
    text: z.string(),
    streaming: z.boolean(),
  }),
  z.object({ kind: z.literal("thinking"), text: z.string(), streaming: z.boolean() }),
  z.object({
    kind: z.literal("notice"),
    cacheCleanup: entityIdSchema.optional(),
    text: boundedText(maxNoticeLength),
    browserPage: z
      .string()
      .regex(/^[a-f0-9]{32}$/)
      .optional(),
    /** Present when a turn that the agent began by itself starts here, as at a user message. */
    startsTurn: z.literal(true).optional(),
    /** Present on the line about a change that the coordinator made to the rules of its mission. */
    rules: missionRulesChangeSchema.optional(),
  }),
  pageItemSchema,
  buildItemSchema,
  proofItemSchema,
  z.object({
    kind: z.literal("threads"),
    /**
     * What happened: `started`, `sent`, `suggested`, `moved` or `left`. An open word. For one you
     * do not know, show only the titles.
     */
    act: linkWordSchema,
    threads: threadMentionsSchema,
  }),
  sessionMoveItemSchema,
  z.object({
    kind: z.literal("agent-switch"),
    from: switchAgent,
    to: switchAgent,
    handover: boundedText(maxHandoverLength),
    leftOut: safeCount(),
  }),
  subagentSchema,
  z.object({
    kind: z.literal("tool"),
    tool: toolSchema,
    status: z.enum(toolStatuses),
    /**
     * How long it ran, in milliseconds, once it is no longer running. Or null. The time it waited
     * for an answer to an approval is left out.
     */
    duration: safeCount().nullable(),
    /**
     * How long it waited for answers to approvals so far, in milliseconds. Present only while it
     * runs, and once the first answer came.
     */
    waited: safeCount().optional(),
  }),
  z
    .object({
      kind: z.literal("turn-end"),
      outcome: z.enum(turnOutcomes),
      limit: z.object({ resetsAt: safeCount().nullable() }).optional(),
      /** Present only when the outcome is `failed`. */
      error: z.string().optional(),
      /**
       * The turn failed because no one is signed in to the agent, and `error` says so. `words` is
       * what the agent itself said, or null.
       */
      signedOut: z.object({ words: z.string().nullable() }).optional(),
      /** The turn failed because the agent does not run in a project that is not trusted. */
      untrusted: z.literal(true).optional(),
      /** Why the turn failed, in one plain sentence. Absent when the server cannot tell from `error`. */
      why: z.string().optional(),
      /**
       * What stopped the turn: `pause` when its mission was paused, and `restart` when the person
       * restarted the coordinator. Absent when the person stopped it. Read a word you do not know as
       * absent.
       */
      stoppedBy: linkWordSchema.optional(),
    })
    .refine((end) => end.stoppedBy === undefined || end.outcome === "stopped")
    .refine((end) => end.limit === undefined || end.outcome === "failed")
    .refine((end) => end.signedOut === undefined || end.outcome === "failed")
    .refine((end) => end.untrusted === undefined || end.outcome === "failed")
    .refine((end) => end.why === undefined || end.outcome === "failed")
    .refine((end) => (end.outcome === "failed") === (end.error !== undefined), {
      path: ["error"],
      message: "expected an error on a failed turn end, and only on one",
    }),
  requestItemSchema,
  z
    .object({
      kind: z.literal("compaction"),
      trigger: z.enum(compactionTriggers),
      status: z.enum(compactionStatuses),
      /** Null when the agent did not report it, as `tokensAfter`. */
      tokensBefore: safeCount().nullable(),
      tokensAfter: safeCount().nullable(),
      /** Present only when the status is `failed`. */
      error: boundedText(maxCompactionErrorLength).optional(),
    })
    .refine((item) => (item.status === "failed") === (item.error !== undefined), {
      path: ["error"],
      message: "expected an error on a failed compaction, and only on one",
    }),
]);

export type ItemContent = z.output<typeof itemContentSchema>;
export type ItemKind = ItemContent["kind"];

export const itemEnvelopeSchema = z.object({
  id: itemIdSchema,
  /** The session's sequence number when the item was added. It places the item. */
  seq: safeCount(),
  /** The session's sequence number when this version was written. */
  rev: safeCount(),
  /** When the item was added, in milliseconds since the epoch. */
  time: safeCount(),
});

export type ItemEnvelope = z.output<typeof itemEnvelopeSchema>;

export type KnownItem = ItemEnvelope & ItemContent;

/**
 * An item this version cannot show: its kind is unknown, or its fields do not match the schema of
 * its kind, such as a tool status added later. It is kept by its `id`, `seq`, `rev` and `time`.
 */
export type UnknownItem = ItemEnvelope & { kind: "unknown" };

export type TimelineItem = KnownItem | UnknownItem;

/**
 * An item as a client reads it. The envelope must be valid. When the content is not, because its
 * kind or a value is unknown, the item is read as an unknown item instead of failing the message
 * that carried it.
 */
export const timelineItemSchema = z
  .looseObject({ ...itemEnvelopeSchema.shape, kind: z.string() })
  .transform((raw): TimelineItem => {
    const envelope: ItemEnvelope = { id: raw.id, seq: raw.seq, rev: raw.rev, time: raw.time };
    const content = itemContentSchema.safeParse(raw);
    return content.success ? { ...envelope, ...content.data } : { ...envelope, kind: "unknown" };
  });

import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";

/**
 * A session's timeline: the normalised items every client can draw. The README describes the
 * rules; this file holds their schemas. Field names and string values are binding, because the
 * Kotlin parser reads the same bytes.
 */

/** The most bytes an item takes, encoded as JSON: 1 MiB. */
export const maxItemBytes = 1024 * 1024;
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

/** A run of lines of a file change. */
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

/** Text that may have lost its oldest part: `outputTruncated` says so. */
const output = { output: z.string().nullable(), outputTruncated: z.boolean() };

/** The tool kinds: what a tool call did, with the fields of each kind. */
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
    /** Where it searched, or null. */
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
    /** The tool's name as the agent gave it. */
    name: z.string(),
    summary: z.string().nullable(),
    input: z.string().nullable(),
    ...output,
  }),
]);

export type Tool = z.output<typeof toolSchema>;
export type ToolKind = Tool["kind"];

export const toolStatuses = ["running", "done", "failed", "cancelled"] as const;
export type ToolStatus = (typeof toolStatuses)[number];

export const turnOutcomes = ["stopped", "interrupted", "failed"] as const;
export type TurnOutcome = (typeof turnOutcomes)[number];

/**
 * The item kinds: an item's content, without `id`, `seq`, `rev` and `time`. A later version adds
 * a kind, or a value such as a tool status, by growth.
 */
export const itemContentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), text: z.string() }),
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
    kind: z.literal("tool"),
    tool: toolSchema,
    status: z.enum(toolStatuses),
    /** How long it ran, in milliseconds, once it is no longer running. Or null. */
    duration: safeCount().nullable(),
  }),
  z
    .object({
      kind: z.literal("turn-end"),
      outcome: z.enum(turnOutcomes),
      /** Present only when the outcome is `failed`. */
      error: z.string().optional(),
    })
    .refine((end) => (end.outcome === "failed") === (end.error !== undefined), {
      path: ["error"],
      message: "expected an error on a failed turn end, and only on one",
    }),
]);

export type ItemContent = z.output<typeof itemContentSchema>;
export type ItemKind = ItemContent["kind"];

/** The fields every item has, whatever its kind. */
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

/** An item of a kind this version knows, whose fields match the schema of its kind. */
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

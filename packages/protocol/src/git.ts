import { isBranchName } from "./branch-name.ts";
import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { gitPathSchema, isGitPath, maxPathLength, realPathSchema } from "./paths.ts";
import { fileChangeSchema } from "./timeline.ts";

export { gitPathSchema, isGitPath };

export const maxGitStatusEntries = 1000;
/** Measured on the entries encoded as JSON. */
export const maxGitStatusEntriesBytes = 8 * 1024 * 1024;
/** Counted across all hunks of a diff. */
export const maxGitDiffLines = 20_000;
/** In characters. */
export const maxGitDiffLineLength = 10_000;

export const gitTargetSchema = z.union([
  z.object({ project: entityIdSchema, session: z.never().optional() }),
  z.object({ session: entityIdSchema, project: z.never().optional() }),
]);

export type GitTarget = z.output<typeof gitTargetSchema>;

function longerThan(text: string, max: number): boolean {
  let count = 0;
  for (const _ of text) {
    if (++count > max) return true;
  }
  return false;
}

export const gitOperations = ["merge", "rebase", "cherry-pick", "revert", "bisect"] as const;
export const gitStagedChanges = [
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "type-changed",
] as const;
export const gitUnstagedChanges = ["modified", "deleted", "type-changed"] as const;
export const gitConflicts = [
  "both-modified",
  "both-added",
  "both-deleted",
  "added-by-us",
  "added-by-them",
  "deleted-by-us",
  "deleted-by-them",
] as const;

export const gitStatusEntrySchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("changed"),
      path: gitPathSchema,
      staged: z.enum(gitStagedChanges).nullable(),
      unstaged: z.enum(gitUnstagedChanges).nullable(),
      /** Present only when `staged` is `renamed` or `copied`. */
      oldPath: gitPathSchema.optional(),
      submodule: z.boolean(),
    })
    .refine(
      (entry) =>
        (entry.staged === "renamed" || entry.staged === "copied") === (entry.oldPath !== undefined),
      { path: ["oldPath"], message: "expected oldPath on a staged rename or copy, and only there" },
    ),
  z.object({
    kind: z.literal("untracked"),
    path: gitPathSchema,
    submodule: z.boolean(),
    /** The file likely holds a secret. Staging `all` leaves it out, staging its path does not. */
    leftOut: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal("conflicted"),
    path: gitPathSchema,
    conflict: z.enum(gitConflicts),
    submodule: z.boolean(),
  }),
]);

export type GitStatusEntry = z.output<typeof gitStatusEntrySchema>;

export const gitCommitIdSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "expected a commit id");

export const gitUpstreamSchema = z
  .object({
    name: boundedText(maxPathLength),
    gone: z.boolean(),
    /** Null when `gone` is true. */
    ahead: safeCount().nullable(),
    behind: safeCount().nullable(),
  })
  .refine((upstream) => upstream.gone === (upstream.ahead === null), {
    path: ["ahead"],
    message: "expected ahead and behind to be null when gone, and only then",
  })
  .refine((upstream) => upstream.gone === (upstream.behind === null), {
    path: ["behind"],
    message: "expected ahead and behind to be null when gone, and only then",
  });

const reviewedIndex = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .optional();

export const gitRepositorySchema = z.object({
  index: reviewedIndex,
  root: realPathSchema,
  noRemote: z.boolean().optional(),
  /** Null when the HEAD is detached. */
  branch: boundedText(maxPathLength).nullable(),
  /** Null on a branch with no commit yet. */
  head: gitCommitIdSchema.nullable(),
  upstream: gitUpstreamSchema.nullable(),
  /** Commits missing from a known push destination different from the upstream. */
  pushAhead: safeCount().optional(),
  pushBehind: safeCount().optional(),
  operation: z.enum(gitOperations).nullable(),
  /** Conflicted first, then changed with something staged, then other changed, then untracked. */
  entries: z.array(gitStatusEntrySchema).max(maxGitStatusEntries),
  /** How many files of each kind the whole status holds, listed or not. */
  counts: z.object({
    conflicted: safeCount(),
    staged: safeCount(),
    unstaged: safeCount(),
    untracked: safeCount(),
  }),
  /** False when Git's output passed its limit, so that `counts` are lower bounds. */
  complete: z.boolean(),
  truncated: z.boolean(),
  /** Files counted in `counts` and never listed, because their names are not valid UTF-8. */
  unlisted: safeCount(),
});

export type GitRepository = z.output<typeof gitRepositorySchema>;

const statusCursor = z.object({ group: z.int().min(0).max(3), path: gitPathSchema });
export const gitStatusParamsSchema = z.object({
  target: gitTargetSchema,
  after: statusCursor.optional(),
});

export const gitStatusResultSchema = z.object({
  next: statusCursor.optional(),
  gitDirectory: z.literal(true).optional(),
  folder: realPathSchema,
  /** Null when the folder is not inside a Git working tree. */
  repository: gitRepositorySchema.nullable(),
});

/** `base` compares the working folder with where its branch left the default branch. */
export const gitDiffSides = ["staged", "unstaged", "base", "commit"] as const;

const comparisonName = boundedText(maxPathLength).refine(isBranchName);
export const gitComparisonSchema = z.union([
  z.literal("auto"),
  z.object({ name: comparisonName, remote: comparisonName.nullable() }),
]);
export type GitComparison = z.output<typeof gitComparisonSchema>;

export const maxGitDiffMore = 31;

const gitDiffFileSchema = z.object({
  path: gitPathSchema,
  /** For a rename or staged copy: the path it came from. */
  oldPath: gitPathSchema.optional(),
});

export const gitDiffParamsSchema = z
  .object({
    target: gitTargetSchema,
    path: gitPathSchema,
    /** For a rename or staged copy: the path it came from. */
    oldPath: gitPathSchema.optional(),
    side: z.enum(gitDiffSides),
    comparison: gitComparisonSchema.optional(),
    commit: gitCommitIdSchema.optional(),
    /** Leaves out changes that only add or remove whitespace. */
    ignoreWhitespace: z.boolean().optional(),
    /**
     * More files to diff the same way in the same request. The answer's `more` holds them in
     * this order, and may stop early when the answer grows large; ask again for the rest.
     */
    more: z.array(gitDiffFileSchema).max(maxGitDiffMore).optional(),
  })
  .refine((p) => p.comparison === undefined || p.side === "base")
  .refine((p) => (p.side === "commit") === (p.commit !== undefined))
  .refine(
    (params) =>
      params.side !== "unstaged" ||
      (params.oldPath === undefined &&
        (params.more ?? []).every((file) => file.oldPath === undefined)),
    { path: ["oldPath"], message: "unexpected oldPath on the unstaged side" },
  );

export const maxGitBaseFiles = 500;

const turnSequence = z.int().positive();
export const gitTurnChangesParamsSchema = z.strictObject({
  session: entityIdSchema,
  turn: turnSequence.optional(),
});
export const gitTurnDiffParamsSchema = z.strictObject({
  session: entityIdSchema,
  turn: turnSequence,
  path: gitPathSchema,
});
export const gitTurnChangesResultSchema = z.object({
  turns: z.array(z.object({ turn: turnSequence, number: turnSequence, at: safeCount() })),
  selected: turnSequence.nullable(),
  state: z.enum(["ready", "pending", "unavailable"]),
  files: z
    .array(
      z.object({
        path: gitPathSchema,
        change: z.enum(["added", "modified", "deleted"]),
        uncertain: z.boolean(),
      }),
    )
    .max(maxGitBaseFiles),
  more: z.boolean(),
  incomplete: z.boolean().optional(),
});
export type GitTurnChanges = z.infer<typeof gitTurnChangesResultSchema>;

export const maxGitCommits = 50;
export const gitCommitsParamsSchema = z.object({
  target: gitTargetSchema,
  offset: safeCount(),
  comparison: gitComparisonSchema.optional(),
  lookup: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .optional(),
});
export const gitCommitsResultSchema = z.object({
  base: boundedText(maxPathLength).nullable(),
  scope: z.enum(["branch", "history"]).optional(),
  commits: z
    .array(z.object({ id: gitCommitIdSchema, subject: z.string().max(1024), at: safeCount() }))
    .max(maxGitCommits),
  more: z.boolean(),
});

export const gitBaseFilesParamsSchema = z
  .object({
    target: gitTargetSchema,
    commit: gitCommitIdSchema.optional(),
    comparison: gitComparisonSchema.optional(),
    details: z.literal(true).optional(),
  })
  .refine((p) => (p.commit ? p.comparison === undefined : p.details === undefined));

export const maxGitDetailsBytes = 1024 * 1024;

export const gitBaseFilesResultSchema = z.object({
  details: z
    .object({
      message: z.string().max(maxGitDetailsBytes),
      author: z.string().max(maxGitDetailsBytes),
      authoredAt: safeCount(),
    })
    .optional(),
  /** The branch compared with, such as `origin/main`. Null when the repository names no default branch. */
  base: boundedText(maxPathLength).nullable(),
  /** The files that differ from where the branch left `base`, uncommitted edits and files not yet added included, by path. */
  files: z
    .array(
      z
        .object({
          path: gitPathSchema,
          change: z.enum(["added", "modified", "deleted", "renamed"]),
          oldPath: gitPathSchema.optional(),
        })
        .refine((f) => (f.change === "renamed") === (f.oldPath !== undefined)),
    )
    .max(maxGitBaseFiles),
  /** True when more files differ than are listed. */
  more: z.boolean(),
});

export const maxGitWhitespaceOnly = 2000;

export const gitWhitespaceOnlyParamsSchema = z
  .object({
    target: gitTargetSchema,
    side: z.enum(gitDiffSides),
    comparison: gitComparisonSchema.optional(),
    commit: gitCommitIdSchema.optional(),
  })
  .refine((p) => p.comparison === undefined || p.side === "base")
  .refine((params) => (params.side === "commit") === (params.commit !== undefined), {
    path: ["commit"],
    message: "expected a commit with side commit, and only there",
  });

export const gitWhitespaceOnlyResultSchema = z.object({
  /** The files that a diff without whitespace shows no line of, from the top-level folder, sorted. */
  paths: z.array(gitPathSchema).max(maxGitWhitespaceOnly),
  /** True when there may be others that are not in the list. */
  more: z.boolean(),
});

export const gitDiffHiddenReasons = ["binary", "too-large", "not-utf8"] as const;

const gitDiffFileResultSchema = z
  .object({
    diff: fileChangeSchema,
    mode: z
      .object({ before: z.string().regex(/^[0-7]{6}$/), after: z.string().regex(/^[0-7]{6}$/) })
      .optional(),
    shown: z.union([z.literal(true), z.enum(gitDiffHiddenReasons)]),
    /** Null for a binary file, and for an untracked file too large to give to Git. */
    added: safeCount().nullable(),
    removed: safeCount().nullable(),
  })
  .superRefine((result, context) => {
    const { diff } = result;
    if (diff.binary !== (result.shown !== true)) {
      context.addIssue({
        code: "custom",
        path: ["diff", "binary"],
        message: "expected binary exactly when the lines are not shown",
      });
    }
    if (result.shown === true && (result.added === null || result.removed === null)) {
      context.addIssue({
        code: "custom",
        path: ["added"],
        message: "expected line counts when the lines are shown",
      });
    }
    if (result.shown === "binary" && (result.added !== null || result.removed !== null)) {
      context.addIssue({
        code: "custom",
        path: ["added"],
        message: "expected no line counts for a binary file",
      });
    }
    const paths = diff.oldPath === undefined ? [diff.path] : [diff.path, diff.oldPath];
    if (!paths.every((path) => gitPathSchema.safeParse(path).success)) {
      context.addIssue({
        code: "custom",
        path: ["diff", "path"],
        message: "expected relative paths inside the repository",
      });
    }
    let lines = 0;
    for (const hunk of diff.hunks ?? []) {
      lines += hunk.lines.length;
      if (hunk.lines.some((line) => longerThan(line.text, maxGitDiffLineLength))) {
        context.addIssue({
          code: "custom",
          path: ["diff", "hunks"],
          message: `expected lines of at most ${maxGitDiffLineLength} characters`,
        });
        return;
      }
    }
    if (lines > maxGitDiffLines) {
      context.addIssue({
        code: "custom",
        path: ["diff", "hunks"],
        message: `expected at most ${maxGitDiffLines} lines`,
      });
    }
  });

export const gitDiffResultSchema = z.intersection(
  gitDiffFileResultSchema,
  z.object({
    /** The answers for the request's `more` files, in order: a diff, or why that file has none. */
    more: z
      .array(
        z.union([
          gitDiffFileResultSchema,
          z.object({ error: z.object({ code: boundedText(100), message: boundedText(2000) }) }),
        ]),
      )
      .max(maxGitDiffMore)
      .optional(),
  }),
);

export type GitDiffResult = z.output<typeof gitDiffResultSchema>;
export type GitBaseFilesResult = z.output<typeof gitBaseFilesResultSchema>;

export const maxGitWritePaths = 1000;
/** In characters, once trimmed at both ends. */
export const maxGitCommitMessageLength = 20_000;
/** In characters. */
export const maxGitNameLength = 200;

const distinctPaths = z
  .array(gitPathSchema)
  .min(1)
  .max(maxGitWritePaths)
  .refine((paths) => new Set(paths).size === paths.length, "expected no path twice");

export const gitDestinationSchema = z.object({
  forge: z.literal("github"),
  owner: boundedText(39),
  name: boundedText(100),
});
export const gitCheckoutSchema = z.object({
  index: reviewedIndex,
  repository: gitDestinationSchema.optional(),
  root: realPathSchema,
  branch: boundedText(maxPathLength),
  head: gitCommitIdSchema.nullable(),
});

const stageCheckout = gitCheckoutSchema.extend({
  branch: gitCheckoutSchema.shape.branch.nullable(),
});

export const gitPathsParamsSchema = z.union([
  z.object({
    expected: stageCheckout.optional(),
    target: gitTargetSchema,
    paths: distinctPaths,
    all: z.never().optional(),
  }),
  z.object({
    expected: stageCheckout.optional(),
    target: gitTargetSchema,
    all: z.literal(true),
    paths: z.never().optional(),
  }),
]);

/** The status after the write, or null when it could not be read in time after a write that succeeded. */
const statusAfterWrite = gitStatusResultSchema.nullable();

export const gitWriteResultSchema = z.object({ status: statusAfterWrite });

export const gitCommitParamsSchema = z.object({
  checkout: stageCheckout.omit({ repository: true }).optional(),
  target: gitTargetSchema,
  all: z.literal(true).optional(),
  /** Trimmed at both ends before it is checked. */
  message: z
    .string()
    .transform((message) => message.trim())
    .pipe(
      z
        .string()
        .refine((message) => message !== "", "Write a commit message first.")
        .refine(
          (message) => !longerThan(message, maxGitCommitMessageLength),
          `expected at most ${maxGitCommitMessageLength} characters`,
        ),
    ),
});

export const gitCommitResultSchema = z.object({
  commit: gitCommitIdSchema,
  status: statusAfterWrite,
});

export const gitWriteMessageParamsSchema = z.object({
  session: entityIdSchema,
  /** Describes only what is staged. Without it, every change in the folder. */
  staged: z.boolean(),
  /** Describes only these files, staged or not. A rename needs both of its paths. */
  paths: distinctPaths.optional(),
});

/** In characters. */
export const maxGitWrittenMessageLength = 200;
export const maxGitWrittenBodyLength = 4000;

export const gitWriteMessageResultSchema = z.object({
  /** One line, empty when there is nothing to describe. */
  message: z
    .string()
    .refine(
      (message) => !longerThan(message, maxGitWrittenMessageLength) && !/[\r\n]/.test(message),
      `expected one line of at most ${maxGitWrittenMessageLength} characters`,
    ),
  /** What stands below the message, an empty line apart. Absent when there is nothing. */
  body: z
    .string()
    .min(1)
    .refine(
      (body) => !longerThan(body, maxGitWrittenBodyLength) && !/(?![\n\t])\p{Cc}/u.test(body),
      `expected at most ${maxGitWrittenBodyLength} characters without control characters except line feeds and tabs`,
    )
    .optional(),
  /** False when no model wrote it, and it is the title of the session. */
  generated: z.boolean(),
});

const branchChoice = z.object({
  name: boundedText(maxPathLength),
  remote: boundedText(maxPathLength).nullable(),
});

export const gitBranchesResultSchema = z.object({
  branches: z.array(branchChoice.extend({ inUse: z.boolean() })),
});

export const gitSwitchBranchParamsSchema = branchChoice.extend({ target: gitTargetSchema });

export const gitCreateBranchParamsSchema = gitSwitchBranchParamsSchema.omit({ remote: true });

export const gitStartBranchParamsSchema = z.object({
  target: gitTargetSchema,
  /** What the branch is for. The server makes the name from it. */
  hint: boundedText(maxGitCommitMessageLength),
});

export const gitStartBranchResultSchema = z.object({
  branch: boundedText(maxPathLength),
  status: statusAfterWrite,
});

export const gitStopParamsSchema = z.object({ run: z.uuid() });
export const gitTargetParamsSchema = gitStopParamsSchema
  .partial()
  .extend({ target: gitTargetSchema });

export const gitBranchesParamsSchema = gitTargetParamsSchema.extend({
  forComparison: z.literal(true).optional(),
});

export const gitPullResultSchema = z.object({
  /** True when the HEAD moved. */
  updated: z.boolean(),
  status: statusAfterWrite,
});

const pushCheckout = gitCheckoutSchema
  .omit({ repository: true, index: true })
  .extend({ head: gitCommitIdSchema });

export const gitPushParamsSchema = gitTargetParamsSchema.extend({
  expected: pushCheckout.optional(),
  checkout: pushCheckout.optional(),
});

export const gitPushResultSchema = z.object({
  remote: boundedText(maxGitNameLength),
  branch: boundedText(maxGitNameLength),
  status: statusAfterWrite,
});

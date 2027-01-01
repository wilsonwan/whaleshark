import { isBranchName } from "./branch-name.ts";
export { isRefName, isBranchName } from "./branch-name.ts";
import { z } from "zod";
import { folderCommandSchema } from "./folder-commands.ts";
import { terminalIdSchema } from "./terminals.ts";
import { entityIdSchema, worktreeBranchSchema, worktreeStateSchema } from "./directory.ts";
import { gitCommitIdSchema, gitOperations } from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { gitPathSchema, localPathSchema, maxPathLength, realPathSchema } from "./paths.ts";

export const maxBaseNameBytes = 255;
export const maxLocalBases = 200;
export const maxRemoteBases = 500;
export const maxCopyIgnoredEntries = 30;
export const maxCopyIgnoredEntryBytes = 200;
export const maxBranchNameBytes = 200;
export const maxBranchHintCharacters = 500;
export const maxBranchPrefixBytes = 50;
export const defaultBranchPrefix = "whaleshark/";
export const maxBranchInstructionsBytes = 480;
export const defaultCopyIgnored: readonly string[] = [".env", ".env.*"];

const encoder = new TextEncoder();

export function byteLength(text: string): number {
  return encoder.encode(text).length;
}

const controlCharacter = /\p{Cc}/u;

function bytesBetween(min: number, max: number) {
  return z.string().refine((text) => {
    const bytes = byteLength(text);
    return bytes >= min && bytes <= max;
  }, `expected ${min} to ${max} bytes`);
}

/** Whether every branch name formed as the prefix followed by a slug is valid. */
export function isBranchPrefix(prefix: string): boolean {
  return byteLength(prefix) <= maxBranchPrefixBytes && isBranchName(`${prefix}session`);
}

export const refPartSchema = bytesBetween(1, maxBaseNameBytes).refine(
  isBranchName,
  "expected a valid Git branch name",
);

const baseNameSchema = bytesBetween(1, maxBaseNameBytes).refine(
  (name) => !controlCharacter.test(name),
  "expected no control character",
);

/**
 * What a new worktree's branch starts from. A `remote` base is fetched first unless `fetch` is
 * false, and is then the remote-tracking branch as last fetched.
 */
export const worktreeBaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current") }),
  z.object({ kind: z.literal("local"), branch: refPartSchema }),
  z.object({
    kind: z.literal("remote"),
    remote: refPartSchema,
    branch: refPartSchema,
    fetch: z.boolean().optional(),
  }),
]);

export type WorktreeBase = z.output<typeof worktreeBaseSchema>;

const baseReadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current") }),
  z.object({ kind: z.literal("local"), branch: baseNameSchema }),
  z.object({
    kind: z.literal("remote"),
    remote: baseNameSchema,
    branch: baseNameSchema,
    fetch: z.boolean().optional(),
  }),
]);

export function isCopyIgnoredEntry(entry: string): boolean {
  if (controlCharacter.test(entry)) return false;
  return entry
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !part.includes("**") &&
        part.toLowerCase() !== ".git",
    );
}

/**
 * A path relative to the project's folder, with `/` between parts. A part may hold `*` and `?`,
 * which match within that part.
 */
export const copyIgnoredEntrySchema = bytesBetween(1, maxCopyIgnoredEntryBytes).refine(
  isCopyIgnoredEntry,
  "expected a relative path with no empty part, no . or .. part, no ** and no .git part",
);

export const copyIgnoredSchema = z.array(copyIgnoredEntrySchema).max(maxCopyIgnoredEntries);

export const projectWorktreeSettingsSchema = z.object({
  copyIgnored: copyIgnoredSchema,
  worktreeByDefault: z.boolean(),
  worktreeByDefaultSource: z.enum(["personal", "repository", "default"]).optional(),
  /** Null for the default rule. */
  defaultBase: baseReadSchema.nullable(),
});

export type ProjectWorktreeSettings = z.output<typeof projectWorktreeSettingsSchema>;

export const worktreesBasesParamsSchema = z.object({ project: entityIdSchema });

export const shortCommitIdSchema = z.string().regex(/^[0-9a-f]{4,64}$/, "expected a commit id");

export const worktreesBasesResultSchema = z.object({
  insideRepository: z.literal(true).optional(),
  current: z.object({
    /** Null when the HEAD is detached. */
    branch: baseNameSchema.nullable(),
    /** Null when the repository has no commit yet. */
    commit: shortCommitIdSchema.nullable(),
  }),
  /** Newest commit first. */
  local: z.array(z.object({ branch: baseNameSchema })).max(maxLocalBases),
  /** Remote-tracking branches, newest commit first, without the remotes' `HEAD` entries. */
  remote: z.array(z.object({ remote: baseNameSchema, branch: baseNameSchema })).max(maxRemoteBases),
  default: baseReadSchema,
  /** Whether either list was cut or left a name out. */
  truncated: z.boolean(),
  /** Names left out: longer than 255 bytes, holding a control character, or not UTF-8. */
  omitted: safeCount(),
  defaults: projectWorktreeSettingsSchema,
});

export const projectsSetWorktreeSettingsParamsSchema = z
  .object({
    project: entityIdSchema,
    copyIgnored: copyIgnoredSchema.optional(),
    worktreeByDefault: z.boolean().nullable().optional(),
    defaultBase: worktreeBaseSchema.nullable().optional(),
  })
  .refine(
    (params) =>
      params.copyIgnored !== undefined ||
      params.worktreeByDefault !== undefined ||
      params.defaultBase !== undefined,
    "expected at least one setting",
  );

export const projectsSetWorktreeSettingsResultSchema = z.object({});

const settingFolder = bytesBetween(1, maxPathLength).refine(
  (path) => !controlCharacter.test(path),
  "expected no control character",
);

export const worktreeFolderSchema = localPathSchema(settingFolder);
export const projectsFolderSchema = localPathSchema(settingFolder, "child");

export const branchPrefixSchema = z
  .string()
  .refine(isBranchPrefix, "expected at most 50 bytes that form a valid branch name with a slug");

export const branchInstructionsSchema = bytesBetween(0, maxBranchInstructionsBytes).refine(
  (text) => !controlCharacter.test(text.replace(/[\n\t]/g, "")),
  "expected no control character except line feeds and tabs",
);

export function codePointsUpTo(max: number) {
  return z.string().refine((text) => {
    let count = 0;
    for (const _ of text) {
      if (++count > max) return false;
    }
    return true;
  }, `expected at most ${max} characters`);
}

export const worktreesPrepareParamsSchema = z.strictObject({
  project: entityIdSchema,
  base: worktreeBaseSchema,
  preparation: z.uuid(),
});
export const worktreesReleaseParamsSchema = z.strictObject({ preparation: z.uuid() });
export const worktreesPrepareResultSchema = z.object({ accepted: z.boolean() });

/**
 * A `branch` is used as it is, and checked as Git checks a new branch's name; without one, the
 * name is formed from `hint`, or is `session`.
 */
export const sessionWorktreeStartSchema = z.object({
  preparation: z.uuid().optional(),
  base: worktreeBaseSchema,
  branch: codePointsUpTo(maxBranchHintCharacters).optional(),
  /** Ignored when `branch` is given. */
  hint: codePointsUpTo(maxBranchHintCharacters).optional(),
});

export const moveToWorktreeParamsSchema = z.object({
  session: entityIdSchema,
  branch: bytesBetween(1, maxBranchNameBytes).optional(),
  hint: codePointsUpTo(maxBranchHintCharacters).optional(),
});

export const maxListedSkips = 20;

/** What was copied of the project's listed ignored files into a new worktree. */
export const copyResultSchema = z.object({
  files: safeCount(),
  bytes: safeCount(),
  /**
   * At most 20, relative to the session's folder. `reason` is an open set: `link`, `outside`,
   * `exists`, `not_ignored` or `unreadable` in this version.
   */
  skipped: z
    .array(z.object({ path: z.string().max(maxPathLength), reason: boundedText(64) }))
    .max(maxListedSkips),
  skippedCount: safeCount(),
  /** The limit that stopped the copy, or null. An open set: `files`, `bytes` or `time` in this version. */
  limit: boundedText(64).nullable(),
});

export const maxCheckPaths = 20;
export const maxUnpushedCounted = 1000;
export const maxUnpushedListed = 10;

export const listedPathsSchema = z.object({
  count: safeCount(),
  /** At most 20, relative to the worktree's top folder. */
  paths: z.array(z.string().max(maxPathLength)).max(maxCheckPaths),
});

export const worktreeFingerprintSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "expected a fingerprint from worktrees.check");

export const worktreeCheckSchema = z.object({
  /** Whether the folder exists and is still a linked worktree of its repository. */
  present: z.boolean(),
  changed: listedPathsSchema,
  untracked: listedPathsSchema,
  /** The listed ignored files that differ from the project's copies. */
  ignoredChanged: listedPathsSchema,
  /** The commits on no remote-tracking branch and no other local branch. */
  unpushed: z.object({
    count: z.int().min(0).max(maxUnpushedCounted),
    /** Whether there are more than 1,000. */
    more: z.boolean(),
    /** The newest 10. */
    commits: z
      .array(z.object({ id: shortCommitIdSchema, subject: codePointsUpTo(200) }))
      .max(maxUnpushedListed),
  }),
  operation: z.enum(gitOperations).nullable(),
  /** Git keeps the worktree locked: removal is then refused. */
  locked: z.object({ reason: codePointsUpTo(200) }).nullable(),
  /** Whether a submodule is checked out in the worktree: removal is then refused. */
  submodules: z.boolean(),
  branch: z.object({
    name: worktreeBranchSchema,
    /** Null when the branch no longer exists. */
    tip: gitCommitIdSchema.nullable(),
    /**
     * Whether a removal deletes it: when it exists, nothing is unpushed, and no other session or
     * worktree uses it.
     */
    delete: z.boolean(),
  }),
  head: gitCommitIdSchema.nullable(),
  /** The same for two checks that see the same state. */
  fingerprint: worktreeFingerprintSchema,
});

export const sessionsWorktreeParamsSchema = z.object({ session: entityIdSchema });

export const sessionsWorktreeResultSchema = z.object({
  /** The worktree's top folder. */
  folder: realPathSchema,
  /** The folder the session works in: the worktree's folder plus the project's path in its repository. */
  sessionFolder: realPathSchema,
  branch: worktreeBranchSchema,
  base: z.object({
    /** As `sessions.start` was given it. */
    given: baseReadSchema,
    commit: gitCommitIdSchema,
  }),
  state: worktreeStateSchema,
  /** In milliseconds since the epoch. */
  created: safeCount(),
});

const setupState = z.enum(["running", "succeeded", "failed", "cancelled", "skipped"]);

export const worktreeSetupStopped =
  "Setup was stopped. A service the command deliberately moved to the background may still be running.";

export const worktreeSetupSchema = z.object({
  cacheCleanup: entityIdSchema.optional(),
  /** With `cacheCleanup`: Retry on the first setup started this attempt, so it is shown there. */
  fromStart: z.boolean().optional(),
  attempt: entityIdSchema,
  command: folderCommandSchema,
  waitForSetup: z.boolean().optional(),
  state: setupState,
  /** Server times in milliseconds since the epoch. */
  started: safeCount(),
  ended: safeCount().optional(),
  terminal: terminalIdSchema.optional(),
  exitCode: z.int().optional(),
  reason: boundedText(1024).optional(),
  steps: z
    .array(
      z.object({
        kind: z.enum(["fetch", "checkout", "copy", "submodules", "setup", "agent"]),
        state: z.enum([...setupState.options, "pending"]),
        elapsedMs: safeCount().optional(),
        reason: boundedText(1024).optional(),
      }),
    )
    .max(6),
});
export type WorktreeSetup = z.output<typeof worktreeSetupSchema>;
export type WorktreeSetupStep = WorktreeSetup["steps"][number];

export const worktreeSetupActionSchema = sessionsWorktreeParamsSchema.extend({
  attempt: entityIdSchema,
});
export const sessionsWorktreeSetupResultSchema = z.object({
  pendingCleanup: entityIdSchema.optional(),
  setup: worktreeSetupSchema.nullable(),
});

export const worktreesCheckParamsSchema = z.object({ session: entityIdSchema });

export const worktreesCheckResultSchema = worktreeCheckSchema;

export const worktreesRemoveParamsSchema = z.object({
  session: entityIdSchema,
  /** From a `worktrees.check` of the same session within the last 10 minutes. */
  fingerprint: worktreeFingerprintSchema,
  /** Deletes the branch even when it holds unpushed commits. False when absent. */
  deleteUnpushedBranch: z.boolean().optional(),
});

/** When the worktree changed since the fingerprint's check, nothing is removed and `check` is a newer one. */
export const worktreesRemoveResultSchema = z.discriminatedUnion("removed", [
  z.object({
    removed: z.literal(true),
    /** True when files are still at the worktree's path; they were not the server's to remove. */
    folderLeft: z.boolean().optional(),
  }),
  z.object({ removed: z.literal(false), check: worktreeCheckSchema }),
]);

const cleanupItem = z.object({
  session: entityIdSchema,
  folder: realPathSchema,
  branch: worktreeBranchSchema,
  present: z.boolean(),
  branchKept: z.boolean(),
  unpushed: worktreeCheckSchema.shape.unpushed.optional(),
});

const proposed = z
  .discriminatedUnion("why", [
    cleanupItem.extend({
      why: z.literal("merged"),
      evidence: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("git"), ref: bytesBetween(1, 524) }),
        z.object({ kind: z.literal("pullRequest"), number: z.int().positive() }),
      ]),
    }),
    cleanupItem.extend({ why: z.literal("idle"), evidence: z.object({ lastUsed: safeCount() }) }),
  ])
  .refine((item) => item.branchKept === (item.unpushed !== undefined));

export const setupAfterCleanupSchema = sessionsWorktreeParamsSchema.extend({
  cacheCleanup: entityIdSchema,
});

const cachePaths = z
  .array(gitPathSchema.refine((path) => !/[\\:\p{Cc}]/u.test(path)))
  .min(1)
  .max(100);
const cacheSize = z.object({ paths: cachePaths, bytes: safeCount() });

export const worktreesCleanupPlanResultSchema = z
  .object({
    plan: entityIdSchema,
    proposed: z.array(proposed).max(100),
    skipped: z
      .array(
        z
          .object({
            session: entityIdSchema,
            branch: worktreeBranchSchema,
            reason: z.enum([
              "working",
              "starting",
              "recent",
              "terminal",
              "changes",
              "operation",
              "locked",
              "submodules",
              "not_on_branch",
              "nested_repository",
              "check_failed",
              "not_checked",
            ]),
            message: boundedText(200),
            caches: cacheSize.optional(),
          })
          .refine((row) => !row.caches || row.reason === "changes"),
      )
      .max(500),
    skippedCount: safeCount(),
    forge: z.enum(["ok", "unreachable", "none"]),
    forgeMessage: boundedText(500).optional(),
    idleDays: z.int().min(1).max(365),
  })
  .refine((plan) => (plan.forge === "unreachable") === (plan.forgeMessage !== undefined));

const distinct = (ids: string[]) => new Set(ids).size === ids.length;

export const worktreesCleanUpParamsSchema = z
  .object({
    plan: entityIdSchema,
    remove: z.array(entityIdSchema).min(1).max(100).refine(distinct),
    deleteBranches: z.array(entityIdSchema).max(100).refine(distinct),
  })
  .refine(({ remove, deleteBranches }) => deleteBranches.every((id) => remove.includes(id)));

const cleanupResult = z.object({ session: entityIdSchema });
export const worktreesCleanUpResultSchema = z.object({
  results: z
    .array(
      z.discriminatedUnion("outcome", [
        cleanupResult.extend({
          outcome: z.literal("removed"),
          branchDeleted: z.boolean(),
          folderLeft: z.boolean(),
        }),
        cleanupResult.extend({ outcome: z.literal("changed") }),
        cleanupResult.extend({ outcome: z.literal("not_started") }),
        cleanupResult.extend({
          outcome: z.literal("refused"),
          code: boundedText(64),
          message: boundedText(500),
        }),
      ]),
    )
    .min(1)
    .max(100),
});

export const worktreesCleanCachesParamsSchema = z.strictObject({
  plan: entityIdSchema,
  sessions: z.array(entityIdSchema).min(1).max(100).refine(distinct),
});

export const worktreesCleanCachesResultSchema = z.object({
  results: z
    .array(
      z.discriminatedUnion("outcome", [
        cleanupResult.extend({
          outcome: z.literal("cleaned"),
          ...cacheSize.shape,
          message: boundedText(500).optional(),
        }),
        cleanupResult.extend({ outcome: z.literal("changed") }),
        cleanupResult.extend({ outcome: z.literal("not_started") }),
        cleanupResult.extend({ outcome: z.literal("refused"), message: boundedText(500) }),
      ]),
    )
    .min(1)
    .max(100),
});

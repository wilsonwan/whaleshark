import { forgeJobIdSchema, forgeRunIdSchema } from "./forge-ids.ts";
import { z } from "zod";
import { entityIdSchema, pullRequestSummarySchema, watchSummarySchema } from "./directory.ts";
import {
  gitCheckoutSchema,
  gitDestinationSchema as repository,
  gitWriteMessageParamsSchema,
  gitCommitIdSchema,
  gitCommitParamsSchema,
  gitPushResultSchema,
  gitRepositorySchema,
} from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { codePointsUpTo, byteLength, isBranchName, maxBaseNameBytes } from "./worktrees.ts";

const ref = z.string().refine((name) => byteLength(name) <= maxBaseNameBytes);
export const pullRequestBranchSchema = ref.refine(isBranchName, "expected a valid branch name");
const address = boundedText(2000).nullable();
export const forgeResultSchema = z.enum([
  "passed",
  "failed",
  "cancelled",
  "skipped",
  "timed-out",
  "needs-action",
  "neutral",
]);
const check = z
  .object({
    name: codePointsUpTo(200),
    state: z.enum(["passed", "failed", "pending", "skipped"]),
    url: address,
    run: forgeRunIdSchema.optional(),
    job: forgeJobIdSchema.optional(),
    approvalRun: forgeRunIdSchema.optional(),
    result: forgeResultSchema.nullable().optional(),
    startedAt: safeCount().nullable().optional(),
    completedAt: safeCount().nullable().optional(),
  })
  .refine(({ run, job }) => (run === undefined) === (job === undefined));
const { number, state, checks } = pullRequestSummarySchema.shape;
export const pullRequestSchema = z.object({
  number,
  state,
  url: address,
  title: codePointsUpTo(300),
  head: ref,
  base: ref,
  headCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
  checks: z.object({
    summary: checks,
    held: safeCount().optional(),
    counts: z.object({
      passed: safeCount(),
      failed: safeCount(),
      pending: safeCount(),
      skipped: safeCount(),
    }),
    items: z.array(check).max(100),
    truncated: z.boolean(),
  }),
  linkedBy: boundedText(32),
  checkedAt: safeCount(),
});
export type LinkedPullRequest = z.output<typeof pullRequestSchema>;

const session = z.object({ session: entityIdSchema });
export const pullRequestWatchSchema = watchSummarySchema.extend({
  on: z.boolean(),
  by: z.enum(["person", "agent"]),
  since: safeCount(),
  lastWakeAt: safeCount().nullable(),
  pending: safeCount().max(50),
});
export type PullRequestWatch = z.output<typeof pullRequestWatchSchema>;
const reading = z.object({
  pullRequest: pullRequestSchema.nullable(),
  branch: gitRepositorySchema.shape.branch,
  repository: repository.nullable(),
  linkedRepository: repository.nullable().optional(),
  watch: pullRequestWatchSchema.nullable().optional(),
  suggestedBase: pullRequestBranchSchema.nullable(),
  upstream: z.boolean(),
});

export const pullRequestMethods = {
  "pullRequests.watch": {
    params: session.extend({
      repository,
      number: z
        .int()
        .positive()
        .max(2 ** 31 - 1),
      on: z.boolean(),
    }),
    result: z.object({ watch: pullRequestWatchSchema.nullable() }),
  },
  "pullRequests.get": { params: session, result: reading },
  "pullRequests.refresh": {
    params: session.extend({ force: z.boolean().optional() }),
    result: reading,
  },
  "pullRequests.generate": {
    params: session.extend({
      base: pullRequestBranchSchema.optional(),
      includeChanges: z.boolean(),
      paths: gitWriteMessageParamsSchema.shape.paths,
    }),
    result: z.object({
      title: boundedText(100).refine(
        (value) => !/[\r\n\u0085\u2028\u2029]/u.test(value),
        "expected one line",
      ),
      body: codePointsUpTo(8000),
      base: pullRequestBranchSchema,
      generated: z.boolean(),
      cut: z.boolean(),
    }),
  },
  "pullRequests.publish": {
    params: session.extend({
      expected: gitCheckoutSchema.optional(),
      title: z
        .string()
        .trim()
        .pipe(
          boundedText(256).refine(
            (value) => !/[\r\n\u0085\u2028\u2029]/u.test(value),
            "expected one line",
          ),
        ),
      body: codePointsUpTo(65_536),
      base: pullRequestBranchSchema.optional(),
      draft: z.boolean(),
      commit: z
        .object({ message: gitCommitParamsSchema.shape.message, all: z.boolean() })
        .optional(),
    }),
    result: z.object({
      created: z.boolean(),
      commit: gitCommitIdSchema.optional(),
      pushed: gitPushResultSchema.omit({ status: true }),
      pullRequest: pullRequestSchema,
    }),
  },
};

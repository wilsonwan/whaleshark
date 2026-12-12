import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { forgeChangedFileSchema, forgeFileDiffSchema, forgeFilePathSchema } from "./forge-files.ts";
import { forgeJobIdSchema, forgeRunIdSchema } from "./forge-ids.ts";
import { gitTargetSchema } from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { pullRequestMethods, pullRequestSchema } from "./pull-requests.ts";
import { byteLength, codePointsUpTo } from "./worktrees.ts";

const repository = pullRequestMethods["pullRequests.get"].result.shape.repository.unwrap();
const number = z
  .int()
  .positive()
  .max(2 ** 31 - 1);
const login = boundedText(39).refine((value) => !/\p{Cc}/u.test(value));
const person = z.object({ login });
const author = person.nullable();
const label = z.object({
  name: codePointsUpTo(100),
  color: z
    .string()
    .regex(/^[0-9a-f]{6}$/i)
    .nullable(),
  description: codePointsUpTo(200).nullable(),
});
const issueState = z.enum(["open", "closed"]);
const milestone = z.object({
  number,
  title: codePointsUpTo(255),
  state: issueState,
  dueOn: safeCount().nullable(),
});

const times = { createdAt: safeCount(), updatedAt: safeCount() };
const body = { body: codePointsUpTo(65_536), cut: z.boolean() };
const commentId = z.string().regex(/^[A-Za-z0-9_=-]{1,200}$/);
const comment = z.object({ id: commentId, author, ...body, ...times, editable: z.boolean() });
const noNul = (value: string) => !value.includes("\0");
const cursor = boundedText(512).refine(noNul);
const commentPage = z.object({ items: z.array(comment).max(50), next: cursor.nullable() });
const detail = { ...body, commentPage, locked: z.boolean() };
const shared = {
  number,
  author,
  labels: z.array(label).max(20),
  labelsMore: z.boolean(),
  assignees: z.array(person).max(10),
  assigneesMore: z.boolean(),
  milestone: milestone.nullable(),
  comments: safeCount(),
  ...times,
};
const relatedIssue = z.object({ number, title: pullRequestSchema.shape.title, state: issueState });
const issueSummary = relatedIssue.extend({
  ...shared,
  url: pullRequestSchema.shape.url,
  stateReason: z.enum(["completed", "not-planned", "duplicate", "reopened"]).nullable(),
  subIssues: z.object({ total: safeCount(), completed: safeCount() }).nullable(),
});
const issue = issueSummary.extend({
  ...detail,
  parent: relatedIssue.nullable(),
  subIssueItems: z.array(relatedIssue).max(50),
  subIssuesMore: z.boolean(),
  viewer: z.object({ canEdit: z.boolean(), canComment: z.boolean() }),
});

const checks = pullRequestSchema.shape.checks;
const review = z.enum(["approved", "changes-requested", "required"]);
const pullSummary = pullRequestSchema.omit({ linkedBy: true, checkedAt: true }).extend({
  ...shared,
  checks: checks.pick({ summary: true, counts: true }),
  review: review.nullable(),
  mergeable: z.enum(["clean", "behind", "blocked", "conflicting", "unstable", "draft", "unknown"]),
  autoMerge: z.boolean(),
  additions: safeCount(),
  deletions: safeCount(),
  changedFiles: safeCount(),
  sessions: z.array(entityIdSchema).max(10),
});
const commit = z.object({
  id: pullRequestSchema.shape.headCommit,
  headline: codePointsUpTo(300),
  author,
  committedAt: safeCount(),
});
const latestReview = z.object({
  author,
  state: z.enum(["approved", "changes-requested", "commented", "dismissed"]),
  submittedAt: safeCount(),
});
const line = safeCount().positive().nullable();
const thread = z.object({
  id: boundedText(200),
  path: z.string().refine((value) => byteLength(value) <= 4096),
  line,
  startLine: line,
  side: z.enum(["old", "new"]),
  resolved: z.boolean(),
  outdated: z.boolean(),
  comments: z.array(comment).max(10),
  commentsMore: z.boolean(),
  canResolve: z.boolean(),
  canReply: z.boolean(),
});
const pullRequest = pullSummary.extend({
  ...detail,
  checks,
  commits: z.array(commit).max(100),
  commitsTotal: safeCount(),
  reviews: z.array(latestReview).max(50),
  requestedReviewers: z.array(person).max(20),
  threads: z.array(thread).max(100),
  threadsMore: z.boolean(),
  mergeMethods: z.array(z.enum(["merge", "squash", "rebase"])).max(3),
  viewer: z.object({ canEdit: z.boolean(), canMerge: z.boolean(), canReview: z.boolean() }),
});

const target = gitTargetSchema.refine(({ project, session }) => noNul(project ?? session ?? ""));
const refresh = z.boolean().optional();
const item = z.object({ target, number, refresh });
const milestoneTitle = boundedText(255).refine(noNul);
const issueFilter = z.object({
  state: z.enum(["open", "closed", "all"]).optional(),
  query: codePointsUpTo(256)
    .refine(noNul)
    .refine((value) => !/[\r\n\u0085\u2028\u2029]/u.test(value))
    .optional(),
  author: login.optional(),
  assignee: login.optional(),
  labels: z.array(boundedText(100).refine(noNul)).max(5).optional(),
  milestone: milestoneTitle.optional(),
  sort: z.enum(["updated", "created", "comments"]).optional(),
});
const pullFilter = issueFilter.extend({
  state: z.enum(["open", "closed", "all", "merged"]).optional(),
  milestone: milestoneTitle.refine((title) => title !== "none").optional(),
  review: z.enum([...review.options, "requested-from-me"]).optional(),
  checks: z.enum(["passed", "failed", "pending"]).optional(),
  draft: z.boolean().optional(),
});
const list = z.object({
  target,
  refresh,
  cursor: cursor.optional(),
  limit: z.int().min(1).max(50).optional(),
});
const page = z.object({
  repository,
  next: cursor.nullable(),
  total: safeCount(),
  capped: z.boolean(),
  unreadable: safeCount(),
});
const milestones = z
  .array(milestone)
  .max(200)
  .refine((items) => {
    const open = items.filter((item) => item.state === "open").length;
    return open <= 100 && items.length - open <= 100;
  });

export { forgeJobIdSchema, forgeRunIdSchema };
const runFilter = z
  .object({
    branch: z
      .string()
      .min(1)
      .refine(noNul)
      .refine((value) => byteLength(value) <= 255)
      .optional(),
    event: z
      .string()
      .regex(/^[a-z_]{1,50}$/)
      .optional(),
    status: z.enum(["queued", "running", "completed", "failed", "passed"]).optional(),
    actor: login.optional(),
    pullRequest: number.optional(),
  })
  .refine(({ branch, pullRequest }) => branch === undefined || pullRequest === undefined);
const progress = {
  status: z.enum(["queued", "waiting", "running", "completed"]),
  result: z
    .enum(["passed", "failed", "cancelled", "skipped", "timed-out", "needs-action", "neutral"])
    .nullable(),
  startedAt: safeCount().nullable(),
};
const task = {
  ...progress,
  name: codePointsUpTo(200),
  completedAt: safeCount().nullable(),
};
const step = z.object({ ...task, number: safeCount().positive() });
const job = z.object({
  ...task,
  id: forgeJobIdSchema,
  url: pullRequestSchema.shape.url,
  steps: z.array(step).max(100),
  stepsMore: safeCount(),
});
export const forgeRunSummarySchema = z.object({
  ...progress,
  ...times,
  id: forgeRunIdSchema,
  number: safeCount().positive(),
  attempt: safeCount().positive(),
  title: codePointsUpTo(300),
  workflow: codePointsUpTo(200),
  event: codePointsUpTo(50),
  branch: pullRequestSchema.shape.head.nullable(),
  headCommit: pullRequestSchema.shape.headCommit,
  actor: author,
  pullRequests: z.array(number).max(10),
  pullRequestsMore: z.boolean(),
  url: pullRequestSchema.shape.url,
});
const run = forgeRunSummarySchema.extend({
  jobs: z.array(job).max(300),
  jobsMore: safeCount(),
  canRerun: z.boolean(),
  canCancel: z.boolean(),
});

export type ForgeRunFilter = z.output<typeof runFilter>;
export type ForgeRunSummary = z.output<typeof forgeRunSummarySchema>;
export type ForgeRun = z.output<typeof run>;
export type ForgeJob = z.output<typeof job>;
export type ForgeStep = z.output<typeof step>;

export const forgeMethods = {
  "forge.runs": {
    params: list.extend({ filter: runFilter.optional() }),
    result: page.extend({ items: z.array(forgeRunSummarySchema).max(50) }),
  },
  "forge.run": {
    params: z.object({ target, run: forgeRunIdSchema.regex(/^[1-9][0-9]*$/), refresh }),
    result: z.object({ repository, run }),
  },
  "forge.issues": {
    params: list.extend({ filter: issueFilter.optional() }),
    result: page.extend({ items: z.array(issueSummary).max(50) }),
  },
  "forge.issue": { params: item, result: z.object({ repository, issue }) },
  "forge.pullRequests": {
    params: list.extend({ filter: pullFilter.optional() }),
    result: page.extend({ items: z.array(pullSummary).max(50) }),
  },
  "forge.pullRequest": { params: item, result: z.object({ repository, pullRequest }) },
  "forge.changedFiles": {
    params: item.extend({ cursor: cursor.optional() }),
    result: z
      .object({
        items: z.array(forgeChangedFileSchema).max(100),
        next: cursor.nullable(),
        filesCapped: z.boolean(),
        unreadable: safeCount(),
      })
      .refine(({ items, unreadable }) => items.length + unreadable <= 100),
  },
  "forge.fileDiff": {
    params: item.extend({ path: forgeFilePathSchema }),
    result: forgeFileDiffSchema,
  },
  "forge.startText": {
    params: z.object({ target, number, kind: z.enum(["issue", "pullRequest"]) }),
    result: z.object({ text: boundedText(16_384) }),
  },
  "forge.comments": {
    params: z.object({ target, number, cursor: cursor.optional() }),
    result: commentPage,
  },
  "forge.comment": {
    params: z.object({ target, id: commentId }),
    result: z.object({ comment }),
  },
  "forge.choices": {
    params: z.object({ target, refresh }),
    result: z.object({
      labels: z.object({ items: z.array(label).max(500), more: z.boolean() }),
      milestones: z.object({ items: milestones, more: z.boolean() }),
      assignable: z.object({ items: z.array(person).max(500), more: z.boolean() }),
    }),
  },
};

export type ForgeIssueFilter = z.output<typeof issueFilter>;
export type ForgePullRequestFilter = z.output<typeof pullFilter>;
export type ForgeIssueSummary = z.output<typeof issueSummary>;
export type ForgePullRequestSummary = z.output<typeof pullSummary>;
export type ForgeIssue = z.output<typeof issue>;
export type ForgePullRequest = z.output<typeof pullRequest>;
export type ForgeThread = z.output<typeof thread>;
export type ForgeComment = z.output<typeof comment>;
export type ForgePerson = z.output<typeof person>;
export type ForgeLabel = z.output<typeof label>;
export type ForgeMilestone = z.output<typeof milestone>;

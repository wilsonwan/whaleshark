import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { forgeChangedFileSchema, forgeFileDiffSchema, forgeFilePathSchema } from "./forge-files.ts";
import { forgeJobIdSchema, forgeRunIdSchema } from "./forge-ids.ts";
import { gitTargetSchema } from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { forgeResultSchema, pullRequestMethods, pullRequestSchema } from "./pull-requests.ts";
import { byteLength, codePointsUpTo, refPartSchema } from "./worktrees.ts";

const repository = pullRequestMethods["pullRequests.get"].result.shape.repository.unwrap();
const number = z
  .int()
  .positive()
  .max(2 ** 31 - 1);
const login = boundedText(39).refine((value) => !/\p{Cc}/u.test(value));
const teamSlug = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const teams = z.array(z.object({ slug: teamSlug }));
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
export function redactForgeTokens(text: string) {
  return text.replace(/(?:gh[pousr]_|github_pat_)[\w.-]+/gi, "***");
}

const itemKind = z.enum(["issue", "pullRequest"]);
const commentId = z.string().regex(/^[A-Za-z0-9_=-]{1,200}$/);
const threadId = commentId.refine((id) => redactForgeTokens(id) === id);
const comment = z.object({
  id: commentId,
  author,
  ...body,
  ...times,
  editable: z.boolean(),
  fromApp: z.boolean().optional(),
});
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
  startedSessions: z.array(entityIdSchema).max(10).optional(),
});
const closingPull = z.object({
  number,
  title: pullRequestSchema.shape.title,
  state: pullRequestSchema.shape.state,
});
const issue = issueSummary.extend({
  ...detail,
  closedBy: z.array(closingPull).max(10).optional(),
  closedByMore: z.boolean().optional(),
  parent: relatedIssue.nullable(),
  subIssueItems: z.array(relatedIssue).max(50),
  subIssuesMore: z.boolean(),
  viewer: z.object({ canEdit: z.boolean(), canComment: z.boolean() }),
});

const checks = pullRequestSchema.shape.checks;
const review = z.enum(["approved", "changes-requested", "required"]);
const pullSummary = pullRequestSchema.omit({ linkedBy: true, checkedAt: true }).extend({
  ...shared,
  checks: checks.pick({ summary: true, counts: true, held: true }),
  review: review.nullable(),
  mergeable: z.enum(["clean", "behind", "blocked", "conflicting", "unstable", "draft", "unknown"]),
  autoMerge: z.boolean(),
  additions: safeCount(),
  deletions: safeCount(),
  changedFiles: safeCount(),
  sessions: z.array(entityIdSchema).max(10),
  fromFork: z.boolean().optional(),
  unread: z.boolean().optional(),
});
const commit = z.object({
  id: pullRequestSchema.shape.headCommit,
  headline: codePointsUpTo(300),
  author,
  committedAt: safeCount(),
});
const latestReview = z.object({
  body: body.body.optional(),
  cut: body.cut.optional(),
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
const mergeMethod = z.enum(["merge", "squash", "rebase"]);
const pullRequest = pullSummary.extend({
  ...detail,
  chain: z.array(closingPull).min(2).max(10).optional(),
  closesIssues: z.array(relatedIssue).max(10).optional(),
  closesIssuesMore: z.boolean().optional(),
  checks,
  commits: z.array(commit).max(100),
  commitsTotal: safeCount(),
  reviews: z.array(latestReview).max(50),
  requestedReviewers: z.array(person).max(20),
  requestedTeams: teams.max(100).optional(),
  threads: z.array(thread).max(100),
  threadsMore: z.boolean(),
  mergeMethods: z.array(mergeMethod).max(3),
  viewer: z.object({
    canEdit: z.boolean(),
    canMerge: z.boolean(),
    canReview: z.boolean(),
    canRequestReviews: z.boolean().optional(),
    canRevert: z.boolean().optional(),
  }),
});

const target = gitTargetSchema.refine(({ project, session }) => noNul(project ?? session ?? ""));
const refresh = z.boolean().optional();
const item = z.object({ target, number, refresh });
const fileItem = item.extend({
  comparison: pullRequestSchema
    .pick({ headCommit: true, base: true })
    .extend({ repository })
    .optional(),
});
const milestoneTitle = boundedText(255).refine(noNul);
export const issueFilter = z.object({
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
export const pullFilter = issueFilter.extend({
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
  result: forgeResultSchema.nullable(),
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
  approval: z
    .object({
      login: codePointsUpTo(100),
      fork: codePointsUpTo(140),
      number,
      files: z.array(forgeFilePathSchema).max(3000),
    })
    .optional(),
});

export type ForgeRunFilter = z.output<typeof runFilter>;
export type ForgeRunSummary = z.output<typeof forgeRunSummarySchema>;
export type ForgeRun = z.output<typeof run>;
export type ForgeJob = z.output<typeof job>;
export type ForgeStep = z.output<typeof step>;

export const forgeCommentFooter = "<sub>Sent from Whaleshark</sub>";
export const maxForgeCommentLength = 65_536 - 2 - forgeCommentFooter.length;

export function forgeCommentText(value: string) {
  let text = value;
  for (;;) {
    const end = text.trimEnd();
    if (!end.endsWith(forgeCommentFooter)) return text;
    const before = end.slice(0, -forgeCommentFooter.length);
    if (!before) return "";
    if (before.endsWith("\n\n")) {
      text = before.slice(0, -2);
      continue;
    }
    if (!/[\r\n]$/.test(before)) return text;
    text = before.slice(0, before.endsWith("\r\n") ? -2 : -1);
    let line = text.length;
    while (line && (text[line - 1] === " " || text[line - 1] === "\t")) line--;
    if (line && (text[line - 1] === "\n" || text[line - 1] === "\r"))
      text = text.slice(0, line - (text.endsWith("\r\n", line) ? 2 : 1));
  }
}

const commentText = boundedText(maxForgeCommentLength).refine(
  (value) => !/[\p{Cs}]|(?![\t\r\n])\p{Cc}/u.test(value) && !!forgeCommentText(value).trim(),
);
const title = boundedText(256)
  .refine((value) => !/[\0\r\n\u0085\u2028\u2029]/u.test(value))
  .trim()
  .min(1);
const description = body.body.refine(noNul);
const distinct = (values: string[]) =>
  new Set(values.map((value) => value.toLowerCase())).size === values.length;
const labels = z
  .array(boundedText(100).refine((value) => noNul(value) && !!value.trim()))
  .max(50)
  .refine(distinct);
const assignees = z.array(login).max(10).refine(distinct);
const destination = z.object({
  target,
  login,
  repository: repository.extend({
    owner: repository.shape.owner.refine(noNul),
    name: repository.shape.name.refine(noNul),
  }),
});
const existing = destination.extend({ number });
const replacement = existing.extend({ expectedUpdatedAt: safeCount().optional() });
const changeRun = destination.extend({ run: forgeRunIdSchema.regex(/^[1-9][0-9]*$/) });
const partial = boundedText(1000).optional();
const changed = z.object({ issue: issueSummary });
const subIssue = existing.extend({ child: number }).refine((value) => value.number !== value.child);
const counts = z.object({ subIssues: issueSummary.shape.subIssues.unwrap() });
const accepted = z.object({ run: forgeRunSummarySchema });

const headCommit = pullRequestSchema.shape.headCommit;
export const stackMergeTimeoutMs = 600_000;
const stackAction = z.enum(["merge", "retarget"]);
export const stackLayer = pullRequestSchema
  .pick({
    number: true,
    title: true,
    head: true,
    base: true,
    headCommit: true,
  })
  .extend({ action: stackAction });
const stackPlan = z.object({
  method: z.literal("merge"),
  layers: z
    .array(stackLayer)
    .min(2)
    .max(10)
    .refine(
      (layers) =>
        new Set(layers.map((layer) => layer.number)).size === layers.length &&
        layers[1]?.action === "merge" &&
        layers.every((layer, i) => i === 0 || layer.base === layers[i - 1]?.head) &&
        layers.every((layer, index) => layer.action === "merge" || index === layers.length - 1),
    ),
});
const stackStep = z
  .object({
    number,
    action: stackAction,
    status: z.enum(["done", "failed", "uncertain", "skipped"]),
    message: boundedText(1000)
      .refine((text) => !!text.trim() && noNul(text))
      .optional(),
  })
  .refine((step) => step.status === "done" || step.status === "skipped" || !!step.message);
export type StackLayer = z.output<typeof stackLayer>;
export type StackStep = z.output<typeof stackStep>;

const lineFields = {
  path: forgeFilePathSchema,
  side: thread.shape.side,
  line: number,
  startLine: number.optional(),
  body: commentText,
};
function validRange({ line, startLine }: { line: number; startLine?: number }) {
  return startLine === undefined || startLine < line;
}
const reviewComment = z.object(lineFields).refine(validRange);
const changedPull = z.object({ pullRequest: pullSummary });
const submittedReview = z.object({
  state: z.enum(["approved", "changes-requested", "commented"]),
  submittedAt: safeCount(),
});
const autoMerge = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(true), method: mergeMethod }),
  z.object({ enabled: z.literal(false), method: z.null() }),
]);

export type ForgeReviewComment = z.output<typeof reviewComment>;
export type ForgeSubmittedReview = z.output<typeof submittedReview>;
export type ForgeMergeMethod = z.output<typeof mergeMethod>;
export type ForgeAutoMerge = z.output<typeof autoMerge>;

function fits(value: unknown, mib = 1) {
  try {
    return byteLength(JSON.stringify(value)) <= mib * 1024 * 1024;
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    return false;
  }
}

function write<P, R>(params: z.ZodType<P, P>, result: z.ZodType<R, R>, requestMiB = 1) {
  return {
    params: z.custom<P>((value) => fits(value, requestMiB)).pipe(params),
    result: z.custom<R>(fits).pipe(result),
  };
}

const logJob = forgeJobIdSchema.regex(/^[1-9][0-9]*$/);
const logLine = z.object({
  line: safeCount().positive(),
  time: safeCount().nullable(),
  text: codePointsUpTo(2000).refine((text) => !/(?!\t)\p{Cc}/u.test(text)),
  cut: z.boolean(),
});
export type ForgeLogLine = z.output<typeof logLine>;
export const maxForgeLogBytes = 1024 * 1024;
export const maxForgeLogEndLines = 40;
export const maxForgeLogEndBytes = 32 * 1024;

export const forgeMethods = {
  "forge.lineComment": write(
    existing.extend({ ...lineFields, commit: headCommit }).refine(validRange),
    z.object({ comment }),
  ),
  "forge.reply": write(
    existing.extend({ thread: threadId, body: commentText }),
    z.object({ comment }),
  ),
  "forge.review": write(
    existing
      .extend({
        commit: headCommit,
        event: z.enum(["approve", "request-changes", "comment"]),
        body: z.union([z.literal(""), commentText]),
        comments: z.array(reviewComment).max(50),
      })
      .refine(({ event, body }) => event === "approve" || body !== ""),
    z.object({ review: submittedReview }),
    14,
  ),
  "forge.resolveThread": write(
    existing.extend({ thread: threadId, resolved: z.boolean() }),
    z.object({ thread: z.object({ id: commentId, resolved: z.boolean() }) }),
  ),
  "forge.editPullRequest": write(
    existing
      .extend({
        title: title.optional(),
        body: description.optional(),
        expectedUpdatedAt: safeCount(),
      })
      .refine(({ title, body }) => title !== undefined || body !== undefined),
    changedPull,
  ),
  "forge.requestReviews": write(
    existing
      .extend({
        reviewers: z
          .array(login.refine((name) => /^[a-zA-Z0-9_-]+$/.test(name)))
          .max(20)
          .refine(distinct),
        teams: z.array(teamSlug).max(20).refine(distinct),
        remove: z.boolean(),
      })
      .refine(
        ({ reviewers, teams }) =>
          reviewers.length + teams.length > 0 && reviewers.length + teams.length <= 20,
      ),
    z.object({ accepted: z.literal(true) }),
  ),
  "forge.revertPullRequest": write(
    existing.extend({ title, body: description, draft: z.boolean() }),
    z.object({ number }),
  ),
  "forge.setDraft": write(existing.extend({ draft: z.boolean() }), changedPull),
  "forge.updateBranch": write(
    existing.extend({ expectedHead: headCommit }),
    z.object({ accepted: z.literal(true) }),
  ),
  "forge.previewStackMerge": write(existing, stackPlan),
  "forge.mergeStack": write(
    existing
      .extend(stackPlan.shape)
      .refine(
        ({ number, layers }) =>
          layers.findLast((layer) => layer.action === "merge")?.number === number,
      ),
    z.object({ steps: z.array(stackStep).min(1).max(19) }),
  ),
  "forge.merge": write(
    existing
      .extend({
        method: mergeMethod,
        expectedHead: headCommit,
        expectedBase: pullRequestSchema.shape.base.optional(),
        title: title.optional(),
        message: description.optional(),
      })
      .refine(
        ({ method, title, message }) =>
          method !== "rebase" || (title === undefined && message === undefined),
      ),
    z.object({ merged: z.literal(true), commit: headCommit.nullable() }),
  ),
  "forge.setAutoMerge": write(
    z.discriminatedUnion("enabled", [
      existing.extend({ enabled: z.literal(true), method: mergeMethod, expectedHead: headCommit }),
      existing.extend({
        enabled: z.literal(false),
        method: z.never().optional(),
        expectedHead: z.never().optional(),
      }),
    ]),
    z.object({ autoMerge }),
  ),
  "forge.setPullRequestState": write(existing.extend({ state: issueState }), changedPull),
  "forge.createIssue": write(
    destination.extend({
      title,
      body: description,
      labels,
      assignees,
      milestone: number.nullable(),
      parent: number.nullable(),
    }),
    changed.extend({ parentFailed: partial, metadataFailed: partial }),
  ),
  "forge.editIssue": write(
    existing
      .extend({
        title: title.optional(),
        body: description.optional(),
        expectedUpdatedAt: safeCount(),
      })
      .refine((value) => value.title !== undefined || value.body !== undefined),
    changed,
  ),
  "forge.setIssueState": write(
    existing
      .extend({
        state: issueState,
        reason: z.enum(["completed", "not-planned", "duplicate"]).optional(),
        duplicateOf: number.optional(),
        comment: commentText.optional(),
      })
      .refine(
        ({ number, state, reason, duplicateOf }) =>
          (state === "closed" || reason === undefined) &&
          (reason === "duplicate"
            ? duplicateOf !== undefined && duplicateOf !== number
            : duplicateOf === undefined),
      ),
    changed,
  ),
  "forge.addComment": write(existing.extend({ body: commentText }), z.object({ comment })),
  "forge.setLabels": write(
    replacement.extend({ labels }),
    z.object({ labels: z.array(label).max(50) }),
  ),
  "forge.setAssignees": write(
    replacement.extend({ assignees }),
    z.object({ assignees: shared.assignees }),
  ),
  "forge.setMilestone": write(
    replacement.extend({ milestone: number.nullable() }),
    z.object({ milestone: shared.milestone }),
  ),
  "forge.addSubIssue": write(subIssue, counts),
  "forge.removeSubIssue": write(subIssue, counts),
  "forge.rerunRun": write(
    changeRun.extend({ failedOnly: z.boolean(), pullRequest: number.optional() }),
    accepted,
  ),
  "forge.approveRun": write(
    changeRun.extend({ headCommit: pullRequestSchema.shape.headCommit }),
    accepted,
  ),
  "forge.cancelRun": write(
    changeRun.extend({ expectedAttempt: forgeRunSummarySchema.shape.attempt.optional() }),
    accepted,
  ),
  "forge.runs": {
    params: list.extend({ filter: runFilter.optional() }),
    result: page.extend({ items: z.array(forgeRunSummarySchema).max(50) }),
  },
  "forge.run": {
    params: z.object({
      target,
      run: forgeRunIdSchema.regex(/^[1-9][0-9]*$/),
      pullRequest: number.optional(),
      refresh,
    }),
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
  "forge.markSeen": {
    params: z.object({ target, number, updatedAt: safeCount() }),
    result: z.object({}),
  },
  "forge.changedFiles": {
    params: fileItem.extend({ cursor: cursor.optional() }),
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
    params: fileItem
      .extend({ path: forgeFilePathSchema, since: headCommit.optional() })
      .refine(({ since, comparison }) => !since || !!comparison),
    result: forgeFileDiffSchema,
  },
  "forge.startText": {
    params: z
      .object({
        target,
        number,
        kind: itemKind,
        repository: repository.optional(),
      })
      .refine(({ kind, repository }) => !repository || kind === "pullRequest"),
    result: z.object({ text: boundedText(16_384), remote: refPartSchema.optional() }),
  },
  "forge.comments": {
    params: z.object({ target, number, kind: itemKind.optional(), cursor: cursor.optional() }),
    result: commentPage,
  },
  "forge.comment": {
    params: z.object({ target, id: commentId, kind: itemKind.optional() }),
    result: z.object({ comment }),
  },
  "forge.choices": {
    params: z
      .object({ target, refresh, reviewers: z.boolean().optional(), cursor: cursor.optional() })
      .refine((p) => !p.cursor || p.reviewers === true),
    result: z.object({
      next: cursor.optional(),
      teams: z.object({ items: teams.max(500), more: z.boolean() }).optional(),
      labels: z.object({ items: z.array(label).max(500), more: z.boolean() }),
      milestones: z.object({ items: milestones, more: z.boolean() }),
      assignable: z.object({ items: z.array(person).max(500), more: z.boolean() }),
    }),
  },
  "forge.log": {
    params: z.object({
      target,
      job: logJob,
      from: z.int().refine((n) => n !== 0),
      count: z.int().min(1).max(2000),
      refresh,
    }),
    result: z
      .object({
        lines: z.array(logLine).max(2000),
        total: safeCount(),
        dropped: safeCount(),
        complete: z.boolean(),
        more: z.boolean(),
      })
      .refine((page) => byteLength(JSON.stringify(page)) <= maxForgeLogBytes),
  },
  "forge.logEnd": {
    params: z.object({ target, job: logJob }),
    result: z
      .object({ lines: z.array(logLine).max(maxForgeLogEndLines), total: safeCount() })
      .refine((end) => byteLength(JSON.stringify(end)) <= maxForgeLogEndBytes),
  },
  "forge.logSearch": {
    params: z.object({
      target,
      job: logJob,
      text: codePointsUpTo(200).refine((text) => text.length > 0 && noNul(text)),
    }),
    result: z.object({ matches: z.array(safeCount().positive()).max(200), more: z.boolean() }),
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

import { sha } from "./pull-request-test-support.ts";
import { token } from "./forge-test-support.ts";

export const connection = (
  nodes: unknown[] = [],
  endCursor: string | null = null,
  totalCount = nodes.length,
) => ({
  nodes,
  totalCount,
  pageInfo: { endCursor, hasNextPage: endCursor !== null },
});
export const answer = (data: object) => ({ status: 200, json: { data } });
export const account = { json: { login: "tide" } };
export const search = (items: unknown[], cursor: string | null = null, total = items.length) =>
  answer({ search: { ...connection(items, cursor), issueCount: total } });
export const repo = (fields: object) =>
  answer({
    repository: {
      viewerPermission: "WRITE",
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
      ...fields,
    },
  });
export const detail = (issueOrPullRequest: unknown) => repo({ issueOrPullRequest });
export const threads = (items: unknown[] = [], cursor: string | null = null) =>
  repo({ pullRequest: { reviewThreads: connection(items, cursor) } });
export const date = "2025-05-18T11:10:00Z";
export const author = { login: "wave" };
export const note = {
  id: "note_1=",
  author: null,
  viewerCanUpdate: false,
  createdAt: date,
  updatedAt: date,
};
export const comment = {
  ...note,
  body: "first\nline",
  repository: { nameWithOwner: "acme/widget" },
};
export const label = { name: "bug", description: "report", color: "00ffCC" };
export const milestone = { number: 8, title: "Alpha", dueOn: date, state: "OPEN" };
export const choices = repo({
  labels: connection([label]),
  open: connection([milestone]),
  closed: connection(),
  assignableUsers: connection([author]),
});
const fields = {
  ...comment,
  author,
  locked: false,
  viewerCanUpdate: true,
  number: 42,
  title: "Fix\n\u202e" + token,
  url: "https://example.org/item",
  state: "OPEN",
  labels: connection([label]),
  assignees: connection([author]),
  milestone,
  comments: connection([note], "comments-end", 300),
};
export const issue = {
  ...fields,
  __typename: "Issue",
  stateReason: "NOT_PLANNED",
  parent: { repository: comment.repository, number: 2, title: "Parent", state: "CLOSED" },
  subIssuesSummary: { total: 1, completed: 0 },
  subIssues: connection([
    { repository: comment.repository, number: 3, title: "Child", state: "OPEN" },
  ]),
};
export const commit = {
  oid: sha,
  author: { user: author },
  messageHeadline: "First",
  committedDate: date,
  statusCheckRollup: {
    contexts: {
      checkRunCountsByState: [
        { state: "SUCCESS", count: 3 },
        { state: "NEUTRAL", count: 1 },
        { state: "QUEUED", count: 2 },
      ],
      statusContextCountsByState: [{ state: "ERROR", count: 1 }],
    },
  },
};
export const pull = {
  ...fields,
  __typename: "PullRequest",
  headRefName: "topic",
  baseRefName: "main",
  headRefOid: sha,
  isDraft: false,
  reviewDecision: "CHANGES_REQUESTED",
  mergeStateStatus: "DIRTY",
  autoMergeRequest: { enabledAt: date },
  additions: 7,
  deletions: 4,
  changedFiles: 2,
  viewerDidAuthor: false,
  commits: connection([{ commit }]),
  latestReviews: connection(),
  reviewRequests: connection([{ requestedReviewer: author }, { requestedReviewer: {} }]),
};
export const thread = {
  id: "thread",
  path: "src/a",
  line: 2,
  startLine: 1,
  diffSide: "RIGHT",
  isResolved: false,
  isOutdated: false,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  viewerCanReply: true,
  comments: connection([{ ...note, id: "review" }]),
};

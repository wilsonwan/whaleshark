import type { ForgePullRequestFilter } from "@whaleshark/protocol";
import { chainFields } from "./forge-github-chain.ts";
import type { ForgeRepository } from "./forge.ts";

export function searchText(
  repo: ForgeRepository,
  kind: "issue" | "pr",
  filter: ForgePullRequestFilter,
) {
  const {
    state = "open",
    sort = "updated",
    query,
    author,
    assignee,
    labels,
    milestone,
    review,
    checks,
    draft,
  } = filter;
  const parts = ["repo:" + repo.owner + "/" + repo.name, "is:" + kind];
  if (state !== "all") parts.push("is:" + state);
  if (kind === "pr" && state === "closed") parts.push("is:unmerged");
  if (author) parts.push("author:" + JSON.stringify(author));
  if (assignee)
    parts.push(assignee === "none" ? "no:assignee" : "assignee:" + JSON.stringify(assignee));
  for (const label of labels ?? []) parts.push("label:" + JSON.stringify(label));
  if (milestone)
    parts.push(milestone === "none" ? "no:milestone" : "milestone:" + JSON.stringify(milestone));
  if (review)
    parts.push(review === "requested-from-me" ? "review-requested:@me" : "review:" + review);
  if (checks)
    parts.push("status:" + { passed: "success", failed: "failure", pending: "pending" }[checks]);
  if (draft !== undefined) parts.push("draft:" + draft);
  parts.push("sort:" + sort + "-desc");
  for (const word of query?.replace(/["\\]/g, "").split(/\s+/u) ?? [])
    if (word) parts.push(JSON.stringify(word));
  return parts.join(" ");
}

const page = "pageInfo { hasNextPage endCursor }";
const repo = "repository { nameWithOwner }";
const label = "name color description";
const milestone = "number title state dueOn";
const related = "number title state";
const summary = `${related} url author { login } createdAt updatedAt
  labels(first:20) { totalCount nodes { ${label} } }
  assignees(first:10) { totalCount nodes { login } }
  milestone { ${milestone} }`;
const issue = `${summary} stateReason subIssuesSummary { total completed }`;
const pull = `${summary} headRefName baseRefName headRefOid isDraft isCrossRepository
  reviewDecision mergeStateStatus autoMergeRequest { enabledAt }
  additions deletions changedFiles`;
const checkCounts = `commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:1) {
  checkRunCountsByState { state count } statusContextCountsByState { state count }
} } } } }`;
export const pullSummaryFields = `${pull} ${checkCounts} comments { totalCount }`;
const metadata = "id createdAt updatedAt author { login } viewerCanUpdate";
const comments = `comments(first:50, after:$after) { totalCount ${page} nodes { ${metadata} } }`;
const detail = `body locked viewerCanUpdate ${comments}`;
const location = "$owner:String!, $name:String!";
const repository = "repository(owner:$owner, name:$name)";
const item = "issueOrPullRequest(number:$number)";
const variables = `${location}, $number:Int!, $after:String`;

export const queries = {
  search: (issues: boolean) => `query Search($query:String!, $limit:Int!, $after:String) {
    search(query:$query, type:ISSUE, first:$limit, after:$after) {
      issueCount ${page} nodes { ... on ${issues ? "Issue" : "PullRequest"} {
        ${repo} ${issues ? issue : pull + " " + checkCounts} comments { totalCount }
      } }
    }
  }`,
  issue: `query Issue(${variables}) {
    ${repository} { viewerPermission ${item} { __typename ... on Issue {
      ${issue} ${detail} parent { ${related} ${repo} } subIssues(first:50) { totalCount nodes { ${related} ${repo} } }
      closedByPullRequestsReferences(first:10, includeClosedPrs:true) {
        totalCount nodes { ${related} isDraft ${repo} }
      }
    } } }
  }`,
  pull: `query Pull(${variables}) {
    ${repository} { viewerPermission isArchived mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
      ${chainFields}
      ${item} { __typename ... on PullRequest {
        ${pull} ${detail} viewerDidAuthor
        closingIssuesReferences(first:10) { totalCount nodes { ${related} ${repo} } }
        commits(last:100) { totalCount nodes { commit { oid messageHeadline author { user { login } } committedDate } } }
        latestReviews(last:50) { nodes { id author { login } state submittedAt } }
        reviewRequests(first:100) { nodes { requestedReviewer { ... on Team { slug } ... on User { login } } } }
      } }
    }
  }`,
  changedFiles: `query ChangedFiles(${location}, $number:Int!) {
    ${repository} { ${item} { __typename ... on PullRequest { number changedFiles } } }
  }`,
  start: (issue: boolean) => `query StartItem(${location}, $number:Int!) {
    ${repository} { ${item} { __typename ... on ${issue ? "Issue" : "PullRequest"} {
      ${related} url body labels(first:20) { totalCount nodes { name } }
      ${issue ? "" : "headRefName baseRefName headRefOid isDraft"}
    } } }
  }`,
  chain: (declarations: string, selection: string) => `query Chain(${location}${declarations}) {
    ${repository} { ${selection} }
  }`,
  threads: (declarations = "", selection = "") => `query Threads(${variables}${declarations}) {
    ${repository} { ${selection} pullRequest(number:$number) { reviewThreads(first:100, after:$after) {
      ${page} nodes {
        id path line startLine diffSide isResolved isOutdated viewerCanResolve viewerCanUnresolve viewerCanReply
        comments(first:10) { totalCount nodes { ${metadata} } }
      }
    } } }
  }`,
  comments: `query Comments(${variables}) {
    ${repository} { ${item} { ... on Issue { ${comments} } ... on PullRequest { ${comments} } } }
  }`,
  bodies: `query Bodies($ids:[ID!]!) {
    nodes(ids:$ids) { id ... on IssueComment { body } ... on PullRequestReviewComment { body } ... on PullRequestReview { body } }
  }`,
  postedComment: `query Comment($id:ID!) {
    node(id:$id) {
      ... on PullRequestReviewComment { ${metadata} body ${repo} pullRequest { number } }
    }
  }`,
  comment: `query Comment($id:ID!) {
    node(id:$id) {
      ... on IssueComment { ${metadata} body ${repo} }
      ... on PullRequestReviewComment { ${metadata} body ${repo} }
    }
  }`,
  choices: `query Choices(${location}, $labels:String, $people:String, $getLabels:Boolean!, $getPeople:Boolean!, $first:Boolean!) {
    ${repository} {
      owner { __typename }
      labels(first:100, after:$labels) @include(if:$getLabels) { ${page} nodes { ${label} } }
      assignableUsers(first:100, after:$people) @include(if:$getPeople) { ${page} nodes { login } }
      open: milestones(first:100, states:[OPEN]) @include(if:$first) { ${page} nodes { ${milestone} } }
      closed: milestones(first:100, states:[CLOSED]) @include(if:$first) { ${page} nodes { ${milestone} } }
    }
  }`,
};

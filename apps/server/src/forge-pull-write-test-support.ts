import { account, answer, comment, date, pull, repo, thread } from "./forge-read-test-support.ts";
import { hostile, marked } from "./forge-write-test-support.ts";
import { pulls, sha } from "./pull-request-test-support.ts";

export const path = pulls + "/42";
export const mergePath = "PUT " + path + "/merge";
export const updatePath = "PUT " + path + "/update-branch";
export const reviewPath = "POST " + path + "/reviews";
export const linePath = "POST " + path + "/comments";
export const head = { expectedHead: sha };
export const line = {
  path: 'src/-{owner}"$(echo new).ts',
  side: "old" as const,
  line: 7,
  startLine: 3,
  body: hostile,
};
export const target = { ...pull, id: "PR_42", mergeStateStatus: "UNKNOWN" };
export const current = repo({ nameWithOwner: "ACME/widget", issueOrPullRequest: target });
export const discussion = {
  __typename: "PullRequestReviewThread",
  id: thread.id,
  pullRequest: target,
};
export const posted = { ...comment, body: marked, pullRequest: target };
export const pullUrl = "https://api.github.com/" + path;
export const reviewed = (state: string) => ({
  status: 200,
  json: { state, commit_id: sha, pull_request_url: pullUrl, submitted_at: date },
});
export const changed = (field: string, fields: object) =>
  answer({ [field]: { pullRequest: { ...target, ...fields } } });
export const merged = { status: 200, json: { merged: true, sha: "b".repeat(64) } };
export const answers = {
  user: account,
  PullTarget: current,
  ThreadTarget: answer({ node: discussion }),
  [linePath]: { status: 201, json: { node_id: posted.id, pull_request_url: pullUrl } },
  Comment: answer({ node: posted }),
  AddPullRequestReviewThreadReply: answer({ addPullRequestReviewThreadReply: { comment: posted } }),
  [reviewPath]: reviewed("APPROVED"),
  ResolveReviewThread: answer({
    resolveReviewThread: { thread: { id: thread.id, isResolved: true } },
  }),
  UnresolveReviewThread: answer({
    unresolveReviewThread: { thread: { id: thread.id, isResolved: false } },
  }),
  UpdatePullRequest: changed("updatePullRequest", { title: "Updated" }),
  ConvertPullRequestToDraft: changed("convertPullRequestToDraft", { isDraft: true }),
  MarkPullRequestReadyForReview: changed("markPullRequestReadyForReview", { isDraft: false }),
  [updatePath]: { status: 202, json: { message: "Accepted" } },
  [mergePath]: merged,
  EnablePullRequestAutoMerge: changed("enablePullRequestAutoMerge", {
    autoMergeRequest: { mergeMethod: "SQUASH" },
  }),
  DisablePullRequestAutoMerge: changed("disablePullRequestAutoMerge", { autoMergeRequest: null }),
};

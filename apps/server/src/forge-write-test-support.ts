import { forgeCommentFooter } from "@whaleshark/protocol";
import { account, answer, author, comment, date, label, repo } from "./forge-read-test-support.ts";
import { path, run, runPath } from "./forge-runs-test-support.ts";
import type { standIn } from "./forge-test-support.ts";

export const repository = { forge: "github" as const, owner: "acme", name: "widget" };
export const login = account.json.login;
export const issues = path + "/issues";
export const item = issues + "/42";
export const other = issues + "/7";
export const hostile = "$(rm -rf ~)\n- {owner} ' \" #";
export const marked = hostile + "\n\n" + forgeCommentFooter;
export const labels = [label.name];
export const creation = {
  title: "New report",
  body: hostile,
  labels,
  assignees: [author.login],
  milestone: 4,
  parent: 7,
};
export const issue = {
  number: 42,
  id: Number.MAX_SAFE_INTEGER,
  node_id: "I_42",
  repository_url: "https://api.github.com/" + path,
  title: creation.title,
  state: "open",
  state_reason: null,
  created_at: date,
  updated_at: date,
  user: author,
  comments: 3,
  labels: [label],
  assignees: [author],
  milestone: { number: 4, state: "open", title: "Next", due_on: date },
  sub_issues_summary: { total: 2, completed: 1 },
  html_url: "https://github.com/acme/widget/issues/42",
};
export const parent = { ...issue, number: 7, id: 512 };
export const posted = answer({
  addComment: { commentEdge: { node: { ...comment, body: marked } } },
});
export const found = repo({ nameWithOwner: "acme/widget", l0: label });
export const success = { status: 200, json: issue };
export const answers = {
  user: account,
  [item]: success,
  [other]: { status: 200, json: parent },
  ["POST " + issues]: { status: 201, json: issue },
  ["POST " + other + "/sub_issues"]: { status: 200, json: parent },
  ["PATCH " + item]: success,
  ["POST " + item + "/sub_issues"]: success,
  ["DELETE " + item + "/sub_issue"]: success,
  AddComment: posted,
  IssueLabels: found,
  ["POST " + runPath + "/rerun"]: { status: 201 },
  ["POST " + runPath + "/rerun-failed-jobs"]: { status: 201, json: {} },
  ["POST " + runPath + "/cancel"]: { status: 202 },
  [runPath]: { json: run },
};

function requestBody(input: string): unknown {
  return JSON.parse(input);
}
export function changes(gh: ReturnType<typeof standIn>) {
  return gh
    .api()
    .filter((call) => call.args.includes("--method"))
    .map(({ args, input }) => ({
      method: args[args.indexOf("--method") + 1],
      endpoint: args[1],
      body: input ? requestBody(input) : null,
    }));
}

import { errorCode, type Result } from "@whaleshark/protocol";
import type { Forge, ForgeRepository, ForgeWriteRequest } from "./forge.ts";
import { withFooter } from "./forge-bodies.ts";
import { pathOf, record } from "./forge-github-fields.ts";
import {
  checkedItem,
  commentSubject,
  issueAssignees,
  issueId,
  issueLabels,
  issueMilestone,
  metadataFailure,
  subIssues,
  summary,
} from "./forge-github-issue.ts";
import { comment, commentBody, invalid, number, sameRepository, time } from "./forge-github-map.ts";
import { GitHubReads } from "./forge-github-reads.ts";
import { approvalTarget } from "./forge-github-approval.ts";
import { readRunSummary, runAccess } from "./forge-github-runs.ts";
import { validRunId } from "./forge-github-runs-map.ts";
import type { Mutation } from "./forge-run.ts";
import { changedDestination, checkLogin } from "./forge-write.ts";
import { MethodError } from "./method-error.ts";

const addComment = `mutation AddComment($input:AddCommentInput!) {
  addComment(input:$input) { commentEdge { node {
    id body author { login } createdAt updatedAt viewerCanUpdate repository { nameWithOwner }
  } } }
}`;

function labelQuery(labels: string[]) {
  const variables = labels.map((_, i) => "$l" + i + ":String!");
  const fields = labels.map((_, i) => `l${i}: label(name:$l${i}) { name }`);
  return `query IssueLabels($owner:String!,$name:String!,${variables.join(",")}) {
    repository(owner:$owner,name:$name) { nameWithOwner ${fields.join(" ")} }
  }`;
}

export function afterChange(error: unknown, outcome: string): never {
  if (error instanceof MethodError)
    throw new MethodError(error.code, outcome + " " + error.message);
  throw error;
}

function changedIssue(data: Record<string, unknown>, outcome: string) {
  try {
    return summary(data);
  } catch (error) {
    afterChange(error, outcome + " Load it again.");
  }
}

export abstract class GitHubWrites extends GitHubReads {
  abstract readonly cache: Forge["cache"];
  abstract account(...args: Parameters<Forge["account"]>): ReturnType<Forge["account"]>;

  protected mutation(
    repo: ForgeRepository,
    request: Pick<ForgeWriteRequest, "login">,
    method: Mutation["method"],
    status: Mutation["status"],
    empty = false,
  ): Mutation {
    return {
      method,
      status,
      empty,
      beforeSpawn: () => {
        if (this.cache.login !== request.login) changedDestination();
      },
      invalidate: () => this.cache.invalidate(repo),
    };
  }

  #item(repo: ForgeRepository, n: number, request: ForgeWriteRequest, allowPull = false) {
    const path = pathOf(repo);
    return this.runner.api(
      request,
      allowPull ? "commentTarget" : "issueTarget",
      path + "/issues/" + number(n),
      (json) => checkedItem(json, path, n, allowPull).data,
    );
  }

  async #labels(repo: ForgeRepository, labels: string[], request: ForgeWriteRequest) {
    if (!labels.length) return;
    const variables = {
      owner: repo.owner,
      name: repo.name,
      ...Object.fromEntries(labels.map((name, i) => ["l" + i, name])),
    };
    await this.runner.api(
      request,
      "issueLabels",
      "graphql",
      (json) => {
        const repository = record(record(record(json).data).repository);
        if (!sameRepository(repo, repository)) invalid();
        for (const [i, name] of labels.entries()) {
          const found = repository["l" + i];
          if (found === null)
            throw new MethodError(
              errorCode.forgeFailed,
              "A selected label does not exist in this repository. Load the labels again.",
            );
          const actual = record(found).name;
          if (typeof actual !== "string" || actual.toLowerCase() !== name.toLowerCase()) invalid();
        }
      },
      { query: labelQuery(labels), variables },
    );
  }

  async createIssue(
    repo: ForgeRepository,
    input: Parameters<Forge["createIssue"]>[1],
    request: ForgeWriteRequest,
  ) {
    const path = pathOf(repo);
    const { parent, ...fields } = input;
    await this.#labels(repo, input.labels, request);
    const { data, number: n } = await this.runner.api(
      request,
      "createIssue",
      path + "/issues",
      (json) => checkedItem(json, path),
      fields,
      this.mutation(repo, request, "POST", 201),
    );
    const result: Result<"forge.createIssue"> = {
      issue: changedIssue(data, `Created issue #${n}.`),
    };
    const failed = metadataFailure(data, fields);
    if (failed) result.metadataFailed = failed;
    if (parent !== null) {
      try {
        if (parent === n)
          throw new MethodError(errorCode.forgeFailed, "An issue cannot be its own parent.");
        const id = issueId(data);
        if (!request.writeGuard) await checkLogin(this, request);
        else request.writeGuard.outcome.status = undefined;
        await this.#item(repo, parent, request);
        await this.#link(repo, parent, id, request, false);
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        result.parentFailed = request.writeGuard
          ? (request.writeGuard.outcome.status === "sent"
              ? "The issue was created. The parent link may have been made. Read it again. "
              : "The issue was created. Read the parent link again. ") + error.code
          : "The issue was created. Check the parent link. " + error.message;
      }
    }
    return result;
  }

  #patch(
    repo: ForgeRepository,
    n: number,
    operation: "editIssue" | "setIssueState" | "setLabels" | "setAssignees" | "setMilestone",
    fields: object,
    request: ForgeWriteRequest,
  ) {
    const path = pathOf(repo);
    return this.runner.api(
      request,
      operation,
      path + "/issues/" + number(n),
      (json) => checkedItem(json, path, n).data,
      fields,
      this.mutation(repo, request, "PATCH", 200),
    );
  }

  async #checkVersion(
    repo: ForgeRepository,
    n: number,
    request: ForgeWriteRequest,
    expectedUpdatedAt?: number,
  ) {
    const current = await this.#item(repo, n, request);
    if (expectedUpdatedAt !== undefined && time(current.updated_at) !== expectedUpdatedAt)
      throw new MethodError(
        errorCode.forgeConflict,
        "This issue changed on GitHub since you opened it. Load it again, then make your change.",
      );
  }

  async editIssue(
    repo: ForgeRepository,
    n: number,
    { expectedUpdatedAt, ...fields }: Parameters<Forge["editIssue"]>[2],
    request: ForgeWriteRequest,
  ) {
    await this.#checkVersion(repo, n, request, expectedUpdatedAt);
    const data = await this.#patch(repo, n, "editIssue", fields, request);
    return changedIssue(data, "Edited the issue.");
  }

  async setIssueState(
    repo: ForgeRepository,
    n: number,
    { state, reason = "completed", duplicateOf, comment }: Parameters<Forge["setIssueState"]>[2],
    request: ForgeWriteRequest,
  ) {
    await this.#item(repo, n, request);
    const duplicate_issue_id =
      duplicateOf === undefined ? undefined : issueId(await this.#item(repo, duplicateOf, request));
    const fields =
      state === "open"
        ? { state }
        : { state, state_reason: reason.replace("-", "_"), duplicate_issue_id };
    if (comment !== undefined) await this.addComment(repo, n, comment, request);
    try {
      if (comment !== undefined) await checkLogin(this, request);
      const data = await this.#patch(repo, n, "setIssueState", fields, request);
      return changedIssue(data, "Changed the issue state.");
    } catch (error) {
      if (comment !== undefined) afterChange(error, "Commented.");
      throw error;
    }
  }

  async addComment(repo: ForgeRepository, n: number, body: string, request: ForgeWriteRequest) {
    const item = await this.#item(repo, n, request, !request.writeGuard);
    if (request.pullRequestOnly && !item.pull_request) changedDestination();
    const input = { subjectId: commentSubject(item), body: withFooter(body) };
    return this.runner.api(
      request,
      "addComment",
      "graphql",
      (json) => {
        const payload = record(record(record(json).data).addComment);
        const node = record(record(payload.commentEdge).node);
        if (!sameRepository(repo, node.repository)) invalid();
        return { ...comment(node), ...commentBody(node.body) };
      },
      { query: addComment, variables: { input } },
      this.mutation(repo, request, "POST", 200),
    );
  }

  async #replace<T>(
    repo: ForgeRepository,
    n: number,
    operation: "setLabels" | "setAssignees" | "setMilestone",
    fields: Parameters<typeof metadataFailure>[1],
    parse: (data: Record<string, unknown>) => T,
    request: ForgeWriteRequest,
    expectedUpdatedAt?: number,
  ) {
    await this.#checkVersion(repo, n, request, expectedUpdatedAt);
    if (fields.labels) await this.#labels(repo, fields.labels, request);
    const data = await this.#patch(repo, n, operation, fields, request);
    try {
      const failure = metadataFailure(data, fields);
      if (!failure) return parse(data);
      throw new MethodError(errorCode.forgeFailed, failure);
    } catch (error) {
      afterChange(error, "GitHub accepted the request. Load the issue again.");
    }
  }

  setLabels(
    repo: ForgeRepository,
    n: number,
    { labels, expectedUpdatedAt }: Parameters<Forge["setLabels"]>[2],
    request: ForgeWriteRequest,
  ) {
    return this.#replace(repo, n, "setLabels", { labels }, issueLabels, request, expectedUpdatedAt);
  }

  setAssignees(
    repo: ForgeRepository,
    n: number,
    { assignees, expectedUpdatedAt }: Parameters<Forge["setAssignees"]>[2],
    request: ForgeWriteRequest,
  ) {
    return this.#replace(
      repo,
      n,
      "setAssignees",
      { assignees },
      issueAssignees,
      request,
      expectedUpdatedAt,
    );
  }

  setMilestone(
    repo: ForgeRepository,
    n: number,
    { milestone, expectedUpdatedAt }: Parameters<Forge["setMilestone"]>[2],
    request: ForgeWriteRequest,
  ) {
    return this.#replace(
      repo,
      n,
      "setMilestone",
      { milestone },
      issueMilestone,
      request,
      expectedUpdatedAt,
    );
  }

  #link(repo: ForgeRepository, n: number, id: number, request: ForgeWriteRequest, remove: boolean) {
    const path = pathOf(repo);
    const endpoint = path + "/issues/" + number(n) + (remove ? "/sub_issue" : "/sub_issues");
    return this.runner.api(
      request,
      remove ? "removeSubIssue" : "addSubIssue",
      endpoint,
      (json) => subIssues(checkedItem(json, path, n).data),
      { sub_issue_id: id },
      this.mutation(repo, request, remove ? "DELETE" : "POST", 200),
    );
  }

  async #changeLink(
    repo: ForgeRepository,
    n: number,
    child: number,
    request: ForgeWriteRequest,
    remove: boolean,
  ) {
    await this.#item(repo, n, request);
    const id = issueId(await this.#item(repo, child, request));
    return this.#link(repo, n, id, request, remove);
  }

  addSubIssue(repo: ForgeRepository, n: number, child: number, request: ForgeWriteRequest) {
    return this.#changeLink(repo, n, child, request, false);
  }

  removeSubIssue(repo: ForgeRepository, n: number, child: number, request: ForgeWriteRequest) {
    return this.#changeLink(repo, n, child, request, true);
  }

  async #run(
    repo: ForgeRepository,
    id: string,
    action: "rerun" | "rerun-failed-jobs" | "cancel",
    request: ForgeWriteRequest,
    expectedAttempt?: number,
  ) {
    if (!validRunId(id)) throw new MethodError(errorCode.invalidParams, "Use a positive run id.");
    const path = pathOf(repo);
    const endpoint = path + "/actions/runs/" + id;
    const cancel = action === "cancel";
    if (expectedAttempt !== undefined) {
      const current = await readRunSummary(this.runner, path, id, request);
      if (current.attempt !== expectedAttempt)
        throw new MethodError(errorCode.forgeConflict, "The run attempt changed.");
    }
    await this.runner.api(
      request,
      cancel ? "cancelRun" : "rerunRun",
      endpoint + "/" + action,
      () => undefined,
      undefined,
      this.mutation(repo, request, "POST", cancel ? 202 : 201, true),
    );
    try {
      return await readRunSummary(this.runner, path, id, request);
    } catch (error) {
      afterChange(
        error,
        cancel
          ? "GitHub accepted the cancellation. Load the run again."
          : "GitHub accepted the rerun. Load the run again.",
      );
    }
  }

  rerunRun(
    repo: ForgeRepository,
    id: string,
    { failedOnly }: { failedOnly: boolean },
    request: ForgeWriteRequest,
  ) {
    return this.#run(repo, id, failedOnly ? "rerun-failed-jobs" : "rerun", request);
  }

  async approveRun(
    repo: ForgeRepository,
    id: string,
    headCommit: string,
    request: ForgeWriteRequest,
  ) {
    const path = pathOf(repo);
    const { summary, write, source } = await runAccess(this.runner, path, id, request);
    if (!write)
      throw new MethodError(
        errorCode.forgeNoPermission,
        "This GitHub sign-in may not let the run start.",
      );
    if (
      summary.headCommit !== headCommit ||
      !(await approvalTarget(this.runner, path, request, summary, source))
    )
      throw new MethodError(
        errorCode.forgeConflict,
        "The run or pull request changed. Check the latest commit before you let it run.",
      );
    await this.runner.api(
      request,
      "approveRun",
      path + "/actions/runs/" + id + "/approve",
      () => undefined,
      undefined,
      this.mutation(repo, request, "POST", 201, true),
    );
    return summary;
  }

  cancelRun(
    repo: ForgeRepository,
    id: string,
    expectedAttempt: number | undefined,
    request: ForgeWriteRequest,
  ) {
    return this.#run(repo, id, "cancel", request, expectedAttempt);
  }
}

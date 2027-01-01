import { setTimeout as wait } from "node:timers/promises";
import {
  previewStack,
  executeStack,
  stackQuery,
  destinationQuery,
  type StackRemote,
} from "./forge-github-stack-merge.ts";
import {
  type Result,
  errorCode,
  pullRequestSchema,
  type ForgeReviewComment,
  type ForgeMergeMethod,
  type ForgeAutoMerge,
  type ForgeSubmittedReview,
} from "@whaleshark/protocol";
import { withoutAgentCredit } from "./agent-credit.ts";
import type { Forge, ForgeRepository, ForgeWriteRequest } from "./forge.ts";
import { withFooter } from "./forge-bodies.ts";
import { pathOf, record } from "./forge-github-fields.ts";
import {
  canWrite,
  allowedMethods,
  comment,
  commentBody,
  id,
  invalid,
  missing,
  number,
  pullSummary,
  sameRepository,
  time,
} from "./forge-github-map.ts";
import { pullSummaryFields } from "./forge-github-queries.ts";
import { GitHubWrites, afterChange } from "./forge-github-writes.ts";
import { MethodError } from "./method-error.ts";

const pullTarget = `query PullTarget($owner:String!,$name:String!,$number:Int!) {
  repository(owner:$owner,name:$name) {
    nameWithOwner viewerPermission isArchived mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    issueOrPullRequest(number:$number) {
      __typename ... on PullRequest { id number state viewerDidAuthor author { login } headRefOid baseRefName updatedAt }
    }
  }
}`;
const threadTarget = `query ThreadTarget($id:ID!) {
  node(id:$id) { __typename ... on PullRequestReviewThread {
    id pullRequest { id number repository { nameWithOwner } }
  } }
}`;
const mergeText = `query MergeText($owner:String!,$name:String!,$number:Int!,$method:PullRequestMergeMethod!) {
  repository(owner:$owner,name:$name) {
    nameWithOwner pullRequest(number:$number) { id title viewerMergeBodyText(mergeType:$method) }
  }
}`;
const summaryFields = `pullRequest { id repository { nameWithOwner } ${pullSummaryFields} }`;
const autoFields =
  "pullRequest { id number repository { nameWithOwner } autoMergeRequest { mergeMethod } }";
const mutations = {
  addPullRequestReviewThreadReply:
    "comment { id body author { login } createdAt updatedAt viewerCanUpdate pullRequest { number repository { nameWithOwner } } }",
  resolveReviewThread: "thread { id isResolved }",
  unresolveReviewThread: "thread { id isResolved }",
  revertPullRequest: "revertPullRequest { number repository { nameWithOwner } }",
  updatePullRequest: summaryFields,
  markPullRequestReadyForReview: summaryFields,
  convertPullRequestToDraft: summaryFields,
  enablePullRequestAutoMerge: autoFields,
  disablePullRequestAutoMerge: autoFields,
};
type Node = Record<string, unknown>;
type Change = "setDraft" | "setPullRequestState" | "editPullRequest";

function checkedCommit(value: unknown) {
  const result = pullRequestSchema.shape.headCommit.safeParse(value);
  return result.success ? result.data : invalid();
}

function checkHead(current: Node, expectedHead: string) {
  if (checkedCommit(current.headRefOid).toLowerCase() !== expectedHead.toLowerCase())
    throw new MethodError(
      errorCode.forgeConflict,
      "New commits were pushed to this pull request since you opened it. Load it again before you continue.",
    );
}

function lineComment({ path, side, line, startLine, body }: ForgeReviewComment) {
  const position = side === "old" ? "LEFT" : "RIGHT";
  return {
    path,
    side: position,
    line,
    ...(startLine === undefined ? {} : { start_line: startLine, start_side: position }),
    body: withFooter(body),
  };
}

function checkedResponse(json: unknown, path: string) {
  const data = record(json);
  if (
    typeof data.pull_request_url !== "string" ||
    data.pull_request_url.toLowerCase() !== ("https://api.github.com/" + path).toLowerCase()
  )
    invalid();
  return data;
}

function checkedPull(data: Node, repo: ForgeRepository, n: number, pullId: string) {
  const pull = record(data.pullRequest);
  if (pull.id !== pullId || pull.number !== n || !sameRepository(repo, pull.repository)) invalid();
  return pull;
}

function conflict(): never {
  throw new MethodError(
    errorCode.forgeConflict,
    "This thread could not be found on this pull request. Load it again.",
  );
}

export abstract class GitHubPullWrites extends GitHubWrites {
  protected abstract readonly dropAgentCredit: () => boolean;

  #target(repo: ForgeRepository, n: number, request: ForgeWriteRequest, method?: ForgeMergeMethod) {
    const path = pathOf(repo) + "/pulls/" + number(n);
    return this.runner.api(
      request,
      "pullTarget",
      "graphql",
      (json) => {
        const repository = record(record(record(json).data).repository ?? missing());
        const pull = record(repository.issueOrPullRequest ?? missing());
        if (
          !sameRepository(repo, repository) ||
          pull.__typename !== "PullRequest" ||
          pull.number !== n
        )
          missing();
        if (method !== undefined && !allowedMethods(repository).includes(method))
          throw new MethodError(
            errorCode.invalidParams,
            "This repository does not allow the selected merge method.",
          );
        return {
          write: canWrite(repository),
          archived: repository.isArchived === true,
          pull,
          pullRequestId: id(pull.id),
          path,
        };
      },
      { query: pullTarget, variables: { owner: repo.owner, name: repo.name, number: n } },
    );
  }

  /**
   * The text of a merge without the lines that credit an agent. It is what was `given`, also when
   * that is nothing and GitHub's own text needs no change.
   */
  async #mergeText(
    repo: ForgeRepository,
    n: number,
    pullRequestId: string,
    method: ForgeMergeMethod | undefined,
    given: string | undefined,
    stopped: string,
    request: ForgeWriteRequest,
  ) {
    if (!method || method === "rebase" || !this.dropAgentCredit()) return given;
    const rest = given === undefined ? undefined : withoutAgentCredit(given);
    if (rest || (given !== undefined && rest === undefined)) return rest || given;
    const variables = {
      owner: repo.owner,
      name: repo.name,
      number: n,
      method: method.toUpperCase(),
    };
    try {
      return await this.runner.api(
        request,
        "mergeText",
        "graphql",
        (json) => {
          const repository = record(record(record(json).data).repository ?? missing());
          const pull = record(repository.pullRequest ?? missing());
          const { title, viewerMergeBodyText: text } = pull;
          if (
            !sameRepository(repo, repository) ||
            pull.id !== pullRequestId ||
            typeof title !== "string" ||
            typeof text !== "string"
          )
            invalid();
          if (rest === "") return title;
          const own = withoutAgentCredit(text);
          return own === "" ? title : own;
        },
        { query: mergeText, variables },
      );
    } catch (error) {
      afterChange(error, stopped);
    }
  }

  async #thread(repo: ForgeRepository, n: number, threadId: string, request: ForgeWriteRequest) {
    const { pullRequestId } = await this.#target(repo, n, request);
    try {
      await this.runner.api(
        request,
        "threadTarget",
        "graphql",
        (json) => {
          const node = record(record(record(json).data).node ?? conflict());
          if (node.__typename !== "PullRequestReviewThread" || node.id !== threadId) conflict();
          const pull = record(node.pullRequest ?? conflict());
          if (
            pull.id !== pullRequestId ||
            pull.number !== n ||
            !sameRepository(repo, pull.repository ?? conflict())
          )
            conflict();
          id(node.id);
        },
        { query: threadTarget, variables: { id: threadId } },
      );
    } catch (error) {
      if (error instanceof MethodError && error.code === errorCode.notFound) conflict();
      throw error;
    }
  }

  #graph<T>(
    repo: ForgeRepository,
    request: ForgeWriteRequest,
    operation: Change | "revertPullRequest" | "reply" | "setThreadResolved" | "setAutoMerge",
    field: keyof typeof mutations,
    input: object,
    parse: (data: Node) => T,
  ) {
    const name = field[0]!.toUpperCase() + field.slice(1);
    const query = `mutation ${name}($input:${name}Input!) { ${field}(input:$input) { ${mutations[field]} } }`;
    return this.runner.api(
      request,
      operation,
      "graphql",
      (json) => parse(record(record(record(json).data)[field])),
      { query, variables: { input } },
      { ...this.mutation(repo, request, "POST", 200), field },
    );
  }

  async addLineComment(
    repo: ForgeRepository,
    n: number,
    input: Parameters<Forge["addLineComment"]>[2],
    request: ForgeWriteRequest,
  ) {
    const { pull, path } = await this.#target(repo, n, request);
    checkHead(pull, input.commit);
    const commentId = await this.runner.api(
      request,
      "addLineComment",
      path + "/comments",
      (json) => id(checkedResponse(json, path).node_id),
      { ...lineComment(input), commit_id: input.commit },
      this.mutation(repo, request, "POST", 201),
    );
    try {
      return await this.readCommentNode(repo, commentId, n, request);
    } catch (error) {
      afterChange(error, "Posted the line comment. Load the pull request again.");
    }
  }

  async reply(
    repo: ForgeRepository,
    n: number,
    threadId: string,
    body: string,
    request: ForgeWriteRequest,
  ) {
    await this.#thread(repo, n, threadId, request);
    return this.#graph(
      repo,
      request,
      "reply",
      "addPullRequestReviewThreadReply",
      { pullRequestReviewThreadId: threadId, body: withFooter(body) },
      (data) => {
        const node = record(data.comment);
        const pull = record(node.pullRequest);
        if (pull.number !== n || !sameRepository(repo, pull.repository)) invalid();
        return { ...comment(node), ...commentBody(node.body) };
      },
    );
  }

  async review(
    repo: ForgeRepository,
    n: number,
    input: Parameters<Forge["review"]>[2],
    request: ForgeWriteRequest,
  ) {
    const { pull, path } = await this.#target(repo, n, request);
    checkHead(pull, input.commit);
    const event = { approve: "APPROVE", "request-changes": "REQUEST_CHANGES", comment: "COMMENT" }[
      input.event
    ];
    return this.runner.api(
      request,
      "review",
      path + "/reviews",
      (json): ForgeSubmittedReview => {
        const review = checkedResponse(json, path);
        if (checkedCommit(review.commit_id).toLowerCase() !== input.commit.toLowerCase()) invalid();
        const state =
          review.state === "APPROVED"
            ? "approved"
            : review.state === "CHANGES_REQUESTED"
              ? "changes-requested"
              : review.state === "COMMENTED"
                ? "commented"
                : invalid();
        return { state, submittedAt: time(review.submitted_at) };
      },
      {
        commit_id: input.commit,
        event,
        body: withFooter(input.body),
        comments: input.comments.map(lineComment),
      },
      this.mutation(repo, request, "POST", 200),
    );
  }

  async setThreadResolved(
    repo: ForgeRepository,
    n: number,
    threadId: string,
    resolved: boolean,
    request: ForgeWriteRequest,
  ) {
    await this.#thread(repo, n, threadId, request);
    return this.#graph(
      repo,
      request,
      "setThreadResolved",
      resolved ? "resolveReviewThread" : "unresolveReviewThread",
      { threadId },
      (data) => {
        const thread = record(data.thread);
        if (thread.id !== threadId || typeof thread.isResolved !== "boolean") invalid();
        return { id: thread.id, resolved: thread.isResolved };
      },
    );
  }

  async #change(
    repo: ForgeRepository,
    n: number,
    request: ForgeWriteRequest,
    operation: Change,
    fields: {
      title?: string;
      body?: string;
      expectedUpdatedAt?: number;
      draft?: boolean;
      state?: "open" | "closed";
    },
  ) {
    const { pull, pullRequestId } = await this.#target(repo, n, request);
    const { expectedUpdatedAt, draft, state, ...edit } = fields;
    if (expectedUpdatedAt !== undefined && time(pull.updatedAt) !== expectedUpdatedAt)
      throw new MethodError(
        errorCode.forgeConflict,
        "This pull request changed on GitHub since you opened it. Load it again, then make your change.",
      );
    const field =
      draft === undefined
        ? "updatePullRequest"
        : draft
          ? "convertPullRequestToDraft"
          : "markPullRequestReadyForReview";
    const input = { pullRequestId, ...edit, state: state?.toUpperCase() };
    return this.#graph(repo, request, operation, field, input, (data) =>
      pullSummary(checkedPull(data, repo, n, pullRequestId)),
    );
  }

  editPullRequest(
    repo: ForgeRepository,
    n: number,
    input: Parameters<Forge["editPullRequest"]>[2],
    request: ForgeWriteRequest,
  ) {
    return this.#change(repo, n, request, "editPullRequest", input);
  }

  async requestReviews(
    repo: ForgeRepository,
    n: number,
    { reviewers, teams, remove }: Parameters<Forge["requestReviews"]>[2],
    request: ForgeWriteRequest,
  ) {
    const { pull, path, write } = await this.#target(repo, n, request);
    if (pull.state !== "OPEN" || (!write && pull.viewerDidAuthor !== true))
      throw new MethodError(
        errorCode.forgeConflict,
        "You can no longer change review requests on this pull request.",
      );
    const author = pull.author == null ? null : record(pull.author).login;
    if (
      !remove &&
      typeof author === "string" &&
      reviewers.some((login) => login.toLowerCase() === author.toLowerCase())
    )
      throw new MethodError(errorCode.invalidParams, "The author cannot review this pull request.");
    return this.runner.api(
      request,
      "requestReviews",
      path + "/requested_reviewers",
      (json) => {
        const result = record(json);
        if (
          result.number !== n ||
          typeof result.url !== "string" ||
          result.url.toLowerCase() !== ("https://api.github.com/" + path).toLowerCase()
        )
          invalid();
        return { accepted: true as const };
      },
      { reviewers, team_reviewers: teams },
      this.mutation(repo, request, remove ? "DELETE" : "POST", remove ? 200 : 201),
    );
  }

  async revertPullRequest(
    repo: ForgeRepository,
    n: number,
    input: Parameters<Forge["revertPullRequest"]>[2],
    request: ForgeWriteRequest,
  ) {
    const { pull, write, archived, pullRequestId } = await this.#target(repo, n, request);
    if (!write || archived)
      throw new MethodError(
        errorCode.forgeNoPermission,
        "You need write access to revert this pull request.",
      );
    if (pull.state !== "MERGED")
      throw new MethodError(errorCode.forgeConflict, "Only a merged pull request can be reverted.");
    return this.#graph(
      repo,
      request,
      "revertPullRequest",
      "revertPullRequest",
      { pullRequestId, ...input },
      (data) => {
        const created = record(data.revertPullRequest);
        if (!sameRepository(repo, created.repository) || created.number === n) invalid();
        return { number: number(created.number) };
      },
    );
  }

  setDraft(repo: ForgeRepository, n: number, draft: boolean, request: ForgeWriteRequest) {
    return this.#change(repo, n, request, "setDraft", { draft });
  }

  setPullRequestState(
    repo: ForgeRepository,
    n: number,
    state: "open" | "closed",
    request: ForgeWriteRequest,
  ) {
    return this.#change(repo, n, request, "setPullRequestState", { state });
  }

  async updateBranch(
    repo: ForgeRepository,
    n: number,
    expectedHead: string,
    request: ForgeWriteRequest,
  ) {
    const { pull, path } = await this.#target(repo, n, request);
    checkHead(pull, expectedHead);
    return this.runner.api(
      request,
      "updateBranch",
      path + "/update-branch",
      () => ({ accepted: true as const }),
      { expected_head_sha: expectedHead },
      this.mutation(repo, request, "PUT", 202, true),
    );
  }

  #stack(repo: ForgeRepository, initial: ForgeWriteRequest): StackRemote {
    let request = initial;
    return {
      repo,
      login: initial.login,
      beginStep: () => {
        request = this.runner.stackStep(initial);
      },
      wait: () => wait(1000, undefined, { signal: request.signal }),
      read: (number, cursor) =>
        this.runner.api(request, "stackPath", "graphql", (json) => json, {
          query: stackQuery,
          variables: { owner: repo.owner, name: repo.name, number, cursor },
        }),
      destination: (branch) =>
        this.runner.api(request, "stackPath", "graphql", (json) => json, {
          query: destinationQuery,
          variables: { owner: repo.owner, name: repo.name, branch, ref: "refs/heads/" + branch },
        }),
      merge: async (layer, base) => {
        await this.merge(
          repo,
          layer.number,
          { method: "merge", expectedHead: layer.headCommit, expectedBase: base },
          request,
        );
      },
      retarget: (layer, base) =>
        this.runner.api(
          request,
          "retarget",
          pathOf(repo) + "/pulls/" + layer.number,
          (json) => {
            const changed = record(json);
            const target = record(changed.base);
            const head = record(changed.head);
            if (
              changed.number !== layer.number ||
              changed.state !== "open" ||
              target.ref !== base ||
              head.ref !== layer.head ||
              head.sha !== layer.headCommit ||
              !sameRepository(repo, { nameWithOwner: record(target.repo).full_name })
            )
              invalid();
          },
          { base },
          this.mutation(repo, request, "PATCH", 200),
        ),
    };
  }

  previewStackMerge(repo: ForgeRepository, n: number, request: ForgeWriteRequest) {
    return previewStack(this.#stack(repo, request), n);
  }

  mergeStack(
    repo: ForgeRepository,
    n: number,
    plan: Result<"forge.previewStackMerge">,
    request: ForgeWriteRequest,
  ) {
    return executeStack(this.#stack(repo, request), n, plan);
  }

  async merge(
    repo: ForgeRepository,
    n: number,
    { method, expectedBase, expectedHead, title, message }: Parameters<Forge["merge"]>[2],
    request: ForgeWriteRequest,
  ) {
    const { pull, path, pullRequestId } = await this.#target(repo, n, request, method);
    checkHead(pull, expectedHead);
    if (
      (expectedBase !== undefined && pull.baseRefName !== expectedBase) ||
      (request.writeGuard && pull.baseRefName !== request.writeGuard.expectedBase)
    )
      throw new MethodError(errorCode.forgeConflict, "The base changed.");
    const text = await this.#mergeText(
      repo,
      n,
      pullRequestId,
      method,
      message,
      "Nothing was merged, because GitHub did not say what the message would be.",
      request,
    );
    return this.runner.api(
      request,
      "merge",
      path + "/merge",
      (json) => {
        const { merged, sha } = record(json);
        if (merged !== true) invalid();
        return { merged, commit: sha == null ? null : checkedCommit(sha) } as const;
      },
      { sha: expectedHead, merge_method: method, commit_title: title, commit_message: text },
      this.mutation(repo, request, "PUT", 200),
    );
  }

  async setAutoMerge(
    repo: ForgeRepository,
    n: number,
    { enabled, expectedHead, method }: Parameters<Forge["setAutoMerge"]>[2],
    request: ForgeWriteRequest,
  ) {
    const { pull, pullRequestId } = await this.#target(repo, n, request, method);
    if (enabled) checkHead(pull, expectedHead);
    const commitBody = await this.#mergeText(
      repo,
      n,
      pullRequestId,
      enabled ? method : undefined,
      undefined,
      "Automatic merging was not turned on, because GitHub did not say what the message would be.",
      request,
    );
    const input = {
      pullRequestId,
      commitBody,
      expectedHeadOid: expectedHead,
      mergeMethod: method?.toUpperCase(),
    };
    return this.#graph(
      repo,
      request,
      "setAutoMerge",
      enabled ? "enablePullRequestAutoMerge" : "disablePullRequestAutoMerge",
      input,
      (data): ForgeAutoMerge => {
        const auto = checkedPull(data, repo, n, pullRequestId).autoMergeRequest;
        if (auto === null) return { enabled: false, method: null };
        const actual = record(auto).mergeMethod;
        return {
          enabled: true,
          method:
            actual === "MERGE"
              ? "merge"
              : actual === "SQUASH"
                ? "squash"
                : actual === "REBASE"
                  ? "rebase"
                  : invalid(),
        };
      },
    );
  }
}

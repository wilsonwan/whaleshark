import {
  errorCode,
  forgeCommentText,
  type ForgeIssueFilter,
  type ForgePullRequestFilter,
  type ForgeThread,
  type Result,
} from "@whaleshark/protocol";
import type { ForgeRepository, ForgeRequest, PullRequest, Checks, ForgePage } from "./forge.ts";
import { pullChain } from "./forge-github-chain.ts";
import { readWatch } from "./forge-github-watch.ts";
import { fillBodies } from "./forge-bodies.ts";
import { pathOf, record } from "./forge-github-fields.ts";
import {
  canWrite,
  team,
  commentBody,
  comment,
  conversation,
  count,
  invalid,
  issueDetail,
  closingIssues,
  closingPullRequests,
  issueSummary,
  label,
  milestone,
  missing,
  next,
  nodes,
  person,
  pullDetail,
  pullSummary,
  sameRepository,
  startFields,
  thread,
} from "./forge-github-map.ts";
import { queries, searchText } from "./forge-github-queries.ts";
import type { GhRunner } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

type Node = Record<string, unknown>;
type Operation = Parameters<GhRunner["api"]>[1];

function location({ owner, name }: ForgeRepository) {
  return { owner, name };
}

function item(data: Node, number: number, kind: "Issue" | "PullRequest") {
  const repo = record(data.repository ?? missing());
  const value = record(repo.issueOrPullRequest ?? missing());
  if (value.__typename !== kind) {
    if (value.__typename !== "Issue" && value.__typename !== "PullRequest") invalid();
    const other = kind === "Issue" ? "a pull request" : "an issue";
    throw new MethodError(errorCode.notFound, `#${number} is ${other}.`);
  }
  if (value.number !== number) invalid();
  const write = canWrite(repo);
  return { repo, value, write };
}

export abstract class GitHubReads {
  protected readonly runner: GhRunner;
  constructor(runner: GhRunner) {
    this.runner = runner;
  }

  restoreRateLimit(until: number) {
    this.runner.restoreRateLimit(until);
  }
  watchState(...args: Parameters<import("./forge.ts").Forge["watchState"]>) {
    return readWatch(this.runner, ...args);
  }

  protected abstract fullChecks(
    repository: ForgeRepository,
    request: ForgeRequest,
    pull: Omit<PullRequest, "checks">,
  ): Promise<Checks>;

  #query<T>(
    request: ForgeRequest,
    operation: Operation,
    query: string,
    variables: object,
    parse: (data: Node) => T,
  ) {
    return this.runner.api(
      request,
      operation,
      "graphql",
      (json) => parse(record(record(json).data)),
      { query, variables },
    );
  }

  listIssues(
    repository: ForgeRepository,
    filter: ForgeIssueFilter,
    cursor: string | null,
    limit: number,
    request: ForgeRequest,
  ) {
    return this.#search(repository, filter, cursor, limit, request, "issue", issueSummary);
  }

  listPullRequests(
    repository: ForgeRepository,
    filter: ForgePullRequestFilter,
    cursor: string | null,
    limit: number,
    request: ForgeRequest,
  ) {
    return this.#search(repository, filter, cursor, limit, request, "pr", pullSummary);
  }

  #search<T>(
    repository: ForgeRepository,
    filter: ForgePullRequestFilter,
    after: string | null,
    limit: number,
    request: ForgeRequest,
    kind: "issue" | "pr",
    map: (data: Node) => T,
  ): Promise<ForgePage<T>> {
    const query = searchText(repository, kind, filter);
    return this.#query(
      request,
      kind === "issue" ? "listIssues" : "listPullRequests",
      queries.search(kind === "issue"),
      { query, limit, after },
      (data) => {
        const search = record(data.search);
        const results: unknown = search.nodes;
        if (!Array.isArray(results) || results.length > limit) invalid();
        const items: T[] = [];
        for (const result of results) {
          try {
            const node = record(result);
            if (sameRepository(repository, node.repository)) items.push(map(node));
          } catch (error) {
            if (!(error instanceof MethodError)) throw error;
          }
        }
        return {
          items,
          total: count(search.issueCount),
          next: next(search),
          unreadable: results.length - items.length,
        };
      },
    );
  }

  #loadBodies(request: ForgeRequest, operation: Operation) {
    return (ids: string[]) =>
      this.#query(request, operation, queries.bodies, { ids }, (data) => {
        const values = nodes(data, ids.length);
        if (values.length !== ids.length) invalid();
        return values.map((value, index) => {
          if (value.id !== ids[index]) invalid();
          return commentBody(value.body);
        });
      });
  }

  async readIssue(repository: ForgeRepository, number: number, request: ForgeRequest) {
    const issue = await this.#query(
      request,
      "readIssue",
      queries.issue,
      { ...location(repository), number },
      (data) => {
        const { value, write } = item(data, number, "Issue");
        return {
          ...issueDetail(value, write, repository),
          ...closingPullRequests(value.closedByPullRequestsReferences, repository),
        };
      },
    );
    await fillBodies(issue, this.#loadBodies(request, "readIssue"));
    return issue;
  }

  async readPullRequestFull(repository: ForgeRepository, number: number, request: ForgeRequest) {
    const variables = { ...location(repository), number };
    const { detail, chain } = await this.#query(
      request,
      "readPullRequestFull",
      queries.pull,
      variables,
      (data) => {
        const { repo, value, write } = item(data, number, "PullRequest");
        return {
          chain: pullChain(repo, value, request.scrub),
          detail: {
            ...pullDetail(value, repo, write, request.scrub),
            ...closingIssues(value.closingIssuesReferences, repository),
          },
        };
      },
    );
    const checks = await this.fullChecks(repository, request, detail);
    const unresolved: ForgeThread[] = [];
    const resolved: ForgeThread[] = [];
    let after: string | null = null;
    do {
      const lookup = chain?.lookup();
      const page: string | null = await this.#query(
        request,
        "readPullRequestFull",
        queries.threads(lookup?.declarations, lookup?.selection),
        { ...variables, after, ...lookup?.variables },
        (data) => {
          lookup?.read(record(data.repository));
          const connection = record(record(data.repository).pullRequest).reviewThreads;
          for (const value of nodes(connection, 100)) {
            const group = value.isResolved === true ? resolved : unresolved;
            if (unresolved.length + resolved.length >= 100) {
              detail.threadsMore = true;
              if (group === resolved || unresolved.length >= 100) continue;
              resolved.pop();
            }
            group.push(thread(value));
          }
          return next(connection);
        },
      );
      if (page && unresolved.length === 100) detail.threadsMore = true;
      after = page;
    } while (after && unresolved.length < 100);
    for (let lookup = chain?.lookup(); lookup; lookup = chain?.lookup()) {
      const data = await this.#query(
        request,
        "readPullRequestFull",
        queries.chain(lookup.declarations, lookup.selection),
        { ...location(repository), ...lookup.variables },
        (result) => record(result.repository),
      );
      lookup.read(data);
    }
    const pull = { ...detail, ...chain?.result(), checks, threads: [...unresolved, ...resolved] };
    await fillBodies(pull, this.#loadBodies(request, "readPullRequestFull"), pull.reviews);
    return {
      ...pull,
      reviews: pull.reviews.map(({ author, state, submittedAt, body, cut }) => ({
        author,
        state,
        submittedAt,
        body: forgeCommentText(body),
        cut,
      })),
    };
  }

  protected changedFileCount(repository: ForgeRepository, number: number, request: ForgeRequest) {
    return this.#query(
      request,
      "listChangedFiles",
      queries.changedFiles,
      { ...location(repository), number },
      (data) => count(item(data, number, "PullRequest").value.changedFiles),
    );
  }

  async readStartItem(
    repository: ForgeRepository,
    kind: "issue" | "pullRequest",
    number: number,
    request: ForgeRequest,
  ) {
    const issue = kind === "issue";
    const fields = await this.#query(
      request,
      "readStartItem",
      queries.start(issue),
      { ...location(repository), number },
      (data) => startFields(repository, item(data, number, issue ? "Issue" : "PullRequest").value),
    );
    if (!("head" in fields)) return fields;
    return { ...fields, checks: await this.fullChecks(repository, request, fields) };
  }

  async listComments(
    repository: ForgeRepository,
    number: number,
    after: string | null,
    request: ForgeRequest,
  ) {
    const page = await this.#query(
      request,
      "listComments",
      queries.comments,
      { ...location(repository), number, after },
      (data) => {
        const repo = record(data.repository ?? missing());
        return conversation(record(repo.issueOrPullRequest ?? missing()).comments);
      },
    );
    await fillBodies(page, this.#loadBodies(request, "listComments"));
    return page;
  }

  readComment(repository: ForgeRepository, id: string, request: ForgeRequest) {
    return this.readCommentNode(repository, id, undefined, request);
  }

  protected readCommentNode(
    repository: ForgeRepository,
    id: string,
    pullNumber: number | undefined,
    request: ForgeRequest,
  ) {
    const query = pullNumber === undefined ? queries.comment : queries.postedComment;
    return this.#query(request, "readComment", query, { id }, (data) => {
      const value = record(data.node ?? missing());
      if (
        value.id !== id ||
        !value.repository ||
        !sameRepository(repository, value.repository) ||
        (pullNumber !== undefined && record(value.pullRequest ?? missing()).number !== pullNumber)
      )
        missing();
      return { ...comment(value), ...commentBody(value.body) };
    });
  }

  async listChoices(
    repository: ForgeRepository,
    request: ForgeRequest,
    reviewers = false,
    after?: string,
    teamOffset = 0,
  ) {
    let organization = teamOffset > 0;
    const result: Result<"forge.choices"> = {
      labels: { items: [], more: false },
      milestones: { items: [], more: false },
      assignable: { items: [], more: false },
    };
    let labels: string | null = null;
    let people: string | null = after || null;
    for (let i = 0; i < 5; i++) {
      const first = i === 0 && after === undefined;
      const getLabels = first || !!labels;
      const getPeople = first || !!people;
      if (!getLabels && !getPeople) break;
      await this.#query(
        request,
        "listChoices",
        queries.choices,
        { ...location(repository), labels, people, getLabels, getPeople, first },
        (data) => {
          const repo = record(data.repository ?? missing());
          if (first && reviewers) organization = record(repo.owner).__typename === "Organization";
          if (first)
            for (const group of [repo.open, repo.closed]) {
              result.milestones.items.push(...nodes(group, 100).map(milestone));
              if (next(group)) result.milestones.more = true;
            }
          if (getLabels) {
            result.labels.items.push(...nodes(repo.labels, 100).map(label));
            labels = next(repo.labels);
          }
          if (getPeople) {
            result.assignable.items.push(...nodes(repo.assignableUsers, 100).map(person));
            people = next(repo.assignableUsers);
          }
        },
      );
    }
    if (organization) {
      try {
        result.teams = { items: [], more: false };
        for (let page = teamOffset + 1; page <= teamOffset + 5; page++) {
          const groups = await this.runner.api(
            request,
            "listChoices",
            pathOf(repository) + "/teams?per_page=100&page=" + page,
            (json) => (Array.isArray(json) && json.length <= 100 ? json.map(team) : invalid()),
          );
          result.teams.items.push(...groups);
          result.teams.more = groups.length === 100;
          if (groups.length < 100) break;
        }
      } catch (error) {
        if (
          !(error instanceof MethodError) ||
          (error.code !== errorCode.forgeNoPermission && error.code !== errorCode.notFound)
        )
          throw error;
        delete result.teams;
      }
    }
    result.labels.more = !!labels;
    result.assignable.more = !!people;
    if (reviewers && people) result.next = people;
    return result;
  }
}

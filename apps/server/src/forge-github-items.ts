import { errorCode } from "@whaleshark/protocol";
import type {
  Check,
  Checks,
  ForgeItem,
  ForgeRepository,
  ForgeRequest,
  ItemReading,
  PullDetails,
  PullRequest,
  PullStack,
} from "./forge.ts";
import { address, pathOf, record, text, validName, validOwner } from "./forge-github-fields.ts";
import {
  basicPull,
  checkBucket,
  checkCounts,
  count,
  invalid,
  mergeState,
  missing,
  nodes,
  nullable,
  number,
  related,
  reviewDecision,
  time,
} from "./forge-github-map.ts";
import { checkLink, runResult } from "./forge-github-runs-map.ts";
import type { GhRunner } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

type Node = Record<string, unknown>;

const itemsAtOnce = 10;
const stackRetryMs = 60 * 60_000;
const checksAtOnce = 100;
const maxLayers = 50;

export const detailFields = `isCrossRepository reviewDecision mergeStateStatus
  autoMergeRequest { enabledAt } isInMergeQueue
  reviewRequests(first:100) { nodes { requestedReviewer { ... on User { login } } } }`;
const stackFields = `stack { number size baseRefName
  entries(first:${maxLayers}) { nodes { position pullRequest { number state } } } }`;
const pullFields = `number title url state isDraft headRefName baseRefName headRefOid ${detailFields}
  commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:${checksAtOnce}) {
    checkRunCountsByState { state count } statusContextCountsByState { state count }
    nodes { __typename
      ... on CheckRun { name status conclusion startedAt completedAt url detailsUrl
        checkSuite { app { slug } } }
      ... on StatusContext { context state createdAt targetUrl }
    }
  } } } } }`;

function itemsQuery(size: number, stacks: boolean) {
  const indexes = Array.from({ length: size }, (_, index) => index);
  return `query Items(${indexes.map((i) => `$o${i}:String!, $n${i}:String!, $i${i}:Int!`).join(", ")}) {
    viewer { login }
    ${indexes
      .map(
        (i) => `item${i}: repository(owner:$o${i}, name:$n${i}) {
          issueOrPullRequest(number:$i${i}) { __typename
            ... on Issue { number title url state }
            ... on PullRequest { ...Pull }
          }
        }`,
      )
      .join("\n")}
  }
  fragment Pull on PullRequest { ${pullFields} ${stacks ? stackFields : ""} }`;
}

function stackOf(value: unknown): PullStack | null {
  if (value === null) return null;
  const stack = record(value);
  const entries = nodes(stack.entries, maxLayers)
    .filter((entry) => entry.pullRequest !== null)
    .map((entry) => {
      const pull = record(entry.pullRequest);
      return {
        position: number(entry.position),
        number: number(pull.number),
        open: pull.state === "OPEN",
      };
    })
    .toSorted((a, b) => a.position - b.position);
  return {
    number: number(stack.number),
    size: number(stack.size),
    base: text(stack.baseRefName, 255, true),
    entries: entries.map(({ number, open }) => ({ number, open })),
  };
}

export function pullDetails(data: Node, viewer: unknown): PullDetails {
  const login = nullable(viewer, record)?.login;
  const { reviewRequests: requests, autoMergeRequest, isInMergeQueue } = data;
  return {
    mergeable: mergeState(data.mergeStateStatus),
    review: reviewDecision(data.reviewDecision),
    ...(typeof data.isCrossRepository === "boolean" && { fromFork: data.isCrossRepository }),
    ...(typeof login === "string" &&
      requests != null && {
        reviewRequested: nodes(requests, 100).some(
          ({ requestedReviewer }) => nullable(requestedReviewer, record)?.login === login,
        ),
      }),
    ...((autoMergeRequest !== undefined || isInMergeQueue !== undefined) && {
      landing: autoMergeRequest != null || isInMergeQueue === true,
    }),
    ...(data.stack !== undefined && { stack: nullable(data.stack, stackOf) }),
  };
}

function check(node: Node, path: string, scrub: ForgeRequest["scrub"]): Check {
  if (node.__typename === "StatusContext") {
    if (typeof node.state !== "string") invalid();
    const state = checkBucket(node.state);
    return {
      name: text(node.context, 200, false, scrub),
      state,
      url: address(node.targetUrl),
      result: state === "pending" ? null : state,
      startedAt: null,
      completedAt: state === "pending" ? null : nullable(node.createdAt, time),
    };
  }
  if (node.__typename !== "CheckRun") invalid();
  const { status, conclusion, name, url, detailsUrl, checkSuite, startedAt, completedAt } = node;
  const word = status === "COMPLETED" ? conclusion : status;
  if (typeof word !== "string") invalid();
  const done = status === "COMPLETED";
  return {
    name: text(name, 200, false, scrub),
    state: checkBucket(word),
    url: address(url),
    result: done ? nullable(word.toLowerCase(), runResult) : null,
    startedAt: nullable(startedAt, time),
    completedAt: done ? nullable(completedAt, time) : null,
    ...checkLink(
      path,
      nullable(checkSuite, record)?.app,
      url,
      detailsUrl,
      word === "ACTION_REQUIRED",
    ),
  };
}

const checkOrder = { failed: 0, pending: 1, passed: 2, skipped: 2 };

function checksOf(data: Node, path: string, scrub: ForgeRequest["scrub"]): Checks {
  const checks = checkCounts(data);
  const { counts } = checks;
  const rollup = record(nodes(data.commits, 1)[0]?.commit).statusCheckRollup;
  const items = rollup
    ? nodes(record(rollup).contexts, checksAtOnce).map((node) => check(node, path, scrub))
    : [];
  const total = counts.passed + counts.failed + counts.pending + counts.skipped;
  return {
    ...checks,
    items: items.toSorted((a, b) => checkOrder[a.state] - checkOrder[b.state]),
    truncated: total > items.length,
  };
}

/** Whether a failed or pending check is counted but not among the ones read. */
function hidesChecks({ counts, items, truncated }: Checks) {
  if (!truncated) return false;
  const failed = items.filter(({ state }) => state === "failed").length;
  if (failed < Math.min(checksAtOnce, counts.failed)) return true;
  const pending = items.filter(({ state }) => state === "pending").length;
  return failed + pending < Math.min(checksAtOnce, counts.failed + counts.pending);
}

function missingStacks(errors: unknown) {
  return (
    Array.isArray(errors) &&
    errors.some((error) => {
      const { extensions, message } = record(error);
      const field = nullable(extensions, record)?.fieldName;
      return field === "stack" || (typeof message === "string" && /Field 'stack'/.test(message));
    })
  );
}

function itemError(errors: unknown, key: string) {
  if (!Array.isArray(errors)) return undefined;
  const found = errors.map(record).find(({ path }) => Array.isArray(path) && path[0] === key);
  if (!found) return undefined;
  if (found.type === "FORBIDDEN")
    return new MethodError(
      errorCode.forgeNoPermission,
      "This GitHub sign-in may not do that in this repository.",
    );
  if (found.type === "NOT_FOUND") return undefined;
  return new MethodError(errorCode.forgeFailed, "GitHub could not read this item.");
}

export function gitHubItem(url: string): ForgeItem | null {
  const match =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/(?:pull|pulls|issues)\/([1-9][0-9]{0,9})(?:[/?#]\S*)?$/i.exec(
      url.trim(),
    );
  if (!match) return null;
  const [, owner, name, digits] = match as unknown as [string, string, string, string];
  const number = Number(digits);
  if (!validOwner(owner) || !validName(name) || number >= 2 ** 31) return null;
  return { repository: { host: "github.com", owner, name }, number };
}

type FullChecks = (
  repository: ForgeRepository,
  request: ForgeRequest,
  pull: Omit<PullRequest, "checks">,
) => Promise<Checks>;

export class GitHubItems {
  #runner: GhRunner;
  #clock: SessionClock;
  #fullChecks: FullChecks;
  #stacksAgainAt = 0;

  constructor(runner: GhRunner, clock: SessionClock, fullChecks: FullChecks) {
    this.#runner = runner;
    this.#clock = clock;
    this.#fullChecks = fullChecks;
  }

  async read(items: readonly ForgeItem[], request: ForgeRequest) {
    const parts: ForgeItem[][] = [];
    for (let i = 0; i < items.length; i += itemsAtOnce) parts.push(items.slice(i, i + itemsAtOnce));
    const answers = await Promise.all(
      parts.map(async (part) => {
        try {
          return await this.#part(part, request);
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          return part.map(() => error);
        }
      }),
    );
    return answers.flat();
  }

  async #ask(part: readonly ForgeItem[], request: ForgeRequest, stacks: boolean) {
    const variables = Object.fromEntries(
      part.flatMap(({ repository: { owner, name }, number }, i): [string, string | number][] => [
        ["o" + i, owner],
        ["n" + i, name],
        ["i" + i, number],
      ]),
    );
    return this.#runner.api(request, "readItems", "graphql", record, {
      query: itemsQuery(part.length, stacks),
      variables,
    });
  }

  async #part(part: readonly ForgeItem[], request: ForgeRequest) {
    for (const { repository } of part) pathOf(repository);
    const stacks = this.#clock.now() >= this.#stacksAgainAt;
    let answer = await this.#ask(part, request, stacks);
    if (stacks && missingStacks(answer.errors)) {
      this.#stacksAgainAt = this.#clock.now() + stackRetryMs;
      answer = await this.#ask(part, request, false);
    }
    if (answer.data == null)
      throw new MethodError(errorCode.forgeFailed, "GitHub could not read these items.");
    const data = record(answer.data);
    return Promise.all(
      part.map(async (item, index): Promise<ItemReading | MethodError> => {
        const key = "item" + index;
        const failed = itemError(answer.errors, key);
        if (failed) return failed;
        try {
          return await this.#item(item, data[key], data.viewer, request);
        } catch (error) {
          if (error instanceof MethodError) return error;
          throw error;
        }
      }),
    );
  }

  async #item(
    item: ForgeItem,
    value: unknown,
    viewer: unknown,
    request: ForgeRequest,
  ): Promise<ItemReading> {
    const node = record(record(value ?? missing()).issueOrPullRequest ?? missing());
    if (count(node.number) !== item.number) invalid();
    if (node.__typename === "Issue") {
      const issue = {
        ...related(node),
        title: text(node.title, 300, false, request.scrub),
        url: address(node.url),
      };
      return { kind: "issue", issue };
    }
    if (node.__typename !== "PullRequest") invalid();
    const pull = basicPull(node, request.scrub);
    const checks = checksOf(node, pathOf(item.repository), request.scrub);
    return {
      kind: "pullRequest",
      pull: {
        ...pull,
        checks: hidesChecks(checks)
          ? await this.#fullChecks(item.repository, request, pull)
          : checks,
      },
      details: pullDetails(node, viewer),
    };
  }
}

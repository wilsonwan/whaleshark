import {
  errorCode,
  type ForgeComment,
  type ForgeIssue,
  type ForgeIssueSummary,
  type ForgeLabel,
  type ForgeMilestone,
  type ForgePerson,
  type ForgeThread,
} from "@whaleshark/protocol";
import type { ForgeRepository, UnlinkedPull, UnlinkedPullFull } from "./forge.ts";
import {
  address,
  loginSchema,
  pullRequest,
  record,
  text,
  unreadable,
} from "./forge-github-fields.ts";
import { hasFooter } from "./forge-bodies.ts";
import { redact } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

type Node = Record<string, unknown>;

export function invalid(): never {
  throw unreadable();
}

export function missing(): never {
  throw new MethodError(
    errorCode.notFound,
    "GitHub has no such issue or pull request, or this sign-in cannot see it.",
  );
}

export function sameRepository(repo: ForgeRepository, value: unknown) {
  const name = record(value).nameWithOwner;
  return (
    typeof name === "string" && name.toLowerCase() === (repo.owner + "/" + repo.name).toLowerCase()
  );
}

export function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}

export function number(value: unknown) {
  const n = count(value);
  return n > 0 && n < 2 ** 31 ? n : invalid();
}

function flag(value: unknown) {
  return typeof value === "boolean" ? value : invalid();
}

export function time(value: unknown) {
  return typeof value === "string" ? count(Date.parse(value)) : invalid();
}

export function nullable<T>(value: unknown, parse: (value: unknown) => T) {
  if (value == null) return null;
  try {
    return parse(value);
  } catch (error) {
    if (error instanceof MethodError) return null;
    throw error;
  }
}

export function nodes(value: unknown, limit: number): Node[] {
  const list: unknown = record(value).nodes;
  if (!Array.isArray(list) || list.length > limit) invalid();
  return list.map(record);
}

export function next(value: unknown) {
  const page = record(record(value).pageInfo);
  if (!flag(page.hasNextPage)) return null;
  const cursor = page.endCursor;
  if (typeof cursor !== "string" || !cursor || cursor.length > 512 || redact(cursor) !== cursor)
    invalid();
  return cursor;
}

export function canWrite(repo: Node) {
  return (
    repo.viewerPermission === "WRITE" ||
    repo.viewerPermission === "MAINTAIN" ||
    repo.viewerPermission === "ADMIN"
  );
}

export function team(value: unknown) {
  const { slug } = record(value);
  return typeof slug === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(slug) ? { slug } : invalid();
}

export function person(value: unknown): ForgePerson {
  const login = loginSchema.safeParse(record(value).login);
  return login.success ? { login: login.data } : invalid();
}

export function label(value: Node): ForgeLabel {
  const { name, color, description } = value;
  return {
    name: text(name, 100),
    color: typeof color === "string" && /^[a-f0-9]{6}$/i.test(color) ? color : null,
    description: typeof description === "string" ? text(description, 200) : null,
  };
}

function state(value: unknown): "open" | "closed" {
  if (value === "OPEN") return "open";
  if (value === "CLOSED") return "closed";
  return invalid();
}

export function milestone(value: unknown): ForgeMilestone {
  const data = record(value);
  return {
    number: number(data.number),
    title: text(data.title, 255),
    state: state(data.state),
    dueOn: nullable(data.dueOn, time),
  };
}

function common(data: Node) {
  const labels = nodes(data.labels, 20).map(label);
  const assignees = nodes(data.assignees, 10).map(person);
  return {
    number: number(data.number),
    author: nullable(data.author, person),
    labels,
    assignees,
    labelsMore: count(record(data.labels).totalCount) > labels.length,
    assigneesMore: count(record(data.assignees).totalCount) > assignees.length,
    milestone: nullable(data.milestone, milestone),
    comments: count(record(data.comments).totalCount),
    createdAt: time(data.createdAt),
    updatedAt: time(data.updatedAt),
  };
}

export function related(value: unknown) {
  const data = record(value);
  return { number: number(data.number), title: text(data.title, 300), state: state(data.state) };
}

export function pullState(data: Node): "open" | "draft" | "merged" | "closed" {
  if (data.state === "MERGED") return "merged";
  return state(data.state) === "closed" ? "closed" : flag(data.isDraft) ? "draft" : "open";
}

export function closingIssues(value: unknown, repository: ForgeRepository) {
  if (value == null) return {};
  const all = nodes(value, 10);
  return {
    closesIssues: all.filter((data) => sameRepository(repository, data.repository)).map(related),
    closesIssuesMore: count(record(value).totalCount) > all.length,
  };
}

export function closingPullRequests(value: unknown, repository: ForgeRepository) {
  if (value == null) return {};
  const all = nodes(value, 10);
  return {
    closedBy: all
      .filter((data) => sameRepository(repository, data.repository))
      .map((data) => ({
        number: number(data.number),
        title: text(data.title, 300),
        state: pullState(data),
      })),
    closedByMore: count(record(value).totalCount) > all.length,
  };
}

export function startFields(repo: ForgeRepository, data: Node) {
  const issue = data.__typename === "Issue";
  const merged = data.state === "MERGED";
  const fields = issue
    ? { ...related(data), url: address(data.url) }
    : pullRequest({
        number: data.number,
        title: data.title,
        state: merged ? "closed" : state(data.state),
        draft: data.isDraft,
        merged_at: merged ? "merged" : null,
        html_url: data.url,
        head: { ref: data.headRefName, sha: data.headRefOid },
        base: { ref: data.baseRefName },
      });
  const labels = nodes(data.labels, 20).map(label);
  const kind = issue ? "issues" : "pull";
  const canonical = `https://github.com/${repo.owner}/${repo.name}/${kind}/${fields.number}`;
  return {
    ...fields,
    ...body(data.body),
    labels,
    labelsMore: count(record(data.labels).totalCount) > labels.length,
    url: fields.url === canonical ? fields.url : null,
    quoteBranches:
      "head" in fields && (fields.head !== data.headRefName || fields.base !== data.baseRefName),
  };
}

export function issueSummary(data: Node): ForgeIssueSummary {
  const reason = data.stateReason;
  return {
    ...common(data),
    ...related(data),
    url: address(data.url),
    stateReason:
      reason === "COMPLETED"
        ? "completed"
        : reason === "NOT_PLANNED"
          ? "not-planned"
          : reason === "DUPLICATE"
            ? "duplicate"
            : reason === "REOPENED"
              ? "reopened"
              : null,
    subIssues: nullable(data.subIssuesSummary, (value) => {
      const { total, completed } = record(value);
      return { total: count(total), completed: count(completed) };
    }),
  };
}

export function issueDetail(data: Node, write: boolean, repository: ForgeRepository): ForgeIssue {
  const children = nodes(data.subIssues, 50);
  const local = (issue: Node) => sameRepository(repository, issue.repository);
  const locked = flag(data.locked);
  return {
    ...issueSummary(data),
    ...description(data.body),
    locked,
    parent: nullable(data.parent, (parent) => (local(record(parent)) ? related(parent) : null)),
    subIssueItems: children.filter(local).map(related),
    subIssuesMore: count(record(data.subIssues).totalCount) > children.length,
    viewer: { canEdit: flag(data.viewerCanUpdate), canComment: !locked || write },
    commentPage: conversation(data.comments),
  };
}

export function checkBucket(state: string) {
  if (state === "SUCCESS") return "passed";
  if (state === "NEUTRAL" || state === "SKIPPED") return "skipped";
  if (["PENDING", "QUEUED", "IN_PROGRESS", "REQUESTED", "WAITING", "EXPECTED"].includes(state))
    return "pending";
  if (
    [
      "ERROR",
      "FAILURE",
      "ACTION_REQUIRED",
      "CANCELLED",
      "STALE",
      "STARTUP_FAILURE",
      "TIMED_OUT",
    ].includes(state)
  )
    return "failed";
  invalid();
}

export function checkCounts(data: Node): UnlinkedPull["checks"] {
  const counts = { passed: 0, failed: 0, pending: 0, skipped: 0 };
  let held = 0;
  const last = nodes(data.commits, 1)[0];
  if (!last) invalid();
  const rollup = record(last.commit).statusCheckRollup;
  if (rollup !== null) {
    const contexts = record(record(rollup).contexts);
    for (const group of [contexts.checkRunCountsByState, contexts.statusContextCountsByState]) {
      if (group === null) continue;
      if (!Array.isArray(group)) invalid();
      for (const item of group) {
        const { state, count: amount } = record(item);
        if (typeof state !== "string") invalid();
        const bucket = checkBucket(state);
        counts[bucket] = count(counts[bucket] + count(amount));
        if (state === "ACTION_REQUIRED") held += count(amount);
      }
    }
  }
  return {
    counts,
    ...(held && { held }),
    summary: counts.failed
      ? "failed"
      : counts.pending
        ? "pending"
        : counts.passed || counts.skipped
          ? "passed"
          : "none",
  };
}

export function reviewDecision(decision: unknown): UnlinkedPull["review"] {
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes-requested";
  return decision === "REVIEW_REQUIRED" ? "required" : null;
}

const mergeStates = new Map<unknown, UnlinkedPull["mergeable"]>([
  ["DIRTY", "conflicting"],
  ["CLEAN", "clean"],
  ["BEHIND", "behind"],
  ["BLOCKED", "blocked"],
  ["UNSTABLE", "unstable"],
  ["DRAFT", "draft"],
]);

export function mergeState(state: unknown) {
  return mergeStates.get(state) ?? "unknown";
}

/** The fields the REST API gives a pull request, from its GraphQL node. */
export function basicPull(data: Node, scrub?: (value: string) => string) {
  const merged = data.state === "MERGED";
  return pullRequest(
    {
      ...data,
      state: merged ? "closed" : state(data.state),
      draft: data.isDraft,
      merged_at: merged ? "merged" : null,
      html_url: data.url,
      head: { ref: data.headRefName, sha: data.headRefOid },
      base: { ref: data.baseRefName },
    },
    scrub,
  );
}

function pullFields(data: Node, scrub?: (value: string) => string) {
  const pull = basicPull(data, scrub);
  if (data.autoMergeRequest !== null) record(data.autoMergeRequest);
  return {
    ...pull,
    ...common(data),
    review: reviewDecision(data.reviewDecision),
    mergeable: mergeState(data.mergeStateStatus),
    autoMerge: data.autoMergeRequest !== null,
    ...(typeof data.isCrossRepository === "boolean" && { fromFork: data.isCrossRepository }),
    additions: count(data.additions),
    deletions: count(data.deletions),
    changedFiles: count(data.changedFiles),
  };
}

export function pullSummary(data: Node): UnlinkedPull {
  return { ...pullFields(data), checks: checkCounts(data) };
}

export function allowedMethods(repo: Node) {
  const mergeMethods: UnlinkedPullFull["mergeMethods"] = [];
  if (flag(repo.mergeCommitAllowed)) mergeMethods.push("merge");
  if (flag(repo.squashMergeAllowed)) mergeMethods.push("squash");
  if (flag(repo.rebaseMergeAllowed)) mergeMethods.push("rebase");
  return mergeMethods;
}

type Review = UnlinkedPullFull["reviews"][number] & Pick<ForgeComment, "id" | "body" | "cut">;

export function pullDetail(
  data: Node,
  repo: Node,
  write: boolean,
  scrub?: (value: string) => string,
): Omit<UnlinkedPullFull, "checks" | "reviews"> & { reviews: Review[] } {
  const pull = pullFields(data, scrub);
  const locked = flag(data.locked);
  const mergeMethods = allowedMethods(repo);
  const commits = nodes(data.commits, 100).map(({ commit }) => {
    const { oid, messageHeadline, author, committedDate } = record(commit);
    if (typeof oid !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(oid)) invalid();
    return {
      id: oid,
      headline: text(messageHeadline, 300),
      author: nullable(author, (a) => person(record(a).user)),
      committedAt: time(committedDate),
    };
  });
  const reviews: Review[] = nodes(data.latestReviews, 50).map((review) => ({
    id: id(review.id),
    body: "",
    cut: true,
    author: nullable(review.author, person),
    submittedAt: time(review.submittedAt),
    state:
      review.state === "APPROVED"
        ? "approved"
        : review.state === "CHANGES_REQUESTED"
          ? "changes-requested"
          : review.state === "COMMENTED"
            ? "commented"
            : review.state === "DISMISSED"
              ? "dismissed"
              : invalid(),
  }));
  const requestedReviewers = nodes(data.reviewRequests, 100)
    .flatMap(({ requestedReviewer }) => {
      const user = nullable(requestedReviewer, person);
      return user ? [user] : [];
    })
    .slice(0, 20);
  return {
    ...pull,
    ...description(data.body),
    locked,
    mergeMethods,
    commits,
    commitsTotal: count(record(data.commits).totalCount),
    reviews,
    requestedReviewers,
    requestedTeams: nodes(data.reviewRequests, 100).flatMap(({ requestedReviewer }) => {
      const group = nullable(requestedReviewer, team);
      return group ? [group] : [];
    }),
    threads: [],
    threadsMore: false,
    commentPage: conversation(data.comments),
    viewer: {
      canEdit: flag(data.viewerCanUpdate),
      canRequestReviews:
        (write || flag(data.viewerDidAuthor)) && (pull.state === "open" || pull.state === "draft"),
      ...(write && repo.isArchived !== true && pull.state === "merged" && { canRevert: true }),
      canMerge: write && pull.state === "open",
      canReview:
        !flag(data.viewerDidAuthor) &&
        (!locked || write) &&
        (pull.state === "open" || pull.state === "draft"),
    },
  };
}

function description(value: unknown) {
  const text = body(value).body;
  return { body: text, cut: text !== value };
}

export function commentBody(value: unknown) {
  if (typeof value !== "string") invalid();
  return { ...body(value), fromApp: hasFooter(value) };
}

export function body(value: unknown) {
  if (typeof value !== "string") invalid();
  const cleaned = redact(value.replace(/(?![\r\n\t])\p{Cc}/gu, ""));
  let end = 0;
  let length = 0;
  for (const point of cleaned) {
    if (++length > 65536) break;
    end += point.length;
  }
  return { body: cleaned.slice(0, end), cut: end < cleaned.length };
}

export function id(value: unknown) {
  return typeof value === "string" &&
    /^[a-zA-Z0-9_=-]{1,200}$/.test(value) &&
    redact(value) === value
    ? value
    : invalid();
}

export function comment(data: Node): ForgeComment {
  return {
    id: id(data.id),
    author: nullable(data.author, person),
    editable: flag(data.viewerCanUpdate),
    createdAt: time(data.createdAt),
    updatedAt: time(data.updatedAt),
    body: "",
    cut: true,
  };
}

export function conversation(value: unknown) {
  return { items: nodes(value, 50).map(comment), next: next(value) };
}

function line(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function thread(data: Node): ForgeThread {
  const path = data.path;
  if (
    typeof path !== "string" ||
    Buffer.byteLength(path) > 4096 ||
    /\p{Cc}/u.test(path) ||
    redact(path) !== path
  )
    invalid();
  const comments = nodes(data.comments, 10).map(comment);
  const resolved = flag(data.isResolved);
  return {
    id: id(data.id),
    path,
    line: line(data.line),
    startLine: line(data.startLine),
    side: data.diffSide === "LEFT" ? "old" : data.diffSide === "RIGHT" ? "new" : invalid(),
    resolved,
    outdated: flag(data.isOutdated),
    comments,
    commentsMore: count(record(data.comments).totalCount) > comments.length,
    canResolve: flag(resolved ? data.viewerCanUnresolve : data.viewerCanResolve),
    canReply: flag(data.viewerCanReply),
  };
}

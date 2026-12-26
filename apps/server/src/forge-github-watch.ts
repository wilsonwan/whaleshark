import { errorCode, forgeFilePathSchema } from "@whaleshark/protocol";
import type { Check, ForgeRepository, ForgeRequest } from "./forge.ts";
import { hasFooter } from "./forge-bodies.ts";
import { address, pathOf, record } from "./forge-github-fields.ts";
import { detailFields, pullDetails } from "./forge-github-items.ts";
import {
  basicPull,
  checkBucket,
  checkCounts,
  count,
  id,
  invalid,
  missing,
  next,
  nodes,
  number as positive,
  person,
  sameRepository,
  time,
} from "./forge-github-map.ts";
import { checkLink } from "./forge-github-runs-map.ts";
import { type GhRunner, redact } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";
import { failedCheck, fresh, type Cursor, type Comment, type Reading } from "./watch-state.ts";
import { cutString } from "./item-size.ts";

const contexts = `contexts(first:100,after:$after){
 pageInfo { hasNextPage endCursor } totalCount
 checkRunCountsByState { state count } statusContextCountsByState { state count }
 nodes { __typename
 ... on CheckRun { id name status conclusion completedAt startedAt detailsUrl url checkSuite { app { slug } } }
 ... on StatusContext { id context state createdAt targetUrl }
 }
}`;
const location = "$owner:String!, $name:String!, $after:String";
const repo = "repository(owner:$owner,name:$name)";
const metadata = "id author {login} createdAt";
const stateQuery = `query Watch(${location},$number:Int!){
 viewer { login }
 ${repo} { nameWithOwner pullRequest(number:$number){
 number state isDraft title url headRefName baseRefName headRefOid
 ${detailFields}
 commits(last:1){nodes{commit{oid statusCheckRollup{${contexts}}}}}
 comments(last:50){totalCount nodes{${metadata}}}
 reviews(last:50,states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]){
 totalCount nodes{id author{login} state submittedAt
 comments(last:50){totalCount nodes{${metadata} publishedAt path line replyTo{id}}}
 }}
 }} }`;
const pageQuery = `query WatchChecks(${location},$oid:GitObjectID!){
 ${repo}{nameWithOwner object(oid:$oid){... on Commit {oid statusCheckRollup{${contexts}}}}}}`;
const bodies = `query WatchBodies($ids:[ID!]!){nodes(ids:$ids){__typename id
 ... on IssueComment{body} ... on PullRequestReview{body} ... on PullRequestReviewComment{body}
}}`;
const kinds = {
  comment: "IssueComment",
  review: "PullRequestReview",
  line: "PullRequestReviewComment",
};
function priority(check: Check) {
  if (failedCheck(check)) return 0;
  if (check.result === "needs-action") return 1;
  return check.state === "pending" ? 2 : 3;
}
type Node = Record<string, unknown>;
export async function readWatch(
  runner: GhRunner,
  repository: ForgeRepository,
  number: number,
  since: Cursor | null,
  request: ForgeRequest,
): Promise<Reading> {
  const path = pathOf(repository);
  const { owner, name } = repository;
  const clean = (value: unknown) => {
    if (typeof value !== "string") invalid();
    return redact(request.scrub?.(value) ?? value);
  };
  function safeId(value: unknown) {
    return clean(value) === value ? id(value) : invalid();
  }
  async function query(query: string, variables: object) {
    request.signal.throwIfAborted();
    const data = await runner.api(
      request,
      "watchState",
      "graphql",
      (json) => record(record(json).data),
      { query, variables },
    );
    request.signal.throwIfAborted();
    return data;
  }
  function checked(data: Node) {
    const value = record(data.repository ?? missing());
    if (!sameRepository(repository, value)) invalid();
    return value;
  }
  const answer = await query(stateQuery, { owner, name, number, after: null });
  const data = record(checked(answer).pullRequest ?? missing());
  if (data.number !== number || !["OPEN", "CLOSED", "MERGED"].includes(String(data.state)))
    invalid();
  const fields = basicPull(data, request.scrub);
  if (clean(fields.headCommit) !== fields.headCommit) invalid();
  if (fields.url && clean(fields.url) !== fields.url) fields.url = null;
  const rollup = checkCounts(data);
  const { counts } = rollup;
  const failures = counts.failed - (rollup.held ?? 0);
  const checks: Reading["checks"] = [];
  let commit = record(nodes(data.commits, 1)[0]?.commit);
  const total = counts.failed + counts.pending + counts.passed + counts.skipped;
  const seen = { failed: 0, pending: 0, passed: 0, skipped: 0 };
  for (let page = 0; page < 10; page++) {
    if (commit.oid !== fields.headCommit) invalid();
    if (commit.statusCheckRollup === null) {
      if (total) invalid();
      break;
    }
    const connection = record(record(commit.statusCheckRollup).contexts);
    if (count(connection.totalCount) !== total) invalid();
    for (const node of nodes(connection, 100)) {
      const run = node.__typename === "CheckRun";
      if (!run && node.__typename !== "StatusContext") invalid();
      const status = run
        ? node.status === "COMPLETED"
          ? node.conclusion
          : node.status
        : node.state;
      if (typeof status !== "string") invalid();
      const held = status === "ACTION_REQUIRED";
      const link = run
        ? checkLink(
            path,
            node.checkSuite ? record(node.checkSuite).app : null,
            node.url,
            node.detailsUrl,
            held,
          )
        : undefined;
      const url = address(run ? node.url : node.targetUrl);
      const bucket = checkBucket(status);
      if (++seen[bucket] > counts[bucket]) invalid();
      const timestamp = run ? (node.completedAt ?? node.startedAt) : node.createdAt;
      checks.push({
        id: safeId(node.id),
        name: cutString(
          clean(run ? node.name : node.context).replace(
            /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
            "?",
          ),
          200,
        ),
        state: bucket,
        url: url && clean(url) === url ? url : null,
        at: bucket === "pending" && timestamp == null ? 0 : time(timestamp),
        ...(held && { result: "needs-action" as const }),
        ...(link && Object.values(link).every((id) => clean(id) === id) && link),
      });
    }
    const after = next(connection);
    if (after ? checks.length >= total : checks.length !== total) invalid();
    if (!after || page === 9) break;
    if (
      counts.failed + counts.pending > 0 &&
      checks.filter(failedCheck).length >= Math.min(100, failures) &&
      seen.failed >= Math.min(100, counts.failed) &&
      seen.failed + seen.pending >= Math.min(100, counts.failed + counts.pending)
    )
      break;
    commit = record(
      checked(await query(pageQuery, { owner, name, oid: fields.headCommit, after })).object,
    );
  }
  if (new Set(checks.map((c) => c.id)).size !== checks.length) invalid();
  checks.sort((a, b) => priority(a) - priority(b));
  const kept = checks.slice(0, 100);
  const pull = {
    ...fields,
    checks: {
      ...rollup,
      items: kept.map(({ id: _id, at: _at, ...check }) => check),
      truncated: total > kept.length,
    },
  };
  const candidates: Comment[] = [];
  let incomplete = false;
  function list(value: unknown) {
    const items = nodes(value, 50);
    const totalCount = count(record(value).totalCount);
    if (totalCount < items.length) invalid();
    if (totalCount > items.length) incomplete = true;
    return items;
  }
  function meta(node: Node) {
    const author = node.author === null ? null : person(node.author).login;
    return { id: safeId(node.id), author: author && clean(author) === author ? author : null };
  }
  for (const item of list(data.comments))
    candidates.push({ ...meta(item), kind: "comment", at: time(item.createdAt) });
  for (const review of list(data.reviews)) {
    if (review.state === "PENDING" || review.submittedAt === null) continue;
    const at = time(review.submittedAt);
    const verdict =
      review.state === "APPROVED"
        ? "approved"
        : review.state === "CHANGES_REQUESTED"
          ? "changes requested"
          : undefined;
    candidates.push({ ...meta(review), at, kind: "review", verdict });
    for (const line of list(review.comments)) {
      const file = forgeFilePathSchema.safeParse(line.path);
      const path = file.success && clean(file.data) === file.data ? file.data : undefined;
      candidates.push({
        ...meta(line),
        kind: "line",
        at: line.replyTo ? Math.max(at, time(line.publishedAt ?? line.createdAt)) : at,
        path,
        line: path && line.line != null ? positive(line.line) : undefined,
      });
    }
  }
  candidates.sort((a, b) => a.at - b.at);
  const comments = candidates.slice(-50);
  const more =
    !!since &&
    (incomplete || candidates.length > 50) &&
    !!comments.length &&
    comments[0]!.at >= since.at &&
    comments.some((c) => fresh(since, c));
  const pending = comments.filter((c) => fresh(since, c));
  if (pull.state === "open" || pull.state === "draft")
    for (let i = 0; i < pending.length; i += 10) {
      const batch = pending.slice(i, i + 10);
      const result = nodes(await query(bodies, { ids: batch.map((c) => c.id) }), batch.length);
      for (const [index, event] of batch.entries()) {
        const node = result[index];
        if (
          !node ||
          node.id !== event.id ||
          node.__typename !== kinds[event.kind] ||
          typeof node.body !== "string"
        )
          invalid();
        if (node.body.length > 131072 || Array.from(node.body).length > 65536)
          throw new MethodError(errorCode.tooLarge, "The forge body is too large.");
        if (
          hasFooter(node.body) ||
          (!event.verdict && event.kind === "review" && !node.body.trim())
        )
          continue;
        const body = clean(node.body).replace(/(?![\n\r])[\p{Cc}\p{Bidi_Control}]/gu, "?");
        event.body = cutString(body, 2000);
        event.cut = event.body !== body;
      }
    }
  const result = {
    pull,
    details: pullDetails(data, answer.viewer),
    checks: kept,
    comments,
    more,
    incompleteChecks: checks.length < total,
    missing: failures > kept.filter(failedCheck).length,
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 4 * 1024 * 1024)
    throw new MethodError(errorCode.tooLarge, "The forge reply is too large.");
  return result;
}

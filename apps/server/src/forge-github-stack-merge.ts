import {
  errorCode,
  stackLayer,
  maxBaseNameBytes,
  type StackLayer,
  type StackStep,
  type Result,
} from "@whaleshark/protocol";
import { record, text } from "./forge-github-fields.ts";
import { canWrite, sameRepository } from "./forge-github-map.ts";
import type { ForgeRepository } from "./forge.ts";
import { UncertainChange } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

const fields = "number title headRefName baseRefName headRefOid isCrossRepository state isDraft";
export const stackQuery = `query StackPath($owner:String!, $name:String!, $cursor:String, $number:Int!) {
 viewer { login }
 repository(owner:$owner,name:$name) {
  nameWithOwner viewerPermission isArchived mergeCommitAllowed defaultBranchRef { name }
  pullRequests(states:[OPEN],first:100,after:$cursor,orderBy:{field:CREATED_AT,direction:ASC}) {
   totalCount pageInfo { hasNextPage endCursor } nodes { ${fields} }
  }
  pullRequest(number:$number) {
   ${fields} mergeStateStatus reviewDecision isInMergeQueue autoMergeRequest { enabledAt }
   commits(last:1) { nodes { commit { oid statusCheckRollup { state } } } }
  }
 }
}`;

export const destinationQuery = `query StackDestination($owner:String!, $name:String!, $branch:String!, $ref:String!) {
 viewer { login }
 repository(owner:$owner,name:$name) {
  nameWithOwner
  ref(qualifiedName:$ref) { name }
  pullRequests(headRefName:$branch,first:1) { totalCount }
 }
}`;

type Node = Record<string, unknown>;
type Plan = Result<"forge.previewStackMerge">;
export interface StackRemote {
  repo: ForgeRepository;
  login: string;
  beginStep: () => void;
  wait: () => Promise<void>;
  read: (number: number, cursor: string | null) => Promise<unknown>;
  destination: (branch: string) => Promise<unknown>;
  merge: (layer: StackLayer, base: string) => Promise<void>;
  retarget: (layer: StackLayer, base: string) => Promise<void>;
}

function stop(reason: string): never {
  throw new MethodError(errorCode.forgeConflict, reason);
}

function layer(node: Node, action: StackLayer["action"] = "merge") {
  if (node.isCrossRepository !== false) stop("A stack cannot include a pull request from a fork.");
  if (node.state !== "OPEN" || typeof node.isDraft !== "boolean")
    stop("A pull request is no longer open.");
  if (
    !node.headRefName ||
    !node.baseRefName ||
    text(node.headRefName, maxBaseNameBytes, true) !== node.headRefName ||
    text(node.baseRefName, maxBaseNameBytes, true) !== node.baseRefName
  )
    stop("GitHub did not provide usable branch names.");
  const parsed = stackLayer.safeParse({
    number: node.number,
    title: text(node.title, 300),
    head: node.headRefName,
    base: node.baseRefName,
    headCommit: node.headRefOid,
    action,
  });
  if (!parsed.success) stop("GitHub returned incomplete pull request details.");
  return parsed.data;
}

function same(left: StackLayer, right: StackLayer) {
  return (
    left.number === right.number &&
    left.head === right.head &&
    left.base === right.base &&
    left.headCommit === right.headCommit &&
    left.title === right.title &&
    left.action === right.action
  );
}

async function snapshot(remote: StackRemote, n: number) {
  const all: Node[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let main: unknown;
  let total: unknown;
  let current: Node;
  for (;;) {
    const data: Node = record(record(await remote.read(n, cursor)).data);
    const repo = record(data.repository);
    if (!sameRepository(remote.repo, repo) || record(data.viewer).login !== remote.login)
      stop("The repository or signed-in account changed.");
    if (!canWrite(repo) || repo.isArchived !== false)
      stop("You need write access to an active repository.");
    if (repo.mergeCommitAllowed !== true) stop("This repository does not allow merge commits.");
    const page = record(repo.pullRequests);
    const info = record(page.pageInfo);
    const branch = record(repo.defaultBranchRef).name;
    if (
      typeof branch !== "string" ||
      !branch ||
      !Array.isArray(page.nodes) ||
      typeof page.totalCount !== "number" ||
      (cursor !== null && (main !== branch || total !== page.totalCount))
    )
      stop("GitHub returned an incomplete or changing list of pull requests.");
    main = branch;
    total = page.totalCount;
    current = record(repo.pullRequest);
    for (const row of page.nodes) {
      const node = record(row);
      if (
        typeof node.headRefName !== "string" ||
        typeof node.baseRefName !== "string" ||
        typeof node.number !== "number" ||
        node.state !== "OPEN"
      )
        stop("GitHub returned an incomplete list of branches.");
      all.push(node);
    }
    if (info.hasNextPage === false) break;
    if (
      info.hasNextPage !== true ||
      typeof info.endCursor !== "string" ||
      !info.endCursor ||
      cursors.has(info.endCursor) ||
      !page.nodes.length ||
      all.length >= page.totalCount
    )
      stop("GitHub did not return the complete stack.");
    cursor = info.endCursor;
    cursors.add(cursor);
  }
  if (all.length !== total || new Set(all.map((row) => row.number)).size !== total)
    stop("GitHub did not return the complete stack.");
  const selected = all.find((row) => row.number === n);
  if (!selected || !same(layer(selected), layer(current)))
    stop("The pull request changed. Refresh it before merging.");
  function unique(field: "headRefName" | "baseRefName", branch: string) {
    const matches = all.filter((row) => row[field] === branch);
    if (matches.length > 1) stop("More than one pull request uses the same stack branch.");
    return matches[0];
  }
  function child(row: StackLayer) {
    if (row.head === main || unique("headRefName", row.head)?.number !== row.number)
      stop("The stack has an ambiguous head branch.");
    return unique("baseRefName", row.head);
  }
  return {
    main,
    current,
    selected,
    all,
    child,
    parent: (branch: string) => unique("headRefName", branch),
  };
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
async function plan(
  remote: StackRemote,
  { main, selected, parent, child }: Snapshot,
): Promise<Plan> {
  const path = [selected];
  const seen = new Set([selected.number]);
  function include(node: Node) {
    if (seen.has(node.number)) stop("The stack contains a cycle.");
    if (seen.size === 10) stop("The stack exceeds ten pull requests.");
    seen.add(node.number);
  }
  while (path[0]!.baseRefName !== main) {
    const branch = layer(path[0]!).base;
    const previous = parent(branch);
    if (!previous) {
      const data = record(record(await remote.destination(branch)).data);
      const repo = record(data.repository);
      if (
        !sameRepository(remote.repo, repo) ||
        record(data.viewer).login !== remote.login ||
        !repo.ref ||
        record(repo.ref).name !== branch ||
        record(repo.pullRequests).totalCount !== 0
      )
        stop("A prerequisite is missing or the destination branch could not be verified.");
      break;
    }
    include(previous);
    path.unshift(previous);
  }
  if (path.length < 2) stop("There is no open prerequisite to merge.");
  const layers = path.map((row) => {
    const result = layer(row);
    if (row.isDraft) stop("Pull request #" + result.number + " is a draft.");
    return result;
  });
  for (const entry of layers) child(entry);
  let next = child(layers.at(-1)!);
  while (next) {
    include(next);
    const successor = layer(next, "retarget");
    if (layers.length === path.length) layers.push(successor);
    next = child(successor);
  }
  return { method: "merge", layers };
}

export async function previewStack(remote: StackRemote, n: number) {
  return plan(remote, await snapshot(remote, n));
}

function actionable(current: Node) {
  if (current.isDraft !== false) stop("The pull request is a draft.");
  if (current.reviewDecision !== null && current.reviewDecision !== "APPROVED")
    stop("Required reviews are incomplete or changes were requested.");
  const nodes = record(current.commits).nodes;
  if (!Array.isArray(nodes) || nodes.length !== 1) stop("GitHub did not confirm the head checks.");
  const commit = record(record(nodes[0]).commit);
  if (commit.oid !== current.headRefOid) stop("The head commit changed.");
  if (commit.statusCheckRollup !== null && record(commit.statusCheckRollup).state !== "SUCCESS")
    stop("Checks are failing or still running.");
  if (current.mergeStateStatus === "UNKNOWN") return false;
  if (current.mergeStateStatus !== "CLEAN" && current.mergeStateStatus !== "HAS_HOOKS")
    stop(
      "GitHub has not cleared this pull request to merge. Check branch rules, reviews and checks.",
    );
  return true;
}

async function checkedLayer(
  remote: StackRemote,
  n: number,
  layers: StackLayer[],
  at: number,
  action: StackStep["action"],
) {
  const row = layers[at]!;
  const base = layers[0]!.base;
  for (let polls = 0; ; polls++) {
    const state = await snapshot(remote, row.number);
    if (at === 0) {
      const live = await plan(remote, {
        ...state,
        selected:
          state.all.find((row) => row.number === n) ??
          stop("The selected pull request is no longer open."),
      });
      if (
        live.layers.length !== layers.length ||
        !live.layers.every((entry, i) => same(entry, layers[i]!))
      )
        stop("The stack changed. Open a new preview.");
    }
    const actual = layer(state.current, row.action);
    if (
      (state.main !== base && !!state.parent(base)) ||
      !same({ ...row, base: actual.base }, actual) ||
      (actual.base !== base && (action === "merge" || actual.base !== row.base))
    )
      stop("The pull request head, base or title changed. Refresh the stack.");
    const next = state.child(actual);
    const expected = layers[at + 1];
    if (
      row.action === "merge" &&
      (expected ? !next || !same(layer(next, expected.action), expected) : !!next)
    )
      stop("The next pull request changed. Refresh the stack.");
    if (state.current.isInMergeQueue !== false || state.current.autoMergeRequest !== null)
      stop("The pull request is queued, set to merge automatically or its status is unknown.");
    if (action !== "merge" || actionable(state.current)) return actual;
    if (polls === 5)
      stop(
        "GitHub is still calculating whether this pull request can merge. Refresh before trying again.",
      );
    await remote.wait();
  }
}

export async function executeStack(remote: StackRemote, n: number, confirmed: Plan) {
  const { layers } = confirmed;
  const base = layers[0]!.base;
  const steps: StackStep[] = [];
  for (const [index, row] of layers.entries()) {
    if (index) steps.push({ number: row.number, action: "retarget", status: "skipped" });
    if (row.action === "merge")
      steps.push({ number: row.number, action: "merge", status: "skipped" });
  }
  for (const step of steps) {
    let verifying = false;
    try {
      const at = layers.findIndex((row) => row.number === step.number);
      const row = layers[at]!;
      remote.beginStep();
      const actual = await checkedLayer(remote, n, layers, at, step.action);
      if (step.action === "merge") {
        await remote.merge(row, base);
      } else if (actual.base !== base) {
        await remote.retarget(row, base);
        verifying = true;
        const after = await snapshot(remote, row.number);
        if (!same({ ...row, base }, layer(after.current, row.action)))
          stop("The new base and head could not be verified.");
      }
      step.status = "done";
    } catch (error) {
      step.status =
        verifying || error instanceof UncertainChange || !(error instanceof MethodError)
          ? "uncertain"
          : "failed";
      step.message =
        error instanceof MethodError
          ? text(error.message, 1000).trim() || "GitHub did not give a reason."
          : "The outcome is unknown. Refresh before trying again.";
      break;
    }
  }
  return { steps };
}

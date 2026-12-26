import {
  forgeRunSummarySchema,
  type ForgeJob,
  type ForgeRunSummary,
  type ForgeStep,
} from "@whaleshark/protocol";
import { address, record, text } from "./forge-github-fields.ts";
import { count, invalid, nullable, number, person, time } from "./forge-github-map.ts";

type Node = Record<string, unknown>;

function positive(value: unknown) {
  return count(value) || invalid();
}

export function validRunId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,39}$/.test(value);
}

export function runOrJobId(value: unknown): string {
  if (typeof value === "number") return String(positive(value));
  return validRunId(value) ? value : invalid();
}

export function checkLink(
  path: string,
  app: unknown,
  html: unknown,
  details: unknown,
  held: boolean,
) {
  if (nullable(app, record)?.slug !== "github-actions") return;
  let link: { run: string; job?: string } | undefined;
  for (const value of [html, details]) {
    const url = address(value);
    if (!url) continue;
    const match =
      /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9._-]+)\/actions\/runs\/([1-9][0-9]{0,39})(?:\/job\/([1-9][0-9]{0,39}))?\/?(?:[?#].*)?$/i.exec(
        url,
      );
    if (!match) continue;
    const [, repo, run, job] = match;
    if (!job && !held) continue;
    if (("repos/" + repo).toLowerCase() !== path.toLowerCase()) return;
    if (link && (link.run !== run || (!held && link.job !== job))) return;
    link = { run, job };
  }
  if (link?.job && !held) return { run: link.run, job: link.job };
  if (link && held) return { approvalRun: link.run };
}

export function runStatus(value: unknown): ForgeRunSummary["status"] {
  switch (value) {
    case "requested":
    case "pending":
    case "queued":
      return "queued";
    case "in_progress":
      return "running";
    case "waiting":
    case "completed":
      return value;
    default:
      return invalid();
  }
}

export function runResult(value: unknown): ForgeRunSummary["result"] {
  if (typeof value !== "string") return null;
  switch (value) {
    case "success":
      return "passed";
    case "failure":
    case "stale":
      return "failed";
    case "timed_out":
      return "timed-out";
    case "action_required":
      return "needs-action";
    case "cancelled":
    case "skipped":
    case "neutral":
      return value;
    default:
      return invalid();
  }
}

function progress(data: Node, start: unknown) {
  const state = runStatus(data.status);
  return {
    status: state,
    result: state === "completed" ? runResult(data.conclusion) : null,
    startedAt: nullable(start, time),
  };
}

export function runSummary(value: unknown, path: string): ForgeRunSummary {
  const data = record(value);
  const { head_sha, pull_requests } = data;
  if (data.repository !== undefined) {
    const fullName = record(data.repository).full_name;
    if (typeof fullName !== "string" || ("repos/" + fullName).toLowerCase() !== path.toLowerCase())
      invalid();
  }
  const commit = forgeRunSummarySchema.shape.headCommit.safeParse(head_sha);
  if (!commit.success || !Array.isArray(pull_requests)) invalid();
  return {
    ...progress(data, data.run_started_at),
    id: runOrJobId(data.id),
    number: positive(data.run_number),
    attempt: positive(data.run_attempt),
    title: text(data.display_title, 300),
    workflow: text(data.name, 200),
    event: text(data.event, 50),
    branch: nullable(data.head_branch, (value) => text(value, 255, true)),
    headCommit: commit.data,
    actor: nullable(data.actor, person),
    pullRequests: pull_requests.slice(0, 10).map((pull) => number(record(pull).number)),
    pullRequestsMore: pull_requests.length > 10,
    createdAt: time(data.created_at),
    updatedAt: time(data.updated_at),
    url: address(data.html_url),
  };
}

function task(data: Node) {
  return {
    ...progress(data, data.started_at),
    name: text(data.name, 200),
    completedAt: nullable(data.completed_at, time),
  };
}

export function jobHeader(value: unknown, run: ForgeRunSummary) {
  const data = record(value);
  if (
    runOrJobId(data.run_id) !== run.id ||
    (data.run_attempt !== undefined && data.run_attempt !== run.attempt)
  )
    invalid();
  const steps: unknown = data.steps === undefined ? [] : data.steps;
  if (!Array.isArray(steps)) invalid();
  const job: ForgeJob = {
    ...task(data),
    id: runOrJobId(data.id),
    url: address(data.html_url),
    steps: [],
    stepsMore: steps.length,
  };
  return { job, steps };
}

export function step(value: unknown): ForgeStep {
  const data = record(value);
  return { ...task(data), number: positive(data.number) };
}

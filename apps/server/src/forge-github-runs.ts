import {
  errorCode,
  isRefName,
  type ForgeRun,
  type ForgeRunFilter,
  type ForgeRunSummary,
} from "@whaleshark/protocol";
import type { ForgeRepository, ForgeRequest, RunBranch } from "./forge.ts";
import { record } from "./forge-github-fields.ts";
import { count, invalid, nullable } from "./forge-github-map.ts";
import { jobHeader, runSummary, step, validRunId } from "./forge-github-runs-map.ts";
import { redact, type GhRunner } from "./forge-run.ts";
import { approvalDetails, uniqueForkPull } from "./forge-github-approval.ts";
import { RunSize } from "./forge-run-size.ts";
import { MethodError } from "./method-error.ts";

const statuses = {
  queued: "queued",
  running: "in_progress",
  completed: "completed",
  failed: "failure",
  passed: "success",
};

export async function runBranch(
  runner: GhRunner,
  path: string,
  number: number,
  request: ForgeRequest,
) {
  const result = await runner.api(request, "runBranch", path + "/pulls/" + number, (json) => {
    const pull = record(json);
    const head = record(pull.head);
    const branch = head.ref;
    if (
      pull.number !== number ||
      typeof branch !== "string" ||
      Buffer.byteLength(branch) > 255 ||
      !isRefName("refs/heads/" + branch) ||
      /\p{Cc}/u.test(branch) ||
      redact(branch) !== branch
    )
      invalid();
    const repository = nullable(head.repo, record)?.full_name;
    if (
      typeof repository === "string" &&
      ("repos/" + repository).toLowerCase() !== path.toLowerCase() &&
      typeof head.sha === "string"
    )
      return { branch, fork: { repository, commit: head.sha } };
    return { branch };
  });
  const { branch, fork } = result;
  if (fork) {
    const owner = fork.repository.split("/")[0]!;
    if ((await uniqueForkPull(runner, path, request, owner, branch, fork.commit)) !== number)
      return { branch };
  }
  return result;
}

export function listRuns(
  runner: GhRunner,
  path: string,
  filter: ForgeRunFilter & Partial<RunBranch>,
  cursor: string | null,
  limit: number,
  request: ForgeRequest,
) {
  const page = Number(cursor ?? 1);
  const start = (page - 1) * limit;
  const query = new URLSearchParams({ per_page: String(limit), page: String(page) });
  if (filter.branch !== undefined) query.set("branch", filter.branch);
  if (filter.event !== undefined) query.set("event", filter.event);
  if (filter.status !== undefined) query.set("status", statuses[filter.status]);
  if (filter.actor !== undefined) query.set("actor", filter.actor);
  const encoded = query
    .toString()
    .replaceAll("+", "%20")
    .replaceAll("*", "%2A")
    .replaceAll("%7E", "~");
  return runner.api(request, "listRuns", path + "/actions/runs?" + encoded, (json) => {
    const { total_count, workflow_runs } = record(json);
    const total = count(total_count);
    if (!Array.isArray(workflow_runs) || workflow_runs.length > limit) invalid();
    const items: ForgeRunSummary[] = [];
    let unreadable = 0;
    const length = Math.min(workflow_runs.length, 1000 - start);
    for (let i = 0; i < length; i++) {
      try {
        const data = record(workflow_runs[i]);
        const summary = runSummary(data, path);
        if (filter.pullRequest !== undefined) {
          const pulls = data.pull_requests;
          if (!Array.isArray(pulls)) invalid();
          if (pulls.length) {
            if (!pulls.some((pull) => record(pull).number === filter.pullRequest)) continue;
          } else if (
            !filter.fork ||
            summary.branch !== filter.branch ||
            summary.headCommit !== filter.fork.commit ||
            nullable(data.head_repository, record)?.full_name !== filter.fork.repository
          )
            continue;
        }
        items.push(summary);
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        unreadable++;
      }
    }
    return {
      items,
      total: filter.pullRequest === undefined ? total : items.length,
      unreadable,
      capped: start + length >= 1000 && total > 1000,
      next: length === limit && start + length < Math.min(1000, total) ? String(page + 1) : null,
    };
  });
}

const pageSize = 25;

function runRecord(runner: GhRunner, path: string, id: string, request: ForgeRequest) {
  return runner.api(request, "readRun", path + "/actions/runs/" + id, (json) => {
    const value = runSummary(json, path);
    if (value.id !== id) invalid();
    return { summary: value, source: record(json).head_repository };
  });
}

export async function readRunSummary(
  runner: GhRunner,
  path: string,
  id: string,
  request: ForgeRequest,
) {
  return (await runRecord(runner, path, id, request)).summary;
}

export async function runAccess(runner: GhRunner, path: string, id: string, request: ForgeRequest) {
  if (!validRunId(id)) throw new MethodError(errorCode.invalidParams, "Use a positive run id.");
  const run = await runRecord(runner, path, id, request);
  const write = await runner.api(
    request,
    "readRun",
    path,
    (json) => nullable(record(json).permissions, record)?.push === true,
  );
  return { ...run, write };
}

export async function readRun(
  runner: GhRunner,
  path: string,
  { owner, name }: ForgeRepository,
  id: string,
  request: ForgeRequest,
) {
  const endpoint = path + "/actions/runs/" + id;
  const { summary, write, source } = await runAccess(runner, path, id, request);
  const approval = write
    ? await approvalDetails(runner, path, request, summary, source)
    : undefined;
  const completed = summary.status === "completed";
  const run: ForgeRun = {
    ...summary,
    jobs: [],
    jobsMore: 0,
    canRerun: write && completed && summary.result !== "needs-action",
    ...(approval && { approval }),
    canCancel: write && !completed,
  };
  const jobs = endpoint + "/attempts/" + summary.attempt + "/jobs?per_page=" + pageSize + "&page=";
  const size = new RunSize({ forge: "github", owner, name }, run);
  for (let page = 1; run.jobs.length < 300; page++) {
    const more = await runner.api(request, "readRun", jobs + page, (json) => {
      const data = record(json);
      const total = count(data.total_count);
      if (
        !Array.isArray(data.jobs) ||
        data.jobs.length > pageSize ||
        total < run.jobs.length + data.jobs.length
      )
        invalid();
      if (!size.startPage(total)) return false;
      for (const value of data.jobs) {
        const { job, steps } = jobHeader(value, summary);
        if (!size.addJob(job)) return false;
        for (let i = 0; i < Math.min(100, steps.length); i++) {
          if (!size.addStep(job, step(steps[i]))) break;
        }
      }
      return data.jobs.length === pageSize && run.jobsMore > 0;
    });
    if (!more) break;
  }
  return run;
}

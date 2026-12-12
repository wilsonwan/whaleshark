import { withTimeout } from "./test-support.ts";
import type { standIn } from "./forge-test-support.ts";
import { date } from "./forge-read-test-support.ts";
import { sha } from "./pull-request-test-support.ts";

export const path = "repos/acme/widget";
export const runs = path + "/actions/runs";
export const runPath = runs + "/97";
export const jobs = runPath + "/attempts/2/jobs?per_page=25&page=";
export const run = {
  id: 97,
  run_number: 45,
  run_attempt: 2,
  display_title: "Build the app",
  name: "Verify",
  event: "pull_request",
  head_branch: "topic",
  head_sha: sha,
  status: "completed",
  conclusion: "failure",
  actor: { login: "bay" },
  pull_requests: [{ number: 42 }],
  created_at: date,
  run_started_at: date,
  updated_at: date,
  html_url: "https://github.com/acme/widget/actions/runs/97",
  repository: { full_name: "ACME/widget" },
};
export const step = {
  number: 1,
  name: "Compile",
  status: "completed",
  conclusion: "failure",
  started_at: date,
  completed_at: date,
};
export const job = {
  id: 23,
  run_id: run.id,
  run_attempt: 2,
  html_url: run.html_url + "/job/23",
  name: "build",
  status: "completed",
  conclusion: "failure",
  started_at: date,
  completed_at: date,
  steps: [step],
};
export const check = {
  id: 444,
  app: { slug: "github-actions" },
  html_url: job.html_url,
  name: job.name,
  status: job.status,
  conclusion: job.conclusion,
};
export const list = (workflow_runs: unknown[], total_count = workflow_runs.length) => ({
  status: 200,
  json: { total_count, workflow_runs },
});
export const page = (jobs: unknown[], total_count = jobs.length) => ({
  status: 200,
  json: { total_count, jobs },
});
export const detail = {
  [runPath]: { json: run },
  [path]: { json: { permissions: { push: true } } },
  [jobs + 1]: page([job]),
};
export function matrix(total: number, fields: (i: number) => object = () => ({})) {
  return Object.fromEntries(
    Array.from({ length: Math.ceil(total / 25) }, (_, index) => [
      jobs + (index + 1),
      page(
        Array.from({ length: Math.min(25, total - index * 25) }, (_, j) => {
          const i = index * 25 + j;
          return { ...job, id: i + 1, ...fields(i) };
        }),
        total,
      ),
    ]),
  );
}

export async function withHeldCalls(gh: ReturnType<typeof standIn>, work: () => Promise<void>) {
  try {
    await withTimeout(work(), 25000, "the held forge calls");
  } finally {
    gh.controller.abort();
    gh.release();
  }
}

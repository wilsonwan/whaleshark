import { callApi } from "./nightly-releases.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { load } from "./repository-yaml.ts";

const maxCommits = 100;

interface CheckJob {
  name: string;
  /** The names of the jobs that decide whether this one runs. */
  needs: string[];
}

/** `conclusion` is null until the run or job has completed. */
interface Result {
  status: string;
  conclusion: string | null;
}
export type CheckRun = Result & { id: number; commit: string };
export type JobResult = Result & { name: string };

/** The jobs of the `check` workflow in `text` that can run for a push to `main`. */
function mainJobs(text: string): CheckJob[] {
  const { jobs } = load(text) as {
    jobs: Record<string, { name?: string; if?: string; needs?: string | string[] }>;
  };
  const nameOf = (key: string) => jobs[key].name ?? key;
  return Object.entries(jobs)
    .filter(([, job]) => !job.if?.includes("github.event_name == 'pull_request'"))
    .map(([key, { needs = [] }]) => ({ name: nameOf(key), needs: [needs].flat().map(nameOf) }));
}

function checkRuns(run?: Runner) {
  const text = callApi(
    run,
    `actions/workflows/check.yml/runs?branch=main&event=push&per_page=${maxCommits}`,
    "--jq",
    "[.workflow_runs[] | {id, commit: .head_sha, status, conclusion}]",
  );
  return JSON.parse(text) as CheckRun[];
}

/** After a re-run of some jobs, GitHub lists the others with their earlier results. */
function jobResults(id: number, run?: Runner) {
  const text = callApi(
    run,
    `actions/runs/${id}/jobs?filter=latest&per_page=100`,
    "--jq",
    "{total: .total_count, jobs: [.jobs[] | {name, status, conclusion}]}",
  );
  const { total, jobs } = JSON.parse(text) as { total: number; jobs: JobResult[] };
  if (jobs.length !== total) throw new Error(`Could not read every job of the check run ${id}.`);
  return new Map(jobs.map((job) => [job.name, job.conclusion ?? job.status]));
}

/**
 * Whether the job was left out of this run on purpose. When a job that it needs did not succeed,
 * GitHub also reports it as skipped, or does not list it. That is on purpose only if the needed job
 * was itself left out on purpose.
 */
function leftOut(
  job: CheckJob,
  jobs: readonly CheckJob[],
  results: Map<string, string>,
  checkRun: CheckRun,
): boolean {
  if (checkRun.status !== "completed") {
    if (!results.has(job.name)) return false;
  } else if (checkRun.conclusion === "success") return true;
  return job.needs.every((name) => {
    const result = results.get(name);
    if (result !== "skipped") return result === "success";
    const needed = jobs.find((each) => each.name === name);
    return needed !== undefined && leftOut(needed, jobs, results, checkRun);
  });
}

/**
 * Why `commit` of `main` does not count as checked, or undefined when it does: the newest result
 * of every job in `workflow`, runs that left the job out aside, must be a success. Commits up to
 * the one of the nightly `since` count as checked.
 */
export function uncheckedReason(
  commit: string,
  since: string | undefined,
  workflow: string,
  run?: Runner,
) {
  const range = since === undefined ? commit : `refs/tags/v${since}..${commit}`;
  const history = runCommand("git", ["rev-list", range, `--max-count=${maxCommits}`], 30000, run);
  const commits = history.split("\n").filter(Boolean);
  const runs = checkRuns(run);
  const newest = runs.find((checkRun) => checkRun.commit === commit);
  if (!newest) return "the `check` workflow has not run on this commit";

  const jobs = mainJobs(workflow);
  let open = jobs;
  for (const checkRun of commits.flatMap((oid) => runs.filter((each) => each.commit === oid))) {
    if (open.length === 0) break;
    const results = jobResults(checkRun.id, run);
    const unsettled: CheckJob[] = [];
    for (const job of open) {
      const result = results.get(job.name) ?? "skipped";
      if (result === "success") continue;
      if (result !== "skipped" || !leftOut(job, jobs, results, checkRun)) {
        const ended = result === "skipped" ? (checkRun.conclusion ?? checkRun.status) : result;
        const at = checkRun.commit.slice(0, 8);
        return `the job \`${job.name}\` of \`check\` did not pass on ${at} (\`${ended}\`), and has not passed on \`main\` since`;
      }
      unsettled.push(job);
    }
    open = unsettled;
  }
  if (newest.conclusion !== "success") return "the `check` workflow has not passed on this commit";
  if (open.length > 0 && (since === undefined || commits.length === maxCommits))
    return `the job \`${open[0].name}\` of \`check\` has no result on the newest ${maxCommits} commits of \`main\``;
  return undefined;
}

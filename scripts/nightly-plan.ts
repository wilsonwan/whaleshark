import { nextNightly } from "./nightly-version.ts";
import { callApi, readNightlies, usedTags } from "./nightly-releases.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { compareNightlies } from "./release-manifest.ts";

const gapHours = 3;

export type Plan = { version: string } | { skip: string };

function checkPassed(commit: string, run?: Runner) {
  const text = callApi(
    run,
    `actions/workflows/check.yml/runs?head_sha=${commit}&branch=main&event=push`,
    "--jq",
    "[.workflow_runs[] | {status, conclusion}]",
  );
  const [newest] = JSON.parse(text) as { status: string; conclusion: string | null }[];
  return newest?.status === "completed" && newest.conclusion === "success";
}

function publishedAt(version: string, run?: Runner) {
  const view = ["release", "view", `v${version}`, "--json", "publishedAt", "--jq", ".publishedAt"];
  const time = Date.parse(runCommand("gh", view, 60000, run).trim());
  if (Number.isNaN(time)) throw new Error(`Could not read when ${version} was published.`);
  return time;
}

/**
 * Decides whether a run of the nightly workflow builds, and which version. Needs a checkout of
 * the run's commit with the history and tags of `origin`.
 */
export function planNightly(
  env: NodeJS.ProcessEnv,
  repository: string,
  now: Date,
  run?: Runner,
): Plan {
  if (env.NIGHTLY !== "on") return { skip: "the repository variable `NIGHTLY` is not `on`" };
  if (env.GITHUB_REF !== "refs/heads/main")
    return { skip: "only `main` is built, and this run is for another branch or tag" };
  const scheduled = env.GITHUB_EVENT_NAME === "schedule";
  if (!scheduled && env.GITHUB_EVENT_NAME !== "workflow_dispatch")
    throw new Error("Expected a scheduled or a manual run.");
  const git = (...args: string[]) => runCommand("git", args, 30000, run).trim();
  const commit = git("rev-parse", "HEAD");
  if (commit !== env.GITHUB_SHA) throw new Error("The checkout must match the run's commit.");
  if (git("rev-parse", "refs/remotes/origin/main") !== commit)
    return { skip: "`main` moved on after this run started, so a later run builds it" };
  const { tags, published, pointer } = readNightlies(run);
  const newest = published.at(-1);
  // A run that was cut off between the release and the pointer leaves a nightly that no app finds.
  const finished =
    newest !== undefined && pointer !== undefined && compareNightlies(newest, pointer) <= 0;
  if (finished) {
    if (git("rev-parse", `refs/tags/v${newest}^{commit}`) === commit)
      return { skip: `the newest nightly, ${newest}, already is this commit` };
    if (scheduled && now.getTime() - publishedAt(newest, run) < gapHours * 3_600_000)
      return {
        skip: `the newest nightly, ${newest}, was published less than ${gapHours} hours ago`,
      };
  }
  if (!checkPassed(commit, run))
    return { skip: "the `check` workflow has not passed on this commit" };
  return { version: nextNightly(repository, usedTags({ tags, pointer }), now) };
}

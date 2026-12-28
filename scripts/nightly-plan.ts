import { readFileSync } from "node:fs";
import { uncheckedReason } from "./nightly-checks.ts";
import { nextNightly } from "./nightly-version.ts";
import { readNightlies, usedTags } from "./nightly-releases.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { compareNightlies } from "./release-manifest.ts";

const gapHours = 3;

export type Plan = { version: string } | { skip: string };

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
  workflow = readFileSync(".github/workflows/check.yml", "utf8"),
): Plan {
  if (env.NIGHTLY !== "on") return { skip: "the repository variable `NIGHTLY` is not `on`" };
  if (env.GITHUB_REF !== "refs/heads/main")
    return { skip: "only `main` is built, and this run is for another branch or tag" };
  const checkEnded = env.GITHUB_EVENT_NAME === "workflow_run";
  const automatic = checkEnded || env.GITHUB_EVENT_NAME === "schedule";
  if (!automatic && env.GITHUB_EVENT_NAME !== "workflow_dispatch")
    throw new Error("Expected a run after `check`, a scheduled or a manual run.");
  if (checkEnded && env.CHECK_EVENT !== "push")
    return { skip: "the `check` run that started this run was not for a push to `main`" };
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
    if (automatic && now.getTime() - publishedAt(newest, run) < gapHours * 3_600_000)
      return {
        skip: `the newest nightly, ${newest}, was published less than ${gapHours} hours ago`,
      };
  }
  const reason = uncheckedReason(commit, newest, workflow, run);
  if (reason !== undefined) return { skip: reason };
  return { version: nextNightly(repository, usedTags({ tags, pointer }), now) };
}

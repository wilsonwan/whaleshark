import { commitsToPush, nothingToCommit } from "./model";
import { offerPublish, type PullRequestState } from "./publish";
import type { GitRepository, PullRequestReading } from "./source";

export type NextStep = "commit" | "commit-and-push" | "push" | "publish";

const usualMainBranches = ["main", "master"];

/** Whether the work goes straight to the branch that others start from. */
export const onMainBranch = (
  { branch }: Pick<GitRepository, "branch">,
  reading: Pick<PullRequestReading, "suggestedBase"> | null,
) => branch !== null && (branch === reading?.suggestedBase || usualMainBranches.includes(branch));

const canReachRemote = ({ upstream }: GitRepository, reading: PullRequestReading | null) =>
  upstream !== null || !!reading?.repository || !!reading?.suggestedBase;

/**
 * What to do with the work of a session now. Null when there is nothing to do, or when only Pull,
 * the agent or a terminal can go on. `differs` says whether the branch has files that the main
 * branch has not, and is null until that is known.
 */
export function nextStep(
  repository: GitRepository,
  state: PullRequestState,
  differs: boolean | null,
): NextStep | null {
  const { branch, head, upstream } = repository;
  if (repository.noRemote || repository.pushBehind)
    return nothingToCommit(repository) ? null : "commit";
  if (!nothingToCommit(repository))
    return branch !== null && canReachRemote(repository, state.reading)
      ? "commit-and-push"
      : "commit";
  if (branch === null || head === null) return null;
  const live = upstream?.gone ? null : upstream;
  if (live?.ahead && live.behind) return null;
  if (commitsToPush(repository)) return live?.behind ? null : "push";
  return offersPublish(repository, state) && differs ? "publish" : null;
}

/** Whether the branch can get a pull request that it does not have. */
export function offersPublish(repository: GitRepository, state: PullRequestState) {
  const { branch } = repository;
  const link = state.reading?.pullRequest;
  return (
    branch !== null &&
    !onMainBranch(repository, state.reading) &&
    offerPublish(state, repository) &&
    !(link?.state === "merged" && link.head === branch)
  );
}

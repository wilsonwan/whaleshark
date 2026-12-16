import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import { showToolsTab } from "../shell/tools-tab";
import { cx } from "../ui/classes";
import { linkColors } from "../ui/github";
import type { Session } from "./model";

type Summary = NonNullable<Session["pullRequest"]>;

export const pullRequestIcons = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
};

export function pullRequestDescription({ number, state, checks, failed, pending, watch }: Summary) {
  const status = {
    none: "no checks",
    pending: `${pending} ${pending === 1 ? "check" : "checks"} pending`,
    failed: `${failed} ${failed === 1 ? "check" : "checks"} failed`,
    passed: "checks passed",
  };
  const suffix =
    watch?.state === "on" ? ", watched" : watch?.state === "paused" ? ", watch paused" : "";
  return `pull request ${number}, ${state}, ${status[checks]}${suffix}`;
}

const checkColors = {
  none: null,
  pending: "bg-muted",
  passed: "bg-github-open",
  failed: "bg-github-closed",
};

export function PullRequestChip({ session }: { session: Session }) {
  const pr = session.pullRequest;
  if (!pr) return null;
  const Icon = pullRequestIcons[pr.state];
  const dot = checkColors[pr.checks];
  const description = pullRequestDescription(pr);
  return (
    <button
      type="button"
      aria-label={"Show " + description}
      className={cx(
        "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-small font-medium hover:bg-hover",
        linkColors[pr.state],
      )}
      onClick={() => showToolsTab("pull-request")}
    >
      <Icon aria-hidden className="size-3.5" />#{pr.number}
      {dot && <span aria-hidden className={cx("size-1.5 rounded-full", dot)} />}
    </button>
  );
}

import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import { showToolsTab } from "../shell/tools-tab";
import { cx } from "../ui/classes";
import { attentionColor, linksDescription, linkState } from "../links/words";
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

/** How a session's pull requests look where only their icon and one short text fit. */
export function pullRequestLook({
  pullRequest: pr,
  links,
}: Pick<Session, "pullRequest" | "links">) {
  if (links && links.pulls > 1)
    return {
      Icon: GitPullRequest,
      icon: links.state ?? "unknown",
      text: String(links.pulls),
      color: linkState(links.state)?.color ?? linkColors.draft,
      dot: null,
      description: linksDescription(links),
    };
  if (!pr) return null;
  const { state } = links ?? {};
  return {
    Icon: pullRequestIcons[pr.state],
    icon: pr.state,
    text: "#" + pr.number,
    color:
      state === "failed"
        ? linkColors.closed
        : state === "attention"
          ? attentionColor
          : linkColors[pr.state],
    dot: checkColors[pr.checks],
    description:
      pullRequestDescription(pr) +
      (state === "attention" || (state === "failed" && pr.checks !== "failed")
        ? ", " + linkState(state)!.words
        : ""),
  };
}

export function PullRequestChip({ session }: { session: Session }) {
  const look = pullRequestLook(session);
  if (!look) return null;
  const { Icon, text, color, dot, description } = look;
  return (
    <button
      type="button"
      aria-label={"Show " + description}
      className={cx(
        "inline-flex shrink-0 items-center gap-1 rounded-row px-1.5 py-0.5 text-small font-medium hover:bg-hover",
        color,
      )}
      onClick={() => showToolsTab("pull-request")}
    >
      <Icon aria-hidden className="size-3.5" />
      {text}
      {dot && <span aria-hidden className={cx("size-1.5 rounded-full", dot)} />}
    </button>
  );
}

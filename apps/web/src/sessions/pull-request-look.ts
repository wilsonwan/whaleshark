import type { SessionPullLink } from "@whaleshark/protocol";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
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

export function pullRequestDescription({
  number,
  state,
  checks,
  failed: unsuccessful,
  held = 0,
  pending,
  watch,
}: Summary) {
  const failed = unsuccessful - held;
  const status = {
    none: "no checks",
    pending: `${pending} ${pending === 1 ? "check" : "checks"} pending`,
    failed:
      held && !failed
        ? "Waits for your yes"
        : `${failed} ${failed === 1 ? "check" : "checks"} failed`,
    passed: "checks passed",
  };
  const suffix =
    watch?.state === "on" ? ", watched" : watch?.state === "paused" ? ", watch paused" : "";
  return `pull request ${number}, ${state}, ${status[checks]}${suffix}`;
}

/** The colour of one linked pull request: green only when it is ready to merge. */
export function linkedPullColor(
  pull: Pick<SessionPullLink, "state" | "urgency" | "review" | "reviewRequested" | "ready">,
) {
  if (pull.state !== "open") return linkColors[pull.state];
  if (pull.urgency === "failed") return linkColors.closed;
  if (pull.review === "changes-requested" || pull.reviewRequested) return attentionColor;
  return pull.ready ? linkColors.open : (linkState(pull.urgency)?.color ?? linkColors.draft);
}

/** The colour of a session's pull requests in a list: only what ended, waits, fails or is ready stands out. */
function markColor({ pullRequest: pr, links }: Pick<Session, "pullRequest" | "links">) {
  const { state, ready } = links ?? {};
  if (
    state === "failed" ||
    (pr?.checks === "failed" && pr.state === "open" && pr.failed !== pr.held)
  )
    return linkColors.closed;
  if (ready) return linkColors.open;
  if (state === "attention") return attentionColor;
  if (pr && pr.state !== "open" && !(links && links.pulls > 1)) return linkColors[pr.state];
  return linkState(state ?? null)?.color ?? linkColors.draft;
}

/** One icon for all of a session's pull requests, with their number when there are several. */
export function pullRequestMark(session: Pick<Session, "pullRequest" | "links">) {
  const look = pullRequestLook(session);
  if (!look) return null;
  const count = session.links?.pulls ?? 1;
  return { ...look, count: count > 1 ? count : null };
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
      color: markColor({ pullRequest: pr, links }),
      dot: null,
      description: linksDescription(links),
    };
  if (!pr) return null;
  const { state, ready } = links ?? {};
  return {
    Icon: pullRequestIcons[pr.state],
    icon: pr.state,
    text: "#" + pr.number,
    color: markColor({ pullRequest: pr, links }),
    dot: pr.held && pr.held === pr.failed ? "bg-appr-badge-fg" : checkColors[pr.checks],
    description:
      pullRequestDescription(pr) +
      (ready
        ? ", ready to merge"
        : state === "attention" || (state === "failed" && pr.checks !== "failed")
          ? ", " + linkState(state)!.words
          : ""),
  };
}

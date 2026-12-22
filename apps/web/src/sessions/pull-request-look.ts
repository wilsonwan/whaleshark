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

/** The colour of one linked pull request. An unknown urgency looks as if it were open. */
export function linkedPullColor({ state, urgency }: { state: Summary["state"]; urgency: string }) {
  if (state !== "open") return linkColors[state];
  if (urgency === "running") return linkColors.draft;
  return linkState(urgency)?.color ?? linkColors.open;
}

/** The colour of a session's pull requests in a list: only what ended, waits or fails stands out. */
function markColor({ pullRequest: pr, links }: Pick<Session, "pullRequest" | "links">) {
  const { state } = links ?? {};
  if (state === "failed" || (pr?.checks === "failed" && pr.state === "open"))
    return linkColors.closed;
  if (state === "attention") return attentionColor;
  if (state === "running" || pr?.checks === "pending") return linkColors.draft;
  if (pr && !(links && links.pulls > 1)) return linkColors[pr.state];
  return linkState(state ?? null)?.color ?? linkColors.draft;
}

/** One icon for all of a session's pull requests, with their number when there are several. */
export function pullRequestMark(session: Pick<Session, "pullRequest" | "links">) {
  const look = pullRequestLook(session);
  if (!look) return null;
  const count = session.links?.pulls ?? 1;
  return { ...look, count: count > 1 ? count : null, color: markColor(session) };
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

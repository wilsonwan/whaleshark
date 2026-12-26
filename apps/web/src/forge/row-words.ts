import {
  isReadyToMerge,
  type ForgePullRequest,
  type ForgePullRequestSummary,
} from "@whaleshark/protocol";
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Eye,
  GitMergeConflict,
  MessageSquare,
  UserRoundCheck,
  UserRoundX,
  type LucideIcon,
} from "lucide-react";
import { linkColors } from "../ui/github";
import type { Row } from "./navigation";

type Pull = ForgePullRequestSummary;
type PullState = Pick<Pull, "state" | "mergeable" | "checks" | "review">;

/** `asked` says that it waits for your review, which comes before merging it. */
export function isReady({ state, mergeable, checks, review }: PullState, asked = false) {
  return !asked && isReadyToMerge({ state, mergeable, checks: checks.summary, review });
}

export function waitingFor(pull: ForgePullRequest) {
  const position = pull.chain?.findIndex((item) => item.number === pull.number) ?? -1;
  return pull.chain?.findLast((item, index) => index < position && item.state !== "merged");
}

export function asksYou(
  { requestedReviewers }: Pick<ForgePullRequest, "requestedReviewers">,
  login: string | undefined,
) {
  return !!login && requestedReviewers.some((reviewer) => reviewer.login === login);
}

/**
  What still stands in the way of a pull request GitHub would merge: failed or running checks,
  requested changes and your own review. Empty when nothing does.
*/
export function mergeCaveats({ checks, review }: Pick<Pull, "checks" | "review">, asked = false) {
  return [
    checks.summary === "failed" &&
      (checks.held && checks.held === checks.counts.failed
        ? "Waits for your yes"
        : "Checks failed"),
    checks.summary === "pending" && "Checks are running",
    review === "changes-requested" && "Changes asked for",
    asked && "Your review is asked for",
  ].filter((caveat): caveat is string => !!caveat);
}

/** What may keep GitHub from merging a pull request it says is blocked. Empty when unknown. */
export function mergeBlockers({ checks, review }: Pick<Pull, "checks" | "review">) {
  return [
    ...mergeCaveats({ checks, review }),
    review === "required" && "It needs an approval",
  ].filter((blocker): blocker is string => !!blocker);
}

/** Whether nothing more happens to it by itself: merged, closed, or a run that ended. */
export function isDone(row: Row) {
  if ("status" in row) return row.status === "completed";
  return row.state === "merged" || row.state === "closed";
}

/** The state its icon shows, in words. `asked` says that it waits for your review. */
export function stateWords(row: Row, asked = false) {
  if ("status" in row && row.result === "needs-action") return "Waits for your yes";
  if ("status" in row) return (row.result ?? row.status).replaceAll("-", " ");
  if ("stateReason" in row)
    return row.state === "closed" && row.stateReason === "not-planned"
      ? "closed as not planned"
      : row.state;
  return isReady(row, asked) ? "ready to merge" : row.state;
}

export interface Mark {
  Icon: LucideIcon;
  words: string;
  color: string;
  text?: string;
}

function checkMark({ summary, counts, held }: Pull["checks"]): Mark | null {
  if (summary === "none") return null;
  if (held && held === counts.failed)
    return { Icon: Eye, words: "Waits for your yes", color: "text-appr-badge-fg" };
  if (summary === "failed")
    return {
      Icon: CircleX,
      words:
        counts.failed - (held ?? 0) > 1
          ? `${counts.failed - (held ?? 0)} checks failed`
          : "check failed",
      color: linkColors.closed,
    };
  if (summary === "pending")
    return { Icon: CircleDashed, words: "checks running", color: "text-working" };
  return { Icon: CircleCheck, words: "checks passed", color: linkColors.open };
}

function reviewMark(review: Pull["review"], asked: boolean): Mark | null {
  if (review === "changes-requested")
    return { Icon: UserRoundX, words: "changes asked for", color: linkColors.closed };
  if (review === "approved")
    return { Icon: UserRoundCheck, words: "approved", color: linkColors.open };
  return asked
    ? { Icon: Eye, words: "your review is asked for", color: "text-appr-badge-fg" }
    : null;
}

/** What its small icons say. One that ended has none. */
export function rowMarks(row: Row, asked = false): Mark[] {
  if ("status" in row || (isDone(row) && "checks" in row)) return [];
  if ("checks" in row)
    return [
      row.mergeable === "conflicting"
        ? { Icon: GitMergeConflict, words: "conflicts", color: linkColors.closed }
        : null,
      reviewMark(row.review, asked),
      checkMark(row.checks),
    ].filter((mark): mark is Mark => !!mark);
  if (!row.comments) return [];
  const text = String(row.comments);
  return [
    {
      Icon: MessageSquare,
      words: `${text} ${row.comments === 1 ? "comment" : "comments"}`,
      color: "text-muted",
      text,
    },
  ];
}

/** What else an open pull request waits for, which has no icon in its row. */
export function waitingWords(row: Row, asked = false) {
  if (!("checks" in row) || isDone(row)) return [];
  return [
    row.mergeable === "behind" && "behind the base branch",
    row.mergeable === "blocked" && "merging is blocked",
    row.review === "required" && !asked && "waits for a review",
  ].filter((words): words is string => !!words);
}

export function rowName(
  row: Row,
  { project, asked, unread }: { project: string; asked: boolean; unread: boolean },
) {
  return [
    "#" + row.number,
    row.title,
    stateWords(row, asked),
    ...rowMarks(row, asked).map(({ words }) => words),
    ...waitingWords(row, asked),
    unread && "unread",
    project,
  ]
    .filter(Boolean)
    .join(" · ");
}

const others = (more: boolean) => (more ? " and others" : "");

/** What the row's card adds to its name: the people, labels and what a run is of. */
export function rowFacts(row: Row) {
  if ("workflow" in row)
    return {
      by: row.actor?.login ?? "ghost",
      people: null,
      labels: null,
      run: [row.workflow, row.branch, row.event.replaceAll("_", " ")].filter(Boolean).join(" · "),
    };
  const { assignees, labels } = row;
  return {
    by: row.author?.login ?? "ghost",
    people: assignees.length
      ? "Assigned to " + assignees.map(({ login }) => login).join(", ") + others(row.assigneesMore)
      : null,
    labels: labels.length
      ? labels.map(({ name }) => name).join(", ") + others(row.labelsMore)
      : null,
    run: null,
  };
}

export function rowDescription(row: Row, sessions: readonly string[]) {
  const { by, people, labels, run } = rowFacts(row);
  return [
    run,
    "by " + by,
    people,
    labels && "Labels: " + labels,
    sessions.length > 0 &&
      (sessions.length === 1 ? "Session: " : "Sessions: ") + sessions.join(", "),
  ]
    .filter(Boolean)
    .join(". ");
}

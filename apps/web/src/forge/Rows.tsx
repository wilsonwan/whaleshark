import { linkColors } from "../ui/github";
import {
  CircleDot,
  CircleCheck,
  GitPullRequest,
  GitMerge,
  GitPullRequestClosed,
  Clock,
  CircleX,
  GitPullRequestDraft,
} from "lucide-react";
import { useContext } from "react";
import { PullTools } from "./PullActions";
import { Watch, type WatchTarget } from "../git/Watch";
import { useSessionReference } from "../sessions/data";
import { openSession } from "../sessions/open";
import { displayTitle } from "../sessions/title";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import type { Row } from "./navigation";

export function rowName(row: Row) {
  return [
    "#" + row.number,
    row.title,
    "status" in row ? [row.status, row.result].filter(Boolean).join(" ") : row.state,
    "checks" in row ? "checks " + row.checks.summary : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function resultTone(result: string | null) {
  return result === "passed" || result === "approved"
    ? linkColors.open
    : result === "failed" || result === "timed-out" || result === "changes-requested"
      ? linkColors.closed
      : linkColors.draft;
}
export function RowIcon({ row, className = "" }: { row: Row; className?: string }) {
  const { Icon, tone, state } = rowLook(row);
  return <Icon aria-label={state} className={"size-4 shrink-0 " + tone + " " + className} />;
}
function rowLook(row: Row) {
  const run = "status" in row;
  const issue = "stateReason" in row;
  const state = run ? (row.result ?? row.status) : row.state;
  const Icon = run
    ? state === "passed"
      ? CircleCheck
      : state === "failed"
        ? CircleX
        : Clock
    : issue
      ? state === "open"
        ? CircleDot
        : CircleCheck
      : state === "merged"
        ? GitMerge
        : state === "closed"
          ? GitPullRequestClosed
          : state === "draft"
            ? GitPullRequestDraft
            : GitPullRequest;
  const tone = run
    ? resultTone(row.result)
    : issue
      ? row.state === "open"
        ? linkColors.open
        : row.stateReason === "completed"
          ? linkColors.merged
          : linkColors.draft
      : linkColors[row.state];
  return { Icon, tone, state };
}
export function RowTitle({ row, plain = false }: { row: Row; plain?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2" title={rowName(row)}>
      <RowIcon row={row} />
      <span className="shrink-0 text-muted">#{row.number}</span>
      <span className="min-w-0 truncate">
        <Revealed controls text={row.title} />
      </span>
      {!plain && "checks" in row && row.checks.summary !== "none" && (
        <span className={"ml-auto shrink-0 text-meta " + resultTone(row.checks.summary)}>
          checks {row.checks.summary}
        </span>
      )}
    </span>
  );
}
function Linked({ id, target }: { id: string; target?: WatchTarget }) {
  const tools = useContext(PullTools);
  const { state, source } = useSessionReference(id);
  const session = state?.sessions.find((s) => s.id === id);
  return (
    <>
      <Button
        disabled={!session}
        onClick={() => {
          if (source && session) openSession(source, session);
        }}
      >
        Linked to a session
        {session && (
          <>
            {" "}
            · <Revealed controls text={displayTitle(session.title)} />
          </>
        )}
      </Button>
      {session && target && (
        <Watch session={session} target={{ ...target, stale: tools?.disabled }} />
      )}
    </>
  );
}
export const date = (time: number) => new Date(time).toLocaleString("en-GB");
export function Summary({ row, target }: { row: Row; target?: WatchTarget }) {
  if ("workflow" in row)
    return (
      <Revealed
        controls
        text={[
          row.workflow,
          row.branch,
          row.event,
          row.actor?.login ?? "ghost",
          date(row.createdAt),
        ]
          .filter(Boolean)
          .join(" · ")}
      />
    );
  const labels =
    row.labels.map((l) => l.name).join(", ") + (row.labelsMore ? " (more labels)" : "");
  const details =
    "checks" in row
      ? [
          row.head + " → " + row.base,
          row.review,
          row.mergeable === "unknown" ? null : row.mergeable,
        ]
      : [
          row.stateReason,
          row.assignees.length > 0 &&
            "Assignees " +
              (row.assignees.map((a) => a.login).join(", ") || "none") +
              (row.assigneesMore ? " (more assignees)" : ""),
          row.milestone?.title,
          row.comments > 0 && row.comments + " comments",
          row.subIssues &&
            row.subIssues.completed + "/" + row.subIssues.total + " sub-issues complete",
        ];
  return (
    <div className="text-small text-muted">
      <Revealed
        controls
        text={[row.author?.login ?? "ghost", labels, ...details, date(row.updatedAt)]
          .filter(Boolean)
          .join(" · ")}
      />
      {"checks" in row && (
        <>
          {row.additions > 0 && <span className="ml-2 text-diff-add-fg">+{row.additions}</span>}
          {row.deletions > 0 && <span className="ml-2 text-diff-del-fg">−{row.deletions}</span>}
        </>
      )}
      {"sessions" in row &&
        row.sessions
          .slice(0, "threads" in row ? 10 : 1)
          .map((id) => <Linked key={id} id={id} target={target} />)}
    </div>
  );
}

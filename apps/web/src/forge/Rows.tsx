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
          "Review " + (row.review ?? "none"),
          "Mergeability " + row.mergeable,
          "+" + row.additions + " −" + row.deletions,
        ]
      : [
          row.stateReason,
          "Assignees " +
            (row.assignees.map((a) => a.login).join(", ") || "none") +
            (row.assigneesMore ? " (more assignees)" : ""),
          "Milestone " + (row.milestone?.title ?? "none"),
          row.comments + " comments",
          row.subIssues &&
            row.subIssues.completed + "/" + row.subIssues.total + " sub-issues complete",
        ];
  return (
    <div className="text-small text-muted">
      <Revealed
        controls
        text={[row.author?.login ?? "ghost", labels, ...details, "Updated " + date(row.updatedAt)]
          .filter(Boolean)
          .join(" · ")}
      />
      {"sessions" in row &&
        row.sessions
          .slice(0, "threads" in row ? 10 : 1)
          .map((id) => <Linked key={id} id={id} target={target} />)}
    </div>
  );
}

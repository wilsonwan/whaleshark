import { MessageSquare, SquareTerminal } from "lucide-react";
import type { ForgeIssueSummary, ForgePullRequestSummary } from "@whaleshark/protocol";
import { useSessionReference } from "../sessions/data";
import { openSession } from "../sessions/open";
import { agoText } from "../sessions/time";
import { displayTitle } from "../sessions/title";
import { linkColors } from "../ui/github";
import { Revealed } from "../ui/Revealed";
import { date, resultTone, RowTitle } from "./Rows";
import type { Row } from "./navigation";

type Pull = ForgePullRequestSummary;

export function checksCell({ checks }: Pull) {
  const { summary, counts } = checks;
  if (summary === "none") return null;
  if (summary === "failed")
    return { text: counts.failed > 1 ? "Failed " + counts.failed : "Failed", tone: "failed" };
  if (summary === "pending") return { text: "Running", tone: "pending" };
  return { text: "Passed", tone: "passed" };
}
export function reviewCell({ review, state }: Pull) {
  if (state === "merged" || state === "closed" || !review) return null;
  return review === "approved"
    ? { text: "Approved", tone: "approved" }
    : review === "changes-requested"
      ? { text: "Changes asked", tone: "changes-requested" }
      : { text: "Waiting", tone: null };
}
export function mergeCell({ mergeable, state }: Pull) {
  if (state === "merged" || state === "closed") return null;
  const text = {
    clean: "Ready",
    unstable: "Ready",
    behind: "Behind",
    blocked: "Blocked",
    conflicting: "Conflicts",
    draft: "Draft",
    unknown: null,
  }[mergeable];
  if (!text) return null;
  return {
    text,
    tone: mergeable === "conflicting" ? "failed" : text === "Ready" ? "passed" : null,
  };
}

export function pullCells(row: Pull) {
  return [
    { name: "Checks", cell: checksCell(row) },
    { name: "Review", cell: reviewCell(row) },
    { name: "Merge", cell: mergeCell(row) },
  ];
}

export function listRowName(row: Row, project?: string) {
  const parts = ["#" + row.number, row.title];
  if ("status" in row) parts.push([row.status, row.result].filter(Boolean).join(" "));
  else parts.push(row.state);
  if ("checks" in row)
    for (const { name, cell } of pullCells(row))
      if (cell) parts.push(name.toLowerCase() + " " + cell.text.toLowerCase());
  if (project) parts.push(project);
  return parts.join(" · ");
}

function Ago({ time }: { time: number }) {
  return <span title={date(time)}>{agoText(time, Date.now())}</span>;
}

function Tags({ row }: { row: ForgeIssueSummary | Pull }) {
  return (
    <>
      {row.labels.map((label) => (
        <span
          key={label.name}
          className="max-w-40 truncate rounded-sm bg-surface-2 px-1.25 text-meta"
          title={label.description ?? undefined}
        >
          <Revealed controls text={label.name} />
        </span>
      ))}
      {row.labelsMore && <span className="text-meta">more labels</span>}
    </>
  );
}

function Cells({ row }: { row: Pull }) {
  return (
    <span className="ml-auto flex shrink-0 gap-2 text-meta">
      {pullCells(row).map(({ name, cell }) => (
        <span
          key={name}
          title={name}
          className={"w-24 truncate text-right " + (cell?.tone ? resultTone(cell.tone) : "")}
        >
          {cell?.text}
        </span>
      ))}
    </span>
  );
}

function Details({ row, project }: { row: Row; project?: string }) {
  const parts =
    "workflow" in row ? (
      <>
        <span>
          <Revealed
            controls
            text={[row.workflow, row.branch, row.event, row.actor?.login ?? "ghost"]
              .filter(Boolean)
              .join(" · ")}
          />
        </span>
        <Ago time={row.createdAt} />
      </>
    ) : (
      <>
        <span>
          <Revealed controls text={row.author?.login ?? "ghost"} />
        </span>
        {"checks" in row ? (
          <span className="min-w-0 truncate">
            <Revealed controls text={row.head + " → " + row.base} />
          </span>
        ) : (
          row.assignees.length > 0 && (
            <span>
              <Revealed
                controls
                text={
                  "Assigned to " +
                  row.assignees.map((a) => a.login).join(", ") +
                  (row.assigneesMore ? " and others" : "")
                }
              />
            </span>
          )
        )}
        <Tags row={row} />
        {"stateReason" in row && row.comments > 0 && (
          <span className="flex items-center gap-0.5">
            <MessageSquare aria-hidden className="size-3" />
            {row.comments}
          </span>
        )}
        <Ago time={row.updatedAt} />
      </>
    );
  return (
    <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-small text-muted">
      {project && (
        <span className="font-medium">
          <Revealed controls text={project} />
        </span>
      )}
      {parts}
    </span>
  );
}

export function ListRowContent({ row, project }: { row: Row; project?: string }) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-2 font-medium">
        <span className="min-w-0 flex-1">
          <RowTitle row={row} plain />
        </span>
        {"checks" in row && <Cells row={row} />}
      </span>
      <Details row={row} project={project} />
    </>
  );
}

export function RowSessions({ ids }: { ids: readonly string[] }) {
  return ids.slice(0, 3).map((id) => <RowSession key={id} id={id} />);
}
function RowSession({ id }: { id: string }) {
  const { state, source } = useSessionReference(id);
  const session = state?.sessions.find((s) => s.id === id);
  const title = session ? displayTitle(session.title) : "";
  return (
    <button
      type="button"
      disabled={!session}
      title={session ? title : "Linked to a session"}
      className={
        "grid size-7 shrink-0 place-items-center rounded-md hover:bg-hover disabled:opacity-50 " +
        linkColors.open
      }
      onClick={() => {
        if (source && session) openSession(source, session);
      }}
    >
      <SquareTerminal aria-hidden className="size-4" />
      <span className="sr-only">
        Linked to a session
        {session && (
          <>
            {" · "}
            <Revealed controls text={title} />
          </>
        )}
      </span>
    </button>
  );
}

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
export function LinkedSessions({ row, target }: { row: Row; target?: WatchTarget }) {
  if (!("sessions" in row) || !row.sessions.length) return null;
  return (
    <section aria-label="Linked sessions" className="flex flex-col items-start gap-1.5">
      <h3 className="text-small font-medium text-muted">Linked sessions</h3>
      {row.sessions.slice(0, "threads" in row ? 10 : 1).map((id) => (
        <Linked key={id} id={id} target={target} />
      ))}
    </section>
  );
}

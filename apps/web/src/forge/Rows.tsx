import { linkColors } from "../ui/github";
import { useMachineName } from "../machines/name";
import { states } from "../sessions/SessionRow";
import {
  CircleDot,
  CircleCheck,
  GitPullRequest,
  GitMerge,
  GitPullRequestClosed,
  Clock,
  CircleX,
  GitPullRequestDraft,
  SquareTerminal,
} from "lucide-react";
import { useContext } from "react";
import { PullTools } from "./PullActions";
import { Watch, type WatchTarget } from "../git/Watch";
import { useSessionReference } from "../sessions/data";
import { openSession } from "../sessions/open";
import { displayTitle } from "../sessions/title";
import { Revealed } from "../ui/Revealed";
import { agoText } from "../sessions/time";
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
function SessionOn({ id, target }: { id: string; target?: WatchTarget }) {
  const tools = useContext(PullTools);
  const { state, source } = useSessionReference(id);
  const session = state?.sessions.find((s) => s.id === id);
  const machine = useMachineName(session?.machine);
  const [Icon, label, tone] = session ? states[session.state] : [];
  return (
    <li className="flex min-w-0 flex-col items-stretch gap-1">
      <button
        type="button"
        disabled={!session}
        className="flex min-w-0 items-center gap-2 rounded-row px-1 py-0.5 text-left text-small hover:bg-hover disabled:opacity-60"
        onClick={() => {
          if (source && session) openSession(source, session);
        }}
      >
        {Icon ? (
          <Icon aria-hidden className={"size-3.5 shrink-0 " + tone} />
        ) : (
          <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted" />
        )}
        <span className="min-w-0 flex-1 truncate">
          {session ? (
            <Revealed controls text={displayTitle(session.title)} />
          ) : (
            "Session not available here"
          )}
        </span>
        {session && (
          <span className="shrink-0 text-meta text-muted">
            {machine && <span className="sr-only"> on </span>}
            {machine}
            <span className="sr-only">, {label}</span>
          </span>
        )}
      </button>
      {session && target && (
        <Watch session={session} target={{ ...target, stale: tools?.disabled }} />
      )}
    </li>
  );
}
export const date = (time: number) => new Date(time).toLocaleString("en-GB");
/** How long something ran, as "4m 05s" or "12s"; null unless both ends are known and in order. */
export function elapsed(startedAt?: number | null, completedAt?: number | null) {
  if (!startedAt || !completedAt || completedAt < startedAt) return null;
  const seconds = Math.round((completedAt - startedAt) / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` : `${seconds}s`;
}
export function Ago({ time, prefix }: { time: number; prefix?: string }) {
  return (
    <span title={date(time)}>
      {prefix && prefix + " "}
      {agoText(time, Date.now())}
    </span>
  );
}
export function SessionsOn({ row, target }: { row: Row; target?: WatchTarget }) {
  const ids = [
    ...new Set([
      ...("sessions" in row ? row.sessions : []),
      ...("startedSessions" in row ? (row.startedSessions ?? []) : []),
    ]),
  ].slice(0, 10);
  if (!ids.length) return null;
  return (
    <section aria-label="Sessions on this" className="flex flex-col gap-1.5">
      <h3 className="text-small font-medium text-muted">Sessions on this</h3>
      <ul className="flex flex-col gap-1">
        {ids.map((id) => (
          <SessionOn key={id} id={id} target={target} />
        ))}
      </ul>
    </section>
  );
}

import { linkColors } from "../ui/github";
import { useMachineName } from "../machines/name";
import { dateTimeText as date, states } from "../sessions";
import {
  CircleCheck,
  CircleDot,
  CirclePlay,
  CircleSlash,
  CircleX,
  Clock,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { useContext } from "react";
import { PullTools } from "./PullActions";
import { Watch, type WatchTarget } from "../git/Watch";
import {
  agoText,
  displayTitle,
  openSession,
  pullRequestIcons,
  useSessionReference,
} from "../sessions";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { Row } from "./navigation";
import { isReady, stateWords } from "./row-words";

export function resultTone(result: string | null) {
  if (result === "needs-action") return "text-appr-badge-fg";
  return result === "passed" || result === "approved"
    ? linkColors.open
    : result === "failed" || result === "timed-out" || result === "changes-requested"
      ? linkColors.closed
      : linkColors.draft;
}
/** The state of a row as an icon. `asked` says that it waits for your review. */
export function RowIcon({
  row,
  asked = false,
  className = "",
}: {
  row: Row;
  asked?: boolean;
  className?: string;
}) {
  const [Icon, tone] = rowLook(row, asked);
  const words = stateWords(row, asked);
  return (
    <Icon
      role="img"
      aria-label={words}
      data-state={words}
      strokeWidth={1.75}
      className={cx("size-4 shrink-0", tone, className)}
    />
  );
}
const runIcons: Record<string, LucideIcon> = {
  passed: CircleCheck,
  failed: CircleX,
  "timed-out": CircleX,
  cancelled: CircleSlash,
  skipped: CircleSlash,
  running: CirclePlay,
};
function rowLook(row: Row, asked: boolean): [LucideIcon, string] {
  if ("status" in row)
    return [
      runIcons[row.result ?? row.status] ?? Clock,
      row.status === "running" ? "text-working" : resultTone(row.result),
    ];
  if ("stateReason" in row) {
    if (row.state === "open") return [CircleDot, linkColors.open];
    return [row.stateReason === "not-planned" ? CircleSlash : CircleCheck, linkColors.merged];
  }
  const ready = isReady(row, asked);
  return [
    pullRequestIcons[row.state],
    row.state === "open" && !ready ? linkColors.draft : linkColors[row.state],
  ];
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
export { date };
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
    <section aria-label="Sessions on this" className="flex min-w-0 flex-col gap-1">
      <h3 className="flex min-h-7 items-center text-small text-muted">Sessions on this</h3>
      <ul className="flex flex-col gap-1">
        {ids.map((id) => (
          <SessionOn key={id} id={id} target={target} />
        ))}
      </ul>
    </section>
  );
}
